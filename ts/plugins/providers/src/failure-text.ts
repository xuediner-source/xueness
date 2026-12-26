/**
 * What a failed model request means and what to do about it, in two languages: fixed sentences chosen by the
 * classified facts, then the service's own words as a quote. The quote is untrusted text for the person to read
 * (packages/providers/src/rejection.ts redacts it); it never reaches a model.
 */
import type { Row } from "@xueness/agent";

type Text = readonly [zh: string, en: string];
const BY_REASON: Record<string, Text> = {
  auth_failed: ["模型服务认证失败，请检查 API 密钥和账号权限。", "Model service authentication failed. Check the API key and account access."],
  rate_limited: ["模型服务请求过于频繁，请稍后重试。", "The model service is receiving requests too quickly. Try again shortly."],
  quota: ["模型服务的额度或用量限制已用尽，请检查账户额度。", "The model service quota or usage limit is exhausted. Check the account quota."],
  provider_overloaded: ["模型服务当前负载过高，请稍后重试。", "The model service is currently overloaded. Try again shortly."],
  server_error: ["模型服务发生错误，请稍后重试。", "The model service encountered an error. Try again shortly."],
  timeout: ["模型请求超时，请检查连接后重试。", "The model request timed out. Check the connection and try again."],
  stream_idle_timeout: ["模型响应流长时间没有数据，请稍后重试。", "The model response stream became idle. Try again shortly."],
  network_error: ["无法连接模型服务，请检查网络后重试。", "Could not connect to the model service. Check the network and try again."],
  proxy_error: ["无法通过代理连接模型服务，请检查代理设置。", "Could not connect through the proxy. Check the proxy settings."],
  tls_error: ["模型服务的 TLS 连接验证失败，请检查网络或证书设置。", "TLS verification for the model service failed. Check the network or certificate settings."],
  context_exceeded: ["请求内容超过模型的上下文上限，请缩短内容后重试。", "The request exceeds the model context limit. Shorten it and try again."],
  invalid_request: ["模型服务拒绝了请求，请检查模型和请求设置。", "The model service rejected the request. Check the model and request settings."],
  provider_not_configured: ["模型服务尚未配置，请检查供应商设置。", "The model service is not configured. Check the provider settings."],
  repetition_loop: ["模型一直重复同样的内容，请重试或换一个模型。", "The model kept repeating itself. Retry or switch to another model."],
  unknown: ["模型请求失败，请检查模型配置后重试。", "The model request failed. Check the model configuration and try again."],
};
const EMPTY: Text = ["模型服务返回了空回复，请重试或检查模型服务。", "The model returned an empty response. Retry or check the model service."];
const UNREADABLE: Text = ["模型服务的回答不符合接口格式，无法读取。请检查接口地址和协议是否选对，或换一个模型。", "The answer of the model service does not follow the interface and can not be read. Check the address and the protocol, or switch to another model."];
const NO_MONEY: Text = ["模型服务的账户余额不足，请充值或换一个模型。", "The account at the model service has no balance left. Top it up or switch to another model."];
const NOT_FOUND: Text = ["模型服务找不到这个地址或模型，请检查接口地址和模型名称。", "The model service does not know this address or model. Check the address and the model name."];
const FORBIDDEN: Text = ["模型服务拒绝了访问，请检查账号是否有权使用这个模型。", "The model service refused access. Check that the account may use this model."];
const NO_TOOLS: Text = ["这个模型不支持工具调用。请换一个支持工具的模型，或在模型设置里改用「本地轻量」档位的 JSON 工具模式。", "This model does not support tool calls. Use one that does, or choose the JSON tool mode of the local lightweight profile in the model settings."];
const NO_PICTURES: Text = ["这个模型不能看图片。请去掉图片，或在「辅助模型与搜索」里指定一个图片模型。", "This model can not look at pictures. Remove them, or choose a picture model under auxiliary models and search."];
const NETWORK: Record<string, Text> = {
  ECONNREFUSED: ["连不上模型服务：这个地址上没有程序在运行。请确认服务已经启动、端口没有写错。", "Could not connect: no program is running at this address. Check that the server is started and the port is right."],
  ENOTFOUND: ["找不到模型服务的地址。请检查接口地址是否写对、网络是否正常。", "The address of the model service was not found. Check the address and your network."],
  EAI_AGAIN: ["找不到模型服务的地址。请检查接口地址是否写对、网络是否正常。", "The address of the model service was not found. Check the address and your network."],
  ECONNRESET: ["和模型服务的连接中断了，请稍后重试。", "The connection to the model service broke off. Try again shortly."],
  EHOSTUNREACH: ["到不了模型服务所在的机器，请确认它已开机，并和这台电脑在同一个网络里。", "The machine of the model service can not be reached. Check that it is on and in the same network."],
  ERR_PLAIN_HTTP_OUTSIDE: ["这个地址通向公网，却没有加密，已拒绝连接。请把接口地址改成 https。", "This address leads to the internet without encryption, so the connection was refused. Change it to https."],
};
const TOOLS_REFUSED = /(?:not|n't) support[^.]{0,30}(?:\btools?\b|function)|(?:\btools?\b|function call)[^.]{0,40}not (?:be )?support|不支持[^。]{0,12}(?:工具|函数)/iu;
const PICTURES_REFUSED = /(?:not|n't) support[^.]{0,30}(?:image|vision|multimodal)|(?:image|vision)[^.]{0,40}not (?:be )?support|not a multimodal model|不支持[^。]{0,12}图/iu;

function sentence(info: Row, known: boolean): Text {
  const reason = known ? String(info.reason) : "unknown", status = Number(info.statusCode ?? 0), said = typeof info.serviceReason === "string" ? info.serviceReason : "";
  if (info.errorCode === "invalid_model_response" && reason === "unknown") return EMPTY;
  if (status === 402) return NO_MONEY;
  if (reason === "rate_limited" && info.retryable === false) return BY_REASON.quota!;
  if (reason !== "context_exceeded" && reason !== "auth_failed" && TOOLS_REFUSED.test(said)) return NO_TOOLS;
  if (reason !== "context_exceeded" && reason !== "auth_failed" && PICTURES_REFUSED.test(said)) return NO_PICTURES;
  if (status === 404) return NOT_FOUND;
  if (status === 403 && reason === "auth_failed") return FORBIDDEN;
  if (info.errorCode === "invalid_model_response" && reason === "invalid_request") return UNREADABLE;
  if (reason === "network_error" && typeof info.networkCode === "string" && Object.hasOwn(NETWORK, info.networkCode)) return NETWORK[info.networkCode]!;
  return BY_REASON[reason] ?? BY_REASON.unknown!;
}

/** `known`: the reason passed the allowlist; anything else reads as an unknown failure. */
export function failureText(info: Row, known: boolean, language: "zh" | "en"): string {
  const text = sentence(info, known)[language === "zh" ? 0 : 1], said = typeof info.serviceReason === "string" ? info.serviceReason.trim() : "";
  return said ? text + (language === "zh" ? `服务的说明：「${said}」` : ` The service says: “${said}”`) : text;
}
