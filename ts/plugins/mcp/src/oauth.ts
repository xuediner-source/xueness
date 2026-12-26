/**
 * MCP OAuth authorization-code/PKCE (Python `bundled_plugins/mcp/oauth.py`).
 *
 * Tokens stay in `<state>/mcp-oauth/<id>.json`. Status never returns them.
 * The one-time verifier is consumed before the token POST.
 */
import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDict, pyDecodeUtf8, pyEncodeUtf8, pyJsonDumps, pyJsonLoads } from "@xueness/contracts";
import { exists, fsyncDirectory, isLink, mkstemp, protectPrivateFile, replaceFile, writeAll } from "@xueness/sessions";
import { assertSafeOAuthEndpoint, mergeOauthConfig, oauthClientAuth, oauthResource, readCappedBytes, revokeToken, type ResolvedOauth } from "./oauth-discovery.ts";
import type { Row } from "./names.ts";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const locks = new Map<string, Promise<void>>();

function refuse(message: string): never {
  throw new Error(message);
}

function pyTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === 0 || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  if (typeof value === "number") return value !== 0;
  return true;
}

/** `urllib.parse.quote_plus` (UTF-8, no safe characters, space as `+`). */
function quotePlus(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%20/g, "+");
}

function urlencode(params: readonly (readonly [string, string])[]): string {
  return params.map(([key, value]) => `${quotePlus(key)}=${quotePlus(value)}`).join("&");
}

function tokenUrlsafe(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

function oauthPath(state: string, sid: string): string {
  if (!ID.test(sid)) refuse("invalid OAuth server id");
  if (isLink(state)) refuse("OAuth state root cannot be a symlink, junction, or reparse point");
  const directory = join(state, "mcp-oauth");
  if (isLink(directory)) refuse("OAuth directory cannot be a symlink, junction, or reparse point");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (isLink(directory)) refuse("OAuth directory cannot be a symlink, junction, or reparse point");
  const path = join(directory, `${sid}.json`);
  if (isLink(path)) refuse("OAuth state cannot be a symlink, junction, or reparse point");
  return path;
}

function writePrivate(path: string, item: Row): void {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const temp = mkstemp(parent, ".resource-");
  try {
    try {
      protectPrivateFile(temp.fd);
      writeAll(temp.fd, pyEncodeUtf8(pyJsonDumps(item, { ensureAscii: false, indent: 2 })));
      fsyncSync(temp.fd);
    } finally { closeSync(temp.fd); }
    replaceFile(temp.path, path);
  } finally { if (exists(temp.path)) unlinkSync(temp.path); }
  try { fsyncDirectory(parent); } catch { /* a failed directory fsync does not roll the replace back */ }
}

function readOauth(state: string, sid: string): Row {
  let raw: Buffer;
  try { raw = readFileSync(oauthPath(state, sid)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
  if (raw.length > 32768) refuse("OAuth state too large");
  const row = pyJsonLoads(pyDecodeUtf8(raw));
  if (!isDict(row)) refuse("invalid OAuth state");
  return row;
}

async function locked<T>(state: string, sid: string, body: () => Promise<T>): Promise<T> {
  const key = `${state}\0${sid}`;
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  locks.set(key, tail);
  await previous.catch(() => {});
  try { return await body(); }
  finally { release(); if (locks.get(key) === tail) locks.delete(key); }
}

export function oauthStatus(state: string, sid: string): Row {
  const row = readOauth(state, sid);
  const pendingUntil = typeof row.pending_until === "number" ? row.pending_until : 0;
  return { authorized: pyTruthy(row.access_token), expiresAt: "expires_at" in row ? row.expires_at : null, pending: pendingUntil > Date.now() / 1000 };
}

export async function oauthBegin(state: string, server: Row): Promise<Row> {
  const config = mergeOauthConfig(state, server);
  const sid = server.id;
  if (typeof sid !== "string") refuse("invalid OAuth server id");
  const verifier = tokenUrlsafe(48);
  const nonce = tokenUrlsafe(32);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  await locked(state, sid, async () => {
    const existing = readOauth(state, sid);
    writePrivate(oauthPath(state, sid), { ...existing, verifier, state: nonce, pending_until: Date.now() / 1000 + 600 });
  });
  const resource = oauthResource(server);
  if (resource === null) refuse("invalid OAuth endpoint");
  const params: (readonly [string, string])[] = [
    ["response_type", "code"], ["client_id", config.clientId], ["redirect_uri", config.redirectUri],
    ["code_challenge", challenge], ["code_challenge_method", "S256"], ["state", nonce], ["resource", resource],
  ];
  if (config.scope) params.push(["scope", config.scope.slice(0, 2000)]);
  return { authorizationUrl: `${config.authorizationEndpoint}?${urlencode(params)}`, state: nonce, expiresIn: 600 };
}

async function tokenPost(config: ResolvedOauth, params: (readonly [string, string])[]): Promise<Row> {
  try {
    await assertSafeOAuthEndpoint(config.tokenEndpoint, config.allowLoopback === true);
    const auth = oauthClientAuth(config.clientId, config.clientSecret, config.tokenEndpointAuthMethod, params);
    const response = await fetch(config.tokenEndpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", ...auth.headers },
      body: urlencode(auth.params),
    });
    if (!response.ok) { await response.body?.cancel().catch(() => {}); refuse("OAuth token exchange failed (details suppressed)"); }
    const raw = await readCappedBytes(response, 32768);
    const row = pyJsonLoads(pyDecodeUtf8(raw));
    if (!isDict(row)) refuse("invalid OAuth token");
    const token = row.access_token;
    const kind = row.token_type === undefined ? "Bearer" : row.token_type;
    if (typeof token !== "string" || !token || token.length > 16000 || token.includes("\r") || token.includes("\n") || String(kind).toLowerCase() !== "bearer") refuse("invalid OAuth token");
    const duration = row.expires_in === undefined ? 3600 : row.expires_in;
    if (typeof duration !== "number" || duration <= 0 || duration > 365 * 86400) refuse("invalid OAuth expiration");
    const refresh = row.refresh_token;
    if (refresh !== undefined && refresh !== null && (typeof refresh !== "string" || refresh.length > 16000)) refuse("invalid refresh token");
    return { access_token: token, refresh_token: typeof refresh === "string" ? refresh : null, expires_at: Date.now() / 1000 + duration };
  } catch {
    // Python `_post` turns every failure, including its own ValueError, into this one string.
    refuse("OAuth token exchange failed (details suppressed)");
  }
}

export async function oauthFinish(state: string, server: Row, code: unknown, nonce: unknown): Promise<Row> {
  const config = mergeOauthConfig(state, server);
  const sid = server.id;
  const resource = oauthResource(server);
  if (typeof sid !== "string" || resource === null) refuse("invalid OAuth server id");
  if (typeof code !== "string" || !code || code.length > 4000 || typeof nonce !== "string") refuse("code and state required");
  const verifier = await locked(state, sid, async () => {
    const row = readOauth(state, sid);
    const pending = typeof row.pending_until === "number" ? row.pending_until : 0;
    const stored = typeof row.state === "string" ? row.state : "";
    const storedBytes = Buffer.from(stored, "utf8");
    const nonceBytes = Buffer.from(nonce, "utf8");
    const same = storedBytes.length > 0 && storedBytes.length === nonceBytes.length && timingSafeEqual(storedBytes, nonceBytes);
    if (pending < Date.now() / 1000 || !same) refuse("OAuth state expired or mismatched");
    if (typeof row.verifier !== "string") refuse("OAuth state expired or mismatched");
    const consumed = row.verifier;
    const preserved: Row = { ...row };
    delete preserved.verifier;
    delete preserved.state;
    delete preserved.pending_until;
    writePrivate(oauthPath(state, sid), preserved);
    return consumed;
  });
  const token = await tokenPost(config, [
    ["grant_type", "authorization_code"], ["code", code],
    ["redirect_uri", config.redirectUri], ["code_verifier", verifier], ["resource", resource],
  ]);
  token.revocation_endpoint = config.revocationEndpoint;
  await locked(state, sid, async () => { writePrivate(oauthPath(state, sid), token); });
  return oauthStatus(state, sid);
}

export async function oauthBearer(state: string, server: Row): Promise<string> {
  const config = mergeOauthConfig(state, server);
  const sid = server.id;
  const resource = oauthResource(server);
  if (typeof sid !== "string" || resource === null) refuse("OAuth authorization required");
  return locked(state, sid, async () => {
    let row = readOauth(state, sid);
    if (typeof row.access_token !== "string" || !row.access_token) refuse("OAuth authorization required");
    const expires = typeof row.expires_at === "number" ? row.expires_at : 0;
    if (expires <= Date.now() / 1000 + 30) {
      if (typeof row.refresh_token !== "string" || !row.refresh_token) refuse("OAuth authorization expired");
      const token = await tokenPost(config, [
        ["grant_type", "refresh_token"], ["refresh_token", row.refresh_token], ["resource", resource],
      ]);
      token.refresh_token = typeof token.refresh_token === "string" && token.refresh_token ? token.refresh_token : row.refresh_token;
      token.revocation_endpoint = config.revocationEndpoint;
      writePrivate(oauthPath(state, sid), token);
      row = token;
    }
    return String(row.access_token);
  });
}

/** RFC 7009 best-effort server-side revocation, then the local state is gone either way. */
export async function oauthRevoke(state: string, sid: string, server?: Row): Promise<Row> {
  const pending = await locked(state, sid, async () => {
    const row = readOauth(state, sid);
    const token = typeof row.refresh_token === "string" && row.refresh_token ? row.refresh_token
      : typeof row.access_token === "string" && row.access_token ? row.access_token : null;
    const cfg = server ? safeConfig(state, server, sid) : null;
    const endpoint = typeof row.revocation_endpoint === "string" && row.revocation_endpoint
      ? row.revocation_endpoint : cfg?.revocationEndpoint ?? null;
    writePrivate(oauthPath(state, sid), {});
    return { token, endpoint, cfg };
  });
  if (pending.endpoint && pending.token) {
    await revokeToken(
      pending.endpoint,
      [pending.token],
      pending.cfg?.clientId ?? null,
      { allowLoopback: pending.cfg?.allowLoopback === true || server?.allowLoopbackHttp === true },
      pending.cfg?.clientSecret ?? null,
      pending.cfg?.tokenEndpointAuthMethod ?? null,
    ).catch(() => {});
  }
  return oauthStatus(state, sid);
}

function safeConfig(state: string, server: Row, sid: string): ResolvedOauth | null {
  try { return mergeOauthConfig(state, { ...server, id: sid }); } catch { return null; }
}

/** Python `mcp_http._headers`: a truthy `oauth` object replaces Authorization. */
export async function oauthAuthorization(server: Row): Promise<string | null> {
  if (!pyTruthy(server.oauth)) return null;
  if (typeof server._state_dir !== "string") refuse("OAuth authorization required");
  return `Bearer ${await oauthBearer(server._state_dir, server)}`;
}
