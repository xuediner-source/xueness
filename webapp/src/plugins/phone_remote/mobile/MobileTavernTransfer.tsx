/**
 * Mobile Tavern Import & Export Hub: one-tap mobile interface to import and export
 * SillyTavern-compatible Character Cards (PNG / JSON), Worldbooks (JSON), Presets (JSON),
 * Personas (JSON), and Story Chat Transcripts (Markdown / SillyTavern JSONL / Portable JSON).
 */
import React, { useMemo, useRef, useState } from "react";
import { BookOpen, Download, FileJson, MessageSquareText, SlidersHorizontal, Upload, UserCheck, UserRound } from "lucide-react";
import { t as tr, tf, useLocale } from "../../../i18n";
import type { SessionSummary } from "../../sessions/workbenchTypes";
import { detectPhoneAuthBlock, formatMobileAgo, localizeMobileError, type PhoneAuthBlock } from "./mobileApi";
import { isNativeDownloadBridge, saveMobileFile } from "./mobileDownload";
import {
  buildCharacterJson,
  buildCharacterPng,
  buildPersonaJson,
  buildPresetJson,
  buildWorldbookJson,
  exportStoryTranscript,
  importTavernCharacter,
  importTavernPersonaFile,
  importTavernPresetFile,
  importTavernWorldbook,
  isTavernFailure,
  loadTavernCharacter,
  loadTavernWorldbook,
  readCharacterCardFile,
  type StoryExportFormat,
  type TavernLibrary,
  type TavernPersona,
  type TavernPreset,
} from "./mobileTavernApi";

type ImportKind = "characters" | "worldbooks" | "presets" | "personas";
type ExportKind = ImportKind | "stories";

export type MobileTavernTransferProps = {
  library: TavernLibrary | null;
  sessions?: SessionSummary[];
  onLibraryChange(next: TavernLibrary): void;
  onAuthBlock?: (block: PhoneAuthBlock) => void;
};

const TAVERN_ERROR_COPY: Record<string, string> = {
  invalid_json: "文件不是有效的 JSON。",
  invalid_card: "这不是可用的角色卡：需要名称，以及描述、性格或开场白之一。",
  invalid_book: "这个世界书里没有可用的条目。",
  invalid_persona: "这个人设文件格式无效，需要包含名称。",
  invalid: "这个文件不是可用的预设。",
  too_large: "文件内容超过大小上限。",
  library_full: "资料库已满，请先移除一些条目。",
  not_found: "没有找到这个条目，请刷新后重试。",
  no_card_in_png: "这张 PNG 里没有角色卡数据。",
};

function describeError(cause: unknown): string {
  const code = isTavernFailure(cause) ? cause.error.code : (cause as { code?: string } | null)?.code ?? "";
  if (code && TAVERN_ERROR_COPY[code]) return tr(TAVERN_ERROR_COPY[code]!);
  if (isTavernFailure(cause)) return cause.error.message || tr("操作没有完成");
  return localizeMobileError(cause);
}

function exportDoneNotice(fileName: string): string {
  return isNativeDownloadBridge() ? tr("已唤起系统保存面板…") : tf("已导出：{0}", [fileName]);
}

export function MobileTavernTransfer({
  library,
  sessions = [],
  onLibraryChange,
  onAuthBlock,
}: MobileTavernTransferProps): React.JSX.Element {
  useLocale();
  const [kind, setKind] = useState<ExportKind>("characters");
  const [busy, setBusy] = useState(false);
  const [busyItem, setBusyItem] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const cardInput = useRef<HTMLInputElement>(null);
  const bookInput = useRef<HTMLInputElement>(null);
  const presetInput = useRef<HTMLInputElement>(null);
  const personaInput = useRef<HTMLInputElement>(null);

  const importFiles = async (target: ImportKind, files: File[]) => {
    if (!files.length || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    let added = 0;
    const ignored = new Set<string>();
    try {
      for (const file of files) {
        if (target === "personas") {
          const res = await importTavernPersonaFile(await file.text());
          if (isTavernFailure(res)) { setError(describeError(res)); break; }
          added += res.added;
          onLibraryChange(res.library);
          continue;
        }
        const result = target === "characters"
          ? await readCharacterCardFile(file).then(({ card, avatar }) => importTavernCharacter(card, file.name, avatar))
          : target === "worldbooks"
            ? await importTavernWorldbook(await file.text(), file.name)
            : await importTavernPresetFile(await file.text(), file.name.replace(/\.json$/i, ""));
        if (isTavernFailure(result)) { setError(describeError(result)); break; }
        added += 1;
        onLibraryChange(result);
        for (const item of result.ignored ?? []) ignored.add(item);
      }
      if (added > 0) {
        setKind(target);
        const done = target === "characters"
          ? tf("已导入 {0} 张角色卡", [added])
          : target === "worldbooks"
            ? tf("已导入 {0} 本世界书", [added])
            : target === "presets"
              ? tf("已导入 {0} 个预设", [added])
              : tf("已导入 {0} 个人设", [added]);
        setNotice(ignored.size ? `${done} · ${tf("未导入：{0}", [[...ignored].slice(0, 6).join(", ")])}` : done);
      }
    } catch (cause) {
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return; }
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  };

  const runExport = async (key: string, work: () => Promise<string | null>) => {
    if (busy || busyItem) return;
    setBusyItem(key);
    setError("");
    setNotice("");
    try {
      const savedName = await work();
      if (savedName) setNotice(exportDoneNotice(savedName));
    } catch (cause) {
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return; }
      setError(describeError(cause));
    } finally {
      setBusyItem(null);
    }
  };

  const exportCharacter = (id: string, format: "png" | "json") => runExport(`${id}-${format}`, async () => {
    const result = await loadTavernCharacter(id);
    if (isTavernFailure(result)) { setError(describeError(result)); return null; }
    const char = result.item;
    const fileName = `${char.name}.${format}`;
    if (format === "png") await saveMobileFile(fileName, await buildCharacterPng(char), "image/png");
    else await saveMobileFile(fileName, buildCharacterJson(char), "application/json");
    return fileName;
  });

  const exportWorldbook = (id: string) => runExport(`book-${id}`, async () => {
    const result = await loadTavernWorldbook(id);
    if (isTavernFailure(result)) { setError(describeError(result)); return null; }
    const fileName = `${result.item.name || "worldbook"}.json`;
    await saveMobileFile(fileName, buildWorldbookJson(result.item), "application/json");
    return fileName;
  });

  const exportPreset = (preset: TavernPreset) => runExport(`preset-${preset.id}`, async () => {
    const fileName = `${preset.name || "preset"}.json`;
    await saveMobileFile(fileName, buildPresetJson(preset), "application/json");
    return fileName;
  });

  const exportPersona = (persona: TavernPersona) => runExport(`persona-${persona.id}`, async () => {
    const fileName = `${persona.name || "persona"}.json`;
    await saveMobileFile(fileName, buildPersonaJson(persona), "application/json");
    return fileName;
  });

  const exportStory = (sessionId: string, title: string, format: StoryExportFormat) => runExport(`story-${sessionId}-${format}`, () =>
    exportStoryTranscript({ sessionId, format, stripMeta: true, title }));

  const storyItems = useMemo(() => {
    const bySid = new Map(sessions.map(s => [s.id, s]));
    const charById = new Map((library?.characters ?? []).map(c => [c.id, c]));
    const seen = new Set<string>();
    const list: { sessionId: string; title: string; characterName: string; avatar: string | null; updatedAt?: string }[] = [];
    for (const pt of library?.playthroughs ?? []) {
      if (!pt.sessionId) continue;
      const live = bySid.get(pt.sessionId);
      const char = charById.get(pt.characterId);
      seen.add(pt.sessionId);
      list.push({
        sessionId: pt.sessionId,
        title: pt.title || live?.title || live?.task || tr("未命名故事"),
        characterName: char?.name ?? "",
        avatar: char?.avatar ?? null,
        updatedAt: live?.updatedAt ?? pt.lastUsedAt,
      });
    }
    for (const s of sessions) {
      if (seen.has(s.id)) continue;
      list.push({
        sessionId: s.id,
        title: s.title || s.task || tr("未命名故事"),
        characterName: "",
        avatar: null,
        updatedAt: s.updatedAt,
      });
    }
    list.sort((a, b) => (Date.parse(b.updatedAt ?? "") || 0) - (Date.parse(a.updatedAt ?? "") || 0));
    return list;
  }, [library, sessions]);

  const activePresetIds = library?.settings.activePresetIds ?? (library?.settings.activePresetId ? [library.settings.activePresetId] : []);
  const globalBooks = library?.settings.globalWorldbooks ?? [];
  const activePersonaId = library?.settings.activePersonaId ?? null;

  return <div className="xn-m-transfer" data-testid="mobile-tavern-transfer">
    <input ref={cardInput} type="file" accept=".json,.png,application/json,image/png" multiple hidden
      onChange={e => { const list = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void importFiles("characters", list); }} />
    <input ref={bookInput} type="file" accept=".json,application/json" multiple hidden
      onChange={e => { const list = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void importFiles("worldbooks", list); }} />
    <input ref={presetInput} type="file" accept=".json,application/json" multiple hidden
      onChange={e => { const list = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void importFiles("presets", list); }} />
    <input ref={personaInput} type="file" accept=".json,application/json" multiple hidden
      onChange={e => { const list = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void importFiles("personas", list); }} />

    {error && <p className="xn-m-error" role="alert">{error}</p>}
    {notice && <p className="xn-m-transfer__notice" role="status">{notice}</p>}

    <section className="xn-m-transfer__section" aria-label={tr("批量导入")}>
      <h3 className="xn-m-transfer__heading">{tr("导入资源")}</h3>
      <p className="xn-m-transfer__hint">{tr("支持 SillyTavern / 酒馆兼容格式，可一次多选文件导入到电脑端资料库。")}</p>
      <div className="xn-m-transfer__import-grid">
        <button type="button" className="xn-m-transfer__import-btn" disabled={busy} onClick={() => cardInput.current?.click()}>
          <Upload size={18} aria-hidden="true" />
          <strong>{tr("导入角色卡")}</strong>
          <small>PNG / JSON</small>
        </button>
        <button type="button" className="xn-m-transfer__import-btn" disabled={busy} onClick={() => bookInput.current?.click()}>
          <BookOpen size={18} aria-hidden="true" />
          <strong>{tr("导入世界书")}</strong>
          <small>World Info JSON</small>
        </button>
        <button type="button" className="xn-m-transfer__import-btn" disabled={busy} onClick={() => presetInput.current?.click()}>
          <FileJson size={18} aria-hidden="true" />
          <strong>{tr("导入预设")}</strong>
          <small>SillyTavern JSON</small>
        </button>
        <button type="button" className="xn-m-transfer__import-btn" disabled={busy} onClick={() => personaInput.current?.click()}>
          <UserCheck size={18} aria-hidden="true" />
          <strong>{tr("导入人设")}</strong>
          <small>Persona JSON</small>
        </button>
      </div>
    </section>

    <section className="xn-m-transfer__section" aria-label={tr("导出资料库")}>
      <h3 className="xn-m-transfer__heading">{tr("导出资料库")}</h3>
      <div className="xn-m-transfer__pills" role="tablist" aria-label={tr("导出分类")}>
        <button type="button" role="tab" aria-selected={kind === "characters"} onClick={() => setKind("characters")}>
          {tr("角色卡")} <span>{library?.characters.length ?? 0}</span>
        </button>
        <button type="button" role="tab" aria-selected={kind === "worldbooks"} onClick={() => setKind("worldbooks")}>
          {tr("世界书")} <span>{library?.worldbooks.length ?? 0}</span>
        </button>
        <button type="button" role="tab" aria-selected={kind === "presets"} onClick={() => setKind("presets")}>
          {tr("预设")} <span>{library?.presets.length ?? 0}</span>
        </button>
        <button type="button" role="tab" aria-selected={kind === "personas"} onClick={() => setKind("personas")}>
          {tr("人设")} <span>{library?.personas.length ?? 0}</span>
        </button>
        <button type="button" role="tab" aria-selected={kind === "stories"} onClick={() => setKind("stories")}>
          {tr("对话记录")} <span>{storyItems.length}</span>
        </button>
      </div>

      {!library && kind !== "stories" ? <p className="xn-m-muted">{tr("正在读取资料库…")}</p> : kind === "characters" ? (
        library!.characters.length === 0 ? <p className="xn-m-muted">{tr("还没有角色卡，点击上方「导入角色卡」或在「大厅」新建。")}</p>
          : <ul className="xn-m-transfer__list">{library!.characters.map(char => <li key={char.id} className="xn-m-transfer__row">
            <span className="xn-m-transfer__avatar" aria-hidden="true">
              {char.avatar ? <img src={char.avatar} alt="" /> : <UserRound size={18} />}
            </span>
            <div className="xn-m-transfer__meta">
              <strong>{char.name}</strong>
              <small>{[char.creator, char.spec.replace("chara_card_", "").toUpperCase()].filter(Boolean).join(" · ")}</small>
            </div>
            <div className="xn-m-transfer__actions">
              <button type="button" disabled={busy || busyItem !== null} onClick={() => void exportCharacter(char.id, "png")}>
                <Download size={14} aria-hidden="true" />PNG
              </button>
              <button type="button" disabled={busy || busyItem !== null} onClick={() => void exportCharacter(char.id, "json")}>
                <Download size={14} aria-hidden="true" />JSON
              </button>
            </div>
          </li>)}</ul>
      ) : kind === "worldbooks" ? (
        library!.worldbooks.length === 0 ? <p className="xn-m-muted">{tr("还没有世界书，点击上方「导入世界书」或在「大厅」新建。")}</p>
          : <ul className="xn-m-transfer__list">{library!.worldbooks.map(book => <li key={book.id} className="xn-m-transfer__row">
            <span className="xn-m-transfer__avatar" aria-hidden="true"><BookOpen size={18} /></span>
            <div className="xn-m-transfer__meta">
              <strong>{book.name}</strong>
              <small>{[tf("{0} 条，常驻 {1} 条", [book.entries, book.constant]), globalBooks.includes(book.id) ? tr("全局") : ""].filter(Boolean).join(" · ")}</small>
            </div>
            <div className="xn-m-transfer__actions">
              <button type="button" disabled={busy || busyItem !== null} onClick={() => void exportWorldbook(book.id)}>
                <Download size={14} aria-hidden="true" />{tr("导出 JSON")}
              </button>
            </div>
          </li>)}</ul>
      ) : kind === "presets" ? (
        library!.presets.length === 0 ? <p className="xn-m-muted">{tr("还没有可导出的预设。")}</p>
          : <ul className="xn-m-transfer__list">{library!.presets.map(preset => <li key={preset.id} className="xn-m-transfer__row">
            <span className="xn-m-transfer__avatar" aria-hidden="true"><SlidersHorizontal size={18} /></span>
            <div className="xn-m-transfer__meta">
              <strong>{preset.name}</strong>
              <small>{[activePresetIds.includes(preset.id) ? tr("已启用") : "", preset.builtin ? tr("内置") : ""].filter(Boolean).join(" · ") || tr("自定义预设")}</small>
            </div>
            <div className="xn-m-transfer__actions">
              <button type="button" disabled={busy || busyItem !== null} onClick={() => void exportPreset(preset)}>
                <Download size={14} aria-hidden="true" />{tr("导出 JSON")}
              </button>
            </div>
          </li>)}</ul>
      ) : kind === "personas" ? (
        library!.personas.length === 0 ? <p className="xn-m-muted">{tr("还没有可导出的人设。")}</p>
          : <ul className="xn-m-transfer__list">{library!.personas.map(persona => <li key={persona.id} className="xn-m-transfer__row">
            <span className="xn-m-transfer__avatar" aria-hidden="true">
              {persona.avatar ? <img src={persona.avatar} alt="" /> : <UserCheck size={18} />}
            </span>
            <div className="xn-m-transfer__meta">
              <strong>{persona.name}</strong>
              <small>{[activePersonaId === persona.id ? tr("已启用") : "", persona.description.trim().slice(0, 40)].filter(Boolean).join(" · ")}</small>
            </div>
            <div className="xn-m-transfer__actions">
              <button type="button" disabled={busy || busyItem !== null} onClick={() => void exportPersona(persona)}>
                <Download size={14} aria-hidden="true" />{tr("导出 JSON")}
              </button>
            </div>
          </li>)}</ul>
      ) : (
        storyItems.length === 0 ? <p className="xn-m-muted">{tr("还没有可导出的对话记录。")}</p>
          : <ul className="xn-m-transfer__list">{storyItems.map(story => <li key={story.sessionId} className="xn-m-transfer__row">
            <span className="xn-m-transfer__avatar" aria-hidden="true">
              {story.avatar ? <img src={story.avatar} alt="" /> : <MessageSquareText size={18} />}
            </span>
            <div className="xn-m-transfer__meta">
              <strong>{story.title}</strong>
              <small>{[story.characterName, formatMobileAgo(story.updatedAt)].filter(Boolean).join(" · ")}</small>
            </div>
            <div className="xn-m-transfer__actions">
              <button type="button" disabled={busy || busyItem !== null} onClick={() => void exportStory(story.sessionId, story.title, "md")}>
                <Download size={14} aria-hidden="true" />MD
              </button>
              <button type="button" disabled={busy || busyItem !== null} onClick={() => void exportStory(story.sessionId, story.title, "jsonl")}>
                JSONL
              </button>
              <button type="button" disabled={busy || busyItem !== null} onClick={() => void exportStory(story.sessionId, story.title, "portable")}>
                JSON
              </button>
            </div>
          </li>)}</ul>
      )}
    </section>
  </div>;
}
