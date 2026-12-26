#!/bin/sh
# Build the source archive and the GitHub-ready deploy archive.
#
#   sh build/package-github.sh
#
# Outputs:
#   dist/BiTeam-<version>-src.zip     flat root, pure source + tests + packaging scripts
#   dist/BiTeam-<version>-github.zip  BiTeam-<version>/ repo root with .github, scripts,
#                                     .gitignore and GITHUB-DEPLOY.md for one-click deploy
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
VERSION=$(node -p "require('$ROOT/package.json').version")
NAME="BiTeam"
DIST="$ROOT/dist"
STAGE_ROOT="$DIST/stage"
STAGE="$STAGE_ROOT/$NAME-$VERSION"
SRC_ZIP="$DIST/$NAME-$VERSION-src.zip"
GH_ZIP="$DIST/$NAME-$VERSION-github.zip"

for f in LICENSE README.md INSTALL.md PROJECT-INTRO.md MODEL-MATRIX.md REVIEW.md package.json; do
  if [ ! -f "$ROOT/$f" ]; then
    echo "error: missing $f" >&2
    exit 1
  fi
done
for d in electron renderer build scripts .github docs; do
  if [ ! -d "$ROOT/$d" ]; then
    echo "error: missing directory $d" >&2
    exit 1
  fi
done

rm -rf "$STAGE_ROOT"
mkdir -p "$STAGE"

# ---- source tree (flat archive root, same layout as previous 2.x src zips)
for f in LICENSE README.md INSTALL.md PROJECT-INTRO.md MODEL-MATRIX.md REVIEW.md package.json; do
  cp "$ROOT/$f" "$STAGE/$f"
done
cp -R "$ROOT/electron" "$STAGE/electron"
cp -R "$ROOT/renderer" "$STAGE/renderer"
cp -R "$ROOT/build" "$STAGE/build"
cp -R "$ROOT/docs" "$STAGE/docs"
find "$STAGE" -name '__pycache__' -type d -prune -exec rm -rf {} + 2>/dev/null || true
find "$STAGE" -name '.DS_Store' -delete 2>/dev/null || true
find "$STAGE" -name '*.pyc' -delete 2>/dev/null || true

chmod 755 "$STAGE/build/"*.sh "$STAGE/build/install-mac.command" 2>/dev/null || true

ENTRIES="LICENSE README.md INSTALL.md PROJECT-INTRO.md MODEL-MATRIX.md REVIEW.md package.json electron renderer build docs"
rm -f "$SRC_ZIP"
( cd "$STAGE" && zip -qry "$SRC_ZIP" $ENTRIES )
echo "    $SRC_ZIP ($(du -h "$SRC_ZIP" | cut -f1))"

# ---- GitHub-ready repo (wrapper folder for drag-and-drop upload / git init)
GH_STAGE_ROOT="$DIST/stage-github"
GH_STAGE="$GH_STAGE_ROOT/$NAME-$VERSION"
rm -rf "$GH_STAGE_ROOT"
mkdir -p "$GH_STAGE"
cp -R "$STAGE/." "$GH_STAGE/"
cp -R "$ROOT/.github" "$GH_STAGE/.github"
cp -R "$ROOT/scripts" "$GH_STAGE/scripts"
cp "$ROOT/.gitignore" "$GH_STAGE/.gitignore"
cp "$ROOT/GITHUB-DEPLOY.md" "$GH_STAGE/GITHUB-DEPLOY.md"
find "$GH_STAGE" -name '.DS_Store' -delete 2>/dev/null || true
chmod 755 "$GH_STAGE/build/"*.sh "$GH_STAGE/build/install-mac.command" "$GH_STAGE/scripts/"*.sh 2>/dev/null || true

rm -f "$GH_ZIP"
( cd "$GH_STAGE_ROOT" && zip -qry "$GH_ZIP" "$NAME-$VERSION" )
echo "    $GH_ZIP ($(du -h "$GH_ZIP" | cut -f1))"
echo "==> done: $SRC_ZIP $GH_ZIP"
