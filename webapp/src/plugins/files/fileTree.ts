/** What the file tree shows, worked out from the folders read so far. */
import { fuzzyFilter } from "../../xuenessFuzzy";
import type { FolderListing } from "../../xuenessWorkbench";

/** One folder: its last listing stays on screen while it is read again. */
export type FolderState = { listing: FolderListing | null; error: string };
export type TreeState = { folders: ReadonlyMap<string, FolderState>; open: ReadonlySet<string> };
export type TreeEntry = { kind: "folder" | "file"; path: string; name: string; depth: number; ignored: boolean; open: boolean };
/** A line that stands in for entries: still reading, unreadable, nothing there, or too many to show. */
export type TreeNote = { kind: "loading" | "error" | "empty" | "more"; path: string; depth: number; error: string };
export type TreeRow = TreeEntry | TreeNote;

export const isEntry = (row: TreeRow): row is TreeEntry => row.kind === "folder" || row.kind === "file";
export const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** `a/b/c.ts` lies in `a` and `a/b`. */
export function foldersAbove(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(1).map((_, at) => parts.slice(0, at + 1).join("/"));
}

export function treeRows({ folders, open }: TreeState, at = "", depth = 1): TreeRow[] {
  const state = folders.get(at), listing = state?.listing;
  if (!listing) return [{ kind: state?.error ? "error" : "loading", path: at, depth, error: state?.error ?? "" }];
  const rows: TreeRow[] = [];
  for (const entry of listing.entries) {
    const path = at ? `${at}/${entry.name}` : entry.name, opened = entry.kind === "folder" && open.has(path);
    rows.push({ kind: entry.kind, path, name: entry.name, depth, ignored: entry.ignored === true, open: opened });
    if (opened) rows.push(...treeRows({ folders, open }, path, depth + 1));
  }
  if (!rows.length) rows.push({ kind: "empty", path: at, depth, error: "" });
  if (listing.truncated) rows.push({ kind: "more", path: at, depth, error: "" });
  return rows;
}

/** Files by name first, then by path. A single letter would match nearly everything, so it only finds names that begin with it. */
export function rankFiles(needle: string, files: readonly string[], limit: number): string[] {
  const wanted = needle.trim().replaceAll("\\", "/");
  if (!wanted) return [];
  if (wanted.length === 1) return files.filter((path) => fileName(path).toLowerCase().startsWith(wanted.toLowerCase())).slice(0, limit);
  const byName = wanted.includes("/") ? [] : fuzzyFilter([...files], fileName, wanted).filter(({ score }) => score > wanted.length);
  const byPath = fuzzyFilter([...files], (path) => path, wanted).filter(({ score }) => score > wanted.length * 1.5);
  return [...new Set([...byName, ...byPath].map(({ item }) => item))].slice(0, limit);
}
