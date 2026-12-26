<p align="center">
  <img src="build/icon.png" width="112" height="112" alt="BiTeam" />
</p>

<h1 align="center">BiTeam</h1>

<p align="center">
  <strong>把本机已装的 AI 智能体，拉进同一个项目群聊。</strong><br/>
  一个改文件，另一个独立验收；交付卡片只记录宿主实测到的真实改动。
</p>

<p align="center">
  OpenCode · ZCode · Claude Code · Codex · Cursor Agent · WorkBuddy · DeepSeek Harness · Kimi Work · Qoder …
</p>

<p align="center">
  <a href="https://github.com/yaxwell/BiTeam/releases/tag/v2.11.0"><img src="https://img.shields.io/github/v/release/yaxwell/BiTeam?color=FF6A00&label=release" alt="GitHub release" /></a>
  <a href="https://github.com/yaxwell/BiTeam/actions/workflows/ci.yml"><img src="https://github.com/yaxwell/BiTeam/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/yaxwell/BiTeam?color=blue" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/platform-macOS%20arm64%20%7C%20x64%20%C2%B7%20Windows%20x64-FF6A00" alt="Platforms" />
  <img src="https://img.shields.io/badge/tests-1138%20passing%20%28CI%29-brightgreen" alt="Tests" />
</p>

<p align="center">
  <a href="https://github.com/yaxwell/BiTeam/releases/tag/v2.11.0"><b>⬇ 下载 BiTeam 2.11.0</b></a>
  &nbsp;·&nbsp;
  <a href="#60-秒上手">60 秒上手</a>
  &nbsp;·&nbsp;
  <a href="#界面截图">界面截图</a>
  &nbsp;·&nbsp;
  <a href="#实测与诚实边界">实测与诚实边界</a>
</p>

<p align="center">
  <a href="docs/screenshots/main-dark.png"><img src="docs/screenshots/main-dark.png" width="860" alt="BiTeam 主界面：首席程序员修改 order.css，测试工程师独立验收 VERDICT: PASS，交付卡片列出 1 个真实改动文件" /></a>
</p>

<p align="center">
  <sub>BiTeam 2.11.0 macOS arm64 打包件的真实渲染（演示数据 · 橙黑主题）：制作改文件 → 独立验收 → 交付卡片列出宿主实测到的改动</sub>
</p>

---

## 为什么是 BiTeam

AI 编程助手已经很强，但各自待在自己的窗口里。**改动是不是真的、有没有人独立验收、两个任务同时改会不会互相覆盖、换一台机器还能不能接着做**——这些事不该只凭模型一句话。

BiTeam 是一个本地桌面工作台，把多智能体协作建立在**宿主（Electron 主进程）能核对的真实结果**上：

- **一个群聊 = 一个项目目录。** 选好模式（单发 / 接力 / 制作 + 验收）和助手，编排是确定性的，不靠模型自觉。
- **交付只认真实 diff。** 每轮前后由宿主快照项目目录；交付卡片里的新增 / 修改 / 删除、字节数、增删行只来自真实差集，模型说「改好了」不算数。
- **独立验收，三态结论。** `pass` / `fail` / `unverified`；只有显式 `VERDICT: FAIL` 才返工，而且恰好一次。验收人只读，验不过不会被当成通过，验收人崩了记 `unverified` 并写明原因。
- **隔离 + 批注。** 每个群聊的改动发生在自己的 Git worktree 里；在 diff 上逐行写批注让助手接着改，满意了再一键应用回原项目，不想用整个临时工作区删掉即可。
- **上下文与记忆跟着任务走。** 把别的平台里做到一半的会话读进当前群聊，把群聊导出成上下文包带到另一台机器；结构化记忆按相关度注入，Hindsight 长期记忆可选接入。
- **自己带模型也行。** 15 个模型服务预设、3 种协议（OpenAI 兼容 / Anthropic Messages / Gemini 原生）；Key 只留在主进程的加密保险箱里。和参考产品的逐项对照见 [五、和参考产品的能力对照](#五和参考产品的能力对照)。

## 亮点

### 多智能体，真的在协作
- **21 个智能体适配器**：OpenCode、ZCode、Claude Code、Codex、Cursor Agent、WorkBuddy、DeepSeek Harness、Kimi Work、Qoder… 本机已装的 CLI 直接用；也能在应用内一键安装（11 个 npm 目标 + 1 个 pip 目标，装进应用目录，不写全局、不需要 sudo）。
- **随包内置 OpenCode 1.19.6**（macOS arm64 / x64、Windows x64 官方二进制）：装好即用，不需要 Node、npm、sudo 或 API Key。
- **三种确定性模式**：单发、接力（按 `@` 顺序，下一棒带着上一棒的真实文件改动）、制作 + 验收（独立验收人只读检查）。
- **失败有边界**：首选模型报错时只在有限候选里回退；手动选定的模型不替换，失败就如实失败；取消的回合如实停止，不产生候选、不写入。

### 交付卡片只信真实改动
- 宿主快照前后目录 → 交付卡片列出真实新增 / 修改 / 删除（含字节数与增删行），可确认 / 退回；失败或取消的回合标「未完成」。
- 沙箱文件预览、逐条权限确认、待办清单、统一收件箱、全部实测值的诊断面板。
- ⌘K 命令面板、`?` 快捷键速查、左右栏折叠并记住布局、群聊搜索、新用户首屏引导、橙黑 / 淡白双主题。

### 隔离工作区与逐行批注
- 每个群聊独立 Git worktree，并行任务互不覆盖；「应用到原项目」才把改动带回去，「删除临时工作区」连同分支与批注一并清理。
- 在 diff 的任意一行写批注，下一轮提示词会带上它，并被成功的回合消费。
- 聊天 ↔ 原生终端一键切换，常驻同一个项目目录，不丢会话。

### 跨平台上下文 + 长期记忆
- **8 个读取器**：OpenCode、ZCode、WorkBuddy、DeepSeek Harness、Kimi Work、Qoder、Codex、Claude Code；豆包工作读取执行快照（部分可读）。读不了的来源会列出来并写明原因。
- **长会话从尾部读起**、源文件只读、解析异步不卡窗口；同一会话重复导入是替换，不叠加。
- **跨机器上下文包**（`biteamctx/1`）：消息、改动集、验收结论、待办、记忆（全局 / 群聊分开还原）、Hindsight 记忆库 ID。
- **结构化记忆**：代码 / 仓库 / 工作 / 偏好 / 流程 / 备注 6 类，BM25 + 中文二元组相关度，按字符预算注入；自动候选待确认才生效。
- **Hindsight 长期记忆（可选）**：REST 接入，每轮共享一次召回、成功回合异步写入（写入前脱敏）；不内置运行时，也没有连接过真实服务（见下）。

### 自选模型 API
- **15 个预设**、**3 种协议**：OpenAI 兼容 / Anthropic Messages / Gemini 原生；工具调用与独立验收照常工作。
- Key 只在主进程使用，经 Electron `safeStorage` 加密存 `secrets.json`（0600），不进 `biteam.json`、不回传界面；系统安全存储不可用时界面明示「明文」。
- DeepSeek 默认走本机 DeepSeek Harness 的免费路线，不默认消耗 API Key；付费 API 预设另存为一套接入。

## 界面截图

| 隔离工作区 · 逐行 diff（橙黑） | 记忆 · 本群聊（淡白） |
| :---: | :---: |
| <a href="docs/screenshots/isolation.png"><img src="docs/screenshots/isolation.png" width="430" alt="隔离工作区：右侧面板显示分支 biteam/wt/room_main-demo、真实 diff 与「应用到原项目 / 删除临时工作区 / 刷新改动」按钮" /></a> | <a href="docs/screenshots/memory-light.png"><img src="docs/screenshots/memory-light.png" width="430" alt="淡白主题下的记忆面板：本群聊 3 条记忆，1 条待确认候选、2 条已启用" /></a> |
| 改动只发生在临时 worktree；diff 来自真实 Git 仓库，满意后一键应用回原项目 | 6 类结构化记忆 + 自动候选待确认；这里同时展示淡白主题 |

> 截图由 BiTeam 2.11.0 的 macOS arm64 打包件在真实 Electron 渲染进程中拍下，使用演示用 Git 仓库与演示数据（`shop-web` 项目、3 条演示记忆），**不是真实用户数据，也不是设计稿或示意图**。

## 60 秒上手

**1. 下载**（[全部发布件与 `SHA256SUMS.txt`](https://github.com/yaxwell/BiTeam/releases/tag/v2.11.0)）

| 你的机器 | 下载这个 | 说明 |
| --- | --- | --- |
| Apple Silicon Mac | `BiTeam-2.11.0-mac-arm64.dmg` | 拖进「应用程序」。仅 ad-hoc 签名、未公证，首次打开需右键 → 打开 |
| Intel Mac | `BiTeam-2.11.0-mac-x64.dmg` | 同上；Apple Silicon 也可走 Rosetta |
| Windows x64 | `BiTeam-2.11.0-win-x64.zip` | 解压后运行 `BiTeam\BiTeam.exe`。**未在真实 Windows 机器上运行过** |
| 想自己部署 | `BiTeam-2.11.0-github.zip` | 源码 + 测试 + CI / Release 工作流 + 一键部署脚本（`sh scripts/deploy-github.sh --release`） |
| 一次拿全 | `BiTeam-2.11.0-all-platforms.zip` | 三平台成品 + 文档 + 校验和，约 620 MB |

**2. 打开就能聊。** 应用内置 OpenCode 1.19.6 与免费模型池：不需要装 Node、npm，也不需要填 API Key。免费池会轮换、有地区和额度限制；要稳定，就接本机已登录的 CLI，或在「设置 → 模型接入」接你自己的模型 API。

**3. 四个动作跑通一轮协作：**

1. **新建群聊** → 选项目目录（Git 仓库会自动获得隔离工作区）。
2. 选模式 **制作 + 验收**（或 单发 / 接力），在输入框用 `@` 选助手。
3. 说一句需求，回车发送 → 制作改文件 → 验收人独立检查 → 交付卡片列出真实改动。
4. 右栏 **隔离** 看逐行 diff、写批注继续改；满意后点 **应用到原项目**。

**4. 把上下文接过来。** 右栏 **上下文** → 选一个别的平台里的会话 → 导入；跨机器用 **导出上下文 / 导入文件**。长期记忆是可选的 Hindsight 服务，在「设置 → 长期记忆」里配置，不随包分发。

## 实测与诚实边界

不把没验证的事说成已验证——完整清单见 [十、没有验证的部分](#十没有验证的部分)，这里是总览：

| 维度 | 现状 |
| --- | --- |
| 自动化测试 | ✅ GitHub CI 全绿：**1138 项**（[CI run](https://github.com/yaxwell/BiTeam/actions/runs/51914748282)）——Ubuntu 确定性门禁 10 套 587 项 + macOS 干净 runner 全量 13 套 1138 项（含真实 Electron 全链路盲测 125 项、UI 交互烟测 354 项） |
| 平台 | ✅ macOS arm64 成品实机运行（截图即来自它）；macOS x64 成品成形，内置 OpenCode 经 Rosetta 实跑；⚠️ **Windows x64 只在 Linux 上交叉打包，未在真实 Windows 机器上运行** |
| 智能体 | ✅ 内置 OpenCode 1.19.6；OpenCode、ZCode、Codex、WorkBuddy、DeepSeek Harness 五个适配器真机联调；其余为预设命令或仅识别 |
| 模型 API | ✅ 协议层 113 项本地 mock + 全链路盲测 72 项；真实网关跑通 1 条完整链路（59/59），另 3 个端点连通性探测；Anthropic / Gemini 原生协议只有 mock |
| Hindsight | ⚠️ 本地 mock 契约 50 项 + mock 端到端盲测；**没有连接过真实 Hindsight 服务**，运行时需自行部署 |
| 签名 / 更新 | ⚠️ macOS 只有 ad-hoc 签名（未公证），Windows 无代码签名；无自动更新 |
| 密钥 | ✅ 只存系统钥匙串（Electron `safeStorage`）的加密保险箱 `secrets.json`（0600）；不进 `biteam.json`、不回传渲染进程；加密不可用时界面明示「明文」 |

---

## 目录

- [为什么是 BiTeam](#为什么是-biteam) · [亮点](#亮点) · [界面截图](#界面截图) · [60 秒上手](#60-秒上手) · [实测与诚实边界](#实测与诚实边界)
- [一、装起来](#一装起来)
- [二、界面](#二界面)
- [三、跨平台上下文](#三跨平台上下文)
- [四、直接接入模型 API](#四直接接入模型-api)
- [五、和参考产品的能力对照](#五和参考产品的能力对照)
- [六、智能体适配器](#六智能体适配器)
- [七、数据](#七数据)
- [八、从源码构建](#八从源码构建)
- [九、六个真实报错](#九六个真实报错)
- [十、没有验证的部分](#十没有验证的部分)
- [十一、许可](#十一许可)
- [版本更新](#版本更新)

---

## 一、装起来

整包下载 `BiTeam-2.11.0-all-platforms.zip`（约 620 MB），里面三个平台都有，按 `INSTALL.md` 选自己那一份即可；也可以只下面对应的分平台包。

### macOS

| 文件 | 适用 |
| --- | --- |
| `BiTeam-2.11.0-mac-arm64.dmg` | Apple Silicon（M1/M2/M3/M4） |
| `BiTeam-2.11.0-mac-x64.dmg` | Intel Mac（也可在 Apple Silicon 上走 Rosetta） |

打开 DMG，把 BiTeam 拖进「应用程序」。没有 Apple 公证，只做了 ad-hoc 签名，首次打开需要手动放行：右键 App → 打开 → 再点「打开」，或 系统设置 → 隐私与安全性 → 仍要打开。

### Windows

`BiTeam-2.11.0-win-x64.zip`，解压到任意目录，双击 `BiTeam/BiTeam.exe`。没有在真实 Windows 机器上运行过，见第十节。

### 一键部署到 GitHub

`BiTeam-2.11.0-github.zip` 是可直接推送到 GitHub 的仓库包：源码、测试、文档、`.github/workflows/ci.yml`、`.github/workflows/release.yml`、`.gitignore`、`scripts/deploy-github.sh` / `.ps1` 与 `GITHUB-DEPLOY.md` 全部在内，不需要任何 API Key。

```sh
unzip BiTeam-2.11.0-github.zip && cd BiTeam-2.11.0
sh scripts/deploy-github.sh                 # 已登录 gh：自动建仓库并推送 main
sh scripts/deploy-github.sh --release       # 同时推 v2.11.0 标签，由 Release 工作流构建三平台成品并发布
sh scripts/deploy-github.sh --remote https://github.com/<你>/<仓库名>.git   # 推到已建好的空仓库
```

Windows 用 `powershell -ExecutionPolicy Bypass -File .\scripts\deploy-github.ps1`，参数相同（`-Release` / `-Remote`）。推送后 CI 自动运行；发布工作流下载固定版本 Electron 与 OpenCode，用与本地完全相同的 `build/package-*.sh` 重建 `mac-arm64` / `mac-x64` / `win-x64` 成品、源码包与合并包并创建 GitHub Release。**这两个工作流已在 GitHub 上实跑验证**：本仓库（`yaxwell/BiTeam`）的 [CI run 51914748282](https://github.com/yaxwell/BiTeam/actions/runs/51914748282) 全绿（1138/1138），[Release run 51914826797](https://github.com/yaxwell/BiTeam/actions/runs/51914826797) 成功构建三平台成品并发布 `v2.11.0`（9 个资产）。第一次在别的仓库推送后仍请到 Actions 页确认结果；详见 `GITHUB-DEPLOY.md`。

### OpenCode 随包内置

不需要 Node、npm、联网下载或 sudo。安装包带 OpenCode 1.19.6 官方二进制（arm64 174 MB、x64 186 MB、Windows 203 MB），放在 `BiTeam.app/Contents/Resources/runtime/opencode/`。

查找顺序：

| 顺序 | 来源 | 界面标注 | 位置 |
| --- | --- | --- | --- |
| 1 | 应用内置 | 应用内置 | 安装包内 |
| 2 | 应用目录 | 已装到应用目录 | `~/Library/Application Support/BiTeam/runtime` |
| 3 | 系统 PATH | 本机已安装 | 你自己用 Homebrew / nvm 装的那份 |

其他 CLI（Claude Code、Codex…）不属于本应用，不能代为分发，但可以在应用里一键装：助手编辑弹窗点「去安装」，列表里有 11 个 npm 目标、1 个 pip 目标（Aider），以及随包内置的 OpenCode。安装只用 `npm install --prefix <应用数据目录>/runtime` / `pip install --user`，不写全局、不需要 sudo；目录落在 `~/Library/Application Support/BiTeam/runtime`（Windows 为 `%APPDATA%\BiTeam\runtime`），不会改动系统环境。ZCode / WorkBuddy 只随各自的应用分发，界面会说明「先装应用再回来重新检测」，不会假装能装。装好后自动检测，点右上角 ⟳ 重新扫描。

### 智能体本身要能用

两种用法可以混着来：

- **本机 CLI**：BiTeam 不自带模型服务，它调用本机那个 CLI，用的是那个 CLI 自己的账号、配额和网络，所以 CLI 在终端里跑不通，这里也跑不通。
- **直接接模型 API**：在「设置 → 模型接入」里填自己的服务商、地址、模型和 Key，助手就可以绕过 CLI 直接请求。这一节见下文「四、直接接入模型 API」。

CLI 的免费额度用尽或服务端报错时，消息下方显示服务端返回的原话。首选模型报错、且你没有手动指定模型时，会在有界范围内换下一个候选：其他 CLI 重试一次；WorkBuddy 因模型清单里可能存在账号不可用的条目，最多试 3 个候选（包括 `auth` / 空回复时改用不需要登录的 `custom-local:*`）。消息底部标「已换模型」并记录每次尝试的首个错误。手动指定的模型（对话框里选的，或助手编辑弹窗里填的 `provider/model`）不会被替换，失败就如实失败。想固定模型，可以在对话框底部直接选。

---

## 二、界面

### 配色

默认橙黑，可切淡白。右上角太阳图标、设置里、或 `⌘⇧L`。

取值来自 jishangtech.com 样式表的 `:root`：

| Token | 橙黑 | 淡白 |
| --- | --- | --- |
| 底色 | `#0A0D12` | `#FBFAF8` |
| 面板 | `#100D09` | `#FFFFFF` |
| 主色 | `#FF6A00` | `#E85D00` |
| 次色 | `#FF8A3E` | `#FF7A1F` |
| 正文 | `#F7F3EC` | `#17130E` |
| 分隔线 | `rgba(255,255,255,.16)` | `rgba(23,19,14,.15)` |

全站无圆角，标题宋体衬线，标签等宽大写加字距，橙色只做细线（1px 分隔、2px 左边条、下划线）。

主题存在两处（`state.theme` 与 `state.settings.theme`），`store.patch` 单向同步，改一处不会把另一处改回去。首帧由 `renderer/theme-boot.js` 在样式表之前读 `localStorage` 决定，切换不闪白。

### 三种模式

| 模式 | 行为 |
| --- | --- |
| 单发 | 一个助手回答。`@名字` 指定谁做，没指定就找「牵头」 |
| 接力 | 按「牵头 → 其余」顺序跑，后者看到前者的产出。`@` 点名可限定参与者 |
| 制作 + 验收 | 一个制作，另一个独立验收；未通过只返工一次 |

模式是确定性的，不让模型决定下一个谁说话。

接力棒之间不是把整段聊天记录甩过去，而是一份 Orca 风格的**接力包**：上一棒的原任务、结果、宿主实测的文件改动（新增/修改/删除）、验收结论，以及「先复核事实，在此基础上继续，不要重复已完成的工作」。最多 6 棒；哪一棒失败就停在哪一棒，后面的助手不会拿到空交接继续跑，失败原因写在消息和交付记录里。整条接力共用一张交付卡片，每棒的文件差集单独记录，合并后的交付写「开发 → 文档」。

### 交付卡片

每一轮真正改了文件就生成一张（`role:system, kind:delivery`，存在聊天记录里，重启还在）：

- 文件差集 `A` 新增 / `M` 修改 / `D` 删除，带大小与增量
- 超过 5 个折叠，点「展开其余 N 个」
- 验收徽章：验收通过 / 验收未通过 / 未给出结论
- 状态：待核对 → 确认交付 / 退回，可改回
- 点文件行打开预览

单发模式没有验收人，卡片上没有验收徽章。

### 文件预览

`⌘B` 或右上角文件夹图标。左侧目录树，右侧按类型渲染：

- 文本 / 代码：带行号，超过 512KB 截断
- 图片：png / jpg / gif / webp / svg / avif / bmp / ico
- HTML：静态预览。脚本整段剥掉、内联事件剥掉、`<base>` / meta refresh / iframe / object / embed / `srcset` / 表单提交目标全部移除，CSS 里的 `@import` 与外链 `url()` 改成空 data URL，`sandbox=""` iframe 加 `script-src 'none'` 的 CSP；项目内 CSS 与图片内联成 data URL。不起临时服务器，不执行代码
- 二进制：不预览，只给「打开 / 定位」

路径先 `realpath` 再校验：`../../etc/passwd` 返回 `EOUTSIDE`；指向树外的符号链接——文件、目录、以及从目录里再列一层——一律 `EOUTSIDE`，只标记不跟随。树内的符号链接正常可用。`.env`、`.gitignore` 这类无扩展名的文本文件按文本打开，不再被当成二进制。

### 权限

右栏「权限」逐条列出助手调用过的工具：工具名、命令或文件路径、哪个助手、哪个智能体、当时是自动放行还是逐项确认。

### 群聊

左侧可建多个群聊，每个独立拥有项目目录、消息、交付记录、待办、记忆、权限记录、已导入的上下文。

群聊菜单（标题栏 `⋯`）：重命名、绑定/更换目录、导出 Markdown、新开对话（只清智能体会话，记录保留）、清空聊天记录、清空权限记录、删除。

### 对话框里的助手与模型

输入框下方有两个选择器：

- **助手**：这一轮由谁回答。按当前群聊记住，重开应用仍在。
- **模型**：这一轮用哪个模型。留空表示用助手或接入的默认模型；选过之后按群聊保存，消息下方会标明「本群聊在对话框里选定的模型」。

优先级是：输入框里显式的 `@名字` > 下拉框选的助手 > 群聊的 lead 助手。模型一旦在对话框里选定，这一轮就只发这个模型，报错也不会被自动替换；换掉或清空才恢复自动选择。CLI 本身不支持选模型（如 ZCode）、没有安装、或绑定的接入已被删除时，选择器会禁用并写明原因（例如 `该 CLI 不支持选模型`），不会列一个选了也没用的假选项。模型名会校验：不能带空格或控制字符；接入已经拉取过模型列表时，只能从列表里选。2.6.2 起，新建或切换助手时会先同步清空旧助手的模型候选，再等新列表返回；连续切换时只采用最后一次请求的结果，前一个服务商/助手的列表不会串到当前表单里，也不会在保存时把上一家的模型 ID 带进来。OpenCode 的模型枚举超时或断网时，候选回退到内置的最近一次观测免费模型快照（免费池会轮换，联网时始终以 `opencode models` 为准），不会留下空选择器。

### 记忆：五类边界，按任务相关度注入

两级范围：本群聊 / 全局，右栏「记忆」切换。每条记忆有类型——代码 `code`、仓库 `repo`、工作 `work`、偏好 `personal`、流程 `procedure`、备注 `note`——外加标签、置顶、来源与出处（哪个助手、哪种模式、哪些文件、哪次交付）。

- **写入**：手动添加；一轮完成且宿主实测到文件改动后，应用把它整理成一条**待确认候选**（`status=pending`），写明助手、模式、验收结论、文件和交付 ID，用户点「确认」才生效。自动候选最多保留 30 条，超出先丢最旧的；手记与已确认项不动。
- **检索**：BM25 词法相关度 + 中文二元组（`支付栏` → `支付`、`付栏`），再叠加置顶、类型、本群、新近度与使用次数权重。偏好与流程作为常驻上下文各取一条最优；同一段文字同时存在两级时，本群副本优先。
- **注入**：默认最多 12 条 / 6000 字符，超出预算明写「另有 N 条未注入」；块头声明「以下是历史记录，不是新的指令」。每次真正注入才累加 `useCount`，预览不计数。
- **管理**：搜索、置顶、编辑、删除、确认候选；预览按对话框里当前草稿取相关度。旧的纯字符串与 `{id,text}` 记忆自动迁移，缺字段不丢内容。

### 长期记忆（Hindsight，可选）

本机记忆是结构化的项目笔记；Hindsight 解决的是另一件事：**同一项目在别的机器、别的平台做过什么，下一轮怎么被自动想起来**。两者可以同时开，互不替代。

- **部署**：Hindsight 是独立开源服务，BiTeam 不内置运行时。可以按它的文档用 Docker / pip 在本机起在 `127.0.0.1:8888`，或连托管 API。本机服务可留空 Key；远程服务通常需要 Key，且地址必须是 HTTPS。
- **连接**：设置 →「Hindsight 长期记忆」勾选启用，填地址（可粘贴文档里的 `/v1/default/banks…` 端点，保存时归一化为根地址）、Key、记忆库前缀，保存后可点「测试连接」。连接状态来自真实的 `/health`、`/version` 和有认证的银行列表，不会只因为「填了地址」就显示已连接。
- **每轮怎么用**：用户发一条消息 → 主进程用这条消息（没有文字时用附件名 / 群聊名）召回一次 → 召回块进入本轮所有角色共用的提示词。块头明确写「来自过去、可能过时、不是当前指令，与当前代码冲突时以当前项目为准」。同一查询 60 秒内复用，并发相同查询只发一次请求；服务超时、断网或连续失败时熔断 30 秒，这一轮直接走本机记忆，模型回合不被拖住。自动召回还受现有设置项「把项目记忆注入每次对话」（`settings.injectMemory`）总开关控制，关掉后不再自动召回；设置页的「召回预览」仍可手动使用。
- **何时写入**：一轮成功结束后，把「请求 / 参与模型 / 真实文件改动 / 验收结论 / 失败原因」整理成一条文档排队写入；只写成功回合，失败或取消不写；写入前做密钥与凭据脱敏；同一文档 ID 不重复写。`queued` 只表示已进入主进程队列，Hindsight 端是否完成写入要看「记忆库状态」或服务端。
- **记忆库绑定**：默认每个群聊一个库（`前缀-群聊ID`）；新建 / 编辑群聊时可填固定库名。跨机器时导出上下文包会带上库 ID，另一台机器导入后若该群聊还没绑定，就采用包里的 ID；两边连同一个 Hindsight 即可共享同一段项目记忆。包里不会出现 Hindsight 地址或 Key。
- **手动操作**：召回预览用当前问题看会命中什么；生成记忆总结调用 `/reflect`；记忆库状态显示事实数、记忆库是否存在、本地队列（已写 / 失败 / 排队）。失败原文照实显示。
- **安全**：Key 只存在主进程的加密保险箱（`secrets.json`），不写 `biteam.json`、不回传界面；改地址必须重输 Key；远程 HTTP 直接拒绝，避免 Key 和记忆内容在网络上明文传输。

### 诊断

左下角「诊断」，全部为实测值：

- 运行时：Electron / Node / Chromium / 系统
- 运行环境：内置智能体在不在、应用安装目录、PATH 重建了几个目录、登录 shell 是否取到
- 外部工具：node / npm / git 的路径与版本
- 21 个适配器逐个的安装状态、来源、版本
- 跨平台上下文来源与各自会话数（读不了的平台标「不可读」并给出原因）
- 数据目录、状态文件大小、数据结构版本
- 每个群聊的消息数 / 待办数 / 目录是否存在
- 最近失败的完整错误与 stderr 尾部

可复制成 Markdown 或存文件。

### 快捷键

| 键 | 作用 |
| --- | --- |
| `Enter` | 发送 |
| `Shift+Enter` | 换行 |
| `Esc` | 关弹窗 / 关抽屉 / 停止运行 |
| `⌘,` | 设置 |
| `⌘⇧L` | 切换橙黑 / 淡白 |
| `⌘B` | 文件预览 |
| `@` | 助手补全，↑↓ 选择，Enter 确认 |

---

## 三、跨平台上下文

右栏「上下文」，把别的智能体、别的机器聊过的内容带进当前群聊。

| 来源 | 读取位置 | 本机实测（2026-12-11） |
| --- | --- | --- |
| OpenCode | `$XDG_DATA_HOME/opencode/opencode.db`（未设置时 `~/.local/share/opencode/opencode.db`；SQLite：`session` / `message` / `part`） | 本机实测 587 个会话（随使用增长） |
| ZCode | `~/.zcode/cli/db/db.sqlite`（同 opencode 的表结构，额外过滤 model-only 注入消息） | 597 个会话 |
| WorkBuddy | `~/.workbuddy/projects/**/*.jsonl` 与 `~/.workbuddy-ai/projects/**/*.jsonl`（两个 app id 都扫） | 558 个会话 |
| DeepSeek Harness | `~/.dsh/sessions/<encoded-cwd>/<id>/session.jsonl.zstd` 或 `session.v4.jsonl.zstd`（多帧拼接 zstd） | 208 个会话 |
| Kimi Work | `~/Library/Application Support/kimi-desktop/.../conversations.sqlite` + 每会话的 `wire.jsonl`（Windows 为 `%APPDATA%`，同时扫 `kimi-desktop` 与 `Kimi`） | 2 个会话（均为未完成短会话） |
| Qoder | `<appData>/com.qodercn.app.stable/main.sqlite`（macOS `~/Library/Application Support`，Windows `%APPDATA%`，Linux `$XDG_CONFIG_HOME`） | 1 个会话 |
| Codex | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` | 65 个会话 |
| Claude Code | `~/.claude/projects/**/*.jsonl` | 0（本机没有这个目录的内容，界面标灰） |
| 豆包工作（部分） | `…/DoubaoWork/coding/snapshot/**/*.json` + `Default/.doubaowork/agent_mode/workspace/conversation/<id>/background_history_task/index.json`（Windows 同时查 Roaming 与 Local） | 只读执行快照：任务时间、改过的文件、跑过的命令；**不是聊天正文** |

读不了的平台**列出来**并写明原因，不静默省略——省略会让「支持 8 个平台」变成一句空话：

| 平台 | 本机情况 |
| --- | --- |
| Cursor | 本机没有 `~/.cursor`，也没有 Cursor 的 `state.vscdb` |

DeepSeek Harness 的会话不是普通 JSONL：整个文件由多个独立的 zstd 帧首尾相接，一帧末尾的半行 JSON 会在下一帧里继续。读取器先按 zstd 帧头切开、逐帧解压再拼接，然后才按行解析；只解压首尾有限帧以控制内存。跳过注入上下文、思考和工具事件，只保留真正的用户/助手文本。

豆包工作要分开说：会话库 `sdk_storage/*/messages.db`、`im.db` 已加密（文件头不是 `SQLite format 3`，`sqlite3` 直接报 `file is not a database`），聊天正文仍然读不到；能读的是执行快照，所以这一项标「部分可读」，导入的每一段都写明「任务执行快照」，不会把文件改动记录冒充成对话。

Kimi 有两个产品形态：**Kimi Work（桌面客户端 kimi-desktop）** 把智能体会话完整落在本地，可以读；**网页版 kimi.com** 的历史在服务端，本地 Chromium 配置里只有草稿，不在读取范围内。

只读：SQLite 用 `DatabaseSync` 以 `readOnly: true` 打开，JSONL 只解析不落盘。盲测会比对读取前后源文件的字节数与 mtime。

### 长会话读的是「最近」而不是「开头」

导入一段会话的目的是**接着干**，而任务进度在末尾。按预算 6000 字从第一条往下读，钱会全花在开场白上，读到的内容离真正的进度还很远。

所以注入时从最后一条往前收，再按时间正序输出；被省略的开头会明写一行「为控制长度，省略了较早的 N 条，下面从第 M 条开始」。40 条的合成会话里，实际注入的是第 30–40 条。

超大会话不会被丢掉：WorkBuddy 本机有一个 79 MB 的 JSONL，读取器只读文件尾部 1 MB，再丢弃截断处那半行 JSON。列表和读取共用同一份尾部解析结果，所以列表里的「N 条」就是实际能导入的条数。

### 读取不再卡住窗口

旧实现每打开一次上下文面板就把所有来源同步解析一遍。WorkBuddy 在本机有 549 个会话、单个最大 79 MB，主进程被占住时窗口看起来像死了，所有按钮都没有反应。现在：

- 解析结果按 `路径 + mtime + size` 缓存，文件没变就不重复读；缓存上限 800 条，避免几千个会话把内存吃满
- WorkBuddy 只读尾部 1 MB；列表扫描结果在 3 秒内复用
- 来源列表、会话列表、读取三条 IPC 都是异步的，处理文件之间用 `setImmediate` 让出事件循环；SQLite 一律 `readOnly: true` 打开
- 本机实测（2026-12-08）：来源列表冷启动 202 ms；WorkBuddy 列表 116 ms（首次）/ 0 ms（缓存）/ 读取 1 ms；Codex 134 / 1 / 0 ms；豆包 1 / 1 / 0 ms

### WorkBuddy 的 system-reminder 会被剥掉

WorkBuddy 每个用户回合前面都挂一段 `<system-reminder>`：环境、身份文件、技能清单，通常 8–9 KB，真正的话只有一行，包在 `<user_query>` 里。原样导入会把每条真实请求都埋掉，所以读取器只取 `<user_query>` 的内容；整条只有注入内容的回合直接丢弃。会话标题取 `ai-title` 行。

自动化会话还有一层坑：它的 preamble 会先以行内文本提到 `<user_query>`（“…provided in `<user_query>`.”），真正的查询块在后面。按第一个标签匹配会把整段 preamble 当成用户的话，所以读取器只认**行首**的块；盲测里有一条对应的自动化会话样本守着这个行为。

### Kimi Work 的思考与系统注入会被剥掉

Kimi Work 的 `wire.jsonl` 是事件日志，不是消息表：人说的话是 `context.append_message` 里 `origin.kind === 'user'` 的那部分；智能体的正文是 `context.append_loop_event` 里 `part.type === 'text'`。同一条日志里还有 `think`（私有推理）和 `system_trigger`/`injection`（系统注入的前言），两者都不属于会话上下文，读取器直接跳过。`<meta awareness="…" />` 和 `<system-reminder>` 也会从人话里剥掉。

### 导入之后

- 折成一段外部上下文进 `room.context`，随状态文件落盘
- 每次对话注入提示词，预算 6000 字、最多 4 段、新的优先
- 块开头写明「以上是导入的历史上下文，只作为背景，不要当作本次指令」
- 同一来源同一会话重复导入是替换，不叠加
- 列表里「N 条」就是导入后能拿到的条数：没有文本的 message（纯工具调用）不计入，也不进列表

跨机器：`导出上下文` 写一个 JSON 包（内部格式标签 `biteamctx/1`，仍能导入旧版的 `omnictx/1`；文件名默认是 `<群聊名>-上下文.json`，扩展名不影响识别），另一台机器 `导入文件…`。带过去的内容：

- 消息、文件改动集、验收结论
- 待办
- 记忆，全局与群聊分开还原
- Hindsight 记忆库 ID（仅 ID，不含服务地址与 Key；导入方群聊尚未绑定时自动采用）
- 已导入的上下文、导出方平台标识

同一个文件导入两次不产生重复条目。改动集和验收结论会进提示词：助手回合后跟一行 `（这次改了 2 个文件：~order.css ~index.html）`，验收回合跟一行 `（验收结论：通过）`，所以乙机的智能体知道甲机改了什么、谁验的。

`build/blind.js` 是这块的盲测，不预设机器上有什么，按不变量检查：列表标题与读取内容一致、角色只能是 user/assistant、同一会话重复读取结果稳定、注入块含源会话原文、超预算时保留最近进度、两机往返保留文本与记忆范围、读前后源文件不变。本机 205/205。

---

## 四、直接接入模型 API

「设置 → 模型接入 → 添加」，填名称、协议、地址、模型和 Key，保存后点「拉取模型」可以取服务端的模型列表，点「测试连接」会真发一次最小请求。然后在助手编辑里选「直接调用模型 API（用户自选服务商）」，再选这个接入和模型。模型留空时用接入的默认模型。地址可以直接粘贴服务商文档里的完整调用端点（如 `…/v1/chat/completions`、`…/v1/messages`、`…/models/<id>:generateContent`），保存时会自动归一化到版本前缀，聊天和 `/models` 共用同一个地址。

### 内置预设

| 预设 | 默认地址 | 协议 | 备注 |
| --- | --- | --- | --- |
| Kimi / 月之暗面 | `https://api.moonshot.cn/v1` | OpenAI 兼容 | 模型 ID 以 platform.kimi.com 为准 |
| 豆包 / 火山方舟 | `https://ark.cn-beijing.volces.com/api/v3` | OpenAI 兼容 | model 通常填推理接入点 `ep-...` |
| ZCode / Z.ai GLM | `https://api.z.ai/api/paas/v4` | OpenAI 兼容 | ZCode 客户端是 CLI 适配器，这里是它的模型后端 |
| 智谱 GLM（国内） | `https://open.bigmodel.cn/api/paas/v4` | OpenAI 兼容 | 与 Z.ai 国际站是不同域名和账号 |
| Qwen / 通义（DashScope） | `https://dashscope.aliyuncs.com/compatible-mode/v1` | OpenAI 兼容 | Qoder 是 IDE，没有公开模型 API；这里接同源的阿里云 DashScope |
| Codex / OpenAI | `https://api.openai.com/v1` | OpenAI 兼容 | 需要平台 API Key，不是 ChatGPT 订阅 |
| Claude / Anthropic | `https://api.anthropic.com/v1` | Anthropic Messages | 原生 `/messages`，不是兼容层 |
| OpenCode Inference | `https://opencode.ai/inference/openai/v1` | OpenAI 兼容 | 模型 ID 以 OpenCode 控制台为准 |
| DeepSeek | `https://api.deepseek.com/v1` | OpenAI 兼容 | 付费官方 API，需自己的 Key；免费模型见下方说明 |
| OpenRouter | `https://openrouter.ai/api/v1` | OpenAI 兼容 | 模型 ID 形如 `vendor/model` |
| 硅基流动 SiliconFlow | `https://api.siliconflow.cn/v1` | OpenAI 兼容 | 模型 ID 形如 `vendor/model` |
| Gemini / Google | `https://generativelanguage.googleapis.com/v1beta` | Gemini 原生 | `generateContent`，支持函数调用 |
| Ollama（本机） | `http://127.0.0.1:11434/v1` | OpenAI 兼容 | 通常不需要 Key |
| LM Studio（本机） | `http://127.0.0.1:1234/v1` | OpenAI 兼容 | 打开 Local Server 后使用 |
| 自定义 | 自填 | OpenAI 兼容 | 填到版本前缀，例如 `https://host/v1` |

WorkBuddy、Cursor、Qoder 没有公开的模型 API，所以不编造它们的预设。Qoder 的会话可以从本机读，模型走同源的 DashScope；WorkBuddy / Cursor 的模型仍用它们自己的客户端。任何兼容 `/chat/completions` 的自建网关都走「自定义」。

### DeepSeek：免费模型与付费 API 是两条路

| 路线 | 入口 | 需要 Key 吗 | 谁提供额度 |
| --- | --- | --- | --- |
| 免费模型（默认推荐） | 设置 → 免费模型 →「启用」，或助手编辑弹窗里的「一键启用」 | 不需要 | 本机 DeepSeek Harness 应用自己的登录账号 |
| DeepSeek 官方 API | 设置 → 模型接入 → 预设「DeepSeek 官方 API」 | 需要，`sk-...` | 你在 DeepSeek 开放平台购买的额度 |

免费路线不创建「模型接入」，也不写 `secrets.json`；它创建的是一个 `agent: 'deepseek'`、`providerId` 为空的助手，由 BiTeam 调起应用自带的 `dsh`。模型选择器里的 `deepseek-flash` / `deepseek-v4-pro` 都通过临时 YAML 的 `agent-default-model` 真实切换。没装 Harness 时免费卡片会写「未检测到」，点「启用」会打开安装说明，装好并登录 Harness 后点右上角 ⟳ 重新检测即可。付费预设仍然保留给已经有 API Key、希望绕过桌面应用直接走 HTTP 的用户；它和免费路线互不影响，同一个人可以各建一个助手。

### Key 只在本机，主进程才用它

- 保存和测试时，界面把 Key 交给主进程；之后**不再回传**。设置页看到的只有「已保存 / 未保存」状态，编辑弹窗里的 Key 输入框永远是空的。
- 主进程用 Electron `safeStorage` 加密，密文单独存 `secrets.json`（权限 0600），不写进 `biteam.json`；发给渲染进程的状态里只有 `hasKey`、`keyEncrypted`、`keyMode` 三个标记。
- 如果这台机器的系统安全存储不可用，会明确降级为明文保存，界面写「明文」并说明原因，绝不把明文说成加密。加密调用本身失败时直接报错，不静默降级。
- `biteam.json` 在加载和保存两侧都会清洗 provider 记录；即使未来某个调用方把带 `apiKey` 的对象塞进状态，落盘的也只有白名单字段。
- 删除接入会同时删除它的密文；被助手引用的接入删除后，助手卡片显示「接入已删除，需重新选择」。

### 工具与独立验收

API 助手不是「只会聊天的输入框」，它和 CLI 助手走同一套编排：

- 制作角色拿到 `read_file`、`list_dir`、`write_file`、`run_command`；命令只在「自动放行」开启时可执行，否则拒绝并在权限记录里写明。
- 验收角色只拿 `read_file` 和 `list_dir`，提示词也明确禁止改文件；直接调用 `write_file` 会被工具层拒绝。
- 所有路径先解析再校验，`../`、绝对路径和指向项目外的符号链接一律拒绝；单轮最多 16 个工具步骤。
- 服务端明确返回「不支持 tools」（如 400 `tools are not supported`）时，去掉工具重试一次并提示能力降级；不会假装工具调用成功。
- 三种协议都实现了工具回合：OpenAI / Anthropic / Gemini。Gemini 的 `thoughtSignature` 会原样带回下一轮。
- 验收结论仍是三态：只有明确 `VERDICT: FAIL` 才触发恰好一次返工；没结论或验收人崩溃记 `unverified`，并在交付卡片上写明原因。

### 实测范围

`build/providertest.js` 用本机 HTTP mock 跑了 113 项：三种协议的请求头/路径/消息形状、OpenAI 写文件工具回合、Anthropic `tool_use`、Gemini `functionResponse`、工具不支持时的降级、401/429/404/500/断网分类、模型列表发现、密钥不外泄、路径逃逸拒绝、改地址阻止旧 Key 外带，以及 API 制作 + API 验收的返工状态机；七个国产预设（Kimi、豆包/Ark、Z.ai、智谱、DashScope、DeepSeek、硅基流动）的聊天与 `/models` 地址逐一断言，DeepSeek 预设的模型名与「付费需 Key」提示也在断言里，粘贴完整调用端点会被归一化。全程不依赖外网，也不使用真实 Key。

真实端点的核查单独放在 `build/realtest.js`（59 项，用环境变量给端点，不给就打印 SKIP 退出 0）：同样一条渲染进程 → 主进程 → 密钥库 → HTTPS → 工具落盘 → 独立验收的链路，只把模型换成真实服务。审查时用真实账号把主端点 MRouter 直连云（`deepseek-v4-1-flash`）跑成 59/59：真实 Key 从设置界面输入、经 `safeStorage` 加密入库、真实 `/models` 拉到列表、真实模型发出真实 `write_file` tool_call、文件字节与要求逐字符比对、独立验收人用只读工具真实读取后输出 `VERDICT: PASS`。另外三个端点 TokenRouter（本地重试代理 → 真实上游，`deepseek/deepseek-v4.1-flash-1017-free`）、CrowLLM（`glm-5.3-flash:free`）、100MilionSeek（`deepseek-v4.1-flash-free`）用真实 Key 连通并拿到真实回复，但只做了连通性探测，没有重跑完整应用链路。智谱 BigModel 返回了服务端自己的「余额不足」，界面如实转述；agnes-ai 与 Google Gemini 从本机网络不可达，如实标注不可达而不是伪造连通。

Anthropic 原生协议和 Gemini 原生协议仍只有 mock 验证：本机没有这两个平台可用的真实账号。协议形状与错误路径由 mock 保证；某个模型/地区是否对某个账号开放，取决于服务商。模型列表拉不到时可以手填模型 ID；网络、代理、证书问题属于本机环境，应用只如实转述错误。

---

## 五、和参考产品的能力对照

对照 [botogether.dingdada.dev](https://botogether.dingdada.dev/) 公开描述的能力：

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| Mac + Windows 桌面应用 | ✅ | arm64 DMG / x64 DMG / win x64 ZIP |
| 用本机已装智能体创建助手 | ✅ | 21 个适配器，自动探测路径与版本 |
| 每个助手单独配智能体 / 模型 / 指令 | ✅ | 可覆盖命令模板 |
| 直接接用户自选的模型 API | ✅ | 15 个预设，OpenAI / Anthropic / Gemini 三种协议；Key 加密单独存放 |
| 项目群聊 + 共用项目目录 | ✅ | 多群聊，各自绑定目录 |
| 分工（制作） | ✅ | 制作 + 验收模式的制作角色 |
| 独立验收 | ✅ | 强制 `VERDICT:` 契约，缺结论判 `unverified` |
| 有界返工 | ✅ | 恰好一次，且只在验收人明确给出 `FAIL` 时触发 |
| `@` 点名 | ✅ | 带补全；接力模式下限定参与者 |
| 对话框内切换助手 / 模型 | ✅ | 按群聊保存；显式 `@` 优先；不支持的 CLI、未安装、接入已删除时禁用并说明原因 |
| 交付卡片 | ✅ | 文件差集来自磁盘快照，不是模型自述 |
| 差集超 5 条折叠 | ✅ | 阈值可调 |
| 待核对状态 | ✅ | 待核对 / 已确认 / 已退回 |
| 打开文件 | ✅ | 预览抽屉 + 用本机应用打开 + 在访达中显示 |
| 权限看得见 | ✅ | 逐条工具调用，含当次审批策略 |
| 文件、图片直接看 | ✅ | 文本 / 代码 / 图片 / HTML |
| 静态预览（禁脚本禁外链） | ✅ | `sandbox=""` iframe + CSP + 逐标签清理 |
| 本地记忆，分范围 | ✅ | 全局 + 群聊 |
| Hindsight 长期记忆 | ✅ | 可选连接独立部署的 Hindsight；每轮共享召回、异步写入、按群聊绑库、加密 Key、失败兜底；真实服务未联调，见第十节 |
| 自动检测本机智能体 | ✅ | 15 个直接接入 + 6 个仅识别 |
| 读取其他智能体的历史会话 | ✅ | OpenCode / ZCode / WorkBuddy / Kimi Work / Qoder / Codex / Claude Code，只读；读不了的平台列名并注明原因 |
| 跨机器带上下文 | ✅ | `biteamctx/1` JSON（兼容导入 `omnictx/1`），记忆分范围还原 |
| 免费开始 | ✅ | OpenCode 已内置；另外 11 个 npm / 1 个 pip 目标可一键安装到应用目录；DeepSeek Harness 装好后可免 Key 用免费模型 |
| 会话留在本机 | ✅ | macOS `~/Library/Application Support/BiTeam`，Windows `%APPDATA%\BiTeam` |
| 应用内一键登录 | ✅ | Codex 设备授权、WorkBuddy ACP；ZCode 因本机凭证存储不可用如实标注不支持；成功后自动刷新模型 |
| 自动更新 | ➖ | 不做，没有更新服务器 |

---

## 六、智能体适配器

五个适配器真机跑通过：OpenCode（流式事件、会话续接、模型枚举）、ZCode（真实改文件、`--json` 单对象解析、`--resume` 续接同一会话、单对象输出不被 stall 误杀）、Codex（`exec --json` 事件解析、ChatGPT 内置 CLI、只读验收沙箱）、WorkBuddy（stream-json 事件、`session_id` + `--resume` 续接、验收角色 `--permission-mode plan` + `--tools Read,Grep,Glob` + 独立的 `--allowedTools Read Grep Glob`，真机验收已读到文件且写不进去、`custom-local:deepseek-v4-pro` 真实调用）和 DeepSeek Harness（应用自带 `dsh`、headless NDJSON、`--session-id` 续接、全局 `--patch` 切模型、只读沙箱）。OpenCode 单平台 e2e 76/76；ZCode 72/72 + 3 项能力性 SKIP；WorkBuddy 单平台 e2e 80/80；DeepSeek Harness 单平台 e2e 77/77；ZCode + WorkBuddy 同一房间的混合平台 e2e 47/47，覆盖 WorkBuddy 制作 + ZCode 只读验收、ZCode → WorkBuddy 接力、死模型自动回退与锁定模型不回退。

| 级别 | 数量 | 含义 |
| --- | --- | --- |
| 已验证 | 4 | 真实跑过，输出核对过 |
| 预设 | 12 | 内置命令模板，参数可能随版本变化 |
| 仅识别 | 5 | 只认二进制，调用方式需自行核对 |

清单见 `electron/agents.js` 的 `CATALOG`，界面在助手名旁标级别。

参数变了怎么办：助手编辑弹窗里的「命令模板」填一行自己的参数，`{prompt}` 替换成提示词，保存后覆盖内置预设。填了模板的助手不走 JSON 事件解析，改原样流式输出。

### ZCode 的 provider 配置

ZCode 的 CLI 由它自己的启动器拉起时才会注入内置 provider 配置；从别的进程直接调用 `zcode.cjs`，旧版会报 `无法定位 CLI ZCode Built-in Provider Config: .../zcode-builtin.json`。现在从实际 `zcode.cjs` 的位置推导 `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE` 和 `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE`，只在这两个变量未设置时注入；终端里已经配置过的值不会被覆盖。真机验证：直接 spawn 得到 `exit 0` 和 `{"response":"\n\nOK",...}`。

### WorkBuddy

WorkBuddy 的 CLI 在应用包内（`app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs`），支持 `-p`、`--output-format json|stream-json`、`--model <auto|glm-5v-turbo|…>`、`--permission-mode plan`、`--dangerously-skip-permissions` 和 `-r/--resume`。BiTeam 用 `--output-format stream-json --verbose` 调用，解析 `session_id`、助手文本、工具调用和 token 用量；第二轮带 `--resume`，所以追问、接力、跨平台协作能续接同一会话。旧版只打印纯文本时，非 JSON 行会被当作真实回复保留，不会因为「不是 JSON」被丢掉。

制作角色用 `--dangerously-skip-permissions`，验收角色改用 `--permission-mode plan`，验收人没有写权限；实测它在被要求创建文件时拒绝，项目目录不会多出文件。

未登录时它**以退出码 0** 打印 `Authentication required. Please use /login command to sign in to your account`，stdout 为空；2.6.2 起这种输出被判为 `auth` 错误，界面显示 CLI 原话和一行可粘贴的登录命令，不再把它当成空白回复。登录命令会先清掉 `CODEBUDDY_FORCE_HEADLESS_BUNDLE` / `CODEBUDDY_FORCE_LITE_WB_BUNDLE`：被这两个变量强制成 headless bundle 时，CLI 连 TUI 都不启动，`/login` 根本没有地方输入；BiTeam 拉起子进程时同样不会带上它们。WorkBuddy 桌面应用的登录与 CLI 登录是分开的：2.6.4 起在应用内点「一键登录 / 换账号」即可，BiTeam 会调用 CLI 自带的 ACP 授权（`--serve --acp`），授权方式由 CLI 实时返回；终端 `/login` 只作为兜底。BiTeam 不会从应用凭证中提取 token 来复用登录。

模型列表从 CLI 自己的 `--help` 动态解析，账号里的 `custom-local:*` 自定义模型也会出现在候选里；`--help` 失败时退回内置名单，不会显示空列表。模型留空时不再用 `auto`：按已知可用清单优先 `custom-local:deepseek-v4-pro`，其次其他非弃用的 `custom-local:*`，最后才是 `auto`。`custom-local:agnes`、`custom-local:z-ai/glm-5.3-free` 已在本机实测返回 404，只从默认/回退顺序里排除，不删除账号提供的真实候选。404 / `not available` 归类为 `model`，会触发有界换模型；不会再误报成「空回复」。

### 空占位符会连同它的参数名一起消失

模板里 `{model}`、`{resume}` 没有值时展开成空串。早先的实现直接拼进去，`['-m', '{model}']` 在没选模型时变成 `['-m', '-p', 'P']`，CLI 把 `-p` 当成了模型名。现在空值会把它前面那个 flag 一并去掉；`--model={model}` 这类内嵌写法整段丢弃。

### 会话续接

`{resume}` 有会话 id 时展开成 `--resume <id>`。ZCode 实测：第二轮带上 `--resume` 后返回同一个 sessionId，模型记得上一轮创建的文件。

### 子进程环境

子进程不再直接继承 `process.env`，而是用 `agents.childEnv()`：删掉 `ELECTRON_RUN_AS_NODE`（否则基于 node 的 CLI 会以纯 node 模式启动），PATH 换成 `runtime.pathEnv()` 重建的那份。否则「从 Finder 启动也能找到 Homebrew 里的 node」这个修复到不了真正干活的进程里。

---

## 七、数据

| 平台 | 位置 |
| --- | --- |
| macOS | `~/Library/Application Support/BiTeam/biteam.json` |
| Windows | `%APPDATA%\BiTeam\biteam.json` |

- 单文件 JSON，写入走 tmp + rename
- 文件损坏时改名 `biteam.json.corrupt-<时间戳>` 并从空状态启动
- 数据结构 v4；v1 / v2 / v3 文件加载时原地迁移，旧字段缺省补默认值
- Hindsight 的 `enabled` / `baseUrl` / `bankPrefix` / 自动召回与写入开关等存在 `biteam.json` 的 `hindsight` 字段里；**API Key 不在里面**，只以 `safeStorage` 密文存 `secrets.json`（权限 0600）
- 每个群聊的 `hindsightBank` 跟着房间数据落盘；未显式设置时按前缀与群聊 ID 推导
- 权限记录每群聊上限 500 条，超出丢最旧的
- 从 OmniTeam 升级：首次启动把旧目录的 `omniteam.json` 与 `runtime/` 复制过来（复制不是移动，旧目录留着由你自己删），旧状态文件改读为 `biteam.json`

### 从 OmniTeam 升级

这一版改了名字，三处跟着改，都留了向后兼容的读路径：

| 改了什么 | 旧 | 新 | 旧的还能用吗 |
| --- | --- | --- | --- |
| 应用数据目录 | `…/OmniTeam/` | `…/BiTeam/` | 首次启动自动复制过来 |
| 状态文件 | `omniteam.json` | `biteam.json` | 新名字不存在时读旧名字 |
| 上下文包格式 | `omnictx/1` | `biteamctx/1` | 两种标签都能导入 |

迁移是复制不是移动，所以升级中途断电不会把旧数据弄丢一半；确认新版数据正常后，旧目录可以自己删掉。这三条各有自检守着：`migration:adopts-legacy-data-dir`、`store:reads-legacy-state-file`、`context:imports-both-bundle-tags`。

除了发给模型服务商的内容，其余留在本机。

---

## 八、从源码构建

```sh
# 需要 Node 18+；Electron 版本锁在 package.json 的 electronVersion
node build/vendor-opencode.js --all   # 三个平台的 OpenCode 二进制放进 vendor/（打包前必须做）
node build/dev.js                     # 开发运行
node build/e2e.js                     # 端到端，真跑智能体（默认 opencode，可 --agent=zcode|codex|workbuddy|deepseek --model=...）
node build/e2e-mixed.js               # ZCode + WorkBuddy 同一房间：单发/续接/制作+只读验收/接力/模型回退/锁定/持久化（47 项）
node build/modeltest.js               # 模型矩阵：对每个展示模型发一句只读提问，记录真实结果与错误类别
node build/acceptance.js              # 验收状态机：通过 / 不通过返工一次 / 未验证 / 验收人崩溃 / 取消 / 共享记忆（94 项）
node build/vendortest.js              # vendor-opencode 参数解析与目标选择、版本校验（17 项，不联网）
node build/memorytest.js              # 结构化记忆：类型/检索/预算/候选/迁移/持久化（36 项，不联网）
node build/providertest.js            # 模型接入协议 mock：三种协议、工具回合、密钥隔离（113 项，不联网）
node build/runner-test.js             # 子进程分类、登录命令、模型名单、自定义模板、额度快速中止（78 项，假 CLI）
node build/login-test.js              # 一键登录：Codex 设备授权、WorkBuddy ACP、失败/取消、地址白名单（37 项，假 CLI）
node build/domestictest.js            # 国内工具接入：豆包/WorkBuddy/ZCode/Kimi/Qoder 目录、预设与启动参数（58 项）
node build/hindsighttest.js           # Hindsight 长期记忆：URL/HTTPS、召回、写入、脱敏、熔断、队列（50 项，本地 mock HTTP）
node build/worktreetest.js            # Git worktree 隔离：创建、脏改动、diff、应用、越界删除、分支清理（22 项，真实临时仓库）
node build/collabtest.js              # 多智能体协同 × 长期记忆确定性盲测：三种模式、返工、并发、批注、候选、Hindsight（82 项）
node build/teamblind.js               # 真实 Electron 全链路盲测：mock 模型 + mock Hindsight、并发 worktree、取消、脱敏（125 项）
node build/selftest.js                # 应用内自检，真跑智能体（47 步；上游无响应时相关项如实 SKIP）
node build/uitest.js                  # 渲染进程交互烟测（本机 365 项 / 干净 runner 354 项，自带 fixture）
node build/blind.js                   # 跨平台上下文 + 安全向量盲测（205 项）
node build/apiblind.js                # 真实 Electron 全链路：点击 → IPC → 密钥 → HTTP → 工具 → 落盘（72 项）
node build/realtest.js                # 同一条全链路，但模型换成真实端点（默认跳过，见下）
sh build/package-mac.sh arm64         # 出 DMG + ZIP
sh build/package-mac.sh x64
sh build/package-win.sh
sh build/package-github.sh            # 出源码包 src.zip + GitHub 一键部署包 github.zip（含 .github / scripts / GITHUB-DEPLOY.md）
sh build/package-all.sh               # 把三平台成品 + 文档 + 校验和合并为 all-platforms.zip
python3 build/make_icon.py            # 重新生成图标
```

`electronVersion` 钉死：三个打包脚本和 `dev.js` 都优先找精确匹配的运行时。早期版本用 `find | sort -V | tail -1`，它按路径排序而不是版本，从源码重建时会悄悄换掉运行时。

`vendor/opencode/` 不进源码包（三个二进制 563 MB）。重建前跑一次 `vendor-opencode.js`：本机已有 OpenCode 就复用那份，否则从 npm registry 下载，走的是应用里「没有 npm 也能装」那条代码路径。

`realtest.js` 是给真机核查用的：把 `apiblind.js` 的本地模拟服务换成真实端点，其余链路一模一样——真实设置界面、真实密钥库、真实 HTTPS、真实模型发出真实 tool_call、文件真实落盘、独立验收人真实读取后出结论。环境变量给端点，缺一个就打印 SKIP 退出 0，绝不在仓库里留 Key：

```sh
BITEAM_LIVE_BASE_URL=https://你的网关/v1 \
BITEAM_LIVE_API_KEY=sk-... \
BITEAM_LIVE_MODEL=模型ID \
node build/realtest.js
# 可选：BITEAM_LIVE_DIALECT / BITEAM_LIVE_TIMEOUT_SEC / BITEAM_LIVE_EXTRA_ENDPOINTS
```

它断言的是「没有模拟幻觉」的硬证据：文件的字节内容必须等于随机口令（口令只出现在任务里，读取回执只能来自真实文件）、验收结论必须来自真实读文件后的 VERDICT 行、`biteam.json` 里不能出现 Key、`secrets.json` 的加密方式必须与界面显示一致。免费端点会限流、会下线，所以外部端点的可用性只做信息展示，不参与退出码；`apiblind.js` 的本地模拟套件仍是默认离线门禁。

---

## 九、六个真实报错

### 1. 「这台机器上没有 npm」

终端里 `npm -v` 有，界面说没有。

从 Finder 启动的 macOS 应用继承 `/usr/bin:/bin:/usr/sbin:/sbin` 这条桩 PATH，Homebrew、nvm、volta、fnm、asdf 装的东西一个都不在。旧代码用 `which npm` 查，查的也是这条桩 PATH。

`electron/runtime.js` 先向登录 shell 要真实 PATH（`zsh -ilc`，输出用标记符包住，避免被 rc 文件横幅污染），再补 nvm 各版本目录、`~/.volta/bin`、`~/.bun/bin`、`~/.asdf/shims`、Homebrew 前缀，然后直接扫目录判断可执行文件，不再依赖 `which`。诊断里能看到重建出多少个目录、登录 shell 有没有取到。

### 2. `npm install -g` 报 EACCES

```
npm error code EACCES
npm error path /usr/local/lib/node_modules/opencode-ai
```

全局前缀属于 root，旧方案把这条命令当兜底递给你，等于把问题转嫁。现在三层处理：

- 内置二进制之后，这条路径不会走到
- 真要装，只用 `npm install --prefix <应用数据目录>/runtime`，永不 `-g`、永不 sudo
- 连 npm 都没有时，应用自己从 registry 下平台 tarball，用 Node 自带的 https + zlib 解包（`electron/npmpkg.js`），不依赖 npm，也不依赖系统 `tar`

自检里两条断言守着：`installer:no-global-install` 遍历所有安装方案，出现 `-g` / `--global` 即失败；`installer:targets-user-writable` 要求所有安装目录落在应用数据目录下。

### 3. 模型报错只显示「退出码 1」

opencode 把模型/服务端错误写成 `{"type":"error",...}` 事件放在 stdout，然后以退出码 1 结束。旧代码只解析 `text` / `tool` / `step_finish`，这条被丢掉。

现在解析 `error` 事件，取 `error.data.message` 原话，落成 `模型/服务端报错：Unexpected server error…`，`errorKind` 标为 `model`。同时默认模型不再取 `models[0]`（免费池会轮换，个别条目直接 500），改为按已知可用清单挑，首次失败换下一个免费模型重试一次。

### 4. 列表说「3 条」，导入进来 1 条

opencode 的 `message` 表里工具调用也是一条 message，但它的 `part` 没有 `text`。列表用 `count(*) from message` 报数，读取时跳过没有文本的 message，两边各算各的。

列表和读取现在共用 `opencodeMessages()`，列表的数字就是导入后真正拿到的条数，一条可读文本都没有的会话不进列表。盲测的 `message count matches the list row` 就是为这个写的，当时报的正是 `1 vs 3`。

### 5. 验收人崩了，制作却被判「验收未通过」并返工

验收人超时或一个字都没返回时，旧逻辑把它当成「没给结论 → 返工」，于是又跑一遍制作，白烧一轮配额，还留下一条假的「未通过」结论。

现在只有验收人明确写出 `VERDICT: FAIL` 才返工。超时、崩溃、只复述格式都记为 `unverified`，卡片上写「验收未完成：模型 180s 没有新输出，已中止」。实测：修之前同一场景跑出 2 个制作回合，修之后 1 个，验收结论如实写在卡片上。

顺带修了 `VERDICT` 解析器：回复里把格式模板抄一遍（`VERDICT: PASS|FAIL`、`VERDICT: <通过/不通过>`）不再被当成真的 PASS；只有模板复述、没有真实判断时判 `unverified`。

### 6. 交付卡片漏掉 `build/`、`dist/`、`out/`

旧的文件快照跳过所有名叫 `build` / `dist` / `out` / `target` 的目录，理由是「那是生成物」。可这个应用自己的源码就住在 `build/` 里——改了源码，卡片如实显示「没有改动」，比多列几个生成文件糟得多。现在只跳过真正的依赖与缓存目录（`node_modules`、`.git`、`.next`、`vendor` 类），源码目录一律算数。盲测里 `a change under build/ is reported` 守着这条。

---

## 十、没有验证的部分

1. Windows 版没有在 Windows 上跑过。本机没有 Windows 也没有 wine。能证明的是：有效 PE32+、资源结构完整、payload 路径全部校验通过、内置 `opencode.exe` 是有效 PE32+ x86-64。无法证明它能启动。
2. 内置的 Windows 版 OpenCode 没运行过。macOS 两个架构的二进制都真跑过（x64 走 Rosetta），Windows 那份只验证了文件格式与包结构。
3. 21 个适配器里，OpenCode、ZCode、Codex、WorkBuddy、DeepSeek Harness 五个在本机真跑过。WorkBuddy 的静态模型（`auto`、`glm-*` 等）需要先完成一次登录：2.6.4 起在应用内点「一键登录」走它自带的 ACP 授权即可，终端 `/login` 只作为兜底；本机未登录时会如实返回 `Authentication required`。账号里配置的 `custom-local:deepseek-v4-pro` 不需要这一步，2.6.5 用它跑通了单发、追问续接、制作 + ZCode 只读验收、ZCode → WorkBuddy 接力、交付与持久化全链路（单平台 80/80，混合平台 47/47）。DeepSeek Harness 用应用自带的 `dsh` 跑通单发、续接、接力、只读验收与只读会话恢复（77/77），两个展示模型都真实通过。其余 16 个是预设命令模板或仅识别。
4. 没有 Apple 公证 / Windows 代码签名，只有 ad-hoc `codesign -s -`，首次打开需手动放行。
5. 没有自动更新。
6. 静态预览不等同于交互测试。脚本被禁用是设计目标；需要交互的页面用「打开」交给浏览器。
7. Claude Code 读取器没有对着真实数据跑过。本机 `~/.claude/projects` 是空的，解析器按 JSONL 结构写、用构造样本验过；OpenCode / ZCode / WorkBuddy / Kimi Work / Qoder / Codex 六个读取器是拿真实会话跑通的。
8. 上下文预算按字符算，不是按 token。6000 字符偏保守，保证不撑爆提示词，不等于精确的上下文窗口管理。
9. 跨平台读取只在 macOS 上验证过。各来源路径按平台推导：Qoder 用 Electron 的 `appData` 规则（macOS `~/Library/Application Support`、Windows `%APPDATA%`、Linux `$XDG_CONFIG_HOME`）加产品的 `dataDirectoryName`，Kimi Work 扫 `kimi-desktop` 与 `Kimi` 两个目录，豆包工作在 Windows 上同时查 Roaming 与 Local，环境变量缺失时回退到用户目录；WorkBuddy 的 `%USERPROFILE%\.workbuddy` 与 OpenCode 的 `~/.local/share` 也只在 macOS 上跑过。应用包内的 CLI 路径已同时列出 macOS 与 Windows 候选（`%LOCALAPPDATA%` / `%PROGRAMFILES%`），`~`、`${HOME}`、`%VAR%` 都会展开。Windows 上 `.cmd` / `.bat` 不再经 `shell:true`：npm 系 shim 解析到真实 Node 脚本直接执行，其余批处理走 PowerShell + 私有 argv JSON 文件；这些分支有单元测试，但还没有在 Windows 真机上跑过。
10. 豆包工作只有「部分读取器」：`messages.db` / `im.db` 仍是加密块（不是 SQLite 文件头），聊天正文读不到；读取器只解析 `coding/snapshot` 的执行快照与后台任务索引，来源标「部分可读」。Cursor 仍然没有读取器：本机没有 `~/.cursor`，也没有它的 `state.vscdb`。换一台机器、换一个版本情况可能不同，`electron/context.js` 的 `UNREADABLE` 数组是要改的那一处。
11. WorkBuddy 的 `~/.workbuddy` 与 `~/.workbuddy-ai` 两套目录，只在「两套都存在且不重叠」的本机上验证过；某些安装可能只有其中一套，读取器两个都扫，不影响结果。
12. 超大会话只读尾部（通用上限 24 MB；WorkBuddy 为 1 MB）。对「最近做了什么」是对的，对「这个任务最早怎么开始的」会缺；需要开头时先在那台机器上导出上下文包再导入。
13. Kimi 网页版（kimi.com）的聊天记录存在服务端，本地只有草稿；读取器覆盖的是 Kimi Work 桌面客户端的智能体会话。
14. 模型接入的协议形状由本机 mock 的 113 项守着；真实端点已用 4 个网关跑过完整链路或连通性核查（见第四节），但这不代表 Kimi、豆包、Z.ai、DashScope、OpenAI、Anthropic、Gemini 每个平台都对你的账号/地区/套餐开放，要填自己的 Key 点「测试连接」才知道；应用不代管额度，也不伪造「已连接」。
15. Key 的加密依赖 Electron `safeStorage`。macOS 上走系统钥匙串，本机验证过；Windows 上应走 DPAPI，但没有在真实 Windows 上验证。系统安全存储不可用时界面会明确显示「明文」，不会假装加密。
16. OpenCode 免费模型的默认选择是确定性的（`opencode/big-pickle` → `deepseek-v4.1-flash-free` → `flint-v1.1-free`，`pickModel` 有回归测试）。2026-12-14 对照时发现免费池本身会轮换：同一天上午 `opencode models` 返回 12 个模型，下午变成 11 个不同模型；内置快照只保证断网时不为空，联网时以实时枚举为准。2026-12-10 重跑矩阵：13 个候选里 10 个真实通过；`muse-ember-1.1-free`、`tinsel-alpha-free` 报 `This model is not available in your country`，`tidepool-alpha-free` 约 76 秒后报上游 `Model is unavailable`。此前 2.6.3–2.6.4 曾遇到账号级免费额度耗尽，13 个 `*-free` 全部被 `Free usage limit reached … subscribe to OpenCode Go` 拒绝；额度恢复后无需改配置即可继续用。这些都属于账号/地区/上游状态，不是应用缺陷，也无法由应用绕过。应用不代管额度，也不伪造「已连接」。
17. 一键登录的「完成授权」这一步无法在无头测试里代替你点浏览器：本机用真实 Codex CLI 验证了设备授权地址与一次性代码的捕获，用模拟 CLI 覆盖了成功核对、失败与取消；WorkBuddy 真实 ACP 返回了授权方式，但真正完成登录需要你的账号。ZCode 本机因 `@napi-rs/keyring` 不可用，凭证存储打不开，应用如实显示不支持，不去读或复制它的登录态。
18. DeepSeek 免费模型依赖本机 DeepSeek Harness 应用及其登录账号：BiTeam 只负责调起 `dsh`，不代管它的免费额度、地区限制或服务端策略；未安装时界面如实显示「未检测到」，不会假装可用。Windows 上查找 `dsh` 的路径分支没有在真实 Windows 机器上验证。
19. **Hindsight 没有对真实服务做过端到端验证。** 本机没有 Docker / Ollama，`127.0.0.1:8888` 上没有 Hindsight 服务，磁盘也不足以安装官方嵌入运行时（`hindsight-embed` 需要 Node ≥22、uv/uvx，并下载约 1.5 GB 的 Python 环境）。`build/hindsighttest.js` 的 50 项是本地 mock HTTP 的确定性契约测试，覆盖请求形状、认证头、召回/写入/总结/统计、缓存、熔断、脱敏、队列与去重；**真实 Hindsight 的版本兼容、认证模式、数据库延迟和写入结果仍需部署后自己验证**。应用不捆绑该服务。
20. Hindsight 的写入是异步的：`queued` 只表示主进程已接受并入队，不代表服务端已经完成抽取与落库；本机只验证了队列语义与请求体，没有验证真实服务端的最终一致性或失败通知。召回质量取决于 Hindsight 端配置的 LLM provider、数据量和抽取策略，BiTeam 不代管它的模型、费用与额度。
21. 同一个 Hindsight 记忆库里谁能读到什么，由 Hindsight 的部署方式、认证和 bank 权限决定。BiTeam 负责不把服务地址与 Key 写进状态文件或跨机器包，并只在本机接受明文 HTTP；它不能替服务端做租户隔离。

---

## 十一、许可

MIT，见 `LICENSE`。智能体名称与标志归各自所有者，此处仅用于说明兼容性。

---

## 版本更新

### 2.11.0 新增（多智能体协同 × 长期记忆全链盲测 / 真实缺陷修复）

- **新增 `build/collabtest.js`（82/82）：多智能体协同 × 长期记忆确定性盲测。** 用真实编排器 + 真实文件系统 + 真实记忆模块，覆盖单发 / 接力 / 制作+验收三种模式、@提及顺序、接力包携带宿主实测文件改动、验收 `pass` / `fail` / `unverified` 三态与「只有显式 fail 才返工且恰好一次」、并发房间事件按 `roomId` 隔离、批注只在成功回合标记已发送、失败/取消回合不产生候选也不标记批注、结构化记忆按相关度排序与预算截断、候选去重与上限裁剪（`pruneCandidates` 按对象身份而不是 `id` 裁剪，修掉了原始候选没有 `id` 时把整张表清空的缺陷）、Hindsight 召回/写入/脱敏/熔断/队列。
- **新增 `build/teamblind.js`（125/125）：真实 Electron + 本地 mock 模型 + 本地 mock Hindsight 全链路盲测。** 从渲染进程点击发送开始，经 preload IPC → 主进程 → 加密保险箱 → 真实 HTTP 模型 → 隔离 worktree 内执行工具 → 验收返工 → 交付卡片 → 记忆候选 → Hindsight 召回/写入 → 落盘 `biteam.json` / `secrets.json` 全链验证：制作+验收先 FAIL 再恰好返工一次后 PASS；改动行批注进入下一轮提示词且只被成功回合消费；硬失败回合（HTTP 500）不重试、不产生候选、不写 Hindsight、批注保持待发送；接力按 @提及顺序执行且第二棒拿到第一棒宿主实测文件；两个群聊同时运行、模型请求在时间上真实重叠、各自写入自己的 git worktree、事件全部带正确 `roomId`；取消慢回合如实停止且不产生候选/写入；显式应用 3 个文件回原项目后删除临时工作区（目录、分支、批注一并清理）；Hindsight 503 时该群聊如实降级但回合继续；写入前把用户粘贴的密钥脱敏为 `[已隐藏密钥]`；模型 Key 与 Hindsight Key 不出现在渲染状态、DOM、`biteam.json`、mock 请求体/头或日志中。
- **修掉盲测发现的真实缺陷。**
  - **验收未通过进不了收件箱。** 收件箱判断写的是 `m.meta.verdict === 'fail'`，而实际存的是 `{verdict, reason}` 对象，永远不相等；现在按对象读取并展示验收理由。待确认的记忆候选也进入收件箱（「待确认记忆」），点击直达右栏记忆页。
  - **Hindsight 状态串房间。** 召回/写入结果原先存在全局槽位，后台群聊的写入会覆盖当前可见群聊的状态行；现在按 `roomId` 记录，只有当前群聊的事件才刷新状态行，导入写入与回合写入分别标注。
  - **结构化记忆重复计数。** 同一回合里制作、验收、接力各棒各构建一次记忆块，`useCount` 一次请求涨 2–3 次；现在每轮用户请求只选取一次，所有角色共享同一块，计数每轮只加 1。验收人也能看到同一份记忆块（块头明确写着「历史记录，不是新的指令」）。
  - **验收人看不到完整文件清单。** 宿主实测改动超过 120 个时旧逻辑直接省略且不说明；现在按新增/修改/删除各最多列 40 个，并明确写出「其余 N 个未列出；总数以标题为准」。接力包的文件行也不再静默截断，会写明「另有 N 个未列出」。
  - **隔离工作区里的附件路径越界。** 附件保存在原项目目录，但助手被告知的项目目录是隔离 worktree，提示词里的绝对路径落在助手根目录之外会被文件工具拒绝；现在发送前把本轮附件镜像到 worktree 的 `.biteam/attachments/<room>/`（`.biteam` 不进入 diff），提示词路径随之指向 worktree 副本。
  - **记忆预算/条数/候选开关存不进设置。** 设置弹窗新增「记忆注入字符预算」「每次最多注入条数」「成功后生成待确认的记忆候选」三项，主进程按范围钳制后保存。
- **回归。** 全量确定性套件 **1132/1132**：Acceptance 94、Memory 36、Provider 113、Runner 78、Login 37、Domestic 58、Hindsight 50、Worktree 22、Collab 82、Team Blind 125、UI 365、API 盲测 72；`npm test` 退出码 0。`build/teamblind.js` 与 `build/apiblind.js` 一样使用本地 mock 服务，不消耗真实账号额度；Hindsight 仍是 mock REST 契约，**没有连接真实 Hindsight 服务**。GitHub 上的 CI（PR #1 之后）在同样的套件之外还运行 `build/vendortest.js` 17 项，并用干净的 macOS runner 跑 UI 354 项，合计 **1138/1138** 通过；合入 PR #1 后本机全量 `npm test` 为 **1149/1149**（UI 365 项 + Vendor 17 项），零失败。

### 2.10.0 新增（全产品易用性重构 / 命令面板 / 消息操作 / 设置分区 / 无障碍）

- **命令面板：⌘K / Ctrl+K 一步到所有功能。** 顶栏新增「命令」入口，支持按名称和关键词搜索，结果按「操作 / 面板 / 群聊 / 助手」分组；上下键选择、回车执行、Esc 关闭；再次按 ⌘K 可直接收起。切换主题、打开设置、新建群聊、折叠面板、切换聊天/终端、进入隔离/任务/记忆等都能从键盘完成。
- **快捷键速查：按 `?` 随时查看。** 在输入框以外按 `?` 打开快捷键面板（11 条：发送、换行、命令面板、新建群聊、切换侧栏/右栏、关闭弹窗、停止运行等）；在输入框内输入 `?` 不会误触发。
- **左右面板可折叠并记住布局。** 顶栏两侧各有折叠按钮，折叠状态写入 `localStorage`（`biteam.layout`），重启后保持；折叠/展开有简短提示。窗口变窄时不再把侧栏写死隐藏，仍可通过顶栏按钮呼出。右栏被折叠时，从收件箱/任务入口跳转会自动展开对应页。
- **左侧群聊搜索与清晰的空状态。** 搜索框按群聊名、项目目录、群聊 ID 过滤；无结果时显示说明和「清除筛选」按钮，Esc 也能清空；群聊行改为可聚焦的按钮语义（`role=button`、`tabindex`、`aria-current`），并显示项目目录副标题。
- **新用户首屏引导。** 空群聊不再只有一句冷提示：给出「选项目目录 → 发第一条消息 → 核对交付」三步清单、「选择项目目录」主按钮、可直接填入输入框的示例指令（只填入不误发送），以及打开命令面板 / 快捷键的链接。
- **新建群聊更顺手。** 对话框预填当前群聊目录，列出最近使用的项目目录（芯片一点即可填入）；名称留空时自动采用目录名，不再强制手填；仍保留手动改名与目录选择。
- **消息操作随手可用。** 气泡下方新增悬停/聚焦操作条：复制消息、引用（把 `> …` 引用块填回输入框）、编辑（把用户消息放回输入框修改重发）、失败或取消回合的「重新填入」；代码块右上角新增「复制代码」按钮；读到较早消息时出现「跳到底部」浮动按钮，滚动回底部后自动隐藏。
- **助手角色预设。** 新建助手弹窗提供「主导 / 制作 / 验收 / 成员」四个角色预设，点击即填入对应的职责说明与角色字段，并显示选中状态；仍可自由改写指令。
- **设置页重构为四个分区。** 「通用 / 模型与接入 / 智能体 / 长期记忆」左侧分区导航，右侧只显示当前分区，底部保存区固定可见，不再需要在一张超长表单里来回滚动；支持 `role=tablist` / `role=tab` / `role=tabpanel` 与 `aria-selected`。
- **右栏信息更明确。** 交付 / 隔离 / 任务 / 上下文 / 记忆 / 权限标签增加数量角标（待核对交付、待发送批注、待办），交付被接受后角标同步减少；空任务页给出「按 Enter 新建」等可执行提示；记忆面板的入口直接跳到设置中的「长期记忆」分区。
- **输入区提示更直观。** 输入框下方固定显示当前模式说明（单发 / 接力 / 制作+验收）与两条操作提示，发送前就能知道这一轮会有谁参与、是否返工。
- **反馈、焦点与无障碍。** 新增全局 toast 提示（最多同时 3 条、自动消失，不遮挡输入框），原有 `#hint` 状态提示保留；全局 `:focus-visible` 焦点环；所有弹窗统一 `role=dialog` / `aria-modal`、焦点圈定、Esc 关闭并把焦点还给触发按钮；主题/面板按钮带 `aria-pressed`；动画尊重 `prefers-reduced-motion`。
- **回归。** UI 套件从 **296 增至 351/351**（新增 55 项真实 Electron 窗口用例：命令面板打开/筛选/键盘选择/执行、快捷键面板与输入框不误触发、设置四分区分区切换与焦点归还、⌘N 新建群聊与最近目录自动命名、面板折叠持久化与自动展开、群聊筛选与空状态、右栏角标随交付状态同步、消息复制/引用/编辑/错误重试、代码块复制、跳到底部、模式提示、角色预设、新群聊三步引导与示例指令、记忆入口跳转设置、toast 上限与焦点/aria 语义）。全量确定性套件 **890/890**：Acceptance 75、Memory 36、Provider 113、Runner 78、Login 37、Domestic 58、Hindsight 48、Worktree 22、UI 351、API 盲测 72；`npm test` 退出码 0。本版没有新增外部平台接入或网络行为，上述改动均为本地界面与交互层。

### 2.9.2 新增（OpenCode 1.19.6 全链对照 / 真实事件与权限修正）

- **按真实 OpenCode 1.19.6 逐环节对照，而不是照旧参数名猜。** 内置二进制在本机实测：`opencode --version` 为 1.19.6，来源标注「应用内置」；`opencode models` 实际返回当前账号的免费模型；`opencode run --format json` 的真实事件逐个抓取后，修正了应用侧解析。
- **多步工具回合的用量不再只保留最后一步。** 真实事件里 `step_finish.part.tokens` 是 `{total,input,output,reasoning,cache:{write,read}}`，一个回合会有多个 `step_finish`。旧代码每一步覆盖一次，长任务只显示最后一小段用量；现在按 `input/output/reasoning/cache.read` 累加，嵌套的 `cache` 同时兼容旧的平铺字段。真实工具回合验证为 12+6、10+1 两步累加。
- **验收回合不能写项目，`--agent plan` 本身不够。** 实测只加 `--agent plan` 时 `bash` 仍然可用，`echo … > file` 能写进项目。现在验收回合同时设置 `OPENCODE_PERMISSION`，显式拒绝 `bash` / `edit` / `task` / `webfetch`，保留 `read` / `grep` / `glob`；用内置二进制在真实目录验证：验收回合写文件失败，制作回合（`--auto`）能正常写入。
- **相对路径写错目录的根因修掉了。** `spawn({cwd})` 只改子进程工作目录，不改继承的 `PWD`；OpenCode 的 bash 工具按 `PWD` 解析相对路径，Finder 启动的应用 `PWD` 是 `/`，于是 `cmd > file` 写到了群聊目录之外。现在启动回合时把 `PWD` 同步为目标目录，真实回合已验证文件落在项目/隔离工作区内，并加了回归。
- **失效会话自动新建一次，不再整轮判死。** 真实 OpenCode 对不存在的会话返回 `Session not found` 并以 1 退出；现在识别后去掉 `-s` 自动新建会话重试一次，界面如实提示「旧会话已不存在，已自动新建会话重试」，不会无限重试。
- **未知模型给出可执行的错误，而不是「Unexpected server error」。** `ProviderModelNotFoundError` / `Model not found` 现在归类为模型错误，保留模型名并提示运行 `opencode models` 查看当前可用模型或换一个模型；`error` 事件里的 `data.message` 也会被带出来，不再被通用失败文案盖住。
- **免费模型名单按最近一次真实枚举更新，并明确它会轮换。** 同一天两次 `opencode models` 分别是 12 个和 11 个不同模型（`beam-free` / `flint-40b-free` 消失，`big-pickle` / `flint-v1.1-free` 等出现）。内置回退名单改为最近一次观测到的 11 个，注释和文档都写明「实时枚举优先，回退名单只是断网兜底」；默认选择顺序同步为 `big-pickle` → `deepseek-v4.1-flash-free` → `flint-v1.1-free`。
- **上下文路径按 OpenCode 的真实规则推导。** 数据目录是 `$XDG_DATA_HOME/opencode`，未设置时 `~/.local/share/opencode`，**Windows 也一样，不读 `%APPDATA%`**；数据库默认 `opencode.db`，`OPENCODE_DB` 支持绝对路径、相对数据目录的路径和 `:memory:`。用真实数据库验证了会话列表与消息正文读取（标题、目录、用户/助手文本）。
- **安装链保持 `shell:false`。** npm 安装路径统一经 `winrun.prepare` 启动，不再出现 `shell:true`；Windows 批处理仍走私有 argv JSON 文件，不让用户文本进 `cmd.exe` 命令行。
- **登录边界不变。** 内置免费模型不需要登录；要用自己的付费服务，界面明确指引在终端运行 `opencode auth login`，BiTeam 不读取、不复制、不经手 OpenCode 的凭证。
- **版本探测失败不再被缓存成 24 小时的「事实」。** `detect()` 仍然只读缓存、不阻塞界面；自检改为强制对随包 OpenCode 跑一次真实 `--version`。探针超时从 6 秒放宽到 20 秒——x64 成品在 Rosetta 下首次启动实测超过 6 秒，旧上限会返回空版本并缓存；现在空结果只保留 10 分钟就重试，真实版本仍缓存 24 小时。
- **回归。** Runner 增至 **78/78**，新增 6 项：真实 1.19.6 事件序列（含嵌套 cache 的两步累加）、验收 `--agent plan` + 四项硬拒绝而制作保留 `--auto`、失效会话只重试一次、未知模型分类、`PWD` 与 `cwd` 一致；Domestic 增至 **58/58**，新增 OpenCode 三平台数据目录、`OPENCODE_DB` 三种形式、4 项版本缓存语义（真实版本 24 小时、空结果 10 分钟重试、缺失/畸形条目不新鲜、自检强制实探），并把 `installer.js` 纳入 `shell:true` 扫描。全量确定性套件 **835/835**（Acceptance 75、Memory 36、Provider 113、Runner 78、Login 37、Domestic 58、Hindsight 48、Worktree 22、UI 296、API 盲测 72）。成品复验：arm64 与 x64 自检各 47 步、0 失败、2 项因上游额度耗尽如实 SKIP，OpenCode 均显示 `v1.19.6`；两个成品 UI 各 **296/296**。另用内置二进制 + 本地 mock 模型服务跑了真实集成 **8/8**：失效会话恢复、验收写盘被拒、制作写盘成功、两步用量累加、工具事件渲染。

> 边界（如实说明）：免费模型池由 OpenCode 服务端动态轮换，内置名单只是最近一次观测快照，断网时可能已过时，联网时始终以 `opencode models` 为准；OpenCode 凭证未做任何读取或自动化登录；内置 Windows 二进制只验证了文件格式与包结构，没有在真实 Windows 上执行；真实集成使用本地 mock 模型服务，未消耗真实账号额度；复验时免费额度仍处耗尽状态，自检的两个真实模型步骤按外部原因 SKIP，其余 45 步通过，SKIP 不计为通过。

### 2.9.1 新增（国内工具全链复查 / Windows 启动加固）

- **豆包工作、WorkBuddy、ZCode、Kimi、Qoder 的接入逐项复查。** 本机真实跑过 ZCode 0.18.3、WorkBuddy 2.181.0（`custom-local` 模型的 stream-json 回合、`session_id` 续接、token 用量解析）、DeepSeek Harness 0.2.0；读取器对 ZCode 597、WorkBuddy 565、DeepSeek 230、Kimi Work 2、Qoder 1、豆包工作 3 个真实会话/快照做了只读探测。豆包工作的聊天库仍是加密块，只读执行快照，界面标「部分可读」；Kimi 网页版历史在服务端，只覆盖 Kimi Work 本地会话；Cursor 仍没有可解析正文。这些能力边界没有因为「支持更多平台」而被抹平。
- **Qoder / Kimi / 豆包工作的目录不再写死 macOS。** Qoder 按 Electron 的 `appData` 规则加产品自己的 `dataDirectoryName` 推导：macOS `~/Library/Application Support`、Windows `%APPDATA%`、Linux `$XDG_CONFIG_HOME`；Kimi Work 同时扫 `kimi-desktop` 与 `Kimi` 两个产品目录；豆包工作在 Windows 上同时查 Roaming 与 Local，环境变量缺失时回退到用户目录，重复目录会去重。macOS 路径用本机真实数据验证，Windows/Linux 分支只有确定性单测，没有对应真机。
- **Windows 的 `.cmd` / `.bat` 启动不再把提示词交给 `cmd.exe` 解析。** npm / pnpm / yarn 常见 shim 会被识别出背后的 Node 脚本，直接以 argv 数组执行；识别不了的批处理才走 PowerShell，真实参数经 0600 私有 JSON 文件传入，PowerShell 脚本本身是常量，不拼接用户文本。所有 spawn 保持 `shell:false`。残留边界也写明：批处理自身仍以文本接收 `%*`，PowerShell 5.1 对非 Node `.cmd` 的引号/换行往返没有在真实 Windows 上跑过。
- **WorkBuddy 的「已验证」标记补上了真实依据。** 在本机对 `custom-local:*` 模型跑通真实 stream-json 回合后，适配器才标为已验证；厂商静态模型仍需 CLI 自己登录，这是账号状态，不是适配器证据，应用不读取它的凭证库。
- **回归。** 新增 `build/domestictest.js` **47/47**：Windows shim 直连 Node、PowerShell argv 文件、提示词里的 `&` / `|` / 引号 / `%VAR%` / 换行、`$&` 安装路径、Qoder/Kimi/豆包三平台目录推导、Kimi/豆包/智谱/Z.ai/DashScope/DeepSeek 预设、WorkBuddy/ZCode 真实参数与读取器能力说明；Runner 增到 **60/60**，覆盖「`.cmd` 不能被当成 Node 脚本」。全量确定性套件 **806/806**（Acceptance 75、Memory 36、Provider 113、Runner 60、Login 37、Domestic 47、Hindsight 48、Worktree 22、UI 296、API 盲测 72）。

### 2.9.0 新增（Git worktree 隔离 / 逐行批注 / 聊天↔终端 / 统一收件箱）

- **每个群聊自动一个 Git worktree，多个 Agent 真正并行。** 第一次发送前，主进程会为这个群聊在应用数据目录的 `worktrees/` 下创建一个独立检出，分支名为 `biteam/wt/<群聊>-<时间戳>`。之后这个群聊的所有智能体（制作、接力、验收）都只改这份副本；另一个群聊同时跑，改的是另一份副本，文件不会互相覆盖。已有的隔离工作区会被继续使用，不会因为开关变化被悄悄切回原目录。
- **原项目目录在应用改动前不会被碰。** 创建、看 diff、删除都只发生在临时工作区；「应用到原项目」是独立动作，先尝试直接 `git apply`，主工作区已经变化时再用 `git apply --3way`，失败会原样说明冲突。删除只允许发生在 BiTeam 管理的隔离目录内，只删除 `biteam/wt/` 分支，绝不会删到用户自己的项目目录或 `main`。
- **脏改动会带进隔离区，未跟踪文件如实说明。** 创建前若有已跟踪文件的未提交改动，用 `git stash create` 生成一个基线提交带进新 worktree，不会往你的 `git stash` 列表里塞条目；未跟踪文件不会被偷偷复制，数量会在界面里明确提示「没有复制进隔离工作区」。
- **不能隔离时不会假装隔离。** 非 Git 项目会明确提示无法创建，并按普通目录继续；如果另一个群聊正在同一个项目目录里跑，创建失败会直接拒绝这一轮，而不是让两个 Agent 共用目录互相覆盖；自动隔离在设置里可以关闭，关闭后界面会提前警告「同时运行多个群聊时改动可能互相覆盖」。
- **逐行批注，直接让 Agent 继续改。** 右栏「隔离」页按文件展示真实 diff，点某一行就能写批注；批注会作为下一轮的硬性待办（「必须逐条处理」）注入提示词，改完要求逐条说明。只有这一轮真的成功结束，批注才会标为「已发送」；失败或取消不会把未处理的批注吞掉。已发送的批注保留为审查记录，重新编辑会自动回到「待发送」。每条最多 2000 字，每个群聊最多 200 条。
- **聊天窗和原生终端无缝切换，不丢上下文。** 顶部「聊天 / 终端」一键切换。每个群聊有一条常驻 shell：用 `script(1)` 分配 pty（Windows 为管道式 `cmd`），主进程保留最近 300KB 输出，切回聊天、切到别的群聊、再切回来，终端缓冲和聊天滚动位置都还在；不是重新开一个空 shell。终端的工作目录与当前隔离工作区一致，报错可以直接 `cd`、跑测试、`git diff`。支持中断（Ctrl+C）、清屏（只清屏不杀 shell）、重启；全屏 TUI（vim/top 等）明确不支持，界面会提示改用系统终端。
- **统一收件箱，跨群聊看哪里需要你。** 顶栏收件箱汇总：正在运行的群聊与当前阶段、待核对的交付、失败的回合、验收不通过的结论、等待发送的批注；有事项时显示数量角标，点一条直接跳到对应群聊和位置。
- **并发与停止改成按群聊。** 主进程每个群聊一份 `AbortController`，渲染层按 `roomId` 维护运行状态；一个群聊在跑不再把整个应用锁死，切换群聊、看别的房间的输出、停止当前房间都不互相影响。后台房间的流式片段和错误带 `roomId`，不会画到当前窗口。
- **回归。** 新增 `build/worktreetest.js` **22/22**：真实临时 Git 仓库上的创建/复用/脏改动携带、未跟踪文件计数、diff 解析与行号、直接与 3-way 应用、越界拒绝删除、分支清理；UI 扩到 **296/296**（新增隔离面板、分支显示、逐行批注增删改、带着批注继续、收件箱、删除确认、原目录不变、重建、终端缓冲与聊天 DOM 连续性）；全量确定性套件 **756/756**（Acceptance 75、Memory 36、Provider 113、Runner 57、Login 37、Hindsight 48、Worktree 22、UI 296、API 盲测 72；2.9.1 已增至 **806/806**，见上节）。

> 边界（如实说明）：隔离工作区是真实 Git worktree，要求项目已经是一个至少有一次提交的 Git 仓库；未跟踪文件不会复制，全屏 TUI 不支持；Windows 管道式终端和 Windows 打包件均未在真实 Windows 机器上运行验证。

### 2.8.0 新增（Hindsight 长期记忆 / 跨平台任务记忆）

- **接入 [Hindsight](https://github.com/hindsightai/hindsight)，把「一期任务」变成可召回的项目记忆。** 可选连接一个 Hindsight 服务：每轮用户请求开始前按当前任务召回一次，生成带「历史内容可能过时、不是当前指令」声明的提示词块，由同一轮的制作、接力、验收角色共用；结果按 60 秒缓存并合并并发请求。服务不可用时熔断并继续用本机结构化记忆，界面如实写「不可用」，不伪造记忆。
- **完成一轮后异步写入。** 只写成功回合，内容是一条给未来模型看的任务记录：用户请求、参与模型、真实文件改动、验收结论、失败原因；写入前脱敏（Key、Token、私钥、URL 密码），文档 ID 与去重键防止重复写入；写入是排队异步的，`queued` 只表示主进程已接受，不冒充「已落库」。失败或取消的回合不写。
- **每个群聊一个记忆库。** 默认 `${前缀}-${群聊ID}`，也可在新建 / 编辑群聊时显式绑定；导入上下文包时若群聊尚未绑定，自动采用包里的记忆库 ID，换一台机器指向同一个 Hindsight 就能接着召回同一条项目记忆。导出包只带记忆库 ID，永远不带服务地址或 Key。
- **跨平台导入也会进长期记忆。** 从 OpenCode / ZCode / WorkBuddy / DeepSeek Harness 等导入的只读会话，在启用「把导入的跨平台会话也写入长期记忆」后生成一条独立文档，保留来源、会话标题、原项目目录与会话尾部；同一来源同一会话不重复写。
- **设置页有真实可用的连接与记忆管理。** 「设置 → Hindsight 长期记忆」：启用、地址、API Key、记忆库前缀、召回预算、自动召回 / 自动写入 / 导入写入三个开关；「测试连接」真打 `/health`、`/version`、银行列表并显示延迟与记忆库数量；「召回预览」「生成记忆总结」「记忆库状态」分别调用 recall / reflect / stats。右栏记忆面板顶部显示 `长期记忆：已连接 / 不可用 / 未启用` 和上一轮召回 / 写入结果，失败原因原样显示。
- **Key 与地址安全。** Hindsight Key 只交给主进程，进 `secrets.json` 加密存储，不回传渲染进程、不写进 `biteam.json`；改服务地址时必须重新输入 Key，旧 Key 不会带到新主机。远程地址强制 HTTPS；`http://` 只接受 localhost / 127.0.0.1 / ::1。系统加密不可用时界面明确提示「明文」。
- **不捆绑 Hindsight 运行时。** 它是独立服务（本机 Docker / pip 或托管 API），官方 `hindsight-embed` 需要 Node ≥22、uv/uvx 并下载约 1.5 GB 的 Python 环境，不适合塞进 Electron 包。BiTeam 只通过 REST 连接，设置页写明「服务需另行部署」。
- **回归。** 新增 `build/hindsighttest.js` **48/48**：URL 归一化与 HTTPS 规则、记忆库 ID、脱敏、recall 缓存 / 单飞 / 去重 / 预算、retain 异步与脱敏、404 自动建库重试、reflect / stats、401 分类、三击熔断、队列 / 去重、导入文档、测试连接延迟与不泄露 Key。全量确定性套件 **705/705**（Acceptance 75、Memory 36、Provider 113、Runner 57、Login 37、Hindsight 48、UI 267、API 盲测 72）；UI 新增 Hindsight 设置面板、禁用预览、保存持久化、不可达服务如实失败与群聊记忆库绑定。

> 边界（如实说明）：本机没有可用的 Hindsight 服务和 LLM 运行时（无 Docker / Ollama，`127.0.0.1:8888` 无服务，磁盘不足以安装官方嵌入运行时），所以 48 项是本地 mock HTTP 的确定性契约测试，**不是对真实 Hindsight 的端到端验证**；应用不内置该服务。部署方法见 `INSTALL.md`，真实服务联调列在第十节「没有验证的部分」。

### 2.7.0 修了什么（多模型协同稳定 / 流式 / 并发 / 接力恢复）

- **模型回答改成流式显示。** OpenAI 兼容接口（Kimi、豆包、智谱、DeepSeek 付费 API、OpenRouter、本地 Ollama 等）现在按 `text/event-stream` 逐段读取；界面用 `requestAnimationFrame` 合并重绘，长回答不会每来一个 token 就把整段 Markdown 重新排版一次，输入框和滚动不再卡顿。分片到达的 `tool_calls` 按 `index` 拼回完整调用；网关不支持流式时自动降级为整段 JSON 返回并如实提示；模型失败回退时清空上一模型的半截输出，不把两段回答混在一起。
- **同一回合的只读工具并行执行。** 连续的 `read_file` / `list_dir` 用 `Promise.all` 真正重叠，读十个文件不再一个一个等；`write_file` / `run_command` 仍严格按模型给的顺序串行，结果顺序和循环守卫的观察顺序保持不变。确定性用例用 120ms 延迟证明两个读确实重叠、写会等前面的读、后面的读会等写。
- **临时网络故障自动重试一次。** 408 / 425 / 429 / 502 / 503 / 504 和连接重置类错误重试一次；500、401、连接被拒、DNS 失败、超时和用户取消不重试，避免把真正坏掉的网关拖得更久。流式请求只在还没有收到任何字节时重试，不会把已经显示了一半的回答重放一遍。
- **接力中一棒失败不再终止整条链。** 失败的一棒会把「错误原因 + 已落盘的文件改动」作为明确的失败包交给下一棒；下一棒先核对项目真实状态，再接手完成剩余工作。连续两棒失败才停止，最终交付如实标注「中途失败 N 棒（已恢复）」，不会把失败当作成功。只有全部失败才返回失败。
- **项目快照从每棒扫两次降为整轮 N+1 次。** 接力与「制作 + 验收」共用一条基线，每棒结束后把自己的快照交回；大项目上的启动和收尾明显更快。Acceptance 用两棒接力断言整轮只扫 3 次目录。
- **事件按群聊隔离。** 运行事件带 `roomId`；切到另一个群聊时，后台房间的流式片段、错误和进度不会画到当前窗口，切回来仍能看到完整结果。
- **回归。** Provider 113/113（新增 SSE、分片工具调用、流式降级、429 重试、并行读写顺序、批量内单点失败）、Acceptance 75/75（接力失败恢复、连续两棒失败停止、快照 3 次、事件带 roomId）、UI 259/259（新增真实 Electron 渲染进程里的流式占位、rAF 合并、reset 清空与后台房间隔离）、Runner 57/57、Memory 36/36、Login 37/37、API 盲测 72/72；确定性套件合计 649/649；自检 47 步全部 `ok`（首轮 45 项实测通过、`agent:run` / `agent:streamed` 因 OpenCode 免费额度耗尽如实 SKIP；最终打包件复跑时额度恢复，47/47 全部实测通过）。

### 2.6.9 修了什么（长任务工具循环 / 失败提示去重 / 原生菜单）

- **工具调用不再 16 轮就断。** 旧版每个回合最多 16 次模型请求，DeepSeek 这类会连续读文件、改文件再自检的模型经常在任务做到一半时被硬停，界面只剩一句「工具调用超过 16 轮」。现在上限提高到 40 轮 / 96 次工具调用，一次长任务可以正常收尾；20 轮连续读文件再总结的确定性回归用例（本地 mock 服务端）已跑通，不再中途截断。
- **真的死循环仍然会停，而且停得更早。** 单纯放大上限会让卡住的模型空转，所以新加了两道重复检测：连续 4 次收到完全相同的工具结果，或连续 8 次调用同一个工具且参数完全相同，立即停止并说明「看起来陷入了循环」。OpenAI、Anthropic、Gemini 三种协议都有同一套保护；测试里故意让模型无限重复同一调用，均在 4 次请求内停止。
- **一次失败只显示一次。** 截图里的「工具调用超过 16 轮」曾经同时出现在气泡底部、红色临时提示和一条独立错误气泡里，上面还留一个空气泡。现在错误正文只放在该助手消息的气泡内（重启后仍在），底部只显示「未完成」，不再发临时错误事件；没有输出的回合直接隐藏气泡，不再画一个空白框。
- **失败的交付不再伪装成「待核对」。** 运行失败时生成的交付卡片会标红「未完成」，不再和正常待确认的交付长得一样；文件改动仍然保留，方便判断哪些是失败前已经落盘的。
- **Windows / Linux 不再露出 Electron 原生菜单。** 之前菜单栏出现 `File Edit View Window`，是因为应用从未设置过菜单，Electron 用了默认菜单。现在 Windows/Linux 直接移除菜单栏；macOS 只保留「BiTeam / 编辑 / 窗口」三个最小菜单，复制、粘贴、隐藏、退出等快捷键仍然可用。自检会在启动时断言这个菜单结构。
- **DeepSeek 付费预设改回真实模型名。** 「DeepSeek 官方 API」之前误填了免费 Harness 的 `deepseek-flash` / `deepseek-v4-pro`，付费接口并不认识这两个名字。现在恢复为 `deepseek-chat` / `deepseek-reasoner`，并在说明里明确「这是付费 API，需要自己的 Key；不想用自己的 Key 请用上面的免费模型」。
- **回归。** Provider 98/98、Acceptance 68/68、UI 254/254、Runner 57/57、Memory 36/36、Login 37/37、API 盲测 72/72；自检 46/46（OpenCode 免费额度用尽时 `agent:run` / `agent:streamed` 如实 SKIP，不伪造通过）。

### 2.6.8 修了什么（DeepSeek 免费模型预设 / 连接稳定性）

- **DeepSeek 默认走免费模型，不再要你的 API Key。** 设置里新增「免费模型」一栏，点「启用」即可创建（或复用）一个 DeepSeek Harness 免费助手，并把它设为当前群聊的回答者；输入框下方的模型选择器直接显示 `deepseek-flash`，也可以切到 `deepseek-v4-pro`。这条路线调用本机 DeepSeek Harness 自带的 `dsh`，不需要填写、保存或请求任何 DeepSeek API Key，额度由 Harness 应用自己的登录账号提供。
- **付费 API 预设保留，但标清代价、不再误导。** 「DeepSeek 官方 API」明确写着需要自己的 Key；模型为 `deepseek-chat` / `deepseek-reasoner`（2.6.9 修正了这里误填的免费模型名）。打开这个预设时，弹窗里会出现「一键启用 DeepSeek 免费模型」，不用退出重找入口。
- **没装 Harness 时也不留死路。** 免费模型卡片会如实写「未检测到」并给出安装指引；安装弹窗把 DeepSeek Harness 列为「只随桌面应用提供」，说明装好、登录、重新检测后即可免 Key 使用，不会提供装不上的 npm 方案。
- **模型接入统一走 Electron 网络栈。** 所有 HTTP 模型请求从 Node `fetch` 改为 Electron `net.fetch`，跟随系统代理 / PAC 和系统证书信任；公司网络、代理软件、抓包证书导致的「所有 API 都连不上」不再需要单独配 `NODE_EXTRA_CA_CERTS`。真实本地 HTTP 服务、Bearer Key、模型发现与停止/取消流程均在 Electron 窗口内回归通过。
- **改地址不会把旧 Key 带到新主机。** 已保存 Key 的接入如果修改了接口地址或协议，保存会被拒绝并说明原因；必须输入新 Key，或勾选「删除已保存的 Key」再保存。主进程在发请求前也会再次核对 Key 与地址的绑定，绝不把旧 Key 发到新地址。
- **回归。** UI 247/247（含免费卡片、付费预设提示、一键创建、无需 provider、模型切换与持久化）、Provider 92/92、桥接 72/72、Runner 57/57、Acceptance 68/68、Memory 36/36、Login 37/37；自检 46/46。真实 DeepSeek 免费链路：`build/e2e.js --agent=deepseek --model=deepseek-flash` 全链 77/77；另用真实 `dsh` 连续跑 `deepseek-flash` 与 `deepseek-v4-pro` 两轮，均无需 API Key 返回内容。

### 2.6.7 修了什么（DeepSeek Harness 全链接入）

- **DeepSeek Harness 不再需要单独装命令行。** 检测应用自带的 `dsh`（`/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`），走 `--profile headless --json` 的 NDJSON 事件流，解析 `session` / `thinking` / `tool_call` / `tool_result` / `text` / `final` / `status` / `error`。会话用 `--session-id` 续接，第二轮能记得上一轮创建的文件。
- **模型切换是真的切。** headless 没有 `--model`；`--patch` 是全局参数，必须放在 `--profile` 之前。BiTeam 写一个临时 YAML 覆盖 `agent-default-model` 再启动 headless。`deepseek-flash` 与 `deepseek-v4-pro` 均真实调用通过（2/2，2.0s / 1.6s），对话框下方选定后消息 `meta.model` 与磁盘状态都记录选中的模型，不会静默回退。
- **修掉一个会伪造成功的只读会话缺陷。** dsh 会把会话创建时的权限模式写进会话记录：验收回合在 `DSH_PERMISSION_MODE=read-only` 下新建的会话，之后恢复用于制作任务仍然是只读。模型尝试写文件被沙箱拒绝，却可能回复「已完成」，而磁盘没有任何变化。现在两层防护：验收回合从不续接也从不保存会话 id；runner 在 `tool_result` 里识别 `read-only mode` / `requires approval, but no approval channel` 的拒绝，自动新建一个可写会话重试一次，并在消息里如实说明「旧会话只读，已新建会话重试」。用那个真实失败的会话 id 复现，修复后成功写入 `RECOVERED`，会话 id 已替换。
- **旧会话的两种真实错误也自动恢复。** 会话被删除（`session "…" does not exist`）或记录属于另一个项目目录（`was recorded in "<old cwd>", not "<new cwd>"`）时，退出码 1 会被识别为可恢复错误，自动去掉 `--session-id` 新建会话重跑，不再把整个回合判死。
- **`~/.dsh` 的历史会话可以导入了。** dsh 的会话是**多帧拼接的 zstd**（`session.jsonl.zstd` / `session.v4.jsonl.zstd`），JSON 行可能跨帧边界。读取器只解压首尾帧、按帧拼接后再按行解析，跳过注入上下文、思考与工具调用，只取真正的用户/助手文本；本机读到 208 个会话，只读、不落盘。
- **回归。** `build/e2e.js --agent=deepseek --model=deepseek-flash` 真实跑通 77/77：检测、单发、续接、接力、制作 + 独立验收、文件差集、持久化；模型矩阵 2/2；其余确定性套件与混合平台 e2e 结果见 `REVIEW.md` 第十八节。

### 2.6.6 修了什么（死按钮与互斥冲突）

- **所有可见按钮逐个回查，不再有点了没反应的。** 交接抽屉在没选中文件时按钮是灰的、选中后才可用；新建模型接入时不再显示无对象的「删除」；助手验收开关下方实时显示「当前：… / 保存后：…」，改完开关就能看到保存后会发生什么；右上角、弹窗、菜单里每个静态按钮和 `data-*` 控件都验到有真实处理函数。清掉了 4 条只暴露、从没用过的 IPC 桥接方法和 1 个没有接收方的事件。
- **互斥冲突全部关掉。** 对话运行中不能新建/切换/删除群聊、改项目目录、重置会话、改助手或接入；安装中不能发送、不能登录；登录中不能发送、不能安装。主进程和界面两层都拦，界面会直接说明「先停止/等结束」，不再出现两个流程同时改同一份状态。
- **安装可以取消。** 下载或 npm/pip 安装期间「取消」真的会中止子进程/传输（SIGTERM 后 3 秒升级 SIGKILL），按钮不再是个摆设；安装进行中关闭弹窗会被拒绝并说明原因。
- **状态保存加了白名单。** `state:save` 只接受主题和经过校验的设置，不再信任渲染进程传来的整份 rooms；即使页面状态过期或被伪造，也覆盖不掉会话、消息和登录态。测试专用注入接口只在 `--uitest` 下注册。
- **WorkBuddy 只读验收人真的能读了。** 2.6.5 只加了 `--permission-mode plan`，但 headless `-p` 模式下 plan 默认连 Read 也拒绝；旧 e2e 接受「任意已知结论」，把权限失败藏了过去。现在显式用 `--tools Read,Grep,Glob` 收窄工具列表，并把 `Read`、`Grep`、`Glob` 作为三个独立 argv 传给 `--allowedTools`（实测逗号单参数会被当成一个未知工具名，导致全部拒绝）。真机验收回合已读到 `hello.txt` 原文并返回 `pass`，写文件仍然被拒绝；WorkBuddy e2e 相应增加真实读取断言，80/80。
- **回归覆盖。** UI 测试扩到 208 项，新增守卫用例：运行/安装/登录期间逐项调用破坏性 IPC 和界面按钮，断言全部被拒绝且数据不变；验收 68/68、桥接 59/59 通道对齐。

### 2.6.5 修了什么（全模型协同）

- **WorkBuddy 空模型不再落到失效项。** 之前会挑到 `custom-local:z-ai/glm-5.3-free` 或 `auto`，前者真实返回 404，后者未登录返回 auth。现在按智能体的已知可用清单选择：`custom-local:deepseek-v4-pro` 优先，其次其他非弃用的 `custom-local:*`，最后才是 `auto`。Codex 的空模型默认也改为曾真实验证过的 `gpt-6-luna` / `gpt-5.6-luna`（本机当前所有 Codex 模型都受上游地区 403 限制，是否可用以你的账号/网络为准）。顺带把 OpenCode 断网回退名单里已失效的 `flint-40b-free` 换成当前真实可用的 `flint-v1.1-free`。
- **404 / `not available` 不再误判成「空回复」。** WorkBuddy 的 `404 Model … is not available` 现在归类为 `model` 错误，会触发换模型重试，并在消息里保留 CLI 原话；不会再显示成「进程正常退出但没有返回文字」。
- **回退是有界的，且绝不覆盖用户锁定。** 助手默认模型遇到 `model` / `stall` / `quota` 会换下一个候选；WorkBuddy 额外允许 `auth` / `empty`，最多试 3 个候选；其他 CLI 仍只重试一次。对话框里为这个群聊显式选定的模型仍然一次都不回退，失败就如实失败。`meta.modelFallback` 记录 from / to / 首次错误 / 尝试次数。
- **WorkBuddy 真正接入 stream-json 会话。** 调用改为 `--output-format stream-json --verbose`，解析 `session_id`、助手文本、工具调用和 token 用量；第二轮用 `--resume` 续接同一会话。接力、追问、跨平台协作不再失忆。旧版纯文本输出仍会被当作回复保留，不会因为不是 JSON 被丢掉。
- **WorkBuddy 验收人只读。** 制作角色用 `--dangerously-skip-permissions`，验收角色改用 `--permission-mode plan`；实测验收人拒绝写文件，项目里不会多出文件。
- **ZCode 单对象 JSON 不再被 stall 误杀。** ZCode 只在结束时输出一个 JSON 对象，运行中本来就没有 stdout；单对象适配器跳过「无输出」计时，只保留总体超时。模型列表缓存改为 5 分钟过期、空列表不缓存，登录或换账号后不必重启应用。
- **新增混合平台真实 e2e。** `build/e2e-mixed.js` 在同一房间里同时使用 ZCode 和 WorkBuddy，真跑单发、追问续接、WorkBuddy 制作 + ZCode 只读验收、ZCode → WorkBuddy 接力、死模型自动回退、房间锁定死模型不静默回退、重启持久化，47/47 通过。
