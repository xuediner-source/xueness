/**
 * The parts of a settled roleplay reply that a chat presentation asks for: the narrative, a scene-state panel
 * and reply suggestions. A reply that does not clearly have a part keeps it in the narrative, and a
 * suggestions heading without exactly three numbered options leaves the reply whole.
 */
export type RoleplayReplyFormat = { statusPanel: boolean; suggestions: boolean };
export type RoleplayReplyParts = { body: string; status?: string; suggestions: string[] };

const SUGGESTIONS = /^#{1,6}\s*(?:可选回复|Reply options)\s*[:：]?\s*$/iu;
const STATUS = /^(?:#{1,6}\s*(?:查看)?(?:状态栏|Status panel)(?:\s*[·:：].*)?|\*\*(?:查看)?(?:状态栏|Status panel)(?:\s*[·:：][^*]+)?\*\*)\s*$/iu;
/** SillyTavern cards often wrap their panel in `<StatusBlocks><details><summary>查看状态栏</summary>…`. */
const WRAPPER = /^<\/?(?:StatusBlocks|details|p)\s*>$/iu;
const SUMMARY = /^<summary>[\s\S]*?(?:<\/summary>)?$/iu;
const CLOCK = /(?:[01]\d|2[0-3]):[0-5]\d/;

function trimmed(lines: readonly string[]): string {
  const result = [...lines];
  while (result.length && !result[0]!.trim()) result.shift();
  while (result.length && (!result.at(-1)!.trim() || result.at(-1)!.trim() === '---')) result.pop();
  return result.join('\n').trim();
}

/** The panel without the card's bare HTML wrapper, which the chat's Markdown would show as text. */
function unwrapped(lines: readonly string[]): string[] {
  const out: string[] = [];
  let inSummary = false;
  for (const line of lines) {
    const text = line.trim();
    if (inSummary) { if (/<\/summary>\s*$/iu.test(text)) inSummary = false; continue; }
    if (WRAPPER.test(text)) continue;
    if (SUMMARY.test(text)) { inSummary = !/<\/summary>\s*$/iu.test(text); continue; }
    out.push(line);
  }
  return out;
}

/** Where the panel starts: a `<StatusBlocks>` wrapper, its own heading (the last one), or a bold time line shortly followed by intelligence. */
function statusStart(lines: readonly string[]): { index: number; heading: boolean } | null {
  for (let index = lines.length - 1; index >= 0; index -= 1) if (/^<StatusBlocks\s*>$/iu.test(lines[index]!.trim())) return { index, heading: true };
  for (let index = lines.length - 1; index >= 0; index -= 1) if (STATUS.test(lines[index]!.trim())) return { index, heading: true };
  for (let index = Math.max(0, lines.length - 40); index < lines.length; index += 1) {
    const line = lines[index]!.trim();
    if (!CLOCK.test(line) || !(line.startsWith('**') || line.startsWith('时间'))) continue;
    if (/情报/u.test(lines.slice(index + 1, index + 9).join('\n'))) return { index, heading: false };
  }
  return null;
}

/**
 * Roleplay text as chat platforms show it: every line break is kept (cards lay out panels one field per line),
 * and `**姓名：**沈砚` stays bold. CommonMark does not close emphasis that ends in punctuation right before a
 * letter, which is how CJK labels are usually written, so that punctuation moves just outside the markers.
 */
export function roleplayMarkdown(text: string): string {
  let fenced = false;
  return text.replace(/\r\n/g, '\n').split('\n').map((line, index, lines) => {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) return line;
    const bold = line.replace(/\*\*([^*\n]*?[^\s*])([：:，,。、；;！!？?）)】」』])\*\*(?=[^\s*\p{P}])/gu, '**$1**$2');
    const next = lines[index + 1];
    return next !== undefined && bold.trim() && next.trim() ? `${bold.trimEnd()}  ` : bold;
  }).join('\n');
}

export function parseRoleplayReply(text: string, format: RoleplayReplyFormat): RoleplayReplyParts {
  const source = text.replace(/\r\n/g, '\n');
  const lines = source.split('\n');
  const at = format.suggestions ? lines.findIndex(line => SUGGESTIONS.test(line.trim())) : -1;
  const suggestions: string[] = [];
  if (at >= 0) {
    for (const line of lines.slice(at + 1)) {
      const match = /^\s*\d+[.)、．]\s*(.+?)\s*$/u.exec(line);
      if (match) suggestions.push(match[1]!.replace(/[*_`]/g, '').trim());
      if (suggestions.length === 3) break;
    }
    if (suggestions.length !== 3) return { body: source.trim(), suggestions: [] };
  }
  const before = at >= 0 ? lines.slice(0, at) : lines;
  const status = format.statusPanel ? statusStart(before) : null;
  if (!status) return { body: trimmed(before), suggestions };
  const panel = trimmed(unwrapped(before.slice(status.index + (status.heading ? 1 : 0))));
  const body = trimmed(before.slice(0, status.index));
  // A panel with no narrative before it is the whole reply; showing it collapsed would hide everything.
  if (!body) return { body: trimmed(before), suggestions };
  return { body, ...(panel ? { status: panel } : {}), suggestions };
}
