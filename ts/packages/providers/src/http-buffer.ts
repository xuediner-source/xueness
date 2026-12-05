/**
 * O(1)-amortized byte chunk queue and per-origin Keep-Alive agent pool for `http.ts`.
 */
import http from "node:http";
import https from "node:https";

const MAX_ORIGIN_AGENTS = 64;
const ORIGIN_AGENTS = new Map<string, http.Agent | https.Agent>();

export function originAgent(secure: boolean, host: string, port: number): http.Agent | https.Agent {
  const key = `${secure ? "https" : "http"}://${host}:${port}`;
  const existing = ORIGIN_AGENTS.get(key);
  if (existing) return existing;
  if (ORIGIN_AGENTS.size >= MAX_ORIGIN_AGENTS) {
    const oldest = ORIGIN_AGENTS.keys().next().value;
    if (oldest !== undefined) ORIGIN_AGENTS.delete(oldest);
  }
  const opts = { keepAlive: true, keepAliveMsecs: 15_000, maxSockets: 16, maxFreeSockets: 4 };
  const agent = secure ? new https.Agent({ ...opts, maxCachedSessions: 32 }) : new http.Agent(opts);
  ORIGIN_AGENTS.set(key, agent);
  return agent;
}

/** O(n) buffered chunk queue avoiding O(n^2) `Buffer.concat` on incoming stream chunks. */
export class ByteQueue {
  #chunks: Buffer[] = [];
  #headOffset = 0;
  #buffered = 0;

  get length(): number {
    return this.#buffered;
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.#chunks.push(chunk);
    this.#buffered += chunk.length;
  }

  indexOfByte(byte: number, limit: number): number {
    let scanned = 0;
    for (let i = 0; i < this.#chunks.length && scanned < limit; i += 1) {
      const chunk = this.#chunks[i]!;
      const start = i === 0 ? this.#headOffset : 0;
      const maxEnd = Math.min(chunk.length, start + (limit - scanned));
      const idx = chunk.indexOf(byte, start);
      if (idx >= 0 && idx < maxEnd) return scanned + (idx - start);
      scanned += maxEnd - start;
    }
    return -1;
  }

  take(count: number): Buffer {
    const want = Math.min(count, this.#buffered);
    if (want <= 0) return Buffer.alloc(0);
    const first = this.#chunks[0]!;
    const avail = first.length - this.#headOffset;
    let out: Buffer;
    if (avail >= want) {
      out = first.subarray(this.#headOffset, this.#headOffset + want);
      this.#headOffset += want;
      if (this.#headOffset >= first.length) {
        this.#chunks.shift();
        this.#headOffset = 0;
      }
    } else {
      const parts: Buffer[] = [];
      let remaining = want;
      while (remaining > 0 && this.#chunks.length > 0) {
        const head = this.#chunks[0]!;
        const start = this.#headOffset;
        const take = Math.min(head.length - start, remaining);
        parts.push(head.subarray(start, start + take));
        remaining -= take;
        if (start + take >= head.length) {
          this.#chunks.shift();
          this.#headOffset = 0;
        } else {
          this.#headOffset = start + take;
        }
      }
      out = Buffer.concat(parts, want);
    }
    this.#buffered -= want;
    return out;
  }
}
