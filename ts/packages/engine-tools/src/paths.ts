/**
 * Workspace path policy. Tool paths resolve against the working directory
 * and must stay inside one of the workspace roots, symlinks included.
 */
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const fullAccessRoots = new WeakSet<readonly string[]>();
/** A host-issued capability; JSON and workspace configuration cannot forge it. */
export function unrestrictedWorkspaceRoots(roots: readonly string[]): readonly string[] {
  const scope = [...roots]; fullAccessRoots.add(scope); return scope;
}
export function hasUnrestrictedWorkspaceAccess(roots: readonly string[]): boolean { return fullAccessRoots.has(roots); }

export class PathOutsideWorkspaceError extends Error {
  override name = "PathOutsideWorkspaceError";
  readonly code = "path_outside_workspace";
}

const WINDOWS_RESERVED = new Set(["CON", "PRN", "AUX", "NUL", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`COM${n}`, `LPT${n}`])]);

function uncSharePrefix(value: string): string | null {
  if (process.platform !== "win32") return null;
  const normalized = value.replaceAll("/", "\\");
  const match = /^\\\\([^\\?.][^\\]*)\\([^\\]+)/u.exec(normalized);
  return match ? `\\\\${match[1]!.toLowerCase()}\\${match[2]!.toLowerCase()}` : null;
}

function isWin32DevicePrefix(value: string): boolean {
  if (process.platform !== "win32") return false;
  const normalized = value.replaceAll("/", "\\");
  return /^\\\\[?.](?:\\|$)/u.test(normalized);
}

function isBlockedUncPath(value: string, roots: readonly string[]): boolean {
  if (process.platform !== "win32") return false;
  const normalized = value.replaceAll("/", "\\");
  if (!normalized.startsWith("\\\\")) return false;
  const share = uncSharePrefix(normalized);
  if (!share) return true;
  if (fullAccessRoots.has(roots)) return false;
  return !roots.some((root) => uncSharePrefix(root) === share);
}

function windowsPathAlias(value: string): string | null {
  if (process.platform !== "win32") return null;
  if (isWin32DevicePrefix(value)) return value;
  let rest = value;
  const unc = /^[\\/]{2}[^\\/]+[\\/][^\\/]+/u.exec(value);
  if (unc) {
    rest = value.slice(unc[0].length);
  } else {
    const drive = /^[A-Za-z]:/u.exec(value);
    if (drive) {
      if (!(value[2] === "\\" || value[2] === "/")) return drive[0];
      rest = value.slice(2);
    }
  }
  for (const part of rest.replaceAll("\\", "/").split("/")) {
    if (part === "" || part === "." || part === "..") continue;
    if (part.includes(":") || part.endsWith(" ") || part.endsWith(".")) return part;
    const stem = (part.split(".", 1)[0] ?? part).trimEnd().toUpperCase();
    if (WINDOWS_RESERVED.has(stem)) return part;
  }
  return null;
}

export function isWithinPath(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export async function resolveRealRoots(roots: readonly string[]): Promise<string[]> {
  return Promise.all(roots.map((root) => realish(resolve(root))));
}

/** Real path of the deepest existing ancestor joined with the missing rest. */
async function realish(path: string): Promise<string> {
  const missing: string[] = [];
  let current = path;
  for (;;) {
    try {
      const real = await realpath(current);
      return missing.length ? resolve(real, ...missing.reverse()) : real;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) return path;
      missing.push(current.slice(parent.length).replace(/^[\\/]+/, ""));
      current = parent;
    }
  }
}

export interface ResolvedPath {
  /** Absolute real path used for I/O. */
  absolute: string;
  /** Path relative to the containing root, with forward slashes, for display. */
  display: string;
}

export async function resolveWorkspacePath(input: string, cwd: string, roots: readonly string[]): Promise<ResolvedPath> {
  if (typeof input !== "string" || !input.trim()) throw new TypeError("path is required");
  if (input.includes("\0")) throw new TypeError("invalid path: contains NUL");
  if (isWin32DevicePrefix(input) || windowsPathAlias(input) !== null) throw new TypeError(`invalid Windows path: ${input}`);
  if (isBlockedUncPath(input, roots)) throw new PathOutsideWorkspaceError(`path is outside the workspace: ${input}`);
  const candidate = resolve(cwd, input);
  if (isWin32DevicePrefix(candidate) || windowsPathAlias(candidate) !== null) throw new TypeError(`invalid Windows path: ${input}`);
  if (isBlockedUncPath(candidate, roots)) throw new PathOutsideWorkspaceError(`path is outside the workspace: ${input}`);
  const absolute = await realish(candidate);
  for (const root of roots) {
    const realRoot = await realish(resolve(root));
    if (isWithinPath(realRoot, absolute)) {
      return { absolute, display: relative(realRoot, absolute).split(sep).join("/") || "." };
    }
  }
  if (fullAccessRoots.has(roots)) return { absolute, display: absolute };
  throw new PathOutsideWorkspaceError(`path is outside the workspace: ${input}`);
}
