import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { dateText, registerLocaleLoader, t, tf, useLocale } from '../../../i18n';
import { readLastScan } from './deployText';
import './local-deploy.css';

registerLocaleLoader('providers.local_deploy', () => import('./localDeployEnglish'));

/**
 * The way into the local deployment page: a card on the lightweight start page and a band at the top of the model
 * settings. It shows what the last scan of this computer found; it never scans by itself.
 */
export function LocalDeployEntry({ variant, onOpen }: { variant: 'home' | 'band'; onOpen: () => void }) {
  useLocale();
  const [last] = useState(readLastScan);
  return <button type="button" className={`xn-deploy-entry xn-deploy-entry--${variant}`} data-testid="local-deploy-entry" onClick={onOpen}>
    <svg viewBox="0 0 96 64" aria-hidden="true">
      <path className="xn-deploy-entry__walls" d="M2 8H18V26H34V58H62V26H78V8H94" />
      <path className="xn-deploy-entry__level" d="M34 47H62" /><path className="xn-deploy-entry__wave" d="M34 40Q41 30 48 40T62 40" />
      <circle cx="48" cy="17" r="3.2" /><circle cx="27" cy="15" r="1.8" /><circle cx="70" cy="18" r="2.2" />
    </svg>
    <span className="xn-deploy-entry__copy">
      <strong>{t('本机部署')}</strong>
      {last?.title ? <><span>{last.hardware}</span><small>{tf('上次推荐 {0}（{1}）', [last.title, dateText(last.at, 'date')])}</small></>
        : last ? <><span>{last.hardware}</span><small>{t('上次没有找到合适的模型，可以重新扫描')}</small></>
        : <><span>{t('扫描这台电脑的显卡和内存，直接告诉你该跑哪个模型')}</span><small>{t('不下载、不安装，通常几秒出结果')}</small></>}
    </span>
    <span className="xn-deploy-entry__go">{t(last ? '查看方案' : '开始扫描')}<ArrowRight size={14} aria-hidden="true" /></span>
  </button>;
}

export default LocalDeployEntry;
