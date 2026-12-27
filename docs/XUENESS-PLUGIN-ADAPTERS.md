# 本机插件适配与安装状态（0.2.5）

当前目录包含 38 个插件声明（35 个随应用内置的 bundled plugins + 3 个可从扩展市场按需下载的官方可选插件描述）与 12 项内置技能（4 项文档技能 `docx`/`pdf`/`pptx`/`xlsx`、可视化技能 `visualize`、6 项 Seagull 研究技能，以及 `ask-user-question`）。

- **上下文透镜**（`context_lens`）：原生适配 dsh-context 0.77.0，默认启用，依赖 `sessions`/`providers`。侧栏“上下文透镜”或会话 `/context` 打开面板，设置 → 插件可关闭。它复用上游估算与文件活动算法，接入 Xueness 会话、真实供应商用量及请求生命周期；不需要另装 DeepSeek Harness/Cordis。具体能力、历史记录限制及来源见 [权限与插件说明](xueness-permission-modes.md) 和 [上游对照](../ts/plugins/context_lens/UPSTREAM.md)。

## 初始适配插件

- **原生操作工具**（`native_ops`）：适配本机 `dsh-ops` 0.4.0 的 Rust 文件与文档工具。默认启用；模型先看到批量读取与发现入口，按会话选择高级工具。支持工作区内读取、搜索、修订校验写入、复制/移动/删除，以及有界 CSV/TSV、DOCX、PDF 文本读取。原生工具不执行模型提供的脚本；Shell 继续使用 Xueness 已有工具。它不加载 DSH profile 或 Cordis 宿主，也不包含其独立 Bash 载荷、PTC JavaScript 执行器和 DSH 专用界面。
- **批量调用**（`batch_calls`）：适配 `dsh-batch-tool-calls` 1.1.2。默认启用，在模型请求中加入独立侦查调用同批执行的约定，并在成功压缩后的请求中恢复提醒。依赖调用和同文件读写按序执行，现有审批与并发上限保持原有含义。

两者均在“设置 → 插件”中显示并支持关闭。原包版本、来源、许可证与适配范围保存在对应插件目录。

## 官方可选插件（按需下载）

2026-11-17 起，官方可选插件的源码、界面与下载包迁移至独立仓库 [xueness-marketplace](https://github.com/xuediner-source/xueness-marketplace)，主仓库仅保留描述文件与固定摘要（`ts/packages/kernel/src/optional-packages.json`），安装包不预置。2026-11-22 起，原订阅中心（`subscriptions`）与 WorkBuddy 号池（`workbuddy`）已删除，由 **Magpie 模型网关**（`magpie`）取代。

当前官方可选插件为：

- **Magpie 模型网关**（`magpie`）：打包原版 [yetone/magpie](https://github.com/yetone/magpie)（MIT）命令行程序与 Xueness 适配层，提供供应商与密钥、订阅登录账号、路由组、模型接入与用量面板。
- **返回模型监测**（`model_monitor`）：被动对比请求型号与上游响应报告的型号，不额外发送探测请求。
- **酒馆**（`tavern`）：支持 SillyTavern 兼容的角色卡、世界书、预设与人设。
- **ComfyUI 画室**（`comfyui`）：文本模型写提示词和工作流，本机的 ComfyUI 画图和做视频，并按显卡推荐生成模型。ComfyUI（GPL-3.0）是独立程序，插件只经本机接口使用它，不含其代码。见 [ComfyUI 画室](xueness-comfyui-studio.md)。
- **测地线**（`geodesic`）：说一句话，它就在眼前的窗口里点、按、输入，或者在画面上教你。以 freefall（MIT）为基础移植，由 Xueness 自己维护。见 [测地线](xueness-geodesic.md)。
- **系综**（`ensemble`）：自己的一组机器人，各有说明、记忆、技能、定时任务和权限，在普通对话里工作。以 OpenBot（MIT）公开的部分为基础移植，由 Xueness 自己维护。见 [系综](xueness-ensemble.md)。

未下载的可选插件只出现在扩展市场中，不出现在功能插件目录、设置导航或模型列表中；在扩展市场下载校验通过并到“设置 → 插件”启用后才生效。详细下载、签名更新与移除流程见 [插件按需下载与文件夹技能](optional-plugins-and-folder-skills.md)。

## 内置技能

六项 Seagull 研究技能与 `ask-user-question` 归属现有 `skills` 插件并随应用内置，默认关闭、可逐项启用；原有文档（`docx`/`pdf`/`pptx`/`xlsx`）与可视化（`visualize`）技能继续保留。Seagull 技能的名称、使用入口与依赖见 [Seagull 技能说明](SEAGULL-SKILLS.md)。
