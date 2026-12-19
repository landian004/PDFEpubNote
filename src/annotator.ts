import Konva from "konva";
import type { Annotation, AnnotationType, Margins } from "./types";
import type { Tool } from "./pdfView";

export interface AnnotatorCallbacks {
  getAnnotations: () => Annotation[];
  addAnnotation: (ann: Annotation) => void;
  updateAnnotation: (id: string, patch: Partial<Annotation>) => void;
  selectAnnotation: (id: string | null) => void;
  getSelectedId: () => string | null;
  getColor: () => string;
  getMargins: (page: number) => Margins;
  /** 指定页的实际缩放（CSS px / pt） */
  getZoom: (page: number) => number;
  /** 用户在页面上绘制裁切矩形完成（页面点坐标） */
  onCropRect: (page: number, rect: { x: number; y: number; w: number; h: number }) => void;
  /** 文本选择模式下在空白/文字区域按下左键（页面点坐标） */
  onBackgroundPointerDown: (page: number, x: number, y: number) => void;
  /** 页面滚动容器（用于绘制裁切矩形时靠近边缘自动滚动） */
  getScrollContainer?: () => HTMLElement | null;
}

interface PageStage {
  num: number;
  stage: Konva.Stage;
  layer: Konva.Layer;
  transformer: Konva.Transformer;
  nodes: Konva.Node[];
  shapeById: Map<string, Konva.Node>;
}

interface RectDraft {
  kind: "rect";
  page: number;
  stage: Konva.Stage;
  shape: Konva.Rect;
  startX: number;
  startY: number;
  tool: "highlight" | "rect" | "crop";
  color: string;
}

interface InkDraft {
  kind: "ink";
  page: number;
  stage: Konva.Stage;
  shape: Konva.Line;
  points: number[];
  color: string;
}

type Draft = RectDraft | InkDraft;

const RESIZE_ANCHORS = [
  "top-left",
  "top-center",
  "top-right",
  "middle-left",
  "middle-right",
  "bottom-left",
  "bottom-center",
  "bottom-right",
];

function withAlpha(hex: string, alpha: number): string {
  const raw = hex.replace("#", "");
  const full = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if ([r, g, b].some((v) => Number.isNaN(v))) return hex;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `ann-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Konva 标注层：每页一个 Stage，覆盖在裁切后的 PDF 画布上。
 * 所有几何数据以未裁切页面点坐标保存，显示时再按裁切偏移与缩放换算。
 */
export class Annotator {
  private cb: AnnotatorCallbacks;
  private stages = new Map<number, PageStage>();
  private tool: Tool = "select";
  private browseMode = false;
  private draft: Draft | null = null;
  private cropRaf = 0;
  private cropClient = { x: 0, y: 0 };

  constructor(callbacks: AnnotatorCallbacks) {
    this.cb = callbacks;
    window.addEventListener("mouseup", this.finalizeDraft);
  }

  attachPage(num: number, host: HTMLDivElement, cropW: number, cropH: number): void {
    this.destroyStage(num);
    const stage = new Konva.Stage({ container: host, width: cropW, height: cropH });
    const layer = new Konva.Layer();
    stage.add(layer);

    const transformer = new Konva.Transformer({
      rotateEnabled: false,
      keepRatio: false,
      ignoreStroke: true,
      borderStroke: "#2563eb",
      borderDash: [4, 3],
      anchorStroke: "#2563eb",
      anchorFill: "#ffffff",
      anchorSize: 9,
      enabledAnchors: RESIZE_ANCHORS,
    });
    layer.add(transformer);

    transformer.on("transformend", () => {
      const node = transformer.nodes()[0] as Konva.Rect | undefined;
      if (!node) return;
      const id = node.getAttr("annId") as string | undefined;
      const ann = this.cb.getAnnotations().find((a) => a.id === id);
      if (!ann) return;
      const zoom = this.cb.getZoom(ann.page);
      const m = this.cb.getMargins(ann.page);
      const scaleX = node.scaleX();
      const scaleY = node.scaleY();
      node.scaleX(1);
      node.scaleY(1);
      const w = Math.max(4, node.width() * scaleX);
      const h = Math.max(4, node.height() * scaleY);
      node.width(w);
      node.height(h);
      this.cb.updateAnnotation(ann.id, {
        x: node.x() / zoom + m.left,
        y: node.y() / zoom + m.top,
        w: w / zoom,
        h: h / zoom,
      });
    });

    const pg: PageStage = { num, stage, layer, transformer, nodes: [], shapeById: new Map() };
    stage.on("mousedown touchstart", (e) => this.handlePointerDown(pg, e));
    stage.on("mousemove touchmove", (e) => this.handlePointerMove(pg, e));
    stage.on("mouseup touchend", () => this.finalizeDraft());

    this.stages.set(num, pg);
    this.refreshPage(pg);
  }

  clear(): void {
    if (this.draft) {
      this.draft.shape.destroy();
      this.draft = null;
    }
    for (const num of [...this.stages.keys()]) this.destroyStage(num);
  }

  setTool(tool: Tool): void {
    if (this.draft) this.cancelDraft();
    this.tool = tool;
    for (const pg of this.stages.values()) {
      this.applyToolToStage(pg);
      pg.layer.batchDraw();
    }
  }

  /** 切换浏览模式：指针工具下关闭批注交互，由外层实现页面拖拽 */
  setBrowseMode(browse: boolean): void {
    this.browseMode = browse;
    if (this.browseMode && this.draft) this.cancelDraft();
    for (const pg of this.stages.values()) {
      this.applyToolToStage(pg);
      pg.layer.batchDraw();
    }
  }

  private isBrowseActive(): boolean {
    return this.browseMode && this.tool === "select";
  }

  refreshAll(): void {
    for (const pg of this.stages.values()) this.refreshPage(pg);
  }

  refreshPageByNum(num: number): void {
    const pg = this.stages.get(num);
    if (pg) this.refreshPage(pg);
  }

  /** 高亮 / 下划线按钮同样处于文本选择模式，而不是自由绘制矩形 */
  private isTextTool(): boolean {
    return this.tool === "highlight" || this.tool === "underline";
  }

  private isSelectLike(): boolean {
    return this.tool === "select" || this.isTextTool();
  }

  /** 只更新选中态（不重建节点），避免打断正在进行的拖拽 */
  refreshSelection(): void {
    for (const pg of this.stages.values()) {
      this.attachTransformer(pg, this.isSelectLike());
      pg.layer.batchDraw();
    }
  }

  private destroyStage(num: number): void {
    const pg = this.stages.get(num);
    if (!pg) return;
    if (this.draft && this.draft.page === num) this.draft = null;
    pg.stage.destroy();
    this.stages.delete(num);
  }

  private applyToolToStage(pg: PageStage): void {
    const isSelect = this.isSelectLike();
    const browse = this.isBrowseActive();
    if (browse) {
      // 浏览模式：Konva 不拦截鼠标事件，事件冒泡到滚动容器用于拖拽页面
      pg.stage.listening(false);
      pg.stage.container().style.cursor = "grab";
      pg.transformer.visible(false);
      pg.transformer.listening(false);
      for (const node of pg.nodes) {
        node.draggable(false);
        node.listening(false);
      }
      return;
    }
    pg.stage.listening(true);
    // 文本选择模式下使用文本选择（I 形）光标
    pg.stage.container().style.cursor = isSelect ? "text" : "crosshair";
    pg.transformer.visible(isSelect);
    pg.transformer.listening(isSelect);
    for (const node of pg.nodes) {
      node.draggable(isSelect);
      node.listening(isSelect);
    }
  }

  private refreshPage(pg: PageStage): void {
    pg.transformer.nodes([]);
    for (const node of pg.nodes) node.destroy();
    pg.nodes = [];
    pg.shapeById.clear();

    const zoom = this.cb.getZoom(pg.num);
    const annotations = this.cb.getAnnotations().filter((a) => a.page === pg.num);

    for (const ann of annotations) {
      const node = this.buildNode(ann, zoom);
      pg.layer.add(node);
      pg.nodes.push(node);
      pg.shapeById.set(ann.id, node);
    }
    pg.transformer.moveToTop();

    this.attachTransformer(pg, this.isSelectLike());
    this.applyToolToStage(pg);
    pg.layer.batchDraw();
  }

  private attachTransformer(pg: PageStage, selectable: boolean): void {
    pg.transformer.nodes([]);
    if (!selectable) return;
    const selectedId = this.cb.getSelectedId();
    if (!selectedId) return;
    const ann = this.cb.getAnnotations().find((a) => a.id === selectedId && a.page === pg.num);
    const node = pg.shapeById.get(selectedId);
    if (!ann || !node) return;
    pg.transformer.nodes([node as Konva.Group | Konva.Shape]);
    const resizable =
      ann.type === "rect" || (ann.type === "highlight" && !(ann.rects && ann.rects.length > 0));
    pg.transformer.resizeEnabled(resizable);
    pg.transformer.enabledAnchors(resizable ? RESIZE_ANCHORS : []);
    pg.transformer.forceUpdate();
  }

  private buildNode(ann: Annotation, zoom: number): Konva.Group | Konva.Shape {
    // 返回具体节点类型，调用方以 Konva.Node 统一处理
    const m = this.cb.getMargins(ann.page);
    const ox = (ann.x - m.left) * zoom;
    const oy = (ann.y - m.top) * zoom;

    if (ann.type === "ink") {
      const pts: number[] = [];
      const raw = ann.points ?? [];
      for (let i = 0; i + 1 < raw.length; i += 2) {
        pts.push(raw[i] - m.left);
        pts.push(raw[i + 1] - m.top);
      }
      const line = new Konva.Line({
        points: pts.map((v) => v * zoom),
        stroke: ann.color,
        strokeWidth: 2.5,
        lineCap: "round",
        lineJoin: "round",
        tension: 0.3,
        opacity: ann.opacity,
        hitStrokeWidth: 12,
      });
      this.bindNodeEvents(ann, line);
      return line;
    }

    if (ann.type === "underline" && ann.rects && ann.rects.length > 0) {
      // 文字选区下划线：按行拆分为多条下划线，并用透明区域承接鼠标命中与拖动
      const group = new Konva.Group({ x: 0, y: 0 });
      for (const r of ann.rects) {
        const x = (r.x - m.left) * zoom;
        const y = (r.y - m.top) * zoom;
        const w = Math.max(1, r.w * zoom);
        const h = Math.max(1, r.h * zoom);
        const thickness = Math.max(1.2, Math.min(2.6, r.h * 0.11)) * zoom;
        group.add(
          new Konva.Rect({
            x,
            y: y + h - thickness,
            width: w,
            height: thickness,
            fill: ann.color,
            opacity: ann.opacity,
            cornerRadius: thickness / 2,
            listening: false,
          }),
        );
        group.add(
          new Konva.Rect({
            x,
            y,
            width: w,
            height: h,
            fill: "rgba(0, 0, 0, 0.001)",
            listening: true,
          }),
        );
      }
      this.bindNodeEvents(ann, group);
      return group;
    }

    const isHighlight = ann.type === "highlight";
    if (isHighlight && ann.rects && ann.rects.length > 0) {
      // 文字选区高亮：按行拆分为多个矩形，整体拖动
      const group = new Konva.Group({ x: 0, y: 0 });
      for (const r of ann.rects) {
        group.add(
          new Konva.Rect({
            x: (r.x - m.left) * zoom,
            y: (r.y - m.top) * zoom,
            width: Math.max(1, r.w * zoom),
            height: Math.max(1, r.h * zoom),
            fill: ann.color,
            opacity: ann.opacity,
            cornerRadius: 1.5,
          }),
        );
      }
      this.bindNodeEvents(ann, group);
      return group;
    }
    const rect = new Konva.Rect({
      x: ox,
      y: oy,
      width: Math.max(1, ann.w * zoom),
      height: Math.max(1, ann.h * zoom),
      fill: isHighlight ? ann.color : withAlpha(ann.color, 0.1),
      opacity: isHighlight ? ann.opacity : 1,
      stroke: isHighlight ? undefined : ann.color,
      strokeWidth: isHighlight ? 0 : 2,
      cornerRadius: 2,
    });
    this.bindNodeEvents(ann, rect);
    return rect;
  }

  private bindNodeEvents(ann: Annotation, node: Konva.Node): void {
    node.setAttr("annId", ann.id);
    if (!this.isSelectLike()) {
      node.listening(false);
      node.draggable(false);
    }

    node.on("mousedown touchstart", (e) => {
      if (!this.isSelectLike()) return;
      if (e.evt instanceof MouseEvent && e.evt.button !== 0) return;
      e.cancelBubble = true;
      this.cb.selectAnnotation(ann.id);
    });
    node.on("dragstart", () => {
      if (this.cb.getSelectedId() !== ann.id) this.cb.selectAnnotation(ann.id);
    });
    node.on("dragend", () => {
      const zoom = this.cb.getZoom(ann.page);
      const m = this.cb.getMargins(ann.page);
      if (ann.type === "ink") {
        const dx = node.x() / zoom;
        const dy = node.y() / zoom;
        node.position({ x: 0, y: 0 });
        const points = (ann.points ?? []).map((v, i) => v + (i % 2 === 0 ? dx : dy));
        this.cb.updateAnnotation(ann.id, { x: ann.x + dx, y: ann.y + dy, points });
      } else if ((ann.type === "highlight" || ann.type === "underline") && ann.rects && ann.rects.length > 0) {
        const dx = node.x() / zoom;
        const dy = node.y() / zoom;
        node.position({ x: 0, y: 0 });
        const rects = ann.rects.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy }));
        this.cb.updateAnnotation(ann.id, { x: ann.x + dx, y: ann.y + dy, rects });
      } else {
        this.cb.updateAnnotation(ann.id, {
          x: node.x() / zoom + m.left,
          y: node.y() / zoom + m.top,
        });
      }
    });
  }

  private handlePointerDown(pg: PageStage, e: Konva.KonvaEventObject<MouseEvent | TouchEvent>): void {
    if (e.evt instanceof MouseEvent && e.evt.button !== 0) return;
    if (this.isSelectLike()) {
      if (e.target === pg.stage) {
        this.cb.selectAnnotation(null);
        if (!this.browseMode) {
          const pos = pg.stage.getPointerPosition();
          if (pos) {
            const zoom = this.cb.getZoom(pg.num);
            const m = this.cb.getMargins(pg.num);
            this.cb.onBackgroundPointerDown(pg.num, pos.x / zoom + m.left, pos.y / zoom + m.top);
          }
        }
      }
      return;
    }
    const pos = pg.stage.getPointerPosition();
    if (!pos) return;
    e.evt.preventDefault();

    const color = this.cb.getColor();

    if (this.tool === "crop") {
      const shape = new Konva.Rect({
        x: pos.x,
        y: pos.y,
        width: 0,
        height: 0,
        fill: "rgba(37, 99, 235, 0.12)",
        stroke: "#2563eb",
        strokeWidth: 2,
        dash: [6, 4],
        cornerRadius: 2,
        listening: false,
      });
      pg.layer.add(shape);
      this.draft = {
        kind: "rect",
        page: pg.num,
        stage: pg.stage,
        shape,
        startX: pos.x,
        startY: pos.y,
        tool: "crop",
        color,
      };
      const me = e.evt as MouseEvent;
      this.cropClient = {
        x: typeof me.clientX === "number" ? me.clientX : 0,
        y: typeof me.clientY === "number" ? me.clientY : 0,
      };
      this.startCropTracking();
      pg.layer.batchDraw();
      return;
    }

    if (this.tool === "highlight" || this.tool === "rect") {
      const isHighlight = this.tool === "highlight";
      const draftTool: "highlight" | "rect" = this.tool === "rect" ? "rect" : "highlight";
      const shape = new Konva.Rect({
        x: pos.x,
        y: pos.y,
        width: 0,
        height: 0,
        fill: isHighlight ? color : withAlpha(color, 0.1),
        opacity: isHighlight ? 0.38 : 1,
        stroke: isHighlight ? undefined : color,
        strokeWidth: isHighlight ? 0 : 2,
        dash: isHighlight ? undefined : [5, 4],
        cornerRadius: 2,
        listening: false,
      });
      pg.layer.add(shape);
      this.draft = {
        kind: "rect",
        page: pg.num,
        stage: pg.stage,
        shape,
        startX: pos.x,
        startY: pos.y,
        tool: draftTool,
        color,
      };
      pg.layer.batchDraw();
      return;
    }

    if (this.tool === "ink") {
      const shape = new Konva.Line({
        points: [pos.x, pos.y],
        stroke: color,
        strokeWidth: 2.5,
        lineCap: "round",
        lineJoin: "round",
        tension: 0.3,
        listening: false,
      });
      pg.layer.add(shape);
      this.draft = {
        kind: "ink",
        page: pg.num,
        stage: pg.stage,
        shape,
        points: [pos.x, pos.y],
        color,
      };
      pg.layer.batchDraw();
    }
  }

  private handlePointerMove(pg: PageStage, _e: Konva.KonvaEventObject<MouseEvent | TouchEvent>): void {
    const draft = this.draft;
    if (!draft || draft.stage !== pg.stage) return;
    const pos = pg.stage.getPointerPosition();
    if (!pos) return;

    if (draft.kind === "rect") {
      const x = Math.min(draft.startX, pos.x);
      const y = Math.min(draft.startY, pos.y);
      draft.shape.x(x);
      draft.shape.y(y);
      draft.shape.width(Math.abs(pos.x - draft.startX));
      draft.shape.height(Math.abs(pos.y - draft.startY));
    } else {
      const n = draft.points.length;
      const dx = pos.x - draft.points[n - 2];
      const dy = pos.y - draft.points[n - 1];
      if (dx * dx + dy * dy >= 4) {
        draft.points.push(pos.x, pos.y);
        draft.shape.points(draft.points);
      }
    }
    pg.layer.batchDraw();
  }

  private startCropTracking(): void {
    this.stopCropTracking();
    window.addEventListener("mousemove", this.onCropWindowMove);
    const loop = (): void => {
      const draft = this.draft;
      if (!draft || draft.kind !== "rect" || draft.tool !== "crop") {
        this.stopCropTracking();
        return;
      }
      this.autoScrollForCrop();
      this.updateCropDraftFromClient();
      this.cropRaf = requestAnimationFrame(loop);
    };
    this.cropRaf = requestAnimationFrame(loop);
  }

  private stopCropTracking(): void {
    if (this.cropRaf) {
      cancelAnimationFrame(this.cropRaf);
      this.cropRaf = 0;
    }
    window.removeEventListener("mousemove", this.onCropWindowMove);
  }

  private onCropWindowMove = (e: MouseEvent): void => {
    this.cropClient = { x: e.clientX, y: e.clientY };
    this.updateCropDraftFromClient();
  };

  /** 绘制裁切矩形时，鼠标靠近滚动容器边缘则自动滚动页面 */
  private autoScrollForCrop(): void {
    const scrollEl = this.cb.getScrollContainer?.();
    if (!scrollEl) return;
    const rect = scrollEl.getBoundingClientRect();
    const margin = 44;
    const maxSpeed = 16;
    const { x, y } = this.cropClient;
    let dy = 0;
    let dx = 0;
    if (y < rect.top + margin) {
      dy = -maxSpeed * Math.min(1, (rect.top + margin - y) / margin);
    } else if (y > rect.bottom - margin) {
      dy = maxSpeed * Math.min(1, (y - (rect.bottom - margin)) / margin);
    }
    if (x < rect.left + margin) {
      dx = -maxSpeed * Math.min(1, (rect.left + margin - x) / margin);
    } else if (x > rect.right - margin) {
      dx = maxSpeed * Math.min(1, (x - (rect.right - margin)) / margin);
    }
    if (dy !== 0) scrollEl.scrollTop += dy;
    if (dx !== 0) scrollEl.scrollLeft += dx;
  }

  /** 根据最新鼠标位置（结合滚动后的页面位置）更新裁切矩形 */
  private updateCropDraftFromClient(): void {
    const draft = this.draft;
    if (!draft || draft.kind !== "rect" || draft.tool !== "crop") return;
    const rect = draft.stage.container().getBoundingClientRect();
    const x = this.cropClient.x - rect.left;
    const y = this.cropClient.y - rect.top;
    const nx = Math.min(draft.startX, x);
    const ny = Math.min(draft.startY, y);
    draft.shape.setAttrs({
      x: nx,
      y: ny,
      width: Math.abs(x - draft.startX),
      height: Math.abs(y - draft.startY),
    });
    draft.shape.getLayer()?.batchDraw();
  }

  private finalizeDraft = (): void => {
    const draft = this.draft;
    if (!draft) return;
    this.stopCropTracking();
    this.draft = null;

    const zoom = this.cb.getZoom(draft.page);
    const m = this.cb.getMargins(draft.page);
    const now = Date.now();

    if (draft.kind === "rect") {
      const w = draft.shape.width();
      const h = draft.shape.height();
      const x = draft.shape.x();
      const y = draft.shape.y();
      draft.shape.destroy();
      if (w < 5 || h < 5) return;
      if (draft.tool === "crop") {
        this.cb.onCropRect(draft.page, {
          x: x / zoom + m.left,
          y: y / zoom + m.top,
          w: w / zoom,
          h: h / zoom,
        });
        return;
      }
      const ann: Annotation = {
        id: newId(),
        page: draft.page,
        type: draft.tool,
        x: x / zoom + m.left,
        y: y / zoom + m.top,
        w: w / zoom,
        h: h / zoom,
        color: draft.color,
        opacity: draft.tool === "highlight" ? 0.38 : 1,
        text: "",
        createdAt: now,
        updatedAt: now,
      };
      this.cb.addAnnotation(ann);
      this.cb.selectAnnotation(ann.id);
      return;
    }

    const stagePoints = draft.points;
    draft.shape.destroy();
    if (stagePoints.length < 4) return;
    const pagePoints: number[] = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i + 1 < stagePoints.length; i += 2) {
      const px = stagePoints[i] / zoom + m.left;
      const py = stagePoints[i + 1] / zoom + m.top;
      pagePoints.push(px, py);
      minX = Math.min(minX, px);
      minY = Math.min(minY, py);
      maxX = Math.max(maxX, px);
      maxY = Math.max(maxY, py);
    }
    const ann: Annotation = {
      id: newId(),
      page: draft.page,
      type: "ink" as AnnotationType,
      x: minX,
      y: minY,
      w: maxX - minX,
      h: maxY - minY,
      points: pagePoints,
      color: draft.color,
      opacity: 1,
      text: "",
      createdAt: now,
      updatedAt: now,
    };
    this.cb.addAnnotation(ann);
    this.cb.selectAnnotation(ann.id);
  };

  private cancelDraft(): void {
    this.stopCropTracking();
    if (!this.draft) return;
    this.draft.shape.destroy();
    this.draft = null;
    for (const pg of this.stages.values()) pg.layer.batchDraw();
  }
}
