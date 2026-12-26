/**
 * Hooks HTTP surface (Python `trust_api.dispatch` plus `resources.dispatch`
 * for kind `hooks`). `GET /api/resources/hooks/trust` is the trust document of
 * one workspace, and `POST` on it is the person's review: it switches project
 * hooks on, trusts declarations by their digest, or takes trust back. Other
 * methods on the family are the JSON store. `trust` is not a resource id.
 */
import { isAbsolute, join, relative, sep } from "node:path";
import { realish, resourceDispatch } from "@xueness/sessions";
import { configSummary, type PluginHookContribution } from "./lifecycle.ts";
import { isHookEvent, pythonRegex, strip, type Row } from "./load.ts";
import { statusDocument } from "./trust.ts";
import { grantTrust, revokeTrust, setFeature } from "./trust-write.ts";
import { canonicalWorkspace, discover } from "./workspace.ts";

function uncSharePrefix(path: string): string | null {
  if (process.platform !== "win32") return null;
  const normalized = path.replaceAll("/", "\\");
  const match = /^\\\\([^\\?\.][^\\]*)\\([^\\]+)/u.exec(normalized);
  return match ? `\\\\${match[1]!.toLowerCase()}\\${match[2]!.toLowerCase()}` : null;
}

function isBlockedUncOrDevice(path: string, permittedRoots: readonly string[]): boolean {
  if (process.platform !== "win32") return false;
  const normalized = path.replaceAll("/", "\\");
  if (/^\\\\[?.]\\/u.test(normalized) || normalized === "\\\\?" || normalized === "\\\\.") return true;
  if (!normalized.startsWith("\\\\")) return false;
  const share = uncSharePrefix(normalized);
  if (!share) return true;
  return !permittedRoots.some((root) => uncSharePrefix(root) === share);
}

export interface HooksHttpOptions {
  stateDir: string | null;
  webRuns: string;
  projectDir: string;
  enabled(id: string): boolean;
  /** `workspaces_api.allowed_roots`: operator-declared and remembered workspace roots. */
  allowedRoots(): readonly string[];
  /** F07.03: trusted plugin hook contributions the summary should show; omitted lists none. */
  pluginHooks?(): PluginHookContribution[];
}
type Reply = [number, unknown];
type Query = Record<string, readonly string[] | undefined>;
export const HOOKS_ROUTES = ["GET /api/resources/hooks", "POST /api/resources/hooks", "PUT /api/resources/hooks", "PATCH /api/resources/hooks/:id", "DELETE /api/resources/hooks/:id", "GET /api/resources/hooks/trust", "POST /api/resources/hooks/trust", "GET /api/resources/hooks/summary"];

/** `parse_qs` drops blank values: the first non-blank one, or "". */
export const queryValue = (query: Query, name: string): string => (Object.hasOwn(query, name) ? query[name] ?? [] : []).find((value) => value !== "") ?? "";

/** `web._allowed_root`: relative roots live under web runs; the target must sit inside a permitted base. */
export function fencedRoot(value: string, o: { webRuns: string; projectDir: string; allowedRoots(): readonly string[] }): string {
  if (value.includes("\0")) throw new Error("embedded null byte");
  const roots = [o.webRuns, o.projectDir, ...o.allowedRoots()].map((root) => realish(root));
  if (isBlockedUncOrDevice(value, roots)) throw new Error("workspace root not permitted");
  const candidate = isAbsolute(value) ? value : join(realish(o.webRuns), value);
  if (isBlockedUncOrDevice(candidate, roots)) throw new Error("workspace root not permitted");
  const target = realish(candidate);
  if (!roots.some((root) => { const rel = relative(root, target); return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)); })) throw new Error("workspace root not permitted");
  return target;
}

const disabled = (): Reply => [403, { error: "plugin disabled or dependency unavailable: hooks", plugin: "hooks" }];
const verb = (method: string): string => method.toUpperCase();

/** What is wrong with a hook, as a code the page puts into words. Fields of older hooks that are left alone stay as they are. */
function hookIssue(raw: unknown, complete: boolean): { error: string; code: string } | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null; // the store refuses it
  const hook = raw as Row, has = (key: string): boolean => complete || Object.hasOwn(hook, key);
  if (has("event") && !isHookEvent(hook.event)) return { error: "unknown hook event", code: "hook_event" };
  if (has("command") && (typeof hook.command !== "string" || !strip(hook.command) || hook.command.includes("\0"))) return { error: "a hook needs a program", code: "hook_command" };
  if (hook.matcher !== undefined && hook.matcher !== null && (typeof hook.matcher !== "string" || hook.matcher !== "" && hook.matcher !== "*" && !pythonRegex(hook.matcher))) return { error: "the tool filter is not a valid pattern", code: "hook_matcher" };
  if (hook.args !== undefined && hook.args !== null && (!Array.isArray(hook.args) || hook.args.some((item) => typeof item !== "string" || item.includes("\0")))) return { error: "hook arguments must be a list of texts", code: "hook_args" };
  return null;
}
function writeIssue(method: string, data: unknown): { error: string; code: string } | null {
  if (method === "POST") return hookIssue(data, true);
  if (method === "PATCH") return hookIssue(data, false);
  const items = method === "PUT" && typeof data === "object" && data !== null ? (data as Row).items : null;
  for (const item of Array.isArray(items) ? items : []) { const issue = hookIssue(item, true); if (issue) return issue; }
  return null;
}

export function createHooksHttp(o: HooksHttpOptions) {
  const readonlyDoc = (method: string, p: readonly string[]): boolean => p.length === 4 && verb(method) === "GET" && (p[3] === "trust" || p[3] === "summary");
  const owns = (method: string, p: readonly string[]): boolean => p[0] === "api" && p[1] === "resources" && p[2] === "hooks"
    && (readonlyDoc(method, p) || p.length === 4 && p[3] === "trust" && verb(method) === "POST" || p.length === 3 && ["GET", "POST", "PUT"].includes(verb(method)) || p.length === 4 && ["PATCH", "DELETE"].includes(verb(method)));
  const document = (query: Query, build: (stateDir: string, root: string) => Row): Reply => {
    if (o.stateDir == null) return [400, { error: "state_dir missing from context" }];
    const raw = queryValue(query, "root");
    if (!raw) return [400, { error: "root query parameter is required" }];
    let root: string;
    try { root = fencedRoot(raw, o); } catch { return [400, { error: "workspace root not permitted" }]; }
    try {
      const stateDir = realish(o.stateDir);
      return [200, { ...build(stateDir, root), stateDir }];
    } catch { return [500, { error: "workspace hooks could not be read" }]; }
  };
  const trust = (query: Query): Reply => document(query, (stateDir, root) => statusDocument(stateDir, root));
  /** F07.03: the UI state document — families, boundary, revision, derived state. */
  const summary = (query: Query): Reply => document(query, (stateDir, root) => configSummary(stateDir, root, { contributions: o.pluginHooks?.() ?? [] }));
  /** The person decides about what they saw: a digest that is not declared any more is refused, never replaced by today's. */
  const decide = (data: unknown): Reply => {
    const body = typeof data === "object" && data !== null && !Array.isArray(data) ? data as Row : {}, stateDir = realish(o.stateDir!);
    if (body.confirmed !== true || typeof body.root !== "string" || !body.root) return [400, { error: "confirmed and root are required" }];
    let root: string;
    try { root = fencedRoot(body.root, o); } catch { return [400, { error: "workspace root not permitted" }]; }
    const workspace = canonicalWorkspace(root), digests = Array.isArray(body.digests) ? body.digests.filter((item): item is string => typeof item === "string" && /^[0-9a-f]{64}$/.test(item)) : [];
    const refused = (outcome: Row): Reply => [409, { error: String(outcome.reason), code: "hook_" + String(outcome.reason) }];
    if (typeof body.feature === "boolean") setFeature(stateDir, body.feature);
    else if (workspace === null || !digests.length || !["trust", "revoke"].includes(String(body.decision))) return [400, { error: "expected feature, or decision with digests" }];
    else if (body.decision === "revoke") { const outcome = revokeTrust(stateDir, workspace, digests); if (!outcome.ok) return refused(outcome); }
    else {
      const declared = new Map(discover(workspace).hooks.map((row) => [row.digest, row]));
      if (!digests.every((digest) => declared.has(digest))) return [409, { error: "the declaration has changed", code: "hook_changed" }];
      const outcome = grantTrust(stateDir, workspace, digests.map((digest) => declared.get(digest)!)); if (!outcome.ok) return refused(outcome);
    }
    return [200, { ...statusDocument(stateDir, root), stateDir }];
  };
  return {
    routes: HOOKS_ROUTES,
    owns,
    /** Stored hook documents keep Python's exact numbers. The trust and summary GETs do not. */
    lossless: (method: string, p: readonly string[]): boolean => owns(method, p) && !readonlyDoc(method, p),
    dispatch(method: string, p: string[], query: Query, data: unknown): Reply | null {
      if (!owns(method, p)) return null;
      if (!o.enabled("hooks")) return disabled();
      if (p.length === 4 && p[3] === "trust" && verb(method) === "GET") return trust(query);
      if (p.length === 4 && p[3] === "summary") return summary(query);
      if (o.stateDir == null) return [400, { error: "state_dir missing from context" }];
      if (p.length === 4 && p[3] === "trust" && verb(method) === "POST") return decide(data);
      const issue = writeIssue(verb(method), data);
      if (issue) return [400, issue];
      return resourceDispatch(realish(o.stateDir), method, p, data);
    },
  };
}
