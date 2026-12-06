/**
 * Core session-domain hook composition for the workbench container:
 * active session data, composer catalog, draft writers, fork, pane selection,
 * run/send/queue/list actions, new-task reset, runtime profile derivation, and
 * live permission mode. Moved unchanged out of XuenessWorkbenchContainer.
 */
import type React from "react";
import { useEffect } from "react";
import type { Locale } from "../../i18n";
import type { XuenessPlugin } from "../../xuenessApi";
import { effectiveRuntimeProfile, runtimeProfileFromSession } from "../../xuenessComposer";
import type { WorkbenchPanel } from "../../xuenessPluginRegistry";
import type { WorkbenchSettings } from "../settings/useWorkbenchSettings";
import type { ComposerDraftState } from "./composerTypes";
import { usePrimaryFork } from "./primaryForkCommand";
import { sessionContextUsage } from "./sessionContextUsage";
import { useComposerCatalog } from "./useComposerCatalog";
import { useLivePermissionMode } from "./useLivePermissionMode";
import { usePrimaryPaneSelection } from "./usePrimaryPaneSelection";
import { useSessionListActions } from "./useSessionListActions";
import { useSessionQueueActions } from "./useSessionQueueActions";
import { useSessionRunActions } from "./useSessionRunActions";
import { useSessionSend } from "./useSessionSend";
import { useWorkbenchSessionData } from "./useWorkbenchSessionData";
import { useComposerDraftWriters, useStartNewTask } from "./workbenchDrafts";
import type { SessionActivity } from "./workbenchSessionState";

type SessionCoreHooksInput = {
  activeId: string | null;
  activeIdRef: React.MutableRefObject<string | null>;
  setActiveId: (id: string | null) => void;
  setPanel: (panel: WorkbenchPanel) => void;
  locale: Locale;
  isPluginEffective: (id: string) => boolean;
  pluginEffectiveRef: React.MutableRefObject<(id: string) => boolean>;
  pluginCatalogReady: boolean;
  pluginCatalog: XuenessPlugin[];
  activity: SessionActivity;
  settings: WorkbenchSettings;
  loadFileCandidates: (sessionId: string) => Promise<void>;
  composerDraftStore: React.MutableRefObject<Map<string, ComposerDraftState>>;
  heroInputRef: React.MutableRefObject<HTMLElement | null>;
  heroFocusTick: number;
  setHeroFocusTick: (update: (tick: number) => number) => void;
  setCommandOpen: (open: boolean) => void;
};

/** Compose the `sessions`-owned state and action hooks consumed by the workbench container. */
export function useSessionCoreHooks({
  activeId, activeIdRef, setActiveId, setPanel, locale, isPluginEffective, pluginEffectiveRef, pluginCatalogReady,
  pluginCatalog, activity, settings, loadFileCandidates, composerDraftStore, heroInputRef, heroFocusTick,
  setHeroFocusTick, setCommandOpen,
}: SessionCoreHooksInput) {
  const { setRunError, busy, runRequestSessions } = activity;
  const { settingsValues } = settings;

  const data = useWorkbenchSessionData({
    activeId, activeIdRef, setActiveId, isPluginEffective, pluginEffectiveRef, pluginCatalogReady, pluginCatalog, activity,
    loadFileCandidates,
  });
  const { session, loadActive } = data;
  const composer = useComposerCatalog({
    activeId, activeIdRef, session, executingSessions: activity.executingSessions, isPluginEffective, pluginCatalogReady, pluginCatalog,
    locale, setRunError, settings,
  });
  const { choices, setChoices, updateChoices, composerCatalog, draftRoot, commandRoot, loadedSessionChoices } = composer;
  const { appendTextToComposer, moveTextIntoComposer } = useComposerDraftWriters({
    draftStore: composerDraftStore, sessionSnapshotRef: data.sessionSnapshotRef, activeIdRef,
    heroInputRef, draftRoot, catalogRoot: composerCatalog.root, commandRoot,
  });
  const fork = usePrimaryFork({
    activeId, activeIdRef, setActiveId, setPanel, isPluginEffective, busy, setRunError, data, appendTextToComposer, loadedSessionChoices,
  });
  const panes = usePrimaryPaneSelection({ activeId, activeIdRef, setActiveId, setPanel, setRunError });
  const { paneSelectionIntent, selectSession } = panes;
  const runActions = useSessionRunActions({
    activeId, activeIdRef, isPluginEffective, pluginEffectiveRef, activity, data,
    draftScopeRoot: draftRoot ?? composerCatalog.root ?? '', setChoices,
  });
  const { handleSend, handleCreate } = useSessionSend({
    activeId, activeIdRef, setActiveId, setPanel, isPluginEffective, pluginEffectiveRef, activity, data, runActions,
    draftRoot, catalogRoot: composerCatalog.root, isolatedWorkspace: composer.isolatedWorkspace, setChoices, loadedSessionChoices,
    paneCreationRef: panes.paneCreationRef,
  });
  const queue = useSessionQueueActions({
    activeId, activeIdRef, isPluginEffective, pluginEffectiveRef, activity, data, runActions, commandRoot, setChoices, moveTextIntoComposer,
  });
  const listActions = useSessionListActions({ activeId, setActiveId, isPluginEffective, pluginEffectiveRef, activity, data });

  const activeSessionRunning = activeId !== null && session?.id === activeId && (
    session.status === "running" || session.streaming?.status === "streaming" || runRequestSessions.has(activeId)
  );
  const composerDisabled = (session?.status === "awaiting_user" && settingsValues.sessionsAnswerQuestionEnabled === true)
    || (busy && !activeSessionRunning) || !activeId || session?.id !== activeId || !isPluginEffective("sessions");

  const startNewTask = useStartNewTask({
    paneSelectionIntent, setCommandOpen, setRunError, setActiveId, data, composer, settingsValues, isPluginEffective, setPanel, setHeroFocusTick,
  });
  useEffect(() => {
    if (!activeId && !session) heroInputRef.current?.focus();
  }, [heroFocusTick, activeId, session]);

  const selectedComposerModel = composerCatalog.models.find(model => model.id === (choices.provider_id ?? ""));
  const composerModelReady = selectedComposerModel?.configured === true && composerCatalog.allowReal && isPluginEffective("providers");
  const activeMonitorSource = session?.id === activeId ? session : null;
  const activeRuntimeProfile = runtimeProfileFromSession(activeMonitorSource?.runtime_profile)
    ?? effectiveRuntimeProfile(selectedComposerModel, choices.runtime_profile);
  const contextReading = sessionContextUsage(activeMonitorSource, selectedComposerModel, choices);
  const livePermissions = useLivePermissionMode(activeId, session?.active_turn_id ?? null, isPluginEffective("sessions"), async (id, permission_mode) => {
    if (activeIdRef.current !== id) return;
    updateChoices({ permission_mode, acknowledge_yolo: false });
    await loadActive(id);
  });

  return {
    data, composer, appendTextToComposer, moveTextIntoComposer, fork, panes, selectSession, runActions,
    handleSend, handleCreate, queue, listActions, activeSessionRunning, composerDisabled, startNewTask,
    selectedComposerModel, composerModelReady, activeRuntimeProfile, contextReading, livePermissions,
  };
}

export type SessionCoreState = ReturnType<typeof useSessionCoreHooks>;
