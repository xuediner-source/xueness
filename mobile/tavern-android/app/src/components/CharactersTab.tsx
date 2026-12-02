import React, { useRef, useState } from "react";
import { FileUp, MessageSquare, Plus, Search, Star, Trash2, X } from "lucide-react";
import { editedCharacter, extractCardFromPng, parseCharacter } from "../engine/cards.ts";
import { newId } from "../engine/hash.ts";
import { dbDeleteCharacter, dbPutCharacter, dbPutMemory, dbPutMessages, dbPutPlaythrough, type LibraryState } from "../engine/storage.ts";
import { emptyMemory } from "../engine/memory.ts";
import type { Character, Playthrough } from "../engine/types.ts";

interface Props {
  state: LibraryState;
  onRefresh: () => Promise<void>;
  onStartChat: (playthroughId: string) => void;
  notify: (msg: string) => void;
}

export function CharactersTab({ state, onRefresh, onStartChat, notify }: Props) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Character | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const filtered = state.characters.filter((c) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return `${c.name}\n${c.tags.join(" ")}\n${c.description}`.toLowerCase().includes(q);
  });

  const handleFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const now = new Date().toISOString();
      let char: Character;
      if (/\.png$/i.test(file.name)) {
        const buf = await file.arrayBuffer();
        const { cardJson, avatarDataUrl } = await extractCardFromPng(buf);
        char = parseCharacter(cardJson, file.name, now);
        if (avatarDataUrl) char.avatar = avatarDataUrl;
      } else {
        const txt = await file.text();
        char = parseCharacter(txt, file.name, now);
      }
      await dbPutCharacter(char);
      await onRefresh();
      notify(`已导入角色卡「${char.name}」`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStart = async (char: Character) => {
    const now = new Date().toISOString();
    const count = state.playthroughs.filter((p) => p.characterId === char.id).length;
    const model = state.gateway.defaultModel || state.gateway.cachedModels[0]?.id;
    const pt: Playthrough = {
      id: newId("pt"),
      title: `${char.name} #${count + 1}`,
      characterId: char.id,
      greeting: 0,
      presetId: state.settings.activePresetId || "default",
      personaId: state.settings.activePersonaId || null,
      worldbooks: [],
      createdAt: now,
      lastUsedAt: now,
      ...(model ? { modelId: model } : {}),
    };
    await dbPutPlaythrough(pt);
    await dbPutMessages(pt.id, []);
    await dbPutMemory(emptyMemory(pt.id));
    await onRefresh();
    onStartChat(pt.id);
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h2>角色卡（{state.characters.length}）</h2>
          <p className="muted-hint">支持导入 SillyTavern .png / .json 角色卡</p>
        </div>
        <div className="header-actions">
          <input ref={fileRef} type="file" accept=".png,.json,application/json,image/png" hidden onChange={(e) => void handleFiles(e)} />
          <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
            <FileUp size={15} />
            <span>导入</span>
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() =>
              setEditing(
                editedCharacter(
                  {
                    name: "新角色",
                    description: "",
                    personality: "",
                    scenario: "",
                    firstMessage: "",
                  },
                  new Date().toISOString()
                )
              )
            }
          >
            <Plus size={15} />
            <span>新建</span>
          </button>
        </div>
      </div>

      <label className="search-box">
        <Search size={15} />
        <input type="search" value={query} placeholder="搜索角色名、标签或简介..." onChange={(e) => setQuery(e.target.value)} />
      </label>

      {filtered.length === 0 ? (
        <div className="empty-card">
          <p>暂无角色卡</p>
          <p className="muted-hint">点击右上角「导入」选择手机里的 PNG/JSON 角色卡，或去「设置」从电脑一键导入。</p>
        </div>
      ) : (
        <div className="card-list">
          {filtered.map((char) => (
            <div key={char.id} className="list-card">
              <button type="button" className="list-card__main" onClick={() => setEditing({ ...char })}>
                {char.avatar ? (
                  <img src={char.avatar} alt="" className="avatar avatar--md" />
                ) : (
                  <div className="avatar avatar--md avatar--placeholder">{char.name.slice(0, 1)}</div>
                )}
                <div className="list-card__text">
                  <strong>
                    {char.favorite && <Star size={12} fill="currentColor" style={{ marginRight: 4 }} />}
                    {char.name}
                  </strong>
                  <small>
                    内嵌世界书 {char.book.length} 条 · {char.tags.slice(0, 3).join(" / ") || char.spec}
                  </small>
                </div>
              </button>
              <button type="button" className="btn btn--sm btn--primary" onClick={() => void handleStart(char)}>
                <MessageSquare size={14} />
                <span>对话</span>
              </button>
            </div>
          ))}
        </div>
      )}

      {editing && (
        <div className="modal-backdrop" onClick={() => setEditing(null)}>
          <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
            <div className="sheet__head">
              <h3>编辑角色卡：{editing.name}</h3>
              <button type="button" className="icon-btn" onClick={() => setEditing(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="sheet__body form-stack">
              <label className="field">
                <span>角色名称</span>
                <input type="text" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
              </label>
              <label className="field">
                <span>角色描述 (Description)</span>
                <textarea rows={4} value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
              </label>
              <label className="field">
                <span>性格设定 (Personality)</span>
                <textarea rows={3} value={editing.personality} onChange={(e) => setEditing({ ...editing, personality: e.target.value })} />
              </label>
              <label className="field">
                <span>场景背景 (Scenario)</span>
                <textarea rows={3} value={editing.scenario} onChange={(e) => setEditing({ ...editing, scenario: e.target.value })} />
              </label>
              <label className="field">
                <span>开场白 (First Message)</span>
                <textarea rows={4} value={editing.firstMessage} onChange={(e) => setEditing({ ...editing, firstMessage: e.target.value })} />
              </label>
              <label className="field">
                <span>卡内系统提示词 (System Prompt)</span>
                <textarea rows={3} value={editing.systemPrompt} onChange={(e) => setEditing({ ...editing, systemPrompt: e.target.value })} />
              </label>
              <label className="field">
                <span>卡内后置指令 (Post-History Instructions)</span>
                <textarea
                  rows={3}
                  value={editing.postHistoryInstructions}
                  onChange={(e) => setEditing({ ...editing, postHistoryInstructions: e.target.value })}
                />
              </label>
              <div className="sheet-actions">
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={async () => {
                    const saved = editedCharacter(editing, new Date().toISOString(), state.characters.find((x) => x.id === editing.id));
                    await dbPutCharacter(saved);
                    await onRefresh();
                    setEditing(null);
                    notify("角色已保存");
                  }}
                >
                  保存角色
                </button>
                {state.characters.some((x) => x.id === editing.id) && (
                  <button
                    type="button"
                    className="btn btn--danger"
                    onClick={async () => {
                      if (!confirm(`确定删除角色「${editing.name}」吗？`)) return;
                      await dbDeleteCharacter(editing.id);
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
