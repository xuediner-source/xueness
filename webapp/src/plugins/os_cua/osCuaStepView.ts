/**
 * Formats an OS Computer Use tool row into a readable conversation step with action verb, target,
 * dispatch receipt (accepted / possibly_sent / not_sent), effect-evidence state, and tree preview.
 */
import type { BrowserToolRowView, Translate } from '../browser/browserStepView';

const PLAIN: Translate = {
  t: (text) => text,
  f: (text, values) => text.replace(/\{(\d+)\}/g, (all, n) => Number(n) < values.length ? String(values[Number(n)]) : all),
};

export type DispatchReceiptKind = 'accepted' | 'possibly_sent' | 'not_sent';

export interface OsCuaStep {
  verb: string;
  target: string;
  windowTitle?: string;
  receipt?: DispatchReceiptKind;
  unchanged?: boolean;
  screenshot?: boolean;
  failure?: { reason: string; short?: string; raw: string };
  body?: string;
}

const TOOL_VERBS: Record<string, string> = {
  os_windows: '列出桌面窗口',
  os_screenshot: '桌面截图',
  os_snapshot: '读取窗口控件树',
  os_input: '桌面输入',
  os_batch: '连续操作桌面',
  os_apps: '桌面应用',
  os_control: '计算机控制状态',
  os_clipboard: '系统剪贴板',
};

const INPUT_VERBS: Record<string, string> = {
  click: '点击控件',
  double_click: '双击控件',
  scroll: '滚动窗口',
  drag: '拖拽控件',
  mouse_move: '移动鼠标',
  mouse_down: '按下鼠标',
  mouse_up: '松开鼠标',
  key: '按键',
  text: '输入文字',
  paste: '剪贴板粘贴',
  set_value: '设置控件值',
  select: '选择列表项',
  select_text: '选中文字',
  perform_action: '执行控件动作',
  wait: '等待桌面响应',
};

const MAX_BODY = 20_000;
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const clip = (v: unknown, max = 240): string => typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu, '').slice(0, max) : '';

function inputTarget(action: Record<string, unknown>, tx: Translate): string {
  const label = clip(action.element, 80) || clip(action.ref, 16);
  const type = clip(action.type, 32);
  if (type === 'key') return [clip(action.key, 40), label].filter(Boolean).join(' · ');
  if (type === 'select') return [label, clip(action.option, 60)].filter(Boolean).join(' → ');
  if (type === 'select_text') return [label, clip(action.text, 60)].filter(Boolean).join(' · ');
  if (type === 'perform_action') return [clip(action.action, 40), label].filter(Boolean).join(' · ');
  if (type === 'wait') return clip(action.text, 60) || clip(action.textGone, 60) || `${typeof action.seconds === 'number' ? action.seconds : 1}s`;
  if (type === 'paste' || type === 'text' || type === 'set_value') {
    const val = typeof action.text === 'string' ? action.text : typeof action.value === 'string' ? action.value : '';
    const count = val ? tx.f('{0} 字', [[...val].length]) : '';
    return [label, count].filter(Boolean).join(' · ');
  }
  if (label) return label;
  if (typeof action.x === 'number' && typeof action.y === 'number') return `@${action.x},${action.y}`;
  return clip(action.windowId, 40);
}

function explainCuaFailure(raw: string, tx: Translate): { reason: string; short?: string } {
  const lower = raw.toLowerCase();
  if (lower.includes('controller_busy') || lower.includes('currently owns os computer use')) return { short: tx.t('会话占用'), reason: tx.t('另一会话正在占用桌面控制') };
  if (lower.includes('control_stopped') || lower.includes('kill switch') || lower.includes('stopped for this session')) return { short: tx.t('已急停'), reason: tx.t('桌面控制已停止') };
  if (lower.includes('password field') || lower.includes('secure_field')) return { short: tx.t('需本人输入'), reason: tx.t('密码框拒绝模型输入') };
  if (lower.includes('frame_stale') || lower.includes('frame_dispatch_identity_mismatch')) return { short: tx.t('截图已过期'), reason: tx.t('窗口位置或截图帧已失效') };
  if (lower.includes('did not appear after') || lower.includes('is still there after')) return { short: tx.t('没有等到'), reason: tx.t('等待的文字没有按时出现或消失') };
  if (lower.includes('could not be brought to the front')) return { short: tx.t('抢不到前台'), reason: tx.t('目标窗口没有到最前面，操作没有发出') };
  if (lower.includes('dialog_open')) return { short: tx.t('存在弹窗'), reason: tx.t('窗口被模态对话框遮挡') };
  if (lower.includes('not_selectable')) return { short: tx.t('无法定位文字'), reason: tx.t('未找到或存在多处重复文字') };
  if (lower.includes('action_unavailable')) return { short: tx.t('动作不支持'), reason: tx.t('该控件不支持此动作') };
  if (lower.includes('possibly sent')) return { short: tx.t('可能已发出'), reason: tx.t('操作可能已送达应用，需先观察再继续') };
  return { reason: raw };
}

function applyCuaText(raw: string, isError: boolean, step: OsCuaStep, tx: Translate): void {
  if (!step.receipt) {
    if (raw.includes('Receipt: accepted')) step.receipt = 'accepted';
    else if (raw.includes('Receipt: possibly sent')) step.receipt = 'possibly_sent';
    else if (raw.includes('Receipt: not sent')) step.receipt = 'not_sent';
  }
  if (raw.includes('[effect_evidence: unchanged]')) step.unchanged = true;
  if (/\[Attached image\/(?:png|jpeg):/.test(raw)) step.screenshot = true;
  if (isError) {
    if (!step.failure) {
      const firstLine = clip(raw.split('\n')[0], 300);
      if (firstLine) step.failure = { ...explainCuaFailure(firstLine, tx), raw: firstLine };
    }
  } else if (raw.trim()) {
    step.body = raw.slice(0, MAX_BODY);
  }
}

export function osCuaStep(row: BrowserToolRowView, tx: Translate = PLAIN): OsCuaStep {
  const input = record(row.input);
  const action = record(input.action);
  const inputType = clip(action.type, 32);
  let verbKey = TOOL_VERBS[row.name] ?? row.name;
  let target = '';
  if (row.name === 'os_input') {
    verbKey = INPUT_VERBS[inputType] ?? TOOL_VERBS.os_input;
    target = inputTarget(action, tx);
  } else if (row.name === 'os_batch') {
    target = Array.isArray(input.steps) ? tx.f('{0} 步', [input.steps.length]) : '';
  } else if (row.name === 'os_snapshot' && (input.query !== undefined || input.ref !== undefined)) {
    verbKey = input.query !== undefined ? '查找窗口控件' : '读取控件全文';
    target = clip(input.query, 80) || clip(input.ref, 16);
  } else if (row.name === 'os_apps') {
    const act = clip(input.action, 20);
    verbKey = act === 'open' ? '打开桌面应用' : act === 'running' ? '列出运行中应用' : '列出已安装应用';
    target = clip(input.name, 80);
  } else if (row.name === 'os_control') {
    const act = clip(input.action, 20);
    verbKey = act === 'stop' ? '急停桌面控制' : act === 'resume' ? '恢复桌面控制' : act === 'displays' ? '列出显示器' : act === 'cursor' ? '读取鼠标位置' : '检查桌面权限';
  } else if (row.name === 'os_clipboard') {
    const act = clip(input.action, 20);
    verbKey = act === 'write' ? '写入系统剪贴板' : '读取系统剪贴板';
    if (act === 'write' && typeof input.text === 'string') target = tx.f('{0} 字', [[...input.text].length]);
  } else {
    target = clip(input.windowId ?? input.displayId ?? input.app, 80);
  }
  const step: OsCuaStep = { verb: tx.t(verbKey), target };
  if (typeof row.output === 'string') {
    applyCuaText(row.output, row.status === 'error', step, tx);
  } else if (row.output && typeof row.output === 'object') {
    const env = record(row.output);
    const data = record(env.data);
    const payload = Object.keys(data).length ? data : env;
    const sent = payload.sent ?? env.sent;
    if (sent === 'accepted' || sent === 'possibly_sent' || sent === 'not_sent') step.receipt = sent;
    if (payload.effectEvidence === 'unchanged' || env.effectEvidence === 'unchanged') step.unchanged = true;
    const winTitle = [
      record(payload.window).title,
      record(record(payload.state).window).title,
      record(record(record(payload.state).owner).window).title,
      record(env.window).title,
    ].find((v): v is string => typeof v === 'string' && Boolean(v.trim()));
    if (winTitle) step.windowTitle = clip(winTitle, 200);
    const errObj = record(env.error);
    const errMsg = typeof env.error === 'string' ? clip(env.error, 300)
      : clip(errObj.message, 300) || (typeof payload.error === 'string' ? clip(payload.error, 300) : '');
    const isError = row.status === 'error' || env.ok === false || payload.ok === false || Boolean(errMsg);
    if (isError && errMsg) {
      const firstLine = clip(errMsg.split('\n')[0], 300);
      if (firstLine) step.failure = { ...explainCuaFailure(firstLine, tx), raw: firstLine };
    }
    const mime = payload.mimeType ?? env.mimeType;
    if (mime === 'image/png' || mime === 'image/jpeg' || (!isError && row.name === 'os_screenshot')) step.screenshot = true;
    if (typeof env.output === 'string' && env.output) {
      applyCuaText(env.output, isError, step, tx);
    }
  }
  if (row.status === 'error' && !step.failure) {
    const raw = clip(row.error, 300) || clip(row.errorCode, 100) || tx.t('操作没有完成');
    step.failure = { ...explainCuaFailure(raw, tx), raw };
  }
  return step;
}
