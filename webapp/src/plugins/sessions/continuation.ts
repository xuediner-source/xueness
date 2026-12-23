import { t as tr, tf } from '../../i18n';

/** A turn the host started by itself to go on with a goal (planning's `goal_continuation`). */
export type Continuation = { round: number | null; note: string };

/** The message holds instructions for the model; a reader needs the round and what is still missing. */
export function readContinuation(text: string): Continuation {
  const round = /第 (\d{1,4}) 轮/u.exec(text), note = /(?:核验发现仍需处理|缺项（数据）)：([^\n]+)/u.exec(text);
  return { round: round ? Number(round[1]) : null, note: (note?.[1] ?? '').trim().slice(0, 600) };
}
export const continuationLabel = ({ round }: Continuation): string => round ? tf('第 {0} 轮', [round]) : tr('接着做');
