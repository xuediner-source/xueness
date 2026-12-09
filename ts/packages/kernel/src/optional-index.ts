/**
 * The signed index of official plugin packages (`plugin-index-2.json` in xueness-marketplace): every released version
 * of every official plugin, with the oldest host each one runs on, signed with the marketplace's release key.
 *
 * A host trusts a package when its own build pins it or when an index it verified lists it, so plugins can update
 * without a new application. The keys below are the only ones that can sign an index; the index itself can only
 * name packages on the official repository, and every byte of a package is still checked against its entry.
 *
 * Envelope: `{ schema: 1, keyId, payload, signature }`, where `payload` is the signed JSON text
 * `{ schema: 1, sequence, issuedAt, artifacts: [{ key, id, packageId, version, minHost, sha256, bytes, url, files }] }`.
 */
import { createPublicKey, verify } from "node:crypto";

export const OFFICIAL_PACKAGE_ORIGIN = "https://raw.githubusercontent.com/xuediner-source/xueness-marketplace/main/packages/";
/**
 * Hosts up to 0.2.5 read `plugin-index.json` and refuse the whole index over a plugin id they do not know, so that
 * file only ever lists the plugins they know. Later hosts read `plugin-index-2.json`, which lists every plugin;
 * they skip entries for plugins added after their release.
 */
export const OPTIONAL_INDEX_URL = "https://raw.githubusercontent.com/xuediner-source/xueness-marketplace/main/plugin-index-2.json";
export const MAX_INDEX_BYTES = 4 * 1024 * 1024;
/** Ed25519 public keys allowed to sign the index, by key id (the first 16 hex digits of the key's SPKI SHA-256). */
export const OPTIONAL_INDEX_KEYS: Readonly<Record<string, string>> = {
  ceb8731e2af72b3e: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEADFokBgM+CBNC9t3HGINqhuyLsE/EDoU+SmMCSPkGSX0=\n-----END PUBLIC KEY-----\n",
};

export type IndexedFile = { path: string; bytes: number; sha256: string; executable: boolean };
export type IndexedArtifact = { key: string; id: string; packageId: string; version: string; minHost: string; sha256: string; bytes: number; url: string; files: IndexedFile[] };
export type OptionalIndex = { sequence: number; issuedAt: string; artifacts: IndexedArtifact[] };

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** Compares two `x.y.z` versions; anything else sorts as 0.0.0. */
export function compareVersions(left: string, right: string): number {
  const parts = (value: string): number[] => VERSION.test(value) ? value.split(".").map(Number) : [0, 0, 0];
  const a = parts(left), b = parts(right);
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index]! < b[index]! ? -1 : 1;
  return 0;
}

function artifactOf(raw: unknown, ids: readonly string[]): IndexedArtifact | null {
  if (!isRow(raw)) return null;
  const { key, id, packageId, version, minHost, sha256, bytes, url, files } = raw;
  if (typeof id !== "string" || !ids.includes(id) || typeof key !== "string" || !new RegExp(`^${id}(@[a-z0-9]+-[a-z0-9]+)?$`).test(key)) return null;
  if (typeof packageId !== "string" || !/^xueness-[a-z0-9-]{1,40}$/.test(packageId)) return null;
  if (typeof version !== "string" || !VERSION.test(version) || typeof minHost !== "string" || !VERSION.test(minHost)) return null;
  if (typeof sha256 !== "string" || !HEX64.test(sha256) || !Number.isSafeInteger(bytes) || (bytes as number) <= 0 || (bytes as number) > 256 * 1024 * 1024) return null;
  if (typeof url !== "string" || !url.startsWith(OFFICIAL_PACKAGE_ORIGIN) || !/^[A-Za-z0-9._-]{1,160}\.json\.gz$/.test(url.slice(OFFICIAL_PACKAGE_ORIGIN.length))) return null;
  if (!Array.isArray(files) || !files.length || files.length > 4000) return null;
  const listed: IndexedFile[] = [];
  for (const file of files) {
    if (!isRow(file) || typeof file.path !== "string" || !file.path || file.path.length > 400 || !Number.isSafeInteger(file.bytes) || (file.bytes as number) < 0
      || typeof file.sha256 !== "string" || !HEX64.test(file.sha256) || typeof file.executable !== "boolean") return null;
    listed.push({ path: file.path, bytes: file.bytes as number, sha256: file.sha256, executable: file.executable });
  }
  return { key, id, packageId, version, minHost, sha256, bytes: bytes as number, url, files: listed };
}

/** The index in `text` when one of `keys` signed it and every entry is well formed; null otherwise. */
export function parseOptionalIndex(text: string, ids: readonly string[], keys: Readonly<Record<string, string>> = OPTIONAL_INDEX_KEYS): OptionalIndex | null {
  if (text.length > MAX_INDEX_BYTES) return null;
  let envelope: unknown;
  try { envelope = JSON.parse(text); } catch { return null; }
  if (!isRow(envelope) || envelope.schema !== 1 || typeof envelope.keyId !== "string" || !Object.hasOwn(keys, envelope.keyId)
    || typeof envelope.payload !== "string" || typeof envelope.signature !== "string") return null;
  try {
    const signature = Buffer.from(envelope.signature, "base64");
    if (signature.length !== 64 || !verify(null, Buffer.from(envelope.payload, "utf8"), createPublicKey(keys[envelope.keyId]!), signature)) return null;
  } catch { return null; }
  let payload: unknown;
  try { payload = JSON.parse(envelope.payload); } catch { return null; }
  if (!isRow(payload) || payload.schema !== 1 || !Number.isSafeInteger(payload.sequence) || (payload.sequence as number) < 1
    || typeof payload.issuedAt !== "string" || !Array.isArray(payload.artifacts) || payload.artifacts.length > 2000) return null;
  const artifacts: IndexedArtifact[] = [];
  for (const raw of payload.artifacts) {
    // A plugin released after this host is not one it can load: skip its entries rather than refuse the index.
    if (isRow(raw) && typeof raw.id === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(raw.id) && !ids.includes(raw.id)) continue;
    const artifact = artifactOf(raw, ids);
    if (!artifact) return null;
    artifacts.push(artifact);
  }
  return { sequence: payload.sequence as number, issuedAt: payload.issuedAt.slice(0, 40), artifacts };
}
