import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(HERE, "relay-config.json");
const XUENESS_DATA_ROOT = process.env.XUENESS_DESKTOP_DATA || process.env.XUENESS_DATA_DIR || join(os.homedir(), ".xueness");
const DEFAULT_TAVERN_DIR = join(XUENESS_DATA_ROOT, "state", "tavern");
const STANDALONE_GATEWAY_FILE = join(os.homedir(), ".config", "magpie", "gateway.json");
const EMBEDDED_RUNTIME_FILE = join(XUENESS_DATA_ROOT, "state", "magpie", "runtime.json");

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--port" && argv[i + 1]) {
      out.port = Number(argv[++i]);
    } else if (a === "--host" && argv[i + 1]) {
      out.host = argv[++i];
    } else if (a === "--key" && argv[i + 1]) {
      out.key = argv[++i];
    }
  }
  return out;
}

function generateAccessKey() {
  const a = randomBytes(4).toString("hex");
  const b = randomBytes(4).toString("hex");
  return `xn-${a}-${b}`;
}

function loadOrInitConfig(cli) {
  let cfg = null;
  if (existsSync(CONFIG_PATH)) {
    try {
      cfg = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
    } catch {
      cfg = null;
    }
  }
  const merged = {
    host: cfg?.host || "0.0.0.0",
    port: Number.isInteger(cfg?.port) && cfg.port > 0 ? cfg.port : 18425,
    accessKey: typeof cfg?.accessKey === "string" && cfg.accessKey.trim() ? cfg.accessKey.trim() : generateAccessKey(),
    tavernDataDir: typeof cfg?.tavernDataDir === "string" && cfg.tavernDataDir.trim() ? cfg.tavernDataDir : DEFAULT_TAVERN_DIR,
  };
  if (!existsSync(CONFIG_PATH) || !cfg?.accessKey) {
    mkdirSync(HERE, { recursive: true });
    writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2) + "\n", "utf8");
  }
  return {
    ...merged,
    ...(cli.host ? { host: cli.host } : {}),
    ...(Number.isInteger(cli.port) && cli.port >= 1 && cli.port <= 65535 ? { port: cli.port } : {}),
    ...(cli.key ? { accessKey: cli.key } : {}),
  };
}

function isTailscaleIp(ip) {
  const m = /^100\.(\d+)\.\d+\.\d+$/.exec(ip);
  if (!m) return false;
  const second = Number(m[1]);
  return second >= 64 && second <= 127;
}

function isPrivateLanIp(ip) {
  if (/^192\.168\.\d+\.\d+$/.test(ip)) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(ip)) return true;
  const m = /^172\.(\d+)\.\d+\.\d+$/.exec(ip);
  if (m) {
    const second = Number(m[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

function getNetworkUrls(port) {
  const ifaces = os.networkInterfaces();
  const lanUrls = [];
  const tailscaleUrls = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!Array.isArray(addrs)) continue;
    for (const addr of addrs) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      if (addr.address.startsWith("198.18.")) continue; // VPN TUN virtual subnet
      if (isTailscaleIp(addr.address) || /tailscale/i.test(name)) {
        tailscaleUrls.push(`http://${addr.address}:${port}`);
      } else if (isPrivateLanIp(addr.address) && !/virtual|vmware|vbox|hyper-v|wsl|docker/i.test(name)) {
        lanUrls.push(`http://${addr.address}:${port}`);
      }
    }
  }
  return { lanUrls, tailscaleUrls };
}

function readCandidateUpstreams() {
  const candidates = [];
  if (existsSync(STANDALONE_GATEWAY_FILE)) {
    try {
      const g = JSON.parse(readFileSync(STANDALONE_GATEWAY_FILE, "utf8"));
      if (typeof g.addr === "string" && g.addr.includes(":")) {
        const [host, portStr] = g.addr.split(":");
        const port = Number(portStr);
        if (host && Number.isInteger(port) && port > 0) {
          candidates.push({ host, port, source: "standalone-magpie" });
        }
      }
    } catch { /* ignore */ }
  }
  if (existsSync(EMBEDDED_RUNTIME_FILE)) {
    try {
      const r = JSON.parse(readFileSync(EMBEDDED_RUNTIME_FILE, "utf8"));
      const port = Number(r.gatewayPort);
      if (Number.isInteger(port) && port > 0) {
        const addr = `127.0.0.1:${port}`;
        if (!candidates.some((c) => `${c.host}:${c.port}` === addr)) {
          candidates.push({ host: "127.0.0.1", port, source: "xueness-embedded-magpie" });
        }
      }
    } catch { /* ignore */ }
  }
  for (const fallback of [
    { host: "127.0.0.1", port: 3425, source: "default-standalone-port" },
    { host: "127.0.0.1", port: 43425, source: "default-embedded-port" },
  ]) {
    if (!candidates.some((c) => c.host === fallback.host && c.port === fallback.port)) {
      candidates.push(fallback);
    }
  }
  return candidates;
}

async function probeMagpie(host, port) {
  try {
    const res = await fetch(`http://${host}:${port}/`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data && (data.name === "magpie" || Array.isArray(data.apis))) {
      return {
        alive: true,
        host,
        port,
        addr: `${host}:${port}`,
        version: typeof data.version === "string" ? data.version : null,
      };
    }
  } catch { /* offline */ }
  return null;
}

let cachedUpstream = { expiresAt: 0, value: { alive: false, host: "127.0.0.1", port: 3425, addr: null, version: null, source: null } };

async function discoverUpstream(force = false) {
  const now = Date.now();
  if (!force && now < cachedUpstream.expiresAt) return cachedUpstream.value;
  const candidates = readCandidateUpstreams();
  for (const c of candidates) {
    const probed = await probeMagpie(c.host, c.port);
    if (probed) {
      const found = { ...probed, source: c.source };
      cachedUpstream = { expiresAt: now + 2000, value: found };
      return found;
    }
  }
  const miss = { alive: false, host: candidates[0]?.host || "127.0.0.1", port: candidates[0]?.port || 3425, addr: null, version: null, source: null };
  cachedUpstream = { expiresAt: now + 2000, value: miss };
  return miss;
}

function corsHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Relay-Key",
    "Access-Control-Max-Age": "86400",
    ...extra,
  };
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, corsHeaders({
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.length),
    "Cache-Control": "no-store",
  }));
  res.end(body);
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a), "utf8");
  const bufB = Buffer.from(String(b), "utf8");
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function isAuthorized(req, accessKey) {
  const headerKey = typeof req.headers["x-relay-key"] === "string" ? req.headers["x-relay-key"].trim() : "";
  if (headerKey && safeEqual(headerKey, accessKey)) return true;
  const auth = typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
  if (auth.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    if (token && safeEqual(token, accessKey)) return true;
  }
  return false;
}

function isLoopbackRemote(req) {
  const addr = req.socket?.remoteAddress || "";
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function readJsonDir(dirPath) {
  if (!existsSync(dirPath)) return [];
  const items = [];
  for (const name of readdirSync(dirPath).filter((n) => n.endsWith(".json")).sort()) {
    try {
      const obj = JSON.parse(readFileSync(join(dirPath, name), "utf8"));
      if (obj && typeof obj === "object") items.push(obj);
    } catch { /* skip corrupt */ }
  }
  return items;
}

function buildPairingString(cfg) {
  const { lanUrls, tailscaleUrls } = getNetworkUrls(cfg.port);
  const lan = lanUrls[0] || `http://192.168.0.100:${cfg.port}`;
  const ts = tailscaleUrls[0] || "";
  const params = new URLSearchParams({ lan, ...(ts ? { ts } : {}), key: cfg.accessKey });
  return { lan, ts, pairingString: `xueness-relay://v1?${params.toString()}`, lanUrls, tailscaleUrls };
}

function escapeHtml(str) {
  return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function renderPairHtml(cfg, upstream) {
  const info = buildPairingString(cfg);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Xueness 安卓手机配对信息</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #0f1115; color: #f1f5f9; margin: 0; padding: 32px 16px; }
  .card { max-width: 680px; margin: 0 auto; background: #181c24; border: 1px solid #2b313f; border-radius: 14px; padding: 24px; }
  h1 { margin: 0 0 8px; font-size: 20px; }
  .muted { color: #94a3b8; font-size: 13px; margin-bottom: 18px; }
  .row { margin: 14px 0; }
  label { display: block; font-size: 12px; color: #94a3b8; margin-bottom: 6px; }
  code, pre { display: block; background: #0b0d11; border: 1px solid #2b313f; border-radius: 8px; padding: 10px 12px; font-family: ui-monospace, monospace; font-size: 13px; word-break: break-all; color: #e2e8f0; margin: 0; }
  button { margin-top: 8px; padding: 8px 14px; border: 0; border-radius: 8px; background: #3b82f6; color: #fff; font-weight: 600; cursor: pointer; }
  button:hover { background: #2563eb; }
  .ok { color: #4ade80; } .bad { color: #f87171; }
</style>
</head>
<body>
<div class="card">
  <h1>Xueness 酒馆手机端配对面板</h1>
  <p class="muted">本页仅允许本机回环（127.0.0.1）访问。上游 Magpie 状态：<strong class="${upstream.alive ? "ok" : "bad"}">${upstream.alive ? `在线 (${escapeHtml(upstream.addr)} v${escapeHtml(upstream.version || "?")})` : "离线（请先启动 Magpie）"}</strong></p>
  <div class="row"><label>一键配对码（复制到手机 App「设置 → 粘贴配对码」）</label><pre id="pair">${escapeHtml(info.pairingString)}</pre><button onclick="copyEl('pair')">复制一键配对码</button></div>
  <div class="row"><label>局域网地址（LAN Wi-Fi）</label><code>${escapeHtml(info.lan)}</code></div>
  <div class="row"><label>Tailscale 地址（外网 4G/5G 远程）</label><code>${escapeHtml(info.ts || "未检测到活跃的 Tailscale 网卡，开启 Tailscale 后刷新即可")}</code></div>
  <div class="row"><label>访问密钥（Access Key）</label><code id="key">${escapeHtml(cfg.accessKey)}</code><button onclick="copyEl('key')">复制密钥</button></div>
</div>
<script>
async function copyEl(id) {
  const text = document.getElementById(id).innerText;
  await navigator.clipboard.writeText(text);
  alert("已复制：" + text);
}
</script>
</body>
</html>`;
}

function proxyToMagpie(req, res, upstream, rawPath) {
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const lower = k.toLowerCase();
    if (["host", "origin", "referer", "authorization", "x-relay-key", "connection", "content-length"].includes(lower)) continue;
    if (v !== undefined) headers[k] = v;
  }
  headers.host = `${upstream.host}:${upstream.port}`;
  headers.authorization = "Bearer magpie";

  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("error", () => {
    if (!res.headersSent) sendJson(res, 400, { error: "bad_request_body" });
  });
  req.on("end", () => {
    const bodyBuf = chunks.length ? Buffer.concat(chunks) : null;
    if (bodyBuf && bodyBuf.length > 0) {
      headers["content-length"] = String(bodyBuf.length);
    }

    const upstreamReq = http.request(
      {
        hostname: upstream.host,
        port: upstream.port,
        path: rawPath,
        method: req.method,
        headers,
      },
      (upstreamRes) => {
        upstreamRes.socket?.setNoDelay?.(true);
        res.socket?.setNoDelay?.(true);
        const outHeaders = corsHeaders({
          "X-Accel-Buffering": "no",
          "Cache-Control": "no-cache",
        });
        for (const [k, v] of Object.entries(upstreamRes.headers)) {
          const lower = k.toLowerCase();
          if (lower.startsWith("access-control-") || lower === "transfer-encoding" || lower === "connection") continue;
          if (v !== undefined) outHeaders[k] = v;
        }
        res.writeHead(upstreamRes.statusCode || 502, outHeaders);
        if (typeof res.flushHeaders === "function") res.flushHeaders();
        upstreamRes.on("data", (chunk) => {
          res.write(chunk);
        });
        upstreamRes.on("end", () => {
          res.end();
        });
        upstreamRes.on("error", (err) => {
          if (!res.writableEnded) res.end();
          console.error("[relay] upstream stream error:", err.message);
        });
      }
    );

    upstreamReq.on("socket", (sock) => sock.setNoDelay(true));
    upstreamReq.setTimeout(420_000, () => {
      upstreamReq.destroy(new Error("upstream_timeout"));
    });
    upstreamReq.on("error", (err) => {
      if (!res.headersSent) {
        sendJson(res, 502, { error: "magpie_upstream_error", detail: err.message });
      } else if (!res.writableEnded) {
        res.end();
      }
    });

    // Only abort upstream if downstream response closes BEFORE finishing
    res.on("close", () => {
      if (!res.writableEnded) {
        upstreamReq.destroy();
      }
    });

    if (bodyBuf && bodyBuf.length > 0) upstreamReq.write(bodyBuf);
    upstreamReq.end();
  });
}

async function main() {
  const cli = parseArgs(process.argv.slice(2));
  const cfg = loadOrInitConfig(cli);

  const server = http.createServer(async (req, res) => {
    req.socket?.setNoDelay?.(true);
    res.socket?.setNoDelay?.(true);

    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeaders());
      res.end();
      return;
    }

    const urlObj = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = urlObj.pathname;

    if (req.method === "GET" && pathname === "/health") {
      const upstream = await discoverUpstream();
      const { lanUrls, tailscaleUrls } = getNetworkUrls(cfg.port);
      sendJson(res, 200, {
        ok: true,
        service: "xueness-magpie-relay",
        version: "1.0.0",
        upstream: {
          alive: upstream.alive,
          addr: upstream.addr,
          version: upstream.version,
          source: upstream.source,
        },
        listen: { port: cfg.port, lanUrls, tailscaleUrls },
      });
      return;
    }

    if (req.method === "GET" && pathname === "/pair") {
      if (!isLoopbackRemote(req)) {
        sendJson(res, 403, { error: "pair_page_loopback_only" });
        return;
      }
      const upstream = await discoverUpstream(true);
      const html = Buffer.from(renderPairHtml(cfg, upstream), "utf8");
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": String(html.length),
        "Cache-Control": "no-store",
      });
      res.end(html);
      return;
    }

    if (pathname.startsWith("/v1/") || pathname.startsWith("/api/")) {
      if (!isAuthorized(req, cfg.accessKey)) {
        sendJson(res, 401, { error: "unauthorized", message: "Invalid or missing relay key" });
        return;
      }

      if (req.method === "GET" && pathname === "/api/seed-bundle") {
        const dir = cfg.tavernDataDir || DEFAULT_TAVERN_DIR;
        const characters = readJsonDir(join(dir, "characters"));
        const worldbooks = readJsonDir(join(dir, "worldbooks"));
        const presets = readJsonDir(join(dir, "presets"));
        const personas = readJsonDir(join(dir, "personas"));
        sendJson(res, 200, {
          ok: true,
          generatedAt: new Date().toISOString(),
          counts: {
            characters: characters.length,
            worldbooks: worldbooks.length,
            presets: presets.length,
            personas: personas.length,
          },
          characters,
          worldbooks,
          presets,
          personas,
        });
        return;
      }

      if (pathname.startsWith("/v1/")) {
        const upstream = await discoverUpstream();
        if (!upstream.alive) {
          sendJson(res, 503, {
            error: "magpie_offline",
            message: "PC 端 Magpie 网关当前未启动（未检测到 3425 / 43425 端口）",
          });
          return;
        }
        proxyToMagpie(req, res, upstream, req.url || pathname);
        return;
      }
    }

    sendJson(res, 404, { error: "not_found" });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(cfg.port, cfg.host, resolve);
  });

  const upstream = await discoverUpstream(true);
  const info = buildPairingString(cfg);

  console.log("============================================================");
  console.log("  Xueness 安卓手机端 · Magpie 模型中继服务已启动");
  console.log("============================================================");
  console.log(`监听地址     : http://${cfg.host}:${cfg.port}`);
  console.log(`局域网地址   : ${info.lanUrls.join(" , ") || info.lan}`);
  console.log(`Tailscale地址: ${info.tailscaleUrls.join(" , ") || "未检测到（开启 Tailscale 后自动识别 100.x.x.x）"}`);
  console.log(`访问密钥 Key : ${cfg.accessKey}`);
  console.log(`上游 Magpie  : ${upstream.alive ? `在线 -> http://${upstream.addr} (v${upstream.version || "?"})` : "离线，请确认电脑 Magpie 已运行"}`);
  console.log(`本机配对页面 : http://127.0.0.1:${cfg.port}/pair`);
  console.log(`一键配对串   : ${info.pairingString}`);
  console.log("============================================================");
}

main().catch((err) => {
  console.error("[relay] Fatal error:", err);
  process.exit(1);
});
