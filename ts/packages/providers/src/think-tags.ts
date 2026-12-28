/**
 * Some servers hand a model's thinking over inside the answer, as `<think>…</think>` at its beginning, and not in a
 * field of its own. It is taken out here, so that it is shown as thinking, is not part of the answer and is not sent
 * back as something said. Only the beginning counts: a tag further on is text about tags.
 */
const OPEN = "<think>", CLOSE = "</think>";

/** How much of the end of `text` may be the beginning of `tag`. */
function partialTag(text: string, tag: string): number {
  for (let size = Math.min(tag.length - 1, text.length); size > 0; size -= 1) if (tag.startsWith(text.slice(-size))) return size;
  return 0;
}

export class ThinkTagSplitter {
  #state: "start" | "thinking" | "after" | "text" = "start";
  #held = "";

  /** Takes the next piece of the answer; gives what of it is thinking and what is text. */
  push(piece: string): { text: string; thinking: string } {
    if (this.#state === "text") return { text: piece, thinking: "" };
    let rest = this.#held + piece, thinking = "";
    this.#held = "";
    if (this.#state === "start") {
      const begin = rest.trimStart();
      if (begin.length < OPEN.length && OPEN.startsWith(begin)) { this.#held = rest; return { text: "", thinking }; }
      if (!begin.startsWith(OPEN)) { this.#state = "text"; return { text: rest, thinking }; }
      this.#state = "thinking"; rest = begin.slice(OPEN.length);
    }
    if (this.#state === "thinking") {
      const end = rest.indexOf(CLOSE);
      if (end < 0) {
        const keep = partialTag(rest, CLOSE);
        this.#held = keep ? rest.slice(-keep) : "";
        return { text: "", thinking: keep ? rest.slice(0, -keep) : rest };
      }
      thinking = rest.slice(0, end); rest = rest.slice(end + CLOSE.length); this.#state = "after";
    }
    const text = rest.trimStart();
    if (text) this.#state = "text";
    return { text, thinking };
  }

  /** The answer is over: what was held back is what it looked like. */
  end(): { text: string; thinking: string } {
    const held = this.#held;
    this.#held = "";
    return this.#state === "thinking" ? { text: "", thinking: held } : { text: held, thinking: "" };
  }
}

/** A whole answer at once. */
export function withoutThinkTags(answer: string): string {
  const splitter = new ThinkTagSplitter();
  return splitter.push(answer).text + splitter.end().text;
}
