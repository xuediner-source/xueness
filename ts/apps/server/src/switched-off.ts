/**
 * What a conversation does not offer, and the switch the user would have to turn on. `tool_search` tells the model, so
 * that it names the switch instead of announcing work that it can not do.
 */
import { loadManifests } from "./manifests.ts";
import type { SwitchedOffTool } from "@xueness/plugin-providers";

type Row = Record<string, unknown>;
/** The names of the pages as the interface shows them, in both of its languages. */
const MODULES = "设置 > 功能模块 (Settings > Feature modules)", MARKET = "插件市场 (the plugin marketplace)", SUBAGENTS = "设置 > 子智能体 (Settings > Subagents)";
const ACCESS = "设置 > Agent 访问 (Settings > Agent access)", HELPERS = "设置 > 辅助模型与搜索 (Settings > Helper models & search)";
/** What people call the work of a plugin. Words that many tools share ("read", "file", "list") are left out. */
const WORDS: Readonly<Record<string, string>> = {
  automation: "automation schedule scheduled cron timer offpeak 自动化 定时 闲时", browser: "browser web webpage website page click 浏览器 网页 网站",
  ensemble: "bot bots routine 机器人 系综", colab: "colab google gpu tpu notebook 显卡", comfyui: "comfyui comfy image picture draw drawing paint diffusion video lora 画图 生图 绘图 画一 作画 图片 视频",
  files: "file files folder directory 文件", memory: "memory memories remember recall forget 记忆 记住", native_ops: "csv table move copy 复制 移动",
  network: "web internet online fetch url http search news 联网 网络 网页 搜索", office: "office word excel powerpoint docx xlsx pptx pdf document documents spreadsheet slides presentation 文档 表格 幻灯片",
  os_cua: "computer desktop screen screenshot mouse keyboard window windows app apps clipboard 电脑 桌面 屏幕 鼠标 键盘 窗口", planning: "plan todo todos goal question 计划 待办 目标",
  remote: "ssh remote server 远程 服务器", shell: "shell command commands terminal powershell bash 命令 终端", skills: "skill skills 技能", swarm: "swarm team agents 蜂群",
  vision: "image images picture photo screenshot ocr vision 图片 识图 看图 截图", workflows: "workflow workflows background 工作流 后台",
};

let bundled: Array<{ id: string; name: string; tools: string[]; optional: boolean }> | null = null;
const pluginTools = (): NonNullable<typeof bundled> => bundled ??= (loadManifests() as unknown as Row[]).map((item) => ({
  id: String(item.id), name: String(item.name ?? item.id), tools: Array.isArray(item.tools) ? item.tools.filter((name): name is string => typeof name === "string") : [], optional: typeof item.installPackage === "string",
})).filter((item) => item.tools.length > 0);

export function switchedOffTools(enabled: (id: string) => boolean, request: Row | null, pictures: { modelSees: boolean; readerReady: boolean }): SwitchedOffTool[] {
  const on = (...keys: string[]): boolean => keys.some((key) => !!request?.[key]), result: SwitchedOffTool[] = [];
  if (!on("allow_subagents", "allowSubagents")) result.push({ name: "Agent", words: "agent agents subagent subagents sub delegate parallel 子代理 子智能体", turnOn: `allow subagents in ${SUBAGENTS}` });
  if (!on("allow_sub_sessions", "allowSubSessions")) result.push({ name: "start_sub_session", words: "sub session sessions 子会话", turnOn: `allow the model to propose sub-sessions in ${SUBAGENTS}` });
  if (!on("allow_mcp", "allowMcp")) result.push({ name: "mcp", words: "mcp connector connectors integration 连接器", turnOn: `allow MCP in ${ACCESS}` });
  if (enabled("vision") && !pictures.modelSees && !pictures.readerReady) result.push({ name: "inspect_image", words: WORDS.vision!, turnOn: `choose an image model in ${HELPERS}` });
  for (const item of pluginTools()) if (!enabled(item.id)) for (const name of item.tools) {
    result.push({ name, words: `${item.id} ${WORDS[item.id] ?? ""}`, turnOn: item.optional ? `install or enable the plugin "${item.name}" in ${MARKET}` : `enable "${item.name}" in ${MODULES}` });
  }
  return result;
}
