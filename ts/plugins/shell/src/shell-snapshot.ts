import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rmdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { runProcess } from "@xueness/engine-tools";

const SNAPSHOT_TIMEOUT_MS = 10_000;
const SNAPSHOT_MAX_BUFFER_BYTES = 2 * 1024 * 1024;

export interface ShellInitSnapshotRequest {
  rootDir: string;
  executable: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  signal?: AbortSignal;
}

export interface ShellInitSnapshot {
  path: string;
  shellPath: string;
}

export class ShellInitSnapshotManager {
  private readonly managerId = randomBytes(8).toString("hex");
  private readonly cache = new Map<string, Promise<ShellInitSnapshot>>();
  private readonly files = new Set<string>();
  private readonly directories = new Set<string>();

  getOrCreate(request: ShellInitSnapshotRequest): Promise<ShellInitSnapshot> {
    const home = (request.env.HOME || request.env.USERPROFILE || "").trim();
    const rcPath = home ? join(home, ".bashrc") : "";
    const pending = this.signature(request.executable, home, rcPath).then((signature) => {
      const cached = this.cache.get(signature.key);
      if (cached) return cached;
      let creation!: Promise<ShellInitSnapshot>;
      creation = this.create(request, rcPath, signature.fileKey).catch((error) => {
        if (this.cache.get(signature.key) === creation) this.cache.delete(signature.key);
        throw error;
      });
      this.cache.set(signature.key, creation);
      return creation;
    });
    return pending;
  }

  async cleanup(): Promise<void> {
    let firstError: unknown;
    const remainingFiles = new Set<string>();
    for (const path of this.files) {
      try { await unlink(path); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          firstError ??= error;
          remainingFiles.add(path);
        }
      }
    }
    this.files.clear();
    for (const path of remainingFiles) this.files.add(path);
    const remainingDirs = new Set<string>();
    for (const path of this.directories) {
      try { await rmdir(path); } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTEMPTY") {
          firstError ??= error;
          remainingDirs.add(path);
        }
      }
    }
    this.directories.clear();
    for (const path of remainingDirs) this.directories.add(path);
    if (firstError) throw firstError;
  }

  private async signature(executable: string, home: string, rcPath: string): Promise<{ key: string; fileKey: string }> {
    let rcStat: { mtimeMs: number; size: number } | undefined;
    if (rcPath) {
      try {
        const info = await stat(rcPath);
        if (info.isFile()) rcStat = { mtimeMs: info.mtimeMs, size: info.size };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    const key = JSON.stringify([executable, home, rcPath, rcStat?.mtimeMs ?? null, rcStat?.size ?? null]);
    return { key, fileKey: createHash("sha256").update(key).digest("hex").slice(0, 20) };
  }

  private async create(request: ShellInitSnapshotRequest, rcPath: string, fileKey: string): Promise<ShellInitSnapshot> {
    const directory = join(request.rootDir, "shell", `snapshots-${this.managerId}`);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    this.directories.add(directory);
    const snapshotPath = join(directory, `${fileKey}.sh`);
    this.files.add(snapshotPath);
    const shellPath = process.platform === "win32" ? windowsPathToBashPath(snapshotPath) : snapshotPath;
    const rcShellPath = rcPath ? (process.platform === "win32" ? windowsPathToBashPath(rcPath) : rcPath) : "";
    const script = buildSnapshotScript({ snapshotPath: shellPath, rcPath: rcShellPath, rcExists: rcPath ? existsSync(rcPath) : false });
    const result = await runProcess({
      file: request.executable,
      args: ["--noprofile", "--norc", "-c", script],
      cwd: request.cwd,
      env: request.env,
      timeoutMs: SNAPSHOT_TIMEOUT_MS,
      maxCaptureBytes: SNAPSHOT_MAX_BUFFER_BYTES,
      ...(request.signal ? { signal: request.signal } : {}),
    });
    if (result.cancelled) {
      throw Object.assign(new Error("command cancelled while capturing bash initialization"), { code: "command_cancelled" });
    }
    if (result.spawnError || result.timedOut || result.exitCode !== 0) {
      const detail = result.spawnError?.message
        ?? (result.timedOut ? `timed out after ${SNAPSHOT_TIMEOUT_MS}ms` : (result.stderr.text.trim() || `exit code ${result.exitCode}`));
      throw Object.assign(new Error(`could not capture bash initialization: ${detail}`), { code: "shell_init_failed" });
    }
    const info = await stat(snapshotPath);
    if (!info.isFile()) throw Object.assign(new Error("bash initialization snapshot was not created"), { code: "shell_init_failed" });
    return { path: snapshotPath, shellPath };
  }
}

export function buildSnapshotScript(input: { snapshotPath: string; rcPath: string; rcExists: boolean }): string {
  return [
    `SNAPSHOT_FILE=${bashQuote(input.snapshotPath)}`,
    input.rcExists ? `source ${bashQuote(input.rcPath)} < /dev/null\nsource_status=$?\nif (( source_status != 0 )); then exit "$source_status"; fi` : ":",
    "{",
    "  printf '%s\\n' '# Snapshot created by Xueness' 'unalias -a 2>/dev/null || true'",
    "  declare -f",
    "  shopt -p",
    "  set +o",
    "  printf '%s\\n' 'shopt -s expand_aliases'",
    "  alias -p | grep -v \"='winpty \" || true",
    "  printf 'export PATH=%q\\n' \"$PATH\"",
    `} > "$SNAPSHOT_FILE"`,
    "chmod 600 \"$SNAPSHOT_FILE\" 2>/dev/null || true",
    "test -f \"$SNAPSHOT_FILE\"",
  ].join("\n");
}

export function windowsPathToBashPath(path: string): string {
  if (!/^[A-Za-z]:[\\/]/.test(path)) return path.replaceAll("\\", "/");
  const drive = path.slice(0, 1).toLowerCase();
  return `/${drive}${path.slice(2).replaceAll("\\", "/")}`;
}

export function bashQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

