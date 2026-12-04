/**
 * The phone door's TLS identity: a self-signed EC P-256 certificate made with node:crypto alone (a minimal
 * X.509 v1 certificate, DER-encoded by hand), kept under `<state>/phone-remote/tls/`. The phone pins it by
 * the SHA-256 fingerprint the pairing QR code carries, so no certificate authority is involved and a
 * different certificate on the same address is refused by the phone.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface DoorIdentity { cert: string; key: string; fingerprint: string }

const tlv = (tag: number, content: Buffer): Buffer => {
  const n = content.length;
  const length = n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]);
  return Buffer.concat([Buffer.from([tag]), length, content]);
};
const sequence = (...parts: Buffer[]): Buffer => tlv(0x30, Buffer.concat(parts));
const integer = (bytes: Buffer): Buffer => tlv(0x02, bytes[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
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
const utcTime = (date: Date): Buffer => tlv(0x17, Buffer.from(date.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z", "ascii"));
const name = (commonName: string): Buffer => sequence(tlv(0x31, sequence(oid("2.5.4.3"), tlv(0x0c, Buffer.from(commonName, "utf8")))));
const pem = (label: string, der: Buffer): string => `-----BEGIN ${label}-----\n${der.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`;

/** A new self-signed certificate, valid from yesterday for ten years. */
export function makeIdentity(now = new Date()): DoorIdentity {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const ecdsaSha256 = sequence(oid("1.2.840.10045.4.3.2"));
  const subject = name("Xueness phone remote");
  const notBefore = new Date(now.getTime() - 86_400_000), notAfter = new Date(now.getTime() + 10 * 365 * 86_400_000);
  const serial = randomBytes(16); serial[0]! &= 0x7f;
  const tbs = sequence(integer(serial), ecdsaSha256, subject, sequence(utcTime(notBefore), utcTime(notAfter)), subject,
    publicKey.export({ type: "spki", format: "der" }));
  const signature = sign("sha256", tbs, privateKey);
  const der = sequence(tbs, ecdsaSha256, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
  return { cert: pem("CERTIFICATE", der), key: privateKey.export({ type: "pkcs8", format: "pem" }) as string, fingerprint: createHash("sha256").update(der).digest("hex") };
}

/** The SHA-256 fingerprint of a PEM certificate's DER bytes, lower-case hex. */
export function fingerprintOf(certPem: string): string {
  return createHash("sha256").update(new X509Certificate(certPem).raw).digest("hex");
}

/** The stored identity, made on first use. A file that does not parse is replaced (phones then pair again). */
export function loadIdentity(stateDir: string): DoorIdentity {
  const dir = join(stateDir, "phone-remote", "tls");
  const certPath = join(dir, "door-cert.pem"), keyPath = join(dir, "door-key.pem");
  if (existsSync(certPath) && existsSync(keyPath)) {
    try {
      const cert = readFileSync(certPath, "utf8"), key = readFileSync(keyPath, "utf8");
      return { cert, key, fingerprint: fingerprintOf(cert) };
    } catch { /* replaced below */ }
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const identity = makeIdentity();
  for (const [path, text] of [[keyPath, identity.key], [certPath, identity.cert]] as const) {
    writeFileSync(path + ".tmp", text, { mode: 0o600 });
    renameSync(path + ".tmp", path);
  }
  return identity;
}
