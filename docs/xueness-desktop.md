# Xueness 桌面端

2026-10-09 Windows / macOS 会话统一：标准/轻量使用同一套 ZCode 源码参考的会话显示和完整输入工具栏；完全访问在发送前确认，取消保留草稿；消息可编辑重发、复制、保存反馈和从当前回合分叉。空交付检查收进更多菜单，实际要求与失败仍显示。后端及插件体系保留 Xueness 实现。Intel Mac 与 Apple Silicon 共用这套源码，原生窗口控制、系统授权及更新安装方式仍遵守各系统约定。见 [会话对齐与验收边界](https://github.com/xuediner-source/xueness-private-tests/blob/main/archive/project/docs/zcode-conversation-parity.md)。

自定义数据位置在 Windows 与 macOS 使用同样的启动偏好格式：系统 appData 下的 `Xueness/desktop-data-directory.json`，内容为 `{"apiVersion":1,"dataDirectory":"绝对路径"}`。Windows 的父目录通常为 `%APPDATA%`，Mac 通常为 `~/Library/Application Support`。显式 `XUENESS_DESKTOP_DATA` 优先；缺失、错误或相对路径的偏好不改变默认数据位置。更新后的直接启动沿用该偏好，不自动迁移会话、模型配置或插件开关。

子代理的启用、并发派发、主代理继续工作及合理暂停条件见[子代理协作说明](xueness-subagent-coordination.md)。该能力属于 `subagents` 插件；安装包需要包含对应版本的后端与 Web 构建，源码变更不会自动改写已安装客户端。

桌面端使用独立实现的 Electron 外壳，复用 Xueness 工作台与插件运行时。后端是 TypeScript 桌面宿主（`ts/apps/server/src/desktop-host.ts`），安装包内置编译后的 JS、生产依赖及 Node，并包含预构建 Web 资产；Python 后端已在第 10 轮删除，不再有回退开关。用户不需要安装 Node.js 或开发依赖。详细范围见 [TS 迁移交接](https://github.com/xuediner-source/xueness-private-tests/blob/main/archive/project/ts/HANDOVER.md)。

## 平台与产物

- Windows 10/11 x64：NSIS 安装程序（可选安装目录、开始菜单/桌面快捷方式、系统卸载入口），以及完整便携 ZIP。便携版解压整个目录后运行 `Xueness.exe`。
- macOS Apple Silicon：arm64 DMG 与应用 ZIP。
- macOS Intel：x64 DMG 与应用 ZIP。两个 Mac 版本分别构建，不能混用内置后端架构。

打开 DMG 后将 Xueness 拖到 Applications。没有开发者证书时，Mac 安装包用本机签名封装（ad-hoc），内容完整可以核对，但系统仍会提示无法验证开发者。未签名的本地构建首次运行可能出现系统提示，Windows 也可能显示未验证发布者。正式发布的签名和公证要求见[运行维护与桌面发布](xueness-runtime-maintenance.md)。构建不关闭系统安全设置。

首次启动在模型设置中填写自己的模型连接，可选择本地轻量档位。Git、SSH、ffmpeg 等外部工具仍按所用插件安装。浏览器插件内置 Playwright 驱动，并复用 Electron 的 Node 运行时；无需另装 Node/Playwright。浏览器自动化使用已安装的 Chrome/Edge，Windows 自动检测常见安装路径；也可通过 `XUENESS_BROWSER_EXECUTABLE` 指定 Chromium 浏览器。“内置运行时”不表示打包了每种外部开发工具。

浏览器配置统一从「设置 → 浏览器」进入，开始界面不显示浏览器设置或启用按钮；新任务沿用设置中的默认开关，已有会话可在输入框工具栏调整本次任务的浏览器开关。浏览器设置显示实际环境检测结果；开关紧邻标题。桌面端可以选择并确认导入本机 Chrome 资料，复制到独立、跨启动保留的目录。导入要求浏览器与桌面插件启用，并先退出 Chrome；加密登录状态可能需要重新登录。使用与数据范围见[桌面浏览器资料](xueness-browser-profiles.md)。

## macOS 桌面计算机使用

在 macOS 14 或更新版本的 Xueness 安装包中，打开「设置 → 插件 → 已安装功能插件」，启用 **OS Computer Use**。默认关闭，依赖「桌面端」插件。它用于本机桌面聊天。网页版、CLI、SSH 会话和后台任务使用各自的工具。

在「系统设置 → 隐私与安全性」允许 Xueness 使用**辅助功能**，以便读取控件和输入。需要截图时，再允许**屏幕与系统音频录制**，并按系统提示重新打开 Xueness。两项授权可从 Xueness 的系统权限引导进入。应用在调用工具时检查系统权限。macOS 只告诉程序「还不允许」，分不出是没问过还是被拒绝，所以引导里显示「未允许」；允许之后要重新打开 Xueness 才生效。

- 让 Xueness 先列出窗口（`os_windows`），选择目标窗口，再执行操作。例如在计算器窗口输入一个算式并检查显示结果。
- `os_snapshot` 读取选定窗口的辅助功能角色、标签和控件位置，可配合纯文本模型。它读取部分静态文本，跳过密码字段和可编辑字段的值。应用提供的界面内容属于外部数据。
- `os_screenshot` 可以截取主屏或一个可见窗口。图像作为附件提供给支持图像输入的模型，随会话的工具媒体保存；涉及其他应用时可只截取目标窗口。窗口截图回传像素尺寸和原始窗口尺寸，便于换算 Retina 及缩放坐标。
- `os_input` 每次只向指定窗口派发一个动作，支持单击、连击、右击、中键、按住修饰键点击、拖动、上下左右滚动、移动指针、等待、组合键（含 F1–F12、按住和重复）及 Unicode 文本，也能直接操作控件（见下一条）。输入前重新确认窗口和焦点；窗口关闭或尺寸变化后重新列出窗口。指针位置被其他窗口遮挡时会拒绝执行。浏览器里读不到焦点在哪个输入框时不输入，免得把字打进密码框。派发后再观察窗口，确认实际结果。
- 按 ref 操作控件（2026-12-29）。辅助程序在两次请求之间一直开着，记得快照里的每个控件，所以同一个控件的 ref 不变，动作后也只回报变化。没有请求满 30 分钟，或者停止、取消之后，它会退出，旧的 ref 随之失效，要重新看一次窗口。
  - `set_value` 直接填值，也能设滑块，填完回读核对。输入框不接受直接填值时，改成全选再打字；仍然不对就如实说明。
  - `select` 在弹出菜单、组合框、列表里按名字选择，复选框用 `"true"` / `"false"`。
  - `select_text` 选中一段文字或放置光标。同样的文字出现多次时要给前后文，否则拒绝。
  - `perform_action` 执行控件自己声明的动作：按下、勾选、展开、收起、加入或移出选择、滚到可见、取得焦点。
  - `paste` 带 `md` 或 `html` 时经过剪贴板，贴完还原原来的内容；中途被停止也会还原，你在这期间自己复制了新内容则不覆盖。剪贴板读不出来、还原不了时不粘贴。不带格式的粘贴仍然是打字，不碰剪贴板。
  - 点击默认用真实鼠标，点在控件现在的位置；那个位置上是别的控件时拒绝。`strategy: "a11y"` 改为不动鼠标地按下。
- 浏览器和 Electron 程序平时不向别的程序公开页面内容。读这类窗口时会先请它打开辅助功能，第一次可能要等一两秒。
- 急停快捷键是 `⌃⌥Esc`，测地线是 `⌃⌥G`。

常规模式会为每次操作显示具体的审批请求，计划模式按现有权限策略拦截执行。完全访问遵循会话的免审批设置，系统权限和窗口校验继续生效。取消会话或关闭插件会停止正在运行的辅助进程。每次成功交互回传目标和带时间的证据编号。

截图采用 macOS 的窗口过滤与单帧捕获接口。[Apple ScreenCaptureKit 指南](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos)

## Windows 桌面计算机使用

Windows 10/11 上同一个 **OS Computer Use** 插件提供同样的工具（`os_windows`、`os_screenshot`、`os_snapshot`、`os_input`），另有只在 Windows 上可用的 `os_apps`。同样默认关闭、依赖「桌面端」插件，审批和取消规则与 macOS 一致。辅助进程由 Windows 自带的 PowerShell 5.1 运行，里面是插件自己的 C# 互操作层，所有 Windows 电脑都用这一个。电脑的管理策略不准运行 PowerShell 时，这个插件不可用。每个动作有 20 秒期限，一次只执行一个动作。超时、取消、闲置 5 分钟或关闭插件都会结束这个进程，下次调用重新启动。

2026-12-03 起，下面几项设计参照 ZCode 开源的 Computer Use 设计文档与模型行为指南（[zai-org/ZCode](https://github.com/zai-org/ZCode)，Apache-2.0；代码由 Xueness 自行实现）。ZCode 开源版不含它的 Computer Use 执行引擎（Windows helper 与原生插件）：那部分不开源，Xueness 不使用从安装包里提取出来的版本。

- 窗口列表来自可见的顶层窗口；控件快照使用 UI Automation，没有名字的纯布局容器（Pane、Group 等）不单独列出，子元素顶上来。
- `os_snapshot` 给每个控件一个 ref（如 `w7`）。同一个元素在之后的快照和动作结果里保持同一个 ref。快照列出：
  - 编辑框和下拉框的当前值；
  - 滑块的数值和范围；
  - 复选框是否勾选、列表项是否选中、下拉框或树节点是否展开；
  - 窗口内的点击坐标（`@x,y`）。

  密码框只显示标签和 `[password]`，从不显示值。`filter: "interactive"` 只列出控件和有名字的文字。窗口被模态对话框挡住时，快照末尾会写出对话框的标题和 `windowId`。
- `os_input` 用 ref 点击时，先走 UI Automation：按钮用 Invoke，复选框用 Toggle，列表项和单选框用 Select，下拉框和带子菜单的菜单项用 Expand。这条路不需要把窗口切到前台，窗口被别的窗口挡住也能用。
  - 元素不支持这些操作、带修饰键或非左键点击、`strategy: "event"`，或者窗口是 Chromium 类（Electron 应用），才改用真实鼠标：把窗口切到前台，先确认该位置上确实是这个元素（或它的一部分），再点击它当前的中心。位置上是别的元素时拒绝执行，不会点错。
  - 滚出可视区的列表项或树节点、以及列表项上的 Ctrl+点击，都改用 UI Automation 选中或加入选择，不按像素点击（WinForms 列表滚动后，元素矩形与实际绘制不一致）。
  - 一次 UI Automation 调用最多等 1.5 秒。调用打开了模态对话框、迟迟不返回时，结果标为「已接受、应用仍在处理」，不会重做。
- 动作种类：
  - 点击可带 `modifiers`（`ctrl`、`shift`、`alt`、`cmd`）和 `count`（1–3）；
  - `scroll` 支持 `deltaY` 和 `deltaX`；
  - `drag` 从 ref 或坐标拖到 `toRef` 或 `toX`/`toY`；
  - 按键可以写成一个组合键字符串（`ctrl+shift+s`、`Control_L+a`、`super+c`），可带 `repeat`；
  - `text` 可以带 ref，先把焦点交给这个输入框再输入；
  - `set_value` 替换输入框的文字，也能给滑块或数值框设一个数（也接受 `value` 作为参数名），写入后回读核对，不一致时提醒模型；
  - `select` 在下拉框或列表里按名字选择一项，列表不需要先滚动，ref 也可以直接指向列表项本身；复选框用 `"true"` / `"false"`。

  只给 ref 不给 `windowId` 时，使用本会话最近查看的窗口（包括动作刚打开的对话框）；`windowId` 写在 `action` 外面也可以。按键接受 `ArrowDown`、`Page Down`、`Return` 这类常见写法，并支持 F1–F12 和 `apps`（菜单键）。
- 截图坐标：`os_screenshot` 截取窗口后，模型可以直接把图上的像素坐标交给 `os_input`，同时写上 `coords: "image"`，换算由插件完成。截图之后窗口移动或改变大小，这些坐标就过时了，插件在发送前拒绝。
- 回执：每个动作的结果第一行之后是回执，`accepted` 表示已接受。拒绝或失败时说明「未发出」还是「可能已发出」，以及下一步该怎么做：重新观察、可以重试，或者换一种做法。可能已发出的动作，观察之前不能重做。
- 动作之后，结果直接附上窗口的变化（`returnState`，默认 `changes`）：哪些元素变了、新增了什么、哪些不见了，没有变化也会直说。`full` 返回整棵树，`none` 不返回。
  - 动作打开了模态对话框时，一并给出对话框的控件树，之后不带 `windowId` 的 ref 作用在对话框上。
  - 对话框关闭后，自动回到原窗口，给出它的变化。
  - 这样一次动作就能确认结果，不必再单独调用一次快照（每次调用都要审批）。
- `os_apps`：`list` 列出开始菜单里的应用名称，`open` 按名称（不区分大小写，必须完全一致）打开一个应用，并回报它新出现的窗口。
  - 应用通过资源管理器（`explorer.exe shell:AppsFolder\…`）启动，不是辅助进程的子进程。
  - 找不到这个名称时，会列出几个相近的名称。
  - 需要打开应用时，模型应使用这个工具，而不是 shell 命令。
- 文字按小段发送，避免较慢的应用丢字。发送完毕后等待一段与文字长度成正比的时间（最多 3 秒），再回读状态。
- 安全规则：焦点在密码框时拒绝 `text`、`set_value` 和字符按键，请用户自己输入。终端窗口（控制台、Windows Terminal 等）只接受点击和滚动，命令要通过 shell 工具执行。浏览器窗口不接受任何输入，网页请用浏览器工具操作。截图和读取不受这些限制。
- 截图可以截取主屏或单个窗口，过大的图像会按比例缩小后再回传。
- Windows 没有与 macOS 对应的辅助功能授权步骤。以管理员身份运行的窗口不接受普通权限进程的输入，Xueness 不会提升自身权限。

当前验证范围（2026-12-03）：
- **一次性测试窗口（Windows 11）**：真实执行过以下操作。窗口列表、截图和控件快照此前已验证。
  - 按 ref 点击（UI Automation 与真实鼠标两条路）、`set_value`（含中文与滑块）、文字输入、复选框、下拉框和列表选择、Ctrl 多选、按键重复、提交；
  - 模态确认框的识别和操作，以及截图坐标过时后的拒绝；
  - 密码框和终端窗口的拒绝；
  - `os_apps` 打开记事本。
- **模型验收（spark-x2.6，隔离桌面）**：每题 2 次，14/14 通过。新增的三类题对比改动前：
  - 确认对话框：调用 7 → 4 次，耗时约 116 → 59 秒；
  - 多选列表：0/2 → 2/2；
  - 滑块：1/2 → 2/2。
- 2026-12-04 进一步补齐 **Xueness Computer Use（`os_cua`）** 的全链路能力，参照开源 [zai-org/ZCode](https://github.com/zai-org/ZCode)（Apache-2.0）与 `A8Cl233395/zcode-computer-use-mcp-windows`（仅限非商用；随它引入的 `ax_native.node` 是从闭源程序里取出来的，项目所有者已在 2027-01-01 决定拿掉）：
  - 工具扩展为 `os_control`、`os_windows`、`os_apps`、`os_snapshot`、`os_screenshot`、`os_input`、`os_clipboard` 共 7 个工具。
  - 2027-01-01 起所有 Windows 电脑都只用插件自己的引擎（`native/windows-worker.ps1`、`windows-cua.cs` 和 `windows-tree.cs`），对话和测地线都一样。以前 x64 上用的原生读取器（`ax_native.node` 和它的 `windows-ax-*` 文件）已经拿掉：它来自闭源程序，只准非商用；在同一台电脑上，除了第一次启动，它也比自己的引擎慢。环境变量 `XUENESS_OS_CUA_BACKEND` 不再有作用。打包时 `native/build.mjs` 先把 C# 编译好放进 `native/built/`，文件名带源码的校验值，对不上就现场编译。
  - `os_windows` 支持 `appFilter` 与 `includeMinimized`；`os_apps` 新增 `action: "running"` 列出当前运行中的应用及进程/窗口状态；`os_clipboard` 支持纯文本读写并标注外部剪贴板不可信边界。
  - `os_screenshot` 支持 `windowId`、`displayId` 多显示器切换与 `region` 像素裁剪局部放大，自动缩放至模型预算内。
  - 使用期间屏幕四边亮起一圈光，顶部的胶囊写明正在查看还是控制，并可随时停止，见[控制电脑时](xueness-workspace-panels.md#控制电脑时)。
  - 密码框由 Windows 自己判断：用 UI Automation 的 `IsPassword` 与窗口样式 `ES_PASSWORD` 查询，输入文字、单个字符按键和粘贴之前都会问；问不到答案就不输入（`os_cua_secure_unknown`）。0.2.11 及之前的 x64 版本用的原生读取器从不报告密码框，「不往密码框输入」当时实际不起作用。
  - 给测地线读窗口用的是另一条路（2026-12-31）：`native/windows-sight.cs` 一次向 UI Automation 要齐画面里看得见的控件和它们的状态；会话里的 `os_snapshot` 不变。原因是当时的读法看不全网页：只往下读 12 层，列表行里的按钮都丢了。读到的控件由同一个进程核对名字、放光标和按下，密码框同样拒绝。它要的截图也由这里直接从屏幕取，长边缩到 1440 像素；窗口被挡住或画面是空白时，改用原来的办法。
  - `os_apps` 的程序名以 UTF-8 读回（2026-12-31）。以前按系统代码页读，名字是中文的程序一个也打不开。测地线打开程序时，已经开着的直接叫到前面。
  - 浏览器窗口仍然不点、不输入。唯一的例外是可选插件「测地线」：范围 `browserInput` 只在宿主建立适配器时给出，会话里的 `os_*` 工具拿不到。
  - 开始菜单、搜索或通知中心挡在前面时，先按一次 Esc 关掉它，再把要操作的窗口叫到前面。以前这时每一步都会报 `os_cua_window_not_focused`。
  - 麦克风只给工作台自己的页面，用于[实时语音](xueness-voice.md)；摄像头和嵌在里面的网页都拿不到（`desktop/src/security.cjs`）。
  - `os_control` 提供统一急停/恢复、权限/后端探测与显示器/光标位置读取（`stop` / `resume` / `access` / `displays` / `cursor`）；同时通过会话级控制器锁（`ControllerSessionGuard`）阻止另一并发会话抢占操控（`controller_busy`）。
  - `os_snapshot` 增强控件能力位（`actions[]`，如 `invoke`/`toggle`/`select`/`expand`/`set_value`/`paste`/`select_text`）、焦点标记（`focused: true`）、`TextPattern` 值读取、基于双基线的差异计算（`diff`），以及按需附带截图并下发 `frameId`（`includeScreenshot` + 稳定结算校验）。
  - `os_input` 新增：`mouse_move`、`mouse_down`、`mouse_up`（细粒度悬停与跨步按放）、`wait`（0.05–20 秒有序等待，不要求绑定窗口）、`paste`（Windows STA 剪贴板写入并恢复原剪贴板内容，支持 `text`/`md`/`html`，密码框拒绝）、`select_text`（通过 UIA `TextPattern` / `EM_SETSEL` 与前后缀消歧精确选区，找不到或多处重复返回 `not_selectable`）、`perform_action`（直接触发控件语义动作，不支持则返回 `action_unavailable`）、带物理按住时长的按键（`holdSeconds`）、基于 UIA `ScrollPattern` 优先与方向/页数的智能滚动（`direction`/`pages`）；无 UI 变化时自动标注 `effect_evidence: unchanged`，会话内工具卡片由 `OsCuaToolStep` 直观渲染。
- **macOS**：支持 `os_control`（含权限、显示器和光标位置）、`os_apps`（列出和打开程序）、`os_windows`（含最小化的窗口）、`os_snapshot`（控件外框、焦点、选中状态、密码框标记）、`os_screenshot`（含指定显示器和区域）和 `os_input`（含按 ref 填值、选择、选中文字、控件动作和带格式的粘贴）。`mouse_down`/`mouse_up` 不提供，返回 `os_cua_unsupported`：分成两步的按住，后一步没来时按键会一直按着，拖动用 `drag`。2026-12-30 在 GitHub 的 Mac 机器（macOS 15.8）上用真实窗口操作过：试验窗口里的各种控件、应用里嵌的网页，以及「文本编辑」里选中一个词、贴上粗体、存盘再读回文件。没有在别的应用和真人使用的 Mac 上逐个试过；Electron 程序、浏览器和多块屏幕没有测。
- **Windows 引擎加固**：`os_snapshot(includeScreenshot: true)` 使用与工具媒体一致的附件占位符确保图像进入模型请求；`os_control(stop/resume)` 统一经 `admit` 与证据台账校验后再变更状态；Windows 引擎通过 `GetUserObjectInformationW` 对比线程桌面与输入桌面识别非交互工作站，检测 `PrintWindow` 纯色空白帧（交互桌面回退 `CopyFromScreen`，非交互桌面标注 `blankFrame`），并对 WinForms 按钮 `InvokePattern.Invoke()` 的 `InvalidOperationException` 区分未发出（`action_unavailable`）并在非 `a11y` 策略下回退 `BM_CLICK`。

### 读窗口与连续操作（2027-01-01）

- **整个窗口一次读完**：看得见的控件连同名字、位置和状态，一次向 UI Automation 要齐。以前逐个控件去问，只往下读 12 层，所以 Electron 程序（VS Code、Slack 这类）几乎是空的；文件资源管理器里有控件没有类型，整次读取会失败。同一台电脑上，「设置」窗口从约 330 毫秒降到约 60 毫秒。
- **弹出的菜单和列表也读得到**：右键菜单、下拉列表在 Windows 里是另外的窗口，现在跟所属的窗口一起列出，标为 `[open menu or list over the window]`，可以直接按 ref 操作，截图里也有。
- `os_snapshot` 新增 `query`（按文字找控件，滚出画面的也找得到，标为 `[out of view]`）和 `ref`（只读一个控件，文字给全，最多 8000 字）。滚出画面的控件平时不再列出；能滚动的控件标出位置（`[scrolled=35%]`）。
- `os_input` 的 `wait` 可以等文字出现（`text`）或消失（`textGone`），最多 20 秒。
- **从画面认字**（2027-01-01）：有些程序不告诉 Windows 自己显示了什么，例如自己画界面的聊天软件、游戏、远程桌面。窗口够大、能读到的控件却不到 4 个时，`os_snapshot` 会自动用 Windows 自带的文字识别读出画面里的字，并给出可以点的位置；`query` 和 `wait` 也会用到。别的窗口可以写 `words: true` 主动要求。识别在本机完成，画面不会上传；能认哪些语言，取决于 Windows 装了哪些语言。字可能认错，没有字的图标认不出来。目前只有 Windows 有。代码在 `native/windows-words.ps1`、`windows-words.cs` 和 `src/words.ts`：先把每一小块的底色统一成白、字统一成黑；Windows 不认单独的一两个字（例如按钮上的「发送」），就把没认出来的地方连排三份再认一次。
- **旧程序的窗口截图**（2027-01-01）：不支持高分屏的旧程序由 Windows 放大显示，以前截到的是没放大的画面，只占左上一角，按图点击会偏。现在按屏幕上的大小截取。
- **`os_batch`**：同一个窗口里的多个步骤一次做完，最多 20 步，整批一次批准，每一步仍经过同样的检查（密码框、终端、浏览器窗口照样拒绝）。某一步失败、窗口失去前台或弹出对话框时停下，说明做到第几步，并附上窗口现在的样子。
- **单击列表项是选中，不是打开**：文件这类既能选中又能打开的项目，单击改用真的鼠标。以前会直接触发「打开」，等于双击。
- 叫窗口到前面时先用不影响别的程序的办法，不再按 Alt；仍然叫不到时，说明现在挡在前面的是哪个程序。没有标题的窗口如果正挡在最前面，`os_windows` 也会列出来。

## 数据与升级

Windows 可在 `%APPDATA%\Xueness\desktop-data-directory.json` 保存 `{"apiVersion":1,"dataDirectory":"绝对数据目录"}`。直接启动和更新后启动都会使用该位置，`XUENESS_DESKTOP_DATA` 显式环境变量优先，用于隔离测试或临时选择。该文件只保存目录数据，不引入代码；无配置时仍使用 Electron 默认数据目录。

会话工具栏独占一行，不遮挡交付检查或消息。运行结束记录显示静态结果；工具证据未通过验证与模型 JSON 工具协议错误分别提示，不表示仍在运行。轻量会话的本机资源面板默认收起，点击标题可展开/收起；展开后开始采样，收起、页面隐藏或禁用所属插件时停止采样并取消未完成请求。面板上的运行阶段来自会话数据，资源采样不会启动模型。

默认使用 Electron 的 Xueness 用户数据目录：Mac 在 `~/Library/Application Support/Xueness`，Windows 在 `%APPDATA%/Xueness`。会话与模型配置在其中的 `state/`，运行工作区在 `runs/`，默认项目在 `workspace/`。更新应用文件不会删除这些数据，Windows 卸载也保留应用数据。

可在启动前用 `XUENESS_DESKTOP_DATA` 指向独立数据目录。CLI 如需与桌面共享数据，使用 `bin/xueness --state /absolute/path/to/Xueness/state ...`。本项目原有 `.state` 不会被自动复制或更改，也不会打进安装包。

## 插件归属与进程生命周期

桌面集成属于第 27 个 `desktop` 插件，插件面板可看到原生目录选择、桌面状态及宿主相关能力。窗口、私有后端通道和插件恢复入口作为运行宿主基础设施保持可访问；禁用 desktop 后原生选择和桌面状态 API 停止工作，其它插件按各自开关运行。settings/sessions 的工作区授权和开关仍优先。

宿主平台与能力探测是实验功能 `desktop.host_capability`，默认关闭。开启后可以查询统一的平台名和能力位，并申请 30 秒一次性票据。票据作废规则参考上游 host capability，但不替代现有桌面令牌，也不放开 Host、Origin 或 CSRF。接口见 [宿主能力](host-capability.md)。

主进程创建随机 loopback 端口及独立宿主凭据。凭据通过进程环境传入后立即从后端环境移除，渲染进程没有 Node.js 或任意 Electron IPC 权限。目录选择通过私有父子进程通道交给窗口所属的系统对话框，只有系统返回的目录经后端校验后进入授权范围。

两端使用相同的 40px 工作台标题栏与导航、帮助、终端和侧栏操作；可选的「Codex 风格」配色方案在宽窗口（≥901px）下改用 44px 标题栏，preload 在宽窗口时读取 `--xn-native-titlebar-height` / `--xn-native-titlebar-color`，Windows 原生按钮区高度与颜色、Mac 交通灯垂直位置随之同步，切回默认配色或窄窗口时恢复 40px。Mac 左侧为原生交通灯保留至少 78px；Windows 右侧为原生窗口按钮保留至少 148px，系统报告更大的安全区域时继续扩展。Windows 按钮区背景与文字、Mac 窗口背景均跟随工作台主题，Mac 交通灯由系统绘制。隔离 preload 仅读取主题 CSS token 并发送固定颜色消息，不向页面暴露 Electron API；主进程校验窗口、主 frame、私有后端 origin 和颜色格式，窗口关闭后移除监听。窗口配色属于 `desktop.window_chrome` 的宿主恢复基础设施，关闭业务插件后仍与工作台保持一致。

快捷键操作保持一致，显示和录制使用同一平台判定：Mac 为 ⌘，Windows 为 Ctrl。界面语言同步到原生编辑/视图/窗口/退出菜单、项目目录选择和宿主错误，托盘/Dock 菜单同步中英文。系统权限页只列出当前平台实际支持的入口；Windows 不显示 Mac 的完全磁盘访问授权步骤。默认 Shell 按后端探测到的可用 Shell 顺序选择（Mac 和 Linux 先用你的登录 Shell），从 Dock 启动时会补上 Homebrew、nvm、pyenv 等常见位置，载入失败不假定存在 `/bin/sh`，已有手动选择仍保留。

应用单实例运行，重复打开聚焦现有窗口。Windows 的 desktop 插件生效时提供系统托盘：关闭窗口隐藏工作台，后端与任务继续运行；点击托盘或再次打开快捷方式恢复窗口，托盘菜单「退出 Xueness」才结束应用。也可用 `Xueness.exe --quit` 请求现有实例正常退出。desktop 关闭或系统托盘不可用时，Windows 关闭窗口正常退出。Mac 关闭最后一个窗口保留后台和 Dock 图标；点击 Dock 图标重新创建安全工作台窗口，明确退出则结束应用。明确退出应用会停止后端与所属子进程，Windows 通过 Job Object 保证宿主结束时清理继承任务。POSIX 工作流跟踪宿主所属 worker，并在父进程丢失后取消命令；同一状态目录中由 CLI 启动的 worker 不属于桌面清理范围。POSIX 终端保持真实 PTY，Windows 使用真实 ConPTY 和固定 PowerShell/CMD 配置；插件关闭后服务清理沿用现有生命周期门禁。

Windows 托盘右键菜单与 Mac Dock 的「任务与项目」复用同一会话菜单，显示「运行中」「已固定」「最近」会话，左侧标题、右侧工作区名称；各组最多显示三个条目，其余记录在「更多」中打开。每次展开从本机后端读取最多 100 条最新会话，不持久复制用户标题或项目路径。点击会话恢复窗口并打开该记录；「新建会话」复用工作台入口；「发送反馈」打开项目的 GitHub issue 选择页，由用户填写和提交。菜单跟随中英文及浅深色设置，支持方向键、Home/End 和 Escape，失去焦点后收起。工作台执行任务时只能打开当前会话，切换与新建沿用现有忙碌限制；sessions 关闭时不读取列表，desktop 关闭时清除托盘/Dock 入口、销毁菜单及其请求。菜单页为独立 Vite 构建入口，仅暴露固定命令 IPC；后端凭据只在 Electron 主进程使用。Windows 加载菜单失败时降级到原生「打开/退出」菜单；Mac 保留原生打开/退出入口。Mac 工作台窗口关闭时清除其自定义 Dock 菜单，窗口恢复并完成插件状态同步后重新建立。

系统通知属于 `desktop.notifications`，默认开启，可在「设置 → 通用 → 桌面通知」关闭。会话从运行状态转入等待审批、等待回答（ask_user）、失败（含供应商错误）或完成时，工作台经既有会话列表刷新感知变化并发布有界通知请求；隔离 preload 只在 desktop 插件生效时把请求转发给主进程，主进程再次校验窗口、来源与内容后弹出系统通知。通知跟随界面语言；点击通知恢复并聚焦主窗口，带会话的通知沿用托盘命令选中该会话（忙碌时仅聚焦）。正在查看的会话在窗口可见时不重复提醒。禁用 desktop 或关闭开关后，渲染层、preload 与主进程三处都不会再发起新通知；Windows 使用打包的 App User Model ID `app.xueness.desktop`。

工作区切换保持可点击，目录、文件与 Git 信息在后台刷新；下一次选择取消旧请求，旧响应不能覆盖当前目录。发送任务仍等待新目录的信息加载完成，超时提供重试入口。Git 只读命令不继承桌面宿主的控制管道，避免 Windows Git 启动器等待输入而阻塞工作区信息读取。

Windows 工作区输入目录仅读取 Git 分支元数据，不在切换时扫描完整工作树；分支读取失败不影响文件和模型选择。真正切换分支时仍检查未提交文件和运行任务。

工具批准之后，如果模型连接等后续请求失败，会话显示「已批准，等待执行」及「继续执行」。该状态只代表当前后端仍持有的精确单次批准，重启后不会从历史批准日志恢复权限；执行中的按钮会禁用，避免重复批准。Windows 命令工具注明本机平台、直接 argv 和 PowerShell 用法，隐藏附带控制台并解码 UTF-8、UTF-16 BOM 或本机 OEM 编码。交互式终端仍独立管理。

工作台根节点和原生表单控件统一继承系统字体，Windows 中文优先使用微软雅黑 UI；小高度窗口收紧开始页留白。市场与自动化使用同一页面层级，市场内置能力显示可搜索的本地化名称，外部目录保留自身名称和描述。

品牌图标保留原来的量子 X 造型，统一为黑底、白色实线与中性灰概率点。矢量源在 `webapp/public/xueness-icon.svg`，PNG/ICO 是由它生成后提交的资产；生成脚本和 Sharp 不在本仓库，也不属于应用运行时。Windows 托盘使用包含 16–256px 的 ICO。

跨平台文件锁是已有 lease/写锁基础设施的适配。终端、后台命令管道与机器资源检测的 Windows 实现分别归 terminal、workflows、diagnostics，未堆入 Agent 内核。

## 从源码构建

需要目标系统和 Node.js 24.11+；校验和脚本 `checksums.py` 只用 Python 3 标准库。随包 Node 运行时取自构建机，因此 Windows 安装包必须在 Windows 构建；Intel Mac 与 Apple Silicon 也使用各自架构运行时。

```sh
npm --prefix webapp ci
npm --prefix desktop ci
npm --prefix ts ci
node desktop/node_modules/electron/install.js
npm --prefix ts run check
npm --prefix webapp run build
# Mac：选择当前机器架构
npm --prefix desktop run dist:mac -- --arm64
# Intel Mac 使用 --x64
# Windows：
npm --prefix desktop run dist:win -- --x64
python desktop/scripts/checksums.py
```

打包后的应用检查、安装目录检查和浏览器回归不在本仓库，按[私有验证库](https://github.com/xuediner-source/xueness-private-tests)的说明运行。

不打包、直接从源码启动（`npm --prefix desktop start`）时，后端运行时按顺序选择：设置了 `XUENESS_FRONT_DOOR_NODE` 就使用它（不可用或低于 24.11 时直接报出原因，不会悄悄换掉）；否则使用 PATH 上 24.11+ 的 `node`；都没有时使用 Electron 自带的 Node（`ELECTRON_RUN_AS_NODE`），因此源码目录无需另装系统 Node。宿主启动后立即清除该变量，代理执行的命令不会继承它。后端在报告 `ready` 之前的错误输出（尾部 4KB）会显示在启动失败对话框里；`ready` 之后的请求与模型输出仍不进入桌面日志。

`dist:win` / `dist:mac` 会先构建 `ts/dist/`，把随包 Node、JS 和生产依赖一并复制到 `resources/backend-ts/`。构建产物在 `desktop/release/`，不提交到源码。后端分发包含 Node 许可证及适用依赖声明。安装包内置 IANA 时区数据，自动化计划不依赖 Windows 系统提供时区数据库；打包检查在关闭系统时区搜索路径后验证上海时区的定时计划。

`.github/workflows/desktop-build.yml` 提供手动触发的 Windows x64、Intel Mac x64 与 Apple Silicon arm64 构建、TS 检查、打包应用检查和校验和产物。源码上传和 CI 构建不自动创建 GitHub Release 或部署服务。

私有验证库中的会话浏览器回归使用生产资产与隔离后端验证会话、权限确认、编辑/反馈、长历史和停止队列，并分别检查 Windows 与 macOS 两种平台响应；桌面一致性检查覆盖原生按钮避让、⌘/Ctrl 快捷键、主题及更新帮助。浏览器中的平台响应验证与既有三平台原生构建验证分别记录；fixture 不代表真实模型性能。验收不读取用户状态。

打包应用检查会使用隔离数据打开完整工作台，并启动真实的浏览器 worker 验证驱动与内置 Node；构建机器需要预装 Chrome/Edge。不会发送模型请求。

## 参考来源

审查 [DeepSeek Harness 官方桌面源码](https://github.com/deepseek-ai/deepseek-harness/tree/639ed015397290b3745d163aafe02ffee4aa3f84/apps/desktop)，其中 [运行时宿主](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/apps/desktop/src/host-process.ts) 和 [原生目录选择](https://github.com/deepseek-ai/deepseek-harness/blob/639ed015397290b3745d163aafe02ffee4aa3f84/apps/desktop/src/directory-picker.ts) 提供了独立进程、窗口所属对话框和复用插件运行时的设计参照。

Xueness 没有复制上游桌面源码、品牌或图标，也没有加入上游账户、遥测、强制更新或云分发。宿主边界遵循 [Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security)，后端打包方式见 [PyInstaller 运行模式](https://pyinstaller.org/en/stable/operating-mode.html)。

## 客户端更新

左下角侧栏底部仅在已确认有新版本时显示更新图标和红点，点击打开更新设置。下载、待安装和安装过程中保留入口；已确认新版的下载失败或取消也保留入口，方便重试。尚未发现新版、正在首次检查、检查失败或已是最新版本时隐藏。隐藏入口不会停止后台状态轮询，仍可从「设置 → 应用更新」手动检查；入口和轮询仅在 updates 与 desktop 插件同时生效时启用，关闭后停止请求。

应用版本和数据位置移至「设置 → 扩展与维护 → 关于 Xueness」，也可搜索“关于”进入。原来的独立「桌面端」设置页已移除；数据位置按当前运行实例读取，不改变或迁移会话、模型配置和插件设置。信息页仍归 `desktop.status`，更新入口归 `updates.desktop`，关闭所属插件后隐藏并停止请求。

2026-10-06 界面整理已通过 714 项前端测试、类型检查、构建与插件结构门禁（含 26 项架构回归）。真实 production Web 构建在隔离数据目录验证了中英文、浅深色、1280px/420px 布局、真实数据位置、隐藏入口继续轮询、新版各阶段红点和插件关闭后停止请求。更新状态使用测试响应，不下载或安装更新；此验证不代表桌面安装包已重新发布。

0.1.1 加入 updates 插件的应用内更新入口。稳定更新源固定为本仓库 GitHub Releases，支持自动检查、自动下载开关、手动下载及取消，安装前检查活动任务。Windows 安装版提供「重启并更新」；便携版不能原地更新。未签名的 Mac 版本在客户端校验并下载对应架构 DMG，打开后仍需在 Finder 中替换。0.1.0 未内置更新器，首次迁移需要手动升级一次。完整行为和边界见[客户端更新说明](xueness-reliability-and-updates.md#桌面更新)。版本源码与客户端发布状态分别以仓库和 Releases 为准。

## 0.1.4 更新下载修复

Mac 更新下载使用 Electron `net.request`，在每次重定向事件中同步核验 HTTPS、端口与固定 GitHub 主机白名单后才继续。下载保留系统代理、流式写入、取消、文件大小限制与 SHA-256 检查；禁止目标不会收到请求。此前 0.1.2/0.1.3 使用 `net.fetch` 的手动重定向，可能显示 `Redirect was cancelled`。已受此问题影响的旧 Mac 客户端需要替换一次应用，修复随后随 0.1.4 客户端提供。应用替换保留数据目录。

更新传输检查（在私有验证库中）启动真实 Electron，在隔离 loopback 服务中验证重定向下载、取消与禁止跳转目标；不请求模型或读取用户状态。完整公网下载的验证结果记录在发布说明中，loopback 回归不等于公网更新验证。

Windows 更新页显示实际传输字节、下载速度和预计剩余时间，缺失测量时明确保持未知。GitHub 线路影响下载速度，不能保证各地网络相同；这些指标不表示安装器已经运行。私有验证库的原生 Windows 检查另通过真正的 NSIS 网络执行器下载公开稳定版并完成内置 SHA-512 校验，使用隔离旧版本与缓存且不执行安装器；安装、重启和数据保留由独立 loopback NSIS 验证负责。

起始页没有历史记录时仅显示快捷操作；最近项目和会话有实际记录后才显示，单组铺满、双组并排并在窄屏堆叠。
