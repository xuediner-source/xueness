# 频道收件箱（`bots` 插件）

`bots` 插件（`ts/plugins/bots/`，名称「Channel inbox」）提供可选的 Telegram 白名单收件箱与人工确认回复能力，默认关闭（`defaultEnabled: false`），依赖 `sessions` 插件。

## 功能与边界

- **`bots.inbox`（Telegram 白名单收件箱）**：轮询已配置渠道的 Telegram Bot 更新，仅接受白名单 `chat_id` 的文本消息，将其转为本机待处理会话（不会自动绕过模型或工具审批）。
- **`bots.reply`（明确批准的消息回复）**：向白名单对话发送回复消息，CLI 需要显式传入 `--confirm-send` 才执行外发。
- **不注册模型工具**：`bots` 为纯 HTTP/CLI 插件，模型不能自行调用发消息。
- **凭据与网络边界**：Bot Token 仅通过环境变量名（`--token-env`）引用，不持久化或由 API 返回；网络出站仅声明 `api.telegram.org:443`；渠道工作区目录受宿主 `create_roots` 范围约束。插件或 `sessions` 禁用时，CLI 拒绝执行且 HTTP 接口返回 `403`。

## 命令行入口

启用 `bots` 与 `sessions` 后，可通过 `xueness bots` 管理频道：

```sh
xueness bots list
xueness bots save <id> --token-env <ENV_NAME> --root <WORKSPACE_DIR> --chat-id <CHAT_ID>
xueness bots poll <id>
xueness bots reply <id> --chat-id <CHAT_ID> --text "<MESSAGE>" --confirm-send
```

## HTTP 接口

- `GET /api/bots`：读取已保存的频道状态（不含密钥值）。
- `POST /api/bots`：保存或更新频道配置。
- `POST /api/bots/<id>/poll`：手动拉取白名单消息。
- `POST /api/bots/<id>/reply`：发送已确认的回复。
