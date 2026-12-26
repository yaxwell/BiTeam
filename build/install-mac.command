#!/bin/sh
# BiTeam 一键安装（macOS）
#
# 双击本文件即可。做三件事：
#   1. 去掉 Gatekeeper 隔离标记 —— 这个应用是本地签名的，没有 Apple 开发者证书，
#      不去掉的话系统会拦下它，提示「无法验证开发者」。
#   2. 复制到「应用程序」文件夹（不可写时改用 ~/Applications）。
#   3. 启动。
#
# 如果双击没反应，见上一级目录的 INSTALL.md；通常是因为文件被下载工具加了隔离标记，
# 右键点它 → 打开，确认一次即可。
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
APP="$HERE/BiTeam.app"
NAME="BiTeam"

echo "BiTeam 安装程序"
echo "----------------------------------------"

if [ ! -d "$APP" ]; then
  echo "找不到 BiTeam.app。"
  echo "请确认本脚本和 BiTeam.app 在同一个文件夹里，然后重新双击。"
  echo
  printf "按回车键关闭…"; read _ 2>/dev/null || true
  exit 1
fi

echo "1/3  去掉隔离标记"
xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true
xattr -cr "$APP" 2>/dev/null || true
echo "     完成"

DEST="/Applications"
if [ -w "$DEST" ]; then
  echo "2/3  复制到 $DEST"
else
  DEST="$HOME/Applications"
  mkdir -p "$DEST" 2>/dev/null || true
  echo "2/3  $DEST 不可写，改装到 $DEST"
fi

rm -rf "$DEST/$NAME.app" 2>/dev/null || true
if cp -R "$APP" "$DEST/$NAME.app" 2>/dev/null; then
  xattr -dr com.apple.quarantine "$DEST/$NAME.app" 2>/dev/null || true
  echo "     完成：$DEST/$NAME.app"
else
  echo "     复制失败。你可以手动把 BiTeam.app 拖进「应用程序」。"
  echo
  printf "按回车键关闭…"; read _ 2>/dev/null || true
  exit 1
fi

echo "3/3  启动"
if ! open "$DEST/$NAME.app" 2>/dev/null; then
  echo "     自动启动失败，请在「应用程序」里双击 BiTeam。"
fi

echo "----------------------------------------"
echo "装好了。"
echo
echo "第一次打开如果还提示「无法验证开发者」："
echo "在「应用程序」里右键点 BiTeam → 打开 → 再点一次「打开」。"
echo "只需要做这一次。"
echo
printf "按回车键关闭这个窗口…"; read _ 2>/dev/null || true
