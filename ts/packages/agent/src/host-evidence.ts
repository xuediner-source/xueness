/**
 * Evidence the host can name when the model wrote no Evidence line.
 *
 * Models often skip the `Evidence: E1` footer (Spark wrote it in 3 of 24 SWE-bench runs),
 * so a turn whose checks really passed was shown as "not verified". When every tool call
 * succeeded, a command that ran successfully after the turn's last file change is real
 * evidence for the conclusion: the check ran against the final state. Read-only probes
 * (listing, printing, version flags, git status/log/diff) are not checks and never count.
 * The completion records `evidence_source: "host"`, so the UI can say the host chose it.
 */
import { isDict, pyJsonLoads } from "@xueness/contracts";
import type { Session } from "@xueness/sessions";
import { internalToolName } from "./tool-contract/names.ts";
import { shellWords, turnCalls } from "./tool-status.ts";

type Row = Record<string, unknown>;

const CHANGES = new Set(["edit", "write", "apply_patch"]);
const PROBES = new Set(["ls", "dir", "cat", "type", "more", "less", "head", "tail", "wc", "tree", "stat", "file", "echo", "printf", "pwd", "cd", "pushd", "popd",
  "where", "which", "whoami", "hostname", "find", "findstr", "grep", "rg", "select-string", "sls", "get-content", "gc", "get-childitem", "gci", "get-item", "gi",
  "test-path", "get-location", "gl", "write-output", "write-host", "get-command", "gcm", "resolve-path", "measure-object", "format-list", "format-table", "sort", "sort-object", "out-null"]);
const READ_ONLY_GIT = new Set(["status", "log", "diff", "show", "branch", "remote", "rev-parse", "ls-files", "blame"]);
const VERSION_FLAGS = new Set(["-v", "-V", "--version", "version", "-version"]);

/** True when one simple command (program + words) is only a look around, not a check. */
function probe(words: string[]): boolean {
  const [first, ...rest] = words;
  if (!first) return true;
  const program = first.split(/[\\/]/).at(-1)!.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, "");
  if (PROBES.has(program)) return true;
  if (program === "git") return READ_ONLY_GIT.has((rest.find((word) => !word.startsWith("-")) ?? "").toLowerCase());
  return rest.length > 0 && rest.every((word) => VERSION_FLAGS.has(word));
}

/** Whether any simple command in a chain (`;`, `&&`, `||`) is more than a probe. */
export function runsCheck(command: string): boolean {
  const segments: string[][] = [[]];
  for (const word of shellWords(command)) {
    if (word.op && [";", "&&", "||"].includes(word.text)) segments.push([]);
    else if (word.op) segments.at(-1)!.push("\0");
    else segments.at(-1)!.push(word.text);
  }
  // Only the words before the first pipe or redirection name the program and its operands.
  return segments.some((segment) => {
    const cut = segment.indexOf("\0");
    const words = (cut < 0 ? segment : segment.slice(0, cut)).filter((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
    return words.length > 0 && !probe(words);
  });
}

/** Successful checks after the last successful file change in the turn, newest last (at most 3). */
export function hostEvidence(session: Session, callIds: string[]): Row[] {
  const results = isDict(session.results) ? session.results : {};
  const calls = turnCalls(session);
  let lastChange = -1;
  callIds.forEach((cid, index) => {
    const fn = calls.get(cid)?.function;
    if (isDict(fn) && CHANGES.has(internalToolName(String(fn.name ?? ""))) && isDict(results[cid]) && (results[cid] as Row).ok === true) lastChange = index;
  });
  const evidence: Row[] = [];
  for (const cid of callIds.slice(lastChange + 1)) {
    const fn = calls.get(cid)?.function, result = results[cid];
    if (!isDict(fn) || internalToolName(String(fn.name ?? "")) !== "exec" || !isDict(result) || result.ok !== true || result.evidence_eligible === false) continue;
    let args: unknown = fn.arguments ?? "";
    try { if (typeof args === "string") args = pyJsonLoads(args); } catch { continue; }
    const command = isDict(args) && typeof args.command === "string" ? args.command
      : isDict(args) && Array.isArray(args.argv) ? args.argv.filter((word): word is string => typeof word === "string").join(" ") : "";
    if (!command || !runsCheck(command)) continue;
    evidence.push({ tool_call_id: cid, source: "host", observation: `命令成功：${command.replace(/\s+/g, " ").trim().slice(0, 200)}` });
  }
  return evidence.slice(-3);
}
