# BiTeam 一键部署到 GitHub（Windows PowerShell）
#
# 用法（在解压目录里打开 PowerShell）：
#   powershell -ExecutionPolicy Bypass -File .\scripts\deploy-github.ps1
#   powershell -ExecutionPolicy Bypass -File .\scripts\deploy-github.ps1 -Release
#   powershell -ExecutionPolicy Bypass -File .\scripts\deploy-github.ps1 -Remote https://github.com/<你>/BiTeam.git
#   powershell -ExecutionPolicy Bypass -File .\scripts\deploy-github.ps1 -Repo BiTeam -Private
#
# 只做 git 操作：初始化（如需要）、提交、推送，可选推 tag。
# 不会上传任何 API Key（.gitignore 已排除本地运行时）。
param(
  [string]$Remote = "",
  [string]$Repo = "BiTeam",
  [switch]$Private,
  [switch]$Release,
  [string]$Tag = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

if (-not (Test-Path (Join-Path $Root "electron")) -or -not (Test-Path (Join-Path $Root "package.json"))) {
  Write-Host "当前位置不像 BiTeam 仓库根目录：$Root" -ForegroundColor Red
  exit 1
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host "找不到 git。请先安装 Git：https://git-scm.com/downloads" -ForegroundColor Red
  exit 1
}

$Version = (Get-Content (Join-Path $Root "package.json") -Raw | ConvertFrom-Json).version
if (-not $Tag) { $Tag = "v$Version" }

if (-not (Test-Path (Join-Path $Root ".git"))) {
  Write-Host "==> 初始化 git 仓库（main 分支）"
  git init -q
  git symbolic-ref HEAD refs/heads/main
}

$email = (git config user.email 2>$null)
$name = (git config user.name 2>$null)
if (-not $email -or -not $name) {
  Write-Host "提示：本机未配置 git 身份，已仅为这个仓库设置 BiTeam Deploy <deploy@biteam.local>；"
  Write-Host "      之后可以用 git config user.name / user.email 改成你自己的。"
  git config user.name "BiTeam Deploy"
  git config user.email "deploy@biteam.local"
}

Write-Host "==> 暂存并提交"
git add -A
git diff --cached --quiet
if ($LASTEXITCODE -eq 0) {
  Write-Host "    没有新的改动需要提交"
} else {
  git commit -q -m "BiTeam $Version"
  Write-Host "    已提交：$(git log -1 --oneline)"
}

$branch = (git symbolic-ref --short HEAD 2>$null)
if (-not $branch) { $branch = "main" }
$pushed = $false
$hasOrigin = $false
git remote get-url origin 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) { $hasOrigin = $true }

if ($Remote) {
  if ($hasOrigin) { git remote set-url origin $Remote } else { git remote add origin $Remote }
  Write-Host "==> 推送到 $Remote（分支 $branch）"
  git push -u origin $branch
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} elseif ($hasOrigin) {
  $originUrl = (git remote get-url origin)
  Write-Host "==> 推送到已有 origin：$originUrl"
  git push -u origin $branch
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  $gh = Get-Command gh -ErrorAction SilentlyContinue
  if ($gh) {
    gh auth status *> $null
    if ($LASTEXITCODE -eq 0) {
      $vis = if ($Private) { "--private" } else { "--public" }
      Write-Host "==> 用 gh 新建仓库 $Repo 并推送（$vis）"
      gh repo create $Repo $vis --source=. --remote=origin --push
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
      $pushed = $true
    } else {
      $gh = $null
    }
  }
  if (-not $pushed) {
    Write-Host ""
    Write-Host "还不能自动推送：这台机器上没有已登录的 gh，也没有指定 -Remote。"
    Write-Host "请任选一种方式（都不需要 API Key）："
    Write-Host ""
    Write-Host "  方式 A（网页 + 本脚本）："
    Write-Host "    1. 打开 https://github.com/new 新建一个空仓库（不要勾选 README/.gitignore/License）"
    Write-Host "    2. 运行： powershell -ExecutionPolicy Bypass -File .\scripts\deploy-github.ps1 -Remote https://github.com/<你的用户名>/<仓库名>.git"
    Write-Host ""
    Write-Host "  方式 B（安装 GitHub CLI）："
    Write-Host "    安装 https://cli.github.com/ ，执行 gh auth login，然后重新运行本脚本。"
    Write-Host ""
    Write-Host "  方式 C（GitHub Desktop）："
    Write-Host "    Add existing repository -> 选择 $Root -> Publish repository。"
    Write-Host ""
    Write-Host "  方式 D（网页上传）："
    Write-Host "    把本目录内容（含隐藏的 .github 文件夹）上传到新建仓库。"
    exit 1
  }
}

if ($Release) {
  Write-Host "==> 创建并推送标签 $Tag（触发 Release 工作流构建三平台成品）"
  git rev-parse -q --verify "refs/tags/$Tag" *> $null
  if ($LASTEXITCODE -ne 0) {
    git tag -a $Tag -m "BiTeam $Version"
  } else {
    Write-Host "    标签 $Tag 已存在，直接推送"
  }
  git push origin $Tag
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  Write-Host "    已推送 $Tag。稍后在 GitHub 的 Actions 页看 Release 工作流结果。"
}

$originUrl = (git remote get-url origin 2>$null)
Write-Host ""
Write-Host "==> 完成。"
if ($originUrl) { Write-Host "    远程：$originUrl" }
Write-Host "    推送后 GitHub Actions 会自动运行 CI；发布版本请加 -Release 或推送 v* 标签。"
