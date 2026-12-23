import React, { useEffect, useMemo, useState } from "react";
import { t as tr, tf } from "../../i18n";
import "../files/diffView.css";
import { gitErrorText } from "./gitMessages";
import { parsePatch } from "./gitPatch";
import type { Patch } from "./gitWorkbenchApi";

const FIRST_LINES = 600;

/** Loads one file's patch when it is opened, and again when `version` says that the file changed. */
export function PatchView({ path, version, load }: { path: string; version: string; load: (signal: AbortSignal) => Promise<Patch> }): React.JSX.Element {
  const [state, setState] = useState<{ patch: Patch | null; error: string }>({ patch: null, error: "" });
  const [all, setAll] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    load(request.signal).then(
      (patch) => { if (!request.signal.aborted) setState({ patch, error: "" }); },
      (error) => { if (!request.signal.aborted) setState({ patch: null, error: gitErrorText(error) }); },
    );
    return () => request.abort();
    // `load` is a new closure on every render; the path and the version say when its answer changes.
  }, [path, version]);
  const parsed = useMemo(() => state.patch ? parsePatch(state.patch.patch) : null, [state.patch]);
  if (state.error) return <p className="xn-git-patch__note" role="alert">{state.error}</p>;
  if (!parsed) return <p className="xn-git-patch__note" role="status">{tr("正在读取差异…")}</p>;
  if (parsed.binary) return <p className="xn-git-patch__note">{tr("二进制文件，不显示内容。")}</p>;
  if (!parsed.hunks.length) return <p className="xn-git-patch__note">{tr("内容没有变化，只改了文件名、权限或换行符。")}</p>;
  let left = all ? Infinity : FIRST_LINES;
  const total = parsed.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
  return (
    <div className="xn-git-patch">
      <div className="xn-unified-diff" tabIndex={0} role="region" aria-label={tf("{0} 的差异", [path])}>
        <table>
          <tbody>
            {parsed.hunks.map((hunk, index) => {
              const lines = hunk.lines.slice(0, Math.max(0, left));
              left -= hunk.lines.length;
              if (!lines.length) return null;
              return (
                <React.Fragment key={index}>
                  {(index > 0 || hunk.heading) && <tr className="xn-git-patch__hunk"><td colSpan={4}>{hunk.heading || "⋯"}</td></tr>}
                  {lines.map((line, at) => (
                    <tr key={at} className={`xn-diff-line xn-diff-line--${line.kind}`} data-diff-line={line.kind}>
                      <td className="xn-diff-line__number">{line.oldLine ?? ""}</td>
                      <td className="xn-diff-line__number">{line.newLine ?? ""}</td>
                      <td className="xn-diff-line__marker">{line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " "}</td>
                      <td className="xn-diff-line__text"><code>{line.text || " "}</code></td>
                    </tr>
                  ))}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {!all && total > FIRST_LINES && <button type="button" className="xn-git-link" onClick={() => setAll(true)}>{tf("显示全部 {0} 行", [total])}</button>}
      {state.patch?.truncated && <p className="xn-git-patch__note">{tr("差异太长，只读取了前面一部分。")}</p>}
    </div>
  );
}
