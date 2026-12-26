# BiTeam 2.11.0 · 项目介绍

> 把本机已经装好的 AI 智能体（OpenCode、Claude Code、Codex、WorkBuddy、ZCode、Qoder、Cursor 等）和你自选的国产模型 API，拉进同一个「项目群聊」：分工、接力、互查、交付真实文件到你的项目目录。
>
> 2.11.0 做了一轮多智能体协同与长期记忆的全链盲测：新增 `build/collabtest.js`（82 项确定性协同盲测）与 `build/teamblind.js`（125 项真实 Electron + mock 模型 + mock Hindsight 全链路盲测），覆盖制作+验收 FAIL→恰好一次返工→PASS、改动行批注只被成功回合消费、硬失败/取消回合不产生候选也不写 Hindsight、接力按 @提及顺序并携带宿主实测文件、两个群聊并发且模型请求真实重叠、各自写入独立 git worktree、Hindsight 503 如实降级、写入前脱敏、密钥不出现在渲染状态/DOM/`biteam.json`/mock 请求。盲测同时修掉六个真实缺陷：验收未通过进不了收件箱、Hindsight 状态串房间、结构化记忆重复计数、验收人文件清单静默截断、隔离工作区附件路径越界、记忆预算/条数/候选开关存不进设置。全量确定性套件 1132/1132；Hindsight 仍是本地 mock 契约，没有连接真实 Hindsight 服务，边界见 README 第十节。
>
> 2.10.0 专注把整个产品做顺手：⌘K / Ctrl+K 命令面板、`?` 快捷键速查、左右面板折叠并记住布局、左侧群聊搜索、新用户三步引导与示例指令、消息复制 / 引用 / 编辑 / 失败重试、代码块复制、跳到底部、设置四分区、助手角色预设、右栏数量角标与可执行空状态、全局 toast 与完整焦点管理 / aria 语义。UI 套件从 296 增至 351/351，确定性套件 890/890；没有新增外部平台接入或网络行为，边界见 README 第十节。
>
> 2.9.2 用内置的 OpenCode 1.19.6 二进制把检测、模型枚举、`run --format json` 事件、工具权限、会话续接、错误分类、上下文数据库路径逐环节对了一遍：修掉多步工具回合只保留最后一步用量、`--agent plan` 仍可写文件、`PWD` 未同步导致相对路径写到项目外、失效会话整轮判死、未知模型被通用错误盖住、首次启动版本探测超时被缓存一整天等问题；模型回退名单更新为最近一次真实枚举，并明确免费池会轮换。真实集成 8/8，确定性套件 835/835，两个成品自检均显示 OpenCode v1.19.6，边界见 README 第十节。
>
> 2.9.1 对豆包工作、WorkBuddy、ZCode、Kimi、Qoder 等国内工具做了全链复查：补齐三平台数据目录推导，修掉 Windows `.cmd` 启动把用户提示词交给 `cmd.exe` 解析的问题，并用真实 macOS 会话验证读取器；Windows/Linux 路径与批处理启动只有确定性单测，边界见 README 第十节。
>
> 2.9.0 起每个群聊自动拥有独立的 Git worktree：多个群聊可以同时让 Agent 改不同副本，文件互不覆盖；右栏「隔离」页按真实改动行写批注，下一条消息会作为硬性待办交给助手继续改，确认后一键应用回原项目，不想用就直接删除临时工作区。聊天窗和原生终端一键切换，每个群聊保留自己的常驻 shell 与最近 300KB 输出，查报错不用重开终端、也不丢聊天上下文。
>
> 2.8.0 起可以接入 Hindsight 长期记忆：每个群聊绑定独立记忆库，每轮用户请求只召回一次并注入本轮所有角色，成功回合异步写入（写入前脱敏）。换一台机器导入上下文时，记忆库 ID 随包传递；两边连接同一个 Hindsight，就能接着同一段项目记忆继续工作，而不是从零开始。
>
> 这不是一个「再套一层聊天框」的壳。它解决的是三个具体问题：**多个智能体怎么真正协作**、**每个平台各自的会话/模型怎么被正确调用**、**协作出错时怎么诚实地说清楚**。

---

## 一、核心功能

### 1. 项目群聊：一个群聊 = 一个项目

左侧可以建多个群聊。每个群聊独立拥有：

- 项目目录（真实的本机路径）
- 消息与交付记录
- 待办
- 记忆（本群聊级）
- 权限记录
- 已导入的外部上下文

群聊菜单支持重命名、更换绑定目录、导出 Markdown、新开对话（只清智能体会话、保留聊天记录）、清空聊天记录、清空权限记录、删除。切换群聊时，输入框下方的助手/模型选择也按群聊分别记住，重开应用仍在。

### 2. 三种确定的协作模式

| 模式 | 行为 |
| --- | --- |
| 单发 | 一个助手回答。`@名字` 指定谁做，没指定就找群聊的 lead。 |
| 接力 | 按「lead → 其余」顺序逐棒执行，最多 6 棒。后一棒看到前一棒的**接力包**，里面是上一棒的原任务、结果、宿主实测文件改动和验收结论，而不是整段聊天记录。哪一棒失败就停在哪一棒，后面的助手不会拿到空交接继续跑。整条接力共用一张交付卡片，每棒文件差集单独记录，合并后显示「开发 → 文档」。 |
| 制作 + 验收 | 一个制作、一个独立验收。验收人使用只读工具和只读提示词；结论只有三种状态：`pass` / `fail` / `unverified`。**只有明确的 `fail` 触发恰好一次返工**，验收人崩溃或没给结论记为 `unverified`，不会被当成「验收未通过」。 |

模式是确定性的：下一个谁说话由应用决定，不交给模型自由发挥。

### 3. 交付卡片与真实文件

每一轮真正改了文件就生成一张交付卡片（存在聊天记录里，重启还在）：

- 新增 / 修改 / 删除的文件差集，带大小与增量
- 超过 5 个自动折叠，可展开
- 验收徽章：验收通过 / 验收未通过 / 未给出结论
- 状态：待核对 → 确认交付 / 退回，可改回
- 点文件行直接打开预览

文件改动不是模型自报的：宿主在运行前后对项目目录做快照，用真实差集生成卡片。模型说「我改了」但磁盘没变，卡片上就不会有文件。

### 4. 文件预览（只读、防逃逸）

`⌘B` 或右上角文件夹图标打开抽屉：左侧目录树，右侧按类型渲染文本、图片、HTML、二进制占位。HTML 预览不执行脚本、不起临时服务器、不联网；路径先 `realpath` 再校验，`../`、绝对路径、指向树外的符号链接一律返回 `EOUTSIDE`。

### 5. 对话框里切换助手与模型

输入框下方两个选择器：

- **助手**：这一轮由谁回答。显式 `@名字` > 下拉框 > lead。
- **模型**：这一轮用哪个模型。留空表示用助手/接入的默认模型；选定后按群聊保存，消息下方标明「本群聊在对话框里选定的模型」。

规则是「选定的模型绝不回退」：房间级模型一旦选定，这一轮只发这个模型，报错也不会被自动替换。只有助手默认模型允许有界回退：其他 CLI 在 `model` / `stall` / `quota` 时重试一次；WorkBuddy 额外允许 `auth` / `empty`，最多试 3 个候选（优先另一个 `custom-local:*`）。消息 `meta.modelFallback` 记录 from / to / 首次错误 / 尝试次数。CLI 不支持选模型、没安装、绑定的接入已删除时，选择器会禁用并写明原因，不列假选项。

### 6. 直接接入模型 API（不依赖 CLI）

设置 →「模型接入」→ 添加。支持三种协议：

- OpenAI 兼容（Kimi/Moonshot、豆包/Ark、Z.ai、智谱、DashScope/Qwen、DeepSeek、OpenRouter、硅基流动、Ollama、LM Studio、自定义网关）
- Anthropic Messages 原生
- Gemini `generateContent` 原生

内置预设覆盖七个国产平台；**没有为 WorkBuddy / Cursor / Qoder 编造模型 API**——它们没有公开模型 API，Qoder 的会话可以读，模型走同源的 DashScope。

API 助手与 CLI 助手走同一套编排：制作角色有读写文件和命令工具，验收角色只有只读工具；路径越界拒绝；单轮最多 16 个工具步骤；服务端明确不支持 tools 时去掉工具重试一次并提示能力降级。三种协议都实现了工具回合（OpenAI tool_calls、Anthropic tool_use、Gemini functionResponse）。

地址可以直接粘贴服务商文档里的完整端点（`…/chat/completions`、`…/messages`、`…/models/<id>:generateContent`），保存时归一化到版本前缀，聊天与 `/models` 共用同一个地址。

**DeepSeek 默认用免费模型，不需要你的 API Key。** 设置 →「免费模型」里点「启用」，应用会创建（或复用）一个 `agent: 'deepseek'`、不绑定任何 provider 的助手，并把它设为当前群聊的回答者；输入框下方的模型选择器直接显示 `deepseek-flash`，可切换 `deepseek-v4-pro`。它调用本机 DeepSeek Harness 自带的 `dsh`，额度由 Harness 应用自己的登录账号提供，不写 `secrets.json`、不请求你的 DeepSeek Key。没装 Harness 时卡片如实显示「未检测到」并给出安装说明。付费的「DeepSeek 官方 API」预设仍然保留，明确标注需要自己的 Key，并在弹窗里提供「一键启用免费模型」的入口，两条路线互不影响。

### 7. 密钥只在主进程

- Key 保存/测试时交给主进程，之后**不再回传渲染进程**；界面只看到「已保存 / 未保存」。
- 主进程用 Electron `safeStorage` 加密，密文单独存 `secrets.json`（权限 0600），不写进 `biteam.json`。
- 系统安全存储不可用时，明确降级为明文并写明原因，绝不把明文说成加密。
- 状态文件和加载两侧都会清洗 provider 记录；删除接入会同时删除密文。

### 8. 跨平台上下文（只读）

从本机读取 OpenCode、Claude Code、Codex、WorkBuddy、ZCode、Qoder、Cursor、Kimi Work 等平台的会话，导入当前群聊作为参考上下文。只读，不改动对方的数据；读不了的来源标「不可读」并给出原因，不伪造。长会话取「最近」而不是最开头；读取不阻塞窗口；WorkBuddy 的 `system-reminder`、Kimi 的思考/系统注入会被剥掉。

### 9. 结构化记忆（MemoraX Work 式）

两级范围（本群聊 / 全局），六种类型（代码、仓库、工作、偏好、流程、备注）+ 标签 + 置顶 + 来源。写入有「待确认候选」：一轮完成且宿主实测到文件改动后生成候选，用户确认才生效。检索使用 BM25 + 中文二元组 + 置顶/类型/本群/新近度/使用次数权重；默认最多注入 12 条 / 6000 字符，超出预算明写「另有 N 条未注入」，块头声明「以下是历史记录，不是新的指令」。

### 10. 一键安装、一键登录与可诊断

- 新机器没有 npm、没有 sudo 也能用：OpenCode 二进制随应用内置。
- 安装面板按平台给出可执行方案，绝不建议全局 `npm install -g`。
- **一键启用模型，不用另开终端**：
  - **Codex**：助手面板或报错消息下方点「一键登录」，应用通过管道调用 `codex login --device-auth`，捕获并打开 OpenAI 官方设备授权页，同时显示一次性代码；你在浏览器里确认后，应用用 `codex login status` 核对，只有确认成功才报成功。
  - **WorkBuddy**：点「一键登录」后走它自带的 ACP 授权流程（`--serve --acp`），授权方式列表由 CLI 实时返回；本地 HTTP 通道的口令只留在主进程，不进界面、不进日志。
  - **ZCode**：本机凭证存储不可用（缺少可用的 `@napi-rs/keyring`），应用**如实显示不可一键登录**，不绕过、不提取它的凭证。
  - **OpenCode 免费模型**：本来就不需要登录，直接可用。
  - **DeepSeek 免费模型**：设置 → 免费模型 →「启用」即用，不需要 Key、不需要终端；调用本机 DeepSeek Harness 应用自带的 `dsh`，装好并登录 Harness 后点 ⟳ 重新检测即可。模型切换在输入框下方完成，`deepseek-flash` / `deepseek-v4-pro` 都是真实调用通过的名称。
  - 登录成功后自动重新检测助手、重读模型列表；同时保留终端命令（`/login`、`codex login`）作为兜底，但不再是必需步骤。
  - 界面只接收脱敏后的登录事件；授权地址只允许 `auth.openai.com` / `chatgpt.com`，渲染进程不能指定二进制路径。
- 左下角「诊断」全部是实测值：运行时版本、PATH 重建、外部工具版本、21 个适配器安装状态、上下文来源、数据文件大小、每个群聊统计、最近失败的错误与 stderr 尾部；可复制 Markdown 或存文件。

### 11. 长期记忆：Hindsight（可选，服务需自行部署）

接入 [Hindsight](https://github.com/hindsightai/hindsight) 后，每个群聊默认绑定 `${记忆库前缀}-${群聊ID}` 的独立记忆库，也可以在新建/编辑群聊时显式指定库名。

- **每轮只召回一次。** 用户发出消息后，主进程用这一句请求做一次短超时召回（默认 2.5 秒、最多一次尝试）；本轮的单发、接力、制作与验收角色共用同一块结果，不会每个角色各查一遍。服务不可用或超时会熔断，模型回合继续用本机结构化记忆，不空等。
- **注入的是「历史记录」，不是新指令。** 召回块头部明确声明内容可能过时、不得覆盖当前请求；最多 16 行、默认 4500 字符，按日期和类型标注去重。
- **只写成功回合。** 一轮真正完成且没有失败/取消时，才把用户请求、参与者、真实文件改动、验收结论异步写入；写入前脱敏 API Key、Token、私钥与 URL 密码。界面显示 `queued` 只表示主进程已接受，不代表服务端已完成抽取落库。
- **跨平台导入也会写入。** 导入的外部会话可整理成一份记忆文档写入当前库，让换机器或换平台后的项目上下文真正接得上；导入本身仍然只读，不改对方数据。
- **设置页是真实操作。** 「测试连接」请求 `/health`、`/version` 与有认证的银行列表；「预览召回」「记忆总结」「记忆库状态」都走真实 REST，失败原样显示。
- **密钥边界不变。** Hindsight 地址与开关只在主进程保存；API Key 存在 `secrets.json` 的加密保险箱，不进 `biteam.json`、不回传渲染进程。远程地址只允许 HTTPS，`http://` 只接受 loopback；改地址必须重新输入 Key。
- **不内置运行时。** 官方嵌入式运行时需要 Node ≥22、`uv`/`uvx` 和约 1.5 GB 的 Python 环境，BiTeam 不替用户安装，只通过 REST 连接。未启用时，其余功能与之前完全一致。

---

## 二、架构

```
Electron 主进程（electron/）
├── main.js          窗口 + 全部 IPC + 状态编排
├── orchestrator.js  单发 / 接力 / 制作+验收 状态机、接力包
├── agents.js        21 个智能体适配器：检测、模型枚举、调用模板
├── runner.js        子进程执行、流式解析、错误分类、会话续接
├── login.js         一键登录：Codex 设备授权、WorkBuddy ACP、官方地址白名单
├── installer.js     一键安装引导与安装命令
├── providers.js     三种协议、工具回合、模型发现、错误分类
├── keyvault.js      safeStorage 加密、secrets.json 0600
├── store.js         单文件 JSON 状态、原子写、结构迁移
├── memory.js        记忆字段、BM25 检索、注入预算
├── hindsight.js     Hindsight REST：召回/写入/脱敏/缓存/熔断/记忆库绑定
├── context.js       跨平台会话只读读取与归一化
├── fsview.js        文件树/预览、realpath 逃逸校验、HTML 消毒
├── diffs.js         运行前后文件快照与差集
└── diagnostics.js   实测诊断
        ↕ contextBridge（preload.js，白名单 API）
渲染进程（renderer/）
└── 原生 HTML/CSS/JS，无框架；所有状态来自主进程
```

- 状态：单个 `biteam.json`，原子写；`secrets.json` 只存加密后的 Key。Hindsight 配置由主进程单独清洗与保存，渲染进程不能通过 `state:save` 改写。
- 子进程：清除会让 CLI 进入 headless 的环境变量，重建登录 shell 的 PATH，120 秒无输出判定停滞。
- 安全：渲染进程无 Node 权限；文件预览与工具调用都做 realpath + 前缀校验；HTML 预览用 `sandbox=""` + CSP；Hindsight Key 只从加密保险箱读取，远程地址强制 HTTPS。

---

## 三、所有展示模型都来自真实枚举

- **OpenCode**：`opencode models` 枚举；超时/断网时回退到最近一次真实观测到的免费模型快照（2026-12-14 为 11 个，默认首选 `opencode/big-pickle`，其次 `opencode/deepseek-v4.1-flash-free`、`opencode/flint-v1.1-free`）。免费池由服务端轮换，同一天上午 12 个、下午 11 个不同模型；联网时始终以实时枚举为准，内置名单只保证断网时选择器不为空。`flint-40b-free` 与 `beam-free` 已不在当前枚举里，不再作为回退项。
- **Codex**：`codex debug models` 枚举；调用使用 `codex exec --json`。
- **WorkBuddy**：从 CLI `--help` 动态解析模型菜单，账号里的 `custom-local:*` 也会出现；留空优先 `custom-local:deepseek-v4-pro`，其次其他非弃用的 `custom-local:*`，最后才是 `auto`。调用走 `--output-format stream-json --verbose`，解析 `session_id` 并用 `--resume` 续接；验收角色用 `--permission-mode plan`，同时用 `--tools Read,Grep,Glob` 收窄工具列表，并把 `Read`、`Grep`、`Glob` 作为三个独立 argv 传给 `--allowedTools`——headless `-p` 模式下 plan 默认连 Read 也拒绝，逗号单参数又会被 CLI 当成一个未知工具名，只有分开传才真的可读。真机验收回合已读到项目文件原文并返回 `pass`，Write/Edit/Bash 仍不可用。`404 / not available` 归类为 `model` 错误并触发有界回退，不再误报「空回复」。
- **DeepSeek Harness**：直接使用应用自带的 `dsh`，不需要另装命令行。调用走 `--profile headless --json` 的 NDJSON 事件流，解析 `session` / `thinking` / `tool_call` / `tool_result` / `text` / `final` / `status` / `error`，用 `--session-id` 续接同一会话。headless 没有 `--model`，模型切换靠全局 `--patch`（必须放在 `--profile` 之前）写一个临时 YAML 覆盖 `agent-default-model`；`deepseek-flash` 与 `deepseek-v4-pro` 都是真实调用通过的服务端名称。dsh 会把会话创建时的权限模式写进会话记录：验收回合在只读沙箱里新建的会话，之后恢复用于制作任务仍然是只读。BiTeam 因此从不续接、也从不保存验收会话；runner 还会识别沙箱拒绝（`read-only mode` / `requires approval, but no approval channel`），自动新建可写会话重试一次并如实说明。2.6.8 起，设置里的「免费模型 → 启用」直接复用这条链路：创建出的助手不绑定任何 provider，不需要 DeepSeek API Key，模型选择器与消息 `meta.model` 都记录实际选中的模型。
- **Claude Code / ZCode / Qoder / Cursor / Kimi 等**：各用自身的模型发现方式；不支持的 CLI 在模型选择器里明确禁用，而不是伪造列表。
- **API 接入**：`GET /models` 真实拉取；拉不到时允许手填模型 ID，并在界面说明原因。

应用展示的模型列表不包含演示数据；如果平台没安装、没登录、接口不可达，界面会显示具体原因。

---

## 四、测试与验证（2.11.0）

全部测试都是真实进程 / 真实文件系统 / 真实 Electron 窗口，不使用演示数据。2.11.0 新增两套协同/记忆盲测：`build/collabtest.js` 82/82 用真实编排器、真实临时 Git 仓库与真实记忆模块，逐条验证单发/接力/制作+验收、@提及顺序、接力包、三态验收与恰好一次返工、并发房间事件隔离、批注只在成功回合标记已发送、失败/取消不产生候选、记忆排序/预算/候选裁剪（含 `pruneCandidates` 按对象身份裁剪的回归）、Hindsight 召回/写入/脱敏/熔断/队列；`build/teamblind.js` 125/125 在真实 Electron 窗口里用本地 mock 模型与本地 mock Hindsight 跑完整链路：渲染进程点击 → IPC → 保险箱 → HTTP 模型 → 隔离 worktree 工具执行 → 验收返工 → 交付卡片 → 记忆候选 → Hindsight 召回/写入 → `biteam.json`/`secrets.json`，并断言两个群聊的模型请求在时间上真实重叠、各自写入自己的 worktree、取消慢回合如实停止、应用 3 个文件后删除临时工作区（目录/分支/批注一并清理）、Hindsight 503 时回合继续、粘贴的密钥在写入前被脱敏、两个 Key 不出现在渲染状态/DOM/状态文件/mock 请求/日志。2.10.0 的改动集中在渲染层的易用性与无障碍，没有改主进程、编排器、模型接入或外部网络行为；新增的 55 项 UI 回归在真实 Electron 窗口里验证：命令面板打开 / 分组 / 关键词筛选 / 方向键选择 / 回车执行 / 开关切换、`?` 快捷键面板与输入框内不误触发、⌘N 新建群聊与最近目录自动命名、设置四分区切换 / aria 选中态 / Esc 关闭与焦点归还、左右面板折叠 / localStorage 持久化 / 右栏跳转自动展开、群聊筛选 / 空状态 / Esc 清空、右栏数量角标随交付接受与恢复同步、消息复制 / 引用 / 编辑 / 失败重试、代码块复制、跳到底部按钮出现与消失、模式说明、助手角色预设、真实新群聊三步引导与示例指令、记忆入口跳转设置分区，以及弹窗角色 / 焦点圈定 / toast 上限（≤3）与 `#hint` 同步。2.9.2 用内置 OpenCode 1.19.6 做了真实集成 8/8：失效会话自动新建并重试、验收回合的 bash 写文件在磁盘上被拒绝、制作回合正常写入、两步 `step_finish` 用量累加、`tool_use` 渲染、`PWD` 与回合目录一致；同时读取真实 SQLite 数据库验证会话标题、目录与消息正文。Runner 新增 6 项到 78 项（真实事件序列、plan + `OPENCODE_PERMISSION` 四项拒绝、制作保留 `--auto`、失效会话只重试一次、未知模型分类、`PWD` 回归）；Domestic 新增 10 项到 58 项（OpenCode 三平台数据目录、`OPENCODE_DB` 绝对/相对/`:memory:`、版本缓存 4 项语义，并把 `installer.js` 纳入 `shell:true` 扫描）。2.9.2 复验时两个成品 UI 各 296/296。2.9.1 新增 `build/domestictest.js` 47 项国内工具专项回归：Windows `.cmd` 的 npm shim 直连 Node、PowerShell 私有 argv 文件、提示词中的 shell 元字符与换行、`$&` 安装路径、Qoder/Kimi/豆包三平台目录推导、Kimi/豆包/智谱/Z.ai/DashScope/DeepSeek 预设、WorkBuddy/ZCode 真实参数与读取器能力说明；Runner 增至 60 项，覆盖「`.cmd` 不能被当成 Node 脚本」。2.9.0 新增 `build/worktreetest.js` 22 项真实临时 Git 仓库回归：创建、复用、脏改动携带、未跟踪文件计数、diff 行号解析、直接与 3-way 应用、越界删除拒绝、`biteam/wt/` 分支清理；UI 套件扩到 296 项，新增隔离面板、逐行批注增删改、带着批注继续、统一收件箱、删除确认、原目录不变、工作区重建、终端缓冲与聊天 DOM 连续性。2.8.0 的 Hindsight 回归继续保留：48 项本地 mock HTTP 契约，覆盖地址归一化与 HTTPS 边界、记忆库 ID、脱敏、60 秒缓存与 single-flight、召回预算与去重、异步写入与 `operation_id`、404 自动建库重试、401 分类且不泄漏 Key、熔断、导入写入、连接测试与统计、管理器队列去重。**这是 mock 契约测试，不是对真实 Hindsight 服务的端到端联调。** 2.7.0 的多模型协同与吞吐回归继续保留：OpenAI 兼容接口的 SSE 文本分片与跨帧 `tool_calls` 拼接、网关拒绝流式后的整段降级提示、429 恰好重试一次而 500/401 不重试、同回合两个 `read_file` 真正重叠（120ms 延迟证明）且写操作前后的顺序不变、批量中单个工具抛错只影响自己的结果；接力新增「中间一棒失败后下一棒继续并恢复」与「连续两棒失败必须停止」两条用例，并断言两棒接力只扫描项目树 3 次（基线 + 两棒结束，而非每棒前后各一次）。渲染层新增 `assistant_reset` 清空回退模型的半截输出、`requestAnimationFrame` 合并流式重绘、按 `roomId` 隔离后台群聊事件。2.6.9 的工具循环/失败展示/原生菜单回归继续保留。

| 套件 | 内容 | 本机实测（2026-12-25） |
| --- | --- | --- |
| `build/selftest.js` | 状态迁移、编排、记忆、路径、HTML 消毒、原生菜单结构等确定性单测 | 2026-12-24 源码态实测：47 步 `ok:true`、0 失败、0 SKIP（当时 OpenCode 免费额度可用，`agent:run` 与 `agent:streamed` 均真实通过）；2.11.0 成品 2026-12-25 复验见下行 |
| `--selftest`（arm64 / x64 成品） | 随包 OpenCode 检测与真实 `--version`、菜单、PATH、安装计划、上下文读取等 | 2026-12-25 复验：arm64 与 x64（Rosetta）均返回 `ok:true`，47 步中 45 步通过；`agent:run` / `agent:streamed` 2 步因 OpenCode 免费额度用完（arm64）或上游 `ECONNRESET`（x64）如实 SKIP，不伪装通过；OpenCode 均显示 `v1.19.6 [应用内置]` |
| `build/uitest.js --bin=<成品>` | 用成品二进制驱动真实 Electron 窗口 | arm64 **365/365**、x64 **365/365** |
| `build/runner-test.js` | 子进程解析、错误分类、模型回退、登录命令、额度快速中止、Windows `.cmd` 不交给 Node、OpenCode 1.19.6 事件/权限/失效会话/`PWD` | 78/78 |
| `build/domestictest.js` | 国内工具专项：Windows 批处理/shim 启动、Qoder/Kimi/豆包三平台目录推导、OpenCode 三平台数据目录与 `OPENCODE_DB`、版本缓存重试语义、国产 API 预设、WorkBuddy/ZCode 真实参数与读取器边界 | 58/58 |
| `build/login-test.js` | 一键登录：Codex 设备授权（URL/一次性代码/ANSI 清洗/状态核对）、WorkBuddy ACP（授权方式/口令与令牌不泄漏）、失败与取消、官方地址白名单 | 37/37 |
| `build/providertest.js` | 三种协议 mock：请求形状、工具回合、错误分类、密钥不外泄、20 轮长任务、重复调用/相同结果/96 次预算、SSE/分片工具调用/流式降级/429 重试/并行工具顺序、DeepSeek 预设模型名与付费提示 | 113/113 |
| `build/memorytest.js` | BM25、迁移、注入预算、候选状态 | 36/36 |
| `build/hindsighttest.js` | Hindsight REST 契约（本地 mock HTTP）：地址/HTTPS、记忆库、脱敏、缓存/去重、召回预算、异步写入、404 建库、401/熔断、导入、连接测试与统计、写入回调按房间与任务类型归属 | 50/50 |
| `build/worktreetest.js` | Git worktree 隔离（真实临时仓库）：创建/复用、脏改动携带、未跟踪计数、diff 行号、直接与 3-way 应用、越界删除拒绝、分支清理 | 22/22 |
| `build/collabtest.js` | 多智能体协同 × 长期记忆确定性盲测：单发/接力/制作+验收、@提及顺序、接力包、三态验收与恰好一次返工、并发房间事件隔离、批注只在成功回合标记已发送、失败/取消不产生候选、记忆排序/预算/候选裁剪、Hindsight 召回/写入/脱敏/熔断/队列 | 82/82 |
| `build/teamblind.js` | 真实 Electron 全链路盲测（本地 mock 模型 + 本地 mock Hindsight）：制作+验收 FAIL→返工→PASS、批注注入与消费、硬失败不重试、接力顺序与实测文件、两房间并发且请求真实重叠、各自独立 worktree、取消慢回合、应用后删除工作区、Hindsight 503 降级、写入脱敏、密钥不泄漏 | 125/125 |
| `build/acceptance.js` | 编排、交付、验收、回退、记忆、上下文、状态迁移等确定性验收；含接力失败恢复、快照次数与事件房间标记、取消验收、共享记忆块、验收人文件清单与隔离附件路径 | 94/94 |
| `build/apiblind.js` | API 接入盲测：协议、工具、错误分类、密钥边界、失败提示只出现一次 | 72/72 |
| `build/uitest.js` | 真实 Electron 窗口驱动全部主要按钮（含群聊菜单、设置保存、诊断复制、任务、助手增删、一键登录弹窗、DeepSeek 免费卡片与一键启用/模型切换、Hindsight 设置面板/保存/失败状态/群聊记忆库绑定、隔离工作区面板/逐行批注/统一收件箱/终端缓冲），以及运行/安装/登录期间的互斥守卫、失败展示去重、流式占位/rAF 合并/reset/房间隔离；2.10.0 新增命令面板、快捷键、设置分区、面板折叠持久化、群聊筛选、右栏角标、消息操作、代码复制、跳到底部、角色预设与新手引导；2.11.0 新增记忆预算/条数/候选开关持久化与钳制、收件箱展示验收未通过与待确认记忆 | 365/365 |
| `build/e2e.js --agent=deepseek --model=deepseek-flash` | 真实 DeepSeek Harness 全链路：检测、单发、会话续接、接力、制作 + 独立验收、文件差集、持久化、文件预览、提示词组装 | 77/77 |
| `build/e2e.js --agent=zcode` | 真实 ZCode 全链路：单发、制作+验收、接力、交付、持久化、文件预览、提示词组装 | 72/72，3 项能力性 SKIP |
| `build/e2e.js --agent=workbuddy --model=custom-local:deepseek-v4-pro` | 真实 WorkBuddy 全链路（stream-json、会话续接、只读验收真实读取、`custom-local:*`，不依赖交互式 `/login`） | 80/80 |
| `build/e2e.js --agent=opencode` | 真实 OpenCode 全链路（内置二进制、真实模型回合） | 76/76（2.6.6 最终复验时免费额度已恢复；中途额度耗尽时曾为 41/74，恢复后同一套测试不改代码直接通过） |
| `build/e2e-mixed.js` | ZCode + WorkBuddy 同一房间：单发、追问续接、WorkBuddy 制作 + ZCode 只读验收、ZCode → WorkBuddy 接力、死模型自动回退、锁定死模型不静默回退、重启持久化 | 47/47 |
| `build/e2e.js --agent=codex` | 真实 Codex 全链路（`codex exec --json`） | 2.6.4 记录为 41/74（当时 401 未登录）；2.6.5 模型矩阵显示全部 Codex 模型被上游 403「地区不支持」拦下，未重跑 74 项 e2e |
| `build/modeltest.js` | 对界面展示的每个模型发一句只读提问，走与聊天相同的 `runner.js` | 14/39（2026-12-10 的 37 个模型 12 个通过；2026-12-11 增量重跑 DeepSeek Harness 2/2 通过，详见 `MODEL-MATRIX.md`） |
| `build/realtest.js` | 真实 HTTPS 端点 → 密钥库 → 工具落盘 → 独立验收（需环境变量） | 条件执行 |

不含需要真实账号/外部服务的 e2e 与模型矩阵，确定性套件合计 **1132/1132**：Acceptance 94、Memory 36、Provider 113、Runner 78、Login 37、Domestic 58、Hindsight 50、Worktree 22、Collab 82、Team Blind 125、UI 365、API 盲测 72。另有 `build/blind.js` 205/205 独立运行；OpenCode 1.19.6 真实集成 8/8（临时脚本，使用内置二进制与本地 mock 模型服务，不消耗真实账号额度）；2.11.0 复验：arm64/x64 成品自检各 47 步、`ok:true`（其中 `agent:run` / `agent:streamed` 2 步因 OpenCode 免费额度用完 / 上游连接失败如实 SKIP，其余 45 步通过；OpenCode 均 v1.19.6 [应用内置]），成品 UI 各 365/365。另交付 `BiTeam-2.11.0-github.zip`：含 `.github/workflows`（CI + Release）与 `scripts/deploy-github.sh` / `.ps1`，可一键推送 GitHub；这两个工作流已在 GitHub 上实跑过（[CI run 51914748282](https://github.com/yaxwell/BiTeam/actions/runs/51914748282) 全绿 1138/1138，[Release run 51914826797](https://github.com/yaxwell/BiTeam/actions/runs/51914826797) 成功发布 `v2.11.0` 的 9 个资产），详见 `GITHUB-DEPLOY.md`。

模型矩阵（`MODEL-MATRIX.md`，随包提供）由两次真实重跑合并：2026-12-10 的 37 个展示模型里 12 个通过——OpenCode 13 个里 10 个通过（`big-pickle`、`deepseek-v4.1-flash-free` 等；`muse-ember-1.1-free`、`tinsel-alpha-free` 报地区限制，`tidepool-alpha-free` 上游不可用）；ZCode 默认模型通过；WorkBuddy 只有 `custom-local:deepseek-v4-pro` 通过，9 个静态模型需要先登录，`custom-local:agnes` 与 `custom-local:z-ai/glm-5.3-free` 真实返回 404；Codex 11 个模型全部被上游 `403 Country, region, or territory not supported` 拦下。2026-12-11 单独重跑 DeepSeek Harness，`deepseek-flash` 2.0 秒、`deepseek-v4-pro` 1.6 秒，2/2 通过。失败项都按真实类别记录，不是应用崩溃；模型名与错误原话见矩阵，界面在同一轮聊天里显示同样的信息。

已知边界（如实报告，不当作已解决）：

- **OpenCode 免费池的账号额度随上游变化。** 2.7.0 本轮 `selftest` 47 步全部 `ok`（首轮 45 项实测通过、`agent:run` / `agent:streamed` 2 项因免费额度耗尽如实 SKIP；最终打包件复跑时额度恢复，47/47 全部实测通过），`models:list` 仍是真实枚举；应用约 2 秒内按 `quota` 分类并转述服务商原话，不再空等 90 秒。额度用尽时界面如实提示并可切换模型；2.6.6 在额度恢复后同一套 e2e 不改代码跑成 76/76，说明链路本身可用。这是上游账号状态，应用无法绕过，也不伪造「已连接」。
- **DeepSeek Harness 的会话会记住创建时的权限模式。** 这是 dsh 自身的行为，不是应用可以关闭的开关：只读验收会话被恢复后仍然是只读，写文件会被沙箱拒绝。BiTeam 的对策是验收回合不续接/不保存会话，runner 再对残留的只读会话做一次新鲜会话重试；如果 dsh 未来改变这段报错文本，检测需要跟着更新（两个已知措辞都写在 `electron/runner.js` 的注释里）。Windows 上的 `dsh.cmd` 路径按 Electron 布局预设，未在真实 Windows 上验证。
- **DeepSeek 免费模型依赖本机 DeepSeek Harness 及其登录账号。** BiTeam 只负责调起应用自带的 `dsh`，不代管 Harness 的免费额度、地区限制或服务端策略；Harness 未安装、未登录或上游不可用时，界面会如实显示具体原因，不会假装可用，也不会自动改走你的付费 Key。免费模型与付费 API 是两条独立路线，后者只在用户明确配置 Key 后才会使用。
- WorkBuddy 的静态模型（`auto`、`glm-5v-turbo`、`glm-5.1` 等）需要先完成一次登录：应用内「一键登录」会走它自带的 ACP 授权并打开浏览器，不再要求手动开终端；终端 `/login` 只作为兜底。账号里已配置的 `custom-local:deepseek-v4-pro` 不需要这一步，本版用它跑通了单平台与混合平台完整 e2e。留空时的默认模型也不再落到 `auto` 或已 404 的 `custom-local:agnes` / `custom-local:z-ai/glm-5.3-free`。
- ZCode 本机凭证存储不可用（缺少可用的 `@napi-rs/keyring`），一键登录会如实显示「不支持」及原因，不绕过、不提取平台凭证；ZCode 已登录的默认模型仍可正常调用。
- Codex 的 `gpt-6-luna`、`gpt-5.6-luna` 曾在已登录时真实通过；2026-12-10 重跑时 11 个候选全部收到上游 `403 Country, region, or territory not supported`。这是账号/地区状态，应用无法绕过，界面会原样显示 403 原话。
- Anthropic / Gemini 原生协议只有本机 mock 验证，没有可用真实账号。
- Windows 构建在 macOS 上交叉打包，未在真实 Windows 机器上运行。
- 导出群聊、导入/导出上下文文件、系统目录选择器、诊断「保存到文件」依赖原生对话框，无法在无头测试中自动点击；底层 IPC 与写盘路径由单测覆盖。
- **Hindsight 没有对真实服务做过端到端联调。** 本机没有可用的 Hindsight 服务与它所需的 LLM 运行时，50 项测试只针对本地 mock HTTP 的请求/响应契约。真实部署后的召回质量、写入延迟、认证方式与字段兼容性需要用户自己验证；应用不会因为填了地址就显示「已连接」。
- **Hindsight 运行时不在安装包里。** 官方嵌入方式需要 Node ≥22、`uv`/`uvx` 并下载约 1.5 GB 的 Python 环境，BiTeam 只做 REST 客户端；未部署服务时长期记忆保持关闭，本机结构化记忆不受影响。
- **Hindsight 自动召回同时受「把项目记忆注入每次对话」总开关控制。** 关掉该开关后，本机记忆与 Hindsight 召回都不会注入；设置页的手动「预览召回」仍可单独使用。
- **记忆库的租户隔离与授权由 Hindsight 负责。** BiTeam 只按群聊传库名（默认 `${前缀}-${群聊ID}`），不额外实现服务端权限模型；多用户共用同一个 Hindsight 时，需要在服务端配置好各 Key 的可见范围。

---

## 五、快速开始

1. 解压对应平台的包（`INSTALL.md` 有签名/Gatekeeper 说明）。
2. 打开 BiTeam，首次启动会检测本机已有的智能体。OpenCode 已内置，直接可用；Codex / WorkBuddy 未登录时，在助手面板点「一键登录」，按弹出的浏览器授权完成即可，不需要另开终端。
3. 「+ 新建群聊」，绑定你的项目目录。
4. 添加助手：选一个已安装的 CLI，或选「直接调用模型 API」并配置国产平台接入。想用 DeepSeek 免费模型，直接在设置 →「免费模型」点「启用」，不用填 Key，也不用另开终端。
5. 在输入框里说需求；用 `@名字` 指定执行人；需要互查时在模式里选「制作 + 验收」；多步流程选「接力」。
6. 每轮结束看交付卡片，点文件预览，确认或退回。
7. 出错时打开「诊断」，复制报告；所有错误都会带上原始 stderr 尾部，不会只显示「退出码 1」。

---

## 六、许可

MIT。见 `LICENSE`。
