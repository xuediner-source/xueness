/**
 * Terms for Memory Ocean recall and linking, with no model and no embeddings:
 * small local models must not pay an extra call per turn for memory.
 *
 * Latin-script words become lower-case terms (two characters or more, minus a
 * short stop list). Runs of CJK characters have no spaces, so each run becomes
 * its overlapping character pairs ("记忆系统" → 记忆, 忆系, 系统); a lone CJK
 * character stands for itself. Particles (的, 了, 吗 …) end a run, and pairs and
 * single characters that appear in nearly every request (这个, 一下, 帮我 …) are
 * dropped, so they cannot make an unrelated memory look like a match. 智能体 is
 * such a word here: it names what every conversation is held with.
 */
const WORD = /[\p{L}\p{N}_]+/gu;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const STOP = new Set(["the", "and", "for", "with", "that", "this", "are", "was", "you", "your", "not", "but", "from", "have", "has", "use", "uses", "using", "into", "when", "then", "than", "its", "our", "can", "will", "should", "would", "about", "they", "them", "there", "here", "what", "which", "who", "how", "all", "any"]);

/** Particles: never part of a term, like a space. */
const PARTICLE = new Set("的了吗呢吧啊呀嘛呗啦哦嗯");
const STOP_CJK = new Set([
  ..."我你他她它您这那是在有和与及就都也很还又再不没无要会能可去来到上下里外把被让给对从向于以之其此该各每个些次种位请想用做说看好多少大小新前后中等更最只已未",
  ..."我们 你们 他们 她们 它们 咱们 大家 自己 这个 那个 这些 那些 这样 那样 这里 那里 这边 那边 这种 那种 这次 上次 下次 每次 哪个 哪些 哪里 什么 怎么 怎样 么样 为什 为何 多少 几个 一个 一下 一些 一样 一起 一直 一点 有点 有些 有没 没有 不是 是不 就是 还是 只是 但是 可是 而是 于是 或是 还有 只有 所有 如果 因为 所以 然后 而且 并且 或者 以及 不过 虽然 可以 可能 应该 需要 必须 能够 不能 不要 不用 不会 不行 是否 能否 会不 能不 可不 要不 现在 目前 已经 正在 刚才 之前 之后 以前 以后 时候 时间 继续 开始 帮我 给我 请你 请帮 帮忙 麻烦 告诉 看看 看下 试试 想要 我想 我要 你要 你能 你可 我的 你的 一步 步骤 部分 方面 情况 东西 事情 问题 关于 根据 通过 进行 使用 直接 全部 整个 其他 其它 另外 同时 非常 比较 这是 那是 来说 的话 下面 上面 里面 以下 以上 智能 能体".split(" "),
]);

export function terms(text: string): string[] {
  const out: string[] = [];
  for (const match of String(text).toLowerCase().matchAll(WORD)) {
    const word = match[0];
    let latin = "";
    const flush = (): void => { if (latin.length >= 2 && !STOP.has(latin)) out.push(latin); latin = ""; };
    const chars = Array.from(word);
    for (let index = 0; index < chars.length; index += 1) {
      const char = chars[index]!;
      if (!CJK.test(char)) { latin += char; continue; }
      flush();
      if (PARTICLE.has(char)) continue;
      const next = chars[index + 1], previous = chars[index - 1];
      const joins = (other: string | undefined): boolean => other !== undefined && CJK.test(other) && !PARTICLE.has(other);
      const term = joins(next) ? char + next : joins(previous) ? "" : char;
      if (term && !STOP_CJK.has(term)) out.push(term);
    }
    flush();
  }
  return out;
}

/**
 * How many words the shared terms stand for. Overlapping pairs of one word are one piece of
 * evidence, not several: 数据, 据库 is the single word 数据库, while 记忆, 忆系, 系统 is two.
 * `query` keeps its order, so pairs that follow each other there belong together.
 */
export function sharedWords(query: readonly string[], shared: ReadonlySet<string>): number {
  const seen = new Set<string>();
  let words = 0, run = 0, last = "";
  const close = (): void => { words += Math.ceil(run / 2); run = 0; };
  for (const term of query) {
    if (!shared.has(term) || seen.has(term)) { close(); last = ""; continue; }
    seen.add(term);
    const pair = Array.from(term), before = Array.from(last);
    if (!(run && pair.length === 2 && before.length === 2 && CJK.test(term) && before[1] === pair[0])) close();
    run += 1; last = term;
  }
  close();
  return words;
}

/** Jaccard overlap of two term lists (as sets). */
export function similarity(left: readonly string[], right: readonly string[]): number {
  if (!left.length || !right.length) return 0;
  const a = new Set(left), b = new Set(right);
  let shared = 0;
  for (const term of a) if (b.has(term)) shared += 1;
  return shared / (a.size + b.size - shared);
}

export interface TermIndex {
  /** Documents in the index. */
  readonly size: number;
  /** Mean document length in terms. */
  readonly average: number;
  readonly df: ReadonlyMap<string, number>;
}

export function termIndex(documents: readonly (readonly string[])[]): TermIndex {
  const df = new Map<string, number>();
  let total = 0;
  for (const document of documents) {
    total += document.length;
    for (const term of new Set(document)) df.set(term, (df.get(term) ?? 0) + 1);
  }
  return { size: documents.length, average: documents.length ? total / documents.length : 0, df };
}

/** BM25 of one document for the query terms (k1 1.2, b 0.75). */
export function bm25(query: readonly string[], document: readonly string[], index: TermIndex): number {
  if (!query.length || !document.length) return 0;
  const tf = new Map<string, number>();
  for (const term of document) tf.set(term, (tf.get(term) ?? 0) + 1);
  const norm = 1 - 0.75 + 0.75 * (document.length / (index.average || 1));
  let score = 0;
  for (const term of new Set(query)) {
    const count = tf.get(term);
    if (!count) continue;
    const df = index.df.get(term) ?? 0;
    const idf = Math.log(1 + (index.size - df + 0.5) / (df + 0.5));
    score += idf * (count * 2.2) / (count + 1.2 * norm);
  }
  return score;
}
