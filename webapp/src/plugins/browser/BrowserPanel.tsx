import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, Camera, Code2, Globe, Hand, LoaderCircle, Maximize2,
  Minimize2, Monitor, PanelRight, Plus, Radio, RotateCw, ScanSearch, ShieldAlert,
  ShieldCheck, Smartphone, Tablet, X,
} from 'lucide-react';
import { get, post } from '../../xuenessApi';
import { t as tr, tf } from '../../i18n';
import { EmptyState } from '../../ui/primitives';
import { AddressBar, BrowserStart, ModelMark, ModelStatus, useLinger } from './BrowserChrome';
import { BrowserSessionRegistry, type BrowserAction, type BrowserDiagnosticsData, type BrowserFrameResult, type BrowserInteractInput, type BrowserTab } from './browserSessionRegistry';
import { registerBrowserLifecycle, unregisterBrowserLifecycle } from './browserLifecycle';
import type { RemoteSessionAdapter } from '../remote/remoteSessionAdapter';
import { createRemoteBrowserTransport } from './remoteBrowserTransport';
import { BrowserInspector } from './BrowserInspector';
import { BrowserLiveViewport } from './BrowserLiveViewport';
import {
  PAGE_CHANGING, actionSummary, clockTime, describeTarget, friendlyError, getInAppBrowserBridge,
  hostOf, mergeNativeTabs, nativeTabIdOf, normalizeAddress, pageUrlOf, sendsToSite,
  type IabTab, type InAppBrowserBridge,
} from './browserPaneModel';
import './browser-pane.css';

let singleton: BrowserSessionRegistry | undefined;
export function getBrowserRegistry() {
  if (!singleton) {
    singleton = new BrowserSessionRegistry({
      list: () => get('/api/browser/tabs'),
      open: sessionId => post('/api/browser/tabs', { sessionId }),
      action: (id, action) => post(`/api/browser/tabs/${encodeURIComponent(id)}/action`, action),
      cancel: (id, approval) => post(`/api/browser/tabs/${encodeURIComponent(id)}/cancel`, approval),
      close: id => post(`/api/browser/tabs/${encodeURIComponent(id)}/close`, {}),
      frame: id => get<BrowserFrameResult>(`/api/browser/tabs/${encodeURIComponent(id)}/frame`),
      interact: (id, input: BrowserInteractInput) => post<BrowserFrameResult>(`/api/browser/tabs/${encodeURIComponent(id)}/interact`, input),
      diagnostics: (id, opts) => post<BrowserDiagnosticsData>(`/api/browser/tabs/${encodeURIComponent(id)}/diagnostics`, opts ?? {}),
    });
    registerBrowserLifecycle(singleton);
  }
  return singleton;
}

const remoteRegistries = new Map<string, { registry: BrowserSessionRegistry; adapter: RemoteSessionAdapter; unsubscribe: () => void }>();
function remoteRegistry(adapter: RemoteSessionAdapter, workspace: string) {
  const key = JSON.stringify([adapter.runtimeKey, workspace]);
  const existing = remoteRegistries.get(key);
  if (existing) { registerBrowserLifecycle(existing.registry); return existing.registry; }
  for (const [oldKey, old] of remoteRegistries) if (old.adapter.owner.connectionId === adapter.owner.connectionId) { old.unsubscribe(); unregisterBrowserLifecycle(old.registry); remoteRegistries.delete(oldKey); }
  const registry = new BrowserSessionRegistry(createRemoteBrowserTransport(adapter, workspace));
  registerBrowserLifecycle(registry);
  const unsubscribe = adapter.subscribe(() => { if (!adapter.isCurrent()) unregisterBrowserLifecycle(registry); });
  remoteRegistries.set(key, { registry, adapter, unsubscribe });
  return registry;
}

const unavailableRegistry = new BrowserSessionRegistry({
  list: async () => ({ tabs: [] }),
  open: async () => { throw new Error('Remote browser unavailable'); },
  action: async () => { throw new Error('Remote browser unavailable'); },
  cancel: async () => { throw new Error('Remote browser unavailable'); },
  close: async () => undefined,
});

const AUTO_CAPTURE_KEY = 'xueness.browser.autoCapture';
const LIVE_STREAM_KEY = 'xueness.browser.liveStream';
const INSPECTOR_KEY = 'xueness.browser.inspector';
/** The inspector opens when it is asked for, and stays as it was left. */
const inspectorWanted = (): boolean => { try { return localStorage.getItem(INSPECTOR_KEY) === 'on'; } catch { return false; } };
const readFlag = (key: string): boolean => { try { return localStorage.getItem(key) !== 'off'; } catch { return true; } };
const tabLabel = (tab: BrowserTab, iab?: IabTab | null): string => {
  const title = iab?.title || tab.title;
  const url = pageUrlOf(tab, iab);
  return (title && title !== 'Browser' && title !== 'about:blank' ? title : '') || hostOf(url) || tr('新标签页');
};

function ApprovalBar({ tab, onApprove, onCancel }: { tab: BrowserTab; onApprove(): void; onCancel(): void }) {
  const approve = useRef<HTMLButtonElement>(null);
  const pending = tab.pending!;
  useEffect(() => { approve.current?.focus(); }, [pending.approvalId]);
  const sends = sendsToSite(pending.action);
  return <div className="xn-browser-approval" role="alertdialog" aria-label={tr('批准这次浏览器操作')} data-sends={sends || undefined}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel(); } }}>
    <span className="xn-browser-approval__icon" aria-hidden="true">{sends ? <ShieldAlert size={16} /> : <ShieldCheck size={16} />}</span>
    <div className="xn-browser-approval__copy">
      <strong>{actionSummary(pending.action, describeTarget(tab.tree, pending.action.selector))}</strong>
      <span>{sends ? tr('这会向网站发出请求，可能提交数据。') : tr('只读取当前页面，不会改变它。')}</span>
      <details><summary>{tr('批准的确切内容')}</summary><code>{pending.subject}</code></details>
    </div>
    <div className="xn-browser-approval__actions">
      <button type="button" className="xn-browser-button" onClick={onCancel}>{tr('取消')}<kbd>Esc</kbd></button>
      <button ref={approve} type="button" className="xn-browser-button xn-browser-button--primary" onClick={onApprove}>{tr('允许一次')}<kbd>↵</kbd></button>
    </div>
  </div>;
}

function BrowserView({
  tab, registry, remote, allowLocalhost, nativeBridge, iabTab, isNativeOnly, waiting, onOpenChat,
}: {
  tab: BrowserTab;
  registry: BrowserSessionRegistry;
  remote: boolean;
  allowLocalhost: boolean;
  nativeBridge: InAppBrowserBridge | null;
  iabTab: IabTab | null;
  isNativeOnly: boolean;
  waiting: boolean;
  onOpenChat?: () => void;
}) {
  const isNative = Boolean(nativeBridge && !remote);
  const liveUrl = pageUrlOf(tab, iabTab);
  const [address, setAddress] = useState(liveUrl);
  /** Where the person is on the way to. */
  const [going, setGoing] = useState('');
  const [editing, setEditing] = useState(false);
  const [addressError, setAddressError] = useState('');
  const [inspector, setInspector] = useState(inspectorWanted);
  const [fit, setFit] = useState(true);
  const [takeover, setTakeover] = useState(false);
  const [liveStream, setLiveStream] = useState(() => !remote && readFlag(LIVE_STREAM_KEY));
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [autoCapture, setAutoCapture] = useState(() => readFlag(AUTO_CAPTURE_KEY));
  const addressRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!editing) setAddress(going || liveUrl); }, [liveUrl, editing, going]);
  useEffect(() => { setGoing(''); }, [liveUrl]);
  useEffect(() => { if (remote || isNative || (!liveUrl && tab.source !== 'agent')) setTakeover(false); }, [remote, isNative, liveUrl, tab.source]);

  const locked = Boolean(tab.busy || tab.pending);
  const hasPage = Boolean(liveUrl || tab.source === 'agent' || iabTab?.isLoading);
  const canNavigate = Boolean(tab.sessionId || isNative);
  const nativeTabId = nativeTabIdOf(tab);
  const working = useLinger(Boolean(iabTab?.acting));
  // A new tab is there to be given an address.
  useEffect(() => { if (isNative && !hasPage) addressRef.current?.focus(); }, [isNative, hasPage]);
  const run = async (action: BrowserAction, approved = false) => {
    await registry.act(tab, action, approved);
    if (action.action === 'navigate' && tab.error) setAddress(liveUrl);
    if (approved && autoCapture && !liveStream && !isNative && PAGE_CHANGING.has(action.action) && !tab.error && !tab.pending && !tab.disposed) {
      void registry.act(tab, { action: 'screenshot' });
    }
  };
  const cancel = async () => { await registry.cancel(tab); setAddress(liveUrl); };
  const navigate = (raw: string) => {
    if (!canNavigate) return;
    const next = normalizeAddress(raw, allowLocalhost);
    if ('error' in next) { setAddressError(next.error); return; }
    setAddressError(''); setAddress(next.url); addressRef.current?.blur();
    if (isNative && nativeBridge?.navigate) {
      setGoing(next.url);
      void nativeBridge.navigate({ tabId: nativeTabId, url: next.url }).finally(() => setGoing('')).then(res => {
        if (res && res.ok === false && res.error) setAddressError(friendlyError(res.error, 'navigate'));
      }).catch(err => setAddressError(friendlyError(String(err), 'navigate')));
      return;
    }
    void run({ action: 'navigate', url: next.url });
  };
  const resizeTo = (width: number, height: number) => {
    if (!remote && (tab.source === 'agent' || tab.telemetry)) void registry.interact(tab, { kind: 'resize', width, height });
    else if (tab.sessionId && !isNativeOnly) void run({ action: 'resize', width, height });
  };

  const tel = tab.telemetry;
  const lastAction = tab.log?.at(-1)?.action.action;
  const canBack = isNative && iabTab ? iabTab.canGoBack : (!remote && tel ? tel.canGoBack : true);
  const canForward = isNative && iabTab ? iabTab.canGoForward : (!remote && tel ? tel.canGoForward : true);
  const nativeOccluded = Boolean(tab.pending || tab.pendingDialog);
  const nativeOccludedReason = tab.pending ? tr('等待操作批准，完成后自动恢复原生网页视图。')
    : tab.pendingDialog ? tr('处理网页弹窗中，完成后自动恢复原生网页视图。') : '';

  return <div className="xn-browser__view" onKeyDown={event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') { event.preventDefault(); addressRef.current?.focus(); }
  }}>
    <div className="xn-browser-toolbar">
      <button type="button" className="xn-browser-icon" disabled={locked || !hasPage || !canBack}
        onClick={() => isNative && nativeBridge?.goBack ? void nativeBridge.goBack(nativeTabId) : !remote ? void registry.interact(tab, { kind: 'back' }) : void run({ action: 'back' })}
        aria-label={tr('后退')} title={tr('后退')}><ArrowLeft size={15} /></button>
      <button type="button" className="xn-browser-icon" disabled={locked || !hasPage || !canForward}
        onClick={() => isNative && nativeBridge?.goForward ? void nativeBridge.goForward(nativeTabId) : !remote ? void registry.interact(tab, { kind: 'forward' }) : void run({ action: 'forward' })}
        aria-label={tr('前进')} title={tr('前进')}><ArrowRight size={15} /></button>
      <button type="button" className="xn-browser-icon" disabled={locked || !hasPage}
        onClick={event => isNative && nativeBridge?.reload
          ? void nativeBridge.reload({ tabId: nativeTabId, ignoreCache: event.shiftKey })
          : (!remote && (tab.source === 'agent' || tel)) ? void registry.interact(tab, { kind: 'reload' }) : void run({ action: 'refresh' })}
        aria-label={tr('重新加载')} title={isNative ? tr('重新加载（按住 Shift 忽略缓存）') : tr('重新加载')}><RotateCw size={15} /></button>
      <AddressBar inputRef={addressRef} value={address} liveUrl={liveUrl} editing={editing} disabled={locked || !canNavigate} invalid={Boolean(addressError)}
        placeholder={canNavigate ? (allowLocalhost ? tr('输入 HTTPS 或 localhost 网址') : tr('输入 HTTPS 网址，例如 example.com')) : tr('Agent 托管标签页（只读地址栏）')}
        onEditing={setEditing} onChange={value => { setAddress(value); setAddressError(''); }} onReset={() => { setAddress(liveUrl); setAddressError(''); }} onSubmit={navigate}>
        <ModelStatus working={working} step={iabTab?.step} waiting={waiting} onOpenChat={onOpenChat} />
      </AddressBar>
      {!isNative && <>
        <button type="button" className="xn-browser-icon" disabled={locked || !hasPage} aria-pressed={tel?.viewportWidth === 1280} onClick={() => resizeTo(1280, 800)} aria-label={tr('桌面视口')} title="1280×800"><Monitor size={14} /></button>
        <button type="button" className="xn-browser-icon" disabled={locked || !hasPage} aria-pressed={tel?.viewportWidth === 768} onClick={() => resizeTo(768, 1024)} aria-label={tr('平板视口')} title="768×1024"><Tablet size={14} /></button>
        <button type="button" className="xn-browser-icon" disabled={locked || !hasPage} aria-pressed={tel?.viewportWidth === 390} onClick={() => resizeTo(390, 844)} aria-label={tr('手机视口')} title="390×844"><Smartphone size={14} /></button>
      </>}
      {!remote && !isNative && (
        <button type="button" className="xn-browser-icon" disabled={!hasPage} aria-pressed={liveStream} onClick={() => {
          const next = !liveStream; setLiveStream(next);
          try { localStorage.setItem(LIVE_STREAM_KEY, next ? 'on' : 'off'); } catch {}
        }} aria-label={tr('实时画面')} title={liveStream ? tr('暂停实时画面流') : tr('开启实时画面流')}><Radio size={14} /></button>
      )}
      {!remote && !isNative && (
        <button type="button" className="xn-browser-icon" disabled={!hasPage} aria-pressed={takeover} onClick={() => {
          if (!takeover && !liveStream) setLiveStream(true);
          setTakeover(v => !v);
        }} aria-label={tr('接管控制')} title={tr('接管控制（点击/滚轮/键盘直达网页）')}><Hand size={14} /></button>
      )}
      {isNative && nativeBridge?.openDevTools && (
        <button type="button" className="xn-browser-icon" disabled={!hasPage} aria-pressed={Boolean(iabTab?.devToolsOpen)}
          onClick={() => void (iabTab?.devToolsOpen ? nativeBridge.closeDevTools?.(nativeTabId) : nativeBridge.openDevTools?.({ tabId: nativeTabId, mode: 'detach' }))}
          aria-label={tr('开发者工具')} title={iabTab?.devToolsOpen ? tr('关闭开发者工具') : tr('打开开发者工具')}><Code2 size={14} /></button>
      )}
      {!isNative && !isNativeOnly && (tab.sessionId || (!remote && tab.source === 'agent')) && (
        <button type="button" className="xn-browser-icon" disabled={locked || !hasPage}
          onClick={() => tab.source === 'agent' && !remote ? void registry.fetchFrame(tab) : void run({ action: 'screenshot' })}
          aria-label={tr('截图')} title={tr('截图')}><Camera size={14} /></button>
      )}
      {!isNative && tab.sessionId && !isNativeOnly && (
        <button type="button" className="xn-browser-icon" disabled={locked || !hasPage} onClick={() => void run({ action: 'screenshot', annotate: true })} aria-label={tr('标注截图')} title={tr('Set-of-Mark 元素标注截图')}><ScanSearch size={14} /></button>
      )}
      <button type="button" className="xn-browser-icon" aria-pressed={inspector} disabled={!hasPage} onClick={() => { const next = !inspector; setInspector(next); try { localStorage.setItem(INSPECTOR_KEY, next ? 'on' : 'off'); } catch { /* not kept */ } }} aria-label={tr('检查器')} title={tr('检查器')}><PanelRight size={15} /></button>
      <span className="xn-browser-line" data-state={iabTab?.isLoading || tab.busy ? 'loading' : working ? 'working' : undefined} aria-hidden="true" />
    </div>
    {addressError && <p className="xn-browser-hint" role="alert">{addressError}</p>}
    {tab.pending && <ApprovalBar tab={tab} onApprove={() => void run(tab.pending!.action, true)} onCancel={() => void cancel()} />}
    {tab.error && !tab.pending && <p className="xn-browser-error" role="alert">{friendlyError(tab.error, lastAction)}</p>}
    <div className="xn-browser__body" data-inspector={inspector && hasPage ? true : undefined}>
      <BrowserLiveViewport
        tab={tab} tabLabel={tabLabel(tab, iabTab)} registry={registry} remote={remote} fit={fit} locked={locked}
        takeover={takeover} liveStream={liveStream} nativeBridge={nativeBridge} iabTab={iabTab}
        nativeOccluded={nativeOccluded} nativeOccludedReason={nativeOccludedReason}
        onToggleFit={() => setFit(v => !v)} onImageLoad={setSize}
        onRunAction={action => void run(action)}
        onRefreshFrame={() => registry.fetchFrame(tab)}
      />
      {inspector && hasPage && <BrowserInspector tab={tab} registry={registry} remote={remote} allowLocalhost={allowLocalhost} locked={locked}
        onNavigate={url => { setAddress(url); navigate(url); }} />}
    </div>
    {!isNative && <footer className="xn-browser-status">
      {tel && <span>{tel.viewportWidth}×{tel.viewportHeight} · {tel.scrollPercentY}%</span>}
      {tab.preview && tab.capturedAt && <span>{tf('截图于 {0}', [clockTime(tab.capturedAt)])}{!tel && size ? ` · ${size.w}×${size.h}` : ''}</span>}
      {tab.preview && <button type="button" onClick={() => setFit(value => !value)}>{fit ? <Maximize2 size={12} aria-hidden="true" /> : <Minimize2 size={12} aria-hidden="true" />}{fit ? tr('实际大小') : tr('适应宽度')}</button>}
      {tab.sessionId && (
        <label className="xn-browser-status__auto"><input type="checkbox" checked={autoCapture} onChange={event => {
          const next = event.target.checked; setAutoCapture(next);
          try { localStorage.setItem(AUTO_CAPTURE_KEY, next ? 'on' : 'off'); } catch {}
        }} />{tr('页面变化后请求截图')}</label>
      )}
      <span className="xn-browser-status__note"><ShieldCheck size={11} aria-hidden="true" />{
        remote ? tr('远程工作区 · 每个操作单独批准')
        : tab.source === 'agent' ? tr('Agent 会话标签 · 支持接管')
        : tr('每个操作单独批准')
      }</span>
    </footer>}
  </div>;
}

export function BrowserPanel({ sessionId, workspaceId = '', remote = false, remoteAdapter, waiting = false, onOpenChat }: {
  sessionId: string | null; workspaceId?: string; remote?: boolean; remoteAdapter?: RemoteSessionAdapter;
  /** The conversation waits for the person to allow a step. */ waiting?: boolean; onOpenChat?: () => void;
}) {
  const available = !remote || Boolean(remoteAdapter?.isCurrent() && remoteAdapter.owner.capabilities.browserTabs === true);
  const registry = remote ? available && remoteAdapter ? remoteRegistry(remoteAdapter, workspaceId) : unavailableRegistry : getBrowserRegistry();
  const nativeBridge = remote ? null : getInAppBrowserBridge();
  const [, redraw] = useState(0);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [allowLocalhost, setAllowLocalhost] = useState(false);
  const [iabTabs, setIabTabs] = useState<IabTab[]>([]);
  const [iabActiveId, setIabActiveId] = useState<string | null>(null);
  const [selectedNativeId, setSelectedNativeId] = useState<string | null>(null);
  useEffect(() => registry.subscribe(() => redraw(n => n + 1)), [registry]);
  useEffect(() => { void registry.restore(); }, [registry]);
  useEffect(() => {
    if (!nativeBridge) { setIabTabs([]); setIabActiveId(null); return; }
    let cancelled = false;
    void Promise.resolve(nativeBridge.listTabs?.()).then(res => {
      if (cancelled || !res?.ok) return;
      if (Array.isArray(res.tabs)) setIabTabs(res.tabs);
      if (res.activeTabId !== undefined) setIabActiveId(res.activeTabId);
    }).catch(() => undefined);
    const unsub = nativeBridge.onStateChange?.(ev => {
      if (cancelled) return;
      if (Array.isArray(ev.tabs)) setIabTabs(ev.tabs);
      if (ev.activeTabId !== undefined) setIabActiveId(ev.activeTabId);
    });
    return () => {
      cancelled = true;
      unsub?.();
      void Promise.resolve(nativeBridge.setVisible?.(false)).catch(() => undefined);
    };
  }, [nativeBridge]);
  useEffect(() => {
    if (remote) { setAllowLocalhost(false); return; }
    let cancelled = false;
    void get<{ settings?: { allowLocalhost?: boolean } }>('/api/browser/settings').then(res => {
      if (!cancelled) setAllowLocalhost(res?.settings?.allowLocalhost === true);
    }).catch(() => {});
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void registry.refresh();
    }, 4000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [remote, registry]);

  const { tabs, iabByPageId, nativeOnlyIds } = mergeNativeTabs(registry.tabs(workspaceId), nativeBridge ? iabTabs : [], workspaceId);
  const regSelected = registry.selected(workspaceId);
  const active = nativeBridge
    ? (selectedNativeId ? tabs.find(t => t.pageId === selectedNativeId) : undefined)
      ?? (regSelected ? tabs.find(t => t.pageId === regSelected.pageId) : undefined)
      ?? (iabActiveId ? tabs.find(t => nativeTabIdOf(t) === iabActiveId) : undefined)
      ?? tabs.find(t => t.active) ?? tabs.at(-1)
    : regSelected;
  useEffect(() => {
    if (nativeBridge && !active) void Promise.resolve(nativeBridge.setVisible?.(false)).catch(() => undefined);
  }, [nativeBridge, active]);

  // The strip shows the tab the desktop has in front, and with a conversation comes the tab it works in.
  const frontPage = tabs.find(t => nativeTabIdOf(t) === iabActiveId)?.pageId;
  useEffect(() => { if (nativeBridge && frontPage) setSelectedNativeId(frontPage); }, [nativeBridge, frontPage]);
  const ownTabId = sessionId ? iabTabs.filter(t => t.owner === sessionId).at(-1)?.tabId : undefined;
  const ownPage = ownTabId ? tabs.find(t => nativeTabIdOf(t) === ownTabId)?.pageId : undefined;
  useEffect(() => { if (nativeBridge && ownPage) setSelectedNativeId(ownPage); }, [nativeBridge, sessionId, ownPage]);

  const canCreate = available && Boolean((workspaceId && sessionId) || nativeBridge?.createTab) && !creating && tabs.length < 8;
  const create = () => {
    if (!canCreate) return;
    setCreating(true); setError('');
    if (workspaceId && sessionId) {
      void registry.create(workspaceId, sessionId, remote).then(created => {
        if (!nativeBridge || !created) return;
        const nid = nativeTabIdOf(created);
        setSelectedNativeId(created.pageId);
        if (!iabTabs.some(t => t.tabId === nid)) {
          void Promise.resolve(nativeBridge.createTab?.({ tabId: nid, source: 'panel', activate: true }))
            .then(res => { if (res?.tabs) setIabTabs(res.tabs); }).catch(() => undefined);
        } else {
          void Promise.resolve(nativeBridge.activateTab?.(nid)).catch(() => undefined);
        }
      }).catch(e => setError(String(e).replace(/^Error:\s*/, ''))).finally(() => setCreating(false));
      return;
    }
    if (nativeBridge?.createTab) {
      void nativeBridge.createTab({ source: 'panel', activate: true }).then(res => {
        if (res?.tabs) setIabTabs(res.tabs);
        if (res?.tabId) { setIabActiveId(res.tabId); setSelectedNativeId(res.tabId); }
        else if (res?.error) setError(res.error);
      }).catch(e => setError(String(e).replace(/^Error:\s*/, ''))).finally(() => setCreating(false));
    }
  };
  const openAddress = (url: string) => {
    setError('');
    void nativeBridge?.createTab?.({ url, source: 'panel', activate: true }).then(res => {
      if (res?.tabs) setIabTabs(res.tabs);
      if (res?.tabId) { setIabActiveId(res.tabId); setSelectedNativeId(res.tabId); } else if (res?.error) setError(res.error);
    }).catch(e => setError(String(e).replace(/^Error:\s*/, '')));
  };
  const selectTab = (tab: BrowserTab) => {
    if (!nativeOnlyIds.has(tab.pageId)) registry.select(tab, workspaceId);
    if (nativeBridge) {
      setSelectedNativeId(tab.pageId);
      void Promise.resolve(nativeBridge.activateTab?.(nativeTabIdOf(tab))).catch(() => undefined);
    }
  };
  const closeTab = (tab: BrowserTab) => {
    if (!nativeOnlyIds.has(tab.pageId)) registry.close(tab);
    if (nativeBridge) {
      const nid = nativeTabIdOf(tab);
      if (selectedNativeId === tab.pageId) setSelectedNativeId(null);
      void Promise.resolve(nativeBridge.closeTab?.(nid)).then(res => {
        if (res?.tabs) setIabTabs(res.tabs);
        if (res?.activeTabId !== undefined) setIabActiveId(res.activeTabId);
      }).catch(() => undefined);
    }
  };

  return <section className="xn-browser" data-testid="browser-pane" data-native-iab={nativeBridge ? 'true' : undefined} aria-label={tr('浏览器')}>
    <header className="xn-browser-tabs">
      <div className="xn-browser-tabs__list" role="tablist" aria-label={tr('工作区浏览器标签页')}>
        {tabs.map(tab => {
          const iab = iabByPageId.get(tab.pageId) ?? null;
          const label = tabLabel(tab, iab);
          return <div key={tab.pageId} className="xn-browser-tab" data-active={active === tab || undefined} data-elsewhere={Boolean(iab?.owner && sessionId && iab.owner !== sessionId) || undefined}>
            <button type="button" role="tab" aria-selected={active === tab} title={[label, iab?.url || tab.url, tab.source === 'agent' ? (iab?.owner && sessionId && iab.owner !== sessionId ? tr('另一个对话的模型打开的') : tr('模型打开的')) : ''].filter(Boolean).join('\n')} onClick={() => selectTab(tab)}>
              {tab.pending ? <span className="xn-browser-tab__dot" title={tr('等待批准')} /> : tab.source === 'agent' ? <ModelMark working={iab?.acting} /> : tab.busy || iab?.isLoading ? <LoaderCircle size={13} className="xn-browser-spin" aria-hidden="true" /> : <Globe size={13} aria-hidden="true" />}
              <span>{label}</span>
            </button>
            <button type="button" className="xn-browser-tab__close" aria-label={tf('关闭 {0}', [label])} title={tr('关闭标签页')} onClick={() => closeTab(tab)}><X size={12} /></button>
          </div>;
        })}
        <button type="button" className="xn-browser-tabs__new" disabled={!canCreate} onClick={create} aria-label={tr('新建标签页')} title={tabs.length >= 8 ? tr('最多同时打开 8 个标签页。') : tr('新建标签页')}><Plus size={15} /></button>
      </div>
      {remote && <span className="xn-browser-tabs__badge">{tr('远程工作区')}</span>}
      {!nativeBridge && <button type="button" className="xn-browser-icon" onClick={() => void registry.refresh()} aria-label={tr('刷新标签列表')} title={tr('刷新标签列表')}><RotateCw size={13} /></button>}
    </header>
    {registry.cleanupPending && <p className="xn-browser-banner" role="alert">{tr('未能确认标签页已关闭。')}<button type="button" onClick={() => registry.retryCleanup()}>{tr('重试关闭')}</button>
      <span>{remote ? tr('如果仍无法关闭，请重新连接远程工作区。') : tr('如果仍无法关闭，请检查浏览器服务。')}</span></p>}
    {error && <p className="xn-browser-banner" role="alert">{friendlyError(error)}</p>}
    {!available
      ? <EmptyState icon={<Globe size={20} />} title={tr('远程浏览器不可用')} hint={tr('连接的远程工作区没有提供浏览器；不会改为在本机打开。')} />
      : active
        ? <BrowserView key={active.pageId} tab={active} registry={registry} remote={remote} allowLocalhost={allowLocalhost}
            nativeBridge={nativeBridge} iabTab={iabByPageId.get(active.pageId) ?? null} isNativeOnly={nativeOnlyIds.has(active.pageId)}
            waiting={waiting} onOpenChat={onOpenChat} />
        : sessionId || nativeBridge ? <BrowserStart allowLocalhost={allowLocalhost} waiting={waiting} onOpenChat={onOpenChat} onOpen={nativeBridge?.createTab ? openAddress : undefined}
            action={!nativeBridge?.createTab && <button type="button" className="xn-browser-button xn-browser-button--primary" disabled={!canCreate} onClick={create}><Plus size={14} />{tr('新建标签页')}</button>} />
        : <EmptyState icon={<Globe size={20} />} title={tr('先打开一个任务')} hint={tr('浏览器标签页绑定到任务，打开或新建一个任务后再来。')} />}
  </section>;
}
