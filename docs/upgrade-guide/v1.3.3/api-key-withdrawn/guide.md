---
kind: upgrade-guide
description: "The WASD Engine service answers only the account sign-in, so API tokens and WASDENGINE_API_KEY no longer reach its models, and new Sessions start on the account's route."
---

# The account sign-in replaces API tokens

English | [中文](guide.zh.md)

## Change

In 1.3.3, an API token from the account page, exported as `WASDENGINE_API_KEY` or saved under that name, let `dsh acp`, `dsh --profile headless`, `dsh --profile sdk-minimal`, and SDK clients with provider `deepseek-official` use WASD Engine's models. Now the service answers only the account that you sign in to in the Desktop app or the Web UI, and refuses every key.

- Nothing reads `WASDENGINE_API_KEY`. The provider `deepseek-official` reads its key from `WASDENGINE_ORIGIN_API_KEY`, for a deployment of your own at `WASDENGINE_ORIGIN` that takes keys.
- New Sessions of the Web UI, the Desktop app, and `dsh acp` start with `deepseek-account` / `deepseek-flash` instead of `deepseek-official` / `deepseek-flash`, or `deepseek-v4-flash` in `dsh acp`.
- While `deepseek-official` has no key, the Web UI and the Desktop app move your default model and the Sessions that you open from it to `deepseek-account`, with the same model and reasoning effort.
- `dsh acp` waits for the `deepseek-account` entry of its profile, so a profile that disables that entry starts no ACP server.
- `dsh --profile headless` and `dsh --profile sdk-minimal` read no stored sign-in, so they no longer reach WASD Engine's models.

This affects you if you exported `WASDENGINE_API_KEY`, or if you run a deployment of your own that takes keys.

## Migration

1. Sign in to your WASD Engine account in the Desktop app or with `dsh web`, on the computer where you run `dsh acp` or an SDK client. They use that stored sign-in.
2. In an SDK client, pass provider `deepseek-account` in the `initialize` request instead of `deepseek-official`.
3. Remove `WASDENGINE_API_KEY` from your shell's startup files and from `$DSH_HOME/.env`, which is `~/.wasdengine/.env` by default.
4. For `headless` and `sdk-minimal`, add a model provider of your own to the profile, or use `dsh acp` or `dsh sdk` instead.
5. For a deployment of your own that takes keys, rename the variable to `WASDENGINE_ORIGIN_API_KEY`, and make its route the default again in `$DSH_HOME/profiles/<profile>/cordis.patch.yml`:

   ```yaml
   - id: agent-default-model
     config:
       provider: deepseek-official
       model: deepseek-flash
   ```

   In the `acp` profile, set the same `config` on the entry `acp`.

To confirm, start a new Session and send a message: it answers without `WASDENGINE_API_KEY` in the environment.
