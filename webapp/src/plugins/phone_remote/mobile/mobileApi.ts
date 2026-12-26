/**
 * The phone page's calls. Everything goes to the desktop's own API (same routes, same CSRF flow as the
 * workbench); this file only picks the pieces a phone needs and keeps the phone's non-yolo model choice.
 */
import { dateText, getLocale, t as tr, tf } from "../../../i18n";
import { runErrorText } from "../../sessions/runFailure";
import { refusalText } from "../../sessions/messageLimits";
import type { ComposerCatalog, ComposerModel } from "../../../xuenessComposer";
import type { RunChoices } from "../../../xuenessBridge";
import type { DefaultModelSelection } from "../../providers/providerApi";
import { abortComposerAttachment, uploadComposerAttachment, type UploadOwner } from "../../sessions/composerAttachmentUpload";
import { isPermissionMode, type PermissionMode } from "../../sessions/permissionModes";
import { requestGet, requestPost, sessionPath, toErrorMessage } from "../../sessions/sessionHttp";
import { parseConversationSnapshot } from "../../sessions/sessionPayloadParsers";
import { SessionRequestError } from "../../sessions/sessionRequestErrors";
import { loadSidebarSessions, parseSessionsIndex } from "../../sessions/sessionsIndex";
import type { QuestionTransport } from "../../sessions/PendingQuestion";
import { answerQuestion as submitQuestionText, answerQuestionCards, parseQuestionResponse } from "../../sessions/questionApi";
import type { ConversationSnapshot, Result, SessionSummary } from "../../sessions/workbenchTypes";

export type { ComposerCatalog, ComposerModel, DefaultModelSelection, PermissionMode };
/** `persistent` belongs to the message being written, so it is never stored on the phone. */
export type MobileChoices = { providerId: string; model: string; effort: string; permission: PermissionMode; persistent?: boolean };
export type PhoneAuthBlock = { kind: "revoked" | "paused" | "disabled"; detail?: string };

const STORE = "xn-phone-choices";
const safePermission = (value: unknown): PermissionMode =>
  isPermissionMode(value) && value !== "yolo" ? value : "build";

export function readChoices(): Partial<MobileChoices> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const record = raw as Partial<MobileChoices>;
    return {
      ...(typeof record.providerId === "string" ? { providerId: record.providerId } : {}),
      ...(typeof record.model === "string" ? { model: record.model } : {}),
      ...(typeof record.effort === "string" ? { effort: record.effort } : {}),
      ...(record.permission !== undefined ? { permission: safePermission(record.permission) } : {}),
    };
  } catch {
    return {};
  }
}

export function saveChoices(choices: MobileChoices): void {
  const { persistent: _persistent, ...kept } = choices, persisted: MobileChoices = { ...kept, permission: safePermission(choices.permission) };
  try { localStorage.setItem(STORE, JSON.stringify(persisted)); } catch { /* private mode */ }
}

/** Pick the saved choice, else the desktop default model, else the first configured model. Never restores yolo. */
export function effectiveChoices(
  catalog: ComposerCatalog | null,
  saved: Partial<MobileChoices>,
  desktopDefault?: DefaultModelSelection | null,
): MobileChoices | null {
  const models = catalog?.models.filter(model => model.configured) ?? [];
  const fromSaved = models.find(item => item.id === saved.providerId && item.model === saved.model);
  const fromDefault = !fromSaved && desktopDefault?.providerId
    ? (models.find(item => item.id === desktopDefault.providerId && (!desktopDefault.model || item.model === desktopDefault.model))
      ?? models.find(item => item.id === desktopDefault.providerId))
    : undefined;
  const model = fromSaved ?? fromDefault ?? models[0];
  if (!model) return null;
  const rawEffort = fromSaved ? saved.effort : fromDefault ? (desktopDefault?.reasoningEffort ?? "") : "";
  const effort = rawEffort && model.reasoningLevels.includes(rawEffort) ? rawEffort : "";
  return { providerId: model.id, model: model.model, effort, permission: safePermission(saved.permission) };
}

export function runChoices(choices: MobileChoices, acknowledgeYolo = false): RunChoices {
  const mode: PermissionMode = choices.permission === "yolo" ? "yolo" : choices.permission;
  return {
    provider: "real",
    mode: mode === "plan" ? "plan" : "build",
    provider_id: choices.providerId,
    model: choices.model,
    ...(choices.effort ? { reasoning_effort: choices.effort } : {}),
    ...(choices.persistent !== undefined ? { persistent: choices.persistent } : {}),
    permission_mode: mode,
    ...(mode === "yolo" && acknowledgeYolo ? { acknowledge_yolo: true } : {}),
  };
}

/** Detect revoked/locked/disabled phone-door responses from structured errors or wrapped strings. */
export function detectPhoneAuthBlock(cause: unknown): PhoneAuthBlock | null {
  const err = cause instanceof SessionRequestError ? cause : null;
  const code = err?.errorCode ?? "";
  const status = err?.status;
  const text = err?.detail ?? (cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "");
  if (code === "phone_paused" || (status === 429 && /too many failed attempts|phone_paused/i.test(text))
    || /too many failed attempts;\s*try again/i.test(text)) {
    return { kind: "paused", detail: text || undefined };
  }
  if (code === "phone_not_paired" || code === "phone_source_refused"
    || /this phone is not paired|pair it again from the desktop|phone_not_paired|phone_source_refused/i.test(text)) {
    return { kind: "revoked", detail: text || undefined };
  }
  if (code === "plugin_disabled"
    || /plugin disabled or dependency unavailable:\s*(?:phone_remote|sessions)/i.test(text)) {
    return { kind: "disabled", detail: text || undefined };
  }
  return null;
}

export function localizeMobileError(cause: unknown): string {
  const block = detectPhoneAuthBlock(cause);
  if (block?.kind === "revoked") return tr("这台手机未配对或已被电脑端移除，请重新配对。");
  if (block?.kind === "paused") return tr("失败次数过多，连接已暂停 10 分钟，请稍后再试。");
  if (block?.kind === "disabled") return tr("电脑端已关闭手机遥控或会话功能，请检查电脑上的插件设置。");
  const err = cause instanceof SessionRequestError ? cause : null;
  const code = err?.errorCode ?? "";
  const text = err?.detail ?? (cause instanceof Error ? cause.message : typeof cause === "string" ? cause : String(cause));
  if (/attachment type does not match its contents/i.test(text)) {
    return tr("图片文件内容与格式不符，请选择有效的 PNG、JPG、GIF 或 WebP 图片。");
  }
  if (/unsupported attachment type/i.test(text)) {
    return tr("不支持的图片格式，仅支持 PNG、JPG、GIF 或 WebP。");
  }
  if (/attachment size changed/i.test(text)) {
    return tr("读取图片失败，请重新选择照片。");
  }
  if (/attachment upload request timed out/i.test(text)) {
    return tr("图片上传超时，请检查网络后重试。");
  }
  if (code === "desktop_only" || /only available on the desktop/i.test(text)) {
    return tr("这项操作只能在电脑端完成。");
  }
  return text ? runErrorText(refusalText(err ? Object.assign(new Error(text), { code }) : text)) : tr("操作没有完成");
}

export const loadCatalog = (root?: string, sessionId?: string, signal?: AbortSignal): Promise<ComposerCatalog> => {
  const query = new URLSearchParams();
  if (root) query.set("root", root);
  if (sessionId) query.set("session_id", sessionId);
  return requestGet<ComposerCatalog>(`/api/composer${query.size ? `?${query}` : ""}`, signal);
};

export async function loadDefaultModel(signal?: AbortSignal): Promise<DefaultModelSelection | null> {
  const payload = await requestGet<{ default?: DefaultModelSelection | null }>("/api/providers/default", signal);
  return payload.default ?? null;
}

export async function loadMobileSettings(signal?: AbortSignal): Promise<Record<string, Record<string, unknown>>> {
  const payload = await requestGet<{ settings?: Record<string, Record<string, unknown>> }>("/api/settings", signal);
  return payload.settings ?? {};
}

export async function loadMobilePlugins(signal?: AbortSignal): Promise<Set<string>> {
  const payload = await requestGet<{ plugins?: { id: string; effective?: boolean }[] }>("/api/plugins", signal);
  return new Set((payload.plugins ?? []).filter(item => item.effective).map(item => item.id));
}

/** The start of each task's last answer, which the desktop's index carries beside its rows. */
function withPreviews(rows: SessionSummary[], payload: unknown): (SessionSummary & { preview?: string })[] {
  const entries = (payload as { sessions?: { id?: unknown; lastAssistantPreview?: unknown }[] } | null)?.sessions;
  if (!Array.isArray(entries)) return rows;
  const said = new Map(entries.flatMap(item => typeof item?.id === "string" && typeof item.lastAssistantPreview === "string" ? [[item.id, item.lastAssistantPreview] as const] : []));
  return rows.map(row => {
    const preview = said.get(row.id)?.replace(/[\s*#`>_]+/g, " ").trim().slice(0, 140);
    return preview ? { ...row, preview } : row;
  });
}

export async function loadMobileSessions(previous: SessionSummary[], signal?: AbortSignal): Promise<Result<SessionSummary[]>> {
  const readLegacy = async (s?: AbortSignal): Promise<Result<SessionSummary[]>> => {
    try {
      const payload = await requestGet<{ sessions?: SessionSummary[] }>("/api/sessions", s);
      return { ok: true, value: payload.sessions ?? [] };
    } catch (error) {
      if (detectPhoneAuthBlock(error)) throw error;
      return { ok: false, error: toErrorMessage(error) };
    }
  };
  const readIndex = async (s?: AbortSignal): Promise<Result<SessionSummary[]>> => {
    try {
      const payload = await requestGet<unknown>("/api/sessions/index", s);
      return { ok: true, value: withPreviews(parseSessionsIndex(payload), payload) };
    } catch (error) {
      if (detectPhoneAuthBlock(error)) throw error;
      return { ok: false, error: toErrorMessage(error) };
    }
  };
  return loadSidebarSessions(previous, signal, { legacy: readLegacy, index: readIndex });
}

export async function loadMobileSnapshot(sessionId: string, signal?: AbortSignal): Promise<ConversationSnapshot> {
  const payload = await requestGet<unknown>(sessionPath(sessionId, "/conversation?tail=80"), signal);
  return parseConversationSnapshot(sessionId, payload);
}

/** Upload photos to the session's attachment store, then prepare the message; cancels drafts if aborted. */
export async function preparePhotos(
  text: string,
  photos: readonly File[],
  scope: { root: string; sessionId?: string },
  choices: MobileChoices,
  signal: AbortSignal,
): Promise<{ text: string; token?: string }> {
  if (!photos.length) return { text };
  const draftKey = `phone-${Date.now().toString(36)}`;
  const owner: UploadOwner = { root: scope.root, ...(scope.sessionId ? { sessionId: scope.sessionId } : {}), draftKey };
  const transport = <T,>(path: string, body: object, uploadSignal?: AbortSignal): Promise<T> =>
    requestPost<T>(path, body, uploadSignal);
  const trackedIds = new Set<string>();
  const cleanupDrafts = () => {
    for (const id of trackedIds) void abortComposerAttachment(owner, id, undefined, transport).catch(() => undefined);
    trackedIds.clear();
  };
  try {
    const refs = [];
    for (const [index, file] of photos.entries()) {
      signal.throwIfAborted();
      const ref = await uploadComposerAttachment({
        owner,
        file,
        origin: "file",
        uploadId: `${draftKey}-${index}`,
        signal,
        transport,
        isCurrent: () => !signal.aborted,
        onProgress: progress => { trackedIds.add(progress.ref.id); },
      });
      trackedIds.add(ref.id);
      refs.push(ref);
    }
    signal.throwIfAborted();
    const prepared = await requestPost<{ text: string; token: string }>("/api/composer/prepare", {
      text,
      language: getLocale(),
      root: scope.root,
      ...(scope.sessionId ? { session_id: scope.sessionId } : {}),
      provider_id: choices.providerId,
      model: choices.model,
      ...(choices.effort ? { reasoning_effort: choices.effort } : {}),
      input: {
        attachments: [],
        attachmentRefs: refs.map(ref => ({ id: ref.id })),
        files: [],
        sessions: [],
        skills: [],
        plugins: [],
        goal: false,
      },
    }, signal);
    signal.throwIfAborted();
    return { text: prepared.text, token: prepared.token };
  } catch (error) {
    cleanupDrafts();
    throw error;
  }
}

/** Switch a session's model (and effort) for its next request. */
export const setSessionModel = (sessionId: string, choices: MobileChoices) =>
  requestPost(`/api/sessions/${encodeURIComponent(sessionId)}/model`,
    { provider_id: choices.providerId, model: choices.model, ...(choices.effort ? { reasoning_effort: choices.effort } : {}) });

/** Change a running session's permission mode (yolo requires explicit in-session acknowledgement). */
export const setSessionPermission = (sessionId: string, mode: PermissionMode, acknowledgeYolo = false) =>
  requestPost(`/api/sessions/${encodeURIComponent(sessionId)}/permission`,
    { permission_mode: mode, ...(mode === "yolo" && acknowledgeYolo ? { acknowledge_yolo: true } : {}) });

export function formatMobileAgo(iso?: string): string {
  if (!iso) return "";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  const seconds = Math.max(0, (Date.now() - parsed) / 1000);
  if (seconds < 60) return tr("刚刚");
  if (seconds < 3600) return tf("{0} 分钟前", [Math.floor(seconds / 60)]);
  if (seconds < 86400) return tf("{0} 小时前", [Math.floor(seconds / 3600)]);
  return dateText(parsed, 'date');
}

/** Structured question transport for PendingQuestion that propagates phone auth blocks cleanly. */
export function createMobileQuestionTransport(onAuthBlock: (block: PhoneAuthBlock) => void): QuestionTransport {
  const wrap = async <T,>(work: () => Promise<T>): Promise<T> => {
    try { return await work(); }
    catch (cause) {
      const block = detectPhoneAuthBlock(cause);
      if (block) onAuthBlock(block);
      throw new Error(localizeMobileError(cause));
    }
  };
  return {
    load: (sid, signal) => wrap(async () => parseQuestionResponse(await requestGet<unknown>(`/api/sessions/${encodeURIComponent(sid)}/question`, signal), sid)),
    answer: (sid, qid, text, enabled) => wrap(() => submitQuestionText(sid, qid, text, enabled)),
    answerCards: (sid, qid, answers, enabled) => wrap(() => answerQuestionCards(sid, qid, answers, enabled)),
  };
}
