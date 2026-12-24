import type { WorkbenchPanel } from "../../xuenessPluginRegistry";

export type NewThing = { title: string; detail: string; /** The view it lives in, when there is one to open. */ view?: WorkbenchPanel };

/**
 * What this build adds, in the words of someone using it. Replace the list and
 * its id with each release: a new id is what brings the notice back once.
 */
export const WHATS_NEW: { id: string; items: readonly NewThing[] } = {
  id: "2026-12-25",
  items: [
    { title: "ComfyUI 画室", detail: "说一句想要什么，文本模型替你写提示词、连好节点，再用本机的 ComfyUI 画图或做视频。按你的显卡推荐生成模型，带教程。在扩展市场里安装。" },
    { title: "辅助模型与搜索", detail: "工具调用判定、图片识别和网络搜索放在同一个设置页，每张卡直接显示正在用什么、还缺什么。" },
    { title: "工具调用判定可以填自己的接口", detail: "地址、密钥和模型名都能直接填，还能拿一条命令试试它判得准不准。" },
    { title: "持续模式更懂分寸", detail: "中途改主意会以最新的话为准；缺的东西只有你能给时会停下来说明；核验没有结论不再算完成。" },
    { title: "停止马上生效", detail: "核验进行时也能停，刷新页面后仍显示正在停止，排队的消息会说明为什么暂停。" },
    { title: "网页出错不再当成功", detail: "打开的网页返回 404、500，或本机页面脚本报错时，模型会知道它没打开成功。" },
    { title: "接口拒绝请求时说明原因", detail: "模型服务拒绝时，直接显示它给的理由，例如回答长度超限或图片太小。" },
    { title: "文件名带空格和中文也认得准", detail: "交付检查能认出「报告 输出/最终 结果.md」这样的路径，也不会把「不要修改」的文件当成要交付的。" },
  ],
};
