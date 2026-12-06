/**
 * Mobile Tavern Story Settings bottom sheet (DZMM "对话设置"):
 * - 对话配置: Model & Thinking Effort, Rename Story, Persona, Ordered Multi-Preset Stack,
 *   Sampling tuning (with one-tap custom clone for builtin preset), Worldbooks, Opening Greeting,
 *   Start New Playthrough (with rollback on failure), and collapsible Prompt Preview.
 * - 阅读外观: Font size, line height, portrait backdrop opacity/blur, show/hide thinking.
 * - 导出对话: Markdown novel, SillyTavern JSONL, Portable JSON.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { t as tr, tf, useLocale } from "../../../i18n";
import { reasoningEffortLabel } from "../../sessions/reasoningLevels";
import { createSession, renameSession } from "../../sessions/sessionWriteApi";
import type { WorkbenchSession } from "../../sessions/workbenchTypes";
import { detectPhoneAuthBlock, localizeMobileError, runChoices, setSessionModel, type ComposerCatalog, type MobileChoices, type PhoneAuthBlock } from "./mobileApi";
import { useBackHandler } from "./mobileBackStack";
import {
  isTavernFailure, loadSessionModel, loadTavernCharacter, loadTavernLibrary, previewTavernPrompt, removeTavernItem,
  resolvePlaythroughForSession, saveTavernPreset, startTavernPlaythrough, updateTavernPlaythrough,
  type SessionModelInfo, type TavernCharacter, type TavernLibrary, type TavernPlaythrough, type TavernPreset,
  type TavernPresetSampling, type TavernPromptPreview, type TavernReaderPrefs,
} from "./mobileTavernApi";
import { MobileTavernExportTab, MobileTavernPreviewSection, MobileTavernReaderTab, MobileTavernSamplingSection } from "./MobileTavernStageSheets";

export type MobileTavernSettingsProps = {
  session: WorkbenchSession;
  catalog: ComposerCatalog | null;
  choices: MobileChoices | null;
  library: TavernLibrary | null;
  readerPrefs: TavernReaderPrefs;
  onReaderPrefsChange(next: TavernReaderPrefs): void;
  onLibraryChange(next: TavernLibrary): void;
  onUpdateChoices?(next: MobileChoices): void;
  onRefreshSnapshot?(): void;
  onRefreshSessions?(): void;
  onSwitchStory(id: string, modelId?: string | null): void;
  onAuthBlock?: (block: PhoneAuthBlock) => void;
  onClose(): void;
};

type SettingsTab = "config" | "reader" | "export";

export function MobileTavernSettings(props: MobileTavernSettingsProps): React.JSX.Element {
  useLocale();
  const {
    session, catalog, choices, library, readerPrefs, onReaderPrefsChange,
    onLibraryChange, onUpdateChoices, onRefreshSnapshot, onRefreshSessions, onSwitchStory, onAuthBlock, onClose,
  } = props;
  useBackHandler(true, onClose);

  const [tab, setTab] = useState<SettingsTab>("config");
  const [lib, setLib] = useState<TavernLibrary | null>(library);
  const [playthrough, setPlaythrough] = useState<TavernPlaythrough | null>(null);
  const [character, setCharacter] = useState<TavernCharacter | null>(null);
  const [sessionModel, setSessionModelInfo] = useState<SessionModelInfo | null>(null);
  const [titleDraft, setTitleDraft] = useState(session.title || session.task || "");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [preview, setPreview] = useState<TavernPromptPreview | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const [loadedLib, modelRes] = await Promise.all([
          loadTavernLibrary(controller.signal),
          loadSessionModel(session.id, controller.signal).catch(() => null),
        ]);
        if (controller.signal.aborted || !mountedRef.current) return;
        setLib(loadedLib);
        onLibraryChange(loadedLib);
        if (modelRes) setSessionModelInfo(modelRes);
        const resolved = await resolvePlaythroughForSession(session, loadedLib.playthroughs, controller.signal);
        if (controller.signal.aborted || !mountedRef.current) return;
        setPlaythrough(resolved);
        if (resolved?.title) setTitleDraft(resolved.title);
        if (resolved) {
          const charRes = await loadTavernCharacter(resolved.characterId, controller.signal);
          if (!controller.signal.aborted && mountedRef.current && !isTavernFailure(charRes)) setCharacter(charRes.item);
        }
      } catch (cause) {
        if (controller.signal.aborted || !mountedRef.current) return;
        const block = detectPhoneAuthBlock(cause);
        if (block && onAuthBlock) { onAuthBlock(block); return; }
        setError(localizeMobileError(cause));
      }
    })();
    return () => controller.abort();
  }, [session.id, session.forkParent?.sourceId, onLibraryChange, onAuthBlock]);

  const activePresetIds = useMemo(() => {
    if (!playthrough) return [];
    if (Array.isArray(playthrough.presetIds) && playthrough.presetIds.length > 0) return playthrough.presetIds;
    return playthrough.presetId ? [playthrough.presetId] : ["default"];
  }, [playthrough]);

  const primaryPreset: TavernPreset | null = useMemo(() => {
    const presets = lib?.presets ?? [];
    const custom = activePresetIds.map(id => presets.find(p => p.id === id)).find(p => p && !p.builtin && p.id !== "default");
    return custom ?? presets.find(p => p.id === activePresetIds[0]) ?? presets[0] ?? null;
  }, [lib, activePresetIds]);

  const runAction = useCallback(async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try { await work(); }
    catch (cause) {
      if (!mountedRef.current) return;
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return; }
      setError(localizeMobileError(cause));
    } finally { if (mountedRef.current) setBusy(false); }
  }, [busy, onAuthBlock]);

  const applyPlaythroughPatch = async (patch: Parameters<typeof updateTavernPlaythrough>[1], refreshSnap = false) => {
    if (!playthrough) return;
    const res = await updateTavernPlaythrough(playthrough.id, patch);
    if (isTavernFailure(res)) { setError(res.error.message || tr("操作没有完成")); return; }
    setLib(res);
    onLibraryChange(res);
    const updated = res.playthrough ?? res.playthroughs.find(p => p.id === playthrough.id) ?? null;
    if (updated) setPlaythrough(updated);
    if (refreshSnap) onRefreshSnapshot?.();
  };

  const models = catalog?.models.filter(m => m.configured) ?? [];
  const selectedProviderId = sessionModel?.model_selection.provider_id ?? choices?.providerId ?? "";
  const selectedModelId = sessionModel?.model_selection.model ?? choices?.model ?? "";
  const selectedEffort = sessionModel?.model_selection.reasoning_effort ?? choices?.effort ?? "";
  const currentCatalogModel = models.find(m => m.id === selectedProviderId && m.model === selectedModelId) ?? models.find(m => m.id === selectedProviderId);
  const effortLevels = sessionModel?.levels?.length ? sessionModel.levels : (currentCatalogModel?.reasoningLevels ?? []);

  const switchModel = (providerId: string, model: string, effort: string) => runAction(async () => {
    if (!providerId || !model) return;
    const nextChoices: MobileChoices = { providerId, model, effort, permission: choices?.permission ?? "build" };
    await setSessionModel(session.id, nextChoices);
    onUpdateChoices?.(nextChoices);
    const fresh = await loadSessionModel(session.id).catch(() => null);
    if (fresh && mountedRef.current) setSessionModelInfo(fresh);
    if (playthrough) await applyPlaythroughPatch({ modelId: providerId });
  });

  const handleRename = () => runAction(async () => {
    const clean = titleDraft.trim().slice(0, 80);
    if (!clean) return;
    const res = await renameSession(session.id, clean);
    if (!res.ok) { setError(localizeMobileError(res.error)); return; }
    if (playthrough) await applyPlaythroughPatch({ title: clean });
    onRefreshSnapshot?.(); onRefreshSessions?.(); setNotice(tr("已保存名称"));
  });

  const togglePreset = (presetId: string) => runAction(async () => {
    const next = activePresetIds.includes(presetId) ? activePresetIds.filter(id => id !== presetId) : [...activePresetIds, presetId];
    const resolvedIds = next.length ? next : ["default"];
    await applyPlaythroughPatch({ presetIds: resolvedIds, presetId: resolvedIds[0] });
  });

  const toggleWorldbook = (bookId: string) => runAction(async () => {
    if (!playthrough) return;
    const next = playthrough.worldbooks.includes(bookId) ? playthrough.worldbooks.filter(id => id !== bookId) : [...playthrough.worldbooks, bookId];
    await applyPlaythroughPatch({ worldbooks: next });
  });

  const cloneBuiltinPreset = () => runAction(async () => {
    if (!primaryPreset || !playthrough) return;
    const created = await saveTavernPreset({ ...primaryPreset, id: undefined, builtin: undefined, name: `${primaryPreset.name} · 自定义` });
    if (isTavernFailure(created)) { setError(created.error.message); return; }
    setLib(created); onLibraryChange(created);
    if (created.itemId) {
      const nextIds = activePresetIds.map(id => (id === primaryPreset.id ? created.itemId! : id));
      await applyPlaythroughPatch({ presetIds: nextIds, presetId: nextIds[0] });
    }
  });

  const saveSampling = (sampling: TavernPresetSampling) => runAction(async () => {
    if (!primaryPreset || primaryPreset.builtin || primaryPreset.id === "default") return;
    const res = await saveTavernPreset({ ...primaryPreset, sampling });
    if (isTavernFailure(res)) { setError(res.error.message); return; }
    setLib(res); onLibraryChange(res); setNotice(tr("已保存采样参数"));
  });

  const greetings = useMemo(() => {
    if (character) return [character.firstMessage, ...character.alternateGreetings].filter(Boolean);
    return lib?.characters.find(c => c.id === playthrough?.characterId)?.greetings ?? [];
  }, [character, lib, playthrough?.characterId]);

  const handleRestartStory = () => runAction(async () => {
    if (!playthrough) return;
    const root = session.root ?? catalog?.root;
    if (!root || !choices) { setError(tr("电脑上还没有可用的模型或工作区。")); return; }
    setConfirmRestart(false);
    const created = await startTavernPlaythrough({
      characterId: playthrough.characterId, greeting: playthrough.greeting, presetIds: activePresetIds,
      presetId: activePresetIds[0] ?? "default", personaId: playthrough.personaId, worldbooks: playthrough.worldbooks,
      modelId: playthrough.modelId ?? choices.providerId,
    });
    if (isTavernFailure(created) || !created.playthrough) { setError(isTavernFailure(created) ? created.error.message : tr("操作没有完成")); return; }
    const newPt = created.playthrough;
    const greetingText = greetings[playthrough.greeting] ?? character?.firstMessage ?? "";
    const firstLine = greetingText.split(/\r?\n/).map(s => s.trim()).find(Boolean)?.slice(0, 120) || tr("（故事开始）");
    const safeChoices: MobileChoices = choices.permission === "yolo" ? { ...choices, permission: "build" } : choices;
    const started = await createSession(firstLine, runChoices(safeChoices, false), { root, plugin_ref: { plugin: "tavern", id: newPt.id } },
      id => { onRefreshSessions?.(); onClose(); onSwitchStory(id, newPt.modelId ?? null); });
    if (!started.ok && !started.accepted) {
      await removeTavernItem("playthroughs", newPt.id).catch(() => undefined);
      setError(localizeMobileError(started.error));
    }
  });

  const togglePreview = () => {
    if (previewOpen) { setPreviewOpen(false); return; }
    void runAction(async () => {
      if (!playthrough) return;
      setPreviewOpen(true);
      const res = await previewTavernPrompt({ characterId: playthrough.characterId, greeting: playthrough.greeting, presetIds: activePresetIds, personaId: playthrough.personaId, worldbooks: playthrough.worldbooks });
      if (isTavernFailure(res)) { setError(res.error.message); return; }
      setPreview(res);
    });
  };

  const globalBooks = lib?.settings.globalWorldbooks ?? [];
  const effortProvider = currentCatalogModel?.id ?? selectedProviderId;
  const effortModel = currentCatalogModel?.model ?? selectedModelId;

  return <div className="xn-m-sheet" role="dialog" aria-modal="true" aria-label={tr("对话设置")} data-testid="mobile-tavern-settings">
    <button type="button" className="xn-m-sheet__scrim" aria-label={tr("关闭")} onClick={onClose} />
    <div className="xn-m-sheet__body" aria-busy={busy}>
      <header>
        <strong>{tr("对话设置")}</strong>
        <button type="button" className="xn-m-chip" onClick={onClose}>{tr("完成")}</button>
      </header>

      <div className="xn-m-sheet__tabs" role="tablist" aria-label={tr("对话设置")}>
        <button type="button" role="tab" aria-selected={tab === "config"} onClick={() => setTab("config")}>{tr("对话配置")}</button>
        <button type="button" role="tab" aria-selected={tab === "reader"} onClick={() => setTab("reader")}>{tr("阅读外观")}</button>
        <button type="button" role="tab" aria-selected={tab === "export"} onClick={() => setTab("export")}>{tr("导出对话")}</button>
      </div>

      {error && <p className="xn-m-error" role="alert">{error}</p>}
      {notice && <p className="xn-m-transfer__notice" role="status">{notice}</p>}

      {tab === "reader" ? <MobileTavernReaderTab prefs={readerPrefs} onChange={onReaderPrefsChange} />
        : tab === "export" ? <MobileTavernExportTab sessionId={session.id} title={titleDraft || session.title || ""} presentation={session.presentation ?? null} onAuthBlock={onAuthBlock} />
        : <>
          <section className="xn-m-sheet__section">
            <h3>{tr("故事模型")}</h3>
            {models.length === 0 ? <p className="xn-m-muted">{tr("电脑上还没有配置好的模型。")}</p> : (
              <ul className="xn-m-options">
                {models.map(m => {
                  const active = m.id === selectedProviderId && (!selectedModelId || m.model === selectedModelId);
                  return <li key={`${m.id}/${m.model}`}>
                    <button type="button" disabled={busy} aria-pressed={active}
                      onClick={() => void switchModel(m.id, m.model, m.reasoningLevels.includes(selectedEffort) ? selectedEffort : "")}>
                      <span>{m.name}</span><small>{m.supplierName ?? m.model}</small>
                    </button>
                  </li>;
                })}
              </ul>
            )}
            {effortLevels.length > 0 && <>
              <h3>{tr("思考强度")}</h3>
              <div className="xn-m-segments">
                {["", ...effortLevels].map(level => <button key={level || "auto"} type="button" disabled={busy || !effortProvider}
                  aria-pressed={selectedEffort === level} onClick={() => void switchModel(effortProvider, effortModel, level)}>
                  {reasoningEffortLabel(level || undefined)}
                </button>)}
              </div>
            </>}
          </section>

          <section className="xn-m-sheet__section">
            <h3>{tr("重命名故事")}</h3>
            <div className="xn-m-sheet__field">
              <input type="text" value={titleDraft} maxLength={80} disabled={busy} aria-label={tr("重命名故事")} onChange={e => setTitleDraft(e.currentTarget.value)} />
              <button type="button" className="xn-m-chip" disabled={busy || !titleDraft.trim()} onClick={() => void handleRename()}>{tr("保存名称")}</button>
            </div>
          </section>

          {playthrough && lib && <>
            <section className="xn-m-sheet__section">
              <h3>{tr("人设")}</h3>
              <div className="xn-m-chips">
                <button type="button" className="xn-m-chip-toggle" disabled={busy} aria-pressed={playthrough.personaId === null}
                  onClick={() => void runAction(() => applyPlaythroughPatch({ personaId: null }, true))}>{tr("不设定人设")}</button>
                {lib.personas.map(p => <button key={p.id} type="button" className="xn-m-chip-toggle" disabled={busy} aria-pressed={playthrough.personaId === p.id}
                  onClick={() => void runAction(() => applyPlaythroughPatch({ personaId: p.id }, true))}>{p.name}</button>)}
              </div>
            </section>

            <section className="xn-m-sheet__section">
              <h3>{tr("预设叠加")}</h3>
              <p className="xn-m-note">{tr("按点击顺序生效（#1 → #n）")}</p>
              <div className="xn-m-chips">
                {lib.presets.map(preset => {
                  const order = activePresetIds.indexOf(preset.id);
                  return <button key={preset.id} type="button" className="xn-m-chip-toggle" disabled={busy} aria-pressed={order >= 0} onClick={() => void togglePreset(preset.id)}>
                    {order >= 0 ? `#${order + 1} ` : ""}{preset.name}
                  </button>;
                })}
              </div>
            </section>

            {primaryPreset && <MobileTavernSamplingSection preset={primaryPreset} busy={busy} onCloneBuiltin={() => void cloneBuiltinPreset()} onSaveSampling={s => void saveSampling(s)} />}

            {lib.worldbooks.length > 0 && <section className="xn-m-sheet__section">
              <h3>{tr("世界书")}</h3>
              <div className="xn-m-chips">
                {lib.worldbooks.map(book => {
                  const isGlobal = globalBooks.includes(book.id);
                  return <button key={book.id} type="button" className="xn-m-chip-toggle" disabled={busy || isGlobal}
                    aria-pressed={isGlobal || playthrough.worldbooks.includes(book.id)} onClick={() => void toggleWorldbook(book.id)}>
                    {book.name}{isGlobal ? ` (${tr("全局生效")})` : ""}
                  </button>;
                })}
              </div>
            </section>}

            {greetings.length > 1 && <section className="xn-m-sheet__section">
              <h3>{tr("开场白")}</h3>
              <ul className="xn-m-options">
                {greetings.map((text, idx) => <li key={idx}>
                  <button type="button" disabled={busy} aria-pressed={playthrough.greeting === idx}
                    onClick={() => void runAction(() => applyPlaythroughPatch({ greeting: idx }, true))}>
                    <span>{tf("开场白 #{0}", [idx + 1])}</span><small>{text.slice(0, 90)}</small>
                  </button>
                </li>)}
              </ul>
            </section>}

            <section className="xn-m-sheet__section">
              <h3>{tr("重开新档")}</h3>
              <p className="xn-m-note">{tr("用当前角色与配置开启一段全新的故事。")}</p>
              <div className="xn-m-card__actions">
                {confirmRestart ? <>
                  <button type="button" className="xn-m-primary" disabled={busy} onClick={() => void handleRestartStory()}><RefreshCw size={14} aria-hidden="true" /> {tr("确认重开新档")}</button>
                  <button type="button" disabled={busy} onClick={() => setConfirmRestart(false)}>{tr("取消")}</button>
                </> : <button type="button" disabled={busy} onClick={() => setConfirmRestart(true)}><RefreshCw size={14} aria-hidden="true" /> {tr("重开新档")}</button>}
              </div>
            </section>

            <MobileTavernPreviewSection open={previewOpen} preview={preview} busy={busy} onToggle={togglePreview} />
          </>}
        </>}
    </div>
  </div>;
}
