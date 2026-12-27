import type { WorkbenchPanel } from "../../xuenessPluginRegistry";

export type NewThing = { title: string; detail: string; /** The view it lives in, when there is one to open. */ view?: WorkbenchPanel };

/**
 * What this build adds, in the words of someone using it. Replace the list and
 * its id with each release: a new id is what brings the notice back once.
 */
export const WHATS_NEW: { id: string; items: readonly NewThing[] } = {
  id: "2026-12-27",
  items: [
    { title: "系综：自己的一组机器人", detail: "每个机器人管一件事，有自己的记忆和定时任务。它们排在侧栏最上面，点一下就接着聊。到插件市场安装。", view: "marketplace" },
    { title: "测地线：替你操作眼前的窗口", detail: "说一句话，它就在那个窗口里点和输入，也能教你怎么做。付款、发送、删除和登录之前一定先问。到插件市场安装。", view: "marketplace" },
    { title: "控制电脑时看得见", detail: "屏幕四周会发光，顶上写着正在做什么，随时可以停。" },
    { title: "不会往密码框里输入", detail: "以前在 Windows 上，控制电脑时可能认不出密码框。现在由 Windows 自己判断，认不准就不输入。" },
    { title: "文件和图片点开就能看", detail: "对话里的文件和图片都能直接打开。右键有菜单：复制、另存、在文件夹中显示、引用到输入框。" },
    { title: "谁在运行，一眼看到", detail: "子代理、蜂群、工作流和模型网关运行时都有标识，做完会提醒你。" },
  ],
};
