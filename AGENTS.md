# Xueness 开发约束

本文件根据项目所有者在 2026-10-01 的明确要求建立：**现有及之后新增的每一项产品功能都必须由插件提供，并能在功能插件面板中找到其归属。**

## 新增功能必须作为插件

1. 开始实现前确定功能所属插件。已有领域内的功能扩展放入现有插件；新的独立领域建立新的可信 bundled plugin，不能把业务逻辑直接加进主 CLI、Web 服务器、Agent 内核或工作台容器。
2. 后端实现放在 `ts/plugins/<id>/`（TypeScript；Python 后端已在第 10 轮删除）；在 `ts/catalog/<id>.json` 与插件自己的 `manifest.json` 登记实际 `modules`、依赖、工具、CLI 命令、面板和资源。每项用户能力必须登记在 `features`，使用稳定的 `<plugin>.<feature>` ID、中文 `name` 和英文 `nameEn`。
3. 新增前端实现放在 `webapp/src/plugins/<id>/`，登记 `frontendModules` 和静态 `xuenessPluginRegistry.ts`。容器只协调状态、布局和挂载，不能成为新功能的实现位置；既有跨插件纯展示组件可按导出符号声明归属。
4. 插件只能从构建 allowlist 加载。增加新包时必须同时更新 TS 插件目录（`ts/catalog/`、插件注册）和前端注册表。状态文件、资源 manifest 和目录数据均不能引入可执行代码。
5. 功能只能在所属插件及其依赖 `effective=true` 时工作。工具执行、CLI、HTTP、前端按钮、挂载和后台 effect 均检查归属；禁用后不再启动请求、轮询、子进程或新任务。实际权限仍由 Gate、批准、Host/Origin/CSRF 和工作区边界决定，启用插件不代表授权执行。
6. `设置 → 插件 → 已安装功能插件` 默认显示完整后端 catalog，包括禁用、依赖阻塞、只有 CLI/工具而没有独立面板的插件；卡片中显示子功能。不能用扩展资源清单代替功能插件目录，也不能把新增插件藏到其它设置页。
7. 新功能必须同步更新归属清单、使用说明，以及有实际价值的开关/依赖/权限/生命周期回归；完成结构校验与适当验证后再交付。具体步骤见 [CONTRIBUTING.md](CONTRIBUTING.md)。

2026-11-22 项目所有者明确：删除订阅中心与 WorkBuddy 号池两个插件，由可下载的官方插件「Magpie 模型网关」（`magpie`）取代。它直接使用 [yetone/magpie](https://github.com/yetone/magpie)（MIT）发布的原版命令行程序，不改写其代码，按平台各打一个包放在下文的插件仓库中；Xueness 侧只做进程管理、模型接入与界面适配。见 [插件按需下载](docs/optional-plugins-and-folder-skills.md)。

2026-11-17 项目所有者明确：插件中心（扩展市场）的官方可选插件（当前为 Magpie 模型网关、Google Colab 模型部署、返回模型监测、酒馆、ComfyUI 画室）的源码、界面与下载包都放在独立仓库 [xueness-marketplace](https://github.com/xuediner-source/xueness-marketplace)，本仓库只保留它们的描述（manifest、package.json、catalog）与固定摘要；用户在市场里选择后才从该仓库下载，安装包不预置。未下载的这类插件不出现在功能插件目录与模型列表中（第 6 条的例外）。见 [插件按需下载](docs/optional-plugins-and-folder-skills.md)。

2026-10-27 项目所有者明确更新完全访问语义：用户选择 `yolo` 后跳过应用内的 disallow、deny、ask、alwaysAsk、远程逐项确认及工具工作区路径限制；切回其它模式后恢复原规则。文件工具通过宿主在每次调用签发的内存能力识别此选择，配置/请求数据不能伪造。插件生命周期、HTTP 身份/Origin/CSRF、操作系统权限与工具输入/数据完整性契约继续适用，它们不是额外审批入口。见 [本轮权限与插件说明](docs/xueness-permission-modes.md)。

## 共享内核边界

Store、journal/事件协议、lease/写锁、Gate/审批、通用预算及完成验证、HTTP 安全防护、插件注册/配置/管理、通用资源存储、API 客户端和基础 UI 属于共享基础设施。插件管理必须在其它插件关闭后仍可访问；settings 关闭时使用账户菜单中的「插件管理」恢复入口。**不能以“通用组件”或“内核能力”为理由绕过产品功能插件化。** 新增共享例外需要说明具体原因并更新架构审查，不能仅扩大检查脚本的白名单来让校验通过。

生产入口须绑定所用状态目录：Web 服务与桌面宿主经 `createApplicationApi({ stateDir })`，CLI 经 `--state`。不能用未绑定状态目录的调用绕过持久插件开关。

## 本项目协作要求

- 后续按阶段连续推进，在阶段结束时统一汇报和交付，不再按内部小轮次逐项交付；中途只同步关键进展、实际阻塞或需要人工决定的事项。
- 子代理使用 GPT-6-Luna / max，仅执行主代理已经确定的任务；范围、实现取舍与验收由主代理负责。
- 按用户要求减少非必要测试：运行受影响的相关回归、类型/插件/行数门禁及必要构建/集成验证；不因内部小块完成而重复全套。不增加与实际需求无关的防御性编程。

- 保留用户已有未提交改动、会话、工作区、模型配置及插件开关；验收使用隔离状态目录。
- 不把 fixture 统计当作真实模型性能测量，不编造缺失的 Token、显存或成功证据。
- 未获明确授权，不提交、推送、对外发布、发送消息或使用收费模型。

## 必须检查

```sh
npm --prefix ts run check:plugins
npm --prefix ts run check
```

按项目所有者最新要求，后端改动运行受影响的相关回归及必要集成验证；不默认重复后端/前端全套。有前端行为改动时运行相关前端测试、`npm --prefix webapp run typecheck` 和 `npm --prefix webapp run build`，并核验真实构建的界面。发布包准备也执行插件结构门禁。

## 私有验证库

项目所有者于 2026-10-29 指定：所有单元/回归/浏览器测试、测试 CI、验收和压测材料放入独立私有仓库 https://github.com/xuediner-source/xueness-private-tests 。公开主仓库只保留应用运行、构建和使用所需文件。新增测试写入私有库的 overlay 镜像，在该库源码副本运行；不得把测试或账户/浏览器状态重新提交到公开项目。主仓库 npm check 仅执行行数、插件和类型检查，相关回归依私有库说明执行。现有公开历史不重写。
