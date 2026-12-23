/**
 * Swarm overview: how far it is and the swarm drawn over time (SwarmDiagram.tsx), the outcome and the verifier's
 * verdict, then the work threads with their editor beside the acceptance checklist and the milestones.
 */
import React, { useEffect, useMemo, useState } from "react";
import { t as tr, tf } from "../../i18n";
import { SwarmDiagram } from "./SwarmDiagram";
import { formatCompactTime, formatSpan, memberAccentVar, memberGlyph } from "./swarmGlyphs";
import {
  MEMBER_STATE_LABELS, ROLE_LABELS, updateSwarmThreads, updateSwarmTitle,
  type BoardPost, type MemberState, type SwarmDetail, type SwarmMember, type SwarmThread,
} from "./swarmApi";

export interface OverviewProps {
  sessionId: string; detail: SwarmDetail; running: string[]; posts: BoardPost[]; active: boolean;
  onChanged: () => void; onJumpToPost: (seq: number) => void;
  onJumpToMember?: (name: string) => void;
}
interface ThreadView { id: string; title: string; goal?: string; members: SwarmMember[] }

const glyphStyle = (name: string, role?: string): React.CSSProperties => ({ "--glyph-color": memberAccentVar(name, role) } as React.CSSProperties);
const snippetOf = (m: SwarmMember): string => m.activity || m.lastPostText || m.summary || m.task;
const slugifyThread = (title: string, index: number): string => {
  const clean = title.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28);
  return clean && /^[a-z]/.test(clean) ? clean : `thread-${index + 1}`;
};

function deriveThreads(detail: SwarmDetail): ThreadView[] {
  const byName = new Map(detail.members.map((m) => [m.name, m]));
  if (detail.threads?.length) {
    return detail.threads.map((th) => ({
      id: th.id, title: th.title, goal: th.goal,
      members: th.members.map((n) => byName.get(n)).filter((m): m is SwarmMember => Boolean(m)),
    }));
  }
  const groups = new Map<string, SwarmMember[]>();
  for (const m of detail.members) {
    const shard = /^(.+)-(\d+)$/.exec(m.name);
    const key = m.groups[0] ? `group:${m.groups[0]}` : shard ? `shard:${shard[1]}` : `role:${m.role}`;
    const list = groups.get(key) ?? [];
    list.push(m);
    groups.set(key, list);
  }
  return [...groups.entries()].map(([key, items]) => ({
    id: key.replace(":", "-"),
    title: key.startsWith("group:") || key.startsWith("shard:")
      ? `@${key.slice(key.indexOf(":") + 1)} (${tf("{0} 个分片", [items.length])})`
      : tr(ROLE_LABELS[items[0]!.role]),
    members: items,
  }));
}

function threadStatus(members: readonly SwarmMember[], running: readonly string[]): "active" | "error" | "done" | "killed" | "waiting" {
  const live = members.map((m) => (running.includes(m.name) ? "active" : m.state));
  if (live.some((s) => s === "active")) return "active";
  if (members.some((m) => Boolean(m.error))) return "error";
  const nonKilled = live.filter((s) => s !== "killed");
  if (nonKilled.length > 0 && nonKilled.every((s) => s === "done")) return "done";
  if (live.length > 0 && live.every((s) => s === "killed")) return "killed";
  return "waiting";
}

export function SwarmOverview({
  sessionId, detail, running, posts, active, onChanged, onJumpToPost, onJumpToMember,
}: OverviewProps): React.JSX.Element {
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(detail.title ?? "");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [editingThreads, setEditingThreads] = useState(false);
  const [threadDrafts, setThreadDrafts] = useState<SwarmThread[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { setTitleDraft(detail.title ?? ""); setEditingTitle(false); setEditingThreads(false); }, [detail.id, detail.title]);

  const threads = useMemo(() => deriveThreads(detail), [detail]);
  const workMembers = detail.members.filter((m) => m.role !== "coordinator" && m.state !== "killed");
  const taskPool = workMembers.length > 0 ? workMembers : detail.members;
  const doneCount = taskPool.filter((m) => m.state === "done").length;
  const totalCount = taskPool.length;
  const activeWorkers = detail.members.filter((m) => running.includes(m.name) || m.state === "active").length;
  const milestones = useMemo(
    () => posts.filter((p) => p.kind === "done" || p.kind === "verdict" || p.kind === "user" || (p.kind === "system" && !p.text.startsWith("Model for"))).slice(-12).reverse(),
    [posts],
  );
  const memberState = (m: SwarmMember): MemberState => (running.includes(m.name) ? "active" : m.state);

  const saveTitle = async () => {
    if (!titleDraft.trim()) return;
    setSaving(true); setError("");
    try { await updateSwarmTitle(sessionId, detail.id, titleDraft.trim()); setEditingTitle(false); onChanged(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setSaving(false); }
  };

  const openThreadEditor = () => {
    const seed = detail.threads?.length
      ? detail.threads.map((t) => ({ ...t, members: [...t.members] }))
      : threads.map((t, i) => ({ id: slugifyThread(t.title, i), title: t.title, goal: t.goal ?? "", members: t.members.map((m) => m.name) }));
    setThreadDrafts(seed); setEditingThreads(true);
  };

  const saveThreads = async () => {
    setSaving(true); setError("");
    try {
      const normalized = threadDrafts.filter((t) => t.title.trim()).slice(0, 8).map((t, idx) => ({
        id: /^[a-z][a-z0-9-]{0,31}$/.test(t.id.trim()) ? t.id.trim() : slugifyThread(t.title, idx),
        title: t.title.trim().slice(0, 120),
        ...(t.goal?.trim() ? { goal: t.goal.trim().slice(0, 300) } : {}),
        members: t.members,
      }));
      await updateSwarmThreads(sessionId, detail.id, normalized);
      setEditingThreads(false); onChanged();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setSaving(false); }
  };

  const updateDraft = (idx: number, patch: Partial<SwarmThread>) =>
    setThreadDrafts((list) => list.map((it, i) => (i === idx ? { ...it, ...patch } : it)));

  return (
    <div className="xn-swarm-overview" data-testid="swarm-overview">
      {error && <p className="xn-swarm-error" role="alert">{error}</p>}

      <section className="xn-swarm-plate" aria-label={tr("蜂群进展")}>
        <div className="xn-swarm-plate__bar">
          <p className="xn-swarm-plate__sum"><strong>{doneCount}<i>/</i>{totalCount}</strong><span>{tr("项任务已完成")}</span></p>
          <dl>
            <div><dt>{tr("工作中")}</dt><dd>{activeWorkers}</dd></div>
            {!!detail.acceptance?.length && <div><dt>{tr("已达标准")}</dt><dd>{(detail.verification?.criteria ?? []).filter((entry) => entry.met).length}<i>/</i>{detail.acceptance.length}</dd></div>}
            <div><dt>{tr("用时")}</dt><dd>{formatSpan(posts, detail.startedAt)}</dd></div>
          </dl>
          {active && <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" onClick={() => setEditingTitle((v) => !v)}>{editingTitle ? tr("取消") : tr("修改标题")}</button>}
        </div>
        {editingTitle && (
          <form className="xn-swarm-plate__title" onSubmit={(event) => { event.preventDefault(); void saveTitle(); }}>
            <input type="text" aria-label={tr("蜂群标题")} value={titleDraft} maxLength={120} placeholder={tr("输入简短蜂群标题")} onChange={(e) => setTitleDraft(e.currentTarget.value)} />
            <button type="submit" className="xn-swarm-btn xn-swarm-btn--xs" disabled={saving || !titleDraft.trim()}>{tr("保存标题")}</button>
          </form>
        )}
        <SwarmDiagram members={detail.members} posts={posts} running={running} snippetOf={snippetOf} onPost={onJumpToPost} onMember={onJumpToMember} />
      </section>

      {(detail.outcome || detail.verification) && (
        <section className="xn-swarm-banners">
          {detail.outcome && (
            <div className="xn-swarm-outcome" data-status={detail.outcome.status}>
              <strong>{detail.outcome.status === "completed" ? tr("执行完成") : tr("执行未完成")}</strong>
              <span>{detail.outcome.summary}</span>
            </div>
          )}
          {detail.verification && (
            <div className="xn-swarm-verdict" data-verdict={detail.verification.verdict}>
              <strong>{tf("验证结论：{0}", [detail.verification.verdict === "pass" ? tr("通过") : tr("未通过")])}</strong>
              {Boolean(detail.verification.findings) && <span>{String(detail.verification.findings)}</span>}
            </div>
          )}
        </section>
      )}

      <div className="xn-swarm-columns">
      <section className="xn-swarm-card">
        <div className="xn-swarm-section-head">
          <strong>{tr("工作线程")}</strong>
          <div className="xn-swarm-section-head__right">
            <span className="xn-swarm-muted">{tf("{0} 个线程", [threads.length])}</span>
            {active && !editingThreads && <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" onClick={openThreadEditor}>{tr("管理线程")}</button>}
          </div>
        </div>
        {editingThreads ? (
          <div className="xn-swarm-subform">
            {threadDrafts.map((draft, idx) => (
              <div key={idx} className="xn-swarm-thread-edit">
                <div className="xn-swarm-thread-edit__row">
                  <input type="text" value={draft.title} maxLength={120} placeholder={tr("线程标题")} onChange={(e) => updateDraft(idx, { title: e.currentTarget.value })} />
                  <input type="text" value={draft.id} maxLength={32} placeholder="slug-id" onChange={(e) => updateDraft(idx, { id: e.currentTarget.value })} />
                  <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" onClick={() => setThreadDrafts((list) => list.filter((_, i) => i !== idx))}>×</button>
                </div>
                <input type="text" value={draft.goal ?? ""} maxLength={300} placeholder={tr("可选线程目标")} onChange={(e) => updateDraft(idx, { goal: e.currentTarget.value })} />
                <div className="xn-swarm-pillpick">
                  {detail.members.map((m) => {
                    const checked = draft.members.includes(m.name);
                    return (
                      <button key={m.name} type="button" className="xn-swarm-pilltoggle" aria-pressed={checked}
                        onClick={() => updateDraft(idx, { members: checked ? draft.members.filter((x) => x !== m.name) : [...draft.members, m.name] })}>
                        @{m.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="xn-swarm-subform__actions">
              {threadDrafts.length < 8 && (
                <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" onClick={() => setThreadDrafts((list) => [...list, { id: `thread-${list.length + 1}`, title: "", goal: "", members: [] }])}>{tr("＋ 添加线程")}</button>
              )}
              <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" disabled={saving} onClick={() => setEditingThreads(false)}>{tr("取消")}</button>
              <button type="button" className="xn-swarm-btn xn-swarm-btn--primary xn-swarm-btn--xs" disabled={saving} onClick={() => void saveThreads()}>{tr("保存线程")}</button>
            </div>
          </div>
        ) : (
          <ul className="xn-swarm-threads">
            {threads.map((thread) => {
              const nonKilled = thread.members.filter((m) => m.state !== "killed");
              const pool = nonKilled.length ? nonKilled : thread.members;
              const done = pool.filter((m) => m.state === "done").length;
              const ratio = pool.length ? Math.round((done / pool.length) * 100) : 0;
              const st = threadStatus(thread.members, running);
              const isOpen = Boolean(expanded[thread.id]);
              return (
                <li key={thread.id} className="xn-swarm-thread" data-state={st}>
                  <button type="button" className="xn-swarm-thread__head" aria-expanded={isOpen} onClick={() => setExpanded((prev) => ({ ...prev, [thread.id]: !isOpen }))}>
                    <span className="xn-swarm-dot" data-state={st} aria-hidden="true" />
                    <span className="xn-swarm-thread__info"><strong>{thread.title}</strong>{thread.goal && <small>{thread.goal}</small>}</span>
                    <span className="xn-swarm-thread__meter">
                      <span className="xn-swarm-bar" aria-hidden="true"><span className="xn-swarm-bar__fill" style={{ width: `${ratio}%` }} /></span>
                      <span className="xn-swarm-thread__frac">{done}/{pool.length}</span>
                      <span className="xn-swarm-chevron" aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
                    </span>
                  </button>
                  {isOpen && (
                    <ul className="xn-swarm-thread__members">
                      {thread.members.map((m) => {
                        const mst = memberState(m);
                        return (
                          <li key={m.name}>
                            <span className="xn-swarm-glyph" style={glyphStyle(m.name, m.role)}>{memberGlyph(m.name, m.role)}</span>
                            <button type="button" className="xn-swarm-linkbtn" onClick={() => onJumpToMember?.(m.name)}>@{m.name}</button>
                            <span className="xn-swarm-chip" data-tone={mst}>{tr(MEMBER_STATE_LABELS[mst])}</span>
                            <span className="xn-swarm-thread__snippet">{snippetOf(m)}</span>
                            {m.lastPostSeq ? <button type="button" className="xn-swarm-cite" onClick={() => onJumpToPost(m.lastPostSeq!)}>#{m.lastPostSeq}</button> : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <div className="xn-swarm-columns__side">
      {!!detail.acceptance?.length && (
        <section className="xn-swarm-card">
          <div className="xn-swarm-section-head"><strong>{tr("验收契约")}</strong><span className="xn-swarm-muted">{tf("{0} 项标准", [detail.acceptance.length])}</span></div>
          <ol className="xn-swarm-criteria" aria-label={tr("验收标准")}>
            {detail.acceptance.map((item, index) => {
              const graded = detail.verification?.criteria?.find((entry) => entry.criterion === index + 1);
              return (
                <li key={index} data-met={graded ? String(graded.met) : undefined}>
                  <span className="xn-swarm-criteria__state">{graded ? (graded.met ? tr("满足") : tr("未满足")) : tr("待评定")}</span>
                  <span>{item}{graded?.evidence ? <small>{graded.evidence}</small> : null}</span>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {milestones.length > 0 && (
        <section className="xn-swarm-card">
          <div className="xn-swarm-section-head"><strong>{tr("关键里程碑")}</strong><span className="xn-swarm-muted">{tf("最近 {0} 条", [milestones.length])}</span></div>
          <ul className="xn-swarm-milestones">
            {milestones.map((post) => (
              <li key={post.seq}>
                <button type="button" className="xn-swarm-cite" onClick={() => onJumpToPost(post.seq)}>#{post.seq}</button>
                <span className="xn-swarm-glyph" style={glyphStyle(post.from)}>{memberGlyph(post.from)}</span>
                <span className="xn-swarm-milestones__from">@{post.from}</span>
                <span className="xn-swarm-milestones__text">{post.text.slice(0, 180)}{post.text.length > 180 ? "…" : ""}</span>
                <time dateTime={post.at}>{formatCompactTime(post.at)}</time>
              </li>
            ))}
          </ul>
        </section>
      )}
      </div>
      </div>
    </div>
  );
}

export default SwarmOverview;
