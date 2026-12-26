/** Finite command checks for guarded mode. This is a prompt matcher, not an OS sandbox. */
import { matchCommandPrompt } from "./guarded-cmd.ts";
import { matchPosixLine } from "./guarded-posix.ts";
import { matchPowerShell } from "./guarded-powershell.ts";
import { matchProgram } from "./guarded-programs.ts";
import { UNREADABLE, UNSUPPORTED, firstMatch, type GuardedCommandResult, type GuardedShell, type Nested } from "./guarded-result.ts";

export type { GuardedCommandResult, GuardedShell } from "./guarded-result.ts";

export interface GuardedRequest {
  readonly tool: string;
  readonly kind: string;
  readonly subject: string;
  readonly subjectKind: string;
}

export interface GuardedPermission {
  readonly ruleId: string;
  readonly message: string;
}

/** A command inside a command inside a command: deeper than this nobody can tell what runs. */
const MAX_NESTING = 10;

function nestedAt(depth: number): Nested {
  return {
    line: (text, shell) => (depth >= MAX_NESTING ? UNREADABLE : read(text, shell, nestedAt(depth + 1))),
    program: (name, args) => (depth >= MAX_NESTING ? UNREADABLE : matchProgram(name, args, nestedAt(depth + 1))),
  };
}

/**
 * Separate arguments arrive as words in single quotes, after a `cd` when they run in another folder (engine-tools `execSubject`).
 * PowerShell alone would take the quoted program for a text. Double quotes are what a person writes for a text: `"Total: $n"`.
 */
const QUOTED_PROGRAM = /^(?:cd (?:'(?:[^']|'\\'')*'|[^\s']+) && )?(?='[^'])/u;

function read(line: string, shell: GuardedShell, nested: Nested): GuardedCommandResult {
  if (shell === "cmd") return matchCommandPrompt(line, nested);
  if (shell !== "powershell") return matchPosixLine(line, nested);
  const result = matchPowerShell(line, nested), quoted = result.status === "matched" ? null : QUOTED_PROGRAM.exec(line);
  return quoted ? firstMatch([matchPowerShell(`& ${line.slice(quoted[0].length)}`, nested), result]) : result;
}

/**
 * Inspect the actual exec subject (the command text, or shell-quoted argv joined by
 * engine-tools). The supported grammar is intentionally finite.
 */
export function matchGuardedCommand(command: string, shell: GuardedShell): GuardedCommandResult {
  return typeof command === "string" ? read(command, shell, nestedAt(0)) : UNSUPPORTED;
}

/** Callback for PermissionSettings.guarded; only a known match creates a prompt. */
export function guardedPermission(request: GuardedRequest, shell: GuardedShell): GuardedPermission | null {
  if (request.tool !== "exec" || request.kind !== "exec" || request.subjectKind !== "command") return null;
  const result = matchGuardedCommand(request.subject, shell);
  return result.status === "matched"
    ? { ruleId: result.ruleId, message: `guarded mode requires one-time approval for ${result.ruleId}` }
    : null;
}
