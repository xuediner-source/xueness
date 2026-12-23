/**
 * The Members tab: search bar, add-worker/shard drawer, pinned Coordinator card,
 * state-grouped member sections (active, waiting, done, killed), quantum glyph
 * avatars, live activity/lastPostText snippets, and inline recovery + journal.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { t as tr, tf } from "../../i18n";
import { ModelField } from "../providers/ModelField";
import { modelChoiceLabel, modelOption, type ModelOption } from "../providers/modelOptions";
import { ConfirmActionDialog } from "../shared";
import {
  addSwarmMember, killMember, listSwarmModels, MEMBER_STATE_LABELS, readMemberJournal,
  reassignMember, ROLE_LABELS, switchMemberModel,
  type JournalMessage, type MemberState, type SwarmMember,
} from "./swarmApi";
import { memberAccentVar, memberGlyph } from "./swarmGlyphs";

type Props = {
  sessionId: string;
  swarmId: string;
  members: SwarmMember[];
  running: string[];
  active: boolean;
  onChanged: () => void;
  focusMember?: { name: string; n: number } | null;
  onJumpToPost?: (seq: number) => void;
  onFilterBoard?: (name: string) => void;
};

const STATE_GROUPS: { state: MemberState; label: string }[] = [
  { state: "active", label: "运行中" },
  { state: "waiting", label: "待命中" },
  { state: "done", label: "已完成" },
  { state: "killed", label: "已停止" },
];

type ModelChoice = "inherit" | { provider_id: string; model?: string };
const choiceOf = (option: ModelOption | null): ModelChoice => option ? { provider_id: option.providerId, ...(option.model ? { model: option.model } : {}) } : "inherit";

function Journal({ messages }: { messages: JournalMessage[] }): React.JSX.Element {
  if (!messages.length) return <p className="xn-swarm-muted">{tr("还没有记录。")}</p>;
  return (
    <ol className="xn-swarm-journal">
      {messages.map((message, index) => (
        <li key={index} data-role={message.role}>
          <span className="xn-swarm-journal__role">
            {message.role === "assistant" ? tr("成员") : message.role === "user" ? tr("投递") : message.role === "tool" ? tr("工具结果") : tr("系统")}
          </span>
          {message.tools.length > 0 && <span className="xn-swarm-journal__tools">{message.tools.join("、")}</span>}
          {typeof message.content === "string" && message.content.trim() && <pre>{message.content}</pre>}
        </li>
      ))}
    </ol>
  );
}

function AddWorkerBar({ sessionId, swarmId, members, models, onModels, onChanged }: {
  sessionId: string; swarmId: string; members: SwarmMember[]; models: ModelOption[]; onModels: (models: ModelOption[]) => void; onChanged: () => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [role, setRole] = useState<"worker" | "verifier">("worker");
  const [task, setTask] = useState("");
  const [count, setCount] = useState(1);
  const [fork, setFork] = useState("");
  const [chosen, setChosen] = useState<ModelOption | null>(null);
  const [ownsText, setOwnsText] = useState("");
  const [cmdsText, setCmdsText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    setBusy(true); setError("");
    try {
      const owns = ownsText.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
      const commands = cmdsText.split(/[;\n]/).map((s) => s.trim()).filter(Boolean);
      await addSwarmMember(sessionId, swarmId, {
        name: name.trim(),
        role,
        task: task.trim(),
        ...(role === "worker" && count > 1 ? { count } : {}),
        ...(owns.length ? { owns } : {}),
        ...(commands.length ? { commands } : {}),
        ...(fork ? { fork } : {}),
        model: choiceOf(chosen),
      });
      setName(""); setTask(""); setCount(1); setOwnsText(""); setCmdsText(""); setFork(""); setOpen(false);
      onChanged();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };

  if (!open) {
    return (
      <button type="button" className="xn-swarm-btn xn-swarm-btn--primary" onClick={() => setOpen(true)}>
        {tr("＋ 新增工作者 / 分片组")}
      </button>
    );
  }

  return (
    <div className="xn-swarm-subform" aria-label={tr("新增蜂群成员")}>
      {error && <p className="xn-swarm-error" role="alert">{error}</p>}
      <div className="xn-swarm-composer__row">
        <input type="text" aria-label={tr("新成员名称")} value={name} placeholder={tr("名称（如 helper 或 shard）")} onChange={(e) => setName(e.currentTarget.value)} />
        <select aria-label={tr("成员角色")} value={role} onChange={(e) => setRole(e.currentTarget.value === "verifier" ? "verifier" : "worker")}>
          <option value="worker">{tr("工作者")}</option>
          <option value="verifier">{tr("验证者")}</option>
        </select>
        <select aria-label={tr("温上下文分叉来源")} value={fork} onChange={(e) => setFork(e.currentTarget.value)}>
          <option value="">{tr("全新对话（不分叉）")}</option>
          <option value="coordinator">{tr("分叉自协调者 (@coordinator)")}</option>
          {members.map((m) => <option key={m.name} value={m.name}>{tf("分叉自 @{0}", [m.name])}</option>)}
        </select>
      </div>
      <input type="text" aria-label={tr("新成员任务说明")} value={task} placeholder={tr("任务简报：说明负责内容与完成标准")} onChange={(e) => setTask(e.currentTarget.value)} />
      <div className="xn-swarm-composer__row">
        <ModelField aria-label={tr("新成员模型")} value={chosen?.providerId ?? ""} model={chosen?.model} options={models} onOptions={onModels} onChange={setChosen}
          inheritLabel={tr("与对话相同")} />
        {role === "worker" && (
          <input type="text" aria-label={tr("分片数量")} value={String(count)} placeholder={tr("分片数 1-6")}
            onChange={(e) => setCount(Math.max(1, Math.min(6, Number(e.currentTarget.value) || 1)))} style={{ maxWidth: 96 }} />
        )}
      </div>
      <input type="text" aria-label={tr("可写路径列表")} value={ownsText} placeholder={tr("可选可写相对路径（逗号分隔，如 src/ui, src/lib）")} onChange={(e) => setOwnsText(e.currentTarget.value)} />
      <input type="text" aria-label={tr("可运行命令列表")} value={cmdsText} placeholder={tr("可选允许运行的命令（分号分隔，如 npm test; npm run build）")} onChange={(e) => setCmdsText(e.currentTarget.value)} />
      <div className="xn-swarm-subform__actions">
        <button type="button" className="xn-swarm-btn xn-swarm-btn--primary" disabled={busy || !name.trim() || !task.trim()} onClick={() => void submit()}>{tr("加入看板并唤醒")}</button>
        <button type="button" className="xn-swarm-btn" disabled={busy} onClick={() => setOpen(false)}>{tr("取消")}</button>
      </div>
    </div>
  );
}

function MemberCard({ member, working, peers, models, onModels, sessionId, swarmId, active, highlighted, onChanged, onJumpToPost, onFilterBoard }: {
  member: SwarmMember; working: boolean; peers: SwarmMember[]; models: ModelOption[]; onModels: (models: ModelOption[]) => void; highlighted?: boolean;
} & Omit<Props, "members" | "running" | "focusMember">): React.JSX.Element {
  const [journal, setJournal] = useState<JournalMessage[] | null>(null);
  const [mode, setMode] = useState<"none" | "model" | "reassign">("none");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const reassignTargets = peers.filter((p) => p.name !== member.name && p.role !== "coordinator" && p.state !== "killed");
  const [target, setTarget] = useState(reassignTargets[0]?.name ?? "");
  const [taskNote, setTaskNote] = useState("");
  const [forkCtx, setForkCtx] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmKill, setConfirmKill] = useState(false);
  const [error, setError] = useState("");

  const state: MemberState = working ? "active" : member.state;
  const extraChans = (member.channels ?? []).filter((c) => c !== "*" && c !== "main");
  const modelLabel = member.model ? modelChoiceLabel(models, member.model.providerId, member.model.model) : tr("与对话相同");
  const meta = `${tf("{0} 轮 · {1} 步", [member.turns, member.steps])}${member.posts !== undefined ? tf(" · {0} 贴", [member.posts]) : ""}${member.unread ? tf(" · {0} 未读", [member.unread]) : ""}`;
  const snippet = member.activity || member.lastPostText;

  const runAction = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await fn(); setMode("none"); onChanged(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };

  const toggleJournal = async () => {
    if (journal) { setJournal(null); return; }
    setBusy(true); setError("");
    try { setJournal((await readMemberJournal(sessionId, swarmId, member.name)).messages); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };

  return (
    <li id={`swarm-member-${member.name}`} className="xn-swarm-member" data-role={member.role} data-state={state} data-highlighted={highlighted ? "true" : undefined}>
      <div className="xn-swarm-member__head">
        <span className="xn-swarm-glyph" style={{ "--glyph-color": memberAccentVar(member.name, member.role) } as React.CSSProperties}>
          {memberGlyph(member.name, member.role)}
        </span>
        <span className="xn-swarm-dot" data-state={state} aria-hidden="true" />
        <strong>@{member.name}</strong>
        <span className="xn-swarm-chip" data-tone={member.role}>{tr(ROLE_LABELS[member.role])}</span>
        <span className="xn-swarm-chip" data-tone={state}>{tr(MEMBER_STATE_LABELS[state])}</span>
        {member.addedBy && <span className="xn-swarm-chip">{tf("由 @{0} 添加", [member.addedBy])}</span>}
        {member.failureKind && <span className="xn-swarm-chip" data-tone="failed">{member.failureKind === "quota" ? tr("限额/限流") : tr("错误")}</span>}
        <div className="xn-swarm-member__rightmeta">
          <span className="xn-swarm-member__model">{modelLabel}</span>
          {member.lastPostSeq ? (
            <button type="button" className="xn-swarm-cite" onClick={() => onJumpToPost?.(member.lastPostSeq!)}>#{member.lastPostSeq}</button>
          ) : null}
          <span className="xn-swarm-member__meta">{meta}</span>
        </div>
      </div>

      {snippet && (
        <p className="xn-swarm-member__activity">
          {member.activity ? tf("动态：{0}", [member.activity]) : snippet}
        </p>
      )}
      <p className="xn-swarm-member__task">{detailsOpen || member.task.length <= 160 ? member.task : `${member.task.slice(0, 160)}…`}</p>

      {detailsOpen && (
        <div className="xn-swarm-member__details">
          <dl className="xn-swarm-member__facts">
            {(extraChans.length > 0 || member.wakeMode === "any") && (
              <>
                <dt>{tr("频道/唤醒")}</dt>
                <dd>{extraChans.map((c) => <code key={c}>#{c}</code>)}{member.wakeMode === "any" && <span className="xn-swarm-chip">{tr("任意发言唤醒")}</span>}</dd>
              </>
            )}
            <dt>{tr("可写")}</dt><dd>{member.owns.length ? member.owns.map((path) => <code key={path}>{path}</code>) : tr("无（只读）")}</dd>
            <dt>{tr("可运行")}</dt><dd>{member.commands.length ? member.commands.map((command) => <code key={command}>{command}</code>) : tr("无")}</dd>
          </dl>
          {member.summary && <p className="xn-swarm-member__summary">{member.summary}</p>}
        </div>
      )}

      {member.error && <p className="xn-swarm-error">{member.error}</p>}
      {error && <p className="xn-swarm-error" role="alert">{error}</p>}

      <div className="xn-swarm-member__actions">
        <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" aria-expanded={detailsOpen} onClick={() => setDetailsOpen((v) => !v)}>
          {detailsOpen ? tr("收起详情") : tr("路径与详情")}
        </button>
        <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" disabled={busy} aria-expanded={journal !== null} onClick={() => void toggleJournal()}>
          {journal ? tr("收起记录") : tr("查看记录")}
        </button>
        {onFilterBoard && (
          <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" onClick={() => onFilterBoard(member.name)}>{tr("在看板中筛选")}</button>
        )}
        {active && member.state !== "killed" && (
          <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" disabled={busy} aria-expanded={mode === "model"} onClick={() => setMode((m) => (m === "model" ? "none" : "model"))}>
            {tr("切换模型")}
          </button>
        )}
        {active && member.role !== "coordinator" && member.state !== "killed" && reassignTargets.length > 0 && (
          <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" disabled={busy} aria-expanded={mode === "reassign"} onClick={() => setMode((m) => (m === "reassign" ? "none" : "reassign"))}>
            {tr("转交任务")}
          </button>
        )}
        {active && member.role !== "coordinator" && member.state !== "killed" && (
          <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" disabled={busy} onClick={() => setConfirmKill(true)}>
            {tr("停止")}
          </button>
        )}
      </div>
      <ConfirmActionDialog
        open={confirmKill}
        title={tr("停止成员")}
        description={tf("停止 @{0}？它不会再被唤醒。", [member.name])}
        confirmLabel={tr("停止")}
        busy={busy}
        danger
        onCancel={() => setConfirmKill(false)}
        onConfirm={() => {
          setConfirmKill(false);
          void runAction(() => killMember(sessionId, swarmId, member.name, tr("用户在蜂群面板中停止")));
        }}
      />

      {mode === "model" && (
        <div className="xn-swarm-subform">
          {/* Choosing is applying: the member uses the new model from its next turn. */}
          <ModelField aria-label={tr("选择已配置模型")} value={member.model?.providerId ?? ""} model={member.model?.model} options={models} onOptions={onModels} disabled={busy}
            inheritLabel={tr("与对话相同")} onChange={(option) => void runAction(() => switchMemberModel(sessionId, swarmId, member.name, choiceOf(option)))} />
        </div>
      )}

      {mode === "reassign" && (
        <div className="xn-swarm-subform">
          <select aria-label={tr("接收成员")} value={target} onChange={(e) => setTarget(e.currentTarget.value)}>
            {reassignTargets.map((p) => <option key={p.name} value={p.name}>@{p.name}</option>)}
          </select>
          <input type="text" value={taskNote} placeholder={tr("可选补充任务说明")} onChange={(e) => setTaskNote(e.currentTarget.value)} />
          <label className="xn-swarm-check"><input type="checkbox" checked={forkCtx} onChange={(e) => setForkCtx(e.currentTarget.checked)} /> {tr("继承原成员上下文摘要")}</label>
          <div className="xn-swarm-subform__actions">
            <button type="button" className="xn-swarm-btn xn-swarm-btn--primary xn-swarm-btn--xs" disabled={busy || !target}
              onClick={() => void runAction(() => reassignMember(sessionId, swarmId, member.name, { to: target, ...(taskNote.trim() ? { task: taskNote.trim() } : {}), fork: forkCtx }))}>
              {tr("确认转交")}
            </button>
          </div>
        </div>
      )}

      {journal && <Journal messages={journal} />}
    </li>
  );
}

export function SwarmMembers(props: Props): React.JSX.Element {
  const [models, setModels] = useState<ModelOption[]>([]);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    listSwarmModels(props.sessionId, controller.signal)
      .then((items) => { if (!controller.signal.aborted) setModels(items.map(modelOption)); })
      .catch(() => { /* the picker still offers the conversation's own model */ });
    return () => controller.abort();
  }, [props.sessionId]);

  useEffect(() => {
    if (!props.focusMember?.name) return;
    setQuery("");
    setHighlighted(props.focusMember.name);
    window.requestAnimationFrame(() => {
      rootRef.current?.querySelector(`#swarm-member-${props.focusMember!.name}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    const timer = window.setTimeout(() => setHighlighted((cur) => (cur === props.focusMember?.name ? null : cur)), 2400);
    return () => window.clearTimeout(timer);
  }, [props.focusMember]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return props.members;
    return props.members.filter((m) =>
      m.name.toLowerCase().includes(q) || m.task.toLowerCase().includes(q) || (m.activity ?? "").toLowerCase().includes(q) || m.owns.some((o) => o.toLowerCase().includes(q)),
    );
  }, [props.members, query]);

  const coordinator = filtered.find((m) => m.role === "coordinator");
  const others = filtered.filter((m) => m.role !== "coordinator");

  return (
    <div className="xn-swarm-members-wrap" ref={rootRef} data-testid="swarm-members">
      <div className="xn-swarm-members-bar">
        <input type="search" className="xn-swarm-input" value={query} placeholder={tr("搜索成员…")} aria-label={tr("搜索成员…")} onChange={(e) => setQuery(e.currentTarget.value)} />
        {props.active && <AddWorkerBar sessionId={props.sessionId} swarmId={props.swarmId} members={props.members} models={models} onModels={setModels} onChanged={props.onChanged} />}
      </div>

      {coordinator && (
        <div className="xn-swarm-members-group">
          <div className="xn-swarm-members-group__title">{tr("协调核心")}</div>
          <ul className="xn-swarm-members">
            <MemberCard member={coordinator} working={props.running.includes(coordinator.name)} peers={props.members} models={models} onModels={setModels}
              sessionId={props.sessionId} swarmId={props.swarmId} active={props.active} highlighted={highlighted === coordinator.name}
              onChanged={props.onChanged} onJumpToPost={props.onJumpToPost} onFilterBoard={props.onFilterBoard} />
          </ul>
        </div>
      )}

      {STATE_GROUPS.map((group) => {
        const items = others.filter((m) => (props.running.includes(m.name) ? "active" : m.state) === group.state);
        if (!items.length) return null;
        return (
          <div key={group.state} className="xn-swarm-members-group">
            <div className="xn-swarm-members-group__title">{tr(group.label)} · {items.length}</div>
            <ul className="xn-swarm-members">
              {items.map((member) => (
                <MemberCard key={member.name} member={member} working={props.running.includes(member.name)} peers={props.members} models={models} onModels={setModels}
                  sessionId={props.sessionId} swarmId={props.swarmId} active={props.active} highlighted={highlighted === member.name}
                  onChanged={props.onChanged} onJumpToPost={props.onJumpToPost} onFilterBoard={props.onFilterBoard} />
              ))}
            </ul>
          </div>
        );
      })}

      {filtered.length === 0 && <p className="xn-swarm-muted">{tr("没有匹配的成员。")}</p>}
    </div>
  );
}

export default SwarmMembers;
