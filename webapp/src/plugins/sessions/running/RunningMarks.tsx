/** The small drawings: a sub-agent's symbol with an electron on its orbit, and light in a prism for a gateway. */
import { useEffect, useState } from 'react';
import { t as tr, tf } from '../../../i18n';
import { subagentSymbol } from '../subagentRows';
import { gatewayName } from './activityNotes';
import type { Gateway } from './activityStore';
import './running.css';

export function AgentMark({ id, status }: { id: string; status: string }) {
  return <span className="xn-run__mark" data-status={status} aria-hidden="true">{subagentSymbol(id)}</span>;
}
/** Two orbits and a nucleus; the electrons move while something runs. */
export function AtomMark({ running, size = 16 }: { running: boolean; size?: number }) {
  return <svg className="xn-run__atom" data-running={running || undefined} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
    <circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" />
    {[-32, 32].map(angle => <g key={angle} transform={`rotate(${angle} 8 8)`}><ellipse cx="8" cy="8" rx="6.9" ry="2.9" /><circle className="xn-run__electron" r="1.3" fill="currentColor" stroke="none" /></g>)}
  </svg>;
}
/** Light goes in white and comes out in its colours; it moves while requests are under way. */
export function PrismMark({ state, active, size = 16 }: { state: string; active: boolean; size?: number }) {
  return <svg className="xn-run__prism" data-state={state} data-active={active || undefined} width={size} height={size} viewBox="0 0 16 16" fill="none" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M.8 9.6 5.6 8.2" stroke="currentColor" /><path d="M10.2 7.4 15.2 5.2" /><path d="M10.6 8.4 15.2 8.2" /><path d="M11 9.4 15.2 11.2" /><path d="M8 2.6 12.6 12H3.4Z" stroke="currentColor" />
  </svg>;
}

/** A string between two ends, swinging while something runs behind the conversation. */
export function StringMark({ running, size = 16 }: { running: boolean; size?: number }) {
  return <svg className="xn-run__string" data-running={running || undefined} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" aria-hidden="true">
    <path d="M1.6 8h12.8" opacity=".3" /><path d="M1.6 8C3.7 2.6 5.9 2.6 8 8s4.3 5.4 6.4 0" /><circle cx="1.6" cy="8" r="1.1" fill="currentColor" stroke="none" /><circle cx="14.4" cy="8" r="1.1" fill="currentColor" stroke="none" />
  </svg>;
}

/** The pointer with an electron on its way round it: the computer is being worked. */
export function ControlMark({ size = 16 }: { size?: number }) {
  return <svg className="xn-run__control" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
    <g transform="rotate(-28 8 8)"><ellipse cx="8" cy="8" rx="6.9" ry="3.1" /><circle className="xn-run__electron" r="1.4" fill="currentColor" stroke="none" /></g>
    <path d="M6.1 4.4v6.8l1.8-1.6 1.1 2.5 1.2-.6-1.1-2.4 2.3-.2z" fill="currentColor" stroke="none" />
  </svg>;
}

/** How long something has been going on; counts on its own while it is shown. */
export function Elapsed({ from, to, skew }: { from: number | null; to: number | null; skew: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (to !== null || from === null) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [from, to]);
  return from === null ? null : <time>{duration((to ?? now + skew) - from)}</time>;
}
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000)), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  return hours ? tf('{0} 时 {1} 分', [hours, minutes % 60]) : minutes ? tf('{0} 分 {1} 秒', [minutes, seconds % 60]) : tf('{0} 秒', [seconds]);
}

/** What a gateway is doing, in one line. */
export function gatewayWords(gateway: Gateway): string {
  if (gateway.active > 0) return tf('正在处理 {0} 个请求', [gateway.active]);
  switch (gateway.state) {
    case 'running': return tr('运行中');
    case 'starting': return tr('正在启动…');
    case 'stopping': return tr('正在停止…');
    case 'failed': return tr('没有启动成功');
    default: return tr('未启动，用到时会自动启动');
  }
}
export function GatewayChip({ gateway, onOpen }: { gateway: Gateway; onOpen: () => void }) {
  const name = gatewayName(gateway.id), words = gatewayWords(gateway);
  return <button type="button" className="xn-run-gateway" data-state={gateway.state} data-active={gateway.active > 0 || undefined} aria-label={`${tf('{0} 网关', [name])}：${words}`} data-tip={words} data-testid="gateway-chip" onClick={onOpen}>
    <PrismMark state={gateway.state} active={gateway.active > 0} /><span>{name}</span>{gateway.active > 1 && <b aria-hidden="true">{gateway.active}</b>}
  </button>;
}
