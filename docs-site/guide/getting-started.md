# 快速上手与环境准备

LouisFlow 是一款面向 **Windows 10 / 11（x64）** 的本地离线优先桌面视频编辑与多轨录屏工具。

## 系统与工具要求

| 组件 | 要求 | 说明 |
| :--- | :--- | :--- |
| 操作系统 | Windows 10 / 11 (x64) | 需要 Microsoft Edge WebView2 |
| Node.js / pnpm | Node.js `20+` / pnpm `9+` | 前端构建与 Tauri CLI |
| Rust Toolchain | Rust stable (Edition 2021) | 编译 Tauri v2 原生后端 |
| FFmpeg | 6.x / 7.x / 8.x / 9.x | 音视频转码与渲染导出（支持应用内一键下载） |
| whisper.cpp（可选） | 应用内一键下载 | 离线语音识别字幕与 PPT 对齐 |
| FaceFusion（可选） | 本地 Python CLI | 离线照片换脸（CUDA / DirectML / CPU） |

## 从源码构建运行

```powershell
# 1. 安装前端依赖
pnpm install

# 2. 启动桌面端开发模式（Vite HMR + Rust 后端）
pnpm tauri dev

# 3. 构建生产前端产物
pnpm run build

# 4. 打包 Windows 安装程序（NSIS / MSI）
pnpm tauri build
```

## 第一次使用流程

1. 点击右上角 **「录制」**，选择 `屏幕 + 摄像头 + 麦克风` 模式。
2. 录制完成后会自动将屏幕放入主轨、摄像头放入画中画覆盖轨、麦克风放入人声轨，并自动根据鼠标点击生成 **智能聚焦缩放（AutoZoom）** 关键帧。
3. 使用时间轴工具栏的 **麦克风「补录」** 按钮，可对着画面在播放头处原地补录旁白。
4. 按 `Ctrl+K` 打开快捷指令面板，或点击右上角 **「导出」** 渲染 MP4 视频。
