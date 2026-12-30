/**
 * The page of the talk bar (desktop/src/talk.cjs). What it shows belongs to the plugin that works the computer and comes
 * with its package; this page lends it the window and the one microphone, and says so when that package has no bar yet.
 */
import type { ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { setLocale } from '../../i18n';
import { loadOptionalFrontend } from '../extensions/optionalFrontend';
import { current, finish, recent, setPatient, start, stop, subscribe, type VoiceEar } from '../voice/microphone';

type Message = { kind: 'listen' | 'live' | 'release' | 'quiet'; locale: 'zh' | 'en' };
interface TalkWindow {
  subscribe(callback: (message: Message) => void): () => void;
  ready(): void; size(width: number, height: number): void; listening(on: boolean): void; typing(on: boolean): void; hide(): void; page(): void; unusable(): void;
}
const shell = (window as Window & { xuenessTalk?: TalkWindow }).xuenessTalk;
const OWNER = 'talk-bar';
const ear = Object.freeze({
  start: (heard: VoiceEar, patient: boolean): void => { void start(OWNER, () => heard, { patient }); },
  patient: setPatient, finish, stop: (): void => stop(OWNER), subscribe, current, recent,
});

if (shell) {
  // Whatever is said before the bar stands is kept for it.
  const early: Message[] = [];
  let tell: ((message: Message) => void) | null = null;
  shell.subscribe(message => { setLocale(message.locale); if (tell) tell(message); else early.push(message); });
  const lent = Object.freeze({
    subscribe: (callback: (message: Message) => void): (() => void) => { tell = callback; for (const message of early.splice(0)) callback(message); return () => { if (tell === callback) tell = null; }; },
    size: shell.size, listening: shell.listening, typing: shell.typing, hide: shell.hide, page: shell.page,
  });
  void loadOptionalFrontend('geodesic').then(({ TalkBar }) => {
    if (typeof TalkBar !== 'function') { shell.unusable(); return; }
    const Bar = TalkBar as ComponentType<{ shell: typeof lent; ear: typeof ear }>;
    createRoot(document.getElementById('root')!).render(<Bar shell={lent} ear={ear} />);
  }, () => shell.unusable());
  shell.ready();
}
