import type { AnnotationRect, Margins, TextChar } from "./types";

export interface TextSelection {
  page: number;
  /** 选中的文字（按行拼接） */
  text: string;
  /** 按行合并后的矩形（页面点坐标，左上角原点） */
  rects: AnnotationRect[];
}

interface PageLayer {
  cropEl: HTMLDivElement;
  layerEl: HTMLDivElement;
}

export interface TextSelectorCallbacks {
  getMargins: (page: number) => Margins;
  getZoom: (page: number) => number;
  /** 鼠标松开、一次文本选择完成时触发（未选中文字时为 null） */
  onSelectionComplete?: (selection: TextSelection | null) => void;
}

function overlapVertically(a: { y: number; h: number }, b: { y: number; h: number }): boolean {
  const overlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return overlap > Math.min(a.h, b.h) * 0.35;
}

/**
 * 基于 PDFium/pdf.js 字符边界框实现的自定义文本选择：
 * 不依赖 DOM 文本层，因此不会遮挡 Konva 批注交互；选区高亮绘制在独立覆盖层中。
 */
export class TextSelector {
  private cb: TextSelectorCallbacks;
  private chars = new Map<number, TextChar[]>();
  private pages = new Map<number, PageLayer>();
  private anchor: { page: number; index: number } | null = null;
  private focus = -1;
  private dragging = false;
  private moved = false;
  private startX = 0;
  private startY = 0;
  private selection: TextSelection | null = null;

  constructor(cb: TextSelectorCallbacks) {
    this.cb = cb;
  }

  setPageChars(page: number, chars: TextChar[]): void {
    this.chars.set(page, chars);
  }

  registerPage(page: number, cropEl: HTMLDivElement, layerEl: HTMLDivElement): void {
    this.pages.set(page, { cropEl, layerEl });
    if (this.selection && this.selection.page === page) this.renderRects();
  }

  /** 页面重建（缩放/裁切）时调用：清除页面引用与当前选区 */
  resetLayers(): void {
    this.stopDragging();
    this.anchor = null;
    this.focus = -1;
    this.selection = null;
    this.pages.clear();
  }

  /** 打开新文档时调用 */
  resetDocument(): void {
    this.resetLayers();
    this.chars.clear();
  }

  getSelection(): TextSelection | null {
    return this.selection;
  }

  clear(): void {
    this.stopDragging();
    this.anchor = null;
    this.focus = -1;
    this.selection = null;
    this.clearRects();
  }

  /** 在页面点坐标 (x, y) 处开始选择文字 */
  begin(page: number, x: number, y: number): void {
    const chars = this.chars.get(page);
    const layer = this.pages.get(page);
    if (!chars || chars.length === 0 || !layer) {
      this.clear();
      return;
    }
    const idx = this.findNearest(page, x, y, true);
    if (idx < 0) {
      this.clear();
      return;
    }
    this.clear();
    this.anchor = { page, index: idx };
    this.focus = idx;
    this.dragging = true;
    this.moved = false;
    this.startX = x;
    this.startY = y;
    window.addEventListener("mousemove", this.onMouseMove);
    window.addEventListener("mouseup", this.onMouseUp);
  }

  private stopDragging(): void {
    if (this.dragging) {
      window.removeEventListener("mousemove", this.onMouseMove);
      window.removeEventListener("mouseup", this.onMouseUp);
    }
    this.dragging = false;
  }

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.dragging || !this.anchor) return;
    const page = this.anchor.page;
    const layer = this.pages.get(page);
    if (!layer) return;
    const pt = this.clientToPage(layer.cropEl, page, e.clientX, e.clientY);
    if (Math.hypot(pt.x - this.startX, pt.y - this.startY) > 1.5) this.moved = true;
    const idx = this.findNearest(page, pt.x, pt.y, false);
    if (idx >= 0 && idx !== this.focus) {
      this.focus = idx;
    }
    if (this.moved) this.updateSelection();
  };

  private onMouseUp = (): void => {
    if (!this.dragging) return;
    this.stopDragging();
    if (!this.moved || !this.anchor) {
      this.anchor = null;
      this.focus = -1;
      this.selection = null;
      this.clearRects();
      this.cb.onSelectionComplete?.(null);
      return;
    }
    this.updateSelection();
    this.anchor = null;
    this.cb.onSelectionComplete?.(this.selection);
  };

  private updateSelection(): void {
    if (!this.anchor || this.focus < 0) return;
    const page = this.anchor.page;
    const chars = this.chars.get(page);
    if (!chars) return;
    const start = Math.min(this.anchor.index, this.focus);
    const end = Math.max(this.anchor.index, this.focus);
    const subset = chars.slice(start, end + 1);
    if (subset.length === 0) {
      this.selection = null;
      this.clearRects();
      return;
    }

    const rects: AnnotationRect[] = [];
    for (const c of subset) {
      let line: AnnotationRect | null = null;
      for (const r of rects) {
        if (overlapVertically(r, c)) {
          line = r;
          break;
        }
      }
      if (!line) {
        rects.push({ x: c.x, y: c.y, w: c.w, h: c.h });
      } else {
        const x1 = Math.min(line.x, c.x);
        const y1 = Math.min(line.y, c.y);
        const x2 = Math.max(line.x + line.w, c.x + c.w);
        const y2 = Math.max(line.y + line.h, c.y + c.h);
        line.x = x1;
        line.y = y1;
        line.w = x2 - x1;
        line.h = y2 - y1;
      }
    }
    rects.sort((a, b) => a.y - b.y || a.x - b.x);

    let text = "";
    let prev: TextChar | null = null;
    for (const c of subset) {
      if (prev) {
        const sameLine = overlapVertically(prev, c);
        if (!sameLine) {
          if (!text.endsWith("\n")) text += "\n";
        } else {
          const gap = c.x - (prev.x + prev.w);
          const avgH = Math.max(prev.h, c.h);
          if (gap > avgH * 0.35 && !/\s/.test(text.slice(-1)) && !/\s/.test(c.ch)) {
            text += " ";
          }
        }
      }
      text += c.ch;
      prev = c;
    }
    text = text
      .replace(/[ \t]+/g, " ")
      .replace(/ *\n[ \n]*/g, "\n")
      .trim();
    if (!text) {
      this.selection = null;
      this.clearRects();
      return;
    }
    this.selection = { page, text, rects };
    this.renderRects();
  }

  private renderRects(): void {
    this.clearRects();
    const sel = this.selection;
    if (!sel) return;
    const layer = this.pages.get(sel.page);
    if (!layer) return;
    const zoom = this.cb.getZoom(sel.page);
    const m = this.cb.getMargins(sel.page);
    for (const r of sel.rects) {
      const div = document.createElement("div");
      div.className = "text-select-rect";
      div.style.left = `${(r.x - m.left) * zoom}px`;
      div.style.top = `${(r.y - m.top) * zoom}px`;
      div.style.width = `${r.w * zoom}px`;
      div.style.height = `${r.h * zoom}px`;
      layer.layerEl.appendChild(div);
    }
  }

  private clearRects(): void {
    for (const layer of this.pages.values()) layer.layerEl.innerHTML = "";
  }

  private clientToPage(
    cropEl: HTMLDivElement,
    page: number,
    clientX: number,
    clientY: number,
  ): { x: number; y: number } {
    const m = this.cb.getMargins(page);
    const zoom = this.cb.getZoom(page);
    const rect = cropEl.getBoundingClientRect();
    return {
      x: (clientX - rect.left) / zoom + m.left,
      y: (clientY - rect.top) / zoom + m.top,
    };
  }

  private findNearest(page: number, x: number, y: number, requireHit: boolean): number {
    const chars = this.chars.get(page);
    if (!chars || chars.length === 0) return -1;
    let best = -1;
    let bestScore = Infinity;
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i];
      const dx = x < c.x ? c.x - x : x > c.x + c.w ? x - (c.x + c.w) : 0;
      const dy = y < c.y ? c.y - y : y > c.y + c.h ? y - (c.y + c.h) : 0;
      if (requireHit) {
        const maxDy = Math.max(c.h * 0.75, 6);
        const maxDx = Math.max(c.h * 0.9, 8);
        if (dy > maxDy || dx > maxDx) continue;
      }
      // 垂直偏差权重更高，优先同一行上的字符
      const score = dy * dy * 12 + dx * dx;
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best;
  }
}
