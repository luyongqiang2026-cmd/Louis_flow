import { defineConfig } from 'vitepress';

export default defineConfig({
  title: 'LouisFlow',
  description:
    '跨平台离线优先的 PPT 语音视频制作、多轨录屏、AI 智能粗剪与双语字幕工作室（Windows / macOS / Linux）',
  lang: 'zh-CN',
  base: '/Louis_flow/',
  cleanUrls: true,
  appearance: 'dark',
  head: [
    ['link', { rel: 'icon', type: 'image/png', href: '/Louis_flow/logo.png' }],
  ],
  themeConfig: {
    logo: '/logo.png',
    outline: {
      level: [2, 3],
      label: '本页目录',
    },
    docFooter: {
      prev: '上一节',
      next: '下一节',
    },
    nav: [
      { text: '首页', link: '/' },
      { text: '快速上手', link: '/guide/getting-started' },
      { text: '界面操作手册', link: '/guide/workspace' },
      { text: 'AI 智能剪辑', link: '/guide/ai-assistant' },
      { text: 'MCP 工具参考', link: '/guide/mcp' },
      { text: '快捷键 & FAQ', link: '/guide/features' },
      {
        text: '下载 v0.5.0',
        link: 'https://github.com/luyongqiang2026-cmd/Louis_flow/releases/latest',
      },
    ],
    sidebar: [
      {
        text: '快速入门',
        items: [
          { text: '安装与跨平台环境准备', link: '/guide/getting-started' },
        ],
      },
      {
        text: '界面逐项操作手册',
        items: [
          { text: '主工作台：顶栏、媒体库、画布与属性', link: '/guide/workspace' },
          { text: '多轨时间轴与高效快剪', link: '/guide/timeline' },
          { text: '多轨录屏、PPT 演示与卡点录制', link: '/guide/recording' },
          { text: 'AI 配音（TTS）、字幕与引擎设置', link: '/guide/audio-subtitles' },
          { text: '视频导出、指纹缓存与工程管理', link: '/guide/export' },
        ],
      },
      {
        text: 'AI 剪辑与自动化',
        items: [
          { text: 'AI 助手、一键粗剪、双语字幕与 Skill', link: '/guide/ai-assistant' },
          { text: '本地 MCP Server 与 23 个工具参考', link: '/guide/mcp' },
          { text: '全量快捷键速查表与 FAQ', link: '/guide/features' },
        ],
      },
    ],
    socialLinks: [
      { icon: 'github', link: 'https://github.com/luyongqiang2026-cmd/Louis_flow' },
    ],
    search: {
      provider: 'local',
    },
    footer: {
      message: '基于 MIT 协议开源 · Tauri v2 + React 19 + Rust · Windows / macOS / Linux',
      copyright: 'Copyright © 2026 LouisFlow',
    },
  },
});
