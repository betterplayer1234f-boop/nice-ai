# Changelog

## [1.3.0] - 2026-12-05

Huge context at full speed, a better Create page, and a smoother Code page.

### Speed & context
- **Up to 512k context on 12 GB GPUs** at about the same speed: MoE models keep attention and shared weights on the GPU and turn the remaining VRAM into a smart expert cache (`--moe-cache-mib`), with a tighter batch at very long context.
- Uses live free VRAM, physical cores for generation and all threads for prefill (optional core pinning).
- Choose K and V cache precision separately, MTP or N-gram speculative decoding, and turn the vision add-on off to save ~1 GB VRAM.
- The agent's project list stays stable between turns, so the prompt cache hits and replies start faster.

### Code
- Live status while the agent works (thinking, writing, running, searching, compacting).
- Run or re-run command cards directly; waits for a model that is still loading instead of failing.
- The agent no longer stops on "memory full" when it can make room: tidies old tool output first, then summarizes.
- 128k context by default and no more blind file rewrites after a summary.
- Terminal: reliable copy & paste (Ctrl+Shift+C/V, middle-click).

### Create
- Finds image and video models in your folders automatically (full checkpoints and split diffusion folders).
- Your own models, samplers, aspect presets, video lengths, and picture input (edit, img2img, start frame).

### Everywhere
- Shared Markdown renderer with working Copy, Save, Preview and ▶ Run on code blocks.
- Reliable clipboard on Linux.

## [1.2.0] - 2026-12-05

A real coding harness for the Code page.

### Talking with the agent
- **It asks instead of guessing** — question cards with clickable answers (Alt+1-4), multi-select, your own answer or Skip.
- **Plan mode** (Ask · Plan · Agent): researches read-only, then shows a plan you approve ("Approve & build") or send back with feedback.
- **Type while it works** — your message is queued and reaches the agent at its next step.
- **Esc** stops, **↑/↓** earlier prompts, **Shift+Tab** switches modes.
- **Desktop notification** when it finishes or needs you while NiceAI is in the background.

### Safety
- **Permission modes:** Ask first · Accept edits · Auto.
- **Always allow** a command for the project (precise: `npm run lint` allows only that script).
- **Dangerous commands** (`rm -rf`, `sudo`, force-push, `curl | sh` …) always ask, in red — even in Auto.
- **Rewind** from any of your messages: undo file changes, or also the chat after it. `/undo` for the last task.
- Won't edit a file that changed on disk since it last read it.

### Memory & commands
- **NICEAI.md** project memory (also reads CLAUDE.md / AGENTS.md). `/init` writes it, `# note` adds to it.
- **@file** mentions with autocomplete.
- **Slash commands:** /init /plan /review /fix /test /commit /compact /undo /memory /cost /clear /export /help, plus your own in `.niceai/commands/*.md` (with `$ARGUMENTS`).

### Tools & sessions
- Search with regex, file filters and context lines; `replace_all`; git status / log / commit.
- Instant syntax check after every edit (JS, JSON, Python, shell).
- Several sessions per project (switch, rename, delete) and Markdown export.

## [1.1.4] - 2026-12-04

### New
- **Auto-compaction for the coding agent.** When its memory is 70% full, the agent writes a short summary of what it did (goal, files, facts, open problems, next steps) and continues from that — long tasks stay fast and never run out of memory. You see "Compacted memory: 46k → 4k tokens" in the run and can open the summary.

### Improved
- **Qwen4 now gets 64k context by default** (was 32k). Measured: same speed as 32k on Fast and Quality, because Qwen4's memory cache is tiny (~0.4 GB). Models with expensive context stay at 32k; your own per-model setting is kept.

## [1.1.3] - 2026-12-04

### Fixed
- **"couldn't bind HTTP server socket … port 8686" after updating.** The update restart now stops the model engine first, and loading a model checks the port: an old NiceAI engine still holding it is stopped automatically; if a different program uses the port, NiceAI tells you instead of failing with an engine log.

## [1.1.2] - 2026-12-04

### Improved
- **The coding agent keeps its plan checklist up to date.** It ticks steps by number (`done=[3]`) as soon as they are finished, gets a short reminder after milestones (file written, checks run, page opened) when it forgot, and must tick or explain every open step before it finishes — no more plans stuck at 0/8.

## [1.1.1] - 2026-12-04

### Fixed
- **Coding agent wrote "[N lines – already written to the file]" into files instead of code.** To save memory NiceAI shortens file contents in older steps; local models copied that note into new files. The note now looks nothing like code, and any write that contains only the note is refused — the agent is told to send the real content.

## [1.1.0] - 2026-12-04

### Qwen4
- Runs **Qwen4-35B-A3B** (llama.cpp b12977+): Quality (UD-Q4_K_XL), Fast (UD-Q3_K_XL) and new **Flash** (UD-IQ2_XXS) modes.
- Auto-tuning measured on an RTX 3060 12 GB: 1 MTP draft token, threads = physical cores, faster CPU weight layout where it helps. Flash reaches 67–83 tok/s.
- Thinking depth now maps to the levels each model supports (Qwen4: low / high / xhigh). Fixes "medium effort is not supported".
- Qwen4's separate `mtp-*.gguf` draft files are recognised and hidden from the model list.

### Coding agent
- **Checks its own work**: `check_project` (type check, lint, build, tests), a hidden **browser** (screenshots the model looks at, console errors, failed requests, clicking and typing) and **background dev servers**.
- Asks itself to verify before finishing when it changed files.
- New tools: `find_files`, `multi_edit`, `update_plan` (live plan card), web search.
- **One-click workflows**: Fix all errors, Check in browser, Write & run tests, Review my changes, Explain this project, and your own saved workflows.
- **Subagents** (off by default): helpers with their own memory, on this PC or on another PC's NiceAI. Only used when you ask for them.
- **Tokens, tok/s and what the task would cost through a paid API**, per task and live.
- New conversation layout with a session panel (project, context, usage, changed files, servers) and an Agent / Editor switch.

### App
- Chat ↔ Code transition: the message box morphs between the pages.
- **Auto-update** from GitHub Releases (check at start and every 30 min, one-click install, checksum-verified).
- "Lock model in RAM" works with the new llama.cpp `--load-mode`.

## [1.0.0] - 2026-11-09
- First version: local chat, code, create (image/video), knowledge, voice, PC control.
