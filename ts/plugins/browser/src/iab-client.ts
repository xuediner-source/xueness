/**
 * Authenticated loopback HTTP client for the Electron In-App Browser (IAB)
 * bridge (`XUENESS_IAB_URL` + `XUENESS_IAB_TOKEN`). Strictly restricts targets
 * to loopback HTTP and omits Origin headers so the desktop bridge's CSRF/origin
 * guards accept backend-originated requests while rejecting web pages.
 */
import http from "node:http";
import { MAX_RESPONSE } from "./worker.ts";

type Row = Record<string, unknown>;

export interface IabConfig {
  baseUrl: string;
  host: string;
  port: number;
  token: string;
}

export interface IabHttpResponse {
  status: number;
  data: Row;
}

export interface IabClient {
  readonly config: IabConfig;
  health(timeoutMs?: number): Promise<boolean>;
  request(method: "GET" | "POST" | "DELETE", path: string, body?: Row, timeoutMs?: number): Promise<IabHttpResponse>;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** Extracts and validates loopback IAB bridge coordinates from env. */
export function iabConfigFromEnv(env: NodeJS.ProcessEnv = process.env): IabConfig | null {
  const rawUrl = typeof env.XUENESS_IAB_URL === "string" ? env.XUENESS_IAB_URL.trim() : "";
  const token = typeof env.XUENESS_IAB_TOKEN === "string" ? env.XUENESS_IAB_TOKEN.trim() : "";
  if (!rawUrl || !token || token.length > 512) return null;
  let parsed: URL;
  try { parsed = new URL(rawUrl); } catch { return null; }
  if (parsed.protocol !== "http:" || parsed.username || parsed.password) return null;
  if (parsed.pathname !== "/" && parsed.pathname !== "") return null;
  if (parsed.search || parsed.hash) return null;
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) return null;
  const port = parsed.port ? Number(parsed.port) : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const cleanHost = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  return { baseUrl: `${parsed.protocol}//${parsed.host}`, host: cleanHost, port, token };
}

export function createIabClient(config: IabConfig): IabClient {
  const request = (method: "GET" | "POST" | "DELETE", path: string, body?: Row, timeoutMs = 20_000): Promise<IabHttpResponse> =>
    new Promise((resolve, reject) => {
      const payload = body !== undefined && method !== "GET" ? JSON.stringify(body) : "";
      const headers: Record<string, string | number> = {
        Authorization: `Bearer ${config.token}`,
        Accept: "application/json",
      };
      if (payload) {
        headers["Content-Type"] = "application/json";
        headers["Content-Length"] = Buffer.byteLength(payload, "utf8");
      }
      const req = http.request({
        hostname: config.host,
        port: config.port,
        method,
        path: path.startsWith("/") ? path : `/${path}`,
        headers,
      }, (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let overflow = false;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_RESPONSE) {
            overflow = true;
            req.destroy(new Error("IAB response exceeded size limit"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (overflow) return;
          const raw = Buffer.concat(chunks, total).toString("utf8");
          let parsed: unknown = {};
          if (raw.trim()) {
            try { parsed = JSON.parse(raw); } catch { parsed = { ok: false, error: "invalid IAB JSON response" }; }
          }
          const data: Row = parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? parsed as Row
            : { ok: false, error: "invalid IAB response" };
          resolve({ status: res.statusCode ?? 0, data });
        });
      });
      const timer = setTimeout(() => {
        req.destroy(new Error("IAB request timed out"));
      }, Math.max(250, timeoutMs));
      timer.unref();
      req.once("close", () => clearTimeout(timer));
      req.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      if (payload) req.write(payload, "utf8");
      req.end();
    });

  return {
    config,
    async health(timeoutMs = 1500): Promise<boolean> {
      try {
        const res = await request("GET", "/health", undefined, timeoutMs);
        return res.status === 200 && res.data.ok === true && res.data.ready === true;
      } catch {
        return false;
      }
    },
    request,
  };
}
