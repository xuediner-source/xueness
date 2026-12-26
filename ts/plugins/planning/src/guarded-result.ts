/** What the readers of guarded mode answer; there is one reader for each shell. */

export type GuardedShell = "posix" | "git-bash" | "powershell" | "cmd";
export type GuardedCommandResult =
  | { status: "matched"; ruleId: string }
  | { status: "notMatched" | "unsupported" };

export const MATCH = (ruleId: string): GuardedCommandResult => ({ status: "matched", ruleId: `guarded.${ruleId}` });
export const UNSUPPORTED: GuardedCommandResult = Object.freeze({ status: "unsupported" });
export const NOT_MATCHED: GuardedCommandResult = Object.freeze({ status: "notMatched" });
/** What runs is only known at run time, so the user decides. */
export const UNREADABLE = MATCH("unreadable");

/** One argument; `dynamic` when a part of it is only known at run time. */
export interface GuardedWord { readonly text: string; readonly dynamic: boolean }

/** Hands a command inside a command to the reader of its own shell. */
export interface Nested {
  line(text: string, shell: GuardedShell): GuardedCommandResult;
  program(name: string, args: readonly GuardedWord[]): GuardedCommandResult;
}

export const basename = (word: string): string => (word.split(/[\\/]/).at(-1) ?? "").replace(/\.(?:exe|cmd|bat|com)$/i, "").toLowerCase();
export const isGlob = (word: string): boolean => /\*|\?|\[/.test(word);
export const plainWords = (words: readonly string[]): GuardedWord[] => words.map((text) => ({ text, dynamic: false }));

/** The first match wins; without one, a part that could not be read stays visible in the answer. */
export function firstMatch(results: Iterable<GuardedCommandResult>): GuardedCommandResult {
  let unsupported = false;
  for (const result of results) {
    if (result.status === "matched") return result;
    if (result.status === "unsupported") unsupported = true;
  }
  return unsupported ? UNSUPPORTED : NOT_MATCHED;
}

const FETCH = new Set(["curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod", "start-bitstransfer", "aria2c"]);
const SAVES = /^(?:-o\w*|-out-?file|--output(?:-document)?|-destination)$/iu;

/** A file that the line fetches from the web and then starts. */
export function runsDownload(commands: readonly (readonly string[])[]): boolean {
  const saved = new Set<string>();
  for (const words of commands) {
    if (saved.size && words.some((word, i) => saved.has(fileName(word)) && (i === 0 || !FETCH.has(basename(words[0]!)) && STARTERS.test(basename(words[0]!))))) return true;
    if (FETCH.has(basename(words[0] ?? ""))) words.forEach((word, i) => { if (SAVES.test(word) && words[i + 1]) saved.add(fileName(words[i + 1]!)); });
  }
  return false;
}
const STARTERS = /^(?:sh|bash|zsh|dash|powershell|pwsh|cmd|start|saps|start-process|msiexec|node|python\d?|py|source|\.|exec|sudo|chmod)$/u;
const fileName = (word: string): string => (word.split(/[\\/]/u).at(-1) ?? "").toLowerCase();
