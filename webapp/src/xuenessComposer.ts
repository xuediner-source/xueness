import { post, readJsonResponse } from "./xuenessApi";
import { reach } from "./xuenessBridge";
import { getLocale } from "./i18n";
import { refusalText } from "./plugins/sessions/messageLimits";

export type ComposerInput = {
  attachments: { name: string; mimeType: string; data: string }[];
  /** Committed attachment ids. Bytes stay in the sessions attachment store. */
  attachmentRefs?: { id: string; remoteOwner?: import("./plugins/sessions/composerAttachmentRef").RemoteAttachmentOwner }[];
  files: string[];
  sessions: string[];
  skills: string[];
  plugins: string[];
  capabilities?: string[];
  remote?: string;
  goal: boolean;
};
export type ComposerModel = {
  id: string;
  name: string;
  model: string;
  configured: boolean;
  /** Why a saved profile is not usable yet (plugins/providers/modelProblem.ts). */
  problem?: string;
  /** A row of the server's table (plugins/providers/protocols.ts). */
  protocol: string;
  capabilities: string[];
  reasoningLevels: string[];
  /** Public catalog identity for navigation; never changes profile selection. */
  supplierId?: string;
  supplierName?: string;
  supplierNameEn?: string;
  runtimeProfile?: "standard" | "lightweight";
  /** Runtime profiles a provider plugin's model resolves (absent for saved profiles, which support both). */
  runtimeProfiles?: ("standard" | "lightweight")[];
  contextWindow?: number;
  maxOutputTokens?: number;
  toolCalling?: "native" | "json";
  /**
   * Provider-reported cost multiplier, when the catalog already includes one.
   * Absent, zero, or non-finite values must stay hidden — the UI does not invent a rate.
   */
  costMultiplier?: number;
  /** Optional one-line description already stored with the profile. */
  description?: string;
  compatibility?: {
    streamUsage?: boolean;
    parallelToolCalls?: boolean;
    maxTokensField?: "max_tokens" | "max_completion_tokens";
    [key: string]: unknown;
  };
};
export type RuntimeProfile = "standard" | "lightweight";

export type ComposerCapability = {
  id: string;
  pluginId: string;
  available?: boolean;
  label: string;
  labelEn: string;
  description: string;
  descriptionEn: string;
};

/** A missing override means: use the selected provider's declared profile. */
export function effectiveRuntimeProfile(
  model: Pick<ComposerModel, "runtimeProfile"> | undefined,
  override?: RuntimeProfile,
): RuntimeProfile {
  return override ?? model?.runtimeProfile ?? "standard";
}

/** Explicit user choice stays explicit even when it matches the provider default. */
export function runtimeProfileSelection(
  requested: RuntimeProfile,
): RuntimeProfile {
  return requested;
}

/** Ignore absent or malformed historical fields and let the provider default apply. */
export function runtimeProfileFromSession(value: unknown): RuntimeProfile | undefined {
  return value === "standard" || value === "lightweight" ? value : undefined;
}

export function canUseRuntimeProfile(
  model: Pick<ComposerModel, "toolCalling" | "supplierId" | "runtimeProfiles"> | undefined,
  requested: RuntimeProfile,
): boolean {
  if (requested === "lightweight" && model?.supplierId?.startsWith("subscription:")) return model.runtimeProfiles?.includes("lightweight") === true;
  return requested !== "standard" || model?.toolCalling !== "json";
}
export type ComposerCatalog = {
  root: string | null;
  isolatedRoot: string;
  roots: { path: string; name: string }[];
  files: { id: string; label: string }[];
  sessions: { id: string; label: string; description?: string }[];
  skills: { id: string; label: string; description?: string }[];
  plugins: { id: string; label: string; description?: string }[];
  capabilities?: ComposerCapability[];
  models: ComposerModel[];
  allowReal: boolean;
  /** Limits of persistent mode while it is switched on in the settings. */
  persistentMode?: { rounds: number; minutes: number } | null;
  planningEnabled?: boolean;
  backgroundCount?: number;
  git?: { branch: string; branches: string[] };
  remoteConnections?: { id: string; label: string; digest: string; connectionState?: string; connected?: boolean }[];
};
export const emptyComposerCatalog: ComposerCatalog = {
  root: null, isolatedRoot: "", roots: [], files: [], sessions: [], skills: [], plugins: [], models: [], allowReal: false,
};
export async function loadComposerCatalog(root?: string, sessionId?: string, signal?: AbortSignal): Promise<ComposerCatalog> {
  const query = new URLSearchParams();
  if (root) query.set("root", root);
  if (sessionId) query.set("session_id", sessionId);
  const response = await reach(`/api/composer${query.size ? `?${query}` : ""}`, {
    credentials: "same-origin", cache: "no-store", signal,
  });
  return readJsonResponse<ComposerCatalog>(response);
}
export async function prepareComposer(text: string, input: ComposerInput | undefined, selection: {
  root?: string; session_id?: string; provider_id?: string; model?: string; reasoning_effort?: string;
  language?: string;
}): Promise<{ text: string; token: string; root: string; metadata: Record<string, unknown>; goal: boolean }> {
  if (input?.attachmentRefs?.some(ref => ref.remoteOwner)) throw new Error("Remote attachments require their remote connection");
  // 界面语言只是展示数据：服务端用它渲染内建提示命令，不改变任何权限判断。
  try { return await post("/api/composer/prepare", { text, language: getLocale(), ...selection, ...(input ? { input } : {}) }); }
  // The reason in the reader's language, wherever it is shown afterwards.
  catch (error) { throw error instanceof Error ? Object.assign(error, { message: refusalText(error) }) : error; }
}
export async function switchComposerBranch(root: string, branch: string): Promise<void> {
  await post("/api/composer/branch", { root, branch });
}
