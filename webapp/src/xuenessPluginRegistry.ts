import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { t as tr } from "./i18n";
import {
  CAPABILITY_KINDS,
  CAPABILITY_LABELS,
  loadCapabilitySection,
  toggleCapabilityItem,
  createCapabilityItem,
  updateCapabilityFields,
  deleteCapabilityItem,
  type CapabilityItem,
  type CapabilityKind,
} from "./xuenessCapabilities";
import { listResources, type XuenessPlugin } from "./xuenessApi";
import type { CapabilitySectionProps } from "./XuenessCapabilitiesPanel";

/** Panels are selected from this static registry only. Plugin catalog data is
 * descriptive and cannot inject code or create arbitrary UI routes. */
export type PluginPanel =
  | "chat"
  | "files"
  | "changes"
  | "git"
  | "directory"
  | "providers"
  | "local-deploy"
  | "magpie"
  | "colab"
  | "comfyui"
  | "geodesic"
  | "ensemble"
  | "model-monitor"
  | "context-lens"
  | "usage"
  | "memory"
  | "capabilities"
  | "settings"
  | "workflows"
  | "terminal"
  | "browser"
  | "automations"
  | "marketplace"
  | "diagnostics"
  | "remote"
  | "subagents"
  | "swarm"
  | "tavern";

export const XUENESS_PLUGIN_REGISTRY = {
  sessions: { name: "会话与聊天", description: "CLI/Web 会话选择、管理、输入及聊天入口。", panels: ["chat"] },
  files: { name: "工作区文件", description: "工作区文件工具：读取、列目录、glob、grep、写入、编辑与结构化补丁。", panels: ["files", "changes", "directory"] },
  git: { name: "Git 审查", description: "只读仓库状态、工作树 diff 与提交记录，并把远程仓库克隆到已授权目录。", panels: ["git"] },
  providers: { name: "模型供应商", description: "保存模型配置，发现 OpenAI 兼容服务模型，设置轻量参数并诊断本地接口兼容性；模型适配评估只读 Hugging Face 文件头，按显存与内存判断各推理引擎能否运行及量化选择；本机部署扫描这台电脑，直接推荐该跑的模型并带你接入。", panels: ["providers", "local-deploy"] },
  magpie: { name: "Magpie 模型网关", description: "可选下载的 magpie 本机模型网关（yetone/magpie 原版程序，MIT）。统一管理 API 密钥、订阅登录账号与路由组，查看额度与用量，并在会话中使用它的模型。取代订阅中心与 WorkBuddy 号池。", panels: ["magpie"] },
  colab: { name: "Google Colab 模型部署", description: "直接连接 Google Colab 服务（不需要 Colab CLI，Windows / macOS / Linux 通用）：Agent 可创建 GPU/TPU 运行时、运行 Python 或 Shell、上传下载文件，按 GPU 档位排序推荐模型并一键部署 Ollama / vLLM / llama-server / Strata，经本机回环 SSH 隧道接入 Xueness 会话模型。使用 Colab 内部接口，Google 可能随时更改。", panels: ["colab"] },
  comfyui: { name: "ComfyUI 画室", description: "在自己的电脑上画图、做视频：用一句话说想要什么，Xueness 里的文本模型写提示词、选工作流、连节点，再交给本机的 ComfyUI 生成。支持文生图、改图、局部重画、放大、文生视频和图生视频，带节点图、队列、历史、官方模板和教程。带 LoRA 市场，也能用自己的图片练 LoRA。ComfyUI 是独立程序，可以接已经装好的，也可以在引导下安装官方版本。", panels: ["comfyui"] },
  tavern: { name: "酒馆", description: "角色扮演：SillyTavern 兼容的角色卡、世界书、预设与人设，在酒馆自己的界面中开始与继续角色扮演对话，并为每个故事保留单独的故事记忆。", panels: ["tavern"] },
  native_ops: { name: "原生操作工具", description: "由固定 Rust worker 提供的有界工作区文件与文档工具；命令执行仍由 Xueness 宿主管理。", panels: [] },
  batch_calls: { name: "批量调用", description: "提示 Agent 在同一步发出互不依赖的侦查调用，并在上下文压缩后恢复这条规则。", panels: [] },
  os_cua: { name: "OS Computer Use", description: "macOS 与 Windows 桌面计算机使用：窗口与应用、多屏与区域截图、辅助功能树、按 ref 的 UI Automation 操作、精细鼠标与等待、系统剪贴板读写、文本选区、动作回执与急停控制，均受审批约束。", panels: [] },
  model_monitor: { name: "返回模型监测", description: "随会话记录请求型号与上游返回型号，标记一致、不同及未报告。不会自动发起额外模型请求。", panels: ["model-monitor"] },
  context_lens: { name: "上下文透镜", description: "基于 dsh-context 的原生上下文洞察；实际用量、组成估算、请求趋势、文件命令活动与代理关系。", panels: ["context-lens"] },
  ensemble: { name: "系综", description: "自己的一组机器人，每个管一件事：查资料、安排一天、准备会议、写进度、问数据，也可以从空白做起。每个机器人有自己的说明、记忆、技能、文件夹和模型，能不能写文件、跑命令、用浏览器和连接器都由你定。可以让它按时间做事，要你点头的都会停下来等你。对话就是普通的 Xueness 对话。", panels: ["ensemble"] },
  geodesic: { name: "测地线", description: "说一句想做的事，它就在你眼前的窗口里动手：看着画面，一行一行地点、按、输入，模型边写它边做，浏览器里也行。付款、发送、删除、登录之前一定先问你，密码永远由你自己输。换成「教我」它就只讲解、在画面上圈出来，不碰你的电脑。常见的话（向下滚动、打开某个程序）不用模型，立刻就做。", panels: ["geodesic"] },
  usage: { name: "用量统计", description: "从本地会话记录统计步骤和运行。", panels: ["usage"] },
  memory: { name: "记忆之海", description: "跨会话记忆：智能体自己保存和召回，画成一张会生长的星图；另有手写的记忆轨道和经你确认的项目记忆整理。", panels: ["memory"] },
  settings: { name: "配置设置", description: "设置存储、偏好校验与工作区登记（含本机原生文件夹选择）。", panels: ["settings"] },
  workflows: { name: "工作流与后台任务", description: "持久化 DAG、恢复复用、并发控制和后台命令。", panels: ["workflows"] },
  terminal: { name: "交互式终端", description: "显式打开的真实 PTY，输入、调整、重连与关闭。", panels: ["terminal"] },
  automation: { name: "自动化", description: "带不可变计划审批的时区 cron、闲时队列与本地运行历史。", panels: ["automations"] },
  extensions: { name: "扩展市场", description: "浏览资源清单，从 GitHub 下载经过校验的官方插件。", panels: ["marketplace"] },
  network: { name: "网络工具", description: "批准约束的公网 HTTPS 页面读取、网页搜索服务配置与 DNS 诊断。", panels: [] },
  diagnostics: { name: "本机诊断", description: "脱敏诊断、状态存储维护与实时本机资源采样。", panels: ["diagnostics"] },
  browser: { name: "浏览器", description: "经明确批准的浏览器操作。", panels: ["browser"] },
  remote: { name: "远程连接", description: "经你批准的远程主机操作，以及本机 stdio app-server。", panels: ["remote"] },
  bots: { name: "频道收件箱", description: "可选的 Telegram 白名单收件箱，回复要经你确认才发送。", panels: [] },
  onboarding: { name: "首次设置向导", description: "第一次使用时带你完成模型和权限设置。", panels: [] },
  desktop: { name: "桌面端", description: "Windows 与 macOS 原生宿主、窗口所属目录选择和桌面状态。", panels: [] },
  updates: { name: "应用更新", description: "源仓库更新与桌面客户端检查、下载和安装", panels: [] },
  office: { name: "Office 内容预览", description: "DOCX/XLSX/PPTX/PDF 有界读取、结构化创建，以及先读取再进行的替换。", panels: [] },
  commands: { name: "自定义命令", description: "自定义斜杠提示模板、目录型 Markdown 命令、内建 /init 与命令资源管理。", panels: ["capabilities"] },
  skills: { name: "技能", description: "工作区、用户与已存技能的发现，ZCode 技能清单与 Skill 工具，SKILL.md 校验。", panels: ["capabilities"] },
  hooks: { name: "生命周期钩子", description: "按调用授权执行生命周期钩子；工作区钩子经摘要审查与显式信任后并入同一执行器。", panels: ["capabilities"] },
  mcp: { name: "MCP 连接", description: "stdio、Streamable HTTP 与旧 SSE 的 MCP 工具；每轮按需连接，轮末关闭。", panels: ["capabilities"] },
  subagents: { name: "子代理", description: "只读子任务：ZCode Agent 工具、后台派发与结果收集、显式恢复与引导、内置与已存子代理类型清单、持久化子会话与 task_runs 记录。", panels: ["capabilities", "subagents"] },
  shell: { name: "命令执行", description: "经审批的模型命令工具，含后台任务。", panels: [] },
  planning: { name: "计划与问答", description: "会话目标、独立的有界验证、任务清单、向用户提问，以及不可变的交付内容检查。", panels: [] },
  tools: { name: "工具执行策略", description: "对其他插件注册的工具调用施加可选执行策略：干跑预览与单轮调用预算均默认关闭。", panels: [] },
  tool_judge: { name: "工具调用判定", description: "可选的判定模型在高风险工具调用执行前先看一眼：每步一次批量请求，默认只给建议，可选修正参数或拦下一次；判定失败就放行，并统计它有没有帮上忙。", panels: [] },
  swarm: { name: "蜂群", description: "协调者、工作者和验证者在同一块看板上并行完成一个目标：计划只批准一次，各自只能写自己的路径、只能运行列出的命令；没被提及的成员不消耗模型，面板里能看看板、成员和可回放的关系图。", panels: ["swarm"] },
  voice: { name: "实时语音", description: "一条麦克风通道，测地线和系综的机器人共用：打开一次就一直听，说完停一下就算一句，开口就能打断。录音只发给你填的转写服务。", panels: [] },
  vision: { name: "图片识别", description: "主模型看不了图时，把截图、附件或工作区图片连同问题发给你选的识图模型，拿回文字答案。未选模型前不工作，发送前默认先问你。", panels: [] },
  phone_remote: { name: "手机遥控", description: "配对的安卓手机经局域网或 Tailscale 使用这台电脑上的 Xueness：会话、审批、模型切换、拍照发图与酒馆", panels: [] },
  deepseek_harness: { name: "DeepSeek Harness", description: "通用扩展包导入里的 DeepSeek Harness 入口：能认出已发布的 DSH 代码插件并说明为什么不能导入，其中的技能文件夹可以当技能导入。只处理数据，不运行包里的任何代码。", panels: [] },
} as const satisfies Record<string, { name: string; description: string; panels: readonly PluginPanel[] }>;

export type XuenessPluginId = keyof typeof XUENESS_PLUGIN_REGISTRY;

export const PLUGIN_PANEL_LABELS: Record<PluginPanel, string> = {
  chat: "会话",
  files: "文件",
  changes: "改动",
  git: "Git",
  directory: "目录",
  providers: "供应商",
  "local-deploy": "本机部署",
  magpie: "Magpie 模型网关",
  colab: "Google Colab 模型部署",
  comfyui: "画室",
  geodesic: "测地线",
  ensemble: "系综",
  "model-monitor": "返回模型监测",
  // Owner decision 2026-12-01: tabs say what they show; 上下文透镜 / 记忆之海 / 蜂群 stay as the plugin names.
  "context-lens": "上下文",
  usage: "用量",
  memory: "记忆",
  capabilities: "能力",
  settings: "设置",
  workflows: "工作流与后台任务",
  terminal: "终端",
  browser: "浏览器",
  automations: "自动化",
  marketplace: "扩展市场",
  diagnostics: "诊断与维护",
  remote: "SSH 工作区",
  subagents: "子代理",
  swarm: "多智能体",
  tavern: "酒馆",
};

export const CAPABILITY_PLUGIN_BY_KIND: Partial<Record<CapabilityKind, XuenessPluginId>> = {
  commands: "commands",
  skills: "skills",
  hooks: "hooks",
  mcp: "mcp",
  subagents: "subagents",
  plugins: "extensions",
};

/** Resolve the static frontend routes permitted by the server's catalog. The
 * backend owns dependency resolution (`effective`); unknown IDs and a missing
 * catalog fail closed. */
export function derivePluginAvailability(plugins: XuenessPlugin[], catalogReady: boolean) {
  const effectiveIds = new Set(catalogReady
    ? plugins.filter((plugin) => plugin.effective && plugin.id in XUENESS_PLUGIN_REGISTRY).map((plugin) => plugin.id)
    : []);
  const panels = catalogReady
    ? Array.from(new Set(Object.entries(XUENESS_PLUGIN_REGISTRY)
        .filter(([id]) => effectiveIds.has(id))
        .flatMap(([, definition]) => definition.panels))) as PluginPanel[]
    : [];
  const capabilityKinds = (Object.entries(CAPABILITY_PLUGIN_BY_KIND) as [CapabilityKind, XuenessPluginId | undefined][])
    .filter(([kind, id]) => id !== undefined && effectiveIds.has(id))
    .map(([kind]) => kind);
  return { panels, capabilityKinds, effectiveIds };
}

/** Workbench views: the registry's plugin panels plus the always-reachable plugin manager. */
export type WorkbenchPanel = PluginPanel | "plugins";

export const workbenchPanelLabels = (): Record<WorkbenchPanel, string> => ({
  ...Object.fromEntries(Object.entries(PLUGIN_PANEL_LABELS).map(([id, label]) => [id, tr(label)])) as Record<PluginPanel, string>,
  plugins: tr("插件管理"),
});

type WorkbenchPanelNavigationInput = {
  pluginCatalog: XuenessPlugin[];
  pluginCatalogReady: boolean;
  isPluginEffective: (id: string) => boolean;
  panel: WorkbenchPanel;
  setPanel: (panel: WorkbenchPanel) => void;
};

/** Coordinate effective plugin panels and fail-closed panel fallback for the workbench shell. */
export function useWorkbenchPanelNavigation({
  pluginCatalog,
  pluginCatalogReady,
  isPluginEffective,
  panel,
  setPanel,
}: WorkbenchPanelNavigationInput) {
  const pluginAvailability = derivePluginAvailability(pluginCatalog, pluginCatalogReady);
  const allowedPanels: WorkbenchPanel[] = ["plugins", ...pluginAvailability.panels];
  const canShowPanel = (target: WorkbenchPanel) => target === "plugins" || allowedPanels.includes(target);
  const panelLabels = workbenchPanelLabels();
  useEffect(() => {
    // An empty catalog means the service did not answer; the panel waits for it instead of moving.
    if (!pluginCatalogReady || pluginCatalog.length === 0 || canShowPanel(panel)) return;
    setPanel(isPluginEffective("sessions") ? "chat" : "plugins");
  }, [panel, pluginCatalogReady, pluginCatalog, isPluginEffective]);
  const panelOptions = (lightweightLayout: boolean) =>
    allowedPanels.filter(id => !lightweightLayout || id !== "subagents").map(id => ({ id, label: panelLabels[id] }));
  return { pluginAvailability, allowedPanels, canShowPanel, panelLabels, panelOptions };
}

type CapSlot = {
  items: CapabilityItem[];
  loading: boolean;
  error: string;
  userScopeAvailable: boolean;
  userScopeReason: string;
};

type CapabilitySectionInput = {
  isPluginEffective: (id: string) => boolean;
  capabilityKinds: CapabilityKind[];
  /** Which sections are on screen: the capabilities panel, or one settings section. */
  panel: string;
  settingsSection: string;
  /** Kinds with their own section UI (skills); the others use the default list. */
  renderers?: Partial<Record<CapabilityKind, (props: CapabilitySectionProps) => React.JSX.Element>>;
};

/**
 * Shared capabilities panel wiring: one slot per resource kind, loaded on panel
 * open, plus the create / edit / delete dialog. Each kind only loads or writes
 * while the plugin that owns it (`CAPABILITY_PLUGIN_BY_KIND`) is effective. A
 * toggle failure surfaces on that kind's section; the switch never lies about
 * a write that did not land.
 */
export function useCapabilitySections({ isPluginEffective, capabilityKinds, panel, settingsSection, renderers = {} }: CapabilitySectionInput) {
  const emptyCapSlot: CapSlot = {
    items: [],
    loading: false,
    error: "",
    userScopeAvailable: true,
    userScopeReason: "",
  };
  const [capSlots, setCapSlots] = useState<Record<CapabilityKind, CapSlot>>(
    () => Object.fromEntries(CAPABILITY_KINDS.map((k) => [k, { ...emptyCapSlot }])) as Record<CapabilityKind, CapSlot>,
  );
  const [capBusyId, setCapBusyId] = useState<string | null>(null);

  const loadCapSlot = useCallback(async (kind: CapabilityKind) => {
    const pluginId = CAPABILITY_PLUGIN_BY_KIND[kind];
    if (!pluginId || !isPluginEffective(pluginId)) return;
    setCapSlots((prev) => ({ ...prev, [kind]: { ...prev[kind], loading: true, error: "" } }));
    const res = await loadCapabilitySection(kind);
    if (!isPluginEffective(pluginId)) return;
    setCapSlots((prev) => ({
      ...prev,
      [kind]: res.ok
        ? {
            items: res.value.items,
            loading: false,
            error: "",
            userScopeAvailable: res.value.userScopeAvailable,
            userScopeReason: res.value.userScopeReason,
          }
        : { ...prev[kind], loading: false, error: res.error },
    }));
  }, [isPluginEffective]);

  useEffect(() => {
    const kinds = panel === "capabilities" ? capabilityKinds :
      panel === "settings" ? capabilityKinds.filter(kind => kind === settingsSection) : [];
    for (const kind of kinds) void loadCapSlot(kind);
  }, [panel, settingsSection, capabilityKinds.join(","), loadCapSlot]);

  const handleToggleCapabilityItem = useCallback(
    async (kind: CapabilityKind, item: CapabilityItem, next: boolean) => {
      const pluginId = CAPABILITY_PLUGIN_BY_KIND[kind];
      if (!pluginId || !isPluginEffective(pluginId)) return;
      setCapBusyId(item.id);
      const res = await toggleCapabilityItem(kind, item.id, next);
      setCapBusyId(null);
      if (!res.ok) {
        setCapSlots((prev) => ({ ...prev, [kind]: { ...prev[kind], error: res.error } }));
        return;
      }
      await loadCapSlot(kind);
    },
    [isPluginEffective, loadCapSlot],
  );

  // -- capability create / edit / delete --------------------------------------
  const [capDialog, setCapDialog] = useState<
    { mode: "create" | "edit"; kind: CapabilityKind; initial: CapabilityItem | null } | null
  >(null);
  const [capDialogError, setCapDialogError] = useState("");
  const [capDialogBusy, setCapDialogBusy] = useState(false);

  useEffect(() => {
    if (!capDialog) return;
    const pluginId = CAPABILITY_PLUGIN_BY_KIND[capDialog.kind];
    if (!pluginId || !isPluginEffective(pluginId)) setCapDialog(null);
  }, [capDialog, isPluginEffective]);

  const openCapCreate = useCallback((kind: CapabilityKind) => {
    const pluginId = CAPABILITY_PLUGIN_BY_KIND[kind];
    if (!pluginId || !isPluginEffective(pluginId)) return;
    setCapDialogError("");
    setCapDialog({ mode: "create", kind, initial: null });
  }, [isPluginEffective]);

  const openCapEdit = useCallback((kind: CapabilityKind, item: CapabilityItem) => {
    const pluginId = CAPABILITY_PLUGIN_BY_KIND[kind];
    if (!pluginId || !isPluginEffective(pluginId)) return;
    setCapDialogError("");
    // The list summary deliberately omits skill/command bodies. Fetch the
    // current record before opening an editor so saving never blanks a body.
    void listResources(kind).then(result => {
      if (!isPluginEffective(pluginId)) return;
      const raw = result.items.find(row => row.id === item.id);
      if (!raw) throw new Error("Resource no longer exists");
      setCapDialog({ mode: "edit", kind, initial: { ...item, extra: { ...item.extra, ...raw } } });
    }).catch(error => setCapSlots(prev => ({ ...prev, [kind]: { ...prev[kind], error: String(error) } })));
  }, [isPluginEffective]);

  const handleCapDelete = useCallback(
    async (kind: CapabilityKind, item: CapabilityItem) => {
      const pluginId = CAPABILITY_PLUGIN_BY_KIND[kind];
      if (!pluginId || !isPluginEffective(pluginId)) return;
      setCapBusyId(item.id);
      const res = await deleteCapabilityItem(kind, item.id);
      setCapBusyId(null);
      if (!res.ok) {
        setCapSlots((prev) => ({ ...prev, [kind]: { ...prev[kind], error: res.error } }));
        return;
      }
      await loadCapSlot(kind);
    },
    [isPluginEffective, loadCapSlot],
  );

  const handleCapSubmit = useCallback(
    async (payload: { id: string; fields: Record<string, unknown> }) => {
      if (!capDialog) return;
      const pluginId = CAPABILITY_PLUGIN_BY_KIND[capDialog.kind];
      if (!pluginId || !isPluginEffective(pluginId)) return;
      setCapDialogBusy(true);
      setCapDialogError("");
      const res =
        capDialog.mode === "create"
          ? await createCapabilityItem(capDialog.kind, { id: payload.id, ...payload.fields, createOnly: true })
          : await updateCapabilityFields(capDialog.kind, capDialog.initial?.id ?? payload.id, payload.fields);
      setCapDialogBusy(false);
      if (!res.ok) {
        setCapDialogError(res.error);
        return;
      }
      setCapDialog(null);
      await loadCapSlot(capDialog.kind);
    },
    [capDialog, isPluginEffective, loadCapSlot],
  );

  const capSections: CapabilitySectionProps[] = CAPABILITY_KINDS.filter((kind) =>
    capabilityKinds.includes(kind),
  ).map((kind) => ({
    kind,
    label: tr(CAPABILITY_LABELS[kind]),
    items: capSlots[kind].items,
    loading: capSlots[kind].loading,
    error: capSlots[kind].error || undefined,
    userScopeAvailable: capSlots[kind].userScopeAvailable,
    userScopeReason: capSlots[kind].userScopeReason || undefined,
    busyId: capBusyId,
    onToggle: (k, item, next) => void handleToggleCapabilityItem(k, item, next),
    onCreate: openCapCreate,
    onEdit: openCapEdit,
    onDelete: (k, item) => void handleCapDelete(k, item),
    ...(renderers[kind] ? { render: renderers[kind] } : {}),
  }));

  return { capSections, loadCapSlot, capDialog, setCapDialog, capDialogError, capDialogBusy, handleCapSubmit };
}
