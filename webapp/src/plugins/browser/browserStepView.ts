/**
 * How one browser tool call reads in the conversation: an action verb and a short target for the row,
 * then the page (title + address, once), the reason and next step when it failed, and the page snapshot.
 * Pure and bounded: works on the recorded tool row only (new plain-text results and older JSON ones).
 * Wording is Chinese; the caller passes the app's translator (	, 	f) for other locales.
 */
export interface Translate { t(text: string): string; f(text: string, values: unknown[]): string }
const PLAIN: Translate = { t: (text) => text, f: (text, values) => text.replace(/\{(\d+)\}/g, (all, n) => Number(n) < values.length ? String(values[Number(n)]) : all) };

type Row = Record<string, unknown>;
export interface BrowserToolRowView { name: string; input?: unknown; output?: unknown; status?: string; error?: string; errorCode?: string }
export interface BrowserStep {
  verb: string;
  target: string;
  page?: { title: string; url?: string; host: string };
  failure?: { reason: string; hint?: string; short?: string; raw: string };
  /** Snapshot or page text, without the result's own header lines. */
  body?: string;
  bodyKind?: 'tree' | 'text' | 'matches';
  links?: { text: string; href: string }[];
  screenshot?: boolean;
}

const VERBS: Record<string, string> = {
  browser_navigate: '打开网页', browser_navigate_back: '后退', browser_navigate_forward: '前进', browser_reload: '刷新网页',
  browser_tabs: '管理标签页', browser_snapshot: '读取页面结构', browser_find: '在页面中查找', browser_inspect: '读取页面文字',
  browser_click: '点击', browser_hover: '悬停', browser_scroll: '滚动页面', browser_drag: '拖拽',
  browser_fill: '填写', browser_type: '输入文字', browser_fill_form: '填写表单', browser_select_option: '选择',
  browser_press_key: '按键', browser_dialog: '处理弹窗', browser_upload: '上传文件', browser_resize: '调整视口',
  browser_wait_for: '等待', browser_diagnostics: '读取诊断', browser_evaluate: '执行脚本', browser_screenshot: '网页截图', browser_batch: '连续操作网页',
};
const MAX_BODY = 24_000;
const record = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const text = (value: unknown, max = 300): string => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/gu, '').slice(0, max) : '';
const quoted = (value: string): string => `“${value}”`;

/** https (or loopback http) only, no credentials, query or fragment; shown as host + path. */
export function safePageUrl(value: unknown): { url: string; host: string } | undefined {
  if (typeof value !== 'string' || value.length > 4096) return undefined;
  try {
    const url = new URL(value);
    const h = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const isLocal = h === 'localhost' || h === '127.0.0.1' || h === '::1';
    if (url.username || url.password || (url.protocol !== 'https:' && !(isLocal && url.protocol === 'http:'))) return undefined;
    url.search = ''; url.hash = '';
    const path = url.pathname === '/' ? '' : url.pathname.length > 48 ? url.pathname.slice(0, 47) + '…' : url.pathname;
    return { url: url.toString(), host: url.host + path };
  } catch { return undefined; }
}

/** The failure, in words a person can act on. Unknown reasons are shown as they came. */
export function explainFailure(raw: string, tx: Translate = PLAIN): { reason: string; hint?: string; short?: string } {
  const r = raw.toLowerCase();
  const http = /^http ([45]\d\d)/.exec(r)?.[1];
  if (http) return { short: 'HTTP ' + http, reason: tx.f('网页返回 HTTP {0}，没有正常打开', [http]) };
  const said = (short: string, reason: string, hint?: string) => ({ short: tx.t(short), reason: tx.t(reason), ...(hint ? { hint: tx.t(hint) } : {}) });
  if (r.includes('disallowed for this run')) return said('未开启浏览器', '本次运行没有开启浏览器', '在输入框左侧的 + 里选择「浏览器操作」，再发送任务。');
  if (r.includes('fakeip')) return said('FakeIP 被拒', '网址被代理解析到了 FakeIP 地址，浏览器拒绝访问', '可以在设置中按需开启 FakeIP 兼容，或改用真实 DNS。');
  if (r.includes('evaluate is disabled') || r.includes('evaluate disabled')) return said('脚本执行已关闭', '页面脚本执行被浏览器设置禁用', '如需使用，请到「设置 → 浏览器」明确开启。');
  if (r.includes('public https url required') || r.includes('navigate to a public https page first')) return said('网址受限', '当前设置只允许打开公网 HTTPS 网址');
  if (r.includes('credential field')) return said('需本人输入', '这是密码、验证码或银行卡字段，需要你本人输入');
  if (r.includes('upload file')) return said('上传路径受限', '只能上传当前工作区内的常规文件');
  if (r.includes('no earlier page')) return said('无法后退', '当前标签页没有可后退的上一页');
  if (r.includes('no forward page')) return said('无法前进', '当前标签页没有可前进的下一页');
  if (r.includes('no dialog')) return said('无弹窗', '当前没有打开的浏览器弹窗');
  if (r.includes('covered by another element')) return said('目标被遮挡', '目标被其他元素挡住了（例如弹窗或横幅）');
  if (r.includes('no element fits')) return said('没有这个元素', '页面上没有符合条件的元素');
  if (r.includes('read-only')) return said('目标只读', '目标是只读的，不能填写');
  if (r.includes('keeps moving')) return said('目标在移动', '目标一直在移动，没有点下去');
  if (r.includes('ref not found')) return said('元素已变化', '页面已经变化，元素编号失效', '模型需要重新读取页面结构。');
  if (r.includes('not visible')) return said('目标不可见', '目标在页面上不可见');
  if (r.includes('is disabled')) return said('目标已禁用', '目标处于禁用状态');
  if (r.includes('option not found')) return said('无此选项', '没有找到这个选项');
  if (r.includes('the page opened with errors')) return { ...said('页面有错误', '网页打开了，但页面自己报了错'), hint: raw.replace(/^the page opened with errors:\s*/i, '') };
  if (r.includes('browser was restarted')) return said('网页没有反应', '网页一直没有反应，浏览器已自动重启', '之前打开的标签页没有了；再打开网址即可继续。');
  if (r.includes('page unavailable')) return said('还没有页面', '还没有打开任何网页', '先用「打开网页」打开一个地址。');
  if (r.includes('already failed') && r.includes('unchanged')) return said('重复调用', '同样的调用刚刚失败过，这次没有执行', '换一种做法，或先查看上一次的错误。');
  if (r.includes('did not change in time') || r.includes('timed out')) return said('超时', '等待超时');
  if (r.includes('cannot see screenshots') || r.includes('image_unsupported')) return said('模型不能看图', '当前模型不能看图', '改用页面结构读取。');
  if (r.includes('did not start') || r.includes('could not start') || r.includes('worker unavailable')) return said('浏览器未启动', '浏览器没有启动', '需要本机安装 Chrome 或 Edge。');
  if (r.includes('rejected') || r.includes('denied by the user')) return said('已拒绝', '你拒绝了这次操作');
  return { reason: raw };
}
function targetOf(name: string, input: Row, tx: Translate): string {
  const element = text(input.element, 80) || (typeof input.ref === 'string' ? text(input.ref, 20) : '')
    || text(input.selector, 80) || (typeof input.x === 'number' && typeof input.y === 'number' ? `${input.x},${input.y}` : '');
  switch (name) {
    case 'browser_navigate': return safePageUrl(input.url)?.host ?? text(input.url, 120);
    case 'browser_tabs': return text(input.op, 20) + (typeof input.tabId === 'string' ? ' · ' + text(input.tabId, 40) : '');
    case 'browser_find': return input.text ? quoted(text(input.text, 80)) : '';
    case 'browser_fill':
    case 'browser_type': return element + (typeof input.text === 'string' ? ' · ' + tx.f('{0} 字', [[...input.text].length]) : '') + (input.submit === true ? ' · ' + tx.t('回车提交') : '');
    case 'browser_scroll': return (typeof input.direction === 'string' ? text(input.direction, 16) : '') + (element ? ' · ' + element : '');
    case 'browser_drag': return element + (typeof input.toRef === 'string' ? ' → ' + text(input.toRef, 20) : '');
    case 'browser_fill_form': return Array.isArray(input.fields) ? tx.f('{0} 个字段', [input.fields.length]) : '';
    case 'browser_select_option': return element + (Array.isArray(input.values) ? ' → ' + input.values.map((value) => text(value, 40)).join('、') : '');
    case 'browser_press_key': return text(input.key, 40) + (element ? ' · ' + element : '');
    case 'browser_batch': return Array.isArray(input.steps) ? tx.f('{0} 步', [input.steps.length]) : '';
    case 'browser_dialog': return input.decision === 'accept' ? tx.t('确定') : tx.t('取消');
    case 'browser_upload': return Array.isArray(input.paths) ? tx.f('{0} 个文件', [input.paths.length]) : '';
    case 'browser_resize': return typeof input.width === 'number' && typeof input.height === 'number' ? `${input.width}×${input.height}` : '';
    case 'browser_screenshot': return input.annotate === true ? tx.t('SoM 元素标注') : input.fullPage === true ? tx.t('整页截图') : element;
    case 'browser_wait_for': return input.text ? tx.f('出现 {0}', [quoted(text(input.text, 60))]) : input.textGone ? tx.f('消失 {0}', [quoted(text(input.textGone, 60))]) : typeof input.seconds === 'number' ? tx.f('{0} 秒', [input.seconds]) : '';
    case 'browser_snapshot': return input.interactive === true ? tx.t('可操作元素') : typeof input.ref === 'string' ? tx.f('元素 {0}', [text(input.ref, 20)]) : '';
    default: return element;
  }
}

const BROWSER_TEXT_RE = /^(?:Browser [a-z_]+ failed: |Page: |\[Attached image\/(?:png|jpeg):|Open browser tabs|No open browser tabs\.?|Switched\b|Closed\b|Opened\b|Diagnostics:|Result:|No matching elements\.|Text:|Links:|[A-Z][^\n]*\nPage: )/;
const TEXT_BODY_RE = /^(?:Text:|Links:|Diagnostics:|Result:|Open browser tabs|No open browser tabs|Switched\b|Closed\b|Opened\b)/;

/** Plain-text results: optional action line, `Page:`, `URL:`, telemetry, untrusted notice, then body. */
function fromText(output: string, step: BrowserStep, tx: Translate, toolName?: string): void {
  const lines = output.split('\n');
  const failed = /^Browser [a-z_]+ failed: (.*)$/.exec(lines[0] ?? '');
  if (failed) step.failure = { ...explainFailure(failed[1]!, tx), raw: text(failed[1], 300) };
  // A page that opened but does not work comes with what it shows.
  if (failed && !lines[1]?.startsWith('Page: ')) return;
  let index = 0;
  // Several steps in one call: what was done comes first, one line for each.
  const done = toolName === 'browser_batch' ? lines.slice(0, Math.max(0, lines.findIndex((line) => line.startsWith('Page: ')))) : [];
  if (done.length) index = done.length;
  else if (/^\[Attached image\/(?:png|jpeg):/.test(lines[0] ?? '')) { step.screenshot = true; index = 1; }
  else if (lines[0] && !lines[0].startsWith('Page: ') && lines[1]?.startsWith('Page: ')) index = 1;
  let title = '', url: string | undefined;
  if (lines[index]?.startsWith('Page: ')) { title = text(lines[index]!.slice(6), 300); index += 1; }
  if (lines[index]?.startsWith('URL: ')) { url = lines[index]!.slice(5); index += 1; }
  while (index < lines.length && /^(HTTP:|Page check:|State:|Notice:|Opened new tab\(s\):|Something is open over the page|Only the part in view is listed:)/.test(lines[index] ?? '')) index += 1;
  if (/untrusted data/.test(lines[index] ?? '')) index += 1;
  const page = safePageUrl(url);
  if (title || page) step.page = { title, url: page?.url, host: page?.host ?? '' };
  const body = [...done, ...lines.slice(index)].join('\n');
  if (body.trim()) {
    step.body = body.slice(0, MAX_BODY);
    step.bodyKind = toolName === 'browser_find' ? 'matches'
      : TEXT_BODY_RE.test(body) ? 'text'
      : /^(?:- |\[truncated:)/.test(body) ? 'tree' : 'matches';
  }
}

function formatTabsFallback(tabs: unknown[]): string {
  if (!tabs.length) return 'No open browser tabs.';
  return [`Open browser tabs (${tabs.length}):`, ...tabs.slice(0, 20).map((item) => {
    const t = record(item);
    return `- ${text(t.tabId ?? t.pageId, 64)}${t.active ? ' [active]' : ''} ${text(t.title, 120) || '(untitled)'} ${text(t.url, 200)}`.trim();
  })].join('\n');
}

/** Real-session tool envelopes (`{ evidence_id, ok, output, data }`) and legacy flat JSON results. */
function fromJson(output: Row, step: BrowserStep, tx: Translate, toolName?: string): void {
  const data = record(output.data);
  const payload = Object.keys(data).length ? data : output;
  const rawError = typeof output.error === 'string' ? output.error
    : text(record(output.error).message, 300)
    || (typeof data.error === 'string' ? data.error : text(record(data.error).message, 300))
    || (output.ok === false || data.ok === false ? text(output.output, 300) : '');
  if (output.ok === false || data.ok === false || rawError) {
    const cleaned = rawError.replace(/^Browser [a-z_]+ failed:\s*/i, '');
    if (cleaned) step.failure = { ...explainFailure(cleaned, tx), raw: text(cleaned, 300) };
    const shown = data.pageFailure === true ? safePageUrl(data.url) : undefined;
    if (shown) step.page = { title: text(data.title, 300), url: shown.url, host: shown.host };
    if (shown && typeof data.tree === 'string' && data.tree.trim()) { step.body = data.tree.slice(0, MAX_BODY); step.bodyKind = 'tree'; }
    return;
  }
  if (typeof output.output === 'string' && output.output.trim()) {
    fromText(output.output, step, tx, toolName);
  }
  const page = safePageUrl(payload.url ?? output.url);
  const title = typeof payload.title === 'string' ? payload.title : typeof output.title === 'string' ? output.title : undefined;
  if (!step.page && (title || page)) step.page = { title: text(title, 300), url: page?.url, host: page?.host ?? '' };
  if (Array.isArray(payload.links)) {
    step.links = payload.links.slice(0, 40).map(record)
      .map((link) => ({ text: text(link.text, 200).replace(/\s+/g, ' ').trim(), href: text(link.href, 2048) }))
      .filter((link) => link.href);
  }
  if (!step.body) {
    if (typeof payload.tree === 'string' && payload.tree.trim()) { step.body = payload.tree.slice(0, MAX_BODY); step.bodyKind = 'tree'; }
    else if (typeof payload.text === 'string' && payload.text.trim()) { step.body = payload.text.slice(0, MAX_BODY); step.bodyKind = 'text'; }
    else if (Array.isArray(payload.tabs)) { step.body = formatTabsFallback(payload.tabs).slice(0, MAX_BODY); step.bodyKind = 'text'; }
    else if (payload.value !== undefined) { step.body = `Result:\n${text(String(payload.value), MAX_BODY)}`; step.bodyKind = 'text'; }
  } else if (typeof payload.text === 'string' && step.links?.length && step.body.startsWith('Text:\n')) {
    step.body = payload.text.slice(0, MAX_BODY);
    step.bodyKind = 'text';
  }
  const mime = payload.mimeType ?? output.mimeType;
  if (mime === 'image/png' || mime === 'image/jpeg') step.screenshot = true;
}

export function browserStep(row: BrowserToolRowView, tx: Translate = PLAIN): BrowserStep {
  const input = record(row.input);
  const step: BrowserStep = { verb: tx.t(VERBS[row.name] ?? row.name), target: targetOf(row.name, input, tx) };
  if (typeof row.output === 'string') {
    // A host refusal can arrive as a bare string (e.g. "browser_navigate is disallowed for this run").
    if (BROWSER_TEXT_RE.test(row.output) || row.name === 'browser_batch' && /\nPage: /.test(row.output)) fromText(row.output, step, tx, row.name);
    else if (row.status === 'error') step.failure = { ...explainFailure(row.output, tx), raw: text(row.output, 300) };
  } else if (row.output && typeof row.output === 'object') fromJson(record(row.output), step, tx, row.name);
  if (row.status === 'error' && !step.failure) {
    const raw = text(row.error, 300) || text(row.errorCode, 100) || tx.t('操作没有完成');
    step.failure = { ...explainFailure(raw, tx), raw };
  }
  if (!step.target && step.page) step.target = step.page.title || step.page.host;
  return step;
}
