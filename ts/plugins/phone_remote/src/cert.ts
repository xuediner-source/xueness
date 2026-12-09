/**
 * The phone door's TLS identity: a self-signed EC P-256 certificate made with node:crypto alone (an X.509 v3
 * certificate, DER-encoded by hand), kept under `<state>/phone-remote/tls/`. The phone pins it by the SHA-256
 * fingerprint the pairing QR code carries, so no certificate authority is involved and a different certificate
 * on the same address is refused by the phone.
 */
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { ensurePrivateDir, readPrivateText, writePrivateFile } from "./storage.ts";

export interface DoorIdentity { cert: string; key: string; fingerprint: string }

const tlv = (tag: number, content: Buffer): Buffer => {
  const n = content.length;
  const length = n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]);
  return Buffer.concat([Buffer.from([tag]), length, content]);
};
const sequence = (...parts: Buffer[]): Buffer => tlv(0x30, Buffer.concat(parts));
/** Minimal positive ASN.1 DER INTEGER encoding (X.690 §8.3.2). */
const integer = (bytes: Buffer): Buffer => {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0 && (bytes[start + 1]! & 0x80) === 0) start++;
  const trimmed = start > 0 ? bytes.subarray(start) : bytes;
  return tlv(0x02, trimmed[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed);
};
const oid = (dotted: string): Buffer => {
  const [a, b, ...rest] = dotted.split(".").map(Number);
  const out = [a! * 40 + b!];
  for (const value of rest) {
    const chunk: number[] = [value & 0x7f];
    for (let v = value >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
};
/** RFC 5280 §4.1.2.5.1: UTCTime through 2049, GeneralizedTime from 2050 onward. */
const x509Time = (date: Date): Buffer => {
  const stamp = date.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z";
  return date.getUTCFullYear() >= 2050
    ? tlv(0x18, Buffer.from(stamp, "ascii"))
    : tlv(0x17, Buffer.from(stamp.slice(2), "ascii"));
};
const name = (commonName: string): Buffer => sequence(tlv(0x31, sequence(oid("2.5.4.3"), tlv(0x0c, Buffer.from(commonName, "utf8")))));
const pem = (label: string, der: Buffer): string => `-----BEGIN ${label}-----\n${der.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`;

function v3Extensions(): Buffer {
  const boolTrue = tlv(0x01, Buffer.from([0xff]));
  const basicConstraints = sequence(oid("2.5.29.19"), boolTrue, tlv(0x04, sequence()));
  const keyUsage = sequence(oid("2.5.29.15"), boolTrue, tlv(0x04, tlv(0x03, Buffer.from([0x07, 0x80]))));
  const extKeyUsage = sequence(oid("2.5.29.37"), tlv(0x04, sequence(oid("1.3.6.1.5.5.7.3.1"))));
  return tlv(0xa3, sequence(basicConstraints, keyUsage, extKeyUsage));
}

/** Verify PEM syntax, cert-to-private-key match and validity window; return the validated identity. */
function validateIdentity(cert: string, key: string, nowMs: number): DoorIdentity {
  const x509 = new X509Certificate(cert);
  const privateKey = createPrivateKey(key);
  if (!x509.checkPrivateKey(privateKey)) throw new Error("door certificate does not match private key");
  const validTo = Date.parse(x509.validTo);
  if (!Number.isFinite(validTo) || validTo <= nowMs) throw new Error("door certificate has expired");
  const validFrom = Date.parse(x509.validFrom);
  if (Number.isFinite(validFrom) && validFrom > nowMs + 86_400_000) throw new Error("door certificate is not yet valid");
  const fingerprint = createHash("sha256").update(x509.raw).digest("hex");
  return { cert, key, fingerprint };
}

/** A new self-signed X.509 v3 certificate, valid from yesterday for ten years. */
export function makeIdentity(now = new Date()): DoorIdentity {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const ecdsaSha256 = sequence(oid("1.2.840.10045.4.3.2"));
  const subject = name("Xueness phone remote");
  const notBefore = new Date(now.getTime() - 86_400_000), notAfter = new Date(now.getTime() + 10 * 365 * 86_400_000);
  // Guarantee a positive 16-byte minimal DER serial (0x40..0x7f leading byte).
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x3f) | 0x40;
  const version = tlv(0xa0, integer(Buffer.from([2])));
  const tbs = sequence(
    version,
    integer(serial),
    ecdsaSha256,
    subject,
    sequence(x509Time(notBefore), x509Time(notAfter)),
    subject,
    publicKey.export({ type: "spki", format: "der" }),
    v3Extensions(),
  );
  const signature = sign("sha256", tbs, privateKey);
  const der = sequence(tbs, ecdsaSha256, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
  const cert = pem("CERTIFICATE", der);
  const key = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  return validateIdentity(cert, key, now.getTime());
}

/** The SHA-256 fingerprint of a PEM certificate's DER bytes, lower-case hex. */
export function fingerprintOf(certPem: string): string {
  return createHash("sha256").update(new X509Certificate(certPem).raw).digest("hex");
}

/** False only when nothing is at `path`; any other stat failure counts as present (it may be locked, not gone). */
function present(path: string): boolean {
  try { lstatSync(path); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
}

/**
 * The stored identity, made on first use. A corrupt, mismatched or expired pair is replaced (phones then pair
 * again). A file that exists but cannot be read right now (locked by a scanner, a permission hiccup) is an error,
 * not a reason to mint a new certificate: replacing it would silently unpair every phone. The door retries later.
 */
export function loadIdentity(stateDir: string, now: () => number = Date.now): DoorIdentity {
  const dir = join(stateDir, "phone-remote", "tls");
  const certPath = join(dir, "door-cert.pem"), keyPath = join(dir, "door-key.pem");
  const cert = readPrivateText(certPath, 64 * 1024);
  const key = readPrivateText(keyPath, 64 * 1024);
  if ((cert === null && present(certPath)) || (key === null && present(keyPath))) {
    throw new Error("the phone door certificate could not be read; try again shortly");
  }
  if (cert !== null && key !== null) {
    try {
      return validateIdentity(cert, key, now());
    } catch { /* replaced below */ }
  }
  const safeDir = ensurePrivateDir(stateDir, "phone-remote", "tls");
  const identity = makeIdentity(new Date(now()));
  writePrivateFile(safeDir, "door-key.pem", identity.key);
  writePrivateFile(safeDir, "door-cert.pem", identity.cert);
  return identity;
}
