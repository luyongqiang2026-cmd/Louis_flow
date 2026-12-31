use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::oneshot;

use crate::agent_bridge;

/**
 * 内置 AI 对话引擎（双轨架构：官方本地智能体 CLI + OpenAI 兼容大模型 API）
 *
 * 合规与隐私边界：
 * - 本地智能体模式仅直接启动用户本机已安装的官方原版 CLI（agy / claude / codex / gemini），
 *   绝不读取、提取或转发任何 OAuth 凭证或订阅 Token。
 * - 所有时间轴操作均通过本地 MCP 桥接（127.0.0.1:47321）或前端命令总线执行，天然支持 Ctrl+Z 撤销。
 */

const EMBEDDED_MCP_SCRIPT: &str = include_str!("../../scripts/louisflow-mcp.mjs");

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAgentInfo {
    pub id: String,
    pub name: String,
    pub command: String,
    pub found: bool,
    pub resolved_path: Option<String>,
    pub version: Option<String>,
    pub supports_mcp: bool,
    pub note_zh: String,
    pub note_en: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAgentSendRequest {
    pub request_id: String,
    pub agent_id: String,
    pub prompt: String,
    pub conversation_id: Option<String>,
    pub model: Option<String>,
    pub custom_path: Option<String>,
    pub project_context: String,
    pub skill_instructions: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAgentTurnResult {
    pub ok: bool,
    pub reply: String,
    pub conversation_id: Option<String>,
    pub error: Option<String>,
    pub mcp_attached: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AiChatStreamEvent {
    request_id: String,
    delta: Option<String>,
    tool_name: Option<String>,
    conversation_id: Option<String>,
    done: bool,
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmChatRequest {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub messages: Vec<Value>,
    pub tools: Option<Vec<Value>>,
    pub temperature: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmToolCall {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmChatResponse {
    pub content: String,
    pub reasoning: Option<String>,
    pub tool_calls: Vec<LlmToolCall>,
    pub model: String,
}

fn active_cancels() -> &'static Mutex<HashMap<String, oneshot::Sender<()>>> {
    static MAP: OnceLock<Mutex<HashMap<String, oneshot::Sender<()>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn cancel_local_agent_turn(request_id: &str) -> bool {
    let tx = active_cancels()
        .lock()
        .ok()
        .and_then(|mut map| map.remove(request_id));
    if let Some(sender) = tx {
        let _ = sender.send(());
        true
    } else {
        false
    }
}

pub fn cancel_all_turns() {
    if let Ok(mut map) = active_cancels().lock() {
        for (_, tx) in map.drain() {
            let _ = tx.send(());
        }
    }
}

fn apply_no_window(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = cmd;
    }
}

fn apply_no_window_std(cmd: &mut std::process::Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = cmd;
    }
}

fn candidate_search_dirs() -> Vec<PathBuf> {
    let mut dirs_list = Vec::new();
    if let Some(path_os) = std::env::var_os("PATH") {
        dirs_list.extend(std::env::split_paths(&path_os));
    }
    if let Some(home) = dirs::home_dir() {
        dirs_list.push(home.join(".local").join("bin"));
        dirs_list.push(home.join(".cargo").join("bin"));
        dirs_list.push(home.join(".antigravity").join("bin"));
        dirs_list.push(home.join(".opencode").join("bin"));
        dirs_list.push(home.join(".npm-global").join("bin"));
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            dirs_list.push(PathBuf::from(&appdata).join("npm"));
        }
        if let Ok(local_appdata) = std::env::var("LOCALAPPDATA") {
            let base = PathBuf::from(&local_appdata);
            dirs_list.push(base.join("Programs").join("Antigravity").join("bin"));
            dirs_list.push(base.join("Programs").join("antigravity-cli"));
            dirs_list.push(base.join("Microsoft").join("WinGet").join("Links"));
            dirs_list.push(base.join("pnpm"));
        }
    }
    dirs_list
}

fn resolve_executable(bin: &str) -> Option<PathBuf> {
    let trimmed = bin.trim();
    if trimmed.is_empty() {
        return None;
    }
    let direct = PathBuf::from(trimmed);
    if direct.is_file() {
        return Some(direct);
    }

    #[cfg(target_os = "windows")]
    let exts: &[&str] = &[".exe", ".cmd", ".bat", ""];
    #[cfg(not(target_os = "windows"))]
    let exts: &[&str] = &[""];

    for dir in candidate_search_dirs() {
        for ext in exts {
            let candidate = if ext.is_empty() || trimmed.to_lowercase().ends_with(ext) {
                dir.join(trimmed)
            } else {
                dir.join(format!("{trimmed}{ext}"))
            };
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// CLI `--version` 探测结果（带超时与耗时统计，防止个别包装脚本卡住整个检测流程）
struct VersionProbe {
    version: Option<String>,
    probe_ms: u64,
    exit_ok: bool,
}

fn probe_cli_version(path: &Path) -> VersionProbe {
    use std::io::Read;

    let start = std::time::Instant::now();
    let mut cmd = std::process::Command::new(path);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    apply_no_window_std(&mut cmd);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => {
            return VersionProbe {
                version: None,
                probe_ms: start.elapsed().as_millis() as u64,
                exit_ok: false,
            }
        }
    };

    // 最多等待 5 秒，超时立即杀掉子进程，避免阻塞依赖扫描
    let deadline = start + Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                let mut out = Vec::new();
                let mut err = Vec::new();
                if let Some(mut so) = child.stdout.take() {
                    let _ = so.read_to_end(&mut out);
                }
                if let Some(mut se) = child.stderr.take() {
                    let _ = se.read_to_end(&mut err);
                }
                let combined = if !out.is_empty() {
                    String::from_utf8_lossy(&out).to_string()
                } else {
                    String::from_utf8_lossy(&err).to_string()
                };
                let version = combined
                    .lines()
                    .map(str::trim)
                    .find(|line| !line.is_empty())
                    .map(|line| line.chars().take(64).collect());
                return VersionProbe {
                    version,
                    probe_ms: start.elapsed().as_millis() as u64,
                    exit_ok: true,
                };
            }
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return VersionProbe {
                        version: None,
                        probe_ms: start.elapsed().as_millis() as u64,
                        exit_ok: false,
                    };
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(_) => {
                let _ = child.kill();
                return VersionProbe {
                    version: None,
                    probe_ms: start.elapsed().as_millis() as u64,
                    exit_ok: false,
                };
            }
        }
    }
}

/// 扫描本机已安装的官方本地智能体 CLI（Antigravity / Claude Code / Codex / OpenCode / Gemini CLI）
pub fn detect_local_agents() -> Vec<LocalAgentInfo> {
    let specs: &[(&str, &str, &str, bool, &str, &str)] = &[
        (
            "agy",
            "Antigravity CLI",
            "agy",
            true,
            "官方无头流式模式（stream-json），合规复用本机登录态，支持多轮续聊",
            "Official headless stream-json mode, reuses local sign-in compliantly",
        ),
        (
            "claude",
            "Claude Code",
            "claude",
            true,
            "官方流式 CLI，自动挂载 LouisFlow 本地 MCP 服务实时操控时间轴",
            "Official streaming CLI with auto-attached LouisFlow local MCP server",
        ),
        (
            "codex",
            "Codex CLI",
            "codex",
            false,
            "官方 codex exec --json 流式调用，支持多轮上下文与结构化剪辑指令",
            "Official codex exec --json streaming with multi-turn thread resume",
        ),
        (
            "opencode",
            "OpenCode CLI",
            "opencode",
            false,
            "官方 opencode run --format json 流式调用，支持 --session 多轮续聊与多模型切换",
            "Official opencode run --format json streaming with --session resume",
        ),
        (
            "gemini",
            "Gemini CLI",
            "gemini",
            false,
            "官方 Gemini CLI 命令行调用，支持结构化剪辑指令自动执行",
            "Official Gemini CLI invocation with structured timeline actions",
        ),
    ];

    specs
        .iter()
        .map(|(id, name, bin, supports_mcp, note_zh, note_en)| {
            let resolved = resolve_executable(bin);
            let version = resolved.as_deref().and_then(|p| probe_cli_version(p).version);
            LocalAgentInfo {
                id: (*id).to_string(),
                name: (*name).to_string(),
                command: (*bin).to_string(),
                found: resolved.is_some(),
                resolved_path: resolved.map(|p| p.to_string_lossy().to_string()),
                version,
                supports_mcp: *supports_mcp,
                note_zh: (*note_zh).to_string(),
                note_en: (*note_en).to_string(),
            }
        })
        .collect()
}

/// 本地 CLI 环境体检项（不读取任何账号凭证，仅检查二进制可用性、版本响应耗时并给出安装/登录指引）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentHealthItem {
    pub id: String,
    pub name: String,
    pub command: String,
    pub found: bool,
    pub resolved_path: Option<String>,
    pub version: Option<String>,
    pub probe_ms: u64,
    pub ok: bool,
    pub status_zh: String,
    pub status_en: String,
    pub install_cmd: String,
    pub login_hint_zh: String,
    pub login_hint_en: String,
}

/// 一键体检本机 5 个本地智能体 CLI 的可执行状态与响应延迟
pub fn check_local_agents_health() -> Vec<AgentHealthItem> {
    // (id, 名称, 可执行命令, 安装命令或官方获取方式, 中文登录指引, 英文登录指引)
    let specs: &[(&str, &str, &str, &str, &str, &str)] = &[
        (
            "agy",
            "Antigravity CLI",
            "agy",
            "Install Google Antigravity (ensure agy is on PATH)",
            "在终端运行 agy 并按提示完成登录",
            "Run `agy` in a terminal and follow the sign-in prompt",
        ),
        (
            "claude",
            "Claude Code",
            "claude",
            "npm install -g @anthropic-ai/claude-code",
            "在终端运行 claude 后按提示登录 Anthropic 账号",
            "Run `claude` in a terminal to sign in with your Anthropic account",
        ),
        (
            "codex",
            "Codex CLI",
            "codex",
            "npm install -g @openai/codex",
            "在终端运行 codex login 登录（或配置 OPENAI_API_KEY）",
            "Run `codex login` in a terminal (or set OPENAI_API_KEY)",
        ),
        (
            "opencode",
            "OpenCode CLI",
            "opencode",
            "npm install -g opencode-ai",
            "在终端运行 opencode auth login 配置模型服务密钥",
            "Run `opencode auth login` in a terminal to configure provider keys",
        ),
        (
            "gemini",
            "Gemini CLI",
            "gemini",
            "npm install -g @google/gemini-cli",
            "在终端运行 gemini，首次启动按提示登录 Google 账号",
            "Run `gemini` in a terminal and sign in with your Google account on first launch",
        ),
    ];

    specs
        .iter()
        .map(|(id, name, bin, install_cmd, login_zh, login_en)| {
            let resolved = resolve_executable(bin);
            let found = resolved.is_some();
            let probe = resolved.as_deref().map(probe_cli_version);
            let probe_ms = probe.as_ref().map(|p| p.probe_ms).unwrap_or(0);
            let exit_ok = probe.as_ref().map(|p| p.exit_ok).unwrap_or(false);
            let version = probe.and_then(|p| p.version);
            let ok = found && exit_ok;
            let (status_zh, status_en) = if !found {
                (
                    format!("未检测到 {bin}（不在 PATH 中）"),
                    format!("{bin} not found on PATH"),
                )
            } else if !ok {
                if probe_ms >= 4900 {
                    (
                        format!("命令响应超时（{probe_ms}ms），可能卡在加载或网络初始化"),
                        format!("Command timed out ({probe_ms}ms) — may be hanging on startup"),
                    )
                } else {
                    (
                        format!("找到程序但 --version 执行异常（{probe_ms}ms）"),
                        format!("Found binary but --version failed ({probe_ms}ms)"),
                    )
                }
            } else {
                (
                    format!("可用 · 版本探测耗时 {probe_ms}ms"),
                    format!("Ready · probed in {probe_ms}ms"),
                )
            };

            AgentHealthItem {
                id: (*id).to_string(),
                name: (*name).to_string(),
                command: (*bin).to_string(),
                found,
                resolved_path: resolved.map(|p| p.to_string_lossy().to_string()),
                version,
                probe_ms,
                ok,
                status_zh,
                status_en,
                install_cmd: (*install_cmd).to_string(),
                login_hint_zh: (*login_zh).to_string(),
                login_hint_en: (*login_en).to_string(),
            }
        })
        .collect()
}

/// 将内置 scripts/louisflow-mcp.mjs 释放到本机应用数据目录，并生成临时 MCP 配置文件（若本机已安装 node）
fn ensure_mcp_config_file(bridge_endpoint: &str) -> Option<PathBuf> {
    let node_path = resolve_executable("node")?;
    let base_dir = dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("LouisFlow")
        .join("mcp");
    std::fs::create_dir_all(&base_dir).ok()?;

    let script_path = base_dir.join("louisflow-mcp.mjs");
    let need_write = std::fs::read_to_string(&script_path)
        .map(|existing| existing != EMBEDDED_MCP_SCRIPT)
        .unwrap_or(true);
    if need_write {
        std::fs::write(&script_path, EMBEDDED_MCP_SCRIPT).ok()?;
    }

    let config_path = base_dir.join("mcp-config.json");
    let config_json = json!({
        "mcpServers": {
            "louisflow": {
                "command": node_path.to_string_lossy(),
                "args": [script_path.to_string_lossy()],
                "env": {
                    "LOUISFLOW_BRIDGE_URL": bridge_endpoint
                }
            }
        }
    });
    std::fs::write(
        &config_path,
        serde_json::to_string_pretty(&config_json).ok()?,
    )
    .ok()?;
    Some(config_path)
}

fn build_augmented_prompt(
    user_prompt: &str,
    project_context: &str,
    skill_instructions: Option<&str>,
    mcp_attached: bool,
) -> String {
    let mcp_note = if mcp_attached {
        "LouisFlow MCP tools are attached. Prefer calling them directly when editing the timeline (including get_skill, analyze_speech_edits, review_frames, preview_cuts, cut_time_ranges, set_subtitles_from_words, update_subtitles_text); if MCP is unavailable, emit a ```louisflow-actions``` JSON block as fallback."
    } else {
        "When the user asks to edit the LouisFlow timeline, append a single fenced ```louisflow-actions``` JSON array block at the end of your reply so LouisFlow executes the actions immediately."
    };

    let skill_section = skill_instructions
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("\n\n[Active LouisFlow Local Skill]\n{s}\n"))
        .unwrap_or_default();

    format!(
        "[LouisFlow Assistant Context]\n\
Current project state: {project_context}\n\
{mcp_note}\n\
Available action tools for ```louisflow-actions```:\n\
- cut_time_ranges: {{\"ranges\"?: [{{\"startMs\": number, \"endMs\": number}}], \"pauseIds\"?: string[], \"wordRanges\"?: [{{\"from\": number, \"to\": number}}]}}\n\
- set_subtitles_from_words: {{\"items\": [{{\"fromWord\"?: number, \"toWord\"?: number, \"startMs\"?: number, \"endMs\"?: number, \"text\"?: string, \"secondaryText\"?: string}}]}}\n\
- update_subtitles_text: {{\"updates\": [{{\"id\": string, \"text\"?: string, \"secondaryText\"?: string}}]}}\n\
- add_marker: {{\"timeMs\"?: number, \"label\"?: string}}\n\
- add_range_marker: {{\"startMs\"?: number, \"endMs\"?: number, \"label\"?: string}}\n\
- clear_markers: {{}}\n\
- set_export_range: {{\"inMs\": number, \"outMs\": number}}\n\
- clear_export_range: {{}}\n\
- split_at_playhead: {{}}\n\
- trim_start: {{}} / trim_end: {{}}\n\
- seek: {{\"timeMs\": number}}\n\
- set_aspect_ratio: {{\"aspectRatio\": \"16:9\"|\"9:16\"|\"4:3\"|\"3:4\"}}\n\
- auto_zoom: {{}}\n\
- add_subtitle: {{\"text\": string, \"durationMs\"?: number}}\n\
- undo: {{}} / redo: {{}}\n\
- get_project_summary: {{}} / get_subtitles: {{}}{skill_section}\n\
Keep replies concise and in the user's language.\n\n\
User message:\n{user_prompt}"
    )
}

fn emit_stream(app: &AppHandle, event: AiChatStreamEvent) {
    let _ = app.emit("ai-chat-stream", &event);
}

/// 解析各主流 CLI 的 NDJSON 流事件并提取增量文本、工具名称与会话 ID
fn parse_cli_json_line(
    agent_id: &str,
    line: &str,
    conv_id: &mut Option<String>,
    acc_reply: &mut String,
) -> (Option<String>, Option<String>, Option<String>) {
    let Ok(val) = serde_json::from_str::<Value>(line) else {
        // 非 JSON 纯文本输出（如部分 CLI 的直接文本回退）
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            let chunk = if acc_reply.is_empty() {
                trimmed.to_string()
            } else {
                format!("\n{trimmed}")
            };
            acc_reply.push_str(&chunk);
            return (Some(chunk), None, None);
        }
        return (None, None, None);
    };

    match agent_id {
        "agy" => {
            if let Some(cid) = val.get("conversation_id").and_then(Value::as_str) {
                if !cid.is_empty() {
                    *conv_id = Some(cid.to_string());
                }
            }
            match val.get("event").and_then(Value::as_str) {
                Some("step_update") => {
                    if let Some(step) = val.get("step_update") {
                        if let Some(cid) = step.get("conversation_id").and_then(Value::as_str) {
                            if !cid.is_empty() {
                                *conv_id = Some(cid.to_string());
                            }
                        }
                        if let Some(tool) = step.get("tool_name").and_then(Value::as_str) {
                            return (None, Some(tool.to_string()), None);
                        }
                        if let Some(delta) = step.get("text_delta").and_then(Value::as_str) {
                            if !delta.is_empty() {
                                acc_reply.push_str(delta);
                                return (Some(delta.to_string()), None, None);
                            }
                        }
                    }
                }
                Some("result") => {
                    if let Some(res) = val.get("result") {
                        if let Some(cid) = res.get("conversation_id").and_then(Value::as_str) {
                            if !cid.is_empty() {
                                *conv_id = Some(cid.to_string());
                            }
                        }
                        if let Some(err) = res.get("error").and_then(Value::as_str) {
                            if !err.is_empty() {
                                return (None, None, Some(err.to_string()));
                            }
                        }
                        if acc_reply.is_empty() {
                            if let Some(resp) = res.get("response").and_then(Value::as_str) {
                                acc_reply.push_str(resp);
                                return (Some(resp.to_string()), None, None);
                            }
                        }
                    }
                }
                _ => {}
            }
            (None, None, None)
        }
        "claude" => {
            if let Some(sid) = val.get("session_id").and_then(Value::as_str) {
                if !sid.is_empty() {
                    *conv_id = Some(sid.to_string());
                }
            }
            match val.get("type").and_then(Value::as_str) {
                Some("stream_event") => {
                    if let Some(delta) = val.pointer("/event/delta/text").and_then(Value::as_str) {
                        if !delta.is_empty() {
                            acc_reply.push_str(delta);
                            return (Some(delta.to_string()), None, None);
                        }
                    }
                    if let Some(tool) = val
                        .pointer("/event/content_block/name")
                        .and_then(Value::as_str)
                    {
                        return (None, Some(tool.to_string()), None);
                    }
                }
                Some("assistant") => {
                    if let Some(blocks) = val.pointer("/message/content").and_then(Value::as_array)
                    {
                        for b in blocks {
                            if b.get("type").and_then(Value::as_str) == Some("tool_use") {
                                if let Some(name) = b.get("name").and_then(Value::as_str) {
                                    return (None, Some(name.to_string()), None);
                                }
                            }
                            if acc_reply.is_empty()
                                && b.get("type").and_then(Value::as_str) == Some("text")
                            {
                                if let Some(text) = b.get("text").and_then(Value::as_str) {
                                    acc_reply.push_str(text);
                                    return (Some(text.to_string()), None, None);
                                }
                            }
                        }
                    }
                }
                Some("result") => {
                    if val.get("is_error").and_then(Value::as_bool) == Some(true) {
                        let err = val
                            .get("result")
                            .and_then(Value::as_str)
                            .unwrap_or("Claude Code execution error")
                            .to_string();
                        return (None, None, Some(err));
                    }
                    if acc_reply.is_empty() {
                        if let Some(resp) = val.get("result").and_then(Value::as_str) {
                            acc_reply.push_str(resp);
                            return (Some(resp.to_string()), None, None);
                        }
                    }
                }
                _ => {}
            }
            (None, None, None)
        }
        "codex" => {
            if let Some(tid) = val.get("thread_id").and_then(Value::as_str) {
                if !tid.is_empty() {
                    *conv_id = Some(tid.to_string());
                }
            }
            match val.get("type").and_then(Value::as_str) {
                Some("item.completed") => {
                    let item_type = val
                        .pointer("/item/type")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if item_type == "agent_message" || item_type == "message" {
                        if let Some(text) = val.pointer("/item/text").and_then(Value::as_str) {
                            if !text.is_empty() {
                                let chunk = if acc_reply.is_empty() {
                                    text.to_string()
                                } else {
                                    format!("\n{text}")
                                };
                                acc_reply.push_str(&chunk);
                                return (Some(chunk), None, None);
                            }
                        }
                    } else if item_type == "command_execution" || item_type == "mcp_tool_call" {
                        let label = val
                            .pointer("/item/tool")
                            .or_else(|| val.pointer("/item/command"))
                            .and_then(Value::as_str)
                            .unwrap_or(item_type);
                        return (None, Some(label.to_string()), None);
                    }
                }
                Some("error") | Some("turn.failed") => {
                    let err = val
                        .get("message")
                        .or_else(|| val.pointer("/error/message"))
                        .and_then(Value::as_str)
                        .unwrap_or("Codex execution failed")
                        .to_string();
                    return (None, None, Some(err));
                }
                _ => {}
            }
            (None, None, None)
        }
        "opencode" => {
            if let Some(sid) = val
                .get("sessionID")
                .or_else(|| val.pointer("/part/sessionID"))
                .and_then(Value::as_str)
            {
                if !sid.is_empty() {
                    *conv_id = Some(sid.to_string());
                }
            }
            match val.get("type").and_then(Value::as_str) {
                Some("text") => {
                    if let Some(text) = val
                        .pointer("/part/text")
                        .or_else(|| val.get("text"))
                        .and_then(Value::as_str)
                    {
                        if !text.is_empty() {
                            let chunk = if acc_reply.is_empty() {
                                text.to_string()
                            } else {
                                format!("\n\n{text}")
                            };
                            acc_reply.push_str(&chunk);
                            return (Some(chunk), None, None);
                        }
                    }
                }
                Some("tool_use") => {
                    if let Some(tool) = val.pointer("/part/tool").and_then(Value::as_str) {
                        return (None, Some(tool.to_string()), None);
                    }
                }
                Some("error") => {
                    let err = val
                        .get("message")
                        .or_else(|| val.pointer("/error/data/message"))
                        .or_else(|| val.pointer("/error/name"))
                        .and_then(Value::as_str)
                        .unwrap_or("OpenCode execution failed")
                        .to_string();
                    return (None, None, Some(err));
                }
                _ => {}
            }
            (None, None, None)
        }
        _ => {
            // gemini CLI 或其他通用 stream-json 格式
            if let Some(sid) = val.get("session_id").and_then(Value::as_str) {
                if !sid.is_empty() {
                    *conv_id = Some(sid.to_string());
                }
            }
            if let Some(delta) = val
                .get("content")
                .or_else(|| val.get("text"))
                .or_else(|| val.get("response"))
                .and_then(Value::as_str)
            {
                if val.get("role").and_then(Value::as_str) != Some("user") && !delta.is_empty() {
                    acc_reply.push_str(delta);
                    return (Some(delta.to_string()), None, None);
                }
            }
            if let Some(tool) = val.get("tool_name").and_then(Value::as_str) {
                return (None, Some(tool.to_string()), None);
            }
            (None, None, None)
        }
    }
}

/// 调用本机官方智能体 CLI 完成一轮流式对话
pub async fn send_local_agent_turn(
    app: AppHandle,
    req: LocalAgentSendRequest,
) -> LocalAgentTurnResult {
    // 自动拉起本地 MCP HTTP 桥接（127.0.0.1:47321），便于具备 MCP 能力的智能体直接操控时间轴
    let bridge_status = if agent_bridge::get_status().running {
        agent_bridge::get_status()
    } else {
        agent_bridge::start(app.clone(), agent_bridge::DEFAULT_BRIDGE_PORT)
            .unwrap_or_else(|_| agent_bridge::get_status())
    };

    let bin_name = match req.agent_id.as_str() {
        "agy" => "agy",
        "claude" => "claude",
        "codex" => "codex",
        "opencode" => "opencode",
        "gemini" => "gemini",
        other => other,
    };

    let resolved = req
        .custom_path
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .and_then(resolve_executable)
        .or_else(|| resolve_executable(bin_name));

    let Some(exe_path) = resolved else {
        let msg = format!(
            "未在本机找到 `{bin_name}` 可执行文件。请先安装对应官方 CLI 并完成一次终端登录，或在下方指定路径。"
        );
        emit_stream(
            &app,
            AiChatStreamEvent {
                request_id: req.request_id.clone(),
                delta: None,
                tool_name: None,
                conversation_id: req.conversation_id.clone(),
                done: true,
                error: Some(msg.clone()),
            },
        );
        return LocalAgentTurnResult {
            ok: false,
            reply: String::new(),
            conversation_id: req.conversation_id,
            error: Some(msg),
            mcp_attached: false,
        };
    };

    let mcp_config = if req.agent_id == "claude" && bridge_status.running {
        ensure_mcp_config_file(&bridge_status.endpoint)
    } else {
        None
    };
    let mcp_attached = mcp_config.is_some();

    let augmented_prompt = build_augmented_prompt(
        &req.prompt,
        &req.project_context,
        req.skill_instructions.as_deref(),
        mcp_attached,
    );

    let mut cmd = Command::new(&exe_path);
    apply_no_window(&mut cmd);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let stdin_payload: String;

    match req.agent_id.as_str() {
        "agy" => {
            cmd.args([
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
            ]);
            if let Some(cid) = req
                .conversation_id
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                cmd.args(["--conversation", cid]);
            }
            if let Some(model) = req.model.as_deref().filter(|s| !s.trim().is_empty()) {
                cmd.args(["--model", model]);
            }
            stdin_payload = format!(
                "{}\n",
                json!({
                    "event": "user",
                    "message": { "content": augmented_prompt }
                })
            );
        }
        "claude" => {
            cmd.args([
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
            ]);
            if let Some(cid) = req
                .conversation_id
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                cmd.args(["--resume", cid]);
            }
            if let Some(model) = req.model.as_deref().filter(|s| !s.trim().is_empty()) {
                cmd.args(["--model", model]);
            }
            if let Some(cfg) = &mcp_config {
                cmd.arg("--mcp-config").arg(cfg);
            }
            stdin_payload = augmented_prompt;
        }
        "codex" => {
            if let Some(cid) = req
                .conversation_id
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                cmd.args(["exec", "resume", cid, "--json", "--skip-git-repo-check"]);
            } else {
                cmd.args(["exec", "--json", "--skip-git-repo-check"]);
            }
            if let Some(model) = req.model.as_deref().filter(|s| !s.trim().is_empty()) {
                cmd.args(["-m", model]);
            }
            cmd.arg("-");
            stdin_payload = augmented_prompt;
        }
        "opencode" => {
            cmd.args(["run", "--format", "json"]);
            if let Some(cid) = req
                .conversation_id
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                cmd.args(["--session", cid]);
            }
            if let Some(model) = req.model.as_deref().filter(|s| !s.trim().is_empty()) {
                cmd.args(["--model", model]);
            }
            stdin_payload = augmented_prompt;
        }
        _ => {
            cmd.args(["--output-format", "stream-json"]);
            if let Some(model) = req.model.as_deref().filter(|s| !s.trim().is_empty()) {
                cmd.args(["-m", model]);
            }
            stdin_payload = augmented_prompt;
        }
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let msg = format!("启动本地智能体进程失败（{}）：{e}", exe_path.display());
            emit_stream(
                &app,
                AiChatStreamEvent {
                    request_id: req.request_id.clone(),
                    delta: None,
                    tool_name: None,
                    conversation_id: req.conversation_id.clone(),
                    done: true,
                    error: Some(msg.clone()),
                },
            );
            return LocalAgentTurnResult {
                ok: false,
                reply: String::new(),
                conversation_id: req.conversation_id,
                error: Some(msg),
                mcp_attached,
            };
        }
    };

    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(stdin_payload.as_bytes()).await;
        let _ = stdin.flush().await;
        drop(stdin);
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let stderr_handle = tokio::spawn(async move {
        let mut buf = String::new();
        if let Some(err_pipe) = stderr {
            let mut reader = BufReader::new(err_pipe).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if !buf.is_empty() {
                    buf.push('\n');
                }
                buf.push_str(&line);
                if buf.len() > 4000 {
                    break;
                }
            }
        }
        buf
    });

    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    if let Ok(mut map) = active_cancels().lock() {
        map.insert(req.request_id.clone(), cancel_tx);
    }

    let mut conv_id = req.conversation_id.clone();
    let mut acc_reply = String::new();
    let mut stream_err: Option<String> = None;
    let mut cancelled = false;

    if let Some(out_pipe) = stdout {
        let mut lines = BufReader::new(out_pipe).lines();
        loop {
            tokio::select! {
                _ = &mut cancel_rx => {
                    cancelled = true;
                    let _ = child.kill().await;
                    break;
                }
                next = lines.next_line() => {
                    match next {
                        Ok(Some(line)) => {
                            let trimmed = line.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            let (delta, tool_name, err) =
                                parse_cli_json_line(&req.agent_id, trimmed, &mut conv_id, &mut acc_reply);
                            if let Some(e) = err {
                                stream_err = Some(e);
                            }
                            if delta.is_some() || tool_name.is_some() {
                                emit_stream(
                                    &app,
                                    AiChatStreamEvent {
                                        request_id: req.request_id.clone(),
                                        delta,
                                        tool_name,
                                        conversation_id: conv_id.clone(),
                                        done: false,
                                        error: None,
                                    },
                                );
                            }
                        }
                        Ok(None) => break,
                        Err(e) => {
                            stream_err = Some(format!("读取输出流失败：{e}"));
                            break;
                        }
                    }
                }
            }
        }
    }

    if let Ok(mut map) = active_cancels().lock() {
        map.remove(&req.request_id);
    }

    let status = child.wait().await.ok();
    let stderr_text = stderr_handle.await.unwrap_or_default();

    let final_error = if cancelled {
        Some("已手动停止本次回复".to_string())
    } else if let Some(err) = stream_err {
        Some(err)
    } else if !status.map(|s| s.success()).unwrap_or(false) && acc_reply.trim().is_empty() {
        let detail = stderr_text.trim();
        if detail.is_empty() {
            Some(format!(
                "`{bin_name}` 进程异常退出（请确认已在终端完成登录认证）"
            ))
        } else {
            Some(detail.chars().take(600).collect())
        }
    } else {
        None
    };

    emit_stream(
        &app,
        AiChatStreamEvent {
            request_id: req.request_id.clone(),
            delta: None,
            tool_name: None,
            conversation_id: conv_id.clone(),
            done: true,
            error: final_error.clone(),
        },
    );

    LocalAgentTurnResult {
        ok: final_error.is_none(),
        reply: acc_reply.trim().to_string(),
        conversation_id: conv_id,
        error: final_error,
        mcp_attached,
    }
}

/// 调用 OpenAI 兼容大模型 API（支持 DeepSeek / OpenAI / Gemini OpenAI 端点 / 本地 Ollama 等，含原生 Function Calling）
pub async fn send_llm_api_chat(req: LlmChatRequest) -> Result<LlmChatResponse, String> {
    let base = req.base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("API Base URL 不能为空".to_string());
    }
    let model = req.model.trim();
    if model.is_empty() {
        return Err("请填写模型名称".to_string());
    }

    let endpoint = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    };

    let mut payload = json!({
        "model": model,
        "messages": req.messages,
        "temperature": req.temperature.unwrap_or(0.3),
    });

    if let Some(tools) = req.tools {
        if !tools.is_empty() {
            payload["tools"] = Value::Array(tools);
            payload["tool_choice"] = Value::String("auto".to_string());
        }
    }

    let client = reqwest::Client::builder()
        .user_agent("LouisFlow/0.4.0")
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败：{e}"))?;

    let mut builder = client.post(&endpoint).json(&payload);
    let key = req.api_key.trim();
    if !key.is_empty() {
        builder = builder.bearer_auth(key);
    }

    let resp = builder
        .send()
        .await
        .map_err(|e| format!("请求大模型接口失败（{endpoint}）：{e}"))?;

    let status = resp.status();
    let body_text = resp
        .text()
        .await
        .map_err(|e| format!("读取响应体失败：{e}"))?;

    if !status.is_success() {
        let preview: String = body_text.chars().take(400).collect();
        return Err(format!("接口返回 HTTP {}：{}", status.as_u16(), preview));
    }

    let parsed: Value =
        serde_json::from_str(&body_text).map_err(|e| format!("解析 JSON 响应失败：{e}"))?;

    let msg = parsed
        .pointer("/choices/0/message")
        .ok_or_else(|| "模型未返回 choices[0].message".to_string())?;

    let content = match msg.get("content") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|p| p.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join(""),
        _ => String::new(),
    };

    let reasoning = msg
        .get("reasoning_content")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string());

    let mut tool_calls = Vec::new();
    if let Some(arr) = msg.get("tool_calls").and_then(Value::as_array) {
        for item in arr {
            let id = item
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let name = item
                .pointer("/function/name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let arguments = item
                .pointer("/function/arguments")
                .and_then(Value::as_str)
                .unwrap_or("{}")
                .to_string();
            if !name.is_empty() {
                tool_calls.push(LlmToolCall {
                    id,
                    name,
                    arguments,
                });
            }
        }
    }

    let used_model = parsed
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or(model)
        .to_string();

    Ok(LlmChatResponse {
        content,
        reasoning,
        tool_calls,
        model: used_model,
    })
}
