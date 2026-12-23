import React, { useEffect, useMemo, useState } from "react";
import { t as tr, tf, dateText } from "../../i18n";
import { EmptyState } from "../../ui/primitives";
import { Select } from "../../ui/Select";
import { DisclosedFile } from "./GitChanges";
import { PatchView } from "./PatchView";
import { gitErrorText } from "./gitMessages";
import { gitRequests, type GitComparison, type GitOverview } from "./gitWorkbenchApi";
import type { GitViewProps } from "./XuenessGitView";

/** The branch work usually goes back to: the remote's main line when there is one, else the local one. */
export function usualBase(overview: Pick<GitOverview, "branch" | "branches" | "upstream">): string {
  const { local, remote } = overview.branches;
  const names = ["main", "master", "develop", "trunk"];
  const found = [...names.flatMap((name) => remote.filter((full) => full === `origin/${name}`)), ...names.filter((name) => local.includes(name))].filter((name) => name !== overview.branch && name !== `origin/${overview.branch}`);
  return found[0] ?? overview.upstream ?? local.find((name) => name !== overview.branch) ?? "";
}

/** What this branch adds since it left another one, as a pull request would show it. */
export function GitCompare({ sessionId, git, overview }: GitViewProps): React.JSX.Element {
  const usual = useMemo(() => usualBase(overview), [overview]);
  const [chosen, setChosen] = useState<string | null>(null);
  const known = [...overview.branches.local, ...overview.branches.remote], base = chosen && known.includes(chosen) ? chosen : usual;
  const [state, setState] = useState<{ base: string; value: GitComparison | null; error: string } | null>(null);
  useEffect(() => {
    if (!base || !overview.head) return;
    const request = new AbortController();
    gitRequests.compare(sessionId, base, request.signal).then(
      (value) => { if (!request.signal.aborted) setState({ base, value, error: "" }); }, (error) => { if (!request.signal.aborted) setState({ base, value: null, error: gitErrorText(error) }); });
    return () => request.abort();
  }, [sessionId, base, overview.head, git.version]);
  if (!overview.head) return <EmptyState compact title={tr("暂无提交")} hint={tr("有了提交和分支之后才能对比。")} />;
  if (!base) return <EmptyState compact title={tr("只有一个分支")} hint={tr("新建一个分支后，可以在这里看它多了哪些提交和改动。")} />;
  const value = state?.base === base ? state.value : null, files = value?.files ?? [];
  const added = files.reduce((sum, file) => sum + (file.added ?? 0), 0), deleted = files.reduce((sum, file) => sum + (file.deleted ?? 0), 0);
  return (
    <div className="xn-git-compare">
      <div className="xn-git-compare__bar">
        <span>{tf("{0} 相对于", [overview.branch ?? overview.head.slice(0, 7)])}</span>
        <Select aria-label={tr("对比的分支")} value={base} onChange={(event) => setChosen(event.currentTarget.value)}>
          {overview.branches.local.filter((name) => name !== overview.branch).map((name) => <option key={`l${name}`} value={name}>{name}</option>)}
          {overview.branches.remote.map((name) => <option key={`r${name}`} value={name}>{name}</option>)}
        </Select>
      </div>
      {state?.base === base && state.error ? <EmptyState compact tone="error" title={tr("无法对比")} hint={state.error} />
        : !value ? <p className="xn-git__quiet" role="status">{tr("正在对比…")}</p>
          : <>
            <p className="xn-git-compare__sum">
              {tf("多 {0} 个提交", [value.ahead])}{value.behind > 0 && <> · {tf("少 {0} 个提交", [value.behind])}</>}
              {files.length > 0 && <> · {tf("{0} 个文件", [files.length])} <span className="xn-git-plus">+{added}</span> <span className="xn-git-minus">−{deleted}</span></>}
              {overview.files.length > 0 && <span className="xn-git__quiet"> · {tr("不含还没提交的改动")}</span>}
            </p>
            {value.commits.length > 0 && <details className="xn-git-compare__commits" open={value.commits.length <= 5}><summary>{tr("多出的提交")}</summary><ol>
              {value.commits.map((commit) => <li key={commit.hash}><code>{commit.short}</code><span title={commit.subject}>{commit.subject}</span><time dateTime={commit.date}>{dateText(commit.date, "date")}</time></li>)}
            </ol></details>}
            {files.length ? <ul className="xn-git-files">{files.map((file) => <DisclosedFile key={file.path} path={file.path} count={file} patch={<PatchView path={file.path} version={`${base}:${value.mergeBase}:${overview.head}`} load={(signal) => gitRequests.comparePatch(sessionId, base, file.path, signal)} />} />)}</ul>
              : <p className="xn-git__quiet">{tr("两边的文件没有差别。")}</p>}
            {value.truncated && <p className="xn-git__quiet">{tr("文件太多，只列出了前面一部分。")}</p>}
          </>}
    </div>
  );
}
