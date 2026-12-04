/**
 * Paired phones and pairing codes.
 *
 * A pairing code is shown on the desktop (QR code), lives five minutes and is used once; the phone trades it
 * for a device token. Only the token's SHA-256 is stored (`<state>/phone-remote/devices.json`), so the file
 * does not grant access by itself. Each device can be revoked from the desktop.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { ensurePrivateDir, readPrivateText, writePrivateFile } from "./storage.ts";

export const MAX_DEVICES = 16;
export const CODE_TTL_MS = 5 * 60_000;
const MAX_ACTIVE_CODES = 4;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const TOKEN = /^xnp_[A-Za-z0-9_-]{43}$/;
const DEVICE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const BIDI_CONTROLS = /[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const ASCII_CONTROLS = /[\u0000-\u001f\u007f-\u009f]+/g;

export interface Device { id: string; name: string; tokenSha256: string; createdAt: string; lastSeenAt: string | null; lastAddress: string | null }
export type PublicDevice = Omit<Device, "tokenSha256">;

const sha = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();

/** Strip Unicode bidi overrides and control characters, then truncate cleanly by code points. */
export function cleanName(value: unknown, maxCodePoints = 60): string {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(BIDI_CONTROLS, "").replace(ASCII_CONTROLS, " ").replace(/\s+/g, " ").trim();
  return Array.from(cleaned).slice(0, maxCodePoints).join("").trim();
}

const validIso = (value: unknown): value is string => typeof value === "string" && value.length <= 64 && Number.isFinite(Date.parse(value));

export class DeviceRegistry {
  readonly #stateDir: string;
  readonly #file: string;
  readonly #now: () => number;
  #codes = new Map<string, number>();
  #devices: Device[];
  /** Last time each device was written as seen, so a busy phone does not rewrite the file on every request. */
  #seenWritten = new Map<string, number>();

  constructor(stateDir: string, now: () => number = Date.now) {
    this.#stateDir = stateDir;
    this.#file = join(stateDir, "phone-remote", "devices.json");
    this.#now = now;
    this.#devices = this.#read();
  }

  #read(): Device[] {
    const raw = readPrivateText(this.#file, 256 * 1024);
    if (raw === null) return [];
    try {
      const data = JSON.parse(raw) as { devices?: unknown };
      if (!Array.isArray(data.devices)) return [];
      const seen = new Set<string>();
      const out: Device[] = [];
      for (const item of data.devices) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const row = item as Record<string, unknown>;
        if (typeof row.id !== "string" || !DEVICE_ID.test(row.id) || seen.has(row.id)) continue;
        if (typeof row.tokenSha256 !== "string" || !/^[0-9a-f]{64}$/.test(row.tokenSha256)) continue;
        if (!validIso(row.createdAt)) continue;
        seen.add(row.id);
        out.push({
          id: row.id,
          name: cleanName(row.name) || "Phone",
          tokenSha256: row.tokenSha256,
          createdAt: row.createdAt,
          lastSeenAt: validIso(row.lastSeenAt) ? row.lastSeenAt : null,
          lastAddress: typeof row.lastAddress === "string" && row.lastAddress.length <= 64 ? cleanName(row.lastAddress, 64) || null : null,
        });
        if (out.length >= MAX_DEVICES) break;
      }
      return out;
    } catch { return []; }
  }

  #write(devices: readonly Device[]): void {
    const dir = ensurePrivateDir(this.#stateDir, "phone-remote");
    writePrivateFile(dir, "devices.json", JSON.stringify({ devices }, null, 2) + "\n", { backup: true });
  }

  list(): PublicDevice[] { return this.#devices.map(({ tokenSha256: _token, ...row }) => ({ ...row })); }

  /** Revoke all currently active unredeemed pairing codes. */
  clearCodes(): void { this.#codes.clear(); }

  /** A new one-time pairing code; expired entries are purged and active codes stay bounded. */
  newCode(): { code: string; expiresAt: string } {
    const now = this.#now();
    for (const [code, expires] of this.#codes) if (expires <= now) this.#codes.delete(code);
    while (this.#codes.size >= MAX_ACTIVE_CODES) this.#codes.delete(this.#codes.keys().next().value!);
    const bytes = randomBytes(10);
    const code = Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
    this.#codes.set(code, now + CODE_TTL_MS);
    return { code, expiresAt: new Date(now + CODE_TTL_MS).toISOString() };
  }

  /** Trade a pairing code for a device token (shown once, never stored). */
  pair(code: unknown, nameValue: unknown, address: string | null): { device: PublicDevice; token: string } | { error: "phone_code_invalid" | "too_many_devices" } {
    const key = typeof code === "string" ? code.trim().toUpperCase() : "";
    const expires = this.#codes.get(key);
    if (!expires || expires <= this.#now()) { this.#codes.delete(key); return { error: "phone_code_invalid" }; }
    if (this.#devices.length >= MAX_DEVICES) return { error: "too_many_devices" };
    const token = "xnp_" + randomBytes(32).toString("base64url");
    const stamp = new Date(this.#now()).toISOString();
    const device: Device = { id: randomUUID().replaceAll("-", "").slice(0, 16), name: cleanName(nameValue) || "Phone", tokenSha256: sha(token).toString("hex"), createdAt: stamp, lastSeenAt: stamp, lastAddress: address };
    const next = [...this.#devices, device];
    this.#write(next);
    this.#codes.delete(key);
    this.#devices = next;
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
      const updated: Device = { ...device, lastSeenAt: new Date(now).toISOString(), lastAddress: address };
      const next = this.#devices.map((row) => row.id === device.id ? updated : row);
      this.#seenWritten.set(device.id, now);
      try {
        this.#write(next);
        this.#devices = next;
        const { tokenSha256: _hash, ...shown } = updated;
        return shown;
      } catch { /* the next request retries */ }
    }
    const { tokenSha256: _hash, ...shown } = device;
    return shown;
  }

  revoke(id: string): boolean {
    const next = this.#devices.filter((row) => row.id !== id);
    if (next.length === this.#devices.length) return false;
    this.#write(next);
    this.#devices = next;
    this.#seenWritten.delete(id);
    return true;
  }
}
