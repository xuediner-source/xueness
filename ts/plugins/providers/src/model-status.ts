import type { Row } from "@xueness/agent";
import { FINISH_REASONS, MAX_REASON_CHARS } from "@xueness/providers";
import { failureText } from "./failure-text.ts";

const REASONS = new Set(["auth_failed", "rate_limited", "provider_overloaded", "server_error", "timeout", "stream_idle_timeout", "network_error", "proxy_error", "tls_error", "context_exceeded", "invalid_request", "provider_not_configured", "repetition_loop", "unknown"]);
const TOKEN = /^[A-Za-z0-9_.:-]{1,128}$/;
const CODE = /^[a-z_]{1,40}$/;
const cleanText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);

/** A fixed, localized sentence for the classified failure, then the service's own words as a quote (failure-text.ts). */
export function modelFailureMessage(info: Row, language: "zh" | "en" = "zh"): string {
  return failureText(info, REASONS.has(String(info.reason)), language);
}

/** Public allowlist projection used by the providers plugin's own consumers. */
export function publicModelFailure(raw: unknown): Row | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const value = raw as Row, result: Row = {};
  const reason = REASONS.has(String(value.reason)) ? String(value.reason) : null;
  if (!reason) return null;
  result.reason = reason;
  for (const key of ["requestId", "attemptId"]) if (typeof value[key] === "string" && TOKEN.test(value[key] as string)) result[key] = value[key];
  for (const key of ["attempt", "maxAttempts"]) { const number = value[key]; if (typeof number === "number" && Number.isInteger(number) && number >= (key === "attempt" ? 1 : 0) && number <= 1e9) result[key] = number; }
  if (typeof value.timestamp === "string" && value.timestamp.length <= 40 && Number.isFinite(Date.parse(value.timestamp))) result.timestamp = value.timestamp;
  if (typeof value.durationMs === "number" && Number.isFinite(value.durationMs) && value.durationMs >= 0 && value.durationMs <= 1e9) result.durationMs = value.durationMs;
  if (typeof value.modelId === "string" && cleanText(value.modelId, 160)) result.modelId = value.modelId;
  if (typeof value.providerKind === "string" && TOKEN.test(value.providerKind)) result.providerKind = value.providerKind;
  if (typeof value.errorCode === "string" && CODE.test(value.errorCode)) result.errorCode = value.errorCode;
  if (typeof value.retryable === "boolean") result.retryable = value.retryable;
  if (["connect", "read", "parse", "deadline", "response"].includes(String(value.phase))) result.phase = value.phase;
  if (typeof value.statusCode === "number" && Number.isInteger(value.statusCode) && value.statusCode >= 100 && value.statusCode <= 599) result.statusCode = value.statusCode;
  if (typeof value.providerErrorCode === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(value.providerErrorCode)) result.providerErrorCode = value.providerErrorCode;
  if (typeof value.networkCode === "string" && /^[A-Z_]{1,40}$/.test(value.networkCode)) result.networkCode = value.networkCode;
  if (cleanText(value.serviceReason, MAX_REASON_CHARS) && value.serviceReason) result.serviceReason = value.serviceReason;
  if (typeof value.finishReason === "string" && FINISH_REASONS.has(value.finishReason)) result.finishReason = value.finishReason;
  if (value.terminal === true) result.terminal = true;
  result.messageZh = modelFailureMessage(result, "zh");
  result.message = modelFailureMessage(result, "en");
  return result;
}

/** Record only terminal, non-cancelled failures and retain content-free facts. */
export function recordModelFailure(session: Row, info: Row): void {
  if (info.terminal !== true || info.reason === "cancelled") return;
  const safe: Row = { ...info, reason: REASONS.has(String(info.reason)) ? String(info.reason) : "unknown" };
  const failure = publicModelFailure(safe);
  if (!failure) return;
  failure.messageZh = modelFailureMessage(failure, "zh");
  failure.message = modelFailureMessage(failure, "en");
  session.model_failure = failure;
}
