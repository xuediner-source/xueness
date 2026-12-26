# 手机遥控（phone_remote）

用配对的安卓手机控制这台电脑上的 Xueness。模型、插件和工作区都在电脑上运行；手机负责输入、查看和审批。插件默认关闭，依赖「桌面端」与「会话」。

## 使用

1. 在「设置 → 插件」里启用「手机遥控」。
2. 打开「设置 → 手机遥控」，确认手机入口已开启（默认 HTTPS 端口 18430，可修改）。
   - Windows 第一次会询问是否允许网络访问：只勾选「专用网络」，不要勾选「公用网络」。
   - 修改端口时会先绑定新端口，成功后再切换到新端口并保存；若新端口已被占用，原入口继续工作不中断。修改端口成功后，此前已配对的手机需按新端口重新配对。
3. 在手机上安装「Xueness 遥控」App（源码在 [xueness-marketplace](https://github.com/xuediner-source/xueness-marketplace) 的 `mobile/xueness-remote/`）。
4. 在电脑上点「生成配对二维码」，用 App 扫码。二维码 5 分钟内有效，只能用一次；重新生成或点击取消会立即失效此前未使用的配对码。
5. 出门在外时，让电脑和手机登录同一个 Tailscale 账号；App 先试局域网地址，再试 Tailscale 地址。不要在路由器上把端口映射到公网。

## 手机界面

底部是三个页签和一个「新任务」按钮。界面由电脑上的 Xueness 提供，电脑更新后手机界面随之更新；深浅色跟随电脑上的外观设置。

- **现在**：打开先看到这一页。等你批准的请求直接带着按钮（允许这一次 / 本会话都允许 / 拒绝），最多列 3 个，其余在「任务」里；提问给一个「去回答」。下面是运行中和最近的任务。在这里批准后，任务沿用它自己的模型和权限继续；处于完全访问的任务要进到对话里确认。
- **任务**：按项目分组，可搜索，可只看等你、运行中或未读。
- **电脑**：新任务用的模型与权限、最近 7 天用量、自动化（已批准的可以立即运行）、插件和连接。**酒馆是这里的一个入口**，它的故事不混进任务列表。Magpie 可以在这里启动，Colab 只显示状态。
- **对话**：一条线从上到下，每个请求是线上的一个节点；两段回答之间的思考和工具合成一条光谱，点开看每一步；一轮结束时逐个文件列出改动，可以撤销。可以拍照或从相册发图片、停止、换模型与思考强度、换权限模式（切到完全访问前会先确认）。发送后电脑一收到，输入框就清空；在手机上开始的运行，也能在手机上停止和批准，不用等它结束。发送之后网络断了，会说明电脑可能已经收到，请先看看对话，不要重发。

三个页签共用一条历史记录：返回手势先关掉打开的面板，再退出对话，最后回到「现在」。

App 1.1 起，页面会通过 `XuenessNative.pageShown` 告诉 App 自己的背景色并自己显示连接信息，App 顶部那一条随之收起；旧版 App 仍保留那一条。

## 安全

- **入口**：只在插件及其依赖（`desktop`、`sessions`）全部启用、桌面端运行时开启；关闭插件立即拒绝请求并关闭入口。桌面宿主默认监听 IPv4 `0.0.0.0`（测试时可用 `XUENESS_PHONE_DOOR_HOST=127.0.0.1` 限制本机）；来源守卫只接受局域网私有 IPv4（10/8、172.16/12、192.168/16）、Tailscale IPv4（100.64/10）、本机（127/8、`::1`）以及私有 IPv6 ULA（`fc00::/7`），拒绝所有公网来源。
- **加密与身份**：入口走 HTTPS（TLS 1.2+），证书由这台电脑自己生成（EC P-256，X.509 v3，存放在状态目录 `phone-remote/tls/`，私钥与配置文件使用仅属主权限和原子写入，并在加载时校验公私钥匹配与有效期）。二维码带着证书的 SHA-256 指纹，App 只接受这张证书，同一地址上的其他证书一律拒绝。
- **配对**：配对码一次性、5 分钟过期；重新生成或取消（`DELETE /api/phone-remote/pairing`）立即作废未使用的配对码。手机用 `POST /api/phone-remote/pair`（要求 `Content-Type: application/json`）换取设备令牌。电脑上只保存令牌的 SHA-256（`phone-remote/devices.json`）；App 用 Android Keystore 里的密钥加密保存令牌，并关闭了系统备份。最多 16 台手机。
- **吊销**：在「设置 → 手机遥控」移除一台手机，它的令牌立即失效（返回 `403 phone_not_paired`）。手机丢失或换机时请立即移除。
- **失败限制**：配对码猜测失败与设备令牌失败分别计数；同一来源在任一类别中 10 分钟内失败 10 次，该类别暂停 10 分钟，不会因已吊销手机的旧令牌请求锁死扫码重新配对。
- **权限**：按项目所有者的决定，配对的手机拥有与电脑相同的权限（包括完全访问与插件管理）。只有在电脑本机才有意义的操作不对手机开放（按规范化路径段拦截并在路由层二次校验）：原生文件夹对话框（`/api/workspaces/native-picker`）、桌面端桥接与系统权限（`/api/desktop/*`）、桌面端引导（`/api/onboarding/*`）、应用更新（`/api/updates/*`）、服务状态（`/api/front-door/status`），以及除 `POST /api/phone-remote/pair` 外的全部手机遥控管理接口（`/api/phone-remote/*`）。
- **传输与响应防护**：手机入口校验 `Host`、`Sec-Fetch-Site` 与 HTTPS `Origin`/`Referer`，修改操作仍需 CSRF 令牌（与桌面端相同），并统一附带 `X-Frame-Options: DENY`、`Referrer-Policy: no-referrer` 与 `Content-Security-Policy`。

## 实现位置

- 后端：`ts/plugins/phone_remote/`（证书、私有文件存储、设备与配对码、来源与令牌守卫、网卡地址排序、二维码编码、入口生命周期与 HTTP 路由）。
- 服务入口：`createFrontDoor` 的 `authorize`（规范化路径 + 自定义认证）、`checkPhoneRequest`（Host/Origin/Sec-Fetch-Site 守卫）、`tls`（HTTPS）、安全响应头、`rootFile`（`/` 返回 `mobile.html`）；`desktop-host.ts` 提供开启入口的能力并在启动及插件开关变更时立即同步。测试时可用环境变量 `XUENESS_PHONE_DOOR_HOST=127.0.0.1` 让入口只监听本机。
- 前端：设置面板 `webapp/src/plugins/phone_remote/PhoneRemoteSettings.tsx`；手机界面 `webapp/mobile.html` → `webapp/src/plugins/phone_remote/mobile/`（导航 `mobileNav.ts`、任务归类 `mobileOverview.ts`、对话分轮 `MobileTurns.tsx`、与 App 的接口 `mobileNative.ts`）。

| 路由 | 说明 |
| --- | --- |
| `GET /api/phone-remote` | 状态、地址、证书指纹、已配对的手机（仅电脑本机） |
| `POST /api/phone-remote/pairing` | 生成一次性配对码与二维码（仅电脑本机；满额返回 `409 too_many_devices`，无可用网卡地址返回 `409 no_network_address`） |
| `DELETE /api/phone-remote/pairing` | 取消当前未使用的配对码（仅电脑本机） |
| `POST /api/phone-remote/settings` | 修改端口 `{ port }`（仅电脑本机；非法端口返回 `400 invalid_port`，端口占用返回 `409 port_in_use` 且保持原入口在线） |
| `DELETE /api/phone-remote/devices/:id` | 移除一台手机（仅电脑本机） |
| `POST /api/phone-remote/pair` | 手机用 `{ code, name }` 换取设备令牌（要求 `application/json`） |
