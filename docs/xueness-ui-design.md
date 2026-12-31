# Xueness 工作台设计与验收

## 2026-12-27 测地线和系综

两个新的可选插件，页面都用 Xueness 自己的物理图案，不搬原项目的样子。

- **测地线**：没事做时，画面是一束光绕过一个质量，按真实的光线方程积分；做事时换成眼前窗口的截图，旁边一行行写出做了什么。问题放在输入框上方，和屏幕顶上的胶囊同时出现。
- **系综的脸**：每个机器人是一滴带两只眼睛的液滴，r = R(1 + a cos nθ)，圆、两瓣到五瓣五种形状，颜色取自真实的谱线。工作时按瑞利频率 ω² ∝ n(n−1)(n+2) 振动，平时停住，离开屏幕也不计算。
- **系综的侧栏和对话**：机器人排在项目上面，一行只有脸和名字，不加标题，也不加第二行小字；有新消息就把名字变粗，等你点头就在脸上加一个黄点。对话是聊天的样子，不用项目任务的世界线：你的话是气泡，回答是脸旁边的正文，步骤折成一行，它自己做的事是小卡片，要你点头时只有三个按钮。
- **等你处理**：所有机器人停下来问的事放在最上面，写成一句人话（「要写文件」「要请教某某」「每个工作日 08:30」），不显示工具名。
- **文件夹用名字**：机器人自己的文件夹叫它的名字；它不会出现在项目列表和「最近的工作区」里。
- **出错的提示**：模型服务的说明很长时，「重试运行」不再被挤成竖排。
- **实时语音**：麦克风旁边是一根两头固定的弦，随声音起伏，安静时是直的；听到的字写在弦的右边。打开时按钮是实心的深色，一眼看得出在听。设置里和工具调用判定、图片识别、网络搜索并排成两行两列的卡片，图案是一根弦的驻波。
- **机器人用测地线**：开关单独成一行，写明还会先问什么；用不了时按钮是灰的，并写出原因。它要付款时，卡片就在机器人的对话里。

## 2026-12-27 控制电脑时整个屏幕都知道

以前控制电脑时，只有对话里多出几行步骤。可这时人看的是别的窗口，根本不知道鼠标为什么在动，也没有就近的停止按钮。

- **样子**（`desktop/src/computer-control.html`、`computer-control-glow.html`）：两个透明窗口。一个铺满屏幕，只有四边有光；一个是顶部的深色胶囊，宽度跟着文字走。第一版是白色长条，圆角外面还留着白底：页面声明了 `color-scheme`，Chromium 就会把透明窗口整块涂实，所以这两个页面都不能写它。
- **不能妨碍正在做的事**（`desktop/src/computer-control.cjs`）：窗口不可聚焦，是工具窗口，并排除在截图之外。光永远让点击穿过；胶囊只在发出动作时让点击穿过，后台会先等它让开（最多半秒）再发动作。
- **从什么时候到什么时候**（`plugins/os_cua/src/control.ts`）：从这次运行第一次使用电脑开始，到运行结束。两次点击之间模型在思考，电脑仍然不完全归人使用，所以不会熄灭。
- **停止**：胶囊和快捷键走的是对话里的停止，再立刻中断正在发出的动作。不使用 `os_control` 的急停，因为模型自己可以解除它。
- 页面顶栏、起始页和右上角提示也跟着显示，用的是同一份 `GET /api/sessions/activity`。

**验收**：在隔离的真实桌面窗口里检查了查看、控制、等待批准、停止按钮和快捷键，并由 Windows 确认：动作期间点击会穿过、不在前台、不进截图。测试只读取窗口和等待，没有移动鼠标。没有显卡的测试机上，呼吸的光大约占 5% 处理器。macOS 没有验证。

## 2026-12-27 看得见谁在运行

开了子智能体或蜂群以后，只有翻到对话里的那几行才知道它们在工作；模型经过 Magpie 网关时，页面上完全看不出来。

- **一个接口**（`GET /api/sessions/activity`，`plugins/sessions/src/running-activity.ts`）：子智能体、蜂群、工作流和网关各自说明自己的情况，这里只合并成一份简短的回答。某个插件关闭或出错时，只有它那一部分是空的。页面各处共用这一份，不会各问各的。
- **网关的请求数**（`plugins/providers/src/gateway-use.ts`）：对话、子智能体、蜂群成员和标题之类的小请求，都从同一处取得模型连接，所以在那里计数，不会漏掉。网关状态最多每 3 秒问一次，超过 1.5 秒没有回答就先用上一次的结果。
- **标识沿用物理图案**（`running/RunningMarks.tsx`）：子智能体是原来那套斜体符号，加一颗绕行的电子；有东西在运行是原子，网关是棱镜，白光进、彩光出。系统设置了减少动态效果时，图案不动。
- **提示**（`running/activityNotes.ts`、`RunningNoteStack.tsx`）：比较前后两次回答，只说新开始和刚结束的。刚打开页面时已经在运行的不提，用户自己停掉的子智能体也不提。同一批子智能体合并成一条，最多同时显示三条。运行列表打开时，提示先收起来。
- **启动包**：菜单、提示、起始页标识和看大图都改成用到时才加载，英文页的启动脚本才没有超过 408 KB 的上限。

**验收**：在隔离的真实页面里用本机假模型跑了三个子智能体和一个蜂群，并启动了真实的 Magpie 程序（后面接的仍是假模型），检查了浅色、深色、英文、窄窗口和轻量模式。没有用收费模型测试。

### 后台任务也在这里（2026-12-28）

右上角原来只列子智能体、蜂群和网关，放到后台跑的命令和任务看不到。现在它们排在一起：

- **后台命令**（`plugins/shell/src/live-tasks.ts`）：对话里放到后台的命令，写着跑了多久。点开看输出的结尾，也能停下。只是给人看，模型自己读到哪里不受影响。
- **后台任务和工作流**（`plugins/workflows/src/job-activity.ts`）：有自己进程的那一种，关掉对话也接着跑。
- **标识**：一根两端固定、在振动的弦；停下来就是一条直线。
- **顺手修好**：对话空闲一阵会被收起来，以前会把它还在跑的后台命令一起停掉。现在有命令在跑的对话不收。

## 2026-12-26 点得开的文件，用得上的鼠标

在回复里点图片或 PDF 的名字，侧栏会整块坏掉，显示「此区域暂时无法显示」。原因是侧栏把每个文件都当成文字来读，图片没有文字，就出错了。同时，桌面窗口里除了任务列表，别处按右键都没有反应：浏览器自带菜单，桌面窗口没有。

- **一个查看器**（`plugins/files/FileView.tsx`）：对话旁的侧栏和文件面板用同一个，看的是文件是什么，而不是默认它有文字。图片、声音、视频和 PDF 走 `GET /api/sessions/:id/file-content`，不再塞进 JSON，所以 2 MB 以上的照片也能看，视频分段读取。显示不了的文件会说明原因，并给出「用默认程序打开」和「在文件夹中显示」。
- **看大图**（`ui/PictureViewer.tsx`、`ui/pictures.ts`）：标了 `data-picture` 的图片点一下就放大。滚轮缩放，按住拖动，左右键看同一段对话里的上一张和下一张，`1` 是原始大小，`0` 是适合窗口，`Esc` 关闭。
- **一个右键菜单**（`ui/contextMenu.tsx`）：整个页面只有一个。元素用标记说明自己是什么：`data-menu="file"` 加路径，或者 `data-menu-mirror` 指向旁边那排按钮。菜单直接借用那些按钮，名字、图标和动作都不用再写一遍。由内到外分组，同名的只出现一次。按住 `Shift` 按右键仍是浏览器自己的菜单；在网页里，输入框也保留浏览器的菜单。
- **桌面窗口**（`desktop/src/text-menu.cjs`）：输入框有撤销、剪切、复制、粘贴和全选。页面自己画菜单，再请窗口执行固定的几个编辑命令，别的命令一律拒绝。页面没有画菜单的地方，由系统菜单补上。
- **发出的图片和文件**（`plugins/sessions/sentFiles.ts`、`SentFileList.tsx`）：以前发出的图片不显示，附带的文本文件则把整段内部数据摊在消息里。现在图片显示为图片，其他文件显示为名字，点开看到的是发出时的内容。会话记录没有改变，旧会话打开后也是新的样子。

## 2026-12-26 后台没有回应时

「读取超时」原来是一条贯穿顶部的粉红色警报，写着原因却看不出该做什么。其实页面一直在自动重试，这是一种状态，不是一次失败，所以换了样子（`plugins/sessions/WorkbenchNotice.tsx`、`workbench-notice.css`）：

- **等待中**（没有回应、连不上后台）：和其他横条同一种卡片，不用警报的颜色。前面是一条平线，偶尔跳一下，像示波器在等信号；写明可能的原因和「恢复后这条会自己消失」，右边是「现在重试」。`role="status"`，不打断读屏。减少动态效果时是一条不动的线。
- **真的失败了**：红色细边和图标，写原因，可以关闭。`role="alert"`。
- 窄窗口里，横条给左上角的菜单按钮让出位置（`ui/notice.css`，所有横条一样）。
- **界面加载**（`ui/ViewLoading.tsx`）：超过 5 秒会补一句「比平常久，后台可能正忙。好了会自己打开」，不再只是一直转。
- **卡顿记录**（`plugins/diagnostics/StallRecord.tsx`）：每一条是时间、一根按长短画的线、说明和当时的请求。整个后台停住用警示色，单个请求慢用灰色。

## 2026-12-25 说清楚哪里不对

这一轮不改外观，只补上「出了问题，界面却不说或说不清」的地方。原则是三件事都要有：发生了什么、为什么、现在能做什么；用界面的语言，不把内部编号或程序的报错原文交给人看。

- **横条提示**（`ui/notice.css`，类名 `xn-notice-row`）：连接器连不上、钩子没有运行、设置文件坏了，都用同一种横条，写原因，带一个去处理的按钮和「知道了」。同一件事只说一次；换了原因才再出现。
- **批准卡片里的命令**（`plugins/sessions/CommandText.tsx`、`commandLines.ts`）：按原来的行显示。看不见的字符、长串空格、成片空行画成带底色的小标记，写明是什么、有多少。太长时收起中间而不是末尾，因为危险的部分常常在末尾。守护执行为什么会问，用一句话写在命令下面（`guardedReasons.ts`）。
- **数字键**（`approvalKeys.ts`）：焦点在空的输入框里时，数字和上下键先给卡片；一打字就全部还给输入框，所以以数字开头的一句话不会误批准。分屏时只管同一个窗格的卡片。
- **发送前的说明**（`messageLimits.ts`）：太长、太大、编码认不出、模型看不了，都在输入框旁说明是哪一个附件、超了多少、怎么办。模型不能用时，写出是哪个配置、缺什么（`plugins/providers/modelProblem.ts`）。
- **分屏**：新分屏里的第一条消息从一开始就显示过程和批准卡片，与主窗口一样。
- **SSH**（`plugins/remote/RemoteFailureNotice.tsx`）：连不上时写出是哪一步，需要在终端做的给出整条命令和「复制」，并写明在哪一台电脑上运行。
- **表单**：连接器和钩子的表单只显示用得着的栏；参数一行一个；新建时不先报错，填过再检查。
- **手机页**：发送后电脑一收到就清空输入框；运行中的任务随时能停止和批准。

- **SSH 设置页**：以前只有先打开过「模型设置」或终端，它才有样式；直接打开时是浏览器自带的按钮和输入框。现在自己引入样式，去掉重复的标题，地址和端口放在一行，远程目录写明可以怎么填。
- **框架不动**（`styles/workbench.css` 的 `.xn-shell-main__panel`）：长表单里隐藏的原生下拉框会伸到框架下面，把某个字段带进视野时，连侧栏在内的整个界面会往上移一截，而且滚轮拉不回来。框架改用 `overflow: clip`。

按需加载的页面要自己引入用到的样式，不能依赖别的页面先打开过。检查方法是每个页面都在整页刷新之后第一个打开，看有没有控件还是浏览器自带的样子。

文字的归属：每个插件的原因表在它自己的文件夹里，键是服务端给的固定代码；服务端的英文原文只在没有对应代码时才显示。

## 2026-12-24 ComfyUI 画室

- **独立界面**：可下载的插件只要登记 `<id>.stage` 功能，它的页面就占满窗口（`usePluginSpace.ts`），酒馆是第一个，画室是第二个。画室整页是画布，写要求的栏和底栏浮在上面，都能收成按钮；1020 px 以下收成一栏，画面在最前。离开的按钮在内容加载之前就在。
- **工作流是一条世界线**（1.3.0，2026-12-28）：项目所有者看过两版「一段一块画板加连线」，认为和普通 ComfyUI 没有分别、眼花缭乱，于是只留一条线。线高是噪点，画面直接停在线上，没有框、连线和圆点；用墨色，跟着浅色深色走；实线是发生过的，点线是还没到的，电子在的地方是现在。参数和 LoRA 只在点开那张图时出现。以后加东西先问能不能收到点开以后，**不要再加回框和连线**。建议和自己排的那条用同一种画法。
- **图形**：等待和生成时，画面是从噪点聚拢的粒子，聚拢的程度就是采样进度；节点图画成光学实验台，连线按数据种类取谱线颜色；模型推荐是一张赫罗图式的星图，越高分数越高，越右越快，圆里实心的部分是放得进显存的部分。不用彩色渐变，也不模仿 ComfyUI 的外观。
- **先少后多**：创作页默认只有一个输入框、形状、份数和模型；其余设置、工作流和模板各收在一个按钮后面。每个数字旁边都有一句大白话。
- **推荐**：和「本机部署」同一套 α、β、γ，每张卡先说跑不跑得动和为什么。没有更快或更强的就直说，不凑数。
- 验收用私有验证库的 `marketplace/plugins/comfyui/ui-acceptance.mjs`（为 1.2 写的；1.3 的画布用同一目录的 `studio-board.mjs` 和 `studio-glance.mjs`）：真实构建、模拟的 ComfyUI 和文本模型，含深色、窄窗口、英文、键盘和各种出错情况。

## 2026-12-24 顶栏、能级图与任务清单

- **顶栏**（`WorkbenchHeader.tsx`、`WorkbenchViewSwitcher.tsx`、`SplitMenu.tsx`，样式只在 `session-header.css`）：任何宽度都是一行 46px。左边是项目名、标题和紧跟标题的 ⋯ 菜单；右边是视图图标、会话信息（也说明正在运行什么）、分屏。没在看的视图只是图标，正在看的那个才显示名字；悬停时名字出现在图标下方。「全部视图」菜单列出每个视图的名字，图钉决定哪些留在顶栏（最多 7 个，保存在本窗口的存储里，默认文件、Git、终端、上下文）。窄窗口只留当前视图和这个菜单。参考了 Qoder 桌面端「标题在左、功能图标在右」的摆法。
- **分屏**：以前每打开一个对话就新建一个「分屏组」，最多堆到 32 个。现在只有真正分开的布局才算分屏：打开对话沿用同一个单独视图，旧存储里多余的组在启动时清理。分屏的全部操作都在分屏按钮里：四个小图选新窗格的位置，下面列出已有的分屏，可以逐个关闭或一次全部关闭；对话本身不受影响。窗格标题栏只剩标题和关闭。
- **分屏里的输入框**（`PaneOptionToolbar.tsx`、`sessionChoices.ts`）：与主输入框是同一个工具栏，选项放在框里，能级图和模型菜单都有。打开已有的对话时，用这个对话自己上次的模型、权限和模式；以前会带上左边窗格的选择，包括「完全访问」。新草稿用你设的默认模型。「检查后续输入结果」只在确实有结果没确认时出现。远程分屏仍用简化的菜单。
- **侧栏与焦点**：只有点侧栏自己的按钮，焦点才跟过去。启动时恢复的布局、打字时按的快捷键都不再抢走光标。
- **思考强度**（`levelGeometry.ts`、`EnergyLevels.tsx`）：不再是渐变滑块，而是原子的能级图。每一挡的横线宽度由库仑势 V = −1/r 算出，越高越靠近电离线；停在第 n 级就画出 n 个半波的驻波；换挡时有一束光子和跃迁线。「默认」不是能级，而是点线加上散在各级的虚影：由服务决定，还没有结果。「持续」在电离线之上，画成不停前进的行波（n = ∞）。唯一的颜色是代表思考的 434 nm 谱线。
- **任务清单**（`planning/TaskPlan.tsx`）：在最新消息下面。完成是实心圆加勾，正在做的是绕核运动的电子，还没开始是虚线圆圈，沿用「已观测为实、未观测为虚」。
- **对话顶部的状态条**：监测、持续目标、交付检查、用时等以前各有各的宽度，现在统一放进 `.xn-conversation__status`，与正文同宽；没有内容的条不再占位。
- **编辑历史消息**：一张卡片里放文字、附件、「还原文件」和发送，不再用浏览器自带的「选择文件」按钮；按钮样式统一为 `.xn-zc-button`。

旧顶栏的规则散在 8 个样式文件里互相覆盖，这次整批删除，不再叠加新规则。

## 2026-12-22 一台仪器一种图

世界线与光谱之后的第二步：每个有自己数据的界面，用一种物理图形把数据画出来，而不是把数字摆进卡片。图形画在深色底板上，四种外观都一样；谱线是单一波长的真实颜色，不做颜色之间的渐变。

- **起始页**（`orbitalCloud.ts`、`OrbitMap.tsx`）：原子背后是「今天的轨道」，按日期从七种氢原子轨道里选一种，用 1300 个点画出电子云，右下角写着是哪一种。发送任务就是观测：等待创建时云塌缩到原子核；失败时云回来。没有会话时也显示。
- **蜂群概览**（`swarmTimeline.ts`、`SwarmDiagram.tsx`）：一张费曼图。成员是线，实线在工作、点线在等待、停在哪里就完成在哪里；帖子是线上的事件，直接提及是两条线之间的波浪线，`@all` 是淡虚线。点一个事件跳到那条帖子，点名字到成员页。只画最近的若干条（按宽度，最多 90），连线超过 48 条时放淡。原来的进度环、协调者卡和成员格子并进这张图。
- **扩展市场**（`PluginPoster.tsx`）：每个插件用自己界面里的那种图做封面；不认识的插件按 ID 得到自己的电子云。从详情返回时，焦点回到刚才那张卡片。
- **手机页**：见[手机遥控](xueness-phone-remote.md#手机界面)。
- **下载的插件**：Magpie 是棱镜，Colab 是能级图，返回模型监测是两条对照的光谱，酒馆是角色自己的颜色与电子云。源码和共用零件在 [xueness-marketplace](https://github.com/xuediner-source/xueness-marketplace) 的 `plugins/_shared/frontend`，各插件打包时各带一份。

同一轮修正：没有标题栏时（浏览器里），没有侧栏的页面被挤在 270px 的侧栏列里；酒馆的开场白误套了工作台的世界线。

**验收**：逻辑测试在私有 overlay `webapp/src/instruments-round.test.tsx` 与 `marketplace/plugins/instruments.test.ts`；真实操作与出错情况在 `bench/ui-acceptance/` 的 `plug-flows.mjs`、`phone-flows.mjs`、`swarm-shot.mjs`。

## 2026-12-22 工作区面板

Git、文件、改动和自动化四处重做，用法见[工作区面板](xueness-workspace-panels.md)。

- **提交图**（`gitGraphLanes.ts`、`GitHistory.tsx`）沿用世界线：正在看的分支是最左边的墨色直线，第一父提交始终接着原来的车道，其余分支从它分开再汇合。
- **文件树**（`fileTree.ts`、`FileFinder.tsx`）按层读取，层级用细竖线表示；选中行用左侧墨条，和侧栏一致。容器宽 660px 以下时，树和文件一次只显示一个。
- **改动**按文件归组，超过 8 个文件时先收起；「来自会话记录」是一行说明，不再用警告色横幅。
- **自动化**空状态给四个可以直接用的起点，时间用衬线斜体打头；没有计划时不显示一排零。简单表单只问任务、时间、项目和模型，完整编排收在「更多设置」里。
- **命令面板**在空闲时预先载入，打开后立即可以输入。
- 切换视图后，展开的文件夹、写到一半的提交说明都还在。


## 2026-12-22 世界线与发射光谱

默认外观换成一套完整的物理语言：对话是一条**世界线**，一轮工作是一条**发射光谱**，起始页是一个**原子**。纸感外观保留自己的对话排版，只共用光谱、整行标题、单行头部与紧凑审批。

- **世界线**（`TurnClock.tsx`、`styles/xueness-superposition.css`）：左侧时刻用衬线斜体，节点在线上，用户的话是标题。实线表示已经结束，虚线表示还在进行；等待你时节点为钠黄。
- **光谱**（`spectrumLines.ts`、`WorkSpectrum.tsx`）：每一步一条谱线，按步骤类型取真实谱线色（Hγ 思考、Hβ 运行、O III 改动、Na D 等待、Hα 失败、Hδ 子代理，查看为连续谱灰），点一条就跳到那一步。超过 160 步时合并相邻同类，失败与等待的步骤始终单独成线。
- **起始页**（`OrbitMap.tsx`、`orbitMapModel.ts`）：最近六个会话是三条轨道上的粒子，越近越新；等待你、运行中、失败各有状态。轻量布局时不显示。
- **颜色与字号**：色板为冷调墨色，强调色仍为中性（RGB 差不超过 4）。界面里没有小于 11px 的字；次要文字都达到 4.5:1。
- **侧栏**：标题占整行，状态与文件数在第二行，时间在右；操作悬停时浮在上面，不挤标题。
- **头部**：宽 1240px 以上时标题、视图和操作同一行；分屏时仍是两行。

同一轮修正的问题：

- **全局快捷键失效**：守卫把侧栏常驻的会话列表（`role="listbox"`）和收起的工作区菜单当成打开的弹窗，只要有会话，Ctrl+K / Ctrl+N / Ctrl+, 等就全部不响应。现在由 `popupShown()`（`xuenessShortcutDisplay.ts`）只认真正显示出来的弹窗；页面里的列表用 `data-inline-list` 标明。
- **后台连不上**：启动时连不上后台会显示等待页（`plugins/shared.tsx` 的 `ServiceUnavailable`）并自动重连，恢复后回到网址里的会话；以前会变成「插件管理」加一句 `Failed to fetch`，并丢掉会话。请求错误统一经 `xuenessBridge.ts` 的 `reach()` 说成人话，类型仍是 `TypeError`，重发判断不变。
- **没送出的消息**：原因只在输入框显示一次，草稿保留；不再同时出现会重跑上一轮的「重试运行」。
- **网址里的会话已删除**：给出提示，可关闭。
- **目录**：可以逐级返回；宿主没有报告大小时不再显示 0 B。
- **日期**跟随界面语言（`i18n.ts` 的 `dateText()`），不再跟随系统；插件名称与说明补齐中文，英文界面补齐约 250 条译文。
- **手机页**：工具步骤用动作名称与目标，与桌面共用 `toolLabels.ts`。

**验收**：`ts run check`、`webapp typecheck`、`webapp build`（含设计与启动包门禁）通过。真实构建配隔离状态目录与本机回环假模型，用独立的无头浏览器逐页检查溢出、遮挡、对比度、无名控件与脚本错误；负面测试包括断网、接口 500、非 JSON 响应、残缺数据、300 个会话、超长与带标记的标题、不存在或格式错误的会话、损坏或被禁用的本地存储、无效外观值、连点发送与批准、快速切换、运行中刷新与停止、真实停掉再重启后台。脚本与结果在私有 overlay `bench/ui-acceptance/`。

## 2026-12-01 对照 ZCode / Qoder 的交互与视觉改进

依据同机同模型（spark-x2.6）对照 ZCode 4.0.0、Qoder 0.5.21 的实测清单逐项处理。动效只在 `styles/motion.css` 体系内编排，视觉沿用物理 / 数学母题（符号、轨道、细线），不用彩色渐变。

- **审批**：卡片不再提供完全访问（改为「允许并切换到 自动编辑 / 守护执行」）；停靠在输入框正上方，同列宽、不随消息流滚走；按操作类型显示图标；批准后卡片、侧栏、时间线立即离开「等待批准」。等待批准或回答时，窗口在后台会发桌面通知并闪烁任务栏（通知桥按索引的 `pendingInteraction` 判断）。
- **运行中**：每个区域只留一个「在工作」指示；等待审批时那一行静止为「等待你批准后继续」；按阶段换字时交叉淡入。工作分段把等待批准的时间单独计（「活跃 X · 等你 Y」）。
- **结束时**：过程收成一行（含用时与「✓ 最后的检查已通过」），答案自己的思考收进这一行；答案下方是「本轮改了 N 个文件 +a −b」，可逐个审阅、撤销本轮修改。编辑消息时可同时撤销之后的文件修改。完成卡片用用户的话，并列出没成功的调用。
- **统一文件 chip**（`ui/FileChip.tsx`）：类型图标 + 文件名 + 淡色目录 + 增删数，时间线、审批卡、变更汇总共用。工具行只显示文件名，连续只读步骤合并。
- **头部与输入框**（顶栏与分屏已在 2026-12-24 重做，见上文）：「智能体团队」收进 ⋯；权限模式只在输入框显示；分屏是图标，窄窗口不显示；只有一个分屏组时不显示切换。标签栏用直白名称「上下文 / 多智能体 / 记忆」（插件名与面板标题保留原名）。工作区显示项目名；上下文环在窗口未知时显示已用 token 数；会话上次用的模型被删除时自动改用当前模型并说明。
- **其它**：起始页问候语降一档、快捷卡收紧；打开已保存任务时显示静态的对话骨架（180 ms 后出现）；第一次打开的文件夹先说明信任后果；「接着做」一键发送；冷启动超时 90 秒并给出「重新启动 / 退出」。
- **子代理与子会话**：子代理卡片用数学符号标记，暂停 / 到限为「已暂停 · 可继续」；子会话挂在父会话下（细线连接），父会话里有子会话卡片。详见 [子代理协作](xueness-subagent-coordination.md)。

**验收**：`npm --prefix ts run check`、`webapp typecheck`、`webapp build`（含设计门禁与启动包预算）通过；私有 overlay 测试通过。隔离状态目录的桌面实测：本机回环假模型脚本化地读、改、测、启动后台子代理与子会话；真实模型只用 spark-x2.6 复测叙述语言、「接着做」与 PowerShell 工具名。截图与逐项结果在对照报告 `research/zcode-qoder-compare/`（仓库外）。

## 2026-12-02 第五轮：`App` 块回到 500 kB 以内

第四轮后的功能让 `App` 块重新超过 Vite 的 500 kB 警告线（0.2.5 构建 515,010 B）。按模块统计：11-26 → 11-28 的提交加了约 3 kB；12-01 对照 ZCode / Qoder 的改进再加约 11 kB，主要是子会话（`SubSessionControls` 的新建对话框、`subSessionsApi`、`subSessionSidebar`、`git-fork` 图标），其次是容器、上下文环与侧栏项的增量。本轮把首屏用不到的部分移出启动图；行为、公开导出与 `SHARED_FRONTEND` 不变，新模块均登记在所属插件的 `manifest.json` 与 `ts/catalog/<id>.json`。

- **代码显示**：设置的规范化、主题列表与 `CodeDisplayProvider` 移入 `ui/codeDisplaySettings.tsx`（`settings.appearance`），`CodeContent` / `CodePreview` 原样转出；工作台只挂载 Provider，高亮器、主题与语法加载器随画代码的视图加载。
- **对话数据**：时间线投影（`paneConversation` 及 `timelineProjection`、`conversationJournalProjection`、`referenceRows`、`subagentRows`）在第一次打开会话时与快照请求并行加载，此后同步使用；首次等待之后照旧经过过期响应检查。
- **会话内搜索**：匹配函数移入 `conversationFindMatches.ts`（数据层启动时需要），搜索栏与高亮留在 `ConversationFind.tsx` 随对话视图加载，原文件转出匹配函数。
- **子会话**：新建对话框拆为 `SubSessionDialog.tsx`，打开时加载；会话 ID 校验移入 `subSessionIds.ts`，`subSessionsApi` 转出。
- **次级面板**：面板表 `WorkbenchSecondaryPanels.tsx` 在第一次打开次级面板时加载（`WorkbenchSecondaryPanel`）；`usePanelHistory` 移入 `plugins/settings/usePanelHistory.ts` 并由原文件转出。
- **其它**：保留草稿面板 `ComposerRecoveryPanel` 只在有保留草稿时加载；主窗格分叉请求 `sessionForkApi` 与分叉命令一样在使用时加载。

**测量**（`tools/check_frontend_bundle.mjs`，gzip 估算）：

| 启动图 | 0.2.5（origin/main） | 第五轮之后 |
|---|---|---|
| JS（gzip） | 234,528 B | 221,762 B（−5.4%） |
| CSS（gzip） | 54,791 B | 54,791 B |
| `App` 块 | 515,010 B / 161,570 B gzip | 475,442 B / 148,803 B gzip |

起始页仍会挂载 `SessionPaneWorkbench`（第四轮起即为延后块），它静态引用的对话代码（含本轮移出的投影与代码显示）随之加载；本轮减少的是启动块本身与启动关键路径，不是首次打开时的总下载量。

**验收**：`webapp typecheck`、`check:design`、`webapp build`（含 `check:plugins` 与 `check:bundle`）、`ts run check` 通过；私有 overlay `f6-lazy-split.test.ts` 通过。隔离状态的真实构建（本机回环假模型）逐项核对：起始页、发送与对话投影、代码高亮、会话内搜索、新建子会话对话框、设置与外观代码预览（改代码主题后对话里的代码块随之切换）、会话窗格里的文件面板、带 `?session=` 冷启动与追问；面板表、子会话对话框与保留草稿面板都只在用到时请求。

## 2026-11-26 第四轮：关键组件延后加载与清零超行基线

继续收紧首屏启动图与剩余大文件行数；行为、键盘焦点与全部既有导出契约保持不变，未扩大 `SHARED_FRONTEND`。

- **组件延后加载**（随需求触发挂载，独立打包）：
  - `CommandPalette`（`CommandPalette-Cq6e57G-.js`，10.19 kB / 4.30 kB gzip）：状态与格式函数迁入 `plugins/sessions/commandPaletteState.ts`，`useModalFocusScope` 随组件迁入实现内部激活与关闭回焦，容器挂载点收进 `WorkbenchDialogs.tsx`（`WorkbenchCommandPalette`）。
  - `ComposerModelMenu`（`ComposerModelMenu-BzPkK6hH.js`，11.76 kB / 4.09 kB gzip）：工具栏动态加载，菜单内部通过 `initialFocusKey` 保持挂载后首项或搜索框聚焦，并去除 `XuenessComposerToolbar.tsx` 对菜单的静态全量再导出。
  - `ReasoningEffortSlider`（`ReasoningEffortSlider-b_XkR4Kq.js`，9.16 kB / 3.78 kB gzip）：推理档位纯逻辑迁至 `plugins/sessions/reasoningLevels.ts`，工具栏按模型能力懒加载滑块。
  - `XuenessPluginManager`（`XuenessPluginManager-B_SRDKJD.js`，8.70 kB / 3.36 kB gzip）：共用的 `FeatureUnavailable` 与 `usePluginCatalog` 迁入既有的 `plugins/shared.tsx` 并由原文件转出；插件管理页经 `workbenchSettingsViews` 懒加载。
  - `FullAccessConfirmationDialog`（`FullAccessConfirmationDialog-VSKUrfTJ.js`，3.11 kB / 1.46 kB gzip）：`requiresYoloConfirmation` 保留在 `permissionModes.ts`，确认框按需加载；`LightweightWorkbench` 的全局快捷键纯判断迁至 `lightweightGlobalKeys.ts`、`useLightweightWorkbench.ts` 持有布局判定，均由原入口保留转出。
  - `WorkbenchConversation`（`WorkbenchConversation-BvAu2o8B.js`，19.74 kB / 7.20 kB gzip）：起始页拆为 `WorkbenchStartView.tsx`，仅有活动会话或切换过去时才加载对话视图，并在有 `activeId` 时被动预取。
- **全部 8 个基线文件拆到 400 有效行以内**（`ts/scripts/frontend-lines-baseline.json` 清零为 `{}`；新插件模块全部同步登记在 `ts/plugins/<id>/manifest.json` 与 `ts/catalog/<id>.json`）：
  - `xuenessApi.ts` 593 → 127 行：核心传输留作 `xuenessBridge.ts`，6 个插件领域接口拆回 `providers/providerApi.ts`、`automation/automationApi.ts`、`extensions/extensionsApi.ts`、`usage/usageApi.ts`、`subagents/subagentsApi.ts`、`files/directoryApi.ts`，原入口全量转出兼容既有导入。
  - `plugins/mcp/ElicitationForm.tsx` 537 → 208 行（逻辑与校验迁至 `elicitationSchema.ts`）。
  - `plugins/onboarding/DesktopPermissionOnboarding.tsx` 535 → 342 行（状态机与观察器迁至 `permissionOnboardingModel.ts`）。
  - `XuenessWorkbenchContainer.tsx` 532 → 377 行（次级面板 `WorkbenchSecondaryPanels.tsx` 与 `usePanelHistory`、弹窗与命令面板 `WorkbenchDialogs.tsx`、`WorkbenchComposerControls.tsx`）。
  - `plugins/sessions/secondaryPaneComposer.tsx` 489 → 299 行（提交与草案恢复状态机迁至 `secondaryPaneComposerModel.ts`）。
  - `plugins/sessions/SidebarNav.tsx` 477 → 237 行（列表项组件与比较逻辑迁至 `SidebarNavItem.tsx`）。
  - `plugins/extensions/index.tsx` 450 → 224 行（卡片、详情与焦点辅助迁至 `MarketplaceCard.tsx`）。
  - `plugins/sessions/commandClient.ts` 443 → 368 行（协议类型、回执解析与共用 `raceAbortTimeout` 迁至 `commandClientProtocol.ts`）。

**测量**（`tools/check_frontend_bundle.mjs`，gzip 估算）：

| 启动图 | 第三轮之后 | 第四轮之后 | 相对第一轮前 |
|---|---|---|---|
| JS（gzip） | 279,578 B | 229,191 B（−18.0%） | 361,556 → 229,191（−36.6%） |
| CSS（gzip） | 53,547 B | 53,023 B（xueness 53,023 / claudex 52,485） | 53,535 → 53,023 |
| 合计 | 333,125 B | 282,214 B（−15.3%） | 415,091 → 282,214（−32.0%） |
| 启动文件 | 7 个 | 7 个 | 11 → 7 |
| `App` 块 | 656,849 B / 206,563 B gzip | 498,986 B / 156,234 B gzip（低于 500 kB 警告线） | |

**验收**：`ts run check`（1,262 个产品文件全员 ≤ 400 有效行、`check:plugins` 38 个插件 / 554 个源码文件、`check:version`、`ts typecheck`）、`ts run build`（864 个后端 JS 模块）、`webapp typecheck`、`webapp build`（含 `check:design` 与 `check:bundle`）全部通过，构建无混合动静导入警告；私有测试 overlay `f6-lazy-split.test.ts` 校验基线清零、启动图排除上述 6 个延后加载块、全部 12 处公开导出契约与提取的纯函数行为。

## 2026-11-22 第三轮：Magpie 模型网关取代订阅中心与 WorkBuddy 号池，继续拆分大文件

- **插件替换（项目所有者 2026-11-22 决定）。** 订阅中心（`subscriptions`）与 WorkBuddy 号池（`workbuddy`）从核心与插件仓库中删除，由可下载的官方插件「Magpie 模型网关」（`magpie`）取代。插件包里是 [yetone/magpie](https://github.com/yetone/magpie)（MIT）发布的原版命令行程序，按平台各一个包；Xueness 侧只做进程管理、模型接入与界面。详见 [插件按需下载](optional-plugins-and-folder-skills.md#magpie-模型网关)。
  - 核心：`OPTIONAL_IDS` 改为 `model_monitor`、`tavern`、`magpie`；内核支持按平台固定包（`<id>@<系统>-<架构>`），安装器的下载与解压上限提高到 96 MiB / 192 MiB；服务端的可选账号槽位只剩 magpie，禁用即关闭 magpie 进程；`execution-capabilities` 的 WorkBuddy 分支改为 magpie 网关；工作台注册表、设置导航、面板挂载与扩展市场条目随之更换，英文词条同步。
  - 界面：设置 → 扩展与维护 → Magpie 模型网关（也可作为面板打开）。状态条（启动、停止、重启、网关地址、打开完整 magpie 控制台、发现本机登录开关）与六个页面：概览、供应商与密钥、登录账号、路由组、模型、用量。未运行时各页只显示启动入口，不会自己启动 magpie。
  - magpie 的模型 ID 含 `/`，而 Xueness 的配置 ID 只允许 `[A-Za-z0-9._-]{1,64}`，所以会话里的 ID 是 `magpie.<可读片段>.<SHA-256 前 8 位>`，请求仍发 magpie 的真实 ID。
- **大文件拆分。** 做法同第二轮：原路径保留原有的全部导出（转出），导入方无需改动；新文件登记在所属插件的 `manifest.json` 与 `ts/catalog/<id>.json`；拆分后比对原文件与新模块引用的浏览器全局，次数一致、没有新出现的全局名。
  - `plugins/sessions/ZCodeConversation.tsx` 698 → 195 行：`conversationTypes.ts`、`conversationDisclosure.ts`、`conversationRows.ts`（轮次分组）、`ConversationUserRows.tsx`、`ConversationToolRow.tsx`、`ConversationAnswerRows.tsx`、`ConversationTurnView.tsx`。
  - `plugins/sessions/XuenessTaskList.tsx` 635 → 393 行：`taskListModel.ts`（分组、工作区、用途、项目分桶与归档计划）、`taskListHelpers.ts`、`XuenessTaskListToolbar.tsx`（视图与排序）、`XuenessTaskListMenus.tsx`（任务右键菜单与延后加载的项目菜单）。
  - `plugins/subagents/SubagentSidePane.tsx` 647 → 350 行：`SubagentTaskTypes.ts`、`SubagentTaskFormat.ts`、`SubagentTaskCard.tsx`。
  - `plugins/automation/index.tsx` 646 → 262 行：`automationFormat.ts`、`AutomationCard.tsx`、`AutomationDetail.tsx`、`AutomationForm.tsx`。
- **行数门禁。** 移除以上四个文件的基线，基线从 12 项减到 8 项；最大的前端文件现为 `xuenessApi.ts`（593 行）。

**测量**（同上，gzip 估算）：启动 JS 279,311 → 279,578 B（+267 B），CSS 53,547 B，合计 332,858 → 333,125 B，启动文件仍为 7 个；`App` 块 655,875 B / 206,295 B gzip → 656,849 B / 206,563 B gzip。增加的部分是拆分后多出的组件边界与 props 传递。Magpie 的界面在插件包里，启动包不含它。相对最初：启动 JS 361,556 → 279,578 B（−22.7%），合计 415,091 → 333,125 B（−19.7%）。

插件包（`xueness-marketplace/packages/`，每个包含原版程序、适配层与界面，gzip 后）：Windows x64 52.1 MB、Windows arm64 48.3 MB、Linux x64 50.9 MB、Linux arm64 47.6 MB、macOS x64 51.5 MB、macOS arm64 48.9 MB。

**验收**：`check:plugins`（38 个插件）、`npm --prefix ts run check`、`webapp typecheck`、`webapp build`、启动包预算通过；私有测试 overlay 的前端测试 15 项通过；新增 `marketplace/plugins/magpie/adapter.test.ts`，用真实的 magpie 程序与本机模拟上游跑 14 项（停止状态不启动、关闭本机登录发现、启动、添加自定义供应商、模型列表与会话配置 ID、核心的会话模型列表里出现 magpie 模型且为已配置、一次会话请求经 magpie 到达上游、路由组增改删、供应商启停/测试/密钥、账号/登录/额度/用量/概览/控制台、第二个适配器接管运行中的进程、重启与关闭、禁用时 403 且不启动），全部通过。

真实构建在隔离状态目录下检查：
- Magpie：经真实安装流程（与安装接口相同的 `storeOfficialArtifact` + `installAll`）安装 `win32-x64` 包并启用；关闭本机登录发现后启动；添加指向本机模拟模型的自定义供应商，界面只显示打码后的密钥；会话模型菜单出现「Magpie · fake-md」且为已配置；选中后发送消息会自动启动 magpie，Markdown 回答正常渲染，用量页记下这次请求；禁用插件后接口返回 403、模型从列表消失、magpie 进程退出、端口关闭。
- 拆分后的界面：会话（Markdown、表格、编辑消息与反馈按钮）；任务列表在分组、项目、工作区、用途、时间线视图间切换，任务右键菜单（置顶、重命名、归档），项目右键菜单延后加载后显示六项操作；子代理面板的空状态；自动化面板新建计划（自定义 Cron 与每周两种频率、校验「需要 1 到 64 个执行步骤」、添加命令步骤）、计划卡片、详情、编辑时回填全部字段、删除确认对话框。没有控制台错误。本次状态里没有子代理任务和工具调用，所以 `SubagentTaskCard` 与 `ConversationToolRow` 只经过了类型检查、全局比对与构建，没有在界面上渲染过。桌面应用（此前未运行）由 `Start-Xueness-Desktop.cmd` 启动，V8 代码缓存记下第三轮构建的入口、`App` 与 `markdownRenderer` 块（与 `webapp/dist` 同一哈希），随后是起始页的延后加载块。

## 2026-11-19 前端优化第二轮：Radix 选择器延后加载与大文件拆分

- **选择器延后加载。** `ui/Select.tsx` 是 `@radix-ui/react-select` 的唯一使用者，原先 Radix（`radix-vendor`）与其依赖块（`Combination`）都在启动包里。现在 Radix 在首次挂载选择器时才导入；加载完成前选择器渲染同样结构的触发按钮（`button > span + svg`，同样的类名、`role="combobox"`、`data-state="closed"`，有 `name` 时附隐藏输入），所以界面不移动。这段时间内的点击或回车、空格、方向键会在 Radix 就绪后直接打开菜单；若焦点在占位按钮上，换成 Radix 触发器后焦点保留。未新增共享文件。
- **大文件拆分。** 原路径都保留原有的全部导出（转出），导入方无需改动；新文件登记在所属插件的 `manifest.json` 与 `ts/catalog/<id>.json`。
  - `plugins/providers/index.tsx` 1,330 → 370 行：`providerDraft.ts`（常量、草稿与校验）、`ProviderPanels.tsx`、`ProviderEditor.tsx`，以及从编辑器中分出的 `ProviderCompatibilitySettings.tsx`（API 兼容设置与诊断）和 `ProviderLightweightAdvanced.tsx`（轻量高级选项）。这两块原是编辑器内联 JSX，现在是接收显式 props 的组件，`advancedOpen` 状态仍在编辑器里。
  - `plugins/sessions/XuenessWorkbenchView.tsx` 1,175 → 358 行（`Composer`）：事件处理拆成工厂函数（发送、按键、编辑、附件、草稿操作），副作用拆成自定义 hook（加号菜单、上传同步、窗口 Esc、输入框自适应高度），界面片段拆成无状态组件（建议列表、上下文标签、状态提示、输入面、加号菜单、发送按钮），共 17 个模块，函数体按原样移动。
  - `plugins/sessions/XuenessComposerToolbar.tsx` 861 → 270 行：`composerModelCatalog.ts`、`ComposerModelDetailCard.tsx`、`ComposerModelMenu.tsx`、`ComposerModeControls.tsx`。
  - 拆分后用 TypeScript 检查器比对了原文件与新模块引用的浏览器全局（`document`、`window`、`requestAnimationFrame` 等）：次数一致，没有新出现的全局名，即没有被搬走的闭包变量意外落到同名全局上。
- **行数门禁。** 移除 `providers/index.tsx`、`XuenessWorkbenchView.tsx`、`XuenessComposerToolbar.tsx` 的基线，以及早已过时的 `LightweightWorkbench.tsx`（基线 1,255，实际 252）；`XuenessTaskList` 635、`ZCodeConversation` 698、`SubagentSidePane` 647、`xuenessApi` 593 按实际下调。基线从 16 项减到 12 项，最大的前端文件现为 `ZCodeConversation.tsx`（698 行）。

**测量**（同上，gzip 估算）：

| 启动图 | 第一轮之后 | 第二轮之后 | 相对最初 |
|---|---|---|---|
| JS（gzip） | 302,717 B | 279,311 B（−7.7%） | 361,556 → 279,311（−22.7%） |
| 合计 | 356,264 B | 332,858 B | 415,091 → 332,858（−19.8%） |
| 启动文件 | 9 个 | 7 个（`radix-vendor` 21,162 B 与 `Combination` 4,899 B 移出） | 11 → 7 |
| `App` 块 | 646,353 B / 203,604 B gzip | 655,875 B / 206,295 B gzip | |

`App` 块变大约 9.5 KB（gzip 2.7 KB）：`Composer` 拆成组件后多了 props 传递和组件边界，这是拆分的代价，已计入上面的净值。

**验收**：`check:plugins`、`npm --prefix ts run check`、`webapp typecheck`、`webapp build` 通过；私有验证库（`xueness-private-tests`）的 overlay 测试新增选择器延后加载用例（`select-deferred.test.ts`，验证占位触发器与 Radix 触发器结构一致、隐藏表单值、构建后的启动图不含 `markdown-vendor`、`markdownRenderer`、`radix-vendor`、`WorkbenchSettingsPanel`；最后一项在改动前的构建上按预期失败），连同第一轮共 15 项全部通过。真实构建在隔离状态目录、本机模拟模型下检查：Radix 在 `App` 之后约 110–145ms 加载，选择器随后变为 Radix 实现；视图切换选择器打开 12 个选项，选择后切换视图、菜单关闭、焦点回到触发器；输入框 `/` 建议、方向键高亮与 `aria-activedescendant`、Esc 关闭；接受 `/workflow` 打开工作流面板；加号菜单与模型菜单打开后焦点在菜单内、Esc 关闭并回到按钮；发送后 Markdown 回答正常渲染；供应商编辑器的 API 兼容设置与轻量高级选项正常渲染，编辑字段后草稿更新、保存与恢复按钮变为可用。没有控制台错误。轻量高级选项的 `<details>` 展开没能在 1024×768 视口里用鼠标点到（外层面板裁切，与本轮改动无关），只验证了内容和编辑。桌面应用用 `--quit` 正常退出后由 `Start-Xueness-Desktop.cmd` 重新启动，应用缓存中出现第二轮构建的入口与 `App` 块，随后才是 `radix-vendor`。

## 2026-11-19 前端优化：数据层拆分与启动包瘦身

接着 11-06（层叠层）与 11-07（工作台容器拆分）继续：拆开剩下最大的前端模块，并把首屏用不到的代码移出启动包。界面、功能、权限与插件开关不变。

- **会话数据层拆分。** `xuenessWorkbench.ts`（1,585 行有效代码，前端最大的文件）拆成 sessions 插件内的 11 个模块：`workbenchTypes`（类型）、`sessionPayloadParsers`（严格解析）、`timelineRowSharing`（轮询结构共享）、`sessionHttp`（同源请求与 CSRF）、`startupCommandHandle`（命令客户端懒加载替身）、`sessionReadApi`、`sessionWriteApi`、`sessionForkApi`、`conversationShareApi`、`timelineProjection`（事件与日志投影）、`fileChanges`。`xuenessWorkbench.ts` 保留为 29 行的转出口，导出的名称与签名不变（冻结契约），现有 70 多处导入无需改动。分享接口只被懒加载的分享视图使用，现在随这些视图加载。`queueApi.ts` 与 `sessionsIndex.ts` 改为直接导入具体模块，不再绕回转出口形成循环。`cancelQueuedTurn` 对 `queueApi` 的动态导入改为静态导入：该模块本来就在启动包里，动态导入不起作用，构建因此一直提示混合导入。
- **Markdown 解析器移出启动包。** react-markdown + GFM（`markdown-vendor` 与其依赖块）原先随 `XuenessShell.tsx` 进入启动包。解析与渲染（组件映射、代码块、URL 白名单、内容缓存）移到 `plugins/sessions/markdownRenderer.tsx`；`SimpleMarkdown` 在解析器就绪前用同一容器显示纯文本（`data-md-pending`，保留换行），就绪后渲染 Markdown。外壳在首次绘制之后（首个 passive effect）即开始加载该模块，与首批会话读取并行，所以打开会话时通常已经就绪。最初用 `requestIdleCallback` 预取，实测启动繁忙时空闲回调约 500ms 才触发，直接打开会话链接时对话数据（580ms）先于解析器（612ms）到达，因此改为首次绘制后立即加载。`cachedMarkdownElements` 与 `MARKDOWN_ELEMENT_CACHE_LIMIT` 现在从 `markdownRenderer.tsx` 导出；同步渲染 `SimpleMarkdown` 的测试需先 `await loadMarkdownRenderer()`。
- **设置面板懒加载。** `WorkbenchSettingsPanel` 与其它面板视图一样在面板的 Suspense 内懒加载；它不导入样式表，层叠顺序不受影响。
- **行数门禁。** `xuenessWorkbench.ts` 与 `XuenessShell.tsx`（现 368 行）都已低于 400 行，从基线中移除；容器上限按实际降为 532。新模块全部登记在 sessions 插件的 `manifest.json` 与 `ts/catalog/sessions.json`，未扩大 `SHARED_FRONTEND`。

**测量**（`tools/check_frontend_bundle.mjs`，gzip 估算，不是网络或运行时测量；前后两次构建都来自同一份源码树，只差本轮改动）：

| 启动图 | 之前 | 之后 |
|---|---|---|
| JS（gzip） | 361,556 B | 302,717 B（−58,839，−16.3%） |
| CSS（gzip，含较大的外观） | 53,535 B | 53,547 B（+12，挂起态的一条规则） |
| 合计 | 415,091 B | 356,264 B（−14.2%） |
| 启动 JS/CSS 文件 | 11 个 | 9 个（`markdown-vendor` 45,804 B 与其依赖块 7,928 B 移到首次绘制之后） |
| `App` 块 | 663,858 B / 208,676 B gzip | 646,353 B / 203,604 B gzip |

全部 JS 的总量基本不变（代码是挪后加载，不是删除）。构建警告从两条减为一条：混合静态/动态导入的提示消失；超过 500 kB 的提示仍在（PPTX 渲染器、wasm、shiki 的 cpp 语法和 `App` 块）。

**验收**：`npm --prefix ts run check:plugins`、`npm --prefix ts run check`、`webapp typecheck`、`webapp build`（设计门禁与启动包预算）通过；私有验证库（`xueness-private-tests`）的 overlay 测试新增工作台数据层用例（`workbench-data-layer.test.ts`，12 项：转出口导出集合与拆分前一致、投影/结构共享/文件变更/命令行格式化、CSRF 变更请求、Markdown 挂起态与就绪后的 GFM 表格、代码块、URL 白名单），全部通过。真实构建在隔离状态目录中用本机模拟模型（只回答 Markdown，不调用工具）检查：起始页无控制台错误；设置面板在打开时才请求自己的块；流式回答渲染出标题、列表、表格、高亮代码块，`javascript:` 链接降为纯文本；直接打开会话链接时解析器块约 160ms 到达、对话数据约 920ms 到达，没有残留的纯文本挂起态；分享对话框通过新的分享接口模块读取预览。之后用工作区的 `Start-Xueness-Desktop.cmd` 启动桌面应用，其后端以 `--assets xueness\webapp\dist` 运行，应用自己的 Chromium 缓存中出现新构建的入口与 `App` 块，没有旧构建的文件名。

## 2026-11-13 记忆之海

- 记忆面板换成「记忆之海」（`webapp/src/plugins/memory/MemoryOcean.tsx`）：一张全幅 Canvas 星图。说明见 [记忆之海](xueness-memory-ocean.md)。
- 画布始终是夜色的海，只有气氛随外观变化（经典：冷色深海；纸感：暖色墨蓝，`oceanPalette.ts`）。直接画在海面上的文字用固定浅色；卡片、抽屉、对话框和按钮用应用 token，跟随浅色/深色主题。浮在海面上的按钮按下时用实色表面加强调色描边，不用主题里半透明的 active 底色（在浅色主题中它会在深色海面上消失）。
- 渲染分层：`oceanAmbient.ts`（海水背景、焦散光网、光柱、失焦光斑、浮游微粒、海雪、气泡、水面、提灯）、`oceanCharts.ts`（星云、星图边界、星座名称、互不重叠的标签）、`oceanLinks.ts`（按颜色对、关系笔触和强度分批的连线，彗星光流）、`oceanDraw.ts`（星光）、`oceanBloom.ts`（辉光），`oceanScene.ts` 只负责调度、相机和交互。布局（`oceanLayout.ts`）是网格分桶的力导向模拟，起始位置由 id 哈希决定，刷新时保留已有位置，静止后（若用户未操作）重新取景，取景避开顶部工具栏。动画时钟按真实时间推进（单帧最多 0.25 秒），页面隐藏时停止；帧开销持续超过 18ms 时降级。
- 2026-11-13 星光重做（用户反馈「光晕廉价」）：原来每颗星是一张饱和的径向渐变贴图叠加，像彩灯。现在星体按光学点扩散函数逐像素生成（高斯核心 + Moffat 内晕 + 极淡外晕，中心近白），辉光改为四分之一分辨率光缓冲经三档模糊后以 screen 混合叠回；辉光强度随重要程度变化，低重要度只是清晰的小点；星芒改为发丝细线，光环改为模糊后的光晕；配色改为更柔和的星光色调。
- 动效：开场下潜、光点摆动与轻微闪烁、选中时连线上的彗星光流与邻居标签、搜索命中与选中的声呐光环、召回光环与沿线光点、新记忆升起绽放、点击涟漪、气泡上浮破开、相机缓动与拖动惯性。减少动效时布局直接静止，只在操作时重绘；CSS 入场动画由全局 reduced-motion 层停止。
- 纸感外观的侧栏原来没有记忆入口（只有经典外观的图标栏有），现在侧栏有「记忆之海」。
- 验收：构建产物中以 1440×900 视口检查了纸感浅色与经典深色、搜索与列表、详情卡、新增对话框、减少动效（画面 2.5 秒内不变，关闭后恢复动画）。

## 2026-11-08 插件界面共用基础

逐个打磨原生插件之前，先统一它们共用的部分。插件的功能、开关和权限不变。

- 设置页只有一个标题。插件面板放进已经显示标题的设置页时传入 `embedded`，只保留说明和操作按钮：自动化、扩展市场、应用更新、诊断与维护、插件管理（功能模块与插件页）。工作区设置的「工作区设置」小标题只在选择工作区对话框中显示；在设置页中「默认工作区」按分组标题的字号显示。功能模块与插件页展示同一份目录，共用宽版目录布局。
- 资源列表（技能、命令、MCP、钩子）：行样式按现在的类名 `xn-resource-item` 编写，开关、状态与删除按钮回到行的右侧。原先的样式仍写给旧类名 `xn-cap-item`，导致开关落到图标下方（上游即如此）。
- 技能列表：随 Xueness 提供的内置技能（`source: "bundled"`）折叠为「官方内置技能」一组，默认收起，只占一行，显示数量与已启用数；展开后每项显示完整说明，可逐个启用或停用。搜索时该组自动展开，匹配项不会被藏起来；用户自己的技能仍排在前面。分组归技能插件所有（`SkillsSection`），共用资源区块只提供 `footer` 插槽和 `totalCount`，并导出行组件 `CapabilityItemRow`。
- 浏览器面板（`plugins/browser/BrowserPanel.tsx`、`BrowserInspector.tsx`、`browserPaneModel.ts`、`browser-pane.css`）重做为浏览器窗口的形态：标签栏（最多 8 个，显示加载与待批准状态）、带锁形图标的地址栏（输入 `example.com` 自动补全 `https://`，Ctrl+L 聚焦）、重新加载、截图和检查器开关；截图显示在点阵画布上，可在适应宽度与实际大小之间切换，加载时有进度条，页面变化后提示重新截图。批准模型不变：每个操作（包括截图）仍逐次批准，但批准条用文字说明要做的事（点击时写出所选元素的角色和名称）、区分只读与会向网站发送请求的操作，确切批准内容可展开查看，Enter 批准、Esc 取消。开启「页面变化后请求截图」时，导航、点击、填写成功后会自动发起一次截图请求，仍需批准。检查器有三页：元素（把无障碍快照解析成可筛选的元素列表，点选即填入目标，再点击或填写；点击或填写后提示元素可能失效）、文字（页面文字与链接，HTTPS 链接可直接打开）、记录（本标签页请求、批准、完成、失败和取消的操作）。worker 返回的英文错误改为说明原因和下一步的中文提示。`bridge.mjs` 只放行自己的固定拒绝原因（非公网 HTTPS、页面不可用、截图超限等），新增 `fakeip DNS answer blocked`：代理处于 FakeIP 模式、系统 DNS 只返回 198.18.0.0/15 时会说明原因，不再显示笼统的失败（2026-12-27 起，公网域名的 https 网页直接放行，见[浏览器工具](xueness-browser-tools.md)）；Playwright 超时报告为 `page load timed out`；驱动或页面抛出的其他错误仍统一为 `browser action failed`，以免带出页面内容或路径。地址栏在导航被拒绝、失败或取消批准后恢复为当前页面地址。端到端验收使用 Playwright 1.65（安装在临时目录，通过 `XUENESS_DESKTOP_PLAYWRIGHT` 指向）和本机 Edge，覆盖新建标签页、导航、截图、读取元素、点击、文字、记录、私网与 FakeIP 拒绝以及关闭标签页。会话时间线中的浏览器工具结果仍不内联截图。
- DeepSeek Harness 扩展包库（设置 → 扩展与维护 → DeepSeek Harness，插件生效时显示）：可以选择一个文件夹，也可以只选清单文件，导入其他作者制作的声明式 DSH 扩展包。支持两种格式：`deepseek-harness.json`，或带 `xuenessHarness` 块的 `package.json`；同时有两者时与加载器一样优先使用后者。浏览器读取所选文件，只把清单和清单 `skills[].path` 引用的文本文件发给服务器。服务器用加载器现有的校验规则检查（`ts/plugins/deepseek_harness/src/library.ts`），先给出预览：声明的工具、钩子、校验命令、技能、提示模板，以及缺少的技能文件、会替换的旧版本和与已导入扩展的冲突。确认后把清单与技能文件复制到状态目录的 `deepseek-harness/library/<id>/` 并挂载；失败时不留下任何改动。库中每个扩展包显示检查结果（SDK 版本、本地副本、清单是否变化、技能文件是否齐全），可以移除。安全边界不变：不运行包内任何代码，声明的校验命令和钩子只列出、不执行；没有 `xuenessHarness` 块、需要运行自身代码的 `package.json` 会被拒绝并说明原因；路径不能跳出包目录。服务器不会主动下载扩展包，来自 GitHub 的扩展需要先下载到本机再选择。接口为 `/api/deepseek_harness`（列表、预览、导入、移除），校验结果包括拒绝都以 200 和 `ok` 字段返回，以便页面显示原因和逐条问题。导入的扩展目前只登记、展示和检查，还没有接入运行。（2026-11-12 补记：这个页面和接口已由通用的「扩展包导入」取代，这种声明式格式也已停止导入，见 `docs/DEEPSEEK-HARNESS-GUIDE.md`。）
- 空态：`ui/primitives` 的 `EmptyState` 增加可选的 `icon`、`action`、`tone="error"` 与 `compact`，原有调用不变。资源列表的空态改用它，并说明这类资源的用途，不再只显示「暂无配置」。
- 控件：网络搜索的两个下拉框改用共用的 `ui/Select`；未单独设置样式的原生复选框、单选框和滑块使用外观的主色（`accent-color`）。
- 图表颜色：`tokens.css` 为经典 / 纸感 × 浅色 / 深色各定义 `--xn-chart-1…8`（第 8 个为中性的「其他」）和热力色 `--xn-chart-heat`（经典为前景色，纸感为品牌赭色）。用量的热力图、柱状图和模型颜色，以及上下文透镜的各个分类都改用这些变量。模型颜色仍按模型名哈希保持稳定，但只在调色板内取色；上下文透镜保留上游的分类配对。经典外观原来单独覆盖热力图的四条规则已删除，效果由变量提供。

**验收**：`npm --prefix ts run check`、`webapp typecheck`、`webapp build`（设计门禁与启动包预算）通过；启动 CSS 为 52,967 B gzip（此前 52,703 B）。在隔离状态目录、本机模拟模型下，对改动涉及的设置页与上下文透镜做了离屏截图检查，覆盖纸感浅色、经典浅色和纸感深色。逐个插件的打磨（诊断仍显示原始 JSON、子代理的错误信息、Git 与文件面板的空态等）留到后续按插件进行。

## 2026-11-07 工作台容器拆分

`XuenessWorkbenchContainer.tsx` 从 3,012 行有效代码拆成各插件自己的 hook 与视图组件；容器只保留面板 / 会话导航与前进后退历史、插件视图挂载表和外壳布局（539 行）。行为与界面不变。

- sessions：`useWorkbenchSessionData`（侧栏列表、当前会话快照、更早分页、推送 / 轮询，effect 顺序不变）、`useSessionRunActions`、`useSessionSend`、`useSessionQueueActions`、`useSessionListActions`、`useComposerCatalog`（运行选项、工作区目录、斜杠命令）、`useWorkspaceSelection`、`usePrimaryPaneSelection`、`workbenchSessionState`、`workbenchDrafts`；视图 `WorkbenchConversation`（对话与起始页）、`WorkbenchComposerControls`、`WorkbenchSessionHeader`、`WorkbenchSidebar`。命令面板、分叉和侧面板绑定的状态放在 `CommandPalette.tsx`、`primaryForkCommand.ts`、`paneSidePanelBinding.ts` 中。
- settings：`useWorkbenchSettings`（设置读写队列与文档级外观效果）、`WorkbenchSettingsPanel`、`workbenchSettingsViews`（设置分区与工作台面板共用的懒加载视图，只声明一次，避免同一视图第二次挂起）；全局快捷键 `useWorkbenchGlobalShortcuts` 在 `workbenchShortcutActions.ts`。
- files：`useWorkbenchFiles`；providers：`useDefaultModelSelection`、`useLightweightWorkbench`。
- 共享内核（未扩大 `SHARED_FRONTEND`）：插件目录 `usePluginCatalog` 在 `XuenessPluginManager.tsx`，能力面板 `useCapabilitySections` 与 `WorkbenchPanel` 在 `xuenessPluginRegistry.ts`，面板数据加载 `usePanelResource` 在 `plugins/shared.tsx`。
- 同一层叠层内后出现的样式表在同等权重下获胜，因此容器顶部按原顺序显式导入它所挂载组件的样式表，打包后的 CSS 与拆分前逐字节相同。
- 新文件均登记在所属插件的 `manifest.json` 与 `ts/catalog/<id>.json` 的 `frontendModules`；容器行数上限从 3018 降到 539。

**验收**：`npm --prefix ts run check`、`webapp typecheck`、`webapp build`（设计门禁与启动包预算）通过。在隔离状态目录、本机模拟模型下，起始页、展开工作记录的对话、Ctrl+K 面板与设置 → 外观在经典 / 纸感 × 浅色 / 深色、1440×900 离屏截图，拆分前后各三轮：除标题栏「分屏组」数量（3 或 4，取决于启动时序，拆分前后的构建交替运行时两种结果都会出现）外，截图逐像素一致，全部元素的计算样式一致。

## 2026-11-06 样式层叠层（cascade layers）

样式表之间的优先级改由显式层叠层决定，不再依赖加载顺序或选择器权重；界面表现不变。

- 层序在 `webapp/src/styles/layers.css` 中声明一次：`reduced-motion, tokens, base, components, plugins, motion, appearance`。`vite.config.ts` 把它作为 `index.html` 与 `tray.html` 的第一个 `<style>` 内联，先于外观 `<link>` 与各个 chunk，因此懒加载的样式无法再覆盖后面的层，`main.tsx` 也不再需要把 `#xn-appearance` 挪到最后。
- 归属：`tokens.css` → tokens；`styles.css`（及 `index.html`、`App.tsx` 的内联样式）→ base；`styles/*.css`、`ui/*.css` → components；`plugins/**` 下的样式 → plugins；`motion.css` → motion；两套外观 → appearance。新样式表必须包在其中一层里，未分层的规则会压过所有层。
- 动效：减少动效的覆盖放在最前面的 `reduced-motion` 层——层与层之间 `!important` 的顺序相反，最早的层获胜，所以它压过任何组件自己的 `!important`；原先 `styles.css`、`workbench`、资源面板里重复的减少动效块已合并进来。`motion` 在 `appearance` 之前，因为两套外观会调整自己的过渡。
- 历史补丁文件已并入所补的组件：`parity-final.css`、`batch10.css` 拆分并入 `styles.css`、`workbench.css`、`conversation.css`、`settings.css`、`browser.css` 等并删除；`workbench-refresh.css`、`conversation-refresh.css` 更名为组件文件 `workbench.css`、`conversation.css`；`task-list-parity.css`、`model-parity.css`、`resources-parity.css` 分别成为 `plugins/sessions/task-list.css`、`styles/provider-settings.css`、`styles/capabilities.css`。被同一文件中后续同名规则完全覆盖的声明已删除。
- 原本靠更高权重压过外观的少数组件规则，在外观层顶部用 `revert-layer` 保留原值；Claudex 审批卡片不再需要 `!important`。

## 2026-11-05 动效系统与外观深化

以 ZCode 式经典布局与 Codex 式纸感外观为基线，本轮补上两者都没有的“时间维度”：让状态变化可被看见，同时不增加任何能力或权限面。全部改动只影响表现；功能、权限、插件开关和请求均不变。

**动效系统**（`webapp/src/styles/motion.css`，`tokens.css` 新增 `--dur-*`、`--ease-*`、`--stagger`）

- 原则：动效解释状态而非装饰；入场 220–420ms、expo-out，退出更快；只动 opacity / translate / scale / clip-path，不触发重排。入场一律 `animation-fill-mode: backwards`——`both` 会让结束后的变换动画继续形成层叠上下文，把输入框菜单压到起始卡片下面。
- 浮层：菜单与弹出层从触发点展开（输入框菜单向上），对话框遮罩淡入、面板自下方落定。
- 会话：切换会话时时间线入场（视口按会话 id 重挂载）；只有最新一轮动画，历史滚动不抖动；工作记录逐步出现，展开已完成记录时有上限的级联；折叠内容从摘要处展开，箭头用弹簧曲线旋转。
- 进行中：当前活动（正在处理 / 工作中 / 思考中 / 正在执行的工具）文字微光扫过并带脉冲点；流式回答末尾有呼吸的墨点；运行中输入框边缘有一个沿圆周移动的光点（`--xn-aurora-color` 由外观决定）；侧栏运行中的会话显示轨道指示。
- 反馈：复制成功的对勾弹出、按钮按下回弹、发送 / 停止按钮形变、回到底部按钮在有新内容时带提示点；加载界面前 180ms 不显示，避免闪烁。
- 视图过渡：浅色 / 深色从刚点击的位置圆形展开；切换外观淡入淡出；收起 / 展开侧栏时侧栏与工作区在宽度间变形（`SessionMotion.runViewTransition`，`html[data-xn-vt]` 限定参与元素）。启动时应用主题不会播放。
- 滚动驱动：对话标题栏只有在内容滚到其下方时才出现分隔阴影（`animation-timeline`，不支持时保留原分隔线）。
- 可控：系统“减少动态效果”与设置 → 外观 →“减少动效”（`reduceMotion`，启动前即生效）都会停止全部装饰性动画。

**外观深化**

- 纸感：纸面与桌面共享极淡的纤维纹理；选中文字与查找命中呈荧光笔效果；输入框是落在纸上的卡片，聚焦时边缘变暖；工作记录变成笔记本页边线，每一步一个墨点（等待空心、完成实心、失败红圈、运行中脉冲）；当前会话左侧一道墨线；起始问候下方手写笔画从左到右画出。修正了宽窗口下纸感起始页输入框与快捷入口未居中的问题。
- 经典（Superposition）：工作步骤是“概率节点”——运行中虚线波纹、观测后坍缩为实心墨点；进行中的轨迹线加深；用户消息成为带阴影的纸条；当前会话边缘的墨色刻度；起始卡片由虚线邀请在悬停时变实。
- 两种外观共用：命令面板改为大号搜索行、列表式选项与强调边标记；设置中的外观选择改为按各自真实配色绘制的工作台缩略图。

**会话体验**：运行中的工作状态显示实时计时（`LiveElapsed`，`aria-hidden`，避免读屏每秒播报）。

**验收**：`check:plugins`、`check:lines`、`check:design`（对比度 ≥ 4.71:1）、`webapp typecheck`、`webapp build` 与启动包预算通过。使用本机 OpenAI 兼容模拟模型（不调用任何真实或收费模型）在隔离状态目录中走完整会话：推理、工具调用、批准、失败步骤、流式回答，并在经典 / 纸感 × 浅色 / 深色下离屏截图核对；视图过渡用生命周期计时核对（更新 39ms、结束约 670ms 后清除标记）。

> 当前目标已按用户最新要求调整为：除 Xueness 品牌外，详细对照 ZCode v3.14.3 的前端布局、设置和交互。最新实现、实测与剩余差异见 [2026-10-01 对照记录](https://github.com/xuediner-source/xueness-private-tests/blob/main/archive/project/docs/zcode-ui-parity-2026-10-01.md)。公开离线入口和旧外壳已经移除；下文仅保留第二十二批的历史设计和验证记录，其中 Codex 风格、252px 侧栏及离线演示均不是当前设计目标。

2026-09-30，第二十二批。功能继续参考 ZCode；界面按用户授权采用 Codex 式的简洁工作台方向。这里是 Xueness 自己的设计实现，不声称使用了 Codex 内部组件或官方设计 token。

## 设计方向

中性色作为画布、导航和主要操作的基础，颜色用于成功、警告与错误。文字、间距和轻边界区分层级；对话正文和输入区是视觉中心。辅助模块沿用统一工具栏和页面宽度。

- **主框架**：252px 侧栏、顶部轻量品牌与收起按钮、紧凑任务列表与底部常用入口。桌面可收起侧栏；窄屏使用遮罩抽屉，支持焦点约束、Escape、遮罩关闭、导航后关闭和焦点恢复。
- **空态与对话**：移除大水印，缩短空态说明，保留真实模型/离线模式的信息。空态同样可从视图选择器进入插件、自动化、市场和诊断。对话头保留视图切换与刷新，置顶、重命名和删除收进可键盘操作的更多菜单。
- **输入**：文本区随内容增高，输入辅助与运行选项分组，保留真实的 `/` 命令与 `@` 文件候选、Enter 发送、Shift+Enter 换行。发送仍调用原有处理器；没有新增装饰性假按钮。
- **时间线**：用户消息用轻量气泡，助手回答以正文呈现，工具调用采用紧凑步骤行；长参数与错误支持展开。持久模型文本、中断提示和逐调用批准流程继续保留。
- **插件**：26 个模块以紧凑列表呈现，支持名称/ID/依赖搜索，以及全部、生效、禁用、依赖阻塞筛选。开关区分 enabled 与 effective，配置错误与失败反馈继续来自后端。
- **一致性**：浅色、深色、中英与移动布局共用同一组本地 token。保留清晰的键盘焦点；遵循 reduced-motion。数据加载错误提供重新加载入口，成功加载清除对应错误。

## 实现入口

- `webapp/src/styles/tokens.css`：本地中性色与语义色。
- `webapp/src/styles/workbench.css`：框架、导航、工具栏、页面与窄屏布局。
- `webapp/src/styles/conversation.css`：输入区、文字和工具步骤。
- `webapp/src/XuenessShell.tsx`：桌面/移动侧栏与焦点生命周期。
- `webapp/src/XuenessWorkbenchContainer.tsx`：真实入口、加载恢复和插件受控视图；状态与动作在各插件的 hook 中（见 2026-11-07）。
- `webapp/src/XuenessPluginManager.tsx`：搜索、状态筛选与模块开关。

所有业务仍由可信插件注册表和服务器权限控制。视觉更改没有移除审批，也不会授权真实模型或外部连接。

## 验收

前端 239 项测试、TypeScript 类型检查、Vite 构建与两个 golden 协议校验通过。构建仍提示已有的大 chunk 和部分模块同时静态/动态引用。本轮不修改后端；此前的 961 项 Python 回归记录见 [插件架构说明](xueness-plugin-architecture.md)。

最终浏览器验收使用最新构建、独立临时工作区和本机后端，关闭真实模型并阻断外部请求。以下交互已通过：

- 空态进入自动化、插件市场和诊断；桌面侧栏收起/展开（252 → 0 → 252px）；中英与浅色/深色切换。
- 插件搜索与禁用筛选；开关关闭与恢复均得到 POST 200，并通过后续 GET 确认 enabled/effective 状态。
- 离线演示产生真实的工具审批时间线；批准后重试完成临时文件的写入、读取和完成事件。
- 长错误摘要在展开时仍可见，鼠标和键盘可重复开合；更多菜单 Escape 关闭并恢复焦点。
- Shift+Enter 换行与 Enter 发送；输入区随宽度重新计算高度（桌面 113px → 320px 窄屏 280px → 桌面 113px）。
- 移动抽屉初始焦点、12 次 Tab 焦点约束、Escape 回焦、遮罩关闭、选择任务后关闭并恢复主内容焦点；320/390px 会话与插件页面无水平溢出。
- 注入一次会话列表 503 后显示重新加载，重试成功后提示清除。除这次刻意注入的失败外，没有页面异常、后端异常或外部网络请求。

长错误用浏览器响应中的明确 QA fixture 验证，长参数只修改临时日志，不代表真实模型发生错误。手机头部的自动几何断言选中了已隐藏的图标，未将该测量作为验收依据；人工检查最终截图确认菜单按钮与标题没有重叠。本轮没有验证真实模型服务或外部连接。

最终截图：

- 桌面首页
- 浅色会话 · 深色会话与 QA 错误摘要
- 插件桌面列表 · 插件窄屏列表
- 移动会话 · 移动抽屉
- 长错误展开

临时后端、浏览器与隔离状态已清理。此次并行实现和审查的子代理使用 GPT-6Luna，推理等级 MAX。
