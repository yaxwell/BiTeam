#!/bin/sh
# BiTeam 一键部署到 GitHub（macOS / Linux）
#
# 用法：
#   sh scripts/deploy-github.sh                      # 已装 gh 且已登录：自动建仓库并推送
#   sh scripts/deploy-github.sh --release            # 同时打 tag，触发 Release 工作流
#   sh scripts/deploy-github.sh --remote <仓库地址>   # 推送到你已建好的空仓库
#   sh scripts/deploy-github.sh --repo BiTeam --private
#
# 只做 git 操作：初始化（如需要）、提交、推送，可选推 tag。
# 不会上传任何 API Key（仓库里没有任何密钥文件，.gitignore 已排除本地运行时）。
set -eu

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$HERE/.." && pwd)
cd "$ROOT"

VERSION=$(node -p "require('./package.json').version" 2>/dev/null || \
  sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' package.json | head -1)
TAG="v$VERSION"
REMOTE=""
REPO=""
PRIVATE=0
DO_RELEASE=0

usage() {
  cat <<'EOF'
BiTeam 一键部署到 GitHub

  sh scripts/deploy-github.sh [选项]

选项：
  --remote <url>    推送到这个远程仓库（例如 https://github.com/<你>/BiTeam.git 或 git@github.com:<你>/BiTeam.git）
  --repo <name>     配合已登录的 gh 使用：新建仓库的名字（默认 BiTeam）
  --private         用 gh 新建私有仓库（默认公开）
  --public          用 gh 新建公开仓库
  --release         推送后创建并推送标签 v<version>，触发 Release 工作流自动构建三平台成品
  --tag <tag>       自定义发布标签（默认 v<version>）
  -h, --help        显示本帮助

没有 gh 也没有 --remote 时，脚本会打印三种部署方式，不会修改任何东西。
EOF
}

no_remote_help() {
  echo ""
  echo "还不能自动推送：这台机器上没有已登录的 gh，也没有指定 --remote。"
  echo "请任选一种方式（都不需要 API Key）："
  echo ""
  echo "  方式 A（网页 + 本脚本）："
  echo "    1. 打开 https://github.com/new 新建一个空仓库（不要勾选 README/.gitignore/License）"
  echo "    2. 运行： sh scripts/deploy-github.sh --remote https://github.com/<你的用户名>/<仓库名>.git"
  echo ""
  echo "  方式 B（安装 GitHub CLI）："
  echo "    安装 https://cli.github.com/ ，执行 gh auth login，然后重新运行本脚本。"
  echo ""
  echo "  方式 C（GitHub Desktop）："
  echo "    Add existing repository → 选择 $ROOT → Publish repository。"
  echo ""
  echo "  方式 D（网页上传）："
  echo "    把本目录内容（含隐藏的 .github 文件夹）上传到新建仓库。"
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --remote)
      [ $# -ge 2 ] || { echo "--remote 需要一个仓库地址" >&2; exit 2; }
      REMOTE=$2; shift 2 ;;
    --remote=*) REMOTE=${1#*=}; shift ;;
    --repo)
      [ $# -ge 2 ] || { echo "--repo 需要一个仓库名" >&2; exit 2; }
      REPO=$2; shift 2 ;;
    --repo=*) REPO=${1#*=}; shift ;;
    --private) PRIVATE=1; shift ;;
    --public) PRIVATE=0; shift ;;
    --release) DO_RELEASE=1; shift ;;
    --tag)
      [ $# -ge 2 ] || { echo "--tag 需要一个标签名" >&2; exit 2; }
      TAG=$2; shift 2 ;;
    --tag=*) TAG=${1#*=}; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$1" >&2; usage >&2; exit 2 ;;
  esac
done

if ! command -v git >/dev/null 2>&1; then
  echo "找不到 git。请先安装 Git：https://git-scm.com/downloads" >&2
  exit 1
fi

if [ ! -d "$ROOT/electron" ] || [ ! -f "$ROOT/package.json" ]; then
  echo "当前位置不像 BiTeam 仓库根目录：$ROOT" >&2
  exit 1
fi

GH_OK=0
if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  GH_OK=1
fi

# 什么都没有就提前退出，连本地 .git 也不创建。
if [ -z "$REMOTE" ] && [ ! -d .git ] && [ "$GH_OK" != "1" ]; then
  no_remote_help
fi

if [ ! -d .git ]; then
  echo "==> 初始化 git 仓库（main 分支）"
  git init -q
  git symbolic-ref HEAD refs/heads/main
fi

if [ -z "$(git config user.email || true)" ] || [ -z "$(git config user.name || true)" ]; then
  echo "提示：本机未配置 git 身份，已仅为这个仓库设置 BiTeam Deploy <deploy@biteam.local>；"
  echo "      之后可以用 git config user.name / user.email 改成你自己的。"
  git config user.name "BiTeam Deploy"
  git config user.email "deploy@biteam.local"
fi

echo "==> 暂存并提交"
git add -A
if git diff --cached --quiet; then
  echo "    没有新的改动需要提交"
else
  git commit -q -m "BiTeam $VERSION"
  echo "    已提交：$(git log -1 --oneline)"
fi

BRANCH=$(git symbolic-ref --short HEAD 2>/dev/null || echo main)
PUSHED=0

if [ -n "$REMOTE" ]; then
  if git remote get-url origin >/dev/null 2>&1; then
    git remote set-url origin "$REMOTE"
  else
    git remote add origin "$REMOTE"
  fi
  echo "==> 推送到 ${REMOTE}（分支 ${BRANCH}）"
  git push -u origin "$BRANCH"
elif git remote get-url origin >/dev/null 2>&1; then
  echo "==> 推送到已有 origin：$(git remote get-url origin)"
  git push -u origin "$BRANCH"
elif [ "$GH_OK" = "1" ]; then
  NAME=${REPO:-BiTeam}
  if [ "$PRIVATE" = "1" ]; then VIS="--private"; else VIS="--public"; fi
  echo "==> 用 gh 新建仓库 ${NAME} 并推送（${VIS}）"
  gh repo create "$NAME" "$VIS" --source=. --remote=origin --push
  PUSHED=1
else
  no_remote_help
fi

if [ "$DO_RELEASE" = "1" ]; then
  echo "==> 创建并推送标签 ${TAG}（触发 Release 工作流构建三平台成品）"
  if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
    echo "    标签 ${TAG} 已存在，直接推送"
  else
    git tag -a "$TAG" -m "BiTeam $VERSION"
  fi
  git push origin "$TAG"
  echo "    已推送 ${TAG}。稍后在 GitHub 的 Actions 页看 “Release” 工作流结果。"
fi

ORIGIN=$(git remote get-url origin 2>/dev/null || true)
echo ""
echo "==> 完成。"
if [ -n "$ORIGIN" ]; then
  echo "    远程：$ORIGIN"
fi
if [ "$PUSHED" = "1" ]; then
  echo "    gh 创建的仓库分支已推送（${BRANCH}）。"
fi
echo "    推送后 GitHub Actions 会自动运行 CI；发布版本请加 --release 或推送 v* 标签。"
