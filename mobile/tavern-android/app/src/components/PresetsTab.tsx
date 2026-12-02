import React, { useRef, useState } from "react";
import { Copy, FileUp, Plus, Sliders, Trash2, X } from "lucide-react";
import { importAnyPresetJson, normalizePreset, normalizeSettings } from "../engine/presets.ts";
import { dbDeletePreset, dbPutPreset, dbSaveSettings, type LibraryState } from "../engine/storage.ts";
import { REASONING_EFFORT_IDS, type Preset, type RoleplayReasoningEffort } from "../engine/types.ts";

interface Props {
  state: LibraryState;
  onRefresh: () => Promise<void>;
  notify: (msg: string) => void;
}

export function PresetsTab({ state, onRefresh, notify }: Props) {
  const [editing, setEditing] = useState<Preset | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const activeId = state.settings.activePresetId;

  const setActivePreset = async (presetId: string) => {
    await dbSaveSettings(normalizeSettings({ activePresetId: presetId }, state.settings));
    await onRefresh();
  };

  const duplicatePreset = async (src: Preset) => {
    const now = new Date().toISOString();
    const copy = normalizePreset(
      {
        ...src,
        id: undefined,
        builtin: undefined,
        name: `${src.name} 副本`,
      },
      now
    );
    await dbPutPreset(copy);
    await onRefresh();
    setEditing({ ...copy });
    notify(`已复制预设「${copy.name}」`);
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const txt = await file.text();
      const { preset, ignored } = importAnyPresetJson(txt, file.name, new Date().toISOString());
      await dbPutPreset(preset);
      await onRefresh();
      notify(ignored.length ? `已导入「${preset.name}」（忽略：${ignored.join(", ")}）` : `已导入预设「${preset.name}」`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>预设（{state.presets.length}）</h2>
          <p className="muted-hint">每项右侧「打开 / 关闭」直接切换当前全局启用预设；支持 ST 与 Xueness 原生预设导入</p>
        </div>
        <div className="header-actions">
          <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => void handleImport(e)} />
          <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
            <FileUp size={15} />
            <span>导入</span>
          </button>
          <button type="button" className="btn btn--primary" onClick={() => void duplicatePreset(state.presets[0]!)}>
            <Plus size={15} />
            <span>新建</span>
          </button>
        </div>
      </div>

      <div className="card-list">
        {state.presets.map((p) => {
          const on = p.id === activeId;
          const isBuiltinActive = on && !!p.builtin;
          return (
            <div key={p.id} className="list-card">
              <button
                type="button"
                className="list-card__main"
                onClick={() => setEditing({ ...p, authorNote: { ...p.authorNote }, worldInfo: { ...p.worldInfo }, sampling: { ...(p.sampling || {}) } })}
              >
                <div className="avatar avatar--sm avatar--icon">
                  <Sliders size={16} />
                </div>
                <div className="list-card__text">
                  <strong>{p.name}</strong>
                  <small>
                    {p.builtin ? "内置兜底" : "自定义"} · 预算 {p.worldInfo.budgetChars} · 思考 {p.sampling?.reasoningEffort || "默认"}
                  </small>
                </div>
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={on}
                disabled={isBuiltinActive}
                title={
                  isBuiltinActive
                    ? "内置默认预设兜底启用，打开其他预设时会自动切换"
                    : on
                    ? "点击关闭并切回默认预设"
                    : "点击打开并设为当前预设"
                }
                className={`switch-pill ${on ? "switch-pill--on" : ""}`}
                onClick={() => void setActivePreset(on ? "default" : p.id)}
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

      {editing && (
        <div className="modal-backdrop" onClick={() => setEditing(null)}>
          <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
            <div className="sheet__head">
              <h3>{editing.builtin ? `查看预设：${editing.name}` : `编辑预设：${editing.name}`}</h3>
              <button type="button" className="icon-btn" onClick={() => setEditing(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="sheet__body form-stack">
              {editing.builtin && (
                <div className="info-box row-between">
                  <span>内置默认预设只读，可复制一份修改。</span>
                  <button type="button" className="btn btn--sm btn--primary" onClick={() => void duplicatePreset(editing)}>
                    <Copy size={13} />
                    <span>复制编辑</span>
                  </button>
                </div>
              )}

              <label className="field">
                <span>预设名称</span>
                <input
                  type="text"
                  disabled={!!editing.builtin}
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                />
              </label>

              <div className="row-3">
                <label className="field">
                  <span>Temperature</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    max="2"
                    disabled={!!editing.builtin}
                    value={editing.sampling?.temperature ?? 0.85}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        sampling: { ...editing.sampling, temperature: Number(e.target.value) },
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>Top P</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.05"
                    max="1"
                    disabled={!!editing.builtin}
                    value={editing.sampling?.topP ?? 0.95}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        sampling: { ...editing.sampling, topP: Number(e.target.value) },
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>思考档位</span>
                  <select
                    disabled={!!editing.builtin}
                    value={editing.sampling?.reasoningEffort ?? ""}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        sampling: {
                          ...editing.sampling,
                          reasoningEffort: (e.target.value || undefined) as RoleplayReasoningEffort | undefined,
                        },
                      })
                    }
                  >
                    <option value="">默认</option>
                    {REASONING_EFFORT_IDS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="row-3">
                <label className="field">
                  <span>扫描深度</span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    disabled={!!editing.builtin}
                    value={editing.worldInfo.scanDepth}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        worldInfo: { ...editing.worldInfo, scanDepth: Number(e.target.value) || 3 },
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>字符预算</span>
                  <input
                    type="number"
                    min={500}
                    max={40000}
                    step={500}
                    disabled={!!editing.builtin}
                    value={editing.worldInfo.budgetChars}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        worldInfo: { ...editing.worldInfo, budgetChars: Number(e.target.value) || 16000 },
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>作者注深度</span>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    disabled={!!editing.builtin}
                    value={editing.authorNote.depth}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        authorNote: { ...editing.authorNote, depth: Number(e.target.value) || 0 },
                      })
                    }
                  />
                </label>
              </div>

              <div className="row-2">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    disabled={!!editing.builtin}
                    checked={editing.structuredThinking !== false}
                    onChange={(e) => setEditing({ ...editing, structuredThinking: e.target.checked })}
                  />
                  <span>有界五步思考</span>
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    disabled={!!editing.builtin}
                    checked={editing.epistemicFog !== false}
                    onChange={(e) => setEditing({ ...editing, epistemicFog: e.target.checked })}
                  />
                  <span>严格信息边界</span>
                </label>
              </div>

              <label className="field">
                <span>主提示词 (Main Prompt)</span>
                <textarea
                  rows={4}
                  disabled={!!editing.builtin}
                  value={editing.mainPrompt}
                  onChange={(e) => setEditing({ ...editing, mainPrompt: e.target.value })}
                />
              </label>

              <label className="field">
                <span>作者注 (Author's Note，depth={editing.authorNote.depth})</span>
                <textarea
                  rows={3}
                  disabled={!!editing.builtin}
                  value={editing.authorNote.text}
                  onChange={(e) => setEditing({ ...editing, authorNote: { ...editing.authorNote, text: e.target.value } })}
                />
              </label>

              <label className="field">
                <span>后置指令 (Post-History Instructions)</span>
                <textarea
                  rows={6}
                  disabled={!!editing.builtin}
                  value={editing.postHistory}
                  onChange={(e) => setEditing({ ...editing, postHistory: e.target.value })}
                />
              </label>

              {!editing.builtin && (
                <div className="sheet-actions">
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={async () => {
                      const saved = normalizePreset(editing, new Date().toISOString(), editing.id);
                      await dbPutPreset(saved);
                      await onRefresh();
                      setEditing(null);
                      notify("预设已保存");
                    }}
                  >
                    保存预设
                  </button>
                  <button
                    type="button"
                    className="btn btn--danger"
                    onClick={async () => {
                      if (!confirm(`确定删除预设「${editing.name}」吗？`)) return;
                      await dbDeletePreset(editing.id);
                      if (activeId === editing.id) {
                        await dbSaveSettings(normalizeSettings({ activePresetId: "default" }, state.settings));
                      }
                      await onRefresh();
                      setEditing(null);
                    }}
                  >
                    <Trash2 size={14} />
                    <span>删除</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
