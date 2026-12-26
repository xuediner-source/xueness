import type { WorkbenchPanel } from "../../xuenessPluginRegistry";

export type NewThing = { title: string; detail: string; /** The view it lives in, when there is one to open. */ view?: WorkbenchPanel };

/**
 * What this build adds, in the words of someone using it. Replace the list and
 * its id with each release: a new id is what brings the notice back once.
 */
export const WHATS_NEW: { id: string; items: readonly NewThing[] } = {
  id: "2026-12-25b",
  items: [
    { title: "图片又能正常发了", detail: "0.2.9 在页面上发图片一定失败，已经修好。模型看不了图时，附图会交给识图模型。" },
    { title: "设置文件坏了会自己恢复", detail: "断电或磁盘满弄坏的设置会换回上一份能用的，坏掉的那份留着，并告诉你发生了什么。" },
    { title: "守护执行在 Windows 上真的会拦", detail: "会丢工作的 git 命令、删整个文件夹、直接运行网上下载的内容都会先问你，并说明为什么。" },
    { title: "通过 SSH 使用另一台电脑", detail: "以前一直连不上。现在能连，连不上时会说是哪一步、该做什么。" },
    { title: "连接器和钩子能用了", detail: "带 ?key= 的网址、中文工具名、带参数的钩子都可以。连不上或没运行时，对话里会说明原因。" },
    { title: "本机和局域网里的模型", detail: "localhost 和局域网地址能直接用。各家服务不同的写法都读得懂，失败时显示服务自己给的原因。" },
    { title: "一条消息能放更多", detail: "文字最多 60000 个字；Word、Excel、PowerPoint 和 GBK 文件都能附加。" },
    { title: "手机上能停止和批准", detail: "在手机上开始的任务，运行中就能停止，也能批准它要做的事。" },
  ],
};
