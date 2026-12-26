/** Why guarded mode asks about a command, in words. The rules themselves are in the planning plugin's `guarded*.ts`. */
const REASONS: Record<string, string> = {
  'remove-tree': '会删除整个文件夹或一批文件',
  'powershell-remove-tree': '会删除整个文件夹或一批文件',
  'find-delete': '会删除整个文件夹或一批文件',
  'script-delete': '这段代码会删除整个文件夹或一批文件',
  'rsync-delete': '同步时会删除目标里多出来的文件',
  'robocopy-purge': '同步时会删除目标里多出来的文件',
  'file-wipe': '会清空文件内容',
  'empty-recycle-bin': '会清空回收站',
  'git-reset-hard': '会丢掉还没提交的改动',
  'git-checkout-discard': '会丢掉还没提交的改动',
  'git-restore-discard': '会丢掉还没提交的改动',
  'git-clean-force': '会删除没有纳入 Git 的文件',
  'git-push-force': '会覆盖远端的提交记录',
  'git-branch-delete': '会删除或重置分支、标签',
  'git-stash-drop': '会丢掉暂存起来的改动',
  'git-history-drop': '会清掉可以找回旧提交的记录',
  'git-history-rewrite': '会改写提交历史',
  'git-worktree-remove': '会连同没提交的改动一起删除工作树',
  'data-drop': '会删除数据库、容器或虚拟机里的数据',
  'remote-delete': '会删除远端的东西',
  publish: '会公开发布，发布后很难收回',
  'system-storage': '会改动磁盘或分区',
  'powershell-clear-disk': '会改动磁盘或分区',
  'powershell-format-volume': '会改动磁盘或分区',
  'powershell-initialize-disk': '会改动磁盘或分区',
  'powershell-remove-partition': '会改动磁盘或分区',
  'permissions-tree': '会改动大范围的文件权限',
  'system-setting': '会改动系统设置、服务或计划任务',
  'stop-programs': '会按名称结束程序，可能连别的程序一起结束',
  power: '会关机或重启',
  elevated: '会用管理员权限运行',
  'run-downloaded': '会直接运行从网上下载的内容',
  unreadable: '要到运行时才知道会执行什么',
};

/** The Chinese text for a rule such as `guarded.git-reset-hard`; an unknown rule still says that it is a danger. */
export function guardedReason(rule: string | undefined): string | null {
  if (!rule?.startsWith('guarded.')) return null;
  return REASONS[rule.slice('guarded.'.length)] ?? '被识别为危险的命令';
}
