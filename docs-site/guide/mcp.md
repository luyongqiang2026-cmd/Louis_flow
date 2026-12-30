# AI 快捷指令与本地 MCP 桥接

LouisFlow 内置统一的时间轴命令总线（`src/lib/commandBus.ts`），所有编辑指令均通过 Zustand Store 执行，天然支持 **`Ctrl+Z` 撤销**。

## 1. 内置 `Ctrl+K` 指令面板

按 `Ctrl+K` 打开指令面板，直接输入中英文自然语言即可离线执行（无需 API Key）：

- `智能聚焦` / `auto zoom`
- `在播放头切开` / `split`
- `修剪开头` / `trim start` / `修剪结尾` / `trim end`
- `区间 5 到 15 秒` / `range 5 to 15s`
- `导出区间 5 到 20 秒` / `export range 5 to 20s`
- `竖屏 9:16` / `横屏 16:9`
- `标记 重点` / `mark key point`
- `加字幕 欢迎观看本期视频` / `subtitle Hello world`
- `撤销` / `undo` / `重做` / `redo`

## 2. 本地 MCP / Agent HTTP 桥接

在 `Ctrl+K` 面板底部点击 **「启动 MCP 桥接」**，LouisFlow 会在本机回环地址 **`http://127.0.0.1:47321`** 启动轻量级桥接服务（仅本机可访问）：

- `GET /health`：健康检查
- `GET /tools`：获取可用时间轴工具清单（JSON Schema 描述）
- `POST /command`：投递结构化指令

### 调用示例

```bash
# 查看工具清单
curl http://127.0.0.1:47321/tools

# 在 10 秒处添加标记
curl -X POST http://127.0.0.1:47321/command \
  -H "Content-Type: application/json" \
  -d '{"tool":"add_marker","args":{"timeMs":10000,"label":"重点演示"}}'

# 切换为 9:16 竖屏
curl -X POST http://127.0.0.1:47321/command \
  -H "Content-Type: application/json" \
  -d '{"tool":"set_aspect_ratio","args":{"aspectRatio":"9:16"}}'
```
