/** What a tool step is called and what it acted on, in the words a person would use. The phone page shows the same. */
import { t as tr } from '../../i18n';
import { formatCommandArgv } from '../../xuenessWorkbench';
import type { Tool } from './conversationTypes';

const toolKinds: Record<string, string> = { read: '读取', list: '列出', glob: '查找', grep: '搜索',
  exec: '执行', exec_start: '执行', write: '写入', edit: '修改', search_web: '搜索网页', web_search: '搜索网页', web_fetch: '读取网页',
  todo_read: '读取待办', todo_write: '更新待办', ask_user: '提问', exec_output: '查看后台任务', exec_kill: '停止后台任务', exit_plan_mode: '退出计划模式', enter_plan_mode: '进入计划模式',
  apply_patch: '应用补丁', skill_read: '读取技能', skill_validate: '检查技能', tool_result_read: '读取完整结果', tool_search: '查找工具', deferred_tool_call: '使用工具', image_search: '搜索图片',
  delivery_plan: '列出要交付的内容', delivery_verify: '核对交付内容', goal_read: '查看目标', xops_read_files: '读取多个文件', xops_discover_tools: '查找工具',
  office_read: '读取办公文档', office_create: '新建办公文档', office_replace: '修改办公文档', offpeak_create: '安排错峰任务', respond_to_coordinator: '回复协调者',
  workflow_create: '新建工作流', workflow_amend: '调整工作流', workflow_run: '运行工作流', workflow_status: '查看工作流', save_workflow: '保存工作流', list_saved_workflows: '查看已存工作流', run_saved_workflow: '运行已存工作流', workflow_answer_actor: '回答工作流的提问',
  background_exec: '后台执行', background_status: '查看后台任务', background_cancel: '停止后台任务', background_logs: '查看后台输出',
  workflow_script_create: '写工作流脚本', workflow_script_run: '运行工作流脚本', workflow_script_status: '查看工作流脚本', workflow_script_list: '查看工作流脚本', workflow_script_cancel: '停止工作流脚本', workflow_script_concurrency: '调整工作流并行数', workflow_script_resolve: '处理工作流的停顿', workflow_script_amend: '调整工作流脚本', run_workflow: '运行工作流',
  swarm_start: '启动蜂群', swarm_status: '查看蜂群', swarm_post: '给蜂群留言', swarm_stop: '停止蜂群', swarm_models: '查看可用模型', swarm_title: '给蜂群命名', swarm_add: '增加蜂群成员', swarm_channel: '查看蜂群频道', swarm_threads: '查看蜂群讨论',
  // Delegation and memory steps read as actions, not internal tool names.
  task: '启动子代理', task_collect: '等待子代理结果', task_resume: '继续子代理', task_send_message: '给子代理留言', task_cancel: '取消子代理',
  memory_remember: '保存记忆', memory_recall: '回想记忆', memory_list: '查看记忆', memory_forget: '忘掉记忆', inspect_image: '识图',
  // A bot of the ensemble plugin, about itself.
  bot_remember: '保存记忆', bot_recall: '回想记忆', bot_forget: '忘掉记忆', bot_skill: '读自己的技能', bot_routine: '设定时任务', bot_ask: '请教别的机器人', bot_geodesic: '用测地线操作屏幕',
  // The ComfyUI studio's tools; its package is downloaded, their names are not.
  comfyui_status: '查看画室', comfyui_generate: '画图或做视频', comfyui_job: '查看作画进度', comfyui_cancel: '取消作画', comfyui_nodes: '查找画室节点', comfyui_workflow: '运行画室工作流', comfyui_save: '保存作品' };

export function toolKindLabel(name: string): string {
  return tr(toolKinds[name] ?? name);
}

export function toolTarget(row: Tool): { text: string; path: boolean } {
  let input = row.input;
  if (row.name === 'todo_write' || row.name === 'apply_patch') return { text: '', path: false };
  if (!input) { try { input = JSON.parse(row.subject) as Record<string, unknown>; } catch { /* plain subject */ } }
  for (const key of ['path', 'file_path', 'query', 'pattern', 'command', 'cmd', 'url', ...(row.name === 'bot_geodesic' ? ['request'] : [])]) {
    if (typeof input?.[key] === 'string') return { text: input[key] as string, path: key === 'path' || key === 'file_path' };
  }
  if (Array.isArray(input?.argv)) return { text: formatCommandArgv(input.argv), path: false };
  if (Array.isArray(input)) return { text: formatCommandArgv(input), path: false };
  // File tools may carry the bare path as their subject (e.g. list).
  const fileTool = ['read', 'list', 'write', 'edit'].includes(row.name);
  // Of other tools the subject may be all of their input as JSON.
  if (/^\s*[[{]/u.test(row.subject)) return { text: '', path: false };
  return { text: row.subject, path: fileTool && /^(?:[A-Za-z]:[\\/]|\/|\.{0,2}[\\/]|[\w.-]+[\\/])/.test(row.subject.trim()) };
}
