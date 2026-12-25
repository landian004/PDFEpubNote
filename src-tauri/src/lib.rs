use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

#[cfg(not(target_os = "windows"))]
use tauri::Manager;
use pdfium_render::prelude::*;
use serde::Serialize;
use tauri::ipc::Response;

/// Windows 内嵌 PDFium 动态库，运行时释放到临时目录，保证单文件分发可用
#[cfg(target_os = "windows")]
const PDFIUM_DLL: &[u8] = include_bytes!("../vendor/pdfium.dll");

struct PdfEngineState {
    pdfium: &'static Pdfium,
    docs: HashMap<String, PdfDocument<'static>>,
}

static ENGINE: OnceLock<Result<Mutex<PdfEngineState>, String>> = OnceLock::new();

#[cfg(target_os = "windows")]
fn prepare_pdfium_library(_app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("pdf-note");
    fs::create_dir_all(&dir).map_err(|e| format!("创建运行库缓存目录失败: {e}"))?;
    let dll_path: PathBuf = dir.join("pdfium.dll");
    let need_write = match fs::metadata(&dll_path) {
        Ok(meta) => meta.len() != PDFIUM_DLL.len() as u64,
        Err(_) => true,
    };
    if need_write {
        fs::write(&dll_path, PDFIUM_DLL).map_err(|e| format!("释放 PDFium 运行库失败: {e}"))?;
    }
    Ok(dll_path)
}

/// Linux / macOS 从应用资源目录加载随包分发的 PDFium 动态库
#[cfg(not(target_os = "windows"))]
fn prepare_pdfium_library(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let lib_name = if cfg!(target_os = "macos") {
        "libpdfium.dylib"
    } else {
        "libpdfium.so"
    };
    let vendor_dir = if cfg!(target_os = "macos") {
        "vendor/macos-arm64"
    } else {
        "vendor/linux-x64"
    };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join(vendor_dir).join(lib_name));
        candidates.push(resource_dir.join(lib_name));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(lib_name));
            candidates.push(dir.join(vendor_dir).join(lib_name));
            candidates.push(dir.join("../Resources").join(vendor_dir).join(lib_name));
            candidates.push(dir.join("../Resources").join(lib_name));
            candidates.push(dir.join("../lib").join(vendor_dir).join(lib_name));
            candidates.push(dir.join("../lib").join(lib_name));
        }
    }
    if cfg!(debug_assertions) {
        candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(vendor_dir).join(lib_name));
    }
    for candidate in &candidates {
        if candidate.is_file() {
            return Ok(candidate.clone());
        }
    }
    Err(format!(
        "未找到 PDFium 运行库 {lib_name}，已检查: {}",
        candidates
            .iter()
            .map(|p| p.display().to_string())
            .collect::<Vec<_>>()
            .join("; ")
    ))
}

fn engine(app: &tauri::AppHandle) -> Result<&'static Mutex<PdfEngineState>, String> {
    let result = ENGINE.get_or_init(|| {
        let lib_path = prepare_pdfium_library(app)?;
        let bindings = Pdfium::bind_to_library(&lib_path)
            .map_err(|e| format!("加载 PDFium 失败: {e}"))?;
        let pdfium: &'static Pdfium = Box::leak(Box::new(Pdfium::new(bindings)));
        Ok(Mutex::new(PdfEngineState {
            pdfium,
            docs: HashMap::new(),
        }))
    });
    result.as_ref().map_err(|e| e.clone())
}

/// 侧车文件路径：`<pdf路径>.annotations.json`，不修改原 PDF
fn sidecar_path(pdf_path: &str, suffix: &str) -> PathBuf {
    PathBuf::from(format!("{pdf_path}.{suffix}"))
}

/// 侧车文件目标路径：指定自定义目录时保存为 `<目录>/<原文件名>.<suffix>`，
/// 否则保存为原文档旁的 `<pdf路径>.<suffix>`
fn sidecar_target(pdf_path: &str, suffix: &str, save_dir: Option<&str>) -> PathBuf {
    if let Some(dir) = save_dir.map(str::trim).filter(|d| !d.is_empty()) {
        let file_name = PathBuf::from(pdf_path)
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| "document".to_string());
        return PathBuf::from(dir).join(format!("{file_name}.{suffix}"));
    }
    sidecar_path(pdf_path, suffix)
}

fn write_sidecar(
    pdf_path: &str,
    suffix: &str,
    content: &str,
    save_dir: Option<&str>,
    fail_prefix: &str,
) -> Result<(), String> {
    let path = sidecar_target(pdf_path, suffix, save_dir);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建保存目录失败: {e}"))?;
        }
    }
    fs::write(&path, content).map_err(|e| format!("{fail_prefix}: {e}"))
}

/// 读取 PDF 原始字节，供 pdf.js 回退渲染使用
#[tauri::command]
fn read_pdf(path: String) -> Result<Response, String> {
    let bytes = fs::read(&path).map_err(|e| format!("读取 PDF 失败: {e}"))?;
    Ok(Response::new(bytes))
}

/// 命令行启动参数中的 PDF 路径（支持 "打开方式" / 拖到 exe 上启动）
#[tauri::command]
fn startup_pdf() -> Option<String> {
    std::env::args().skip(1).find(|arg| {
        let lower = arg.to_lowercase();
        !arg.starts_with('-') && lower.ends_with(".pdf") && std::path::Path::new(arg).is_file()
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativePageInfo {
    width: f32,
    height: f32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativePdfInfo {
    page_count: usize,
    pages: Vec<NativePageInfo>,
}

/// 使用 PDFium 原生引擎打开 PDF，返回页数与每页尺寸（pt）
#[tauri::command]
fn open_pdf(app: tauri::AppHandle, path: String) -> Result<NativePdfInfo, String> {
    let mutex = engine(&app)?;
    let mut state = mutex.lock().map_err(|_| "PDF 引擎状态异常".to_string())?;
    if !state.docs.contains_key(&path) {
        let bytes = fs::read(&path).map_err(|e| format!("读取 PDF 失败: {e}"))?;
        let doc = state
            .pdfium
            .load_pdf_from_byte_vec(bytes, None)
            .map_err(|e| format!("PDFium 解析 PDF 失败: {e}"))?;
        state.docs.insert(path.clone(), doc);
    }
    let doc = state.docs.get(&path).ok_or_else(|| "PDF 未加载".to_string())?;
    let mut pages = Vec::new();
    for page in doc.pages().iter() {
        pages.push(NativePageInfo {
            width: page.width().value,
            height: page.height().value,
        });
    }
    let page_count = pages.len();
    Ok(NativePdfInfo { page_count, pages })
}

/// 使用 PDFium 渲染指定页为 RGBA 位图。
/// 返回二进制：前 8 字节为小端 u32 宽度、高度，其后为 RGBA 像素数据。
#[tauri::command]
fn render_pdf_page(app: tauri::AppHandle, path: String, page: u32, scale: f32) -> Result<Response, String> {
    let mutex = engine(&app)?;
    let state = mutex.lock().map_err(|_| "PDF 引擎状态异常".to_string())?;
    let doc = state.docs.get(&path).ok_or_else(|| "PDF 尚未打开".to_string())?;
    let index = page.checked_sub(1).ok_or_else(|| "页码无效".to_string())?;
    let p = doc
        .pages()
        .get(index as i32)
        .map_err(|e| format!("获取页面失败: {e}"))?;
    let target_width = (p.width().value * scale).round().clamp(1.0, 8000.0) as i32;
    let config = PdfRenderConfig::new()
        .set_target_width(target_width)
        .set_clear_color(PdfColor::WHITE);
    let bitmap = p
        .render_with_config(&config)
        .map_err(|e| format!("PDFium 渲染页面失败: {e}"))?;
    let width = bitmap.width() as u32;
    let height = bitmap.height() as u32;
    let rgba = bitmap.as_rgba_bytes();

    let mut out = Vec::with_capacity(8 + rgba.len());
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    out.extend_from_slice(&rgba);
    Ok(Response::new(out))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeOutlineItem {
    title: String,
    page: u32,
}

/// 提取 PDF 书签目录（标题与 1 起始页码）
#[tauri::command]
fn extract_pdf_outline(app: tauri::AppHandle, path: String) -> Result<Vec<NativeOutlineItem>, String> {
    let mutex = engine(&app)?;
    let state = mutex.lock().map_err(|_| "PDF 引擎状态异常".to_string())?;
    let doc = state.docs.get(&path).ok_or_else(|| "PDF 尚未打开".to_string())?;
    let mut out = Vec::new();
    for bookmark in doc.bookmarks().iter() {
        let Some(title) = bookmark.title() else {
            continue;
        };
        if title.trim().is_empty() {
            continue;
        }
        let page = bookmark
            .destination()
            .and_then(|dest| dest.page_index().ok())
            .map(|index| (index + 1) as u32)
            .unwrap_or(0);
        if page >= 1 {
            out.push(NativeOutlineItem { title, page });
        }
    }
    Ok(out)
}

#[derive(Serialize)]
struct NativeTextChar {
    ch: String,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
}

/// 提取指定页的文字及每个字符的边界框（页面点坐标，左上角为原点）
#[tauri::command]
fn extract_page_text(app: tauri::AppHandle, path: String, page: u32) -> Result<Vec<NativeTextChar>, String> {
    let mutex = engine(&app)?;
    let state = mutex.lock().map_err(|_| "PDF 引擎状态异常".to_string())?;
    let doc = state.docs.get(&path).ok_or_else(|| "PDF 尚未打开".to_string())?;
    let index = page.checked_sub(1).ok_or_else(|| "页码无效".to_string())?;
    let p = doc
        .pages()
        .get(index as i32)
        .map_err(|e| format!("获取页面失败: {e}"))?;
    let page_h = p.height().value;
    let text = p.text().map_err(|e| format!("提取文字失败: {e}"))?;
    let mut out = Vec::new();
    for c in text.chars().iter() {
        let Some(uc) = c.unicode_char() else { continue };
        if uc.is_control() {
            continue;
        }
        let bounds = match c.loose_bounds().or_else(|_| c.tight_bounds()) {
            Ok(b) => b,
            Err(_) => continue,
        };
        let w = bounds.right().value - bounds.left().value;
        let h = bounds.top().value - bounds.bottom().value;
        if !(w > 0.0 && h > 0.0) {
            continue;
        }
        // PDF 页面坐标系原点在左下角，转换为左上角坐标系
        out.push(NativeTextChar {
            ch: uc.to_string(),
            x: bounds.left().value,
            y: page_h - bounds.top().value,
            w,
            h,
        });
    }
    Ok(out)
}

#[derive(Serialize)]
struct NativeMargins {
    top: f32,
    right: f32,
    bottom: f32,
    left: f32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AutoCropResult {
    page: u32,
    margins: NativeMargins,
}

/// 按文字内容自动计算裁切边距：左右各保留约 1 个字符宽度，上下各保留约 1 个字符高度
#[tauri::command]
fn auto_crop(app: tauri::AppHandle, path: String, page: Option<u32>) -> Result<Vec<AutoCropResult>, String> {
    let mutex = engine(&app)?;
    let state = mutex.lock().map_err(|_| "PDF 引擎状态异常".to_string())?;
    let doc = state.docs.get(&path).ok_or_else(|| "PDF 尚未打开".to_string())?;
    let page_count = doc.pages().len();
    let indices: Vec<i32> = match page {
        Some(p) => {
            let index = p.checked_sub(1).ok_or_else(|| "页码无效".to_string())? as i32;
            if index < 0 || index >= page_count {
                return Err("页码超出范围".to_string());
            }
            vec![index]
        }
        None => (0..page_count).collect(),
    };

    let mut results = Vec::new();
    for index in indices {
        let p = doc
            .pages()
            .get(index)
            .map_err(|e| format!("获取页面失败: {e}"))?;
        let page_w = p.width().value;
        let page_h = p.height().value;
        let text = p.text().map_err(|e| format!("提取文字失败: {e}"))?;
        let mut min_x = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        let mut min_y = f32::INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        let mut sum_w = 0.0f32;
        let mut sum_h = 0.0f32;
        let mut count = 0.0f32;

        for c in text.chars().iter() {
            let Some(uc) = c.unicode_char() else { continue };
            if uc.is_control() || uc.is_whitespace() {
                continue;
            }
            let bounds = match c.loose_bounds().or_else(|_| c.tight_bounds()) {
                Ok(b) => b,
                Err(_) => continue,
            };
            let l = bounds.left().value;
            let r = bounds.right().value;
            let t = page_h - bounds.top().value;
            let b = page_h - bounds.bottom().value;
            let w = r - l;
            let h = b - t;
            if !(l.is_finite() && r.is_finite() && t.is_finite() && b.is_finite()) || w <= 0.0 || h <= 0.0
            {
                continue;
            }
            min_x = min_x.min(l);
            max_x = max_x.max(r);
            min_y = min_y.min(t);
            max_y = max_y.max(b);
            sum_w += w;
            sum_h += h;
            count += 1.0;
        }
        if count == 0.0 || !min_x.is_finite() {
            // 本页没有可选文字，跳过
            continue;
        }
        let avg_w = (sum_w / count).max(1.0);
        let avg_h = (sum_h / count).max(1.0);

        let mut left = (min_x - avg_w).max(0.0);
        let mut right = (page_w - max_x - avg_w).max(0.0);
        let mut top = (min_y - avg_h).max(0.0);
        let mut bottom = (page_h - max_y - avg_h).max(0.0);

        // 裁切后至少保留 20pt 的内容区域
        let min_keep = 20.0f32;
        if left + right > page_w - min_keep {
            let k = (page_w - min_keep).max(0.0) / (left + right);
            left *= k;
            right *= k;
        }
        if top + bottom > page_h - min_keep {
            let k = (page_h - min_keep).max(0.0) / (top + bottom);
            top *= k;
            bottom *= k;
        }

        results.push(AutoCropResult {
            page: (index + 1) as u32,
            margins: NativeMargins {
                top,
                right,
                bottom,
                left,
            },
        });
    }
    Ok(results)
}

/// 读取标注/裁切 JSON，不存在时返回 null
#[tauri::command]
fn load_annotations(pdf_path: String, save_dir: Option<String>) -> Result<Option<String>, String> {
    let path = sidecar_target(&pdf_path, "annotations.json", save_dir.as_deref());
    if !path.exists() {
        return Ok(None);
    }
    fs::read_to_string(&path)
        .map(Some)
        .map_err(|e| format!("读取标注文件失败: {e}"))
}

/// 保存标注/裁切 JSON
#[tauri::command]
fn save_annotations(pdf_path: String, content: String, save_dir: Option<String>) -> Result<(), String> {
    write_sidecar(&pdf_path, "annotations.json", &content, save_dir.as_deref(), "保存标注失败")
}

/// 读取笔记 Markdown，不存在时返回空字符串
#[tauri::command]
fn load_notes(pdf_path: String, save_dir: Option<String>) -> Result<String, String> {
    let path = sidecar_target(&pdf_path, "notes.md", save_dir.as_deref());
    if !path.exists() {
        return Ok(String::new());
    }
    fs::read_to_string(&path).map_err(|e| format!("读取笔记失败: {e}"))
}

/// 保存笔记 Markdown
#[tauri::command]
fn save_notes(pdf_path: String, content: String, save_dir: Option<String>) -> Result<(), String> {
    write_sidecar(&pdf_path, "notes.md", &content, save_dir.as_deref(), "保存笔记失败")
}

/// 读取任意文本文件（用于独立的 Markdown 笔记标签页）
#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("读取文本文件失败: {e}"))
}

/// 写入任意文本文件
#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    fs::write(&path, content).map_err(|e| format!("保存文本文件失败: {e}"))
}

/// 判断文件是否存在（用于启动恢复标签时跳过已被删除的文件）
#[tauri::command]
fn path_exists(path: String) -> bool {
    PathBuf::from(path).is_file()
}

/// 在指定路径新建 Markdown 笔记文件。
/// 文件不存在时创建空文件并返回 None；文件已存在时返回其原内容（避免覆盖已有笔记）。
#[tauri::command]
fn create_note_file(path: String) -> Result<Option<String>, String> {
    let p = PathBuf::from(&path);
    if p.exists() {
        if p.is_dir() {
            return Err("所选路径是文件夹，请指定 .md 文件名".to_string());
        }
        return fs::read_to_string(&p)
            .map(Some)
            .map_err(|e| format!("读取已有笔记失败: {e}"));
    }
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建笔记目录失败: {e}"))?;
        }
    }
    fs::write(&p, "").map_err(|e| format!("新建笔记失败: {e}"))?;
    Ok(None)
}

#[derive(Serialize)]
struct AppNote {
    id: String,
    content: String,
}

fn notes_dir() -> Result<PathBuf, String> {
    // 用户文档文件夹下的 pdf-note/notes 目录
    let base = dirs::document_dir().ok_or_else(|| "无法定位用户文档文件夹".to_string())?;
    let dir = base.join("pdf-note").join("notes");
    fs::create_dir_all(&dir).map_err(|e| format!("创建笔记目录失败: {e}"))?;
    Ok(dir)
}

fn safe_note_id(id: &str) -> String {
    let cleaned: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if cleaned.is_empty() {
        "note".to_string()
    } else {
        cleaned
    }
}

/// 保存应用内自动托管的 Markdown 笔记（存于应用数据目录）
#[tauri::command]
fn save_app_note(id: String, content: String) -> Result<(), String> {
    let path = notes_dir()?.join(format!("{}.md", safe_note_id(&id)));
    fs::write(&path, content).map_err(|e| format!("保存笔记失败: {e}"))
}

/// 返回应用内托管笔记的存储目录路径
#[tauri::command]
fn get_notes_dir() -> Result<String, String> {
    Ok(notes_dir()?.to_string_lossy().to_string())
}

/// 读取应用内托管笔记
#[tauri::command]
fn load_app_note(id: String) -> Result<Option<String>, String> {
    let path = notes_dir()?.join(format!("{}.md", safe_note_id(&id)));
    if !path.exists() {
        return Ok(None);
    }
    fs::read_to_string(&path)
        .map(Some)
        .map_err(|e| format!("读取笔记失败: {e}"))
}

/// 删除应用内托管笔记
#[tauri::command]
fn delete_app_note(id: String) -> Result<(), String> {
    let path = notes_dir()?.join(format!("{}.md", safe_note_id(&id)));
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("删除笔记失败: {e}"))?;
    }
    Ok(())
}

/// 使用系统默认浏览器打开外部链接（仅允许 http/https/mailto）
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_lowercase();
    if !(lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:"))
    {
        return Err("不支持的链接协议".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .spawn()
            .map_err(|e| format!("打开链接失败: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("打开链接失败: {e}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("打开链接失败: {e}"))?;
        Ok(())
    }
}

/// 列出所有非空的应用内托管笔记（用于重启后恢复标签页）
#[tauri::command]
fn list_app_notes() -> Result<Vec<AppNote>, String> {
    let dir = notes_dir()?;
    let mut notes = Vec::new();
    let entries = fs::read_dir(&dir).map_err(|e| format!("读取笔记目录失败: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if let Ok(content) = fs::read_to_string(&path) {
            if !content.trim().is_empty() {
                notes.push(AppNote {
                    id: id.to_string(),
                    content,
                });
            }
        }
    }
    notes.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(notes)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // wry 在 Linux 上默认调用 set_enable_preedit(false)，fcitx5 等输入法的预编辑文本
            // 只能显示在输入法自己的候选窗口中，无法嵌入到输入框内；此处重新启用预编辑。
            #[cfg(target_os = "linux")]
            {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.with_webview(|webview| {
                        use webkit2gtk::{InputMethodContextExt, WebViewExt};
                        if let Some(context) = webview.inner().input_method_context() {
                            context.set_enable_preedit(true);
                        }
                    });
                }
            }
            #[cfg(not(target_os = "linux"))]
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_pdf,
            startup_pdf,
            open_pdf,
            render_pdf_page,
            extract_pdf_outline,
            extract_page_text,
            auto_crop,
            load_annotations,
            save_annotations,
            load_notes,
            save_notes,
            read_text_file,
            write_text_file,
            path_exists,
            create_note_file,
            save_app_note,
            load_app_note,
            get_notes_dir,
            delete_app_note,
            list_app_notes,
            open_external_url
        ])
        .run(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");
}
