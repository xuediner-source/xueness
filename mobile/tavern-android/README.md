# Xueness 酒馆安卓独立版（直连电脑 Magpie 网关）

本目录为 **Xueness Tavern Android 独立端 + PC Magpie 中继服务** 源码（位于主仓库 `mobile/tavern-android/`）：

- **手机本地独立数据（IndexedDB）**：角色卡（`.png` / `.json`）、世界书（含 `at_depth`、`scanDepth`、`ignoreBudget`）、预设（含 Xueness 完整预设与 SillyTavern 预设）、对话记录与自动故事记忆全部独立保存在安卓手机本地，与桌面端存档互不干扰。
- **推理模型直连电脑 Magpie 网关**：通过桌面轻量中继 `pc-relay/magpie-relay.mjs`，把手机端请求经访问密钥校验后流式（zero-buffer SSE）转发到本机运行的 Magpie（自动读取 `~/.config/magpie/gateway.json` 与 Xueness 数据目录下的 `state/magpie/runtime.json`，并回退探测 `127.0.0.1:3425` / `43425`）。
- **单向素材导入 & 侧边栏快关**：支持在手机「设置」一键从电脑中继单向复制角色卡 / 世界书 / 预设，也支持从手机本地导入；世界书与预设列表均内置左侧 `打开 / 关闭` 开关。

---

## 目录结构

- `pc-relay/` — Node.js（原生 `node:http` + `node:crypto`，零第三方依赖）Magpie 局域网 / Tailscale 中继服务：
  - `magpie-relay.mjs` — 中继核心（`/health`、仅限回环 `/pair`、`Bearer` / `X-Relay-Key` 鉴权、`/api/seed-bundle`、`/v1/*` 流式代理）
  - `Start-Magpie-Mobile-Relay.ps1` / `Start-Magpie-Mobile-Relay.bat` — Windows 一键启动脚本与防火墙提示
  - `relay-config.example.json` — 配置示例（首次启动自动生成未跟踪的 `relay-config.json` 与随机 `xn-xxxxxxxx-xxxxxxxx` 密钥）
- `app/` — React 18 + TypeScript + Vite 5 + Capacitor 6 安卓客户端：
  - `src/engine/` — 从 Xueness 酒馆 2.5.1 完整移植的纯前端引擎（`cards.ts`、`worldinfo.ts`、`presets.ts`、`assemble.ts`、`memory.ts`、`storage.ts`、`hash.ts`、`types.ts`）
  - `src/api/magpieClient.ts` — 配对串解析、LAN / Tailscale 自动故障切换与 SSE 流式解析
  - `src/components/` — `ChatView`、`StatusBlockRenderer`、`CharactersTab`、`WorldbooksTab`、`PresetsTab`、`SettingsTab`
  - `android/` — Capacitor Android Gradle 工程（`com.xueness.tavern`，`minSdk 24` / `targetSdk 34`）

---

## 一、电脑端启动 Magpie 手机中继

1. 确保电脑上 **Magpie**（或含内置 Magpie 的 Xueness）已启动。
2. 如需自定义数据目录，可先设置环境变量 `XUENESS_DESKTOP_DATA` / `XUENESS_DATA_DIR`，或复制 `pc-relay/relay-config.example.json` 为 `pc-relay/relay-config.json` 后填写 `tavernDataDir`。
3. 运行启动脚本（首次运行若 `relay-config.json` 不存在会自动生成随机 `accessKey`）：
   - Windows：运行 `pc-relay/Start-Magpie-Mobile-Relay.bat`（或 PowerShell 执行 `pc-relay/Start-Magpie-Mobile-Relay.ps1`）
   - 跨平台：`node pc-relay/magpie-relay.mjs`
4. **Windows 防火墙放行（仅首次需要，以管理员身份执行）：**
   ```powershell
   New-NetFirewallRule -DisplayName 'Xueness Magpie Mobile Relay' -Direction Inbound -Protocol TCP -LocalPort 18425 -Action Allow -Profile Private,Public
   ```
5. 启动后控制台会打印一键配对串 `xueness-relay://v1?lan=...&key=...`；电脑本机浏览器访问 `http://127.0.0.1:18425/pair` 可一键复制。

---

## 二、手机端配对（局域网 Wi-Fi 与 Tailscale）

1. 打开手机端 **Xueness 酒馆** → 底部 **「设置」**。
2. 粘贴 `xueness-relay://v1?...` 一键配对码 → 点击 **「解析填入」**。
3. 点击 **「测试连接并拉取 Magpie 模型」**，选择全局默认模型即可开始角色扮演对话。
4. 若需外网 4G/5G 远程连接：电脑与手机均登录同一 **Tailscale** 账号，重启中继后会自动识别 `100.x.x.x` 地址并生成含 `ts=` 参数的配对码；手机保持默认 **「自动切换（先局域网后 Tailscale）」** 即可。

---

## 三、从源码构建 Web 资源与 Android APK

环境要求：Node.js 18+、JDK 17+ / 21、Android SDK（API 34）。

```sh
cd mobile/tavern-android/app
npm ci
npm run build
npx cap sync android

# 构建 Debug APK
cd android
./gradlew assembleDebug   # Windows 使用 gradlew.bat assembleDebug
```

> 说明：Windows 环境下若 AGP 自带的 `aapt2` 启动报错，可传入本地 Android SDK 中的 `aapt2.exe`：  
> `gradlew.bat assembleDebug -Pandroid.aapt2FromMavenOverride=<AndroidSDK>/build-tools/34.0.0/aapt2.exe`
