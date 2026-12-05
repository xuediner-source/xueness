import React, { useEffect, useState } from 'react';
import { Activity, RefreshCw, Trash2 } from 'lucide-react';
import { t as tr } from '../../i18n';
import { EmptyState } from '../../ui/primitives';
import { clockTime } from './browserPaneModel';
import type { BrowserSessionRegistry, BrowserTab } from './browserSessionRegistry';

export function BrowserDiagnosticsView({
  tab,
  registry,
  remote,
  locked,
}: {
  tab: BrowserTab;
  registry: BrowserSessionRegistry;
  remote: boolean;
  locked: boolean;
}): React.JSX.Element {
  const [failedOnly, setFailedOnly] = useState(false);

  const load = (clear = false) => {
    if (!remote && registry.fetchDiagnostics) {
      void registry.fetchDiagnostics(tab, { failedOnly, clear });
    } else if (!locked) {
      void registry.act(tab, { action: 'diagnostics', failedOnly, clear });
    }
  };

  useEffect(() => {
    if (!tab.url && tab.source !== 'agent') return;
    if (!remote) void registry.fetchDiagnostics?.(tab, { failedOnly });
  }, [tab.pageId, tab.url, tab.source, failedOnly, remote, registry]);

  const diag = tab.diagnostics;
  const pageErrors = diag?.pageErrors ?? [];
  const consoleLogs = diag?.consoleLogs ?? [];
  const network = diag?.network ?? [];
  const downloads = diag?.downloads ?? [];

  return (
    <div className="xn-browser-diag">
      <div className="xn-browser-diag__bar">
        <button type="button" onClick={() => load(false)} disabled={remote && locked}>
          <RefreshCw size={12} aria-hidden="true" />{tr('刷新')}
        </button>
        <button type="button" onClick={() => load(true)} disabled={remote && locked}>
          <Trash2 size={12} aria-hidden="true" />{tr('清空')}
        </button>
        <label className="xn-browser-diag__filter">
          <input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} />
          {tr('仅显示异常/失败')}
        </label>
      </div>
      {!diag ? (
        <EmptyState compact icon={<Activity size={17} />} title={tr('暂无诊断记录')} hint={tr('页面控制台输出、脚本错误、网络请求与下载会显示在这里。')}
          action={<button type="button" className="xn-browser-button" onClick={() => load(false)}>{tr('读取诊断')}</button>} />
      ) : (
        <div className="xn-browser-diag__sections">
          {pageErrors.length > 0 && (
            <section>
              <h4>{tr('页面异常')} ({pageErrors.length})</h4>
              <ul>{pageErrors.slice(-15).reverse().map((err, i) => (
                <li key={i} data-level="error"><time>{clockTime(err.at)}</time><code>{err.message}</code></li>
              ))}</ul>
            </section>
          )}
          <section>
            <h4>{tr('控制台')} ({consoleLogs.length})</h4>
            {consoleLogs.length ? (
              <ul>{consoleLogs.slice(-25).reverse().map((log, i) => (
                <li key={i} data-level={log.level}><time>{clockTime(log.at)}</time><b>{log.level}</b><code>{log.text}</code></li>
              ))}</ul>
            ) : <p className="xn-browser-diag__empty">{tr('没有控制台消息')}</p>}
          </section>
          <section>
            <h4>{tr('网络请求')} ({network.length})</h4>
            {network.length ? (
              <ul>{network.slice(-25).reverse().map((req, i) => (
                <li key={i} data-level={req.failed ? 'error' : 'ok'} title={req.errorText || req.url}>
                  <b>{req.failed ? (req.status || 'FAIL') : req.status}</b>
                  <span>{req.method}</span>
                  <code>{req.url}{req.errorText ? ` (${req.errorText})` : ''}</code>
                  <small>{req.durationMs}ms</small>
                </li>
              ))}</ul>
            ) : <p className="xn-browser-diag__empty">{tr('没有网络记录')}</p>}
          </section>
          {downloads.length > 0 && (
            <section>
              <h4>{tr('下载文件')} ({downloads.length})</h4>
              <ul>{downloads.map((dl, i) => (
                <li key={i}><b>{dl.filename}</b><code>{dl.path}</code><small>{Math.max(1, Math.round(dl.bytes / 1024))} KB</small></li>
              ))}</ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
