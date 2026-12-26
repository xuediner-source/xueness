import { useEffect, useRef, useState } from 'react';
import { t as tr, tf } from '../../i18n';
import { get } from '../../xuenessApi';
import { RemoteFailureNotice } from './RemoteFailureNotice';
import type { RemoteTarget } from './remoteFailure';
import { connectRemote, type RemoteSessionAdapter } from './remoteSessionAdapter';

type SavedConnection = RemoteTarget & { id: string; digest: string };

/** The line to the host is gone. Everything there is still there, so one click brings the same conversation back. */
export function RemoteReconnect({ connectionId, onReconnected }: { connectionId: string; onReconnected?: (adapter: RemoteSessionAdapter) => void }) {
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState<{ target: RemoteTarget; message: string; reason?: string } | null>(null);
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => flight.current?.abort(), []);
  const reconnect = async () => {
    if (flight.current || !onReconnected) return;
    const controller = new AbortController(); flight.current = controller;
    setBusy(true); setFailed(null);
    let target: RemoteTarget = {};
    try {
      const saved = (await get<{ connections?: SavedConnection[] }>('/api/remote', controller.signal)).connections?.find(row => row.id === connectionId);
      if (!saved) throw new Error(tr('这条连接已经被删除，请在「SSH 工作区」里重新添加。'));
      target = saved;
      const adapter = await connectRemote(saved.id, saved.digest, controller.signal, () => undefined);
      if (!controller.signal.aborted) onReconnected(adapter);
    } catch (cause) {
      const reason = cause instanceof Error && 'reason' in cause && typeof cause.reason === 'string' ? cause.reason : undefined;
      if (!controller.signal.aborted) setFailed({ target, message: cause instanceof Error ? cause.message : String(cause), reason });
    } finally { if (flight.current === controller) { flight.current = null; if (!controller.signal.aborted) setBusy(false); } }
  };
  return <div className="xn-remote-reconnect" data-testid="remote-reconnect">
    <p role="status">{busy ? tf('正在连接 {0}…', [connectionId]) : tf('跟主机「{0}」的连接断了。对话和文件都还在主机上；断开时正在写的回答会停在那里。', [connectionId])}</p>
    {failed && <RemoteFailureNotice reason={failed.reason} message={failed.message} target={failed.target} />}
    {onReconnected && <button type="button" className="xn-btn xn-btn--sm xn-btn--secondary" disabled={busy} onClick={() => void reconnect()}>{tr('重新连接')}</button>}
  </div>;
}
