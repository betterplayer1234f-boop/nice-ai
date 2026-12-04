#!/usr/bin/env bash
# Installs the llama.cpp engine NiceAI uses (build b12977, first build line with Qwen4 support + fixes)
# into ~/.local/share/niceai/engine/llama/current. No sudo needed. Checksums are pinned.
set -euo pipefail

BUILD=b12977
DEST="$HOME/.local/share/niceai/engine/llama"
R="https://github.com/ggml-org/llama.cpp/releases/download/$BUILD"

command -v nvidia-smi >/dev/null || { echo "nvidia-smi not found: install the NVIDIA driver first." >&2; exit 1; }
# older drivers print "CUDA Version: 12.8", newer ones "CUDA UMD Version: 13.5"
CUDA=$(nvidia-smi | grep -oE 'CUDA (UMD )?Version: *[0-9]+\.[0-9]+' | head -1 | awk '{print $NF}')
[ -n "$CUDA" ] || { echo "Could not read the CUDA version from nvidia-smi." >&2; exit 1; }
echo "Driver supports CUDA $CUDA"

ver_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -1)" = "$2" ]; }
if ver_ge "$CUDA" 13.5; then
  CU=13.5
  SUM_LLAMA=2681e4e0c6ce86cd6ff90130b830a8afbeeb8da66ecb31003c22fd9b3e12b043
  SUM_RT=3be25df1d65371c4d7bba014ed12b8c4f2fcc557c3df2202b781503b6b876ba2
elif ver_ge "$CUDA" 12.8; then
  CU=12.8
  SUM_LLAMA=894a5a682bf6dd95782b2f3225da8eb042ec99dc1d934b0d6d8ac1088a2b9ef9
  SUM_RT=55bdcd57443b431f9397a7256dc9d292ceb9b001e452405be0d72662bc948964
else
  echo "NVIDIA driver too old (CUDA $CUDA). Update the driver so nvidia-smi shows CUDA 12.8 or newer." >&2
  exit 1
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
A="llama-$BUILD-bin-ubuntu-cuda-$CU-x64.tar.gz"
B="cudart-llama-$BUILD-bin-ubuntu-cuda-$CU-x64.tar.gz"
echo "Downloading $A and $B ..."
curl -fL --retry 5 -o "$A" "$R/$A"
curl -fL --retry 5 -o "$B" "$R/$B"
echo "$SUM_LLAMA  $A" | sha256sum -c -
echo "$SUM_RT  $B" | sha256sum -c -

mkdir new
tar -xzf "$A" -C new
tar -xzf "$B" -C new
SRC=$(find new -maxdepth 1 -type d -name "llama-$BUILD*" | head -1)
cp -n new/cudart-*/* "$SRC"/ 2>/dev/null || true

mkdir -p "$DEST"
if [ -d "$DEST/current" ]; then
  mv "$DEST/current" "$DEST/current-backup-$(date +%Y%m%d-%H%M%S)"
fi
mv "$SRC" "$DEST/current"
cd "$DEST/current"
LD_LIBRARY_PATH=. ./llama-server --version 2>&1 | tail -2
echo "Engine installed in $DEST/current"
