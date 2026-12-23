/**
 * When an AGENTS.md applies.
 *
 * A file may narrow itself with front matter; without any it applies to all
 * work in its directory, as before:
 *
 *     ---
 *     paths: ["webapp/**", "*.css"]     (also: globs, applyTo)
 *     keywords: [发布, release]
 *     ---
 *
 * It is then used once the conversation touches or names a matching path, or
 * the user uses one of the keywords.
 */
import { compileGlob } from "@xueness/engine-tools";

export interface InstructionScope { paths: string[]; keywords: string[] }

const FRONT = /^\ufeff?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u;
const PATH_KEYS = new Set(["paths", "globs", "applyto", "apply_to"]);
const unquote = (value: string): string => value.trim().replace(/^(["'])(.*)\1$/u, "$2").trim();
const inlineList = (value: string): string[] => (/^\[.*\]$/u.test(value.trim()) ? value.trim().slice(1, -1) : value).split(",").map(unquote).filter(Boolean);

/** The scope a file declares (null: none) and its text without the front matter that declares it. */
export function splitScope(text: string): { scope: InstructionScope | null; body: string } {
  const front = FRONT.exec(text);
  if (!front) return { scope: null, body: text };
  const scope: InstructionScope = { paths: [], keywords: [] };
  let list: string[] | null = null, always = false, known = false;
  for (const line of front[1]!.split(/\r?\n/u)) {
    const item = /^\s*-\s+(.+)$/u.exec(line);
    if (item && list) { list.push(unquote(item[1]!)); continue; }
    const pair = /^([A-Za-z_-]+)\s*:\s*(.*)$/u.exec(line);
    if (!pair) continue;
    const key = pair[1]!.toLowerCase();
    list = PATH_KEYS.has(key) ? scope.paths : key === "keywords" ? scope.keywords : null;
    if (key === "alwaysapply") { known = true; always = /^true$/iu.test(pair[2]!.trim()); }
    if (!list) continue;
    known = true;
    if (pair[2]!.trim()) list.push(...inlineList(pair[2]!));
  }
  if (!known) return { scope: null, body: text };
  return { scope: always || !scope.paths.length && !scope.keywords.length ? null : scope, body: text.slice(front[0].length) };
}

const PATHLIKE = /[\w@.-]+(?:[\\/][\w@.-]+)+|[\w@-][\w@.-]*\.[A-Za-z][A-Za-z0-9]{0,7}\b/gu;
/** Paths and file names written in a message. */
export const namedPaths = (text: string): string[] => [...text.matchAll(PATHLIKE)].map((match) => match[0].replace(/\\/gu, "/"));

/** `touched`: root-relative paths the conversation worked on; `directory`: where the AGENTS.md sits. */
export function scopeApplies(scope: InstructionScope, directory: string, touched: readonly string[], request: string): boolean {
  const lower = request.toLowerCase();
  if (scope.keywords.some((word) => lower.includes(word.toLowerCase()))) return true;
  const base = directory ? directory + "/" : "";
  const candidates = [...touched.map((path) => path.replace(/\\/gu, "/")), ...namedPaths(request)];
  return scope.paths.some((pattern) => {
    let glob;
    try { glob = compileGlob(pattern.replace(/^\.?\//u, "")); } catch { return false; }
    return candidates.some((path) => glob.test(path) || base && path.startsWith(base) && glob.test(path.slice(base.length)) || !pattern.includes("/") && glob.test(path.split("/").at(-1)!));
  });
}

const WORK = /```|文件|代码|目录|项目|仓库|工作区|函数|接口|组件|模块|测试|编译|构建|运行|部署|脚本|命令|修复|修改|改成|改一下|实现|添加|新增|删除|重构|优化|报错|错误|提交|分支|文档|页面|样式|\b(?:files?|code|folders?|director(?:y|ies)|projects?|repo(?:sitory)?|functions?|class(?:es)?|modules?|components?|tests?|build|compile|run|deploy|scripts?|commands?|fix|edit|change|implement|add|remove|delete|refactor|optimi[sz]e|errors?|bugs?|commit|branch|docs?|workspace|codebase)\b/iu;
/** Is this message about the workspace at all? Generous on purpose: a missed rule costs more than an extra one. */
export const concernsWorkspace = (text: string): boolean => WORK.test(text) || namedPaths(text).length > 0;
