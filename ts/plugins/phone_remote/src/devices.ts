/**
 * Paired phones and pairing codes.
 *
 * A pairing code is shown on the desktop (QR code), lives five minutes and is used once; the phone trades it
 * for a device token. Only the token's SHA-256 is stored (`<state>/phone-remote/devices.json`), so the file
 * does not grant access by itself. Each device can be revoked from the desktop.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const MAX_DEVICES = 16;
export const CODE_TTL_MS = 5 * 60_000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const TOKEN = /^xnp_[A-Za-z0-9_-]{43}$/;

export interface Device { id: string; name: string; tokenSha256: string; createdAt: string; lastSeenAt: string | null; lastAddress: string | null }
export type PublicDevice = Omit<Device, "tokenSha256">;

const sha = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();
const cleanName = (value: unknown): string => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 60) : "";

export class DeviceRegistry {
  readonly #file: string;
  readonly #now: () => number;
  #codes = new Map<string, number>();
  #devices: Device[];
  /** Last time each device was written as seen, so a busy phone does not rewrite the file on every request. */
  #seenWritten = new Map<string, number>();

  constructor(stateDir: string, now: () => number = Date.now) {
    this.#file = join(stateDir, "phone-remote", "devices.json");
    this.#now = now;
    this.#devices = this.#read();
  }

  #read(): Device[] {
    if (!existsSync(this.#file)) return [];
    try {
      const data = JSON.parse(readFileSync(this.#file, "utf8")) as { devices?: unknown };
      return (Array.isArray(data.devices) ? data.devices : []).filter((row): row is Device => !!row && typeof row === "object"
        && typeof (row as Device).id === "string" && /^[0-9a-f]{64}$/.test(String((row as Device).tokenSha256))).slice(0, MAX_DEVICES);
    } catch { return []; }
  }

  #write(): void {
    mkdirSync(join(this.#file, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(this.#file + ".tmp", JSON.stringify({ devices: this.#devices }, null, 2) + "\n", { mode: 0o600 });
    renameSync(this.#file + ".tmp", this.#file);
  }

  list(): PublicDevice[] { return this.#devices.map(({ tokenSha256: _token, ...row }) => ({ ...row })); }

  /** A new one-time pairing code; older unused codes stay valid until they expire. */
  newCode(): { code: string; expiresAt: string } {
    const now = this.#now();
    for (const [code, expires] of this.#codes) if (expires <= now) this.#codes.delete(code);
    const bytes = randomBytes(10);
    const code = Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
    this.#codes.set(code, now + CODE_TTL_MS);
    return { code, expiresAt: new Date(now + CODE_TTL_MS).toISOString() };
  }

  /** Trade a pairing code for a device token (shown once, never stored). Null when the code is unknown or used. */
  pair(code: unknown, nameValue: unknown, address: string | null): { device: PublicDevice; token: string } | { error: string } {
    const key = typeof code === "string" ? code.trim().toUpperCase() : "";
    const expires = this.#codes.get(key);
    if (!expires || expires <= this.#now()) { this.#codes.delete(key); return { error: "invalid_code" }; }
    if (this.#devices.length >= MAX_DEVICES) return { error: "too_many_devices" };
    this.#codes.delete(key);
    const token = "xnp_" + randomBytes(32).toString("base64url");
    const stamp = new Date(this.#now()).toISOString();
    const device: Device = { id: randomUUID().replaceAll("-", "").slice(0, 16), name: cleanName(nameValue) || "Phone", tokenSha256: sha(token).toString("hex"), createdAt: stamp, lastSeenAt: stamp, lastAddress: address };
    this.#devices.push(device);
    this.#write();
    const { tokenSha256: _hash, ...shown } = device;
    return { device: shown, token };
  }

  /** The device a token belongs to, or null. Compared by hash in constant time. */
  check(token: string, address: string | null): PublicDevice | null {
    if (!TOKEN.test(token)) return null;
    const presented = sha(token);
    const device = this.#devices.find((row) => timingSafeEqual(Buffer.from(row.tokenSha256, "hex"), presented));
    if (!device) return null;
    const now = this.#now();
    if (now - (this.#seenWritten.get(device.id) ?? 0) > 60_000 || device.lastAddress !== address) {
      device.lastSeenAt = new Date(now).toISOString(); device.lastAddress = address;
      this.#seenWritten.set(device.id, now);
      try { this.#write(); } catch { /* the next request retries */ }
    }
    const { tokenSha256: _hash, ...shown } = device;
    return shown;
  }

  revoke(id: string): boolean {
    const before = this.#devices.length;
    this.#devices = this.#devices.filter((row) => row.id !== id);
    if (this.#devices.length === before) return false;
    this.#write();
    return true;
  }
}
