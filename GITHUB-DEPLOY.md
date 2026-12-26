# BiTeam 2.11.0 · 一键部署到 GitHub

这个目录是**可以直接推送到 GitHub 的完整仓库**：源码、文档、测试、CI 工作流、三平台打包脚本都在里面。不需要任何 API Key，也不需要预先提交任何密钥。

## 一、最省事的方式

解压 `BiTeam-2.11.0-github.zip`，进入目录后：

```bash
cd BiTeam-2.11.0

# 已经安装并登录 GitHub CLI（gh auth login）：
sh scripts/deploy-github.sh                  # 自动创建公开仓库并推送 main
sh scripts/deploy-github.sh --release        # 推送并打 v2.11.0 标签，自动构建三平台成品并发布 Release

# 不想装 gh：先在 https://github.com/new 建一个空仓库，再：
sh scripts/deploy-github.sh --remote https://github.com/<你的用户名>/<仓库名>.git
sh scripts/deploy-github.sh --remote https://github.com/<你的用户名>/<仓库名>.git --release
```

Windows PowerShell：

```powershell
cd BiTeam-2.11.0
powershell -ExecutionPolicy Bypass -File .\scripts\deploy-github.ps1
powershell -ExecutionPolicy Bypass -File .\scripts\deploy-github.ps1 -Release
powershell -ExecutionPolicy Bypass -File .\scripts\deploy-github.ps1 -Remote https://github.com/<你的用户名>/<仓库名>.git
```

不想用脚本也可以：

- **GitHub Desktop**：`Add existing repository` → 选择 `BiTeam-2.11.0` 目录 → `Publish repository`。
- **网页上传**：打开新建的空仓库 → `uploading an existing file` → 把目录内容（含隐藏的 `.github` 文件夹）拖进去 → Commit。

脚本只做 `git init` / `git add` / `git commit` / `git push`（可选 `git tag`），不会读取或上传任何本机密钥文件。

## 二、推送之后发生什么

### 1. CI 工作流（`.github/workflows/ci.yml`）

每次推送 `main` 或提 Pull Request 自动运行：

| Job | 运行环境 | 内容 |
| --- | --- | --- |
| `deterministic` | `ubuntu-latest` + Node 24 | 语法检查 + 10 套纯 Node 确定性套件：Acceptance 94、Vendor 17、Memory 36、Provider 113、Runner 78、Login 37、Domestic 58、Hindsight 50、Worktree 22、Collab 82（合计 587 项，全部离线） |
| `electron-macos` | `macos-latest` + Node 24 | 下载 `package.json` 固定版本的 Electron 45.2.3 与 npm 上的 OpenCode 1.19.6，跑完整 `npm test`（13 套、1138 项，含 Vendor 17、Team Blind 125、UI 354、API 盲测 72） |

Electron 与 OpenCode 运行时**不提交进仓库**（`.gitignore` 已排除 `vendor/` 和 `dist/`），由工作流在公开来源下载：Electron 来自 GitHub Releases，OpenCode 来自公开 npm registry（`opencode-darwin-arm64` 等）。全部测试用的都是本地 mock 模型 / 本地 mock Hindsight / 本地回环端口，不需要真实账号或 API Key。

### 2. Release 工作流（`.github/workflows/release.yml`）

推送 `v*` 标签（如 `v2.11.0`）或手动 `workflow_dispatch` 时运行：

| Job | 运行环境 | 产物 |
| --- | --- | --- |
| `gate` | `ubuntu-latest` | 10 套纯 Node 确定性套件作为发布门禁 |
| `build-macos` | `macos-latest` | `BiTeam-2.11.0-mac-arm64.zip/.dmg`、`BiTeam-2.11.0-mac-x64.zip/.dmg`（与本地相同的 `build/package-mac.sh`） |
| `build-windows` | `ubuntu-latest` | `BiTeam-2.11.0-win-x64.zip`（与本地相同的 `build/package-win.sh`，交叉打包） |
| `publish` | `ubuntu-latest` | 汇总三平台包，运行 `build/package-github.sh` 与 `build/package-all.sh`，生成 `BiTeam-2.11.0-all-platforms.zip`、`BiTeam-2.11.0-src.zip`、`BiTeam-2.11.0-github.zip`、`SHA256SUMS.txt`，并用 `gh release create/upload` 发布到 GitHub Releases |

发布只需要仓库自带的 `GITHUB_TOKEN`（工作流已声明 `permissions: contents: write`），不需要配置任何 Secret。macOS 包与本地一样是 ad-hoc 签名，不是 Apple Developer ID 公证。

## 三、工作流重新生成的文件（与本地交付包一致）

- `build/package-mac.sh <arm64|x64>`：用 `vendor/electron-darwin-<arch>` 与 `vendor/opencode/darwin-<arch>` 生成 `.app`、`.zip`、`.dmg`。
- `build/package-win.sh x64`：用 `vendor/electron-win32-x64` 与 `vendor/opencode/win32-x64` 生成 Windows 便携目录与 `.zip`。
- `build/package-github.sh`：生成源码包 `BiTeam-<version>-src.zip` 与仓库部署包 `BiTeam-<version>-github.zip`。
- `build/package-all.sh`：把三平台成品、文档、`install.command` 与 `SHA256SUMS-downloads.txt` 合并为 `BiTeam-<version>-all-platforms.zip`（需要先有 mac/win/src/github 包）。

本地手动执行等价命令：

```bash
npm test
sh build/package-mac.sh arm64
sh build/package-mac.sh x64
sh build/package-win.sh x64
sh build/package-github.sh
sh build/package-all.sh
```

## 四、如实说明的边界

- **这两个工作流已在 GitHub 上实跑验证**：本仓库（`yaxwell/BiTeam`）的 [CI run 51914748282](https://github.com/yaxwell/BiTeam/actions/runs/51914748282) 全绿（13 套、1138/1138），[Release run 51914826797](https://github.com/yaxwell/BiTeam/actions/runs/51914826797) 的 Deterministic gate、Build macOS arm64 + x64、Build Windows x64 (portable)、Publish GitHub Release 四个 Job 均成功，产出并发布了 `v2.11.0` 的 9 个资产。在别的仓库第一次推送后仍请在 Actions 页确认结果；本地也验证过 YAML 可被解析、其中的每条命令都在本机 macOS 上单独跑通过（`node --check`、`sh -n`、全部测试、打包脚本、部署脚本对本地裸仓库的推送）。
- CI 只在 Linux 跑纯 Node 套件、在 macOS 跑完整套件；**Windows 未在真实 Windows 主机上运行测试**，Windows 成品与本地一样是在 Linux/macOS 上交叉打包，只能核对结构、内置运行时与逐字节 payload。
- Hindsight 仍是本地 mock HTTP 契约与 mock 端到端盲测，没有连接真实 Hindsight 服务；所有外部模型也是 mock。
- 仓库内不包含任何 API Key、令牌、`.credentials.yaml`、`models.json` 或 `auth.json` 内容。
