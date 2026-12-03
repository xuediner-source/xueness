/**
 * The capability switch for sub-sessions the model proposes
 * (`sessions.sub_sessions`, settings key `agent.allowSubSessions`). It is off by
 * default and read fail-closed; it lives on the 子智能体 page next to the
 * subagent run settings. Sub-sessions the user starts from the conversation
 * header do not depend on it.
 */
import React from 'react';
import { t as tr, useLocale } from '../../i18n';
import '../../styles/subagent-settings.css';

export function SubSessionSettings({ allowed, autoContinue, disabled = false, onAllowedChange, onAutoContinueChange }: {
  allowed: boolean;
  autoContinue: boolean;
  onAutoContinueChange(value: boolean): void;
  disabled?: boolean;
  onAllowedChange(allowed: boolean): void;
}): React.JSX.Element {
  useLocale();
  return <div className="xn-subagent-run-settings" data-testid="sub-session-settings">
    <div className="xn-subagent-settings__experiment">
      <div>
        <strong>{tr('允许模型提议子会话')}</strong>
        <p>{allowed ? tr('模型可以把一部分工作提议为子会话：只创建、不运行，按当前权限模式确认，由你在会话中点「开始」。')
          : tr('当前关闭：模型看不到子会话工具。你仍可以在会话顶栏的 ⋯ 菜单中新建子会话。')}</p>
      </div>
      <input type="checkbox" role="switch" className="xn-settings-switch" aria-label={tr('允许模型提议子会话')}
        data-testid="sub-session-allow-switch" checked={allowed} disabled={disabled}
        onChange={event => onAllowedChange(event.currentTarget.checked)} />
    </div>
    <div className="xn-subagent-settings__experiment">
      <div><strong>{tr('子会话完成后自动继续父会话')}</strong>
        <p>{tr('收到报告时，空闲的父会话会发起一次模型请求。自动续行不会使用完全访问权限。')}</p></div>
      <input type="checkbox" role="switch" className="xn-settings-switch" aria-label={tr('子会话完成后自动继续父会话')}
        checked={autoContinue} disabled={disabled} onChange={event => onAutoContinueChange(event.currentTarget.checked)} />
    </div>
  </div>;
}
