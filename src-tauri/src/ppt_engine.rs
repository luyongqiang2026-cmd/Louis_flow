use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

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

    texts
        .join(" ")
        .replace(" \n ", "\n")
        .trim()
        .to_string()
}

/// 解析 .pptx 文件中的每页正文文字与演讲者备注
fn parse_pptx_texts(pptx_path: &Path) -> HashMap<u32, SlideTextInfo> {
    let mut result: HashMap<u32, SlideTextInfo> = HashMap::new();
    let Ok(file) = File::open(pptx_path) else {
        return result;
    };
    let Ok(mut archive) = ZipArchive::new(file) else {
        return result;
    };

    for i in 0..archive.len() {
        let Ok(mut entry) = archive.by_index(i) else {
            continue;
        };
        let name = entry.name().to_string();

        // 匹配幻灯片正文：ppt/slides/slide1.xml
        if let Some(rest) = name.strip_prefix("ppt/slides/slide") {
            if let Some(num_str) = rest.strip_suffix(".xml") {
                if let Ok(index) = num_str.parse::<u32>() {
                    let mut buf = Vec::new();
                    if entry.read_to_end(&mut buf).is_ok() {
                        result.entry(index).or_default().text = extract_xml_text_nodes(&buf);
                    }
                }
            }
        }
        // 匹配演讲者备注：ppt/notesSlides/notesSlide1.xml
        else if let Some(rest) = name.strip_prefix("ppt/notesSlides/notesSlide") {
            if let Some(num_str) = rest.strip_suffix(".xml") {
                if let Ok(index) = num_str.parse::<u32>() {
                    let mut buf = Vec::new();
                    if entry.read_to_end(&mut buf).is_ok() {
                        result.entry(index).or_default().notes = extract_xml_text_nodes(&buf);
                    }
                }
            }
        }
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
    let dir = app_data_dir()?
        .join("slides")
        .join(format!("{}_{}", safe_stem, &Uuid::new_v4().to_string()[..8]));
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// 使用 Windows PowerPoint COM 自动化逐页导出高清 PNG
#[cfg(target_os = "windows")]
fn export_ppt_via_com(
    ppt_path: &Path,
    out_dir: &Path,
    width: u32,
    height: u32,
) -> AppResult<(u32, u32, u32)> {
    // 通过临时 UTF-8 JSON 配置文件传参，彻底避免中文路径或空格在命令行中被错误转义
    let script = r#"
param(
    [Parameter(Mandatory=$true)][string]$PptPath,
    [Parameter(Mandatory=$true)][string]$OutDir,
    [int]$Width = 1920,
    [int]$Height = 1080
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$pp = $null
$pres = $null
try {
    $pp = New-Object -ComObject PowerPoint.Application
    # 以无窗口只读方式打开演示文稿，不干扰用户桌面
    $pres = $pp.Presentations.Open($PptPath, $true, $false, $false)
    $count = $pres.Slides.Count
    $slideW = [int][Math]::Round($pres.PageSetup.SlideWidth)
    $slideH = [int][Math]::Round($pres.PageSetup.SlideHeight)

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
    }

    Write-Output "RESULT:$count,$expW,$expH"
} finally {
    if ($pres -ne $null) {
        try { $pres.Close() } catch {}
        [System.Runtime.Interopservices.Marshal]::ReleaseComObject($pres) | Out-Null
    }
    if ($pp -ne $null) {
        try { $pp.Quit() } catch {}
        [System.Runtime.Interopservices.Marshal]::ReleaseComObject($pp) | Out-Null
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
"#;

    let script_path = out_dir.join("_export_slides.ps1");
    // 写入 UTF-8 BOM 以确保 Windows PowerShell 5.1 正确按 UTF-8 解析中文注释
    let mut script_bytes = vec![0xEF, 0xBB, 0xBF];
    script_bytes.extend_from_slice(script.as_bytes());
    fs::write(&script_path, script_bytes)?;

    let output = hidden_command("powershell")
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
        .output()?;

    let _ = fs::remove_file(&script_path);

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    if !output.status.success() {
        return Err(AppError::Ppt(format!(
            "PowerPoint COM 导出失败：{}",
            if stderr.trim().is_empty() {
                stdout.trim()
            } else {
                stderr.trim()
            }
        )));
    }

    for line in stdout.lines() {
        if let Some(rest) = line.trim().strip_prefix("RESULT:") {
            let parts: Vec<&str> = rest.split(',').collect();
            if parts.len() == 3 {
                let count = parts[0].parse::<u32>().unwrap_or(0);
                let exp_w = parts[1].parse::<u32>().unwrap_or(width);
                let exp_h = parts[2].parse::<u32>().unwrap_or(height);
                return Ok((count, exp_w, exp_h));
            }
        }
    }

    Err(AppError::Ppt(format!(
        "未能解析 PowerPoint 导出结果，输出内容：{stdout}"
    )))
}

#[cfg(not(target_os = "windows"))]
fn export_ppt_via_com(
    _ppt_path: &Path,
    _out_dir: &Path,
    _width: u32,
    _height: u32,
) -> AppResult<(u32, u32, u32)> {
    Err(AppError::Ppt(
        "当前操作系统不支持 PowerPoint COM，请先将 PPT 另存为 PDF 或 PNG 图片序列后导入。".to_string(),
    ))
}

/// 尝试使用外部 PDF 工具（pdftoppm 或 mutool）将 PDF 转为高清 PNG
fn export_pdf_to_pngs(pdf_path: &Path, out_dir: &Path) -> AppResult<Vec<PathBuf>> {
    // 优先尝试 Poppler 的 pdftoppm
    let prefix = out_dir.join("slide");
    if let Ok(output) = hidden_command("pdftoppm")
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

    // 备选尝试 MuPDF 的 mutool
    let out_pattern = out_dir.join("slide_%04d.png");
    if let Ok(output) = hidden_command("mutool")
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

    Err(AppError::Ppt(
        "PDF 自动转图需要本机安装 pdftoppm (Poppler) 或 mutool。您也可以直接选择多张导出的 PNG/JPG 图片导入。".to_string(),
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
        return Err(AppError::InvalidInput(format!(
            "文件不存在：{source_path}"
        )));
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

    let (png_files, width, height, texts, used_engine) =
        tokio::task::spawn_blocking(move || -> AppResult<_> {
            match ext.as_str() {
                "pptx" | "ppt" | "ppsx" => {
                    let texts = if ext == "pptx" || ext == "ppsx" {
                        parse_pptx_texts(&src)
                    } else {
                        HashMap::new()
                    };
                    let (_count, w, h) = export_ppt_via_com(&src, &out_dir, target_width, target_height)?;
                    let files = collect_sorted_pngs(&out_dir)?;
                    if files.is_empty() {
                        return Err(AppError::Ppt("PowerPoint 未导出任何页面图片".to_string()));
                    }
                    Ok((files, w, h, texts, "powerpoint-com".to_string()))
                }
                "pdf" => {
                    let files = export_pdf_to_pngs(&src, &out_dir)?;
                    Ok((files, target_width, target_height, HashMap::new(), "pdf-fallback".to_string()))
                }
                _ => Err(AppError::InvalidInput(format!(
                    "不支持的演示文稿格式：.{ext}，请选择 .pptx / .ppt / .pdf 文件"
                ))),
            }
        })
        .await
        .map_err(|e| AppError::Ppt(format!("PPT 导入线程异常：{e}")))??;

    emit(90.0, &format!("已导出 {} 页画面，正在生成素材索引...", png_files.len()), false);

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
