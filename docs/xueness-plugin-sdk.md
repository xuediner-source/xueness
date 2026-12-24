# Xueness 插件 SDK 与数据清单隔离

本文件说明 Xueness 当前 TypeScript 插件的数据清单契约、授权门与隔离边界。产品功能的内置插件架构见 [插件架构](xueness-plugin-architecture.md)，官方可选插件的按需下载与签名索引见 [插件按需下载与文件夹技能](optional-plugins-and-folder-skills.md)。

## 0. 铁律（不得违反）

1. **配置资源不能被当作可执行插件。** `<state>/resources/plugins/*.json` 里出现 `entrypoint` / `command` 之类的外部代码入口时，校验器与加载器**必须拒绝**，不得加载、不得执行、不得进入激活名单。可执行能力仅来自构建 allowlist 中的内置插件，或来自经过摘要与 Ed25519 签名索引校验的官方可选插件（`magpie`、`colab`、`model_monitor`、`tavern`、`comfyui`）。
2. **默认关闭。** 数据清单未显式声明 `enabled: true` 一律视为关闭；官方可选插件下载后同样默认关闭，需用户在插件管理中手动启用。
3. **拒绝默认网络/命令权限。** 清单声明的每项 `capabilities` 都必须由调用方显式授予；未授予则拒绝并说明缺失的能力项。
4. **纯函数校验、无副作用。** 清单校验不发起网络请求、不执行外部代码。
5. **失败不升级为 500。** 损坏或非法清单仅拒绝该条目，不中断宿主运行。

## 1. TypeScript 实现模块

原 Python 版 `xueness/plugin_sdk.py` 已随 Python 后端删除；当前实现位于：

- **`ts/plugins/extensions/src/sdk.ts`**：数据清单校验（`validateDataManifest`）、目录加载（`loadDataManifests`）、SHA-256 规范摘要（`digest`）、批量原子安装与回滚（`installAll`）以及卸载（`uninstall`）。
- **`ts/packages/kernel/src/optional-packages.ts` 与 `optional-index.ts`**：官方可选插件（`OPTIONAL_IDS`：`magpie`、`colab`、`model_monitor`、`tavern`、`comfyui`）的平台包固定摘要与 Ed25519 签名索引校验；源码与下载包位于独立仓库 [xueness-marketplace](https://github.com/xuediner-source/xueness-marketplace)。
- **`ts/packages/kernel/`**：内置插件注册（`definePlugin`）、依赖解析与 `effective=true` 门控。

### 常量

```ts
const API_VERSION = 1;
const CAPABILITIES = ["command", "network", "filesystem-write"] as const;
const BUILTINS = new Set(["skills", "hooks", "subagents", "mcp", ...OPTIONAL_IDS]);
```

### 数据清单形状（`<state>/resources/plugins/<id>.json`）

```json
{
  "id": "mcp-ops",
  "version": "1.0.0",
  "apiVersion": 1,
  "enabled": true,
  "builtin": "mcp",
  "capabilities": ["command"]
}
```

| 字段 | 必填 | 规则 |
|---|---|---|
| `id` | 是 | 合法资源 ID（`validResourceId`）；非空、非 `.`/`..`、无路径分隔符 |
| `version` | 是 | `MAJOR.MINOR.PATCH` 数字点分（如 `1.0.0`） |
| `apiVersion` | 是 | 整数，必须等于 `API_VERSION`（`1`） |
| `enabled` | 否 | 仅字面 `true` 视为启用；缺失或其它类型 = 关闭 |
| `builtin` | 是 | 必须为 `BUILTINS` 中的已知能力名（`skills`/`hooks`/`subagents`/`mcp` 或官方可选插件 ID） |
| `capabilities` | 否 | 字符串数组，元素必须属于 `CAPABILITIES`；重复项去重 |
| `entrypoint` / `command` | — | **只要出现就拒绝**（`external plugin code requires a separate audit`） |

### 核心操作

- `validateDataManifest(item)`：永不抛异常，返回 `[DataManifest | null, string[]]`，非法时返回 `null` 与稳定的错误列表。
- `loadDataManifests(stateDir)`：读取 `<state>/resources/plugins/*.json`，按 ID 排序，跳过符号链接、坏 JSON、非对象文档及非法 ID，只返回通过校验的清单。
- `installAll(stateDir, items)`：先全量校验再落盘；任一条非法则不写任何字节。使用原子写落盘，中途失败则回滚已写条目（删除新建文件、恢复原文件）。
- `uninstall(stateDir, pluginId)`：删除指定清单文件并返回被删内容供调用方回滚；不存在返回 `removed: false`。

## 2. 授权门与运行时接入

Web 服务器（`ts/apps/server/`）与 CLI 在激活会话或插件能力前，统一经由插件目录（`effective=true`）与能力授权门检查：

- 拒绝重复名冲突、未知能力、禁用清单、不兼容 `apiVersion`、`entrypoint`/`command` 字段及缺失的 capability grant。
- 拒绝原因直接返回给调用方或记录在结构化响应中，不静默吞掉。
- 内置新产品功能需在 `ts/plugins/<id>/` 实现并登记 `manifest.json`、`ts/catalog/<id>.json`、前端 `webapp/src/plugins/<id>/` 与 `xuenessPluginRegistry.ts`，经 `npm --prefix ts run check:plugins` 门禁检查，详见 [贡献指南](../CONTRIBUTING.md)。
