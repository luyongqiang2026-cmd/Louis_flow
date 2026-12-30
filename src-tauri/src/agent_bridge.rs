use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

/**
 * 本地 MCP / AI Agent HTTP 桥接服务（参考 DogSC AgentBridgeServer / dogsc-mcp）
 * 仅监听本机回环地址 127.0.0.1:47321，零外部依赖（纯 std::net::TcpListener），
 * 为外部 AI Agent（Codex / Claude Code / Antigravity / 自定义 MCP Wrapper）提供统一的工具发现与命令执行入口：
 * - GET  /health   健康检查
 * - GET  /tools    列出可用时间轴编辑工具清单
 * - POST /command  投递 JSON 命令并通过 Tauri 事件 "agent-command" 转发给前端命令总线执行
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

fn tool_catalog_json() -> String {
    serde_json::json!({
        "protocol": "louisflow-mcp-bridge-v1",
        "tools": [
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
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(2)));
    let mut buf = [0u8; 16_384];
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
                Ok(cmd) => {
                    let _ = app.emit("agent-command", &cmd);
                    let ok = serde_json::json!({ "ok": true, "dispatched": true }).to_string();
                    write_http_json(&mut stream, "200 OK", &ok);
                }
                Err(e) => {
                    let err = serde_json::json!({ "ok": false, "error": format!("Invalid JSON: {e}") }).to_string();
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
    let running_port = state()
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|h| h.port));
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
                    handle_client(stream, &app);
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(60));
                }
                Err(_) => {
                    std::thread::sleep(std::time::Duration::from_millis(120));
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
    get_status()
}
