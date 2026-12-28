/** Texts the service writes for the model or the log, in the words of the person who reads them on the page. */
import { t as tr, tf } from '../../i18n';
import type { TimelineRow } from './workbenchTypes';

const ANSWER = 'Operator answer: ';
/** `packages/agent/src/turns.ts` marks an answer for the model, and `structured-questions.ts` numbers it: "Operator answer: [q1] Format: CSV". */
export function questionAnswerText(text: string): string | null {
  if (!text.startsWith(ANSWER)) return null;
  const body = text.slice(ANSWER.length), lines = body.split('\n');
  return /^\[[\w-]{1,64}\] [^\n]{0,200}: /u.test(body) ? lines.map(line => line.replace(/^\[[\w-]{1,64}\] (?=[^\n]{0,200}: )/u, '')).join('\n') : body;
}
/** The rows keep their full text (an edit starts from it); only what is shown changes. */
export function withPlainAnswers(rows: TimelineRow[]): TimelineRow[] {
  let changed = false;
  const next = rows.map(row => {
    const shown = row.kind === 'user' ? questionAnswerText(row.displayText ?? row.text) : null;
    if (shown === null) return row;
    changed = true;
    return { ...row, displayText: shown } as TimelineRow;
  });
  return changed ? next : rows;
}

const REASONS: Record<string, string> = {
  'providers plugin disabled': '模型功能已关闭，本轮没有继续。',
  'local stream callback failed': '处理模型回答时出了错，请重试。',
  'local run failed': '这次运行出了错，没有完成。',
  'child execution interrupted; explicit recovery required': '子代理被中断了，需要你手动继续。',
  'sub-agent ended with status interrupted': '子代理被中断了，需要你手动继续。',
  'The target turn has ended; withdraw this input before submitting it again.': '那一轮已经结束。请先撤回这条，再重新发送。',
  'The target turn ended before delivery; withdraw this input to send it again.': '那一轮在送到之前就结束了。请先撤回这条，再重新发送。',
  'The context window leaves too little space for input and output.': '这个模型的上下文太小，放不下输入和回答。请换一个模型，或在模型设置里改大上下文。',
  'Conversation too long to compact automatically. Try /compact again after narrowing the active context.': '对话太长，没法自动压缩。请新开一个会话，或去掉一些附件后再压缩。',
  'Failed to generate compact summary': '压缩对话时没有得到摘要。可以重试，或换一个模型。',
  'UserPromptSubmit hook requested that this run pause.': '一个钩子要求先暂停。',
  stopped: '任务已停止',
  goal_complete: '前面的目标已完成，等你决定是否继续',
};
const REFILLED = '刚压缩完，上下文很快又满了，已经连续发生好几次，所以先停下。可能是某个文件或工具的输出太大：请让它分段读取，或新开一个会话。也可能是这个模型的上下文太小：请换一个，或在模型设置里改用轻量模式。';
/** Sentences with a number in them; the first group goes into the text. */
const NUMBERED: readonly [RegExp, string][] = [
  [/^本轮达到 (\d+) 步上限，/u, '本轮达到 {0} 步上限，任务尚未完成；继续当前任务可接着处理。'],
  [/^本轮达到 (\d+) 秒时限，/u, '本轮达到 {0} 秒时限，任务尚未完成；继续当前任务可接着处理。'],
  [/^模型用同样的参数连续调用了 (\d+) 次 (.+?)，已先停下。/u, '模型用同样的参数连续调用了 {0} 次 {1}，已先停下。可以换个说法，或换一个模型再继续。'],
];
/** Why a run or a waiting message is paused, in the reader's language. */
export function pauseReasonText(reason: string | null | undefined, code?: string | null): string {
  const text = (reason ?? '').trim();
  if (code === 'compact_rapid_refill') return tr(REFILLED);
  if (Object.hasOwn(REASONS, text)) return tr(REASONS[text]!);
  for (const [pattern, sentence] of NUMBERED) { const found = pattern.exec(text); if (found) return tf(sentence, found.slice(1)); }
  return tr(text);
}
