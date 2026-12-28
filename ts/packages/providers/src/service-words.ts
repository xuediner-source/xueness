/**
 * What compatible services mean when they refuse a request. Their codes often say only `invalid_request_error`,
 * so the few refusals the program acts on are also recognised by their wording. The text is read here and
 * nowhere else acted on: a match gives a yes or no, never an instruction.
 */
import { isDict } from "@xueness/contracts";

/** The human-readable field of the error bodies in use: OpenAI, Anthropic, FastAPI, DashScope and plain `{message}`; Gemini wraps the body in a list. */
export function serviceMessage(payload: unknown): string {
  if (typeof payload === "string") return payload;
  if (Array.isArray(payload)) return payload.length ? serviceMessage(payload[0]) : "";
  if (!isDict(payload)) return "";
  const nested = payload.error;
  if (typeof nested === "string") return nested;
  if (isDict(nested) && typeof nested.message === "string") return nested.message;
  for (const field of ["message", "msg", "detail", "error_msg", "err_msg"]) if (typeof payload[field] === "string") return payload[field];
  if (isDict(payload.detail) && typeof payload.detail.message === "string") return payload.detail.message;
  if (Array.isArray(payload.detail)) return payload.detail.map((item) => isDict(item) && typeof item.msg === "string" ? item.msg : "").filter(Boolean).join("; ");
  return "";
}

const OVERFLOW_CODES = new Set(["context_length_exceeded", "context_window_exceeded", "model_context_exceeded", "model_context_window_exceeded", "context_exceeded", "prompt_too_long", "1261",
  // llama.cpp, Moonshot, Volcengine Ark, Mistral.
  "exceed_context_size_error", "exceeded_model_token_limit", "outofcontexterror", "outofcontextwindow", "context_length_exceed", "3051"]);
const OVERFLOW_WORDS = [
  /maximum (?:context|prompt|input|allowed input) length/, // OpenAI, vLLM, DeepSeek, xAI, Mistral, SGLang
  /exceed\w*[^.]{0,60}\bcontext (?:length|window|size|limit)|\bcontext (?:length|window|size|limit)[^.]{0,60}exceed/, // llama.cpp, Anthropic, MiniMax
  /(?:greater|longer|larger) than [^.]{0,30}context (?:length|window|size)/, // LM Studio, SGLang
  /\b(?:prompt|input|conversation|messages?) (?:is|are) too long\b/, // Anthropic, Bedrock
  /input token count[^.]{0,40}exceed|exceed\w* the maximum number of (?:input )?tokens/, // Gemini
  /exceed\w* (?:the )?(?:model(?:'s)? )?(?:max(?:imum)? )?(?:input |message |prompt )?token(?:s)? limit|exceed\w* max(?:imum)? (?:message |input |prompt )tokens/, // Moonshot, Ark
  /range of input length should be/, // Qwen (DashScope)
  /tokens? \+ [^.]{0,40}must be <=/, // text-generation-inference
  /(?:上下文|输入|提示词|prompt)[^。]{0,16}(?:超长|过长|超出|超过|超限)/, // Zhipu, Qianfan and other services with Chinese messages
];
/** Whether a refusal means that the request is longer than the model can take. */
export function saysTooLong(codes: readonly string[], message: string): boolean {
  if (codes.some((code) => OVERFLOW_CODES.has(code.toLowerCase()))) return true;
  const text = message.slice(0, 4000).toLowerCase();
  return OVERFLOW_WORDS.some((pattern) => pattern.test(text));
}

const NO_MONEY = /insufficient (?:account )?balance|credit balance is too low|exceeded your current quota|out of credits?|payment required|余额不足|欠费|额度(?:已)?(?:用尽|用完|不足)/i;
/** Whether the account behind the key has nothing left; waiting does not help. */
export function saysNoMoney(status: number, message: string): boolean {
  // Gemini says "exceeded your current quota" for its per-minute limit too, and when to come back.
  if (status === 429 && /please retry in [\d.]+\s*m?s/iu.test(message.slice(0, 4000))) return false;
  return status === 402 || [400, 403, 429].includes(status) && NO_MONEY.test(message.slice(0, 4000));
}
