/** Formatted text for the clipboard: the HTML an editor takes, and the plain text a simple field takes instead. */

const escape = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** Bold, italic, struck out, code and links; what stands in code stays as it is. */
function inline(text: string): string {
  const codes: string[] = [];
  const held = escape(text).replace(/`([^`]+)`/g, (_all, code: string) => `\u0000${codes.push(code) - 1}\u0000`);
  return held
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "<strong>$2</strong>")
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "<s>$1</s>")
    .replace(/(?<![\w*])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![\w*])/g, "<em>$1</em>")
    .replace(/(?<![\w_])_(?=[^\s_])(.+?)(?<=[^\s_])_(?![\w_])/g, "<em>$1</em>")
    .replace(/\u0000(\d+)\u0000/g, (_all, at: string) => `<code>${codes[Number(at)]}</code>`);
}

const ITEM = /^\s*(?:([-*+])|\d{1,4}[.)])\s+(.*)$/;

/** The part of Markdown a model writes into a document: headings, paragraphs, lists, quotes and code. */
export function markdownToHtml(markdown: string): string {
  const out: string[] = [], lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: string[] = [];
  const flush = (): void => { if (paragraph.length) out.push(`<p>${paragraph.map(inline).join("<br>")}</p>`); paragraph = []; };
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!, heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line), item = ITEM.exec(line);
    if (/^\s*```/.test(line)) {
      flush();
      const code: string[] = [];
      for (at += 1; at < lines.length && !/^\s*```/.test(lines[at]!); at += 1) code.push(lines[at]!);
      out.push(`<pre><code>${escape(code.join("\n"))}</code></pre>`);
    } else if (heading) { flush(); out.push(`<h${heading[1]!.length}>${inline(heading[2]!)}</h${heading[1]!.length}>`); }
    else if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { flush(); out.push("<hr>"); }
    else if (item) {
      flush();
      const tag = item[1] ? "ul" : "ol", items: string[] = [];
      for (; at < lines.length; at += 1) {
        const next = ITEM.exec(lines[at]!);
        if (!next || Boolean(next[1]) !== Boolean(item[1])) break;
        items.push(`<li>${inline(next[2]!)}</li>`);
      }
      at -= 1;
      out.push(`<${tag}>${items.join("")}</${tag}>`);
    } else if (/^\s*>/.test(line)) {
      flush();
      const quoted: string[] = [];
      for (; at < lines.length && /^\s*>/.test(lines[at]!); at += 1) quoted.push(lines[at]!.replace(/^\s*>\s?/, ""));
      at -= 1;
      out.push(`<blockquote>${markdownToHtml(quoted.join("\n"))}</blockquote>`);
    } else if (!line.trim()) flush();
    else paragraph.push(line);
  }
  flush();
  return out.join("");
}

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** What a field without formatting gets instead of HTML: its words, line by line. */
export function htmlToPlain(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->|<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/\s+/g, " ")
    .replace(/<br\s*\/?>|<\/(?:p|div|li|tr|h[1-6]|blockquote|pre|ul|ol|table)\s*>/gi, "\n")
    .replace(/<\/t[dh]\s*>/gi, "\t")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (all, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? all;
      const code = dec ? Number(dec) : parseInt(hex!, 16);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
    })
    .split("\n").map((line) => line.replace(/^ +| +$/g, "")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
