/**
 * Model-free shell preflight checks (`tool_judge.preflight`).
 *
 * Detects POSIX constructs that fail in Windows PowerShell 5.1 and checks whether direct `argv` executables or the
 * first command of a line exist on `PATH` (using `node:fs`, never spawning a subprocess and never probing host paths
 * outside the workspace). PowerShell lines are read by `parsePowerShell`, so values, blocks and quoted text are not
 * mistaken for commands. In doubt nothing is refused: the shell itself says what it does not know.
 */
import { statSync } from "node:fs";
import { delimiter, extname, isAbsolute, relative, resolve, sep, win32, posix } from "node:path";
import { parsePowerShell, type PsWord } from "@xueness/contracts";

type Row = Record<string, unknown>;

export interface ShellPreflightFailure {
  rule: "shell_dialect" | "path_program";
  code: string;
  message: string;
  userReason: string;
}

const DEFAULT_WIN_EXTS = [".com", ".exe", ".bat", ".cmd", ".ps1"];

/** Aliases and functions of Windows PowerShell 5.1 that have no hyphen in their name, and its keywords. */
const PS_BUILTINS = new Set((`break continue do else elseif exit filter for foreach function if in param return switch throw trap try until while
  % ? ac asnp cat cd cd.. cd\\ cfs chdir clc clear clhy cli clp cls clv cnsn compare copy cp cpi cpp curl cvpa dbp del diff dir dnsn ebp echo epal epcsv epsn erase etsn
  exsn fc fhx fl ft fw gal gbp gc gcb gci gcm gcs gdr ghy gi gin gjb gl gm gmo gp gps gpv group gsn gsnp gsv gtz gu gv gwmi h help history icm iex ihy ii
  importsystemmodules ipal ipcsv ipmo ipsn irm ise iwmi iwr kill lp ls man md measure mi mkdir more mount move mp mv nal ndr ni nmo npssc nsn nv ogv oh oss
  pause popd prompt ps pushd pwd r rbp rcjb rcsn rd rdr ren ri rjb rm rmdir rmo rni rnp rp rsn rsnp rujb rv rvpa rwmi sajb sal saps sasv sbp sc scb select set
  shcm si sl sleep sls sort sp spjb spps spsv start stz sujb sv swmi tabexpansion2 tee trcm type wget where wjb write
  describe context it should mock setup in inmodulescope aftereach afterall beforeeach beforeall`).split(/\s+/u));

const POSIX_BUILTINS = new Set([
  ".", ":", "[", "alias", "bg", "break", "builtin", "caller", "case", "cd", "command", "compgen",
  "complete", "continue", "declare", "dirs", "disown", "echo", "enable", "eval", "exec", "exit",
  "export", "false", "fc", "fg", "for", "function", "getopts", "hash", "help", "history", "if",
  "jobs", "kill", "let", "local", "logout", "mapfile", "popd", "printf", "pushd", "pwd", "read",
  "readonly", "return", "set", "shift", "shopt", "source", "suspend", "test", "then", "time",
  "times", "trap", "true", "type", "typeset", "ulimit", "umask", "unalias", "unset", "until",
  "wait", "while", "coproc", "select", "do", "done", "esac", "fi", "elif", "else", "in", "[[",
]);

/** zsh has these built in; commands run in Bash, which does not. */
const ZSH_ONLY = new Set(["print", "whence", "where", "autoload", "zstyle", "zmodload", "bindkey", "setopt", "unsetopt", "noglob", "nocorrect", "rehash", "vared", "zle", "compinit", "repeat"]);

function dialectFail(message: string): ShellPreflightFailure {
  return {
    rule: "shell_dialect",
    code: "shell_dialect_mismatch",
    message,
    userReason: "前置检查拦截：命令包含 Windows PowerShell 5.1 不支持的 Shell 语法或 Unix 别名参数。",
  };
}

/** Unix short-flag clusters, from each command's own flag letters and in their case: `-LiteralPath`, `-Encoding` or `-NoNewline` must not look like `-la` or `-n`. */
const UNIX_FLAGS: Record<string, { flags: RegExp; message: string }> = {
  ls: { flags: /^-[AaFRSdhilrst1]*[al][AaFRSdhilrst1]*$/, message: "PowerShell's 'ls' alias (Get-ChildItem) does not accept Unix flags like '-la' or '-l'. Use 'Get-ChildItem -Force' or the list/glob tools." },
  rm: { flags: /^-[dfiRrv]*(?:[rR]f|f[rR])[dfiRrv]*$/, message: "PowerShell's 'rm' alias (Remove-Item) does not accept '-rf'. Use 'Remove-Item -Recurse -Force' instead." },
  cp: { flags: /^-(?:rf|fr|Rf|fR|a|rp|ar)$/, message: "PowerShell's 'cp' alias (Copy-Item) does not accept Unix '-rf' or '-a'. Use 'Copy-Item -Recurse -Force' instead." },
  cat: { flags: /^-[AbeEstTuv]*n[AbeEstTuv]*$/, message: "PowerShell's 'cat' alias (Get-Content) does not support '-n' line numbering. Use the read tool instead." },
};
const plain = (word: PsWord): boolean => !word.quoted && !word.block;

/** Check Windows PowerShell 5.1 compatibility pitfalls (only when `shell === "powershell"`). */
export function checkShellDialect(command: string, shell: "posix" | "powershell"): ShellPreflightFailure | null {
  if (shell !== "powershell" || typeof command !== "string" || !command.trim()) return null;
  const parsed = parsePowerShell(command);
  if (parsed.chains.includes("&&")) {
    return dialectFail("PowerShell 5.1 does not support '&&' as a statement separator. Use ';' between commands or check '$LASTEXITCODE' explicitly.");
  }
  if (parsed.chains.includes("||")) {
    return dialectFail("PowerShell 5.1 does not support '||'. Use 'if ($LASTEXITCODE -ne 0) { ... }' or 'try { ... } catch { ... }' instead.");
  }
  if (parsed.redirects.some((target) => target.toLowerCase() === "/dev/null")) {
    return dialectFail("PowerShell has no '/dev/null'. Use '2>$null', '>$null', or '| Out-Null' instead.");
  }
  for (const { name, args } of parsed.commands) {
    if (name.quoted || name.dynamic && !name.text.includes("=")) continue;
    const lower = name.text.toLowerCase();
    if (lower === "export" && args[0] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(args[0].text) && !parsed.functions.has("export")) {
      return dialectFail("PowerShell does not support 'export VAR=value'. Use '$env:VAR = value' instead.");
    }
    if (args[0] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(name.text)) {
      return dialectFail(`PowerShell does not support inline POSIX env prefix '${name.text} ${args[0].text}'. Use '$env:NAME = value; ${args[0].text} ...' instead.`);
    }
    // After `--%` everything goes to the program as it is.
    if (!command.includes("--%")) for (const word of args) if (plain(word) && word.text.startsWith("<")) {
      return dialectFail(word.text.startsWith("<<") ? "PowerShell has no here-documents ('<<EOF'). Use the write tool for a file, or a here-string: @'...'@ | program." : "PowerShell does not support '<' for input. Use 'Get-Content -Raw file | program' instead.");
    }
    const unix = Object.hasOwn(UNIX_FLAGS, lower) ? UNIX_FLAGS[lower] : undefined;
    if (unix && args.some((word) => plain(word) && unix.flags.test(word.text))) return dialectFail(unix.message);
  }
  return null;
}

function envValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  if (env[key] !== undefined) return env[key];
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(env)) if (k.toLowerCase() === lower) return v;
  return undefined;
}

function isFileStat(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function executableExtensions(target: string, isWin: boolean, env: NodeJS.ProcessEnv): string[] {
  if (extname(target)) return [""];
  if (!isWin) return [""];
  const raw = envValue(env, "PATHEXT");
  const list = raw ? raw.split(";").map((item) => item.trim().toLowerCase()).filter(Boolean) : DEFAULT_WIN_EXTS;
  if (!list.includes(".ps1")) list.push(".ps1");
  return ["", ...list];
}

const PATH_CACHE_TTL_MS = 5_000;
const PATH_CACHE_MAX = 512;
const pathLookupCache = new Map<string, { found: boolean; expiresAt: number }>();

function existsInPath(commandName: string, isWin: boolean, env: NodeJS.ProcessEnv): boolean | null {
  const rawPath = envValue(env, "PATH") ?? "";
  const dirs = rawPath.split(delimiter).map((dir) => dir.trim()).filter(Boolean);
  if (!dirs.length) return null; // empty env in synthetic test -> fail open
  const rawPathext = isWin ? (envValue(env, "PATHEXT") ?? "") : "";
  const key = `${isWin ? "1" : "0"}\0${rawPath}\0${rawPathext}\0${isWin ? commandName.toLowerCase() : commandName}`;
  const now = Date.now();
  const cached = pathLookupCache.get(key);
  if (cached && cached.expiresAt > now) return cached.found;
  const exts = executableExtensions(commandName, isWin, env);
  const pathJoin = isWin ? win32.join : posix.join;
  let found = false;
  for (const dir of dirs) {
    for (const ext of exts) {
      if (isFileStat(pathJoin(dir, `${commandName}${ext}`))) { found = true; break; }
    }
    if (found) break;
  }
  if (pathLookupCache.size >= PATH_CACHE_MAX) {
    for (const [entryKey, entry] of pathLookupCache) if (entry.expiresAt <= now) pathLookupCache.delete(entryKey);
    if (pathLookupCache.size >= PATH_CACHE_MAX) {
      const oldest = pathLookupCache.keys().next().value;
      if (oldest !== undefined) pathLookupCache.delete(oldest);
    }
  }
  pathLookupCache.set(key, { found, expiresAt: now + PATH_CACHE_TTL_MS });
  return found;
}

/** The line looks for programs itself, or changes where they are found. */
const LOOKS_ITSELF = / \|\| |Get-Command\b|command\s+-v\b|\bwhich\b|\bwhere\.exe\b|\$env:PATH\b|\$\{env:PATH\}|export\s+PATH=|\bPATH=/iu;

/** The first thing a PowerShell line runs, when it is a program: no cmdlet, alias, function, block or value. */
function firstPowerShellProgram(command: string): string | null {
  const parsed = parsePowerShell(command), first = parsed.commands.reduce<(typeof parsed.commands)[number] | null>((early, next) => !early || next.at < early.at ? next : early, null);
  // What cannot be read to its end is PowerShell's to refuse; inside a block, a test or `try` may come first.
  if (!parsed.closed || !first?.top || first.name.dynamic || first.name.block) return null;
  const name = first.name.text, lower = name.toLowerCase();
  if (!name.trim() || PS_BUILTINS.has(lower) || parsed.functions.has(lower) || /^[a-z]:\\?$/u.test(lower) || /[*?<>"|[\]{}()=]/u.test(name)) return null;
  // `Get-Item`, `Import-PowerShellDataFile`, `Microsoft.PowerShell.Utility\Get-Date`.
  return /^(?:[\w.]+\\)?[a-z]+-[a-z0-9]+$/iu.test(name) ? null : name;
}

function firstPosixProgram(command: string): string | null {
  // The first line that runs something: blank lines, comments and a shebang come first in scripts.
  const statement = command.split(/\r?\n/).map((text) => text.trim()).find((text) => text !== "" && !text.startsWith("#")) ?? "";
  const line = statement.split(/[;|&]/)[0]?.trim() ?? "";
  if (/^[$&({@["'!]/.test(line) || (line.startsWith(".") && !/^\.[\\/]/.test(line))) return null;
  // `\ls` is `ls` without its alias; `~/x` is outside the workspace.
  const word = (line.split(/\s+/)[0] ?? "").replace(/^\\/u, "");
  if (!word || word.startsWith("~") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || /[$`*?{}[\]()<>"']/.test(word) || POSIX_BUILTINS.has(word)) return null;
  return word;
}

function withinWorkspace(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith("../") && !isAbsolute(rel));
}

/** Check direct `argv[0]` or the first simple command word in `command` on PATH or inside workspace. */
export function checkProgramOnPath(
  input: Row,
  options: { shell: "posix" | "powershell"; root: string; env: NodeJS.ProcessEnv; shellInitConfigured?: boolean },
): ShellPreflightFailure | null {
  if (options.shellInitConfigured) return null;
  const isWin = options.shell === "powershell" || process.platform === "win32";
  let target: string | null = null;
  if (Array.isArray(input.argv) && input.argv.length > 0 && typeof input.argv[0] === "string") {
    target = input.argv[0].trim();
  } else if (typeof input.command === "string") {
    target = LOOKS_ITSELF.test(input.command) ? null : options.shell === "powershell" ? firstPowerShellProgram(input.command) : firstPosixProgram(input.command);
  }
  // `~` is the person's own folder, outside the workspace.
  if (!target || target.startsWith("~")) return null;

  if (target.includes("/") || target.includes("\\")) {
    const rawCwd = typeof input.cwd === "string" ? input.cwd.trim() : "";
    const baseDir = rawCwd ? (isAbsolute(rawCwd) ? resolve(rawCwd) : resolve(options.root, rawCwd)) : options.root;
    const resolved = isAbsolute(target) ? resolve(target) : resolve(baseDir, target);
    // Security: never probe arbitrary host paths outside the workspace.
    if (!withinWorkspace(options.root, resolved)) return null;
    const exts = executableExtensions(target, isWin, options.env);
    if (exts.some((ext) => isFileStat(`${resolved}${ext}`))) return null;
    return {
      rule: "path_program",
      code: "command_not_found",
      message: `command not found in workspace: ${target}`,
      userReason: `前置检查拦截：工作区内未找到可执行文件「${target}」。`,
    };
  }

  // Bash on Windows has `ls`, `grep`, `sed` and the rest in folders of its own, which Windows' PATH does not name.
  if (options.shell === "posix" && process.platform === "win32" && !Array.isArray(input.argv)) return null;
  const found = existsInPath(target, isWin, options.env);
  if (found !== false) return null;
  if (!isWin && ZSH_ONLY.has(target)) return {
    rule: "path_program",
    code: "command_not_found",
    message: `'${target}' is built into zsh, and commands run in Bash here. Use what Bash has (printf, type, shopt), or run it with: zsh -c '…'`,
    userReason: `前置检查拦截：命令在 Bash 里运行，「${target}」只有 zsh 才有。`,
  };
  return {
    rule: "path_program",
    code: "command_not_found",
    message: `command not found on PATH: ${target}`,
    userReason: `前置检查拦截：当前 PATH 中找不到命令「${target}」。`,
  };
}
