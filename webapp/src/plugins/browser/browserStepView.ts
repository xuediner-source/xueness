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
  browser_navigate: '打开网页', browser_navigate_back: '后退', browser_snapshot: '读取页面结构', browser_find: '在页面中查找',
  browser_inspect: '读取页面文字', browser_click: '点击', browser_fill: '填写', browser_fill_form: '填写表单',
  browser_select_option: '选择', browser_press_key: '按键', browser_wait_for: '等待', browser_screenshot: '网页截图',
};
const MAX_BODY = 24_000;
const record = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const text = (value: unknown, max = 300): string => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/gu, '').slice(0, max) : '';
const quoted = (value: string): string => `“${value}”`;

/** https only, no credentials, query or fragment; shown as host + path. */
export function safePageUrl(value: unknown): { url: string; host: string } | undefined {
  if (typeof value !== 'string' || value.length > 4096) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return undefined;
    url.search = ''; url.hash = '';
    const path = url.pathname === '/' ? '' : url.pathname.length > 48 ? url.pathname.slice(0, 47) + '…' : url.pathname;
    return { url: url.toString(), host: url.host + path };
  } catch { return undefined; }
}

/** The failure, in words a person can act on. Unknown reasons are shown as they came. */
export function explainFailure(raw: string, tx: Translate = PLAIN): { reason: string; hint?: string; short?: string } {
  const r = raw.toLowerCase();
  const said = (short: string, reason: string, hint?: string) => ({ short: tx.t(short), reason: tx.t(reason), ...(hint ? { hint: tx.t(hint) } : {}) });
  if (r.includes('disallowed for this run')) return said('未开启浏览器', '本次运行没有开启浏览器', '在输入框左侧的 + 里选择「浏览器操作」，再发送任务。');
  if (r.includes('fakeip')) return said('FakeIP 被拒', '网址被代理解析到了 FakeIP 地址，浏览器拒绝访问', '浏览器只打开解析到公网地址的网站；代理处于 FakeIP 模式时无法使用。');
  if (r.includes('public https url required') || r.includes('navigate to a public https page first')) return said('非公网 HTTPS', '只能打开公网 HTTPS 网址');
  if (r.includes('credential field')) return said('需本人输入', '这是密码、验证码或银行卡字段，需要你本人输入');
  if (r.includes('covered by another element')) return said('目标被遮挡', '目标被其他元素挡住了（例如弹窗或横幅）');
  if (r.includes('ref not found')) return said('元素已变化', '页面已经变化，元素编号失效', '模型需要重新读取页面结构。');
  if (r.includes('not visible')) return said('目标不可见', '目标在页面上不可见');
  if (r.includes('is disabled')) return said('目标已禁用', '目标处于禁用状态');
  if (r.includes('option not found')) return said('无此选项', '没有找到这个选项');
  if (r.includes('page unavailable')) return said('还没有页面', '还没有打开任何网页', '先用「打开网页」打开一个地址。');
  if (r.includes('already failed') && r.includes('unchanged')) return said('重复调用', '同样的调用刚刚失败过，这次没有执行', '换一种做法，或先查看上一次的错误。');
  if (r.includes('did not change in time') || r.includes('timed out')) return said('超时', '等待超时');
  if (r.includes('cannot see screenshots') || r.includes('image_unsupported')) return said('模型不能看图', '当前模型不能看图', '改用页面结构读取。');
  if (r.includes('did not start') || r.includes('could not start') || r.includes('worker unavailable')) return said('浏览器未启动', '浏览器没有启动', '需要本机安装 Chrome 或 Edge。');
  if (r.includes('rejected') || r.includes('denied by the user')) return said('已拒绝', '你拒绝了这次操作');
  return { reason: raw };
}
function targetOf(name: string, input: Row, tx: Translate): string {
  const element = text(input.element, 80) || (typeof input.ref === 'string' ? text(input.ref, 20) : '') || text(input.selector, 80);
  switch (name) {
    case 'browser_navigate': return safePageUrl(input.url)?.host ?? text(input.url, 120);
    case 'browser_find': return input.text ? quoted(text(input.text, 80)) : '';
    case 'browser_fill': return element + (typeof input.text === 'string' ? ' · ' + tx.f('{0} 字', [[...input.text].length]) : '') + (input.submit === true ? ' · ' + tx.t('回车提交') : '');
    case 'browser_fill_form': return Array.isArray(input.fields) ? tx.f('{0} 个字段', [input.fields.length]) : '';
    case 'browser_select_option': return element + (Array.isArray(input.values) ? ' → ' + input.values.map((value) => text(value, 40)).join('、') : '');
    case 'browser_press_key': return text(input.key, 40) + (element ? ' · ' + element : '');
    case 'browser_wait_for': return input.text ? tx.f('出现 {0}', [quoted(text(input.text, 60))]) : input.textGone ? tx.f('消失 {0}', [quoted(text(input.textGone, 60))]) : typeof input.seconds === 'number' ? tx.f('{0} 秒', [input.seconds]) : '';
    case 'browser_snapshot': return input.interactive === true ? tx.t('可操作元素') : typeof input.ref === 'string' ? tx.f('元素 {0}', [text(input.ref, 20)]) : '';
    default: return element;
  }
}

/** Plain-text results: optional action line, `Page:`, `URL:`, the untrusted-content notice, then the body. */
function fromText(output: string, step: BrowserStep, tx: Translate): void {
  const lines = output.split('\n');
  const failed = /^Browser [a-z_]+ failed: (.*)$/.exec(lines[0] ?? '');
  if (failed) { step.failure = { ...explainFailure(failed[1]!, tx), raw: text(failed[1], 300) }; return; }
  let index = 0;
  if (/^\[Attached image\/png:/.test(lines[0] ?? '')) { step.screenshot = true; index = 1; }
  else if (lines[0] && !lines[0].startsWith('Page: ')) index = 1;
  let title = '', url: string | undefined;
  if (lines[index]?.startsWith('Page: ')) { title = text(lines[index]!.slice(6), 300); index += 1; }
  if (lines[index]?.startsWith('URL: ')) { url = lines[index]!.slice(5); index += 1; }
  if (/untrusted data/.test(lines[index] ?? '')) index += 1;
  const page = safePageUrl(url);
  if (title || page) step.page = { title, url: page?.url, host: page?.host ?? '' };
  const body = lines.slice(index).join('\n');
  if (body.trim()) { step.body = body.slice(0, MAX_BODY); step.bodyKind = /^(Text:|Links:)/m.test(body) ? 'text' : /^- |^ +- /m.test(body) ? 'tree' : 'matches'; }
}

/** Older JSON results (and failures recorded by the host as JSON). */
function fromJson(output: Row, step: BrowserStep, tx: Translate): void {
  const error = typeof output.error === 'string' ? output.error : text(record(output.error).message, 300) || (output.ok === false ? text(output.output, 300) : '');
  if (output.ok === false || error) { if (error) step.failure = { ...explainFailure(error, tx), raw: error }; return; }
  const page = safePageUrl(output.url);
  if (typeof output.title === 'string' || page) step.page = { title: text(output.title, 300), url: page?.url, host: page?.host ?? '' };
  if (typeof output.tree === 'string') { step.body = output.tree.slice(0, MAX_BODY); step.bodyKind = 'tree'; }
  else if (typeof output.text === 'string') { step.body = output.text.slice(0, MAX_BODY); step.bodyKind = 'text'; }
  if (Array.isArray(output.links)) step.links = output.links.slice(0, 40).map(record).map((link) => ({ text: text(link.text, 200).replace(/\s+/g, ' ').trim(), href: text(link.href, 2048) })).filter((link) => link.href);
  if (output.mimeType === 'image/png') step.screenshot = true;
}

export function browserStep(row: BrowserToolRowView, tx: Translate = PLAIN): BrowserStep {
  const input = record(row.input);
  const step: BrowserStep = { verb: tx.t(VERBS[row.name] ?? row.name), target: targetOf(row.name, input, tx) };
  if (typeof row.output === 'string') {
    // A host refusal can arrive as a bare string (e.g. "browser_navigate is disallowed for this run").
    if (/^Browser [a-z_]+ failed: |^Page: |^\[Attached image|^[A-Z][a-z]+.*\.\nPage: /.test(row.output)) fromText(row.output, step, tx);
    else if (row.status === 'error') step.failure = { ...explainFailure(row.output, tx), raw: text(row.output, 300) };
  } else if (row.output && typeof row.output === 'object') fromJson(record(row.output), step, tx);
  if (row.status === 'error' && !step.failure) {
    const raw = text(row.error, 300) || text(row.errorCode, 100) || tx.t('操作没有完成');
    step.failure = { ...explainFailure(raw, tx), raw };
  }
  if (!step.target && step.page) step.target = step.page.title || step.page.host;
  return step;
}
