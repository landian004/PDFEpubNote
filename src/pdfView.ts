import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import type { Margins, PageInfo, TextChar } from "./types";
import {
  autoCropNative,
  extractPageTextNative,
  extractPdfOutlineNative,
  isTauri,
  openNativePdf,
  readPdf,
  renderNativePage,
} from "./backend";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export type Tool = "select" | "highlight" | "underline" | "rect" | "ink" | "crop";

export interface OutlineEntry {
  title: string;
  /** 1 起始页码 */
  page: number;
  level: number;
}

/** 自动裁切边距：按文字范围裁掉四周空白，左右留约 1 个字符宽度，上下留约 1 个字符高度 */
export function computeAutoCropMargins(chars: TextChar[], pageW: number, pageH: number): Margins | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let sumW = 0;
  let sumH = 0;
  let count = 0;
  for (const c of chars) {
    if (!c.ch.trim() || !(c.w > 0 && c.h > 0)) continue;
    minX = Math.min(minX, c.x);
    maxX = Math.max(maxX, c.x + c.w);
    minY = Math.min(minY, c.y);
    maxY = Math.max(maxY, c.y + c.h);
    sumW += c.w;
    sumH += c.h;
    count++;
  }
  if (count === 0 || !Number.isFinite(minX)) return null;
  const avgW = Math.max(1, sumW / count);
  const avgH = Math.max(1, sumH / count);
  let left = Math.max(0, minX - avgW);
  let right = Math.max(0, pageW - maxX - avgW);
  let top = Math.max(0, minY - avgH);
  let bottom = Math.max(0, pageH - maxY - avgH);
  const minKeep = 20;
  if (left + right > pageW - minKeep) {
    const k = Math.max(0, pageW - minKeep) / (left + right);
    left *= k;
    right *= k;
  }
  if (top + bottom > pageH - minKeep) {
    const k = Math.max(0, pageH - minKeep) / (top + bottom);
    top *= k;
    bottom *= k;
  }
  return { top, right, bottom, left };
}

interface PageShell {
  num: number;
  shell: HTMLDivElement;
  cropEl: HTMLDivElement;
  canvas: HTMLCanvasElement;
  host: HTMLDivElement;
  fullW: number;
  fullH: number;
  /** 当前页实际缩放（CSS px / pt）；适应宽度模式下按每页裁切后的宽度分别计算 */
  zoom: number;
  rendered: boolean;
  rendering: boolean;
  /** 当前是否位于滚动容器的预渲染范围（含 rootMargin）内 */
  visible: boolean;
}

/**
 * 渲染引擎抽象：
 * - Tauri 环境：Rust + PDFium 原生引擎渲染页面位图（NativePdfEngine）
 * - 浏览器开发/回退：pdf.js 渲染（PdfJsEngine）
 */
interface PdfEngine {
  readonly pageInfos: PageInfo[];
  /** 将指定页按 scale（像素/点）渲染到 canvas，并设置 canvas 像素尺寸 */
  render(page: number, scale: number, canvas: HTMLCanvasElement): Promise<void>;
  /** 提取指定页文字及字符边界框 */
  extractText(page: number): Promise<TextChar[]>;
  /** 自动计算裁切边距；page 为空表示全部页面 */
  autoCrop(page?: number): Promise<Record<number, Margins>>;
  /** 提取 PDF 目录（书签） */
  getOutline(): Promise<OutlineEntry[]>;
  destroy(): Promise<void>;
}

/** 原生引擎：调用 Rust 命令，由 PDFium 输出 RGBA 位图 */
class NativePdfEngine implements PdfEngine {
  readonly pageInfos: PageInfo[];

  private constructor(
    private readonly path: string,
    pageInfos: PageInfo[],
  ) {
    this.pageInfos = pageInfos;
  }

  static async create(path: string): Promise<NativePdfEngine> {
    const info = await openNativePdf(path);
    const pageInfos = info.pages.map((p, index) => ({
      num: index + 1,
      width: p.width,
      height: p.height,
    }));
    return new NativePdfEngine(path, pageInfos);
  }

  async render(page: number, scale: number, canvas: HTMLCanvasElement): Promise<void> {
    const { width, height, rgba } = await renderNativePage(this.path, page, scale);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("无法获取 2D 画布上下文");
    ctx.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  }

  async extractText(page: number): Promise<TextChar[]> {
    return extractPageTextNative(this.path, page);
  }

  async autoCrop(page?: number): Promise<Record<number, Margins>> {
    const list = await autoCropNative(this.path, page);
    const result: Record<number, Margins> = {};
    for (const item of list) result[item.page] = item.margins;
    return result;
  }

  async getOutline(): Promise<OutlineEntry[]> {
    const list = await extractPdfOutlineNative(this.path);
    return list.map((item) => ({ title: item.title, page: item.page, level: 0 }));
  }

  async destroy(): Promise<void> {
    // PDFium 文档由 Rust 端统一缓存管理
  }
}

/** 回退引擎：pdf.js 解析与 Canvas 渲染 */
class PdfJsEngine implements PdfEngine {
  readonly pageInfos: PageInfo[];

  private constructor(
    private readonly loadingTask: PDFDocumentLoadingTask,
    private readonly pdf: PDFDocumentProxy,
    pageInfos: PageInfo[],
  ) {
    this.pageInfos = pageInfos;
  }

  static async create(data: Uint8Array): Promise<PdfJsEngine> {
    const loadingTask = pdfjsLib.getDocument({ data });
    const pdf = await loadingTask.promise;
    const pageInfos: PageInfo[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      pageInfos.push({ num: i, width: vp.width, height: vp.height });
    }
    return new PdfJsEngine(loadingTask, pdf, pageInfos);
  }

  async render(pageNum: number, scale: number, canvas: HTMLCanvasElement): Promise<void> {
    const page = await this.pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale });
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("无法获取 2D 画布上下文");
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
  }

  async extractText(pageNum: number): Promise<TextChar[]> {
    const page = await this.pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1 });
    const vt = viewport.transform;
    const content = await page.getTextContent();
    const chars: TextChar[] = [];
    for (const item of content.items) {
      if (!("str" in item) || !item.str) continue;
      const tx = item.transform as number[];
      // pdf.js 的 item.transform 使用 PDF 用户空间（左下角原点），需经 viewport 变换到页面左上角坐标
      const c = vt[0] * tx[2] + vt[2] * tx[3];
      const d = vt[1] * tx[2] + vt[3] * tx[3];
      const fontSize = Math.hypot(c, d) || Math.abs(d) || 10;
      const x0 = vt[0] * tx[4] + vt[2] * tx[5] + vt[4];
      const baseline = vt[1] * tx[4] + vt[3] * tx[5] + vt[5];
      const len = item.str.length;
      const cw = item.width / Math.max(1, len);
      const top = baseline - fontSize * 0.8;
      for (let i = 0; i < len; i++) {
        const ch = item.str[i];
        if (ch === "\n" || ch === "\r") continue;
        chars.push({ ch, x: x0 + cw * i, y: top, w: cw, h: fontSize });
      }
    }
    return chars;
  }

  async autoCrop(page?: number): Promise<Record<number, Margins>> {
    const result: Record<number, Margins> = {};
    const targets = page ? [page] : this.pageInfos.map((p) => p.num);
    for (const num of targets) {
      const info = this.pageInfos[num - 1];
      if (!info) continue;
      const chars = await this.extractText(num);
      const m = computeAutoCropMargins(chars, info.width, info.height);
      if (m) result[num] = m;
    }
    return result;
  }

  async getOutline(): Promise<OutlineEntry[]> {
    interface JsOutlineNode {
      title: string;
      dest: unknown;
      items?: JsOutlineNode[];
    }
    const outline = (await this.pdf.getOutline()) as unknown as JsOutlineNode[] | null;
    if (!outline || outline.length === 0) return [];
    const out: OutlineEntry[] = [];
    const resolveDest = async (dest: unknown): Promise<number> => {
      try {
        let explicit: unknown = dest;
        if (typeof explicit === "string") {
          explicit = await this.pdf.getDestination(explicit);
        }
        if (!Array.isArray(explicit) || explicit.length === 0) return 0;
        const ref = explicit[0] as Parameters<PDFDocumentProxy["getPageIndex"]>[0];
        const index = await this.pdf.getPageIndex(ref);
        return index + 1;
      } catch {
        return 0;
      }
    };
    const walk = async (items: JsOutlineNode[], level: number): Promise<void> => {
      for (const item of items) {
        const page = await resolveDest(item.dest);
        if (page >= 1) out.push({ title: item.title, page, level });
        if (item.items && item.items.length > 0) await walk(item.items, level + 1);
      }
    };
    await walk(outline, 0);
    return out;
  }

  async destroy(): Promise<void> {
    await this.loadingTask.destroy();
  }
}

export interface PageRenderInfo {
  page: number;
  /** Konva 标注挂载容器 */
  host: HTMLDivElement;
  /** 裁切后的页面显示区域 */
  cropEl: HTMLDivElement;
  /** 文本选区高亮层 */
  selectEl: HTMLDivElement;
  cropW: number;
  cropH: number;
}

export interface PdfReadingProgress {
  /** 当前页页码（从 1 开始） */
  page: number;
  /** 当前页顶部相对滚动容器顶部的偏移，按页面高度归一化（正值表示已向下滚动进入该页） */
  offsetRatio: number;
}

export interface PdfViewerOptions {
  /** 页面容器（#pdf-pages） */
  container: HTMLElement;
  /** 滚动容器（#pdf-scroll） */
  scrollEl: HTMLElement;
  /** 取得某页生效的裁切边距 */
  getMargins: (page: number) => Margins;
  /** 页面 canvas 渲染完成后回调，用于挂载 Konva 标注层与文本选择层 */
  onPageRendered: (info: PageRenderInfo) => void;
  /** 页面文字提取完成后回调 */
  onTextReady?: (page: number, chars: TextChar[]) => void;
  /** 重建页面（缩放/裁切）前回调，用于销毁旧的标注层 */
  onBeforeRebuild?: () => void;
  onZoomChange?: (zoom: number, fitWidth: boolean) => void;
  onPageChange?: (page: number) => void;
}



export class PdfViewer {
  private opts: PdfViewerOptions;
  private engine: PdfEngine | null = null;
  private pages: PageShell[] = [];
  private pageInfos: PageInfo[] = [];
  /** 手动缩放模式下所有页统一的缩放；适应宽度模式下作为当前页缩放的参考值 */
  private zoom = 1;
  private fitWidth = true;
  private generation = 0;
  private observer: IntersectionObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private scrollRaf = 0;
  private currentPage = 1;
  private lastFitWidth = 0;
  private hiDpi = false;
  private textCache = new Map<number, TextChar[]>();
  private textLoading = new Set<number>();
  /** 待渲染队列：按当前页距离优先调度，并丢弃已滚出视口的中间页 */
  private renderQueue: PageShell[] = [];
  private activeRender: PageShell | null = null;
  /** 低优先级文字提取队列：避免和可见页面渲染争抢 PDFium 锁 */
  private textQueue: PageShell[] = [];
  private textTimer = 0;
  private textBusy = false;

  constructor(opts: PdfViewerOptions) {
    this.opts = opts;
    this.opts.scrollEl.addEventListener("scroll", this.handleScroll, { passive: true });
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.opts.scrollEl);
  }

  get hasDocument(): boolean {
    return this.engine !== null;
  }

  get pageCount(): number {
    return this.pageInfos.length;
  }

  /** 指定页（默认当前页）的实际缩放 */
  getZoom(page?: number): number {
    const num = page ?? this.currentPage;
    const shell = this.pages.find((p) => p.num === num);
    if (shell) return shell.zoom;
    if (this.fitWidth) return this.computeFitZoom(num);
    return this.zoom;
  }

  getCurrentPage(): number {
    return this.currentPage;
  }

  /** 读取当前阅读进度（页码 + 页内偏移），用于标签切换与重启恢复 */
  getReadingProgress(): PdfReadingProgress {
    if (!this.pages.length) return { page: this.currentPage, offsetRatio: 0 };
    const scrollRect = this.opts.scrollEl.getBoundingClientRect();
    // 直接按当前滚动位置计算所在页，避免 currentPage 依赖 rAF 更新而滞后
    let pageNum = 1;
    for (const p of this.pages) {
      const top = p.cropEl.getBoundingClientRect().top - scrollRect.top;
      if (top <= 140) pageNum = p.num;
      else break;
    }
    const shell = this.pages.find((p) => p.num === pageNum) ?? this.pages[0];
    const pageRect = shell.cropEl.getBoundingClientRect();
    const offsetRatio =
      pageRect.height > 0 ? (scrollRect.top - pageRect.top) / pageRect.height : 0;
    return {
      page: shell.num,
      offsetRatio: Math.max(-1, Math.min(2, offsetRatio)),
    };
  }

  /** 恢复阅读进度：先定位到对应页，再按页面高度比例还原页内滚动偏移 */
  restoreReadingProgress(progress: PdfReadingProgress): void {
    if (!this.pages.length) return;
    const pageCount = this.pageInfos.length;
    const page = Math.min(pageCount, Math.max(1, Math.round(progress.page) || 1));
    const shell = this.pages.find((p) => p.num === page) ?? this.pages[0];
    if (!shell) return;
    const scrollEl = this.opts.scrollEl;
    this.setCurrentPage(shell.num);
    const scrollRect = scrollEl.getBoundingClientRect();
    const pageRect = shell.cropEl.getBoundingClientRect();
    const currentRatio =
      pageRect.height > 0 ? (scrollRect.top - pageRect.top) / pageRect.height : 0;
    const desiredRatio = Math.max(-1, Math.min(2, progress.offsetRatio || 0));
    const delta = (desiredRatio - currentRatio) * pageRect.height;
    const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    scrollEl.scrollTop = Math.min(maxScroll, Math.max(0, scrollEl.scrollTop + delta));
    this.handleScroll();
  }

  getPageInfo(page: number): PageInfo | undefined {
    return this.pageInfos[page - 1];
  }

  /** 打开 PDF：Tauri 下优先 PDFium 原生渲染，失败时回退 pdf.js */
  async load(path: string): Promise<void> {
    await this.destroyDocument();

    let engine: PdfEngine | null = null;
    if (isTauri()) {
      try {
        engine = await NativePdfEngine.create(path);
      } catch (nativeErr) {
        console.warn("PDFium 原生渲染不可用，回退到 pdf.js：", nativeErr);
      }
    }
    if (!engine) {
      const buffer = await readPdf(path);
      engine = await PdfJsEngine.create(new Uint8Array(buffer));
    }
    this.engine = engine;
    this.pageInfos = engine.pageInfos;
    this.textCache.clear();
    this.textLoading.clear();
    this.currentPage = 1;
    this.fitWidth = true;
    this.zoom = this.computeFitZoom(1);
    this.opts.scrollEl.scrollTop = 0;
    this.rebuild(false);
  }

  async destroyDocument(): Promise<void> {
    this.generation++;
    this.clearShells();
    const engine = this.engine;
    this.engine = null;
    if (engine) await engine.destroy();
    this.pageInfos = [];
    this.opts.container.innerHTML = "";
  }

  async destroy(): Promise<void> {
    await this.destroyDocument();
    this.opts.scrollEl.removeEventListener("scroll", this.handleScroll);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  setZoom(zoom: number): void {
    if (!this.engine) return;
    this.fitWidth = false;
    this.zoom = Math.min(8, Math.max(0.35, zoom));
    this.rebuild(true);
  }

  zoomBy(delta: number): void {
    this.setZoom(this.getZoom() + delta);
  }

  fitToWidth(): void {
    if (!this.engine) return;
    this.fitWidth = true;
    this.zoom = this.computeFitZoom(this.currentPage);
    this.rebuild(true);
  }

  /** 高分屏高清渲染开关：开启后按屏幕像素密度（至少 2x、最高 4x）渲染页面 */
  setHiDpi(enabled: boolean): void {
    this.hiDpi = enabled;
    if (!this.engine) return;
    this.rebuild(true);
  }

  private getRenderDpr(): number {
    const device = window.devicePixelRatio || 1;
    return this.hiDpi ? Math.min(4, Math.max(2, device)) : Math.min(device, 2);
  }

  /** 裁切或标注配置变化后重建页面 */
  relayout(): void {
    if (!this.engine) return;
    if (this.fitWidth) this.zoom = this.computeFitZoom(this.currentPage);
    this.rebuild(true);
  }

  /**
   * 重新渲染已渲染的页面：
   * - WebKitGTK 在切换到其他标签（工作区 display:none）后可能丢失 canvas 内容，回到 PDF 时需要重绘；
   * - 绿豆沙主题切换后需要重新渲染以更新写入 canvas 的色调。
   */
  refreshRenderedPages(): void {
    if (!this.engine || this.pages.length === 0) return;
    const scrollRect = this.opts.scrollEl.getBoundingClientRect();
    const hasLayout = scrollRect.width > 0 && scrollRect.height > 0;
    const margin = 600;
    for (const p of this.pages) {
      if (p.rendering) continue;
      if (hasLayout) {
        const r = p.cropEl.getBoundingClientRect();
        p.visible = r.bottom > scrollRect.top - margin && r.top < scrollRect.bottom + margin;
      }
      if (p.rendered) {
        p.rendered = false;
        if (p.visible || p.num === this.currentPage) this.enqueueRender(p);
      } else if (p.visible || p.num === this.currentPage) {
        this.enqueueRender(p);
      }
    }
  }

  scrollToPage(page: number): void {
    const shell = this.pages.find((p) => p.num === page);
    if (!shell) return;
    const scrollRect = this.opts.scrollEl.getBoundingClientRect();
    const pageRect = shell.cropEl.getBoundingClientRect();
    const top = Math.max(0, this.opts.scrollEl.scrollTop + (pageRect.top - scrollRect.top) - 16);
    const farJump = Math.abs(page - this.currentPage) > 2;
    this.setCurrentPage(page);
    if (farJump) {
      // 远距离跳转直接定位，避免平滑滚动途径大量中间页触发无效渲染
      this.renderQueue = [];
      this.opts.scrollEl.scrollTop = top;
      shell.visible = true;
      if (!shell.rendered) this.enqueueRender(shell, true);
    } else {
      this.opts.scrollEl.scrollTo({ top, behavior: "smooth" });
      if (!shell.rendered) this.enqueueRender(shell, true);
    }
  }

  /** 滚动到指定页上的批注位置（页面点坐标），使批注位于可视区域中央 */
  scrollToAnnotation(page: number, rect: { x: number; y: number; w: number; h: number }): void {
    const shell = this.pages.find((p) => p.num === page);
    if (!shell) return;
    const scrollEl = this.opts.scrollEl;
    const scrollRect = scrollEl.getBoundingClientRect();
    const pageRect = shell.cropEl.getBoundingClientRect();
    const m = this.opts.getMargins(page);
    const zoom = shell.zoom;
    const pageTop = scrollEl.scrollTop + (pageRect.top - scrollRect.top);
    const pageLeft = scrollEl.scrollLeft + (pageRect.left - scrollRect.left);
    const annTop = (rect.y - m.top) * zoom;
    const annLeft = (rect.x - m.left) * zoom;
    const annW = Math.max(1, rect.w * zoom);
    const annH = Math.max(1, rect.h * zoom);
    const clampedTop = Math.min(Math.max(annTop, 0), Math.max(0, pageRect.height - annH));
    const clampedLeft = Math.min(Math.max(annLeft, 0), Math.max(0, pageRect.width - annW));
    const viewportH = scrollEl.clientHeight;
    const viewportW = scrollEl.clientWidth;
    const maxScrollTop = Math.max(0, scrollEl.scrollHeight - viewportH);
    const maxScrollLeft = Math.max(0, scrollEl.scrollWidth - viewportW);
    const top = Math.min(
      maxScrollTop,
      Math.max(0, pageTop + clampedTop + annH / 2 - viewportH / 2),
    );
    const left = Math.min(
      maxScrollLeft,
      Math.max(0, pageLeft + clampedLeft + annW / 2 - viewportW / 2),
    );
    const farJump =
      Math.abs(page - this.currentPage) > 2 || Math.abs(top - scrollEl.scrollTop) > viewportH * 3;
    this.setCurrentPage(page);
    shell.visible = true;
    if (farJump) {
      this.renderQueue = [];
      scrollEl.scrollTop = top;
      scrollEl.scrollLeft = left;
      if (!shell.rendered) this.enqueueRender(shell, true);
    } else {
      scrollEl.scrollTo({ top, left, behavior: "smooth" });
      if (!shell.rendered) this.enqueueRender(shell, true);
    }
  }

  /** 使用 PDF 引擎自动计算裁切边距（全部页或指定页） */
  async getAutoCrop(page?: number): Promise<Record<number, Margins>> {
    if (!this.engine) return {};
    return this.engine.autoCrop(page);
  }

  /** 读取当前 PDF 的目录（书签） */
  async getOutline(): Promise<OutlineEntry[]> {
    if (!this.engine) return [];
    try {
      return await this.engine.getOutline();
    } catch (err) {
      console.warn("读取 PDF 目录失败", err);
      return [];
    }
  }

  /** 提取指定页文字（带缓存），供搜索使用 */
  async extractPageText(page: number): Promise<TextChar[]> {
    const cached = this.textCache.get(page);
    if (cached) return cached;
    if (!this.engine) return [];
    try {
      const chars = await this.engine.extractText(page);
      this.textCache.set(page, chars);
      return chars;
    } catch (err) {
      console.warn(`提取第 ${page} 页文字失败`, err);
      return [];
    }
  }

  private computeFitZoom(page: number): number {
    // 按该页裁切后的内容宽度适配，使每一页都铺满左侧阅读区、两侧无留白
    const info = this.pageInfos[page - 1] ?? this.pageInfos[0];
    if (!info) return 1;
    const m = this.opts.getMargins(info.num);
    const contentW = Math.max(20, info.width - m.left - m.right);
    const available = Math.max(120, this.opts.scrollEl.clientWidth - 0.5);
    return Math.min(8, Math.max(0.35, available / contentW));
  }

  private clearShells(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.renderQueue = [];
    this.textQueue = [];
    window.clearTimeout(this.textTimer);
    this.textTimer = 0;
    this.opts.onBeforeRebuild?.();
    this.pages = [];
    this.opts.container.innerHTML = "";
  }

  private rebuild(keepScroll: boolean): void {
    if (!this.engine) return;
    const scrollEl = this.opts.scrollEl;
    const ratio = keepScroll && scrollEl.scrollHeight > 0 ? scrollEl.scrollTop / scrollEl.scrollHeight : 0;

    this.generation++;
    this.clearShells();
    this.lastFitWidth = scrollEl.clientWidth;

    const fragment = document.createDocumentFragment();
    for (const info of this.pageInfos) {
      const shell = document.createElement("div");
      shell.className = "page-shell";
      shell.dataset.page = String(info.num);

      const cropEl = document.createElement("div");
      cropEl.className = "page-crop";
      const m = this.opts.getMargins(info.num);
      const cropW = Math.max(8, info.width - m.left - m.right);
      const cropH = Math.max(8, info.height - m.top - m.bottom);
      // 适应宽度模式下按每页裁切后的宽度分别缩放，保证每一页都铺满容器
      const pageZoom = this.fitWidth ? this.computeFitZoom(info.num) : this.zoom;
      cropEl.style.width = `${cropW * pageZoom}px`;
      cropEl.style.height = `${cropH * pageZoom}px`;

      const canvas = document.createElement("canvas");
      canvas.className = "page-canvas";

      const host = document.createElement("div");
      host.className = "annotation-host";

      const selectEl = document.createElement("div");
      selectEl.className = "text-select-layer";

      cropEl.append(canvas, host, selectEl);

      const label = document.createElement("div");
      label.className = "page-label";
      label.textContent = `${info.num} / ${this.pageInfos.length}`;

      shell.append(cropEl, label);
      fragment.append(shell);

      this.pages.push({
        num: info.num,
        shell,
        cropEl,
        canvas,
        host,
        fullW: info.width,
        fullH: info.height,
        zoom: pageZoom,
        rendered: false,
        rendering: false,
        visible: false,
      });
    }
    this.opts.container.append(fragment);

    const gen = this.generation;
    this.observer = new IntersectionObserver(
      (entries) => {
        if (gen !== this.generation) return;
        for (const entry of entries) {
          const num = Number((entry.target as HTMLElement).parentElement?.dataset.page);
          const shell = this.pages.find((p) => p.num === num);
          if (!shell) continue;
          shell.visible = entry.isIntersecting;
          if (entry.isIntersecting && !shell.rendered) this.enqueueRender(shell);
        }
        this.pumpRenderQueue();
      },
      { root: scrollEl, rootMargin: "600px 0px" },
    );
    for (const p of this.pages) this.observer.observe(p.cropEl);

    if (keepScroll) {
      requestAnimationFrame(() => {
        if (gen !== this.generation) return;
        scrollEl.scrollTop = ratio * scrollEl.scrollHeight;
        this.handleScroll();
      });
    }
    this.opts.onZoomChange?.(this.getZoom(), this.fitWidth);
  }

  private enqueueRender(p: PageShell, prioritize = false): void {
    if (p.rendered || p.rendering || !this.pages.includes(p)) return;
    const idx = this.renderQueue.indexOf(p);
    if (idx >= 0) this.renderQueue.splice(idx, 1);
    if (prioritize) this.renderQueue.unshift(p);
    else this.renderQueue.push(p);
    this.pumpRenderQueue();
  }

  private pumpRenderQueue(): void {
    if (this.activeRender) return;
    // 丢弃已经滚出视口的中间页，避免快速滚动或跳页时堆积无效渲染
    this.renderQueue = this.renderQueue.filter(
      (p) =>
        !p.rendered &&
        !p.rendering &&
        this.pages.includes(p) &&
        (p.visible || p.num === this.currentPage),
    );
    if (this.renderQueue.length === 0) return;
    let bestIdx = 0;
    let bestScore = Infinity;
    for (let i = 0; i < this.renderQueue.length; i++) {
      const p = this.renderQueue[i];
      const score = p.num === this.currentPage ? -1 : Math.abs(p.num - this.currentPage);
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    const [next] = this.renderQueue.splice(bestIdx, 1);
    this.activeRender = next;
    next.rendering = true;
    void this.renderShell(next, this.generation);
  }

  private async renderShell(p: PageShell, gen: number): Promise<void> {
    const engine = this.engine;
    if (!engine || gen !== this.generation) {
      p.rendering = false;
      if (this.activeRender === p) this.activeRender = null;
      this.pumpRenderQueue();
      return;
    }
    try {
      const dpr = this.getRenderDpr();
      const canvas = p.canvas;
      const zoom = p.zoom;
      await engine.render(p.num, zoom * dpr, canvas);
      if (gen !== this.generation || this.engine !== engine) return;
      this.applyThemeTint(canvas);

      canvas.style.width = `${p.fullW * zoom}px`;
      canvas.style.height = `${p.fullH * zoom}px`;

      const m = this.opts.getMargins(p.num);
      canvas.style.left = `${-m.left * zoom}px`;
      canvas.style.top = `${-m.top * zoom}px`;

      p.rendered = true;
      const cropW = Math.max(8, p.fullW - m.left - m.right) * zoom;
      const cropH = Math.max(8, p.fullH - m.top - m.bottom) * zoom;
      this.opts.onPageRendered({
        page: p.num,
        host: p.host,
        cropEl: p.cropEl,
        selectEl: p.cropEl.querySelector<HTMLDivElement>(".text-select-layer")!,
        cropW,
        cropH,
      });

      const cached = this.textCache.get(p.num);
      if (cached) {
        this.opts.onTextReady?.(p.num, cached);
      } else {
        this.queueTextExtraction(p);
      }
    } catch (err) {
      if (gen === this.generation && (err as Error)?.name !== "RenderingCancelledException") {
        console.error(`渲染第 ${p.num} 页失败`, err);
      }
    } finally {
      p.rendering = false;
      if (this.activeRender === p) this.activeRender = null;
      this.pumpRenderQueue();
    }
  }

  /** 绿豆沙主题：用正片叠底把 #c7edcc 直接写入页面画布，不依赖 CSS mix-blend-mode */
  private applyThemeTint(canvas: HTMLCanvasElement): void {
    if (document.documentElement.dataset.theme !== "eye") return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = "#c7edcc";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  private queueTextExtraction(p: PageShell): void {
    if (this.textCache.has(p.num) || this.textLoading.has(p.num)) return;
    if (!this.textQueue.includes(p)) this.textQueue.push(p);
    this.scheduleTextPump();
  }

  private scheduleTextPump(): void {
    if (this.textTimer || this.textBusy) return;
    const gen = this.generation;
    this.textTimer = window.setTimeout(() => {
      this.textTimer = 0;
      if (gen !== this.generation) return;
      if (this.activeRender || this.renderQueue.length > 0) {
        this.scheduleTextPump();
        return;
      }
      void this.pumpTextQueue(gen);
    }, 80);
  }

  private async pumpTextQueue(gen: number): Promise<void> {
    if (this.textBusy) return;
    const engine = this.engine;
    if (!engine || gen !== this.generation) return;
    while (this.textQueue.length > 0) {
      if (gen !== this.generation || this.engine !== engine) return;
      if (this.activeRender || this.renderQueue.length > 0) {
        this.scheduleTextPump();
        return;
      }
      const shell = this.textQueue.shift()!;
      const num = shell.num;
      const cached = this.textCache.get(num);
      if (cached) {
        this.opts.onTextReady?.(num, cached);
        continue;
      }
      if (this.textLoading.has(num)) continue;
      this.textLoading.add(num);
      this.textBusy = true;
      try {
        const chars = await engine.extractText(num);
        if (this.engine !== engine) return;
        this.textCache.set(num, chars);
        if (gen === this.generation && this.pages.some((p) => p.num === num)) {
          this.opts.onTextReady?.(num, chars);
        }
      } catch (err) {
        console.warn(`提取第 ${num} 页文字失败`, err);
      } finally {
        this.textLoading.delete(num);
        this.textBusy = false;
      }
    }
  }

  private handleScroll = (): void => {
    if (this.scrollRaf) return;
    this.scrollRaf = requestAnimationFrame(() => {
      this.scrollRaf = 0;
      if (this.pages.length === 0) return;
      const containerTop = this.opts.scrollEl.getBoundingClientRect().top;
      let current = 1;
      for (const p of this.pages) {
        const top = p.cropEl.getBoundingClientRect().top - containerTop;
        if (top <= 140) current = p.num;
        else break;
      }
      this.setCurrentPage(current);
    });
  };

  private setCurrentPage(page: number): void {
    if (page === this.currentPage) return;
    this.currentPage = page;
    this.opts.onPageChange?.(page);
    this.opts.onZoomChange?.(this.getZoom(page), this.fitWidth);
  }

  private handleResize(): void {
    if (!this.engine || !this.fitWidth) return;
    const width = this.opts.scrollEl.clientWidth;
    // 页面所在区域被隐藏（如切换到笔记标签）时不重建
    if (width < 50) return;
    if (Math.abs(width - this.lastFitWidth) < 4) return;
    this.zoom = this.computeFitZoom(this.currentPage);
    this.rebuild(true);
  }
}
