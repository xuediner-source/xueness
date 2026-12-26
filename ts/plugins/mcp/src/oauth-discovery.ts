/**
 * MCP OAuth 2.1 discovery and dynamic registration (F06.04), plus the token
 * lifecycle helpers the oauth module reuses.
 *
 * Standard interactions: RFC 9728 Protected Resource Metadata
 * (`/.well-known/oauth-protected-resource`) points at authorization servers;
 * RFC 8414 AS Metadata carries the authorization/token/revocation endpoints;
 * RFC 7591 dynamic registration issues a public client id when none is
 * configured; RFC 7009 revocation runs best-effort server-side before the
 * local state is cleared, so a revoked server keeps no usable session.
 * Endpoint URLs are https, with plain http allowed only to loopback (the
 * compatibility port for isolated servers). Discovered endpoints and any
 * registered client credentials live in `<state>/mcp-oauth/<id>.discovery.json`
 * (mode 0600, state dir — secrets never touch the project package); tokens
 * themselves still live in `<state>/mcp-oauth/<id>.json` via `oauth.ts`.
 * `mergeOauthConfig` never touches the network: `oauthBegin`/`oauthFinish`/
 * `oauthBearer` resolve from static config plus that cache only, so the
 * Python-parity begin behavior (same refusals, same messages) is preserved.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { closeSync, fsyncSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, join } from "node:path";
import { isDict, pyDecodeUtf8, pyEncodeUtf8, pyJsonDumps, pyJsonLoads } from "@xueness/contracts";
import { isLoopbackLiteral, pyUrlSplit } from "@xueness/providers";
import { exists, fsyncDirectory, isLink, mkstemp, protectPrivateFile, replaceFile, writeAll } from "@xueness/sessions";
import type { Row } from "./names.ts";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_DOCUMENT = 131_072;
const MAX_AUTH_SERVERS = 8;
const DEFAULT_REDIRECT_URI = "http://127.0.0.1/callback";
const CLIENT_NAME = "xueness-mcp";
/** Python `oauth.LOOPBACK`: the exact redirect hosts plain http accepts. */
const LOOPBACK_NAMES = new Set(["127.0.0.1", "::1", "localhost"]);

export interface DiscoverOptions { fetchImpl?: typeof fetch; timeoutMs?: number; allowLoopback?: boolean }
export interface DiscoveredOauth {
  authorizationServers: string[];
  issuer: string | null;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  registrationEndpoint: string | null;
  scopesSupported: string[] | null;
}
export interface ResolvedOauth {
  clientId: string;
  clientSecret: string | null;
  tokenEndpointAuthMethod?: string | null;
  allowLoopback?: boolean;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  redirectUri: string;
  scope?: string;
  revocationEndpoint: string | null;
  registrationEndpoint: string | null;
  authorizationServers: string[];
}
export interface DiscoverySummary {
  authorizationServers: string[];
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  registrationEndpoint: string | null;
  registered: boolean;
  alreadyConfigured: boolean;
}

function refuse(message: string): never {
  throw new Error(message);
}

function parseV6BigInt(raw: string): bigint | null {
  const parts = raw.split(":");
  if (parts.length < 3) return null;
  if (parts.at(-1)!.includes(".")) {
    const o = parts.pop()!.split(".").map(Number);
    if (o.length !== 4 || o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    parts.push(((o[0]! << 8) | o[1]!).toString(16), ((o[2]! << 8) | o[3]!).toString(16));
  }
  const empty = parts.indexOf("");
  const groups = empty !== -1 ? (() => {
    const head = parts.slice(0, empty).filter(Boolean), tail = parts.slice(empty + 1).filter(Boolean), missing = 8 - head.length - tail.length;
    return missing < 1 ? null : [...head, ...Array<string>(missing).fill("0"), ...tail];
  })() : (parts.length === 8 ? parts : null);
  if (!groups) return null;
  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    value = (value << 16n) | BigInt(`0x${g}`);
  }
  return value;
}

function isBlockedIp(raw: string, allowLoopback: boolean): boolean {
  const bare = raw.replace(/^\[|\]$/g, "").split("%", 1)[0]!;
  const kind = isIP(bare);
  if (kind === 4) {
    const [a, b, c] = bare.split(".").map(Number) as [number, number, number, number];
    if (a === 127) return !allowLoopback;
    return a === 0 || a === 10 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 0 && (c === 0 || c === 2))
      || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100)
      || (a === 203 && b === 0 && c === 113) || a >= 224;
  }
  if (kind === 6) {
    const v = parseV6BigInt(bare);
    if (v === null) return true;
    if (v === 1n) return !allowLoopback;
    if (v >> 32n === 0xffffn) {
      const ip4 = `${Number((v >> 24n) & 0xffn)}.${Number((v >> 16n) & 0xffn)}.${Number((v >> 8n) & 0xffn)}.${Number(v & 0xffn)}`;
      return isBlockedIp(ip4, allowLoopback);
    }
    if (v >> 32n === 0n || v >> 32n === 0xffff0000n || v >> 32n === 0x0064ff9b0000000000000000n) return true;
    if (v >> 80n === 0x0064ff9b0001n || v >> 64n === 0x0100000000000000n || v >> 96n === 0x20010db8n || v >> 112n === 0x2002n) return true;
    if (v >> 121n === 0x7en || v >> 118n === 0x3fan || v >> 118n === 0x3fbn || v >> 120n === 0xffn) return true;
  }
  return false;
}

/**
 * A proxy that takes over the network (TUN mode) answers every name with an address of its own from 198.18.0.0/15 and
 * connects to the real host itself. Such an answer says nothing about the host. It is accepted because every endpoint
 * that is looked up here uses https, whose certificate has to belong to the name.
 */
const isProxyAddress = (address: string): boolean => /^198\.1[89]\./.test(address);

/** The address of a server as an OAuth resource: a key in its query is nobody else's business. */
export const oauthResource = (server: Row): string | null => typeof server.url === "string" && server.url ? server.url.split("?", 1)[0]! : null;

/** https to public hosts, or loopback only when explicitly opted in via `allowLoopback`. */
export function validEndpointUrl(url: unknown, allowLoopback = false): string {
  if (typeof url !== "string" || url.length > 4096) refuse("invalid OAuth endpoint");
  const parts = pyUrlSplit(url);
  if (!parts.hostname || parts.username || parts.password || parts.query || parts.fragment) refuse("invalid OAuth endpoint");
  const host = parts.hostname.toLowerCase().replace(/\.+$/, "");
  const bare = host.replace(/^\[|\]$/g, "");
  const loopback = isLoopbackLiteral(host) || LOOPBACK_NAMES.has(host) || bare === "::1";
  if (loopback) {
    if (!allowLoopback || (parts.scheme !== "https" && parts.scheme !== "http")) refuse("invalid OAuth endpoint");
    return url;
  }
  if (parts.scheme !== "https") refuse("invalid OAuth endpoint");
  if (host === "metadata.google.internal" || host === "metadata.goog" || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) {
    refuse("invalid OAuth endpoint");
  }
  if (isIP(bare) !== 0 && isBlockedIp(bare, false)) refuse("invalid OAuth endpoint");
  return url;
}

export async function assertSafeOAuthEndpoint(url: string, allowLoopback = false): Promise<void> {
  const checked = validEndpointUrl(url, allowLoopback);
  const parts = pyUrlSplit(checked);
  const host = (parts.hostname ?? "").toLowerCase().replace(/\.+$/, "");
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare) !== 0 || LOOPBACK_NAMES.has(host) || isLoopbackLiteral(host)) return;
  let records: { address: string }[];
  try { records = await dnsLookup(bare, { all: true, verbatim: true }); } catch { return; }
  if (records.length && records.every((record) => isProxyAddress(record.address))) return;
  if (records.some((record) => isBlockedIp(record.address, allowLoopback))) refuse("invalid OAuth endpoint");
}

export async function readCappedBytes(response: Response, limit: number): Promise<Buffer> {
  const declared = response.headers?.get?.("content-length");
  if (declared !== null && declared !== undefined && /^\d+$/.test(declared.trim()) && Number(declared.trim()) > limit) {
    await response.body?.cancel().catch(() => {});
    refuse("OAuth response too large");
  }
  if (!response.body) {
    const raw = Buffer.from(await response.arrayBuffer());
    if (raw.length > limit) refuse("OAuth response too large");
    return raw;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) refuse("OAuth response too large");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks, total);
}

function quoteForm(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%20/g, "+");
}

/** RFC 6749 §2.3.1 / RFC 7591 client authentication for token & revocation POSTs. */
export function oauthClientAuth(
  clientId: string | null, clientSecret: string | null, authMethod: string | null | undefined, params: readonly (readonly [string, string])[],
): { headers: Record<string, string>; params: (readonly [string, string])[] } {
  const next = [...params];
  if (!clientId) return { headers: {}, params: next };
  if (clientSecret) {
    if (authMethod === "client_secret_post") { next.push(["client_id", clientId], ["client_secret", clientSecret]); return { headers: {}, params: next }; }
    const basic = Buffer.from(`${quoteForm(clientId)}:${quoteForm(clientSecret)}`, "utf8").toString("base64");
    return { headers: { Authorization: `Basic ${basic}` }, params: next };
  }
  next.push(["client_id", clientId]);
  return { headers: {}, params: next };
}

/** RFC 9728/8414: the well-known path is inserted between host and path. */
export function wellKnownUrl(baseUrl: string, suffix: string, allowLoopback = false): string {
  const parts = pyUrlSplit(validEndpointUrl(baseUrl, allowLoopback));
  const path = (parts.path ?? "").replace(/\/+$/, "");
  const wellKnown = path ? `/.well-known/${suffix}${path}` : `/.well-known/${suffix}`;
  const port = parts.port !== null ? `:${parts.port}` : "";
  return `${parts.scheme}://${parts.hostname}${port}${wellKnown}`;
}

/** One metadata attempt; every transport/status/format failure is `null` so the caller can try the next well-known location. */
async function tryFetchJson(url: string, init: RequestInit, options: DiscoverOptions): Promise<Row | null> {
  const allowLoopback = options.allowLoopback === true;
  if (!options.fetchImpl) {
    try { await assertSafeOAuthEndpoint(url, allowLoopback); } catch { return null; }
  }
  const doFetch = options.fetchImpl ?? fetch;
  const response = await doFetch(url, { redirect: "error", signal: AbortSignal.timeout(options.timeoutMs ?? 10_000), ...init }).catch(() => null);
  if (response === null || !response.ok) { await response?.body?.cancel().catch(() => {}); return null; }
  let raw: Buffer;
  try { raw = await readCappedBytes(response, MAX_DOCUMENT); } catch { return null; }
  try { const row = pyJsonLoads(pyDecodeUtf8(raw)); return isDict(row) ? row : null; } catch { return null; }
}

/**
 * RFC 8414 inserts the well-known path between host and path; the current MCP
 * authorization spec serves both documents at the server root. Both generations
 * are probed, path-inserted first, deduplicated for path-less origins.
 */
function wellKnownCandidates(baseUrl: string, suffix: string, allowLoopback = false): string[] {
  const parts = pyUrlSplit(validEndpointUrl(baseUrl, allowLoopback));
  const path = (parts.path ?? "").replace(/\/+$/, "");
  const port = parts.port !== null ? `:${parts.port}` : "";
  const origin = `${parts.scheme}://${parts.hostname}${port}`;
  return path ? [`${origin}/.well-known/${suffix}${path}`, `${origin}/.well-known/${suffix}`] : [`${origin}/.well-known/${suffix}`];
}

function endpointsFrom(metadata: Row, allowLoopback: boolean): Pick<DiscoveredOauth, "authorizationEndpoint" | "tokenEndpoint" | "revocationEndpoint" | "registrationEndpoint" | "scopesSupported"> {
  const optional = (value: unknown): string | null => value === undefined || value === null ? null : validEndpointUrl(value, allowLoopback);
  const scopes = Array.isArray(metadata.scopes_supported) && metadata.scopes_supported.every((scope) => typeof scope === "string")
    ? metadata.scopes_supported as string[] : null;
  return {
    authorizationEndpoint: validEndpointUrl(metadata.authorization_endpoint, allowLoopback),
    tokenEndpoint: validEndpointUrl(metadata.token_endpoint, allowLoopback),
    revocationEndpoint: optional(metadata.revocation_endpoint),
    registrationEndpoint: optional(metadata.registration_endpoint),
    scopesSupported: scopes,
  };
}

/**
 * RFC 9728 then RFC 8414. A protected-resource document that parsed but names no
 * authorization servers fails closed; when neither well-known location is
 * usable the server itself is assumed to be its own authorization server (the
 * current MCP spec's compatibility port). The first authorization server whose
 * metadata parses wins; a parsed-but-invalid document refuses immediately.
 */
export async function discoverOauthEndpoints(serverUrl: string, options: DiscoverOptions = {}): Promise<DiscoveredOauth> {
  const allowLoopback = options.allowLoopback === true;
  const resourceUrl = validEndpointUrl(serverUrl, allowLoopback);
  const init = { method: "GET", headers: { Accept: "application/json" } } as const;
  let resource: Row | null = null;
  for (const candidate of wellKnownCandidates(resourceUrl, "oauth-protected-resource", allowLoopback)) {
    resource = await tryFetchJson(candidate, init, options);
    if (resource !== null) break;
  }
  let issuers: string[];
  if (resource !== null) {
    const servers = resource.authorization_servers;
    if (!Array.isArray(servers) || !servers.length || servers.length > MAX_AUTH_SERVERS || !servers.every((issuer) => typeof issuer === "string")) refuse("OAuth discovery failed (details suppressed)");
    issuers = servers as string[];
  } else {
    issuers = [resourceUrl];
  }
  for (const issuer of issuers) {
    const base = validEndpointUrl(issuer, allowLoopback);
    for (const candidate of wellKnownCandidates(base, "oauth-authorization-server", allowLoopback)) {
      const metadata = await tryFetchJson(candidate, init, options);
      if (metadata !== null) return { authorizationServers: issuers, issuer: base, ...endpointsFrom(metadata, allowLoopback) };
    }
  }
  refuse("OAuth discovery failed (details suppressed)");
}

/** RFC 7591 dynamic registration for a public (no-secret) client. */
export async function registerOAuthClient(registrationEndpoint: string, redirectUri: string, options: DiscoverOptions = {}): Promise<{ clientId: string; clientSecret: string | null; tokenEndpointAuthMethod: string }> {
  const allowLoopback = options.allowLoopback === true;
  const body = pyJsonDumps({
    client_name: CLIENT_NAME,
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });
  const row = await tryFetchJson(validEndpointUrl(registrationEndpoint, allowLoopback), {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body,
  }, options);
  if (row === null) refuse("OAuth registration failed (details suppressed)");
  const clientId = row.client_id;
  if (typeof clientId !== "string" || !clientId || clientId.length > 500) refuse("OAuth registration failed (details suppressed)");
  const secret = row.client_secret;
  if (secret !== undefined && secret !== null && (typeof secret !== "string" || secret.length > 16000 || secret.includes("\r") || secret.includes("\n"))) refuse("OAuth registration failed (details suppressed)");
  const clientSecret = typeof secret === "string" && secret ? secret : null;
  const rawMethod = typeof row.token_endpoint_auth_method === "string" ? row.token_endpoint_auth_method : null;
  const tokenEndpointAuthMethod = clientSecret
    ? (rawMethod === "client_secret_post" ? "client_secret_post" : "client_secret_basic")
    : "none";
  return { clientId, clientSecret, tokenEndpointAuthMethod };
}

/** RFC 7009: best-effort; every failure is suppressed so the local clear still happens. */
export async function revokeToken(
  endpoint: string, tokens: readonly string[], clientId: string | null, options: DiscoverOptions = {}, clientSecret: string | null = null, authMethod: string | null = null,
): Promise<void> {
  const allowLoopback = options.allowLoopback === true;
  const target = validEndpointUrl(endpoint, allowLoopback);
  if (!options.fetchImpl) await assertSafeOAuthEndpoint(target, allowLoopback);
  const doFetch = options.fetchImpl ?? fetch;
  for (const token of tokens) {
    const auth = oauthClientAuth(clientId, clientSecret, authMethod, [["token", token]]);
    const params = new URLSearchParams(auth.params.map(([k, v]): [string, string] => [k, v]));
    await doFetch(target, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", ...auth.headers },
      body: params.toString(),
    }).then((response) => response.body?.cancel().catch(() => {})).catch(() => {});
  }
}

function discoveryPath(state: string, sid: string): string {
  if (!ID.test(sid)) refuse("invalid OAuth server id");
  const directory = join(state, "mcp-oauth");
  if (isLink(state) || isLink(directory)) refuse("OAuth directory cannot be a symlink");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, `${sid}.discovery.json`);
  if (isLink(path)) refuse("OAuth discovery state cannot be a symlink");
  return path;
}

function writePrivate(path: string, item: Row): void {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const temp = mkstemp(parent, ".discovery-");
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

/** The cached discovery document for one server; `{}` when never discovered. */
export function readOauthDiscovery(state: string, sid: string): Row {
  let raw: Buffer;
  try { raw = readFileSync(discoveryPath(state, sid)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
  if (raw.length > 32768) refuse("OAuth discovery state too large");
  const row = pyJsonLoads(pyDecodeUtf8(raw));
  if (!isDict(row)) refuse("invalid OAuth discovery state");
  return row;
}

const stringOrNone = (value: unknown): string | null => typeof value === "string" && value ? value : null;
const stringList = (value: unknown): string[] => Array.isArray(value) && value.every((item) => typeof item === "string") ? value as string[] : [];

/**
 * The effective configuration with Python's `oauth_config` semantics: static
 * fields win over the discovery cache, validation order and refusal messages
 * match (`client id`, then endpoints, then redirect), and no network or
 * registration happens here.
 */
export function mergeOauthConfig(state: string, server: Row): ResolvedOauth {
  const sid = server.id;
  if (typeof sid !== "string") refuse("invalid OAuth server id");
  const allowLoopback = server.allowLoopbackHttp === true;
  const staticConfig = isDict(server.oauth) ? server.oauth : {};
  const cached = readOauthDiscovery(state, sid);
  const clientId = stringOrNone(staticConfig.clientId) ?? stringOrNone(cached.client_id);
  if (clientId === null || clientId.length > 500) refuse("OAuth client configuration required");
  const authorizationEndpoint = validEndpointUrl(stringOrNone(staticConfig.authorizationEndpoint) ?? stringOrNone(cached.authorization_endpoint), allowLoopback);
  const tokenEndpoint = validEndpointUrl(stringOrNone(staticConfig.tokenEndpoint) ?? stringOrNone(cached.token_endpoint), allowLoopback);
  const redirect = stringOrNone(staticConfig.redirectUri) ?? stringOrNone(cached.redirect_uri);
  if (redirect === null) refuse("invalid OAuth redirect URI");
  const parts = pyUrlSplit(redirect);
  const loopback = parts.hostname !== null && LOOPBACK_NAMES.has(parts.hostname);
  if (!parts.hostname || parts.username || parts.password || parts.fragment || parts.query || !(parts.scheme === "https" || (parts.scheme === "http" && loopback))) refuse("invalid OAuth redirect URI");
  const revocation = stringOrNone(staticConfig.revocationEndpoint) ?? stringOrNone(cached.revocation_endpoint);
  const scope = stringOrNone(staticConfig.scope);
  return {
    clientId,
    clientSecret: stringOrNone(cached.client_secret),
    tokenEndpointAuthMethod: stringOrNone(cached.token_endpoint_auth_method),
    allowLoopback,
    authorizationEndpoint,
    tokenEndpoint,
    redirectUri: redirect,
    ...(scope ? { scope: scope.slice(0, 2000) } : {}),
    revocationEndpoint: revocation === null ? null : validEndpointUrl(revocation, allowLoopback),
    registrationEndpoint: stringOrNone(cached.registration_endpoint),
    authorizationServers: stringList(cached.authorization_servers),
  };
}

/**
 * Run standard discovery for one server and cache the result (plus a dynamic
 * client registration when no client id is statically configured). A complete
 * static configuration short-circuits without any network traffic.
 */
export async function discoverOauth(state: string, server: Row, options: DiscoverOptions = {}): Promise<DiscoverySummary> {
  const sid = server.id;
  if (typeof sid !== "string" || !ID.test(sid)) refuse("invalid OAuth server id");
  const allowLoopback = options.allowLoopback ?? server.allowLoopbackHttp === true;
  const discoverOpts: DiscoverOptions = { ...options, allowLoopback };
  const staticConfig = isDict(server.oauth) ? server.oauth : {};
  const cached = readOauthDiscovery(state, sid);
  const alreadyConfigured = !!(stringOrNone(staticConfig.clientId) && stringOrNone(staticConfig.authorizationEndpoint) && stringOrNone(staticConfig.tokenEndpoint));
  const redirect = stringOrNone(staticConfig.redirectUri) ?? stringOrNone(cached.redirect_uri) ?? DEFAULT_REDIRECT_URI;
  let found: DiscoveredOauth | null = null;
  if (!alreadyConfigured && (stringOrNone(cached.authorization_endpoint) === null || stringOrNone(cached.client_id) === null && stringOrNone(cached.registration_endpoint) === null)) {
    const resource = oauthResource(server);
    if (resource === null) refuse("OAuth discovery failed (details suppressed)");
    found = await discoverOauthEndpoints(resource, discoverOpts);
  }
  const authorizationEndpoint = stringOrNone(staticConfig.authorizationEndpoint) ?? stringOrNone(cached.authorization_endpoint) ?? found?.authorizationEndpoint ?? null;
  const tokenEndpoint = stringOrNone(staticConfig.tokenEndpoint) ?? stringOrNone(cached.token_endpoint) ?? found?.tokenEndpoint ?? null;
  if (authorizationEndpoint === null || tokenEndpoint === null) refuse("OAuth discovery failed (details suppressed)");
  validEndpointUrl(authorizationEndpoint, allowLoopback);
  validEndpointUrl(tokenEndpoint, allowLoopback);
  const revocationEndpoint = stringOrNone(staticConfig.revocationEndpoint) ?? stringOrNone(cached.revocation_endpoint) ?? found?.revocationEndpoint ?? null;
  if (revocationEndpoint !== null) validEndpointUrl(revocationEndpoint, allowLoopback);
  const registrationEndpoint = stringOrNone(cached.registration_endpoint) ?? found?.registrationEndpoint ?? null;
  if (registrationEndpoint !== null) validEndpointUrl(registrationEndpoint, allowLoopback);
  const authorizationServers = stringList(cached.authorization_servers).length ? stringList(cached.authorization_servers) : found?.authorizationServers ?? [];
  let clientId = stringOrNone(staticConfig.clientId) ?? stringOrNone(cached.client_id);
  let clientSecret = stringOrNone(cached.client_secret);
  let authMethod = stringOrNone(cached.token_endpoint_auth_method);
  let registered = false;
  if (!clientId && registrationEndpoint) {
    const issued = await registerOAuthClient(registrationEndpoint, redirect, discoverOpts);
    clientId = issued.clientId;
    clientSecret = issued.clientSecret;
    authMethod = issued.tokenEndpointAuthMethod;
    registered = true;
  }
  if (found !== null || registered) {
    writePrivate(discoveryPath(state, sid), {
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      ...(authMethod ? { token_endpoint_auth_method: authMethod } : {}),
      redirect_uri: redirect,
      authorization_endpoint: authorizationEndpoint,
      token_endpoint: tokenEndpoint,
      ...(revocationEndpoint ? { revocation_endpoint: revocationEndpoint } : {}),
      ...(registrationEndpoint ? { registration_endpoint: registrationEndpoint } : {}),
      authorization_servers: authorizationServers,
    });
  }
  return { authorizationServers, authorizationEndpoint, tokenEndpoint, revocationEndpoint, registrationEndpoint, registered, alreadyConfigured };
}
