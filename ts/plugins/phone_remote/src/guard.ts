/**
 * Who may use the phone door.
 *
 * - Only private and Tailscale addresses connect: 10/8, 172.16/12, 192.168/16, 100.64/10 (Tailscale), fc00::/7
 *   (Tailscale fd7a:), loopback; any other source is refused before anything else is read.
 * - A request carries the device token as `Authorization: Bearer xnp_…` or the `xn_phone` cookie the phone app
 *   sets. The one exception is the pairing request (`POST /api/phone-remote/pair` with JSON Content-Type), which
 *   carries a one-time pairing code instead.
 * - Pairing-code failures and token failures are tracked separately: ten failures from one address within ten
 *   minutes pause that address for a full ten minutes in that category.
 * - Routes that only make sense on the desktop itself (updates, desktop bridge, onboarding, native picker,
 *   front-door status and phone-remote management) are refused on this door using canonicalized path segments.
 */
import type { IncomingMessage } from "node:http";
import type { DeviceRegistry } from "./devices.ts";

export interface Refusal { status: 403 | 415 | 429; payload: { error: string; code: string } }
export type Admission = { device: string; csrf?: boolean } | { device: null; csrf: false };
export interface PhoneGuardOptions { available?: () => boolean; onDisabled?: () => void }

export const PAIR_PATH = "/api/phone-remote/pair";
const FAILURE_LIMIT = 10, FAILURE_WINDOW_MS = 10 * 60_000, MAX_TRACKED_SOURCES = 4096;
const HEX = /^[0-9A-Fa-f]{1,4}$/;
const IGNORED_TOKEN_FAILURE_PATHS = new Set(["/favicon.ico", "/apple-touch-icon.png", "/xueness-mark.svg"]);

/** Canonicalized segment prefixes refused on the phone door (method + path segments). */
const DESKTOP_ONLY: readonly (readonly [string, readonly string[]])[] = [
  ["*", ["api", "updates"]],
  ["*", ["api", "desktop"]],
  ["*", ["api", "onboarding"]],
  ["*", ["api", "workspaces", "native-picker"]],
  ["*", ["api", "phone-remote"]],
  ["*", ["api", "front-door", "status"]],
];

interface FailureBucket { attempts: number[]; pausedUntil: number }

function parseIPv4(text: string): [number, number, number, number] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!part || !/^[0-9]+$/.test(part) || part.length > 3) return null;
    if (part !== "0" && part.startsWith("0")) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets as [number, number, number, number];
}

function parseIPv6(text: string): number[] | null {
  if (!text || text.includes("%") || text.includes("/")) return null;
  const parts = text.split(":");
  if (parts.length < 3) return null;
  const last = parts[parts.length - 1]!;
  if (last.includes(".")) {
    const v4 = parseIPv4(last);
    if (!v4) return null;
    parts.pop();
    parts.push((v4[0] * 256 + v4[1]).toString(16), (v4[2] * 256 + v4[3]).toString(16));
  }
  if (parts.length > 9) return null;
  let skip: number | null = null;
  for (let i = 1; i < parts.length - 1; i++) {
    if (!parts[i]) {
      if (skip !== null) return null;
      skip = i;
    }
  }
  let hi: number, lo: number;
  if (skip !== null) {
    hi = skip;
    lo = parts.length - skip - 1;
    if (!parts[0]) { hi -= 1; if (hi) return null; }
    if (!parts[parts.length - 1]) { lo -= 1; if (lo) return null; }
    if (8 - (hi + lo) < 1) return null;
  } else {
    if (parts.length !== 8 || !parts[0] || !parts[parts.length - 1]) return null;
    hi = parts.length;
    lo = 0;
  }
  const hextets: number[] = [];
  for (let i = 0; i < hi; i++) { if (!HEX.test(parts[i]!)) return null; hextets.push(parseInt(parts[i]!, 16)); }
  for (let i = 0; i < 8 - hi - lo; i++) hextets.push(0);
  for (let i = parts.length - lo; i < parts.length; i++) { if (!HEX.test(parts[i]!)) return null; hextets.push(parseInt(parts[i]!, 16)); }
  return hextets;
}

const privateIpv4 = (a: number, b: number): boolean =>
  a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);

/** A source address the phone door accepts (strict IPv4, IPv4-mapped IPv6, IPv6 loopback and ULA fc00::/7). */
export function privateSource(address: string | undefined): boolean {
  if (!address) return false;
  const text = (address.includes(":") ? address.split("%")[0]! : address).toLowerCase();
  const v4 = parseIPv4(text);
  if (v4) return privateIpv4(v4[0], v4[1]);
  const v6 = parseIPv6(text);
  if (!v6) return false;
  if (v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0xffff) {
    return privateIpv4(v6[6]! >> 8, v6[6]! & 0xff);
  }
  if (v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0 && v6[6] === 0 && v6[7] === 1) return true;
  return (v6[0]! & 0xfe00) === 0xfc00;
}

function headerList(req: IncomingMessage, name: string): readonly string[] {
  const distinct = req.headersDistinct?.[name];
  if (distinct) return distinct;
  const raw = req.headers?.[name];
  if (raw === undefined) return [];
  return Array.isArray(raw) ? raw : [raw];
}

function presentedToken(req: IncomingMessage): string {
  const auth = headerList(req, "authorization");
  if (auth.length === 1 && /^Bearer\s+\S+$/i.test(auth[0]!)) return auth[0]!.replace(/^Bearer\s+/i, "").trim();
  for (const header of headerList(req, "cookie")) {
    for (const pair of header.split(";")) {
      const [name, ...rest] = pair.trim().split("=");
      if (name === "xn_phone") return rest.join("=").trim();
    }
  }
  return "";
}

function hasJsonContentType(req: IncomingMessage): boolean {
  const values = headerList(req, "content-type");
  if (values.length !== 1) return false;
  return (values[0]!.split(";")[0] ?? "").trim().toLowerCase() === "application/json";
}

const matchesPrefix = (parts: readonly string[], prefix: readonly string[]): boolean =>
  parts.length >= prefix.length && prefix.every((segment, index) => parts[index] === segment);

export class PhoneGuard {
  readonly #devices: DeviceRegistry;
  readonly #now: () => number;
  readonly #available?: () => boolean;
  readonly #onDisabled?: () => void;
  readonly #pairFailures = new Map<string, FailureBucket>();
  readonly #tokenFailures = new Map<string, FailureBucket>();

  constructor(devices: DeviceRegistry, now: () => number = Date.now, options: PhoneGuardOptions = {}) {
    this.#devices = devices;
    this.#now = now;
    this.#available = options.available;
    this.#onDisabled = options.onDisabled;
  }

  #isPaused(map: Map<string, FailureBucket>, address: string): boolean {
    const bucket = map.get(address);
    if (!bucket) return false;
    const now = this.#now();
    if (bucket.pausedUntil > now) {
      map.delete(address);
      map.set(address, bucket);
      return true;
    }
    const recent = bucket.attempts.filter((at) => now - at < FAILURE_WINDOW_MS);
    map.delete(address);
    if (recent.length) map.set(address, { attempts: recent, pausedUntil: 0 });
    return false;
  }

  #recordFailure(map: Map<string, FailureBucket>, address: string): void {
    const now = this.#now();
    const existing = map.get(address);
    const attempts = (existing?.attempts ?? []).filter((at) => now - at < FAILURE_WINDOW_MS);
    attempts.push(now);
    const pausedUntil = attempts.length >= FAILURE_LIMIT
      ? Math.max(existing?.pausedUntil ?? 0, now + FAILURE_WINDOW_MS)
      : (existing?.pausedUntil ?? 0);
    map.delete(address);
    map.set(address, { attempts: attempts.slice(-FAILURE_LIMIT), pausedUntil });
    if (map.size > MAX_TRACKED_SOURCES) map.delete(map.keys().next().value!);
  }

  /** Record a failed pairing-code guess for `address`. */
  failPair(address: string): void { this.#recordFailure(this.#pairFailures, address); }

  /** Alias for `failPair` kept for caller compatibility. */
  fail(address: string): void { this.failPair(address); }

  /** Clear failure history for `address` after a valid pairing succeeds. */
  clearFailures(address: string): void {
    this.#pairFailures.delete(address);
    this.#tokenFailures.delete(address);
  }

  authorize(req: IncomingMessage, path: string): Refusal | Admission {
    if (this.#available && !this.#available()) {
      this.#onDisabled?.();
      return { status: 403, payload: { error: "plugin disabled or dependency unavailable: phone_remote", code: "plugin_disabled" } };
    }
    const rawAddress = req.socket?.remoteAddress ?? "";
    const address = rawAddress.includes(":") ? rawAddress.split("%")[0]! : rawAddress;
    if (!privateSource(address)) return { status: 403, payload: { error: "only local network and Tailscale addresses may connect", code: "phone_source_refused" } };
    const parts = path.split("/").filter(Boolean);
    const canonical = "/" + parts.join("/");
    const method = (req.method ?? "GET").toUpperCase();
    if (method === "POST" && canonical === PAIR_PATH) {
      if (this.#isPaused(this.#pairFailures, address)) return { status: 429, payload: { error: "too many failed attempts; try again in ten minutes", code: "phone_paused" } };
      if (!hasJsonContentType(req)) return { status: 415, payload: { error: "Content-Type must be application/json", code: "unsupported_media_type" } };
      return { device: null, csrf: false };
    }
    if (this.#isPaused(this.#tokenFailures, address)) return { status: 429, payload: { error: "too many failed attempts; try again in ten minutes", code: "phone_paused" } };
    const device = this.#devices.check(presentedToken(req), address);
    if (!device) {
      if (!IGNORED_TOKEN_FAILURE_PATHS.has(canonical)) this.#recordFailure(this.#tokenFailures, address);
      return { status: 403, payload: { error: "this phone is not paired (or was removed): pair it again from the desktop", code: "phone_not_paired" } };
    }
    if (DESKTOP_ONLY.some(([verb, prefix]) => (verb === "*" || verb === method) && matchesPrefix(parts, prefix))) {
      return { status: 403, payload: { error: "this action is only available on the desktop itself", code: "desktop_only" } };
    }
    return { device: device.id };
  }
}
