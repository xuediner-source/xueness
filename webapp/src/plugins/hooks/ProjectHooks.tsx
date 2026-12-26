/**
 * The hooks that a project brings (`.xueness/hooks.json`). They are programs somebody else wrote, so none is even read
 * before the switch is on, and none runs before a person has seen exactly this declaration and trusted it.
 */
import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { t as tr, tf } from '../../i18n';
import { get, post } from '../../xuenessApi';
import { ConfirmActionDialog } from '../shared';
import { hookEventLabel, hookSaveError } from './hookProblems';
import './project-hooks.css';

export type ProjectHook = { id: string; event: string; matcher: string | null; command: string; sourcePath: string; enabled: boolean; digest: string; trustState: string };
export type ProjectHookDocument = { workspace: string; featureEnabled: boolean; trustStatus: string; corruptPath: string; items: ProjectHook[]; unread: { message: string; path: string }[] };
const text = (value: unknown): string => typeof value === 'string' ? value : '';
export function parseProjectHooks(value: unknown): ProjectHookDocument {
  const row = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const list = (raw: unknown): Record<string, unknown>[] => Array.isArray(raw) ? raw.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object') : [];
  return { workspace: text(row.workspace), featureEnabled: row.featureEnabled === true, trustStatus: text(row.trustStatus), corruptPath: text(row.corruptPath),
    items: list(row.items).filter(item => /^[0-9a-f]{64}$/u.test(text(item.digest))).map(item => ({ id: text(item.id), event: text(item.event), matcher: text(item.matcher) || null, command: text(item.command), sourcePath: text(item.sourcePath), enabled: item.enabled !== false, digest: text(item.digest), trustState: text(item.trustState) })),
    unread: list(row.diagnostics).map(item => ({ message: text(item.message), path: text(item.path) })) };
}
const STATE: Record<string, string> = { trusted: '已信任', pending_trust: '还没看过，不会运行', stale_trust: '设置变过，要重新看一次' };

export function ProjectHooks({ root }: { root?: string | null }): React.JSX.Element | null {
  const [document, setDocument] = React.useState<ProjectHookDocument | null>(null), [error, setError] = React.useState(''), [busy, setBusy] = React.useState(false);
  const [asking, setAsking] = React.useState<ProjectHook | null>(null);
  const current = React.useRef(root); current.current = root;
  const load = React.useCallback(async (request: () => Promise<unknown>, of: string | null | undefined) => {
    setBusy(true);
    try { const next = parseProjectHooks(await request()); if (current.current === of) { setDocument(next); setError(''); } }
    catch (problem) { if (current.current === of) setError((problem as { code?: unknown } | null)?.code === 'hook_changed' ? tr('这个钩子刚刚被改过，请看一下现在的内容再决定。') : hookSaveError(problem)); }
    finally { if (current.current === of) setBusy(false); }
  }, []);
  const refresh = React.useCallback(() => root ? load(() => get<unknown>(`/api/resources/hooks/trust?root=${encodeURIComponent(root)}`), root) : undefined, [load, root]);
  React.useEffect(() => { setDocument(null); setError(''); void refresh(); }, [refresh]);
  if (!root) return null;
  const decide = async (body: Record<string, unknown>) => { await load(() => post<unknown>('/api/resources/hooks/trust', { ...body, root, confirmed: true }), root); if (body.decision) void refresh(); };
  const corrupt = document?.trustStatus === 'corrupt';
  return <section className="xn-project-hooks" data-testid="project-hooks" aria-busy={busy}>
    <header>
      <ShieldCheck size={16} aria-hidden="true" />
      <div><h3>{tr('项目自带的钩子')}</h3><p>{tr('项目文件夹里的 .xueness/hooks.json 可以带钩子。它们是别人写的程序，所以要先打开这个开关，再逐个看过、信任，才会运行。内容改了就要重新看。')}</p></div>
      <button type="button" role="switch" aria-checked={document?.featureEnabled === true} aria-label={tr('读取项目自带的钩子')} disabled={busy || !document} className={`xn-cap-switch ${document?.featureEnabled ? 'xn-cap-switch--on' : ''}`}
        data-testid="project-hooks-switch" onClick={() => void decide({ feature: !document?.featureEnabled })}><span className="xn-cap-switch__knob" aria-hidden="true" /></button>
    </header>
    {error && <p role="alert" className="xn-project-hooks__error">{error}</p>}
    {corrupt && <p role="alert" className="xn-project-hooks__error">{tf('信任记录的文件坏了，所以一个都不会运行。请修好或删掉它：{0}', [document?.corruptPath ?? ''])}</p>}
    {document?.featureEnabled && !document.items.length && <p className="xn-project-hooks__empty">{tf('「{0}」没有带钩子。', [document.workspace || root])}</p>}
    {document?.featureEnabled && document.items.length > 0 && <ul>{document.items.map(item => <li key={item.digest} data-state={item.enabled ? item.trustState : 'off'}>
      <div><strong>{hookEventLabel(item.event)}</strong>{item.matcher && <span>{tf('只对 {0}', [item.matcher])}</span>}<code>{item.command}</code><small>{item.sourcePath}</small></div>
      <div><span>{tr(item.enabled ? STATE[item.trustState] ?? item.trustState : '在项目里关着')}</span>
        {item.trustState === 'trusted' ? <button type="button" disabled={busy || corrupt} onClick={() => void decide({ decision: 'revoke', digests: [item.digest] })}>{tr('不再信任')}</button>
          : item.enabled && <button type="button" disabled={busy || corrupt} data-testid="project-hooks-trust" onClick={() => setAsking(item)}>{tr('信任')}</button>}</div>
    </li>)}</ul>}
    {!!document?.unread.length && <details><summary>{tf('有 {0} 处读不懂，没有列出', [document.unread.length])}</summary><ul>{document.unread.map((item, index) => <li key={index}><code>{item.path}</code> {item.message}</li>)}</ul></details>}
    <ConfirmActionDialog open={asking !== null} title={tr('信任这个钩子？')} confirmLabel={tr('信任')} busy={busy}
      description={asking ? tf('以后在这个项目里，「{0}」就会在你的电脑上运行：{1}', [hookEventLabel(asking.event), asking.command]) : ''}
      onCancel={() => setAsking(null)} onConfirm={() => { const item = asking; setAsking(null); if (item) void decide({ decision: 'trust', digests: [item.digest] }); }} />
  </section>;
}
