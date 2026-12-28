# 浏览器工具

「浏览器」插件（`browser`，默认关闭）为模型与侧边栏提供多标签持久 Chrome/Edge 自动化能力：在 Xueness 桌面端（Electron）检测到回环内置浏览器桥（`XUENESS_IAB_URL` / `XUENESS_IAB_TOKEN`）时，工具与标签 API 直接路由到 Electron 实时原生 `WebContentsView`（与用户所见页面零延迟共享状态）；在非桌面端或 IAB 不可用时透明回退到独立 Playwright 持久工作进程，并内置父进程退出看门狗与进程树清理防止孤儿浏览器残留。每次工具调用仍经由精确批准（`exec` 门），浏览器资料使用按状态目录隔离的持久化目录，见 [浏览器资料](xueness-browser-profiles.md)。

## 默认网络与隐私边界

- 默认仅允许公网 `https://`（每个请求校验证书/端口与 DNS 解析，拒绝内网与回环）。
- **FakeIP 代理**（Clash 等的 TUN/FakeIP 模式）：系统 DNS 把所有域名都解析成代理自己的 `198.18.x.x`，真正的连接由代理去做。从 2026-12-27 起（项目所有者决定），公网域名的 https 网页在这种情况下直接能打开，不用改设置：证书仍必须属于这个域名。没有加密的 http、直接写 `198.18.x.x` 的网址，以及内网名字（`.local`、`.lan`、`.internal`、`.corp` 等，或没有点的名字）仍要先打开下面的开关。
- **浏览器运行策略**（`设置 → 浏览器` -> `GET/POST /api/browser/settings`，按 `<stateDir>/browser-settings.json` 持久化，默认全关；桌面版自带的浏览器读同一个文件。0.2.9 和更早的桌面版去错了文件夹，这些设置都不起作用）：
  - `headed`：切换有头浏览器窗口或无头后台运行；
  - `allowLocalhost`：显式放行本机开发服务（`http://localhost`、`127.0.0.1`、`::1`）；其它私网/LAN IP 仍保持禁止；
  - `allowProxyFakeIp`：在 TUN/FakeIP 代理下再放行没有加密的 http 网页、内网名字和 `198.18.0.0/15` 的地址。没开启而碰到这几种时，工具会说明重试没有用，并给出两个由用户决定的办法：打开这个开关（命令行用户在状态目录的 `browser-settings.json` 里写 `"allowProxyFakeIp": true`），或让代理返回真实地址；
  - `allowEvaluate`：显式开启后才允许 `browser_evaluate` 在页面上下文执行受控 JS 表达式（默认拒绝）。

## 浏览器组件的位置

桌面端会指明自带的 Playwright 组件。从命令行启动时按顺序自动查找：环境变量 `XUENESS_DESKTOP_PLAYWRIGHT`、源码目录的 `webapp/node_modules`、安装包的 `browser-runtime/node_modules`、本地构建对应的 `webapp/node_modules`；不会加载这些位置以外的组件。都没有时报 `driver_missing`，没有 Chrome 或 Edge 时报 `browser_missing`，并说明怎么处理。

## 工具清单（24 个）

| 工具 | 作用 |
|---|---|
| `browser_navigate` | 打开允许的 URL，等待页面稳定并捕获遥测、新开弹窗标签与带 ref 的快照 |
| `browser_navigate_back` | 当前标签页后退 |
| `browser_navigate_forward` | 当前标签页前进 |
| `browser_reload` | 刷新当前标签页（`ignoreCache: true` 时经 CDP `Page.reload` 跳过缓存硬刷新） |
| `browser_tabs` | 管理多个浏览器标签页（`list` / `new` / `select` / `close`，上限 8 个；页面 `window.open` / `target=_blank` 弹窗自动捕获入列） |
| `browser_snapshot` | 无障碍树快照：角色、名字、ref（如 `e12`）、字段值、勾选/选中状态与链接目标；`interactive: true` 仅列可交互控件与标题，`ref` 限子树；自动折叠冗余空容器并支持开放 Shadow DOM 与同源 iframe |
| `browser_find` | 按关键词搜索无障碍树返回匹配控件与 ref |
| `browser_inspect` | 读取页面可见文字（前 16 000 字）和前 40 个链接（含开放 Shadow DOM 与同源 iframe） |
| `browser_click` | 按 ref、选择器或视口坐标 `(x, y)` 点击（支持 `button`、`clickCount`、修饰键） |
| `browser_hover` | 按 ref、选择器或坐标悬停触发悬浮菜单或提示 |
| `browser_scroll` | 滚屏或滚动指定可滚动控件（支持 `direction` + `amount`、`deltaX`/`deltaY` 或 `scrollIntoView`） |
| `browser_drag` | 从起点 ref/选择器/坐标拖拽到目标 ref/选择器/坐标 |
| `browser_fill` | 替换输入框内容（`submit: true` 可提交）；拒绝密码/OTP/卡号等凭据字段 |
| `browser_type` | 逐键顺序输入（支持 `clear`、`delayMs`、`submit`）；无论是否指定目标均校验凭据字段与当前焦点 |
| `browser_fill_form` | 单次批准批量填写多个文本框、复选/单选或下拉框；拒绝凭据字段 |
| `browser_select_option` | 按标签或值选择下拉选项 |
| `browser_press_key` | 按键或组合键（`Control+`/`Shift+`/`Alt+`/`Meta+` + 按键名）；目标或当前焦点为凭据字段时拒绝模型按键 |
| `browser_dialog` | 处理阻塞页面的 `alert` / `confirm` / `prompt` 对话框（`accept` / `dismiss` 及可选 `promptText`） |
| `browser_upload` | 向文件输入框设置当前工作区内经校验的常规文件路径（拒绝工作区外路径与符号链接） |
| `browser_resize` | 调整活动标签页视口大小（`320..3840` × `320..2160`） |
| `browser_wait_for` | 等待文字出现/消失、控件显示/隐藏、URL 匹配或指定秒数（最多 20 秒） |
| `browser_diagnostics` | 读取控制台输出、未捕获页面异常、网络请求状态码/耗时与下载文件记录 |
| `browser_evaluate` | 在页面中执行有界 JS 表达式（仅在设置明确启用 `allowEvaluate` 后可用） |
| `browser_screenshot` | 截取视口、整页（`fullPage: true`）、指定元素（`ref`/`selector`），或叠加 Set-of-Mark 元素数字角标（`annotate: true`）；自适应 PNG/JPEG 输出并限 900 KB |

## 怎样算打开成功

打开了网页不等于网页正常。模型用 `browser_navigate`、后退、前进或刷新打开网页时，结果会带上实际状态：

- `HTTP:` 一行写状态码；中间有跳转时，写明从哪个状态跳来、最后停在哪里。
- **状态码 400 及以上算失败**（404、500，或跳转后落在 404），错误码 `page_failed`。
- **本机网页**（`localhost`、`127.0.0.1`、`::1`）还会检查页面自己的错误：有未捕获的脚本错误，或脚本、样式没有加载成功，也算失败。这类网页多半是正在开发的项目，页面打得开但脚本报错，就是还没做好。
- **公网网页**有脚本错误很常见，所以只写在 `Page check:` 一行里，不算失败。
- 失败时仍会给出页面标题和快照，模型可以据此找原因。

网页根本没打开时，会说明原因和下一步，不再只写「browser action failed」：这个地址上没有程序在应答、找不到这个主机名、网站一直在跳转、证书无效、对方断开了连接、代理没有放行、超时。

点击、按键和填写之后，如果页面跳走了，结果写新页面的状态。`browser_screenshot` 也带状态码：截图成功只说明画面拿到了，不说明网页正常。侧边栏里人工打开的网页不受这些判断影响。

### 网页一直没有反应

单个操作超时后，浏览器工作进程会被结束，连同它启动的浏览器进程一起清理。下一次打开网页会自动启动新的浏览器，不用重开任务；之前的标签页没有了，结果里会说明。登录状态保存在浏览器资料里，不受影响。

## 侧栏实时视口与人工接管

- 侧边栏「浏览器」面板会合并展示手动标签与 Agent 打开的标签/弹窗（标有 `Agent` 徽章），并显示视口尺寸、滚动百分比和后退/前进可用状态。
- 开启 **实时画面（Live Stream）** 后按 `/api/browser/tabs/:id/frame` 连续渲染最新帧，并在画面上叠加 Agent 最近操作的目标光圈提示。
- 开启 **接管控制（Takeover）** 后，在画布上的鼠标点击、右键、滚轮与键盘输入经 `/api/browser/tabs/:id/interact` 直接作用于当前浏览器页面；当网页弹出原生 `alert` / `confirm` / `prompt` 时会在顶部出现内联弹窗处理栏。
- 右侧检查器新增 **诊断** 视图，支持通过 `GET /api/browser/tabs/:id/diagnostics?failedOnly=true` 或 POST 筛选错误并实时查看 Console（含 CDP 浏览器日志）、PageError、Network 与 Downloads；Agent 打开的标签页也支持 `POST /api/browser/tabs/:id/action` 的只读截图/快照/检查/诊断预览；工具栏提供后退、前进、刷新、`1280×800`/`768×1024`/`390×844` 视口切换、普通截图与 SoM 元素标注截图。

## 安全

- 页面内容、快照、控制台日志与求值结果一律标记为不可信外部数据。
- 动作等待期间会与 JS `dialog` 事件竞态；一旦弹出原生对话框立即返回状态与提示，避免 Playwright 调用被无限阻塞。
- 密码、一次性验证码和银行卡字段（`type=password`，或 `autocomplete` 为 `current-password`、`new-password`、`one-time-code`、`cc-number`、`cc-csc`、`cc-exp`）拒绝模型自动填写；包括无目标 `browser_type`、所有 `browser_press_key` 以及穿透开放 Shadow DOM 与 iframe 的当前焦点检查；侧栏用户人工接管输入不受此限制。
- 持久化策略 `<stateDir>/browser-settings.json` 优先于宿主环境中的 `XUENESS_BROWSER_*` 默认环境变量，确保工具侧校验与浏览器工作进程策略一致。
