import { useState } from 'react';
import { t as tr } from '../../i18n';
import { remoteFailureView, type RemoteTarget } from './remoteFailure';
import './remote-failure.css';

/** Why the connection failed, what to do next, and the command for it when there is one. */
export function RemoteFailureNotice({ reason, message, target }: { reason?: string; message: string; target: RemoteTarget }) {
  const view = remoteFailureView(reason, target, message), [copied, setCopied] = useState('');
  return <div role="alert" className="xn-remote-failure" data-testid="remote-connect-error" data-reason={reason}>
    <strong>{view.title}</strong>
    {view.advice && <p>{view.advice}</p>}
    {view.command && <p className="xn-remote-failure__command">
      <span>{tr(view.where === 'host' ? '在主机上：' : '在这台电脑的终端：')}</span><code>{view.command}</code>
      <button type="button" className="xn-btn xn-btn--sm xn-btn--secondary" onClick={() => {
        const command = view.command!;
        void navigator.clipboard.writeText(command).then(() => setCopied(command), () => setCopied(''));
      }}>{tr(copied === view.command ? '已复制' : '复制')}</button>
    </p>}
  </div>;
}
