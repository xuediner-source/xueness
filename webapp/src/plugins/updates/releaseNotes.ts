import type { WorkbenchPanel } from "../../xuenessPluginRegistry";

export type NewThing = { title: string; detail: string; /** The view it lives in, when there is one to open. */ view?: WorkbenchPanel };

/**
 * What this build adds, in the words of someone using it. Replace the list and
 * its id with each release: a new id is what brings the notice back once.
 */
export const WHATS_NEW: { id: string; items: readonly NewThing[] } = {
  id: "2026-12-28-2",
  items: [
    { title: "画室：一条看得懂的线", detail: "从你的话到一采、二采和成品，每一步的图都留在线上，用什么模型由你挑。以前画的搬进了「仓库」。到插件市场把画室更新到 1.3.0。", view: "marketplace" },
    { title: "画完问你满不满意", detail: "不满意就写一句原因，文本模型先看图，再改提示词和参数重画。文本模型也在这台电脑上时，会和画图轮流用显存。" },
    { title: "能接的模型服务更多", detail: "「设置 → 模型设置」多了 Gemini、Ollama、Bedrock、System One 决策模型，还有 Deepgram 和 ElevenLabs 语音转文字。" },
    { title: "后台任务看得见", detail: "放到后台的命令和任务会列在对话右上角，点开能看命令的输出，也能停掉它。" },
    { title: "后台命令不再被停掉", detail: "对话放着不动一阵子，还在跑的后台命令会继续跑。" },
  ],
};
