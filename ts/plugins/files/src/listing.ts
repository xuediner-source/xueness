/**
 * What is in a session's workspace: an index of the files worth finding, and
 * one folder at a time for a tree that opens level by level.
 *
 * The index follows the same ignore rules as the model's own search, so build
 * output and dependencies do not crowd out the sources. A folder shows
 * everything except version-control internals and marks what those rules leave out.
 */
import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { PyValueError } from "@xueness/contracts";
import { DEFAULT_EXCLUDED_DIRS, ignoreRulesFor, mapLimit, VCS_DIRS, walkFiles } from "@xueness/engine-tools";
import { realish } from "@xueness/sessions";
import { compareCodePoints, isWithin } from "./directory-level.ts";
import { pathIn } from "./preview.ts";

export const MAX_INDEX_FILES = 5_000;
export const MAX_FOLDER_ENTRIES = 2_000;
/** Bounds the walk of a workspace that is, say, a whole home folder. */
const MAX_VISITED_ENTRIES = 80_000;

export interface WorkspaceFile { path: string; size: number }
export interface WorkspaceListing { files: WorkspaceFile[]; truncated: boolean; count: number }

const running = new Map<string, Promise<WorkspaceListing>>();

async function readIndex(base: string): Promise<WorkspaceListing> {
  const walk = await walkFiles(base, { maxEntries: MAX_VISITED_ENTRIES, maxFiles: MAX_INDEX_FILES });
  const sized = await mapLimit(walk.files, 32, async ({ path, absolute }) => {
    const info = await stat(absolute).catch(() => null);
    return info ? { path, size: info.size } : null;
  });
  const files = sized.filter((file): file is WorkspaceFile => file !== null).sort((a, b) => compareCodePoints(a.path, b.path));
  return { files, truncated: walk.truncated, count: files.length };
}

/** The files under `root`, nearest to it first when there are too many. Requests that arrive meanwhile share one walk. */
export function workspaceIndex(root: string): Promise<WorkspaceListing> {
  const base = realish(root);
  let job = running.get(base);
  if (!job) {
    job = readIndex(base).finally(() => { running.delete(base); });
    running.set(base, job);
  }
  return job;
}

export interface FolderEntry { name: string; kind: "folder" | "file"; /** Left out of the index and of searches. */ ignored?: true }
export interface FolderListing { path: string; entries: FolderEntry[]; truncated: boolean }

const order = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** One folder of the workspace, given by its path with forward slashes; "" is the workspace itself. */
export async function workspaceFolder(root: string, path: string): Promise<FolderListing> {
  const parts = path === "" ? [] : path.split("/");
  if (path.length > 1024 || parts.some((part) => !part || part === "." || part === "..")) throw new PyValueError("path must be a relative workspace path");
  const base = realish(root), folder = parts.length ? pathIn(root, path) : base;
  const excluded = parts.some((part) => DEFAULT_EXCLUDED_DIRS.has(part)), rules = await ignoreRulesFor(base, path);
  const entries: FolderEntry[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    let isFolder = entry.isDirectory(), isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      const target = await realpath(join(folder, entry.name)).catch(() => null), info = target && isWithin(target, base) ? await stat(target).catch(() => null) : null;
      isFolder = info?.isDirectory() ?? false; isFile = info?.isFile() ?? false;
    }
    if (!isFolder && !isFile || isFolder && VCS_DIRS.has(entry.name)) continue;
    const ignored = excluded || isFolder && DEFAULT_EXCLUDED_DIRS.has(entry.name) || rules.ignores([...parts, entry.name].join("/"), isFolder);
    entries.push({ name: entry.name, kind: isFolder ? "folder" : "file", ...ignored ? { ignored: true as const } : {} });
  }
  entries.sort((a, b) => a.kind === b.kind ? order.compare(a.name, b.name) || compareCodePoints(a.name, b.name) : a.kind === "folder" ? -1 : 1);
  return { path, entries: entries.slice(0, MAX_FOLDER_ENTRIES), truncated: entries.length > MAX_FOLDER_ENTRIES };
}
