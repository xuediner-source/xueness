/** Reads a line of the Windows command prompt, usually what follows `cmd /c`. */
import { MATCH, NOT_MATCHED, UNREADABLE, basename, firstMatch, isGlob, plainWords, type GuardedCommandResult, type Nested } from "./guarded-result.ts";

/** The words of each command; quotes and `^` are removed and redirections left out. */
export function commandPromptWords(line: string): string[][] {
  const commands: string[][] = [[]];
  let word: string | null = null, quoted = false, target = false;
  const end = (): void => { if (word !== null && !target) commands.at(-1)!.push(word); if (word !== null) target = false; word = null; };
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i]!;
    if (c === '"') { quoted = !quoted; word ??= ""; continue; }
    if (!quoted && c === "^") { i += line[i + 1] === "\r" ? 2 : 1; const next = line[i]; if (next !== undefined && next !== "\n") word = (word ?? "") + next; continue; }
    if (!quoted && "&|()\n\r".includes(c)) { end(); target = false; if (commands.at(-1)!.length) commands.push([]); continue; }
    if (!quoted && (c === ">" || c === "<")) { if (word !== null && /^\d$/u.test(word)) word = null; end(); target = true; continue; }
    if (!quoted && (/\s/u.test(c) || ",;=".includes(c))) { end(); continue; }
    word = (word ?? "") + c;
  }
  end();
  return commands.filter((words) => words.length);
}

/** Words after which another command may start: `if exist x rd …`, `for … do del …`, `call …`. */
const LEADS = new Set(["if", "for", "else", "do", "call", "start"]);

export function matchCommandPrompt(line: string, nested: Nested): GuardedCommandResult {
  return firstMatch(commandPromptWords(line).flatMap((words) => {
    const lead = words[0]!.replace(/^@/u, "").toLowerCase();
    if (!LEADS.has(lead)) return [one(lead ? [words[0]!.replace(/^@/u, ""), ...words.slice(1)] : words.slice(1), nested)];
    // Only a match counts here, because most of these words are values and names of files.
    return words.map((_, i) => one(words.slice(i), nested)).filter((result) => result.status === "matched" && result !== UNREADABLE);
  }));
}

function one(words: string[], nested: Nested): GuardedCommandResult {
  const [head = "", ...args] = words;
  if (/^(?:%[^%]+%|![^!]+!)$/u.test(head)) return UNREADABLE;
  // `rd/s/q x` needs no space before the first switch.
  const slash = head.indexOf("/"), name = basename(slash > 0 ? head.slice(0, slash) : head), all = slash > 0 ? [head.slice(slash), ...args] : args;
  const switches = all.filter((arg) => arg.startsWith("/")).join("").toLowerCase(), targets = all.filter((arg) => !arg.startsWith("/"));
  if (name === "rd" || name === "rmdir") return switches.includes("/s") || targets.length > 1 ? MATCH("remove-tree") : NOT_MATCHED;
  if (name === "del" || name === "erase") return switches.includes("/s") || targets.length > 1 || targets.some(isGlob) ? MATCH("remove-tree") : NOT_MATCHED;
  return name ? nested.program(name, plainWords(all)) : NOT_MATCHED;
}
