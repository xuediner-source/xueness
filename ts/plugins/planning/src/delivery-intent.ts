/** Match explicit saved outputs without turning input paths, files to leave alone or URLs into checks. */
import { BLANK, fileNames, type FileName } from "./delivery-names.ts";

const URLS = /https?:\/\/[^\s<>"'，。；、（）)\]]+/giu;
const INTENT = /(?<output>(?<![A-Za-z0-9_])(?:交付|撰写|保存(?:到|为|成)?|另存(?:为|到)?|存成|写入|写到|写成|输出(?:到|为)?|导出(?:到|为)?|创建|新建|生成|制作|报告到|报告为|deliver(?:ables)?|save(?:\s+(?:as|to))?|export(?:\s+(?:to|as))?|write(?:\s+(?:to|into|as))?|generate|create|produce|store|output(?:\s+(?:to|as))?|report\s+(?:to|as))(?![A-Za-z0-9_]))|(?<input>(?<![A-Za-z0-9_])(?:输入|只读|不包括|不包含|不含|排除|扫描|核对|阅读|读取|查看|打开|分析|提取|总结|研究|依据|参考|从|基于|根据|修改|改动|更改|改写|覆盖|删除|移动(?!端|应用|设备|版)|重命名|替换|保持|保留|除了|(?<=不要|不要再|别|别再|勿|不许|不能|不得|不可|不可以|禁止)(?:动|碰|改)|scan|verify|check|read|inspect|open|analy[sz]e|extract|summari[sz]e|research|from|based\s+on|using|inputs?|source(?:s)?|reference|about|exclude|except|touch(?:ing)?|modify(?:ing)?|chang(?:e|ing)|edit(?:ing)?|overwrit(?:e|ing)|delet(?:e|ing)|remov(?:e|ing)|renam(?:e|ing)|keep(?:ing)?|leav(?:e|ing))(?![A-Za-z0-9_]))/giu;
const ARTIFACT = /文件|文档|产物|file|document|artifact|spreadsheet|workbook|pdf|docx|pptx|xlsx/giu;
const PERSIST = /保存|另存|存成|写入|写到|save(?![\p{L}\p{N}_])|export(?![\p{L}\p{N}_])|store(?![\p{L}\p{N}_])/giu;
const NEGATOR = /不要|(?<![分特类级个区识])别|勿|无需|不必|不用|不需要|不许|不得|不能|不可|禁止|严禁|避免|(?<![A-Za-z])(?:do\s+not|don['’]t|never|must\s+not|should\s+not|no\s+need\s+to|without|avoid)(?![A-Za-z])/giu;
/** "不要忘记保存" asks for the file; "不能联网就保存" is a condition. */
const STILL_WANTED = /忘|漏|错过|就|则|的话|(?<![A-Za-z])(?:forget|skip|miss|fail|then)(?![A-Za-z])/iu;
const JOINED = /^\s*(?:、|\/|或者?|和|与|及|(?:or|and|nor)(?![A-Za-z]))\s*$/iu;
/** What is said right after a name: "b.md 不要改", "b.md must not be modified". */
const LEFT_ALONE = new RegExp(`^(?:${BLANK}|[\\s、和与及]|and\\b|这个|那个|该|文件|都|均|也)*(?:(?:不要|不用|别|请勿|勿|不能|不可以?|不得|不许|禁止)(?:再|去|被)?(?:修改|改动|更改|改|动|碰|覆盖|删除?|移动|替换)|(?:保持|维持)?(?:原样|不变|不动)|(?:must|should|shall|may|can)\\s*not\\s+be\\s+(?:modified|changed|touched|edited|overwritten|deleted|removed|renamed)|(?:stays?|remains?|is\\s+left)\\s+(?:unchanged|untouched|as\\s+(?:it\\s+)?is))`, "iu");
const mask = (text: string, pattern: RegExp): string => text.replace(pattern, (match) => " ".repeat(match.length));

interface Intent { start: number; end: number; output: boolean; refused: boolean }
/** Every verb that says what happens to a file, and whether it is something not to do. */
function intents(text: string): Intent[] {
  const found: Intent[] = [], refusals = [...text.matchAll(NEGATOR)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
  let next = 0, last: { start: number; end: number } | null = null;
  for (const match of text.matchAll(INTENT)) {
    const start = match.index, previous = found.at(-1);
    while (next < refusals.length && refusals[next]!.end <= start) last = refusals[next++]!;
    const between = last ? text.slice(last.end, start) : "";
    let refused = !!last && between.length <= 24 && !/[，,。；;！!？?\n]/u.test(between) && !STILL_WANTED.test(between);
    // One "do not" covers the next verb, and those joined to it.
    if (refused && previous && previous.start >= last!.end || !refused) refused = !!previous?.refused && JOINED.test(text.slice(previous.end, start));
    found.push({ start, end: start + match[0].length, output: match.groups?.output !== undefined, refused });
  }
  return found;
}
/** The last verb before a position decides; both lists are in order, so one walk is enough. */
function wanted(verbs: Intent[], positions: number[]): boolean[] {
  let at = -1;
  return positions.map((position) => { while (at + 1 < verbs.length && verbs[at + 1]!.start < position) at += 1; return at >= 0 && verbs[at]!.output && !verbs[at]!.refused; });
}
function outputs(task: string): { names: FileName[]; text: string; verbs: Intent[] } {
  const { names, text } = fileNames(mask(task, URLS)), verbs = intents(text), asked = wanted(verbs, names.map((item) => item.start));
  return { names: names.filter((item, index) => asked[index] && !LEFT_ALONE.test(text.slice(item.end, item.end + 80))), text, verbs };
}
export function explicitOutputPaths(task: string): string[] { return [...new Set(outputs(task).names.map((item) => item.name))]; }
export function requestsFileOutput(task: unknown): boolean {
  if (typeof task !== "string") return false;
  const { names, text, verbs } = outputs(task);
  if (names.length) return true;
  const refused = (start: number): boolean => verbs.some((verb) => verb.start === start && verb.refused);
  return [...text.matchAll(PERSIST)].some((match) => !refused(match.index)) || wanted(verbs, [...text.matchAll(ARTIFACT)].map((match) => match.index)).some(Boolean);
}
