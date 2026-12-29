/** Reads a POSIX shell line for guarded mode: every command it runs, also inside substitutions, wrappers and `bash -c`. */
import { flattenShell, type FlatCommand } from "@xueness/contracts";
import { SCRIPT_DELETE, isInterpreter, startsShell } from "./guarded-programs.ts";
import { MATCH, NOT_MATCHED, UNREADABLE, UNSUPPORTED, basename, firstMatch, isGlob, runsDownload, type GuardedCommandResult, type Nested } from "./guarded-result.ts";

const WEB = /\b(?:curl|wget|fetch|http|https|aria2c)\b/u;
const LOOP = /^shell control flow \((?:for|while|until)\)$/u;
const RAW_DISK = /^\/dev\/(?:sd|hd|vd|nvme|mmcblk|disk|rdisk|mapper\/)/u;

export function matchPosixLine(line: string, nested: Nested): GuardedCommandResult {
  const parsed = flattenShell(line), loops = parsed.unsafe.some((reason) => LOOP.test(reason));
  if (runsDownload(parsed.commands.map((command) => command.words))) return MATCH("run-downloaded");
  return firstMatch([
    ...parsed.commands.map((command) => one(command, line, loops, nested)),
    parsed.unsafe.length ? UNSUPPORTED : NOT_MATCHED,
  ]);
}

function one(command: FlatCommand, line: string, loops: boolean, nested: Nested): GuardedCommandResult {
  const { words, redirects } = command;
  if (redirects.some((redirect) => redirect.op.includes(">") && RAW_DISK.test(redirect.target ?? ""))) return MATCH("system-storage");
  if (!words.length) return command.assignments.length || redirects.length ? UNSUPPORTED : NOT_MATCHED;
  // A script written here and started later runs what its text says.
  const written = writtenScript(words, redirects.filter((redirect) => redirect.op.includes(">")).map((redirect) => redirect.target ?? ""));
  if (written) { const inside = nested.line(written, "posix"); if (inside.status === "matched") return inside; }
  const inner = unwrap(words);
  if (!inner) return UNSUPPORTED;
  const name = basename(inner[0]!), args = inner.slice(1), piped = basename(words[0]!) === "xargs";
  // The parser leaves out what a variable or a substitution stands for.
  if (!name) return UNREADABLE;
  if (["rm", "unlink", "rmdir"].includes(name) && (piped || (loops && args.includes("")))) return MATCH("remove-tree");
  if (name === "rm" && !args.some((arg) => /^-.*r/iu.test(arg)) && args.includes("") && args.filter((arg) => !arg.startsWith("-")).length === 1) return UNREADABLE;
  if (name === "eval") return args.join("").trim() ? nested.line(args.join(" "), "posix") : UNREADABLE;
  if ((name === "source" || name === ".") && args[0] === "") return UNREADABLE;
  if (startsShell(name) && !args.some((arg) => !arg.startsWith("-"))) {
    // The text of a here-document is read as commands of its own.
    if (redirects.some((redirect) => redirect.op.startsWith("<<"))) return NOT_MATCHED;
    return WEB.test(line) ? MATCH("run-downloaded") : simple(inner, nested);
  }
  if (isInterpreter(name) && SCRIPT_DELETE.test(line)) return MATCH("script-delete");
  if (name === "mv" && args.at(-1) === "/dev/null") return MATCH("file-wipe");
  return simple(inner, nested);
}

const SCRIPT_FILE = /\.(?:sh|bash|zsh|ksh|command|tool|scpt|applescript)$/iu;
/** The text that `echo` or `printf` puts into a script file, one command a line. */
function writtenScript(words: readonly string[], files: readonly string[]): string | null {
  if (!["echo", "printf"].includes(basename(words[0] ?? "")) || !files.some((file) => SCRIPT_FILE.test(file))) return null;
  return words.slice(1).join("\n").replaceAll("\\n", "\n");
}

/** One command after its wrappers are gone. */
function simple(words: string[], nested: Nested): GuardedCommandResult {
  const inner = unwrap(words), name = basename(inner?.[0] ?? "");
  if (!inner || !name) return UNSUPPORTED;
  const args = inner.slice(1);
  if (name === "rm") return matchRm(args);
  if (name === "find") return matchFind(args, nested);
  if (name === "rsync") return matchRsync(args);
  return nested.program(name, args.map((text) => ({ text, dynamic: text === "" })));
}

const POSIX_WRAPPERS = new Set(["env", "command", "doas", "nohup", "time", "nice", "timeout", "stdbuf", "xargs"]);
/** These start the command that follows them, without options of their own that matter here. */
const PLAIN_WRAPPERS = new Set(["exec", "builtin", "busybox", "setsid", "noglob", "nocorrect", "arch", "caffeinate"]);
/** Options of those that take a word of their own. */
const PLAIN_VALUES: Record<string, readonly string[]> = { caffeinate: ["-t", "-w"], exec: ["-a"], arch: ["-e", "-d"] };

/** Unwrap common, unambiguous wrapper commands (sudo, env, nice, timeout, stdbuf, xargs, etc.). */
function unwrap(input: string[]): string[] | null {
  let words = [...input];
  for (let depth = 0; depth < 8; depth += 1) {
    const name = basename(words[0] ?? "");
    if (PLAIN_WRAPPERS.has(name) && words.length > 1) {
      words = words.slice(1);
      while (words[0]?.startsWith("-")) { const option = words.shift()!; if (PLAIN_VALUES[name]?.includes(option)) words.shift(); }
      if (!words.length) return null;
      continue;
    }
    // zsh: `repeat 3 rm …` runs what follows the number.
    if (name === "repeat" && words.length > 2) { words = words.slice(2); continue; }
    if (name !== "sudo" && !POSIX_WRAPPERS.has(name)) return words;
    let i = 1;
    while (i < words.length && (words[i] ?? "").startsWith("-") && words[i] !== "--") {
      const opt = words[i++] ?? "";
      const rawKey = opt.split("=", 1)[0] ?? opt;
      const key = rawKey.startsWith("--") ? rawKey.toLowerCase() : rawKey;
      if (name === "command") {
        if (!/^-p+$/.test(opt)) return null;
      } else if (name === "nohup") {
        return null;
      } else if (name === "time") {
        if (["-p", "--portability", "-v", "--verbose", "-q", "--quiet", "-a", "--append"].includes(key)) continue;
        if (["-f", "--format", "-o", "--output"].includes(key)) { if (!opt.includes("=")) i += 1; }
        else return null;
      } else if (name === "nice") {
        if (key === "-n" || key === "--adjustment") { if (!opt.includes("=")) i += 1; }
        else if (/^(?:-n-?\d+|-\d+)$/.test(opt)) continue;
        else return null;
      } else if (name === "timeout") {
        if (["--preserve-status", "--foreground", "-v", "--verbose"].includes(key)) continue;
        if (["-s", "--signal", "-k", "--kill-after"].includes(key)) { if (!opt.includes("=")) i += 1; }
        else if (/^-[sk].+/.test(opt)) continue;
        else return null;
      } else if (name === "stdbuf") {
        if (["-i", "-o", "-e", "--input", "--output", "--error"].includes(key)) { if (!opt.includes("=")) i += 1; }
        else if (/^-[ioe].+/.test(opt)) continue;
        else return null;
      } else if (name === "doas") {
        if (["-L", "-n", "-s"].includes(key)) continue;
        if (["-C", "-u"].includes(key)) i += 1;
        else return null;
      } else if (name === "xargs") {
        if (["-0", "--null", "-r", "--no-run-if-empty", "-t", "--verbose", "-p", "--interactive", "-x", "--exit", "-o", "--open-tty"].includes(key)) continue;
        if (["-a", "--arg-file", "-d", "--delimiter", "-E", "-e", "--eof", "-I", "-i", "--replace", "-L", "--max-lines", "-l", "-n", "--max-args", "-P", "--max-procs", "-s", "--max-chars", "--process-slot-var"].includes(key)) {
          if (!opt.includes("=")) i += 1;
        } else if (/^-[adEeIiLlnsP].+/.test(opt)) continue;
        else return null;
      } else if (name === "env") {
        if (["-i", "--ignore-environment", "-0", "--null", "-v", "--debug"].includes(key)) continue;
        if (["-u", "--unset", "-C", "--chdir"].includes(key)) { if (!opt.includes("=")) i += 1; }
        else return null;
      } else {
        if (["-E", "--preserve-env", "-H", "--set-home", "-n", "--non-interactive", "-s", "--stdin", "-A", "--askpass", "-b", "--background", "-k", "--reset-timestamp"].includes(key)) continue;
        if (["-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt", "-C", "--close-from", "-T", "--command-timeout", "-D", "--chdir", "-R", "--chroot"].includes(key)) { if (!opt.includes("=")) i += 1; }
        else return null;
      }
      if (i > words.length) return null;
    }
    if (words[i] === "--") i += 1;
    if (name === "timeout") i += 1;
    words = words.slice(i);
    if (name === "sudo" || name === "env") while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? "")) words.shift();
    if (!words.length) return null;
  }
  return null;
}

function matchRm(args: string[]): GuardedCommandResult {
  let recursive = false;
  let targets = 0;
  let unsupported = false;
  let endOptions = false;
  for (const arg of args) {
    if (!endOptions && arg === "--") { endOptions = true; continue; }
    if (!endOptions && arg.startsWith("-") && arg !== "-") {
      if (arg.startsWith("--")) {
        if (["--recursive"].includes(arg)) recursive = true;
        else if (["--force", "--interactive", "--verbose", "--dir", "--help", "--version", "--one-file-system", "--preserve-root", "--no-preserve-root"].includes(arg)) continue;
        else unsupported = true;
      } else {
        for (const flag of arg.slice(1)) {
          if (flag === "r" || flag === "R") recursive = true;
          else if (!["f", "i", "I", "v", "d"].includes(flag)) unsupported = true;
        }
      }
      continue;
    }
    targets += 1;
    if (isGlob(arg)) targets += 1;
  }
  if (recursive || targets >= 2) return MATCH("remove-tree");
  return unsupported ? UNSUPPORTED : NOT_MATCHED;
}

const FIND_FLAGS = new Set("-H -L -P -O0 -O1 -O2 -O3 -depth -d -x -xdev -mount -ignore_readdir_race -noignore_readdir_race -daystart -follow -noleaf -true -false -empty -readable -writable -executable -print -print0 -ls -prune -quit -a -and -o -or -not ! ( ) ,".split(" "));
const FIND_VALUES = new Set("-D -f -name -iname -path -ipath -wholename -iwholename -regex -iregex -regextype -type -xtype -size -user -group -uid -gid -perm -links -inum -samefile -newer -anewer -cnewer -atime -ctime -mtime -amin -cmin -mmin -used -maxdepth -mindepth -printf -fprint -fprint0 -fls -files0-from".split(" "));
function matchFind(args: string[], nested: Nested): GuardedCommandResult {
  let expression = false;
  let unsupported = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!expression && !arg.startsWith("-") && !["!", "("].includes(arg)) continue;
    if (["-H", "-L", "-P", "-O0", "-O1", "-O2", "-O3", "-d", "-x"].includes(arg) && !expression) continue;
    if (["-D", "-f"].includes(arg) && !expression) { if (!args[++i]) return UNSUPPORTED; continue; }
    expression = true;
    if (arg === "-delete") return MATCH("find-delete");
    if (["-exec", "-execdir", "-ok", "-okdir"].includes(arg)) {
      const start = i + 1;
      let closed = false;
      while (++i < args.length) if (args[i] === ";" || (args[i] === "+" && args[i - 1] === "{}" && ["-exec", "-execdir"].includes(arg))) { closed = true; break; }
      if (!closed) return UNSUPPORTED;
      const innerWords = args.slice(start, i);
      const innerResult = innerWords.length ? simple(innerWords, nested) : UNSUPPORTED;
      if (innerResult.status === "matched") return innerResult;
      if (basename(unwrap(innerWords)?.[0] ?? "") === "rm" && innerWords.some((word) => word.includes("{}"))) return MATCH("find-delete");
      if (innerResult.status === "unsupported") unsupported = true;
    } else if (FIND_VALUES.has(arg) || /^-newer[acmBt][acmBt]$/.test(arg)) { if (!args[++i]) return UNSUPPORTED; }
    else if (!FIND_FLAGS.has(arg)) return UNSUPPORTED;
  }
  return unsupported ? UNSUPPORTED : NOT_MATCHED;
}

const RSYNC_DELETE = new Set(["--delete", "--del", "--delete-before", "--delete-during", "--delete-delay", "--delete-after", "--delete-excluded"]);
function matchRsync(args: string[]): GuardedCommandResult {
  const deletion = args.some((arg) => RSYNC_DELETE.has(arg));
  if (deletion && args.some((arg) => ["-n", "--dry-run"].includes(arg))) return NOT_MATCHED;
  if (deletion) return MATCH("rsync-delete");
  return args.some((arg) => arg.startsWith("-") && !["-a", "-r", "-v", "-q", "-z", "-h", "-P", "-p", "-t", "-g", "-o", "-D", "-l", "-H", "-A", "-X", "-u", "-c", "--archive", "--recursive", "--verbose", "--quiet", "--compress", "--progress", "--partial", "--checksum", "--update", "--numeric-ids", "--ignore-errors", "--force", "--help", "--version", "--dry-run"].includes(arg)) ? UNSUPPORTED : NOT_MATCHED;
}
