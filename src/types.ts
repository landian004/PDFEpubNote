/** 页面边距（PDF 点，1pt = 1/72 英寸），顺序固定 */
export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type AnnotationType = "highlight" | "underline" | "rect" | "ink";

/** 页面点坐标下的矩形 */
export interface AnnotationRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** PDF 文字字符及其边界框（页面点坐标，左上角为原点） */
export interface TextChar {
  ch: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 批注全部存储在独立 JSON 中，不修改原 PDF。
 * 坐标使用 PDF 页面点坐标（pdf.js viewport scale=1 的像素，左上角为原点），
 * 因此缩放、裁切都不会改变已有批注的坐标。
 */
export interface Annotation {
  id: string;
  /** 1 起始页码 */
  page: number;
  type: AnnotationType;
  /** rect/highlight 为矩形；ink 为包围盒 */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 仅 ink 使用：扁平的 [x0, y0, x1, y1, ...] 页面点坐标 */
  points?: number[];
  /** 文字高亮使用：按行拆分的多个矩形（页面点坐标） */
  rects?: AnnotationRect[];
  /** 文字高亮/批注使用：选中的原文摘录 */
  quote?: string;
  /** EPUB 批注锚点：章节索引与章节正文中的字符偏移 */
  epub?: { chapter: number; start: number; end: number };
  color: string;
  opacity: number;
  /** 批注说明文字（高亮摘录说明等） */
  text: string;
  createdAt: number;
  updatedAt: number;
}

export interface CropSettings {
  /** 未单独指定页面的默认边距 */
  default: Margins;
  /** 按页码覆盖（键为字符串页码） */
  pages: Record<string, Margins>;
}

/** 书签：PDF 按页码定位，EPUB 按章节与章节内相对位置定位 */
export interface Bookmark {
  id: string;
  /** PDF 为 1 起始页码；EPUB 为 1 起始章节序号 */
  page: number;
  /** EPUB 书签定位：章节索引（0 起始）与章节内纵向相对位置 0–1 */
  epub?: { chapter: number; offset: number };
  createdAt: number;
}

export interface AnnotationDoc {
  version: 1;
  pdfName: string;
  crop: CropSettings;
  annotations: Annotation[];
  bookmarks: Bookmark[];
}

export interface PageInfo {
  /** 1 起始页码 */
  num: number;
  /** 未裁切页面尺寸（pt） */
  width: number;
  height: number;
}

export function emptyMargins(): Margins {
  return { top: 0, right: 0, bottom: 0, left: 0 };
}

export function createEmptyDoc(pdfName: string): AnnotationDoc {
  return {
    version: 1,
    pdfName,
    crop: { default: emptyMargins(), pages: {} },
    annotations: [],
    bookmarks: [],
  };
}

function toNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeMargins(raw: unknown): Margins {
  const obj = (raw ?? {}) as Record<string, unknown>;
  return {
    top: Math.max(0, toNumber(obj.top)),
    right: Math.max(0, toNumber(obj.right)),
    bottom: Math.max(0, toNumber(obj.bottom)),
    left: Math.max(0, toNumber(obj.left)),
  };
}

const ANNOTATION_TYPES: AnnotationType[] = ["highlight", "underline", "rect", "ink"];

/** 宽松解析 .annotations.json，忽略损坏条目并补全缺失字段 */
export function normalizeDoc(raw: unknown, pdfName: string): AnnotationDoc {
  const doc = createEmptyDoc(pdfName);
  if (!raw || typeof raw !== "object") return doc;
  const input = raw as Record<string, unknown>;

  const crop = (input.crop ?? {}) as Record<string, unknown>;
  doc.crop.default = normalizeMargins(crop.default);
  if (crop.pages && typeof crop.pages === "object") {
    for (const [page, margins] of Object.entries(crop.pages as Record<string, unknown>)) {
      doc.crop.pages[page] = normalizeMargins(margins);
    }
  }

  if (Array.isArray(input.annotations)) {
    for (const item of input.annotations) {
      if (!item || typeof item !== "object") continue;
      const a = item as Record<string, unknown>;
      const type = a.type as AnnotationType;
      const page = Math.floor(toNumber(a.page, 0));
      if (!ANNOTATION_TYPES.includes(type) || page < 1 || typeof a.id !== "string") continue;
      const annotation: Annotation = {
        id: a.id,
        page,
        type,
        x: toNumber(a.x),
        y: toNumber(a.y),
        w: Math.max(0, toNumber(a.w)),
        h: Math.max(0, toNumber(a.h)),
        color: typeof a.color === "string" ? a.color : type === "underline" ? "#e03131" : "#ffd43b",
        opacity: Math.min(1, Math.max(0, toNumber(a.opacity, 1))),
        text: typeof a.text === "string" ? a.text : "",
        createdAt: toNumber(a.createdAt, Date.now()),
        updatedAt: toNumber(a.updatedAt, Date.now()),
      };
      if (type === "ink" && Array.isArray(a.points)) {
        annotation.points = a.points.map((v) => toNumber(v));
      }
      if ((type === "highlight" || type === "underline") && Array.isArray(a.rects)) {
        const rects: AnnotationRect[] = [];
        for (const r of a.rects) {
          if (!r || typeof r !== "object") continue;
          const rr = r as Record<string, unknown>;
          rects.push({
            x: toNumber(rr.x),
            y: toNumber(rr.y),
            w: Math.max(0, toNumber(rr.w)),
            h: Math.max(0, toNumber(rr.h)),
          });
        }
        if (rects.length > 0) annotation.rects = rects;
      }
      if (typeof a.quote === "string" && a.quote.length > 0) {
        annotation.quote = a.quote;
      }
      if (a.epub && typeof a.epub === "object") {
        const e = a.epub as Record<string, unknown>;
        const chapter = Math.floor(toNumber(e.chapter, -1));
        const start = Math.floor(toNumber(e.start, -1));
        const end = Math.floor(toNumber(e.end, -1));
        if (chapter >= 0 && start >= 0 && end > start) {
          annotation.epub = { chapter, start, end };
        }
      }
      doc.annotations.push(annotation);
    }
  }

  if (Array.isArray(input.bookmarks)) {
    for (const item of input.bookmarks) {
      if (!item || typeof item !== "object") continue;
      const b = item as Record<string, unknown>;
      if (typeof b.id !== "string") continue;
      const createdAt = toNumber(b.createdAt, Date.now());
      if (b.epub && typeof b.epub === "object") {
        const e = b.epub as Record<string, unknown>;
        const chapter = Math.floor(toNumber(e.chapter, -1));
        if (chapter < 0) continue;
        doc.bookmarks.push({
          id: b.id,
          page: chapter + 1,
          epub: { chapter, offset: Math.min(1, Math.max(0, toNumber(e.offset, 0))) },
          createdAt,
        });
      } else {
        const page = Math.floor(toNumber(b.page, 0));
        if (page < 1) continue;
        doc.bookmarks.push({ id: b.id, page, createdAt });
      }
    }
  }
  return doc;
}
