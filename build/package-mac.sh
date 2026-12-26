#!/bin/sh
# Build BiTeam.app (+ DMG + ZIP) for a macOS architecture.
#
#   sh build/package-mac.sh arm64
#   sh build/package-mac.sh x64
#
# Uses an Electron runtime from the local @electron/get cache, so this works
# offline. The bundle is ad-hoc signed (codesign -s -): enough to run on the
# machine that built it and on other machines after the user clears Gatekeeper,
# but NOT notarized — that needs an Apple Developer ID.
set -eu

ARCH="${1:-arm64}"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
VERSION=$(node -p "require('$ROOT/package.json').version")
NAME="BiTeam"
OUT="$ROOT/dist"
VENDOR="$ROOT/vendor/electron-darwin-$ARCH"
APP="$OUT/mac-$ARCH/$NAME.app"

echo "==> building $NAME $VERSION for darwin-$ARCH"

# ---------------------------------------------------------------- runtime
EV=$(node -p "require('$ROOT/package.json').electronVersion || ''")
if [ ! -f "$VENDOR/.ready" ]; then
  echo "==> locating cached Electron for darwin-$ARCH (pin: ${EV:-any})"
  CACHE="$HOME/Library/Caches/electron"
  if [ -n "$EV" ]; then
    ZIP=$(find "$CACHE" -type f -name "electron-v$EV-darwin-$ARCH.zip" 2>/dev/null | head -1)
  fi
  if [ -z "${ZIP:-}" ]; then
    ZIP=$(find "$CACHE" -type f -name "electron-v*-darwin-$ARCH.zip" 2>/dev/null | sort -V | tail -1)
    [ -n "$ZIP" ] && echo "    warn: pinned Electron $EV not cached, falling back"
  fi
  if [ -z "$ZIP" ]; then
    echo "error: no cached electron-v*-darwin-$ARCH.zip in $CACHE" >&2
    echo "       run: npm i -D electron@$EV" >&2
    exit 1
  fi
  echo "    using $(basename "$ZIP")"
  rm -rf "$VENDOR"; mkdir -p "$VENDOR"
  unzip -q -o "$ZIP" -d "$VENDOR"
  echo "$(basename "$ZIP")" > "$VENDOR/.ready"
fi

# ------------------------------------------------------------------ bundle
rm -rf "$OUT/mac-$ARCH"
mkdir -p "$OUT/mac-$ARCH"
cp -R "$VENDOR/Electron.app" "$APP"

RES="$APP/Contents/Resources"
MACOS="$APP/Contents/MacOS"

# main executable: Electron -> BiTeam
mv "$MACOS/Electron" "$MACOS/$NAME"

# app payload
mkdir -p "$RES/app"
cp "$ROOT/package.json" "$RES/app/package.json"
cp -R "$ROOT/electron" "$RES/app/electron"
cp -R "$ROOT/renderer" "$RES/app/renderer"
mkdir -p "$RES/app/build"
cp "$ROOT/build/icon.png" "$RES/app/build/icon.png" 2>/dev/null || true
cp "$ROOT/LICENSE" "$RES/app/LICENSE" 2>/dev/null || true
find "$RES/app" -name '__pycache__' -type d -prune -exec rm -rf {} + 2>/dev/null || true
find "$RES/app" -name '.DS_Store' -delete 2>/dev/null || true

# icon
if [ -f "$ROOT/build/icon.icns" ]; then
  cp "$ROOT/build/icon.icns" "$RES/icon.icns"
fi

# ------------------------------------------------------- bundled agent runtime
# The app ships its own OpenCode binary so a fresh machine needs no npm, no
# sudo and no download. Must be copied BEFORE signing: the seal covers Resources.
RT="$RES/runtime/opencode"
mkdir -p "$RT"
VENDOR_OC="$ROOT/vendor/opencode/darwin-$ARCH/opencode"
if [ -f "$VENDOR_OC" ]; then
  cp "$VENDOR_OC" "$RT/opencode"
  chmod 755 "$RT/opencode"
  echo "    bundled opencode: $(du -h "$RT/opencode" | cut -f1)"
else
  echo "    warn: vendor/opencode/darwin-$ARCH/opencode is missing." >&2
  echo "          run: node build/vendor-opencode.js --all" >&2
fi

# Info.plist
PLIST="$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleExecutable $NAME" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleName $NAME" "$PLIST" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Add :CFBundleName string $NAME" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $NAME" "$PLIST" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $NAME" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier dev.biteam.app" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $VERSION" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleIconFile icon" "$PLIST" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string icon" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :LSApplicationCategoryType public.app-category.developer-tools" "$PLIST" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Add :LSApplicationCategoryType string public.app-category.developer-tools" "$PLIST"
/usr/libexec/PlistBuddy -c "Delete :LSEnvironment" "$PLIST" 2>/dev/null || true

# strip quarantine-ish metadata and sign ad-hoc
xattr -cr "$APP" 2>/dev/null || true
echo "==> ad-hoc signing"
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || \
  echo "    warn: codesign failed (app may need a manual right-click → Open)"

# ------------------------------------------------------------------- zip
ZIP_OUT="$OUT/$NAME-$VERSION-mac-$ARCH.zip"
rm -f "$ZIP_OUT"
( cd "$OUT/mac-$ARCH" && zip -qry "$ZIP_OUT" "$NAME.app" )
echo "    $ZIP_OUT ($(du -h "$ZIP_OUT" | cut -f1))"

# ------------------------------------------------------------------- dmg
DMG_OUT="$OUT/$NAME-$VERSION-mac-$ARCH.dmg"
STAGE="$OUT/dmg-stage-$ARCH"
rm -rf "$STAGE"; mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
rm -f "$DMG_OUT"
hdiutil create -quiet -volname "$NAME" -srcfolder "$STAGE" -ov -format UDZO "$DMG_OUT" >/dev/null
rm -rf "$STAGE"
echo "    $DMG_OUT ($(du -h "$DMG_OUT" | cut -f1))"

echo "==> done: $APP"
