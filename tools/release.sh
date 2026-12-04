#!/usr/bin/env bash
# Publish a new NiceAI version:   tools/release.sh 1.2.0
# 1. write a "## [1.2.0] - date" section in CHANGELOG.md (it becomes the release notes)
# 2. run this: it bumps the version everywhere, commits, tags and pushes
# 3. GitHub Actions builds the .deb + binary and publishes the release → every NiceAI offers the update
set -euo pipefail
V="${1:?usage: tools/release.sh 1.2.0}"
V="${V#v}"
cd "$(dirname "$0")/.."
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "version must look like 1.2.0"; exit 1; }
grep -q "^## \[$V\]" CHANGELOG.md || { echo "Add a '## [$V] - $(date +%F)' section to CHANGELOG.md first (it becomes the release notes)."; exit 1; }
git diff --quiet HEAD -- . ':!CHANGELOG.md' || { echo "Commit or stash your other changes first."; exit 1; }
git rev-parse "v$V" >/dev/null 2>&1 && { echo "v$V already exists"; exit 1; }

python3 - "$V" <<'PY'
import re, sys
v = sys.argv[1]
for path, pat, rep in [
    ("package.json", r'"version": "[^"]+"', f'"version": "{v}"'),
    ("src-tauri/tauri.conf.json", r'"version": "[^"]+"', f'"version": "{v}"'),
    ("src-tauri/Cargo.toml", r'(?m)^version = "[^"]+"', f'version = "{v}"'),
]:
    s = open(path).read()
    open(path, "w").write(re.sub(pat, rep, s, count=1))
PY
npm install --package-lock-only --ignore-scripts >/dev/null
(cd src-tauri && cargo update -p niceai >/dev/null 2>&1 || true)

git add package.json package-lock.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock CHANGELOG.md
git commit -m "Release v$V"
git tag -a "v$V" -m "NiceAI $V"
git push origin HEAD
git push origin "v$V"
echo "✓ v$V pushed. Build: https://github.com/betterplayer1234f-boop/nice-ai/actions"
