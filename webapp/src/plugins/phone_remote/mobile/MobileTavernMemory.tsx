/**
 * Mobile Tavern Story Memory bottom sheet: manage per-story automatic/manual memory,
 * turn cadence (2..20), grouped entries (event/relation/promise/item/fact), inline edits,
 * and two-tap rebuild while polling every 10s when open and idle.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Minus, Pencil, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { t as tr, tf, useLocale } from "../../../i18n";
import { detectPhoneAuthBlock, formatMobileAgo, localizeMobileError, type PhoneAuthBlock } from "./mobileApi";
import { useBackHandler } from "./mobileBackStack";
import {
  isTavernFailure,
  loadTavernMemory,
  saveTavernMemory,
  type TavernMemoryEntry,
  type TavernMemoryKind,
  type TavernMemoryMode,
  type TavernStoryMemory,
} from "./mobileTavernApi";

export type MobileTavernMemoryProps = {
  sessionId: string;
  running: boolean;
  onAuthBlock?: (block: PhoneAuthBlock) => void;
  onClose(): void;
};

const KINDS: readonly { id: TavernMemoryKind; label: string }[] = [
  { id: "event", label: "事件" },
  { id: "relation", label: "关系" },
  { id: "promise", label: "约定" },
  { id: "item", label: "物品" },
  { id: "fact", label: "事实" },
];

const MODES: readonly { id: TavernMemoryMode; label: string }[] = [
  { id: "auto", label: "自动整理" },
  { id: "manual", label: "仅手动" },
  { id: "off", label: "关闭" },
];

const REFRESH_MS = 10_000;

export function MobileTavernMemory({
  sessionId,
  running,
  onAuthBlock,
  onClose,
}: MobileTavernMemoryProps): React.JSX.Element {
  useLocale();
  useBackHandler(true, onClose);

  const [memory, setMemory] = useState<TavernStoryMemory | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [addingKind, setAddingKind] = useState<TavernMemoryKind>("event");
  const [addingText, setAddingText] = useState("");
  const [confirmRebuild, setConfirmRebuild] = useState(false);

  const mountedRef = useRef(true);
  const pausedRef = useRef(false);
  pausedRef.current = editing !== null || busy;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const fetchMemory = useCallback(async (signal?: AbortSignal) => {
    if (pausedRef.current) return;
    try {
      const res = await loadTavernMemory(sessionId, signal);
      if (signal?.aborted || !mountedRef.current || pausedRef.current) return;
      if (isTavernFailure(res)) setError(res.error.message || tr("操作没有完成"));
      else { setMemory(res.memory); setError(""); }
    } catch (cause) {
      if (signal?.aborted || !mountedRef.current) return;
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return; }
      setError(localizeMobileError(cause));
    }
  }, [sessionId, onAuthBlock]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchMemory(controller.signal);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void fetchMemory(controller.signal);
    }, REFRESH_MS);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [fetchMemory, running]);

  const mutate = async (patch: Parameters<typeof saveTavernMemory>[1]) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await saveTavernMemory(sessionId, patch);
      if (!mountedRef.current) return;
      if (isTavernFailure(res)) setError(res.error.message || tr("操作没有完成"));
      else setMemory(res.memory);
    } catch (cause) {
      if (!mountedRef.current) return;
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return; }
      setError(localizeMobileError(cause));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const commitEdit = (entry: TavernMemoryEntry) => {
    if (!memory || !editing) return;
    const text = editing.text.trim();
    setEditing(null);
    if (!text || text === entry.text) return;
    void mutate({ entries: memory.entries.map(item => (item.id === entry.id ? { ...item, text, source: "user" } : item)) });
  };

  const handleAdd = (event: React.FormEvent) => {
    event.preventDefault();
    if (!memory || busy) return;
    const text = addingText.trim();
    if (!text) return;
    setAddingText("");
    void mutate({
      entries: [...memory.entries, { kind: addingKind, text, turn: memory.coveredTurns, source: "user" }],
    });
  };

  const stepInterval = (delta: number) => {
    if (!memory || busy) return;
    const next = Math.max(2, Math.min(20, memory.interval + delta));
    if (next !== memory.interval) void mutate({ interval: next });
  };

  const problem = memory?.lastError === "model_request_failed"
    ? tr("上次整理没有完成：模型请求失败，下一轮回复后会再试。")
    : memory?.lastError
      ? tr("上次整理没有完成：模型没有返回可用的结果，下一轮回复后会再试。")
      : "";

  const statusLine = !memory || memory.mode !== "auto" ? ""
    : memory.coveredTurns > 0
      ? `${tf("已整理到第 {0} 轮", [memory.coveredTurns])}${memory.updatedAt ? ` · ${formatMobileAgo(memory.updatedAt)}` : ""}`
      : tf("还没有整理：故事满 {0} 轮后，每次回复结束时在后台整理", [memory.interval]);

  return <div className="xn-m-sheet" role="dialog" aria-modal="true" aria-label={tr("故事记忆")} data-testid="mobile-tavern-memory">
    <button type="button" className="xn-m-sheet__scrim" aria-label={tr("关闭")} onClick={onClose} />
    <div className="xn-m-sheet__body" aria-busy={busy}>
      <header>
        <strong>{tr("故事记忆")}</strong>
        <button type="button" className="xn-m-chip" onClick={onClose}>{tr("完成")}</button>
      </header>

      <p className="xn-m-note">{tr("只属于这个故事，和工作台的「记忆之海」分开；每轮放在角色设定之后发给模型。")}</p>
      {error && <p className="xn-m-error" role="alert">{error}</p>}

      {!memory ? <p className="xn-m-muted">{tr("正在读取…")}</p> : <>
        <section className="xn-m-sheet__section">
          <h3>{tr("记忆模式")}</h3>
          <div className="xn-m-segments" role="radiogroup" aria-label={tr("记忆模式")}>
            {MODES.map(item => <button key={item.id} type="button" role="radio" aria-checked={memory.mode === item.id}
              aria-pressed={memory.mode === item.id} disabled={busy}
              onClick={() => { if (memory.mode !== item.id) void mutate({ mode: item.id }); }}>
              {tr(item.label)}
            </button>)}
          </div>

          {memory.mode === "auto" && <div className="xn-m-sheet__row">
            <span>{tr("每隔几轮整理一次")}</span>
            <div className="xn-m-stepper">
              <button type="button" aria-label={tr("减少轮数")} disabled={busy || memory.interval <= 2} onClick={() => stepInterval(-1)}>
                <Minus size={16} aria-hidden="true" />
              </button>
              <strong>{memory.interval}</strong>
              <button type="button" aria-label={tr("增加轮数")} disabled={busy || memory.interval >= 20} onClick={() => stepInterval(1)}>
                <Plus size={16} aria-hidden="true" />
              </button>
            </div>
          </div>}

          {problem && <p className="xn-m-error" role="status">{problem}</p>}
          {!problem && statusLine && <p className="xn-m-note">{statusLine}</p>}
        </section>

        {memory.mode !== "off" && <>
          {memory.entries.length === 0 ? (
            <p className="xn-m-muted">
              {memory.mode === "auto"
                ? tr("还没有记忆。故事进行几轮后会自动整理出关键事件、人物关系、约定和物品；你也可以自己添加。")
                : tr("还没有记忆。在下面写下这个故事需要一直记住的事。")}
            </p>
          ) : KINDS.map(kind => {
            const items = memory.entries.filter(entry => entry.kind === kind.id).sort((a, b) => a.turn - b.turn);
            if (!items.length) return null;
            return <section key={kind.id} className="xn-m-mem-group">
              <h3>{tr(kind.label)} ({items.length})</h3>
              {items.map(entry => {
                const isEdit = editing?.id === entry.id;
                return <article key={entry.id} className="xn-m-mem-card" data-source={entry.source}>
                  {isEdit ? (
                    <textarea rows={3} maxLength={240} value={editing.text} aria-label={tr("修改")}
                      onChange={e => setEditing({ id: entry.id, text: e.currentTarget.value })} />
                  ) : <p>{entry.text}</p>}
                  <div className="xn-m-sheet__row">
                    <small>
                      {entry.turn > 0 && <span>{tf("第 {0} 轮", [entry.turn])}</span>}
                      {entry.source === "user" && <span className="xn-m-tag">{tr("手写")}</span>}
                    </small>
                    <div className="xn-m-bar__actions">
                      {isEdit ? <>
                        <button type="button" className="xn-m-icon" aria-label={tr("保存")} disabled={busy} onClick={() => commitEdit(entry)}>
                          <Check size={16} aria-hidden="true" />
                        </button>
                        <button type="button" className="xn-m-icon" aria-label={tr("取消")} onClick={() => setEditing(null)}>
                          <X size={16} aria-hidden="true" />
                        </button>
                      </> : (
                        <button type="button" className="xn-m-icon" aria-label={tr("修改")} disabled={busy}
                          onClick={() => setEditing({ id: entry.id, text: entry.text })}>
                          <Pencil size={15} aria-hidden="true" />
                        </button>
                      )}
                      <button type="button" className="xn-m-icon" aria-label={tr("删除")} disabled={busy}
                        onClick={() => void mutate({ entries: memory.entries.filter(item => item.id !== entry.id) })}>
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </article>;
              })}
            </section>;
          })}

          <form className="xn-m-sheet__section" onSubmit={handleAdd}>
            <h3>{tr("添加")}</h3>
            <div className="xn-m-sheet__field">
              <select value={addingKind} aria-label={tr("类别")} disabled={busy}
                onChange={e => setAddingKind(e.currentTarget.value as TavernMemoryKind)}>
                {KINDS.map(kind => <option key={kind.id} value={kind.id}>{tr(kind.label)}</option>)}
              </select>
              <input type="text" value={addingText} maxLength={240} disabled={busy}
                placeholder={tr("写一条需要一直记住的事")} aria-label={tr("写一条需要一直记住的事")}
                onChange={e => setAddingText(e.currentTarget.value)} />
              <button type="submit" className="xn-m-chip" disabled={busy || !addingText.trim()}>
                {tr("添加")}
              </button>
            </div>
          </form>

          {memory.mode === "auto" && <section className="xn-m-sheet__section">
            <div className="xn-m-card__actions">
              {confirmRebuild ? <>
                <button type="button" className="xn-m-danger" disabled={busy}
                  onClick={() => { setConfirmRebuild(false); void mutate({ rebuild: true }); }}>
                  <RotateCcw size={14} aria-hidden="true" /> {tr("确认从头整理")}
                </button>
                <button type="button" disabled={busy} onClick={() => setConfirmRebuild(false)}>{tr("取消")}</button>
              </> : (
                <button type="button" disabled={busy} onClick={() => setConfirmRebuild(true)}>
                  <RotateCcw size={14} aria-hidden="true" /> {tr("从头整理")}
                </button>
              )}
            </div>
            <p className="xn-m-note">{tr("清掉自动整理的条目，下一轮回复后从第一轮重新整理；手写的保留。")}</p>
          </section>}
        </>}
      </>}
    </div>
  </div>;
}
