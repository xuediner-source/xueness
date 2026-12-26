import type { WorkbenchPanel } from "../../xuenessPluginRegistry";

export type NewThing = { title: string; detail: string; /** The view it lives in, when there is one to open. */ view?: WorkbenchPanel };

/**
 * What this build adds, in the words of someone using it. Replace the list and
 * its id with each release: a new id is what brings the notice back once.
 */
export const WHATS_NEW: { id: string; items: readonly NewThing[] } = {
  id: "2026-12-26",
  items: [
    { title: "点会话没反应、界面空白，修好了", detail: "同时跑几个任务，或某个硬盘反应慢的时候，以前整个界面会卡住。现在其他会话和界面照常打开。" },
    { title: "没有回应时说得清楚", detail: "不再是一条粉红色的「读取超时」。页面会自己重试，恢复后提示自动消失。" },
    { title: "诊断里有卡顿记录", detail: "再遇到卡住，到「设置 → 诊断」就能看到是什么时候、当时在忙什么，也可以导出。" },
    { title: "画室能自己启动 ComfyUI 了", detail: "以前在 Windows 上点「启动」会一直卡住。请先在插件市场把画室更新到 1.1.1。" },
    { title: "在对话里就能画图", detail: "直接说「画一张图」，模型就能找到画室。画室没有打开时，会告诉你去哪里打开。" },
    { title: "画室 1.1.1 的其他修正", detail: "LoRA 对比能用了，局部重画的边缘更柔和，ComfyUI 重新启动后会自己接上。" },
  ],
};
