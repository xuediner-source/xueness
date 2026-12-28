/**
 * A model service the user typed in for one feature (image reading, the tool-call judge): address,
 * protocol and model name live in that feature's settings file, the key apart from them in
 * `endpoint-key.json`, bound to the address it was entered for and never shown again.
 *
 * Shared because both features store and read it the same way; asking the service is the host's work.
 */
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { isDict, pyJsonDumps, pyJsonLoads } from "@xueness/contracts";
import { protectPrivateFile } from "./journal-fs.ts";
import { guardedRead, settingsText } from "./state-guard.ts";

/** Spoken by every feature that asks a chat model; a feature that knows more names them itself. */
export const MODEL_PROTOCOLS: readonly string[] = ["openai", "anthropic"];
export interface ModelEndpoint { protocol: string; baseUrl: string; model: string }
/** A settings value the user or the page has to correct; features derive their own error from it. */
export class EndpointSettingsError extends Error { override name = "EndpointSettingsError"; }

const MAX_BYTES = 16 * 1024;
const MAX_KEY = 4096;
const keyPath = (directory: string): string => join(directory, "endpoint-key.json");

export const isLoopbackHost = (host: string): boolean => /^(?:127(?:\.\d{1,3}){3}|\[::1\])$/u.test(host);
/** HTTPS, or HTTP to this computer; people paste the full request address or `localhost`, so both are understood. */
export function normalizeBaseUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 2000) throw new EndpointSettingsError("请填写接口地址。");
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new EndpointSettingsError("接口地址不完整，应像 https://example.com/v1 这样。"); }
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  if (url.username || url.password || url.search || url.hash) throw new EndpointSettingsError("接口地址里不能带账号、参数或 #，密钥请填在密钥一栏。");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) throw new EndpointSettingsError("接口地址要用 https；只有本机（127.0.0.1）可以用 http。");
  return (url.origin + url.pathname).replace(/\/+$/u, "").replace(/\/(?:chat\/completions|messages)$/u, "");
}

export function normalizeEndpoint(value: unknown, protocols: readonly string[] = MODEL_PROTOCOLS): ModelEndpoint | null {
  if (value === null || value === undefined) return null;
  if (!isDict(value)) throw new EndpointSettingsError("endpoint must be an object or null");
  const protocol = value.protocol ?? "openai";
  if (typeof protocol !== "string" || !protocols.includes(protocol)) throw new EndpointSettingsError(`endpoint.protocol must be one of ${protocols.join(", ")}`);
  if (typeof value.model !== "string" || !value.model.trim() || value.model.length > 200) throw new EndpointSettingsError("请填写模型名。");
  return { protocol, baseUrl: normalizeBaseUrl(value.baseUrl), model: value.model.trim() };
}

/** A small settings file, or null when it does not exist. A link or an oversized file is refused. */
export function readSettingsFile(path: string): unknown {
  let stat;
  try { stat = lstatSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  if (!stat.isFile()) throw new EndpointSettingsError("the settings must be a regular file");
  if (stat.size > MAX_BYTES) throw new EndpointSettingsError("the settings file is too large");
  return pyJsonLoads(settingsText(readFileSync(path)));
}
/** Settings of one plugin for `normalize`, or null when there are none. A field of another version of the app is left out. */
export function guardedSettings<T>(stateDir: string, file: string, fields: ReadonlySet<string>, normalize: (stored: unknown) => T): T | null {
  return guardedRead(stateDir, file, () => {
    const stored = readSettingsFile(join(stateDir, ...file.split("/")));
    return stored === null ? null : normalize(isDict(stored) ? Object.fromEntries(Object.entries(stored).filter(([key]) => fields.has(key))) : stored);
  });
}

/** Owner-only and atomic: the file is protected before the first byte is written. */
export function writeSettingsFile(directory: string, path: string, value: unknown): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (lstatSync(directory).isSymbolicLink()) throw new EndpointSettingsError("the settings directory must not be a link");
  const temporary = join(directory, `.settings-${process.pid}-${Date.now()}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try { protectPrivateFile(fd); writeSync(fd, pyJsonDumps(value, { indent: 2, sortKeys: true })); fsyncSync(fd); }
  finally { closeSync(fd); }
  try { renameSync(temporary, path); }
  catch (error) { rmSync(temporary, { force: true }); throw error; }
}

/** The stored key, only for the address it was entered for. */
export function endpointKey(directory: string, baseUrl: string): string {
  try {
    const stored = readSettingsFile(keyPath(directory));
    return isDict(stored) && typeof stored.key === "string" && stored.origin === new URL(baseUrl).origin ? stored.key : "";
  } catch { return ""; }
}

/** `apiKey` of a submitted patch: text, null to remove it, undefined to keep the stored one. */
export function checkEndpointKey(apiKey: unknown): asserts apiKey is string | null | undefined {
  if (apiKey !== undefined && apiKey !== null && (typeof apiKey !== "string" || apiKey.length > MAX_KEY || /[\r\n\0]/u.test(apiKey.trim()))) throw new EndpointSettingsError("密钥格式不对。");
}
/** Stores, keeps or removes the key that belongs to `endpoint`; without an endpoint nothing is kept. */
export function saveEndpointKey(directory: string, endpoint: ModelEndpoint | null, apiKey: string | null | undefined): void {
  if (typeof apiKey === "string" && apiKey.trim()) {
    if (!endpoint) throw new EndpointSettingsError("请先填写接口地址和模型名。");
    writeSettingsFile(directory, keyPath(directory), { origin: new URL(endpoint.baseUrl).origin, key: apiKey.trim() });
  } else if (apiKey === null || !endpoint) rmSync(keyPath(directory), { force: true });
}

/** What a settings page may see: never the key, only whether one is stored for this address. */
export function publicEndpoint(directory: string, endpoint: ModelEndpoint | null): (ModelEndpoint & { hasKey: boolean }) | null {
  return endpoint ? { ...endpoint, hasKey: !!endpointKey(directory, endpoint.baseUrl) } : null;
}

/** Failures the host can name before or instead of an HTTP status. */
export const ENDPOINT_KEY_MISSING = "endpoint_key_missing", ENDPOINT_UNREACHABLE = "endpoint_unreachable", ENDPOINT_UNREADABLE = "endpoint_unreadable";
export interface Refusal { status: number | null; reason: string | null; code: unknown }
/** What the host kept of a refusal: its status, the service's own words (one redacted line) or a named cause. */
export function refusalOf(error: unknown): Refusal {
  const row = (typeof error === "object" && error !== null ? error : {}) as { status?: unknown; reason?: unknown; code?: unknown };
  return { status: typeof row.status === "number" ? row.status : null, reason: typeof row.reason === "string" && row.reason ? row.reason : null, code: row.code };
}

export type RefusalKind = "key_missing" | "timeout" | "denied" | "not_found" | "rejected" | "limited" | "unreadable" | "failed" | "unreachable";
/** The kind of a failed test, its status and the service's own words: what a page needs to say it in its own language. */
export function refusalFacts(error: unknown): { kind: RefusalKind; status: number | null; reason: string | null } {
  const { status, reason, code } = refusalOf(error);
  const kind: RefusalKind = code === ENDPOINT_KEY_MISSING ? "key_missing" : (error as Error | null)?.name === "TimeoutError" ? "timeout" : status === 401 || status === 403 ? "denied" : status === 404 ? "not_found"
    : status === 400 || status === 415 || status === 422 ? "rejected" : status === 429 ? "limited" : code === ENDPOINT_UNREADABLE ? "unreadable" : status !== null ? "failed" : "unreachable";
  return { kind, status, reason: kind === "denied" ? null : reason };
}

/** One sentence for a settings page about a test that failed; `rejected` is added when the service did not take the request itself. */
export function refusalText(error: unknown, rejected = ""): string {
  const { kind, status, reason } = refusalFacts(error);
  const text: Record<RefusalKind, string> = {
    key_missing: "还没有保存这个地址的密钥，请在密钥一栏填写后保存。", timeout: "等了太久没有回答。请检查地址，或确认本机模型已经启动。",
    denied: "接口拒绝了这个密钥，请检查密钥和模型权限。", not_found: "找不到这个地址或模型，请检查接口地址和模型名。",
    rejected: `接口不接受这个请求（HTTP ${status}）${rejected}。`, limited: "接口说请求太多或额度用完了，稍后再试。",
    unreadable: "这个地址有回应，但不是模型接口该有的回答。请检查地址和协议是否填对。", failed: `接口出错了（HTTP ${status}）。`, unreachable: "连不上这个接口，请检查地址和网络。",
  };
  return text[kind] + (reason ? `接口的说明：「${reason}」` : "");
}
