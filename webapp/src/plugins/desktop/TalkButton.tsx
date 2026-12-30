/** One press, and what is said is done on the screen: brings up the talk bar (desktop/src/talk.cjs), and Xueness makes room for it. */
import React from 'react';
import { AudioLines } from 'lucide-react';
import { registerLocaleLoader, t as tr, useLocale } from '../../i18n';

registerLocaleLoader('voice.talk', () => import('../voice/talkEnglish'));

export function TalkButton(): React.JSX.Element {
  useLocale();
  return <button type="button" className="xn-sidebar-footer__action" data-testid="xn-talk-button" aria-label={tr('说话操作电脑')} title={tr('说话操作电脑：点一下就说，它在屏幕上替你点、按、输入')}
    onClick={() => window.xuenessDesktopTalk?.open()}><AudioLines size={16} aria-hidden="true" /></button>;
}
