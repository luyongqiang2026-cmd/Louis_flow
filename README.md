# LouisFlow — PPT 语音视频自动制作与多轨剪辑软件

基于 **Tauri v2（Rust）+ React 19 + TypeScript + Tailwind v4** 构建的本地桌面非线性视频剪辑工具，专为将 **PPT + 语音 + 封面图** 快速制作并精修为高清 MP4 视频而设计。

## 核心功能

- **PPT 双模式导入**
  - **静态高清快剪**：调用 Windows PowerPoint COM 无窗口导出高清 PNG，同时纯 Rust 解析 `.pptx` 正文与演讲者备注（无 PowerPoint 时支持 PDF 兜底或直接导入图片序列）。
  - **原生动画 PPT**：逐页保留母版与全部原生动画/切换效果，导出为独立 MP4 片段；播完后在时间轴和导出的 MP4 中自动通过 `tpad=stop_mode=clone` 无缝定格末帧对齐语音时长。
- **听音按空格卡点录制台**
  - 支持「内置画面快录」与「联动 PowerPoint 窗口放映」双模式，边听配音边按 `Space` 实时推进动画/翻页，一键将实测停留时长写入主轨道。
- **语音自动对齐与中英离线字幕**
  - 支持多段配音按自然顺序 1 对 1 自动贴合各页 PPT。
  - 内置 **`whisper.cpp`** 运行时与双档中英混合量化模型预设（`Large V3 Turbo Q5_0` 高精主力、`Small Q5_1` 极速轻量）一键下载。
  - **纯本地中英双语 TF-IDF + 单调动态规划（DP）** 自动估算长音频翻页点，零本地大模型算力负担；同时支持选填 **Google Cloud Vertex AI (API Key)** / **Gemini AI Studio** / **OpenAI 兼容接口** 做语义对齐增强与一键连通测试。
- **多轨非线性剪辑与实时预览**
  - **主画面轨**：拖拽排序、右边缘调时长、6 种页间转场（无音画漂移）、4 种柔和 **Ken Burns 运镜**（缓慢推进/拉远/左移/右移）。
  - **覆盖轨**：叠加 Logo 水印或外部视频画中画，支持九宫格位置预设、缩放、透明度、起止时长与一键铺满整片。
  - **字幕轨**：实时叠加预览、拖动平移、双击/右侧面板改字调样式、导出时自动生成 UTF-8 BOM `.ass` 硬烧录。
  - **配音轨 & BGM 轨**：纯 Rust（`symphonia`）波形峰值显示、指针处分割、入出点裁切、淡入淡出、**BGM 人声自动闪避**（`sidechaincompress`）。
- **封面与高质量导出**
  - 封面支持片头停留展示（0~5s 可调 + 转场）或仅写入 MP4 封面元数据缩略图（`attached_pic`）。
  - 支持 16:9 横屏 / 9:16 竖屏 / 自定义分辨率、硬件编码器自动优选（NVENC / QuickSync QSV / AMF）并在失败时自动回退 `libx264`。
- **无损工程文件（`.lflow`）**：保存/打开完整时间轴与编辑参数，不破坏原始素材。

## 开发与打包

```powershell
# 安装前端依赖
pnpm install

# 启动桌面端开发模式
pnpm tauri dev

# 运行后端单元测试
cargo test --manifest-path src-tauri/Cargo.toml --lib

# 构建前端并生成 Windows 安装包（NSIS / MSI）
pnpm tauri build
```

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Space` | 播放 / 暂停（卡点录制台内为推进下一页/动画） |
| `Ctrl + S` | 保存 `.lflow` 工程 |
| `Ctrl + Z` / `Ctrl + Y` | 撤销 / 重做 |
| `Delete` / `Backspace` | 删除选中片段（主画面 / 水印画中画 / 音频 / 字幕） |
| `Home` | 回到开头 |
