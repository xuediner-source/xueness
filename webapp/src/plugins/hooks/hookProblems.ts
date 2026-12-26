/** Hooks in the reader's words: why one did not do its work, why one can not be saved, and when each runs. */
import { t, tf } from '../../i18n';
import { CAPABILITY_FIELD_SPECS } from '../../xuenessCapabilities';

export type HookProblem = { id: string; event: string; problem: string; detail?: string };
export function hookProblemText({ id, problem, detail = '' }: HookProblem): string {
  const name = id || t('没有名字');
  if (problem === 'program') return tf('钩子「{0}」没有运行：找不到程序「{1}」，或没有权限运行它。', [name, detail]);
  if (problem === 'timeout') return tf('钩子「{0}」运行超过 {1} 秒，已经停掉。', [name, detail]);
  if (problem === 'folder') return tf('钩子「{0}」没有运行：工作区的文件夹不在了。', [name]);
  if (problem === 'failed') {
    const [, code = '', said = ''] = /^(-?\d+):\s*(.*)$/su.exec(detail) ?? [];
    return said ? tf('钩子「{0}」出错了（退出码 {1}）：{2}', [name, code, said]) : tf('钩子「{0}」出错了（退出码 {1}）。', [name, code]);
  }
  return tf('钩子「{0}」启动不了：{1}', [name, detail]);
}

const SAVE: Record<string, string> = {
  hook_event: '请选择什么时候运行。', hook_command: '请填写要运行的程序。',
  hook_matcher: '「只对这些工具」写得不对。它是一个模式，例如 Bash|Write。', hook_args: '参数写得不对，请一行写一个。',
};
export function hookSaveError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && Object.hasOwn(SAVE, code) ? t(SAVE[code]!) : error instanceof Error ? error.message : String(error);
}
/** The same words as in the form. */
export const hookEventLabel = (event: string): string => t(CAPABILITY_FIELD_SPECS.hooks.find(spec => spec.key === 'event')?.options?.find(option => option.value === event)?.label ?? event);
