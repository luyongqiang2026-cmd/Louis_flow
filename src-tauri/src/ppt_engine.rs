use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use quick_xml::events::Event;
use quick_xml::Reader;
use tauri::{AppHandle, Emitter};
use uuid::Uuid;
use zip::ZipArchive;

use crate::deps_manager::{app_data_dir, hidden_command};
use crate::error::{AppError, AppResult};
use crate::models::{Asset, AssetKind, PptImportResult, ProgressEvent};

/**
 * PPT / PDF 解析与静态高清导出引擎
 * 1. Windows 下优先通过 PowerPoint COM 将每页幻灯片导出为 1920x1080 高清 PNG。
 * 2. 使用纯 Rust 解析 .pptx（ZIP + XML）提取每页正文与演讲者备注，供智能语音对齐使用。
 * 3. 无 PowerPoint 环境时支持导入 PDF 兜底（调用本机 pdftoppm / mutool / PowerShell Edge 或提示）。
 *
 * @author luyongqiang
 * @date 2026-12-19
 */

/// 幻灯片提取的文字信息
#[derive(Debug, Default)]
struct SlideTextInfo {
    text: String,
    notes: String,
}

/// 从 .pptx 压缩包的 XML 文件中提取全部 <a:t> 文本节点内容
fn extract_xml_text_nodes(xml_bytes: &[u8]) -> String {
    let mut reader = Reader::from_reader(xml_bytes);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut texts = Vec::new();
    let mut in_text_node = false;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let local = e.local_name();
                if local.as_ref() == b"t" {
                    in_text_node = true;
                }
            }
            Ok(Event::End(ref e)) => {
                let local = e.local_name();
                if local.as_ref() == b"t" {
                    in_text_node = false;
                } else if local.as_ref() == b"p" {
                    // 段落结束追加换行分隔，保持语义结构
                    if let Some(last) = texts.last() {
                        if last != "\n" {
                            texts.push("\n".to_string());
                        }
                    }
                }
            }
            Ok(Event::Text(e)) if in_text_node => {
                if let Ok(s) = e.unescape() {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        texts.push(trimmed.to_string());
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    texts.join(" ").replace(" \n ", "\n").trim().to_string()
}

/// 从 Relationship XML（*.rels）中提取 Id -> Target 映射
fn parse_relationship_targets(xml_bytes: &[u8]) -> HashMap<String, String> {
    let mut reader = Reader::from_reader(xml_bytes);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut map = HashMap::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if e.local_name().as_ref() == b"Relationship" {
                    let mut id = None;
                    let mut target = None;
                    for attr in e.attributes().flatten() {
                        // 注意匹配带命名空间前缀的完整属性名，避免与元素自身 id 混淆
                        match attr.key.as_ref() {
                            b"Id" => id = attr.unescape_value().ok().map(|s| s.to_string()),
                            b"Target" => target = attr.unescape_value().ok().map(|s| s.to_string()),
                            _ => {}
                        }
                    }
                    if let (Some(i), Some(t)) = (id, target) {
                        map.insert(i, t);
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    map
}

/// 将 rels 中的 Target 规范化为包内完整路径（如 "../notesSlides/notesSlide1.xml" -> "ppt/notesSlides/notesSlide1.xml"）
fn normalize_part_target(target: &str) -> String {
    let t = target.trim().replace('\\', "/");
    let t = t.trim_start_matches('/');
    if t.starts_with("ppt/") {
        t.to_string()
    } else if let Some(rest) = t.strip_prefix("../") {
        format!("ppt/{rest}")
    } else {
        format!("ppt/{t}")
    }
}

/// 按 presentation.xml 的 sldIdLst 顺序解析幻灯片部件顺序
/// 修复：此前按 slideN.xml 文件名编号推断页序，当 PPT 经过删页/重排后
/// 文件名编号与放映顺序不一致，导致正文与备注映射到错误的页面。
fn parse_slide_order(
    archive: &mut ZipArchive<File>,
    rel_map: &HashMap<String, String>,
) -> Vec<String> {
    let mut ordered = Vec::new();
    if let Ok(mut pres) = archive.by_name("ppt/presentation.xml") {
        let mut xml = Vec::new();
        if pres.read_to_end(&mut xml).is_ok() {
            let mut reader = Reader::from_reader(&xml[..]);
            reader.config_mut().trim_text(true);
            let mut buf = Vec::new();
            loop {
                match reader.read_event_into(&mut buf) {
                    Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                        if e.local_name().as_ref() == b"sldId" {
                            for attr in e.attributes().flatten() {
                                if attr.key.as_ref() == b"r:id" {
                                    if let Ok(rid) = attr.unescape_value() {
                                        if let Some(target) = rel_map.get(rid.trim()) {
                                            ordered.push(normalize_part_target(target));
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Ok(Event::Eof) => break,
                    Err(_) => break,
                    _ => {}
                }
                buf.clear();
            }
        }
    }

    if !ordered.is_empty() {
        return ordered;
    }

    // 兜底：无 presentation.xml（异常文件）时按文件名编号排序，保持旧行为
    let mut names: Vec<(u32, String)> = Vec::new();
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index(i) {
            let name = entry.name().to_string();
            if let Some(rest) = name.strip_prefix("ppt/slides/slide") {
                if let Some(num_str) = rest.strip_suffix(".xml") {
                    if let Ok(num) = num_str.parse::<u32>() {
                        names.push((num, name));
                    }
                }
            }
        }
    }
    names.sort_by_key(|(n, _)| *n);
    names.into_iter().map(|(_, name)| name).collect()
}

/// 解析 .pptx 文件中的每页正文文字与演讲者备注
/// 按 presentation.xml 的放映顺序返回（键为 1 起始的页码），
/// 备注通过每页 slideN.xml.rels 反查其关联的 notesSlide 部件，彻底对齐真实页序。
fn parse_pptx_texts(pptx_path: &Path) -> HashMap<u32, SlideTextInfo> {
    let mut result: HashMap<u32, SlideTextInfo> = HashMap::new();
    let Ok(file) = File::open(pptx_path) else {
        return result;
    };
    let Ok(mut archive) = ZipArchive::new(file) else {
        return result;
    };

    // 1. 读取 presentation.xml.rels 的 rId -> 部件路径映射
    let rel_map = if let Ok(mut rels) = archive.by_name("ppt/_rels/presentation.xml.rels") {
        let mut buf = Vec::new();
        if rels.read_to_end(&mut buf).is_ok() {
            parse_relationship_targets(&buf)
        } else {
            HashMap::new()
        }
    } else {
        HashMap::new()
    };

    // 2. 按放映顺序解析幻灯片部件路径
    let slide_parts = parse_slide_order(&mut archive, &rel_map);

    // 3. 逐页读取正文与其关联的演讲者备注
    for (idx, part) in slide_parts.iter().enumerate() {
        let slide_num = (idx + 1) as u32;
        let mut info = SlideTextInfo::default();

        // 正文
        if let Ok(mut entry) = archive.by_name(part) {
            let mut buf = Vec::new();
            if entry.read_to_end(&mut buf).is_ok() {
                info.text = extract_xml_text_nodes(&buf);
            }
        }

        // 备注：通过 slideN.xml.rels 反查（而非按 notesSlideN 文件名对应）
        let slide_file = part.rsplit('/').next().unwrap_or("");
        let rels_name = format!("ppt/slides/_rels/{slide_file}.rels");
        // 先在独立作用域读出 rels 内容并结束对 archive 的借用，避免后续再次借用冲突
        let rels_bytes = {
            let mut buf = Vec::new();
            if let Ok(mut rels) = archive.by_name(&rels_name) {
                if rels.read_to_end(&mut buf).is_ok() {
                    Some(buf)
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some(buf) = rels_bytes {
            for target in parse_relationship_targets(&buf).values() {
                let norm = normalize_part_target(target);
                if norm.contains("notesSlide") && norm.ends_with(".xml") {
                    let mut nbuf = Vec::new();
                    if let Ok(mut notes) = archive.by_name(&norm) {
                        if notes.read_to_end(&mut nbuf).is_ok() {
                            info.notes = extract_xml_text_nodes(&nbuf);
                        }
                    }
                    break;
                }
            }
        }

        result.insert(slide_num, info);
    }

    result
}

/// 创建本次导入的独立缓存输出目录
fn create_slide_output_dir(source_path: &Path) -> AppResult<PathBuf> {
    let stem = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("deck");
    // 清理文件名中可能引起路径问题的特殊字符
    let safe_stem: String = stem
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(32)
        .collect();
    let dir = app_data_dir()?.join("slides").join(format!(
        "{}_{}",
        safe_stem,
        &Uuid::new_v4().to_string()[..8]
    ));
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// 使用 Windows PowerPoint COM 自动化逐页导出高清 PNG（流式进度 + 不干扰用户已打开的 PowerPoint）
#[cfg(target_os = "windows")]
fn export_ppt_via_com(
    app: &AppHandle,
    ppt_path: &Path,
    out_dir: &Path,
    width: u32,
    height: u32,
) -> AppResult<(u32, u32, u32)> {
    // 通过临时 UTF-8 配置文件传参，彻底避免中文路径或空格在命令行中被错误转义
    let script = r#"
param(
    [Parameter(Mandatory=$true)][string]$PptPath,
    [Parameter(Mandatory=$true)][string]$OutDir,
    [int]$Width = 1920,
    [int]$Height = 1080
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# 记录启动前是否已有 PowerPoint 进程：PowerPoint 为单实例 COM 应用，
# 仅在本脚本自行启动实例时才允许退出，避免关掉用户正在编辑的演示文稿
$wasRunning = @(Get-Process -Name POWERPNT -ErrorAction SilentlyContinue).Count -gt 0

$pp = $null
$pres = $null
try {
    $pp = New-Object -ComObject PowerPoint.Application
    # 以无窗口只读方式打开演示文稿，不干扰用户桌面
    $pres = $pp.Presentations.Open($PptPath, $true, $false, $false)
    $count = $pres.Slides.Count
    $slideW = [int][Math]::Round($pres.PageSetup.SlideWidth)
    $slideH = [int][Math]::Round($pres.PageSetup.SlideHeight)

    Write-Output "TOTAL:$count"
    [Console]::Out.Flush()

    # 按 PPT 原始宽高比计算导出像素，确保不会拉伸变形
    if ($slideW -gt 0 -and $slideH -gt 0) {
        $ratio = $slideW / $slideH
        if ($ratio -ge 1.0) {
            $expW = $Width
            $expH = [int][Math]::Round($Width / $ratio)
        } else {
            $expH = $Height
            $expW = [int][Math]::Round($Height * $ratio)
        }
    } else {
        $expW = $Width
        $expH = $Height
    }

    for ($i = 1; $i -le $count; $i++) {
        $outFile = Join-Path $OutDir ("slide_{0:D4}.png" -f $i)
        $pres.Slides.Item($i).Export($outFile, "PNG", $expW, $expH)
        Write-Output "PROGRESS:$i"
        [Console]::Out.Flush()
    }

    Write-Output "RESULT:$count,$expW,$expH"
} finally {
    if ($pres -ne $null) {
        try { $pres.Close() } catch {}
        [System.Runtime.Interopservices.Marshal]::ReleaseComObject($pres) | Out-Null
    }
    if ($pp -ne $null -and -not $wasRunning) {
        try { $pp.Quit() } catch {}
    }
    if ($pp -ne $null) {
        [System.Runtime.Interopservices.Marshal]::ReleaseComObject($pp) | Out-Null
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
"#;

    let script_path = out_dir.join("_export_slides.ps1");
    // 写入 UTF-8 BOM 以确保 Windows PowerShell 5.1 正确按 UTF-8 解析
    let mut script_bytes = vec![0xEF, 0xBB, 0xBF];
    script_bytes.extend_from_slice(script.as_bytes());
    fs::write(&script_path, script_bytes)?;

    let mut child = hidden_command("powershell")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &script_path.to_string_lossy(),
            "-PptPath",
            &ppt_path.to_string_lossy(),
            "-OutDir",
            &out_dir.to_string_lossy(),
            "-Width",
            &width.to_string(),
            "-Height",
            &height.to_string(),
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;

    // 后台线程收集 stderr，避免管道阻塞，失败时可用于返回完整原因
    let stderr = child.stderr.take();
    let stderr_handle = std::thread::spawn(move || -> String {
        let mut tail = String::new();
        if let Some(pipe) = stderr {
            let reader = BufReader::new(pipe);
            for line in reader.lines().map_while(Result::ok) {
                if tail.len() < 4096 {
                    tail.push_str(&line);
                    tail.push('\n');
                }
            }
        }
        tail
    });

    // 流式读取 stdout，逐页推送真实导出进度
    let mut total = 0u32;
    let mut result: Option<(u32, u32, u32)> = None;
    if let Some(out_pipe) = child.stdout.take() {
        let reader = BufReader::new(out_pipe);
        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("TOTAL:") {
                total = rest
                    .split(',')
                    .next()
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0);
            } else if let Some(rest) = trimmed.strip_prefix("PROGRESS:") {
                let i = rest.parse::<u32>().unwrap_or(0);
                let pct = if total > 0 {
                    12.0 + (i as f32 / total as f32) * 66.0
                } else {
                    40.0
                };
                let _ = app.emit(
                    "import-progress",
                    ProgressEvent {
                        task: "ppt-import".to_string(),
                        percent: pct,
                        message: format!("PowerPoint 正在导出第 {i}/{total} 页高清画面..."),
                        done: false,
                    },
                );
            } else if let Some(rest) = trimmed.strip_prefix("RESULT:") {
                let parts: Vec<&str> = rest.split(',').collect();
                if parts.len() == 3 {
                    result = Some((
                        parts[0].parse().unwrap_or(0),
                        parts[1].parse().unwrap_or(width),
                        parts[2].parse().unwrap_or(height),
                    ));
                }
            }
        }
    }

    let status = child.wait()?;
    let stderr_text = stderr_handle.join().unwrap_or_default();
    let _ = fs::remove_file(&script_path);

    if !status.success() {
        let detail = if stderr_text.trim().is_empty() {
            "无详细输出"
        } else {
            stderr_text.trim()
        };
        return Err(AppError::Ppt(format!("PowerPoint COM 导出失败：{detail}")));
    }

    result.ok_or_else(|| {
        AppError::Ppt("未能解析 PowerPoint 导出结果（未收到 RESULT 行）".to_string())
    })
}

/// 定位本机 LibreOffice（soffice）可执行文件（兼容 macOS .app、Homebrew、Linux 与 Windows）
fn find_libreoffice_bin() -> Option<PathBuf> {
    let candidates: &[&str] = if cfg!(target_os = "macos") {
        &[
            "/Applications/LibreOffice.app/Contents/MacOS/soffice",
            "/opt/homebrew/bin/soffice",
            "/usr/local/bin/soffice",
            "soffice",
            "libreoffice",
        ]
    } else if cfg!(target_os = "windows") {
        &[
            r"C:\Program Files\LibreOffice\program\soffice.exe",
            r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
            "soffice.exe",
            "soffice",
        ]
    } else {
        &[
            "/usr/bin/soffice",
            "/usr/bin/libreoffice",
            "soffice",
            "libreoffice",
        ]
    };

    for cand in candidates {
        let p = PathBuf::from(cand);
        if p.is_file() {
            return Some(p);
        }
        let which = if cfg!(target_os = "windows") {
            "where"
        } else {
            "which"
        };
        if let Ok(out) = hidden_command(which).arg(cand).output() {
            if out.status.success() {
                if let Some(first) = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty())
                {
                    let resolved = PathBuf::from(first);
                    if resolved.is_file() {
                        return Some(resolved);
                    }
                }
            }
        }
    }
    None
}

/// 跨平台无头 LibreOffice PPT/PPTX 导出（PPT -> PDF -> 高清 PNG 序列）
fn export_ppt_via_libreoffice(
    app: &AppHandle,
    ppt_path: &Path,
    out_dir: &Path,
    width: u32,
    height: u32,
) -> AppResult<(u32, u32, u32)> {
    let soffice = find_libreoffice_bin().ok_or_else(|| {
        if cfg!(target_os = "macos") {
            AppError::Ppt(
                "未检测到 LibreOffice。请在终端运行 `brew install --cask libreoffice poppler` 后重试，或先将 PPT 导出为 PDF/PNG 图片序列导入。"
                    .to_string(),
            )
        } else {
            AppError::Ppt(
                "未检测到 LibreOffice（soffice）。请安装 LibreOffice 与 poppler-utils 后重试，或先将 PPT 导出为 PDF/PNG 图片序列导入。"
                    .to_string(),
            )
        }
    })?;

    let _ = app.emit(
        "import-progress",
        ProgressEvent {
            task: "ppt-import".to_string(),
            percent: 25.0,
            message: "正在通过 LibreOffice 无头渲染 PPT 页面...".to_string(),
            done: false,
        },
    );

    let pdf_dir = out_dir.join("_lo_pdf");
    fs::create_dir_all(&pdf_dir)?;

    let out = hidden_command(&soffice)
        .args([
            "--headless",
            "--norestore",
            "--convert-to",
            "pdf",
            "--outdir",
            &pdf_dir.to_string_lossy(),
            &ppt_path.to_string_lossy(),
        ])
        .output()
        .map_err(|e| AppError::Ppt(format!("启动 LibreOffice 失败：{e}")))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(AppError::Ppt(format!(
            "LibreOffice 转换 PPT 失败：{}",
            stderr.trim()
        )));
    }

    let pdf_path = fs::read_dir(&pdf_dir)?
        .filter_map(|e| e.ok().map(|x| x.path()))
        .find(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
        })
        .ok_or_else(|| AppError::Ppt("LibreOffice 未输出 PDF 文件".to_string()))?;

    let _ = app.emit(
        "import-progress",
        ProgressEvent {
            task: "ppt-import".to_string(),
            percent: 60.0,
            message: "正在将页面渲染为高清 PNG...".to_string(),
            done: false,
        },
    );

    let files = export_pdf_to_pngs(&pdf_path, out_dir)?;
    let _ = fs::remove_dir_all(&pdf_dir);
    Ok((files.len() as u32, width, height))
}

#[cfg(not(target_os = "windows"))]
fn export_ppt_via_com(
    app: &AppHandle,
    ppt_path: &Path,
    out_dir: &Path,
    width: u32,
    height: u32,
) -> AppResult<(u32, u32, u32)> {
    export_ppt_via_libreoffice(app, ppt_path, out_dir, width, height)
}

/// 尝试使用外部 PDF 工具（pdftoppm / mutool / gs）将 PDF 转为高清 PNG
fn export_pdf_to_pngs(pdf_path: &Path, out_dir: &Path) -> AppResult<Vec<PathBuf>> {
    // 优先尝试 Poppler 的 pdftoppm（兼容 macOS Homebrew 路径）
    let prefix = out_dir.join("slide");
    for pdftoppm in [
        "/opt/homebrew/bin/pdftoppm",
        "/usr/local/bin/pdftoppm",
        "pdftoppm",
    ] {
        if let Ok(output) = hidden_command(pdftoppm)
            .args([
                "-png",
                "-r",
                "150",
                &pdf_path.to_string_lossy(),
                &prefix.to_string_lossy(),
            ])
            .output()
        {
            if output.status.success() {
                let files = collect_sorted_pngs(out_dir)?;
                if !files.is_empty() {
                    return Ok(files);
                }
            }
        }
    }

    // 备选尝试 MuPDF 的 mutool
    let out_pattern = out_dir.join("slide_%04d.png");
    for mutool in [
        "/opt/homebrew/bin/mutool",
        "/usr/local/bin/mutool",
        "mutool",
    ] {
        if let Ok(output) = hidden_command(mutool)
            .args([
                "draw",
                "-r",
                "150",
                "-o",
                &out_pattern.to_string_lossy(),
                &pdf_path.to_string_lossy(),
            ])
            .output()
        {
            if output.status.success() {
                let files = collect_sorted_pngs(out_dir)?;
                if !files.is_empty() {
                    return Ok(files);
                }
            }
        }
    }

    // 第三备选：Ghostscript (gs)
    for gs in ["/opt/homebrew/bin/gs", "/usr/local/bin/gs", "gs"] {
        if let Ok(output) = hidden_command(gs)
            .args([
                "-dSAFER",
                "-dBATCH",
                "-dNOPAUSE",
                "-sDEVICE=png16m",
                "-r150",
                &format!("-sOutputFile={}", out_pattern.to_string_lossy()),
                &pdf_path.to_string_lossy(),
            ])
            .output()
        {
            if output.status.success() {
                let files = collect_sorted_pngs(out_dir)?;
                if !files.is_empty() {
                    return Ok(files);
                }
            }
        }
    }

    Err(AppError::Ppt(
        "PDF 自动转图需要本机安装 pdftoppm (Poppler)、mutool 或 gs。macOS 可运行 `brew install poppler`，Linux 可安装 `poppler-utils`；您也可以直接导入 PNG/JPG 图片序列。".to_string(),
    ))
}

/// 收集目录内所有 PNG 文件并按文件名升序排列
fn collect_sorted_pngs(dir: &Path) -> AppResult<Vec<PathBuf>> {
    let mut files = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
        {
            files.push(path);
        }
    }
    files.sort();
    Ok(files)
}

/// 导入 PPT / PPTX / PDF 文件并输出每一页图片素材与提取文本
pub async fn import_presentation(
    app: AppHandle,
    source_path: String,
    target_width: u32,
    target_height: u32,
) -> AppResult<PptImportResult> {
    let src = PathBuf::from(&source_path);
    if !src.is_file() {
        return Err(AppError::InvalidInput(format!("文件不存在：{source_path}")));
    }

    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let deck_name = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("未命名演示文稿")
        .to_string();

    let emit = |pct: f32, msg: &str, done: bool| {
        let _ = app.emit(
            "import-progress",
            ProgressEvent {
                task: "ppt-import".to_string(),
                percent: pct,
                message: msg.to_string(),
                done,
            },
        );
    };

    let out_dir = create_slide_output_dir(&src)?;
    let deck_id = Uuid::new_v4().to_string();

    emit(10.0, "正在解析演示文稿并准备导出高清页面...", false);

    let app_for_com = app.clone();
    let (png_files, width, height, texts, used_engine) =
        tokio::task::spawn_blocking(move || -> AppResult<_> {
            match ext.as_str() {
                "pptx" | "ppt" | "ppsx" => {
                    let texts = if ext == "pptx" || ext == "ppsx" {
                        parse_pptx_texts(&src)
                    } else {
                        HashMap::new()
                    };
                    let ((_count, w, h), engine_label) = match export_ppt_via_com(
                        &app_for_com,
                        &src,
                        &out_dir,
                        target_width,
                        target_height,
                    ) {
                        Ok(res) => (
                            res,
                            if cfg!(target_os = "windows") {
                                "powerpoint-com".to_string()
                            } else {
                                "libreoffice-headless".to_string()
                            },
                        ),
                        Err(com_err) => {
                            if cfg!(target_os = "windows") && find_libreoffice_bin().is_some() {
                                let res = export_ppt_via_libreoffice(
                                    &app_for_com,
                                    &src,
                                    &out_dir,
                                    target_width,
                                    target_height,
                                )?;
                                (res, "libreoffice-headless".to_string())
                            } else {
                                return Err(com_err);
                            }
                        }
                    };
                    let files = collect_sorted_pngs(&out_dir)?;
                    if files.is_empty() {
                        return Err(AppError::Ppt("未导出任何 PPT 页面图片".to_string()));
                    }
                    Ok((files, w, h, texts, engine_label))
                }
                "pdf" => {
                    let files = export_pdf_to_pngs(&src, &out_dir)?;
                    Ok((
                        files,
                        target_width,
                        target_height,
                        HashMap::new(),
                        "pdf-fallback".to_string(),
                    ))
                }
                _ => Err(AppError::InvalidInput(format!(
                    "不支持的演示文稿格式：.{ext}，请选择 .pptx / .ppt / .pdf 文件"
                ))),
            }
        })
        .await
        .map_err(|e| AppError::Ppt(format!("PPT 导入线程异常：{e}")))??;

    emit(
        90.0,
        &format!("已导出 {} 页画面，正在生成素材索引...", png_files.len()),
        false,
    );

    let mut slide_assets = Vec::with_capacity(png_files.len());
    for (idx, png_path) in png_files.into_iter().enumerate() {
        let slide_num = (idx + 1) as u32;
        let info = texts.get(&slide_num);
        slide_assets.push(Asset {
            id: Uuid::new_v4().to_string(),
            name: format!("{} - 第 {} 页", deck_name, slide_num),
            kind: AssetKind::Image,
            path: png_path.to_string_lossy().to_string(),
            duration_ms: None,
            width: Some(width),
            height: Some(height),
            waveform: None,
            slide_index: Some(slide_num),
            slide_text: info.map(|i| i.text.clone()).filter(|s| !s.is_empty()),
            slide_notes: info.map(|i| i.notes.clone()).filter(|s| !s.is_empty()),
            source_deck_id: Some(deck_id.clone()),
            html_meta: None,
        });
    }

    emit(100.0, "演示文稿导入完成", true);

    Ok(PptImportResult {
        deck_name,
        source_path,
        slide_assets,
        used_engine,
    })
}

/// 探测视频文件精确时长（毫秒）：优先用 FFprobe，无 FFprobe 时回退解析 FFmpeg stderr
pub fn probe_video_duration_ms(video_path: &Path) -> u64 {
    if let Some(ffprobe) = crate::deps_manager::resolve_ffprobe() {
        if let Ok(output) = hidden_command(ffprobe)
            .args([
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                &video_path.to_string_lossy(),
            ])
            .output()
        {
            if output.status.success() {
                let text = String::from_utf8_lossy(&output.stdout);
                if let Ok(secs) = text.trim().parse::<f64>() {
                    if secs > 0.0 {
                        return (secs * 1000.0).round() as u64;
                    }
                }
            }
        }
    }

    // 兜底：解析 FFmpeg 输出中的 "Duration: HH:MM:SS.xx"
    if let Ok(ffmpeg) = crate::deps_manager::resolve_ffmpeg() {
        if let Ok(output) = hidden_command(ffmpeg)
            .args(["-hide_banner", "-i", &video_path.to_string_lossy()])
            .output()
        {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if let Some(pos) = stderr.find("Duration:") {
                let rest = &stderr[pos + 9..];
                if let Some(comma) = rest.find(',') {
                    let parts: Vec<&str> = rest[..comma].trim().split(':').collect();
                    if parts.len() == 3 {
                        let h = parts[0].parse::<f64>().unwrap_or(0.0);
                        let m = parts[1].parse::<f64>().unwrap_or(0.0);
                        let s = parts[2].parse::<f64>().unwrap_or(0.0);
                        let total = (h * 3600.0 + m * 60.0 + s) * 1000.0;
                        if total > 0.0 {
                            return total.round() as u64;
                        }
                    }
                }
            }
        }
    }

    5000
}

/// 双页垫片时长（秒）：导出第 i>1 页时保留上一页静止画面作为垫片，使原生翻页切换/Morph 在真实背景上完成，再用 FFmpeg 精准裁掉
const ANIMATED_SLIDE_SHIM_SECS: f64 = 0.5;

/// 通过 Windows PowerPoint COM 将每页原生动画独立导出为 MP4 视频片段
/// 当 shim_secs > 0 且导出第 i > 1 页时，采用“双页垫片法”：保留第 i-1 页静止画面（清除动画、停留 shim_secs 秒）
/// 与第 i 页原样组合导出，确保淡出/推入/平滑(Morph)等原生切换在真实上一页画面上完成，彻底消除切页黑屏。
#[cfg(target_os = "windows")]
fn export_animated_slides_via_com(
    app: &AppHandle,
    ppt_path: &Path,
    out_dir: &Path,
    vert_res: u32,
    fps: u32,
    shim_secs: f64,
) -> AppResult<(u32, u32, u32)> {
    let script = r#"
param(
    [Parameter(Mandatory=$true)][string]$PptPath,
    [Parameter(Mandatory=$true)][string]$OutDir,
    [int]$VertRes = 1080,
    [int]$Fps = 30,
    [double]$ShimSecs = 0.5
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# 记录启动前是否已有 PowerPoint 进程：仅在本脚本自行启动实例时才允许退出，
# 避免关闭用户正在编辑且可能有未保存内容的演示文稿
$wasRunning = @(Get-Process -Name POWERPNT -ErrorAction SilentlyContinue).Count -gt 0

$pp = $null
$master = $null
try {
    $pp = New-Object -ComObject PowerPoint.Application
    $master = $pp.Presentations.Open($PptPath, $true, $false, $false)
    $count = $master.Slides.Count
    $slideW = [int][Math]::Round($master.PageSetup.SlideWidth)
    $slideH = [int][Math]::Round($master.PageSetup.SlideHeight)

    if ($slideW -gt 0 -and $slideH -gt 0) {
        $ratio = $slideW / $slideH
        $expH = $VertRes
        $expW = [int][Math]::Round($VertRes * $ratio)
    } else {
        $expH = $VertRes
        $expW = [int][Math]::Round($VertRes * 16.0 / 9.0)
    }

    Write-Output "TOTAL:$count,$expW,$expH"
    [Console]::Out.Flush()

    for ($i = 1; $i -le $count; $i++) {
        $tempPpt = Join-Path $OutDir ("_single_{0:D4}.pptx" -f $i)
        $outMp4 = Join-Path $OutDir ("anim_{0:D4}.mp4" -f $i)
        Copy-Item -Path $PptPath -Destination $tempPpt -Force

        $single = $pp.Presentations.Open($tempPpt, $false, $false, $false)
        try {
            $useShim = ($i -gt 1) -and ($ShimSecs -gt 0.0)
            if ($useShim) {
                # 双页垫片法：保留上一页($i-1)与当前页($i)，删除其余所有页
                for ($j = $single.Slides.Count; $j -ge 1; $j--) {
                    if ($j -ne $i -and $j -ne ($i - 1)) {
                        $single.Slides.Item($j).Delete()
                    }
                }

                # 第 1 页（垫片页）：清除入场切换与全部动画，仅静止停留 ShimSecs 秒作为真实上一页背景
                $shimSlide = $single.Slides.Item(1)
                $shimSlide.SlideShowTransition.EntryEffect = 0
                $shimSlide.SlideShowTransition.Duration = 0
                $shimSlide.SlideShowTransition.AdvanceOnTime = -1
                $shimSlide.SlideShowTransition.AdvanceTime = $ShimSecs
                try {
                    while ($shimSlide.TimeLine.MainSequence.Count -gt 0) {
                        $shimSlide.TimeLine.MainSequence.Item(1).Delete()
                    }
                } catch {}
                try {
                    while ($shimSlide.TimeLine.InteractiveSequences.Count -gt 0) {
                        $seq = $shimSlide.TimeLine.InteractiveSequences.Item(1)
                        while ($seq.Count -gt 0) {
                            $seq.Item(1).Delete()
                        }
                    }
                } catch {}

                # 第 2 页（目标页）：完整保留原生翻页切换（含 Morph）与页内动画，关闭自动提前翻页以使用 1s 尾帧停留
                $targetSlide = $single.Slides.Item(2)
                $targetSlide.SlideShowTransition.AdvanceOnTime = 0
                $single.Save()

                # UseTimingsAndNarrations=$true 使垫片页精确停留 ShimSecs，目标页沿用 DefaultSlideDuration=1
                $single.CreateVideo($outMp4, $true, 1, $VertRes, $Fps, 85)
            } else {
                # 第 1 页（或无 FFmpeg 回退模式）：只留当前页，并清除入场切换防止首帧从黑屏切入
                for ($j = $single.Slides.Count; $j -ge 1; $j--) {
                    if ($j -ne $i) {
                        $single.Slides.Item($j).Delete()
                    }
                }
                $firstSlide = $single.Slides.Item(1)
                $firstSlide.SlideShowTransition.EntryEffect = 0
                $firstSlide.SlideShowTransition.Duration = 0
                $firstSlide.SlideShowTransition.AdvanceOnTime = 0
                $single.Save()

                # 调用 CreateVideo 导出带原生动画的视频（ppMediaTaskStatusDone = 3, Failed = 4）
                $single.CreateVideo($outMp4, $false, 1, $VertRes, $Fps, 85)
            }

            $elapsed = 0
            while ($single.CreateVideoStatus -eq 1 -or $single.CreateVideoStatus -eq 2) {
                Start-Sleep -Milliseconds 300
                $elapsed += 300
                if ($elapsed -gt 180000) {
                    throw "导出第 $i 页动画超时（超过 3 分钟）"
                }
            }
            if ($single.CreateVideoStatus -eq 4) {
                throw "PowerPoint CreateVideo 导出第 $i 页失败"
            }
            Write-Output "DONE:$i"
            [Console]::Out.Flush()
        } finally {
            try { $single.Close() } catch {}
            [System.Runtime.Interopservices.Marshal]::ReleaseComObject($single) | Out-Null
            Remove-Item -Path $tempPpt -Force -ErrorAction SilentlyContinue
        }
    }

    Write-Output "RESULT:$count,$expW,$expH"
} finally {
    if ($master -ne $null) {
        try { $master.Close() } catch {}
        [System.Runtime.Interopservices.Marshal]::ReleaseComObject($master) | Out-Null
    }
    if ($pp -ne $null -and -not $wasRunning) {
        try { $pp.Quit() } catch {}
    }
    if ($pp -ne $null) {
        [System.Runtime.Interopservices.Marshal]::ReleaseComObject($pp) | Out-Null
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
"#;

    let script_path = out_dir.join("_export_animated.ps1");
    let mut script_bytes = vec![0xEF, 0xBB, 0xBF];
    script_bytes.extend_from_slice(script.as_bytes());
    fs::write(&script_path, script_bytes)?;

    let mut child = hidden_command("powershell")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &script_path.to_string_lossy(),
            "-PptPath",
            &ppt_path.to_string_lossy(),
            "-OutDir",
            &out_dir.to_string_lossy(),
            "-VertRes",
            &vert_res.clamp(480, 1080).to_string(),
            "-Fps",
            &fps.clamp(24, 60).to_string(),
            "-ShimSecs",
            &format!("{shim_secs:.3}"),
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;

    // 后台线程收集 stderr，避免管道阻塞
    let stderr = child.stderr.take();
    let stderr_handle = std::thread::spawn(move || -> String {
        let mut tail = String::new();
        if let Some(pipe) = stderr {
            let reader = BufReader::new(pipe);
            for line in reader.lines().map_while(Result::ok) {
                if tail.len() < 4096 {
                    tail.push_str(&line);
                    tail.push('\n');
                }
            }
        }
        tail
    });

    // 流式读取 stdout：TOTAL 行给出总页数，DONE 行逐页推进真实进度
    let mut total = 0u32;
    let mut result: Option<(u32, u32, u32)> = None;
    if let Some(out_pipe) = child.stdout.take() {
        let reader = BufReader::new(out_pipe);
        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("TOTAL:") {
                total = rest
                    .split(',')
                    .next()
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0);
            } else if let Some(rest) = trimmed.strip_prefix("DONE:") {
                let i = rest.parse::<u32>().unwrap_or(0);
                let pct = if total > 0 {
                    10.0 + (i as f32 / total as f32) * 58.0
                } else {
                    40.0
                };
                let _ = app.emit(
                    "import-progress",
                    ProgressEvent {
                        task: "ppt-animated-import".to_string(),
                        percent: pct,
                        message: format!("PowerPoint 正在渲染第 {i}/{total} 页原生动画..."),
                        done: false,
                    },
                );
            } else if let Some(rest) = trimmed.strip_prefix("RESULT:") {
                let parts: Vec<&str> = rest.split(',').collect();
                if parts.len() == 3 {
                    result = Some((
                        parts[0].parse().unwrap_or(0),
                        parts[1].parse().unwrap_or(1920),
                        parts[2].parse().unwrap_or(1080),
                    ));
                }
            }
        }
    }

    let status = child.wait()?;
    let stderr_text = stderr_handle.join().unwrap_or_default();
    let _ = fs::remove_file(&script_path);

    if !status.success() {
        let detail = if stderr_text.trim().is_empty() {
            "无详细输出"
        } else {
            stderr_text.trim()
        };
        return Err(AppError::Ppt(format!(
            "PowerPoint 原生动画导出失败：{detail}"
        )));
    }

    result.ok_or_else(|| AppError::Ppt("未能解析动画导出结果（未收到 RESULT 行）".to_string()))
}

#[cfg(not(target_os = "windows"))]
fn export_animated_slides_via_com(
    _app: &AppHandle,
    _ppt_path: &Path,
    _out_dir: &Path,
    _vert_res: u32,
    _fps: u32,
    _shim_secs: f64,
) -> AppResult<(u32, u32, u32)> {
    Err(AppError::Ppt(
        "原生动画 PPT 自动导出目前仅支持 Windows + Microsoft PowerPoint 环境。".to_string(),
    ))
}

/// 使用 FFmpeg blackdetect 探测视频中的纯黑帧区间（返回 (start_s, end_s) 列表）
/// 采用极严阈值（pix_th=0.02, pic_th=0.99），只匹配真正纯黑编码帧，避免误伤深色主题 PPT
fn detect_pure_black_intervals(ffmpeg: &Path, video_path: &Path) -> Vec<(f64, f64)> {
    let Ok(output) = hidden_command(ffmpeg)
        .args([
            "-hide_banner",
            "-i",
            &video_path.to_string_lossy(),
            "-vf",
            "blackdetect=d=0.02:pix_th=0.02:pic_th=0.99",
            "-an",
            "-f",
            "null",
            "-",
        ])
        .output()
    else {
        return Vec::new();
    };

    let stderr = String::from_utf8_lossy(&output.stderr);
    let mut intervals = Vec::new();
    for line in stderr.lines() {
        if !line.contains("black_start:") {
            continue;
        }
        let mut start_val: Option<f64> = None;
        let mut end_val: Option<f64> = None;
        for token in line.split_whitespace() {
            if let Some(v) = token.strip_prefix("black_start:") {
                start_val = v.parse::<f64>().ok();
            } else if let Some(v) = token.strip_prefix("black_end:") {
                end_val = v.parse::<f64>().ok();
            }
        }
        if let (Some(s), Some(e)) = (start_val, end_val) {
            if e > s {
                intervals.push((s, e));
            }
        }
    }
    intervals
}

/// 裁掉双页垫片（第 i > 1 页的前 shim_secs 秒）以及 PowerPoint 导出可能附带的首尾纯黑帧，
/// 并重新编码为帧精准、首帧为 IDR 关键帧的标准 yuv420p MP4，确保无缝衔接与 tpad 末帧定格不黑屏。
fn postprocess_animated_slide_video(
    ffmpeg: &Path,
    mp4_path: &Path,
    trim_lead_secs: f64,
    fps: u32,
) -> AppResult<()> {
    let raw_dur_s = probe_video_duration_ms(mp4_path) as f64 / 1000.0;
    if raw_dur_s <= 0.25 {
        return Ok(());
    }

    let mut start_s = if trim_lead_secs > 0.0 && raw_dur_s > trim_lead_secs + 0.25 {
        trim_lead_secs
    } else {
        0.0
    };
    // 尾部默认预留安全退让 0.06s（约 2 帧），避开 PowerPoint CreateVideo 末帧偶发黑帧；
    // 因为目标页本身带 1s 静止尾帧，裁掉 2 帧不会损失任何动画内容。
    let mut end_s = if raw_dur_s - start_s > 0.55 {
        raw_dur_s - 0.06
    } else {
        raw_dur_s
    };

    // 结合纯黑帧检测进一步清除片头/片尾残留黑帧
    let blacks = detect_pure_black_intervals(ffmpeg, mp4_path);
    for (bs, be) in &blacks {
        // 片头残留纯黑（紧贴切点且时长 < 0.4s，避免误切整页纯黑封面）
        if *bs <= start_s + 0.05 && *be > start_s && (*be - start_s) < 0.40 {
            start_s = (*be + 0.02).min(end_s - 0.20);
        }
        // 片尾残留纯黑（贴近结尾且时长 < 0.6s）
        if *be >= raw_dur_s - 0.12 && *bs < end_s && (raw_dur_s - *bs) < 0.60 {
            end_s = (*bs - 0.02).max(start_s + 0.20);
        }
    }

    if end_s <= start_s + 0.15 {
        return Ok(());
    }

    let tmp_path = mp4_path.with_extension("clean.mp4");
    let vf = format!("trim=start={start_s:.3}:end={end_s:.3},setpts=PTS-STARTPTS");
    let output = hidden_command(ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-i",
            &mp4_path.to_string_lossy(),
            "-vf",
            &vf,
            "-r",
            &fps.clamp(24, 60).to_string(),
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-an",
            "-movflags",
            "+faststart",
            &tmp_path.to_string_lossy(),
        ])
        .output()?;

    if output.status.success() && tmp_path.is_file() {
        fs::rename(&tmp_path, mp4_path)?;
    } else {
        let _ = fs::remove_file(&tmp_path);
    }

    Ok(())
}

/// 收集目录内所有 MP4 文件并按文件名升序排列
fn collect_sorted_mp4s(dir: &Path) -> AppResult<Vec<PathBuf>> {
    let mut files = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4"))
        {
            files.push(path);
        }
    }
    files.sort();
    Ok(files)
}

/// 导入包含原生动画的 PPT，将每一页导出为独立 MP4 视频片段并提取正文备注
pub async fn import_animated_presentation(
    app: AppHandle,
    source_path: String,
    target_height: u32,
    fps: u32,
) -> AppResult<PptImportResult> {
    let src = PathBuf::from(&source_path);
    if !src.is_file() {
        return Err(AppError::InvalidInput(format!("文件不存在：{source_path}")));
    }

    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "pptx" && ext != "ppt" && ext != "ppsx" {
        return Err(AppError::InvalidInput(
            "原生动画导出仅支持 .pptx / .ppt / .ppsx 文件".to_string(),
        ));
    }

    let deck_name = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("未命名动画演示文稿")
        .to_string();

    let emit = |pct: f32, msg: &str, done: bool| {
        let _ = app.emit(
            "import-progress",
            ProgressEvent {
                task: "ppt-animated-import".to_string(),
                percent: pct,
                message: msg.to_string(),
                done,
            },
        );
    };

    let out_dir = create_slide_output_dir(&src)?;
    let deck_id = Uuid::new_v4().to_string();
    let vert = target_height.clamp(480, 1080);
    let ffmpeg_opt = crate::deps_manager::resolve_ffmpeg().ok();
    let shim_secs = if ffmpeg_opt.is_some() {
        ANIMATED_SLIDE_SHIM_SECS
    } else {
        0.0
    };

    emit(
        10.0,
        if shim_secs > 0.0 {
            "正在启动 PowerPoint 双页无缝模式渲染原生动画（页数较多时请稍候）..."
        } else {
            "正在启动 PowerPoint 逐页渲染原生动画（未检测到 FFmpeg，将跳过无缝垫片裁切）..."
        },
        false,
    );

    let app_for_post = app.clone();
    let app_for_com = app.clone();
    let (mp4_files, width, height, texts) = tokio::task::spawn_blocking(move || -> AppResult<_> {
        let texts = if ext == "pptx" || ext == "ppsx" {
            parse_pptx_texts(&src)
        } else {
            HashMap::new()
        };
        let (_cnt, w, h) =
            export_animated_slides_via_com(&app_for_com, &src, &out_dir, vert, fps, shim_secs)?;
        let files = collect_sorted_mp4s(&out_dir)?;
        if files.is_empty() {
            return Err(AppError::Ppt("未导出任何动画 MP4 片段".to_string()));
        }

        // 裁掉第 i>1 页的上一页垫片以及首尾纯黑编码帧，输出首帧为关键帧的无缝片段
        if let Some(ffmpeg) = ffmpeg_opt {
            let total = files.len().max(1);
            for (idx, mp4_path) in files.iter().enumerate() {
                let pct = 72.0 + ((idx + 1) as f32 / total as f32) * 18.0;
                let _ = app_for_post.emit(
                    "import-progress",
                    ProgressEvent {
                        task: "ppt-animated-import".to_string(),
                        percent: pct,
                        message: format!("正在无缝裁剪第 {}/{} 页动画衔接帧...", idx + 1, total),
                        done: false,
                    },
                );
                let lead = if idx > 0 { shim_secs } else { 0.0 };
                postprocess_animated_slide_video(&ffmpeg, mp4_path, lead, fps)?;
            }
        }

        Ok((files, w, h, texts))
    })
    .await
    .map_err(|e| AppError::Ppt(format!("动画 PPT 导出线程异常：{e}")))??;

    emit(92.0, "正在探测每页动画视频时长并生成素材索引...", false);

    let mut slide_assets = Vec::with_capacity(mp4_files.len());
    for (idx, mp4_path) in mp4_files.into_iter().enumerate() {
        let slide_num = (idx + 1) as u32;
        let duration_ms = probe_video_duration_ms(&mp4_path);
        let info = texts.get(&slide_num);
        slide_assets.push(Asset {
            id: Uuid::new_v4().to_string(),
            name: format!("{} - 第 {} 页（动画）", deck_name, slide_num),
            kind: AssetKind::Video,
            path: mp4_path.to_string_lossy().to_string(),
            duration_ms: Some(duration_ms),
            width: Some(width),
            height: Some(height),
            waveform: None,
            slide_index: Some(slide_num),
            slide_text: info.map(|i| i.text.clone()).filter(|s| !s.is_empty()),
            slide_notes: info.map(|i| i.notes.clone()).filter(|s| !s.is_empty()),
            source_deck_id: Some(deck_id.clone()),
            html_meta: None,
        });
    }

    emit(
        100.0,
        &format!("已导出 {} 页原生动画视频片段！", slide_assets.len()),
        true,
    );

    Ok(PptImportResult {
        deck_name,
        source_path,
        slide_assets,
        used_engine: "powerpoint-com-video".to_string(),
    })
}
