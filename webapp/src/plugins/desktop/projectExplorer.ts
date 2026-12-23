import { t as tr } from '../../i18n';

declare global {
  interface Window {
    xuenessDesktopProjects?: {
      openDirectory(root: string): Promise<{ ok: boolean; error?: string }>;
      /** Missing in an older desktop host. */
      revealFile?(root: string, file: string): Promise<{ ok: boolean; error?: string }>;
    };
  }
}

export function hasProjectExplorer(): boolean {
  return typeof window !== 'undefined' && typeof window.xuenessDesktopProjects?.openDirectory === 'function';
}

export const canRevealFiles = (): boolean => typeof window !== 'undefined' && typeof window.xuenessDesktopProjects?.revealFile === 'function';

/** Shows a file of the workspace in the system file manager, without opening it. */
export async function revealFile(root: string, file: string): Promise<void> {
  const result = await window.xuenessDesktopProjects?.revealFile?.(root, file);
  if (!result?.ok) throw new Error(tr('没能在文件夹里显示这个文件，它可能已经移动或删除。'));
}

export async function openProjectExplorer(root: string): Promise<void> {
  const result = await window.xuenessDesktopProjects?.openDirectory(root);
  if (!result?.ok) throw new Error(tr('无法打开项目文件夹，请确认目录仍然存在且桌面端与文件插件已启用。'));
}
