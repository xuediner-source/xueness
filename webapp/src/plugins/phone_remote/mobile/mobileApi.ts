/**
 * The phone page's calls. Everything goes to the desktop's own API (same routes, same CSRF flow as the
 * workbench); this file only picks the pieces a phone needs and keeps the phone's model choice.
 */
import { loadComposerCatalog, prepareComposer, type ComposerCatalog, type ComposerModel } from "../../../xuenessComposer";
import type { RunChoices } from "../../../xuenessBridge";
import { uploadComposerAttachment } from "../../sessions/composerAttachmentUpload";
import { isPermissionMode, type PermissionMode } from "../../sessions/permissionModes";
import { requestPost } from "../../sessions/sessionHttp";

export type { ComposerCatalog, ComposerModel, PermissionMode };
export type MobileChoices = { providerId: string; model: string; effort: string; permission: PermissionMode };

const STORE = "xn-phone-choices";
export function readChoices(): Partial<MobileChoices> {
  try { const value = JSON.parse(localStorage.getItem(STORE) ?? "{}"); return value && typeof value === "object" ? value as Partial<MobileChoices> : {}; } catch { return {}; }
}
export function saveChoices(choices: MobileChoices): void { try { localStorage.setItem(STORE, JSON.stringify(choices)); } catch { /* private mode */ } }

/** The phone's choice, falling back to the first configured model. */
export function effectiveChoices(catalog: ComposerCatalog | null, saved: Partial<MobileChoices>): MobileChoices | null {
  const models = catalog?.models.filter(model => model.configured) ?? [];
  const model = models.find(item => item.id === saved.providerId && item.model === saved.model) ?? models[0];
  if (!model) return null;
  const effort = saved.effort && model.reasoningLevels.includes(saved.effort) ? saved.effort : "";
  return { providerId: model.id, model: model.model, effort, permission: saved.permission && isPermissionMode(saved.permission) ? saved.permission : "build" };
}

export function runChoices(choices: MobileChoices): RunChoices {
  return { provider: "real", mode: choices.permission === "plan" ? "plan" : "build", provider_id: choices.providerId, model: choices.model,
    ...(choices.effort ? { reasoning_effort: choices.effort } : {}),
    permission_mode: choices.permission, ...(choices.permission === "yolo" ? { acknowledge_yolo: true } : {}) };
}

export const loadCatalog = (root?: string, sessionId?: string): Promise<ComposerCatalog> => loadComposerCatalog(root, sessionId);

/** Upload photos to the session's attachment store, then prepare the message; returns the text and token to send. */
export async function preparePhotos(text: string, photos: readonly File[], scope: { root: string; sessionId?: string }, choices: MobileChoices, signal: AbortSignal):
  Promise<{ text: string; token?: string }> {
  if (!photos.length) return { text };
  const draftKey = `phone-${Date.now().toString(36)}`;
  const refs = [];
  for (const [index, file] of photos.entries()) {
    refs.push(await uploadComposerAttachment({ owner: { root: scope.root, ...(scope.sessionId ? { sessionId: scope.sessionId } : {}), draftKey }, file, origin: "file",
      uploadId: `${draftKey}-${index}`, signal, isCurrent: () => !signal.aborted }));
  }
  const prepared = await prepareComposer(text, { attachments: [], attachmentRefs: refs.map(ref => ({ id: ref.id })), files: [], sessions: [], skills: [], plugins: [], goal: false },
    { root: scope.root, ...(scope.sessionId ? { session_id: scope.sessionId } : {}), provider_id: choices.providerId, model: choices.model, ...(choices.effort ? { reasoning_effort: choices.effort } : {}) });
  return { text: prepared.text, token: prepared.token };
}

/** Switch a session's model (and effort) for its next request. */
export const setSessionModel = (sessionId: string, choices: MobileChoices) => requestPost(`/api/sessions/${encodeURIComponent(sessionId)}/model`,
  { provider_id: choices.providerId, model: choices.model, ...(choices.effort ? { reasoning_effort: choices.effort } : {}) });

/** Change a running session's permission mode (yolo needs the explicit acknowledgement the phone asked for). */
export const setSessionPermission = (sessionId: string, mode: PermissionMode) => requestPost(`/api/sessions/${encodeURIComponent(sessionId)}/permission`,
  { permission_mode: mode, ...(mode === "yolo" ? { acknowledge_yolo: true } : {}) });
