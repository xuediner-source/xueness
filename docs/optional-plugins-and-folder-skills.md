# 插件按需下载与文件夹技能

## 使用方式

技能、钩子、MCP 连接器与协作代理是内置功能，不再作为重复安装条目出现在扩展市场。

Magpie 模型网关、Google Colab 模型部署、返回模型监测、酒馆、ComfyUI 画室、测地线和系综不随 Xueness 安装，也不在安装包或源码仓库里预置。打开扩展市场，选择插件并点击“下载并安装”，Xueness 才从官方插件仓库 [xuediner-source/xueness-marketplace](https://github.com/xuediner-source/xueness-marketplace) 下载它；下载完成后，到插件管理中启用。下载失败或完整性校验失败时，插件不会变为可用。

未下载的插件只出现在扩展市场里：插件管理的功能插件目录、设置导航和模型列表都不显示它们，下载并启用后才出现。

Magpie 模型网关只使用用户自己添加的 API 密钥和自己登录的账号；下载包只有 magpie 原版程序与适配层，不含任何账号或令牌。返回模型监测读取正在使用的模型响应，不主动发送额外探测请求；上游没有报告型号时，显示未报告。

订阅中心与 WorkBuddy 号池已于 2026-11-22 删除，由 Magpie 模型网关取代。它们以前保存在状态目录里的账号文件（`subscriptions/`、`workbuddy/`）不会被删除，也不会被自动导入；需要时在 magpie 面板中重新添加。

## Magpie 模型网关

插件包里是 [yetone/magpie](https://github.com/yetone/magpie)（MIT，Copyright (c) 2026 yetone）从 [magpie-releases](https://github.com/yetone/magpie-releases) 发布的原版命令行程序 `magpie-cli-<系统>-<架构>`，一字节不改，按平台各一个包（Windows、Linux、macOS 的 x64 与 ARM64，每个约 50 MB）。程序版本与各平台的 SHA-256 记在插件仓库的 `plugins/magpie/backend/upstream.json`，打包时逐个核对，包内另附 `upstream.json` 与 magpie 的许可证文本。内核按 `<插件>@<系统>-<架构>` 固定每个平台的包，扩展市场只下载本机平台的那一个；没有对应平台包时，市场不提供安装。

启用插件后不会立即启动 magpie。第一次打开面板中需要它的页面、或在会话中选用它的模型时，适配层才运行 `magpie serve --web=127.0.0.1:<网页端口>`：数据放在状态目录的 `magpie/` 下（通过 `XDG_CONFIG_HOME`、`XDG_CACHE_HOME` 指定，不碰用户自己的 `~/.config/magpie`），网关端口与网页密钥由插件固定（默认 43425 与 43430，可用 `XUENESS_MAGPIE_PORT`、`XUENESS_MAGPIE_WEB_PORT` 修改），关闭遥测（`DO_NOT_TRACK=1`、`MAGPIE_NO_STATS=1`）与自动更新。禁用或卸载插件时，适配层通过 magpie 的退出接口让它正常退出，超时再结束进程。

magpie 默认会读取用户自己已登录的命令行工具（如 `~/.claude`、`~/.codex`）并把它们作为账号；面板的「发现本机登录」开关可以关闭它（设置 `MAGPIE_NO_ACCOUNTS=1` 并重启 magpie），关闭后订阅账号登录也一并停用，API 密钥不受影响。

面板分为概览、供应商与密钥、登录账号、路由组、模型和用量；需要 magpie 自身才有的功能时，可从面板打开 magpie 的完整控制台。magpie 的模型与路由组以 `magpie.<模型 ID>` 进入会话模型选择（标准运行档），请求经 magpie 的 OpenAI 兼容网关（`http://127.0.0.1:<网关端口>/v1`）转发，由 magpie 负责账号轮换、额度与失败切换。

### 更新与共存（插件 1.3.0 起）

- **跟随官方更新**：插件包里的 magpie 只是起点。面板的「程序」卡可以检查并更新到官方稳定版：更新由 magpie 自己的更新程序完成（它校验发布签名），在状态目录 `magpie/bin/<版本>/` 的副本上进行，不改动插件包。新版本启动不了时自动退回上一个能用的版本。自动更新默认每天最多检查一次，可以关闭。
- **本机已经装了 magpie**：两份 magpie 同时运行会各自读取同一批登录并刷新令牌，容易互相挤掉。所以面板会先找正在运行的本机 magpie；如果你从没用过 Xueness 自带的那份，就直接使用本机的，不再另起一个。来源可以在「程序」卡里切换。使用本机 magpie 时，Xueness 只读取它的模型和额度，不启动、不关闭、不更新它，也不改它的供应商、账号与路由组。
- **不会重复启动**：同一状态目录下的多个 Xueness 进程共用一个 magpie（启动锁）。

### 在其它功能里使用 Magpie 与 Colab 的模型

插件提供的模型和自己保存的配置一样，可以用在对话、子代理、蜂群、工作流与自动化步骤、工具调用判定和酒馆。模型选择框按「已保存的配置 → Magpie 路由组 → 各插件的模型」排列，可以搜索；magpie 没运行时可以在框里直接启动。蜂群的 `swarm_models` 会列出这些模型并支持 `query` 查找。

工作流与自动化在独立的后台进程里运行，不加载插件：启动前由宿主先唤醒网关，再把所需模型的本机回环地址借给该进程（环境变量 `XUENESS_LENT_MODELS`，只含地址与模型信息，不含密钥）。网关起不来时，运行会以原因结束，而不是「找不到模型配置」。命令行直接启动的工作流仍只能使用已保存的配置。

## Google Colab 模型部署

2.0 起插件直接连接 Google Colab 服务，不需要 Colab 命令行工具（官方命令行工具不能在 Windows 上运行），Windows、macOS、Linux 通用；SSH 隧道仍需要本机 OpenSSH（`ssh`、`ssh-keygen`）。登录有两种方式：读取 gcloud 的应用默认凭据（用户自己运行 `gcloud auth application-default login` 并带上 Colab 权限范围，面板显示完整命令），或使用自己注册的 Xueness OAuth 桌面客户端（本机回环地址加 PKCE），令牌自动刷新、可退出登录；不借用 gcloud 或其它软件的客户端 ID。登录后可以创建、查看和停止 Colab GPU/TPU 运行时并查看计算单元用量，或一键部署 Ollama、vLLM、llama-server、Strata 的 OpenAI 兼容服务。一键部署的推荐按 Colab GPU 档位（T4、T4 高内存、L4、A100、H100）排序，算法与模型适配评估的质量分相同（能力 × 量化保留率，再按放置位置和上下文折算），每张卡片标明是否实测；2.1.0 起新增 Strata 引擎（Qwen4-35B-A3B，部分专家可放内存），它在 Colab 上尚未实测。服务在远端只监听回环地址；插件用自己生成的 Ed25519 密钥，经内置的 WebSocket 桥接建立本机 `127.0.0.1` 端口转发，部署好的模型以 `colab.<部署 ID>` 进入会话模型选择（标准运行档；部署上下文不少于 16K 时也可选轻量模式）。停止运行时会一并移除其上的部署；Colab 自行回收的运行时，其部署在确认消失约一分钟后自动移除。

插件还向 Agent 提供 8 个工具：`colab_status`、`colab_runtime_start`、`colab_runtime_stop`、`colab_run`（在运行时执行 Python 或 Shell）、`colab_upload`、`colab_download`、`colab_deploy`、`colab_undeploy`。它们的权限档位（Gate）与是否修改工作区文件由核心里的 manifest 固定，下载的插件包无法放宽；上传下载只能访问工作区内的文件，启用插件不代表授权，每次调用仍按所选权限模式审批。这些工具通过内核的通用「可选插件工具桥」（`optionalAgentTools`）注册：只有插件已启用且已下载安装时才出现，每次调用前再次检查，旧版插件包没有这个入口时不提供工具。

使用的是 Colab 内部接口，不是公开支持的 API，Google 可能随时更改或限制，请自行承担使用风险。插件状态放在状态目录下；停用或移除插件时，进行中的登录与部署任务会取消，全部 SSH 隧道随之关闭。运行时的费用与配额由用户自己的 Colab 账号承担。

移除可选插件会先停用其服务，再删除插件代码和界面资源。账号、会话与配置留在用户数据目录中。旧版只有安装清单、没有实际插件文件的记录，需要重新下载后才能启用。

## 初始技能与使用开关

技能页直接显示七项初始技能：`seagull-game-security`、`seagull-lab`、`seagull-license-security`、`seagull-memory`、`seagull-pentest`、`seagull-reverse` 和 `ask-user-question`。它们随桌面端安装，无需在市场下载，内容标注“内置技能”。

这七项初始技能默认关闭，由用户逐项启用。每个目录型技能均提供独立开关；选择保存在用户状态目录，重启后保留。关闭后，该技能不出现在模型的标准或轻量技能目录中，也不能通过 `Skill` / `skill_read` 或输入框技能引用读取。已加载到过往会话中的正文属于会话历史，不会因开关而改写旧消息。

`ask-user-question` 使用标准模式的 `AskUserQuestion` 或轻量模式的 `ask_user`，按实际工具 schema 发起结构化提问；原始技能与辅助示例也一并保留。内置文件不随开关修改，也不提供删除按钮。原有文档、表格及可视化技能继续保留，并可各自启用或停用。

## 从文件夹添加技能

进入“技能”，点击“从文件夹添加”，在系统选择器中选择以下任一种目录：

```text
my-skill/
  SKILL.md
  scripts/
  references/
  assets/
```

也可以选择包含多个技能目录的父文件夹。每个技能需要在自己的 `SKILL.md` 中提供有效的 `name` 和 `description` 前置信息：

```markdown
---
name: project-review
description: Review a project using its architecture notes and local checks.
---
Read references/review.md, then follow the project-specific checks.
```

界面会显示读取进度、取消入口和校验结果。脚本、参考文档及二进制附件按原始字节复制到用户技能目录；添加动作不执行脚本。原文件夹不被修改。已有同名技能时整批拒绝，避免部分覆盖。

已添加的文件夹技能直接参与技能发现与模型的 `skill_read`。界面中的删除按钮只移除添加的副本。手动建立的技能目录继续可读；“新建”仍可创建原有格式的技能。

单次导入最多 1,024 个文件、32 MiB；单文件最多 16 MiB，`SKILL.md` 最多 256 KiB。文件内容分块上传，路径穿越、系统保留名称、重名路径及目录链接均被拒绝。

## 分发与实现

2026-11-17 起，这些插件的源码、界面和下载包都在独立仓库 [xueness-marketplace](https://github.com/xuediner-source/xueness-marketplace) 中维护：`plugins/<id>/backend` 是后端，`plugins/<id>/frontend` 是界面，`packages/` 是按内容摘要命名的下载包。本仓库只保留每个插件的描述（`ts/plugins/<id>/manifest.json`、`package.json` 与 `ts/catalog/<id>.json`：名称、路由、功能与能力声明），用于在扩展市场显示下载入口；插件门禁拒绝这些目录里再出现 `src/`、`assets/` 或界面代码。

`ts/packages/kernel/src/optional-packages.json` 固定本次核心构建允许的插件（`OPTIONAL_IDS`）、下载地址、包摘要与每个文件的摘要，下载地址只能是官方插件仓库（`https://raw.githubusercontent.com/xuediner-source/xueness-marketplace/main/packages/`）。带本机程序的插件按平台各固定一个包，键为 `<插件>@<系统>-<架构>`，内核只认本机平台的那一个。下载器只在用户选择安装时联网获取（压缩包不超过 96 MiB，解压后不超过 192 MiB），验证整个压缩包和所有文件后，再原子发布到用户状态目录；桌面安装包和命令行压缩包不再携带任何插件包，也不读取本机副本。

插件界面是包内的 `frontend/optional-<id>.js` 与 `.css`。工作台在需要时以脚本方式加载它（`webapp/src/plugins/extensions/optionalFrontend.ts`），并把自己的 React 和宿主接口（`@xueness/host` 第 1 版：`t`、`tf`、`useLocale`、`get`、`post`、`del`、`EmptyState`）借给插件，插件包不自带 React。服务端从已校验的安装目录提供这些文件。

插件更新不必等应用更新（0.2.4 起）：插件仓库发布签名的插件索引 `plugin-index-2.json`，列出每个官方插件的所有已发布版本、各自的包摘要和最低宿主版本（`minHost`），用 Ed25519 发布密钥签名；内核 `ts/packages/kernel/src/optional-index.ts` 固定可信的公钥。宿主跳过索引里自己不认识的插件（比它新的插件），其余条目照常核对。0.2.4 和 0.2.5 读的是旧文件 `plugin-index.json`，它们遇到不认识的插件会拒收整份索引，所以旧文件只列这两个版本认识的模型监测、酒馆和 Magpie，之后新增的插件（如 Colab）只进新文件。扩展市场列出插件时取索引（最多每 30 分钟一次，“刷新”立即取），只保存验证通过且序号不倒退的索引。宿主信任的包 = 本次构建固定的包 + 已验证索引列出的包；市场提供其中本宿主能运行的最新版本，更新时插件保持原来的启用状态，旧版本的包随之删除。已安装的包只要仍被某个可信条目列出就继续可用，所以应用更新不会让已装插件失效；离线等原因暂时无法核对时，市场显示“重新下载”。签名私钥只在发布机器上（默认 `~/.xueness-release/marketplace-ed25519.pem`，不进任何仓库），需要另外备份；更换密钥要先发布一个同时信任新旧公钥的应用版本。

发布插件：在 xueness-marketplace 仓库运行 `npm run release`（需要本仓库检出在旁边的 `../xueness`），它构建界面、打包、写出 `pins.json` 与两份签名索引（`plugin-index-2.json` 和给旧宿主的 `plugin-index.json`），并把新的固定摘要写入本仓库的 `optional-packages.json`；推送插件仓库后，0.2.4 及以后的桌面端即可在扩展市场更新插件，核心的固定摘要随下一个应用版本更新即可。需要新宿主接口的插件版本在 `plugins/<id>/release.json` 写 `minHost`，旧宿主不会收到它。magpie 的原版程序不放在插件仓库的源码里：打包时从 `--bin-dir`（默认 `../vendor-src/magpie-release-v<版本>`）读取并按 `upstream.json` 核对摘要，打包脚本自己不联网下载。

只有这些内置许可的官方插件可以加载代码。普通市场清单和用户导入的数据清单继续禁止 `entrypoint`、`command` 等可执行字段（钩子组件里的 `command` 是例外：它只登记为关闭的钩子，由用户检查后打开）；远程目录不能扩展代码加载许可。

服务端只加载已安装且通过校验的包，不回退读取开发目录。安装后可以按需启用，无需重启桌面端；更新后服务端从下一个请求起使用新包，界面重新加载后使用新界面；禁用与卸载会关闭对应的代理或网关。

文件夹导入 API 属于 `skills` 插件，下载与包管理属于 `extensions` 插件；共享内核仅提供固定摘要的模块加载与资源读取，工作台容器仅负责挂载界面。

## 验证

回归覆盖下载后热加载、默认停用、旧清单不可激活、校验失败拒绝安装、移除后 API 拒绝访问、保留账号目录，以及技能文件夹的复制、取消、冲突和路径检查。真实桌面端验证使用独立测试数据目录，不读取用户的账号或会话。

历史长任务压测另见私有验证库的 [WorkBuddy Benchmark](https://github.com/xuediner-source/xueness-private-tests/tree/main/archive/project/验收资料/20261026-workbuddy-benchmark)。该报告使用此前版本执行，其任务成功率不能用来代替本次插件分发与文件夹导入验收。

## 从本机导入扩展包

「设置 → 扩展与维护 → 扩展包导入」可以导入本机的声明式扩展包：选择包含清单的文件夹，或只选清单文件，预览后确认导入。包类型自动识别，每种类型只在所属插件启用时可用：

- Xueness 声明式扩展包（`xueness-plugin.json`）。导入后默认关闭，到插件管理中启用。
- 技能文件夹（含 `SKILL.md` 的文件夹，连同其中的脚本和参考文件）。导入后技能立即可用，与在技能页面「从文件夹添加」相同；超过 100 个文件或 600 KB 的文件夹请在技能页面添加。
- Cursor 规则包（项目里的 `.cursorrules`，以及 `.cursor/rules` 下的 `.mdc`/`.md`）。启用后每条规则是一个斜杠命令。
- MCP 服务器定义（`.mcp.json` 或 `mcp.json`）。导入的服务器默认关闭，不会启动或连接；请在 MCP 服务器页面检查命令后逐个启用。请求头中的凭据不会导入。
- DeepSeek Harness 插件（需要先启用 DeepSeek Harness 插件）：公开发布的 DSH 插件是代码，导入页会识别并说明不能导入的原因，其中的技能文件夹可以按「技能文件夹」导入。声明式清单 `deepseek-harness.json`（或带 `xuenessHarness` 块的 `package.json`）已停止导入，以前导入的包仍可启用和移除；新内容请写成 Xueness 扩展包。

导入只读取清单和包内文件，不运行包内代码。

命令行使用同一流程：

```sh
xueness plugin imports
xueness plugin import ./my-package --dry-run
xueness plugin import ./my-package
xueness plugin unimport dsh my-package
```

导入后的扩展包默认不生效。在扩展包导入页点「启用」，或运行 `xueness plugin activate dsh my-package`，它的技能会出现在技能列表中（名称为 `包ID:技能ID`），提示模板成为斜杠命令（`/包ID.模板ID`）。「停用」或 `xueness plugin deactivate dsh my-package` 撤回这些内容；移除扩展包时也会一并清理。技能插件或命令插件关闭时，对应内容不会启用，结果中会说明原因。DSH 扩展包里的工具、钩子和校验命令不会被启用或执行。

Xueness 声明式扩展包可以在技能和命令组件里携带正文（`components.skills[].body`、`components.commands[].body`，各不超过 128 KB），带正文的组件同样可以启用。

Xueness 声明式扩展包还可以携带钩子定义（`components.hooks[]`：`event`、`command`，可选 `matcher`、`timeout`；`event` 为 SessionStart、UserPromptSubmit、PreToolUse、PermissionRequest、PostToolUse、PostToolUseFailure、Stop 之一，`command` 不超过 2000 个字符）。导入预览会显示每个钩子要运行的命令。启用扩展包时，钩子登记到钩子页面，但保持关闭，需要在钩子页面逐个检查后打开；扩展包导入页会显示还有几个钩子等待检查。替换扩展包时，只有事件、命令和匹配条件都没变的钩子保持原来的开关，其余回到关闭。

扩展包导入页选择的文件夹里如果有多个含 `SKILL.md` 的目录，页面会提示「导入这 N 个技能」，一次导入全部。

## ComfyUI 画室

在扩展市场下载安装，到插件管理中启用，然后从侧栏的「画室」或开始页的画室卡片打开。它用本机的 ComfyUI 画图和做视频：文本模型写提示词、选工作流、连节点，你看过计划再开始画。没有装 ComfyUI、装了没启动、已经在运行三种情况都能用，没装时有引导。模型页会看显卡和内存，为每种任务推荐生成模型，下载前显示来源、大小、许可证和磁盘空间。

ComfyUI 是 GPL-3.0 的独立程序，插件包里没有它的代码，只监听本机。插件向 Agent 提供 7 个工具（`comfyui_*`），经同一个「可选插件工具桥」注册，权限档位由核心里的 manifest 固定。完整说明见 [ComfyUI 画室](xueness-comfyui-studio.md)。

## 酒馆

酒馆是插件中心的可下载插件：在扩展市场下载安装，到插件管理中启用，然后从会话顶栏的「更多 → 酒馆」打开酒馆面板（「设置 → 扩展与维护 → 酒馆」里也有一个入口）。面板分四页：

- 角色：导入 SillyTavern 兼容的 JSON 角色卡（V1、V2、V3）和 PNG 角色卡。PNG 里的设定在浏览器中取出，只上传设定和一张不超过 64 KB 的小头像；单张卡片的设定不超过 768 KB。选中角色后可以翻看全部开场白、完整设定和存档，选择人设、预设和世界书后开始对话，也可以先「预览提示词」，看一轮请求会带上哪些段落、哪些世界书条目被激活以及原因。
- 世界书：导入 SillyTavern 的 world info JSON；角色卡内嵌的世界信息随角色使用。支持关键词（含 `/正则/`）、次要关键词逻辑（AND ANY、AND ALL、NOT ANY、NOT ALL）、角色前/后位置、顺序、概率、区分大小写、整词匹配和防递归。可以把一本世界书设为「全局」（所有角色扮演对话都用），也可以逐条开关条目、设为常驻。
- 预设：决定每轮请求怎样组织。可以编辑主提示、各段落（主提示、人设、描述、性格、场景、世界书、示例对话）的顺序和开关、作者注释及其深度、后置指令、世界书扫描深度和字符预算、递归层数，以及是否把开场白作为角色的第一条消息、是否提供工作区工具。可以导入 SillyTavern 的对话补全预设（prompts 与 prompt_order）；温度等采样参数由模型连接决定，导入时会列出被忽略的项。内置预设只读，复制后编辑。
- 人设：你在故事里的名字和描述（`{{user}}`），可以设一个默认人设。

开始对话后，这个对话以角色扮演模式运行：每轮请求都按预设重新组织角色、人设和世界书，世界书按最近几条消息的关键词重新激活，作者注释和后置指令放在对应位置，工作区上下文、记忆、编码工作指引和工具都不发送。标准模式和本机轻量模式都适用；轻量模式下仍保持一个 JSON 回复的协议。对话本身是普通会话，存档列表里可以随时打开继续；删除存档不会删除对话。

角色卡只作为数据读取，卡片里的内容不会被执行或联网获取。资料保存在状态目录的 `tavern/` 下，角色、世界书、预设和人设各不超过 200 个，存档不超过 1000 个。

手机远程打开时，手机页的酒馆空间（故事、大厅、导入导出）与故事舞台也来自已下载的酒馆插件（2.6.0 起），核心里不再携带它们；酒馆版本过旧时，手机页会提示先在扩展市场更新酒馆。

限制：开场白发送给模型，但不显示在对话记录里（在酒馆面板里可以看到）；世界书位置只区分角色前和角色后，SillyTavern 的作者注释位置与按深度插入的条目按角色后处理。

`xueness plugin import <文件夹> --all-skills` 会导入文件夹下每个含 `SKILL.md` 的目录，适合从其他工具的插件仓库（例如 DeepSeek Harness 插件）中取出技能；仓库里的代码不会被读取或执行。加 `--dry-run` 先看会导入哪些。

一次性运行也会展开斜杠命令：`xueness run --prompt "/包ID.模板ID 参数" --root <目录>`。
