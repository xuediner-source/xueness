/**
 * Pure helpers for the browser pane: what an action means in words, what a
 * worker error means for the person, how a typed address becomes a URL, and
 * the snapshot text as rows. No IO; nothing here approves or runs an action.
 */
import { t as tr, tf } from '../../i18n';
import type { BrowserAction, BrowserTab } from './browserSessionRegistry';

export interface IabBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface IabTab {
  tabId: string;
  url: string;
  title: string;
  active: boolean;
  source: 'panel' | 'agent';
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  controlMode: 'human' | 'agent';
  openerTabId?: string;
  /** The conversation or sub-agent the tab belongs to. */
  owner?: string;
  /** What the model did in it last, and whether it is at it now. */
  step?: string;
  acting?: boolean;
  devToolsOpen?: boolean;
}

export interface IabStateEvent {
  type: 'tabs-changed' | 'tab-updated' | 'visibility-changed';
  activeTabId: string | null;
  visible: boolean;
  bounds: IabBounds | null;
  tabs: IabTab[];
  tab?: IabTab;
}

export interface InAppBrowserBridge {
  listTabs?(): Promise<{ ok: boolean; tabs?: IabTab[]; activeTabId?: string | null; visible?: boolean; error?: string }>;
  createTab?(opts?: { tabId?: string; url?: string; source?: 'panel' | 'agent'; activate?: boolean }): Promise<{ ok: boolean; tabId?: string; tab?: IabTab; tabs?: IabTab[]; activeTabId?: string | null; error?: string }>;
  activateTab?(tabId: string): Promise<{ ok: boolean; tabId?: string; tab?: IabTab; tabs?: IabTab[]; activeTabId?: string | null; error?: string }>;
  closeTab?(tabId?: string): Promise<{ ok: boolean; tabs?: IabTab[]; activeTabId?: string | null; error?: string }>;
  navigate?(opts: { tabId?: string; url: string }): Promise<{ ok: boolean; tabId?: string; url?: string; title?: string; tab?: IabTab; error?: string }>;
  goBack?(tabId?: string): Promise<{ ok: boolean; tab?: IabTab; error?: string }>;
  goForward?(tabId?: string): Promise<{ ok: boolean; tab?: IabTab; error?: string }>;
  reload?(opts?: { tabId?: string; ignoreCache?: boolean } | string): Promise<{ ok: boolean; tab?: IabTab; error?: string }>;
  setBounds?(bounds: IabBounds): Promise<{ ok: boolean; bounds?: IabBounds; error?: string }>;
  syncBounds?(bounds: IabBounds): Promise<{ ok: boolean; bounds?: IabBounds; error?: string }>;
  setVisible?(visible: boolean, tabId?: string): Promise<{ ok: boolean; visible?: boolean; activeTabId?: string | null; error?: string }>;
  openDevTools?(opts?: { tabId?: string; mode?: 'right' | 'bottom' | 'undocked' | 'detach' } | string): Promise<{ ok: boolean; open?: boolean; error?: string }>;
  closeDevTools?(tabId?: string): Promise<{ ok: boolean; open?: boolean; error?: string }>;
  onStateChange?(fn: (ev: IabStateEvent) => void): () => void;
}

export function getInAppBrowserBridge(): InAppBrowserBridge | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as { xuenessDesktop?: { inAppBrowser?: InAppBrowserBridge } }).xuenessDesktop;
  const bridge = host?.inAppBrowser;
  if (!bridge || typeof bridge !== 'object') return null;
  if (typeof bridge.setVisible !== 'function' && typeof bridge.syncBounds !== 'function' && typeof bridge.setBounds !== 'function') {
    return null;
  }
  return bridge;
}

export const nativeTabIdOf = (tab: Pick<BrowserTab, 'pageId' | 'tabId'>): string => tab.tabId || tab.pageId;

export function syncNativeBounds(bridge: InAppBrowserBridge, bounds: IabBounds): Promise<unknown> {
  const fn = bridge.syncBounds ?? bridge.setBounds;
  return typeof fn === 'function' ? Promise.resolve(fn.call(bridge, bounds)).catch(() => undefined) : Promise.resolve();
}

const MODAL_OVERLAY_SELECTOR = [
  '[aria-modal="true"]',
  '[role="dialog"]:not([hidden])',
  '[role="alertdialog"]:not([hidden])',
  '.xn-command-overlay',
  '.xn-dialog-overlay',
  '.xn-shell-backdrop',
  '.xn-session-fork__backdrop',
  '.xn-share-backdrop',
  '.xn-workspace-picker-dialog__backdrop',
  '.xn-browser-settings__backdrop',
].join(', ');

const FLOATING_MENU_SELECTOR = [
  '.xn-select-menu[data-state="open"]',
  'details[open] > .xn-topbar__popover',
  'details[open] > .xn-split-menu__popover', 'details[open] > .xn-view-rail__popover',
  'details[open] > .xn-desktop-titlebar__menu',
].join(', ');

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0
    && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

const OVERLAY_CANDIDATE_SELECTOR = `${MODAL_OVERLAY_SELECTOR}, ${FLOATING_MENU_SELECTOR}, details, .xn-select-menu`;

function nodeMayAffectOverlay(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return node.matches(OVERLAY_CANDIDATE_SELECTOR) || Boolean(node.querySelector(OVERLAY_CANDIDATE_SELECTOR));
}

/** Filters MutationObserver batches so routine chat/streaming DOM edits do not trigger overlay layout scans. */
export function isOverlayMutation(records: readonly MutationRecord[]): boolean {
  for (const record of records) {
    if (record.type === 'attributes') {
      if (record.target instanceof Element && record.target.matches(OVERLAY_CANDIDATE_SELECTOR)) return true;
      continue;
    }
    if (record.type === 'childList') {
      for (const node of record.addedNodes) if (nodeMayAffectOverlay(node)) return true;
      for (const node of record.removedNodes) if (nodeMayAffectOverlay(node)) return true;
    }
  }
  return false;
}

/** True when a modal, approval dialog, or overlapping popover should temporarily hide the native WebContentsView. */
export function hasBlockingNativeOverlay(hostEl: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false;
  for (const el of document.querySelectorAll<HTMLElement>(MODAL_OVERLAY_SELECTOR)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return true;
  }
  if (!hostEl) return false;
  const hostRect = hostEl.getBoundingClientRect();
  if (hostRect.width <= 0 || hostRect.height <= 0) return false;
  for (const el of document.querySelectorAll<HTMLElement>(FLOATING_MENU_SELECTOR)) {
    if (rectsOverlap(hostRect, el.getBoundingClientRect())) return true;
  }
  return false;
}

export function mergeNativeTabs(
  registryTabs: readonly BrowserTab[],
  iabTabs: readonly IabTab[],
  workspaceId: string,
): { tabs: BrowserTab[]; iabByPageId: Map<string, IabTab>; nativeOnlyIds: Set<string> } {
  const iabByPageId = new Map<string, IabTab>();
  const matchedIab = new Set<string>();
  const tabs: BrowserTab[] = [];
  for (const tab of registryTabs) {
    const match = iabTabs.find(item => item.tabId === tab.tabId || item.tabId === tab.pageId);
    if (match) {
      iabByPageId.set(tab.pageId, match);
      matchedIab.add(match.tabId);
    }
    tabs.push(tab);
  }
  const nativeOnlyIds = new Set<string>();
  for (const iab of iabTabs) {
    if (matchedIab.has(iab.tabId)) continue;
    const synthetic: BrowserTab = {
      pageId: iab.tabId,
      tabId: iab.tabId,
      workspaceId,
      sessionId: '',
      title: iab.title || '',
      url: iab.url || '',
      source: iab.source,
      active: iab.active,
      openerTabId: iab.openerTabId,
    };
    tabs.push(synthetic);
    iabByPageId.set(synthetic.pageId, iab);
    nativeOnlyIds.add(synthetic.pageId);
  }
  return { tabs, iabByPageId, nativeOnlyIds };
}

/** Actions that change the page; a fresh screenshot is worth asking for after them. */
export const PAGE_CHANGING = new Set<BrowserAction['action']>(['navigate', 'refresh', 'back', 'forward', 'click', 'fill', 'resize']);

/** A typed address as a permitted browser URL, or an error key. Bare hosts get https:// (or http:// for localhost when allowed). */
export function normalizeAddress(raw: string, allowLocalhost = false): { url: string } | { error: string } {
  const value = raw.trim();
  if (!value) return { error: tr('请输入网址') };
  const localBare = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(value);
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `${localBare && allowLocalhost ? 'http' : 'https'}://${value}`;
  try {
    const url = new URL(candidate);
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (allowLocalhost && isLocal) {
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: tr('只能打开 HTTP/HTTPS 本机地址') };
      return { url: url.toString() };
    }
    if (url.protocol === 'http:') return { error: tr('只能打开 HTTPS 网址') };
    if (url.protocol !== 'https:' || !url.hostname.includes('.')) return { error: tr('只能打开公开的 HTTPS 网址') };
    return { url: url.toString() };
  } catch { return { error: tr('网址格式不正确') }; }
}

/** The address of the page in a tab; an empty tab has none, whatever the browser calls it. */
export function pageUrlOf(tab: BrowserTab, iab?: IabTab | null): string {
  const url = iab?.url || tab.url;
  return url === 'about:blank' ? '' : url;
}
export function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return ''; }
}

const clip = (value: string, max = 64) => value.length > max ? `${value.slice(0, max - 1)}…` : value;

/** `role「name」` for an `aria-ref=` selector found in the latest snapshot, for words instead of a ref. */
export function describeTarget(tree: string | undefined, selector: string | undefined): string | undefined {
  const ref = /^aria-ref=((?:f\d+)?e\d+)$/.exec(selector ?? '')?.[1];
  if (!tree || !ref) return undefined;
  const row = parseSnapshot(tree).rows.find(item => item.ref === ref);
  return row ? `${row.role}「${clip(row.name || ref, 48)}」` : undefined;
}

/** One line saying what the person is approving; `target` names a picked element. */
export function actionSummary(action: BrowserAction, target?: string): string {
  if (target && action.action === 'click') return tf('点击 {0}', [target]);
  if (target && action.action === 'fill') return tf('在 {0} 中填写 {1} 个字符', [target, [...(action.text ?? '')].length]);
  switch (action.action) {
    case 'navigate': return tf('打开 {0}', [clip(action.url ?? '', 80)]);
    case 'refresh': return tr('重新加载当前页面');
    case 'back': return tr('返回上一页');
    case 'forward': return tr('前进到下一页');
    case 'inspect': return tr('读取页面文字和链接');
    case 'snapshot': return tr('读取页面元素结构');
    case 'diagnostics': return tr('读取控制台、网络与下载诊断');
    case 'resize': return tf('调整视口为 {0}×{1}', [action.width ?? 1280, action.height ?? 800]);
    case 'screenshot': return action.annotate ? tr('带元素标注截取当前页面') : tr('截取当前页面');
    case 'click': return tf('点击 {0}', [clip(action.selector ?? '')]);
    case 'fill': return tf('在 {0} 中填写 {1} 个字符', [clip(action.selector ?? '', 40), [...(action.text ?? '')].length]);
  }
}

/** Whether the action can send something to the site, as the approval bar says it. */
export const sendsToSite = (action: BrowserAction): boolean => PAGE_CHANGING.has(action.action);

/** Short verb for progress and the activity log. */
export function actionVerb(action: BrowserAction['action']): string {
  return ({ navigate: tr('打开页面'), refresh: tr('重新加载'), back: tr('后退'), forward: tr('前进'), inspect: tr('读取文字'), snapshot: tr('读取元素'),
    screenshot: tr('截图'), click: tr('点击'), fill: tr('填写'), resize: tr('调整大小'), diagnostics: tr('读取诊断') } as const)[action];
}

/** The worker and server speak English codes; say what happened and what to do. */
export function friendlyError(message: string, action?: BrowserAction['action']): string {
  const text = message.trim();
  if (/fakeip DNS answer blocked/i.test(text)) return tr('这个网址像是内网地址，而系统 DNS 返回的是代理的 FakeIP 地址（198.18.x.x），看不出背后是谁，所以没有打开。确定要打开的话，可以在「设置 → 浏览器」打开「兼容系统代理 FakeIP」。');
  if (/no earlier page/i.test(text)) return tr('当前标签页没有可后退的上一页。');
  if (/no forward page/i.test(text)) return tr('当前标签页没有可前进的下一页。');
  if (/no dialog is open|dismiss or accept open dialog first/i.test(text)) return tr('请先处理当前弹出的浏览器对话框。');
  if (/evaluate disabled/i.test(text)) return tr('页面脚本执行已禁用，可在浏览器设置中按需开启。');
  if (/credential field: ask the user/i.test(text)) return tr('密码或支付字段需由你亲自接管输入。');
  if (/page load timed out/i.test(text)) return tr('页面加载超时，请稍后重试或换一个网址。');
  if (/page refused the connection|ERR_CONNECTION_REFUSED/i.test(text)) return tr('这个地址没有回应（拒绝连接）。请检查网址和端口，本机网页要先启动它的服务。');
  if (/page address not found|ERR_NAME_NOT_RESOLVED/i.test(text)) return tr('找不到这个网址，请检查有没有写错。');
  if (/page redirects in a circle|ERR_TOO_MANY_REDIRECTS/i.test(text)) return tr('这个网站一直来回跳转，打不开。可能需要先登录，或换一个网址。');
  if (/page has no valid certificate|ERR_CERT_|ERR_SSL_/i.test(text)) return tr('这个网站的安全证书无效，浏览器没有打开它。');
  if (/page closed the connection|ERR_CONNECTION_(?:RESET|CLOSED)|ERR_EMPTY_RESPONSE/i.test(text)) return tr('网站中断了连接，请稍后再试。');
  if (/proxy did not let the page through/i.test(text)) return tr('代理没有放行这个网页，请检查代理设置。');
  if (/page cannot be reached from this computer|ERR_INTERNET_DISCONNECTED/i.test(text)) return tr('这台电脑现在连不到这个网页，请检查网络。');
  if (/page could not be loaded/i.test(text)) return tr('这个网页打不开。');
  if (/public HTTPS URL required/i.test(text)) return tr('只能打开公开的 HTTPS 网址，不支持 http、本机或内网地址。');
  if (/navigate to a public HTTPS page first|page unavailable/i.test(text)) return tr('请先在地址栏打开一个 HTTPS 网页。');
  if (/worker unavailable/i.test(text)) return tr('浏览器进程不可用。请关闭此标签页后新建一个。');
  if (/approval expired|action changed/i.test(text)) return tr('批准已过期或操作已变化，请重新发起。');
  if (/plan mode/i.test(text)) return tr('计划模式下不能操作浏览器。');
  if (/at most eight/i.test(text)) return tr('最多同时打开 8 个标签页。');
  if (/workspace root not permitted|workspace binding changed|session binding changed|invalid session/i.test(text)) return tr('当前任务的工作区不允许使用浏览器，请换一个任务后重试。');
  if (/remote browser/i.test(text)) return tr('远程工作区的浏览器不可用。');
  if (/screenshot exceeds|Invalid screenshot|invalid screenshot/i.test(text)) return tr('截图无效或超过大小上限。');
  if (/Cancellation not confirmed|already submitted|cannot undo/i.test(text)) return tr('未能确认取消：操作可能已经提交，取消无法撤回它的效果。');
  if (/browser action failed/i.test(text)) {
    return action === 'click' || action === 'fill'
      ? tr('没有找到可操作的元素，页面可能已变化。请重新读取元素后再试。')
      : tr('浏览器操作失败，页面可能无法访问或加载超时。');
  }
  return text || tr('浏览器操作失败');
}

export interface SnapshotRow { depth: number; role: string; name: string; ref?: string; flags: string[] }

/** The bounded snapshot tree (`- role "name" [ref=e1] [disabled]`) as rows; the truncation marker becomes `note`. */
export function parseSnapshot(tree: string): { rows: SnapshotRow[]; note?: string } {
  const rows: SnapshotRow[] = [];
  let note: string | undefined;
  for (const line of tree.split('\n')) {
    if (/^\[truncated:/.test(line)) { note = line.slice(1, -1); continue; }
    const match = /^( *)- ([A-Za-z][A-Za-z0-9_-]*)(?: ("(?:[^"\\]|\\.)*"))?((?: \[[^\]]+\])*)$/.exec(line);
    if (!match) continue;
    let name = '';
    if (match[3]) { try { name = JSON.parse(match[3]) as string; } catch { name = match[3].slice(1, -1); } }
    const flags = [...(match[4] ?? '').matchAll(/\[([^\]]+)\]/g)].map(flag => flag[1]!);
    const ref = flags.find(flag => flag.startsWith('ref='))?.slice(4);
    rows.push({ depth: Math.floor((match[1] ?? '').length / 2), role: match[2]!, name, ...(ref ? { ref } : {}), flags: flags.filter(flag => !flag.startsWith('ref=')) });
  }
  return { rows, ...(note ? { note } : {}) };
}

export const clockTime = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
