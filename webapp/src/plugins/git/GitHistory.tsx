import React, { useEffect, useMemo, useState } from "react";
import { t as tr, tf, dateText } from "../../i18n";
import { EmptyState } from "../../ui/primitives";
import { DisclosedFile } from "./GitChanges";
import { PatchView } from "./PatchView";
import { gitErrorText } from "./gitMessages";
import { graphRows, refLabels, type GraphLine, type GraphRow } from "./gitGraphLanes";
import { gitRequests, type FileCount, type GraphCommit } from "./gitWorkbenchApi";
import type { GitViewProps } from "./XuenessGitView";

const PAGE = 80, MOST = 480;
/** One row's height and one lane's width, in px; the drawing and the text rows share them. */
const ROW = 40, LANE = 14, MAX_LANES = 12;

/** The history as worldlines: time runs upwards, each branch is a line, a commit is an event on it, a merge is where two lines meet. */
export function GitHistory({ sessionId, git, overview }: GitViewProps): React.JSX.Element {
  const [all, setAll] = useState(true);
  const [limit, setLimit] = useState(PAGE);
  const [state, setState] = useState<{ commits: GraphCommit[]; more: boolean } | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const request = new AbortController();
    gitRequests.graph(sessionId, limit, all, request.signal).then(
      (value) => { if (!request.signal.aborted) { setState(value); setError(""); } },
      (reason) => { if (!request.signal.aborted) setError(gitErrorText(reason)); },
    );
    return () => request.abort();
  }, [sessionId, limit, all, git.version]);
  const rows = useMemo(() => graphRows(state?.commits ?? []), [state]);
  if (error) return <EmptyState compact tone="error" title={tr("读取提交失败")} hint={error} />;
  if (!state) return <p className="xn-git__quiet" role="status">{tr("正在读取提交…")}</p>;
  if (!state.commits.length) return <EmptyState compact title={tr("暂无提交")} hint={tr("完成第一次提交后，历史会从这里开始。")} />;
  const lanes = Math.min(MAX_LANES, Math.max(...rows.map((row) => row.width)));
  return (
    <div className="xn-git-graph" style={{ "--xn-graph-width": `${lanes * LANE + 8}px`, "--xn-graph-row": `${ROW}px` } as React.CSSProperties}>
      <div className="xn-git-graph__bar">
        <span className="xn-git-graph__axis" aria-hidden="true">t<span>↑</span></span>
        <label className="xn-git__check"><input type="checkbox" checked={all} onChange={(event) => { setAll(event.target.checked); setLimit(PAGE); }} />{tr("显示所有分支")}</label>
      </div>
      <ol>
        {state.commits.map((commit, index) => {
          const current = commit.hash === overview.head, labels = refLabels(commit.refs, overview.remotes);
          return (
            <li key={commit.hash} className="xn-git-event" data-open={open === commit.hash || undefined}>
              <button type="button" className="xn-git-event__row" aria-expanded={open === commit.hash} onClick={() => setOpen(open === commit.hash ? null : commit.hash)}>
                <Worldlines row={rows[index]!} width={lanes * LANE + 8} current={current} merge={commit.parents.length > 1} />
                <span className="xn-git-event__text">
                  <span className="xn-git-event__subject">
                    {labels.map((label) => <span key={`${label.kind}:${label.name}`} className="xn-git-ref" data-kind={label.kind}>{label.name}</span>)}
                    <span title={commit.subject}>{commit.subject}</span>
                  </span>
                  <span className="xn-git-event__meta"><code>{commit.short}</code><span>{commit.author}</span><time dateTime={commit.date}>{dateText(commit.date)}</time></span>
                </span>
              </button>
              {open === commit.hash && <CommitFiles sessionId={sessionId} commit={commit} track={rows[index]!} />}
            </li>
          );
        })}
      </ol>
      {state.more && (limit < MOST
        ? <button type="button" className="xn-git-link" onClick={() => setLimit(limit + PAGE * 2)}>{tr("显示更早的提交")}</button>
        : <p className="xn-git__quiet">{tf("只显示最近 {0} 个提交，更早的可以在终端里用 git log 查看。", [state.commits.length])}</p>)}
    </div>
  );
}

const x = (lane: number): number => Math.min(lane, MAX_LANES - 1) * LANE + LANE / 2 + 2;
function curve([from, to]: GraphLine, top: number, bottom: number): string {
  const a = x(from), b = x(to), middle = (top + bottom) / 2;
  return a === b ? `M${a} ${top}V${bottom}` : `M${a} ${top}C${a} ${middle} ${b} ${middle} ${b} ${bottom}`;
}

function Worldlines({ row, width, current, merge }: { row: GraphRow; width: number; current: boolean; merge: boolean }): React.JSX.Element {
  const middle = ROW / 2, at = x(row.lane);
  return (
    <svg className="xn-git-lines" width={width} height={ROW} viewBox={`0 0 ${width} ${ROW}`} aria-hidden="true" focusable="false">
      {row.into.map((line) => <path key={`i${line[0]}-${line[2]}`} d={curve(line, 0, middle)} data-track={line[2] % 6} />)}
      {row.out.map((line) => <path key={`o${line[1]}-${line[2]}-${line[0]}`} d={curve(line, middle, ROW)} data-track={line[2] % 6} />)}
      {current && <circle className="xn-git-lines__observer" cx={at} cy={middle} r={7} />}
      <circle className="xn-git-lines__event" cx={at} cy={middle} r={merge ? 3 : 4} data-track={row.track % 6} data-merge={merge || undefined} />
    </svg>
  );
}

function CommitFiles({ sessionId, commit, track }: { sessionId: string; commit: GraphCommit; track: GraphRow }): React.JSX.Element {
  const [files, setFiles] = useState<FileCount[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const request = new AbortController();
    gitRequests.commitFiles(sessionId, commit.hash, request.signal).then(
      (value) => { if (!request.signal.aborted) setFiles(value.files); }, (reason) => { if (!request.signal.aborted) setError(gitErrorText(reason)); });
    return () => request.abort();
  }, [sessionId, commit.hash]);
  // The lines that pass this commit go on beside its files, so the drawing is not cut in two.
  const passing = [...new Map(track.out.map((line) => [line[1], line])).values()];
  return (
    <div className="xn-git-event__files">
      <div className="xn-git-event__rails" aria-hidden="true">{passing.map((line) => <span key={line[1]} data-track={line[2] % 6} style={{ left: x(line[1]) - 0.8 }} />)}</div>
      {error ? <p className="xn-git-patch__note" role="alert">{error}</p>
        : !files ? <p className="xn-git-patch__note" role="status">{tr("正在读取…")}</p>
          : !files.length ? <p className="xn-git-patch__note">{commit.parents.length > 1 ? tr("合并本身没有额外改动。") : tr("这个提交在当前项目里没有改动文件。")}</p>
            : <ul>{files.map((file) => <DisclosedFile key={file.path} path={file.path} count={file} patch={<PatchView path={file.path} version={commit.hash} load={(signal) => gitRequests.commitPatch(sessionId, commit.hash, file.path, signal)} />} />)}</ul>}
    </div>
  );
}
