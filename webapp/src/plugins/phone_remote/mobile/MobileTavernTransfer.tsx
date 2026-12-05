/**
 * Mobile Tavern Import & Export Hub: one-tap mobile interface to import and export
 * SillyTavern-compatible Character Cards (PNG / JSON), Worldbooks (JSON), and Presets (JSON).
 */
import React, { useRef, useState } from "react";
import { BookOpen, Download, FileJson, SlidersHorizontal, Upload, UserRound } from "lucide-react";
import { t as tr, tf, useLocale } from "../../../i18n";
import { detectPhoneAuthBlock, localizeMobileError, type PhoneAuthBlock } from "./mobileApi";
import { saveMobileFile } from "./mobileDownload";
import {
  buildCharacterJson,
  buildCharacterPng,
  buildPresetJson,
  buildWorldbookJson,
  importTavernCharacter,
  importTavernPresetFile,
  importTavernWorldbook,
  isTavernFailure,
  loadTavernCharacter,
  loadTavernWorldbook,
  readCharacterCardFile,
  type TavernLibrary,
  type TavernPreset,
} from "./mobileTavernApi";

type ExportKind = "characters" | "worldbooks" | "presets";

const TAVERN_ERROR_COPY: Record<string, string> = {
  invalid_json: "文件不是有效的 JSON。",
  invalid_card: "这不是可用的角色卡：需要名称，以及描述、性格或开场白之一。",
  invalid_book: "这个世界书里没有可用的条目。",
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

export function MobileTavernTransfer({
  library,
  onLibraryChange,
  onAuthBlock,
}: {
  library: TavernLibrary | null;
  onLibraryChange(next: TavernLibrary): void;
  onAuthBlock?: (block: PhoneAuthBlock) => void;
}): React.JSX.Element {
  useLocale();
  const [kind, setKind] = useState<ExportKind>("characters");
  const [busy, setBusy] = useState(false);
  const [busyItem, setBusyItem] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const cardInput = useRef<HTMLInputElement>(null);
  const bookInput = useRef<HTMLInputElement>(null);
  const presetInput = useRef<HTMLInputElement>(null);

  const importFiles = async (target: ExportKind, files: File[]) => {
    if (!files.length || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    let added = 0;
    const ignored = new Set<string>();
    try {
      for (const file of files) {
        const result = target === "characters"
          ? await readCharacterCardFile(file).then(({ card, avatar }) => importTavernCharacter(card, file.name, avatar))
          : target === "worldbooks"
            ? await importTavernWorldbook(await file.text(), file.name)
            : await importTavernPresetFile(await file.text(), file.name.replace(/\.json$/i, ""));
        if (isTavernFailure(result)) {
          setError(describeError(result));
          break;
        }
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
            : tf("已导入 {0} 个预设", [added]);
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

  const exportCharacter = async (id: string, format: "png" | "json") => {
    if (busy || busyItem) return;
    setBusyItem(`${id}-${format}`);
    setError("");
    setNotice("");
    try {
      const result = await loadTavernCharacter(id);
      if (isTavernFailure(result)) { setError(describeError(result)); return; }
      const char = result.item;
      if (format === "png") {
        await saveMobileFile(`${char.name}.png`, await buildCharacterPng(char), "image/png");
      } else {
        await saveMobileFile(`${char.name}.json`, buildCharacterJson(char), "application/json");
      }
      setNotice(tf("已导出：{0}", [`${char.name}.${format}`]));
    } catch (cause) {
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return; }
      setError(describeError(cause));
    } finally {
      setBusyItem(null);
    }
  };

  const exportWorldbook = async (id: string) => {
    if (busy || busyItem) return;
    setBusyItem(`book-${id}`);
    setError("");
    setNotice("");
    try {
      const result = await loadTavernWorldbook(id);
      if (isTavernFailure(result)) { setError(describeError(result)); return; }
      const book = result.item;
      await saveMobileFile(`${book.name || "worldbook"}.json`, buildWorldbookJson(book), "application/json");
      setNotice(tf("已导出：{0}", [`${book.name || "worldbook"}.json`]));
    } catch (cause) {
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return; }
      setError(describeError(cause));
    } finally {
      setBusyItem(null);
    }
  };

  const exportPreset = async (preset: TavernPreset) => {
    if (busy || busyItem) return;
    setBusyItem(`preset-${preset.id}`);
    setError("");
    setNotice("");
    try {
      await saveMobileFile(`${preset.name || "preset"}.json`, buildPresetJson(preset), "application/json");
      setNotice(tf("已导出：{0}", [`${preset.name || "preset"}.json`]));
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusyItem(null);
    }
  };

  const activePresetIds = library?.settings.activePresetIds ?? (library?.settings.activePresetId ? [library.settings.activePresetId] : []);
  const globalBooks = library?.settings.globalWorldbooks ?? [];

  return <div className="xn-m-transfer" data-testid="mobile-tavern-transfer">
    <input ref={cardInput} type="file" accept=".json,.png,application/json,image/png" multiple hidden
      onChange={e => { const list = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void importFiles("characters", list); }} />
    <input ref={bookInput} type="file" accept=".json,application/json" multiple hidden
      onChange={e => { const list = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void importFiles("worldbooks", list); }} />
    <input ref={presetInput} type="file" accept=".json,application/json" multiple hidden
      onChange={e => { const list = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void importFiles("presets", list); }} />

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
      </div>

      {!library ? <p className="xn-m-muted">{tr("正在读取资料库…")}</p> : kind === "characters" ? (
        library.characters.length === 0 ? <p className="xn-m-muted">{tr("还没有角色卡，点击上方「导入角色卡」或在「大厅」新建。")}</p>
          : <ul className="xn-m-transfer__list">{library.characters.map(char => <li key={char.id} className="xn-m-transfer__row">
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
        library.worldbooks.length === 0 ? <p className="xn-m-muted">{tr("还没有世界书，点击上方「导入世界书」或在「大厅」新建。")}</p>
          : <ul className="xn-m-transfer__list">{library.worldbooks.map(book => <li key={book.id} className="xn-m-transfer__row">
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
      ) : (
        library.presets.length === 0 ? <p className="xn-m-muted">{tr("还没有可导出的预设。")}</p>
          : <ul className="xn-m-transfer__list">{library.presets.map(preset => <li key={preset.id} className="xn-m-transfer__row">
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
      )}
    </section>
  </div>;
}
