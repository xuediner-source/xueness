import { t as tr, tf } from "../../i18n";
import { GitRequestError, isUnstaged, type ChangedFile } from "./gitWorkbenchApi";

export type ChangeMark = { letter: string; name: string; tone: "ok" | "warn" | "error" | "info" };
const LETTERS: Readonly<Record<string, Omit<ChangeMark, "letter">>> = {
  M: { name: "修改", tone: "warn" }, T: { name: "类型改变", tone: "warn" }, A: { name: "新增", tone: "ok" }, "?": { name: "新文件", tone: "ok" },
  D: { name: "删除", tone: "error" }, R: { name: "重命名", tone: "info" }, C: { name: "复制", tone: "info" }, U: { name: "冲突", tone: "error" },
};
/** The letter for one side of a change; by default the side that is not staged yet, if there is one. */
export function changeMark(file: ChangedFile, side: "staged" | "unstaged" = isUnstaged(file) ? "unstaged" : "staged"): ChangeMark {
  const letter = file.conflict ? "U" : side === "staged" ? file.index : file.worktree;
  return { letter: letter === "?" ? "N" : letter, ...LETTERS[letter] ?? LETTERS.M! };
}

/** What went wrong and what to do, for each reason the backend gives. */
const REASONS: Readonly<Record<string, string>> = {
  behind: "远程有你还没有的提交。先拉取，再推送。",
  diverged: "本地和远程各有新提交，不能直接快进。可以让助手帮你合并，或在终端里合并、变基。",
  dirty: "还没提交的改动会被覆盖。先提交、收进 stash，或放弃这些改动。",
  auth: "登录远程仓库没有成功。在终端里推送一次完成登录，之后这里就能用了。",
  network: "连不上远程仓库，请检查网络或代理。",
  not_found: "找不到远程仓库，请检查地址和访问权限。",
  protected: "远程仓库不允许直接推送到这个分支。可以新建一个分支再推送。",
  remote_failed: "远程操作没有完成。可以在终端里重试，查看 Git 的完整说明。",
  timeout: "等了太久还没有结果，已经停止。",
  detached: "现在没有停在任何分支上，请先切换到一个分支。",
  no_remote: "这个仓库还没有远程地址。",
  no_upstream: "这个分支还没有对应的远程分支，推送一次就会建立。",
  lfs: "这个仓库使用 Git LFS，大文件要由它自己的钩子上传，请在终端里推送。",
  identity: "Git 还不知道你的名字和邮箱。请先在终端里设置 user.name 和 user.email。",
  nothing_staged: "没有已暂存的文件，先暂存要提交的改动。",
  nothing_to_commit: "没有可以提交的改动。",
  unresolved: "还有冲突没有解决，解决并暂存后再提交。",
  no_commits: "仓库里还没有提交，先完成第一次提交。",
  branch_exists: "这个分支名已经有了，换一个名字或直接切换过去。",
  branch_in_use: "这个分支已经在另一个工作树里打开了。",
  unknown_branch: "找不到这个分支。",
  invalid_branch: "分支名不能用。请用文字、数字、短横线或斜杠，不要有空格。",
  unrelated: "两个分支没有共同的历史，无法对比。",
  session_busy: "任务正在运行，等它结束后再试。",
  worktree_in_use: "有任务正在使用这个工作树。",
  worktree_locked: "有程序还开着这个工作树里的文件，关闭后再删除。",
  uncommitted: "这个工作树里还有没提交的改动，先提交再合并。",
  main_dirty: "主工作树里有没提交的改动，先处理完再合并。",
  main_busy: "主工作树里有任务正在运行，等它结束后再合并。",
  main_detached: "主工作树没有停在任何分支上。",
  no_model: "当前没有启用模型请求。",
  no_draft: "模型没有给出可用的说明，可以再试一次或自己写。",
  unsafe_owner: "这个文件夹属于另一个系统用户，Git 拒绝打开它。",
  git_missing: "这台电脑没有安装 Git。",
};

export function gitErrorText(error: unknown): string {
  if (error instanceof GitRequestError) {
    if (error.code === "conflict" && Array.isArray(error.detail.files)) {
      return tf("和 {0} 改到了同样的地方，已经还原，没有合并。冲突的文件：{1}", [String(error.detail.into ?? ""), error.detail.files.join("、")]);
    }
    const reason = Object.hasOwn(REASONS, error.code) ? REASONS[error.code] : undefined;
    if (reason) return tr(reason);
  }
  const message = error instanceof Error ? error.message : String(error);
  return /^(?:invalid Git operation|Git operation failed|HTTP \d)/u.test(message) ? tr("Git 没有完成这个操作。刷新后可以再试一次，或在终端里查看原因。") : tr(message);
}

export const isNotRepository = (error: unknown): boolean => error instanceof GitRequestError && error.code === "not_repository";
