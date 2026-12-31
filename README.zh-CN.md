<p align="center">
  <img src="public/logo.png" width="112" alt="LouisFlow Logo">
</p>

<h1 align="center">LouisFlow</h1>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong> | <a href="https://luyongqiang2026-cmd.github.io/Louis_flow/"><strong>在线文档站 (GitHub Pages)</strong></a>
</p>

<p align="center">
  <strong>v0.5.5</strong> · 基于 <strong>Tauri v2（Rust）+ React 19 + TypeScript + Tailwind CSS v4</strong> 构建的跨平台（<strong>Windows / macOS / Linux</strong>）本地离线桌面视频剪辑与多路录制工作室。
</p>

<p align="center">
  专为知识类口播、软件演示与 <strong>PPT + 配音 + 封面</strong> 视频制作而设计，采用专业非编中性灰暗色界面（支持 <strong>中文 / English</strong> 一键切换）。
</p>

![LouisFlow 主编辑工作区（中文界面）](docs/screenshots/workspace-zh.png)

---

## 界面截图

### 主编辑工作区
专业非编四区布局：左侧素材库（PPT 画面 / 语音与 BGM / 封面图）、中央实时合成预览舞台、右侧上下文属性检查器（含人像框、描边与离线照片换脸）、底部五轨非线性时间轴。

![主编辑工作区](docs/screenshots/workspace-zh.png)

### 多路同步录制工作台（Record Studio）
支持「录屏 + 摄像头 + 麦克风」「仅录摄像头口播（`9:16` / `3:4` / `1:1` / `16:9`）」「仅录屏 + 麦克风」三种模式，集成实时 Canvas 美颜、离线人脸居中跟拍、按硬件自动推荐的实时出镜方案（`真实镜头 + 轻量美颜` / `虚拟形象（无显卡负担）` / `换脸虚拟摄像头`）与 3 秒倒计时自动最小化。

![多路同步录制工作台](docs/screenshots/record-studio-zh.png)

### 换脸与硬件自适应诊断（Face Swap & GPU）
自动检测本机显卡型号、显存大小、NVIDIA CUDA 支持、本地 Python / FaceFusion CLI 与已安装的虚拟摄像头工具（Deep-Live-Cam / OBS / NVIDIA Broadcast / VTube Studio），按配置自动给出 `高配 / 中配 / 核显轻量化` 档位建议。

![换脸与硬件设置](docs/screenshots/settings-faceswap-zh.png)

---

## 核心功能

### 1. 多路同步录制工作台（Record Studio）
- **免驱动采集**：基于 Windows WebView2 原生 `getDisplayMedia` + `getUserMedia`，无需手动配置驱动名，兼容所有物理摄像头及第三方虚拟摄像头（OBS / NVIDIA Broadcast / Deep-Live-Cam / VTube Studio 等）。
- **三种录制模式**：
  - `录屏 + 摄像头 + 麦克风`（录屏铺主轨、摄像头自动铺覆盖轨人像框、麦克风独立人声轨）
  - `仅录摄像头口播`（支持横屏直接裁切为 `9:16` / `3:4` / `1:1` 竖屏口播）
  - `仅录屏 + 麦克风`（纯软件演示与代码教学）
- **实时轻量美颜**：纯本地 Canvas 管线实时渲染（预览与录出 MP4 同步生效），内置 `关闭 / 自然美颜 / 柔光提亮` 预设与 `磨皮 / 提亮 / 暖光` 实时微调。
- **离线人脸居中跟拍**：优先调用 WebView2 `FaceDetector`，不支持时自动降级为 YCbCr 肤色聚类 + 死区防抖 + EMA 平滑算法，保证人像稳稳居中不出画。
- **3 秒倒计时自动最小化**：录屏模式下开始录制自动收起主窗口，直接操作目标共享窗口；停止录制后自动调用本地 FFmpeg 转为恒定帧率 MP4 + 48kHz WAV 并铺上对应轨道。

### 2. 硬件自适应：离线照片换脸 + 实时出镜方案
- **自动硬件分档（`faceswap_engine.rs`）**：通过 `nvidia-smi` / PowerShell CIM 检测显卡、显存与 CUDA 状态并自动推荐：
  - **高配（NVIDIA 独显 ≥ 8 GB 显存）**：支持实时换脸虚拟摄像头（`Live VCam`，配合 Deep-Live-Cam / OBS Virtual Camera）+ GPU 高速离线照片换脸。
  - **中配（4–8 GB 显存）**：推荐录完后走 GPU 离线照片换脸，录制时用轻量美颜或实时虚拟形象（`Live Avatar`）。
  - **核显 / 纯 CPU**：默认推荐轻量美颜或零显卡负担的 2D 动态虚拟形象，短片段亦可选 CPU 离线换脸。
- **一键离线照片换脸**：在右侧属性面板中选中任意视频或摄像头覆盖轨片段，上传目标人脸照片即可调用本地 FaceFusion / InsightFace（自动选择 `CUDAExecutionProvider` / `DmlExecutionProvider` / `CPUExecutionProvider`），生成后无损替换当前片段素材。

### 3. 摄像头圆形 / 圆角人像框（预览与导出一致）
- 覆盖轨支持 `矩形` / `圆角框` / `圆形头像` 三种形状、圆角弧度、彩色描边宽度以及一键「讲师圆形预设」。
- 导出时由 Rust 后端实时生成抗锯齿 `.pgm` 灰度蒙版与 `.pam` RGBA 描边环，通过 FFmpeg `alphamerge` + `overlay` 高速合成，预览与成片严格一致。

### 4. PPT 双模式导入与听音卡点
- **高清静态快剪**：调用 Windows PowerPoint COM 无窗口导出高清 PNG，同时纯 Rust 解析 `.pptx` 文本与演讲者备注（无 PowerPoint 时支持图片序列导入）。
- **原生动画 PPT**：逐页保留母版与原生动画/切换效果导出 MP4，播完后通过 `tpad=stop_mode=clone` 自动末帧定格对齐语音时长。
- **听音按空格卡点录制台**：支持「内置画面快录」与「联动 PowerPoint 窗口放映」，边听配音边按 `Space` 记录翻页时间点并一键写入主轨道。

### 5. 智能语音字幕与多轨非线性剪辑
- **离线字幕与自动对齐**：支持一键下载 `whisper.cpp` 与中英双语量化模型，结合本地 TF-IDF + 单调动态规划（DP）估算长音频 PPT 翻页点；可选配 Vertex AI / Gemini / OpenAI 兼容接口做语义增强。
- **多轨时间轴**：
  - **主画面轨**：拖拽排序、边缘调时长、6 种页间转场（`xfade` 无音画漂移）、4 种 Ken Burns 运镜。
  - **覆盖轨**：Logo 水印 / 人像画中画，支持九宫格预设、缩放、透明度、形状描边与一键铺满全片。
  - **字幕轨**：实时叠加预览、拖动定位与样式统改，导出自动生成 UTF-8 BOM `.ass` 硬烧录。
  - **配音轨 & BGM 轨**：纯 Rust（`symphonia`）波形可视化、指针分割、入出点裁切、淡入淡出、**BGM 人声自动闪避**（`sidechaincompress`）。
- **画幅与高质量导出**：支持 `16:9` / `4:3` / `3:4` / `9:16` / 自定义分辨率、首页封面片头与 MP4 缩略图元数据（`attached_pic`）、硬件编码自动优选（NVENC / QSV / AMF）并在不可用时自动回退 `libx264`。
- **中英文双语界面**：顶栏一键切换 `中文 / EN`，状态持久化至 `localStorage`。
- **无损工程文件（`.lflow`）**：完整保存/恢复多轨时间轴与参数，不修改原始素材。

---

## 环境与依赖版本

### 运行与构建环境

| 组件 | 要求 / 当前版本 | 说明 |
| :--- | :--- | :--- |
| 操作系统 | Windows 10 / 11 (x64) · macOS · Linux | Windows 需内置 Edge WebView2；macOS 使用 WKWebView；Linux 使用 WebKitGTK |
| Node.js / pnpm | Node.js `20+` / pnpm `9+` | 前端构建与 Tauri CLI 调度 |
| Rust 工具链 | Rust stable（Edition `2021`） | 编译 Tauri v2 原生后端 |
| **FFmpeg** | **FFmpeg 6.x / 7.x / 8.x / 9.1** | 已实测兼容 **`ffmpeg-9.1-essentials_build`**（已移除废弃的 `-vsync` 与 `-filter_complex_script`） |
| PowerPoint（可选） | Microsoft PowerPoint (Windows) | 仅原生导出 `.pptx/.ppt` 时需要 |
| whisper.cpp（可选） | 应用内设置一键下载 | 离线语音识别生成字幕与翻页对齐 |
| FaceFusion（可选） | 本地 Python CLI（`facefusion`） | 离线照片换脸引擎（支持 CUDA / DirectML / CPU） |

### 核心包版本清单

- **前端（`package.json`）**
  - `react` `^19.1.0` / `react-dom` `^19.1.0`
  - `typescript` `^5.8.3` / `vite` `^6.3.5` / `tailwindcss` `^4.1.8`
  - `zustand` `^5.0.5` / `lucide-react` `^0.511.0`
  - `@tauri-apps/api` `^2.9.0` / `@tauri-apps/cli` `^2.9.0`
  - `@tauri-apps/plugin-dialog` `^2.4.0` / `@tauri-apps/plugin-fs` `^2.4.0`
- **后端（`src-tauri/Cargo.toml`）**
  - `tauri` `2`（启用 `protocol-asset`） / `tauri-plugin-dialog` `2` / `tauri-plugin-fs` `2`
  - `tokio` `1` / `serde` `1` / `serde_json` `1` / `thiserror` `2`
  - `symphonia` `0.5`（MP3 / WAV / AAC / M4A / FLAC / OGG 波形解码）
  - `zip` `2` / `quick-xml` `0.37`（纯 Rust 解析 `.pptx` 文本与备注）
  - `reqwest` `0.12`（`rustls-tls`） / `ring` `0.17` / `tempfile` `3` / `dirs` `6` / `chrono` `0.4`

---

## 项目目录与关键文件

```text
LouisFlow/
├── README.md                          # 英文默认说明文档
├── README.zh-CN.md                    # 简体中文说明文档
├── docs/
│   └── screenshots/                   # 中英文界面高清截图（*-en.png / *-zh.png）
├── package.json                       # 前端依赖与脚本
├── src/
│   ├── App.tsx                        # 主四区布局、全局快捷键与弹窗编排
│   ├── index.css                      # 中性灰非编视觉系统与精密滑块样式
│   ├── types/project.ts               # .lflow 工程数据结构、录制/覆盖轨与换脸类型
│   ├── store/useProjectStore.ts       # Zustand 状态管理、撤销重做与片段素材替换
│   ├── hooks/usePlaybackEngine.ts     # 音画同步实时播放引擎
│   ├── lib/
│   │   ├── i18n.ts                    # 中英文双语状态与术语映射
│   │   ├── faceTracker.ts             # 离线人脸居中跟拍与平滑裁切算法
│   │   ├── alignment.ts               # 本地 TF-IDF + DP 语音翻页对齐
│   │   ├── tauri.ts                   # 前后端 Tauri Command 桥接封装
│   │   └── time.ts                    # 时间码格式化与轨道区间计算
│   └── components/
│       ├── TopToolbar.tsx             # 顶栏（新建/打开/保存/撤销/语言/设置/录制/导出）
│       ├── MediaBin.tsx               # 左侧素材库（PPT/图片/视频/配音/BGM/封面）
│       ├── PreviewCanvas.tsx          # 中央实时合成预览舞台与播控条
│       ├── InspectorPanel.tsx         # 右侧上下文属性检查器（人像框/描边/离线换脸）
│       ├── Timeline.tsx               # 底部五轨非线性时间轴与转场浮窗
│       ├── WaveformView.tsx           # 音频波形可视化组件
│       ├── RecordStudioModal.tsx      # 多路录制台（美颜/虚拟形象/虚拟摄像头/人脸居中）
│       ├── CueStudioModal.tsx         # 听音按空格卡点录制台
│       ├── AiAlignModal.tsx           # Whisper 字幕与智能翻页对齐弹窗
│       ├── ExportModal.tsx            # 视频导出参数与进度弹窗
│       └── SettingsModal.tsx          # FFmpeg / Whisper / 云端模型 / 换脸与硬件配置弹窗
└── src-tauri/
    ├── Cargo.toml                     # Rust 后端依赖声明
    ├── tauri.conf.json                # Tauri v2 窗口与 Windows 安装包配置
    ├── capabilities/default.json      # 窗口最小化/还原、对话框与文件系统权限
    └── src/
        ├── lib.rs                     # Tauri 命令注册入口
        ├── models.rs                  # 前后端共享序列化模型
        ├── record_engine.rs           # 录制分片落盘与 FFmpeg CFR MP4 转码入轨
        ├── render_engine.rs           # FFmpeg 多轨滤镜图编译、蒙版合成与导出
        ├── faceswap_engine.rs         # GPU/显存探测、硬件分档与离线 FaceFusion 调度
        ├── ppt_engine.rs              # PowerPoint COM 导出与 PPTX 文本解析
        ├── audio_engine.rs            # Symphonia 音频时长与波形峰值分析
        ├── asr_engine.rs              # whisper.cpp 调用与云端/本地语义对齐
        ├── cue_engine.rs              # PowerPoint 放映窗口同步卡点控制
        ├── deps_manager.rs            # FFmpeg / ffprobe / Whisper 依赖探测与下载
        ├── project_store.rs           # .lflow 工程读写与本地媒体导入
        ├── gcp_auth.rs                # Google Cloud 认证辅助
        └── error.rs                   # 统一错误类型定义
```

---

## 开发与打包

```powershell
# 1. 安装前端依赖
pnpm install

# 2. 启动桌面端开发模式（前端热更新 + Rust 后端编译）
pnpm tauri dev

# 3. 单独校验前端 TypeScript 与 Vite 构建
npm run build

# 4. 运行 Rust 后端单元测试
cargo test --manifest-path src-tauri/Cargo.toml --lib

# 5. 构建 Windows 安装包（NSIS / MSI）
pnpm tauri build
```

---

## v0.2.0 新增特性

- **Windows 鼠标采集 & 智能自动运镜（AutoZoom）**：录屏期间记录归一化指针坐标与点击上升沿（`pointer_tracker.rs`），自动规划平滑缩放关键帧（`autoZoom.ts`），丢弃停止录制前的最后一次点击。
- **隐私安全组合快捷键 HUD**：在录屏面板提供可选开关（默认关闭，`keyboard_hints.rs` / `KeyHintHud.tsx`），不安装 `WH_KEYBOARD_LL` 全局钩子、不记录普通打字内容，仅展示 `Ctrl / Alt / Win` 组合键。
- **高效时间轴剪辑**：`Q` / `W` 一键修剪开头/结尾到播放头、`Shift+M` 范围标记、`Ctrl+Shift+C/V` 选择性 **粘贴属性**（支持批量应用到整条轨道）、时间线原地 **补录旁白**（自动静音原音轨防串音）。
- **片段级 SHA-256 导出缓存**：缓存层（`export_cache.rs`）已接入 `render_engine.rs` 渲染管线，导出弹窗实时显示缓存段数、占用空间并支持一键清理。
- **内置 `Ctrl+K` AI 指令面板 & 本地 MCP 桥接**：统一命令总线（`commandBus.ts`）驱动离线自然语言指令、支持同步返回结果的 `127.0.0.1:47321` 本地桥接（`agent_bridge.rs`）及零依赖 stdio 包装脚本（`scripts/louisflow-mcp.mjs`）。
- **离线操作音效**：新增程序化合成的鼠标点击声（`click`）与柔和键盘轻敲声（`type`）。
- **VitePress 在线文档站 & 全新透明背景梅花鹿 Logo**：[luyongqiang2026-cmd.github.io/Louis_flow](https://luyongqiang2026-cmd.github.io/Louis_flow/)。

---

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Space` | 播放 / 暂停（卡点录制台内为推进下一页/动画） |
| `S` / `Ctrl + B` | 在播放指针处分割选中片段（主画面 / 音频 / 覆盖轨 / 字幕） |
| `Q` / `W` | 修剪选中片段开头 / 结尾至播放头 |
| `M` / `Shift + M` | 添加点标记 / 范围标记 |
| `I` / `O` | 设置局部试导出入点 / 出点 |
| `Ctrl + Shift + C` / `V` | 复制片段属性 / 打开粘贴属性弹窗 |
| `Ctrl + K` | 打开内置 AI 快捷指令面板与 MCP 桥接控制 |
| `Ctrl + D` | 复制选中的主画面片段 |
| `Ctrl + S` | 保存 `.lflow` 工程 |
| `Ctrl + Z` / `Ctrl + Y` | 撤销 / 重做 |
| `Ctrl + =` / `Ctrl + -` | 放大 / 缩小时间轴（轨道区亦支持 `Ctrl + 滚轮`） |
| `Delete` / `Backspace` | 删除选中片段 |
| `Home` | 回到开头 |

---

## 致谢（Acknowledgements）

- 本项目的自动运镜规划（AutoZoom）、隐私安全快捷键提示、范围标记、选择性粘贴属性、原地补录旁白、片段级导出缓存与本地 MCP 桥接等设计灵感参考了开源项目 **[DogSC](https://github.com/laogou717/dogsc)**（MIT 协议，macOS 端），并基于 Rust + TypeScript 面向 Windows 平台独立实现。
