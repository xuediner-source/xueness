/**
 * Stage a draft GitHub release from one successful "Desktop installers" run of
 * this exact commit. Run by `.github/workflows/stage-desktop-release.yml`
 * (`node ts/scripts/stage-desktop-release.ts`); it replaces the
 * legacy Python release staging with the current TypeScript implementation.
 *
 * 1. The run must be completed/success, from `GITHUB_SHA`, by desktop-build.yml.
 * 2. Every artifact's SHA256SUMS.txt must match its installers, and every
 *    `latest*.yml` entry (sha512, size) must match a release file. The two
 *    macOS builds each write `latest-mac.yml`; their entries are merged.
 * 3. Draft release `v<desktop version>` is created, or an existing draft is
 *    refreshed. A published release with that tag is never touched.
 *
 * Env: `XUENESS_BUILD_RUN` (run id), `GITHUB_SHA`; `gh` must be authenticated.
 *
 * Publish mode (`XUENESS_RELEASE_PUBLISH=1`, run by desktop-build.yml after its own builds pass on main): the
 * installers come from `XUENESS_RELEASE_ARTIFACTS` (this run's downloaded artifacts), are verified the same way,
 * and release `v<desktop version>` is published as the latest, so installed apps find it in their next update
 * check. A version that is already published is left alone: only a version bump releases.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

export const WORKFLOW = "Desktop installers";
const INSTALLER = /\.(exe|zip|dmg)$/, FEED = /^latest.*\.yml$/, ASSET = /\.(exe|zip|dmg|blockmap)$|^latest.*\.yml$/;
export class StageError extends Error {}
const fail = (message: string): never => { throw new StageError(message); };
const digest = (algorithm: string, path: string, encoding: "hex" | "base64" = "hex"): string => createHash(algorithm).update(readFileSync(path)).digest(encoding);
export interface Yaml { load(text: string): unknown; dump(value: unknown, options?: object): string }
type Row = Record<string, any>;

function parseScalar(raw: string): unknown {
  const s = raw.trim();
  if (!s) return "";
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.startsWith('"') ? JSON.parse(s) : s.slice(1, -1).replace(/''/g, "'");
  }
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  return s;
}

function formatScalar(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "null";
  const s = String(value);
  return /[:#\n'"{}\[\],&*!?|>%@`]|^\s|\s$/.test(s) ? `'${s.replace(/'/g, "''")}'` : s;
}

/** Minimal zero-dependency YAML codec for electron-builder latest*.yml feeds. */
export const fallbackFeedYaml: Yaml = {
  load(text: string): unknown {
    const out: Row = {};
    let listKey: string | null = null;
    let item: Row | null = null;
    for (const rawLine of text.split(/\r?\n/)) {
      if (!rawLine.trim() || /^\s*#/.test(rawLine)) continue;
      const top = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(rawLine);
      if (top) {
        const [, key, rest] = top;
        if (rest === "") { out[key!] = []; listKey = key!; item = null; }
        else { out[key!] = parseScalar(rest!); listKey = null; item = null; }
        continue;
      }
      if (!listKey) continue;
      const start = /^\s+-\s+([A-Za-z0-9_.-]+):\s*(.*)$/.exec(rawLine);
      if (start) {
        item = { [start[1]!]: parseScalar(start[2]!) };
        (out[listKey] as Row[]).push(item);
        continue;
      }
      const prop = /^\s+([A-Za-z0-9_.-]+):\s*(.*)$/.exec(rawLine);
      if (prop && item) item[prop[1]!] = parseScalar(prop[2]!);
    }
    return out;
  },
  dump(value: unknown): string {
    const lines: string[] = [];
    for (const [key, entry] of Object.entries((value ?? {}) as Row)) {
      if (Array.isArray(entry)) {
        lines.push(`${key}:`);
        for (const row of entry) {
          const pairs = Object.entries((row ?? {}) as Row);
          pairs.forEach(([k, v], idx) => lines.push(`${idx === 0 ? "  - " : "    "}${k}: ${formatScalar(v)}`));
        }
      } else {
        lines.push(`${key}: ${formatScalar(entry)}`);
      }
    }
    return lines.join("\n") + "\n";
  },
};

function loadDefaultYaml(root: string): Yaml {
  try { return createRequire(join(root, "desktop", "package.json"))("js-yaml") as Yaml; }
  catch { return fallbackFeedYaml; }
}

export function checkRun(run: Row, commit: string): void {
  if (run.status !== "completed" || run.conclusion !== "success") fail(`build run is ${run.status}/${run.conclusion}, not completed/success`);
  if (run.headSha !== commit) fail(`build run built ${run.headSha}, not ${commit}`);
  if (run.workflowName !== WORKFLOW) fail(`build run belongs to "${run.workflowName}", not "${WORKFLOW}"`);
}

/** Verify each downloaded artifact and collect the release files (name -> path). */
export function collectAssets(downloads: string, yaml: Yaml, out: string): { assets: Map<string, string>; sums: Map<string, string> } {
  const assets = new Map<string, string>(), sums = new Map<string, string>(), feeds = new Map<string, { name: string; path: string }[]>();
  const artifacts = existsSync(downloads) ? readdirSync(downloads).filter((name) => name.startsWith("Xueness-") && !name.endsWith("-update-smoke-evidence")).sort() : [];
  if (!artifacts.length) fail("no installer artifacts in the build run");
  for (const name of artifacts) {
    const dir = join(downloads, name), listing = join(dir, "SHA256SUMS.txt"), listed = new Set<string>();
    if (!existsSync(listing)) fail(`${name}: SHA256SUMS.txt missing`);
    for (const line of readFileSync(listing, "utf8").split(/\r?\n/).filter(Boolean)) {
      const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line) ?? fail(`${name}: malformed SHA256SUMS.txt line`);
      const [, sum, file] = match as RegExpExecArray, path = join(dir, file!);
      if (basename(file!) !== file || !existsSync(path)) fail(`${name}: ${file} is listed but missing`);
      if (digest("sha256", path) !== sum) fail(`${name}: ${file} does not match SHA256SUMS.txt`);
      if (sums.has(file!) && sums.get(file!) !== sum) fail(`${file} differs between artifacts`);
      listed.add(file!); sums.set(file!, sum!);
    }
    for (const file of readdirSync(dir).sort()) {
      const path = join(dir, file);
      if (!ASSET.test(file) || !statSync(path).isFile()) continue;
      if (INSTALLER.test(file) && !listed.has(file)) fail(`${name}: ${file} is not in SHA256SUMS.txt`);
      if (FEED.test(file)) { feeds.set(file, [...feeds.get(file) ?? [], { name, path }]); continue; }
      if (assets.has(file) && digest("sha256", assets.get(file)!) !== digest("sha256", path)) fail(`${file} differs between artifacts`);
      assets.set(file, path);
    }
  }
  mkdirSync(out, { recursive: true });
  for (const [file, sources] of feeds) {
    const docs = sources.map(({ name, path }) => {
      const doc = yaml.load(readFileSync(path, "utf8")) as Row | null;
      if (!doc || typeof doc !== "object" || !Array.isArray(doc.files) || typeof doc.version !== "string") fail(`${name}: ${file} is not an update feed`);
      return doc!;
    });
    const merged: Row = { ...docs[0], files: [] };
    for (const doc of docs) {
      if (doc.version !== merged.version) fail(`${file}: versions differ between artifacts`);
      for (const entry of doc.files as Row[]) if (!merged.files.some((row: Row) => row.url === entry.url)) merged.files.push(entry);
    }
    for (const entry of merged.files as Row[]) {
      const path = assets.get(String(entry.url)) ?? fail(`${file}: ${entry.url} is not among the release files`);
      if (digest("sha512", path, "base64") !== entry.sha512 || entry.size !== undefined && statSync(path).size !== entry.size) fail(`${file}: ${entry.url} does not match its sha512 or size`);
    }
    const target = join(out, file);
    writeFileSync(target, sources.length > 1 ? yaml.dump(merged, { lineWidth: -1 }) : readFileSync(sources[0]!.path, "utf8"));
    assets.set(file, target);
  }
  const listing = join(out, "SHA256SUMS.txt");
  writeFileSync(listing, [...sums].sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, sum]) => `${sum}  ${file}\n`).join(""));
  assets.set("SHA256SUMS.txt", listing);
  return { assets, sums };
}

/**
 * Versions the owner agreed to publish without a code signature, one decision each (0.2.8: 2026-12-23,
 * 0.2.9 and 0.2.10: 2026-12-25, 0.2.11: 2026-12-26, 0.2.12 and 0.2.13: 2026-12-27, 0.2.14: 2026-12-28, 0.2.16: 2026-12-31, 0.2.17: 2027-01-01, no certificate yet). Every other version still needs signed builds; a version listed here says in its notes that it is unsigned.
 */
export const UNSIGNED_RELEASES: ReadonlySet<string> = new Set(["0.2.8", "0.2.9", "0.2.10", "0.2.11", "0.2.12", "0.2.13", "0.2.14", "0.2.16", "0.2.17"]);

/** Native builders run the private verifier against the exact release assets. */
export function verifyNativePackages(downloads: string, commit: string, version: string): void {
  for (const target of ["windows-x64", "macos-x64", "macos-arm64"]) {
    const dir = join(downloads, "Xueness-" + target);
    const receipt = join(dir, "verified-package.json");
    const prefix = "Xueness-" + version + "-" + target;
    const names = target === "windows-x64" ? [prefix + "-setup.exe", prefix + "-portable.zip"] : [prefix + ".dmg", prefix + ".zip"];
    if (!existsSync(receipt)) {
      // Unsigned builds write no receipt, so say what is missing instead of "no such file".
      if (!UNSIGNED_RELEASES.has(version)) fail(target + ": this build was not signed. Releases need the repository variable XUENESS_SIGN_DESKTOP=1 and the signing secrets.");
      for (const name of names) if (!existsSync(join(dir, name))) fail(target + ": " + name + " is missing");
      continue;
    }
    const result = JSON.parse(readFileSync(receipt, "utf8"));
    if (result.commit !== commit || result.target !== target || result.passed !== true || result.signed !== true ||
        names.some(name => result.sha256?.[name] !== digest("sha256", join(dir, name)))) {
      fail(target + ": missing signed package verification for this commit or asset");
    }
  }
}

export interface StageOptions { env?: NodeJS.ProcessEnv; root?: string; yaml?: Yaml; gh?: (args: string[]) => string }
export function stage(options: StageOptions = {}): { tag: string; files: string[]; created: boolean; published: boolean; skipped?: boolean } {
  const env = options.env ?? process.env, root = options.root ?? join(import.meta.dirname, "..", "..");
  const gh = options.gh ?? ((args: string[]) => execFileSync("gh", args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }));
  const publish = env.XUENESS_RELEASE_PUBLISH === "1";
  const runId = publish ? env.GITHUB_RUN_ID ?? "" : env.XUENESS_BUILD_RUN ?? "", commit = env.GITHUB_SHA ?? "";
  if (!/^\d+$/.test(runId)) fail(publish ? "GITHUB_RUN_ID must be this workflow run's id" : "XUENESS_BUILD_RUN must be a workflow run id");
  if (!/^[0-9a-f]{40}$/.test(commit)) fail("GITHUB_SHA must be the full commit being released");
  const version = String(JSON.parse(readFileSync(join(root, "desktop", "package.json"), "utf8")).version), tag = `v${version}`;
  let existing: Row | null = null;
  try { existing = JSON.parse(gh(["release", "view", tag, "--json", "isDraft"])); } catch { existing = null; }
  if (existing && existing.isDraft !== true) {
    // Publishing runs on every push to main; only a version bump releases anything.
    if (publish) return { tag, files: [], created: false, published: false, skipped: true };
    fail(`${tag} is already published; bump the desktop version first`);
  }
  const work = mkdtempSync(join(tmpdir(), "xueness-stage-"));
  let downloads = join(work, "artifacts");
  if (publish) {
    // This run's own builds: the job that publishes runs only after all of them succeeded.
    downloads = env.XUENESS_RELEASE_ARTIFACTS ?? fail("XUENESS_RELEASE_ARTIFACTS must name this run's downloaded installers");
  } else {
    checkRun(JSON.parse(gh(["run", "view", runId, "--json", "status,conclusion,headSha,workflowName"])), commit);
    gh(["run", "download", runId, "--dir", downloads]);
  }
  verifyNativePackages(downloads, commit, version);
  const yaml = options.yaml ?? loadDefaultYaml(root);
  const { assets, sums } = collectAssets(downloads, yaml, join(work, "release"));
  for (const file of assets.keys()) if (/\d+\.\d+\.\d+/.test(file) && !file.includes(version)) fail(`${file} is not version ${version}`);
  const notes = join(work, "notes.md");
  const unsigned = UNSIGNED_RELEASES.has(version) ? "These installers are not code signed: Windows shows an unknown publisher, and macOS needs the application replaced by hand. Check them against the sums below.\n\n" : "";
  writeFileSync(notes, `Xueness ${version}\n\n${unsigned}Built by workflow run ${runId} from ${commit}.\n\nSHA-256:\n\n${[...sums].map(([file, sum]) => `- \`${file}\`: \`${sum}\``).join("\n")}\n`);
  const files = [...assets.values()];
  if (existing) {
    gh(["release", "upload", tag, "--clobber", ...files]); gh(["release", "edit", tag, "--notes-file", notes]);
    if (publish) gh(["release", "edit", tag, "--draft=false", "--latest"]);
  } else gh(["release", "create", tag, ...(publish ? ["--latest"] : ["--draft"]), "--target", commit, "--title", `Xueness ${version}`, "--notes-file", notes, ...files]);
  return { tag, files: [...assets.keys()].sort(), created: !existing, published: publish };
}

if (process.argv[1] === import.meta.filename) {
  try {
    const result = stage();
    console.log(result.skipped ? `${result.tag} is already published; nothing to release` : `${result.published ? "published" : "staged draft"} ${result.tag}: ${result.files.join(", ")}`);
  } catch (error) { console.error(error instanceof StageError ? `ERROR: ${error.message}` : error); process.exit(1); }
}
