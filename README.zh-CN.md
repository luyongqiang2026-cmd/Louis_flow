<p align="center">
  <img src="public/logo.png" width="112" alt="LouisFlow Logo">
</p>

<h1 align="center">LouisFlow</h1>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong> | <a href="https://luyongqiang2026-cmd.github.io/Louis_flow/"><strong>在线文档站 (GitHub Pages)</strong></a>
</p>

<p align="center">
  <strong>v0.6.2+</strong> · 基于 <strong>Tauri v2（Rust）+ React 19 + TypeScript + Tailwind CSS v4</strong> 构建的跨平台（<strong>Windows / macOS Apple Silicon / Linux</strong>）本地离线桌面视频剪辑与多路录制工作室。
</p>

<p align="center">
  专为知识口播、软件演示与 <strong>PPT + 配音 + 独立封面</strong> 视频制作打造，采用 <strong>Camtasia / 剪映风格左侧竖向图标导航栏</strong>，内置 <strong>日间极简（亮色）/ 柔和石板灰 / 深曜石（暗色）</strong> 三套主题与 <strong>中文 / English</strong> 一键切换。
</p>

![LouisFlow 深曜石暗色主工作区（中文界面）](docs/screenshots/workspace-dark-zh.png)

---

## 界面截图

### 主编辑工作区 — 双主题对比（深曜石暗色 & 日间极简亮色）
全新左侧双栏导航：**`58px` 竖向图标栏**（`素材 / 音频 / 标注 / 包装 / AI 工具 / 个人库`）+ 清爽专属内容区、`1280px` 单行不折行顶栏、中心锚点可直拖文本标签的实时预览舞台、含交互音效库与 3D 透视的右侧属性面板、支持跨轨道框选批量删除的底部**六轨**时间轴。

![深曜石暗色主工作区](docs/screenshots/workspace-dark-zh.png)

![日间极简亮色主工作区](docs/screenshots/workspace-zh.png)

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
- **六轨时间轴**：
  - **主画面轨**：拖拽排序、边缘调时长、跨轨道矩形框选多选、甩镜/闪白/故障风等转场、Ken Burns 运镜与严格单调曲线变速。
  - **覆盖轨**：Logo 水印 / 人像画中画 / 透明名片条与关注弹窗，支持九宫格预设、缩放、透明度、形状描边与一键铺满全片。
  - **打码 / 标注轨**：聚光灯、荧光笔、隐私模糊、红框、动态箭头与中心锚点可直拖文本标签（双击编辑）。
  - **字幕轨**：实时叠加预览、卡拉 OK / 胶囊 / 霓虹等样式预设、双语 `secondaryText`、拖动定位，导出自动烧录 UTF-8 BOM `.ass`。
  - **配音轨 & BGM 轨**：纯 Rust（`symphonia`）波形可视化、交互式音量包络曲线、指针分割、入出点裁切、淡入淡出与 **BGM 人声自动闪避**。
- **画幅与高质量导出**：支持 `16:9` / `4:3` / `3:4` / `9:16` / 自定义分辨率、独立封面工坊 PNG（`16:9` / `4:3` / `9:16`）、硬件编码自动优选（NVENC / QSV / AMF / VideoToolbox）并在不可用时自动回退 `libx264`。
- **中英文双语界面**：顶栏一键切换 `中文 / EN`，状态持久化至 `localStorage`。
- **无损工程文件（`.lflow`）**：完整保存/恢复多轨时间轴与参数，不修改原始素材。

---

## 环境与依赖版本

### 运行与构建环境

| 组件 | 要求 / 当前版本 | 说明 |
| :--- | :--- | :--- |
| 操作系统 | Windows 10 / 11 (x64) · macOS Apple Silicon (M1–M4) · Linux (x64) | Windows 需内置 Edge WebView2；macOS 使用 WKWebView；Linux 使用 WebKitGTK |
| Node.js / pnpm | Node.js `20+` / pnpm `9+` | 前端构建与 Tauri CLI 调度 |
| Rust 工具链 | Rust stable（Edition `2021`） | 编译 Tauri v2 原生后端 |
| **FFmpeg** | **FFmpeg 6.x / 7.x / 8.x / 9.1** | 已实测兼容 **`ffmpeg-9.1-essentials_build`**（已移除废弃的 `-vsync` 与 `-filter_complex_script`） |
| PowerPoint（可选） | Microsoft PowerPoint (Windows) | 仅原生导出 `.pptx/.ppt` 时需要（macOS/Linux 使用 LibreOffice） |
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
├── docs-site/                         # VitePress 在线文档站（GitHub Pages）
├── package.json                       # 前端依赖与脚本
├── src/
│   ├── App.tsx                        # 主布局、全局快捷键、拖放遮罩与弹窗编排
│   ├── index.css                      # 日间极简 / 柔和石板灰 / 深曜石三套主题令牌
│   ├── types/project.ts               # .lflow 工程数据结构、录制/覆盖轨与换脸类型
│   ├── store/useProjectStore.ts       # Zustand 状态管理、撤销重做与跨轨道多选
│   ├── hooks/usePlaybackEngine.ts     # 音画同步实时播放引擎
│   ├── lib/
│   │   ├── i18n.ts                    # 中英文双语状态与术语映射
│   │   ├── theme.ts                   # 日间极简 / 石板灰 / 深曜石主题状态
│   │   ├── multiSelection.ts          # 跨轨道矩形框选算法
│   │   ├── faceTracker.ts             # 离线人脸居中跟拍与平滑裁切算法
│   │   ├── alignment.ts               # 本地 TF-IDF + DP 语音翻页对齐
│   │   ├── tauri.ts                   # 前后端 Tauri Command 桥接封装
│   │   └── time.ts                    # 时间码格式化与轨道区间计算
│   └── components/
│       ├── TopToolbar.tsx             # 单行顶栏（文件/撤销/主题/AI/录制/导出）
│       ├── MediaBin.tsx               # 左侧竖向图标导航栏 + 6 大面板（含个人库）
│       ├── PreviewCanvas.tsx          # 中央实时合成预览、胶囊标注栏与播控条
│       ├── CanvasOverlayHandles.tsx   # 中心锚点直拖叠加层与行内文本编辑
│       ├── InspectorPanel.tsx         # 右侧属性检查器（音效库/3D 透视/画中画）
│       ├── Timeline.tsx               # 底部六轨非线性时间轴与跨轨道框选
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

## 近期重要更新（v0.6.x）

- **全新双主题工作室界面**：新增 **日间极简（亮色）**（珍珠灰 `#EEF0F4` 舞台 / 纯白卡片 / `#2563EB` 皇家蓝主色）与 **深曜石（暗色）**（`#0A0C10` 舞台 / `#12151D` 面板 / `#6366F1` 电光靛紫主色），保留柔和石板灰；顶栏在 `1280px` 宽下全单行不折行，补齐全仓亮/暗色映射（含右侧「交互音效库」）。
- **Camtasia / 剪映风格左侧竖向图标导航栏**：左侧改为 `58px` 图标导航栏（**素材 / 音频 / 标注 / 包装 / AI 工具 / 个人库**）+ `250px` 专属内容区，支持全窗口拖拽导入虚线高亮遮罩，并新增跨工程复用的 **个人素材库**（`LouisFlow/library/`）。
- **精简默认预制与修复文本标签拖拽**：移除旧版预制贴纸/底图、内置合成轻音效与片头/片尾模板（保留透明名片条与关注/订阅弹窗）；统一 `CanvasOverlayHandles` 为中心锚点，支持画布直接点拖与双击行内编辑文字。
- **时间轴跨轨道矩形框选（`v0.6.1`）**：在任意轨道空白区按住左键拖拽可同时命中 6 条轨道内片段，支持原子批量删除与单步 `Ctrl+Z` 撤销。
- **编辑与自动生成能力大升级（`v0.6.0`）**：交互式贝塞尔曲线编辑器、音频音量包络、严格单调曲线变速、HTML 动效卡片导出 MP4、甩镜/闪白/故障转场、卡拉 OK 字幕、脚本一键成片、智能 B-Roll 推荐、高光切片识别与独立封面工坊（`16:9` / `4:3` / `9:16`）。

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
| `Ctrl + Z` / `Ctrl + Y` | 撤销 / 重做（支持单步撤销批量删除与 AI 修改） |
| `Ctrl + =` / `Ctrl + -` | 放大 / 缩小时间轴（轨道区亦支持 `Ctrl + 滚轮`） |
| `Delete` / `Backspace` | 删除选中片段（支持跨轨道矩形框选批量删除） |
| `Esc` | 取消跨轨道多选，或关闭当前弹窗 |
| `Home` | 回到开头 |

---

## 致谢（Acknowledgements）

- 本项目的自动运镜规划（AutoZoom）、隐私安全快捷键提示、范围标记、选择性粘贴属性、原地补录旁白、片段级导出缓存与本地 MCP 桥接等设计灵感参考了开源项目 **[DogSC](https://github.com/laogou717/dogsc)**（MIT 协议，macOS 端），并基于 Rust + TypeScript 跨平台独立实现。
