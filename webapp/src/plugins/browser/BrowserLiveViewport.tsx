import React, { useEffect, useRef, useState } from 'react';
import { AppWindow, Bot, Camera, Globe, Hand, LoaderCircle, Radio } from 'lucide-react';
import { t as tr, tf } from '../../i18n';
import { EmptyState } from '../../ui/primitives';
import {
  actionVerb, hasBlockingNativeOverlay, isOverlayMutation, nativeTabIdOf, syncNativeBounds,
  type IabTab, type InAppBrowserBridge,
} from './browserPaneModel';
import type { BrowserAction, BrowserSessionRegistry, BrowserTab } from './browserSessionRegistry';

const FORWARD_KEYS = new Set([
  'Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'Insert', 'Home', 'End',
  'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
]);

function keyChord(event: React.KeyboardEvent): string | null {
  const mods: string[] = [];
  if (event.ctrlKey) mods.push('Control');
  if (event.shiftKey && event.key.length > 1) mods.push('Shift');
  if (event.altKey) mods.push('Alt');
  if (event.metaKey) mods.push('Meta');
  const k = event.key === ' ' ? 'Space' : event.key;
  if (k === 'Space' || FORWARD_KEYS.has(k) || /^F([1-9]|1[0-2])$/.test(k)) {
    return mods.length ? `${mods.join('+')}+${k}` : k;
  }
  if (mods.some((m) => m !== 'Shift') && /^[A-Za-z0-9]$/.test(k)) {
    return `${mods.join('+')}+${k}`;
  }
  return null;
}

export interface BrowserLiveViewportProps {
  tab: BrowserTab;
  tabLabel: string;
  registry: BrowserSessionRegistry;
  remote: boolean;
  fit: boolean;
  locked: boolean;
  takeover: boolean;
  liveStream: boolean;
  nativeBridge?: InAppBrowserBridge | null;
  iabTab?: IabTab | null;
  nativeOccluded?: boolean;
  nativeOccludedReason?: string;
  onToggleFit(): void;
  onImageLoad(size: { w: number; h: number }): void;
  onRunAction(action: BrowserAction): void;
  onRefreshFrame?: () => void | Promise<unknown>;
}

export function BrowserLiveViewport({
  tab, tabLabel, registry, remote, fit, locked, takeover, liveStream,
  nativeBridge = null, iabTab = null, nativeOccluded = false, nativeOccludedReason = '',
  onToggleFit, onImageLoad, onRunAction, onRefreshFrame,
}: BrowserLiveViewportProps): React.JSX.Element {
  const [promptInput, setPromptInput] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [overlayBlocked, setOverlayBlocked] = useState(false);
  const [nativeVisible, setNativeVisible] = useState(false);
  const [indicatorTick, setIndicatorTick] = useState(0);
  const lastWheelAt = useRef(0);
  const hostRef = useRef<HTMLDivElement>(null);
  const vpW = tab.telemetry?.viewportWidth || 1280;
  const vpH = tab.telemetry?.viewportHeight || 800;
  const nativeActive = Boolean(nativeBridge && !remote);
  const liveUrl = iabTab?.url || tab.url;
  const hasNativePage = Boolean(liveUrl || tab.source === 'agent' || iabTab);
  const nativeTabId = nativeTabIdOf(tab);
  const controlMode: 'agent' | 'human' = (iabTab?.controlMode === 'agent' || tab.busy) ? 'agent' : 'human';

  useEffect(() => {
    setPromptInput(tab.pendingDialog?.defaultValue ?? '');
  }, [tab.pendingDialog?.message, tab.pendingDialog?.defaultValue]);

  useEffect(() => {
    if (!nativeActive || !nativeBridge) return;
    let disposed = false;
    let rafId = 0;
    let lastBoundsKey = '';
    let lastVisKey = '';

    const sync = () => {
      if (disposed) return;
      const el = hostRef.current;
      const blocked = Boolean(
        nativeOccluded || tab.pending || tab.pendingDialog
        || document.visibilityState === 'hidden' || hasBlockingNativeOverlay(el),
      );
      setOverlayBlocked(prev => (prev === blocked ? prev : blocked));
      const rect = el?.getBoundingClientRect();
      const hasRect = Boolean(rect && rect.width >= 10 && rect.height >= 10);
      if (hasRect && rect) {
        const bounds = {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
        const bKey = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
        if (bKey !== lastBoundsKey) {
          lastBoundsKey = bKey;
          void syncNativeBounds(nativeBridge, bounds);
        }
      }
      const shouldShow = Boolean(hasNativePage && hasRect && !blocked && !tab.disposed);
      const vKey = shouldShow ? `1:${nativeTabId}` : '0';
      if (vKey !== lastVisKey) {
        lastVisKey = vKey;
        setNativeVisible(shouldShow);
        void Promise.resolve(nativeBridge.setVisible?.(shouldShow, shouldShow ? nativeTabId : undefined)).catch(() => undefined);
      }
    };

    const schedule = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => { rafId = 0; sync(); });
    };

    sync();
    schedule();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    if (ro && hostRef.current) ro.observe(hostRef.current);
    if (ro && document.documentElement) ro.observe(document.documentElement);
    const mo = typeof MutationObserver !== 'undefined' && document.body
      ? new MutationObserver((records) => { if (isOverlayMutation(records)) schedule(); })
      : null;
    mo?.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'aria-modal', 'hidden', 'data-state'] });
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target === document || target === window || (target instanceof Node && hostRef.current && target.contains(hostRef.current))) {
        schedule();
      }
    };
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('visibilitychange', schedule);

    return () => {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('visibilitychange', schedule);
      void Promise.resolve(nativeBridge.setVisible?.(false)).catch(() => undefined);
    };
  }, [nativeActive, nativeBridge, nativeTabId, hasNativePage, nativeOccluded, Boolean(tab.pending), Boolean(tab.pendingDialog), tab.disposed]);

  useEffect(() => {
    if (nativeActive || remote || !liveStream || (!tab.url && tab.source !== 'agent') || tab.disposed) return;
    let cancelled = false;
    let timer = 0;
    const scheduleNext = (delay: number) => {
      if (cancelled || document.visibilityState === 'hidden') return;
      window.clearTimeout(timer);
      timer = window.setTimeout(poll, delay);
    };
    const poll = async () => {
      timer = 0;
      if (cancelled || document.visibilityState === 'hidden') return;
      if (tab.busy || tab.pending) {
        scheduleNext(750);
        return;
      }
      await registry.fetchFrame(tab);
      scheduleNext(650);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        window.clearTimeout(timer);
        timer = 0;
      } else {
        scheduleNext(150);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    scheduleNext(250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [nativeActive, remote, liveStream, tab.pageId, tab.url, tab.source, tab.disposed, tab.busy, Boolean(tab.pending), registry]);

  useEffect(() => {
    const at = tab.lastIndicator?.at;
    if (!at) return;
    const remaining = 8000 - (Date.now() - at);
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => setIndicatorTick((n) => n + 1), remaining + 20);
    return () => window.clearTimeout(timer);
  }, [tab.lastIndicator?.at]);

  const toViewportPoint = (event: React.MouseEvent<HTMLImageElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(vpW, Math.round(((event.clientX - rect.left) / Math.max(1, rect.width)) * vpW)));
    const y = Math.max(0, Math.min(vpH, Math.round(((event.clientY - rect.top) / Math.max(1, rect.height)) * vpH)));
    return { x, y };
  };

  const handleStageKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!takeover || remote) return;
    const chord = keyChord(event);
    if (chord) {
      event.preventDefault();
      event.stopPropagation();
      void registry.interact(tab, { kind: 'key', key: chord });
      return;
    }
    if (!event.ctrlKey && !event.altKey && !event.metaKey && event.key.length === 1) {
      event.preventDefault();
      event.stopPropagation();
      void registry.interact(tab, { kind: 'type', text: event.key });
    }
  };

  const handleWheel = (event: React.WheelEvent<HTMLImageElement>) => {
    if (!takeover || remote) return;
    const now = performance.now();
    if (now - lastWheelAt.current < 120) return;
    lastWheelAt.current = now;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(vpW, Math.round(((event.clientX - rect.left) / Math.max(1, rect.width)) * vpW)));
    const y = Math.max(0, Math.min(vpH, Math.round(((event.clientY - rect.top) / Math.max(1, rect.height)) * vpH)));
    void registry.interact(tab, { kind: 'wheel', x, y, deltaX: Math.round(event.deltaX), deltaY: Math.round(event.deltaY) });
  };

  const handlePlaceholderScreenshot = () => {
    if (tab.source === 'agent' && !remote) {
      if (capturing) return;
      setCapturing(true);
      void Promise.resolve(onRefreshFrame ? onRefreshFrame() : registry.fetchFrame(tab))
        .finally(() => setCapturing(false));
      return;
    }
    onRunAction({ action: 'screenshot' });
  };

  void indicatorTick;
  const indicator = tab.lastIndicator && Date.now() - tab.lastIndicator.at < 8000 ? tab.lastIndicator : null;
  const dlg = tab.pendingDialog;

  return (
    <div className="xn-browser-viewport-wrap">
      {dlg && (
        <div className="xn-browser-dialogbar" role="alertdialog" aria-label={tr('浏览器弹窗')}>
          <span className="xn-browser-dialogbar__kind">{dlg.type.toUpperCase()}</span>
          <span className="xn-browser-dialogbar__msg">{dlg.message || tr('网页请求确认')}</span>
          {dlg.type === 'prompt' && (
            <input
              value={promptInput}
              maxLength={1000}
              onChange={(e) => setPromptInput(e.target.value)}
              placeholder={tr('输入回复内容')}
              aria-label={tr('弹窗回复')}
            />
          )}
          <div className="xn-browser-dialogbar__btns">
            <button type="button" className="xn-browser-button" onClick={() => void registry.interact(tab, { kind: 'dialog', decision: 'dismiss' })}>{tr('取消')}</button>
            <button type="button" className="xn-browser-button xn-browser-button--primary" onClick={() => void registry.interact(tab, { kind: 'dialog', decision: 'accept', ...(dlg.type === 'prompt' ? { promptText: promptInput } : {}) })}>{tr('确定')}</button>
          </div>
        </div>
      )}
      {nativeActive ? (
        <>
          <div className="xn-browser-native-bar" data-testid="browser-native-status" data-control={controlMode}>
            <span className="xn-browser-native-badge" data-visible={nativeVisible || undefined}>
              <AppWindow size={12} aria-hidden="true" />
              {tr('原生内置浏览器')}
            </span>
            <span className="xn-browser-native-ctrl" data-mode={controlMode}>
              {controlMode === 'agent' ? <Bot size={12} aria-hidden="true" /> : <Hand size={12} aria-hidden="true" />}
              {controlMode === 'agent' ? tr('Agent 控制中') : tr('人工控制')}
            </span>
            <span className="xn-browser-native-url" title={liveUrl || ''}>{liveUrl || tr('尚未打开网页')}</span>
            {(overlayBlocked || nativeOccluded) && hasNativePage && (
              <span className="xn-browser-native-paused">{tr('原生视图已暂隐')}</span>
            )}
          </div>
          <div
            ref={hostRef}
            className="xn-browser-native-host"
            data-testid="browser-native-host"
            data-visible={nativeVisible ? 'true' : 'false'}
            data-occluded={(overlayBlocked || nativeOccluded) ? 'true' : undefined}
          >
            {!hasNativePage ? (
              <EmptyState icon={<Globe size={20} />} title={tr('打开一个网页')} hint={tr('在上方输入网址，或让 Agent 打开标签页；桌面端由原生内置浏览器直接呈现。')} />
            ) : (overlayBlocked || nativeOccluded) ? (
              <div className="xn-browser-native-placeholder" role="status">
                <span className="xn-browser-placeholder__icon" aria-hidden="true"><AppWindow size={22} /></span>
                <strong>{tr('原生浏览器视图已暂时隐藏')}</strong>
                <code>{liveUrl || 'about:blank'}</code>
                <p>{nativeOccludedReason || tr('当前有弹窗或浮层显示，关闭后将自动恢复原生网页视图。')}</p>
              </div>
            ) : (
              <div className="xn-browser-native-surface" aria-live="polite">
                {iabTab?.isLoading && <LoaderCircle size={16} className="xn-browser-spin" aria-hidden="true" />}
                <span>{iabTab?.isLoading ? tr('正在加载原生网页视图…') : tr('原生内置浏览器视图已就绪')}</span>
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="xn-browser-viewport" data-busy={tab.busy || undefined} data-fit={fit || undefined} data-takeover={takeover || undefined}>
          {tab.busy && tab.running && (
            <div className="xn-browser-viewport__progress" role="status"><span aria-hidden="true" />{tf('正在{0}…', [actionVerb(tab.running)])}</div>
          )}
          {takeover && (
            <div className="xn-browser-takeover-pill" role="status"><Hand size={12} aria-hidden="true" />{tr('人工接管中 · 点击/滚轮/键入直接作用于网页')}</div>
          )}
          {!takeover && liveStream && !remote && (tab.url || tab.source === 'agent') && tab.preview && (
            <div className="xn-browser-live-pill"><Radio size={11} aria-hidden="true" />{tr('实时画面')}</div>
          )}
          {tab.preview ? (
            <div
              className="xn-browser-stage"
              tabIndex={takeover && !remote ? 0 : undefined}
              aria-label={takeover ? tr('交互接管画面，可直接点击和输入') : undefined}
              onKeyDown={handleStageKeyDown}
            >
              <img
                src={tab.preview}
                alt={tf('{0} 的截图', [tabLabel])}
                draggable={false}
                onLoad={(event) => onImageLoad({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })}
                onClick={(event) => {
                  if (!takeover || remote) { onToggleFit(); return; }
                  const pt = toViewportPoint(event);
                  void registry.interact(tab, { kind: 'click', x: pt.x, y: pt.y, button: 'left' });
                }}
                onContextMenu={(event) => {
                  if (!takeover || remote) return;
                  event.preventDefault();
                  const pt = toViewportPoint(event);
                  void registry.interact(tab, { kind: 'click', x: pt.x, y: pt.y, button: 'right' });
                }}
                onWheel={handleWheel}
              />
              {indicator && (
                <div
                  className="xn-browser-indicator"
                  style={{ left: `${Math.min(98, Math.max(2, (indicator.x / vpW) * 100))}%`, top: `${Math.min(98, Math.max(2, (indicator.y / vpH) * 100))}%` }}
                  aria-hidden="true"
                >
                  <span className="xn-browser-indicator__ring" />
                  {indicator.label && <span className="xn-browser-indicator__tag">{indicator.type}: {indicator.label}</span>}
                </div>
              )}
            </div>
          ) : (tab.url || tab.source === 'agent') ? (
            <div className="xn-browser-placeholder">
              <span className="xn-browser-placeholder__icon" aria-hidden="true"><AppWindow size={22} /></span>
              <strong>{tabLabel}</strong><code>{tab.url || 'about:blank'}</code>
              <p>{tab.capturedAt ? tr('页面已变化。截图后查看最新画面。') : tr('页面已在后台打开。开启实时画面或截图查看。')}</p>
              <button type="button" className="xn-browser-button xn-browser-button--primary" disabled={locked || capturing} onClick={handlePlaceholderScreenshot}>
                <Camera size={14} />{capturing ? tr('正在截图…') : tr('截图查看')}
              </button>
            </div>
          ) : (
            <EmptyState icon={<Globe size={20} />} title={tr('打开一个网页')} hint={tr('在上方输入网址，或让 Agent 打开标签页；支持实时画面流与接管操作。')} />
          )}
        </div>
      )}
    </div>
  );
}
