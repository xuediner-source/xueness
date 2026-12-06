/**
 * Mobile Tavern Stories & Branch Tree bottom sheet:
 * - Story Switcher tab (all Tavern stories with character avatars; tapping active story closes cleanly)
 * - Branch Tree tab (parent link, sibling/child forks from `/lineage`, create fork from `/fork-boundaries`
 *   with canonical `commandId`, and soft-archive branch via `deleteSession`).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Compass, GitBranch, LogOut, Trash2, UserRound } from "lucide-react";
import { t as tr, tf, useLocale } from "../../../i18n";
import { deleteSession } from "../../sessions/sessionWriteApi";
import type { ForkBoundaryList, SessionSummary, WorkbenchSession } from "../../sessions/workbenchTypes";
import { detectPhoneAuthBlock, formatMobileAgo, localizeMobileError, type PhoneAuthBlock } from "./mobileApi";
import { useBackHandler } from "./mobileBackStack";
import {
  forkTavernSession,
  loadSessionForkBoundaries,
  loadSessionLineage,
  type SessionLineageRow,
  type TavernLibrary,
} from "./mobileTavernApi";

export type MobileTavernBranchesProps = {
  session: WorkbenchSession;
  stories: readonly SessionSummary[];
  library: TavernLibrary | null;
  running: boolean;
  initialTab?: "stories" | "branches";
  onSwitchStory(id: string, modelId?: string | null): void;
  onRefreshSessions?(): void;
  onOpenLibrary?(): void;
  onExitTavern?(): void;
  onAuthBlock?: (block: PhoneAuthBlock) => void;
  onClose(): void;
};

export function MobileTavernBranches({
  session,
  stories,
  library,
  running,
  initialTab = "stories",
  onSwitchStory,
  onRefreshSessions,
  onOpenLibrary,
  onExitTavern,
  onAuthBlock,
  onClose,
}: MobileTavernBranchesProps): React.JSX.Element {
  useLocale();
  useBackHandler(true, onClose);

  const [tab, setTab] = useState<"stories" | "branches">(initialTab);
  const [lineage, setLineage] = useState<SessionLineageRow[]>([]);
  const [siblingLineage, setSiblingLineage] = useState<SessionLineageRow[]>([]);
  const [boundaries, setBoundaries] = useState<ForkBoundaryList | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [branchTitle, setBranchTitle] = useState("");
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const parentId = session.forkParent?.sourceId ?? null;

  const refreshBranches = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const [ownRes, siblingRes, boundRes] = await Promise.allSettled([
        loadSessionLineage(session.id, signal),
        parentId ? loadSessionLineage(parentId, signal) : Promise.resolve(null),
        !running ? loadSessionForkBoundaries(session.id, signal) : Promise.resolve(null),
      ]);
      if (signal?.aborted || !mountedRef.current) return;
      for (const item of [ownRes, siblingRes, boundRes]) {
        if (item.status === "rejected") {
          const block = detectPhoneAuthBlock(item.reason);
          if (block && onAuthBlock) { onAuthBlock(block); return; }
        }
      }
      if (ownRes.status === "fulfilled") setLineage(ownRes.value.lineage);
      if (siblingRes.status === "fulfilled" && siblingRes.value) setSiblingLineage(siblingRes.value.lineage);
      else setSiblingLineage([]);
      if (boundRes.status === "fulfilled") setBoundaries(boundRes.value);
      else setBoundaries(null);
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [session.id, parentId, running, onAuthBlock]);

  useEffect(() => {
    if (tab !== "branches") return undefined;
    const controller = new AbortController();
    void refreshBranches(controller.signal);
    return () => controller.abort();
  }, [tab, refreshBranches]);

  const storyMap = useMemo(() => new Map(stories.map(s => [s.id, s])), [stories]);

  const storyList = useMemo(() => {
    const charById = new Map((library?.characters ?? []).map(c => [c.id, c]));
    const seen = new Set<string>();
    const items: { sessionId: string; title: string; characterName: string; avatar: string | null; updatedAt?: string; modelId?: string | null }[] = [];
    for (const pt of library?.playthroughs ?? []) {
      if (!pt.sessionId) continue;
      const live = storyMap.get(pt.sessionId);
      const char = charById.get(pt.characterId);
      seen.add(pt.sessionId);
      items.push({
        sessionId: pt.sessionId,
        title: pt.title || live?.title || live?.task || tr("未命名故事"),
        characterName: char?.name ?? "",
        avatar: char?.avatar ?? null,
        updatedAt: live?.updatedAt ?? pt.lastUsedAt,
        modelId: pt.modelId ?? null,
      });
    }
    for (const s of stories) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      items.push({
        sessionId: s.id,
        title: s.title || s.task || tr("未命名故事"),
        characterName: "",
        avatar: null,
        updatedAt: s.updatedAt,
        modelId: null,
      });
    }
    if (!seen.has(session.id)) {
      items.unshift({
        sessionId: session.id,
        title: session.title || session.task || tr("未命名故事"),
        characterName: session.presentation?.assistant.name ?? "",
        avatar: null,
        modelId: null,
      });
    }
    items.sort((a, b) => (Date.parse(b.updatedAt ?? "") || 0) - (Date.parse(a.updatedAt ?? "") || 0));
    return items;
  }, [library, stories, storyMap, session]);

  const filterForks = useCallback((rows: readonly SessionLineageRow[], excludeId?: string) => {
    const seen = new Set<string>();
    const out: SessionLineageRow[] = [];
    for (const row of rows) {
      if (row.intent !== "fork" || !row.childSessionId || row.childSessionId === excludeId) continue;
      if (seen.has(row.childSessionId)) continue;
      if (stories.length > 0 && !storyMap.has(row.childSessionId)) continue;
      seen.add(row.childSessionId);
      out.push(row);
    }
    return out;
  }, [stories.length, storyMap]);

  const childForks = useMemo(() => filterForks(lineage), [filterForks, lineage]);
  const siblingForks = useMemo(() => filterForks(siblingLineage, session.id), [filterForks, siblingLineage, session.id]);

  const handleCreateFork = async (token: string) => {
    if (busy || running || !boundaries) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const created = await forkTavernSession(session.id, token, boundaries.revision, branchTitle || undefined);
      onRefreshSessions?.();
      onClose();
      onSwitchStory(created.session.id);
    } catch (cause) {
      const block = detectPhoneAuthBlock(cause);
      if (block && onAuthBlock) { onAuthBlock(block); return; }
      setError(localizeMobileError(cause));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleArchiveBranch = async (childId: string) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await deleteSession(childId);
      if (!res.ok) {
        const block = detectPhoneAuthBlock(res.error);
        if (block && onAuthBlock) { onAuthBlock(block); return; }
        setError(localizeMobileError(res.error));
        return;
      }
      setConfirmArchiveId(null);
      setNotice(tr("分支已归档"));
      setLineage(prev => prev.filter(item => item.childSessionId !== childId));
      setSiblingLineage(prev => prev.filter(item => item.childSessionId !== childId));
      onRefreshSessions?.();
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const renderBranchRow = (row: SessionLineageRow) => {
    const cid = row.childSessionId!;
    const summary = storyMap.get(cid);
    const label = summary?.title || summary?.task || cid.slice(0, 8);
    const confirming = confirmArchiveId === cid;
    return <li key={cid} className="xn-m-branch-item">
      <button type="button" className="xn-m-branch-item__open" onClick={() => { onClose(); onSwitchStory(cid); }}>
        <strong>{label}</strong>
        <small>
          {row.boundaryTurn ? tf("分叉自第 {0} 轮", [row.boundaryTurn]) : tr("分支")}
          {row.time ? ` · ${formatMobileAgo(row.time)}` : ""}
        </small>
      </button>
      {confirming ? <div className="xn-m-bar__actions">
        <button type="button" className="xn-m-chip xn-m-danger" disabled={busy} onClick={() => void handleArchiveBranch(cid)}>
          {tr("确认归档")}
        </button>
        <button type="button" className="xn-m-chip" disabled={busy} onClick={() => setConfirmArchiveId(null)}>
          {tr("取消")}
        </button>
      </div> : (
        <button type="button" className="xn-m-icon" aria-label={tr("归档分支")} disabled={busy}
          onClick={() => setConfirmArchiveId(cid)}>
          <Trash2 size={15} aria-hidden="true" />
        </button>
      )}
    </li>;
  };

  const parentSummary = parentId ? storyMap.get(parentId) : undefined;
  const forkableTurns = [...(boundaries?.boundaries ?? [])].reverse();

  return <div className="xn-m-sheet" role="dialog" aria-modal="true" aria-label={tr("故事与分支")} data-testid="mobile-tavern-branches">
    <button type="button" className="xn-m-sheet__scrim" aria-label={tr("关闭")} onClick={onClose} />
    <div className="xn-m-sheet__body" aria-busy={busy}>
      <header>
        <strong>{tr("故事与分支")}</strong>
        <button type="button" className="xn-m-chip" onClick={onClose}>{tr("完成")}</button>
      </header>

      <div className="xn-m-sheet__tabs" role="tablist" aria-label={tr("故事与分支")}>
        <button type="button" role="tab" aria-selected={tab === "stories"} onClick={() => setTab("stories")}>
          {tr("故事列表")} ({storyList.length})
        </button>
        <button type="button" role="tab" aria-selected={tab === "branches"} onClick={() => setTab("branches")}>
          <GitBranch size={14} aria-hidden="true" /> {tr("剧情分支")}
        </button>
      </div>

      {error && <p className="xn-m-error" role="alert">{error}</p>}
      {notice && <p className="xn-m-transfer__notice" role="status">{notice}</p>}

      {tab === "stories" ? <div className="xn-m-sheet__section">
        <ul className="xn-m-stories__list">
          {storyList.map(item => {
            const active = item.sessionId === session.id;
            return <li key={item.sessionId}>
              <button type="button" className="xn-m-story-card" aria-current={active ? "page" : undefined}
                onClick={() => { onClose(); if (!active) onSwitchStory(item.sessionId, item.modelId); }}>
                <span className="xn-m-story-card__avatar" aria-hidden="true">
                  {item.avatar ? <img src={item.avatar} alt="" /> : <UserRound size={18} />}
                </span>
                <span className="xn-m-story-card__text">
                  <strong>{item.title}</strong>
                  <small>
                    {item.characterName && <span>{item.characterName}</span>}
                    {active && <span className="xn-m-tag">{tr("当前故事")}</span>}
                    {item.updatedAt && <span>{formatMobileAgo(item.updatedAt)}</span>}
                  </small>
                </span>
              </button>
            </li>;
          })}
        </ul>
        {(onOpenLibrary || onExitTavern) && <div className="xn-m-card__actions">
          {onOpenLibrary && <button type="button" onClick={() => { onClose(); onOpenLibrary(); }}>
            <Compass size={14} aria-hidden="true" /> {tr("酒馆大厅")}
          </button>}
          {onExitTavern && <button type="button" onClick={() => { onClose(); onExitTavern(); }}>
            <LogOut size={14} aria-hidden="true" /> {tr("离开酒馆")}
          </button>}
        </div>}
      </div> : <div className="xn-m-branch-tree">
        {loading && <p className="xn-m-muted">{tr("正在加载分支…")}</p>}

        {parentId && <section className="xn-m-sheet__section">
          <h3>{tr("原主线")}</h3>
          <div className="xn-m-branch-item">
            <button type="button" className="xn-m-branch-item__open" onClick={() => { onClose(); onSwitchStory(parentId); }}>
              <strong>{parentSummary?.title || parentSummary?.task || tr("原主线")}</strong>
              <small>{tf("分叉自第 {0} 轮", [session.forkParent?.turn ?? 1])}</small>
            </button>
            <button type="button" className="xn-m-chip" onClick={() => { onClose(); onSwitchStory(parentId); }}>
              {tr("返回主线")}
            </button>
          </div>
        </section>}

        {siblingForks.length > 0 && <section className="xn-m-sheet__section">
          <h3>{tr("同级分支")}</h3>
          <ul className="xn-m-options">{siblingForks.map(renderBranchRow)}</ul>
        </section>}

        <section className="xn-m-sheet__section">
          <h3>{tr("子分支")}</h3>
          {childForks.length === 0 ? <p className="xn-m-muted">{tr("还没有剧情分支。")}</p>
            : <ul className="xn-m-options">{childForks.map(renderBranchRow)}</ul>}
        </section>

        <section className="xn-m-sheet__section">
          <h3>{tr("从此对话创建新分支")}</h3>
          {running ? <p className="xn-m-note">{tr("会话运行中，结束后可创建分支。")}</p>
            : forkableTurns.length === 0 ? <p className="xn-m-muted">{tr("当前还没有可分叉的完整回合。")}</p> : <>
              <div className="xn-m-sheet__field">
                <input type="text" value={branchTitle} maxLength={120} disabled={busy}
                  placeholder={tr("自定义分支名称（可选）")} aria-label={tr("自定义分支名称（可选）")}
                  onChange={e => setBranchTitle(e.currentTarget.value)} />
              </div>
              <ul className="xn-m-options">
                {forkableTurns.map(item => <li key={item.token} className="xn-m-branch-item">
                  <div className="xn-m-branch-item__open">
                    <strong>{tf("第 {0} 轮", [item.turn])}</strong>
                    <small>{item.preview || "…"}</small>
                  </div>
                  <button type="button" className="xn-m-chip" disabled={busy} onClick={() => void handleCreateFork(item.token)}>
                    {tr("从此轮分叉")}
                  </button>
                </li>)}
              </ul>
            </>}
        </section>
      </div>}
    </div>
  </div>;
}
