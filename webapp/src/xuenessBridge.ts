import { t as tr, tf } from "./i18n";
import { isPermissionMode, type PermissionMode } from "./plugins/sessions/permissionModes";

/** 后端 session_events() 派生的只读事件尾；payload 都是截断摘要，不含文件正文。 */
export type XuenessEvent =
  | { type: "status"; status: string; steps: number }
  | { type: "user"; preview: string }
  | { type: "assistant"; preview: string }
  | { type: "tool_call"; id: string; name: string; subject: string }
  | { type: "tool_result"; id: string; subject: string; ok: boolean; error: string }
  | { type: "completion"; verified: boolean; summary: string }
  | { type: "pending_question"; question: string };

// Browser-only run choices. Never store credentials or bypass the server's
// model/permission gates; credentials remain on the host.
export type RunChoices = {
  provider: "real";
  mode: "build" | "plan";
  permission_mode?: PermissionMode;
  /** Set only after the sessions plugin's explicit full-access confirmation. */
  acknowledge_yolo?: boolean;
  provider_id?: string;
  model?: string;
  runtime_profile?: "standard" | "lightweight";
  reasoning_effort?: string;
  skill_catalog?: boolean;
  browser?: boolean;
  goal?: boolean;
  /** Persistent mode (planning.persistent_mode): work on until verified done, within the limits in the settings. */
  persistent?: boolean;
  remote?: string;
};
let runChoices: RunChoices = { provider: "real", mode: "build", permission_mode: "build", browser: false };

/** Clear a profile override when the user changes provider; that provider's saved default then applies. */
export function mergeRunChoices(current: RunChoices, patch: Partial<RunChoices>): RunChoices {
  const next = { ...current, ...patch };
  if ("permission_mode" in patch && !("acknowledge_yolo" in patch)) {
    next.acknowledge_yolo = patch.permission_mode === "yolo"
      ? current.permission_mode === "yolo" && current.acknowledge_yolo === true
      : false;
  }
  if ("provider_id" in patch && patch.provider_id !== current.provider_id && !("runtime_profile" in patch)) {
    next.runtime_profile = undefined;
  }
  return next;
}

export function setRunChoices(choices: RunChoices): void {
  if (choices.provider !== "real" || !(["build", "plan"] as string[]).includes(choices.mode) ||
      (choices.permission_mode !== undefined && !isPermissionMode(choices.permission_mode))) {
    throw new Error("invalid run choices");
  }
  if ((choices.acknowledge_yolo !== undefined && typeof choices.acknowledge_yolo !== "boolean") ||
      (choices.acknowledge_yolo === true && choices.permission_mode !== "yolo")) {
    throw new Error("invalid yolo acknowledgement");
  }
  if (choices.runtime_profile !== undefined &&
      choices.runtime_profile !== "standard" && choices.runtime_profile !== "lightweight") {
    throw new Error("invalid runtime profile");
  }
  if (choices.persistent !== undefined && typeof choices.persistent !== "boolean") throw new Error("invalid persistent choice");
  runChoices = { ...choices };
}
export function getRunChoices(): RunChoices { return { ...runChoices }; }

/**
 * `fetch`, except that a service that cannot be reached is reported in words. The browser only says
 * "Failed to fetch". The error stays a TypeError, so the rules that decide about sending again still apply.
 */
export async function reach(path: string, init: RequestInit): Promise<Response> {
  try { return await fetch(path, init); }
  catch (error) {
    if (init.signal?.aborted || !(error instanceof TypeError)) throw error;
    throw new TypeError(tr("连不上 Xueness 后台服务，请确认它还在运行。"), { cause: error });
  }
}

const JSON_PROBLEM = /(?:Expecting (?:value|property name enclosed in double quotes|'.' delimiter)|Unterminated string starting at|Invalid control character at|Invalid \\(?:escape|uXXXX escape)|Extra data|Illegal trailing comma before end of \w+|Maximum JSON nesting depth exceeded): line (\d+) column (\d+) \(char \d+\)/u;
/** What a JSON reader says about a wrong sign, as a place a person can go to; every other text stays as it is. */
export function plainServerText(message: string): string {
  if (message === "The folder is on a drive that is not answering right now") return tr("这个文件夹所在的硬盘现在没有回应：可能刚从休眠醒来，或者连接断了。它一有回应就能继续用。");
  return message.replace(JSON_PROBLEM, (_, line: string, column: string) => tf("内容不是有效的 JSON（第 {0} 行第 {1} 个字符附近有问题）", [line, column]));
}

/** A 2xx answer that is not JSON: usually a proxy or sign-in page in between. */
export function unreadableResponse(): Error {
  return Object.assign(new Error(tr("后台返回的内容无法读取，可能被代理或登录页拦截了。")), { responseUnreadable: true });
}

/**
 * 统一解析 JSON 响应。反向代理/网关在后端不可用时常返回 HTML 或空体（502/504），
 * 直接 response.json() 会抛出难懂的 SyntaxError；这里改为给出 HTTP 状态码。
 * 读取被中止（AbortError）时照常向上抛出。
 */
export async function readJsonResponse<T>(response: Response): Promise<T> {
  let payload: unknown;
  let parsed = true;
  try {
    payload = await response.json();
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    parsed = false;
  }
  if (!response.ok) {
    const detail = (payload as { error?: unknown } | null | undefined)?.error;
    const code = (payload as { code?: unknown } | null | undefined)?.code;
    // The reason code and its details let a panel say what to do instead of repeating the message.
    throw Object.assign(new Error(typeof detail === "string" && detail ? plainServerText(detail) : `HTTP ${response.status}`), typeof code === "string" ? { code, payload } : {});
  }
  if (!parsed) throw unreadableResponse();
  return payload as T;
}

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await reach(path, { credentials: "same-origin", cache: "no-store", ...(signal ? { signal } : {}) });
  return readJsonResponse<T>(response);
}

let cachedCsrfToken: string | null = null;
let inFlightCsrf: Promise<string> | null = null;
let csrfGeneration = 0;

export function invalidateCsrfToken(): void {
  csrfGeneration += 1;
  cachedCsrfToken = null;
  inFlightCsrf = null;
}

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (error) => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

export async function fetchCsrfToken(forceRefresh = false, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  if (!forceRefresh && cachedCsrfToken) return cachedCsrfToken;
  if (forceRefresh) invalidateCsrfToken();
  if (!inFlightCsrf) {
    const generation = csrfGeneration;
    const request = get<{ csrfToken?: unknown }>("/api/csrf")
      .then((payload) => {
        if (typeof payload?.csrfToken !== "string" || !payload.csrfToken) {
          throw new Error("invalid CSRF token response");
        }
        if (generation === csrfGeneration) cachedCsrfToken = payload.csrfToken;
        return payload.csrfToken;
      })
      .finally(() => {
        if (generation === csrfGeneration && inFlightCsrf === request) inFlightCsrf = null;
      });
    inFlightCsrf = request;
  }
  return awaitWithSignal(inFlightCsrf, signal);
}

export async function isCsrfErrorResponse(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  if (typeof response.clone !== "function") return true;
  try {
    const payload = (await response.clone().json()) as { code?: unknown; error?: unknown } | null;
    if (!payload || typeof payload !== "object") return true;
    if (payload.code === "csrf_required") return true;
    if (typeof payload.code === "string" && payload.code) return false;
    return typeof payload.error === "string" ? /csrf/i.test(payload.error) : true;
  } catch {
    return false;
  }
}

/** 写操作统一取 CSRF token 后再发送（GET 因契约不同分开处理）。 */
async function send<T>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const dispatch = async (forceRefresh: boolean): Promise<Response> => {
    const token = await fetchCsrfToken(forceRefresh, signal);
    signal?.throwIfAborted();
    return reach(path, {
      method,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  };
  let response = await dispatch(false);
  if (await isCsrfErrorResponse(response)) {
    invalidateCsrfToken();
    response = await dispatch(true);
  }
  return readJsonResponse<T>(response);
}

export async function post<T>(path: string, body: object, signal?: AbortSignal): Promise<T> {
  return send<T>("POST", path, body, signal);
}

export async function put<T>(path: string, body: object, signal?: AbortSignal): Promise<T> {
  return send<T>("PUT", path, body, signal);
}

export async function patch<T>(path: string, body: object, signal?: AbortSignal): Promise<T> {
  return send<T>("PATCH", path, body, signal);
}

export async function del<T>(path: string, signal?: AbortSignal): Promise<T> {
  return send<T>("DELETE", path, undefined, signal);
}

/**
 * 运行时能力开关（设置页「Agent 能力」分区）。
 *
 * 默认全关：任何读取失败都返回 {}，而后端把缺失当作 false。
 * 这些能力会 spawn 子进程或嵌套模型调用，不能因为一次设置读取失败就默认打开。
 */
export async function readRunOptIns(signal?: AbortSignal): Promise<{
  allow_mcp?: boolean;
  allow_subagents?: boolean;
  allow_hooks?: boolean;
  allow_sub_sessions?: boolean;
}> {
  try {
    const payload = await get<{ values?: Record<string, unknown> }>("/api/settings/agent", signal);
    const values = payload?.values ?? {};
    return {
      allow_mcp: values.allowMcp === true,
      allow_subagents: values.allowSubagents === true,
      allow_hooks: values.allowHooks === true,
      allow_sub_sessions: values.allowSubSessions === true,
    };
  } catch {
    // Fail closed: an unreadable setting must never enable a capability.
    return {};
  }
}
