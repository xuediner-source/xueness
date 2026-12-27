/**
 * Files HTTP surface: directory browsing plus session file list and preview.
 *
 * Session reads are GET `/api/sessions/<sid>/files` (the index), `/folder`
 * (one level of it) and `/file`, for a lowercase 32-hex id. Other verbs
 * return null (not 405) so the front door proxies them. Directory GET and
 * POST are owned; other directory verbs are not. `/api/home` is not owned.
 */
import { isPyOSError, isPyValueError, pyExceptionName, realish } from "@xueness/sessions";
import { dispatchDirectory, type DirectoryHttpOptions, type DirectoryReply } from "./directory-http.ts";
import { isWithin, resolveRoots } from "./directory-level.ts";
import { BINARY_PREVIEW_SUFFIXES, isBlockedUncOrDevicePath, previewSuffix, workspaceBinaryPreview, WorkspacePermissionError, workspacePreview, type OfficePreview } from "./preview.ts";
import { fileContent, mediaFacts } from "./file-content.ts";
import { workspaceFolder, workspaceIndex } from "./listing.ts";

const SID = /^[0-9a-f]{32}$/u;
/** A caller that shows the file itself may ask for more than the short default. */
const MAX_REQUESTED_PREVIEW = 512_000;
const previewLimit = (value: unknown): number | undefined => typeof value === "string" && /^\d{1,6}$/.test(value) && Number(value) > 0 ? Math.min(Number(value), MAX_REQUESTED_PREVIEW) : undefined;
const OFFICE_PREVIEW_SUFFIXES = new Set([".docx", ".xlsx", ".pptx"]);
export const FILES_HTTP_ROUTES = Object.freeze([
  "GET /api/system",
  "GET /api/directory",
  "POST /api/directory",
  "GET /api/sessions/:id/files",
  "GET /api/sessions/:id/file",
  "GET /api/sessions/:id/folder",
  "GET /api/sessions/:id/file-content",
]);

export interface LoadedSession {
  id: string;
  root: string;
  remote_connection?: unknown;
  permission_mode?: unknown;
  mode?: unknown;
}
export interface FilesHttpOptions extends DirectoryHttpOptions {
  enabled?: (id: string) => boolean;
  /** `None` (and `OSError` / `ValueError` from `store.load`) is 404. */
  loadSession?: (sid: string) => Promise<LoadedSession | null> | LoadedSession | null;
  store?: { load(sid: string): Promise<LoadedSession> };
  validateSession?: (session: LoadedSession) => Promise<void> | void;
  officePreview?: OfficePreview;
}

type Reply = DirectoryReply;

function verbOf(method: string): string {
  return typeof method === "string" ? method.toUpperCase() : "";
}

/** True only for routes this plugin answers. Unsupported verbs are not owned. */
export function ownsFilesRoute(method: string, parts: readonly string[]): boolean {
  const verb = verbOf(method);
  if (parts[0] !== "api") return false;
  if (parts.length === 2 && parts[1] === "system") return verb === "GET";
  if (parts.length === 2 && parts[1] === "directory") return verb === "GET" || verb === "POST";
  return verb === "GET" && parts.length === 4 && parts[1] === "sessions" && SID.test(parts[2] ?? "") && ["files", "file", "folder", "file-content"].includes(parts[3]!);
}

function disabled(): Reply {
  return [403, { error: "plugin disabled or dependency unavailable: files", plugin: "files" }];
}

function queryFirst(query: Record<string, unknown> | null | undefined, key: string): unknown {
  if (!query || typeof query !== "object" || !Object.hasOwn(query, key)) return null;
  const value = query[key];
  return Array.isArray(value) ? value.length ? value[0] : null : value;
}

/** Why a file cannot be shown, for the reasons a person can do something about. */
const PREVIEW_REASONS: Readonly<Record<string, string>> = {
  "not a file": "file_missing", "binary file": "binary_file", "file too large": "file_too_large",
  "invalid or oversized Office document": "office_unreadable",
};
function previewFailure(error: unknown): Reply {
  if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return [404, { error: "cannot preview file", code: "file_missing" }];
  // PermissionError is an OSError; it must win so a jail miss is not "cannot preview".
  if (pyExceptionName(error) === "PermissionError") return [400, { error: "path outside workspace", ...error instanceof WorkspacePermissionError ? { code: "outside_workspace" } : {} }];
  if (!isPyOSError(error) && !isPyValueError(error)) throw error;
  const code = pyExceptionName(error) === "UnicodeDecodeError" ? "binary_file" : error instanceof Error ? PREVIEW_REASONS[error.message] : undefined;
  return [400, { error: "cannot preview file", ...code ? { code } : {} }];
}

export function createFilesHttp(options: FilesHttpOptions = {}) {
  const enabled = options.enabled ?? (() => true);
  const owns = (method: string, parts: readonly string[]): boolean => ownsFilesRoute(method, parts);

  async function load(sid: string): Promise<LoadedSession | null> {
    if (!options.loadSession && !options.store) throw new Error("files HTTP has no session loader");
    try {
      const session = options.loadSession ? await options.loadSession(sid) : await options.store!.load(sid);
      return session ?? null;
    } catch (error) {
      if (isPyOSError(error) || isPyValueError(error)) return null;
      throw error;
    }
  }

  async function validateWorkspace(session: LoadedSession): Promise<Reply | null> {
    if (options.validateSession) {
      try {
        await options.validateSession(session);
      } catch (error) {
        if (isPyOSError(error) || isPyValueError(error)) return [403, { error: "workspace root not permitted" }];
        throw error;
      }
    } else if (options.allowedRoots) {
      if (typeof session.root !== "string" || !session.root || isBlockedUncOrDevicePath(session.root)) {
        return [403, { error: "workspace root not permitted" }];
      }
      try {
        const permitted = resolveRoots(options.allowedRoots());
        const target = realish(session.root);
        if (!permitted.some((root) => isWithin(target, root))) return [403, { error: "workspace root not permitted" }];
      } catch {
        return [403, { error: "workspace root not permitted" }];
      }
    }
    if (typeof session.root !== "string" || !session.root || isBlockedUncOrDevicePath(session.root)) {
      return [403, { error: "workspace root not permitted" }];
    }
    return null;
  }

  async function sessionRoute(parts: readonly string[], query: Record<string, unknown> | null, range?: string): Promise<Reply> {
    if (!enabled("sessions")) return [403, { error: "plugin disabled or dependency unavailable: sessions", plugin: "sessions" }];
    const session = await load(parts[2]!);
    if (!session) return [404, { error: "session not found" }];
    const workspaceError = await validateWorkspace(session);
    if (workspaceError) return workspaceError;
    if (session.remote_connection != null) return [409, { error: "Remote session files are unavailable" }];
    const relative = queryFirst(query, "path");
    const path = typeof relative === "string" ? relative : "";
    if (parts[3] === "file-content" || parts[3] === "file" && queryFirst(query, "media") === "1") {
      try {
        if (parts[3] === "file-content") return await fileContent(session.root, path.trim(), range);
        const facts = await mediaFacts(session.root, path.trim());
        if (facts) return [200, { id: session.id, ...facts }];
      } catch (error) { return previewFailure(error); }
    }
    if (parts[3] !== "file") {
      try { return [200, { id: session.id, ...await (parts[3] === "files" ? workspaceIndex(session.root) : workspaceFolder(session.root, path)) }]; } catch (error) {
        if (error instanceof WorkspacePermissionError) return [400, { error: "path outside workspace", code: "outside_workspace" }];
        if (isPyOSError(error) || isPyValueError(error)) return [400, { error: "cannot list workspace" }];
        throw error;
      }
    }
    // Office documents are rendered by the office plugin and stay closed while it is off.
    if (OFFICE_PREVIEW_SUFFIXES.has(previewSuffix(path)) && !enabled("office")) return [403, { error: "plugin disabled or dependency unavailable: office", plugin: "office" }];
    try {
      const preview = previewSuffix(path) in BINARY_PREVIEW_SUFFIXES
        ? workspaceBinaryPreview(session.root, path, options.officePreview)
        : workspacePreview(session.root, path, previewLimit(queryFirst(query, "limit")));
      return [200, { id: session.id, ...preview }];
    } catch (error) {
      return previewFailure(error);
    }
  }

  return {
    routes: FILES_HTTP_ROUTES,
    owns,
    async dispatch(method: string, parts: readonly string[], query: Record<string, unknown> | null = null, data: unknown = null, request: { range?: string } = {}): Promise<Reply | null> {
      if (!owns(method, parts)) return null;
      if (!enabled("files")) return disabled();
      if (parts[1] === "sessions") return sessionRoute(parts, query, request.range);
      return dispatchDirectory(method, parts, query, data, options);
    },
  };
}
