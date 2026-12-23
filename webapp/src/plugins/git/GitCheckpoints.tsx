import React, { useEffect, useState } from "react";
import { t as tr, tf } from "../../i18n";
import { EmptyState } from "../../ui/primitives";
import { gitErrorText } from "./gitMessages";
import { gitRequests, type Checkpoint } from "./gitWorkbenchApi";
import type { GitViewProps } from "./XuenessGitView";

/** Snapshots of the whole workspace that leave the branch and its history alone. */
export function GitCheckpoints({ sessionId, git, overview, ask }: GitViewProps): React.JSX.Element {
  const [rows, setRows] = useState<Checkpoint[] | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    const request = new AbortController();
    gitRequests.checkpoints(sessionId, request.signal).then(
      (value) => { if (!request.signal.aborted) { setRows([...value.checkpoints].reverse()); setError(""); } }, (reason) => { if (!request.signal.aborted) setError(gitErrorText(reason)); });
    return () => request.abort();
  }, [sessionId, git.version]);
  if (!overview.head) return <EmptyState compact title={tr("暂无提交")} hint={tr("检查点从一个提交开始，先完成第一次提交。")} />;
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = message.trim();
    if (!text || git.busy) return;
    if (await git.act("checkpoint", () => gitRequests.addCheckpoint(sessionId, text), () => tr("已保存检查点。"))) setMessage("");
  };
  const restore = (row: Checkpoint) => ask({
    title: tr("恢复到这个检查点？"), description: `${row.message}\n\n${tr("工作区的文件会变回那时的样子，分支和提交不变。恢复前会自动保存当前状态，可以再换回来。")}`, confirm: tr("恢复"),
    run: () => void git.act("checkpoint", () => gitRequests.restoreCheckpoint(sessionId, row.id), () => tr("已恢复。恢复前的状态也存成了检查点。")),
  });
  return (
    <div className="xn-git-checkpoints">
      <p className="xn-git__quiet">{tr("检查点记下整个工作区此刻的样子，包括没提交的改动，不会出现在提交历史里。")}</p>
      <form className="xn-git-checkpoints__new" onSubmit={(event) => void create(event)}>
        <input aria-label={tr("检查点说明")} placeholder={tr("例如：重构之前")} value={message} maxLength={500} onChange={(event) => setMessage(event.target.value)} />
        <button type="submit" className="xn-btn xn-btn--secondary xn-btn--sm" disabled={!message.trim() || !!git.busy}>{tr("保存检查点")}</button>
        <button type="button" className="xn-git-link" disabled={!overview.files.length || !!git.busy} title={tr("把没提交的改动收进 Git 的 stash，工作区回到上一次提交的样子")}
          onClick={() => ask({ title: tr("收进 stash？"), description: tr("已跟踪文件的改动会收进 stash，工作区回到上一次提交的样子；新文件留在原处。在终端里用 git stash pop 取回。"), confirm: tr("收进 stash"), run: () => void git.act("stash", () => gitRequests.stash(sessionId), () => tr("改动已收进 stash。")) })}>{tr("收进 stash")}</button>
      </form>
      {error ? <p className="xn-git-patch__note" role="alert">{error}</p>
        : !rows ? <p className="xn-git__quiet" role="status">{tr("正在读取…")}</p>
          : !rows.length ? <EmptyState compact title={tr("还没有检查点")} hint={tr("助手每轮第一次改文件之前也会自动保存一个。")} />
            : <ul className="xn-git-checkpoints__list">{rows.map((row) => (
              <li key={row.id}><span title={row.message}>{row.message}</span><code>{row.hash.slice(0, 7)}</code>
                <button type="button" className="xn-btn xn-btn--secondary xn-btn--sm" disabled={!!git.busy} aria-label={tf("恢复检查点：{0}", [row.message])} onClick={() => restore(row)}>{tr("恢复")}</button></li>
            ))}</ul>}
    </div>
  );
}
