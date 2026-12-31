---
layout: home

hero:
  name: "LouisFlow"
  text: "跨平台离线多轨录屏与 PPT 视频工作室"
  tagline: "Tauri v2 (Rust) + React 19 构建，支持 Windows / macOS / Linux：集多轨录屏、智能自动运镜、快捷键 HUD、PPT 剪辑、Whisper 双语字幕、原地补录旁白与内置 AI 对话助手于一体。"
  image:
    src: /logo.png
    alt: LouisFlow 梅花鹿图标
  actions:
    - theme: brand
      text: 下载最新版本（Win / Mac / Linux）
      link: https://github.com/luyongqiang2026-cmd/Louis_flow/releases/latest
    - theme: alt
      text: 快速上手
      link: /guide/getting-started
    - theme: alt
      text: 核心功能
      link: /guide/features
    - theme: alt
      text: GitHub
      link: https://github.com/luyongqiang2026-cmd/Louis_flow

features:
  - icon: 🎬
    title: 多轨录屏 & 智能自动运镜
    details: 原生支持「屏幕 + 摄像头 + 麦克风」同步录制，Windows 端采集鼠标轨迹与点击，自动规划平滑聚焦缩放关键帧（AutoZoom）。
  - icon: ⌨️
    title: 隐私安全快捷键 HUD & 操作音效
    details: 可选开启组合快捷键提示（仅记录 Ctrl/Alt/Win 组合键，无全局钩子、不记录打字内容），内置离线点击/键盘轻音效。
  - icon: ✂️
    title: 高效多轨剪辑体验
    details: 支持 Q/W 修剪到播放头、Shift+M 范围标记、Ctrl+Shift+V 批量粘贴属性、时间线原地补录旁白（自动静音原音轨）。
  - icon: ⚡
    title: 片段级导出指纹缓存
    details: 基于 SHA-256 计算视频片段内容指纹与渲染参数，已接入渲染管线，反复微调音频或字幕时跳过未变动片段重编码。
  - icon: 🤖
    title: Ctrl+K 指令面板 & MCP 桥接
    details: 内置离线自然语言指令解析（Ctrl+K），提供 127.0.0.1:47321 同步返回本地 HTTP 桥接与 stdio MCP 包装脚本。
  - icon: 📊
    title: 双模式 PPT & 离线 Whisper/TTS
    details: 支持静态高清与原生动画 PPT 导出、听音按空格卡点、离线 Whisper 双语字幕对齐、Sherpa-ONNX / Edge-TTS 批量配音与离线照片换脸。
---

<div class="lf-showcase-header">
  <h2>专业非编界面一览</h2>
  <p>四区中性灰暗色工作台，预览即导出，100% 本地离线优先。</p>
</div>

<div class="lf-window-frame">
  <div class="lf-window-bar">
    <span class="lf-dot lf-dot-red"></span>
    <span class="lf-dot lf-dot-yellow"></span>
    <span class="lf-dot lf-dot-green"></span>
    <span class="lf-window-title">LouisFlow — 主剪辑工作台</span>
  </div>
  <img src="/screenshots/workspace-zh.png" alt="LouisFlow 主剪辑工作台" />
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
