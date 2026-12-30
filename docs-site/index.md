---
layout: home

hero:
  name: "LouisFlow"
  text: "Windows 离线多轨录屏与 PPT 视频工作室"
  tagline: "Tauri v2 (Rust) + React 19 构建：集多轨录屏、智能自动运镜、PPT 听音卡点、Whisper 双语字幕、原地补录旁白与 Ctrl+K AI 指令于一体。"
  image:
    src: /screenshots/workspace-zh.png
    alt: LouisFlow 主剪辑工作台
  actions:
    - theme: brand
      text: 快速上手
      link: /guide/getting-started
    - theme: alt
      text: 核心功能
      link: /guide/features
    - theme: alt
      text: GitHub 仓库
      link: https://github.com/luyongqiang2026-cmd/Louis_flow

features:
  - icon: 🎬
    title: 多轨录屏 & 智能自动运镜
    details: 原生支持「屏幕 + 摄像头 + 麦克风」同步录制，Windows 端采集鼠标轨迹与点击，自动规划平滑聚焦缩放关键帧（AutoZoom）。
  - icon: ⌨️
    title: 隐私安全快捷键 HUD & 操作音效
    details: 可选开启组合快捷键提示（仅记录 Ctrl/Alt/Win 组合键，绝不记录普通打字内容），内置离线点击/键盘轻音效。
  - icon: ✂️
    title: 高效多轨剪辑体验
    details: 支持 Q/W 修剪到播放头、Shift+M 范围标记、Ctrl+Shift+V 批量粘贴属性、时间线原地补录旁白（Voiceover Punch-In）。
  - icon: ⚡
    title: 片段级导出指纹缓存
    details: 基于 SHA-256 计算视频片段内容指纹与渲染参数，反复调整音频或字幕时跳过未变动片段重编码，支持一键查看与清理缓存。
  - icon: 🤖
    title: Ctrl+K 指令面板 & MCP 桥接
    details: 内置离线自然语言指令解析（Ctrl+K），并提供 127.0.0.1:47321 本地 HTTP/MCP 桥接服务，轻松接入 Codex、Claude Code 等外部 Agent。
  - icon: 📊
    title: 双模式 PPT & 离线 Whisper/TTS
    details: 支持静态高清与原生动画 PPT 导出、听音按空格卡点、离线 Whisper 双语字幕对齐、Sherpa-ONNX / Edge-TTS 批量配音与离线照片换脸。
---

## 界面预览

<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;margin-top:20px;">
  <img src="/screenshots/workspace-zh.png" alt="主剪辑工作台" style="border-radius:10px;border:1px solid var(--vp-c-divider);" />
  <img src="/screenshots/record-studio-zh.png" alt="多轨录屏工作室" style="border-radius:10px;border:1px solid var(--vp-c-divider);" />
</div>
