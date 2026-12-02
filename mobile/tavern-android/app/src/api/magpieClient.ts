import type { ApiMessage } from "../engine/assemble.ts";
import type { GatewayConfig, GatewayModelInfo, RoleplayReasoningEffort, SeedBundlePayload } from "../engine/types.ts";

export interface RelayHealth {
  ok: boolean;
  service?: string;
  version?: string;
  upstream?: {
    alive: boolean;
    addr: string | null;
    version: string | null;
    source?: string | null;
  };
  listen?: {
    port: number;
    lanUrls: string[];
    tailscaleUrls: string[];
  };
}

export interface StreamUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  cached_tokens?: number;
  reasoning_tokens?: number;
}

export interface ChatCompletionParams {
  model: string;
  messages: ApiMessage[];
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  reasoningEffort?: RoleplayReasoningEffort | null;
}

export interface StreamCallbacks {
  onTokenDelta?: (fullContent: string, fullReasoning: string) => void;
  onStatus?: (msg: string) => void;
}

export function normalizeBaseUrl(raw: string): string {
  const s = (raw || "").trim().replace(/\/+$/, "");
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  return `http://${s}`;
}

export function parsePairingString(raw: string): { lanUrl: string; tailscaleUrl: string; accessKey: string } {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("请先粘贴电脑端配对码");
  let queryStr = "";
  if (trimmed.startsWith("xueness-relay://")) {
    const idx = trimmed.indexOf("?");
    queryStr = idx >= 0 ? trimmed.slice(idx + 1) : "";
  } else {
    queryStr = trimmed.replace(/^\?/, "");
  }
  const params = new URLSearchParams(queryStr);
  const lan = normalizeBaseUrl(params.get("lan") || "");
  const ts = normalizeBaseUrl(params.get("ts") || "");
  const key = (params.get("key") || "").trim();
  if (!key || (!lan && !ts)) {
    throw new Error("配对码格式无效，应以 xueness-relay://v1?... 开头且包含地址与密钥");
  }
  return { lanUrl: lan, tailscaleUrl: ts, accessKey: key };
}

export async function probeRelayHealth(baseUrl: string, timeoutMs = 2000): Promise<RelayHealth> {
  const url = `${normalizeBaseUrl(baseUrl)}/health`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: "GET", signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as RelayHealth;
    if (!json || json.service !== "xueness-magpie-relay") {
      throw new Error("目标地址不是 Xueness Magpie 中继服务");
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveEndpoint(
  config: GatewayConfig
): Promise<{ baseUrl: string; via: "lan" | "tailscale"; health: RelayHealth }> {
  const lan = normalizeBaseUrl(config.lanUrl);
  const ts = normalizeBaseUrl(config.tailscaleUrl);

  if (config.mode === "lan") {
    if (!lan) throw new Error("请先在「设置」填写电脑局域网地址");
    const health = await probeRelayHealth(lan, 2200);
    return { baseUrl: lan, via: "lan", health };
  }
  if (config.mode === "tailscale") {
    if (!ts) throw new Error("请先在「设置」填写电脑 Tailscale 地址");
    const health = await probeRelayHealth(ts, 3500);
    return { baseUrl: ts, via: "tailscale", health };
  }

  // auto mode: try LAN fast, then Tailscale
  let lanErr: unknown = null;
  if (lan) {
    try {
      const health = await probeRelayHealth(lan, 1500);
      return { baseUrl: lan, via: "lan", health };
    } catch (e) {
      lanErr = e;
    }
  }
  if (ts) {
    try {
      const health = await probeRelayHealth(ts, 3000);
      return { baseUrl: ts, via: "tailscale", health };
    } catch (tsErr) {
      throw new Error(
        `局域网(${lan || "未填"})与 Tailscale(${ts})均无法连通：${
          tsErr instanceof Error ? tsErr.message : String(tsErr)
        }`
      );
    }
  }
  if (!lan) {
    throw new Error("请先在「设置」填写电脑中继地址和密钥");
  }
  throw new Error(`无法连接电脑中继 (${lan})：${lanErr instanceof Error ? lanErr.message : String(lanErr)}`);
}

function authHeaders(accessKey: string): Record<string, string> {
  const key = accessKey.trim();
  if (!key) throw new Error("请先在「设置」填写访问密钥 Access Key");
  return {
    Authorization: `Bearer ${key}`,
    "X-Relay-Key": key,
  };
}

export async function testAndFetchModels(config: GatewayConfig): Promise<{
  via: "lan" | "tailscale";
  baseUrl: string;
  health: RelayHealth;
  models: GatewayModelInfo[];
}> {
  const { baseUrl, via, health } = await resolveEndpoint(config);
  const res = await fetch(`${baseUrl}/v1/models`, {
    method: "GET",
    headers: authHeaders(config.accessKey),
  });
  if (res.status === 401) {
    throw new Error("访问密钥 (Access Key) 不正确，请核对电脑中继控制台显示的密钥");
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`拉取模型失败 (HTTP ${res.status}): ${txt.slice(0, 200)}`);
  }
  const data = (await res.json()) as { data?: GatewayModelInfo[] };
  const models = Array.isArray(data?.data) ? data.data : [];
  return { via, baseUrl, health, models };
}

export async function fetchSeedBundle(config: GatewayConfig): Promise<SeedBundlePayload> {
  const { baseUrl } = await resolveEndpoint(config);
  const res = await fetch(`${baseUrl}/api/seed-bundle`, {
    method: "GET",
    headers: authHeaders(config.accessKey),
  });
  if (res.status === 401) throw new Error("访问密钥不正确，无法导入电脑资料");
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`获取电脑端资料失败 (HTTP ${res.status}): ${txt.slice(0, 200)}`);
  }
  return (await res.json()) as SeedBundlePayload;
}

async function runStreamRequest(
  baseUrl: string,
  accessKey: string,
  bodyPayload: Record<string, unknown>,
  callbacks: StreamCallbacks,
  signal?: AbortSignal
): Promise<{ ok: true; content: string; reasoning: string; usage: StreamUsage | null } | { ok: false; status: number; error: string }> {
  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(accessKey),
    },
    body: JSON.stringify(bodyPayload),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return { ok: false, status: res.status, error: errText.slice(0, 500) || `HTTP ${res.status}` };
  }
  if (!res.body) {
    return { ok: false, status: res.status, error: "响应体为空" };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  let content = "";
  let reasoning = "";
  let usage: StreamUsage | null = null;
  let streamError: string | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl = -1;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const chunk = JSON.parse(payload) as Record<string, unknown>;
        if (chunk.error) {
          streamError = typeof chunk.error === "string" ? chunk.error : JSON.stringify(chunk.error);
        }
        if (chunk.usage && typeof chunk.usage === "object") {
          const u = chunk.usage as Record<string, unknown>;
          const pd = (u.prompt_tokens_details as Record<string, unknown> | undefined) || {};
          const cd = (u.completion_tokens_details as Record<string, unknown> | undefined) || {};
          usage = {
            prompt_tokens: typeof u.prompt_tokens === "number" ? u.prompt_tokens : undefined,
            completion_tokens: typeof u.completion_tokens === "number" ? u.completion_tokens : undefined,
            total_tokens: typeof u.total_tokens === "number" ? u.total_tokens : undefined,
            cached_tokens: typeof pd.cached_tokens === "number" ? pd.cached_tokens : undefined,
            reasoning_tokens: typeof cd.reasoning_tokens === "number" ? cd.reasoning_tokens : undefined,
          };
        }
        const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
        const choice = choices[0] as Record<string, unknown> | undefined;
        const delta = (choice?.delta as Record<string, unknown> | undefined) || {};
        if (typeof delta.content === "string") content += delta.content;
        if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content;
        else if (typeof delta.reasoning === "string") reasoning += delta.reasoning;
        callbacks.onTokenDelta?.(content, reasoning);
      } catch {
        /* ignore partial non-json SSE comment */
      }
    }
  }

  if (streamError && !content.trim()) {
    return { ok: false, status: 500, error: streamError };
  }
  if (!content.trim()) {
    return { ok: false, status: 500, error: "模型未返回有效文本内容" };
  }
  return { ok: true, content, reasoning, usage };
}

export async function streamChatCompletion(
  config: GatewayConfig,
  params: ChatCompletionParams,
  callbacks: StreamCallbacks = {},
  signal?: AbortSignal
): Promise<{ content: string; reasoning: string; usage: StreamUsage | null; via: "lan" | "tailscale" }> {
  if (!params.model) {
    throw new Error("未选择模型，请先在设置中拉取 Magpie 模型并设为默认");
  }
  callbacks.onStatus?.("正在连接电脑 Magpie 网关...");
  const { baseUrl, via } = await resolveEndpoint(config);
  callbacks.onStatus?.(via === "lan" ? "已连上局域网网关，等待模型响应..." : "已连上 Tailscale 网关，等待模型响应...");

  const basePayload: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(params.temperature != null ? { temperature: params.temperature } : {}),
    ...(params.topP != null ? { top_p: params.topP } : {}),
    ...(params.maxOutputTokens != null ? { max_tokens: params.maxOutputTokens } : {}),
    ...(params.reasoningEffort != null ? { reasoning_effort: params.reasoningEffort } : {}),
  };

  let result = await runStreamRequest(baseUrl, config.accessKey, basePayload, callbacks, signal);
  if (!result.ok && result.status === 400 && basePayload.reasoning_effort !== undefined) {
    const retryPayload = { ...basePayload };
    delete retryPayload.reasoning_effort;
    result = await runStreamRequest(baseUrl, config.accessKey, retryPayload, callbacks, signal);
  }
  if (!result.ok && result.status === 400 && basePayload.max_tokens !== undefined) {
    const retryPayload = { ...basePayload };
    delete retryPayload.max_tokens;
    result = await runStreamRequest(baseUrl, config.accessKey, retryPayload, callbacks, signal);
  }

  if (!result.ok) {
    throw new Error(`模型请求失败 (${result.status}): ${result.error}`);
  }
  return {
    content: result.content,
    reasoning: result.reasoning,
    usage: result.usage,
    via,
  };
}
