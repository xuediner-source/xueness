import type { PermissionMode } from './permissionModes';

/**
 * The mode an approval card may offer to switch to while allowing the call
 * (ZCode "Allow and switch to …"). It is one step up and never full access:
 * full access is chosen only from the mode menu, behind its own confirmation.
 *
 * `label` / `detail` are i18n keys; the card translates them.
 */
export type ApprovalEscalation = { mode: Extract<PermissionMode, 'edit' | 'guarded'>; label: string; detail: string };

export function approvalEscalation(impact: string, current: PermissionMode | undefined, guardedAvailable: boolean): ApprovalEscalation | null {
  const mode = current ?? 'build';
  if ((impact === 'edit' || impact === 'write') && mode === 'build') {
    return { mode: 'edit', label: '允许并切换到「自动编辑」', detail: '之后的文件修改不再询问，命令仍需确认' };
  }
  if (impact === 'execute' && guardedAvailable && (mode === 'build' || mode === 'edit')) {
    return { mode: 'guarded', label: '允许并切换到「守护执行」', detail: '常规命令自动执行，识别为危险的命令仍每次确认' };
  }
  return null;
}
