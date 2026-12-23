/** The time a turn began, set in the margin of the conversation's worldline. */
import { getLocale } from '../../i18n';

export function turnClock(at: number, now = Date.now()): { time: string; day: string } | null {
  const date = new Date(at);
  if (!Number.isFinite(at) || at <= 0 || Number.isNaN(date.getTime())) return null;
  const pad = (value: number) => String(value).padStart(2, '0');
  const today = new Date(now);
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  return { time: `${pad(date.getHours())}:${pad(date.getMinutes())}`, day: sameDay ? '' : `${date.getMonth() + 1}/${date.getDate()}` };
}

export function TurnClock({ at }: { at: number | undefined }): React.JSX.Element | null {
  const clock = at === undefined ? null : turnClock(at);
  if (!clock) return null;
  const date = new Date(at!);
  return <time className="xn-zc-turn__clock" dateTime={date.toISOString()} title={date.toLocaleString(getLocale() === 'en' ? 'en' : 'zh-CN')}>
    {clock.time}{clock.day && <small>{clock.day}</small>}
  </time>;
}
