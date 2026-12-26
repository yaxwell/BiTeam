#!/bin/sh
# Assemble the all-platforms ZIP from the per-platform artifacts + docs + source archives.
#
#   sh build/package-all.sh
#
# Requires (built beforehand):
#   dist/mac-arm64/BiTeam.app, dist/mac-x64/BiTeam.app, dist/win-x64/BiTeam/
#   dist/BiTeam-<version>-{mac-arm64.zip,mac-arm64.dmg,mac-x64.zip,mac-x64.dmg,win-x64.zip,src.zip,github.zip}
#
# Outputs:
#   dist/BiTeam-<version>-all-platforms.zip  (with SHA256SUMS-downloads.txt inside)
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
VERSION=$(node -p "require('$ROOT/package.json').version")
NAME="BiTeam"
DIST="$ROOT/dist"
STAGE_ROOT="$DIST/merged"
STAGE="$STAGE_ROOT/$NAME-$VERSION"
OUT="$DIST/$NAME-$VERSION-all-platforms.zip"

need_file() {
  if [ ! -f "$1" ]; then
    echo "error: missing $1 (run the per-platform / source packaging scripts first)" >&2
    exit 1
  fi
}

need_dir() {
  if [ ! -d "$1" ]; then
    echo "error: missing directory $1 (run the per-platform packaging scripts first)" >&2
    exit 1
  fi
}

for f in \
  "$DIST/$NAME-$VERSION-mac-arm64.zip" "$DIST/$NAME-$VERSION-mac-arm64.dmg" \
  "$DIST/$NAME-$VERSION-mac-x64.zip" "$DIST/$NAME-$VERSION-mac-x64.dmg" \
  "$DIST/$NAME-$VERSION-win-x64.zip" \
  "$DIST/$NAME-$VERSION-src.zip" "$DIST/$NAME-$VERSION-github.zip"; do
  need_file "$f"
done
need_dir "$DIST/mac-arm64/$NAME.app"
need_dir "$DIST/mac-x64/$NAME.app"
need_dir "$DIST/win-x64/$NAME"

rm -rf "$STAGE"
mkdir -p "$STAGE/macOS-AppleSilicon" "$STAGE/macOS-Intel" "$STAGE/Windows-x64"

cp -R "$DIST/mac-arm64/$NAME.app" "$STAGE/macOS-AppleSilicon/$NAME.app"
cp "$ROOT/build/install-mac.command" "$STAGE/macOS-AppleSilicon/install.command"
chmod 755 "$STAGE/macOS-AppleSilicon/install.command"

cp -R "$DIST/mac-x64/$NAME.app" "$STAGE/macOS-Intel/$NAME.app"
cp "$ROOT/build/install-mac.command" "$STAGE/macOS-Intel/install.command"
chmod 755 "$STAGE/macOS-Intel/install.command"

cp -R "$DIST/win-x64/$NAME/." "$STAGE/Windows-x64/"

for f in INSTALL.md README.md PROJECT-INTRO.md MODEL-MATRIX.md REVIEW.md LICENSE; do
  cp "$ROOT/$f" "$STAGE/$f"
done
if [ -d "$ROOT/docs" ]; then
  cp -R "$ROOT/docs" "$STAGE/docs"
fi

sha() {
  node -e "const c=require('crypto'),f=require('fs');process.stdout.write(c.createHash('sha256').update(f.readFileSync(process.argv[1])).digest('hex'))" "$1"
}

: > "$STAGE/SHA256SUMS-downloads.txt"
for suffix in mac-arm64.zip mac-arm64.dmg mac-x64.zip mac-x64.dmg win-x64.zip src.zip github.zip; do
  file="$DIST/$NAME-$VERSION-$suffix"
  printf '%s  %s\n' "$(sha "$file")" "$NAME-$VERSION-$suffix" >> "$STAGE/SHA256SUMS-downloads.txt"
done

rm -f "$OUT"
( cd "$STAGE_ROOT" && zip -qry -y "$OUT" "$NAME-$VERSION" )
echo "    $OUT ($(du -h "$OUT" | cut -f1))"
echo "==> done: $OUT"
