/** What can be read about one step: its recorded input and result, the words that are still being written, and how secrets are left out. */

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);

/** Characters of one input or one result. Every call has its own share: with one for all of them, a few long files left nothing for the steps after them. */
export const DETAIL_LIMIT = 48_000;
const KEPT_CHARS = 8_000_000;

function bounded(value: unknown): unknown {
  let remaining = DETAIL_LIMIT;
  const visit = (item: unknown, depth: number): unknown => {
    if (typeof item === 'string') {
      const text = item.slice(0, Math.max(0, remaining));
      remaining -= text.length;
      return text.length < item.length ? `${text}\n…` : text;
    }
    if (item === null || typeof item !== 'object') return item;
    if (depth > 8 || remaining <= 0) return '…';
    if (Array.isArray(item)) return item.slice(0, 200).map(child => visit(child, depth + 1));
    return Object.fromEntries(Object.entries(item).slice(0, 100).map(([key, child]) => [key, visit(child, depth + 1)]));
  };
  return visit(value, 0);
}

const kept = new Map<string, { source: string; value: unknown }>();
let keptChars = 0;
/**
 * The recorded text of a call, read and bounded. The page asks for it again with every poll; the same text gives the
 * same object, so a row that did not change is not drawn again.
 */
export function recordedDetail(key: string, source: string): unknown {
  const known = kept.get(key);
  if (known?.source === source) return known.value;
  let value: unknown;
  try { value = JSON.parse(source); } catch { value = source; }
  value = bounded(value);
  if (known) { kept.delete(key); keptChars -= known.source.length; }
  kept.set(key, { source, value }); keptChars += source.length;
  for (const [oldest, entry] of kept) {
    if (keptChars <= KEPT_CHARS || oldest === key) break;
    kept.delete(oldest); keptChars -= entry.source.length;
  }
  return value;
}

/** Tools answer with a text and, beside it, the facts in `data`. Both are read from one place here. */
export function toolFacts(output: unknown): Fields {
  if (!isFields(output)) return {};
  return isFields(output.data) ? { ...output.data, ...output } : output;
}

/** What the tool says to a person about its failure. Some tools put their whole answer, with this in it, into the text. */
export function reasonForPerson(output: unknown): string {
  const facts = toolFacts(output);
  if (typeof facts.user_reason === 'string') return facts.user_reason;
  if (typeof facts.output !== 'string' || !facts.output.trimStart().startsWith('{')) return '';
  try { const inner = toolFacts(JSON.parse(facts.output)); return typeof inner.user_reason === 'string' ? inner.user_reason : ''; } catch { return ''; }
}
/** Why a call failed, in the words meant for a person where the tool gave some. */
export function failureText(output: unknown): string {
  const said = toolFacts(output).output;
  return reasonForPerson(output) || (typeof said === 'string' ? said : '');
}

/** An answer that is JSON is easier to read with its lines. */
export function readableAnswer(text: string): string {
  if (!/^\s*[[{]/u.test(text)) return text;
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

/** Arguments arrive as pieces of JSON; until the last one they are shown as text, with the line breaks a person expects. */
export function inputSoFar(partial: string): string {
  return partial.replace(/\\(n|r|t|"|\\|\/|u[0-9a-fA-F]{4})/gu, (_, code: string) =>
    code === 'n' ? '\n' : code === 'r' ? '' : code === 't' ? '\t' : code.length === 5 ? String.fromCharCode(parseInt(code.slice(1), 16)) : code);
}

const SECRET = /^(?:.*[_-])?(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|authorization|cookies?|credentials?|private[_-]?key)$/iu;
/** The input of a tool that has no card of its own, without the values that are secrets by their name. */
export function withoutSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (!isFields(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    SECRET.test(key.replace(/([a-z])([A-Z])/gu, '$1_$2')) && item !== null && item !== '' ? '••••••' : withoutSecrets(item)]));
}
