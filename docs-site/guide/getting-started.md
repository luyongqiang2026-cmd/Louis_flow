# 安装与跨平台环境准备

**LouisFlow** 基于 **Tauri v2（Rust）+ React 19** 构建，原生支持 **Windows / macOS / Linux**，所有剪辑、录屏、字幕识别、语音合成与渲染导出均以 **本地离线优先** 为设计原则。

## 1. 下载与安装安装包

前往 [GitHub Releases 最新版本](https://github.com/luyongqiang2026-cmd/Louis_flow/releases/latest) 按你的操作系统下载对应安装包：

| 平台 | 推荐安装包 | 首次打开说明 |
| :--- | :--- | :--- |
| **Windows 10 / 11 (x64)** | `LouisFlow_*_x64-setup.exe`（NSIS 安装包）或 `.msi` | 若出现 SmartScreen 提示，点击 **「更多信息 → 仍要运行」**。系统需具备 Microsoft Edge WebView2（Win11 已内置）。 |
| **macOS (Apple Silicon M1–M4)** | `LouisFlow_*_aarch64.dmg` | 拖入 `Applications` 后，因开源版本未购置 Apple 公证签名，若首次提示“已损坏/无法验证开发者”，在终端执行：<br>`xattr -cr /Applications/LouisFlow.app`<br>并在「系统设置 → 隐私与安全性」授予 **屏幕录制 / 摄像头 / 麦克风** 权限。 |
| **Linux (x64)** | `.AppImage`（免安装）或 `.deb`（Ubuntu / Debian） | `.AppImage` 需先执行 `chmod +x LouisFlow_*.AppImage` 后双击或终端运行。 |

::: tip macOS 架构说明
目前仅支持 **Apple Silicon（M1 / M2 / M3 / M4）** 系列 Mac，不再提供 Intel x64 安装包。点击左上角苹果图标 ` → 关于本机` 即可确认芯片型号。
:::

## 2. 首次启动后的引擎配置（应用内一键完成）

打开 LouisFlow 后，点击顶栏右上角的 **「引擎设置（齿轮图标）」**（若未检测到 FFmpeg，顶栏会以黄色徽章提示「缺少 FFmpeg」）：

1. **FFmpeg（必选，负责转码与 MP4 导出）**：
   - 在 **FFmpeg 引擎** 页签点击 **「一键下载便携版 FFmpeg」**，或手动指定本机已有的 `ffmpeg` 路径。
2. **whisper.cpp 离线语音（推荐，负责自动字幕与 AI 智能粗剪）**：
   - 切换到 **离线语音** 页签，点击下载 `whisper-cli` 与模型（内置 `hf-mirror` 国内镜像加速，推荐 `ggml-small` 或 `ggml-base` 平衡速度与中英文准确度）。
3. **PPT 导入依赖（按需）**：
   - **Windows**：自动调用本机 Microsoft PowerPoint / WPS（支持静态高清图与原生动画逐页 MP4）。
   - **macOS / Linux**：安装免费的 **LibreOffice** 后自动通过无头模式静默将 `.ppt / .pptx` 转为高清幻灯片。
4. **神经 TTS 配音与离线换脸（按需）**：
   - 在 **TTS 配音工作室** 或 **引擎设置 → 离线换脸** 中一键安装运行环境，硬件会自动识别 GPU / 显存档位。

## 3. 三分钟做出你的第一支视频

### 场景 A：录屏演示教程（屏幕 + 摄像头 + AI 智能粗剪 + 双语字幕）

1. 点击右上角红色 **「录制」**，选择 **屏幕 + 摄像头 + 麦克风** 模式，按需开启 **自动运镜（AutoZoom）** 与 **快捷键 HUD**。
2. 录制完成后，屏幕自动进入 **主画面轨**、摄像头进入 **覆盖轨（画中画）**、人声进入 **配音轨**。
3. 按 `Ctrl+K`（macOS `Cmd+K`）呼出右侧 **AI 剪辑助手**，点击 **「一键智能粗剪」** 自动删去口误重录与冗长气口；不满意随时 `Ctrl+Z` 一步撤回。
4. 接着点击 **「一键双语字幕」** 生成精准对齐的中英双行字幕，并在预览画布实时查看效果。
5. 点击右上角蓝色 **「导出」**，选择 `16:9` 或 `9:16`，硬件加速一键渲染 MP4。

### 场景 B：PPT 知识科普 / 课程视频

1. 在左侧竖向图标栏 **「素材」** 点击 **`+ 导入 PPT / 媒体 ▾`** 选择高清静态或动画 PPT（也可直接将 `.pptx / .pdf` 拖入窗口），幻灯片将自动铺入主画面轨。
2. 切换到左侧 **「音频」** 打开 **PPT 备注 AI 配音 (TTS)**，把每页备注一键合成为自然人声并自动对齐每页时长，**或**导入你录好的完整配音并用 **「智能字幕」** 自动对齐翻页点。
3. 在预览画布上方胶囊栏或左侧 **「标注」** 使用 **聚光灯 / 荧光笔 / 打码 / 红框 / 箭头 / 文本标签** 圈出重点。
4. 按 `Ctrl+S` 保存 `.lflow` 工程并导出成片。

## 4. 开发者从源码本地运行

```bash
# 1. 安装前端依赖（需要 Node.js 22+ 与 pnpm 10+）
pnpm install

# 2. 启动桌面端开发模式（Vite HMR + Rust Tauri v2 后端）
pnpm tauri dev

# 3. 仅编译前端静态资源
pnpm run build

# 4. 打包当前平台的桌面安装包
pnpm tauri build
```
