/**
 * File names in a request, whole. People write them with spaces, in Chinese right after a verb, with `+` or
 * brackets, as hidden files, or with the folder named in words. A name cut short is a check that can never pass.
 */
const EXTENSIONS = "md|txt|csv|json|html|docx|pptx|xlsx|pdf|mjs|cjs|js|jsx|ts|tsx|py|rs|go|java|cpp|hpp|c|h|sh|ps1|sql|yaml|yml";
const WORD = "\\p{L}\\p{N}_";
/** Signs count once a name has begun: "a+b", "C#入门", "报告（终版）"; "@docs" is a mention, "(a.md)" a remark. */
const NAME = `(?:[${WORD}.\\-]|(?<=[${WORD}.\\-+#)）\\]])[+#@&%~]|(?<=[${WORD}+#])(?:\\([^()\\r\\n]{1,60}\\)|（[^（）\\r\\n]{1,60}）|\\[[^\\[\\]\\r\\n]{1,60}\\]))`;
const START = `(?<![${WORD}.\\-+#@&%~\\\\/])`, ANCHOR = "(?:[A-Za-z]:[\\\\/]|~[\\\\/]|[\\\\/])?";
/** ".md.bak" is another file than ".md". */
const TAIL = "(?![A-Za-z0-9_]|\\.[A-Za-z0-9])";
const PATHS = new RegExp(`${START}${ANCHOR}(?:${NAME}+[\\\\/])*${NAME}+?\\.(?:${EXTENSIONS})${TAIL}`, "giu");
/** Only names nobody uses for anything else: ".csv" alone is a format, "license" alone a word. */
const HIDDEN = "\\.(?:env|gitignore|gitattributes|gitmodules|editorconfig|npmrc|nvmrc|dockerignore|prettierrc|prettierignore|eslintrc|eslintignore|babelrc|stylelintrc|browserslistrc|htaccess|bashrc|zshrc|vimrc|clang-format|python-version|node-version|tool-versions)(?:\\.(?:local|example|sample|template|development|production|test))?";
const PLAIN = "Dockerfile|Makefile|Procfile|Jenkinsfile|Gemfile|Rakefile|Vagrantfile|LICENSE";
const SPECIAL = new RegExp(`(?<![A-Za-z0-9_.\\-+#@&%~\\\\/])(?:(?:[A-Za-z0-9_.\\-]+[\\\\/])*)(?:${HIDDEN}|${PLAIN})(?![A-Za-z0-9_\\-\\\\/]|\\.[A-Za-z0-9])`, "gu");
const QUOTED = /`([^`\r\n]{1,200})`|“([^“”\r\n]{1,200})”|"([^"\r\n]{1,200})"|「([^「」\r\n]{1,200})」|『([^『』\r\n]{1,200})』|《([^《》\r\n]{1,200})》|(?<=^|[\s(（:：])'([^'\r\n]{1,200})'(?=$|[\s,.;:)，。；）、])/gu;
const WHOLE = new RegExp(`^[^，。；！？]*[^\\s，。；！？]\\.(?:${EXTENSIONS})$`, "iu"), SEVERAL = new RegExp(`\\.(?:${EXTENSIONS})[\\s、,]`, "iu");
const WHOLE_SPECIAL = new RegExp(`^(?:[^，。；！？]*[\\\\/])?(?:${HIDDEN}|${PLAIN})$`, "u");

/** "保存到最终报告.md": the words up to here are the request, not the name. */
const TARGET = /(?:保存|另存|存|写|输出|导出|放|命名|取名|改名)(?:到|为|成|入|在)|名为|叫做|名叫/gu;
const VERB = /(?:创建|新建|生成|制作|撰写|编写|交付|修改|改动|更改|覆盖|删除|读取|参考|打开|查看|阅读|不要动|不要改|别动|别改)(?![器者])/u;
const COUNT = /^(?:一个|一份|一篇|一张|一封|这个|那个|该)+/u, PARTICLE = /^(?:请|把|将|给|以及|和|与|及|跟|并|或|在|从|用|对|见)/u;
const VERB_BEFORE = /(?:创建|新建|生成|制作|撰写|编写|交付|修改|改动|更改|覆盖|删除|读取|参考|打开|查看|阅读|保存|另存|写|存|输出|导出|到|为|成|入|动|改|在|把|将|和|与|及|、|[:：,，])\s+$/u;
const HAN = /\p{Script=Han}/u;

/** "to final report.md": plain words between the preposition and the name belong to the name. */
const NAMED = new RegExp(`(?:(?<![A-Za-z])(?:to|as|into|named|called)|(?:保存|另存|存|写|输出|导出|命名|取名)(?:到|为|成|入)|名为|叫做)\\s+((?:[${WORD}\\-+&]+ ){1,4})$`, "iu");
const FILLER = /^(?:an?|the|my|our|your|its|this|that|these|those|both|each|every|all|either|two|three|four|five|new|same|another|files?|folders?|director(?:y|ies)|documents?|scripts?|and|or|then|in|at|under|from|for|with|of|by|it|them)$|文件|目录|当前|项目|工作区|桌面|这个|那个|一个|一份|以下|下面|两个|分别|并|然后/iu;
const FOLDER_WORD = new RegExp(`${START}((?:[A-Za-z]:)?(?:${NAME}|[\\\\/])*[\\\\/](?:${NAME}|[\\\\/])*) $`, "u");

const FOLDER = `(?:[“"'「『《\`]([^”"'」』》\`\\r\\n]{1,120})[”"'」』》\`]|((?:${NAME}|[\\\\/])+?))[\\\\/]?\\s*`, LISTED = "(?:\\u0001|[\\s、和与及]|and\\b)*";
const FOLDER_BEFORE = [
  new RegExp(`在\\s*${FOLDER}(?:目录|文件夹)(?:下面|里面|下|里|中|内)?\\s*(?:创建|新建|生成|写入|保存|放入|输出|建立|制作|撰写|添加)${LISTED}$`, "u"),
  new RegExp(`(?:保存|存|写|输出|导出|放)(?:到|入|在)\\s*${FOLDER}(?:目录|文件夹)(?:下面|里面|下|里|中|内)?\\s*[，,]?\\s*(?:文件名(?:为|是|叫)?|名为|命名为|叫做?)\\s*$`, "u"),
  new RegExp(`(?<![A-Za-z])(?:in|inside|under|within)\\s+(?:the\\s+)?${FOLDER}\\s(?:folder|directory|dir),?\\s+(?:please\\s+)?(?:create|write|save|generate|produce|add)(?:\\s+an?)?${LISTED}$`, "iu"),
];
const FOLDER_AFTER = [
  new RegExp(`^${LISTED}[，,]?\\s*(?:并)?(?:保存|存|写|输出|导出|放)(?:到|入|在|进)\\s*${FOLDER}(?:目录|文件夹)`, "u"),
  new RegExp(`^\\s+(?:in|into|inside|under|within|to)\\s+(?:the\\s+)?${FOLDER}\\s(?:folder|directory|dir)\\b`, "iu"),
];
/** The workspace itself, or no name at all. */
const HERE = /^(?:在|到)?(?:当前|根|项目|项目根|工作|工作区|该|这个|此|同一?个?|相同|本|新|子|上级|对应|相应|某个?|current|root|same|this|that|project|working|workspace|new|home|top)$/iu;

export interface FileName { start: number; end: number; name: string }
export const BLANK = "\u0001";
const blank = (text: string, start: number, end: number): string => text.slice(0, start) + BLANK.repeat(end - start) + text.slice(end);

/** How much of an unquoted match is the sentence around it. */
function lead(name: string, before: string): number {
  if (!HAN.test(name) || VERB_BEFORE.test(before)) return 0;
  const target = [...name.matchAll(TARGET)].at(-1), verb = target ?? VERB.exec(name);
  let at = verb ? verb.index! + verb[0].length : 0;
  const rest = (from: number): string => name.slice(from).split(/[\\/]/u).at(-1) ?? "";
  if (/^\.|^$/u.test(rest(at)) && verb) return 0;
  const trimmed = (verb ? COUNT : PARTICLE).exec(name.slice(at));
  if (trimmed && !/^\.|^$/u.test(rest(at + trimmed[0].length))) at += trimmed[0].length;
  return at;
}
/** Where the name really begins: earlier words that belong to it are taken in. */
function widened(text: string, start: number, name: string): number {
  let from = start;
  for (let step = 0; step < 6; step += 1) {
    const word = FOLDER_WORD.exec(text.slice(Math.max(0, from - 200), from));
    if (!word) break;
    from -= word[1]!.length + 1;
  }
  if (from !== start || /[\\/]/u.test(name)) return from;
  const words = NAMED.exec(text.slice(Math.max(0, start - 120), start))?.[1];
  return words && !words.trim().split(" ").some((word) => FILLER.test(word) || VERB.test(word)) ? start - words.length : start;
}
function inFolder(text: string, item: FileName): string {
  if (/^(?:[A-Za-z]:|~|[\\/])/u.test(item.name)) return item.name;
  const before = text.slice(Math.max(0, item.start - 200), item.start), after = text.slice(item.end, item.end + 200);
  const found = FOLDER_BEFORE.map((rule) => rule.exec(before)).find(Boolean) ?? FOLDER_AFTER.map((rule) => rule.exec(after)).find(Boolean);
  const folder = (found?.[1] ?? found?.[2] ?? "").trim().replace(/[\\/]+$/u, "");
  if (!folder || HERE.test(folder) || folder === "." || item.name.startsWith(folder + "/") || item.name.startsWith(folder + "\\")) return item.name;
  return `${folder}/${item.name.replace(/^\.[\\/]/u, "")}`;
}

/** Every file name in the text, in order, and the text with those names blanked out. */
export function fileNames(source: string, limit = 200): { names: FileName[]; text: string } {
  let text = source; const names: FileName[] = [];
  const take = (start: number, end: number, name: string): void => { names.push({ start, end, name }); text = blank(text, start, end); };
  for (const match of source.matchAll(QUOTED)) {
    const name = (match.slice(1).find((part) => part !== undefined) ?? "").trim();
    if (names.length < limit && (WHOLE.test(name) && !SEVERAL.test(name) && ![...name.matchAll(TARGET)].length || WHOLE_SPECIAL.test(name))) take(match.index, match.index + match[0].length, name);
  }
  for (const pattern of [PATHS, SPECIAL]) {
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match && names.length < limit; match = pattern.exec(text)) {
      const end = match.index + match[0].length, cut = lead(match[0], text.slice(Math.max(0, match.index - 20), match.index));
      // ".md", ".d.ts": a kind of file, not one.
      const bare = pattern === PATHS && /^\.(?:d\.)?[a-z]+$/iu.test(match[0].slice(cut));
      const start = cut || bare ? match.index + cut : widened(text, match.index, match[0]);
      if (!bare) take(start, end, source.slice(start, end));
      pattern.lastIndex = end;
    }
  }
  names.sort((a, b) => a.start - b.start);
  return { names: names.map((item) => ({ ...item, name: inFolder(text, item) })), text };
}
