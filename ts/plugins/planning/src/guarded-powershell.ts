/** Reads a PowerShell line for guarded mode: cmdlets that delete or change the system, .NET calls, and the programs a line starts. */
import { parsePowerShell, type PsCall, type PsCommand, type PsWord } from "@xueness/contracts";
import { MATCH, NOT_MATCHED, UNREADABLE, UNSUPPORTED, basename, firstMatch, isGlob, runsDownload, type GuardedCommandResult, type GuardedWord, type Nested } from "./guarded-result.ts";

const ALIASES: Record<string, string> = {
  ri: "remove-item", rm: "remove-item", del: "remove-item", erase: "remove-item", rd: "remove-item", rmdir: "remove-item",
  clc: "clear-content", cli: "clear-item", rp: "remove-itemproperty", iex: "invoke-expression", saps: "start-process", start: "start-process",
  spps: "stop-process", kill: "stop-process", nal: "new-alias", sal: "set-alias", iwmi: "invoke-wmimethod",
};
/** Cmdlets that ask whatever their parameters are. */
const CMDLETS: Record<string, string> = {
  "clear-disk": "powershell-clear-disk", "format-volume": "powershell-format-volume", "initialize-disk": "powershell-initialize-disk", "remove-partition": "powershell-remove-partition",
  "stop-computer": "power", "restart-computer": "power", "clear-recyclebin": "empty-recycle-bin", "publish-module": "publish", "publish-script": "publish",
  "new-service": "system-setting", "remove-service": "system-setting", "register-scheduledtask": "system-setting", "unregister-scheduledtask": "system-setting",
  "set-mppreference": "system-setting", "add-mppreference": "system-setting", "disable-computerrestore": "system-setting", "set-netfirewallprofile": "system-setting",
  "new-netfirewallrule": "system-setting", "remove-netfirewallrule": "system-setting", "remove-localuser": "system-setting", "new-localuser": "system-setting", "add-localgroupmember": "system-setting",
};
const REMOVE_VALUES = ["path", "literalpath", "include", "exclude", "filter", "stream", "credential", "erroraction", "warningaction", "informationaction", "errorvariable", "warningvariable", "informationvariable", "outvariable", "outbuffer", "pipelinevariable"];
const REMOVE_SWITCHES = ["force", "recurse", "whatif", "confirm", "verbose", "debug", "usetransaction"];
const SHORT: Record<string, string> = { pspath: "literalpath", lp: "literalpath", ea: "erroraction", wa: "warningaction", infa: "informationaction", ev: "errorvariable", wv: "warningvariable", iv: "informationvariable", ov: "outvariable", ob: "outbuffer", pv: "pipelinevariable", wi: "whatif", cf: "confirm", vb: "verbose", db: "debug" };
const WEB = /\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget|downloadstring|downloadfile|downloaddata|start-bitstransfer)\b/iu;

/** The value alone is a variable or a subexpression, so nothing says what it names. */
const opaque = (word: PsWord): boolean => word.dynamic && /^(?:\$\{?[\p{L}\p{N}_:?^$ ]+\}?(?:\.[\p{L}\p{N}_]+|\[[^\]]*\])*|\$?\(\)|@\(\)|@[\p{L}\p{N}_:]+)$/u.test(word.text);
const each = (word: PsWord): readonly PsWord[] => word.items ?? [word];

/** The program a word names, or null when that is only known at run time. */
function programOf(word: PsWord): string | null {
  const tail = word.text.split(/[\\/]/u).at(-1) ?? "";
  return !tail || (word.dynamic && /[$()@]/u.test(tail)) ? null : basename(tail);
}

export function matchPowerShell(line: string, nested: Nested): GuardedCommandResult {
  const parsed = parsePowerShell(line);
  if (runsDownload(parsed.commands.map((command) => [command.name.text, ...command.args.flatMap(each).map((word) => word.text)]))) return MATCH("run-downloaded");
  return firstMatch([
    ...parsed.commands.map((command) => one(command, line, nested)),
    ...parsed.calls.map((call) => called(call, nested)),
    parsed.closed ? NOT_MATCHED : UNSUPPORTED,
  ]);
}

function one(command: PsCommand, line: string, nested: Nested): GuardedCommandResult {
  const found = programOf(command.name);
  if (found === null) return UNREADABLE;
  const name = ALIASES[found] ?? found, words = command.args.flatMap(each);
  if (name === "remove-item") return removeItem(command);
  if (name === "clear-content" || name === "clear-item") return clearContent(command);
  if (name === "invoke-expression") {
    const text = words.find((word) => !/^-c(?:o\w*)?$/iu.test(word.text));
    if (text && !text.dynamic) return nested.line(text.text, "powershell");
    return WEB.test(line) ? MATCH("run-downloaded") : UNREADABLE;
  }
  if (name === "start-process") return startProcess(command.args, nested);
  if (name === "stop-process") return command.piped || words.some((word) => /^-(?:n|pr|in)\w*$/iu.test(word.text)) ? MATCH("stop-programs") : NOT_MATCHED;
  if (name === "set-executionpolicy") return words.some((word) => /^process$/iu.test(word.text)) ? NOT_MATCHED : MATCH("system-setting");
  if (name === "remove-itemproperty") return words.some((word) => REGISTRY.test(word.text)) ? MATCH("system-setting") : NOT_MATCHED;
  if (name === "set-alias" || name === "new-alias") return words.some((word) => ["remove-item", "invoke-expression"].includes(ALIASES[word.text.toLowerCase()] ?? word.text.toLowerCase())) ? UNREADABLE : NOT_MATCHED;
  if (name === "invoke-wmimethod" || name === "invoke-cimmethod") return words.some((word) => /win32_process/iu.test(word.text)) ? UNREADABLE : NOT_MATCHED;
  if (CMDLETS[name]) return words.some((word) => /^-wh/iu.test(word.text)) ? NOT_MATCHED : MATCH(CMDLETS[name]!);
  // `sc` is Set-Content here; the program needs its full name.
  if (name === "sc" && !/\.exe$/iu.test(command.name.text)) return NOT_MATCHED;
  // Text that is piped into a shell without a script is what the shell runs.
  if (command.piped && !words.length && ["powershell", "pwsh", "cmd", "bash", "sh"].includes(name)) return WEB.test(line) ? MATCH("run-downloaded") : UNREADABLE;
  return nested.program(name, words);
}

/** PowerShell takes any unambiguous beginning of a parameter name. */
function parameter(key: string): string | null {
  if (SHORT[key]) return SHORT[key]!;
  const all = [...REMOVE_VALUES, ...REMOVE_SWITCHES];
  return all.find((name) => name === key) ?? all.find((name) => name.startsWith(key)) ?? null;
}

const REGISTRY = /^(?:hk(?:lm|cu|cr|u|cc)|(?:microsoft\.powershell\.core\\)?registry:):/iu;
const HARMLESS_DRIVE = /^(?:env|variable|function|alias):/iu;

/** Remove-Item: a whole tree, several files, a pattern, or a target nobody can name in advance. */
function removeItem(command: PsCommand): GuardedCommandResult {
  const paths: PsWord[] = [];
  let recurse = false, literal = false, unknown = false;
  for (let i = 0; i < command.args.length; i += 1) {
    const arg = command.args[i]!;
    if (arg.dynamic && !arg.quoted && arg.text.startsWith("@")) return UNREADABLE;
    if (arg.quoted || !/^-[a-z?]/iu.test(arg.text)) { paths.push(...each(arg)); continue; }
    const [key = "", inline] = arg.text.slice(1).toLowerCase().split(/:(.*)/su, 2), name = parameter(key);
    if (name === "whatif") { if (inline !== "$false") return NOT_MATCHED; }
    // `rm -rf` is refused by Windows PowerShell, but what it means is clear.
    else if (name === "recurse" || /^(?=.*r)[rfiv]+$/u.test(key)) recurse = inline !== "$false";
    else if (name && REMOVE_SWITCHES.includes(name)) continue;
    else if (name) {
      const value = inline ? { ...arg, text: arg.text.slice(key.length + 2) } : command.args[i += 1];
      if (name === "path" || name === "literalpath") { if (value) paths.push(...each(value)); literal ||= name === "literalpath"; }
    } else unknown = true;
  }
  const targets = paths.filter((path) => !HARMLESS_DRIVE.test(path.text));
  if (paths.length && !targets.length) return NOT_MATCHED;
  if (targets.some((path) => REGISTRY.test(path.text))) return MATCH("system-setting");
  if (recurse || targets.length > 1 || command.repeated || (command.piped && !targets.length) || (!literal && targets.some((path) => isGlob(path.text)))) return MATCH("powershell-remove-tree");
  if (targets.some(opaque)) return UNREADABLE;
  return unknown || !targets.length ? UNSUPPORTED : NOT_MATCHED;
}

function clearContent(command: PsCommand): GuardedCommandResult {
  const targets = command.args.flatMap(each).filter((word) => word.quoted || !/^-[a-z]/iu.test(word.text));
  return command.piped || command.repeated || targets.length > 1 || targets.some((word) => isGlob(word.text)) ? MATCH("file-wipe") : NOT_MATCHED;
}

/** `Start-Process git -ArgumentList 'reset','--hard'` runs the same as the line it stands for. */
function startProcess(args: readonly PsWord[], nested: Nested): GuardedCommandResult {
  let file: PsWord | null = null, list: readonly PsWord[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!, flag = !arg.quoted && /^-[a-z]/iu.test(arg.text) ? arg.text.toLowerCase() : "";
    if (!flag) { if (!file) file = arg; else if (!list.length) list = each(arg); continue; }
    if (/^-(?:wait|nonewwindow|passthru|loaduserprofile|usenewenvironment|whatif|confirm)/u.test(flag)) continue;
    const value = args[i += 1];
    if (!value) break;
    if (/^-verb$/u.test(flag) && /^runas/iu.test(value.text)) return MATCH("elevated");
    if (/^-f/u.test(flag)) file = value;
    else if (/^-a/u.test(flag)) list = each(value);
  }
  if (!file) return NOT_MATCHED;
  const name = programOf(file);
  if (name === null) return UNREADABLE;
  // One string may hold several arguments; `cmd` and `powershell` read it as text anyway.
  const words = list.flatMap((word): GuardedWord[] => (word.dynamic ? [word] : word.text.split(/\s+/u).filter(Boolean).map((text) => ({ text: text.replace(/^["']|["']$/gu, ""), dynamic: false }))));
  return ALIASES[name] || name.includes("-") ? NOT_MATCHED : nested.program(name, words);
}

/** Calls such as `[IO.Directory]::Delete('src', $true)` and `$_.Delete()` over a list. */
function called(call: PsCall, nested: Nested): GuardedCommandResult {
  const member = call.member.toLowerCase(), type = (call.type ?? "").toLowerCase().replace(/^system\./u, "");
  if (member === "deletedirectory") return MATCH("powershell-remove-tree");
  if (member === "delete" || member === "deletefile") return call.repeated || (type !== "io.file" && /\$true/iu.test(call.args)) ? MATCH("powershell-remove-tree") : NOT_MATCHED;
  const text = /^\s*'((?:[^']|'')*)'\s*$|^\s*"([^"$`]*)"\s*$/u.exec(call.args), code = text?.[1]?.replaceAll("''", "'") ?? text?.[2];
  if ((member === "create" && /(?:^|\.)scriptblock$/u.test(type)) || ["newscriptblock", "invokescript", "addscript"].includes(member)) return code === undefined ? UNREADABLE : nested.line(code, "powershell");
  if (member === "start" && /diagnostics\.process$/u.test(type)) return UNREADABLE;
  return NOT_MATCHED;
}
