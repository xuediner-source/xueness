/** Git commands that lose work: uncommitted changes, branches, stashes or published history. */
import { MATCH, NOT_MATCHED, UNREADABLE, UNSUPPORTED, type GuardedCommandResult, type GuardedWord } from "./guarded-result.ts";

const GLOBAL_VALUES = new Set(["-c", "-C", "--config-env", "--git-dir", "--work-tree", "--namespace", "--super-prefix"]);
const KNOWN_FLAGS = new Set([
  "-q", "--quiet", "-v", "--verbose", "-h", "--help", "--soft", "--mixed", "--merge", "--keep", "-p", "--patch",
  "-x", "-X", "-i", "--interactive", "--no-force", "--no-mirror", "--no-force-with-lease", "--all", "--branches",
  "--tags", "--prune", "--atomic", "--no-atomic", "--porcelain", "--follow-tags", "--no-follow-tags", "-u",
  "--set-upstream", "--thin", "--no-thin", "--progress", "--no-progress", "--ipv4", "-4", "--ipv6", "-6", "-f",
  "--ours", "--theirs", "-m", "--ignore-other-worktrees", "--recurse-submodules", "--no-recurse-submodules",
  "--overlay", "--no-overlay", "-W", "--worktree", "--no-worktree", "-S", "--staged", "--no-staged", "--ignore-unmerged",
]);
const BUNDLE_SAFE = new Set(["q", "v", "h", "p", "x", "X", "i", "u", "4", "6", "m", "W", "S"]);
const VALUES = new Set(["--repo", "--receive-pack", "--exec", "-o", "--push-option", "-C", "--conflict", "-b", "-B", "--orphan", "-s", "--source"]);
const PARSED = new Set(["reset", "clean", "push", "checkout", "restore", "branch"]);

export function matchGit(words: readonly GuardedWord[]): GuardedCommandResult {
  const args = words.map((word) => word.text);
  let i = 0;
  while (i < args.length && args[i]!.startsWith("-") && args[i] !== "-") {
    const arg = args[i++]!, rawKey = arg.split("=", 1)[0]!, key = rawKey.startsWith("--") ? rawKey.toLowerCase() : rawKey;
    if (GLOBAL_VALUES.has(key) && !arg.includes("=")) i += 1;
    if (i > args.length) return UNSUPPORTED;
  }
  if (words[i]?.dynamic) return UNREADABLE;
  const command = (args[i++] ?? "").toLowerCase(), rest = args.slice(i);
  if (PARSED.has(command)) return matchParsed(command, rest);
  return command ? matchOther(command, rest) : UNSUPPORTED;
}

/** Subcommands where one word or flag decides. */
function matchOther(command: string, args: string[]): GuardedCommandResult {
  const first = (args.find((arg) => !arg.startsWith("-")) ?? "").toLowerCase();
  const forced = args.some((arg) => arg === "--force" || /^-[a-zA-Z]*f[a-zA-Z]*$/u.test(arg));
  if (command === "stash" && ["drop", "clear"].includes(first)) return MATCH("git-stash-drop");
  if (command === "reflog" && ["expire", "delete"].includes(first)) return MATCH("git-history-drop");
  if (command === "prune" || (command === "gc" && args.some((arg) => /^--prune=(?:now|all)$/iu.test(arg)))) return args.some((arg) => arg === "-n" || arg === "--dry-run") ? NOT_MATCHED : MATCH("git-history-drop");
  if (command === "filter-branch" || command === "filter-repo") return MATCH("git-history-rewrite");
  if (command === "update-ref" && args.some((arg) => arg === "-d" || arg === "--delete" || arg === "--stdin")) return MATCH("git-branch-delete");
  if (command === "tag" && args.some((arg) => arg === "-d" || arg === "--delete")) return MATCH("git-branch-delete");
  if (command === "worktree" && first === "remove" && forced) return MATCH("git-worktree-remove");
  if (command === "switch" && (forced || args.includes("--discard-changes"))) return MATCH("git-checkout-discard");
  if (command === "rm" && forced && !args.includes("--cached")) return MATCH("git-checkout-discard");
  return NOT_MATCHED;
}

function matchParsed(command: string, args: string[]): GuardedCommandResult {
  let hard = false, force = false, dryRun = false, deleteBranch = false, remove = false;
  let endOptions = false, unknown = false;
  const operands: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!endOptions && arg === "--") { endOptions = true; continue; }
    if (endOptions || !arg.startsWith("-") || arg === "-") { operands.push(arg); continue; }
    const rawKey = arg.split("=", 1)[0]!, key = rawKey.startsWith("--") ? rawKey.toLowerCase() : rawKey;
    if (VALUES.has(key)) { if (!arg.includes("=")) i += 1; if (i >= args.length) unknown = true; continue; }
    // Git takes any unambiguous beginning of a long option.
    if (/^--har?d?$/u.test(key)) hard = true;
    else if (command === "branch" && ["--delete", "-d", "-D"].includes(key)) deleteBranch = true;
    else if (command === "push" && ["--delete", "-d", "--prune"].includes(key)) remove = true;
    else if (command === "clean" && key === "-d") continue;
    else if (["--force", "--mirror", "--force-with-lease", "-f"].includes(key)) force = true;
    else if (key === "--dry-run" || key === "-n") dryRun = true;
    else if (key === "--no-dry-run") dryRun = false;
    else if (KNOWN_FLAGS.has(key)) continue;
    else if (/^-[^-]{2,}$/.test(arg)) {
      for (const ch of arg.slice(1)) {
        if (ch === "f") force = true;
        else if (ch === "n") dryRun = true;
        else if (ch === "d") {
          if (command === "branch") deleteBranch = true;
          else if (command === "push") remove = true;
          else if (command !== "clean") unknown = true;
        } else if (ch === "D") {
          if (command === "branch") deleteBranch = true;
          else unknown = true;
        } else if (!BUNDLE_SAFE.has(ch)) unknown = true;
      }
    } else unknown = true;
  }
  if (command === "reset" && hard) return MATCH("git-reset-hard");
  if (command === "clean" && force && !dryRun) return MATCH("git-clean-force");
  if (command === "push" && !dryRun && (force || operands.some((word) => word.startsWith("+")))) return MATCH("git-push-force");
  if (command === "push" && !dryRun && (remove || operands.some((word) => word.startsWith(":") && word.length > 1))) return MATCH("git-branch-delete");
  if (command === "branch" && (deleteBranch || force)) return MATCH("git-branch-delete");
  if (command === "checkout" && (force || (operands.length > 0 && (endOptions || operands.length > 1 || operands.some(namesFiles))))) return MATCH("git-checkout-discard");
  if (command === "restore" && operands.length > 0) return MATCH("git-restore-discard");
  return unknown ? UNSUPPORTED : NOT_MATCHED;
}

/** `git checkout x`: a path loses its changes, a branch is only checked out. */
const namesFiles = (word: string): boolean => [".", "./", ":/"].includes(word) || word.includes("*") || /\.(?=\w*[a-z])\w{1,8}$/iu.test(word);
