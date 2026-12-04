#!/bin/bash
# Downloads the image/video models for NiceAI "Create". Resumes, retries, verifies sha256 (HF x-linked-etag).
set -u
M=$HOME/models/create
get() { # dir url
  local dir=$M/$1 url=$2 f; f=$dir/$(basename "${url%%\?*}"); mkdir -p "$dir"
  local etag; etag=$(curl -sIL "$url" | grep -i '^x-linked-etag' | tail -1 | tr -d '"\r' | awk '{print $2}')
  local size; size=$(curl -sIL "$url" | grep -i '^x-linked-size\|^content-length' | tail -1 | tr -d '\r' | awk '{print $2}')
  if [ -f "$f" ]; then echo "SKIP (exists) $(basename "$f")"; return; fi
  for i in $(seq 1 40); do
    curl -sSL -C - --speed-limit 200000 --speed-time 30 -o "$f.part" "$url"
    [ "$(stat -c %s "$f.part" 2>/dev/null || echo 0)" -ge "${size:-1}" ] && break
    sleep 3
  done
  if [ -n "$etag" ] && [ ${#etag} -eq 64 ]; then
    if [ "$(sha256sum "$f.part" | cut -d' ' -f1)" != "$etag" ]; then echo "CHECKSUM MISMATCH $(basename "$f")"; return 1; fi
  fi
  mv "$f.part" "$f"; echo "OK $(basename "$f") $(du -h "$f" | cut -f1)"
}
H=https://huggingface.co
get qwen-image "$H/unsloth/Qwen-Image-2.1-Turbo-GGUF/resolve/main/qwen-image-2.1-turbo-Q6_K.gguf"
get qwen-image "$H/AtomicChat/Qwen-Image-2.1-Turbo-Uncensored-GGUF/resolve/main/Qwen-Image-2.1-Turbo-Uncensored-AD-Q4_K.gguf"
get qwen-image "$H/AtomicChat/Qwen-Image-2.1-Turbo-Uncensored-GGUF/resolve/main/mmproj-Qwen-Image-2.1-Turbo-Uncensored-F16.gguf"
get qwen-image "$H/Comfy-Org/Qwen-Image-2.1/resolve/main/vae/qwen_image_2.1_vae_bf16.safetensors"
get wan22 "$H/QuantStack/Wan2.2-TI2V-5B-GGUF/resolve/main/Wan2.2-TI2V-5B-Q6_K.gguf"
get wan22 "$H/QuantStack/Wan2.2-TI2V-5B-GGUF/resolve/main/VAE/Wan2.2_VAE.safetensors"
get wan22 "$H/city96/umt5-xxl-encoder-gguf/resolve/main/umt5-xxl-encoder-Q5_K_M.gguf"
get ltx25 "$H/ChrisColeTech/LTX-2.5-uncensored-v1.1-FP8/resolve/main/split/text_encoders/gguf/gemma4_12b_ltx25_uncensored-Q4_K_M.gguf"
get ltx25 "$H/ChrisColeTech/LTX-2.5-uncensored-v1.1-FP8/resolve/main/split/text_encoders/gguf/mmproj-gemma4_12b_ltx25_uncensored-f16.gguf"
get ltx25 "$H/unsloth/LTX-2.5-GGUF/resolve/main/vae/ltx-2.5-video-vae-conv-bf16.safetensors"
get ltx25 "$H/unsloth/LTX-2.5-GGUF/resolve/main/vae/ltx-2.5-audio-vae-bf16.safetensors"
get ltx25 "$H/ChrisColeTech/LTX-2.5-uncensored-v1.1-FP8/resolve/main/split/diffusion_models/ltx25_uncensored_v1.1-Q4_K_M.gguf"
echo ALL DONE
