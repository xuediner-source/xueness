/**
 * The phone remote: a second door on the LAN and Tailscale addresses (HTTPS with this computer's own
 * certificate) through which a paired phone uses this Xueness exactly as the desktop does. The door is open
 * only while the `phone_remote` plugin (and its dependencies) are on, the desktop host provides one, and it
 * can bind its port.
 *
 *   GET    /api/phone-remote               status, addresses, certificate fingerprint, paired devices (desktop only)
 *   POST   /api/phone-remote/pairing       a one-time pairing code and its QR code (desktop only)
 *   DELETE /api/phone-remote/pairing       revoke active unredeemed pairing codes (desktop only)
 *   POST   /api/phone-remote/settings      { port } (desktop only)
 *   DELETE /api/phone-remote/devices/:id   revoke a phone (desktop only)
 *   POST   /api/phone-remote/pair          { code, name } -> { token, device } (the phone, with a pairing code)
 */
import { hostname } from "node:os";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import { doorAddresses, type DoorAddresses } from "./addresses.ts";
import { loadIdentity, type DoorIdentity } from "./cert.ts";
import { cleanName, DeviceRegistry, MAX_DEVICES } from "./devices.ts";
import { PAIR_PATH, PhoneGuard, type Admission, type Refusal } from "./guard.ts";
import { qrSvg } from "./qr.ts";
import { ensurePrivateDir, readPrivateText, writePrivateFile } from "./storage.ts";

type Row = Record<string, unknown>;
type Reply = [number, unknown];
export const DEFAULT_PORT = 18430;
export const PHONE_REMOTE_ROUTES = [
  "GET /api/phone-remote",
  "POST /api/phone-remote/pairing",
  "DELETE /api/phone-remote/pairing",
  "POST /api/phone-remote/settings",
  "DELETE /api/phone-remote/devices/:id",
  `POST ${PAIR_PATH}`,
];

export interface PhoneDoorHandle { port: number; close(): void | Promise<void> }

/** What the desktop host provides: a door with this authorizer and certificate, serving the phone UI. */
export interface PhoneDoorHost {
  open(config: {
    port: number;
    tls: { cert: string; key: string };
    authorize(req: IncomingMessage, path: string, mutation: boolean): Refusal | Admission;
  }): Promise<PhoneDoorHandle>;
}
export interface PhoneRemoteOptions { stateDir: string; enabled(id: string): boolean; door?: PhoneDoorHost; now?: () => number; addresses?: () => DoorAddresses }

const settingsFile = (stateDir: string) => join(stateDir, "phone-remote", "settings.json");

function readPort(stateDir: string): number {
  const raw = readPrivateText(settingsFile(stateDir), 4096);
  if (raw === null) return DEFAULT_PORT;
  try {
    const port = (JSON.parse(raw) as Row).port;
    return Number.isInteger(port) && (port as number) >= 1024 && (port as number) <= 65535 ? port as number : DEFAULT_PORT;
  } catch { return DEFAULT_PORT; }
}

function writePort(stateDir: string, port: number): void {
  const dir = ensurePrivateDir(stateDir, "phone-remote");
  writePrivateFile(dir, "settings.json", JSON.stringify({ port }) + "\n");
}

function isTlsError(error: unknown): boolean {
  const code = typeof error === "object" && error !== null ? String((error as NodeJS.ErrnoException).code ?? "") : "";
  if (code.startsWith("ERR_OSSL_") || code.startsWith("ERR_TLS_")) return true;
  return code !== "EADDRINUSE" && code !== "EACCES" && code !== "EADDRNOTAVAIL";
}

export function createPhoneRemote(options: PhoneRemoteOptions) {
  const now = options.now ?? Date.now;
  const devices = new DeviceRegistry(options.stateDir, now);
  const addresses = options.addresses ?? doorAddresses;
  let identity: DoorIdentity | null = null;
  let open: PhoneDoorHandle | null = null;
  let wantedPort = readPort(options.stateDir);
  let lastError: string | null = null;
  let closed = false, syncing = false, retryFailures = 0, retryAfter = 0;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const on = (): boolean => options.enabled("phone_remote") && options.enabled("desktop") && options.enabled("sessions");
  const serialize = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.then(() => undefined, () => undefined);
    return run;
  };
  const closeOpen = async (): Promise<void> => {
    const current = open;
    open = null;
    if (current) await Promise.resolve(current.close()).catch(() => {});
  };
  const scheduleClose = (): void => {
    if (closed || closeTimer) return;
    closeTimer = setTimeout(() => { closeTimer = null; void sync(true); }, 20);
    closeTimer.unref();
  };
  const guard = new PhoneGuard(devices, now, { available: () => !closed && on(), onDisabled: scheduleClose });

  async function syncLocked(force: boolean): Promise<void> {
    syncing = true;
    try {
      if (closed || !on()) {
        await closeOpen();
        lastError = null;
        retryFailures = 0;
        retryAfter = 0;
        return;
      }
      if (open && open.port !== wantedPort) await closeOpen();
      if (open || !options.door) return;
      if (!force && now() < retryAfter) return;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (closed || !on() || open || !options.door) return;
        const targetPort = wantedPort;
        try {
          identity ??= loadIdentity(options.stateDir, now);
          const opened = await options.door.open({
            port: targetPort,
            tls: { cert: identity.cert, key: identity.key },
            authorize: (req, path) => guard.authorize(req, path),
          });
          if (closed || !on() || targetPort !== wantedPort) {
            await Promise.resolve(opened.close()).catch(() => {});
            if (closed || !on()) { lastError = null; retryFailures = 0; retryAfter = 0; return; }
            continue;
          }
          open = opened;
          lastError = null;
          retryFailures = 0;
          retryAfter = 0;
          return;
        } catch (error) {
          const errno = (error as NodeJS.ErrnoException).code;
          if (isTlsError(error)) identity = null;
          lastError = errno === "EADDRINUSE" ? `port ${targetPort} is in use by another program` : error instanceof Error ? error.message : String(error);
          retryFailures = Math.min(retryFailures + 1, 5);
          retryAfter = now() + Math.min(30_000, 1000 * (2 ** retryFailures));
          return;
        }
      }
    } finally {
      syncing = false;
    }
  }

  /** Open or close the door to match the plugin switch and the port setting. */
  const sync = (force = true): Promise<void> => serialize(() => syncLocked(force));

  const timer = setInterval(() => { if (!syncing && !closed) void sync(false); }, 1000);
  timer.unref();

  const link = (code: string, where: DoorAddresses): string => {
    const params = new URLSearchParams({
      c: code,
      f: Buffer.from(identity!.fingerprint, "hex").toString("base64url"),
      p: String(wantedPort),
      n: cleanName(hostname(), 24) || "Xueness",
    });
    if (where.lan.length) params.set("l", where.lan.join(","));
    if (where.tailscale.length) params.set("t", where.tailscale.join(","));
    return "xueness-remote://v1?" + params.toString();
  };
  const status = (): Row => ({
    ok: true, enabled: on(), available: !!options.door, listening: !!open, port: wantedPort,
    error: lastError, addresses: addresses(), fingerprint: identity?.fingerprint ?? null, devices: devices.list(),
  });

  async function switchPort(port: number): Promise<Reply> {
    if (closed || !on()) return [403, { error: "plugin disabled or dependency unavailable: phone_remote", plugin: "phone_remote", code: "plugin_disabled" }];
    if (!options.door) {
      writePort(options.stateDir, port);
      wantedPort = port;
      return [200, status()];
    }
    if (open && open.port === port) {
      writePort(options.stateDir, port);
      wantedPort = port;
      lastError = null;
      retryFailures = 0;
      retryAfter = 0;
      return [200, status()];
    }
    let next: PhoneDoorHandle;
    try {
      identity ??= loadIdentity(options.stateDir, now);
      next = await options.door.open({
        port,
        tls: { cert: identity.cert, key: identity.key },
        authorize: (req, path) => guard.authorize(req, path),
      });
    } catch (error) {
      const errno = (error as NodeJS.ErrnoException).code;
      if (errno === "EADDRINUSE") return [409, { error: `port ${port} is in use by another program`, code: "port_in_use" }];
      if (isTlsError(error)) identity = null;
      return [500, { error: error instanceof Error ? error.message : String(error), code: "door_open_failed" }];
    }
    if (closed || !on()) {
      await Promise.resolve(next.close()).catch(() => {});
      return [403, { error: "plugin disabled or dependency unavailable: phone_remote", plugin: "phone_remote", code: "plugin_disabled" }];
    }
    try {
      writePort(options.stateDir, port);
    } catch (error) {
      await Promise.resolve(next.close()).catch(() => {});
      throw error;
    }
    const previous = open;
    open = next;
    wantedPort = port;
    lastError = null;
    retryFailures = 0;
    retryAfter = 0;
    if (previous) await Promise.resolve(previous.close()).catch(() => {});
    return [200, status()];
  }

  const owns = (_method: string, parts: readonly string[]): boolean => parts[0] === "api" && parts[1] === "phone-remote";
  async function dispatch(method: string, parts: string[], _query: unknown, data: Row, request?: { remoteAddress?: string; device?: string }): Promise<Reply | null> {
    if (!owns(method, parts)) return null;
    if (!on()) return [403, { error: "plugin disabled or dependency unavailable: phone_remote", plugin: "phone_remote", code: "plugin_disabled" }];
    const [, , kind, id] = parts;
    const isPairRoute = method === "POST" && kind === "pair" && parts.length === 3;
    if (!isPairRoute && request?.device) {
      return [403, { error: "this action is only available on the desktop itself", code: "desktop_only" }];
    }
    if (method === "GET" && parts.length === 2) { identity ??= loadIdentity(options.stateDir, now); return [200, status()]; }
    if (method === "POST" && kind === "pairing" && parts.length === 3) {
      if (!open) return [409, { error: lastError ?? "the phone door is not open yet", code: "phone_door_closed" }];
      if (devices.list().length >= MAX_DEVICES) return [409, { error: "too many paired phones: remove one on the desktop first", code: "too_many_devices" }];
      const where = addresses();
      if (where.lan.length + where.tailscale.length === 0) return [409, { error: "no local network or Tailscale address is available", code: "no_network_address" }];
      identity ??= loadIdentity(options.stateDir, now);
      devices.clearCodes();
      const issued = devices.newCode();
      const text = link(issued.code, where);
      return [200, { ok: true, ...issued, link: text, qrSvg: qrSvg(text), fingerprint: identity.fingerprint }];
    }
    if (method === "DELETE" && kind === "pairing" && parts.length === 3) {
      devices.clearCodes();
      return [200, { ok: true }];
    }
    if (method === "POST" && kind === "settings" && parts.length === 3) {
      const port = data.port;
      if (!Number.isInteger(port) || (port as number) < 1024 || (port as number) > 65535) {
        return [400, { error: "port must be a whole number from 1024 to 65535", code: "invalid_port" }];
      }
      return serialize(() => switchPort(port as number));
    }
    if (method === "DELETE" && kind === "devices" && parts.length === 4 && typeof id === "string") {
      return devices.revoke(id) ? [200, status()] : [404, { error: "no such device", code: "not_found" }];
    }
    if (isPairRoute) {
      const rawAddress = request?.remoteAddress ?? "";
      const address = (rawAddress.includes(":") ? rawAddress.split("%")[0]! : rawAddress) || null;
      const paired = devices.pair(data.code, data.name, address);
      if ("error" in paired) {
        if (paired.error === "too_many_devices") {
          return [409, { error: "too many paired phones: remove one on the desktop first", code: "too_many_devices" }];
        }
        if (address) guard.failPair(address);
        return [403, { error: "this pairing code is wrong or has expired", code: "phone_code_invalid" }];
      }
      if (address) guard.clearFailures(address);
      return [200, { ok: true, token: paired.token, device: paired.device, fingerprint: identity?.fingerprint ?? null }];
    }
    return [405, { error: "method not allowed" }];
  }

  return {
    routes: PHONE_REMOTE_ROUTES, owns, dispatch, sync,
    async close(): Promise<void> {
      closed = true;
      clearInterval(timer);
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
      await closeOpen();
      await serialize(async () => { await closeOpen(); });
    },
    /** Exposed for tests: whether the door is open. */
    listening: (): boolean => !!open,
  };
}

export type PhoneRemote = ReturnType<typeof createPhoneRemote>;
