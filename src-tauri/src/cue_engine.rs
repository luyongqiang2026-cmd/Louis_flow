use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
#[cfg(target_os = "windows")]
use std::process::Stdio;
use std::process::{Child, ChildStdin, ChildStdout};
use std::sync::Mutex;
use std::time::Instant;

#[cfg(target_os = "windows")]
use crate::deps_manager::hidden_command;
use crate::error::{AppError, AppResult};
use crate::models::{CueEvent, CueSessionState};

/**
 * 听音按空格实时卡点录制引擎（PowerPoint COM 长驻控制器）
 * 维护一个长驻 PowerShell 进程通过 stdin/stdout 与 PowerPoint SlideShowWindow 通信，
 * 实现低延迟（<15ms）响应空格键推进动画/翻页并精确记录每次触发时间戳。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

#[allow(dead_code)]
struct ActiveCueSession {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    started_at: Instant,
    current_slide: u32,
    total_slides: u32,
    events: Vec<CueEvent>,
    _script_path: PathBuf,
}

/// 全局单例听音卡点会话状态
pub struct CueManager(Mutex<Option<ActiveCueSession>>);

impl Default for CueManager {
    fn default() -> Self {
        Self(Mutex::new(None))
    }
}

/// 启动受管 PowerPoint 放映会话并开始计时
#[cfg(target_os = "windows")]
pub fn start_cue_session(manager: &CueManager, ppt_path: String) -> AppResult<CueSessionState> {
    // 若已有未结束会话，先安全关闭
    let _ = finish_cue_session(manager);

    let script = r#"
param([Parameter(Mandatory=$true)][string]$PptPath)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$pp = $null
$pres = $null
# 记录启动前是否已有 PowerPoint 进程：仅在本脚本自行启动实例时才允许退出，
# 避免误关用户正在编辑的 PowerPoint 演示文稿
$wasRunning = @(Get-Process -Name POWERPNT -ErrorAction SilentlyContinue).Count -gt 0
try {
    $pp = New-Object -ComObject PowerPoint.Application
    $pres = $pp.Presentations.Open($PptPath, $true, $false, $false)
    $total = $pres.Slides.Count
    $pres.SlideShowSettings.ShowType = 2  # ppShowTypeWindow，窗口模式方便边看音频边卡点
    $ssw = $pres.SlideShowSettings.Run()
    Write-Output "READY:$total"
    [Console]::Out.Flush()

    while ($true) {
        $line = [Console]::In.ReadLine()
        if ($null -eq $line -or $line -eq 'STOP') {
            break
        }
        try {
            if ($line -eq 'NEXT') {
                $ssw.View.Next()
                $idx = $ssw.View.Slide.SlideIndex
                Write-Output "SLIDE:$idx"
            } elseif ($line -eq 'PREV') {
                $ssw.View.Previous()
                $idx = $ssw.View.Slide.SlideIndex
                Write-Output "SLIDE:$idx"
            }
        } catch {
            Write-Output "ERR:$($_.Exception.Message)"
        }
        [Console]::Out.Flush()
    }
    Write-Output "BYE"
} finally {
    if ($pres -ne $null) {
        try { if ($pres.SlideShowWindow) { $pres.SlideShowWindow.View.Exit() } } catch {}
        try { $pres.Close() } catch {}
        [System.Runtime.Interopservices.Marshal]::ReleaseComObject($pres) | Out-Null
    }
    if ($pp -ne $null -and -not $wasRunning) {
        try { $pp.Quit() } catch {}
    }
    if ($pp -ne $null) {
        [System.Runtime.Interopservices.Marshal]::ReleaseComObject($pp) | Out-Null
    }
}
"#;

    let script_path = std::env::temp_dir().join(format!(
        "louisflow_cue_{}.ps1",
        &uuid::Uuid::new_v4().to_string()[..8]
    ));
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(script.as_bytes());
    std::fs::write(&script_path, bytes)?;

    let mut child = hidden_command("powershell")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &script_path.to_string_lossy(),
            "-PptPath",
            &ppt_path,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| AppError::Ppt("无法建立 PowerPoint 控制输入通道".to_string()))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::Ppt("无法建立 PowerPoint 控制输出通道".to_string()))?;
    let mut reader = BufReader::new(stdout);
    let mut ready_line = String::new();
    reader.read_line(&mut ready_line)?;

    let total_slides = ready_line
        .trim()
        .strip_prefix("READY:")
        .and_then(|s| s.parse::<u32>().ok())
        .ok_or_else(|| {
            let _ = child.kill();
            let _ = std::fs::remove_file(&script_path);
            AppError::Ppt(format!("启动 PowerPoint 放映失败：{ready_line}"))
        })?;

    let initial_events = vec![CueEvent {
        time_ms: 0,
        slide_index: 1,
        action: "start".to_string(),
    }];

    let mut guard = manager.0.lock().unwrap();
    *guard = Some(ActiveCueSession {
        child,
        stdin,
        stdout: reader,
        started_at: Instant::now(),
        current_slide: 1,
        total_slides,
        events: initial_events.clone(),
        _script_path: script_path,
    });

    Ok(CueSessionState {
        active: true,
        current_slide: 1,
        total_slides,
        events: initial_events,
    })
}

#[cfg(not(target_os = "windows"))]
pub fn start_cue_session(_manager: &CueManager, _ppt_path: String) -> AppResult<CueSessionState> {
    Err(AppError::Ppt(
        "PowerPoint 实时卡点放映控制器目前仅支持 Windows 平台。".to_string(),
    ))
}

/// 推进下一步动画/翻页或回退，并记录精确时间戳
pub fn send_cue_action(
    manager: &CueManager,
    action: &str,
    client_time_ms: u64,
) -> AppResult<CueSessionState> {
    let mut guard = manager.0.lock().unwrap();
    let session = guard
        .as_mut()
        .ok_or_else(|| AppError::Ppt("当前没有正在进行的听音卡点会话".to_string()))?;

    let cmd = if action == "prev" { "PREV" } else { "NEXT" };
    writeln!(session.stdin, "{cmd}")?;
    session.stdin.flush()?;

    let mut reply = String::new();
    session.stdout.read_line(&mut reply)?;
    let trimmed = reply.trim();
    if let Some(idx_str) = trimmed.strip_prefix("SLIDE:") {
        if let Ok(idx) = idx_str.parse::<u32>() {
            session.current_slide = idx;
        }
    }

    let recorded_ms = if client_time_ms > 0 {
        client_time_ms
    } else {
        session.started_at.elapsed().as_millis() as u64
    };
    session.events.push(CueEvent {
        time_ms: recorded_ms,
        slide_index: session.current_slide,
        action: action.to_string(),
    });

    Ok(CueSessionState {
        active: true,
        current_slide: session.current_slide,
        total_slides: session.total_slides,
        events: session.events.clone(),
    })
}

/// 结束卡点会话并关闭 PowerPoint 放映窗口，返回完整打点记录
pub fn finish_cue_session(manager: &CueManager) -> AppResult<CueSessionState> {
    let mut guard = manager.0.lock().unwrap();
    if let Some(mut session) = guard.take() {
        let _ = writeln!(session.stdin, "STOP");
        let _ = session.stdin.flush();
        let _ = session.child.wait();
        let _ = std::fs::remove_file(&session._script_path);
        return Ok(CueSessionState {
            active: false,
            current_slide: session.current_slide,
            total_slides: session.total_slides,
            events: session.events,
        });
    }
    Ok(CueSessionState {
        active: false,
        current_slide: 1,
        total_slides: 0,
        events: Vec::new(),
    })
}
