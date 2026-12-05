/**
 * Browser URL shape validation: strict public HTTPS by default, with explicit opt-in support
 * for localhost development servers (`localhost`, `127.0.0.1`, `[::1]`) or proxy FakeIP targets.
 * Credentials in URLs (`user:pass@host`) and unsafe schemes (`file:`, `javascript:`, `data:`)
 * are always refused before the worker sees anything.
 */
import { pyLen } from "@xueness/contracts";

const C0_OR_SPACE = /^[\x00-\x20]+/;
const SCHEME_CHARS = /^[A-Za-z0-9+\-.]*$/;

function ipv4(text: string): boolean {
  const parts = text.split(".");
  return parts.length === 4 && parts.every((part) => /^(?:0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255);
}

/** `ipaddress.IPv6Address(...)` accepts the text (`_split_scope_id`, `_ip_int_from_string`). */
function ipv6(text: string): boolean {
  const percent = text.indexOf("%");
  let address = text;
  if (percent >= 0) { const scope = text.slice(percent + 1); if (!scope || scope.includes("%")) return false; address = text.slice(0, percent); }
  const parts = address.split(":");
  if (parts.length < 3) return false;
  if (parts[parts.length - 1]!.includes(".")) { if (!ipv4(parts.pop()!)) return false; parts.push("0", "0"); }
  if (parts.length > 9) return false;
  let skip = -1;
  for (let index = 1; index < parts.length - 1; index += 1) if (!parts[index]) { if (skip >= 0) return false; skip = index; }
  let hi: number, lo: number;
  if (skip >= 0) {
    hi = skip; lo = parts.length - skip - 1;
    if (!parts[0]) { hi -= 1; if (hi) return false; }
    if (!parts[parts.length - 1]) { lo -= 1; if (lo) return false; }
    if (8 - (hi + lo) < 1) return false;
  } else {
    if (parts.length !== 8 || !parts[0] || !parts[parts.length - 1]) return false;
    hi = parts.length; lo = 0;
  }
  return [...parts.slice(0, hi), ...(lo ? parts.slice(-lo) : [])].every((group) => /^[0-9A-Fa-f]{1,4}$/.test(group));
}

function bracketedOk(netloc: string): boolean {
  const hostAndPort = netloc.slice(netloc.lastIndexOf("@") + 1);
  const open = hostAndPort.indexOf("[");
  if (open < 0) return true;
  if (open > 0) return false;
  const bracketed = hostAndPort.slice(open + 1), close = bracketed.indexOf("]");
  const host = close < 0 ? bracketed : bracketed.slice(0, close), port = close < 0 ? "" : bracketed.slice(close + 1);
  if (port && !port.startsWith(":")) return false;
  if (host.startsWith("v")) return /^v[a-fA-F0-9]+\.[^\n]+$/.test(host);
  return !!host && !ipv4(host) && ipv6(host);
}

function netlocOk(netloc: string): boolean {
  if (/^[\x00-\x7f]*$/.test(netloc)) return true;
  const n = netloc.replace(/[@:#?]/g, "");
  const normalized = n.normalize("NFKC");
  return n === normalized || ![..."/?#@:"].some((c) => normalized.includes(c));
}

export interface BrowserUrlPolicy {
  allowLocalhost?: boolean;
  allowProxyFakeIp?: boolean;
}

function parseNetloc(value: unknown): { scheme: string; host: string; port: string; user: string; password: string } | null {
  if (typeof value !== "string" || pyLen(value) > 4096) return null;
  let url = value.replace(C0_OR_SPACE, "").replace(/[\t\r\n]/g, "");
  let scheme = "";
  const colon = url.indexOf(":");
  if (colon > 0 && /^[A-Za-z]/.test(url[0]!) && SCHEME_CHARS.test(url.slice(0, colon))) { scheme = url.slice(0, colon).toLowerCase(); url = url.slice(colon + 1); }
  let netloc = "";
  if (url.startsWith("//")) {
    let end = url.length;
    for (const c of "/?#") { const at = url.indexOf(c, 2); if (at >= 0) end = Math.min(end, at); }
    netloc = url.slice(2, end);
    if (netloc.includes("[") !== netloc.includes("]")) return null;
    if (netloc.includes("[") && !bracketedOk(netloc)) return null;
  }
  if (!netlocOk(netloc)) return null;
  const at = netloc.lastIndexOf("@");
  const userinfo = at >= 0 ? netloc.slice(0, at) : null, hostinfo = netloc.slice(at + 1);
  let user = "", password = "";
  if (userinfo !== null) { const split = userinfo.indexOf(":"); user = split >= 0 ? userinfo.slice(0, split) : userinfo; password = split >= 0 ? userinfo.slice(split + 1) : ""; }
  const open = hostinfo.indexOf("[");
  let host: string, port = "";
  if (open >= 0) {
    const bracketed = hostinfo.slice(open + 1), close = bracketed.indexOf("]");
    host = close < 0 ? bracketed : bracketed.slice(0, close);
    const tail = close < 0 ? "" : bracketed.slice(close + 1);
    if (tail.startsWith(":")) port = tail.slice(1);
  } else {
    const split = hostinfo.indexOf(":");
    host = split >= 0 ? hostinfo.slice(0, split) : hostinfo;
    port = split >= 0 ? hostinfo.slice(split + 1) : "";
  }
  return { scheme, host, port, user, password };
}

export function isLocalhostName(host: string): boolean {
  const lower = host.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1";
}

/** True when strict public-HTTPS precheck passes (backward-compatible default). */
export function publicHttpsShape(value: unknown): boolean {
  const parsed = parseNetloc(value);
  return !!parsed && parsed.scheme === "https" && !!parsed.host && !parsed.user && !parsed.password;
}

/** Checks URL shape against active browser runtime policy (strict public HTTPS, optional localhost / proxy HTTP). */
export function allowedBrowserUrlShape(value: unknown, policy: BrowserUrlPolicy = {}): boolean {
  const parsed = parseNetloc(value);
  if (!parsed || !parsed.host || parsed.user || parsed.password) return false;
  if (parsed.port && !/^\d{1,5}$/.test(parsed.port)) return false;
  const portNum = parsed.port ? Number(parsed.port) : 0;
  if (parsed.port && (portNum < 1 || portNum > 65535)) return false;
  if (isLocalhostName(parsed.host)) {
    return policy.allowLocalhost === true && (parsed.scheme === "http" || parsed.scheme === "https");
  }
  if (parsed.scheme === "https") return !parsed.port || parsed.port === "443";
  if (parsed.scheme === "http" && policy.allowProxyFakeIp === true) return !parsed.port || parsed.port === "80";
  return false;
}
