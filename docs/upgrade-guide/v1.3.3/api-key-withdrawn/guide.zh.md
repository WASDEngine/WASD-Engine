---
kind: upgrade-guide
description: "WASD Engine 服务只接受账号登录，因此 API 令牌和 WASDENGINE_API_KEY 不再能使用其模型，新会话从账号路由开始。"
---

# 账号登录取代 API 令牌

[English](guide.md) | 中文

## 变更

在 1.3.3 中，把账号页面上的 API 令牌导出为 `WASDENGINE_API_KEY`，或以该名称保存，就能让 `dsh acp`、`dsh --profile headless`、`dsh --profile sdk-minimal`，以及使用提供方 `deepseek-official` 的 SDK 客户端调用 WASD Engine 的模型。现在，该服务只接受你在桌面应用或 Web UI 中登录的账号，并拒绝所有密钥。

- 不再有任何地方读取 `WASDENGINE_API_KEY`。提供方 `deepseek-official` 改从 `WASDENGINE_ORIGIN_API_KEY` 读取密钥，供你自己位于 `WASDENGINE_ORIGIN` 且接受密钥的部署使用。
- Web UI、桌面应用与 `dsh acp` 的新会话从 `deepseek-account` / `deepseek-flash` 开始，而不再是 `deepseek-official` / `deepseek-flash`，或 `dsh acp` 中的 `deepseek-v4-flash`。
- 当 `deepseek-official` 没有密钥时，Web UI 与桌面应用会把你的默认模型，以及你打开的指向它的会话，改到 `deepseek-account`，模型与推理强度保持不变。
- `dsh acp` 会等待其 profile 的 `deepseek-account` 条目，因此禁用该条目的 profile 不会启动 ACP 服务。
- `dsh --profile headless` 与 `dsh --profile sdk-minimal` 不读取已保存的登录，因此不再能使用 WASD Engine 的模型。

如果你导出过 `WASDENGINE_API_KEY`，或运行着自己的接受密钥的部署，此变更会影响你。

## 迁移

1. 在运行 `dsh acp` 或 SDK 客户端的电脑上，通过桌面应用或 `dsh web` 登录你的 WASD Engine 账号。它们使用这份已保存的登录。
2. 在 SDK 客户端的 `initialize` 请求中，把提供方 `deepseek-official` 改为 `deepseek-account`。
3. 从 shell 启动文件以及 `$DSH_HOME/.env`（默认为 `~/.wasdengine/.env`）中删除 `WASDENGINE_API_KEY`。
4. 对于 `headless` 与 `sdk-minimal`，请在 profile 中添加你自己的模型提供方，或改用 `dsh acp` 或 `dsh sdk`。
5. 对于你自己的接受密钥的部署，请把变量改名为 `WASDENGINE_ORIGIN_API_KEY`，并在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中重新把它的路由设为默认：

   ```yaml
   - id: agent-default-model
     config:
       provider: deepseek-official
       model: deepseek-flash
   ```

   在 `acp` profile 中，请在条目 `acp` 上设置同样的 `config`。

要确认迁移成功，请新建一个会话并发送一条消息：环境中没有 `WASDENGINE_API_KEY` 时，它也能得到回答。
