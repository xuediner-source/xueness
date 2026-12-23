import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, GitBranch, Plus } from "lucide-react";
import { t as tr, tf } from "../../i18n";
import { gitRequests, type GitOverview } from "./gitWorkbenchApi";
import type { GitWorkbench } from "./useGitWorkbench";

const SHOWN = 60;
type Row = { key: string; name: string; label: string; create: boolean; current: boolean; remote: boolean };

/** Branches to switch to, filtered as you type; a name that does not exist yet can be created from the same box. */
export function branchRows(overview: Pick<GitOverview, "branch" | "branches" | "remotes">, filter: string): Row[] {
  const text = filter.trim(), wanted = text.toLowerCase();
  const local = overview.branches.local.map((name): Row => ({ key: `l:${name}`, name, label: name, create: false, current: name === overview.branch, remote: false }));
  // `origin/topic` without a local `topic`: switching to it creates the local branch that follows it.
  const remote = overview.branches.remote.flatMap((full): Row[] => {
    const owner = overview.remotes.find((item) => full.startsWith(`${item}/`)), name = owner ? full.slice(owner.length + 1) : full;
    return overview.branches.local.includes(name) ? [] : [{ key: `r:${full}`, name, label: full, create: false, current: false, remote: true }];
  });
  const rows = [...local, ...remote].filter((row) => row.label.toLowerCase().includes(wanted)).slice(0, SHOWN);
  const taken = [...local, ...remote].some((row) => row.name === text);
  return text && !taken && /^[^\s~^:?*[\\]+$/u.test(text) ? [...rows, { key: "new", name: text, label: text, create: true, current: false, remote: false }] : rows;
}

export function BranchMenu({ sessionId, git, overview }: { sessionId: string; git: GitWorkbench; overview: GitOverview }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), list = useId();
  const rows = useMemo(() => branchRows(overview, filter), [overview, filter]);
  const close = (focus: boolean) => { setOpen(false); setFilter(""); setActive(0); if (focus) trigger.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) close(false); };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  useEffect(() => { if (open) document.getElementById(`${list}-${active}`)?.scrollIntoView({ block: "nearest" }); }, [active, open, list]);
  const choose = (row: Row | undefined) => {
    if (!row) return;
    close(true);
    if (row.current) return;
    void git.act("branch", () => gitRequests.branch(sessionId, row.name, row.create), () => row.create ? tf("已新建并切换到分支 {0}。", [row.name]) : tf("已切换到分支 {0}。", [row.name]));
  };
  return (
    <div className="xn-git-branch" ref={box}>
      <button ref={trigger} type="button" className="xn-git-branch__trigger" data-testid="git-branch" aria-haspopup="listbox" aria-expanded={open} disabled={!!git.busy} title={overview.branch ?? overview.head ?? undefined}
        onClick={() => open ? close(false) : setOpen(true)}>
        <GitBranch size={14} aria-hidden="true" />
        <span>{git.busy === "branch" ? tr("正在切换…") : overview.branch ?? tf("游离的 HEAD（{0}）", [overview.head?.slice(0, 7) ?? "—"])}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && <div className="xn-git-branch__menu" onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
        else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); if (rows.length) setActive((at) => (at + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length); }
        else if (event.key === "Enter") { event.preventDefault(); choose(rows[active]); }
        else if (event.key === "Tab") close(false);
      }}>
        <input autoFocus role="combobox" aria-expanded="true" aria-controls={list} aria-activedescendant={rows.length ? `${list}-${active}` : undefined} aria-label={tr("查找或新建分支")} placeholder={tr("查找或新建分支")} value={filter} spellCheck={false}
          onChange={(event) => { setFilter(event.target.value); setActive(0); }} />
        <ul id={list} role="listbox" aria-label={tr("分支")}>
          {rows.map((row, index) => (
            <li key={row.key} id={`${list}-${index}`} role="option" aria-selected={index === active} data-current={row.current || undefined}
              onPointerMove={() => setActive(index)} onPointerDown={(event) => event.preventDefault()} onClick={() => choose(row)}>
              {row.create ? <Plus size={13} aria-hidden="true" /> : row.current ? <Check size={13} aria-hidden="true" /> : <span aria-hidden="true" />}
              <span className="xn-git-branch__name">{row.create ? tf("从当前位置新建 {0}", [row.label]) : row.label}</span>
              {row.remote && <span className="xn-git-branch__note">{tr("远程")}</span>}
            </li>
          ))}
          {!rows.length && <li className="xn-git-branch__none" role="presentation">{filter.trim() ? tr("没有匹配的分支；分支名里不能有空格或特殊符号。") : tr("还没有分支。")}</li>}
        </ul>
      </div>}
    </div>
  );
}
