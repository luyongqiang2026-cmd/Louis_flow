use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

/**
 * 本地 MCP / AI Agent HTTP 桥接服务（参考 DogSC AgentBridgeServer / dogsc-mcp）
 * 仅监听本机回环地址 127.0.0.1:47321，零外部依赖（纯 std::net::TcpListener），
 * 为外部 AI Agent（Codex / Claude Code / Antigravity / scripts/louisflow-mcp.mjs）提供统一入口：
 * - GET  /health   健康检查
 * - GET  /tools    列出可用时间轴编辑工具清单
 * - POST /command  投递 JSON 命令并同步等待前端命令总线返回执行结果（超时 5 秒）
 */

pub const DEFAULT_BRIDGE_PORT: u16 = 47321;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentBridgeStatus {
    pub running: bool,
    pub endpoint: String,
    pub port: u16,
    pub protocol: String,
}

struct BridgeHandle {
    stop_flag: Arc<AtomicBool>,
    join_handle: JoinHandle<()>,
    port: u16,
}

fn state() -> &'static Mutex<Option<BridgeHandle>> {
    static STATE: OnceLock<Mutex<Option<BridgeHandle>>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(None))
}

fn pending_replies() -> &'static Mutex<HashMap<String, mpsc::SyncSender<serde_json::Value>>> {
    static PENDING: OnceLock<Mutex<HashMap<String, mpsc::SyncSender<serde_json::Value>>>> =
        OnceLock::new();
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 由前端命令总线执行完成后回传真实结果，唤醒正在等待的 HTTP 请求
pub fn resolve_command_result(request_id: &str, result: serde_json::Value) -> bool {
    let tx = pending_replies()
        .lock()
        .ok()
        .and_then(|mut map| map.remove(request_id));
    if let Some(sender) = tx {
        sender.send(result).is_ok()
    } else {
        false
    }
}

fn tool_catalog_json() -> String {
    serde_json::json!({
        "protocol": "louisflow-mcp-bridge-v1",
        "tools": [
            { "name": "get_skill", "description": "Read LouisFlow built-in editing skill manual (topic: 'speech-cut' or 'bilingual-subtitles'). Always read before running rough-cut or bilingual subtitling.", "args": { "topic": "string" } },
            { "name": "get_project_summary", "description": "Get structured summary of current project timeline" },
            { "name": "get_subtitles", "description": "Get indexed list of current timeline subtitles (id, startMs, endMs, text, secondaryText)", "args": { "fromIndex": "number?", "limit": "number?" } },
            { "name": "analyze_speech_edits", "description": "Analyze primary voice/video clip with acoustic silence detection and Whisper word timestamps; returns numbered words, pauseGroups, fillerCandidates, repeatCandidates", "args": { "silenceThresholdDb": "number?", "minSilenceMs": "number?", "language": "string?", "runWhisper": "boolean?" } },
            { "name": "preview_cuts", "description": "Read-only dry run of cutting ranges/pauseIds/wordRanges before mutating the timeline", "inputSchema": { "type": "object", "properties": { "ranges": { "type": "array", "items": { "type": "object", "properties": { "startMs": { "type": "number" }, "endMs": { "type": "number" } } } }, "pauseIds": { "type": "array", "items": { "type": "string" } }, "wordRanges": { "type": "array", "items": { "type": "object", "properties": { "from": { "type": "number" }, "to": { "type": "number" } } } } } } },
            { "name": "cut_time_ranges", "description": "Atomically ripple-cut specified time ranges, pauseIds, or wordRanges across main, voice, subtitle, annotation and marker tracks (single Ctrl+Z undo)", "inputSchema": { "type": "object", "properties": { "ranges": { "type": "array", "items": { "type": "object", "properties": { "startMs": { "type": "number" }, "endMs": { "type": "number" } } } }, "pauseIds": { "type": "array", "items": { "type": "string" } }, "wordRanges": { "type": "array", "items": { "type": "object", "properties": { "from": { "type": "number" }, "to": { "type": "number" } } } } } } },
            { "name": "set_subtitles_from_words", "description": "Replace timeline subtitles from word index spans (fromWord..toWord) or ms timestamps with optional bilingual secondaryText", "inputSchema": { "type": "object", "properties": { "items": { "type": "array", "items": { "type": "object", "properties": { "fromWord": { "type": "number" }, "toWord": { "type": "number" }, "startMs": { "type": "number" }, "endMs": { "type": "number" }, "text": { "type": "string" }, "secondaryText": { "type": "string" } } } } }, "required": ["items"] } },
            { "name": "update_subtitles_text", "description": "Surgically polish primary text or add/update bilingual secondaryText on existing subtitle items by id without shifting timings", "inputSchema": { "type": "object", "properties": { "updates": { "type": "array", "items": { "type": "object", "properties": { "id": { "type": "string" }, "text": { "type": "string" }, "secondaryText": { "type": "string" } }, "required": ["id"] } } }, "required": ["updates"] } },
            { "name": "review_frames", "description": "Extract up to 9 compact JPEG frames at specified timeline timesMs so multimodal models can inspect whether a pause contains an active demo", "inputSchema": { "type": "object", "properties": { "timesMs": { "type": "array", "items": { "type": "number" } }, "width": { "type": "number" } }, "required": ["timesMs"] } },
            { "name": "add_marker", "description": "Add a point marker at playhead or specified timeMs", "args": { "timeMs": "number?", "label": "string?" } },
            { "name": "add_range_marker", "description": "Add a range marker", "args": { "startMs": "number?", "endMs": "number?", "label": "string?" } },
            { "name": "clear_markers", "description": "Clear all timeline markers" },
            { "name": "set_export_range", "description": "Set export In/Out range in milliseconds", "args": { "inMs": "number", "outMs": "number" } },
            { "name": "clear_export_range", "description": "Clear export In/Out range" },
            { "name": "split_at_playhead", "description": "Split selected clip at current playhead" },
            { "name": "trim_start", "description": "Trim selected clip start to playhead (Q)" },
            { "name": "trim_end", "description": "Trim selected clip end to playhead (W)" },
            { "name": "seek", "description": "Seek playhead to timeMs", "args": { "timeMs": "number" } },
            { "name": "set_aspect_ratio", "description": "Change canvas aspect ratio (16:9, 9:16, 4:3, 3:4)", "args": { "aspectRatio": "string" } },
            { "name": "auto_zoom", "description": "Generate smooth AutoZoom keyframes on selected clip from recorded clicks" },
            { "name": "add_subtitle", "description": "Add subtitle item at current playhead", "args": { "text": "string", "durationMs": "number?" } },
            { "name": "undo", "description": "Undo last timeline edit" },
            { "name": "redo", "description": "Redo last undone timeline edit" }
        ]
    }).to_string()
}

fn write_http_json(stream: &mut TcpStream, status: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json; charset=utf-8\r\nAccess-Control-Allow-Origin: http://localhost\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn handle_client(mut stream: TcpStream, app: &AppHandle) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let mut buf = vec![0u8; 262_144];
    let n = match stream.read(&mut buf) {
        Ok(n) if n > 0 => n,
        _ => return,
    };
    let req = String::from_utf8_lossy(&buf[..n]);
    let mut lines = req.lines();
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");

    match (method, path) {
        ("GET", "/health") => {
            let body = serde_json::json!({
                "ok": true,
                "app": "LouisFlow",
                "protocol": "louisflow-mcp-bridge-v1",
            })
            .to_string();
            write_http_json(&mut stream, "200 OK", &body);
        }
        ("GET", "/tools") => {
            write_http_json(&mut stream, "200 OK", &tool_catalog_json());
        }
        ("POST", "/command") => {
            let body_str = req.split_once("\r\n\r\n").map(|(_, b)| b).unwrap_or("");
            match serde_json::from_str::<serde_json::Value>(body_str.trim()) {
                Ok(mut cmd) => {
                    let request_id = Uuid::new_v4().to_string();
                    if let Some(obj) = cmd.as_object_mut() {
                        obj.insert(
                            "requestId".to_string(),
                            serde_json::Value::String(request_id.clone()),
                        );
                    }
                    let (tx, rx) = mpsc::sync_channel::<serde_json::Value>(1);
                    if let Ok(mut map) = pending_replies().lock() {
                        map.insert(request_id.clone(), tx);
                    }
                    let _ = app.emit("agent-command", &cmd);

                    // Whisper 词级分析与按需抽帧可能耗时 15-60 秒，放宽至 90 秒超时
                    match rx.recv_timeout(Duration::from_secs(90)) {
                        Ok(reply) => {
                            let body = reply.to_string();
                            write_http_json(&mut stream, "200 OK", &body);
                        }
                        Err(_) => {
                            if let Ok(mut map) = pending_replies().lock() {
                                map.remove(&request_id);
                            }
                            let timeout = serde_json::json!({
                                "ok": false,
                                "error": "Timed out waiting for LouisFlow UI response (90s)"
                            })
                            .to_string();
                            write_http_json(&mut stream, "504 Gateway Timeout", &timeout);
                        }
                    }
                }
                Err(e) => {
                    let err =
                        serde_json::json!({ "ok": false, "error": format!("Invalid JSON: {e}") })
                            .to_string();
                    write_http_json(&mut stream, "400 Bad Request", &err);
                }
            }
        }
        _ => {
            let err = serde_json::json!({ "ok": false, "error": "Not Found" }).to_string();
            write_http_json(&mut stream, "404 Not Found", &err);
        }
    }
}

pub fn get_status() -> AgentBridgeStatus {
    let running_port = state().lock().ok().and_then(|g| g.as_ref().map(|h| h.port));
    match running_port {
        Some(port) => AgentBridgeStatus {
            running: true,
            endpoint: format!("http://127.0.0.1:{port}"),
            port,
            protocol: "louisflow-mcp-bridge-v1".to_string(),
        },
        None => AgentBridgeStatus {
            running: false,
            endpoint: format!("http://127.0.0.1:{DEFAULT_BRIDGE_PORT}"),
            port: DEFAULT_BRIDGE_PORT,
            protocol: "louisflow-mcp-bridge-v1".to_string(),
        },
    }
}

pub fn start(app: AppHandle, port: u16) -> Result<AgentBridgeStatus, String> {
    stop();
    let listener = TcpListener::bind(("127.0.0.1", port))
        .map_err(|e| format!("无法绑定本地 Agent 桥接端口 127.0.0.1:{port}: {e}"))?;
    let _ = listener.set_nonblocking(true);

    let stop_flag = Arc::new(AtomicBool::new(false));
    let flag_clone = Arc::clone(&stop_flag);
    let join_handle = std::thread::spawn(move || {
        while !flag_clone.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let app_clone = app.clone();
                    // 独立线程处理，避免等待前端回传期间阻塞健康检查或其他请求
                    std::thread::spawn(move || {
                        handle_client(stream, &app_clone);
                    });
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(60));
                }
                Err(_) => {
                    std::thread::sleep(Duration::from_millis(120));
                }
            }
        }
    });

    if let Ok(mut guard) = state().lock() {
        *guard = Some(BridgeHandle {
            stop_flag,
            join_handle,
            port,
        });
    }
    Ok(get_status())
}

pub fn stop() -> AgentBridgeStatus {
    let existing = state().lock().ok().and_then(|mut g| g.take());
    if let Some(h) = existing {
        h.stop_flag.store(true, Ordering::Relaxed);
        let _ = h.join_handle.join();
    }
    if let Ok(mut map) = pending_replies().lock() {
        map.clear();
    }
    get_status()
}
