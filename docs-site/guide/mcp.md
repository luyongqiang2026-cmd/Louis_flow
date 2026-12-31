# 本地 MCP Server 桥接与全量工具参考

LouisFlow 开放了标准 **Model Context Protocol (MCP)** 接口，你可以用外部的 **Claude Code、Antigravity、Cursor、Codex、OpenCode** 等 AI 编程/办公智能体直接读取并实时剪辑你正在打开的 LouisFlow 工程！

> 所有经由 MCP 执行的修改都走前端统一命令总线（`src/lib/commandBus.ts`），**每一步都支持 `Ctrl+Z` 撤销**，且桥接服务仅监听本机回环地址 **`127.0.0.1:47321`**，不暴露到局域网或公网。

---

## 一、如何启用与接入外部 Agent

### 1. 启动本地 MCP 桥接
- **自动启动**：在内置 AI 助手里选择「本地智能体」发起对话时，LouisFlow 会自动启动 `127.0.0.1:47321`。
- **手动启动**：按 `Ctrl+K` → 切换到 **「离线 / MCP」** 页签 → 点击 **「启动」**（绿色指示灯亮起即表示运行中），可点 **「配置」** 一键复制 MCP JSON，也可点 **「导出 Skill」** 将剪辑规范导出到本地磁盘。

### 2. 配置标准 stdio MCP Server（Claude Code / Cursor / Antigravity / Codex）

仓库已内置零依赖 Node.js MCP 包装脚本 `scripts/louisflow-mcp.mjs`（需本机安装 Node.js 18+）：

```json
{
  "mcpServers": {
    "louisflow": {
      "command": "node",
      "args": ["/绝对路径/to/Louis_flow/scripts/louisflow-mcp.mjs"],
      "env": {
        "LOUISFLOW_BRIDGE_URL": "http://127.0.0.1:47321"
      }
    }
  }
}
```

::: tip 多模态画面审阅原生支持
当外部 MCP Agent 调用 `review_frames` 时，`louisflow-mcp.mjs` 会自动将抽取的 JPEG 预览帧封装为标准 MCP `image` 内容块返回，支持视觉能力的 Agent（如 Claude Code / Antigravity / Cursor）可以直接看到时间轴画面！
:::

---

## 二、HTTP 桥接协议说明

如果你希望用自定义脚本（Python / curl / Node）直接驱动 LouisFlow，可直接请求本机 HTTP 接口：

- `GET http://127.0.0.1:47321/health`：健康检查
- `GET http://127.0.0.1:47321/tools`：获取全部 23 个工具的描述与 JSON Schema
- `POST http://127.0.0.1:47321/command`：投递 `{ "tool": "...", "args": { ... } }` 并同步等待前端执行返回真实结果（最长等待 **90 秒**，适配本地 Whisper 语音分析与抽帧）

### curl 调用示例

```bash
# 1. 读取「口播智能粗剪」内置 Skill 规范
curl -X POST http://127.0.0.1:47321/command \
  -H "Content-Type: application/json" \
  -d '{"tool":"get_skill","args":{"topic":"speech-cut"}}'

# 2. 对当前主语音/视频执行声学静音 + Whisper 词级分析
curl -X POST http://127.0.0.1:47321/command \
  -H "Content-Type: application/json" \
  -d '{"tool":"analyze_speech_edits","args":{"runWhisper":true}}'

# 3. 预览切除气口 p1、p3 的效果（只读不改工程）
curl -X POST http://127.0.0.1:47321/command \
  -H "Content-Type: application/json" \
  -d '{"tool":"preview_cuts","args":{"pauseIds":["p1","p3"]}}'

# 4. 跨轨道原子切除并自动前移（支持一次 Ctrl+Z 撤销）
curl -X POST http://127.0.0.1:47321/command \
  -H "Content-Type: application/json" \
  -d '{"tool":"cut_time_ranges","args":{"pauseIds":["p1","p3"]}}'
```

---

## 三、全部 23 个可用工具清单

### 感知、Skill 与智能粗剪 / 双语字幕工具（v0.5.0 新增）

| 工具名 | 参数 | 说明 |
| :--- | :--- | :--- |
| `get_skill` | `{ topic: "speech-cut" \| "bilingual-subtitles" }` | 读取 LouisFlow 内置剪辑/双语字幕规范文档 |
| `get_project_summary` | `{}` | 获取当前工程名称、画幅、时长、各轨片段数量与缓存状态 |
| `get_subtitles` | `{ fromIndex?, limit? }` | 分页读取当前字幕轨全部条目（含 `id`、`startMs`、`endMs`、`text`、`secondaryText`） |
| `analyze_speech_edits` | `{ silenceThresholdDb?, minSilenceMs?, language?, runWhisper? }` | 本地 FFmpeg + Whisper 分析主语音/视频，返回编号词表、气口组、填充词与重录候选 |
| `review_frames` | `{ timesMs: number[], width? }` | 按需抽取最多 9 帧紧凑 JPEG 供多模态模型核验画面演示状态 |
| `preview_cuts` | `{ ranges?, pauseIds?, wordRanges? }` | 只读干跑预检切除效果，输出删减秒数与 `<250ms` 碎片预警 |
| `cut_time_ranges` | `{ ranges?, pauseIds?, wordRanges? }` | 跨主轨/配音/字幕/覆盖/标注/标记一次性原子涟漪切除（单次 Ctrl+Z 撤销） |
| `set_subtitles_from_words` | `{ items: [{ fromWord?, toWord?, startMs?, endMs?, text?, secondaryText? }] }` | 按词级索引或时间戳批量生成精准对齐的单语/中英双语字幕 |
| `update_subtitles_text` | `{ updates: [{ id, text?, secondaryText? }] }` | 不改时间戳，原地精准纠错或批量补全双语第二行 `secondaryText` |

### 常规时间轴编辑工具

| 工具名 | 参数 | 说明 |
| :--- | :--- | :--- |
| `seek` | `{ timeMs }` | 将播放头定位到指定毫秒位置 |
| `split_at_playhead` | `{}` | 在播放头处分割当前选中片段 |
| `trim_start` / `trim_end` | `{}` | 修剪选中片段开头（`Q`）或结尾（`W`）至播放头 |
| `set_aspect_ratio` | `{ aspectRatio: "16:9"\|"9:16"\|"4:3"\|"3:4" }` | 切换工程画幅比例与分辨率 |
| `auto_zoom` | `{}` | 基于录屏点击轨迹为主画面自动规划平滑聚焦缩放关键帧 |
| `add_subtitle` | `{ text, secondaryText?, durationMs? }` | 在播放头位置新增单条单语/双语字幕 |
| `add_marker` | `{ timeMs?, label? }` | 添加时间轴点标记 |
| `add_range_marker` | `{ startMs?, endMs?, label? }` | 添加时间轴范围标记 |
| `clear_markers` | `{}` | 清空所有标记 |
| `set_export_range` | `{ inMs, outMs }` | 设置局部试导出入点与出点 |
| `clear_export_range` | `{}` | 清除局部导出区间 |
| `undo` / `redo` | `{}` | 撤销 / 重做上一步时间轴编辑 |
