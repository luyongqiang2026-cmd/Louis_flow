---
layout: home

hero:
  name: "LouisFlow"
  text: "跨平台离线多轨录屏、PPT 剪辑与 AI 智能粗剪工作室"
  tagline: "Tauri v2 (Rust) + React 19 构建，支持 Windows / macOS / Linux：集多轨录屏、自动运镜、快捷键 HUD、PPT 剪辑、AI 一键粗剪与中英双语字幕、内置本地 Skill 与 5 款官方本地智能体 CLI 于一体。"
  image:
    src: /logo.png
    alt: LouisFlow 梅花鹿图标
  actions:
    - theme: brand
      text: 下载最新版本 v0.6.2（Win / Mac / Linux）
      link: https://github.com/luyongqiang2026-cmd/Louis_flow/releases/latest
    - theme: alt
      text: 界面逐项操作手册
      link: /guide/workspace
    - theme: alt
      text: AI 粗剪与双语字幕
      link: /guide/ai-assistant
    - theme: alt
      text: 快速上手
      link: /guide/getting-started

features:
  - icon: 🤖
    title: AI 一键粗剪 & 词级中英双语字幕
    details: 本地 FFmpeg + Whisper 产出词级时间戳与气口，支持长停顿抽帧审阅防误剪、跨轨道原子涟漪切除（单步 Ctrl+Z 撤回）以及精准词级中英双语字幕。
    link: /guide/ai-assistant
  - icon: 📚
    title: 内置本地 Skill & 5 款官方 CLI
    details: 内嵌「口播粗剪」「双语字幕」Skill 自动注入；支持 Antigravity / Claude Code / Codex / OpenCode / Gemini CLI 与 DeepSeek / OpenAI / Gemini / Ollama API，以及标准 MCP 桥接。
    link: /guide/mcp
  - icon: 🎬
    title: 多轨录屏 & 智能自动运镜（AutoZoom）
    details: 原生支持「屏幕 + 摄像头 + 麦克风」同步录制，实时美颜与人脸居中跟拍，自动采集鼠标点击规划平滑放大关键帧，可选隐私安全快捷键 HUD。
    link: /guide/recording
  - icon: ✂️
    title: 专业多轨时间轴 & 高效快剪
    details: 六轨分层编排，支持 Q/W 修剪首尾、Shift+M 可调界范围标记、Ctrl+Shift+V 批量粘贴属性、时间线原地补录旁白与聚光灯/打码/红框画布直拖标注。
    link: /guide/timeline
  - icon: 📊
    title: 双模式 PPT & 三合一神经 TTS 配音
    details: 支持静态高清与原生动画 PPT 导入、听音按空格卡点录制、Sherpa-ONNX / Kokoro / Edge-TTS 批量将 PPT 备注合成为人声并同步每页时长与字幕。
    link: /guide/audio-subtitles
  - icon: ⚡
    title: 硬件加速导出 & 片段级指纹缓存
    details: 跨平台自动调用 NVENC / QSV / AMF / VideoToolbox 硬件加速，内置 SHA-256 片段指纹缓存，二改字幕或音频跳过未变动画面重编码，支持 I/O 局部试导出。
    link: /guide/export
---

<div class="lf-showcase-header">
  <h2>全新双主题界面一览</h2>
  <p>Camtasia / 剪映风格左侧竖向图标导航栏 + 日间极简（亮色）/ 深曜石（暗色）/ 石板灰三套主题 + 中英双语，100% 本地离线优先。</p>
</div>

<div class="lf-window-frame">
  <div class="lf-window-bar">
    <span class="lf-dot lf-dot-red"></span>
    <span class="lf-dot lf-dot-yellow"></span>
    <span class="lf-dot lf-dot-green"></span>
    <span class="lf-window-title">LouisFlow — 深曜石（暗色）主剪辑工作台</span>
  </div>
  <img src="/screenshots/workspace-dark-zh.png" alt="LouisFlow 深曜石暗色主剪辑工作台" />
</div>

<div class="lf-window-frame">
  <div class="lf-window-bar">
    <span class="lf-dot lf-dot-red"></span>
    <span class="lf-dot lf-dot-yellow"></span>
    <span class="lf-dot lf-dot-green"></span>
    <span class="lf-window-title">LouisFlow — 日间极简（亮色）主剪辑工作台</span>
  </div>
  <img src="/screenshots/workspace-zh.png" alt="LouisFlow 日间极简亮色主剪辑工作台" />
</div>

<div class="lf-gallery-grid">
  <div class="lf-gallery-card">
    <img src="/screenshots/record-studio-zh.png" alt="多轨录屏工作室" />
    <div class="lf-gallery-caption">
      <strong>多路同步录制工作台（Record Studio）</strong>
      <span>支持屏幕 + 摄像头 + 麦克风、实时美颜、人脸居中跟拍、AutoZoom 采集与快捷键 HUD 开关。</span>
    </div>
  </div>
  <div class="lf-gallery-card">
    <img src="/screenshots/settings-faceswap-zh.png" alt="硬件自适应与换脸诊断" />
    <div class="lf-gallery-caption">
      <strong>硬件自适应与离线换脸诊断</strong>
      <span>自动识别 GPU / 显存 / CUDA，智能推荐高配、中配或核显轻量化出镜方案。</span>
    </div>
  </div>
</div>
