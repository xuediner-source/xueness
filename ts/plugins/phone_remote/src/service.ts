/**
 * The phone remote: a second door on the LAN and Tailscale addresses (HTTPS with this computer's own
 * certificate) through which a paired phone uses this Xueness exactly as the desktop does. The door is open
 * only while the `phone_remote` plugin is on, the desktop host provides one, and it can bind its port.
 *
 *   GET    /api/phone-remote               status, addresses, certificate fingerprint, paired devices (desktop)
 *   POST   /api/phone-remote/pairing       a one-time pairing code and its QR code (desktop only)
 *   POST   /api/phone-remote/settings      { port }
 *   DELETE /api/phone-remote/devices/:id   revoke a phone (desktop only)
 *   POST   /api/phone-remote/pair          { code, name } -> { token, device } (the phone, with a pairing code)
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { doorAddresses, type DoorAddresses } from "./addresses.ts";
import { loadIdentity, type DoorIdentity } from "./cert.ts";
import { DeviceRegistry } from "./devices.ts";
import { PAIR_PATH, PhoneGuard, type Admission, type Refusal } from "./guard.ts";
import { qrSvg } from "./qr.ts";
import type { IncomingMessage } from "node:http";

type Row = Record<string, unknown>;
type Reply = [number, unknown];
export const DEFAULT_PORT = 18430;
export const PHONE_REMOTE_ROUTES = ["GET /api/phone-remote", "POST /api/phone-remote/pairing", "POST /api/phone-remote/settings", "DELETE /api/phone-remote/devices/:id", `POST ${PAIR_PATH}`];

/** What the desktop host provides: a door with this authorizer and certificate, serving the phone UI. */
export interface PhoneDoorHost {
  open(config: { port: number; tls: { cert: string; key: string }; authorize(req: IncomingMessage, path: string, mutation: boolean): Refusal | Admission }): Promise<{ port: number; close(): void }>;
}
export interface PhoneRemoteOptions { stateDir: string; enabled(id: string): boolean; door?: PhoneDoorHost; now?: () => number; addresses?: () => DoorAddresses }

const settingsFile = (stateDir: string) => join(stateDir, "phone-remote", "settings.json");
function readPort(stateDir: string): number {
  try {
    const port = (JSON.parse(readFileSync(settingsFile(stateDir), "utf8")) as Row).port;
    return Number.isInteger(port) && (port as number) >= 1024 && (port as number) <= 65535 ? port as number : DEFAULT_PORT;
  } catch { return DEFAULT_PORT; }
}

export function createPhoneRemote(options: PhoneRemoteOptions) {
  const devices = new DeviceRegistry(options.stateDir, options.now);
  const guard = new PhoneGuard(devices, options.now);
  const addresses = options.addresses ?? doorAddresses;
  let identity: DoorIdentity | null = null;
  let open: { port: number; close(): void } | null = null, opening = false, lastError: string | null = null, wantedPort = readPort(options.stateDir);
  const on = (): boolean => options.enabled("phone_remote") && options.enabled("desktop");

  /** Open or close the door to match the plugin switch and the port setting. */
  async function sync(): Promise<void> {
    if (opening) return;
    if (open && (!on() || open.port !== wantedPort)) { open.close(); open = null; }
    if (open || !on() || !options.door) return;
    opening = true;
    try {
      identity ??= loadIdentity(options.stateDir);
      open = await options.door.open({ port: wantedPort, tls: { cert: identity.cert, key: identity.key }, authorize: (req, path) => guard.authorize(req, path) });
      lastError = null;
    } catch (error) {
      lastError = (error as NodeJS.ErrnoException).code === "EADDRINUSE" ? `port ${wantedPort} is in use by another program` : error instanceof Error ? error.message : String(error);
    } finally { opening = false; }
  }
  const timer = setInterval(() => { void sync(); }, 1000);
  timer.unref();

  const link = (code: string): string => {
    const where = addresses();
    const params = new URLSearchParams({ c: code, f: Buffer.from(identity!.fingerprint, "hex").toString("base64url"), p: String(wantedPort), n: hostname().slice(0, 40) });
    if (where.lan.length) params.set("l", where.lan.join(","));
    if (where.tailscale.length) params.set("t", where.tailscale.join(","));
    return "xueness-remote://v1?" + params.toString();
  };
  const status = (): Row => ({
    ok: true, enabled: options.enabled("phone_remote"), available: !!options.door, listening: !!open, port: wantedPort,
    error: lastError, addresses: addresses(), fingerprint: identity?.fingerprint ?? null, devices: devices.list(),
  });

  const owns = (_method: string, parts: readonly string[]): boolean => parts[0] === "api" && parts[1] === "phone-remote";
  async function dispatch(method: string, parts: string[], _query: unknown, data: Row, request?: { remoteAddress?: string; device?: string }): Promise<Reply | null> {
    if (!owns(method, parts)) return null;
    if (!options.enabled("phone_remote")) return [403, { error: "plugin disabled or dependency unavailable: phone_remote", plugin: "phone_remote", code: "plugin_disabled" }];
    const [, , kind, id] = parts;
    if (method === "GET" && parts.length === 2) { identity ??= loadIdentity(options.stateDir); return [200, status()]; }
    if (method === "POST" && kind === "pairing" && parts.length === 3) {
      if (!open) return [409, { error: lastError ?? "the phone door is not open yet", code: "phone_door_closed" }];
      const issued = devices.newCode();
      const text = link(issued.code);
      return [200, { ok: true, ...issued, link: text, qrSvg: qrSvg(text), fingerprint: identity!.fingerprint }];
    }
    if (method === "POST" && kind === "settings" && parts.length === 3) {
      const port = data.port;
      if (!Number.isInteger(port) || (port as number) < 1024 || (port as number) > 65535) return [400, { error: "port must be a whole number from 1024 to 65535", code: "invalid" }];
      mkdirSync(join(options.stateDir, "phone-remote"), { recursive: true });
      writeFileSync(settingsFile(options.stateDir) + ".tmp", JSON.stringify({ port }) + "\n");
      renameSync(settingsFile(options.stateDir) + ".tmp", settingsFile(options.stateDir));
      wantedPort = port as number;
      await sync();
      return [200, status()];
    }
    if (method === "DELETE" && kind === "devices" && parts.length === 4 && typeof id === "string") {
      return devices.revoke(id) ? [200, status()] : [404, { error: "no such device", code: "not_found" }];
    }
    if (method === "POST" && kind === "pair" && parts.length === 3) {
      const address = (request?.remoteAddress ?? "").split("%")[0]! || null;
      const paired = devices.pair(data.code, data.name, address);
      if ("error" in paired) {
        if (address) guard.fail(address);
        return [paired.error === "too_many_devices" ? 409 : 403, { error: paired.error === "too_many_devices" ? "too many paired phones: remove one on the desktop first" : "this pairing code is wrong or has expired", code: paired.error }];
      }
      return [200, { ok: true, token: paired.token, device: paired.device, fingerprint: identity?.fingerprint ?? null }];
    }
    return [405, { error: "method not allowed" }];
  }

  return {
    routes: PHONE_REMOTE_ROUTES, owns, dispatch, sync,
    close(): void { clearInterval(timer); open?.close(); open = null; },
    /** Exposed for tests: whether the door is open. */
    listening: (): boolean => !!open,
  };
}

export type PhoneRemote = ReturnType<typeof createPhoneRemote>;
