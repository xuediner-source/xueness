# GitHub 源码与构建

公开主仓库保存 Xueness 应用源码、前端预构建资源、可选插件描述与固定摘要（`ts/plugins/<id>/{manifest,package}.json`、`ts/catalog/<id>.json`、`ts/packages/kernel/src/optional-packages.json`）、安装器构建与使用说明。可选插件（Magpie 模型网关、Google Colab 模型部署、返回模型监测、酒馆、ComfyUI 画室、测地线、系综）的源码、界面与下载包在独立的 [xueness-marketplace](https://github.com/xuediner-source/xueness-marketplace) 仓库维护和发布。开发测试、测试 CI、验收、审查和压测材料在独立的私有验证库维护。

主仓库的 Desktop installers 工作流构建 Windows x64、macOS Intel 和 Apple Silicon 安装包，生成校验和并上传构建产物。测试由私有 QA 工作流手动针对指定源码提交运行；发布前应完成相关验证。

版本号就是发布开关（2026-11-30 项目所有者确定）：`main` 上 `desktop/package.json` 的版本还没有已发布的 Release 时，Desktop installers 在三个平台都构建成功后，由 `publish` 作业校验同一次运行的安装包、更新元数据（`latest*.yml`）与 SHA256SUMS，直接发布 `v<版本>` 并标为最新；已安装的桌面端会在下一次自动检查（约每 6 小时）时下载更新，Windows 安装版重启即装，macOS 打开 DMG 手动替换。版本号不变的推送只构建、不发布。要发布新版本，先在 `desktop/package.json` 等处同步提升版本号（`npm --prefix ts run check:version` 会核对）。

Stage desktop release 仍保留为手动入口：用某次构建运行的安装包创建/更新草稿，适合需要先人工验收再公开的版本。

贡献与本机构建见 [贡献指南](../CONTRIBUTING.md)，测试使用私有验证库的说明。没有额外授权时，不改写仓库历史、不推送标签、不发布 Release、不上传凭据、账户数据、浏览器配置或模型权重。
