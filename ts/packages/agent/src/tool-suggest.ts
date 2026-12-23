/** Names close to a tool the model asked for and that does not exist, best first. */
import { internalToolName, modelToolName } from "./tool-contract/names.ts";

const MAX_SUGGESTIONS = 3;
const squash = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** What other agents call these tools; a model trained on them reaches for the old name. */
const COMMON_ALIASES: Readonly<Record<string, string>> = {
  readfile: "read", openfile: "read", catfile: "read", viewfile: "read", view: "read",
  writefile: "write", createfile: "write", savefile: "write",
  editfile: "edit", strreplace: "edit", strreplaceeditor: "edit", replaceinfile: "edit", searchreplace: "edit", applydiff: "edit",
  runcommand: "exec", runterminalcmd: "exec", shell: "exec", executecommand: "exec", terminal: "exec", sh: "exec", cmd: "exec",
  listdir: "list", listfiles: "list", ls: "list", listdirectory: "list",
  searchfiles: "grep", codebasesearch: "grep", ripgrep: "grep", grepsearch: "grep", search: "grep",
  findfiles: "glob", filesearch: "glob",
  todolist: "todo_write", updateplan: "todo_write", askuser: "ask_user", askfollowupquestion: "ask_user",
};

function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let row = 1; row <= a.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= b.length; column += 1) {
      current[column] = Math.min(previous[column]! + 1, current[column - 1]! + 1, previous[column - 1]! + (a[row - 1] === b[column - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length]!;
}

/** `available` holds Xueness names; the answer uses the names this model sees. */
export function similarToolNames(asked: string, available: Iterable<string | null>, shown: (name: string) => string = modelToolName): string[] {
  const wanted = squash(asked);
  if (!wanted || asked.length > 80) return [];
  const limit = wanted.length <= 4 ? 1 : wanted.length <= 8 ? 2 : 3;
  const scored: { name: string; score: number }[] = [];
  for (const name of available) {
    if (!name || name === asked) continue;
    const names = [squash(name), squash(modelToolName(name))];
    if (internalToolName(COMMON_ALIASES[wanted] ?? "") === name || names.includes(wanted)) { scored.push({ name, score: 0 }); continue; }
    const near = Math.min(...names.map((candidate) => distance(wanted, candidate, limit)));
    if (near <= limit) scored.push({ name, score: near });
    else if (wanted.length >= 5 && names.some((candidate) => candidate.length >= 5 && (candidate.includes(wanted) || wanted.includes(candidate)))) scored.push({ name, score: limit + 1 });
  }
  return scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name)).slice(0, MAX_SUGGESTIONS).map((item) => shown(item.name));
}
