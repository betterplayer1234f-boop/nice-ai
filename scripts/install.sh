#!/usr/bin/env bash
# NiceAI installer: the app (latest GitHub release) + the llama.cpp engine.
#   curl -fsSL https://raw.githubusercontent.com/betterplayer1234f-boop/nice-ai/main/scripts/install.sh | bash
# Afterwards download models:  python3 <(curl -fsSL https://raw.githubusercontent.com/betterplayer1234f-boop/nice-ai/main/scripts/get_models.py) --modes fast,flash
set -euo pipefail

REPO="betterplayer1234f-boop/nice-ai"
RAW="https://raw.githubusercontent.com/$REPO/main"
say() { printf '\033[1;35m›\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(uname -m)" = "x86_64" ] || die "NiceAI is built for x86_64 Linux."
command -v python3 >/dev/null || die "python3 is needed."
GLIBC=$(ldd --version 2>/dev/null | head -1 | grep -oE '[0-9]+\.[0-9]+$' || echo 0)
python3 -c "import sys; sys.exit(0 if tuple(map(int,'$GLIBC'.split('.'))) >= (2,39) else 1)" \
  || die "Your system is too old (glibc $GLIBC, need 2.39+: Ubuntu 24.04, Mint 22, Debian 13 or newer)."
command -v nvidia-smi >/dev/null || say "No NVIDIA driver found – the CUDA engine needs one (models would run on the CPU only)."

TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
say "Looking up the latest NiceAI release…"
curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" -o "$TMP/rel.json"
asset() { python3 -c "import json,sys; r=json.load(open('$TMP/rel.json')); print(next(a['browser_download_url'] for a in r['assets'] if a['name'].endswith(sys.argv[1]) or a['name']==sys.argv[1]))" "$1"; }
VER=$(python3 -c "import json; print(json.load(open('$TMP/rel.json'))['tag_name'])")
curl -fsSL "$(asset SHA256SUMS.txt)" -o "$TMP/SHA256SUMS.txt"

if command -v apt-get >/dev/null; then
  URL=$(asset _amd64.deb); F="$TMP/$(basename "$URL")"
  say "Downloading NiceAI $VER (.deb)…"
  curl -fL --progress-bar "$URL" -o "$F"
  (cd "$TMP" && grep " $(basename "$F")\$" SHA256SUMS.txt | sha256sum -c -) || die "checksum mismatch"
  say "Installing (asks for your password)…"
  sudo apt-get install -y "$F"
else
  URL=$(asset niceai-linux-x86_64); F="$TMP/niceai-linux-x86_64"
  say "Downloading NiceAI $VER…"
  curl -fL --progress-bar "$URL" -o "$F"
  (cd "$TMP" && grep " niceai-linux-x86_64\$" SHA256SUMS.txt | sha256sum -c -) || die "checksum mismatch"
  D="$HOME/.local/share/niceai/bin"; mkdir -p "$D" "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/128x128/apps"
  install -m755 "$F" "$D/niceai" && ln -sf "$D/niceai" "$HOME/.local/bin/niceai"
  curl -fsSL "$RAW/src-tauri/icons/128x128.png" -o "$HOME/.local/share/icons/hicolor/128x128/apps/niceai.png" || true
  cat > "$HOME/.local/share/applications/niceai.desktop" <<DESK
[Desktop Entry]
Name=NiceAI
Comment=Local AI models, beautifully
Exec=$D/niceai
Icon=niceai
Type=Application
Categories=Development;Utility;
DESK
  say "Installed to $D (updates itself from inside the app)."
  ldconfig -p 2>/dev/null | grep -q 'libwebkit2gtk-4.1' || say "Install WebKitGTK 4.1 so NiceAI can start (e.g. pacman -S webkit2gtk-4.1 / dnf install webkit2gtk4.1)."
fi

say "Installing the AI engine (llama.cpp)…"
bash <(curl -fsSL "$RAW/scripts/install_engine.sh")

cat <<EOF

  ✓ NiceAI $VER is installed. It updates itself when a new version comes out.

  Next: download Qwen4 (pick what fits your PC, see the README):
    python3 <(curl -fsSL $RAW/scripts/get_models.py) --modes quality,fast,flash

  Then start NiceAI from your app menu and load a model in Models.
EOF
