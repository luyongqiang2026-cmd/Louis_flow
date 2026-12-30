import { defineConfig } from 'vitepress';

export default defineConfig({
  title: 'LouisFlow',
  description: 'Windows 本地离线优先的 PPT 语音视频制作、多轨录屏与轻剪辑工作室',
  lang: 'zh-CN',
  base: '/Louis_flow/',
  cleanUrls: true,
  appearance: 'dark',
  head: [
    ['link', { rel: 'icon', type: 'image/png', href: '/Louis_flow/logo.png' }],
  ],
  themeConfig: {
    logo: '/logo.png',
    nav: [
      { text: '首页', link: '/' },
      { text: '快速上手', link: '/guide/getting-started' },
      { text: '核心功能', link: '/guide/features' },
      { text: 'AI 与 MCP 桥接', link: '/guide/mcp' },
      { text: '下载 v0.2.0', link: 'https://github.com/luyongqiang2026-cmd/Louis_flow/releases/latest' },
    ],
    sidebar: [
      {
        text: '使用指南',
        items: [
          { text: '快速上手与环境准备', link: '/guide/getting-started' },
          { text: '核心功能与快捷键', link: '/guide/features' },
          { text: 'AI 快捷指令与 MCP 桥接', link: '/guide/mcp' },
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
      message: '基于 MIT 协议开源 · Tauri v2 + React 19 + Rust',
      copyright: 'Copyright © 2026 LouisFlow',
    },
  },
});
