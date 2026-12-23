/**
 * The Git panel: where the branch stands against its remote, then five views of
 * the repository. Reads never change anything; every write is one button, and
 * the ones that publish or could lose something ask first.
 */
import React, { useRef, useState } from "react";
import { ArrowDownToLine, ArrowUpFromLine, GitBranch, RefreshCw, X } from "lucide-react";
import { t as tr, tf } from "../../i18n";
import { EmptyState } from "../../ui/primitives";
import { ConfirmActionDialog } from "../shared";
import "../../styles/git.css";
import { BranchMenu } from "./BranchMenu";
import { GitChanges } from "./GitChanges";
import { GitCheckpoints } from "./GitCheckpoints";
import { GitCompare } from "./GitCompare";
import { GitHistory } from "./GitHistory";
import { GitWorktrees } from "./GitWorktrees";
import { gitRequests, type GitOverview } from "./gitWorkbenchApi";
import { useGitWorkbench, type GitWorkbench } from "./useGitWorkbench";

export type GitQuestion = { title: string; description: string; confirm: string; danger?: boolean; run: () => void };
export type GitViewProps = {
  sessionId: string;
  git: GitWorkbench;
  overview: GitOverview;
  ask: (question: GitQuestion) => void;
};

const VIEWS = [["changes", "更改"], ["history", "提交图"], ["compare", "对比"], ["worktrees", "工作树"], ["checkpoints", "检查点"]] as const;
type ViewId = (typeof VIEWS)[number][0];
const OPERATIONS: Record<NonNullable<GitOverview["operation"]>, string> = {
  merge: "合并进行到一半。解决冲突并提交，或在终端里运行 git merge --abort。",
  rebase: "变基进行到一半。在终端里继续或运行 git rebase --abort。",
  "cherry-pick": "拣选进行到一半。解决冲突并提交，或在终端里运行 git cherry-pick --abort。",
  revert: "还原进行到一半。解决冲突并提交，或在终端里运行 git revert --abort。",
};

export function XuenessGitView({ sessionId, running = false, onOpenWorkspace }: {
  sessionId: string | null;
  /** The conversation is running: when it ends, the files may have changed. */
  running?: boolean;
  /** Starts a new task in this folder. */
  onOpenWorkspace?: (root: string) => void;
}): React.JSX.Element {
  const git = useGitWorkbench(sessionId, running);
  const [view, setView] = useState<ViewId>("changes");
  const [question, setQuestion] = useState<GitQuestion | null>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const { overview } = git;

  if (!sessionId) return <div className="xn-git" data-testid="git-view"><EmptyState icon={<GitBranch size={20} />} title={tr("先打开一个任务")} hint={tr("Git 面板显示当前任务所在项目的仓库。")} /></div>;
  if (git.notRepository) return (
    <div className="xn-git" data-testid="git-view">
      <div data-testid="git-empty">
        <EmptyState icon={<GitBranch size={20} />} title={tr("该工作区不是 git 仓库")} hint={tr("初始化本地仓库后，可在此暂存、提交和创建检查点。")}
          action={<button type="button" className="xn-btn xn-btn--primary xn-btn--md" disabled={!!git.busy} onClick={() => void git.act("init", () => gitRequests.init(sessionId), () => tr("已经创建本地仓库。"))}>{tr("初始化仓库")}</button>} />
        {git.notice && <Notice git={git} />}
      </div>
    </div>
  );
  if (!overview) return (
    <div className="xn-git" data-testid="git-view">
      {git.error
        ? <EmptyState tone="error" title={tr("读取仓库失败")} hint={git.error} action={<button type="button" className="xn-btn xn-btn--secondary xn-btn--md" onClick={() => void git.refresh()}>{tr("重试")}</button>} />
        : <p className="xn-git__quiet" role="status">{tr("正在读取仓库…")}</p>}
    </div>
  );

  const shared: GitViewProps = { sessionId, git, overview, ask: setQuestion };
  const select = (id: ViewId, focus = false) => {
    setView(id);
    if (focus) requestAnimationFrame(() => tabs.current?.querySelector<HTMLElement>(`[data-view="${id}"]`)?.focus());
  };
  return (
    <div className="xn-git" data-testid="git-view">
      <GitHeader {...shared} />
      {overview.operation && <p className="xn-git__banner" data-tone="warn" role="status">{tr(OPERATIONS[overview.operation])}</p>}
      {git.notice && <Notice git={git} />}
      <div ref={tabs} className="xn-git__tabs" role="tablist" aria-label={tr("Git 视图")} onKeyDown={(event) => {
        const at = VIEWS.findIndex(([id]) => id === view), step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        const next = event.key === "Home" ? 0 : event.key === "End" ? VIEWS.length - 1 : step ? (at + step + VIEWS.length) % VIEWS.length : -1;
        if (next < 0) return;
        event.preventDefault();
        select(VIEWS[next]![0], true);
      }}>
        {VIEWS.map(([id, label]) => (
          <button key={id} type="button" role="tab" id={`git-tab-${id}`} data-view={id} className="xn-git__tab" aria-selected={view === id} aria-controls="git-tab-panel" tabIndex={view === id ? 0 : -1} onClick={() => select(id)}>
            {tr(label)}{id === "changes" && overview.files.length > 0 && <span className="xn-git__count">{overview.files.length}{overview.truncated ? "+" : ""}</span>}
          </button>
        ))}
      </div>
      <div id="git-tab-panel" role="tabpanel" aria-labelledby={`git-tab-${view}`} className="xn-git__panel" data-view={view} key={view}>
        {view === "changes" && <GitChanges {...shared} />}
        {view === "history" && <GitHistory {...shared} />}
        {view === "compare" && <GitCompare {...shared} />}
        {view === "worktrees" && <GitWorktrees {...shared} onOpenWorkspace={onOpenWorkspace} />}
        {view === "checkpoints" && <GitCheckpoints {...shared} />}
      </div>
      <ConfirmActionDialog open={question !== null} title={question?.title ?? ""} description={question?.description ?? ""} confirmLabel={question?.confirm} danger={question?.danger}
        onCancel={() => setQuestion(null)} onConfirm={() => { const run = question?.run; setQuestion(null); run?.(); }} />
    </div>
  );
}

function Notice({ git }: { git: GitWorkbench }): React.JSX.Element | null {
  if (!git.notice) return null;
  return (
    <p className="xn-git__banner" data-tone={git.notice.tone} role={git.notice.tone === "error" ? "alert" : "status"} data-testid="git-notice">
      <span>{git.notice.text}</span>
      <button type="button" className="xn-git__icon" aria-label={tr("关闭提示")} onClick={git.dismissNotice}><X size={14} aria-hidden="true" /></button>
    </p>
  );
}

function GitHeader({ sessionId, git, overview, ask }: GitViewProps): React.JSX.Element {
  const { branch, upstream, upstreamGone, ahead, behind, remotes, head } = overview;
  const [choosing, setChoosing] = useState(false);
  const push = (remote?: string) => void git.act("push", () => gitRequests.push(sessionId, remote), (done) => done.upToDate
    ? tf("{0} 已经是最新的，没有需要推送的提交。", [`${done.remote}/${done.branch}`]) : tf("已推送到 {0}。", [`${done.remote}/${done.branch}`]));
  const askPush = (remote?: string) => ask({
    title: upstream && !upstreamGone ? tr("推送到远程仓库") : tr("把分支发布到远程仓库"),
    description: upstream && !upstreamGone ? tf("把 {0} 上的 {1} 个提交推送到 {2}。推送后其他人就能看到。", [branch, ahead, upstream]) : tf("在 {0} 上新建分支 {1} 并推送。推送后其他人就能看到。", [remote ?? (remotes.includes("origin") ? "origin" : remotes[0]), branch]),
    confirm: tr("推送"), run: () => push(remote),
  });
  const mustChoose = !upstream && remotes.length > 1 && !remotes.includes("origin");
  return (
    <header className="xn-git__head">
      <BranchMenu sessionId={sessionId} git={git} overview={overview} />
      <p className="xn-git__standing" data-testid="git-standing">
        {!head ? tr("还没有提交")
          : !remotes.length ? tr("只在本地，没有远程仓库")
            : !upstream ? tr("还没有发布到远程")
              : upstreamGone ? tf("{0} 已在远程删除", [upstream])
                : <>
                  <span className="xn-git__upstream" title={upstream}>{upstream}</span>
                  {!ahead && !behind ? <span>{tr("已同步")}</span> : <>
                    {ahead > 0 && <span className="xn-git__delta" title={tf("比远程多 {0} 个提交", [ahead])}>↑ {ahead}</span>}
                    {behind > 0 && <span className="xn-git__delta" title={tf("比远程少 {0} 个提交", [behind])}>↓ {behind}</span>}
                  </>}
                </>}
      </p>
      <div className="xn-git__remote">
        {remotes.length > 0 && head && branch && <>
          {upstream && !upstreamGone && <button type="button" className="xn-btn xn-btn--secondary xn-btn--sm" disabled={!!git.busy}
            onClick={() => void git.act("pull", () => gitRequests.pull(sessionId), (done) => done.moved ? tf("拉取了 {0} 个提交。", [done.moved]) : tr("远程没有新的提交。"))}>
            <ArrowDownToLine size={13} aria-hidden="true" />{git.busy === "pull" ? tr("正在拉取…") : tr("拉取")}</button>}
          <button type="button" className="xn-btn xn-btn--secondary xn-btn--sm" data-testid="git-push" disabled={!!git.busy || !!upstream && !upstreamGone && !ahead}
            onClick={() => mustChoose ? setChoosing(true) : askPush()}>
            <ArrowUpFromLine size={13} aria-hidden="true" />{git.busy === "push" ? tr("正在推送…") : upstream && !upstreamGone ? tr("推送") : tr("发布分支")}</button>
        </>}
        <button type="button" className="xn-git__icon" data-testid="git-refresh" aria-label={remotes.length ? tr("刷新并查看远程更新") : tr("刷新")} title={remotes.length ? tr("刷新并查看远程更新") : tr("刷新")} disabled={!!git.busy}
          data-spinning={git.loading || git.busy === "fetch" || undefined}
          onClick={() => remotes.length ? void git.act("fetch", () => gitRequests.fetch(sessionId)) : void git.refresh()}><RefreshCw size={14} aria-hidden="true" /></button>
      </div>
      {choosing && <fieldset className="xn-git__choose">
        <legend>{tr("发布到哪个远程仓库？")}</legend>
        {remotes.map((remote) => <button key={remote} type="button" className="xn-btn xn-btn--secondary xn-btn--sm" onClick={() => { setChoosing(false); askPush(remote); }}>{remote}</button>)}
        <button type="button" className="xn-btn xn-btn--ghost xn-btn--sm" onClick={() => setChoosing(false)}>{tr("取消")}</button>
      </fieldset>}
    </header>
  );
}
