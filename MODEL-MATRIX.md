# BiTeam 模型矩阵（真实调用）

- 生成时间：2026-12-10 09:22:19 UTC；2026-12-11 09:51:53 UTC 增量重跑 DeepSeek Harness；2026-12-12 复验 DeepSeek 免费模型路线
- 运行环境：darwin arm64 / Node 26.7.0
- 方式：通过 `electron/runner.js` 向每个展示模型发送一句只读提问，不自动放行工具，超时 90s（DeepSeek Harness 为 120s）。
- 结果：**14 通过 / 25 失败 / 39 个模型**。

> 失败不等于应用崩溃。额度用完、未登录、地区限制、上游拒绝都会按真实原因记录；界面会在同一轮聊天里显示同样的错误。
>
> **OpenCode 免费池会轮换（2.9.2 补充）。** 2.9.2 对照 OpenCode 1.19.6 时发现，同一天上午 `opencode models` 返回 12 个模型，下午返回 11 个不同模型。下表是 2026-12-10 的历史快照，不代表今天仍可用；联网时应用始终以实时枚举为准。
>
> Hindsight 长期记忆使用它自己的 LLM provider 做事实抽取与总结，不属于 BiTeam 的模型矩阵，也不消耗这里列出的模型额度；BiTeam 只负责召回/写入的 REST 调用。详见 README 与 INSTALL。

## DeepSeek：免费模型与付费 API（2.8.0 不变）

| 路线 | 界面入口 | 模型名 | 需要 Key | 本机验证 |
| --- | --- | --- | --- | --- |
| 免费模型（默认推荐） | 设置 → 免费模型 →「启用」，或助手弹窗里的「一键启用」 | `deepseek-flash` / `deepseek-v4-pro` | 否 | 真实 `dsh` 两轮 2/2（1.7s / 2.5s，无 Key）；真实全链 e2e 77/77 |
| 付费官方 API | 设置 → 模型接入 → 预设「DeepSeek 官方 API」 | `deepseek-chat` / `deepseek-reasoner` | 是，`sk-...` | 仅协议 mock（113/113）；未使用用户 Key 做真实付费调用 |

免费路线不创建「模型接入」，也不写 `secrets.json`；助手为 `agent: 'deepseek'`、`providerId` 为空，由 BiTeam 调起本机 DeepSeek Harness 自带的 `dsh`。模型选择器里的两个名称都通过临时 YAML 的 `agent-default-model` 真实切换。没装 Harness 时界面写「未检测到」，不会假装可用。付费预设保留给已有 API Key、希望直接走 HTTP 的用户，明确标注「需自己的 Key」。

| 智能体 | 版本 | 展示模型 | 结果 | 类别 | 耗时 | 回复 / 错误 |
| --- | --- | --- | --- | --- | ---: | --- |
| OpenCode | 1.19.6 | `opencode/big-pickle` | 通过 | — | 5.9s | 可用 |
| OpenCode | 1.19.6 | `opencode/deepseek-v4.1-flash-free` | 通过 | — | 4.9s | 可用 |
| OpenCode | 1.19.6 | `opencode/flint-v1.1-free` | 通过 | — | 2.2s | 可用。 |
| OpenCode | 1.19.6 | `opencode/hy4-flash-free` | 通过 | — | 8.1s | 可用 |
| OpenCode | 1.19.6 | `opencode/iceman-free` | 通过 | — | 7.6s | 可用 |
| OpenCode | 1.19.6 | `opencode/mimo-v2.6-flash-free` | 通过 | — | 6.6s | 可用 |
| OpenCode | 1.19.6 | `opencode/muse-ember-1.1-free` | 失败 | 地区限制 | 1.3s | 模型/服务端报错：This model is not available in your country |
| OpenCode | 1.19.6 | `opencode/nemotron-3.5-lightning-free` | 通过 | — | 3.4s | 可用 |
| OpenCode | 1.19.6 | `opencode/nemotron-3.5-super-vl-free` | 通过 | — | 3.6s | 可用 |
| OpenCode | 1.19.6 | `opencode/seaglass-alpha-free` | 通过 | — | 15.4s | 可用 |
| OpenCode | 1.19.6 | `opencode/subq-savant-1.4-free` | 通过 | — | 2.5s | 可用 |
| OpenCode | 1.19.6 | `opencode/tidepool-alpha-free` | 失败 | model | 76.5s | 模型/服务端报错：Upstream request failed: Model is unavailable. |
| OpenCode | 1.19.6 | `opencode/tinsel-alpha-free` | 失败 | 地区限制 | 1.6s | 模型/服务端报错：This model is not available in your country |
| ZCode | 0.18.3 | `（未枚举到模型，试用默认）` | 通过 | — | 5.5s | 可用 |
| WorkBuddy | 2.181.0 | `auto` | 失败 | 需要登录 | 2.9s | 需要先登录才能调用这个智能体。CLI 的提示：Authentication required. Please use /login command to sign in to your account。WorkBuddy 应用里已登录，不等于它的命令行已登录，两者是分开的。在 BiTeam 里点这条消息下方的「一键登录 WorkBuddy」，应用会调用 WorkBuddy 自带的 CLI 打开浏览器授权，不需要手动开终端。如果一键登录不可用，再在终端运行：env -u COD |
| WorkBuddy | 2.181.0 | `glm-5v-turbo` | 失败 | 需要登录 | 2.7s | 需要先登录才能调用这个智能体。CLI 的提示：Authentication required. Please use /login command to sign in to your account。WorkBuddy 应用里已登录，不等于它的命令行已登录，两者是分开的。在 BiTeam 里点这条消息下方的「一键登录 WorkBuddy」，应用会调用 WorkBuddy 自带的 CLI 打开浏览器授权，不需要手动开终端。如果一键登录不可用，再在终端运行：env -u COD |
| WorkBuddy | 2.181.0 | `glm-5.1` | 失败 | 需要登录 | 2.7s | 需要先登录才能调用这个智能体。CLI 的提示：Authentication required. Please use /login command to sign in to your account。WorkBuddy 应用里已登录，不等于它的命令行已登录，两者是分开的。在 BiTeam 里点这条消息下方的「一键登录 WorkBuddy」，应用会调用 WorkBuddy 自带的 CLI 打开浏览器授权，不需要手动开终端。如果一键登录不可用，再在终端运行：env -u COD |
| WorkBuddy | 2.181.0 | `glm-5.0-turbo` | 失败 | 需要登录 | 2.7s | 需要先登录才能调用这个智能体。CLI 的提示：Authentication required. Please use /login command to sign in to your account。WorkBuddy 应用里已登录，不等于它的命令行已登录，两者是分开的。在 BiTeam 里点这条消息下方的「一键登录 WorkBuddy」，应用会调用 WorkBuddy 自带的 CLI 打开浏览器授权，不需要手动开终端。如果一键登录不可用，再在终端运行：env -u COD |
| WorkBuddy | 2.181.0 | `glm-5.0` | 失败 | 需要登录 | 2.7s | 需要先登录才能调用这个智能体。CLI 的提示：Authentication required. Please use /login command to sign in to your account。WorkBuddy 应用里已登录，不等于它的命令行已登录，两者是分开的。在 BiTeam 里点这条消息下方的「一键登录 WorkBuddy」，应用会调用 WorkBuddy 自带的 CLI 打开浏览器授权，不需要手动开终端。如果一键登录不可用，再在终端运行：env -u COD |
| WorkBuddy | 2.181.0 | `glm-4.7` | 失败 | 需要登录 | 2.6s | 需要先登录才能调用这个智能体。CLI 的提示：Authentication required. Please use /login command to sign in to your account。WorkBuddy 应用里已登录，不等于它的命令行已登录，两者是分开的。在 BiTeam 里点这条消息下方的「一键登录 WorkBuddy」，应用会调用 WorkBuddy 自带的 CLI 打开浏览器授权，不需要手动开终端。如果一键登录不可用，再在终端运行：env -u COD |
| WorkBuddy | 2.181.0 | `kimi-k2.5` | 失败 | 需要登录 | 3.1s | 需要先登录才能调用这个智能体。CLI 的提示：Authentication required. Please use /login command to sign in to your account。WorkBuddy 应用里已登录，不等于它的命令行已登录，两者是分开的。在 BiTeam 里点这条消息下方的「一键登录 WorkBuddy」，应用会调用 WorkBuddy 自带的 CLI 打开浏览器授权，不需要手动开终端。如果一键登录不可用，再在终端运行：env -u COD |
| WorkBuddy | 2.181.0 | `minimax-m2.7` | 失败 | 需要登录 | 2.7s | 需要先登录才能调用这个智能体。CLI 的提示：Authentication required. Please use /login command to sign in to your account。WorkBuddy 应用里已登录，不等于它的命令行已登录，两者是分开的。在 BiTeam 里点这条消息下方的「一键登录 WorkBuddy」，应用会调用 WorkBuddy 自带的 CLI 打开浏览器授权，不需要手动开终端。如果一键登录不可用，再在终端运行：env -u COD |
| WorkBuddy | 2.181.0 | `deepseek-v3-2-volc` | 失败 | 需要登录 | 2.7s | 需要先登录才能调用这个智能体。CLI 的提示：Authentication required. Please use /login command to sign in to your account。WorkBuddy 应用里已登录，不等于它的命令行已登录，两者是分开的。在 BiTeam 里点这条消息下方的「一键登录 WorkBuddy」，应用会调用 WorkBuddy 自带的 CLI 打开浏览器授权，不需要手动开终端。如果一键登录不可用，再在终端运行：env -u COD |
| WorkBuddy | 2.181.0 | `custom-local:agnes` | 失败 | model | 3.0s | 模型/服务端报错：404 Model agnes is not available for your current group. Please switch to another model (request id: 202612100925111252359OzZE5Lji) (01a25f455b5f78d8bbdf4d31b7164eae/01a25f45-5b19-77a5-994a-e9023bf7fdef) |
| WorkBuddy | 2.181.0 | `custom-local:deepseek-v4-pro` | 通过 | — | 5.0s | 可用 |
| WorkBuddy | 2.181.0 | `custom-local:z-ai/glm-5.3-free` | 失败 | model | 4.1s | 模型/服务端报错：404 Not found. (request id: 20261210092520334456qZEP28JQ) (01a25f457ab87b91a0e97a4d25ff6fe4/01a25f45-7a6d-74fc-81a1-25d6f20e0607) |
| DeepSeek Harness | 0.2.0 | `deepseek-flash` | 通过 | — | 2.0s | 可用。 |
| DeepSeek Harness | 0.2.0 | `deepseek-v4-pro` | 通过 | — | 1.6s | 可用 |
| Codex | 0.174.0 | `gpt-6.2-sol` | 失败 | 地区限制 | 14.9s | 模型/服务端报错：unexpected status 403 Forbidden: Country, region, or territory not supported, url: https://api.openai.com/v1/responses, cf-ray: a67b340a6df409c8-HKG |
| Codex | 0.174.0 | `gpt-6.2-astra` | 失败 | 地区限制 | 14.1s | 模型/服务端报错：unexpected status 403 Forbidden: Country, region, or territory not supported, url: https://api.openai.com/v1/responses, cf-ray: a67b34630da10865-HKG |
| Codex | 0.174.0 | `gpt-6-astra` | 失败 | 地区限制 | 15.3s | 模型/服务端报错：unexpected status 403 Forbidden: Country, region, or territory not supported, url: https://api.openai.com/v1/responses, cf-ray: a67b34c258d802be-HKG |
| Codex | 0.174.0 | `gpt-6.1-sol` | 失败 | 地区限制 | 15.1s | 模型/服务端报错：unexpected status 403 Forbidden: Country, region, or territory not supported, url: https://api.openai.com/v1/responses, cf-ray: a67b3520bfac14b4-HKG |
| Codex | 0.174.0 | `gpt-6.1-terra` | 失败 | 地区限制 | 14.3s | 模型/服务端报错：unexpected status 403 Forbidden: Country, region, or territory not supported, url: https://api.openai.com/v1/responses, cf-ray: a67b357a08245dfc-HKG |
| Codex | 0.174.0 | `gpt-6-sol` | 失败 | 地区限制 | 14.9s | 模型/服务端报错：unexpected status 403 Forbidden: Country, region, or territory not supported, url: https://api.openai.com/v1/responses, cf-ray: a67b35d75ada7eb7-HKG |
| Codex | 0.174.0 | `gpt-6-luna` | 失败 | 地区限制 | 14.6s | 模型/服务端报错：unexpected status 403 Forbidden: Country, region, or territory not supported, url: https://api.openai.com/v1/responses, cf-ray: a67b3632e80f09f8-HKG |
| Codex | 0.174.0 | `gpt-5.6-sol` | 失败 | 地区限制 | 15.4s | 模型/服务端报错：unexpected status 403 Forbidden: Country, region, or territory not supported, url: https://api.openai.com/v1/responses, cf-ray: a67b3693191be8d4-HKG |
| Codex | 0.174.0 | `gpt-5.6-terra` | 失败 | 地区限制 | 15.0s | 模型/服务端报错：unexpected status 403 Forbidden: Country, region, or territory not supported, url: https://api.openai.com/v1/responses, cf-ray: a67b36f11a250994-HKG |
| Codex | 0.174.0 | `gpt-5.6-luna` | 失败 | 地区限制 | 15.3s | 模型/服务端报错：unexpected status 403 Forbidden: Country, region, or territory not supported, url: https://api.openai.com/v1/responses, cf-ray: a67b3750ce46983b-HKG |
| Codex | 0.174.0 | `gpt-5.5` | 失败 | 地区限制 | 14.9s | 模型/服务端报错：unexpected status 403 Forbidden: Country, region, or territory not supported, url: https://api.openai.com/v1/responses, cf-ray: a67b37adcf5f0446-HKG |

## 如何使用这份结果

- **通过**：这个模型在当前机器、当前账号、当前网络下可以真实调用。
- **DeepSeek Harness**：两行来自 2026-12-11 的单独重跑（`node build/modeltest.js --agent=deepseek --timeout=120`），其余 37 行保留 2026-12-10 的原记录；两次结果按真实时间合并，没有改写旧行。
- **服务端额度**：不是 BiTeam 的缺陷。OpenCode 免费池的账号级额度用完后，所有 `*-free` 模型会一起拒绝；换模型或等额度重置。
- **需要登录**：CLI 自己的登录态与桌面应用无关。按聊天里给出的 `/login` 命令在终端登录一次。
- **地区限制 / 上游拒绝**：模型提供方按账号、地区或网络拒绝，应用无法绕过，界面会原样显示。
- **API 接入**：没有包含在本表里。密钥只在 Electron 主进程解密，普通 Node 脚本拿不到；在设置里用「测试」按钮验证。
