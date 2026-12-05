/**
 * The Shared Board tab: search + expandable filter bar + active filter chips,
 * structured feed cards with quantum glyph emblems, SwarmMarkdown, collapsible
 * long posts, hover quick-actions (quote #seq, reply @sender), and docked composer.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { t as tr, tf } from "../../i18n";
import {
  manageSwarmChannel, postToBoard,
  type BoardPost, type SwarmChannel, type SwarmMember,
} from "./swarmApi";
import { formatCompactTime, formatFullTime, memberAccentVar, memberGlyph } from "./swarmGlyphs";
import { SwarmMarkdown } from "./swarmMarkdown";

const KIND_LABELS: Partial<Record<BoardPost["kind"], string>> = {
  verdict: "验证结论", done: "完成", user: "用户", system: "系统",
};
const KIND_FILTERS: { id: "" | BoardPost["kind"]; label: string }[] = [
  { id: "", label: "全部" },
  { id: "done", label: "完成" },
  { id: "verdict", label: "验证" },
  { id: "user", label: "用户" },
  { id: "system", label: "系统" },
];

export function senderLabel(post: Pick<BoardPost, "from" | "kind">): string {
  if (post.kind === "user" || post.from === "user") return tr("你");
  if (post.kind === "system" || post.from === "system") return tr("系统");
  return `@${post.from}`;
}

export function addressees(post: BoardPost): string[] {
  const { to } = post;
  const list = [
    ...(to?.all ? ["@all"] : []),
    ...(to?.groups ?? []).map((group) => `@${group}`),
    ...(to?.channels ?? []).map((chan) => `@#${chan}`),
    ...(to?.names ?? []).map((name) => `@${name}`),
  ];
  return list.length > 0 ? list : post.recipients.map((name) => `@${name}`);
}

export function formatTime(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

type Props = {
  sessionId: string;
  swarmId: string;
  posts: BoardPost[];
  channels?: SwarmChannel[];
  members?: SwarmMember[];
  focusSeq?: { seq: number; n: number } | null;
  memberFilter?: { name: string; n: number } | null;
  canPost: boolean;
  onPosted: () => void;
  onJumpToMember?: (name: string) => void;
};

export function SwarmBoard({
  sessionId, swarmId, posts, channels = [], members = [], focusSeq, memberFilter, canPost, onPosted, onJumpToMember,
}: Props): React.JSX.Element {
  const [text, setText] = useState("");
  const [recipients, setRecipients] = useState("");
  const [postChannel, setPostChannel] = useState("main");
  const [creatingChan, setCreatingChan] = useState(false);
  const [newChanName, setNewChanName] = useState("");
  const [newChanTopic, setNewChanTopic] = useState("");
  const [query, setQuery] = useState("");
  const [fromFilter, setFromFilter] = useState("");
  const [channelFilter, setChannelFilter] = useState("");
  const [kindFilter, setKindFilter] = useState<"" | BoardPost["kind"]>("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [follow, setFollow] = useState(true);
  const [highlighted, setHighlighted] = useState<number | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(120);
  const [expandedPosts, setExpandedPosts] = useState<Record<number, boolean>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const listRef = useRef<HTMLOListElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
  }, []);

  const roleByName = useMemo(() => new Map(members.map((m) => [m.name, m.role])), [members]);
  const channelNames = useMemo(() => {
    const names = new Set(["main", ...channels.filter((c) => !c.archived).map((c) => c.name), ...posts.map((p) => p.channel || "main")]);
    return [...names];
  }, [channels, posts]);
  const senders = useMemo(() => [...new Set(posts.map((p) => p.from))], [posts]);
  const mentionTargets = useMemo(() => members.filter((m) => m.state !== "killed").map((m) => m.name), [members]);

  useEffect(() => {
    if (memberFilter?.name) {
      setFromFilter(memberFilter.name);
      setFiltersOpen(true);
      setFollow(false);
    }
  }, [memberFilter]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return posts.filter((p) => {
      if (fromFilter && p.from !== fromFilter) return false;
      if (channelFilter && (p.channel ?? "main") !== channelFilter) return false;
      if (kindFilter && p.kind !== kindFilter) return false;
      if (q && !p.text.toLowerCase().includes(q) && !String(p.seq).includes(q.replace(/^#/, "")) && !p.from.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [posts, query, fromFilter, channelFilter, kindFilter]);

  const jumpToSeq = (seq: number) => {
    setQuery(""); setFromFilter(""); setChannelFilter(""); setKindFilter("");
    setFollow(false);
    const idx = posts.findIndex((p) => p.seq === seq);
    if (idx >= 0 && posts.length - idx > visibleLimit) setVisibleLimit(posts.length - idx + 20);
    setHighlighted(seq);
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    window.requestAnimationFrame(() => {
      listRef.current?.querySelector(`#swarm-post-${seq}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlighted((cur) => (cur === seq ? null : cur));
    }, 2400);
  };

  useEffect(() => { if (focusSeq) jumpToSeq(focusSeq.seq); }, [focusSeq]);

  useEffect(() => {
    const list = listRef.current;
    if (list && follow) list.scrollTop = list.scrollHeight;
  }, [filtered.length, follow]);

  const handleMentionClick = (token: string) => {
    if (token.startsWith("@#")) {
      setChannelFilter(token.slice(2).toLowerCase());
      setFiltersOpen(true);
      return;
    }
    const target = token.slice(1).toLowerCase();
    if (target === "all") return;
    if (roleByName.has(target) || senders.includes(target)) {
      setFromFilter(target);
      setFiltersOpen(true);
    }
  };

  const quotePost = (seq: number) => {
    setText((cur) => `${cur ? `${cur.trimEnd()} ` : ""}#${seq} `);
    textareaRef.current?.focus();
  };

  const replyToSender = (from: string) => {
    if (from === "user" || from === "system") return;
    const tokens = recipients.split(/[,，\s]+/u).map((n) => n.replace(/^@/u, "").trim()).filter(Boolean);
    if (!tokens.includes(from)) setRecipients([...tokens, from].map((n) => `@${n}`).join(" "));
    textareaRef.current?.focus();
  };

  const toggleRecipientPill = (name: string) => {
    const tokens = recipients.split(/[,，\s]+/u).map((n) => n.replace(/^@/u, "").trim()).filter(Boolean);
    const next = tokens.includes(name) ? tokens.filter((t) => t !== name) : [...tokens, name];
    setRecipients(next.map((t) => `@${t}`).join(" "));
  };

  const createChannel = async () => {
    const clean = newChanName.trim().replace(/^#/, "").toLowerCase();
    if (!clean || sending) return;
    setSending(true); setError("");
    try {
      await manageSwarmChannel(sessionId, swarmId, { op: "create", channel: clean, ...(newChanTopic.trim() ? { topic: newChanTopic.trim() } : {}) });
      setPostChannel(clean);
      setNewChanName(""); setNewChanTopic(""); setCreatingChan(false);
      onPosted();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setSending(false); }
  };

  const sendPost = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true); setError("");
    try {
      const names = recipients.split(/[,，\s]+/u).map((name) => name.replace(/^@/u, "").trim()).filter(Boolean);
      await postToBoard(sessionId, swarmId, body, names, postChannel);
      setText("");
      onPosted();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setSending(false); }
  };

  const activeFilterCount = Number(Boolean(fromFilter)) + Number(Boolean(channelFilter)) + Number(Boolean(kindFilter)) + Number(Boolean(query.trim()));
  const selectedRecips = new Set(recipients.split(/[,，\s]+/u).map((n) => n.replace(/^@/u, "").trim()).filter(Boolean));

  return (
    <div className="xn-swarm-board" data-testid="swarm-board">
      {posts.length > 0 && (
        <div className="xn-swarm-board__toolbar">
          <div className="xn-swarm-board__searchrow">
            <input
              type="search"
              className="xn-swarm-input"
              value={query}
              placeholder={tr("搜索帖子、@成员或 #编号…")}
              aria-label={tr("搜索帖子、@成员或 #编号…")}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
            <button type="button" className="xn-swarm-btn" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((v) => !v)}>
              {tr("筛选")}{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
            </button>
            <button
              type="button"
              className="xn-swarm-btn"
              aria-pressed={follow}
              onClick={() => {
                setFollow((v) => !v);
                if (!follow && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
              }}
            >
              {follow ? tr("跟随最新") : tr("回到最新")}
            </button>
          </div>

          {filtersOpen && (
            <div className="xn-swarm-board__filters">
              <select aria-label={tr("按发送者筛选")} value={fromFilter} onChange={(e) => setFromFilter(e.currentTarget.value)}>
                <option value="">{tr("全部发送者")}</option>
                {senders.map((s) => <option key={s} value={s}>{s === "user" ? tr("你") : s === "system" ? tr("系统") : `@${s}`}</option>)}
              </select>
              <select aria-label={tr("按频道筛选")} value={channelFilter} onChange={(e) => setChannelFilter(e.currentTarget.value)}>
                <option value="">{tr("全部频道")}</option>
                {channelNames.map((c) => <option key={c} value={c}>#{c}</option>)}
              </select>
              <div className="xn-swarm-seg" role="group" aria-label={tr("按类型筛选")}>
                {KIND_FILTERS.map((kf) => (
                  <button key={kf.id || "all"} type="button" aria-pressed={kindFilter === kf.id} onClick={() => setKindFilter(kf.id)}>
                    {tr(kf.label)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeFilterCount > 0 && (
            <div className="xn-swarm-active-filters">
              {query.trim() && <button type="button" className="xn-swarm-filterchip" onClick={() => setQuery("")}>{query.trim()} ×</button>}
              {fromFilter && <button type="button" className="xn-swarm-filterchip" onClick={() => setFromFilter("")}>@{fromFilter} ×</button>}
              {channelFilter && <button type="button" className="xn-swarm-filterchip" onClick={() => setChannelFilter("")}>#{channelFilter} ×</button>}
              {kindFilter && <button type="button" className="xn-swarm-filterchip" onClick={() => setKindFilter("")}>{tr(KIND_LABELS[kindFilter] ?? kindFilter)} ×</button>}
              <button type="button" className="xn-swarm-linkbtn" onClick={() => { setQuery(""); setFromFilter(""); setChannelFilter(""); setKindFilter(""); }}>
                {tr("清空筛选")}
              </button>
            </div>
          )}
        </div>
      )}

      {posts.length === 0 ? (
        <p className="xn-swarm-muted">{tr("看板上还没有发言。")}</p>
      ) : filtered.length === 0 ? (
        <p className="xn-swarm-muted">{tr("没有符合筛选条件的帖子。")}</p>
      ) : (
        <ol
          className="xn-swarm-board__list"
          ref={listRef}
          aria-label={tr("共享看板")}
          onScroll={(event) => {
            const list = event.currentTarget;
            const nearEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
            if (!nearEnd && follow) setFollow(false);
          }}
        >
          {filtered.length > visibleLimit && (
            <li className="xn-swarm-board__more">
              <button type="button" className="xn-swarm-linkbtn" onClick={() => setVisibleLimit((n) => n + 120)}>
                {tf("显示更早的 {0} 条帖子", [filtered.length - visibleLimit])}
              </button>
            </li>
          )}
          {filtered.slice(Math.max(0, filtered.length - visibleLimit)).map((post) => {
            const role = roleByName.get(post.from);
            const lines = post.text.split("\n");
            const isLong = lines.length > 12 || post.text.length > 760;
            const isExpanded = Boolean(expandedPosts[post.seq]);
            const shownText = isLong && !isExpanded ? `${lines.slice(0, 10).join("\n").slice(0, 600)}…` : post.text;
            const targets = addressees(post);
            return (
              <li key={post.seq} id={`swarm-post-${post.seq}`} className="xn-swarm-post" data-kind={post.kind} data-highlighted={highlighted === post.seq ? "true" : undefined}>
                <span className="xn-swarm-glyph" style={{ "--glyph-color": memberAccentVar(post.from, role) } as React.CSSProperties}>
                  {memberGlyph(post.from, role)}
                </span>
                <div className="xn-swarm-post__main">
                  <div className="xn-swarm-post__head">
                    {post.from !== "user" && post.from !== "system" && onJumpToMember ? (
                      <button type="button" className="xn-swarm-linkbtn xn-swarm-post__sender" onClick={() => onJumpToMember(post.from)}>
                        {senderLabel(post)}
                      </button>
                    ) : (
                      <strong className="xn-swarm-post__sender">{senderLabel(post)}</strong>
                    )}
                    {targets.length > 0 && <span className="xn-swarm-post__to">→ {targets.join(" ")}</span>}
                    {post.channel && post.channel !== "main" && <span className="xn-swarm-chip">#{post.channel}</span>}
                    <div className="xn-swarm-post__meta">
                      {KIND_LABELS[post.kind] && <span className="xn-swarm-chip" data-tone={post.kind}>{tr(KIND_LABELS[post.kind]!)}</span>}
                      <span className="xn-swarm-post__seq">#{post.seq}</span>
                      <time dateTime={post.at} title={formatFullTime(post.at)}>· {formatCompactTime(post.at)}</time>
                    </div>
                  </div>
                  <SwarmMarkdown text={shownText} onCite={jumpToSeq} onMention={handleMentionClick} />
                  {isLong && (
                    <button type="button" className="xn-swarm-linkbtn" onClick={() => setExpandedPosts((p) => ({ ...p, [post.seq]: !isExpanded }))}>
                      {isExpanded ? tr("收起") : tf("展开全文（{0} 行）", [lines.length])}
                    </button>
                  )}
                  {canPost && (
                    <div className="xn-swarm-post__quick">
                      <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" onClick={() => quotePost(post.seq)}>{tf("引用 #{0}", [post.seq])}</button>
                      {post.from !== "user" && post.from !== "system" && (
                        <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" onClick={() => replyToSender(post.from)}>{tf("回复 @{0}", [post.from])}</button>
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      <form className="xn-swarm-composer" onSubmit={(event) => { event.preventDefault(); void sendPost(); }}>
        {error && <p className="xn-swarm-error" role="alert">{error}</p>}
        {mentionTargets.length > 0 && canPost && (
          <div className="xn-swarm-pillpick" aria-label={tr("快速提及成员")}>
            {mentionTargets.map((name) => (
              <button key={name} type="button" className="xn-swarm-pilltoggle" aria-pressed={selectedRecips.has(name)} onClick={() => toggleRecipientPill(name)}>
                @{name}
              </button>
            ))}
          </div>
        )}
        <div className="xn-swarm-composer__row">
          <label className="xn-swarm-composer__to">
            <span>{tr("发送给")}</span>
            <input type="text" value={recipients} disabled={!canPost || sending}
              placeholder={tr("留空则发给协调者；支持正文内写 @成员/@#频道/#编号")}
              onChange={(e) => setRecipients(e.currentTarget.value)} autoComplete="off" />
          </label>
          <label className="xn-swarm-composer__chan">
            <span>{tr("频道")}</span>
            <select aria-label={tr("频道")} value={postChannel} disabled={!canPost || sending}
              onChange={(e) => {
                if (e.currentTarget.value === "__new__") { setCreatingChan(true); return; }
                setPostChannel(e.currentTarget.value);
              }}>
              {channelNames.map((c) => <option key={c} value={c}>#{c}</option>)}
              {canPost && <option value="__new__">{tr("＋ 新建频道…")}</option>}
            </select>
          </label>
        </div>
        {creatingChan && (
          <div className="xn-swarm-subform xn-swarm-subform--inline">
            <input type="text" value={newChanName} maxLength={24} placeholder={tr("频道名（小写字母数字连字符）")} onChange={(e) => setNewChanName(e.currentTarget.value)} />
            <input type="text" value={newChanTopic} maxLength={120} placeholder={tr("可选主题说明")} onChange={(e) => setNewChanTopic(e.currentTarget.value)} />
            <button type="button" className="xn-swarm-btn xn-swarm-btn--primary xn-swarm-btn--xs" disabled={sending || !newChanName.trim()} onClick={() => void createChannel()}>{tr("创建")}</button>
            <button type="button" className="xn-swarm-btn xn-swarm-btn--xs" onClick={() => setCreatingChan(false)}>{tr("取消")}</button>
          </div>
        )}
        <textarea
          ref={textareaRef}
          value={text}
          rows={3}
          maxLength={4000}
          disabled={!canPost || sending}
          aria-label={tr("发言内容")}
          placeholder={canPost ? tr("向蜂群发言… (Ctrl+Enter 发送)") : tr("蜂群已结束，不能再发言。")}
          onChange={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void sendPost(); } }}
        />
        <div className="xn-swarm-composer__foot">
          <span className="xn-swarm-muted">{text.length ? `${text.length}/4000` : ""}</span>
          <button type="submit" className="xn-swarm-btn xn-swarm-btn--primary" disabled={!canPost || sending || !text.trim()}>
            {sending ? tr("正在发送…") : tr("发送")}
          </button>
        </div>
      </form>
    </div>
  );
}

export default SwarmBoard;
