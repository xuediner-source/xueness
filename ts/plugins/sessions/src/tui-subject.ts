/**
 * What a permission dialog in the terminal shows of a command: its own lines, a
 * mark for every character that cannot be seen, and one page of a long one at a time.
 */
import type { TuiPermissionRequest } from "./tui-types.ts";

const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;
const PAGE = 14, LONG_LINE = 240, BLANK_RUN = 3;

const writeOut = (text: string): string => text
  .replace(HIDDEN, (char) => `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`)
  .replace(/[ \t]{24,}(?=\S)/gu, (gap) => ` ⟨${gap.length}⟩ `);

/** A lone carriage return also ends a line in PowerShell. */
function rows(subject: string, zh: boolean): string[] {
  const source = subject.replace(/\s+$/u, "").split(/\r\n|\n|\r/u), result: string[] = [];
  for (let i = 0; i < source.length; i += 1) {
    let end = i;
    while (end < source.length && !source[end]!.trim()) end += 1;
    if (end - i >= BLANK_RUN) { result.push(zh ? `⟨${end - i} 个空行⟩` : `⟨${end - i} blank lines⟩`); i = end - 1; continue; }
    const line = writeOut(source[i]!);
    for (let from = 0; from === 0 || from < line.length; from += LONG_LINE) result.push(line.slice(from, from + LONG_LINE));
  }
  return result;
}

/** The lines for one page. `last` is the number of the last page, for the keys that turn them. */
export function subjectPage(subject: string, page: number, zh: boolean): { lines: string[]; last: number } {
  const all = rows(subject, zh), label = zh ? "对象" : "Subject", last = Math.max(0, Math.ceil(all.length / PAGE) - 1), at = Math.min(page, last);
  if (all.length === 1) return { lines: [`${label}: ${all[0]!}`], last };
  const from = at * PAGE, lines = [`${label}:`, ...all.slice(from, from + PAGE).map((line) => `  ${line}`)];
  if (last) lines.push(zh ? `  第 ${from + 1}–${Math.min(all.length, from + PAGE)} 行，共 ${all.length} 行，按 PgUp / PgDn 翻页` : `  Lines ${from + 1}–${Math.min(all.length, from + PAGE)} of ${all.length}; PgUp / PgDn for the rest`);
  return { lines, last };
}

const REASONS: Record<string, string> = {
  approval_required: "要你批准才会运行",
  ask_rule: "你的规则要求每次确认",
  always_ask: "这类操作每次都要确认",
  remote_exec: "会在远程主机上运行，每次都要确认",
  plan_exit: "批准后离开计划模式，开始动手",
};

/** The host's reason is English; the Chinese interface says the same in Chinese. */
export function permissionReason(request: Pick<TuiPermissionRequest, "code" | "message">, zh: boolean): string {
  if (!zh) return request.message;
  if (request.code === "guarded") return `守护执行认出这是危险操作（${/guarded\.([\w-]+)/u.exec(request.message)?.[1] ?? request.message}），每次都要确认`;
  return REASONS[request.code] ?? request.message;
}
