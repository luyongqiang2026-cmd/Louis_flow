<p align="center">
  <img src="public/logo.png" width="112" alt="LouisFlow Logo">
</p>

<h1 align="center">LouisFlow</h1>

<p align="center">
  <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a> | <a href="https://luyongqiang2026-cmd.github.io/Louis_flow/"><strong>Docs Site (GitHub Pages)</strong></a>
</p>

<p align="center">
  <strong>v0.5.5</strong> · A local, offline-first cross-platform (<strong>Windows / macOS / Linux</strong>) desktop video editor and multi-track recording studio built with <strong>Tauri v2 (Rust) + React 19 + TypeScript + Tailwind CSS v4</strong>.
</p>

<p align="center">
  Designed for educational talking-head videos, software demos, and <strong>PPT + Voiceover + Cover</strong> workflows, featuring a Neutral Graphite Pro NLE interface with one-click <strong>English / 中文</strong> UI switching.
</p>

![LouisFlow Main Workspace (English UI)](docs/screenshots/workspace-en.png)

---

## Interface Screenshots

### Main Multi-Track Editing Workspace
Four-pane Pro NLE layout: left Media Bin (Slides / Voiceover & BGM / Cover), center real-time composite Preview Canvas, right context-aware Inspector (PiP frame, stroke, offline face-swap), and bottom five-track Timeline.

![Main Workspace](docs/screenshots/workspace-en.png)

### Multi-Track Record Studio
Supports Screen + Webcam + Mic, Webcam-only talking head (`9:16` / `3:4` / `1:1` / `16:9`), and Screen + Mic modes, with live Canvas beauty presets, offline face-centering, hardware-recommended real-time face/persona modes (`Real Cam` / `Live Avatar` / `Live VCam`), and a 3-second auto-minimize countdown.

![Multi-Track Record Studio](docs/screenshots/record-studio-en.png)

### Hardware-Aware Face Swap & GPU Diagnostics
Automatically probes GPU model, VRAM, NVIDIA CUDA support, local Python/FaceFusion CLI, and installed virtual camera software (Deep-Live-Cam / OBS / NVIDIA Broadcast / VTube Studio), recommending the optimal tier (`High / Mid / Low`) for your machine.

![Face Swap and GPU Settings](docs/screenshots/settings-faceswap-en.png)

---

## Core Features

### 1. Multi-Track Recording Studio (`Record Studio`)
- **Driverless Capture**: Uses native Windows WebView2 `getDisplayMedia` + `getUserMedia` — no manual DirectShow device names required; works with physical webcams and virtual cameras (OBS, NVIDIA Broadcast, Deep-Live-Cam, VTube Studio, etc.).
- **Three Recording Modes**:
  - `Screen + Webcam + Mic` (screen onto Main track, webcam onto PiP Overlay track, mic onto dedicated Voiceover track)
  - `Webcam Talking Head` (crops landscape webcams directly into `9:16` / `3:4` / `1:1` vertical formats)
  - `Screen + Mic` (clean software demos and coding tutorials)
- **Live Lightweight Beauty**: Local Canvas real-time pipeline (applied identically to live preview and recorded MP4) with `Off / Natural / Soft Glow` presets and fine-grained `Smooth / Brighten / Warmth` sliders.
- **Offline Auto Face-Centering**: Uses WebView2 `FaceDetector` when available, falling back to local YCbCr skin-tone clustering + dead-zone stabilization + EMA smoothing so the speaker stays centered.
- **3-Second Countdown & Auto-Minimize**: Automatically minimizes the editor window when screen recording starts so you can interact directly with the target window; after stopping, local FFmpeg transcodes recordings into CFR MP4 + 48 kHz WAV and drops them onto synced tracks.

### 2. Hardware-Aware Offline Photo Face-Swap & Real-Time Modes
- **Automatic Hardware Tiering (`faceswap_engine.rs`)**: Detects GPU name, VRAM, and CUDA availability (`nvidia-smi` / PowerShell CIM) to recommend:
  - **High-End (NVIDIA ≥ 8 GB VRAM)**: Real-time virtual camera face-swap (`Live VCam` via Deep-Live-Cam / OBS Virtual Camera) + GPU-accelerated offline photo face-swap.
  - **Mid-Range (4–8 GB VRAM)**: Fast offline GPU photo face-swap + live beauty or lightweight virtual avatar (`Live Avatar`).
  - **Integrated GPU / CPU-Only**: Lightweight live beauty / animated 2D avatar during recording + optional CPU offline face-swap for short clips.
- **One-Click Offline Photo Face-Swap**: In the right-hand Inspector for any video or webcam overlay clip, pick a portrait photo and run local FaceFusion / InsightFace (`CUDAExecutionProvider` / `DmlExecutionProvider` / `CPUExecutionProvider`) with automatic non-destructive track asset replacement.

### 3. Circular / Rounded Speaker PiP Frame (Preview-to-Export Parity)
- Overlay clips support `Rectangle`, `Rounded`, and `Circle` frames, corner radius, colored border width, and a one-click **Speaker Circle Preset**.
- During export, the Rust backend generates anti-aliased `.pgm` alpha masks and `.pam` RGBA border rings composited via FFmpeg `alphamerge` + `overlay`, matching the live preview pixel-for-pixel.

### 4. Dual-Mode PPT Import & Audio-Synced Cue Studio
- **High-Res Static Slides**: Uses Windows PowerPoint COM headless export to render crisp PNG slides while pure Rust parses `.pptx` slide text and speaker notes (supports image sequences when PowerPoint is not installed).
- **Native Animated PPT**: Exports per-slide MP4s preserving master layouts, animations, and transitions, automatically holding the final frame via `tpad=stop_mode=clone` to match voiceover duration.
- **Spacebar Cue Studio**: Supports both built-in fast cueing and live PowerPoint Slide Show sync — press `Space` while listening to voiceover to stamp slide timestamps directly onto the main track.

### 5. Offline Whisper ASR & Multi-Track Nonlinear Editing
- **Offline Subtitles & Auto-Alignment**: One-click download for `whisper.cpp` and quantized multilingual models, paired with local TF-IDF + monotonic Dynamic Programming (DP) slide alignment; optional Vertex AI / Gemini / OpenAI-compatible semantic enhancement.
- **Five-Track Timeline**:
  - **Main Track**: Drag reordering, edge trimming, 6 `xfade` transitions (zero A/V drift), and 4 Ken Burns camera motions.
  - **Overlay Track**: Logos / webcam PiP with 9-point placement presets, scale, opacity, frame/stroke styling, and span-all-clips toggle.
  - **Subtitle Track**: Live preview overlay, drag positioning, global styling, and UTF-8 BOM `.ass` burn-in on export.
  - **Voiceover & BGM Tracks**: Pure Rust (`symphonia`) waveform peaks, playhead splitting, in/out trimming, fade in/out, and automatic **BGM sidechain ducking** (`sidechaincompress`).
- **Flexible Aspect Ratios & Export**: Supports `16:9` / `4:3` / `3:4` / `9:16` / custom resolutions, cover intro + MP4 `attached_pic` thumbnail metadata, and auto hardware encoding (`NVENC` / `QSV` / `AMF`) with automatic `libx264` fallback.
- **Bilingual UI & Non-Destructive `.lflow` Projects**: Instant `中文 / EN` switching persisted in `localStorage`; `.lflow` project files save the entire timeline without mutating source media.

---

## Environment & Dependencies

### Runtime & Build Requirements

| Component | Requirement / Verified Version | Notes |
| :--- | :--- | :--- |
| Operating System | Windows 10 / 11 (x64) · macOS · Linux | WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux |
| Node.js / pnpm | Node.js `20+` / pnpm `9+` | Frontend build and Tauri CLI orchestration |
| Rust Toolchain | Rust stable (Edition `2021`) | Compiles the Tauri v2 native backend |
| **FFmpeg** | **FFmpeg 6.x / 7.x / 8.x / 9.1** | Verified with **`ffmpeg-9.1-essentials_build`** (deprecated `-vsync` & `-filter_complex_script` removed) |
| PowerPoint (Optional) | Microsoft PowerPoint (Windows) | Only required for native `.pptx/.ppt` export |
| whisper.cpp (Optional) | One-click download in Settings | Offline ASR subtitles & slide timing alignment |
| FaceFusion (Optional) | Local Python CLI (`facefusion`) | Offline photo face-swap engine (CUDA / DirectML / CPU) |

### Core Package Versions

- **Frontend (`package.json`)**
  - `react` `^19.1.0` / `react-dom` `^19.1.0`
  - `typescript` `^5.8.3` / `vite` `^6.3.5` / `tailwindcss` `^4.1.8`
  - `zustand` `^5.0.5` / `lucide-react` `^0.511.0`
  - `@tauri-apps/api` `^2.9.0` / `@tauri-apps/cli` `^2.9.0`
  - `@tauri-apps/plugin-dialog` `^2.4.0` / `@tauri-apps/plugin-fs` `^2.4.0`
- **Backend (`src-tauri/Cargo.toml`)**
  - `tauri` `2` (`protocol-asset`) / `tauri-plugin-dialog` `2` / `tauri-plugin-fs` `2`
  - `tokio` `1` / `serde` `1` / `serde_json` `1` / `thiserror` `2`
  - `symphonia` `0.5` (MP3 / WAV / AAC / M4A / FLAC / OGG waveform decoding)
  - `zip` `2` / `quick-xml` `0.37` (pure-Rust `.pptx` text & speaker notes parser)
  - `reqwest` `0.12` (`rustls-tls`) / `ring` `0.17` / `tempfile` `3` / `dirs` `6` / `chrono` `0.4`

---

## Project Structure

```text
LouisFlow/
├── README.md                          # English documentation (default)
├── README.zh-CN.md                    # Simplified Chinese documentation
├── docs/
│   └── screenshots/                   # Bilingual UI screenshots (*-en.png / *-zh.png)
├── package.json                       # Frontend dependencies & scripts
├── src/
│   ├── App.tsx                        # Four-pane layout, global shortcuts & modals
│   ├── index.css                      # Neutral Graphite Pro NLE theme & precision sliders
│   ├── types/project.ts               # .lflow schema, recording, overlay & face-swap types
│   ├── store/useProjectStore.ts       # Zustand state, undo/redo & clip asset replacement
│   ├── hooks/usePlaybackEngine.ts     # Real-time A/V synced playback engine
│   ├── lib/
│   │   ├── i18n.ts                    # English / Chinese localization store
│   │   ├── faceTracker.ts             # Offline face-centering & smooth crop algorithm
│   │   ├── alignment.ts               # Local TF-IDF + DP speech-to-slide alignment
│   │   ├── tauri.ts                   # Typed Tauri command bridge
│   │   └── time.ts                    # Timecode formatting & track range utilities
│   └── components/
│       ├── TopToolbar.tsx             # Header (New/Open/Save/Undo/Locale/Settings/Record/Export)
│       ├── MediaBin.tsx               # Left media browser (Slides/Audio/Cover)
│       ├── PreviewCanvas.tsx          # Center real-time composite preview & transport
│       ├── InspectorPanel.tsx         # Right context inspector (PiP frame, stroke & offline face-swap)
│       ├── Timeline.tsx               # Bottom five-track timeline & transition popover
│       ├── WaveformView.tsx           # Audio waveform visualization
│       ├── RecordStudioModal.tsx      # Multi-track recorder (Beauty/Avatar/VCam/Face-Centering)
│       ├── CueStudioModal.tsx         # Audio-synced Spacebar cue studio
│       ├── AiAlignModal.tsx           # Whisper ASR & intelligent slide alignment modal
│       ├── ExportModal.tsx            # Video export settings & live progress modal
│       └── SettingsModal.tsx          # FFmpeg / Whisper / Cloud AI / Face Swap & GPU settings
└── src-tauri/
    ├── Cargo.toml                     # Rust backend dependencies
    ├── tauri.conf.json                # Tauri v2 window & Windows installer config
    ├── capabilities/default.json      # Window minimize/restore, dialog & FS permissions
    └── src/
        ├── lib.rs                     # Tauri command registry
        ├── models.rs                  # Shared serde models
        ├── record_engine.rs           # Recording chunk I/O & FFmpeg CFR MP4 transcoding
        ├── render_engine.rs           # FFmpeg filtergraph compiler, mask compositing & export
        ├── faceswap_engine.rs         # GPU/VRAM probing, tiering & offline FaceFusion runner
        ├── ppt_engine.rs              # PowerPoint COM export & PPTX XML parser
        ├── audio_engine.rs            # Symphonia duration & waveform peak analysis
        ├── asr_engine.rs              # whisper.cpp runner & cloud/local semantic alignment
        ├── cue_engine.rs              # PowerPoint Slide Show sync controller
        ├── deps_manager.rs            # FFmpeg / ffprobe / Whisper detection & downloader
        ├── project_store.rs           # .lflow project persistence & media import
        ├── gcp_auth.rs                # Google Cloud auth helper
        └── error.rs                   # Unified error types
```

---

## Development & Build

```powershell
# 1. Install frontend dependencies
pnpm install

# 2. Run desktop app in development mode (Vite HMR + Rust backend)
pnpm tauri dev

# 3. Type-check and build frontend only
npm run build

# 4. Run Rust backend unit tests
cargo test --manifest-path src-tauri/Cargo.toml --lib

# 5. Build Windows installer (NSIS / MSI)
pnpm tauri build
```

---

## What's New in v0.2.0

- **AutoZoom & Windows Pointer Telemetry**: Records normalized mouse movement & clicks (`pointer_tracker.rs`) and plans smooth zoom-in keyframes (`autoZoom.ts`), automatically discarding the final stop-recording click.
- **Privacy-Safe Shortcut Hints HUD**: Opt-in checkbox inside Record Studio (`keyboard_hints.rs` / `KeyHintHud.tsx`). Polls `Ctrl / Alt / Win` combos only (no `WH_KEYBOARD_LL` hook, no typed text).
- **Efficient Timeline Editing**: `Q` / `W` trim start/end to playhead, `Shift+M` range markers, `Ctrl+Shift+C/V` selective **Paste Attributes** (batch apply to entire track), and in-timeline **Voiceover Punch-In** (auto-mutes preview audio to avoid bleed).
- **Segment-Level Export Cache**: SHA-256 content-fingerprinted segment cache (`export_cache.rs`) wired into `render_engine.rs` with live cache stats & clear button in Export Modal.
- **AI Command Palette & Local MCP Bridge**: Unified `commandBus.ts` powering `Ctrl+K` offline NL commands, synchronous `127.0.0.1:47321` HTTP bridge (`agent_bridge.rs`), and zero-dependency stdio wrapper (`scripts/louisflow-mcp.mjs`).
- **Offline Interaction SFX**: Procedural `click` & `type` sound effects (`audio_engine.rs`).
- **VitePress Docs Site & New Sika Deer Logo**: Online docs deployed via GitHub Pages at [luyongqiang2026-cmd.github.io/Louis_flow](https://luyongqiang2026-cmd.github.io/Louis_flow/).

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause (advances to next slide/animation inside Cue Studio) |
| `S` / `Ctrl + B` | Split selected clip at playhead (Main / Audio / Overlay / Subtitle) |
| `Q` / `W` | Trim selected clip start / end to playhead |
| `M` / `Shift + M` | Add point marker / range marker |
| `I` / `O` | Set export In / Out range |
| `Ctrl + Shift + C` / `V` | Copy clip attributes / open Paste Attributes modal |
| `Ctrl + K` | Open built-in AI command palette & MCP bridge controls |
| `Ctrl + D` | Duplicate selected Main track clip |
| `Ctrl + S` | Save `.lflow` project |
| `Ctrl + Z` / `Ctrl + Y` | Undo / Redo |
| `Ctrl + =` / `Ctrl + -` | Zoom timeline in / out (`Ctrl + Scroll` also supported) |
| `Delete` / `Backspace` | Delete selected clip |
| `Home` | Jump playhead to start |

---

## Acknowledgements

- Features such as AutoZoom planning, privacy-safe shortcut hints, range markers, selective Paste Attributes, in-timeline voiceover punch-in, segment-level export caching, and the local MCP bridge design were inspired by the open-source macOS project **[DogSC](https://github.com/laogou717/dogsc)** (MIT License), independently re-implemented in Rust and TypeScript for Windows.
