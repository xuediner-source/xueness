/**
 * An answer is on the screen a moment before its run is over: the result is still
 * being checked, or the reply to this page's own run request is on its way. What is
 * sent in that moment belongs to the next turn, so sending waits instead of refusing.
 */
import { t as tr } from '../../i18n';

/** Time a finished turn may need until its run is over for this page. A long check of the result keeps the session running and does not count. */
export const SETTLE_MS = 12_000;
/** Time the page may need to hear that the turn it still shows as running has ended. */
export const NOTICE_MS = 2_500;
const STEP_MS = 40;

/** True as soon as `done` holds; false when `alive` ends or the time is up. */
export async function waitUntil(done: () => boolean, alive: () => boolean, ms: number): Promise<boolean> {
  for (const until = performance.now() + ms; ;) {
    if (done()) return true;
    if (!alive() || performance.now() > until) return false;
    await new Promise<void>(resolve => { setTimeout(resolve, STEP_MS); });
  }
}

/** The turn a message was meant for ended while the message was on its way. */
const TURN_ENDED = /active turn changed|observed follow-up turn is no longer current|message queue is (?:closing|not accepting)/u;
export const turnEndedMeanwhile = (message: string): boolean => TURN_ENDED.test(message);
/** The same in the words of the interface; any other message is returned unchanged. */
export function followupMessage(message: string): string {
  return turnEndedMeanwhile(message) ? tr('这一轮刚刚结束，消息还没有发出，请再发送一次。') : message;
}
