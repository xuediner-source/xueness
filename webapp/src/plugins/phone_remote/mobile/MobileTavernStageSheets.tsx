/**
 * Modular mobile Tavern stage sub-views & mini bottom sheets:
 * - MobileTavernReaderTab, MobileTavernExportTab, MobileTavernSamplingSection, MobileTavernPreviewSection
 * - MobileTavernStatusSheet (latest parsed status panel) & MobileTavernPhrasesSheet (custom RP phrases)
 */
import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Copy, Download, Eye, Plus, Trash2 } from "lucide-react";
import { t as tr, tf, useLocale } from "../../../i18n";
import { MarkdownRenderOptionsContext, SimpleMarkdown } from "../../../XuenessShell";
import { settledMarkdown } from "../../sessions/conversationRows";
import type { ConversationPresentation } from "../../sessions/conversationTypes";
import { reasoningEffortLabel } from "../../sessions/reasoningLevels";
import { roleplayMarkdown } from "../../sessions/roleplayReply";
import { detectPhoneAuthBlock, localizeMobileError, type PhoneAuthBlock } from "./mobileApi";
import { useBackHandler } from "./mobileBackStack";
import { isNativeDownloadBridge } from "./mobileDownload";
import {
  exportStoryTranscript,
  type StoryExportFormat,
  type TavernPreset,
  type TavernPresetSampling,
  type TavernPromptPreview,
  type TavernReaderPrefs,
  type TavernReasoningEffort,
} from "./mobileTavernApi";

const FONT_SIZES: readonly TavernReaderPrefs["fontSize"][] = [13, 15, 17, 19];
const LINE_HEIGHTS: readonly { value: TavernReaderPrefs["lineHeight"]; label: string }[] = [
  { value: 1.5, label: "紧凑" }, { value: 1.75, label: "舒适" }, { value: 1.95, label: "宽松" },
];
const BACKDROP_OPACITIES: readonly { value: TavernReaderPrefs["backdropOpacity"]; label: string }[] = [
  { value: 0, label: "关" }, { value: 0.25, label: "轻" }, { value: 0.5, label: "中" }, { value: 0.75, label: "浓" },
];
const PRESET_EFFORTS: readonly ("" | TavernReasoningEffort)[] = ["", "none", "minimal", "low", "medium", "high"];

export function MobileTavernReaderTab({ prefs, onChange }: { prefs: TavernReaderPrefs; onChange(next: TavernReaderPrefs): void }): React.JSX.Element {
  useLocale();
  return <div className="xn-m-sheet__section">
    <h3>{tr("字号")}</h3>
    <div className="xn-m-segments">
      {FONT_SIZES.map(size => <button key={size} type="button" aria-pressed={prefs.fontSize === size}
        onClick={() => onChange({ ...prefs, fontSize: size })}>{size}px</button>)}
    </div>
    <h3>{tr("行距")}</h3>
    <div className="xn-m-segments">
      {LINE_HEIGHTS.map(opt => <button key={opt.value} type="button" aria-pressed={prefs.lineHeight === opt.value}
        onClick={() => onChange({ ...prefs, lineHeight: opt.value })}>{tr(opt.label)}</button>)}
    </div>
    <h3>{tr("人物背景图")}</h3>
    <div className="xn-m-segments">
      {BACKDROP_OPACITIES.map(opt => <button key={opt.value} type="button" aria-pressed={prefs.backdropOpacity === opt.value}
        onClick={() => onChange({ ...prefs, backdropOpacity: opt.value })}>{tr(opt.label)}</button>)}
    </div>
    <div className="xn-m-sheet__row">
      <span>{tr("背景虚化")}</span>
      <button type="button" role="switch" aria-checked={prefs.backdropBlur} className="xn-m-toggle"
        disabled={prefs.backdropOpacity === 0} onClick={() => onChange({ ...prefs, backdropBlur: !prefs.backdropBlur })}>
        {prefs.backdropBlur ? tr("开") : tr("关")}
      </button>
    </div>
    <div className="xn-m-sheet__row">
      <span>{tr("显示模型思考过程")}</span>
      <button type="button" role="switch" aria-checked={prefs.showReasoning} className="xn-m-toggle"
        onClick={() => onChange({ ...prefs, showReasoning: !prefs.showReasoning })}>
        {prefs.showReasoning ? tr("开") : tr("关")}
      </button>
    </div>
  </div>;
}

export function MobileTavernExportTab({
  sessionId, title, presentation, onAuthBlock,
}: { sessionId: string; title: string; presentation: ConversationPresentation | null; onAuthBlock?: (block: PhoneAuthBlock) => void }): React.JSX.Element {
  useLocale();
  const [stripMeta, setStripMeta] = useState(true);
  const [busy, setBusy] = useState<StoryExportFormat | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const runExport = async (format: StoryExportFormat) => {
    if (busy) return;
    setBusy(format); setNotice(""); setError("");
    try {
      const fileName = await exportStoryTranscript({ sessionId, format, stripMeta, title, presentation });
      setNotice(isNativeDownloadBridge() ? tr("已唤起系统保存面板…") : tf("已导出：{0}", [fileName]));
    } catch (cause) {
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return; }
      setError(localizeMobileError(cause));
    } finally { setBusy(null); }
  };

  return <div className="xn-m-sheet__section">
    {error && <p className="xn-m-error" role="alert">{error}</p>}
    {notice && <p className="xn-m-transfer__notice" role="status">{notice}</p>}
    <div className="xn-m-sheet__row">
      <span>{tr("剥离状态栏与可选回复")}</span>
      <button type="button" role="switch" aria-checked={stripMeta} className="xn-m-toggle" onClick={() => setStripMeta(prev => !prev)}>
        {stripMeta ? tr("开") : tr("关")}
      </button>
    </div>
    <ul className="xn-m-options">
      <li><button type="button" disabled={busy !== null} onClick={() => void runExport("md")}>
        <span><Download size={14} aria-hidden="true" /> {tr("导出 Markdown 小说版 (.md)")}</span>
        <small>{tr("含开场白与角色名，适合阅读与整理")}</small>
      </button></li>
      <li><button type="button" disabled={busy !== null} onClick={() => void runExport("jsonl")}>
        <span><Download size={14} aria-hidden="true" /> {tr("导出 SillyTavern / DZMM 记录 (.jsonl)")}</span>
        <small>{tr("兼容酒馆与 SillyTavern 聊天记录导入")}</small>
      </button></li>
      <li><button type="button" disabled={busy !== null} onClick={() => void runExport("portable")}>
        <span><Download size={14} aria-hidden="true" /> {tr("导出 Xueness 便携存档 (.json)")}</span>
        <small>{tr("可在电脑端会话管理中重新导入")}</small>
      </button></li>
    </ul>
  </div>;
}

export function MobileTavernSamplingSection({
  preset, busy, onCloneBuiltin, onSaveSampling,
}: { preset: TavernPreset; busy: boolean; onCloneBuiltin(): void; onSaveSampling(sampling: TavernPresetSampling): void }): React.JSX.Element {
  useLocale();
  const [temp, setTemp] = useState("");
  const [topP, setTopP] = useState("");
  const [maxOut, setMaxOut] = useState("");
  const [effort, setEffort] = useState<"" | TavernReasoningEffort>("");

  useEffect(() => {
    setTemp(preset.sampling?.temperature != null ? String(preset.sampling.temperature) : "");
    setTopP(preset.sampling?.topP != null ? String(preset.sampling.topP) : "");
    setMaxOut(preset.sampling?.maxOutputTokens != null ? String(preset.sampling.maxOutputTokens) : "");
    setEffort(preset.sampling?.reasoningEffort ?? "");
  }, [preset.id, preset.updatedAt, preset.sampling]);

  const isBuiltin = Boolean(preset.builtin || preset.id === "default");
  const commit = () => {
    const tVal = temp.trim() ? Number(temp) : null;
    const pVal = topP.trim() ? Number(topP) : null;
    const mVal = maxOut.trim() ? Number(maxOut) : null;
    onSaveSampling({
      temperature: tVal !== null && Number.isFinite(tVal) ? tVal : null,
      topP: pVal !== null && Number.isFinite(pVal) ? pVal : null,
      maxOutputTokens: mVal !== null && Number.isFinite(mVal) ? Math.round(mVal) : null,
      reasoningEffort: effort || null,
    });
  };

  return <section className="xn-m-sheet__section">
    <h3>{tr("采样参数")} · {preset.name}</h3>
    {isBuiltin ? <>
      <p className="xn-m-note">{tr("内置预设不可直接改参，可一键复制为自定义预设。")}</p>
      <button type="button" className="xn-m-chip" disabled={busy} onClick={onCloneBuiltin}>
        <Copy size={14} aria-hidden="true" /> {tr("复制为自定义预设并调参")}
      </button>
    </> : <>
      <div className="xn-m-sheet__row">
        <label>{tr("温度")} (0-2)<input type="number" step="0.05" min={0} max={2} value={temp} disabled={busy} placeholder={tr("默认")} onChange={e => setTemp(e.currentTarget.value)} /></label>
        <label>Top-P (0-1)<input type="number" step="0.05" min={0.05} max={1} value={topP} disabled={busy} placeholder={tr("默认")} onChange={e => setTopP(e.currentTarget.value)} /></label>
      </div>
      <div className="xn-m-sheet__row">
        <label>{tr("最大输出")}<input type="number" step="128" min={128} max={32768} value={maxOut} disabled={busy} placeholder={tr("默认")} onChange={e => setMaxOut(e.currentTarget.value)} /></label>
        <label>{tr("预设思考强度")}
          <select value={effort} disabled={busy} onChange={e => setEffort(e.currentTarget.value as "" | TavernReasoningEffort)}>
            {PRESET_EFFORTS.map(lvl => <option key={lvl || "auto"} value={lvl}>{reasoningEffortLabel(lvl || undefined)}</option>)}
          </select>
        </label>
      </div>
      <button type="button" className="xn-m-chip" disabled={busy} onClick={commit}>{tr("保存采样参数")}</button>
    </>}
  </section>;
}

export function MobileTavernPreviewSection({
  open, preview, busy, onToggle,
}: { open: boolean; preview: TavernPromptPreview | null; busy: boolean; onToggle(): void }): React.JSX.Element {
  useLocale();
  return <section className="xn-m-sheet__section">
    <button type="button" className="xn-m-chip" disabled={busy} onClick={onToggle}>
      <Eye size={14} aria-hidden="true" /> {tr("预览提示词")}
      {open ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
    </button>
    {open && (preview ? <div className="xn-m-prompt-preview">
      <p className="xn-m-note">
        {tf("共 {0} 字", [preview.systemChars])}
        {preview.droppedEntries > 0 ? ` · ${tf("丢弃 {0} 条超预算世界书", [preview.droppedEntries])}` : ""}
      </p>
      {preview.activated.length > 0 && <p className="xn-m-note">{tr("已激活世界书")}: {preview.activated.map(a => a.name).join("、")}</p>}
      <pre>{preview.system}</pre>
    </div> : <p className="xn-m-muted">{tr("正在组装提示词…")}</p>)}
  </section>;
}

export function MobileTavernStatusSheet({ statusMarkdown, onClose }: { statusMarkdown: string; onClose(): void }): React.JSX.Element {
  useLocale();
  useBackHandler(true, onClose);
  return <div className="xn-m-sheet" role="dialog" aria-modal="true" aria-label={tr("状态栏")} data-testid="mobile-tavern-status">
    <button type="button" className="xn-m-sheet__scrim" aria-label={tr("关闭")} onClick={onClose} />
    <div className="xn-m-sheet__body xn-m-status-sheet">
      <header>
        <strong>{tr("状态栏")}</strong>
        <button type="button" className="xn-m-chip" onClick={onClose}>{tr("完成")}</button>
      </header>
      <MarkdownRenderOptionsContext.Provider value={settledMarkdown}>
        <SimpleMarkdown text={roleplayMarkdown(statusMarkdown)} />
      </MarkdownRenderOptionsContext.Provider>
    </div>
  </div>;
}

export function MobileTavernPhrasesSheet({
  phrases, onChange, onInsert, onClose,
}: { phrases: readonly string[]; onChange(next: string[]): void; onInsert(text: string): void; onClose(): void }): React.JSX.Element {
  useLocale();
  useBackHandler(true, onClose);
  const [draft, setDraft] = useState("");
  const add = (event: React.FormEvent) => {
    event.preventDefault();
    const clean = draft.trim();
    if (!clean || phrases.includes(clean)) return;
    setDraft("");
    onChange([...phrases, clean].slice(0, 20));
  };

  return <div className="xn-m-sheet" role="dialog" aria-modal="true" aria-label={tr("管理常用语")} data-testid="mobile-tavern-phrases">
    <button type="button" className="xn-m-sheet__scrim" aria-label={tr("关闭")} onClick={onClose} />
    <div className="xn-m-sheet__body">
      <header>
        <strong>{tr("管理常用语")}</strong>
        <button type="button" className="xn-m-chip" onClick={onClose}>{tr("完成")}</button>
      </header>
      <form className="xn-m-sheet__field" onSubmit={add}>
        <input type="text" value={draft} maxLength={120} placeholder={tr("输入常用语，例如 *微微点头*")}
          aria-label={tr("添加常用语")} onChange={e => setDraft(e.currentTarget.value)} />
        <button type="submit" className="xn-m-chip" disabled={!draft.trim() || phrases.length >= 20}>
          <Plus size={14} aria-hidden="true" /> {tr("添加")}
        </button>
      </form>
      {phrases.length === 0 ? <p className="xn-m-muted">{tr("还没有自定义常用语。")}</p> : (
        <ul className="xn-m-options">
          {phrases.map(item => <li key={item} className="xn-m-sheet__row">
            <button type="button" onClick={() => { onInsert(item); onClose(); }}><span>{item}</span></button>
            <button type="button" className="xn-m-icon" aria-label={tr("删除")} onClick={() => onChange(phrases.filter(entry => entry !== item))}>
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </li>)}
        </ul>
      )}
    </div>
  </div>;
}
