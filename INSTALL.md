# BiTeam 2.11.0 安装说明

这个包里三个平台的程序都是**打好包的成品**，不需要装 Node、不需要编译、不需要联网下载运行时。内置了 OpenCode 智能体，解压后第一次打开就能用。2.5.0 起还可以直接接入你自己选的模型 API（Kimi、豆包、智谱、通义、DeepSeek、OpenAI、Claude、Gemini、本地 Ollama 等）；2.6.2 修好了国产平台接入的地址/模型拉取、新建助手时模型列表串台，以及 WorkBuddy 登录命令被强制 headless 变量挡住的问题；2.6.3 修好了接力/验收阶段进度从不显示、OpenCode 免费额度耗尽后空等 90 秒的问题；2.6.4 把 Codex / WorkBuddy 的登录做成应用内一键完成，不再需要另开终端；2.6.5 修复了 WorkBuddy 默认模型选到 404/未登录项、404 被误判成空回复、WorkBuddy 会话续接与只读验收、ZCode 单对象输出被 stall 误杀，以及 OpenCode 失效模型回退项；2.6.6 逐个回查了所有可见按钮，修掉了没接线的控件，并关掉互斥冲突：运行中不能再改群聊/助手/接入，安装与登录不能同时进行或与发送并行，安装可以真正取消，保存状态只接受主题和校验过的设置；同时修好了 WorkBuddy 只读验收人的权限参数，验收人现在真的能读取项目文件，但仍然不能写文件。2.6.7 接入了 DeepSeek Harness 应用自带的 `dsh`：不需要另装命令行，检测到应用即可用；headless 事件流、`--session-id` 续接、通过全局 `--patch` 切换 `deepseek-flash` / `deepseek-v4-pro` 均已在真机跑通，`~/.dsh` 里的 zstd 压缩会话也能只读导入上下文；同时修掉「恢复只读验收会话导致写操作被沙箱拒绝、模型却回复成功」的缺陷，应用会自动新建可写会话重试并如实提示。2.6.8 把 DeepSeek 免费模型做成一键启用：设置里的「免费模型」直接创建/复用 DeepSeek Harness 助手，**不需要你的 API Key**，模型选择器可切 `deepseek-flash` / `deepseek-v4-pro`；付费 DeepSeek API 预设仍保留，但明确标注需自己的 Key；所有 HTTP 模型请求改走 Electron 网络栈，跟随系统代理与证书，修改接口地址时不会把旧 Key 带到新主机。2.6.9 修复了长任务被 16 轮工具上限误杀的问题：单轮上限提高到 40 轮 / 96 次工具调用，并加入「连续相同调用、连续相同结果」守卫，真正卡死的循环会提前停止；同一失败只显示一次，失败交付卡标为「未完成」；Windows / Linux 移除原生菜单栏，macOS 只保留应用、编辑、窗口三项；DeepSeek 付费 API 预设的模型名更正为服务端实际支持的 `deepseek-chat` / `deepseek-reasoner`（默认推荐的免费路线仍然不需要 Key）。2.7.0 把 API 模型回答改成流式读取并按动画帧合并重绘，同一回合的只读工具改为并行执行，临时网关错误自动重试一次；接力中某一棒失败不再终止整条链，而是把失败原因和已落盘改动交给下一棒核对后继续，连续两棒失败才停止；项目快照从每棒两次降为整轮 N+1 次，事件按群聊隔离。2.8.0 增加可选的 Hindsight 长期记忆：连接你自己部署的 Hindsight 服务后，每个群聊有独立记忆库，每轮用户请求共享一次召回，成功回合异步写入（写入前脱敏），跨平台导入的会话也可写入；设置页提供真实的连接测试、召回预览、记忆总结与记忆库状态。Hindsight 是独立服务，**应用不内置运行时**；不启用时其余功能与安装方式完全不变。2.9.2 用内置 OpenCode 1.19.6 把检测、模型枚举、`run --format json` 事件、工具权限、会话续接、错误分类、上下文数据库路径逐环节对了一遍：修掉多步工具回合只保留最后一步用量、`--agent plan` 仍可写文件、`PWD` 未同步导致相对路径写到项目外、失效会话整轮判死、未知模型被通用错误盖住等问题；模型回退名单更新为最近一次真实枚举，并明确免费池会轮换。2.9.1 对豆包工作、WorkBuddy、ZCode、Kimi、Qoder 等国内工具做了全链复查：补齐三平台数据目录推导，修掉 Windows `.cmd` 启动把用户提示词交给 `cmd.exe` 解析的问题，并用真实 macOS 会话验证读取器；Windows/Linux 路径与批处理启动只有确定性单测，边界见 README 第十节。2.9.0 为每个群聊自动创建独立 Git worktree，多个 Agent 可以同时改不同副本、互不覆盖；右栏「隔离」页可以按改动行写批注，让助手带着批注继续改，确认后一键应用回原项目，或直接删除临时工作区；顶部「聊天 / 终端」无缝切换，每个群聊保留自己的常驻 shell 和最近 300KB 输出，查报错不用重开终端、也不丢聊天上下文。隔离工作区要求项目本身是至少有一次提交的 Git 仓库；未跟踪文件不会复制进临时工作区；全屏 TUI（vim/top）请使用系统终端。2.10.0 不新增接入方式，专注把整个界面做顺手：⌘K / Ctrl+K 命令面板、`?` 快捷键速查、左右面板折叠并记住布局、群聊搜索、新用户三步引导与示例指令、消息复制/引用/编辑/失败重试、代码块复制、跳到底部、设置四分区、助手角色预设、右栏角标与空状态，以及焦点管理与无障碍语义。2.11.0 做了一轮多智能体协同与长期记忆的全链盲测：新增确定性协同盲测 82 项与真实 Electron 全链路盲测 125 项，修掉验收未通过进不了收件箱、Hindsight 状态串房间、结构化记忆重复计数、验收人文件清单静默截断、隔离工作区附件路径越界、记忆预算/条数/候选开关存不进设置等缺陷；全量确定性套件 1132/1132；细节与回归结果见 README。

| 你的电脑 | 用哪个文件夹 |
| --- | --- |
| Mac，M1/M2/M3/M4 芯片 | `macOS-AppleSilicon/` |
| Mac，Intel 芯片 | `macOS-Intel/` |
| Windows 10 / 11，64 位 | `Windows-x64/` |

不确定 Mac 是哪种芯片：左上角苹果菜单 →「关于本机」，看「芯片」一行。写着 Apple M 开头的就是 AppleSilicon，写着 Intel 的就是 Intel。

> **先确认系统版本**：macOS 需要 **13.0（Ventura）或更高**。如果你还在 macOS 12 或更早，这个包打不开，别白下这 170 多 MB。Windows 需要 64 位的 Win10 / Win11。

---

## macOS 安装

### 双击安装（推荐）

1. 打开对应你芯片的那个文件夹。
2. **右键**点 `install.command` → 选「打开」。
3. 弹出「确定要打开吗」时点「打开」。

脚本会自动做三件事：去掉系统隔离标记、把 BiTeam 复制进「应用程序」、启动它。

> **为什么必须右键「打开」而不是直接双击？**
> 这个应用没有购买 Apple 开发者证书（一年 99 美元），只做了本地签名。macOS 对这类应用的默认策略是拦住。右键「打开」是告诉系统「我知道这来自未认证的开发者，我确认要运行」。只需要确认这一次，以后正常双击即可。

### 如果 `install.command` 打不开

有些系统对脚本的限制更严。手动做同样的事：

1. 把 `BiTeam.app` 拖进「应用程序」文件夹。
2. 打开「终端」（聚焦搜索里输入 Terminal）。
3. 粘贴下面两行，按回车（第一行可能需要输入你的开机密码）：

```sh
sudo xattr -dr com.apple.quarantine /Applications/BiTeam.app
open /Applications/BiTeam.app
```

### 卸载

把「应用程序」里的 `BiTeam.app` 拖进废纸篓。会话数据在 `~/Library/Application Support/BiTeam/`，想彻底清干净就把这个文件夹也删掉。

---

## Windows 安装

免安装：整个 `Windows-x64` 文件夹就是程序。

1. 把 `Windows-x64` 文件夹解压到你想放的位置（比如 `D:\BiTeam`）。
2. 双击文件夹里的 `run.bat`，或者直接双击 `BiTeam.exe`。
3. 首次运行会弹蓝色的 SmartScreen 窗口，因为 `BiTeam.exe` 没有代码签名证书：
   点「**更多信息**」→「**仍要运行**」。只需要做这一次。

> 想让它出现在开始菜单：右键 `BiTeam.exe` →「发送到」→「桌面快捷方式」，然后把快捷方式拖进开始菜单。程序本身不动。

### 卸载

删掉整个文件夹。会话数据在 `%APPDATA%\BiTeam\`，想彻底清干净就把这个文件夹也删掉。

---

## 第一次打开之后

界面里默认已经有一个叫「项目群聊」的对话。左上角「＋」新建群聊时选一个项目目录，之后智能体就只在这个目录里干活。

**内置的 OpenCode 不需要安装、不需要配置**，选中它直接发消息即可。它用的是 OpenCode 的免费模型池；免费额度用完后会提示需要订阅，这是 OpenCode 官方策略，不是本应用的限制。此时可以改用你本机已装好的其他智能体，或在助手弹窗里点「去安装」装一个（Claude Code、Codex、Gemini、Qwen、Copilot、Cline、Aider 等）。

### WorkBuddy 第一次使用：应用内一键登录

WorkBuddy 桌面应用的登录，和它自带命令行 `codebuddy-lite-wb` 的登录**是分开的**。只在应用里登录，BiTeam 调用 CLI 时仍会得到 `Authentication required`。2.6.4 起不用再开终端：

1. 在助手编辑弹窗里选中 WorkBuddy，点「一键登录 / 换账号」；如果已经发过消息并遇到认证错误，也可以直接点那条错误消息下方的「一键登录 WorkBuddy」。
2. 应用会调用 WorkBuddy 自带的 CLI 走 ACP 授权流程，弹出它返回的授权方式（如 iOA / 外部账号），选一个后按提示在浏览器里完成。授权方式列表是 CLI 实时返回的，不是写死的。
3. 登录成功后应用自动重新检测、重读模型列表，回到对话框重新发送即可。

> 如果 WorkBuddy 更新后 ACP 授权流程有变化，应用会如实显示失败原因，并在错误消息里保留 `node .../codebuddy-lite-wb.mjs` + `/login` 的终端兜底命令。登录命令会先清掉 `CODEBUDDY_FORCE_HEADLESS_BUNDLE` 与 `CODEBUDDY_FORCE_LITE_WB_BUNDLE`，否则 CLI 会以 headless 模式启动，连 TUI 都不出现。
>
> BiTeam 不会从 WorkBuddy 应用的凭证库或通信数据里提取 token 来「复用」应用登录——那属于提取凭证，即使为了省一步也不做。它只调用官方 CLI 的授权流程，登录态由 CLI 自己保存。ACP 本地通道的口令只留在主进程，界面和日志里都看不到。

### DeepSeek 免费模型：一键启用，不需要 API Key（2.6.8，推荐）

设置 →「免费模型」→ DeepSeek 一行点「启用」。应用会自动：

1. 检查本机有没有 DeepSeek Harness 自带的 `dsh`；没有就打开安装说明，装好并登录 Harness 后点右上角 ⟳ 重新检测。
2. 创建（或复用）一个 `agent` 为 DeepSeek、**不绑定任何模型接入**的助手，默认模型 `deepseek-flash`。
3. 把这个助手设为当前群聊的回答者；输入框下方的模型选择器会显示 `默认：deepseek-flash`，也可以直接切到 `deepseek-v4-pro`。

全程不需要填 Key、不需要开终端、不会写 `secrets.json`，也不会请求你的 DeepSeek API Key。免费额度由 DeepSeek Harness 应用自己的登录账号提供。助手编辑弹窗里的 DeepSeek 预设下方也有「一键启用免费模型」，不用退出弹窗重找入口。

> 如果你确实有自己的 DeepSeek 开放平台 API Key，仍可在「模型接入 → DeepSeek 官方 API」里填写；那是付费路线，与免费路线互不影响。已保存 Key 的接入如果修改接口地址或协议，应用会拒绝保存并要求输入新 Key，避免把旧 Key 发到新主机。

### DeepSeek Harness 第一次使用

不需要在终端里启动 `dsh`，也不需要单独安装命令行。先装好 DeepSeek Harness 桌面应用，然后在 BiTeam 右上角点 ⟳ 重新扫描；助手编辑弹窗里出现「DeepSeek Harness」即可选中。BiTeam 会直接调用应用包内的 `dsh`，模型选择器里是两个服务端真实支持的名称：`deepseek-flash`（默认）和 `deepseek-v4-pro`。

- 选模型不是摆设：headless 没有 `--model` 参数，BiTeam 会写一个临时 YAML，通过全局 `--patch` 覆盖 `agent-default-model`，再启动这一回合。
- 会话会续接：第二轮、接力和追问都带 `--session-id`，智能体记得上一轮创建的文件。
- 只读验收：验收回合在只读沙箱里运行，不能写文件。dsh 会把权限模式记进会话；BiTeam 不会把验收会话留给下一轮制作任务，若遇到旧版本留下的只读会话，会自动新建可写会话重试一次，并在聊天里说明。
- 上下文导入：右栏「上下文」会读取 `~/.dsh/sessions` 里的 zstd 压缩会话（只读、不落盘），本机实测 208 个会话可列出和导入。

### Codex 第一次使用：应用内一键登录

BiTeam 会自动找两个位置：`PATH` 里的 `codex`，以及 ChatGPT.app 内置的 CLI。找不到时先在助手编辑弹窗里点「一键登录 / 换账号」：

1. 应用通过 `codex login --device-auth` 拿到 OpenAI 官方设备授权地址和一次性代码，自动在浏览器打开授权页，并把代码显示在对话框里（可复制）。
2. 在浏览器里确认后，应用用 `codex login status` 核对登录状态；只有核对成功才显示成功，不会提前报「已登录」。
3. 成功后自动重读模型列表。模型列表来自 `codex debug models`，如果某个模型报「not supported when using Codex with a ChatGPT account」，换成列表里有的名字即可。非 git 项目也能直接跑；验收回合使用只读沙箱，不会改你的文件。

> 设备授权页只允许 `auth.openai.com` / `chatgpt.com` 官方域名；终端 `codex login` 仍可作为兜底，但不是必需步骤。

### 接入你自己的模型 API（可选）

如果你有 Kimi、豆包、智谱、通义、DeepSeek、OpenAI、Claude、Gemini 等平台的 Key，或者本机跑着 Ollama / LM Studio：

1. 点左下角「设置」→「模型接入」→「新建接入」。
2. 选一个预设（比如「Kimi / 月之暗面」「豆包 / 火山方舟」），地址会自动填好；也可以选「自定义 OpenAI 兼容」填你自己的网关地址。地址可以直接粘贴服务商文档里的完整调用端点（`…/chat/completions`、`…/messages`、`…:generateContent`），保存时会自动归一化。
3. 填 API Key →「保存」，再点「测试连接」确认能用。点「拉取模型」可以从平台读取模型列表；模型候选只属于当前这一个接入，切换预设或助手时旧候选会被清空，不会把上一家的模型 ID 带进新表单。
4. 回到助手编辑，把「运行方式」切到「模型 API」，选刚建的接入和模型。

> Key 只交给主进程，用系统密钥链（macOS Keychain / Windows DPAPI）加密后单独存进 `secrets.json`，**不会写进会话的 `biteam.json`，也不会再回传给界面**。如果系统加密不可用，界面会明确标「明文保存」，不会假装已加密。没填 Key 时界面会标「未填 Key」，调用会失败，不会伪造成功。

> WorkBuddy、Cursor、Qoder 没有公开的模型 API，所以这里没有为它们编造预设。Qoder 的会话上下文仍可读取；如果你要用 Qoder 背后的模型，用同源的「通义 / DashScope」预设即可。

右栏「上下文」可以直接读本机 OpenCode、ZCode、WorkBuddy、Kimi Work、Qoder、Codex、Claude Code 的历史会话，折进当前群聊接着做。豆包工作的聊天库（`messages.db` / `im.db`）在本机是加密的，界面不会假装读到了；能读的是它留在本机的**执行快照**（任务时间、改过哪些文件、跑过哪些命令），标为「部分可读」。导入的每一段都写明「任务执行快照」，不会被冒充成对话。

> Claude Code 的读取器已实现，但本机没有真实会话可供核对，属于「已实现、未实测」；另外六个完整读取器都拿真实会话跑通过。豆包工作是部分读取：只读执行快照，不解密聊天库。

> 对话框底部可以直接选「助手」和「模型」：选当前群聊由谁回答、这一轮用哪个模型，选择按群聊保存，重开应用仍在。输入框里显式的 `@名字` 仍然优先。模型留空就用助手或接入的默认模型；一旦选定，这一轮报错也不会被自动换掉。ZCode 这类不支持选模型的 CLI、没安装的 CLI、已删除的接入，会禁用选择框并写明原因，不会给一个选了也没用的假选项。

右栏「记忆」分本群聊 / 全局两级。每一条可以选择类型（代码、仓库、工作、偏好、流程、备注）、打标签、置顶；发消息时只挑与当前任务相关的记忆注入，不是把所有历史一股脑塞给模型。一轮完成并真实改到文件后，应用会整理出一条「待确认」候选，你可以确认或忽略；旧的纯文本记忆会自动迁移，不会丢。

多个助手协作时，接力棒之间传的是一份任务包：上一棒的原任务、结果、宿主实测的文件改动、验收结论，以及「先复核事实、不要重复已完成工作」的提示。哪一棒失败就停在那一棒并写明原因，不会把整段聊天记录直接甩给下一个模型。

本机会自动检测这些 CLI：Claude Code、Codex、Cursor Agent、Gemini、Qwen、ZCode、WorkBuddy、Qoder、CodeBuddy、Kiro、Cline、Kilo、Goose、Aider、Copilot、Grok、DeepSeek 等。装了的直接出现在列表里，没装的可以一键安装：在助手编辑弹窗里点「去安装」，选目标后装进应用自己的 `runtime/` 目录（macOS 为 `~/Library/Application Support/BiTeam/runtime`，Windows 为 `%APPDATA%\BiTeam\runtime`），不需要 sudo，也不动系统环境。ZCode / WorkBuddy 只随各自的应用分发，界面会提示先装对应应用；WorkBuddy 装好后可在应用内直接「一键登录」，Codex 同样。

> ZCode 和 WorkBuddy 的 CLI 都是 Node 脚本；应用会优先用本机 `node`，没有就用 Electron 自带的 Node 运行，因此不要求你另外装 Node。ZCode 从非启动器调用时需要的内置 provider 配置由应用自动补齐，不会再报 `无法定位 CLI ZCode Built-in Provider Config`。

### 接入 Hindsight 长期记忆（可选，服务需另行部署）

Hindsight（[github.com/hindsightai/hindsight](https://github.com/hindsightai/hindsight)）是一个独立服务，**不包含在 BiTeam 安装包里**。官方嵌入运行时需要 Node ≥22、`uv`/`uvx` 并下载约 1.5 GB 的 Python 环境，所以 BiTeam 只通过 REST 连接，不替你安装。

1. 按 Hindsight 自己的文档部署服务：本机可以用 Docker / pip 起在 `http://127.0.0.1:8888`，也可以使用托管 API。
2. 打开 BiTeam 的「设置 → Hindsight 长期记忆」：
   - 勾选「启用 Hindsight 长期记忆」；
   - 填「服务地址」。可直接粘贴文档里的 `…/v1/default/banks/…` 端点，保存时会归一化成根地址；
   - 本机服务通常可留空 API Key；远程服务一般需要 Key，填在单独的输入框；
   - 按需修改「记忆库前缀」、召回预算、自动召回 / 自动写入 / 导入写入三个开关。
3. 点「测试连接」。它会真实请求 `/health`、`/version` 和有认证的银行列表，显示延迟与记忆库数量；失败原因原样显示，不会因为填了地址就显示「已连接」。
4. 点「保存长期记忆」。之后每个群聊默认绑定 `${前缀}-${群聊ID}` 的记忆库；也可以在新建 / 编辑群聊时显式填库名。

使用与边界：

- 每轮用户消息只召回一次，本轮所有制作 / 接力 / 验收角色共用同一块结果；服务不可用或超时会熔断并继续用本机结构化记忆，不会卡住模型回合。自动召回同时受「把项目记忆注入每次对话」总开关控制；关掉它后 Hindsight 不再自动召回，但设置页的「召回预览」仍可手动使用。
- 只有成功完成的回合才异步写入；写入前会脱敏 Key、Token、私钥和 URL 密码。`queued` 只表示主进程已接受，不代表 Hindsight 已完成抽取与落库。
- 远程地址必须是 HTTPS；`http://` 只接受 `localhost` / `127.0.0.1` / `::1`。Key 只交给主进程，保存在 `secrets.json` 的加密保险箱里，不写 `biteam.json`、不回传界面；改服务地址必须重新输入 Key。
- 跨机器导出上下文包时只带记忆库 ID，不带服务地址和 Key；另一台机器导入后若群聊尚未绑库，会自动采用包里的 ID。两边连同一个 Hindsight 才能共享同一段项目记忆。
- 本版对 Hindsight 的验证是 50 项本地 mock HTTP 契约测试，另有 `build/teamblind.js` 用本地 mock Hindsight 在真实 Electron 窗口里跑通召回 / 写入 / 脱敏 / 503 降级全链路；**没有对真实 Hindsight 服务做端到端联调**，真实部署后的召回质量、写入延迟与认证方式需你自己验证。

---

## 校验下载是否完整

发布目录的 `SHA256SUMS.txt` 里有各个分发包的校验和。macOS 上验证：

```sh
shasum -a 256 -c SHA256SUMS.txt
```

Windows 上（PowerShell）：

```powershell
Get-FileHash .\BiTeam-2.11.0-all-platforms.zip -Algorithm SHA256
```

拿到的值和发布页上给出的值比对，一致就说明文件在传输中没有损坏或被篡改。

macOS 还可以直接校验应用包本身（这会逐字节验证 `BiTeam.app` 的完整性，解压后跑一次即可）：

```sh
codesign -v --deep --strict /Applications/BiTeam.app && echo 完整
```

打印「完整」就说明应用本体没有被改动过。这条命令验证的是本地签名——它证明文件完整，但不证明我是谁（没有 Apple 开发者证书）。

---

## 这个包里有

| 文件 | 说明 |
| --- | --- |
| `macOS-AppleSilicon/` | Mac（M 系列芯片）成品，含 `install.command` |
| `macOS-Intel/` | Mac（Intel 芯片）成品，含 `install.command` |
| `Windows-x64/` | Windows 64 位免安装成品，含 `run.bat` |
| `INSTALL.md` | 本文件 |
| `REVIEW.md` | 这一版的代码审查报告：改了什么、为什么改、哪些没验证 |
| `SHA256SUMS-downloads.txt` | 单独下载的各个包的校验和；本合并包自身的 SHA256 见发布目录的 `SHA256SUMS.txt` |

发布目录里另有 `BiTeam-2.11.0-src.zip`（已打入本合并包）与 `BiTeam-2.11.0-github.zip`：前者是纯源码包，后者是带 `.github/workflows`（CI + Release）和 `scripts/deploy-github.sh` / `.ps1` 的 GitHub 一键部署仓库包。解压 `github.zip` 后执行 `sh scripts/deploy-github.sh --release`（Windows 用 `deploy-github.ps1 -Release`）即可推送仓库并触发三平台成品自动构建；**这两个工作流已在 GitHub 上实跑过**（[CI run 51914748282](https://github.com/yaxwell/BiTeam/actions/runs/51914748282) 全绿 1138/1138，[Release run 51914826797](https://github.com/yaxwell/BiTeam/actions/runs/51914826797) 成功发布 `v2.11.0` 的 9 个资产），细节见 `GITHUB-DEPLOY.md`。

关于「哪些没验证」，`REVIEW.md` 的第八节写得很直白，建议看一眼：Windows 版是按 Windows 语义写的，但打包这台机器是 macOS，**没有在真实 Windows 上运行过**；模型 API 里 OpenAI 兼容协议已在真实端点、真实账号上跑通全链路（59/59，见 `REVIEW.md`），Anthropic 与 Gemini 原生协议仍只用本机模拟服务验证过——本机没有这两个平台可用的真实账号。macOS 两个版本都实机跑过自检。

---

## 系统要求

| 平台 | 要求 |
| --- | --- |
| macOS | **13.0 或更高**（Ventura 及之后）。这是 Electron 45 定的下限，写在应用包的 `LSMinimumSystemVersion` 里，实测确认过 |
| Windows | Windows 10 / 11，64 位 |

磁盘占用：macOS 版约 430 MB，Windows 版约 560 MB（大头是内置的 OpenCode 运行时，约 174–203 MB）。

程序运行时不会向你选的项目目录之外写东西，也不会写系统目录。卸载就是删文件夹。
