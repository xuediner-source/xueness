import type { WorkbenchPanel } from "../../xuenessPluginRegistry";

export type NewThing = { title: string; detail: string; /** The view it lives in, when there is one to open. */ view?: WorkbenchPanel };

/**
 * What this build adds, in the words of someone using it. Replace the list and
 * its id with each release: a new id is what brings the notice back once.
 */
export const WHATS_NEW: { id: string; items: readonly NewThing[] } = {
  id: "2026-12-31",
  items: [
    { title: "测地线快了很多", detail: "话里有按钮名字的事，不等模型就直接做；Windows 上网页里的按钮也看得全了。到插件市场把测地线更新到 1.3.0。", view: "marketplace" },
    { title: "在任何窗口里开口", detail: "按 Ctrl+Alt+G（Mac 上是 ⌃⌥G）叫出说话条，按住说、松开就做，不用先切回 Xueness。要先开启测地线。" },
    { title: "点停止就停", detail: "正在进行的回答、命令和子智能体马上一起停下，已经写出来的内容会留着。" },
    { title: "回到某一条消息", detail: "自己发的每条消息下面有「回到这里」，可以只还原文件、只回退对话，或者两样都退。" },
    { title: "模型看过的图也看得到", detail: "模型读取的图片和截图会以缩略图留在对话里，点开就是大图。" },
    { title: "归档可以一次删多个", detail: "在归档里选中几个对话一起删，或者全部删掉；删之前会问一次。" },
  ],
};
