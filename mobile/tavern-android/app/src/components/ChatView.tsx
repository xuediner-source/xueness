import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  Brain,
  Copy,
  Edit3,
  MessageSquarePlus,
  RefreshCw,
  Send,
  Sliders,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { streamChatCompletion } from "../api/magpieClient.ts";
import { buildRoleplayPayload, fillMacros, greetingsOf, storyIsChinese } from "../engine/assemble.ts";
import { newId } from "../engine/hash.ts";
import { applyMemoryResult, clampInterval, emptyMemory, planMemoryJob } from "../engine/memory.ts";
import { defaultPreset } from "../engine/presets.ts";
import {
  dbDeletePlaythrough,
  dbPutMemory,
  dbPutMessages,
  dbPutPlaythrough,
  type LibraryState,
} from "../engine/storage.ts";
import {
  MEMORY_MODES,
  REASONING_EFFORT_IDS,
  type ChatMessage,
  type MemoryKind,
  type Playthrough,
  type RoleplayReasoningEffort,
  type StoryMemory,
} from "../engine/types.ts";
import { AssistantMessageContent } from "./StatusBlockRenderer.tsx";

interface Props {
  state: LibraryState;
  activePlaythroughId: string | null;
  onSelectPlaythrough: (id: string | null) => void;
  onRefresh: () => Promise<void>;
  notify: (msg: string) => void;
}

export function ChatView({ state, activePlaythroughId, onSelectPlaythrough, onRefresh, notify }: Props) {
  const [composer, setComposer] = useState("");
  const [streamingMsg, setStreamingMsg] = useState<{ content: string; reasoning: string; status: string } | null>(null);
  const [showNewChatSheet, setShowNewChatSheet] = useState(false);
  const [showConfigDrawer, setShowConfigDrawer] = useState(false);
  const [showMemoryDrawer, setShowMemoryDrawer] = useState(false);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [memRunning, setMemRunning] = useState(false);
  const [newNoteText, setNewNoteText] = useState("");
  const [newNoteKind, setNewNoteKind] = useState<MemoryKind>("fact");

  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  const activePt = useMemo(
    () => state.playthroughs.find((p) => p.id === activePlaythroughId) || null,
    [state.playthroughs, activePlaythroughId]
  );

  const activeChar = useMemo(
    () => (activePt ? state.characters.find((c) => c.id === activePt.characterId) || null : null),
    [state.characters, activePt]
  );

  const activeMessages: ChatMessage[] = useMemo(
    () => (activePt ? state.conversations[activePt.id] || [] : []),
    [state.conversations, activePt]
  );

  const activeMemory: StoryMemory = useMemo(() => {
    if (!activePt) return emptyMemory("none");
    return state.memories[activePt.id] || emptyMemory(activePt.id);
  }, [state.memories, activePt]);

  const effectivePreset = useMemo(() => {
    if (!activePt) return defaultPreset();
    return state.presets.find((p) => p.id === activePt.presetId) || state.presets.find((p) => p.id === state.settings.activePresetId) || defaultPreset();
  }, [state.presets, activePt, state.settings.activePresetId]);

  const effectivePersona = useMemo(() => {
    if (!activePt?.personaId) return null;
    return state.personas.find((u) => u.id === activePt.personaId) || null;
  }, [state.personas, activePt]);

  const effectiveBookIds = useMemo(() => {
    if (!activePt) return [];
    return [...new Set([...activePt.worldbooks, ...state.settings.globalWorldbooks])];
  }, [activePt, state.settings.globalWorldbooks]);

  const effectiveBooks = useMemo(
    () => state.worldbooks.filter((w) => effectiveBookIds.includes(w.id)),
    [state.worldbooks, effectiveBookIds]
  );

  const effectiveModel = activePt?.modelId || state.gateway.defaultModel || state.gateway.cachedModels[0]?.id || "";

  const previewMeta = useMemo(() => {
    if (!activePt || !activeChar) return null;
    const msgs: ChatMessage[] = composer.trim()
      ? [...activeMessages, { id: "preview", role: "user", content: composer.trim(), createdAt: new Date().toISOString() }]
      : activeMessages;
    return buildRoleplayPayload({
      playthrough: activePt,
      character: activeChar,
      preset: effectivePreset,
      persona: effectivePersona,
      books: effectiveBooks,
      messages: msgs,
      memory: activeMemory,
    }).tavernMeta;
  }, [activePt, activeChar, effectivePreset, effectivePersona, effectiveBooks, activeMessages, activeMemory, composer]);

  const openingText = useMemo(() => {
    if (!activePt || !activeChar) return "";
    const list = greetingsOf(activeChar);
    const raw = list[Math.max(0, Math.min(list.length - 1, activePt.greeting))] || "";
    const user = effectivePersona?.name || "User";
    return fillMacros(
      raw,
      {
        char: activeChar.name,
        user,
        persona: effectivePersona?.description || "",
        description: activeChar.description,
        personality: activeChar.personality,
        scenario: activeChar.scenario,
      },
      `${activePt.id}:0`
    ).trim();
  }, [activePt, activeChar, effectivePersona]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeMessages.length, streamingMsg?.content.length]);

  const createPlaythrough = async (characterId: string) => {
    const char = state.characters.find((c) => c.id === characterId);
    if (!char) return;
    const now = new Date().toISOString();
    const count = state.playthroughs.filter((p) => p.characterId === char.id).length;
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
      ...(effectiveModel ? { modelId: effectiveModel } : {}),
    };
    await dbPutPlaythrough(pt);
    await dbPutMessages(pt.id, []);
    await dbPutMemory(emptyMemory(pt.id));
    await onRefresh();
    setShowNewChatSheet(false);
    onSelectPlaythrough(pt.id);
  };

  const runMemoryUpdate = async (
    pt: Playthrough,
    char: typeof activeChar,
    messagesSnapshot: ChatMessage[],
    memorySnapshot: StoryMemory,
    force = false
  ) => {
    if (!char || !effectiveModel) return;
    const greetings = greetingsOf(char);
    const opening = greetings[Math.max(0, Math.min(greetings.length - 1, pt.greeting))] || "";
    const chinese = storyIsChinese(char, opening);
    const personaName = state.personas.find((u) => u.id === pt.personaId)?.name || "User";
    const { job, prunedMemory } = planMemoryJob(memorySnapshot, {
      character: char.name,
      user: personaName,
      chinese,
      opening,
      messages: messagesSnapshot.map((m) => ({ role: m.role, content: m.content })),
      force,
    });
    if (prunedMemory) {
      await dbPutMemory(prunedMemory);
    }
    if (!job) {
      if (force) notify("当前没有待整理的新增轮次");
      await onRefresh();
      return;
    }

    setMemRunning(true);
    try {
      const baseMem = prunedMemory || memorySnapshot;
      const out = await streamChatCompletion(state.gateway, {
        model: effectiveModel,
        messages: job.prompt,
        temperature: 0.2,
        maxOutputTokens: job.maxOutputTokens,
        reasoningEffort: "none",
      });
      const updated = applyMemoryResult(baseMem, job, out.content);
      await dbPutMemory(updated);
      await onRefresh();
      if (force) notify(`故事记忆已整理至第 ${updated.coveredTurns} 轮`);
    } catch (err) {
      const updated = applyMemoryResult(prunedMemory || memorySnapshot, job, null);
      await dbPutMemory(updated);
      await onRefresh();
      if (force) notify(`记忆整理失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setMemRunning(false);
    }
  };

  const sendWithMessages = async (pt: Playthrough, char: NonNullable<typeof activeChar>, nextMessages: ChatMessage[]) => {
    if (!effectiveModel) {
      notify("请先前往「设置」连接电脑 Magpie 网关并选择默认模型");
      return;
    }

    const updatedPt: Playthrough = { ...pt, lastUsedAt: new Date().toISOString() };
    await dbPutPlaythrough(updatedPt);
    await dbPutMessages(pt.id, nextMessages);
    await onRefresh();

    const payload = buildRoleplayPayload({
      playthrough: updatedPt,
      character: char,
      preset: effectivePreset,
      persona: effectivePersona,
      books: effectiveBooks,
      messages: nextMessages,
      memory: activeMemory,
    });

    const controller = new AbortController();
    abortRef.current = controller;
    const started = Date.now();
    setStreamingMsg({ content: "", reasoning: "", status: "准备发送请求..." });

    try {
      const out = await streamChatCompletion(
        state.gateway,
        {
          model: effectiveModel,
          messages: payload.messages,
          ...payload.options,
        },
        {
          onStatus: (s) => setStreamingMsg((prev) => (prev ? { ...prev, status: s } : { content: "", reasoning: "", status: s })),
          onTokenDelta: (content, reasoning) =>
            setStreamingMsg((prev) => ({ content, reasoning, status: prev?.status || "" })),
        },
        controller.signal
      );

      const assistantMsg: ChatMessage = {
        id: newId("msg"),
        role: "assistant",
        content: out.content,
        reasoning: out.reasoning,
        createdAt: new Date().toISOString(),
        elapsedMs: Date.now() - started,
        usage: out.usage,
        tavernMeta: payload.tavernMeta,
      };
      const completedMessages = [...nextMessages, assistantMsg];
      await dbPutMessages(pt.id, completedMessages);
      setStreamingMsg(null);
      await onRefresh();

      // Trigger automatic Story Memory if interval reached
      void runMemoryUpdate(updatedPt, char, completedMessages, activeMemory, false);
    } catch (err) {
      setStreamingMsg(null);
      if (err instanceof Error && err.name === "AbortError") {
        notify("已停止本次生成");
      } else {
        notify(err instanceof Error ? err.message : String(err));
      }
    } finally {
      abortRef.current = null;
    }
  };

  const handleSend = async (customText?: string) => {
    if (!activePt || !activeChar || streamingMsg) return;
    const content = (customText ?? composer).trim();
    if (!content) return;
    if (!customText) setComposer("");
    const userMsg: ChatMessage = {
      id: newId("msg"),
      role: "user",
      content,
      createdAt: new Date().toISOString(),
    };
    await sendWithMessages(activePt, activeChar, [...activeMessages, userMsg]);
  };

  const handleRegenerateLast = async () => {
    if (!activePt || !activeChar || streamingMsg || activeMessages.length === 0) return;
    const last = activeMessages[activeMessages.length - 1]!;
    const base = last.role === "assistant" ? activeMessages.slice(0, -1) : activeMessages;
    if (!base.length) return;
    await sendWithMessages(activePt, activeChar, base);
  };

  const handleDeleteMsg = async (id: string) => {
    if (!activePt || streamingMsg) return;
    const next = activeMessages.filter((m) => m.id !== id);
    await dbPutMessages(activePt.id, next);
    await onRefresh();
  };

  const handleSaveEditMsg = async (id: string) => {
    if (!activePt) return;
    const next = activeMessages.map((m) => (m.id === id ? { ...m, content: editingText } : m));
    await dbPutMessages(activePt.id, next);
    setEditingMsgId(null);
    await onRefresh();
  };

  const updatePt = async (patch: Partial<Playthrough>) => {
    if (!activePt) return;
    await dbPutPlaythrough({ ...activePt, ...patch });
    await onRefresh();
  };

  const togglePtWorldbook = async (wbId: string) => {
    if (!activePt) return;
    const exists = activePt.worldbooks.includes(wbId);
    const next = exists ? activePt.worldbooks.filter((x) => x !== wbId) : [...activePt.worldbooks, wbId];
    await updatePt({ worldbooks: next });
  };

  const handleAddMemoryNote = async () => {
    if (!activePt || !newNoteText.trim()) return;
    const turnCount = activeMessages.filter((m) => m.role === "user").length;
    const next: StoryMemory = {
      ...activeMemory,
      id: activePt.id,
      entries: [
        ...activeMemory.entries,
        { id: newId("mem"), kind: newNoteKind, text: newNoteText.trim().slice(0, 240), turn: turnCount, source: "user" },
      ],
    };
    await dbPutMemory(next);
    setNewNoteText("");
    await onRefresh();
  };

  // --- List view when no active chat ---
  if (!activePt || !activeChar) {
    return (
      <div className="page-container">
        <div className="page-header">
          <div>
            <h2>角色扮演对话</h2>
            <p className="muted-hint">存档全存于手机本地，模型经由电脑 Magpie 网关调用</p>
          </div>
          <button
            type="button"
            className="btn btn--primary"
            disabled={state.characters.length === 0}
            onClick={() => setShowNewChatSheet(true)}
          >
            <MessageSquarePlus size={16} />
            <span>新开对话</span>
          </button>
        </div>

        {state.characters.length === 0 ? (
          <div className="empty-card">
            <p>手机本地还没有角色卡。</p>
            <p className="muted-hint">可前往「角色」页导入 .png/.json 角色卡，或去「设置」一键从电脑导入全部角色卡、世界书与预设。</p>
          </div>
        ) : state.playthroughs.length === 0 ? (
          <div className="empty-card">
            <p>还没有对话记录。</p>
            <button type="button" className="btn btn--primary" onClick={() => setShowNewChatSheet(true)}>
              选择一个角色开始演绎
            </button>
          </div>
        ) : (
          <div className="card-list">
            {state.playthroughs.map((pt) => {
              const char = state.characters.find((c) => c.id === pt.characterId);
              const msgCount = (state.conversations[pt.id] || []).length;
              return (
                <div key={pt.id} className="list-card">
                  <button
                    type="button"
                    className="list-card__main"
                    onClick={() => onSelectPlaythrough(pt.id)}
                  >
                    {char?.avatar ? (
                      <img src={char.avatar} alt="" className="avatar avatar--md" />
                    ) : (
                      <div className="avatar avatar--md avatar--placeholder">{(char?.name || "?").slice(0, 1)}</div>
                    )}
                    <div className="list-card__text">
                      <strong>{pt.title}</strong>
                      <small>
                        {char?.name || "已删角色"} · {msgCount} 条消息 · {pt.modelId || state.gateway.defaultModel || "未选模型"}
                      </small>
                    </div>
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--danger"
                    title="删除对话"
                    onClick={async () => {
                      if (!confirm(`确定删除存档「${pt.title}」吗？`)) return;
                      await dbDeletePlaythrough(pt.id);
                      await onRefresh();
                    }}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {showNewChatSheet && (
          <div className="modal-backdrop" onClick={() => setShowNewChatSheet(false)}>
            <div className="sheet" onClick={(e) => e.stopPropagation()}>
              <div className="sheet__head">
                <h3>选择角色卡新开对话</h3>
                <button type="button" className="icon-btn" onClick={() => setShowNewChatSheet(false)}>
                  <X size={18} />
                </button>
              </div>
              <div className="sheet__body">
                {state.characters.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="list-card__main list-card--sheet"
                    onClick={() => void createPlaythrough(c.id)}
                  >
                    {c.avatar ? (
                      <img src={c.avatar} alt="" className="avatar avatar--sm" />
                    ) : (
                      <div className="avatar avatar--sm avatar--placeholder">{c.name.slice(0, 1)}</div>
                    )}
                    <div className="list-card__text">
                      <strong>{c.name}</strong>
                      <small>{c.tags.slice(0, 3).join(" · ") || "点击创建新存档"}</small>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // --- Active Chat View ---
  const lastAssistantIdx = (() => {
    for (let i = activeMessages.length - 1; i >= 0; i -= 1) {
      if (activeMessages[i]!.role === "assistant") return i;
    }
    return -1;
  })();

  return (
    <div className="chat-shell">
      <header className="chat-topbar">
        <button type="button" className="icon-btn" onClick={() => onSelectPlaythrough(null)}>
          <ArrowLeft size={20} />
        </button>
        {activeChar.avatar ? (
          <img src={activeChar.avatar} alt="" className="avatar avatar--sm" />
        ) : (
          <div className="avatar avatar--sm avatar--placeholder">{activeChar.name.slice(0, 1)}</div>
        )}
        <div className="chat-topbar__title">
          <strong>{activePt.title}</strong>
          <small>
            {effectiveModel || "未选模型"} · 世界书 {effectiveBooks.length} 本
            {previewMeta ? ` (${previewMeta.activatedCount}条/depth${previewMeta.atDepthCount})` : ""}
          </small>
        </div>
        <button
          type="button"
          className={`icon-btn ${memRunning ? "spin-pulse" : ""}`}
          title="故事记忆"
          onClick={() => setShowMemoryDrawer(true)}
        >
          <Brain size={18} />
        </button>
        <button type="button" className="icon-btn" title="本局设置" onClick={() => setShowConfigDrawer(true)}>
          <Sliders size={18} />
        </button>
      </header>

      <div className="chat-scroll">
        {effectivePreset.greetingInHistory && openingText && (
          <div className="msg msg--assistant">
            <div className="msg__meta">{activeChar.name} · 开场白</div>
            <AssistantMessageContent content={openingText} />
          </div>
        )}

        {activeMessages.map((msg, idx) => (
          <div key={msg.id} className={`msg msg--${msg.role}`}>
            <div className="msg__meta">
              <span>{msg.role === "user" ? previewMeta?.inferredUserName || "你" : activeChar.name}</span>
              <span className="msg__actions">
                {msg.tavernMeta && (
                  <small className="meta-pill">
                    {msg.tavernMeta.activatedCount}条 / 丢{msg.tavernMeta.droppedEntries}
                  </small>
                )}
                {msg.elapsedMs != null && <small>{(msg.elapsedMs / 1000).toFixed(1)}s</small>}
                <button
                  type="button"
                  className="mini-icon-btn"
                  title="复制"
                  onClick={() => {
                    void navigator.clipboard?.writeText(msg.content);
                    notify("已复制");
                  }}
                >
                  <Copy size={12} />
                </button>
                <button
                  type="button"
                  className="mini-icon-btn"
                  title="编辑"
                  onClick={() => {
                    setEditingMsgId(msg.id);
                    setEditingText(msg.content);
                  }}
                >
                  <Edit3 size={12} />
                </button>
                {msg.role === "assistant" && idx === activeMessages.length - 1 && !streamingMsg && (
                  <button type="button" className="mini-icon-btn" title="重新生成" onClick={() => void handleRegenerateLast()}>
                    <RefreshCw size={12} />
                  </button>
                )}
                <button type="button" className="mini-icon-btn" title="删除" onClick={() => void handleDeleteMsg(msg.id)}>
                  <Trash2 size={12} />
                </button>
              </span>
            </div>

            {editingMsgId === msg.id ? (
              <div className="edit-box">
                <textarea rows={6} value={editingText} onChange={(e) => setEditingText(e.target.value)} />
                <div className="edit-box__actions">
                  <button type="button" className="btn btn--sm btn--primary" onClick={() => void handleSaveEditMsg(msg.id)}>
                    保存
                  </button>
                  <button type="button" className="btn btn--sm" onClick={() => setEditingMsgId(null)}>
                    取消
                  </button>
                </div>
              </div>
            ) : msg.role === "user" ? (
              <div className="user-bubble-text">{msg.content}</div>
            ) : (
              <AssistantMessageContent
                content={msg.content}
                reasoning={msg.reasoning}
                isLastAssistant={idx === lastAssistantIdx}
                onSendOption={(opt) => void handleSend(opt)}
                onFillOption={(opt) => setComposer(opt)}
              />
            )}
          </div>
        ))}

        {streamingMsg && (
          <div className="msg msg--assistant msg--streaming">
            <div className="msg__meta">
              <span>{activeChar.name}</span>
              <small>{streamingMsg.status}</small>
            </div>
            <AssistantMessageContent
              content={streamingMsg.content}
              reasoning={streamingMsg.reasoning}
              isStreaming
            />
          </div>
        )}
        <div ref={endRef} />
      </div>

      <footer className="chat-composer">
        <textarea
          rows={2}
          value={composer}
          placeholder={effectiveModel ? "输入行动、对话或开局设定..." : "请先到「设置」选择 Magpie 模型"}
          onChange={(e) => setComposer(e.target.value)}
        />
        {streamingMsg ? (
          <button type="button" className="send-btn send-btn--stop" onClick={() => abortRef.current?.abort()}>
            <Square size={16} />
          </button>
        ) : (
          <button type="button" className="send-btn" disabled={!composer.trim()} onClick={() => void handleSend()}>
            <Send size={18} />
          </button>
        )}
      </footer>

      {showConfigDrawer && (
        <div className="modal-backdrop" onClick={() => setShowConfigDrawer(false)}>
          <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
            <div className="sheet__head">
              <h3>本局对话配置（存档：{activePt.title}）</h3>
              <button type="button" className="icon-btn" onClick={() => setShowConfigDrawer(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="sheet__body form-stack">
              <label className="field">
                <span>模型（来自电脑 Magpie）</span>
                <select
                  value={activePt.modelId || ""}
                  onChange={(e) => void updatePt({ modelId: e.target.value || undefined })}
                >
                  <option value="">跟随全局默认（{state.gateway.defaultModel || "未设"}）</option>
                  {state.gateway.cachedModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>思考深度（reasoning_effort）</span>
                <select
                  value={activePt.reasoningEffort ?? ""}
                  onChange={(e) => {
                    const v = e.target.value;
                    void updatePt({ reasoningEffort: v ? (v as RoleplayReasoningEffort) : undefined });
                  }}
                >
                  <option value="">跟随当前预设（{effectivePreset.sampling?.reasoningEffort || "默认"}）</option>
                  {REASONING_EFFORT_IDS.map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>本局预设</span>
                <select value={activePt.presetId} onChange={(e) => void updatePt({ presetId: e.target.value })}>
                  {state.presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>玩家人设</span>
                <select
                  value={activePt.personaId || ""}
                  onChange={(e) => void updatePt({ personaId: e.target.value || null })}
                >
                  <option value="">自动从首轮建卡识别 / 无人设</option>
                  {state.personas.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="field">
                <span>额外挂载世界书（全局已开会自动生效）</span>
                <div className="chip-grid">
                  {state.worldbooks.map((wb) => {
                    const isGlobal = state.settings.globalWorldbooks.includes(wb.id);
                    const isOn = isGlobal || activePt.worldbooks.includes(wb.id);
                    return (
                      <button
                        key={wb.id}
                        type="button"
                        disabled={isGlobal}
                        className={`chip ${isOn ? "chip--on" : ""}`}
                        onClick={() => void togglePtWorldbook(wb.id)}
                      >
                        <BookOpen size={12} />
                        <span>
                          {wb.name}
                          {isGlobal ? "（全局开）" : ""}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {previewMeta && (
                <div className="info-box">
                  <div>识别玩家名：{previewMeta.inferredUserName}</div>
                  <div>窗口模式：{previewMeta.historyMode}（约 {previewMeta.promptChars} 字符）</div>
                  <div>世界书命中：{previewMeta.activatedCount} 条（at_depth: {previewMeta.atDepthCount}，丢弃: {previewMeta.droppedEntries}）</div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showMemoryDrawer && (
        <div className="modal-backdrop" onClick={() => setShowMemoryDrawer(false)}>
          <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
            <div className="sheet__head">
              <h3>故事记忆（已覆盖 {activeMemory.coveredTurns} 轮）</h3>
              <button type="button" className="icon-btn" onClick={() => setShowMemoryDrawer(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="sheet__body form-stack">
              <div className="row-2">
                <label className="field">
                  <span>模式</span>
                  <select
                    value={activeMemory.mode}
                    onChange={async (e) => {
                      await dbPutMemory({ ...activeMemory, id: activePt.id, mode: e.target.value as StoryMemory["mode"] });
                      await onRefresh();
                    }}
                  >
                    {MEMORY_MODES.map((m) => (
                      <option key={m} value={m}>
                        {m === "auto" ? "自动整理" : m === "manual" ? "仅手动" : "关闭"}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>触发间隔（轮）</span>
                  <input
                    type="number"
                    min={2}
                    max={20}
                    value={activeMemory.interval}
                    onChange={async (e) => {
                      await dbPutMemory({ ...activeMemory, id: activePt.id, interval: clampInterval(e.target.value) });
                      await onRefresh();
                    }}
                  />
                </label>
              </div>

              <button
                type="button"
                className="btn btn--primary"
                disabled={memRunning}
                onClick={() => void runMemoryUpdate(activePt, activeChar, activeMessages, activeMemory, true)}
              >
                <RefreshCw size={15} />
                <span>{memRunning ? "正在整理..." : "立即用 Magpie 模型整理记忆"}</span>
              </button>

              {activeMemory.lastError && <div className="error-box">上次整理失败：{activeMemory.lastError}</div>}

              <div className="mem-add-row">
                <select value={newNoteKind} onChange={(e) => setNewNoteKind(e.target.value as MemoryKind)}>
                  <option value="fact">事实</option>
                  <option value="event">事件</option>
                  <option value="relation">关系</option>
                  <option value="promise">约定</option>
                  <option value="item">物品</option>
                </select>
                <input
                  type="text"
                  value={newNoteText}
                  placeholder="手动添加一条硬记忆..."
                  onChange={(e) => setNewNoteText(e.target.value)}
                />
                <button type="button" className="btn btn--sm" onClick={() => void handleAddMemoryNote()}>
                  添加
                </button>
              </div>

              <div className="mem-list">
                {activeMemory.entries.length === 0 ? (
                  <p className="muted-hint">暂无记忆条目（对话满 {activeMemory.interval} 轮后自动总结）</p>
                ) : (
                  activeMemory.entries.map((entry) => (
                    <div key={entry.id} className="mem-item">
                      <span className="mem-badge">
                        第{entry.turn}轮·{entry.kind}
                      </span>
                      <span className="mem-text">{entry.text}</span>
                      <button
                        type="button"
                        className="mini-icon-btn"
                        onClick={async () => {
                          await dbPutMemory({
                            ...activeMemory,
                            id: activePt.id,
                            entries: activeMemory.entries.filter((x) => x.id !== entry.id),
                          });
                          await onRefresh();
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
