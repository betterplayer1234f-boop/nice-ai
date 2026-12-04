Set up NiceAI (a local AI app, https://github.com/betterplayer1234f-boop/nice-ai) with the Qwen4-35B-A3B models on this PC. Read each script before you run it.

## The pieces (all in the repo)
- The app: the `.deb` from https://github.com/betterplayer1234f-boop/nice-ai/releases/latest (Tauri/WebKitGTK; it updates itself from those releases).
- `scripts/install.sh`: installs the latest release + the engine.
- `scripts/install_engine.sh`: installs llama.cpp build b12977 (CUDA) into `~/.local/share/niceai/engine/llama/current`, which is where NiceAI looks for it. It picks the CUDA 13.5 or 12.8 build from the driver version and checks pinned SHA-256 sums. It doesn't need sudo.
- `scripts/get_models.py`: downloads Qwen4-35B-A3B GGUF files (Unsloth, pinned revision) into `~/models/Qwen4-35B-A3B-GGUF`, which NiceAI scans by default. Downloads are parallel and resumable, and every file is checked against its pinned SHA-256.

## Steps
1. **Check the PC first and tell me what you find before downloading anything big:**
   - OS: Ubuntu 24.04+, Linux Mint 22+ or Debian 13. The app needs glibc 2.39 or newer, so check `ldd --version`. If it's older, stop and tell me; the app won't start.
   - GPU: NVIDIA, with `nvidia-smi` working and showing CUDA (UMD) version 12.8 or newer. If there's no NVIDIA GPU, stop and tell me; this package is CUDA-only.
   - VRAM, RAM, CPU, and free disk space in `~/models` (all three modes need ~68 GB).
2. **Pick modes based on the hardware**, then tell me your choice and the download size:
   - 12 GB+ VRAM and 32 GB+ RAM: all three (`quality,fast,flash`).
   - 12 GB+ VRAM and 16 GB RAM: `fast,flash` (Quality keeps ~15 GB of weights in RAM and would swap).
   - 8 GB VRAM: `flash` and maybe `fast`, which will be slower than the reference numbers below.
3. **Install the app and engine.** Download `scripts/install.sh` from the repo, read it, then show me the command so I run it myself (it asks for my sudo password once):
   `curl -fsSL https://raw.githubusercontent.com/betterplayer1234f-boop/nice-ai/main/scripts/install.sh | bash`
4. (The installer already set up the engine.)
5. **Download the models:** `python3 <(curl -fsSL https://raw.githubusercontent.com/betterplayer1234f-boop/nice-ai/main/scripts/get_models.py) --modes <chosen modes>`. This is 25–70 GB, so run it in the background. If it gets interrupted, just run the same command again; it resumes.
6. **Start NiceAI** (app menu or `niceai`), go to **Models**, and load Qwen4. When the folder has 2–3 versions, the chat shows a **Quality / Fast / Flash** switch.
7. **Set these in NiceAI:**
   - Settings → Models & storage → "GPU memory for other apps": choose **Max speed** if I don't game while chatting. It's about 5–10% faster.
   - Settings → Thinking depth: Medium is fine. For Qwen4 it maps to the model's "high" effort.
8. **Speed test:** after loading a model, ask it something short with Think off and read the tok/s NiceAI shows. Compare with the reference numbers below and tell me the result.

## Reference numbers
Measured on an RTX 3060 12 GB, i7-10700F and dual-channel DDR4 (35 GB/s), thinking off, in tokens/s:

| Mode | File | Prose | Code | Long chat |
|---|---|---|---|---|
| Quality | UD-Q4_K_XL (36 GB) | 39 | 44 | 40 |
| Fast | UD-Q3_K_XL (31 GB) | 47 | 53 | 44 |
| Flash | UD-IQ2_XXS (23 GB) | 74 | 83 | 67 |

NiceAI tunes these settings automatically, so no manual flags are needed:
- 1 MTP draft token, using the MTP layer built into the model file
- threads = physical cores
- flash attention on
- q4_0 KV cache with 32k context
- `--load-mode none` only for Fast

Notes:
- Flash is a 2-bit model. It's very quick, but it's weaker on hard reasoning and code than Fast and Quality.
- Most of the 68 GB is one shared 11.5 GB n-gram lookup table, the same file for every mode. `get_models.py` downloads it once and hard-links it.
- If a load fails, NiceAI shows the engine log. Common causes are a driver that's too old (re-run `install_engine.sh` after updating it) or not enough RAM for Quality.
- Some NiceAI extras assume KDE Plasma, like the "system" theme colors and the PC-control tools. On GNOME or Cinnamon, chat and models work normally.
