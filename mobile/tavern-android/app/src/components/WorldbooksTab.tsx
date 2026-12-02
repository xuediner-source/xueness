import React, { useRef, useState } from "react";
import { BookOpen, ChevronDown, ChevronRight, FileUp, Plus, Search, Trash2, X } from "lucide-react";
import { editedWorldBook, parseWorldBook } from "../engine/cards.ts";
import { normalizeSettings } from "../engine/presets.ts";
import { dbDeleteWorldBook, dbPutWorldBook, dbSaveSettings, type LibraryState } from "../engine/storage.ts";
import type { BookEntry, BookPosition, BookRole, WorldBook } from "../engine/types.ts";

interface Props {
  state: LibraryState;
  onRefresh: () => Promise<void>;
  notify: (msg: string) => void;
}

export function WorldbooksTab({ state, onRefresh, notify }: Props) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<WorldBook | null>(null);
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  const [entryFilter, setEntryFilter] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const globalIds = state.settings.globalWorldbooks;

  const filtered = state.worldbooks.filter((w) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return `${w.name}\n${w.description}`.toLowerCase().includes(q);
  });

  const toggleGlobal = async (wbId: string, nextOn: boolean) => {
    const nextList = nextOn ? [...new Set([...globalIds, wbId])] : globalIds.filter((x) => x !== wbId);
    await dbSaveSettings(normalizeSettings({ globalWorldbooks: nextList }, state.settings));
    await onRefresh();
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const txt = await file.text();
      const wb = parseWorldBook(txt, file.name, new Date().toISOString());
      await dbPutWorldBook(wb);
      await onRefresh();
      notify(`已导入世界书「${wb.name}」（${wb.entries.length} 条）`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const updateEntry = (idx: number, patch: Partial<BookEntry>) => {
    if (!editing) return;
    const entries = editing.entries.map((item, i) => (i === idx ? { ...item, ...patch } : item));
    setEditing({ ...editing, entries });
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>世界书（{state.worldbooks.length}）</h2>
          <p className="muted-hint">每本右侧「打开 / 关闭」控制是否全局启用（完整保留 at_depth 深度与条目配置）</p>
        </div>
        <div className="header-actions">
          <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => void handleImport(e)} />
          <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
            <FileUp size={15} />
            <span>导入</span>
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => {
              setExpandedIdx(0);
              setEditing(
                editedWorldBook(
                  {
                    name: "新世界书",
                    description: "",
                    entries: [{ keys: ["关键词"], secondary: [], content: "规则正文", constant: false, enabled: true, order: 100, comment: "条目 1", position: "before" }],
                  },
                  new Date().toISOString()
                )
              );
            }}
          >
            <Plus size={15} />
            <span>新建</span>
          </button>
        </div>
      </div>

      <label className="search-box">
        <Search size={15} />
        <input type="search" value={query} placeholder="搜索世界书..." onChange={(e) => setQuery(e.target.value)} />
      </label>

      {filtered.length === 0 ? (
        <div className="empty-card">
          <p>暂无世界书</p>
          <p className="muted-hint">点击「导入」或前往「设置」一键从电脑导入你的《大梁乱世》《定制异常状态》世界书。</p>
        </div>
      ) : (
        <div className="card-list">
          {filtered.map((wb) => {
            const on = globalIds.includes(wb.id);
            const constCount = wb.entries.filter((e) => e.enabled && e.constant).length;
            const atDepthCount = wb.entries.filter((e) => e.enabled && e.position === "at_depth").length;
            return (
              <div key={wb.id} className="list-card">
                <button
                  type="button"
                  className="list-card__main"
                  onClick={() => {
                    setEditing({ ...wb, entries: wb.entries.map((e) => ({ ...e })) });
                    setExpandedIdx(null);
                    setEntryFilter("");
                  }}
                >
                  <div className="avatar avatar--sm avatar--icon">
                    <BookOpen size={16} />
                  </div>
                  <div className="list-card__text">
                    <strong>{wb.name}</strong>
                    <small>
                      {wb.entries.length} 条 · 常驻 {constCount}
                      {atDepthCount > 0 ? ` · depth ${atDepthCount}` : ""}
                    </small>
                  </div>
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  className={`switch-pill ${on ? "switch-pill--on" : ""}`}
                  onClick={() => void toggleGlobal(wb.id, !on)}
                >
                  <span className="switch-pill__track">
                    <span className="switch-pill__thumb" />
                  </span>
                  <span>{on ? "打开" : "关闭"}</span>
                </button>
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <div className="modal-backdrop" onClick={() => setEditing(null)}>
          <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
            <div className="sheet__head">
              <h3>编辑世界书</h3>
              <button type="button" className="icon-btn" onClick={() => setEditing(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="sheet__body form-stack">
              <label className="field">
                <span>名称</span>
                <input type="text" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
              </label>
              <label className="field">
                <span>说明</span>
                <textarea rows={2} value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
              </label>

              <div className="row-between">
                <strong>条目列表（{editing.entries.length} 条）</strong>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => {
                    const nextIdx = editing.entries.length;
                    setEditing({
                      ...editing,
                      entries: [
                        ...editing.entries,
                        { keys: [], secondary: [], content: "新条目内容", constant: false, enabled: true, order: 100, comment: `条目 ${nextIdx + 1}`, position: "before" },
                      ],
                    });
                    setExpandedIdx(nextIdx);
                  }}
                >
                  <Plus size={14} />
                  <span>添加条目</span>
                </button>
              </div>

              <input
                type="search"
                className="input-plain"
                value={entryFilter}
                placeholder="筛选条目标题或关键词..."
                onChange={(e) => setEntryFilter(e.target.value)}
              />

              {editing.entries.map((entry, idx) => {
                const fq = entryFilter.trim().toLowerCase();
                if (fq && !`${entry.comment} ${entry.keys.join(" ")} ${entry.content}`.toLowerCase().includes(fq)) {
                  return null;
                }
                const open = expandedIdx === idx;
                return (
                  <div key={idx} className="entry-card">
                    <div className="entry-card__head">
                      <input
                        type="checkbox"
                        checked={entry.enabled}
                        onChange={(e) => updateEntry(idx, { enabled: e.target.checked })}
                      />
                      <button type="button" className="entry-card__toggle" onClick={() => setExpandedIdx(open ? null : idx)}>
                        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                        <span>{entry.comment || entry.keys.join(", ") || `条目 #${idx + 1}`}</span>
                        <small className="entry-meta-tag">
                          {entry.constant ? "常驻" : "关键词"} · {entry.position || "before"}
                          {entry.position === "at_depth" ? `(${entry.depth ?? 4})` : ""} · #{entry.order}
                        </small>
                      </button>
                    </div>
                    {open && (
                      <div className="entry-card__body form-stack">
                        <label className="field">
                          <span>标题备注</span>
                          <input type="text" value={entry.comment} onChange={(e) => updateEntry(idx, { comment: e.target.value })} />
                        </label>
                        <div className="row-2">
                          <label className="checkbox-row">
                            <input
                              type="checkbox"
                              checked={entry.constant}
                              onChange={(e) => updateEntry(idx, { constant: e.target.checked })}
                            />
                            <span>常驻生效</span>
                          </label>
                          <label className="checkbox-row">
                            <input
                              type="checkbox"
                              checked={entry.ignoreBudget === true}
                              onChange={(e) => updateEntry(idx, { ignoreBudget: e.target.checked })}
                            />
                            <span>忽略字符预算</span>
                          </label>
                        </div>
                        <div className="row-3">
                          <label className="field">
                            <span>注入位置</span>
                            <select
                              value={entry.position || "before"}
                              onChange={(e) => updateEntry(idx, { position: e.target.value as BookPosition })}
                            >
                              <option value="before">角色前</option>
                              <option value="after">角色后</option>
                              <option value="at_depth">对话深度 (at_depth)</option>
                            </select>
                          </label>
                          <label className="field">
                            <span>Order</span>
                            <input
                              type="number"
                              value={entry.order}
                              onChange={(e) => updateEntry(idx, { order: Number(e.target.value) || 100 })}
                            />
                          </label>
                          <label className="field">
                            <span>scanDepth</span>
                            <input
                              type="number"
                              min={1}
                              max={50}
                              value={entry.scanDepth ?? ""}
                              placeholder="默认"
                              onChange={(e) =>
                                updateEntry(idx, { scanDepth: e.target.value ? Number(e.target.value) : undefined })
                              }
                            />
                          </label>
                        </div>
                        {entry.position === "at_depth" && (
                          <div className="row-2">
                            <label className="field">
                              <span>插入深度 Depth (0-20)</span>
                              <input
                                type="number"
                                min={0}
                                max={20}
                                value={entry.depth ?? 4}
                                onChange={(e) => updateEntry(idx, { depth: Number(e.target.value) || 0 })}
                              />
                            </label>
                            <label className="field">
                              <span>语义角色 Role</span>
                              <select
                                value={entry.role || "system"}
                                onChange={(e) => updateEntry(idx, { role: e.target.value as BookRole })}
                              >
                                <option value="system">system</option>
                                <option value="user">user</option>
                                <option value="assistant">assistant</option>
                              </select>
                            </label>
                          </div>
                        )}
                        <label className="field">
                          <span>触发关键词（逗号分隔）</span>
                          <input
                            type="text"
                            value={entry.keys.join(", ")}
                            onChange={(e) =>
                              updateEntry(idx, {
                                keys: e.target.value.split(",").map((k) => k.trim()).filter(Boolean),
                              })
                            }
                          />
                        </label>
                        <label className="field">
                          <span>条目内容</span>
                          <textarea rows={4} value={entry.content} onChange={(e) => updateEntry(idx, { content: e.target.value })} />
                        </label>
                        <button
                          type="button"
                          className="btn btn--sm btn--danger"
                          onClick={() => {
                            setEditing({ ...editing, entries: editing.entries.filter((_, i) => i !== idx) });
                            setExpandedIdx(null);
                          }}
                        >
                          删除此条目
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}

              <div className="sheet-actions">
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={async () => {
                    const saved = editedWorldBook(editing, new Date().toISOString(), state.worldbooks.find((w) => w.id === editing.id));
                    await dbPutWorldBook(saved);
                    await onRefresh();
                    setEditing(null);
                    notify("世界书已保存");
                  }}
                >
                  保存世界书
                </button>
                {state.worldbooks.some((w) => w.id === editing.id) && (
                  <button
                    type="button"
                    className="btn btn--danger"
                    onClick={async () => {
                      if (!confirm(`确定删除世界书「${editing.name}」吗？`)) return;
                      await dbDeleteWorldBook(editing.id);
                      await onRefresh();
                      setEditing(null);
                    }}
                  >
                    <Trash2 size={14} />
                    <span>删除</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
