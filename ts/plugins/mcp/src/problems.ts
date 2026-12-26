/**
 * Why a connector can not be used, as a name. The page and the model put it into words of their own, so nothing that a
 * server answered is repeated. The page keeps the same names in `webapp/src/plugins/mcp/connectorProblems.ts`.
 */
export type McpProblem =
  | "address" | "http_computer" | "http_network" | "http_internet" | "env" | "auth" | "not_found" | "moved" | "certificate" | "unreachable"
  | "timeout" | "server" | "not_mcp" | "refused" | "version" | "program" | "exited" | "too_large" | "other";

export const PROBLEM_TEXT: Readonly<Record<McpProblem, string>> = {
  address: "its address is not valid",
  http_computer: "it uses plain HTTP to this computer, which its settings do not allow",
  http_network: "it uses plain HTTP inside the own network, which its settings do not allow",
  http_internet: "it uses plain HTTP to an address outside the own network",
  env: "the environment variable with its key is missing or empty",
  auth: "it refused the key or asks for a sign-in",
  not_found: "nothing answers at that path of its address",
  moved: "its address has moved",
  certificate: "its certificate is not trusted",
  unreachable: "nobody answers at its address",
  timeout: "it did not answer in time",
  server: "it reported an error of its own",
  not_mcp: "what answers there is not an MCP server",
  refused: "it refused the request",
  version: "it speaks a protocol version that is not supported",
  program: "its program could not be started",
  exited: "its program ended before it answered",
  too_large: "its answer was too large",
  other: "the connection failed",
};

/** The same for the terminal in Chinese; the page has these sentences in its own list. */
export const PROBLEM_TEXT_ZH: Readonly<Record<McpProblem, string>> = {
  address: "地址不对：要以 https:// 开头，不能带用户名、密码或 #",
  http_computer: "这是用 HTTP 连本机的地址，还没有允许（allowLoopbackHttp）",
  http_network: "这是局域网里的 HTTP 地址，还没有允许（allowLanHttp）",
  http_internet: "这个地址会不加密地连到外网，不能用；请改成 https",
  env: "没有找到放密钥的环境变量，或者它是空的",
  auth: "对方不接受密钥，或需要先登录授权",
  not_found: "这个地址上没有 MCP 服务，请检查网址里的路径",
  moved: "服务搬到了别的地址",
  certificate: "对方的安全证书不受信任",
  unreachable: "没有人应答：服务可能没开，或者网络不通",
  timeout: "没有在时限内应答",
  server: "对方服务内部出错",
  not_mcp: "那里有应答，但不是 MCP 服务",
  refused: "对方拒绝了请求",
  version: "对方用的协议版本，这里还不支持",
  program: "程序启动不了：找不到它，或没有权限",
  exited: "程序刚启动就结束了",
  too_large: "对方的回复太大",
  other: "连接失败",
};

const UNREACHABLE = new Set(["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "EHOSTDOWN", "ENOTFOUND", "EAI_AGAIN", "EACCES", "EPIPE", "EADDRNOTAVAIL", "UND_ERR_SOCKET"]);
/** What a failed `fetch` ran into. The interesting part is in its causes. */
export function networkProblem(error: unknown): McpProblem {
  const seen: unknown[] = [error];
  for (let at = 0; at < seen.length && at < 12; at += 1) {
    const item = seen[at] as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown; errors?: unknown } | null | undefined;
    if (!item || typeof item !== "object") continue;
    const code = typeof item.code === "string" ? item.code : "", message = typeof item.message === "string" ? item.message : "";
    if (item.name === "TimeoutError" || code === "ETIMEDOUT" || code.startsWith("UND_ERR_") && code.endsWith("_TIMEOUT")) return "timeout";
    if (/unexpected redirect|redirect mode is set to error/i.test(message)) return "moved";
    if (/^(?:CERT_|ERR_TLS_|ERR_SSL_)|CERTIFICATE|SELF_SIGNED/.test(code)) return "certificate";
    if (UNREACHABLE.has(code)) return "unreachable";
    if (item.cause) seen.push(item.cause);
    if (Array.isArray(item.errors)) seen.push(...item.errors);
  }
  return "other";
}
export function statusProblem(status: number): McpProblem {
  if (status === 401 || status === 403 || status === 407) return "auth";
  if (status === 404 || status === 405 || status === 410) return "not_found";
  if (status >= 300 && status < 400) return "moved";
  if (status === 408 || status === 504) return "timeout";
  return status >= 500 ? "server" : "refused";
}
