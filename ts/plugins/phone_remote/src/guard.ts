/**
 * Who may use the phone door.
 *
 * - Only private and Tailscale addresses connect: 10/8, 172.16/12, 192.168/16, 100.64/10 (Tailscale), fc00::/7
 *   (Tailscale fd7a:), loopback; any other source is refused before anything else is read.
 * - A request carries the device token as `Authorization: Bearer xnp_…` or the `xn_phone` cookie the phone app
 *   sets. The one exception is the pairing request, which carries a pairing code instead.
 * - Ten failed attempts from one address within ten minutes pause that address for ten minutes.
 * - Routes that only make sense on the desktop itself (native dialogs, OS permission prompts, installing an
 *   update, minting pairing codes, revoking devices) are refused on this door.
 */
import type { IncomingMessage } from "node:http";
import type { DeviceRegistry } from "./devices.ts";

export interface Refusal { status: 403 | 429; payload: { error: string; code: string } }
export type Admission = { device: string; csrf?: boolean } | { device: null; csrf: false };

export const PAIR_PATH = "/api/phone-remote/pair";
const FAILURE_LIMIT = 10, FAILURE_WINDOW_MS = 10 * 60_000;
/** Routes refused on the phone door (method + path prefix). */
const DESKTOP_ONLY: readonly (readonly [string, string])[] = [
  ["*", "/api/workspaces/native-picker"], ["POST", "/api/desktop/permissions"], ["POST", "/api/desktop/host-capability"],
  ["POST", "/api/updates/prepare-install"], ["POST", "/api/phone-remote/pairing"], ["DELETE", "/api/phone-remote/devices"],
];

const ipv4 = (text: string): number[] | null => {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const numbers = parts.map((part) => /^\d{1,3}$/.test(part) ? Number(part) : NaN);
  return numbers.every((n) => n >= 0 && n <= 255) ? numbers : null;
};

/** A source address the phone door accepts. */
export function privateSource(address: string | undefined): boolean {
  if (!address) return false;
  let text = address.split("%")[0]!.toLowerCase();
  if (text.startsWith("::ffff:") && text.includes(".")) text = text.slice(7);
  const v4 = ipv4(text);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (text === "::1") return true;
  return /^f[cd][0-9a-f]{2}:/.test(text);
}

function presentedToken(req: IncomingMessage): string {
  const auth = req.headersDistinct.authorization ?? [];
  if (auth.length === 1 && /^Bearer\s+\S+$/i.test(auth[0]!)) return auth[0]!.replace(/^Bearer\s+/i, "").trim();
  for (const header of req.headersDistinct.cookie ?? []) {
    for (const pair of header.split(";")) {
      const [name, ...rest] = pair.trim().split("=");
      if (name === "xn_phone") return rest.join("=").trim();
    }
  }
  return "";
}

export class PhoneGuard {
  readonly #devices: DeviceRegistry;
  readonly #now: () => number;
  readonly #failures = new Map<string, number[]>();
  constructor(devices: DeviceRegistry, now: () => number = Date.now) { this.#devices = devices; this.#now = now; }

  #paused(address: string): boolean {
    const now = this.#now();
    const recent = (this.#failures.get(address) ?? []).filter((at) => now - at < FAILURE_WINDOW_MS);
    if (recent.length) this.#failures.set(address, recent); else this.#failures.delete(address);
    return recent.length >= FAILURE_LIMIT;
  }
  /** Record a failed attempt (a bad token here, a bad pairing code in the pair route). */
  fail(address: string): void {
    this.#failures.set(address, [...(this.#failures.get(address) ?? []), this.#now()].slice(-FAILURE_LIMIT));
    if (this.#failures.size > 4096) this.#failures.delete(this.#failures.keys().next().value!);
  }

  authorize(req: IncomingMessage, path: string): Refusal | Admission {
    const address = (req.socket.remoteAddress ?? "").split("%")[0]!;
    if (!privateSource(address)) return { status: 403, payload: { error: "only local network and Tailscale addresses may connect", code: "phone_source_refused" } };
    if (this.#paused(address)) return { status: 429, payload: { error: "too many failed attempts; try again in ten minutes", code: "phone_paused" } };
    const method = req.method ?? "GET";
    if (method === "POST" && path === PAIR_PATH) return { device: null, csrf: false };
    const device = this.#devices.check(presentedToken(req), address);
    if (!device) {
      this.fail(address);
      return { status: 403, payload: { error: "this phone is not paired (or was removed): pair it again from the desktop", code: "phone_not_paired" } };
    }
    if (DESKTOP_ONLY.some(([verb, prefix]) => (verb === "*" || verb === method) && (path === prefix || path.startsWith(prefix + "/")))) {
      return { status: 403, payload: { error: "this action is only available on the desktop itself", code: "desktop_only" } };
    }
    return { device: device.id };
  }
}
