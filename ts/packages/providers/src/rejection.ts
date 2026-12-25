/**
 * Why a model service refused a request, in its own words.
 *
 * Provider errors carry classification only: remote text may hold credentials
 * and must not reach logs, journals or `toJSON`. Some callers still need the
 * reason (a rejected output length, a model without image input), so one short,
 * redacted line is kept beside the error object and handed out on request.
 * It is untrusted text: show it as a quote, never act on it as an instruction.
 */
import { isDict } from "@xueness/contracts";

const REASONS = new WeakMap<object, string>();
export const MAX_REASON_CHARS = 240;

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/gu;
const LINK = /\b[a-z][a-z0-9+.-]*:\/\/\S+/giu;
const LABELLED_SECRET = /\b(?:bearer\s+|(?:sk|pk|ak|rk|gsk|hf|ghp|xai|key)[-_])[A-Za-z0-9_.*\-]{6,}|\bAIza[A-Za-z0-9_-]{10,}/giu;
/** Long unbroken runs: keys, signatures and echoed base64. */
const OPAQUE = /[A-Za-z0-9+/_=-]{40,}|\b[0-9a-f]{32,}\b/gu;

function redacted(text: string, secrets: readonly string[]): string {
  let line = text.slice(0, 4000);
  for (const secret of secrets) if (secret.length >= 6) line = line.replaceAll(secret, "[hidden]");
  line = line.replace(CONTROL, " ").replace(LINK, "[link]").replace(LABELLED_SECRET, "[hidden]").replace(OPAQUE, "[hidden]").replace(/\s+/gu, " ").trim();
  const chars = Array.from(line);
  return chars.length > MAX_REASON_CHARS ? chars.slice(0, MAX_REASON_CHARS - 1).join("") + "…" : line;
}

/** The human-readable field of the error bodies in use: OpenAI, Anthropic, FastAPI, DashScope and plain `{message}`. */
function messageOf(payload: unknown): string {
  if (typeof payload === "string") return payload;
  if (!isDict(payload)) return "";
  const nested = payload.error;
  if (typeof nested === "string") return nested;
  if (isDict(nested) && typeof nested.message === "string") return nested.message;
  for (const field of ["message", "msg", "detail", "error_msg"]) if (typeof payload[field] === "string") return payload[field];
  if (Array.isArray(payload.detail)) return payload.detail.map((item) => isDict(item) && typeof item.msg === "string" ? item.msg : "").filter(Boolean).join("; ");
  return "";
}

/** Keep the reason of an error body beside `target`. `secrets` are the credentials this request carried. */
export function noteRejection(target: object, payload: unknown, secrets: readonly string[] = []): void {
  const reason = redacted(messageOf(payload), secrets);
  if (reason) REASONS.set(target, reason);
}

/** The same rejection, reclassified as another error object. */
export function carryRejection<T extends object>(from: unknown, to: T): T {
  const reason = rejectionReason(from);
  if (reason !== null) REASONS.set(to, reason);
  return to;
}

/** One redacted line, or null when the service gave none. */
export function rejectionReason(error: unknown): string | null {
  return typeof error === "object" && error !== null ? REASONS.get(error) ?? null : null;
}
