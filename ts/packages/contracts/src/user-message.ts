/**
 * The text of a user message and the copies that a request makes of it. Attachments ride behind the text in one JSON
 * envelope up to the end of the message, so whatever a request adds or wraps has to stay in front of it.
 */
const ANSWER_PREFIX = "Operator answer: ";
/** A person's message without what marks it for the model; for lists, previews and shared copies. */
export function plainUserText(text: string): string {
  if (!text.startsWith(ANSWER_PREFIX)) return text;
  const body = text.slice(ANSWER_PREFIX.length), numbered = /^\[[\w-]{1,64}\] (?=[^\n]{0,200}: )/u;
  return numbered.test(body) ? body.split("\n").map((line) => line.replace(numbered, "")).join("\n") : body;
}
export const MULTIMODAL_MARKER = "\n\nXUENESS_MULTIMODAL_V1:";

/** The user's words and the attachment envelope behind them ("" without attachments). */
export function splitEnvelope(content: string): [string, string] {
  const cut = content.lastIndexOf(MULTIMODAL_MARKER);
  return cut < 0 ? [content, ""] : [content.slice(0, cut), content.slice(cut)];
}
/** Adds text to a user message without touching its attachments. */
export function appendUserText(content: string, added: string): string {
  const [text, envelope] = splitEnvelope(content);
  return text + added + envelope;
}

// The request view rewords journal messages (notes for one step, the frame around a message sent mid-turn).
// Only a copy registered here still stands for its journal message; any other copy conveys no attachment.
const COPIED_FROM = new WeakMap<object, object>();
export function standsFor<T extends object>(copy: T, message: object): T { COPIED_FROM.set(copy, journalMessage(message)); return copy; }
export function journalMessage<T extends object>(message: T): T { return (COPIED_FROM.get(message) as T | undefined) ?? message; }
