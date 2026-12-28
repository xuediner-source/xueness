import type { WorkbenchPanel } from "../../xuenessPluginRegistry";

export type NewThing = { title: string; detail: string; /** The view it lives in, when there is one to open. */ view?: WorkbenchPanel };

/**
 * What this build adds, in the words of someone using it. Replace the list and
 * its id with each release: a new id is what brings the notice back once.
 */
export const WHATS_NEW: { id: string; items: readonly NewThing[] } = {
  id: "2026-12-28",
  items: [
    { title: "画室大改版", detail: "工作流看得见、改得动，有带出处的工作流建议；换页面不会丢掉文本模型写到一半的内容，市场里能看到的 LoRA 也多了。到插件市场把画室更新到 1.2.0。", view: "marketplace" },
    { title: "直接说话吩咐", detail: "测地线和机器人能听你说话，中途改口也行。要先在「设置 → 辅助模型与搜索」填一个转写服务，再到插件市场更新这两个插件。", view: "marketplace" },
    { title: "历史消息不再不见", detail: "长对话往上翻，早一点的消息都能看到，分屏和手机上也一样。" },
    { title: "每一步点开都有内容", detail: "查找、执行命令、写文件这些步骤，点开能看到做了什么、结果怎样；还在写的时候就能看到。" },
    { title: "思考过程留得住", detail: "长对话整理以后，前面的思考内容还在。" },
    { title: "用代理时能打开网页", detail: "代理开了 FakeIP 时，公开的 https 网页默认就能打开；局域网和本机地址仍然不行。" },
  ],
};
