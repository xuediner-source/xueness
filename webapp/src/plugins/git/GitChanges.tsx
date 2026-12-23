import React, { useMemo, useState } from "react";
import { ChevronRight, Minus, PenLine, Plus, Undo2 } from "lucide-react";
import { t as tr, tf } from "../../i18n";
import { EmptyState } from "../../ui/primitives";
import { FileChip } from "../../ui/FileChip";
import { isImeComposingEvent } from "../../xuenessShortcutDisplay";
import { PatchView } from "./PatchView";
import { changeMark } from "./gitMessages";
import { gitRequests, inBatches, isStaged, isUnstaged, type ChangedFile, type LineCount } from "./gitWorkbenchApi";
import type { GitViewProps } from "./XuenessGitView";

/** A message being written survives a look at another panel; it is gone once committed. */
const drafts = new Map<string, string>();
const FIRST_FILES = 200;

export function GitChanges({ sessionId, git, overview, ask }: GitViewProps): React.JSX.Element {
  const staged = useMemo(() => overview.files.filter(isStaged), [overview.files]);
  const unstaged = useMemo(() => overview.files.filter(isUnstaged), [overview.files]);
  const names = (files: ChangedFile[]) => files.map((file) => file.path);
  const stage = (files: ChangedFile[]) => void git.act("stage", () => inBatches(names(files), (paths) => gitRequests.stage(sessionId, paths)));
  // Unstaging a rename has to name both sides, or the old file stays staged as deleted.
  const unstage = (files: ChangedFile[]) => void git.act("stage", () => inBatches(files.flatMap((file) => file.from ? [file.path, file.from] : [file.path]), (paths) => gitRequests.unstage(sessionId, paths)));
  const discard = (files: ChangedFile[]) => ask({
    title: files.length === 1 ? tr("放弃这个文件的改动？") : tf("放弃 {0} 个文件的改动？", [files.length]),
    description: `${files.slice(0, 8).map((file) => file.path).join("\n")}${files.length > 8 ? `\n… ${tf("还有 {0} 个", [files.length - 8])}` : ""}\n\n${tr("新文件会被删除，已暂存的部分也会放弃。放弃之前会自动存一个检查点，可以从「检查点」里找回。")}`,
    confirm: tr("放弃改动"), danger: true,
    run: () => void git.act("discard", () => inBatches(names(files), (paths) => gitRequests.discard(sessionId, paths)), () => tr("已放弃改动。需要找回时，到「检查点」里恢复。")),
  });
  if (!overview.files.length) return (
    <EmptyState compact title={tr("工作区干净")} hint={overview.head ? tr("没有还没提交的改动。") : tr("还没有文件，也没有提交。")} />
  );
  return (
    <div className="xn-git-changes">
      <CommitBox sessionId={sessionId} git={git} overview={overview} ask={ask} staged={staged} unstaged={unstaged} />
      <FileGroup title={tr("已暂存")} hint={tr("下一次提交包含这些")} files={staged} side="staged" sessionId={sessionId} git={git}
        actions={<button type="button" className="xn-git-link" disabled={!!git.busy} onClick={() => unstage(staged)}>{tr("全部取消暂存")}</button>}
        rowActions={(file) => <button type="button" className="xn-git__icon" disabled={!!git.busy} aria-label={tf("取消暂存 {0}", [file.path])} title={tr("取消暂存")} onClick={() => unstage([file])}><Minus size={14} aria-hidden="true" /></button>} />
      <FileGroup title={tr("未暂存")} files={unstaged} side="unstaged" sessionId={sessionId} git={git}
        actions={<>
          {overview.head && <button type="button" className="xn-git-link" disabled={!!git.busy} onClick={() => discard(unstaged)}>{tr("全部放弃")}</button>}
          <button type="button" className="xn-git-link" disabled={!!git.busy} onClick={() => stage(unstaged)}>{tr("全部暂存")}</button>
        </>}
        rowActions={(file) => <>
          {overview.head && <button type="button" className="xn-git__icon" disabled={!!git.busy} aria-label={tf("放弃 {0} 的改动", [file.path])} title={tr("放弃改动")} onClick={() => discard([file])}><Undo2 size={14} aria-hidden="true" /></button>}
          <button type="button" className="xn-git__icon" disabled={!!git.busy} aria-label={file.conflict ? tf("把 {0} 标记为已解决并暂存", [file.path]) : tf("暂存 {0}", [file.path])} title={file.conflict ? tr("标记为已解决并暂存") : tr("暂存")} onClick={() => stage([file])}><Plus size={14} aria-hidden="true" /></button>
        </>} />
    </div>
  );
}

function CommitBox({ sessionId, git, overview, ask, staged, unstaged }: GitViewProps & { staged: ChangedFile[]; unstaged: ChangedFile[] }): React.JSX.Element {
  const [message, setMessage] = useState(() => drafts.get(sessionId) ?? "");
  const [replaced, setReplaced] = useState<string | null>(null);
  const write = (text: string) => { setMessage(text); if (text) drafts.set(sessionId, text); else drafts.delete(sessionId); };
  const all = !staged.length, ready = message.trim() !== "" && !git.busy && !unstaged.some((file) => file.conflict);
  const canPush = overview.remotes.length > 0 && overview.branch !== null && (!!overview.upstream || overview.remotes.length === 1 || overview.remotes.includes("origin"));
  const commit = (push: boolean) => void git.act("commit", async () => {
    if (all) await inBatches(unstaged.map((file) => file.path), (paths) => gitRequests.stage(sessionId, paths));
    await gitRequests.commit(sessionId, message.trim());
    write(""); setReplaced(null);
    if (push) await gitRequests.push(sessionId);
  }, () => push ? tr("已提交并推送。") : tr("已提交。"));
  const submit = (push: boolean) => {
    if (!ready) return;
    if (push) ask({ title: tr("提交并推送"), description: tf("提交后立刻推送到 {0}，其他人就能看到。", [overview.upstream ?? `${overview.remotes.includes("origin") ? "origin" : overview.remotes[0]}/${overview.branch}`]), confirm: tr("提交并推送"), run: () => commit(true) });
    else commit(false);
  };
  const draft = async () => {
    const before = message;
    const value = await git.act("draft", () => gitRequests.draft(sessionId));
    if (!value) return;
    write(value.message);
    setReplaced(before.trim() ? before : null);
  };
  return (
    <section className="xn-git-commit" aria-label={tr("提交")}>
      <textarea aria-label={tr("提交说明")} placeholder={tr("提交说明：第一行写做了什么")} value={message} rows={3} maxLength={5000} disabled={git.busy === "draft" || git.busy === "commit"}
        onChange={(event) => { write(event.target.value); setReplaced(null); }}
        onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !isImeComposingEvent(event)) { event.preventDefault(); submit(false); } }} />
      <div className="xn-git-commit__bar">
        <button type="button" className="xn-btn xn-btn--ghost xn-btn--sm" disabled={!!git.busy} title={tr("让当前任务的模型根据差异写一段说明，会把差异发给模型；密钥类文件不发送")} onClick={() => void draft()}>
          <PenLine size={13} aria-hidden="true" />{git.busy === "draft" ? tr("正在起草…") : tr("起草说明")}</button>
        {replaced !== null && <button type="button" className="xn-git-link" onClick={() => { write(replaced); setReplaced(null); }}>{tr("换回我写的")}</button>}
        <span className="xn-git-commit__space" />
        {canPush && <button type="button" className="xn-btn xn-btn--secondary xn-btn--sm" disabled={!ready} onClick={() => submit(true)}>{tr("提交并推送")}</button>}
        <button type="button" className="xn-btn xn-btn--primary xn-btn--sm" data-testid="git-commit" disabled={!ready} onClick={() => submit(false)}>
          {git.busy === "commit" ? tr("正在提交…") : all ? tf("暂存并提交 {0} 个文件", [unstaged.length]) : tf("提交 {0} 个文件", [staged.length])}</button>
      </div>
    </section>
  );
}

function FileGroup({ title, hint, files, side, sessionId, git, actions, rowActions }: {
  title: string; hint?: string; files: ChangedFile[]; side: "staged" | "unstaged"; sessionId: string; git: GitViewProps["git"];
  actions: React.ReactNode; rowActions: (file: ChangedFile) => React.ReactNode;
}): React.JSX.Element | null {
  const [all, setAll] = useState(false);
  if (!files.length) return null;
  const shown = all ? files : files.slice(0, FIRST_FILES);
  return (
    <section className="xn-git-group" aria-label={title}>
      <header><h4>{title}<span className="xn-git__count">{files.length}</span></h4>{hint && <span className="xn-git__quiet">{hint}</span>}<div>{actions}</div></header>
      <ul>{shown.map((file) => <FileRow key={file.path} file={file} side={side} sessionId={sessionId} version={git.version}>{rowActions(file)}</FileRow>)}</ul>
      {files.length > shown.length && <button type="button" className="xn-git-link" onClick={() => setAll(true)}>{tf("显示其余 {0} 个文件", [files.length - shown.length])}</button>}
    </section>
  );
}

function FileRow({ file, side, sessionId, version, children }: { file: ChangedFile; side: "staged" | "unstaged"; sessionId: string; version: number; children: React.ReactNode }): React.JSX.Element {
  const { letter, name, tone } = changeMark(file, side);
  const count = side === "staged" ? file.staged : file.unstaged;
  return (
    <DisclosedFile path={file.path} count={count} mark={<span className="xn-git-mark" data-tone={tone} title={tr(name)}><span aria-hidden="true">{letter}</span><span className="xn-git__hidden">{tr(name)}</span></span>}
      note={file.from ? tf("原名 {0}", [file.from]) : undefined} actions={children}
      patch={<PatchView path={file.path} version={`${version}:${side}`} load={(signal) => gitRequests.fileDiff(sessionId, file.path, side === "staged", signal)} />} />
  );
}

/** A file whose diff opens underneath it; shared by every list of files in the panel. */
export function DisclosedFile({ path, count, mark, note, actions, patch }: { path: string; count: LineCount | null; mark?: React.ReactNode; note?: string; actions?: React.ReactNode; patch: React.ReactNode }): React.JSX.Element {
  const [open, setOpen] = useState(false), cut = path.lastIndexOf("/");
  return (
    <li className="xn-git-file" data-open={open || undefined}>
      <div className="xn-git-file__row">
        <button type="button" className="xn-git-file__name" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight size={13} aria-hidden="true" className="xn-git-file__chevron" />
          {mark}
          <FileChip name={path.slice(cut + 1)} dir={cut > 0 ? path.slice(0, cut) : undefined} title={path} added={count?.added ?? undefined} removed={count?.deleted ?? undefined} />
          {note && <span className="xn-git__quiet">{note}</span>}
        </button>
        {actions && <div className="xn-git-file__actions">{actions}</div>}
      </div>
      {open && patch}
    </li>
  );
}
