/**
 * `src/app.ts:42` in a reply is a place, not just text. This finds such
 * references and says which workspace file each one means; what opening one
 * does is up to whoever provides the context.
 */
import { createContext } from "react";

export type FileReference = { path: string; line?: number; endLine?: number };
export type FileReferenceHost = {
  /** The file this reference means in the current workspace, or null when it is not one. */
  resolve: (reference: FileReference) => FileReference | null;
  open: (target: FileReference) => void;
  /** Shows a file that is no file of the workspace, or no longer the same: what was sent with a message. */
  show?: (name: string, file: import('./FileView').ShownFile) => void;
  /** The address of a picture in the workspace, for a reply that shows it. */
  picture?: (path: string) => string;
};

/** Null outside a conversation with a workspace: references then stay plain text. */
export const FileReferenceContext = createContext<FileReferenceHost | null>(null);

const PLACE = /^(.+?)(?::(\d{1,7})(?::\d{1,6})?(?:\s?[-–]\s?(\d{1,7}))?|#L(\d{1,7})(?:C\d+)?(?:-L?(\d{1,7}))?)?$/u;
const EXTENSION = /\.([A-Za-z][A-Za-z0-9]{0,9})$/u;
const BARE_NAMES = /^(?:Dockerfile|Makefile|Procfile|Gemfile|Rakefile|LICENSE|CODEOWNERS|\.[a-z][\w.-]{1,30})$/u;
/** `example.com` and `Array.map` have a dot too; without a folder or a line only real source names count. */
const KNOWN = /\.(?:[cm]?[jt]sx?|json[c5]?|py|rs|go|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|rb|php|lua|sh|bash|zsh|ps1|psm1|bat|cmd|sql|vue|svelte|astro|css|scss|less|html?|md|mdx|txt|rst|csv|tsv|ya?ml|toml|ini|cfg|conf|xml|svg|png|jpe?g|gif|webp|avif|bmp|ico|pdf|docx|xlsx|pptx|doc|xls|ppt|mp3|wav|ogg|m4a|flac|mp4|webm|mov|zip|lock|env|gradle|proto|graphql|tf|ipynb|log|diff|patch)$/iu;

export function parseFileReference(text: string): FileReference | null {
  const value = text.trim();
  if (!value || value.length > 400 || /[\n\r\t"'`<>|*?]/u.test(value) || /^[a-z][a-z0-9+.-]{2,}:\/\//iu.test(value)) return null;
  const match = PLACE.exec(value);
  if (!match) return null;
  const path = match[1]!.replaceAll("\\", "/"), first = Number(match[2] ?? match[4] ?? 0), last = Number(match[3] ?? match[5] ?? 0);
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (!name || /[(){}[\]=;,]/u.test(name) && !/^[\w.@+()[\]-]+$/u.test(name) || !(EXTENSION.test(name) || BARE_NAMES.test(name))) return null;
  const drive = /^[A-Za-z]:\//u.test(path);
  if (!drive && path.includes(":") || /(?:^|\/)\.\.\.(?:\/|$)/u.test(path)) return null;
  // Spaces are fine in a real path but make ordinary prose look like one.
  if (/\s/u.test(path) && !(path.includes("/") && KNOWN.test(name))) return null;
  if (!first && !path.includes("/") && !KNOWN.test(name) && !BARE_NAMES.test(name)) return null;
  return { path, ...first ? { line: first, ...last > first ? { endLine: last } : {} } : {} };
}

/** The path inside the workspace of a full path, or null when it lies elsewhere. */
export function pathInWorkspace(root: string | null | undefined, full: string): string | null {
  const base = (root ?? "").replaceAll("\\", "/").replace(/\/+$/u, ""), path = full.replaceAll("\\", "/"), fold = (value: string): string => /^[A-Za-z]:/u.test(base) ? value.toLowerCase() : value;
  return base && fold(path).startsWith(`${fold(base)}/`) ? path.slice(base.length + 1) : null;
}

/** The listing by file name, made once per listing: a long conversation asks about every place it mentions. */
const indexes = new WeakMap<readonly string[], Map<string, string[]>>();
function namesakes(files: readonly string[], name: string): readonly string[] {
  let index = indexes.get(files);
  if (!index) {
    index = new Map();
    for (const file of files) {
      const key = file.slice(file.lastIndexOf("/") + 1).toLowerCase(), same = index.get(key);
      if (same) same.push(file); else index.set(key, [file]);
    }
    indexes.set(files, index);
  }
  return index.get(name.toLowerCase()) ?? [];
}

/**
 * The workspace file a reference names. `files` is the workspace listing, which
 * can be cut short: a path with a folder or a line is trusted without it, a bare
 * name only when exactly one listed file carries it.
 */
export function resolveFileReference(reference: FileReference, root: string | null | undefined, files: readonly string[]): FileReference | null {
  const base = (root ?? "").replaceAll("\\", "/").replace(/\/+$/u, ""), windows = /^[A-Za-z]:/u.test(base);
  const fold = (value: string): string => windows ? value.toLowerCase() : value;
  let path = reference.path;
  if (/^(?:[A-Za-z]:)?\//u.test(path)) {
    if (!base || !fold(path).startsWith(`${fold(base)}/`)) return null;
    path = path.slice(base.length + 1);
  }
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") { if (!parts.pop()) return null; continue; }
    parts.push(part);
  }
  path = parts.join("/");
  if (!path) return null;
  const candidates = namesakes(files, parts.at(-1)!), exact = candidates.find((file) => fold(file) === fold(path));
  if (exact) return { ...reference, path: exact };
  const ending = candidates.filter((file) => fold(file).endsWith(`/${fold(path)}`));
  if (ending.length === 1) return { ...reference, path: ending[0]! };
  return ending.length === 0 && (path.includes("/") || reference.line) ? { ...reference, path } : null;
}

export const referenceLabel = ({ path, line, endLine }: FileReference): string => line ? `${path}:${line}${endLine ? `-${endLine}` : ""}` : path;
