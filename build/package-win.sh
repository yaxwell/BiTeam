#!/bin/sh
# Build a portable Windows x64 folder + ZIP.
#
#   sh build/package-win.sh [x64|arm64]
#
# Produces dist/BiTeam-<version>-win-<arch>.zip — a portable app: unzip and
# run BiTeam.exe. No installer, no admin rights, nothing written outside the
# user profile.
#
# HONESTY NOTE: this build is produced on macOS from the official Electron
# runtime and cannot be executed here. The packaging steps are the same ones
# used for the verified macOS bundle, but the Windows binary is UNTESTED on a
# real Windows host.
set -eu

ARCH="${1:-x64}"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
VERSION=$(node -p "require('$ROOT/package.json').version")
NAME="BiTeam"
OUT="$ROOT/dist"
VENDOR="$ROOT/vendor/electron-win32-$ARCH"
STAGE="$OUT/win-$ARCH/$NAME"

echo "==> building $NAME $VERSION for win32-$ARCH (untested target)"

EV=$(node -p "require('$ROOT/package.json').electronVersion || ''")
if [ ! -f "$VENDOR/.ready" ]; then
  CACHE="$HOME/Library/Caches/electron"
  if [ -n "$EV" ]; then
    ZIP=$(find "$CACHE" -type f -name "electron-v$EV-win32-$ARCH.zip" 2>/dev/null | head -1)
  fi
  if [ -z "${ZIP:-}" ]; then
    ZIP=$(find "$CACHE" -type f -name "electron-v*-win32-$ARCH.zip" 2>/dev/null | sort -V | tail -1)
    [ -n "$ZIP" ] && echo "    warn: pinned Electron $EV not cached, falling back"
  fi
  if [ -z "$ZIP" ]; then
    echo "error: no cached electron-v*-win32-$ARCH.zip in $CACHE" >&2
    exit 1
  fi
  echo "    using $(basename "$ZIP")"
  rm -rf "$VENDOR"; mkdir -p "$VENDOR"
  unzip -q -o "$ZIP" -d "$VENDOR"
  echo "$(basename "$ZIP")" > "$VENDOR/.ready"
fi

rm -rf "$OUT/win-$ARCH"
mkdir -p "$STAGE"
cp -R "$VENDOR"/. "$STAGE"/

# Electron's bundled demo app must go, ours replaces it.
rm -f "$STAGE/resources/default_app.asar"
rm -f "$STAGE/resources/app.asar"

mv "$STAGE/electron.exe" "$STAGE/$NAME.exe"

APP="$STAGE/resources/app"
mkdir -p "$APP"
cp "$ROOT/package.json" "$APP/package.json"
cp -R "$ROOT/electron" "$APP/electron"
cp -R "$ROOT/renderer" "$APP/renderer"
mkdir -p "$APP/build"
cp "$ROOT/build/icon.png" "$APP/build/icon.png" 2>/dev/null || true
cp "$ROOT/LICENSE" "$APP/LICENSE" 2>/dev/null || true
find "$APP" -name '__pycache__' -type d -prune -exec rm -rf {} + 2>/dev/null || true

# ------------------------------------------------------- bundled agent runtime
RT="$STAGE/resources/runtime/opencode"
mkdir -p "$RT"
VENDOR_OC="$ROOT/vendor/opencode/win32-$ARCH/opencode.exe"
if [ -f "$VENDOR_OC" ]; then
  cp "$VENDOR_OC" "$RT/opencode.exe"
  chmod 755 "$RT/opencode.exe"
  echo "    bundled opencode.exe: $(du -h "$RT/opencode.exe" | cut -f1)"
else
  echo "    warn: vendor/opencode/win32-$ARCH/opencode.exe is missing." >&2
  echo "          run: node build/vendor-opencode.js --all" >&2
fi

ZIP_OUT="$OUT/$NAME-$VERSION-win-$ARCH.zip"

# Double-click launcher. The exe works on its own, but a .bat that pauses on a
# missing exe gives a readable message instead of a silent flash of a console.
cat > "$STAGE/run.bat" <<'BAT'
@echo off
chcp 65001 >nul 2>nul
rem BiTeam 启动脚本（Windows 64 位）
rem
rem 双击本文件即可启动。首次运行 Windows 可能弹出 SmartScreen 蓝框，
rem 因为 BiTeam.exe 没有购买代码签名证书：
rem   点「更多信息」→「仍要运行」。只需要做这一次。
rem
rem 本应用免安装：整个文件夹就是程序，放哪里都能跑，
rem 不写注册表、不写系统目录。删掉文件夹就等于卸载。

cd /d "%~dp0"

if not exist "BiTeam.exe" (
  echo.
  echo 找不到 BiTeam.exe。
  echo 请确认本脚本和 BiTeam.exe 在同一个文件夹里。
  echo.
  pause
  exit /b 1
)

echo 正在启动 BiTeam...
start "" "BiTeam.exe"
exit /b 0
BAT

rm -f "$ZIP_OUT"
( cd "$OUT/win-$ARCH" && zip -qry "$ZIP_OUT" "$NAME" )
echo "    $ZIP_OUT ($(du -h "$ZIP_OUT" | cut -f1))"
echo "==> done (unverified on Windows)"
