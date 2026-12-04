<p align="center">
  <img src="docs/banner.svg" alt="NiceAI" width="100%">
</p>

<p align="center">
  <a href="https://github.com/betterplayer1234f-boop/nice-ai/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/betterplayer1234f-boop/nice-ai?style=for-the-badge&color=e18670&label=release"></a>
  <a href="https://github.com/betterplayer1234f-boop/nice-ai/actions/workflows/release.yml"><img alt="Build" src="https://img.shields.io/github/actions/workflow/status/betterplayer1234f-boop/nice-ai/release.yml?style=for-the-badge&label=build"></a>
  <img alt="Linux" src="https://img.shields.io/badge/Linux-x86__64-1f1a19?style=for-the-badge&logo=linux&logoColor=white">
  <img alt="Tauri" src="https://img.shields.io/badge/Tauri_2-Rust_+_React-24C8DB?style=for-the-badge&logo=tauri&logoColor=white">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-2f73c0?style=for-the-badge"></a>
</p>

<p align="center">
  <b>Chat, code and create with AI models that run entirely on your own graphics card.</b><br>
  No account, no cloud, no subscription — and it keeps itself up to date.
</p>

<p align="center">
  <img src="docs/screenshots/code-agent.png" alt="The NiceAI coding agent" width="92%">
</p>

---

## ✨ Highlights

|  |  |
|---|---|
| 💬 **Chat** | Fast local chat with thinking, vision, documents, web search, voice in/out and an OpenAI-compatible API for your other tools. |
| 🧑‍💻 **Coding agent** | Reads your project, plans, edits (you review every change), runs checks — and **tests its own work in a hidden browser**: it looks at screenshots, reads console errors, clicks and types like a user. |
| ⚡ **Quality · Fast · Flash** | One click switches between bigger and faster versions of the same model. |
| 🧩 **Workflows** | *Fix all errors*, *Check in browser*, *Write & run tests*, *Review my changes* — or save your own. |
| 🤝 **Subagents** | Optional helpers with their own memory, on your PC or on another PC running NiceAI. |
| 💰 **Usage meter** | Tokens, tok/s and what each task would have cost through a paid API. |
| 🎨 **Create** | Images and short videos (Qwen-Image, Wan 2.2, LTX) on the same GPU. |
| 🔄 **Auto-update** | New versions appear in the app within minutes of a release; one click installs them. |

## 🚀 Install

**Ubuntu 24.04+, Linux Mint 22+, Debian 13, Arch, Fedora 40+** with an NVIDIA GPU (driver with CUDA 12.8+):

```bash
curl -fsSL https://raw.githubusercontent.com/betterplayer1234f-boop/nice-ai/main/scripts/install.sh | bash
```

This installs the newest release (`.deb` on Debian/Ubuntu, a self-updating binary elsewhere) and the llama.cpp engine. Then pick your models:

```bash
python3 <(curl -fsSL https://raw.githubusercontent.com/betterplayer1234f-boop/nice-ai/main/scripts/get_models.py) --modes quality,fast,flash
```

> 💡 **Let Claude do it:** open [Claude Code](https://claude.com/claude-code) in an empty folder and paste [`docs/SETUP-WITH-CLAUDE.md`](docs/SETUP-WITH-CLAUDE.md). It checks your hardware, picks the right models and installs everything.

Prefer clicking? Grab the `.deb` from the [latest release](https://github.com/betterplayer1234f-boop/nice-ai/releases/latest).

## 🧠 Models & speed

NiceAI is tuned for **Qwen4-35B-A3B** (a mixture-of-experts model: 35B parameters, ~3B active per token), quantized by [Unsloth](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF). Measured on an **RTX 3060 12 GB + i7-10700F + 32 GB DDR4**, thinking off:

| Mode | File | Download | Prose | Code | Long chat |
|---|---|---:|---:|---:|---:|
| 🎯 Quality | UD-Q4_K_XL | 36 GB | 39 tok/s | 44 tok/s | 40 tok/s |
| ⚡ Fast | UD-Q3_K_XL | 31 GB | 47 tok/s | 53 tok/s | 44 tok/s |
| 🚀 Flash | UD-IQ2_XXS | 23 GB | **74 tok/s** | **83 tok/s** | **67 tok/s** |

All three share one 11.5 GB n-gram table, so all of them together need ~68 GB, not 90. NiceAI picks the launch settings automatically (MTP speculative decoding, thread count, KV cache, how much fits on the GPU). Flash is 2-bit: great for chat and quick tasks, weaker on hard reasoning.

Any other GGUF model works too — drop it into `~/models`.

## 📸 Screenshots

<table>
  <tr>
    <td><img src="docs/screenshots/chat.png" alt="Chat"></td>
    <td><img src="docs/screenshots/code-editor.png" alt="Editor view"></td>
  </tr>
  <tr>
    <td align="center"><sub>Chat</sub></td>
    <td align="center"><sub>Code — editor view</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/models.png" alt="Models"></td>
    <td><img src="docs/screenshots/create.png" alt="Create"></td>
  </tr>
  <tr>
    <td align="center"><sub>Models</sub></td>
    <td align="center"><sub>Create</sub></td>
  </tr>
</table>

## 🧑‍💻 How the agent checks its work

```
plan ─► read & edit ─► check_project ─► start_server ─► browser_open ─► click / type ─► fix ─► done ✓
                          (tsc, lint,      (npm run dev)    (screenshot +     (like a user)
                           build, tests)                     console errors)
```

- **You stay in control:** file edits show a diff you accept or reject; commands, servers and internet pages ask first (turn on **Auto** to skip that). The browser runs hidden with a throwaway profile and only opens local pages without asking.
- **Before it says "done"**, the agent is asked to verify what it changed — so you get "built, opened, clicked through, no console errors", not "should work".
- **Subagents** (Settings → Code, off by default) give a sub-task to a helper with its own fresh memory — on this PC, or on another PC's NiceAI over your network / Tailscale.

## 🔄 Updates

NiceAI checks this repo's [latest release](https://github.com/betterplayer1234f-boop/nice-ai/releases/latest) at start and every 30 minutes. When there is a new version you get a card with the release notes and **Update now**: the download is verified against GitHub's SHA-256, then installed (the `.deb` asks for your password once) — restart, done.

**Publishing a new version** (maintainers):

```bash
# 1. add a "## [1.2.0] - 2026-12-10" section to CHANGELOG.md
# 2. then:
tools/release.sh 1.2.0
```

GitHub Actions builds on Ubuntu 24.04 and publishes the release; every installed NiceAI picks it up.

## 🛠️ Build from source

```bash
# Ubuntu/Debian: sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev
# Arch:          sudo pacman -S webkit2gtk-4.1 gtk3 librsvg
npm ci
npx tauri dev                     # run with hot reload
npx tauri build --bundles deb     # release build
bash scripts/install_engine.sh    # llama.cpp engine into ~/.local/share/niceai/engine
```

<details>
<summary><b>Project layout</b></summary>

| Path | What |
|---|---|
| `src/` | React UI — `pages/` (Chat, Code, Create, Models, Settings), `lib/` (agent loop, tools, browser actions, updater) |
| `src-tauri/src/` | Rust backend — `engine.rs` (llama-server), `browser.rs` (headless Chromium over a DevTools pipe), `procs.rs` (background servers), `update.rs`, `code.rs`, `pc.rs` |
| `scripts/` | Installer, engine installer, model downloader |
| `tools/` | Release script, benchmarks, UI test harness |

</details>

## 🙏 Built on

[llama.cpp](https://github.com/ggml-org/llama.cpp) · [Qwen](https://huggingface.co/Qwen) · [Unsloth](https://huggingface.co/unsloth) quants · [Tauri](https://tauri.app) · [React](https://react.dev) · [CodeMirror](https://codemirror.net) · [Lucide](https://lucide.dev)

<p align="center"><sub>MIT licensed · made with ☕ and a very busy RTX 3060</sub></p>
