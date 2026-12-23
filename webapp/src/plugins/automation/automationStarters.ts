/** Ready-made plans to begin from. A step runs unattended and read-only, so each asks only for reading and an answer. */
import { emptyAutomationDraft, quickNode, type AutomationDraft, type ScheduleDraft } from "./automationModel";

export type AutomationStarter = { id: string; name: string; what: string; schedule: Partial<ScheduleDraft>; prompt: string };

export const AUTOMATION_STARTERS: readonly AutomationStarter[] = [
  {
    id: "changes", name: "昨天改了什么", what: "每个工作日早上，用几句话说清楚昨天以来的改动和风险。", schedule: { mode: "weekdays", hour: 9, minute: 0 },
    prompt: "看看这个项目从上一个工作日以来改了什么：先看 Git 提交记录和还没提交的改动；如果不能运行 git，就读 .git/logs/HEAD 和最近修改过的文件。用三到六句话说清楚改了什么、有没有明显的风险、今天最好先看哪里。没有改动就直接说没有。",
  },
  {
    id: "todo", name: "整理待办", what: "每周五把代码里的 TODO 和 FIXME 归类，挑出该先做的。", schedule: { mode: "weekly", weekday: 5, hour: 16, minute: 0 },
    prompt: "找出项目里的 TODO、FIXME、HACK 这类标记，不看依赖和生成的文件。按主题归类，每条写明文件和行号，再挑出最该先处理的三条，说明理由。",
  },
  {
    id: "docs", name: "文档对得上代码吗", what: "每周一对照 README 和说明文档，找出已经过时的地方。", schedule: { mode: "weekly", weekday: 1, hour: 10, minute: 0 },
    prompt: "对照 README 和 docs 里的说明与现在的代码，找出已经不对的地方：命令、参数、文件路径、行为描述。每条写明文档在哪一行、代码实际是什么样、建议怎么改。都对得上就说都对得上。",
  },
  {
    id: "review", name: "复查最近改得多的文件", what: "每周三挑一个改动最集中的文件，认真读一遍。", schedule: { mode: "weekly", weekday: 3, hour: 10, minute: 0 },
    prompt: "找出最近两周改动最多的一个源文件，从头读一遍，找真正的错误：边界情况、没有处理的失败、并发问题、和调用方不一致的地方。只写有把握的问题，每条给出文件、行号和会出错的具体情形。没有就说没有。",
  },
];

export function draftFromStarter(starter: AutomationStarter, translate: (text: string) => string): AutomationDraft {
  const draft = emptyAutomationDraft(), name = translate(starter.name);
  return { ...draft, name, workflowName: name, enabled: true, schedule: { ...draft.schedule, ...starter.schedule }, nodes: [{ ...quickNode(), prompt: translate(starter.prompt) }] };
}
