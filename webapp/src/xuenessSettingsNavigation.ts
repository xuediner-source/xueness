import { t as tr } from './i18n';
import type { XuenessSettingsSection } from './plugins/settings/XuenessSettingsView';

type SettingsGroupId = 'basics' | 'agentCapabilities' | 'dataAndStats' | 'extensions';

type SectionDefinition = readonly [
  id: string,
  label: string,
  description: string,
  group: SettingsGroupId,
  /** One plugin, or several of which any will do. */
  requiredPlugin?: string | readonly string[],
];

const GROUP_LABELS: Record<SettingsGroupId, string> = {
  basics: '基础设置',
  agentCapabilities: 'Agent 能力',
  dataAndStats: '数据与统计',
  extensions: '扩展与维护',
};

// Keep the upstream SettingsPage order for the thirteen primary destinations.
// Xueness-only destinations stay reachable in the final expandable group.
const definitions: readonly SectionDefinition[] = [
  ['general', '常规', '语言、对话显示与日常操作。', 'basics', 'settings'],
  ['appearance', '外观', '主题、字体与文件内容显示。', 'basics', 'settings'],
  ['providers', '模型设置', '管理模型连接、附件能力和思考强度；扫描本机，看适合部署哪个模型。', 'basics', 'providers'],
  ['helpers', '辅助模型与搜索', '工具调用判定、图片识别、网络搜索和实时语音：各自选模型，或填自己的接口和密钥。', 'basics', ['tool_judge', 'vision', 'network', 'voice']],
  ['browser', '浏览器控制', '配置新任务的浏览器工具。', 'basics', 'browser'],
  ['shortcuts', '键盘快捷键', '自定义工作台快捷键。', 'basics', 'settings'],
  ['memory', '记忆之海', '跨会话记忆星图、自动召回与记忆轨道。', 'agentCapabilities', 'memory'],
  ['subagents', '子智能体', '允许模型启动子代理、运行时限，以及子代理的提示词与模型。', 'agentCapabilities', 'subagents'],
  ['swarm', '蜂群', '协调者、工作者与验证者并行协作的限制。', 'agentCapabilities', 'swarm'],
  ['plugins', '插件', '管理功能模块及依赖。', 'agentCapabilities'],
  ['mcp', 'MCP 服务器', '管理服务器、授权、资源和连接诊断。', 'agentCapabilities', 'mcp'],
  ['skills', '技能', '安装和编辑可供任务引用的技能。', 'agentCapabilities', 'skills'],
  ['commands', '命令', '管理自定义斜杠命令。', 'agentCapabilities', 'commands'],
  ['hooks', '钩子', '管理工具调用前后的钩子。', 'agentCapabilities', 'hooks'],
  ['usage', '使用统计', '查看实际会话、步骤和模型用量。', 'dataAndStats', 'usage'],
  ['workspace', '工作区', '选择项目目录，管理默认目录和最近工作区。', 'extensions', 'files'],
  ['modules', '功能模块', '启用或停用 Xueness 内置功能模块。', 'extensions'],
  ['agent', 'Agent 访问', '控制 MCP、子代理和 Hooks 的运行权限。', 'extensions', 'settings'],
  ['marketplace', '扩展市场', '查看并安装可信扩展资源。', 'extensions', 'extensions'],
  ['package-imports', '扩展包导入', '从本机导入声明式扩展包，包类型由各插件提供。', 'extensions', 'extensions'],
  ['magpie', 'Magpie 模型网关', '管理 API 密钥、订阅登录账号与路由组，查看额度与用量。', 'extensions', 'magpie'],
  ['colab', 'Google Colab 模型部署', '用 Colab 远程 GPU/TPU 部署开源模型，经本机 SSH 隧道接入会话。', 'extensions', 'colab'],
  ['comfyui', 'ComfyUI 画室', '本机画图与视频：ComfyUI 的安装、启动、模型和文本模型。', 'extensions', 'comfyui'],
  ['model-monitor', '返回模型监测', '对比请求型号与上游返回型号。', 'extensions', 'model_monitor'],
  ['tavern', '酒馆', '角色卡、世界书、预设与人设；在酒馆面板中开始角色扮演对话。', 'extensions', 'tavern'],
  ['remote', 'SSH 工作区', '保存要连接的主机。用这台电脑上已有的 SSH 密钥登录，不会问密码。', 'extensions', 'remote'],
  ['phone-remote', '手机遥控', '用配对的安卓手机控制这台电脑上的 Xueness。', 'extensions', 'phone_remote'],
  ['automations', '自动化', '管理定时任务与审批。', 'extensions', 'automation'],
  ['about', '关于 Xueness', '查看应用版本和本机数据位置。', 'extensions', 'desktop'],
  ['updates', '应用更新', '检查、下载和安装客户端稳定版。', 'extensions', 'updates'],
  ['diagnostics', '诊断与维护', '导出脱敏诊断和清理旧日志。', 'extensions', 'diagnostics'],
];

export function settingsNavigation(effectiveIds: ReadonlySet<string>, installedIds: ReadonlySet<string> = effectiveIds): XuenessSettingsSection[] {
  return definitions
    .filter(([id, , , group, requiredPlugin]) => {
      const known = group === 'extensions' && id !== 'phone-remote' ? effectiveIds : installedIds;
      return !requiredPlugin || (typeof requiredPlugin === 'string' ? [requiredPlugin] : requiredPlugin).some(plugin => known.has(plugin));
    })
    .map(([id, label, description, group]) => ({
      id,
      label: tr(label),
      description: tr(description),
      group: tr(GROUP_LABELS[group]),
    }));
}
