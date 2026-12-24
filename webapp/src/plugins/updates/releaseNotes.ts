import type { WorkbenchPanel } from "../../xuenessPluginRegistry";

export type NewThing = { title: string; detail: string; /** The view it lives in, when there is one to open. */ view?: WorkbenchPanel };

/**
 * What this build adds, in the words of someone using it. Replace the list and
 * its id with each release: a new id is what brings the notice back once.
 */
export const WHATS_NEW: { id: string; items: readonly NewThing[] } = {
  id: "2026-12-24b",
  items: [
    { title: "本机部署", detail: "扫描这台电脑的显卡和内存，直接告诉你该跑哪个模型、用哪个量化，并带你启动和接入。", view: "local-deploy" },
    { title: "任务清单", detail: "步骤多的任务会在对话末尾列出每一步：做完的打勾，正在做的那步标出来。轻量模式和手机也有。" },
    { title: "持续模式", detail: "发一次消息就一直做到核验通过。先在「设置 → 常规」里打开，再到思考强度最上面选「持续」。" },
    { title: "思考强度换成能级图", detail: "拖动电子选挡位，越往上想得越多。" },
    { title: "顶栏重做了", detail: "视图收成一排图标，常用的可以钉住。分屏不会再自己变多，还能一次全部关掉。" },
    { title: "看不了图的模型也能看图", detail: "选一个识图模型，或填自己的接口，截图和附件就能带着问题发过去。" },
    { title: "蜂群可以指定模型", detail: "协调者、工作者和验证者各用哪个模型，在蜂群设置里选。" },
    { title: "手机页重做了", detail: "打开先看到等你批准的事，直接点就行；任务按项目分组，酒馆收进「电脑」里。" },
    { title: "蜂群画成一张图", detail: "每个成员一条线，谁叫了谁、谁停在哪一步，一眼看清；点一下跳到那条帖子。", view: "swarm" },
    { title: "对话再多也不拖慢", detail: "列表只读有变化的对话，生成回复时不再跟着停顿；引用对话时最近的排在最前。" },
    { title: "Git 面板重做了", detail: "推送、拉取、分支对比，把历史画成世界线的提交图，还能让模型起草提交说明。", view: "git" },
    { title: "两个任务可以同时改一个项目", detail: "在 Git 的「工作树」里为另一个任务单独开一份，做完再合并回来。", view: "git" },
    { title: "回复里的文件可以点开", detail: "点 src/app.ts:42 这样的位置，文件就在对话旁边打开，并标出那几行。" },
    { title: "对回复写批注", detail: "选中一段文字，写下你的意见，连同原文放进输入框。" },
    { title: "发送前润色", detail: "让当前模型把你写的话理清楚，不满意可以换回原文。" },
    { title: "归档和置顶可以撤销", detail: "点提示里的「撤销」，或在不输入文字时按 Ctrl+Z。" },
    { title: "只看等你处理的任务", detail: "侧栏上方可以只显示等你处理、未读或运行中的任务。" },
    { title: "文件面板重做了", detail: "文件夹逐层打开，标出还没提交的改动；选中几行就能引用到对话。Ctrl+K 也能按名字找文件和视图。", view: "files" },
    { title: "定时任务更好上手", detail: "选一个现成的计划，写下要做什么和时间就能用；每次的结果在运行历史里直接看。", view: "automations" },
    { title: "Magpie 和 Colab 的模型到处能用", detail: "蜂群、自动化、子代理和工具判定都用同一个模型选单。", view: "providers" },
    { title: "模型卡住时会自己处理", detail: "回复陷入重复会丢弃重来，反复做同一件没有结果的事会被提醒换思路。" },
  ],
};
