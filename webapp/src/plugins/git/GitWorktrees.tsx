import React, { useEffect, useState } from "react";
import { GitMerge, Trash2 } from "lucide-react";
import { t as tr, tf } from "../../i18n";
import { EmptyState } from "../../ui/primitives";
import { Select } from "../../ui/Select";
import { gitErrorText } from "./gitMessages";
import { gitRequests, type Worktree } from "./gitWorkbenchApi";
import type { GitViewProps } from "./XuenessGitView";

/** Separate checkouts, so two tasks can work on the same project without changing each other's files. */
export function GitWorktrees({ sessionId, git, overview, ask, onOpenWorkspace }: GitViewProps & { onOpenWorkspace?: (root: string) => void }): React.JSX.Element {
  const [state, setState] = useState<{ available: boolean; worktrees: Worktree[] } | null>(null);
  const [error, setError] = useState("");
  const [made, setMade] = useState<{ path: string; branch: string } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    gitRequests.worktrees(sessionId, request.signal).then(
      (value) => { if (!request.signal.aborted) { setState(value); setError(""); } }, (reason) => { if (!request.signal.aborted) setError(gitErrorText(reason)); });
    return () => request.abort();
  }, [sessionId, git.version]);
  if (!overview.head) return <EmptyState compact title={tr("暂无提交")} hint={tr("工作树从一个提交开始，先完成第一次提交。")} />;
  if (error) return <EmptyState compact tone="error" title={tr("读取工作树失败")} hint={error} />;
  if (!state) return <p className="xn-git__quiet" role="status">{tr("正在读取工作树…")}</p>;
  const main = state.worktrees.find((row) => row.main);
  const merge = () => ask({
    title: tr("合并回主工作树"), description: tf("把 {0} 合并到主工作树当前的分支 {1}。如果两边改到同样的地方，会自动还原，不留下一半的合并。", [overview.branch ?? "", main?.branch ?? ""]), confirm: tr("合并"),
    run: () => void git.act("merge", () => gitRequests.mergeWorktree(sessionId), (done) => done.upToDate ? tf("{0} 里已经有这些提交了。", [done.into]) : tf("已把 {0} 合并到 {1}。", [done.merged, done.into])),
  });
  const remove = (row: Worktree) => {
    const losing = row.state === "leftover" || (row.changes ?? 0) > 0;
    ask({
      title: tr("删除这个工作树？"), danger: true, confirm: losing ? tr("仍要删除") : tr("删除"),
      description: [row.path, row.state === "leftover" ? tr("这是没有删干净的文件夹，Git 已经不认识它了。里面的文件会一起删除，无法恢复。")
        : losing ? tf("里面有 {0} 处还没提交的改动，删除后无法恢复。", [row.changes]) : tr("里面没有未提交的改动。"),
      row.branch ? row.merged ? tf("分支 {0} 已经合并，会一起删除。", [row.branch]) : tf("分支 {0} 和它的提交会保留。", [row.branch]) : ""].filter(Boolean).join("\n\n"),
      run: () => void git.act("worktree", () => gitRequests.removeWorktree(sessionId, row.path, losing, row.merged === true), (done) => done.branchDeleted ? tr("已删除工作树和它的分支。") : tr("已删除工作树。")),
    });
  };
  return (
    <div className="xn-git-trees">
      <p className="xn-git__quiet">{tr("工作树是同一个仓库的另一份检出。让另一个任务在里面改文件，互不影响，完成后再合并回来。")}</p>
      {overview.linkedWorktree && <div className="xn-git__banner" data-tone="info">
        <span>{tf("你正在分支 {0} 的工作树里。", [overview.branch ?? "—"])}</span>
        <button type="button" className="xn-btn xn-btn--secondary xn-btn--sm" disabled={!!git.busy || !overview.branch} onClick={merge}><GitMerge size={13} aria-hidden="true" />{git.busy === "merge" ? tr("正在合并…") : tr("合并回主工作树")}</button>
      </div>}
      {made && <div className="xn-git__banner" data-tone="ok" role="status">
        <span>{tf("分支 {0} 的工作树已经准备好。", [made.branch])}</span>
        {onOpenWorkspace && <button type="button" className="xn-btn xn-btn--primary xn-btn--sm" onClick={() => onOpenWorkspace(made.path)}>{tr("在里面开始新任务")}</button>}
      </div>}
      <ul className="xn-git-trees__list">
        {state.worktrees.map((row) => (
          <li key={row.path} className="xn-git-tree" data-current={row.current || undefined}>
            <div className="xn-git-tree__text">
              <p><strong>{row.branch ?? (row.state === "leftover" ? tr("残留的文件夹") : tr("游离的 HEAD"))}</strong>
                {row.main && <span className="xn-git-ref" data-kind="branch">{tr("主工作树")}</span>}{row.current && <span className="xn-git-ref" data-kind="head">{tr("当前")}</span>}
                {row.state === "missing" && <span className="xn-git-ref" data-kind="tag">{tr("文件夹已不在")}</span>}{row.merged === true && !row.main && <span className="xn-git-ref" data-kind="remote">{tr("已合并")}</span>}</p>
              <p className="xn-git__quiet" title={row.path}><bdi>{row.path}</bdi></p>
              {row.changes !== null && row.changes > 0 && <p className="xn-git__quiet">{tf("{0} 处未提交的改动", [row.changes])}</p>}
            </div>
            <div className="xn-git-tree__actions">
              {!row.current && row.state === "ok" && onOpenWorkspace && <button type="button" className="xn-btn xn-btn--secondary xn-btn--sm" onClick={() => onOpenWorkspace(row.path)}>{tr("开始新任务")}</button>}
              {row.own && !row.current && <button type="button" className="xn-git__icon" disabled={!!git.busy} aria-label={tf("删除工作树 {0}", [row.branch ?? row.path])} title={tr("删除工作树")} onClick={() => remove(row)}><Trash2 size={14} aria-hidden="true" /></button>}
            </div>
          </li>
        ))}
      </ul>
      {state.available && <NewWorktree sessionId={sessionId} git={git} overview={overview} onMade={setMade} />}
    </div>
  );
}

function NewWorktree({ sessionId, git, overview, onMade }: Pick<GitViewProps, "sessionId" | "git" | "overview"> & { onMade: (made: { path: string; branch: string } | null) => void }): React.JSX.Element {
  const [branch, setBranch] = useState("");
  const [base, setBase] = useState("");
  const [carry, setCarry] = useState(false);
  const exists = overview.branches.local.includes(branch.trim()), canCarry = overview.files.length > 0 && !exists && !base;
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = branch.trim();
    if (!name || git.busy) return;
    onMade(null);
    const value = await git.act("worktree", () => gitRequests.addWorktree(sessionId, name, exists ? "" : base, canCarry && carry));
    if (value) { onMade(value); setBranch(""); setCarry(false); }
  };
  return (
    <form className="xn-git-trees__new" onSubmit={(event) => void submit(event)} aria-label={tr("新建工作树")}>
      <label className="xn-git__field"><span>{tr("新分支名")}</span><input value={branch} spellCheck={false} maxLength={200} placeholder={tr("例如 feature/导出报表")} onChange={(event) => setBranch(event.target.value)} /></label>
      <label className="xn-git__field"><span>{tr("从哪里开始")}</span>
        <Select aria-label={tr("从哪里开始")} value={exists ? "" : base} disabled={exists} onChange={(event) => setBase(event.currentTarget.value)}>
          <option value="">{overview.branch ? tf("当前分支 {0}", [overview.branch]) : tr("当前提交")}</option>
          {overview.branches.local.filter((name) => name !== overview.branch).map((name) => <option key={`l${name}`} value={name}>{name}</option>)}
          {overview.branches.remote.map((name) => <option key={`r${name}`} value={name}>{name}</option>)}
        </Select></label>
      {canCarry && <label className="xn-git__check"><input type="checkbox" checked={carry} onChange={(event) => setCarry(event.target.checked)} />{tf("带上还没提交的 {0} 处改动（这边的保持不变）", [overview.files.length])}</label>}
      <button type="submit" className="xn-btn xn-btn--primary xn-btn--sm" disabled={!branch.trim() || !!git.busy}>{git.busy === "worktree" ? tr("正在准备…") : exists ? tr("打开这个分支的工作树") : tr("新建工作树")}</button>
    </form>
  );
}
