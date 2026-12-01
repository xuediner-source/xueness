import React from "react";
import { ChevronRight, FilePen, Undo2 } from "lucide-react";
import { get, post } from "../../xuenessBridge";
import { t as tr, tf } from "../../i18n";
import "./turn-changes.css";
import type { TurnFileChange } from "./turnChangeSummary";
import { FileChip } from "../../ui/FileChip";

type Preview = { files: Array<{ path: string; action: string; conflict: boolean }>; canApply: boolean; revision: string };

/**
 * End-of-turn summary: which files this turn changed, +/− lines, each file's
 * recorded edits on demand, and an undo that restores the snapshots taken before
 * the turn (files plugin rewind: refused if a file changed since).
 */
export function TurnChanges({ sessionId, messageId, changes, canUndo, workspaceRoot }: {
  sessionId: string;
  messageId?: string;
  changes: TurnFileChange[];
  canUndo: boolean;
  workspaceRoot?: string;
}): React.JSX.Element | null {
  const [state, setState] = React.useState<"idle" | "working" | "undone">("idle");
  const [error, setError] = React.useState("");
  if (!changes.length) return null;
  const added = changes.reduce((sum, change) => sum + change.added, 0), removed = changes.reduce((sum, change) => sum + change.removed, 0);
  const shown = (path: string) => {
    const p = path.replace(/\\/g, "/"), r = (workspaceRoot ?? "").replace(/\\/g, "/").replace(/\/$/, "");
    return r && p.toLowerCase().startsWith(r.toLowerCase() + "/") ? p.slice(r.length + 1) : p;
  };
  const undo = async () => {
    if (!messageId || state !== "idle") return;
    setError(""); setState("working");
    try {
      const query = `/api/sessions/${encodeURIComponent(sessionId)}/file-rewind?messageId=${encodeURIComponent(messageId)}`;
      const preview = await get<Preview>(query);
      if (!preview.canApply) {
        const changed = preview.files.filter(file => file.conflict).map(file => shown(file.path)).join("、");
        setError(tf("这些文件在本轮之后又被改过，不能自动撤销：{0}", [changed])); setState("idle"); return;
      }
      const list = preview.files.map(file => `· ${shown(file.path)}${file.action === "delete" ? tr("（删除新建的文件）") : ""}`).join("\n");
      if (!window.confirm(`${tr("把这些文件恢复到本轮开始前的内容？")}\n${list}`)) { setState("idle"); return; }
      await post(`/api/sessions/${encodeURIComponent(sessionId)}/file-rewind`, { messageId, confirmed: true, revision: preview.revision });
      setState("undone");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason)); setState("idle");
    }
  };
  return <details className="xn-turn-changes" data-testid="turn-changes" data-state={state}>
    <summary>
      <FilePen size={14} aria-hidden="true" />
      <span className="xn-turn-changes__title">{tf("本轮改了 {0} 个文件", [changes.length])}</span>
      {added > 0 && <span className="xn-turn-changes__added">+{added}</span>}
      {removed > 0 && <span className="xn-turn-changes__removed">−{removed}</span>}
      <span className="xn-turn-changes__review">{tr("逐个审阅")}<ChevronRight size={13} className="xn-zc-chevron" aria-hidden="true" /></span>
      {canUndo && messageId && state !== "undone" && <button type="button" className="xn-turn-changes__undo" disabled={state === "working"}
        onClick={event => { event.preventDefault(); void undo(); }} data-testid="turn-changes-undo">
        <Undo2 size={13} aria-hidden="true" />{state === "working" ? tr("正在撤销…") : tr("撤销本轮修改")}</button>}
      {state === "undone" && <span className="xn-turn-changes__done" role="status">{tr("已撤销本轮的文件修改")}</span>}
    </summary>
    {error && <p className="xn-turn-changes__error" role="alert">{error}</p>}
    <ul className="xn-turn-changes__files">
      {changes.map(change => <li key={change.path}>
        <details>
          <summary>{(() => { const rel = shown(change.path), cut = rel.lastIndexOf("/");
            return <FileChip name={cut >= 0 ? rel.slice(cut + 1) : rel} dir={cut > 0 ? rel.slice(0, cut) : undefined} title={change.path} added={change.added} removed={change.removed} />; })()}</summary>
          {change.hunks.map((hunk, index) => <pre key={index} className="xn-turn-changes__hunk">
            {hunk.old.split("\n").filter((line, i, all) => line || i < all.length - 1).map((line, i) => hunk.old ? <span key={`o${i}`} className="xn-turn-changes__line--removed">- {line}{"\n"}</span> : null)}
            {hunk.new.split("\n").filter((line, i, all) => line || i < all.length - 1).map((line, i) => <span key={`n${i}`} className="xn-turn-changes__line--added">+ {line}{"\n"}</span>)}
          </pre>)}
        </details>
      </li>)}
    </ul>
  </details>;
}

export default TurnChanges;
