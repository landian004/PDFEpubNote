import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { t } from "./i18n";
import type { Margins, TextChar } from "./types";

/**
 * 文件访问层。
 * Tauri 环境下走 Rust 命令直接读写本地文件；
 * 纯浏览器（vite dev）下退化为 <input type=file> + localStorage，仅用于开发调试。
 */

const devFiles = new Map<string, File>();

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export async function pickPdf(): Promise<string | null> {
  if (isTauri()) {
    const selected = await open({
      multiple: false,
      directory: false,
      filters: [{ name: t("dialog.filterPdf"), extensions: ["pdf"] }],
    });
    return typeof selected === "string" ? selected : null;
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pdf,application/pdf";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      devFiles.set(file.name, file);
      resolve(file.name);
    };
    input.click();
  });
}

export async function readPdf(path: string): Promise<ArrayBuffer> {
  if (isTauri()) {
    return invoke<ArrayBuffer>("read_pdf", { path });
  }
  const file = devFiles.get(path);
  if (!file) throw new Error(t("backend.missingSelected", { path }));
  return file.arrayBuffer();
}

/** 启动参数中携带的 PDF 路径 */
export async function startupPdf(): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string | null>("startup_pdf");
}

export interface NativePdfInfo {
  pageCount: number;
  pages: { width: number; height: number }[];
}

/** 使用 Rust 端 PDFium 原生引擎打开 PDF */
export async function openNativePdf(path: string): Promise<NativePdfInfo> {
  return invoke<NativePdfInfo>("open_pdf", { path });
}

/** 使用 PDFium 渲染指定页，返回 RGBA 像素 */
export async function renderNativePage(
  path: string,
  page: number,
  scale: number,
): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
  const buffer = await invoke<ArrayBuffer>("render_pdf_page", { path, page, scale });
  const view = new DataView(buffer);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  return { width, height, rgba: new Uint8ClampedArray(buffer, 8) };
}

/** 使用 PDFium 提取页面文字及字符边界框 */
export async function extractPageTextNative(path: string, page: number): Promise<TextChar[]> {
  return invoke<TextChar[]>("extract_page_text", { path, page });
}

export interface PdfOutlineEntry {
  title: string;
  page: number;
}

/** 使用 PDFium 提取 PDF 书签目录 */
export async function extractPdfOutlineNative(path: string): Promise<PdfOutlineEntry[]> {
  return invoke<PdfOutlineEntry[]>("extract_pdf_outline", { path });
}

export interface AutoCropPage {
  page: number;
  margins: Margins;
}

/** 使用 PDFium 按文字内容自动计算裁切边距；page 为空表示全部页面 */
export async function autoCropNative(path: string, page?: number): Promise<AutoCropPage[]> {
  return invoke<AutoCropPage[]>("auto_crop", { path, page: page ?? null });
}

/* ---------------- 侧车文件自定义保存目录 ---------------- */

const ANNOTATION_DIR_KEY = "pdfnote:annotationSaveDir";
const NOTES_DIR_KEY = "pdfnote:notesSaveDir";

/** 批注 JSON 自定义保存目录；空字符串表示默认保存在原文档旁 */
export function getAnnotationSaveDir(): string {
  try {
    return (localStorage.getItem(ANNOTATION_DIR_KEY) ?? "").trim();
  } catch {
    return "";
  }
}

export function setAnnotationSaveDir(dir: string): void {
  try {
    const cleaned = dir.trim();
    if (cleaned) localStorage.setItem(ANNOTATION_DIR_KEY, cleaned);
    else localStorage.removeItem(ANNOTATION_DIR_KEY);
  } catch {
    // 忽略存储失败
  }
}

/** 侧栏笔记 Markdown 自定义保存目录；空字符串表示默认保存在原文档旁 */
export function getNotesSaveDir(): string {
  try {
    return (localStorage.getItem(NOTES_DIR_KEY) ?? "").trim();
  } catch {
    return "";
  }
}

export function setNotesSaveDir(dir: string): void {
  try {
    const cleaned = dir.trim();
    if (cleaned) localStorage.setItem(NOTES_DIR_KEY, cleaned);
    else localStorage.removeItem(NOTES_DIR_KEY);
  } catch {
    // 忽略存储失败
  }
}

/** 选择保存目录；取消时返回 null */
export async function pickDirectory(): Promise<string | null> {
  if (isTauri()) {
    const selected = await open({
      directory: true,
      multiple: false,
      title: t("dialog.pickDirTitle"),
    });
    return typeof selected === "string" ? selected : null;
  }
  const dir = window.prompt(t("dialog.pickDirPrompt"), "");
  if (dir === null) return null;
  const cleaned = dir.trim();
  return cleaned || null;
}

export async function loadAnnotations(pdfPath: string): Promise<string | null> {
  const saveDir = getAnnotationSaveDir();
  if (isTauri()) {
    return invoke<string | null>("load_annotations", { pdfPath, saveDir: saveDir || null });
  }
  return localStorage.getItem(`pdfnote:dev:annotations:${saveDir}:${pdfPath}`);
}

export async function saveAnnotations(pdfPath: string, content: string): Promise<void> {
  const saveDir = getAnnotationSaveDir();
  if (isTauri()) {
    await invoke("save_annotations", { pdfPath, content, saveDir: saveDir || null });
    return;
  }
  localStorage.setItem(`pdfnote:dev:annotations:${saveDir}:${pdfPath}`, content);
}

export async function loadNotes(pdfPath: string): Promise<string> {
  const saveDir = getNotesSaveDir();
  if (isTauri()) {
    return invoke<string>("load_notes", { pdfPath, saveDir: saveDir || null });
  }
  return localStorage.getItem(`pdfnote:dev:notes:${saveDir}:${pdfPath}`) ?? "";
}

export async function saveNotes(pdfPath: string, content: string): Promise<void> {
  const saveDir = getNotesSaveDir();
  if (isTauri()) {
    await invoke("save_notes", { pdfPath, content, saveDir: saveDir || null });
    return;
  }
  localStorage.setItem(`pdfnote:dev:notes:${saveDir}:${pdfPath}`, content);
}

/* ---------------- 独立 Markdown 笔记文件 ---------------- */

export async function pickMarkdownFile(): Promise<string | null> {
  if (isTauri()) {
    const selected = await open({
      multiple: false,
      directory: false,
      filters: [{ name: t("dialog.filterMarkdown"), extensions: ["md", "markdown", "txt"] }],
    });
    return typeof selected === "string" ? selected : null;
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".md,.markdown,.txt,text/markdown,text/plain";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      devFiles.set(file.name, file);
      resolve(file.name);
    };
    input.click();
  });
}

export async function pickEpub(): Promise<string | null> {
  if (isTauri()) {
    const selected = await open({
      multiple: false,
      directory: false,
      filters: [{ name: t("dialog.filterEpub"), extensions: ["epub"] }],
    });
    return typeof selected === "string" ? selected : null;
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".epub,application/epub+zip";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      devFiles.set(file.name, file);
      resolve(file.name);
    };
    input.click();
  });
}

export async function readTextFile(path: string): Promise<string> {
  if (isTauri()) {
    return invoke<string>("read_text_file", { path });
  }
  const file = devFiles.get(path);
  if (file) return file.text();
  return localStorage.getItem(`pdfnote:dev:textfile:${path}`) ?? "";
}

export async function writeTextFile(path: string, content: string): Promise<void> {
  if (isTauri()) {
    await invoke("write_text_file", { path, content });
    return;
  }
  localStorage.setItem(`pdfnote:dev:textfile:${path}`, content);
}

/** 选择目录与文件名以新建 Markdown 笔记；返回完整路径，取消时返回 null */
export async function pickNewNotePath(defaultName: string): Promise<string | null> {
  if (isTauri()) {
    const selected = await save({
      defaultPath: defaultName,
      filters: [{ name: t("dialog.filterMarkdown"), extensions: ["md", "markdown"] }],
    });
    return typeof selected === "string" ? selected : null;
  }
  const dir = window.prompt(t("dialog.newNoteDirPrompt"), "");
  if (dir === null) return null;
  const cleaned = dir.trim().replace(/[\\/]+$/, "");
  if (!cleaned) return null;
  return `${cleaned}/${defaultName}`;
}

/** 判断本地文件是否存在 */
export async function pathExists(path: string): Promise<boolean> {
  if (isTauri()) {
    return invoke<boolean>("path_exists", { path });
  }
  if (devFiles.has(path)) return true;
  return localStorage.getItem(`pdfnote:dev:textfile:${path}`) !== null;
}

/**
 * 在指定路径新建笔记文件。
 * 文件不存在时创建空文件并返回 null；若已存在则返回已有内容（不覆盖原文件）。
 */
export async function createNoteFile(path: string): Promise<string | null> {
  if (isTauri()) {
    return invoke<string | null>("create_note_file", { path });
  }
  const key = `pdfnote:dev:textfile:${path}`;
  const existing = localStorage.getItem(key);
  if (existing !== null) return existing;
  localStorage.setItem(key, "");
  return null;
}

export interface AppNoteRecord {
  id: string;
  content: string;
}

/** 保存应用内自动托管的 Markdown 笔记（应用数据目录） */
export async function saveAppNote(id: string, content: string): Promise<void> {
  if (isTauri()) {
    await invoke("save_app_note", { id, content });
    return;
  }
  localStorage.setItem(`pdfnote:dev:appnote:${id}`, content);
}

export async function getNotesDir(): Promise<string> {
  if (isTauri()) {
    return invoke<string>("get_notes_dir");
  }
  return t("about.storageFallback");
}

export async function loadAppNote(id: string): Promise<string | null> {
  if (isTauri()) {
    return invoke<string | null>("load_app_note", { id });
  }
  return localStorage.getItem(`pdfnote:dev:appnote:${id}`);
}

export async function deleteAppNote(id: string): Promise<void> {
  if (isTauri()) {
    await invoke("delete_app_note", { id });
    return;
  }
  localStorage.removeItem(`pdfnote:dev:appnote:${id}`);
}

export async function listAppNotes(): Promise<AppNoteRecord[]> {
  if (isTauri()) {
    return invoke<AppNoteRecord[]>("list_app_notes");
  }
  const prefix = "pdfnote:dev:appnote:";
  const notes: AppNoteRecord[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(prefix)) continue;
    const content = localStorage.getItem(key) ?? "";
    if (!content.trim()) continue;
    notes.push({ id: key.slice(prefix.length), content });
  }
  notes.sort((a, b) => a.id.localeCompare(b.id));
  return notes;
}

/** 使用系统默认浏览器打开外部链接（仅允许 http/https/mailto） */
export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!/^(https?:|mailto:)/i.test(trimmed)) return;
  if (isTauri()) {
    await invoke("open_external_url", { url: trimmed });
    return;
  }
  window.open(trimmed, "_blank", "noopener,noreferrer");
}
