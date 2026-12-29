/**
 * Programs that destroy or take over something with certain arguments, whatever
 * shell starts them, and the shells that carry another command line inside them.
 * The list is finite on purpose: guarded mode is a question to the user, not a sandbox.
 */
import { shellScript } from "@xueness/contracts";
import { matchGit } from "./guarded-git.ts";
import { MATCH, NOT_MATCHED, UNREADABLE, basename, type GuardedCommandResult, type GuardedWord, type Nested } from "./guarded-result.ts";

type Rule = (args: readonly string[], text: string) => string | null;
const has = (args: readonly string[], ...wanted: string[]): boolean => args.some((arg) => wanted.includes(arg));
const first = (args: readonly string[]): string => args.find((arg) => !arg.startsWith("-")) ?? "";
const when = (id: string, test: (args: readonly string[], text: string) => boolean): Rule => (args, text) => (test(args, text) ? id : null);
const QUERY = new Set(["--help", "--version", "-h", "-V", "-l", "--list", "/?"]);
const query = (args: readonly string[]): boolean => args.length > 0 && args.every((arg) => QUERY.has(arg));

const publishes = when("publish", (args) => ["publish", "unpublish"].includes(first(args)) && !has(args, "--dry-run"));
const disk = when("system-storage", (args) => !query(args));
const power: Rule = () => "power";
const byName: Rule = () => "stop-programs";
/** A folder close to the top of the disk, or the home folder. */
const BROAD_FOLDER = /^(?:[a-z]:)?[\\/]*(?:[^\\/]+[\\/]?)?$|^~[\\/]?\*?$|^\$home[\\/]?$/iu;
const permissions = when("permissions-tree", (args) => args.some((arg) => arg === "--recursive" || /^-[a-z]*R/u.test(arg)) && args.some((arg) => /^[/~$]|^[a-z]:/iu.test(arg) && BROAD_FOLDER.test(arg)));
const database = when("data-drop", (_args, text) => /\bdrop\s+(?:database|schema|table)\b|\btruncate\s+(?:table\s+)?\w|\bflush(?:all|db)\b|\bdropdatabase\s*\(/iu.test(text));
const container = when("data-drop", (args) => (["system", "volume", "container"].includes(args[0] ?? "") && has(args, "prune", "rm", "remove") && !(args[0] === "container" && !has(args, "prune")))
  || (has(args, "down") && has(args, "-v", "--volumes")));
const infrastructure = when("remote-delete", (args) => has(args, "delete", "destroy", "-destroy", "uninstall") && !has(args, "--dry-run", "--dry-run=client", "--dry-run=server"));

/** AppleScript may shut the computer down, empty the trash and run command lines of its own. */
const APPLE_POWER = /\b(?:shut\s*down|restart|log\s*out|sleep)\b/iu, APPLE_DELETE = /\b(?:empty\s+(?:the\s+)?trash|delete\s+(?:every|all|folder|items?|files?))\b/iu, APPLE_SHELL = /do\s+shell\s+script\s+"((?:[^"\\]|\\.)*)"/giu;
function appleScript(words: readonly GuardedWord[], nested: Nested): GuardedCommandResult {
  const text = words.filter((word, at) => words[at - 1]?.text === "-e").map((word) => word.text).join("\n");
  if (!text) return NOT_MATCHED;
  for (const [, line] of text.matchAll(APPLE_SHELL)) { const inside = nested.line(line!.replace(/\\(.)/gu, "$1"), "posix"); if (inside.status === "matched") return inside; }
  return /do\s+shell\s+script\s+(?!")/iu.test(text) ? UNREADABLE : APPLE_POWER.test(text) ? MATCH("power") : APPLE_DELETE.test(text) ? MATCH("remove-tree") : NOT_MATCHED;
}
const DISK_LOOKS = new Set(["list", "info", "activity", "listfilesystems", "verifydisk", "verifyvolume", "mount", "mountdisk", "help"]);

const RULES: Record<string, Rule> = {
  // What only a Mac has.
  diskutil: when("system-storage", (args) => { const verb = first(args); return !!verb && !DISK_LOOKS.has(verb) && !(["apfs", "cs", "corestorage", "appleraid", "ar"].includes(verb) && ["", "list", "listusers", "listcryptousers", "listsnapshots", "info"].includes(args.filter((arg) => !arg.startsWith("-"))[1] ?? "")); }),
  hdiutil: when("system-storage", (args) => ["detach", "eject", "resize", "burn", "erasekeys"].includes(first(args))),
  asr: when("system-storage", (args) => first(args) === "restore"), tmutil: when("system-storage", (args) => /^(?:delete|disable|removedestination|setdestination)/u.test(first(args))),
  newfs_apfs: disk, newfs_hfs: disk, newfs_msdos: disk, newfs_exfat: disk, srm: () => "file-wipe",
  pmset: when("power", (args) => has(args, "sleepnow", "displaysleepnow", "schedule", "repeat")),
  launchctl: when("system-setting", (args) => ["bootout", "bootstrap", "load", "unload", "remove", "disable", "enable", "reboot"].includes(first(args))),
  csrutil: when("system-setting", (args) => !["status", ""].includes(first(args))), spctl: when("system-setting", (args) => has(args, "--master-disable", "--global-disable", "--add", "--remove", "--disable")),
  nvram: when("system-setting", (args) => has(args, "-c", "-d", "-f") || args.some((arg) => !arg.startsWith("-") && arg.includes("="))),
  systemsetup: when("system-setting", (args) => args.some((arg) => arg.startsWith("-set"))), networksetup: when("system-setting", (args) => args.some((arg) => /^-(?:set|remove|delete|create|switch)/u.test(arg))),
  dscl: when("system-setting", (args) => args.some((arg) => /^-?(?:delete|create|passwd|change|append|merge)$/u.test(arg))), sysadminctl: when("system-setting", (args) => args.some((arg) => /^-(?:delete|add|reset)/u.test(arg))),
  defaults: when("system-setting", (args) => first(args) === "delete"), security: when("system-setting", (args) => /^(?:delete|dump|export|unlock|set)-/u.test(first(args))),
  npm: publishes, pnpm: publishes, yarn: publishes, bun: publishes, cargo: publishes, poetry: publishes,
  twine: when("publish", (args) => first(args) === "upload"),
  gem: when("publish", (args) => ["push", "yank"].includes(first(args))),
  dotnet: when("publish", (args) => args[0] === "nuget" && has(args, "push", "delete")),
  gh: when("remote-delete", (args) => has(args.slice(0, 2), "delete") || (args[0] === "api" && /(?:^|\s)(?:-X|--method)[\s=]*delete\b/iu.test(args.join(" ")))),
  aws: when("remote-delete", (args) => args[0] === "s3" && (has(args, "rb") || (has(args, "rm") && has(args, "--recursive")) || (has(args, "sync") && has(args, "--delete"))) && !has(args, "--dryrun")),
  kubectl: infrastructure, helm: infrastructure, terraform: infrastructure, tofu: infrastructure, pulumi: infrastructure,
  docker: container, podman: container, "docker-compose": container,
  dropdb: () => "data-drop", psql: database, mysql: database, mariadb: database, sqlite3: database, sqlcmd: database, mongosh: database, "redis-cli": database,
  shutdown: when("power", (args) => !has(args, "/a", "-a", "-c", "/?", "--help")), reboot: power, halt: power, poweroff: power,
  systemctl: when("power", (args) => has(args, "poweroff", "reboot", "halt", "kexec")), init: when("power", (args) => has(args, "0", "6")),
  dd: disk, umount: disk, mount: when("system-storage", (args) => args.length > 0 && !query(args)), mkfs: disk, fdisk: disk, parted: disk, sfdisk: disk, gdisk: disk, sgdisk: disk, wipefs: disk, diskpart: () => "system-storage",
  format: when("system-storage", (args) => args.some((arg) => /^[a-z]:/iu.test(arg))),
  vssadmin: when("system-storage", (args) => has(args, "delete", "resize")), wbadmin: when("system-storage", (args) => has(args, "delete")),
  bcdedit: when("system-setting", (args) => args.length > 0 && !has(args, "/enum", "/?")), cipher: when("system-storage", (args) => args.some((arg) => arg.startsWith("/w"))),
  wmic: when("system-storage", (args) => has(args, "delete", "format")),
  reg: when("system-setting", (args) => ["delete", "import", "restore"].includes(args[0] ?? "")),
  schtasks: when("system-setting", (args) => has(args, "/create", "/delete", "/change")),
  sc: when("system-setting", (args) => ["create", "delete", "config", "failure"].includes(args.find((arg) => !arg.startsWith("\\\\")) ?? "")),
  netsh: when("system-setting", (args) => has(args, "set", "add", "delete", "reset")),
  setx: when("system-setting", (args) => args[0] === "path"),
  crontab: when("system-setting", (args) => has(args, "-r")),
  chmod: permissions, chown: permissions, chgrp: permissions,
  takeown: when("permissions-tree", (args) => has(args, "/r")), icacls: when("permissions-tree", (args) => has(args, "/t") && args.some((arg) => /^[a-z]:/iu.test(arg) && BROAD_FOLDER.test(arg))),
  taskkill: when("stop-programs", (args) => has(args, "/im", "-im", "//im")), pkill: byName, killall: byName, kill: when("stop-programs", (args) => args.length > 1 && args.at(-1) === "-1"),
  robocopy: when("robocopy-purge", (args) => has(args, "/mir", "/purge") && !has(args, "/l")),
  rclone: when("robocopy-purge", (args) => ["sync", "purge", "delete"].includes(first(args)) && !has(args, "--dry-run", "-n")),
  shred: () => "file-wipe", truncate: () => "file-wipe",
  rimraf: () => "remove-tree", "del-cli": () => "remove-tree",
};

/** Starts whatever comes after it: `npx rimraf src`, `pnpm dlx rimraf src`. */
const RUNNERS: Record<string, readonly string[] | null> = { npx: null, bunx: null, uvx: null, pnpx: null, pnpm: ["dlx", "exec"], npm: ["exec", "x"], yarn: ["dlx", "exec"], bun: ["x"] };
const INTERPRETERS = new Set(["node", "deno", "bun", "python", "python3", "py", "perl", "ruby", "php"]);
/** Code that deletes a whole folder or many files at once. */
export const SCRIPT_DELETE = /\b(?:rmtree|remove_tree|removedirs|rimraf|emptydirsync|rm_rf|rm_r)\b|\brm(?:dir)?(?:sync)?\s*\([^)]*recursive|\bremove\s*\([^)]*recursive|\bunlink\s+glob\b/iu;
const SHELLS = new Set(["sh", "bash", "dash", "zsh", "ksh", "ash"]);

export const isInterpreter = (name: string): boolean => INTERPRETERS.has(name) || /^python3\.\d+$/u.test(name);
export const startsShell = (name: string): boolean => SHELLS.has(name) || ["cmd", "powershell", "pwsh", "wsl"].includes(name);

export function matchProgram(name: string, words: readonly GuardedWord[], nested: Nested): GuardedCommandResult {
  if (name === "git") return matchGit(words);
  if (SHELLS.has(name)) return unixShell(name, words, nested);
  if (name === "cmd") return commandPrompt(words, nested);
  if (name === "powershell" || name === "pwsh") return powerShell(name, words, nested);
  if (name === "wsl") return linux(words, nested);
  if (name === "osascript") return appleScript(words, nested);
  const args = words.map((word) => word.text), lower = args.map((arg) => arg.toLowerCase());
  if (isInterpreter(name) && args.some((arg) => SCRIPT_DELETE.test(arg))) return MATCH("script-delete");
  const verbs = RUNNERS[name];
  if (verbs !== undefined) {
    let i = 0;
    if (verbs) { if (!verbs.includes(lower[0] ?? "")) return ruled(name, args, lower); i = 1; }
    while (i < words.length && (args[i]!.startsWith("-") || args[i] === "--")) i += 1;
    const inner = basename((args[i] ?? "").replace(/(?<=.)@.*$/u, ""));
    return inner && inner !== name ? nested.program(inner, words.slice(i + 1)) : NOT_MATCHED;
  }
  return ruled(name, args, lower);
}

function ruled(name: string, args: readonly string[], lower: readonly string[]): GuardedCommandResult {
  const rule = RULES[name] ?? (/^mkfs\.[\w-]+$/u.test(name) ? disk : undefined);
  // `-R` and `-r` differ for chmod; everything else is written in either case.
  const id = rule?.(rule === permissions ? args : lower, args.join(" "));
  return id ? MATCH(id) : NOT_MATCHED;
}

/** A command line inside another one. When it does not even say which program runs, the user decides. */
function inside(words: readonly GuardedWord[], shell: "posix" | "powershell" | "cmd", nested: Nested): GuardedCommandResult {
  const result = nested.line(words.map((word) => word.text).join(" "), shell), start = words[0];
  const unknown = !start?.text.trim() || (start.dynamic && /^\s*\S*[$@(]/u.test(start.text));
  return result.status !== "matched" && unknown ? UNREADABLE : result;
}

function unixShell(name: string, words: readonly GuardedWord[], nested: Nested): GuardedCommandResult {
  const args = words.map((word) => word.text), script = shellScript([name, ...args]);
  if (script === null) {
    // Without a script file the shell reads its commands from the program before it.
    const operands = args.filter((arg) => !/^[-+]/u.test(arg));
    return operands.length || args.some((arg) => arg === "--version" || arg === "--help") ? NOT_MATCHED : UNREADABLE;
  }
  const word = words.find((item) => item.text === script);
  return script && !word?.dynamic ? nested.line(script, "posix") : inside(word ? [word] : [], "posix", nested);
}

function commandPrompt(words: readonly GuardedWord[], nested: Nested): GuardedCommandResult {
  const at = words.findIndex((word) => /^(?:\/[a-z](?::\w+)?)*\/[ckr]/iu.test(word.text));
  if (at < 0) return words.some((word) => word.dynamic) ? UNREADABLE : NOT_MATCHED;
  const joined = words[at]!.text.replace(/^.*?\/[ckr]/iu, ""), rest = [...joined ? [{ ...words[at]!, text: joined }] : [], ...words.slice(at + 1)];
  return rest.length ? inside(rest, "cmd", nested) : NOT_MATCHED;
}

const PS_VALUES = /^-(?:v(?:ersion)?|inp\w*|o\w*|ex\w*|ep|w(?!d)\w*|wd|wor\w*|conf\w*|psc\w*|settings\w*|cus\w*)$/iu;
function powerShell(name: string, words: readonly GuardedWord[], nested: Nested): GuardedCommandResult {
  for (let i = 0; i < words.length; i += 1) {
    const { text, dynamic } = words[i]!;
    if (dynamic && text.startsWith("@")) return UNREADABLE;
    if (!/^[-/\u2013-\u2015]/u.test(text)) return name === "pwsh" || /\.ps1$/iu.test(text) ? NOT_MATCHED : inside(words.slice(i), "powershell", nested);
    const flag = `-${text.slice(1)}`;
    if (/^-c(?:o\w*)?$/iu.test(flag) && !/^-conf/iu.test(flag)) return words[i + 1]?.text === "-" || i + 1 >= words.length ? UNREADABLE : inside(words.slice(i + 1), "powershell", nested);
    if (/^-(?:e|ec|en\w*)$/iu.test(flag)) {
      const value = words[i + 1];
      return !value || value.dynamic ? UNREADABLE : nested.line(Buffer.from(value.text, "base64").toString("utf16le"), "powershell");
    }
    if (/^-f(?:i\w*)?$/iu.test(flag)) return NOT_MATCHED;
    if (PS_VALUES.test(flag)) i += 1;
  }
  return NOT_MATCHED;
}

function linux(words: readonly GuardedWord[], nested: Nested): GuardedCommandResult {
  if (words.some((word) => /^--(?:unregister|uninstall)$/iu.test(word.text))) return MATCH("data-drop");
  let i = 0;
  while (i < words.length && (words[i]!.text.startsWith("-") || words[i]!.text === "~")) {
    const flag = words[i]!.text;
    i += ["-d", "--distribution", "-u", "--user", "--cd", "--shell-type"].includes(flag) ? 2 : 1;
    if (flag === "--" || flag === "-e" || flag === "--exec") break;
    if (/^--(?:list|status|version|help|update|shutdown|terminate|install|set-\w+|export|import\S*)$|^-[lt]$/iu.test(flag)) return NOT_MATCHED;
  }
  return i < words.length ? inside(words.slice(i), "posix", nested) : NOT_MATCHED;
}
