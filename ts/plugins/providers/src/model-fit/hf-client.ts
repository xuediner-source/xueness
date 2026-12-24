/**
 * Read-only Hugging Face client: repository metadata and byte ranges of files, never whole weights.
 *
 * - Endpoints are tried in order; a network error, 429 or 5xx moves to the next one.
 * - The access token is sent only to https://huggingface.co, decided again on every redirect hop,
 *   so it never reaches a mirror or a CDN.
 * - Every byte read counts against one budget; the read stops when it is spent.
 */
import { parseGguf, type GgufHeader } from "./gguf.ts";

export const DEFAULT_ENDPOINTS = ["https://huggingface.co"];
export const MIRROR_ENDPOINT = "https://hf-mirror.com";
const TOKEN_HOST = "huggingface.co";

export type HubErrorCode = "not_found" | "gated" | "unauthorized" | "budget" | "network" | "bad_response" | "range_unsupported";

export class HubError extends Error {
  readonly code: HubErrorCode;
  constructor(code: HubErrorCode, message: string) { super(message); this.code = code; }
}

export interface HubOptions {
  endpoints?: string[];
  token?: string | null;
  budgetBytes?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface RepoSibling { rfilename: string; size?: number; lfs?: { sha256?: string; size?: number } }
export interface RepoInfo {
  id: string;
  sha: string | null;
  gated: boolean | string;
  tags: string[];
  siblings: RepoSibling[];
  cardData?: Record<string, unknown>;
  safetensors?: { parameters?: Record<string, number>; total?: number };
  endpoint: string;
}

export function validRepoId(repo: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(repo) && !repo.includes("..");
}

export function validEndpoint(url: string): boolean {
  try { const u = new URL(url); return u.protocol === "https:" && !u.username && !u.password && u.pathname.replace(/\/$/, "") === "" && !u.search; } catch { return false; }
}

const encodePath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

export class HubClient {
  readonly endpoints: string[];
  private readonly token: string | null;
  private readonly budget: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  used = 0;
  requests = 0;

  constructor(options: HubOptions = {}) {
    const endpoints = (options.endpoints?.length ? options.endpoints : DEFAULT_ENDPOINTS).filter(validEndpoint).map((e) => e.replace(/\/$/, ""));
    this.endpoints = endpoints.length ? endpoints : DEFAULT_ENDPOINTS;
    this.token = options.token?.trim() || null;
    this.budget = options.budgetBytes ?? 200 * 1024 * 1024;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** The token travels only to the official host over HTTPS. */
  static tokenAllowed(url: URL): boolean { return url.protocol === "https:" && url.hostname === TOKEN_HOST; }

  private charge(n: number): void {
    this.used += n;
    if (this.used > this.budget) throw new HubError("budget", `read budget of ${this.budget} bytes spent`);
  }

  /** GET with manual redirects so the token rule is applied to every hop. */
  private async request(start: string, headers: Record<string, string>): Promise<Response> {
    let url = new URL(start);
    for (let hop = 0; hop < 6; hop += 1) {
      const h: Record<string, string> = { ...headers, "User-Agent": "xueness-model-fit/1" };
      if (this.token && HubClient.tokenAllowed(url)) h.Authorization = `Bearer ${this.token}`;
      this.requests += 1;
      const response = await this.fetchImpl(url, { headers: h, redirect: "manual", signal: AbortSignal.timeout(this.timeoutMs) });
      if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
        await response.body?.cancel();
        const next = new URL(response.headers.get("location")!, url);
        if (next.protocol !== "https:" && !(next.protocol === "http:" && url.protocol === "http:" && next.hostname === url.hostname)) throw new HubError("bad_response", "redirect to a non-HTTPS address refused");
        url = next;
        continue;
      }
      return response;
    }
    throw new HubError("bad_response", "too many redirects");
  }

  /** Try each endpoint; answers that are about the repository (401/403/404) end the search. */
  private async firstAnswer<T>(path: string, headers: Record<string, string>, read: (r: Response, endpoint: string) => Promise<T>): Promise<T> {
    let last: unknown = null;
    for (const endpoint of this.endpoints) {
      let response: Response;
      try { response = await this.request(endpoint + path, headers); } catch (error) { if (error instanceof HubError) throw error; last = error; continue; }
      if (response.status === 429 || response.status >= 500) { await response.body?.cancel(); last = new HubError("network", `${endpoint} answered ${response.status}`); continue; }
      if (response.status === 404) { await response.body?.cancel(); throw new HubError("not_found", "repository or file not found"); }
      if (response.status === 401) { await response.body?.cancel(); throw new HubError(this.token ? "unauthorized" : "gated", this.token ? "the access token was not accepted" : "the repository needs an access token"); }
      if (response.status === 403) { await response.body?.cancel(); throw new HubError("gated", "access to the repository was refused (gated or private)"); }
      return read(response, endpoint);
    }
    throw last instanceof HubError ? last : new HubError("network", `no endpoint answered${last instanceof Error ? `: ${last.message}` : ""}`);
  }

  async repoInfo(repo: string, revision?: string | null): Promise<RepoInfo> {
    if (!validRepoId(repo)) throw new HubError("not_found", "invalid repository id");
    const path = revision ? `/api/models/${repo}/revision/${encodeURIComponent(revision)}?blobs=true` : `/api/models/${repo}?blobs=true`;
    return this.firstAnswer(path, { Accept: "application/json" }, async (response, endpoint) => {
      if (!response.ok) { await response.body?.cancel(); throw new HubError("bad_response", `repository info answered ${response.status}`); }
      const text = await response.text();
      this.charge(text.length);
      const body = JSON.parse(text) as Record<string, unknown>;
      return {
        id: String(body.id ?? repo), sha: typeof body.sha === "string" ? body.sha : null, gated: (body.gated as boolean | string) ?? false,
        tags: Array.isArray(body.tags) ? body.tags.map(String) : [], siblings: Array.isArray(body.siblings) ? body.siblings as RepoSibling[] : [],
        cardData: body.cardData as Record<string, unknown> | undefined, safetensors: body.safetensors as RepoInfo["safetensors"], endpoint,
      };
    });
  }

  /** Repositories that quantise `repo` into GGUF (best effort; an empty list when the search fails). */
  async ggufDerivatives(repo: string, limit = 8): Promise<string[]> {
    try {
      return await this.firstAnswer(`/api/models?filter=base_model:quantized:${encodeURIComponent(repo)}&filter=gguf&sort=downloads&limit=${limit}`, { Accept: "application/json" }, async (response) => {
        const text = await response.text();
        this.charge(text.length);
        const rows = JSON.parse(text) as Array<{ id?: string }>;
        return Array.isArray(rows) ? rows.map((r) => String(r.id ?? "")).filter(validRepoId) : [];
      });
    } catch { return []; }
  }

  async text(repo: string, revision: string, file: string, maxBytes = 2 * 1024 * 1024): Promise<string> {
    const bytes = await this.range(repo, revision, file, 0, maxBytes);
    return new TextDecoder().decode(bytes);
  }

  /** Bytes [start, endExclusive) of a file; a server that ignores Range is read only up to the end. */
  async range(repo: string, revision: string, file: string, start: number, endExclusive: number): Promise<Uint8Array> {
    const path = `/${repo}/resolve/${encodeURIComponent(revision)}/${encodePath(file)}`;
    return this.firstAnswer(path, { Range: `bytes=${start}-${endExclusive - 1}` }, async (response) => {
      if (response.status === 416) { await response.body?.cancel(); return new Uint8Array(0); }
      if (!response.ok || !response.body) throw new HubError("bad_response", `file read answered ${response.status}`);
      if (response.status !== 206 && start > 0) { await response.body.cancel(); throw new HubError("range_unsupported", "the server does not support partial reads"); }
      return this.readUpTo(response.body, endExclusive - start);
    });
  }

  private async readUpTo(body: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < limit) {
        const { done, value } = await reader.read();
        if (done) break;
        const piece = value.length > limit - total ? value.subarray(0, limit - total) : value;
        this.charge(piece.length);
        chunks.push(piece);
        total += piece.length;
      }
    } finally { await reader.cancel().catch(() => {}); }
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
  }

  /** Read a GGUF header, growing the window (doubling from `first`, at most `max`) and fetching only new bytes. */
  async ggufHeader(repo: string, revision: string, file: string, size: number | null, mode: "full" | "meta" = "full", first = 1024 * 1024, max = 256 * 1024 * 1024): Promise<GgufHeader> {
    return readGgufPrefix((start, end) => this.range(repo, revision, file, start, end), size, mode, first, max);
  }
}

/** Grow a prefix until the GGUF parser is satisfied (window as in Plinth: double, then fixed steps). `read` returns bytes [start, end). */
export async function readGgufPrefix(read: (start: number, end: number) => Promise<Uint8Array>, size: number | null, mode: "full" | "meta", first: number, max: number): Promise<GgufHeader> {
  let buf = new Uint8Array(0);
  let want = Math.min(first, size ?? first);
  for (;;) {
    if (want > buf.length) {
      const more = await read(buf.length, want);
      const grown = new Uint8Array(buf.length + more.length);
      grown.set(buf); grown.set(more, buf.length);
      const reachedEnd = more.length < want - buf.length;
      buf = grown;
      const parsed = parseGguf(buf, mode, size);
      if (parsed.done) return parsed.header;
      if (reachedEnd || (size !== null && buf.length >= size)) throw new Error("GGUF header is truncated");
      if (buf.length >= max) throw new Error(`GGUF header is larger than ${max} bytes`);
      // Doubling keeps the first steps few; past 4 MiB a fixed step avoids reading megabytes beyond a long tokenizer.
      want = Math.min(max, size ?? max, Math.max(parsed.need, Math.min(buf.length * 2, buf.length + 4 * 1024 * 1024)));
      continue;
    }
    throw new Error("GGUF read made no progress");
  }
}
