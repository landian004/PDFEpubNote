import "./style.css";
import alipayImg from "./assets/alipay.jpg";
import wechatPayImg from "./assets/wechat-pay.png";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { PdfViewer, type PdfReadingProgress, type Tool } from "./pdfView";
import { Annotator } from "./annotator";
import { TextSelector } from "./textSelection";
import { parseEpub, type EpubChapter, type EpubTocItem } from "./epub";
import {
  applyI18nToDom,
  getLang,
  setLang,
  t,
  type Lang,
} from "./i18n";
import {
  baseName,
  createNoteFile,
  deleteAppNote,
  getAnnotationSaveDir,
  getNotesSaveDir,
  listAppNotes,
  loadAnnotations,
  loadAppNote,
  loadNotes,
  openExternalUrl,
  pathExists,
  pickDirectory,
  pickEpub,
  pickMarkdownFile,
  pickNewNotePath,
  pickPdf,
  readPdf,
  readTextFile,
  saveAnnotations,
  saveAppNote,
  saveNotes,
  setAnnotationSaveDir,
  setNotesSaveDir,
  startupPdf,
  writeTextFile,
} from "./backend";
import {
  createEmptyDoc,
  emptyMargins,
  normalizeDoc,
  type Annotation,
  type AnnotationDoc,
  type AnnotationRect,
  type AnnotationType,
  type Bookmark,
  type Margins,
} from "./types";

function typeLabel(type: AnnotationType): string {
  return t(`type.${type}`);
}

const TOOL_COLORS: Record<Tool, string> = {
  select: "#ffd43b",
  highlight: "#ffd43b",
  underline: "#e03131",
  rect: "#e03131",
  ink: "#1971c2",
  crop: "#2563eb",
};

type TextAnnotationType = "highlight" | "underline";

const TEXT_COLOR_DEFAULTS: Record<TextAnnotationType, string[]> = {
  highlight: ["#ffd43b", "#ff8787", "#69db7c"],
  underline: ["#e03131", "#1971c2", "#2f9e44"],
};
const TEXT_COLOR_KEYS: Record<TextAnnotationType, string> = {
  highlight: "pdfnote:highlightColors",
  underline: "pdfnote:underlineColors",
};
const TEXT_COLOR_INDEX_KEYS: Record<TextAnnotationType, string> = {
  highlight: "pdfnote:highlightColorIndex",
  underline: "pdfnote:underlineColorIndex",
};
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function isTextAnnotationTool(tool: Tool): tool is TextAnnotationType {
  return tool === "highlight" || tool === "underline";
}

function loadTextColors(type: TextAnnotationType): string[] {
  const defaults = TEXT_COLOR_DEFAULTS[type];
  try {
    const raw = JSON.parse(localStorage.getItem(TEXT_COLOR_KEYS[type]) ?? "null") as unknown;
    if (Array.isArray(raw)) {
      return defaults.map((fallback, index) => {
        const value = raw[index];
        return typeof value === "string" && HEX_COLOR_RE.test(value) ? value : fallback;
      });
    }
  } catch {
    // 忽略存储失败
  }
  return [...defaults];
}

function loadTextColorIndex(type: TextAnnotationType): number {
  try {
    const value = Number(localStorage.getItem(TEXT_COLOR_INDEX_KEYS[type]));
    return Number.isInteger(value) && value >= 0 && value < 3 ? value : 0;
  } catch {
    return 0;
  }
}

const textColors: Record<TextAnnotationType, string[]> = {
  highlight: loadTextColors("highlight"),
  underline: loadTextColors("underline"),
};
const textColorIndex: Record<TextAnnotationType, number> = {
  highlight: loadTextColorIndex("highlight"),
  underline: loadTextColorIndex("underline"),
};

function persistTextColors(type: TextAnnotationType): void {
  try {
    localStorage.setItem(TEXT_COLOR_KEYS[type], JSON.stringify(textColors[type]));
    localStorage.setItem(TEXT_COLOR_INDEX_KEYS[type], String(textColorIndex[type]));
  } catch {
    // 忽略存储失败
  }
}

function getToolColor(tool: Tool): string {
  if (isTextAnnotationTool(tool)) {
    return textColors[tool][textColorIndex[tool]] ?? TEXT_COLOR_DEFAULTS[tool][0];
  }
  return TOOL_COLORS[tool];
}

function toolLabel(tool: Tool): string {
  return t(`tool.${tool}`);
}

type InteractionMode = "text" | "browse";

type TabKind = "pdf" | "note" | "epub";

type RecentFileKind = "pdf" | "note" | "epub";

interface TabBase {
  id: string;
  kind: TabKind;
  title: string;
}

interface PdfTab extends TabBase {
  kind: "pdf";
  path: string;
  doc: AnnotationDoc;
  notesText: string;
  /** 阅读进度（页码 + 页内偏移），切换标签与重启后恢复 */
  progress: PdfReadingProgress;
}

interface NoteTab extends TabBase {
  kind: "note";
  /** 外部 .md 文件路径；null 表示应用数据目录中自动保存的笔记 */
  filePath: string | null;
  /** 应用内托管笔记的存储 ID */
  noteId: string;
  content: string;
  /** 编辑区滚动比例 0–1，切换标签与重启后恢复 */
  scrollRatio: number;
  /** 预览区滚动比例 0–1，切换标签与重启后恢复 */
  previewScrollRatio: number;
}

interface EpubTab extends TabBase {
  kind: "epub";
  path: string;
  chapters: EpubChapter[];
  toc: EpubTocItem[];
  blobUrls: string[];
  doc: AnnotationDoc;
  notesText: string;
  /** 阅读进度（滚动比例 0–1），切换标签或重启后恢复 */
  progressRatio: number;
}

interface EpubSelection {
  chapter: number;
  start: number;
  end: number;
  text: string;
}

type DocTab = PdfTab | NoteTab | EpubTab;

const FONT_SIZES = [12, 13, 14, 15, 16, 18, 20, 22, 24, 26];
const FONT_SIZE_KEY = "pdfnote:fontSize";
const FONT_OPTIONS_HTML = FONT_SIZES.map((s) => `<option value="${s}">${s}</option>`).join("");

const EPUB_FONT_SIZES = [14, 16, 18, 20, 22, 24, 26, 28, 30, 32];
const EPUB_FONT_OPTIONS_HTML = EPUB_FONT_SIZES.map((s) => `<option value="${s}">${s}</option>`).join("");
const EPUB_FONT_KEY = "pdfnote:epubFontSize";
const EPUB_LINE_KEY = "pdfnote:epubLineHeight";
const EPUB_FAMILY_KEY = "pdfnote:epubFontFamily";
const EPUB_MARGIN_KEY = "pdfnote:epubMargin";
const EPUB_MARGINS = [24, 48, 72, 96];
/** 是否运行在 Linux 桌面环境（WebKitGTK），用于在 Linux 下优先使用 Ubuntu 字体 */
const IS_LINUX = /Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent);
document.documentElement.classList.toggle("platform-linux", IS_LINUX);

/** 是否运行在 macOS（WKWebView），用于提供 PingFang SC 字体选项 */
const IS_MAC =
  /Mac/i.test(navigator.userAgent) && !/iPhone|iPad|iPod/i.test(navigator.userAgent);
document.documentElement.classList.toggle("platform-mac", IS_MAC);

/** macOS / Linux 均为 WebKit 内核，原生 textarea 选区高亮与行不对齐，改用镜像层坐标自绘选区 */
const USE_CUSTOM_SELECTION = IS_MAC || IS_LINUX;

const LINUX_SANS_FONT_STACK =
  '"Ubuntu", "Noto Sans CJK SC", "Noto Sans SC", "WenQuanYi Micro Hei", "DejaVu Sans", sans-serif';
const LINUX_MONO_FONT_STACK =
  '"Ubuntu Mono", "DejaVu Sans Mono", "Noto Sans Mono CJK SC", "Noto Sans CJK SC", monospace';
const PINGFANG_FONT_STACK =
  '"PingFang SC", "Hiragino Sans GB", "Heiti SC", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", sans-serif';

const EPUB_FONT_FAMILIES: { labelKey: string; value: string; css: string }[] = [
  { labelKey: "epub.font.serif", value: "serif", css: 'Georgia, "Songti SC", "SimSun", "Noto Serif CJK SC", "Noto Serif SC", "Source Han Serif SC", "Microsoft YaHei", serif' },
  ...(IS_LINUX
    ? [{ labelKey: "epub.font.ubuntu", value: "ubuntu", css: LINUX_SANS_FONT_STACK }]
    : []),
  ...(IS_MAC
    ? [{ labelKey: "epub.font.pingfang", value: "pingfang", css: PINGFANG_FONT_STACK }]
    : []),
  { labelKey: "epub.font.simsun", value: "simsun", css: '"SimSun", "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", serif' },
  { labelKey: "epub.font.yahei", value: "yahei", css: '"SimHei", "Heiti SC", "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", sans-serif' },
  { labelKey: "epub.font.msyh", value: "msyh", css: '"Microsoft YaHei", "微软雅黑", "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", sans-serif' },
  { labelKey: "epub.font.kaiti", value: "kaiti", css: '"KaiTi", "STKaiti", "Kaiti SC", "AR PL UKai CN", "Noto Serif CJK SC", serif' },
  { labelKey: "epub.font.fangsong", value: "fangsong", css: '"FangSong", "STFangsong", "FangSong_GB2312", "Noto Serif CJK SC", serif' },
  { labelKey: "epub.font.dengxian", value: "dengxian", css: '"DengXian", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", sans-serif' },
];
const EPUB_FONT_FAMILY_OPTIONS_HTML = EPUB_FONT_FAMILIES.map(
  (f) => `<option value="${f.value}" data-i18n="${f.labelKey}">${t(f.labelKey)}</option>`,
).join("");

const NOTE_EDITOR_FONTS: { value: string; labelKey: string; css: string }[] = [
  {
    value: "mono",
    labelKey: "notes.font.mono",
    css: IS_LINUX
      ? LINUX_MONO_FONT_STACK
      : '"Cascadia Code", Consolas, "SF Mono", Menlo, "DejaVu Sans Mono", "Noto Sans Mono CJK SC", monospace',
  },
  ...(IS_LINUX
    ? [{ value: "ubuntu", labelKey: "notes.font.ubuntu", css: LINUX_SANS_FONT_STACK }]
    : []),
  ...(IS_MAC
    ? [{ value: "pingfang", labelKey: "notes.font.pingfang", css: PINGFANG_FONT_STACK }]
    : []),
  {
    value: "msyh",
    labelKey: "notes.font.msyh",
    css: '"Microsoft YaHei", "微软雅黑", "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", sans-serif',
  },
  {
    value: "simsun",
    labelKey: "notes.font.simsun",
    css: '"SimSun", "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", serif',
  },
  {
    value: "simhei",
    labelKey: "notes.font.simhei",
    css: '"SimHei", "Heiti SC", "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", sans-serif',
  },
  {
    value: "kaiti",
    labelKey: "notes.font.kaiti",
    css: '"KaiTi", "STKaiti", "Kaiti SC", "AR PL UKai CN", "Noto Serif CJK SC", serif',
  },
  {
    value: "fangsong",
    labelKey: "notes.font.fangsong",
    css: '"FangSong", "STFangsong", "FangSong_GB2312", "Noto Serif CJK SC", serif',
  },
  {
    value: "dengxian",
    labelKey: "notes.font.dengxian",
    css: '"DengXian", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Noto Sans SC", sans-serif',
  },
];
const NOTE_EDITOR_FONT_OPTIONS_HTML = NOTE_EDITOR_FONTS.map(
  (f) => `<option value="${f.value}" data-i18n="${f.labelKey}">${t(f.labelKey)}</option>`,
).join("");

/** 批注文字字体选项（PDF / EPUB 批注面板共用，包含 monospace 等宽字体） */
const ANN_FONT_FAMILIES: { value: string; labelKey: string; css: string }[] = [
  { value: "default", labelKey: "ann.font.default", css: IS_LINUX ? LINUX_SANS_FONT_STACK : "var(--font)" },
  ...NOTE_EDITOR_FONTS,
];
const ANN_FONT_OPTIONS_HTML = ANN_FONT_FAMILIES.map(
  (f) => `<option value="${f.value}" data-i18n="${f.labelKey}">${t(f.labelKey)}</option>`,
).join("");

document.querySelector<HTMLDivElement>("#app")!.innerHTML = `
  <header class="toolbar" id="toolbar">
    <div class="tb-group">
      <span id="doc-title" class="doc-title" data-i18n-title="toolbar.docTitleEmptyTip" data-i18n="toolbar.docTitleEmpty" title="尚未打开文件">未打开文件</span>
    </div>
    <div class="tb-divider"></div>
    <div class="tb-group tool-group" id="tool-group">
      ${(["select", "highlight", "underline", "rect", "ink"] as Tool[])
        .map((tool) => {
          const tipKey =
            tool === "highlight" || tool === "underline" ? `tool.${tool}Tip` : `tool.${tool}`;
          const labelKey = `tool.${tool}`;
          return `<button class="btn tool-btn" data-tool="${tool}" data-i18n-title="${tipKey}" data-i18n="${labelKey}" title="${t(tipKey)}">${toolLabel(tool)}</button>`;
        })
        .join("")}
      <span class="text-color-candidates" id="text-color-candidates" hidden>
        ${[0, 1, 2]
          .map(
            (index) =>
              `<button class="btn color-candidate-btn" data-color-index="${index}" type="button" aria-label="候选颜色 ${index + 1}"></button>`,
          )
          .join("")}
      </span>
      <input id="tool-color" class="color-input" type="color" value="#ffd43b" data-i18n-title="tool.colorTitle" title="当前工具颜色" />
    </div>
    <div class="tb-divider"></div>
    <div class="tb-group mode-group" id="mode-group">
      <button class="btn mode-btn active" data-mode="text" data-i18n-title="mode.textTitle" data-i18n="mode.text" title="文本选择模式：拖选文字，右键高亮或批注">文本选择</button>
      <button class="btn mode-btn" data-mode="browse" data-i18n-title="mode.browseTitle" data-i18n="mode.browse" title="浏览模式：手型拖拽页面，不选择文字">浏览</button>
    </div>
    <div class="tb-divider"></div>
    <div class="tb-group">
      <button id="btn-zoom-out" class="btn icon" data-i18n-title="zoom.outTitle" title="缩小 (-)">−</button>
      <span id="zoom-label" class="zoom-label">100%</span>
      <button id="btn-zoom-in" class="btn icon" data-i18n-title="zoom.inTitle" title="放大 (+)">+</button>
      <button id="btn-fit" class="btn" data-i18n-title="zoom.fitTitle" data-i18n="zoom.fit" title="适应宽度">适应宽度</button>
    </div>
    <div class="tb-group">
      <div class="crop-wrap">
        <button id="btn-crop" class="btn" data-i18n-title="crop.buttonTitle" data-i18n="crop.button" title="裁切页面边距（不改原文件）">裁切边距</button>
        <div id="crop-popover" class="crop-popover" hidden>
          <div class="crop-title" data-i18n="crop.title">裁切页面边距（单位 pt）</div>
          <div class="crop-grid">
            <label><span data-i18n="crop.top">上</span> <input id="crop-top" type="number" min="0" step="1" /></label>
            <label><span data-i18n="crop.right">右</span> <input id="crop-right" type="number" min="0" step="1" /></label>
            <label><span data-i18n="crop.bottom">下</span> <input id="crop-bottom" type="number" min="0" step="1" /></label>
            <label><span data-i18n="crop.left">左</span> <input id="crop-left" type="number" min="0" step="1" /></label>
          </div>
          <div class="crop-scope">
            <label><input type="radio" name="crop-scope" value="all" checked /> <span data-i18n="crop.scope.all">所有页</span></label>
            <label><input type="radio" name="crop-scope" value="page" /> <span data-i18n="crop.scope.currentPrefix">仅当前页（第</span> <span id="crop-page-num">1</span> <span data-i18n="crop.scope.currentSuffix">页）</span></label>
          </div>
          <div class="crop-actions">
            <button id="crop-apply" class="btn primary" data-i18n="crop.apply">应用</button>
            <button id="crop-reset-page" class="btn" data-i18n="crop.resetPage">重置当前页</button>
            <button id="crop-reset-all" class="btn" data-i18n="crop.resetAll">全部重置</button>
          </div>
          <div class="crop-actions crop-actions-secondary">
            <button id="crop-draw" class="btn" data-i18n="crop.draw">绘制裁切矩形</button>
            <button id="crop-auto" class="btn" data-i18n="crop.auto">自动裁切（按文字）</button>
          </div>
          <div class="crop-hint" data-i18n-html="crop.hint">裁切只影响显示与批注视口，不会修改原 PDF 文件。<br/>“绘制裁切矩形”在上方“所有页 / 仅当前页”范围内应用，绘制时可将鼠标移到页面上下边缘自动滚动，也可用滚轮滚动；自动裁切按文字范围裁去空白，左右各保留约 1 个字符宽度，上下约 1 个字符高度。</div>
        </div>
      </div>
    </div>
    <div class="tb-spacer"></div>
    <div class="tb-group">
      <button id="btn-search" class="btn" data-i18n-title="toolbar.searchTitle" data-i18n="toolbar.search" title="搜索 PDF / EPUB 文字、批注与笔记">搜索</button>
      <button id="btn-toggle-panel" class="btn" data-i18n-title="toolbar.panelTitle" data-i18n="toolbar.panel" title="显示/隐藏批注与笔记面板">笔记面板</button>
      <button id="btn-settings" class="btn" data-i18n-title="toolbar.settingsTitle" data-i18n="toolbar.settings" title="打开设置面板">设置</button>
    </div>
  </header>

  <nav class="tab-bar" id="tab-bar">
    <div class="tab-list" id="tab-list"></div>
    <button id="tab-add" class="tab-add-btn" data-i18n-title="tab.addTitle" title="打开起始空白页">+</button>
  </nav>

  <main class="workspace" id="workspace">
    <section class="pdf-pane" id="pdf-pane">
      <div class="pdf-scroll" id="pdf-scroll">
        <div class="pdf-pages" id="pdf-pages"></div>
      </div>
      <div class="empty-state" id="empty-state">
        <div class="empty-card">
          <div class="empty-logo">PEN</div>
          <h1>PDFEpubNote</h1>
          <p data-i18n-html="empty.desc">阅读 PDF 与 EPUB、选择文字高亮与批注，分屏记录 Markdown 笔记。<br/>批注保存在文件旁的独立 JSON 文件中，不修改原文件。</p>
          <div class="empty-actions">
            <button id="btn-open-empty" class="btn primary large" data-i18n="empty.openPdf">打开 PDF 文件</button>
            <button id="btn-open-epub-empty" class="btn large" data-i18n="empty.openEpub">打开 EPUB 电子书</button>
            <button id="btn-open-note-empty" class="btn large" data-i18n="empty.openNote">打开 Markdown 笔记</button>
            <button id="btn-new-note-empty" class="btn large" data-i18n="empty.newNote">新建 Markdown 笔记</button>
          </div>
          <div class="recent-section" id="recent-section" hidden>
            <div class="recent-title" data-i18n="recent.title">最近打开</div>
            <div class="recent-list" id="recent-list"></div>
            <div class="recent-hint" data-i18n="recent.hint">右键点击历史记录可移除该条目</div>
          </div>
        </div>
      </div>
    </section>

    <div class="splitter" id="splitter"></div>

    <aside class="side-panel" id="side-panel">
      <div class="panel-tabs">
        <button class="panel-tab active" data-tab="annotations" data-i18n="panel.annotations">批注</button>
        <button class="panel-tab" data-tab="bookmarks" data-i18n="panel.bookmarks">书签</button>
        <button class="panel-tab" data-tab="notes" data-i18n="panel.notes">笔记</button>
        <button id="btn-toggle-layout" class="panel-layout-btn" title="切换为上下分屏">上下分屏</button>
        <button id="btn-swap-panel" class="panel-layout-btn" title="交换 PDF 与批注/笔记面板的左右位置">左右互换</button>
      </div>
      <div class="panel-body" id="tab-annotations">
        <div class="ann-toolbar">
          <label class="font-size-wrap ann-font-size-wrap" data-i18n-title="ann.fontSizeTitle" title="批注文字字号大小"><span data-i18n="ann.fontSize">批注字号</span>
            <select class="ann-font-size-select" id="ann-font-size">${FONT_OPTIONS_HTML}</select>
          </label>
          <label class="font-family-wrap ann-font-family-wrap" data-i18n-title="ann.fontFamilyTitle" title="批注文字字体"><span data-i18n="ann.fontFamily">批注字体</span>
            <select class="ann-font-family-select" id="ann-font-family">${ANN_FONT_OPTIONS_HTML}</select>
          </label>
        </div>
        <div id="ann-list" class="ann-list"></div>
        <div id="ann-empty" class="ann-empty" data-i18n-html="ann.empty">
          还没有批注。<br/>拖选 PDF 文字后点击工具栏“高亮”或右键可高亮/添加批注，也可在工具栏选择矩形、画笔工具在页面上操作。
        </div>
      </div>
      <div class="panel-body" id="tab-bookmarks" hidden>
        <div id="bm-list" class="bm-list"></div>
        <div id="bm-empty" class="ann-empty" data-i18n-html="bookmark.emptyPdf">
          还没有书签。<br/>在 PDF 页面上右键，选择“添加书签”。
        </div>
      </div>
      <div class="panel-body notes-body" id="tab-notes" hidden>
        <div class="notes-toolbar">
          <label class="font-family-wrap" data-i18n-title="notes.fontFamilyTitle" title="Markdown 编辑器字体"><span data-i18n="notes.fontFamily">字体</span>
            <select class="note-font-family-select" id="note-font-family">${NOTE_EDITOR_FONT_OPTIONS_HTML}</select>
          </label>
          <label class="font-size-wrap" data-i18n-title="notes.fontSizeTitle" title="Markdown 笔记字体大小"><span data-i18n="notes.fontSize">字号</span>
            <select class="note-font-size-select" id="note-font-size">${FONT_OPTIONS_HTML}</select>
          </label>
          <label class="md-line-height-wrap" data-i18n-title="notes.lineHeightTitle" title="Markdown 编辑器行间距（1–2.5 倍）"><span data-i18n="notes.lineHeight">行距</span>
            <input class="note-line-height-range" id="notes-line-height" type="range" min="1" max="2.5" step="0.1" value="1.7" />
            <span class="note-line-height-value">1.7x</span>
          </label>
          <button class="btn small note-swap-btn" id="notes-swap-order" data-i18n-title="notes.swapTitle" title="交换 Markdown 编辑区与预览区位置">交换位置</button>
          <button class="btn small note-preview-btn" id="notes-preview-toggle" data-i18n-title="notes.hidePreviewTitle" title="隐藏 Markdown 预览窗格">隐藏预览</button>
          <button class="btn small note-whitespace-btn" id="notes-whitespace-toggle" data-i18n="notes.whitespace" title="渲染空白：显示空格（·）、制表符（→）和换行符（↵）">渲染空白</button>
          <button class="btn small note-line-numbers-btn" id="notes-line-numbers-toggle" data-i18n="notes.lineNumbers" title="显示 Markdown 编辑器行号">行号</button>
          <button class="btn small note-cursor-line-btn" id="notes-cursor-line-toggle" data-i18n="notes.cursorLine" data-i18n-title="notes.cursorLineShowTitle" title="在光标所在行绘制浅灰色边框">当前行边框</button>
        </div>
        <div class="notes-live">
          <div class="md-editor-shell" data-editor-shell>
            <div class="md-editor-area">
              <textarea id="notes-editor" class="notes-editor" data-i18n-placeholder="notes.pdfPlaceholder" placeholder="在这里用 Markdown / 纯文本记录笔记…&#10;&#10;下方会实时渲染格式，笔记自动保存到 PDF 旁边的 .notes.md 文件。"></textarea>
              <div class="md-cursor-line" aria-hidden="true" hidden></div>
              <div class="md-caret" aria-hidden="true" hidden></div>
              <div class="md-selection" aria-hidden="true" hidden></div>
              <div class="md-editor-mirror" aria-hidden="true"><div class="md-editor-mirror-content"></div></div>
              <div class="md-editor-gutter" aria-hidden="true"><div class="md-editor-gutter-content"></div></div>
            </div>
          </div>
          <div class="notes-split" id="notes-split" data-i18n-title="notes.splitTitle" title="拖动调整编辑/预览区域大小"></div>
          <div id="notes-preview" class="markdown-body"></div>
        </div>
      </div>
    </aside>
  </main>

  <section class="note-workspace" id="note-workspace" hidden>
    <div class="note-workspace-header">
      <span class="note-workspace-title" id="note-workspace-title" data-i18n="noteTab.title">Markdown 笔记</span>
      <label class="font-family-wrap" data-i18n-title="notes.fontFamilyTitle" title="Markdown 编辑器字体"><span data-i18n="notes.fontFamily">字体</span>
        <select class="note-font-family-select" id="note-tab-font-family">${NOTE_EDITOR_FONT_OPTIONS_HTML}</select>
      </label>
      <label class="font-size-wrap" data-i18n-title="notes.fontSizeTitle" title="Markdown 笔记字体大小"><span data-i18n="notes.fontSize">字号</span>
        <select class="note-font-size-select" id="note-tab-font-size">${FONT_OPTIONS_HTML}</select>
      </label>
      <label class="md-line-height-wrap" data-i18n-title="notes.lineHeightTitle" title="Markdown 编辑器行间距（1–2.5 倍）"><span data-i18n="notes.lineHeight">行距</span>
        <input class="note-line-height-range" id="note-tab-line-height" type="range" min="1" max="2.5" step="0.1" value="1.7" />
        <span class="note-line-height-value">1.7x</span>
      </label>
      <button class="btn small note-swap-btn" id="note-swap-order" data-i18n-title="notes.swapTitle" title="交换 Markdown 编辑区与预览区位置">交换位置</button>
      <button class="btn small note-preview-btn" id="note-tab-preview-toggle" data-i18n-title="notes.hidePreviewTitle" title="隐藏 Markdown 预览窗格">隐藏预览</button>
      <button class="btn small note-whitespace-btn" id="note-tab-whitespace-toggle" data-i18n="notes.whitespace" title="渲染空白：显示空格（·）、制表符（→）和换行符（↵）">渲染空白</button>
      <button class="btn small note-line-numbers-btn" id="note-tab-line-numbers-toggle" data-i18n="notes.lineNumbers" title="显示 Markdown 编辑器行号">行号</button>
      <button class="btn small note-cursor-line-btn" id="note-tab-cursor-line-toggle" data-i18n="notes.cursorLine" data-i18n-title="notes.cursorLineShowTitle" title="在光标所在行绘制浅灰色边框">当前行边框</button>
    </div>
    <div class="note-workspace-body">
      <div class="md-editor-shell" data-editor-shell>
        <div class="md-editor-area">
          <textarea id="note-tab-editor" class="note-tab-editor" data-i18n-placeholder="noteTab.placeholder" placeholder="在这里用 Markdown 记录笔记，右侧会实时渲染格式…"></textarea>
          <div class="md-cursor-line" aria-hidden="true" hidden></div>
          <div class="md-caret" aria-hidden="true" hidden></div>
          <div class="md-selection" aria-hidden="true" hidden></div>
          <div class="md-editor-mirror" aria-hidden="true"><div class="md-editor-mirror-content"></div></div>
          <div class="md-editor-gutter" aria-hidden="true"><div class="md-editor-gutter-content"></div></div>
        </div>
      </div>
      <div class="note-tab-splitter" id="note-tab-splitter" data-i18n-title="notes.splitTitle" title="拖动调整编辑/预览区域大小"></div>
      <div id="note-tab-preview" class="markdown-body note-tab-preview"></div>
    </div>
  </section>

  <section class="epub-workspace" id="epub-workspace" hidden>
    <div class="workspace epub-split" id="epub-workspace-main">
      <div class="epub-reader-pane" id="epub-reader-pane">
        <div class="epub-header">
          <span class="epub-header-title" id="epub-header-title" data-i18n="epub.title">EPUB 电子书</span>
          <div class="epub-controls">
            <label class="epub-control" data-i18n-title="epub.fontFamilyTitle" title="电子书字体"><span data-i18n="epub.fontFamily">字体</span>
              <select id="epub-font-family">${EPUB_FONT_FAMILY_OPTIONS_HTML}</select>
            </label>
            <label class="epub-control" data-i18n-title="epub.fontSizeTitle" title="电子书字号"><span data-i18n="epub.fontSize">字号</span>
              <select id="epub-font-size">${EPUB_FONT_OPTIONS_HTML}</select>
            </label>
            <label class="epub-control" data-i18n-title="epub.lineHeightTitle" title="行间距（1 到 2 倍）"><span data-i18n="epub.lineHeight">行距</span>
              <input id="epub-line-height" type="range" min="1" max="2" step="0.1" value="1.6" />
              <span id="epub-line-height-value">1.6x</span>
            </label>
            <label class="epub-control" data-i18n-title="epub.marginTitle" title="电子书页边距"><span data-i18n="epub.margin">页边距</span>
              <select id="epub-margin">
                <option value="24" data-i18n="epub.margin24">窄（24px）</option>
                <option value="48" data-i18n="epub.margin48">适中（48px）</option>
                <option value="72" data-i18n="epub.margin72">宽（72px）</option>
                <option value="96" data-i18n="epub.margin96">超宽（96px）</option>
              </select>
            </label>
          </div>
        </div>
        <div class="epub-reader" id="epub-reader">
          <div class="epub-content" id="epub-content"></div>
        </div>
      </div>
      <div class="splitter" id="epub-splitter"></div>
      <aside class="side-panel" id="epub-side-panel">
        <div class="panel-tabs">
          <button class="panel-tab active" data-epub-tab="annotations" data-i18n="panel.annotations">批注</button>
          <button class="panel-tab" data-epub-tab="bookmarks" data-i18n="panel.bookmarks">书签</button>
          <button class="panel-tab" data-epub-tab="notes" data-i18n="panel.notes">笔记</button>
          <button id="epub-btn-toggle-layout" class="panel-layout-btn" title="切换为上下分屏">上下分屏</button>
          <button id="epub-btn-swap-panel" class="panel-layout-btn" title="交换 EPUB 与批注/笔记面板的左右位置">左右互换</button>
        </div>
        <div class="panel-body" id="epub-tab-annotations">
          <div class="ann-toolbar">
            <label class="font-size-wrap ann-font-size-wrap" data-i18n-title="ann.fontSizeTitle" title="批注文字字号大小"><span data-i18n="ann.fontSize">批注字号</span>
              <select class="ann-font-size-select" id="epub-ann-font-size">${FONT_OPTIONS_HTML}</select>
            </label>
            <label class="font-family-wrap ann-font-family-wrap" data-i18n-title="ann.fontFamilyTitle" title="批注文字字体"><span data-i18n="ann.fontFamily">批注字体</span>
              <select class="ann-font-family-select" id="epub-ann-font-family">${ANN_FONT_OPTIONS_HTML}</select>
            </label>
          </div>
          <div id="epub-ann-list" class="ann-list"></div>
          <div id="epub-ann-empty" class="ann-empty" data-i18n-html="epub.annEmpty">
            还没有批注。<br/>在 EPUB 正文中拖选文字后点击工具栏“高亮”或右键，可高亮或添加批注。
          </div>
        </div>
        <div class="panel-body" id="epub-tab-bookmarks" hidden>
          <div id="epub-bm-list" class="bm-list"></div>
          <div id="epub-bm-empty" class="ann-empty" data-i18n-html="bookmark.emptyEpub">
            还没有书签。<br/>在 EPUB 正文上右键，选择“添加书签”。
          </div>
        </div>
        <div class="panel-body notes-body" id="epub-tab-notes" hidden>
          <div class="notes-toolbar">
            <label class="font-family-wrap" data-i18n-title="notes.fontFamilyTitle" title="Markdown 编辑器字体"><span data-i18n="notes.fontFamily">字体</span>
              <select class="note-font-family-select" id="epub-note-font-family">${NOTE_EDITOR_FONT_OPTIONS_HTML}</select>
            </label>
            <label class="font-size-wrap" data-i18n-title="notes.fontSizeTitle" title="Markdown 笔记字体大小"><span data-i18n="notes.fontSize">字号</span>
              <select class="note-font-size-select" id="epub-note-font-size">${FONT_OPTIONS_HTML}</select>
            </label>
            <label class="md-line-height-wrap" data-i18n-title="notes.lineHeightTitle" title="Markdown 编辑器行间距（1–2.5 倍）"><span data-i18n="notes.lineHeight">行距</span>
              <input class="note-line-height-range" id="epub-notes-line-height" type="range" min="1" max="2.5" step="0.1" value="1.7" />
              <span class="note-line-height-value">1.7x</span>
            </label>
            <button class="btn small note-swap-btn" id="epub-notes-swap-order" data-i18n-title="notes.swapTitle" title="交换 Markdown 编辑区与预览区位置">交换位置</button>
            <button class="btn small note-preview-btn" id="epub-notes-preview-toggle" data-i18n-title="notes.hidePreviewTitle" title="隐藏 Markdown 预览窗格">隐藏预览</button>
            <button class="btn small note-whitespace-btn" id="epub-notes-whitespace-toggle" data-i18n="notes.whitespace" title="渲染空白：显示空格（·）、制表符（→）和换行符（↵）">渲染空白</button>
            <button class="btn small note-line-numbers-btn" id="epub-notes-line-numbers-toggle" data-i18n="notes.lineNumbers" title="显示 Markdown 编辑器行号">行号</button>
            <button class="btn small note-cursor-line-btn" id="epub-notes-cursor-line-toggle" data-i18n="notes.cursorLine" data-i18n-title="notes.cursorLineShowTitle" title="在光标所在行绘制浅灰色边框">当前行边框</button>
          </div>
          <div class="notes-live">
            <div class="md-editor-shell" data-editor-shell>
              <div class="md-editor-area">
                <textarea id="epub-notes-editor" class="notes-editor" data-i18n-placeholder="notes.epubPlaceholder" placeholder="在这里用 Markdown 记录 EPUB 笔记…&#10;&#10;下方会实时渲染格式，笔记自动保存到 EPUB 旁边的 .notes.md 文件。"></textarea>
                <div class="md-cursor-line" aria-hidden="true" hidden></div>
                <div class="md-caret" aria-hidden="true" hidden></div>
                <div class="md-selection" aria-hidden="true" hidden></div>
                <div class="md-editor-mirror" aria-hidden="true"><div class="md-editor-mirror-content"></div></div>
                <div class="md-editor-gutter" aria-hidden="true"><div class="md-editor-gutter-content"></div></div>
              </div>
            </div>
            <div class="notes-split" id="epub-notes-split" data-i18n-title="notes.splitTitle" title="拖动调整编辑/预览区域大小"></div>
            <div id="epub-notes-preview" class="markdown-body"></div>
          </div>
        </div>
      </aside>
    </div>
  </section>

  <footer class="status-bar" id="status-bar">
    <div class="status-left">
      <button id="btn-toc" class="status-btn status-toc-btn" data-i18n-title="status.tocTitle" data-i18n="status.toc" title="打开目录" hidden>目录</button>
    </div>
    <div class="status-center">
      <div class="status-group" id="status-page-nav">
        <button id="btn-prev-page" class="status-btn" data-i18n-title="status.prevPageTitle" title="上一页">‹</button>
        <span class="status-page"><span data-i18n="status.pagePrefix">第</span> <input id="status-page-input" type="number" min="1" value="1" data-i18n-title="status.pageInputTitle" title="输入页码并回车跳转" /> / <span id="status-page-total">0</span> <span data-i18n="status.pageSuffix">页</span></span>
        <button id="btn-next-page" class="status-btn" data-i18n-title="status.nextPageTitle" title="下一页">›</button>
      </div>
      <div class="status-group status-md-info" id="status-md-info" hidden>
        <span class="status-md-line" id="status-md-line">第 1 行</span>
        <span class="status-md-sep">·</span>
        <span class="status-md-encoding" id="status-md-encoding" data-i18n-title="status.mdEncodingTitle" title="当前 Markdown 文件字符编码">UTF-8</span>
      </div>
    </div>
    <div class="status-right">
      <button id="btn-toggle-ann-toolbar" class="status-btn status-toolbar-toggle" data-i18n-title="status.annToolbarToggleTitle" title="隐藏或显示批注工具栏" hidden>隐藏批注工具栏</button>
      <button id="btn-toggle-epub-toolbar" class="status-btn status-toolbar-toggle" title="隐藏或显示 EPUB 页面工具栏" hidden>隐藏EPUB工具栏</button>
      <button id="btn-toggle-md-toolbar" class="status-btn status-toolbar-toggle" title="隐藏或显示 Markdown 工具栏" hidden>隐藏Markdown工具栏</button>
      <button id="btn-toggle-toolbar" class="status-btn status-toolbar-toggle" data-i18n-title="status.toolbarToggleTitle" title="隐藏或显示顶部工具栏">隐藏工具栏</button>
    </div>
  </footer>

  <div id="toc-popover" class="toc-popover" hidden>
    <div class="toc-header">
      <span class="toc-title" data-i18n="toc.title">目录</span>
      <input id="toc-search" class="toc-search" type="search" autocomplete="off" data-i18n-placeholder="toc.searchPlaceholder" placeholder="搜索目录…" />
      <button id="toc-close" class="toc-close" data-i18n-title="common.close" title="关闭">×</button>
    </div>
    <div id="toc-list" class="toc-list"></div>
    <div id="toc-nomatch" class="toc-empty" hidden></div>
  </div>

  <div id="settings-overlay" class="settings-overlay" hidden>
    <div class="settings-panel" role="dialog" aria-modal="true" data-i18n-aria-label="settings.aria" aria-label="设置">
      <div class="settings-header">
        <span class="settings-title" data-i18n="settings.title">设置</span>
        <button id="settings-close" class="about-close" data-i18n-title="common.close" title="关闭">×</button>
      </div>
      <div class="settings-body">
        <div class="settings-row">
          <div class="settings-row-label">
            <span class="settings-label" data-i18n="settings.language">界面语言</span>
          </div>
          <div class="settings-options" id="settings-lang-group">
            <button class="btn settings-option lang-option" data-lang="zh" type="button">中文</button>
            <button class="btn settings-option lang-option" data-lang="en" type="button">English</button>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-label">
            <span class="settings-label" data-i18n="settings.hiDpi">高分屏高清渲染</span>
            <span class="settings-hint" data-i18n="toolbar.hiDpiTitle">高分屏高清渲染：按屏幕像素密度（至少 2x、最高 4x）渲染页面，提升高分屏清晰度</span>
          </div>
          <button id="btn-hidpi" class="btn" data-i18n-title="toolbar.hiDpiTitle" data-i18n="toolbar.hiDpi" title="高分屏高清渲染：按屏幕像素密度（至少 2x、最高 4x）渲染页面，提升高分屏清晰度">高分屏</button>
        </div>
        <div class="settings-row settings-row-column">
          <div class="settings-row-label">
            <span class="settings-label" data-i18n="settings.startup">启动时</span>
            <span class="settings-hint" data-i18n="settings.startupHint">选择下次启动软件时是打开空白会话，还是恢复上次打开的文档。</span>
          </div>
          <div class="settings-options" id="startup-mode-group">
            <button class="btn settings-option" data-startup-mode="empty" type="button" data-i18n="settings.startupEmpty">启动为空会话</button>
            <button class="btn settings-option" data-startup-mode="restore" type="button" data-i18n="settings.startupRestore">重新加载上次文档</button>
          </div>
        </div>
        <div class="settings-row settings-row-column">
          <div class="settings-row-label">
            <span class="settings-label" data-i18n="settings.theme">界面与文档主题</span>
            <span class="settings-hint" data-i18n="settings.themeHint">选择界面与文档的配色方案：默认、绿豆沙护眼或深色。</span>
          </div>
          <div class="settings-options" id="theme-option-group">
            <button class="btn settings-option theme-option" data-theme-option="light" type="button" data-i18n="settings.themeLight">默认</button>
            <button class="btn settings-option theme-option" data-theme-option="eye" type="button" data-i18n="settings.themeEye">绿豆沙护眼</button>
            <button class="btn settings-option theme-option" data-theme-option="dark" type="button" data-i18n="settings.themeDark">深色</button>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-label">
            <span class="settings-label" data-i18n="settings.confirmDelete">删除批注前确认</span>
            <span class="settings-hint" data-i18n="settings.confirmDeleteHint">开启时删除批注会弹出确认框；关闭时直接删除批注。</span>
          </div>
          <button id="toggle-confirm-delete" class="toggle-switch" type="button" role="switch" aria-checked="true" aria-label="删除批注前确认" data-i18n-aria-label="settings.confirmDelete" data-i18n-title="settings.confirmDeleteHint" title="开启时删除批注会弹出确认框；关闭时直接删除批注。">
            <span class="toggle-knob"></span>
          </button>
        </div>
        <div class="settings-row settings-row-column">
          <div class="settings-row-label">
            <span class="settings-label" data-i18n="settings.annotationDir">批注 JSON 保存路径</span>
            <span class="settings-hint" data-i18n="settings.annotationDirHint">自定义批注文件（.annotations.json）的保存目录；留空则保存在原文档旁。</span>
          </div>
          <div class="settings-path-row">
            <div class="settings-path" id="settings-annotation-dir"></div>
            <button id="btn-pick-annotation-dir" class="btn" type="button" data-i18n="settings.chooseDir">选择目录</button>
            <button id="btn-reset-annotation-dir" class="btn" type="button" data-i18n="settings.resetDir">恢复默认</button>
          </div>
        </div>
        <div class="settings-row settings-row-column">
          <div class="settings-row-label">
            <span class="settings-label" data-i18n="settings.notesDir">笔记 Markdown 保存路径</span>
            <span class="settings-hint" data-i18n="settings.notesDirHint">自定义侧栏笔记文件（.notes.md）的保存目录；留空则保存在原文档旁。</span>
          </div>
          <div class="settings-path-row">
            <div class="settings-path" id="settings-notes-dir"></div>
            <button id="btn-pick-notes-dir" class="btn" type="button" data-i18n="settings.chooseDir">选择目录</button>
            <button id="btn-reset-notes-dir" class="btn" type="button" data-i18n="settings.resetDir">恢复默认</button>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-label">
            <span class="settings-label" data-i18n="settings.about">关于 PDFEpubNote</span>
          </div>
          <button id="btn-about" class="btn" data-i18n-title="toolbar.aboutTitle" data-i18n="toolbar.about" title="关于 PDFEpubNote">关于</button>
        </div>
      </div>
    </div>
  </div>

  <div id="about-overlay" class="about-overlay" hidden>
    <div class="about-dialog" role="dialog" aria-modal="true" data-i18n-aria-label="about.aria" aria-label="关于 PDFEpubNote">
      <div class="about-header">
        <span class="about-logo">PEN</span>
        <div class="about-title-wrap">
          <div class="about-name">PDFEpubNote</div>
          <div class="about-version" data-i18n="about.version">版本 1.0.1</div>
        </div>
        <button id="about-close-x" class="about-close" data-i18n-title="common.close" title="关闭">×</button>
      </div>
      <div class="about-body">
        <p data-i18n="about.desc1">PDF 阅读与笔记软件：支持文字选择高亮与批注、区域批注、边距裁切与按文字自动裁切、左右/上下分屏批注与笔记、Markdown 实时预览与多文档标签。</p>
        <p data-i18n="about.desc2">支持 EPUB 电子书阅读：可调整字体、字号、1–2 倍行间距与页边距，并提供与 PDF 相同的批注与笔记面板。</p>
        <p class="about-autosave" data-i18n="about.autosave">一切笔记都是自动保存</p>
        <p class="about-author" data-i18n="about.author">作者邮箱：854982774@qq.com</p>
        <div class="about-support">
          <div class="about-support-title" data-i18n="about.supportTitle">扫码支持作者</div>
          <p class="about-support-desc" data-i18n="about.supportDesc">如果 PDFEpubNote 对你有帮助，欢迎扫码赞赏支持持续开发。</p>
          <div class="about-pay-grid">
            <div class="about-pay-card">
              <img src="${wechatPayImg}" alt="微信支付收款码" data-i18n-alt="about.wechatPayAlt" />
              <span class="about-pay-label" data-i18n="about.wechatPay">微信支付</span>
            </div>
            <div class="about-pay-card">
              <img src="${alipayImg}" alt="支付宝收款码" data-i18n-alt="about.alipayAlt" />
              <span class="about-pay-label" data-i18n="about.alipay">支付宝</span>
            </div>
          </div>
          <p class="about-support-note" data-i18n="about.supportNote">赞赏完全自愿，不影响软件任何功能。</p>
        </div>
      </div>
      <div class="about-footer">
        <button id="about-close" class="btn primary" data-i18n="about.ok">确定</button>
      </div>
    </div>
  </div>

  <div id="confirm-overlay" class="confirm-overlay" hidden>
    <div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div class="confirm-title" id="confirm-title">确认删除批注</div>
      <p class="confirm-message" id="confirm-message">确定要删除这条批注吗？此操作不可撤销。</p>
      <div class="confirm-actions">
        <button id="confirm-cancel" class="btn" data-i18n="common.cancel">取消</button>
        <button id="confirm-delete" class="btn danger" data-i18n="confirm.delete">删除</button>
      </div>
    </div>
  </div>

  <div id="search-panel" class="search-panel" hidden>
    <div class="search-header">
      <input id="search-input" class="search-input" type="text" data-i18n-placeholder="search.inputPlaceholder" placeholder="搜索文字、批注与笔记…" autocomplete="off" spellcheck="false" />
      <button id="search-close" class="search-close" data-i18n-title="search.closeTitle" title="关闭搜索">×</button>
    </div>
    <div id="search-scope" class="search-scope"></div>
    <div id="search-results" class="search-results"></div>
  </div>

  <div id="context-menu" class="context-menu" hidden></div>
  <div id="color-editor-popover" class="color-editor-popover" hidden>
    <div class="color-editor-title" data-i18n="tool.customColorTitle">自定义候选颜色</div>
    <div class="color-editor-row">
      <input id="candidate-color-picker" type="color" value="#ffd43b" />
      <span id="color-editor-value" class="color-editor-value">#FFD43B</span>
    </div>
    <div class="color-editor-actions">
      <button id="color-editor-reset" class="btn small" type="button" data-i18n="tool.colorReset">恢复默认</button>
      <button id="color-editor-close" class="btn small primary" type="button" data-i18n="common.ok">确定</button>
    </div>
  </div>
  <div id="ann-hover-tip" class="ann-hover-tip" hidden></div>
  <div id="toast" class="toast" hidden></div>
`;

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`缺少界面元素 #${id}`);
  return el as T;
}

applyI18nToDom();

function applyLanguageClass(): void {
  const zh = getLang() === "zh";
  document.documentElement.classList.toggle("lang-zh", zh);
  document.documentElement.classList.toggle("lang-en", !zh);
  document.documentElement.lang = zh ? "zh-CN" : "en";
  updateMarkdownWordSpacing();
}

let markdownWordSpacingCtx: CanvasRenderingContext2D | null = null;

/**
 * 中文界面下空格按一个宽字符（1em）渲染：
 * 通过 word-spacing 补齐字体默认空格宽度与 1em 的差值，
 * 保证 textarea 与镜像层文字排版一致，自定义光标和点击位置不偏离。
 */
function updateMarkdownWordSpacing(): void {
  const root = document.documentElement;
  if (!root.classList.contains("lang-zh")) {
    root.style.setProperty("--md-editor-word-spacing", "0px");
    return;
  }
  const ta = document.getElementById("notes-editor") as HTMLTextAreaElement | null;
  const cs = ta ? getComputedStyle(ta) : null;
  const fontSize = cs ? parseFloat(cs.fontSize) || 13 : 13;
  const fontFamily = cs?.fontFamily || "monospace";
  if (!markdownWordSpacingCtx) {
    markdownWordSpacingCtx = document.createElement("canvas").getContext("2d");
  }
  if (!markdownWordSpacingCtx) return;
  markdownWordSpacingCtx.font = `${cs?.fontStyle || "normal"} ${cs?.fontWeight || "400"} ${fontSize}px ${fontFamily}`;
  const spaceWidth = markdownWordSpacingCtx.measureText(" ").width;
  root.style.setProperty("--md-editor-word-spacing", `${Math.max(0, fontSize - spaceWidth)}px`);
}
applyLanguageClass();

/* ---------------- 全局状态 ---------------- */

let tabs: DocTab[] = [];
let activeTabId: string | null = null;
let viewerLoadedPath: string | null = null;
let pdfProgressRestoring = false;
let tabSeq = 0;
let sessionRestoreDone = false;

let currentPath: string | null = null;
let doc: AnnotationDoc = createEmptyDoc("");
let notesText = "";
let selectedId: string | null = null;
let currentTool: Tool = "select";
let interactionMode: InteractionMode = "text";
let pendingCrop: { scope: "all" | "page" } | null = null;

interface RecentFile {
  path: string;
  kind: RecentFileKind;
  openedAt: number;
}

const RECENT_KEY = "pdfnote:recentFiles";
const MAX_RECENT = 20;

function loadRecentFiles(): RecentFile[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    const out: RecentFile[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (
        typeof rec.path !== "string" ||
        (rec.kind !== "pdf" && rec.kind !== "note" && rec.kind !== "epub")
      ) {
        continue;
      }
      if (out.some((r) => r.path === rec.path)) continue;
      out.push({ path: rec.path, kind: rec.kind, openedAt: Number(rec.openedAt) || 0 });
      if (out.length >= MAX_RECENT) break;
    }
    return out;
  } catch {
    return [];
  }
}

let recentFiles: RecentFile[] = loadRecentFiles();

function persistRecentFiles(): void {
  localStorage.setItem(RECENT_KEY, JSON.stringify(recentFiles));
}

function addRecentFile(path: string, kind: RecentFileKind): void {
  recentFiles = recentFiles.filter((r) => r.path !== path);
  recentFiles.unshift({ path, kind, openedAt: Date.now() });
  if (recentFiles.length > MAX_RECENT) recentFiles.length = MAX_RECENT;
  persistRecentFiles();
  renderRecentFiles();
}

function removeRecentFile(path: string): void {
  recentFiles = recentFiles.filter((r) => r.path !== path);
  persistRecentFiles();
  renderRecentFiles();
  hideContextMenu();
}

function renderRecentFiles(): void {
  const section = $("recent-section");
  const list = $("recent-list");
  list.innerHTML = "";
  if (recentFiles.length === 0) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  for (const item of recentFiles) {
    const row = document.createElement("div");
    row.className = "recent-item";
    row.dataset.path = item.path;
    row.title = item.path;
    const badge = document.createElement("span");
    badge.className = `recent-badge ${item.kind}`;
    badge.textContent = item.kind === "pdf" ? "PDF" : item.kind === "epub" ? "EPUB" : "MD";
    const info = document.createElement("div");
    info.className = "recent-info";
    const name = document.createElement("div");
    name.className = "recent-name";
    name.textContent = baseName(item.path);
    const pathEl = document.createElement("div");
    pathEl.className = "recent-path";
    pathEl.textContent = item.path;
    info.append(name, pathEl);
    row.append(badge, info);
    row.addEventListener("click", () => {
      if (item.kind === "pdf") void openPdfFromPath(item.path);
      else if (item.kind === "epub") void openEpubFromPath(item.path);
      else void openNoteFromPath(item.path);
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      showContextMenu(e.clientX, e.clientY, [
        { label: t("recent.remove"), action: () => removeRecentFile(item.path) },
      ]);
    });
    list.append(row);
  }
}

const workspace = $("workspace");
const noteWorkspace = $("note-workspace");
const epubWorkspace = $("epub-workspace");
const epubMain = $("epub-workspace-main");
const epubSidePanel = $("epub-side-panel");
const epubNotesEditor = $<HTMLTextAreaElement>("epub-notes-editor");
const epubNotesPreview = $<HTMLDivElement>("epub-notes-preview");
let renderedEpubTabId: string | null = null;
let epubSelection: EpubSelection | null = null;
const pdfScroll = $<HTMLDivElement>("pdf-scroll");
const sidePanel = $<HTMLElement>("side-panel");
const cropPopover = $<HTMLDivElement>("crop-popover");
const contextMenu = $<HTMLDivElement>("context-menu");
const annHoverTip = $<HTMLDivElement>("ann-hover-tip");
let hoverTipAnnotationId: string | null = null;
const toolColorInput = $<HTMLInputElement>("tool-color");
const textColorCandidates = $<HTMLSpanElement>("text-color-candidates");
const colorEditorPopover = $<HTMLDivElement>("color-editor-popover");
const candidateColorPicker = $<HTMLInputElement>("candidate-color-picker");
const colorEditorValue = $<HTMLSpanElement>("color-editor-value");
const colorEditorReset = $<HTMLButtonElement>("color-editor-reset");
const colorEditorClose = $<HTMLButtonElement>("color-editor-close");
let colorEditorTarget: { tool: TextAnnotationType; index: number } | null = null;
const annEditor = $<HTMLTextAreaElement>("notes-editor");
const annPreview = $<HTMLDivElement>("notes-preview");
const noteTabEditor = $<HTMLTextAreaElement>("note-tab-editor");
const noteTabPreview = $<HTMLDivElement>("note-tab-preview");

function activeTab(): DocTab | undefined {
  return tabs.find((t) => t.id === activeTabId);
}
function activePdfTab(): PdfTab | undefined {
  const tab = activeTab();
  return tab?.kind === "pdf" ? tab : undefined;
}
function activeNoteTab(): NoteTab | undefined {
  const tab = activeTab();
  return tab?.kind === "note" ? tab : undefined;
}
function activeEpubTab(): EpubTab | undefined {
  const tab = activeTab();
  return tab?.kind === "epub" ? tab : undefined;
}

/* ---------------- EPUB 阅读进度 ---------------- */

const EPUB_PROGRESS_KEY_PREFIX = "pdfnote:epubProgress:";
let epubRestoreTabId: string | null = null;
let epubRestoreRatio = 0;
let epubRestoreTimer = 0;
let epubProgressPersistTimer = 0;

function readStoredEpubProgress(path: string): number {
  try {
    const raw = localStorage.getItem(`${EPUB_PROGRESS_KEY_PREFIX}${path}`);
    if (raw === null) return 0;
    const value = Number(raw);
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  } catch {
    return 0;
  }
}

function persistEpubProgress(tab: EpubTab): void {
  try {
    localStorage.setItem(`${EPUB_PROGRESS_KEY_PREFIX}${tab.path}`, String(tab.progressRatio));
  } catch {
    // 忽略存储失败
  }
}

function scheduleEpubProgressPersist(tab: EpubTab): void {
  window.clearTimeout(epubProgressPersistTimer);
  epubProgressPersistTimer = window.setTimeout(() => persistEpubProgress(tab), 250);
}

function currentEpubScrollRatio(): number {
  const reader = $("epub-reader");
  const max = reader.scrollHeight - reader.clientHeight;
  return max > 0 ? Math.min(1, Math.max(0, reader.scrollTop / max)) : 0;
}

function applyEpubScrollRatio(ratio: number): void {
  const reader = $("epub-reader");
  const max = Math.max(0, reader.scrollHeight - reader.clientHeight);
  reader.scrollTop = Math.max(0, ratio) * max;
}

/** 保存当前显示的 EPUB 标签阅读进度（滚动比例） */
function captureEpubProgress(tab: EpubTab, persist = true): void {
  if (renderedEpubTabId !== tab.id) return;
  tab.progressRatio = currentEpubScrollRatio();
  if (persist) persistEpubProgress(tab);
}

/**
 * 按比例恢复 EPUB 滚动位置。
 * 图片异步加载会改变内容总高度，因此保留恢复状态直到用户主动操作，
 * 期间图片加载完成后继续按比例修正滚动位置。
 */
function beginEpubScrollRestore(tab: EpubTab): void {
  const ratio = Math.min(1, Math.max(0, tab.progressRatio));
  tab.progressRatio = ratio;
  epubRestoreTabId = tab.id;
  epubRestoreRatio = ratio;
  applyEpubScrollRatio(ratio);
  window.clearTimeout(epubRestoreTimer);
  epubRestoreTimer = window.setTimeout(() => {
    if (epubRestoreTabId === tab.id && activeTabId === tab.id) {
      applyEpubScrollRatio(epubRestoreRatio);
    }
  }, 120);
}

$("epub-reader").addEventListener(
  "scroll",
  () => {
    const tab = activeEpubTab();
    if (!tab || renderedEpubTabId !== tab.id) return;
    tab.progressRatio = currentEpubScrollRatio();
    scheduleEpubProgressPersist(tab);
  },
  { passive: true },
);
$("epub-reader").addEventListener(
  "load",
  () => {
    if (!epubRestoreTabId || activeTabId !== epubRestoreTabId) return;
    applyEpubScrollRatio(epubRestoreRatio);
  },
  true,
);
for (const ev of ["wheel", "touchstart", "pointerdown", "mousedown", "keydown"]) {
  $("epub-reader").addEventListener(
    ev,
    () => {
      epubRestoreTabId = null;
    },
    { passive: true },
  );
}
/* ---------------- PDF 阅读进度 ---------------- */

const PDF_PROGRESS_KEY_PREFIX = "pdfnote:pdfProgress:";
let pdfProgressPersistTimer = 0;

function clampProgressRatio(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}

function readStoredPdfProgress(path: string): PdfReadingProgress {
  try {
    const raw = localStorage.getItem(`${PDF_PROGRESS_KEY_PREFIX}${path}`);
    if (!raw) return { page: 1, offsetRatio: 0 };
    const parsed = JSON.parse(raw) as { page?: unknown; offsetRatio?: unknown } | null;
    const page = Number(parsed?.page);
    const offset = Number(parsed?.offsetRatio);
    if (!Number.isFinite(page) || page < 1) return { page: 1, offsetRatio: 0 };
    return {
      page: Math.floor(page),
      offsetRatio: Number.isFinite(offset) ? Math.max(-1, Math.min(2, offset)) : 0,
    };
  } catch {
    return { page: 1, offsetRatio: 0 };
  }
}

function persistPdfProgress(tab: PdfTab): void {
  try {
    localStorage.setItem(`${PDF_PROGRESS_KEY_PREFIX}${tab.path}`, JSON.stringify(tab.progress));
  } catch {
    // 忽略存储失败
  }
}

function schedulePdfProgressPersist(tab: PdfTab): void {
  window.clearTimeout(pdfProgressPersistTimer);
  pdfProgressPersistTimer = window.setTimeout(() => persistPdfProgress(tab), 250);
}

function capturePdfProgress(tab: PdfTab, persist = true): void {
  if (viewerLoadedPath !== tab.path || !viewer.hasDocument) return;
  tab.progress = viewer.getReadingProgress();
  if (persist) persistPdfProgress(tab);
}

/* ---------------- Markdown 笔记阅读进度 ---------------- */

const NOTE_PROGRESS_KEY_PREFIX = "pdfnote:noteProgress:";
let noteProgressPersistTimer = 0;

function noteProgressStorageKey(filePath: string | null, noteId: string): string {
  return filePath ? `file:${filePath}` : `app:${noteId}`;
}

function readStoredNoteProgress(
  filePath: string | null,
  noteId: string,
): { editor: number; preview: number } {
  try {
    const raw = localStorage.getItem(
      `${NOTE_PROGRESS_KEY_PREFIX}${noteProgressStorageKey(filePath, noteId)}`,
    );
    if (!raw) return { editor: 0, preview: 0 };
    const parsed = JSON.parse(raw) as { editor?: unknown; preview?: unknown } | null;
    return {
      editor: clampProgressRatio(parsed?.editor),
      preview: clampProgressRatio(parsed?.preview),
    };
  } catch {
    return { editor: 0, preview: 0 };
  }
}

function persistNoteProgress(tab: NoteTab): void {
  try {
    localStorage.setItem(
      `${NOTE_PROGRESS_KEY_PREFIX}${noteProgressStorageKey(tab.filePath, tab.noteId)}`,
      JSON.stringify({
        editor: clampProgressRatio(tab.scrollRatio),
        preview: clampProgressRatio(tab.previewScrollRatio),
      }),
    );
  } catch {
    // 忽略存储失败
  }
}

function scheduleNoteProgressPersist(tab: NoteTab): void {
  window.clearTimeout(noteProgressPersistTimer);
  noteProgressPersistTimer = window.setTimeout(() => persistNoteProgress(tab), 250);
}

function elementScrollRatio(el: HTMLElement): number {
  const max = el.scrollHeight - el.clientHeight;
  return max > 0 ? Math.min(1, Math.max(0, el.scrollTop / max)) : 0;
}

function applyElementScrollRatio(el: HTMLElement, ratio: number): void {
  const max = Math.max(0, el.scrollHeight - el.clientHeight);
  el.scrollTop = clampProgressRatio(ratio) * max;
}

function captureNoteProgress(tab: NoteTab, persist = true): void {
  if (activeNoteTab()?.id !== tab.id) return;
  if (noteTabEditor.clientHeight > 0) {
    tab.scrollRatio = elementScrollRatio(noteTabEditor);
  }
  if (noteTabPreview.clientHeight > 0) {
    tab.previewScrollRatio = elementScrollRatio(noteTabPreview);
  }
  if (persist) persistNoteProgress(tab);
}

function restoreNoteProgress(tab: NoteTab): void {
  applyElementScrollRatio(noteTabEditor, tab.scrollRatio);
  applyElementScrollRatio(noteTabPreview, tab.previewScrollRatio);
}

noteTabEditor.addEventListener(
  "scroll",
  () => {
    const tab = activeNoteTab();
    if (!tab) return;
    captureNoteProgress(tab, false);
    scheduleNoteProgressPersist(tab);
  },
  { passive: true },
);
noteTabPreview.addEventListener(
  "scroll",
  () => {
    const tab = activeNoteTab();
    if (!tab) return;
    captureNoteProgress(tab, false);
    scheduleNoteProgressPersist(tab);
  },
  { passive: true },
);

window.addEventListener("pagehide", () => {
  const tab = activeTab();
  if (!tab) return;
  if (tab.kind === "epub") captureEpubProgress(tab, true);
  else if (tab.kind === "pdf") capturePdfProgress(tab, true);
  else captureNoteProgress(tab, true);
});

/* ---------------- EPUB 链接跳转与脚注小窗 ---------------- */

let epubFootnotePopup: HTMLDivElement | null = null;
let epubFootnoteRef: HTMLElement | null = null;

function findEpubElementById(root: ParentNode, id: string): HTMLElement | null {
  if (!id) return null;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[id],[name]"))) {
    if (el.id === id || el.getAttribute("name") === id) return el;
  }
  return null;
}

function closeEpubFootnotePopup(): void {
  if (epubFootnotePopup) {
    epubFootnotePopup.remove();
    epubFootnotePopup = null;
  }
  if (epubFootnoteRef) {
    epubFootnoteRef.classList.remove("epub-footnote-open");
    epubFootnoteRef = null;
  }
}

function navigateEpubInternalLink(link: HTMLElement): void {
  const chapter = Number(link.dataset.epubChapter);
  if (!Number.isFinite(chapter)) return;
  const section = $("epub-content").querySelector<HTMLElement>(
    `.epub-chapter[data-index="${chapter}"]`,
  );
  if (!section) return;
  let target: HTMLElement = section;
  const anchor = link.dataset.epubAnchor;
  if (anchor) {
    const el = findEpubElementById(section, anchor);
    if (el) target = el;
  }
  target.scrollIntoView({ block: "start", behavior: "smooth" });
}

function handleEpubLinkClick(link: HTMLAnchorElement): void {
  if (link.dataset.epubFootnote === "1") {
    openEpubFootnotePopup(link);
    return;
  }
  if (link.dataset.epubLink === "internal") {
    closeEpubFootnotePopup();
    navigateEpubInternalLink(link);
    return;
  }
  const external = link.dataset.epubExternal;
  if (external) {
    closeEpubFootnotePopup();
    void openExternalUrl(external).catch((err) => {
      toast(t("toast.openLinkFailed", { err: String(err) }));
    });
  }
}

/**
 * 脚注目标有时只是空的 <a id="fn1"></a> 或内联锚点，真正的脚注文字在父元素或后续兄弟节点中。
 * 找到实际包含脚注文字的元素作为小窗内容来源。
 */
function footnoteContentSource(target: HTMLElement): HTMLElement {
  const chapter = target.closest(".epub-chapter");
  const isInline = /^(A|SPAN|SUP|SUB|EM|STRONG|B|I|U|SMALL|MARK|ABBR|CITE|CODE)$/i.test(
    target.tagName,
  );
  const hasText = (target.textContent ?? "").trim().length > 0;
  const parent = target.parentElement;
  const singleNoteParent = (p: HTMLElement | null): HTMLElement | null => {
    if (!p || p === chapter) return null;
    // 父元素包含多个回链时说明它是脚注列表容器，不能把整组脚注都显示出来
    if (p.querySelectorAll("[data-epub-backlink]").length > 1) return null;
    return p;
  };
  if (isInline) {
    const p = singleNoteParent(parent);
    if (p) return p;
  } else if (hasText) {
    return target;
  } else {
    const p = singleNoteParent(parent);
    if (p) return p;
  }
  // 从目标元素之后的兄弟节点收集脚注内容
  if (parent) {
    const wrap = document.createElement("div");
    let node: Node | null = target.nextSibling;
    while (node) {
      wrap.appendChild(node.cloneNode(true));
      node = node.nextSibling;
    }
    if ((wrap.textContent ?? "").trim()) return wrap;
  }
  return target;
}

function openEpubFootnotePopup(ref: HTMLElement): void {
  if (epubFootnoteRef === ref && epubFootnotePopup) {
    closeEpubFootnotePopup();
    return;
  }
  const chapter = Number(ref.dataset.epubChapter);
  const anchor = ref.dataset.epubAnchor;
  if (!Number.isFinite(chapter) || !anchor) {
    navigateEpubInternalLink(ref);
    return;
  }
  const section = $("epub-content").querySelector<HTMLElement>(
    `.epub-chapter[data-index="${chapter}"]`,
  );
  const target = section ? findEpubElementById(section, anchor) : null;
  if (!target) {
    closeEpubFootnotePopup();
    navigateEpubInternalLink(ref);
    return;
  }
  closeEpubFootnotePopup();

  const popup = document.createElement("div");
  popup.className = "epub-footnote-popup";
  popup.setAttribute("role", "dialog");
  popup.setAttribute("aria-label", t("epub.footnote"));

  const content = document.createElement("div");
  content.className = "epub-footnote-content";
  const source = footnoteContentSource(target);
  const clone = source.cloneNode(true) as HTMLElement;
  for (const el of Array.from(clone.querySelectorAll<HTMLElement>("[id]"))) {
    el.removeAttribute("id");
  }
  for (const a of Array.from(clone.querySelectorAll<HTMLAnchorElement>("a"))) {
    if (a.hasAttribute("data-epub-backlink")) {
      a.remove();
      continue;
    }
    const text = (a.textContent ?? "").trim();
    if (/^[↩↑↵←⏎🔙]+$/.test(text) || /^(返回|返回正文|back|return|go back)$/i.test(text)) {
      a.remove();
    }
  }
  const contentText = (clone.textContent ?? "").trim();
  if (contentText) {
    content.innerHTML = clone.innerHTML.trim();
  } else {
    content.textContent = (target.textContent ?? "").trim();
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "epub-footnote-close";
  closeBtn.textContent = "×";
  closeBtn.title = t("common.close");
  closeBtn.setAttribute("aria-label", t("common.close"));
  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    closeEpubFootnotePopup();
  });

  popup.append(content, closeBtn);
  document.body.append(popup);

  const refRect = ref.getBoundingClientRect();
  const popupRect = popup.getBoundingClientRect();
  const margin = 8;
  const left = Math.min(
    Math.max(margin, window.innerWidth - popupRect.width - margin),
    Math.max(margin, refRect.left),
  );
  let top = refRect.bottom + 6;
  if (top + popupRect.height > window.innerHeight - margin) {
    top = Math.max(margin, refRect.top - popupRect.height - 6);
  }
  popup.style.left = `${left}px`;
  popup.style.top = `${top}px`;

  epubFootnotePopup = popup;
  epubFootnoteRef = ref;
  ref.classList.add("epub-footnote-open");
}

document.addEventListener(
  "mousedown",
  (e) => {
    if (!epubFootnotePopup) return;
    const target = e.target as Node;
    if (epubFootnotePopup.contains(target)) return;
    if (target instanceof Element && target.closest("a[data-epub-footnote]")) return;
    closeEpubFootnotePopup();
  },
  true,
);
$("epub-reader").addEventListener("scroll", closeEpubFootnotePopup, { passive: true });

function getMargins(page: number): Margins {
  return doc.crop.pages[String(page)] ?? doc.crop.default;
}

let toastTimer = 0;
function toast(message: string): void {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.hidden = true;
  }, 2600);
}

/* ---------------- 静默自动保存 ---------------- */

let annSaveTimer = 0;
let notesSaveTimer = 0;
let noteTabSaveTimer = 0;
let annDirty = false;
let notesDirty = false;
let noteTabSaveTarget: NoteTab | null = null;

function scheduleAnnotationsSave(): void {
  annDirty = true;
  window.clearTimeout(annSaveTimer);
  annSaveTimer = window.setTimeout(() => void flushAnnotationsSave(), 250);
}

async function flushAnnotationsSave(): Promise<void> {
  window.clearTimeout(annSaveTimer);
  const path = currentPath;
  if (!path || !annDirty) return;
  annDirty = false;
  try {
    await saveAnnotations(path, JSON.stringify(doc, null, 2));
  } catch (err) {
    annDirty = true;
    toast(t("toast.saveAnnotationsFailed", { err: String(err) }));
  }
}

function scheduleNotesSave(): void {
  notesDirty = true;
  window.clearTimeout(notesSaveTimer);
  notesSaveTimer = window.setTimeout(() => void flushNotesSave(), 400);
}

async function flushNotesSave(): Promise<void> {
  window.clearTimeout(notesSaveTimer);
  const path = currentPath;
  if (!path || !notesDirty) return;
  notesDirty = false;
  try {
    await saveNotes(path, notesText);
  } catch (err) {
    notesDirty = true;
    toast(t("toast.saveNotesFailed", { err: String(err) }));
  }
}

function scheduleNoteTabSave(tab: NoteTab): void {
  noteTabSaveTarget = tab;
  window.clearTimeout(noteTabSaveTimer);
  noteTabSaveTimer = window.setTimeout(() => void flushNoteTabSave(), 400);
}

async function flushNoteTabSave(): Promise<void> {
  window.clearTimeout(noteTabSaveTimer);
  const tab = noteTabSaveTarget;
  noteTabSaveTarget = null;
  if (!tab) return;
  try {
    if (tab.filePath) {
      await writeTextFile(tab.filePath, tab.content);
    } else if (tab.content.trim() === "") {
      await deleteAppNote(tab.noteId);
    } else {
      await saveAppNote(tab.noteId, tab.content);
    }
  } catch (err) {
    toast(t("toast.saveNotesFailed", { err: String(err) }));
  }
}

async function flushActiveSaves(): Promise<void> {
  const tab = activeTab();
  if (tab?.kind === "pdf" || tab?.kind === "epub") {
    await flushAnnotationsSave();
    await flushNotesSave();
    tab.notesText = notesText;
  } else if (tab?.kind === "note") {
    await flushNoteTabSave();
  }
}

/* ---------------- 标注模型操作 ---------------- */

function newAnnotationId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `ann-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function touchAnnotation(id: string, patch: Partial<Annotation>): void {
  const ann = doc.annotations.find((a) => a.id === id);
  if (!ann) return;
  Object.assign(ann, patch, { updatedAt: Date.now() });
  scheduleAnnotationsSave();
}

function deleteAnnotation(id: string): void {
  const index = doc.annotations.findIndex((a) => a.id === id);
  if (index < 0) return;
  doc.annotations.splice(index, 1);
  if (selectedId === id) selectedId = null;
  scheduleAnnotationsSave();
  annotator.refreshAll();
  renderAnnotationList();
}

/** 右键菜单“转到批注”：切换右侧批注页并滚动到对应批注 */
function revealPdfAnnotation(id: string): void {
  if (!doc.annotations.some((a) => a.id === id)) return;
  workspace.classList.remove("panel-hidden");
  setActiveTab("annotations");
  selectAnnotation(id);
  const item = $("ann-list").querySelector<HTMLElement>(
    `.ann-item[data-id="${CSS.escape(id)}"]`,
  );
  item?.scrollIntoView({ block: "center", behavior: "smooth" });
}

function revealEpubAnnotation(id: string): void {
  if (!doc.annotations.some((a) => a.id === id)) return;
  epubMain.classList.remove("panel-hidden");
  setEpubPanelTab("annotations");
  selectEpubAnnotation(id);
  const item = $("epub-ann-list").querySelector<HTMLElement>(
    `.ann-item[data-id="${CSS.escape(id)}"]`,
  );
  item?.scrollIntoView({ block: "center", behavior: "smooth" });
}

const CONFIRM_DELETE_KEY = "pdfnote:confirmDeleteAnnotation";

function isConfirmDeleteEnabled(): boolean {
  try {
    return localStorage.getItem(CONFIRM_DELETE_KEY) !== "0";
  } catch {
    return true;
  }
}

async function confirmAndDeleteAnnotation(id: string, kind: "pdf" | "epub"): Promise<void> {
  if (!doc.annotations.some((a) => a.id === id)) return;
  if (isConfirmDeleteEnabled()) {
    const ok = await openConfirmDialog(
      t("confirm.deleteTitle"),
      t("confirm.deleteAnnotation"),
      t("confirm.delete"),
    );
    if (!ok) return;
  }
  if (kind === "pdf") deleteAnnotation(id);
  else deleteEpubAnnotation(id);
}

function selectAnnotation(id: string | null, revealInPage = false): void {
  selectedId = id;
  if (id) {
    textSelector.clear();
    hideContextMenu();
  }
  annotator.refreshSelection();
  highlightSelectedListItem();
  const ann = id ? doc.annotations.find((a) => a.id === id) : undefined;
  if (ann) {
    if (revealInPage && activeTab()?.kind === "pdf" && viewer.hasDocument) {
      viewer.scrollToAnnotation(ann.page, ann);
    } else if (ann.page !== viewer.getCurrentPage()) {
      viewer.scrollToPage(ann.page);
    }
  }
}

/* ---------------- 视图组件 ---------------- */

let annotator: Annotator;
let textSelector: TextSelector;

const viewer = new PdfViewer({
  container: $("pdf-pages"),
  scrollEl: pdfScroll,
  getMargins,
  onBeforeRebuild: () => {
    annotator.clear();
    textSelector.resetLayers();
    hideContextMenu();
  },
  onPageRendered: (info) => {
    annotator.attachPage(info.page, info.host, info.cropW, info.cropH);
    textSelector.registerPage(info.page, info.cropEl, info.selectEl);
  },
  onTextReady: (page, chars) => textSelector.setPageChars(page, chars),
  onZoomChange: (zoom, fitWidth) => {
    $("zoom-label").textContent = `${Math.round(zoom * 100)}%`;
    $("btn-fit").classList.toggle("active", fitWidth);
  },
  onPageChange: (page) => {
    $<HTMLInputElement>("status-page-input").value = String(page);
    $("crop-page-num").textContent = String(page);
  },
});

textSelector = new TextSelector({
  getMargins,
  getZoom: (page) => viewer.getZoom(page),
  onSelectionComplete: (selection) => {
    if (!selection) return;
    if (isTextAnnotationTool(currentTool)) {
      createTextAnnotation(false, currentTool);
    }
  },
});

annotator = new Annotator({
  getAnnotations: () => doc.annotations,
  addAnnotation: (ann) => {
    doc.annotations.push(ann);
    scheduleAnnotationsSave();
    annotator.refreshAll();
    renderAnnotationList();
  },
  updateAnnotation: (id, patch) => {
    touchAnnotation(id, patch);
    annotator.refreshAll();
    renderAnnotationList();
  },
  selectAnnotation: (id) => selectAnnotation(id),
  getSelectedId: () => selectedId,
  getColor: () => getToolColor(currentTool),
  getMargins,
  getZoom: (page) => viewer.getZoom(page),
  onCropRect: (page, rect) => handleCropRectDrawn(page, rect),
  onBackgroundPointerDown: (page, x, y) => {
    hideContextMenu();
    textSelector.begin(page, x, y);
  },
  getScrollContainer: () => pdfScroll,
});

/** 批注文字框自适应：始终完整展开 */
function autoGrow(textarea: HTMLTextAreaElement): void {
  textarea.classList.remove("collapsed");
  // 隐藏状态下无法测量内容高度，跳过写入；显示后由 ResizeObserver / 刷新逻辑重新展开
  if (textarea.getClientRects().length === 0) return;
  textarea.style.height = "auto";
  textarea.style.height = `${Math.max(textarea.scrollHeight, 30)}px`;
}

const annTextResizeObserver = new ResizeObserver((entries) => {
  for (const entry of entries) {
    const ta = entry.target as HTMLTextAreaElement;
    if (entry.contentRect.width <= 0) continue;
    autoGrow(ta);
  }
});

function refreshAnnotationTextareas(): void {
  for (const ta of document.querySelectorAll<HTMLTextAreaElement>(".ann-text")) autoGrow(ta);
}

function observeAnnotationTextarea(ta: HTMLTextAreaElement): void {
  annTextResizeObserver.observe(ta);
}

function unobserveAnnotationTextareas(list: HTMLElement): void {
  for (const ta of list.querySelectorAll<HTMLTextAreaElement>(".ann-text")) {
    annTextResizeObserver.unobserve(ta);
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 回退到 execCommand
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  ta.style.top = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

async function copyAnnotationText(ann: Annotation): Promise<void> {
  const text = ann.text.trim() ? ann.text : (ann.quote ?? "");
  if (!text.trim()) {
    toast(t("ann.copyEmpty"));
    return;
  }
  const ok = await copyTextToClipboard(text);
  toast(ok ? t("notes.copyDone") : t("notes.copyFailed"));
}

function renderAnnotationList(): void {
  const list = $("ann-list");
  const anns = [...doc.annotations].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);
  $("ann-empty").hidden = anns.length > 0;
  unobserveAnnotationTextareas(list);
  list.innerHTML = "";
  for (const ann of anns) {
    const item = document.createElement("div");
    item.className = "ann-item" + (ann.id === selectedId ? " selected" : "");
    item.dataset.id = ann.id;

    const head = document.createElement("div");
    head.className = "ann-item-head";
    const swatch = document.createElement("span");
    swatch.className = "ann-swatch";
    swatch.style.background = ann.color;
    const meta = document.createElement("span");
    meta.className = "ann-meta";
    meta.textContent = t("ann.metaPage", { page: ann.page, type: typeLabel(ann.type) });
    // 右键批注框标题栏弹出删除命令
    head.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      showContextMenu(e.clientX, e.clientY, [
        { label: t("menu.copyAnnotation"), action: () => void copyAnnotationText(ann) },
        { label: t("menu.deleteAnnotation"), action: () => void confirmAndDeleteAnnotation(ann.id, "pdf") },
      ]);
    });
    head.append(swatch, meta);

    const textarea = document.createElement("textarea");
    textarea.className = "ann-text";
    textarea.dataset.annId = ann.id;
    textarea.rows = 1;
    textarea.placeholder = ann.quote ? t("ann.placeholderNote") : t("ann.placeholderOptional");
    textarea.value = ann.text;
    textarea.addEventListener("input", () => {
      touchAnnotation(ann.id, { text: textarea.value });
      autoGrow(textarea);
    });
    textarea.addEventListener("click", (e) => e.stopPropagation());
    textarea.addEventListener("mousedown", (e) => e.stopPropagation());
    textarea.addEventListener("focus", () => {
      if (selectedId !== ann.id) selectAnnotation(ann.id);
    });
    observeAnnotationTextarea(textarea);

    item.addEventListener("click", () => selectAnnotation(ann.id, true));
    item.append(head);
    if (ann.quote) {
      const quote = document.createElement("div");
      quote.className = "ann-quote";
      quote.textContent = ann.quote;
      quote.title = ann.quote;
      item.append(quote);
    }
    item.append(textarea);
    list.append(item);
  }
  for (const ta of list.querySelectorAll<HTMLTextAreaElement>(".ann-text")) autoGrow(ta);
  highlightSelectedListItem();
}

function highlightSelectedListItem(): void {
  for (const el of $("ann-list").querySelectorAll<HTMLElement>(".ann-item")) {
    el.classList.toggle("selected", el.dataset.id === selectedId);
  }
}

function focusAnnotationText(id: string): void {
  const item = $("ann-list").querySelector<HTMLElement>(`.ann-item[data-id="${CSS.escape(id)}"]`);
  const textarea = item?.querySelector<HTMLTextAreaElement>(".ann-text");
  if (!item || !textarea) return;
  item.scrollIntoView({ block: "nearest" });
  textarea.focus();
  autoGrow(textarea);
}

/* ---------------- 字体大小 ---------------- */

function applyFontSize(size: number): void {
  const value = FONT_SIZES.includes(size) ? size : 13;
  document.documentElement.style.setProperty("--note-font-size", `${value}px`);
  for (const sel of document.querySelectorAll<HTMLSelectElement>(".note-font-size-select")) {
    sel.value = String(value);
  }
  localStorage.setItem(FONT_SIZE_KEY, String(value));
  updateMarkdownWordSpacing();
  refreshAllMarkdownEditorOverlays(true);
}

for (const sel of document.querySelectorAll<HTMLSelectElement>(".note-font-size-select")) {
  sel.addEventListener("change", () => applyFontSize(Number(sel.value)));
}

const NOTE_EDITOR_FONT_KEY = "pdfnote:markdownEditorFont";

/** Markdown 编辑器字体设置（PDF / EPUB 笔记面板与独立 Markdown 笔记共用） */
function applyNoteEditorFont(value: string): void {
  const font = NOTE_EDITOR_FONTS.find((f) => f.value === value) ?? NOTE_EDITOR_FONTS[0];
  document.documentElement.style.setProperty("--note-editor-font", font.css);
  for (const sel of document.querySelectorAll<HTMLSelectElement>(".note-font-family-select")) {
    sel.value = font.value;
  }
  localStorage.setItem(NOTE_EDITOR_FONT_KEY, font.value);
  updateMarkdownWordSpacing();
  refreshAllMarkdownEditorOverlays(true);
}

for (const sel of document.querySelectorAll<HTMLSelectElement>(".note-font-family-select")) {
  sel.addEventListener("change", () => applyNoteEditorFont(sel.value));
}

const ANN_FONT_SIZE_KEY = "pdfnote:annFontSize";

/** 批注页文字字号设置（PDF / EPUB 批注面板共用） */
function applyAnnFontSize(size: number): void {
  const value = FONT_SIZES.includes(size) ? size : 13;
  document.documentElement.style.setProperty("--ann-font-size", `${value}px`);
  for (const sel of document.querySelectorAll<HTMLSelectElement>(".ann-font-size-select")) {
    sel.value = String(value);
  }
  localStorage.setItem(ANN_FONT_SIZE_KEY, String(value));
  for (const ta of document.querySelectorAll<HTMLTextAreaElement>(".ann-text")) autoGrow(ta);
}

for (const sel of document.querySelectorAll<HTMLSelectElement>(".ann-font-size-select")) {
  sel.addEventListener("change", () => applyAnnFontSize(Number(sel.value)));
}

const ANN_FONT_FAMILY_KEY = "pdfnote:annFontFamily";

/** 批注文字字体设置（PDF / EPUB 批注面板共用，可选 monospace） */
function applyAnnFontFamily(value: string): void {
  const font = ANN_FONT_FAMILIES.find((f) => f.value === value) ?? ANN_FONT_FAMILIES[0];
  document.documentElement.style.setProperty("--ann-font-family", font.css);
  for (const sel of document.querySelectorAll<HTMLSelectElement>(".ann-font-family-select")) {
    sel.value = font.value;
  }
  localStorage.setItem(ANN_FONT_FAMILY_KEY, font.value);
  for (const ta of document.querySelectorAll<HTMLTextAreaElement>(".ann-text")) autoGrow(ta);
}

for (const sel of document.querySelectorAll<HTMLSelectElement>(".ann-font-family-select")) {
  sel.addEventListener("change", () => applyAnnFontFamily(sel.value));
}

/* ---------------- 工具栏与模式 ---------------- */

function syncCursorClasses(): void {
  const isSelectLike = currentTool === "select" || isTextAnnotationTool(currentTool);
  const browseActive = interactionMode === "browse" && currentTool === "select";
  const textSelectActive = interactionMode === "text" && isSelectLike;
  pdfScroll.classList.toggle("browse-mode", browseActive);
  pdfScroll.classList.toggle("select-text-mode", textSelectActive);
  const epubReader = $("epub-reader");
  epubReader.classList.toggle("browse-mode", browseActive);
  epubReader.classList.toggle("select-text-mode", textSelectActive);
}

/** 高亮 / 下划线工具显示 3 个候选颜色按钮，其余工具显示单一颜色选择器 */
function syncColorControls(): void {
  const textTool = isTextAnnotationTool(currentTool) ? currentTool : null;
  textColorCandidates.hidden = !textTool;
  toolColorInput.hidden = !!textTool;
  if (textTool) {
    const colors = textColors[textTool];
    const activeIndex = textColorIndex[textTool];
    for (const btn of textColorCandidates.querySelectorAll<HTMLButtonElement>(".color-candidate-btn")) {
      const index = Number(btn.dataset.colorIndex);
      const color = colors[index] ?? TEXT_COLOR_DEFAULTS[textTool][0];
      btn.style.backgroundColor = color;
      btn.classList.toggle("active", index === activeIndex);
      btn.setAttribute("aria-pressed", index === activeIndex ? "true" : "false");
      const title = t("tool.colorCandidateTitle", { index: index + 1 });
      btn.title = title;
      btn.setAttribute("aria-label", title);
    }
  } else {
    toolColorInput.value = getToolColor(currentTool);
  }
}

function closeColorEditor(): void {
  if (!colorEditorPopover.hidden) colorEditorPopover.hidden = true;
  colorEditorTarget = null;
}

function updateColorEditorUI(tool: TextAnnotationType, index: number): void {
  const color = textColors[tool][index] ?? TEXT_COLOR_DEFAULTS[tool][index];
  candidateColorPicker.value = color;
  colorEditorValue.textContent = color.toUpperCase();
}

function openCandidateColorPicker(tool: TextAnnotationType, index: number): void {
  colorEditorTarget = { tool, index };
  updateColorEditorUI(tool, index);
  colorEditorPopover.hidden = false;
  const btn = textColorCandidates.querySelector<HTMLButtonElement>(
    `.color-candidate-btn[data-color-index="${index}"]`,
  );
  const btnRect = btn?.getBoundingClientRect();
  const popRect = colorEditorPopover.getBoundingClientRect();
  let left = btnRect ? btnRect.left : 120;
  let top = btnRect ? btnRect.bottom + 8 : 120;
  left = Math.min(Math.max(8, left), window.innerWidth - popRect.width - 8);
  top = Math.min(Math.max(8, top), window.innerHeight - popRect.height - 8);
  colorEditorPopover.style.left = `${left}px`;
  colorEditorPopover.style.top = `${top}px`;
  candidateColorPicker.focus();
}

/** 根据当前标签与模式刷新 PDF 专用工具栏控件的可用状态 */
function refreshToolbarDisabled(): void {
  const pdfActive = !!activePdfTab();
  const epubActive = !!activeEpubTab();
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".tool-btn")) {
    const tool = btn.dataset.tool as Tool;
    if (tool === "select" || isTextAnnotationTool(tool)) {
      // 选择 / 高亮 / 下划线在 PDF 与 EPUB 中均可用
      btn.disabled = !(pdfActive || epubActive);
    } else {
      btn.disabled = !pdfActive;
    }
  }
  for (const el of document.querySelectorAll<HTMLButtonElement>(".mode-btn")) {
    el.disabled = !(pdfActive || epubActive);
  }
  const pdfOnlySelector = "#btn-zoom-in, #btn-zoom-out, #btn-fit, #btn-crop";
  for (const el of document.querySelectorAll<HTMLButtonElement>(pdfOnlySelector)) {
    el.disabled = !pdfActive;
  }
  $<HTMLButtonElement>("btn-toggle-panel").disabled = !(pdfActive || epubActive);
  toolColorInput.disabled = !pdfActive || currentTool === "select" || currentTool === "crop";
}

function setTool(tool: Tool): void {
  if (isTextAnnotationTool(tool) && interactionMode === "browse") return;
  closeColorEditor();
  currentTool = tool;
  if (tool !== "crop" && pendingCrop) pendingCrop = null;
  annotator.setTool(tool);
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".tool-btn")) {
    btn.classList.toggle("active", btn.dataset.tool === tool);
  }
  syncColorControls();
  if (tool !== "select") {
    textSelector.clear();
    hideContextMenu();
  }
  syncCursorClasses();
  refreshToolbarDisabled();
}

function setInteractionMode(mode: InteractionMode): void {
  interactionMode = mode;
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".mode-btn")) {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  }
  annotator.setBrowseMode(mode === "browse");
  if (mode === "browse") {
    // 浏览模式下不可使用文本批注工具
    if (isTextAnnotationTool(currentTool)) setTool("select");
    textSelector.clear();
    if (activeEpubTab()) {
      window.getSelection()?.removeAllRanges();
      epubSelection = null;
    }
    hideContextMenu();
  }
  pdfScroll.classList.remove("panning");
  syncCursorClasses();
  refreshToolbarDisabled();
}

for (const btn of document.querySelectorAll<HTMLButtonElement>(".tool-btn")) {
  btn.addEventListener("click", () => {
    const tool = btn.dataset.tool as Tool;
    if (isTextAnnotationTool(tool)) {
      if (!activePdfTab() && !activeEpubTab()) return;
      if (interactionMode !== "text") setInteractionMode("text");
      if (activeEpubTab()) {
        if (getEpubSelection()) createEpubAnnotation(false, tool);
        setTool(tool);
        return;
      }
      if (textSelector.getSelection()) createTextAnnotation(false, tool);
      setTool(tool);
      return;
    }
    setTool(tool);
  });
}
for (const btn of document.querySelectorAll<HTMLButtonElement>(".mode-btn")) {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.mode as InteractionMode;
    if (mode === "browse") setTool("select");
    setInteractionMode(mode);
  });
}
toolColorInput.addEventListener("input", () => {
  if (currentTool === "rect" || currentTool === "ink") TOOL_COLORS[currentTool] = toolColorInput.value;
});
for (const btn of textColorCandidates.querySelectorAll<HTMLButtonElement>(".color-candidate-btn")) {
  btn.addEventListener("click", () => {
    if (!isTextAnnotationTool(currentTool)) return;
    const tool = currentTool;
    const index = Number(btn.dataset.colorIndex);
    if (!Number.isInteger(index) || index < 0 || index > 2) return;
    if (textColorIndex[tool] !== index) {
      closeColorEditor();
      textColorIndex[tool] = index;
      persistTextColors(tool);
      syncColorControls();
    } else if (
      !colorEditorPopover.hidden &&
      colorEditorTarget?.tool === tool &&
      colorEditorTarget.index === index
    ) {
      closeColorEditor();
    } else {
      openCandidateColorPicker(tool, index);
    }
  });
  btn.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (!isTextAnnotationTool(currentTool)) return;
    const index = Number(btn.dataset.colorIndex);
    if (Number.isInteger(index) && index >= 0 && index <= 2) {
      openCandidateColorPicker(currentTool, index);
    }
  });
}
candidateColorPicker.addEventListener("input", () => {
  if (!colorEditorTarget) return;
  const { tool, index } = colorEditorTarget;
  textColors[tool][index] = candidateColorPicker.value;
  colorEditorValue.textContent = candidateColorPicker.value.toUpperCase();
  persistTextColors(tool);
  syncColorControls();
});
colorEditorReset.addEventListener("click", () => {
  if (!colorEditorTarget) return;
  const { tool, index } = colorEditorTarget;
  textColors[tool][index] = TEXT_COLOR_DEFAULTS[tool][index];
  persistTextColors(tool);
  syncColorControls();
  updateColorEditorUI(tool, index);
});
colorEditorClose.addEventListener("click", closeColorEditor);
document.addEventListener("mousedown", (e) => {
  if (colorEditorPopover.hidden) return;
  const target = e.target as Node;
  if (colorEditorPopover.contains(target)) return;
  if ((e.target as HTMLElement).closest(".color-candidate-btn")) return;
  closeColorEditor();
});
window.addEventListener("resize", closeColorEditor);

/* ---------------- 文档选项卡 ---------------- */

const OPEN_TABS_KEY = "pdfnote:openTabs";

interface PersistedTabEntry {
  kind: TabKind;
  path?: string;
  filePath?: string;
  noteId?: string;
  active?: boolean;
}

function persistOpenTabs(): void {
  if (!sessionRestoreDone) return;
  const entries: PersistedTabEntry[] = tabs.map((tab) => {
    const active = tab.id === activeTabId;
    if (tab.kind === "pdf") return { kind: "pdf", path: tab.path, active };
    if (tab.kind === "epub") return { kind: "epub", path: tab.path, active };
    return {
      kind: "note",
      filePath: tab.filePath ?? undefined,
      noteId: tab.noteId,
      active,
    };
  });
  try {
    localStorage.setItem(
      OPEN_TABS_KEY,
      JSON.stringify({ version: 1, tabs: entries }),
    );
  } catch (err) {
    console.warn("保存打开的标签页失败", err);
  }
}

function loadPersistedTabs(): PersistedTabEntry[] | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(OPEN_TABS_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : (parsed as { tabs?: unknown } | null)?.tabs;
    if (!Array.isArray(list)) return [];
    const out: PersistedTabEntry[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const active = rec.active === true;
      if (rec.kind === "pdf" || rec.kind === "epub") {
        if (typeof rec.path === "string" && rec.path) {
          out.push({ kind: rec.kind, path: rec.path, active });
        }
      } else if (rec.kind === "note") {
        const filePath =
          typeof rec.filePath === "string" && rec.filePath ? rec.filePath : undefined;
        const noteId = typeof rec.noteId === "string" && rec.noteId ? rec.noteId : undefined;
        if (filePath || noteId) out.push({ kind: "note", filePath, noteId, active });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function nextTabId(): string {
  tabSeq++;
  return `tab-${Date.now().toString(36)}-${tabSeq}`;
}

function noteTitleFromContent(content: string, filePath: string | null): string {
  if (filePath) return baseName(filePath);
  const line = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return t("noteTab.untitled");
  const cleaned = line.replace(/^#+\s*/, "").trim() || line;
  return cleaned.length > 20 ? `${cleaned.slice(0, 20)}…` : cleaned;
}

function makeNoteTab(content: string, filePath: string | null, noteId?: string): NoteTab {
  const id = nextTabId();
  const resolvedNoteId = noteId ?? `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const storedProgress = readStoredNoteProgress(filePath, resolvedNoteId);
  return {
    id,
    kind: "note",
    title: noteTitleFromContent(content, filePath),
    filePath,
    noteId: resolvedNoteId,
    content,
    scrollRatio: storedProgress.editor,
    previewScrollRatio: storedProgress.preview,
  };
}

function moveTab(id: string, delta: number): void {
  const from = tabs.findIndex((t) => t.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= tabs.length) return;
  const [tab] = tabs.splice(from, 1);
  tabs.splice(to, 0, tab);
  renderTabs();
}

function renderTabs(): void {
  const list = $("tab-list");
  list.innerHTML = "";
  for (const tab of tabs) {
    const el = document.createElement("div");
    el.className = "doc-tab" + (tab.id === activeTabId ? " active" : "");
    el.dataset.id = tab.id;
    el.title =
      tab.kind === "note" ? tab.filePath ?? t("noteTab.autoSavedHint") : tab.path;
    const badge = document.createElement("span");
    const badgeKind = tab.kind === "pdf" ? "pdf" : tab.kind === "note" ? "md" : "epub";
    badge.className = "doc-tab-badge " + badgeKind;
    badge.textContent = tab.kind === "pdf" ? "PDF" : tab.kind === "note" ? "MD" : "EPUB";
    const title = document.createElement("span");
    title.className = "doc-tab-title";
    title.textContent = tab.title;
    el.addEventListener("click", () => void activateTab(tab.id));
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const idx = tabs.findIndex((t) => t.id === tab.id);
      const menu: MenuEntry[] = [];
      if (idx > 0) {
        menu.push({ label: t("menu.moveTabLeft"), action: () => moveTab(tab.id, -1) });
      }
      if (idx >= 0 && idx < tabs.length - 1) {
        menu.push({ label: t("menu.moveTabRight"), action: () => moveTab(tab.id, 1) });
      }
      if (menu.length > 0) menu.push({ separator: true });
      menu.push({ label: t("menu.closeTab"), action: () => void closeTab(tab.id) });
      showContextMenu(e.clientX, e.clientY, menu);
    });
    el.append(badge, title);
    list.append(el);
  }
  persistOpenTabs();
}

function refreshTabTitle(tab: DocTab): void {
  const el = $("tab-list").querySelector<HTMLElement>(
    `.doc-tab[data-id="${CSS.escape(tab.id)}"] .doc-tab-title`,
  );
  if (el) el.textContent = tab.title;
}

function updateMarkdownToolbarToggleVisibility(): void {
  const tab = activeTab();
  const available =
    !!tab &&
    (tab.kind === "note" ||
      (tab.kind === "pdf" && !$("tab-notes").hidden) ||
      (tab.kind === "epub" && !$("epub-tab-notes").hidden));
  $("btn-toggle-md-toolbar").hidden = !available;
  applyMarkdownToolbarVisibility();
}

/** 批注面板可见时，状态栏显示批注工具栏显隐按钮 */
function updateAnnToolbarToggleVisibility(): void {
  const tab = activeTab();
  const available =
    !!tab &&
    ((tab.kind === "pdf" && !$("tab-annotations").hidden) ||
      (tab.kind === "epub" && !$("epub-tab-annotations").hidden));
  $("btn-toggle-ann-toolbar").hidden = !available;
}

function activeMarkdownEditor(): HTMLTextAreaElement | null {
  const tab = activeTab();
  if (!tab) return null;
  if (tab.kind === "note") return noteTabEditor;
  if (
    tab.kind === "pdf" &&
    !$("tab-notes").hidden &&
    !workspace.classList.contains("panel-hidden")
  ) {
    return annEditor;
  }
  if (
    tab.kind === "epub" &&
    !$("epub-tab-notes").hidden &&
    !epubMain.classList.contains("panel-hidden")
  ) {
    return epubNotesEditor;
  }
  return null;
}

function updateMarkdownStatusLine(ta?: HTMLTextAreaElement | null): void {
  const info = $("status-md-info");
  const editor = ta ?? activeMarkdownEditor();
  if (!editor || editor.getClientRects().length === 0) {
    info.hidden = true;
    return;
  }
  info.hidden = false;
  const line = caretLineIndex(editor) + 1;
  $("status-md-line").textContent = t("status.mdLine", { line });
  $("status-md-encoding").textContent = "UTF-8";
}

function updateStatusBar(): void {
  const tab = activeTab();
  const isPdf = tab?.kind === "pdf";
  const isEpub = tab?.kind === "epub";
  $("status-page-nav").hidden = !isPdf;
  $("btn-toc").hidden = !(isPdf || isEpub);
  $("btn-toggle-epub-toolbar").hidden = !isEpub;
  const mdEditor = activeMarkdownEditor();
  if (mdEditor) updateMarkdownStatusLine(mdEditor);
  else $("status-md-info").hidden = true;
  updateMarkdownToolbarToggleVisibility();
  updateAnnToolbarToggleVisibility();
  if (isPdf) {
    const page = viewer.getCurrentPage();
    const input = $<HTMLInputElement>("status-page-input");
    input.value = String(page);
    input.max = String(viewer.pageCount);
    $("status-page-total").textContent = String(viewer.pageCount);
  }
}

function showEmptyWorkspace(): void {
  activeTabId = null;
  doc = createEmptyDoc("");
  notesText = "";
  currentPath = null;
  selectedId = null;
  annDirty = false;
  notesDirty = false;
  workspace.hidden = false;
  noteWorkspace.hidden = true;
  epubWorkspace.hidden = true;
  closeTocPopover();
  $("empty-state").hidden = false;
  $("doc-title").textContent = t("toolbar.docTitleEmpty");
  $("doc-title").title = t("toolbar.docTitleEmptyTip");
  cropPopover.hidden = true;
  annEditor.value = "";
  renderNotesPreview();
  renderAnnotationList();
  renderPdfBookmarks();
  renderEpubBookmarks();
  refreshToolbarDisabled();
  renderTabs();
  renderRecentFiles();
  updateStatusBar();
}

async function showPdfTab(tab: PdfTab): Promise<void> {
  doc = tab.doc;
  notesText = tab.notesText;
  currentPath = tab.path;
  annDirty = false;
  notesDirty = false;
  const wasWorkspaceHidden = workspace.hidden;
  workspace.hidden = false;
  noteWorkspace.hidden = true;
  epubWorkspace.hidden = true;
  $("doc-title").textContent = tab.title;
  $("doc-title").title = tab.path;
  cropPopover.hidden = true;
  $("empty-state").hidden = true;
  refreshToolbarDisabled();
  setActiveTab("annotations");
  setTool("select");
  setInteractionMode("text");
  pdfProgressRestoring = true;
  const reuseViewer = viewerLoadedPath === tab.path;
  try {
    if (!reuseViewer) {
      textSelector.resetDocument();
      await viewer.load(tab.path);
      viewerLoadedPath = tab.path;
    } else {
      annotator.refreshAll();
    }
    viewer.restoreReadingProgress(tab.progress);
    // WebKitGTK 在工作区隐藏后可能丢失 canvas 内容，从 Markdown/EPUB 切回 PDF 时重绘页面
    if (wasWorkspaceHidden && reuseViewer) viewer.refreshRenderedPages();
  } finally {
    pdfProgressRestoring = false;
  }
  $("crop-page-num").textContent = String(viewer.getCurrentPage() || 1);
  loadNotesIntoUI();
  renderAnnotationList();
  renderPdfBookmarks();
  updateStatusBar();
}

/** 将 Markdown 渲染到指定预览容器；开启空白渲染时标记空格、制表符与换行符 */
function decorateMarkdownWhitespace(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const text = node as Text;
    if (!text.data || text.data.trim() === "") continue;
    const parent = text.parentElement;
    if (!parent || parent.closest("pre, code")) continue;
    textNodes.push(text);
  }
  for (const textNode of textNodes) {
    const data = textNode.data;
    if (!/[ \t\n]/.test(data)) continue;
    const frag = document.createDocumentFragment();
    let buffer = "";
    const flush = (): void => {
      if (buffer) {
        frag.append(document.createTextNode(buffer));
        buffer = "";
      }
    };
    for (const ch of data) {
      if (ch === "\r") continue;
      if (ch === " " || ch === "\t" || ch === "\n") {
        flush();
        const mark = document.createElement("span");
        mark.className =
          "ws-mark " + (ch === " " ? "ws-space" : ch === "\t" ? "ws-tab" : "ws-newline");
        mark.dataset.ws = ch === " " ? "·" : ch === "\t" ? "→" : "↵";
        mark.setAttribute("aria-hidden", "true");
        frag.appendChild(mark);
        if (ch === "\n") frag.appendChild(document.createElement("br"));
      } else {
        buffer += ch;
      }
    }
    flush();
    textNode.parentNode?.replaceChild(frag, textNode);
  }
}

function renderMarkdownInto(el: HTMLElement, markdown: string): void {
  const html = marked.parse(markdown, { async: false }) as string;
  el.innerHTML = DOMPurify.sanitize(html);
  el.classList.toggle("markdown-whitespace", markdownShowWhitespace);
  if (markdownShowWhitespace) decorateMarkdownWhitespace(el);
}

function renderNoteTabPreview(): void {
  const tab = activeNoteTab();
  if (!tab) {
    noteTabPreview.innerHTML = "";
    return;
  }
  renderMarkdownInto(noteTabPreview, tab.content);
}

function showNoteTab(tab: NoteTab): void {
  currentPath = null;
  selectedId = null;
  workspace.hidden = true;
  noteWorkspace.hidden = false;
  epubWorkspace.hidden = true;
  refreshToolbarDisabled();
  noteTabEditor.value = tab.content;
  $("note-workspace-title").textContent = tab.filePath ? baseName(tab.filePath) : tab.title;
  $("note-workspace-title").title = tab.filePath ?? t("noteTab.autoSavedTitle");
  renderNoteTabPreview();
  restoreNoteProgress(tab);
  refreshAllMarkdownEditorOverlays(true);
  hideContextMenu();
}

/** EPUB 阅读设置：字体、字号、1–2 倍行间距与页边距 */
function applyEpubSettings(persist = true): void {
  const familySel = $<HTMLSelectElement>("epub-font-family");
  const family = EPUB_FONT_FAMILIES.find((f) => f.value === familySel.value) ?? EPUB_FONT_FAMILIES[0];
  familySel.value = family.value;
  const fontSel = $<HTMLSelectElement>("epub-font-size");
  const picked = Number(fontSel.value);
  const font = EPUB_FONT_SIZES.includes(picked) ? picked : 18;
  const lineInput = $<HTMLInputElement>("epub-line-height");
  let line = Number(lineInput.value);
  if (!Number.isFinite(line)) line = 1.6;
  line = Math.min(2, Math.max(1, Math.round(line * 10) / 10));
  lineInput.value = line.toFixed(1);
  const marginSel = $<HTMLSelectElement>("epub-margin");
  let margin = Number(marginSel.value);
  if (!EPUB_MARGINS.includes(margin)) margin = 48;
  marginSel.value = String(margin);
  $("epub-line-height-value").textContent = `${line.toFixed(1)}x`;
  const content = $("epub-content");
  content.style.fontFamily = family.css;
  content.style.fontSize = `${font}px`;
  content.style.lineHeight = String(line);
  content.style.padding = `${margin}px`;
  if (persist) {
    localStorage.setItem(EPUB_FAMILY_KEY, family.value);
    localStorage.setItem(EPUB_FONT_KEY, String(font));
    localStorage.setItem(EPUB_LINE_KEY, String(line));
    localStorage.setItem(EPUB_MARGIN_KEY, String(margin));
  }
}

/* ---------------- EPUB 批注与笔记面板 ---------------- */

function hexToRgba(hex: string, alpha: number): string {
  const raw = hex.replace("#", "");
  const full = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if ([r, g, b].some((v) => Number.isNaN(v))) return hex;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function chapterElementOf(node: Node | null): HTMLElement | null {
  if (!node) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  return el?.closest<HTMLElement>(".epub-chapter") ?? null;
}

/** 读取 EPUB 正文当前选中的文字及其章节内字符偏移 */
function readEpubSelection(): EpubSelection | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const text = range.toString().replace(/\s+/g, " ").trim();
  if (!text) return null;
  const startChapter = chapterElementOf(range.startContainer);
  const endChapter = chapterElementOf(range.endContainer);
  if (!startChapter || !endChapter || startChapter !== endChapter) return null;
  if (!$("epub-content").contains(startChapter)) return null;
  const chapter = Number(startChapter.dataset.index);
  if (!Number.isFinite(chapter)) return null;
  const preRange = document.createRange();
  preRange.selectNodeContents(startChapter);
  preRange.setEnd(range.startContainer, range.startOffset);
  const start = preRange.toString().length;
  const endRange = document.createRange();
  endRange.selectNodeContents(startChapter);
  endRange.setEnd(range.endContainer, range.endOffset);
  const end = endRange.toString().length;
  if (end <= start) return null;
  return { chapter, start, end, text };
}

function getEpubSelection(): EpubSelection | null {
  const live = readEpubSelection();
  if (live) {
    epubSelection = live;
    return live;
  }
  return epubSelection;
}

function wrapTextRange(root: Element, start: number, end: number, ann: Annotation): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: { node: Text; start: number; end: number }[] = [];
  let pos = 0;
  let current: Node | null;
  while ((current = walker.nextNode())) {
    const textNode = current as Text;
    const len = textNode.data.length;
    nodes.push({ node: textNode, start: pos, end: pos + len });
    pos += len;
  }
  if (end > pos) return;
  for (const item of nodes) {
    if (item.end <= start || item.start >= end) continue;
    const from = Math.max(0, start - item.start);
    const to = Math.min(item.node.data.length, end - item.start);
    if (to <= from) continue;
    let target = item.node;
    if (from > 0) target = target.splitText(from);
    if (to - from < target.data.length) target.splitText(to - from);
    const mark = document.createElement(ann.type === "underline" ? "span" : "mark");
    mark.className = "epub-highlight" + (ann.type === "underline" ? " epub-underline" : "");
    mark.dataset.annId = ann.id;
    if (ann.type === "underline") {
      mark.style.backgroundColor = "transparent";
      mark.style.textDecoration = "underline";
      mark.style.textDecorationColor = ann.color;
      mark.style.textDecorationThickness = "2px";
      mark.style.textUnderlineOffset = "2px";
    } else {
      mark.style.backgroundColor = hexToRgba(ann.color, Math.max(0.25, ann.opacity));
    }
    target.parentNode?.insertBefore(mark, target);
    mark.appendChild(target);
  }
}

function applyEpubHighlights(content: HTMLElement): void {
  for (const ann of doc.annotations) {
    if (!ann.epub) continue;
    const chapterEl = content.querySelector<HTMLElement>(
      `.epub-chapter[data-index="${ann.epub.chapter}"]`,
    );
    if (!chapterEl) continue;
    wrapTextRange(chapterEl, ann.epub.start, ann.epub.end, ann);
  }
}

function renderEpubContent(tab: EpubTab, preserveScroll: boolean): void {
  closeEpubFootnotePopup();
  const content = $("epub-content");
  const ratio = preserveScroll ? currentEpubScrollRatio() : tab.progressRatio;
  tab.progressRatio = Math.min(1, Math.max(0, ratio));
  content.innerHTML = tab.chapters
    .map(
      (ch, index) =>
        `<section class="epub-chapter" data-index="${index}"${ch.hidden ? " hidden" : ""}>${ch.html}</section>`,
    )
    .join("");
  applyEpubHighlights(content);
  beginEpubScrollRestore(tab);
}

function setEpubPanelTab(tab: "annotations" | "bookmarks" | "notes"): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".panel-tab[data-epub-tab]")) {
    btn.classList.toggle("active", btn.dataset.epubTab === tab);
  }
  $("epub-tab-annotations").hidden = tab !== "annotations";
  $("epub-tab-bookmarks").hidden = tab !== "bookmarks";
  $("epub-tab-notes").hidden = tab !== "notes";
  if (tab === "bookmarks") renderEpubBookmarks();
  if (tab === "annotations") window.requestAnimationFrame(refreshAnnotationTextareas);
  refreshAllMarkdownEditorOverlays(true);
  updateMarkdownToolbarToggleVisibility();
  updateStatusBar();
}

function highlightEpubSelectedListItem(): void {
  for (const el of $("epub-ann-list").querySelectorAll<HTMLElement>(".ann-item")) {
    el.classList.toggle("selected", el.dataset.id === selectedId);
  }
}

function selectEpubAnnotation(id: string | null): void {
  selectedId = id;
  highlightEpubSelectedListItem();
  for (const mark of $("epub-content").querySelectorAll<HTMLElement>(".epub-highlight.selected")) {
    mark.classList.remove("selected");
  }
  if (id) {
    const mark = $("epub-content").querySelector<HTMLElement>(
      `.epub-highlight[data-ann-id="${CSS.escape(id)}"]`,
    );
    if (mark) {
      mark.classList.add("selected");
      mark.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }
}

function renderEpubAnnotationList(): void {
  const list = $("epub-ann-list");
  const anns = [...doc.annotations]
    .filter((a) => a.epub)
    .sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);
  $("epub-ann-empty").hidden = anns.length > 0;
  unobserveAnnotationTextareas(list);
  list.innerHTML = "";
  for (const ann of anns) {
    const item = document.createElement("div");
    item.className = "ann-item" + (ann.id === selectedId ? " selected" : "");
    item.dataset.id = ann.id;

    const head = document.createElement("div");
    head.className = "ann-item-head";
    const swatch = document.createElement("span");
    swatch.className = "ann-swatch";
    swatch.style.background = ann.color;
    const meta = document.createElement("span");
    meta.className = "ann-meta";
    meta.textContent = t("ann.metaChapter", { page: ann.page, type: typeLabel(ann.type) });
    head.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      showContextMenu(e.clientX, e.clientY, [
        { label: t("menu.copyAnnotation"), action: () => void copyAnnotationText(ann) },
        { label: t("menu.deleteAnnotation"), action: () => void confirmAndDeleteAnnotation(ann.id, "epub") },
      ]);
    });
    head.append(swatch, meta);

    const textarea = document.createElement("textarea");
    textarea.className = "ann-text";
    textarea.dataset.annId = ann.id;
    textarea.rows = 1;
    textarea.placeholder = t("ann.placeholderNote");
    textarea.value = ann.text;
    textarea.addEventListener("input", () => {
      touchAnnotation(ann.id, { text: textarea.value });
      autoGrow(textarea);
    });
    textarea.addEventListener("click", (e) => e.stopPropagation());
    textarea.addEventListener("mousedown", (e) => e.stopPropagation());
    textarea.addEventListener("focus", () => {
      if (selectedId !== ann.id) selectEpubAnnotation(ann.id);
    });
    observeAnnotationTextarea(textarea);

    item.addEventListener("click", () => selectEpubAnnotation(ann.id));
    item.append(head);
    if (ann.quote) {
      const quote = document.createElement("div");
      quote.className = "ann-quote";
      quote.textContent = ann.quote;
      quote.title = ann.quote;
      item.append(quote);
    }
    item.append(textarea);
    list.append(item);
  }
  for (const ta of list.querySelectorAll<HTMLTextAreaElement>(".ann-text")) autoGrow(ta);
  highlightEpubSelectedListItem();
}

function focusEpubAnnotationText(id: string): void {
  const item = $("epub-ann-list").querySelector<HTMLElement>(
    `.ann-item[data-id="${CSS.escape(id)}"]`,
  );
  const textarea = item?.querySelector<HTMLTextAreaElement>(".ann-text");
  if (!item || !textarea) return;
  item.scrollIntoView({ block: "nearest" });
  textarea.focus();
  autoGrow(textarea);
}

/* ---------------- 书签 ---------------- */

function pdfBookmarkLabel(bm: Bookmark): string {
  return t("bookmark.page", { page: bm.page });
}

function epubBookmarkLabel(tab: EpubTab | undefined, chapter: number): string {
  const tocItem = tab?.toc.find((item) => item.chapter === chapter && item.label.trim());
  if (tocItem) return tocItem.label.trim();
  const section = $("epub-content").querySelector<HTMLElement>(
    `.epub-chapter[data-index="${chapter}"]`,
  );
  const text = (section?.textContent ?? "").replace(/\s+/g, " ").trim();
  if (text) return text.length > 28 ? `${text.slice(0, 28)}…` : text;
  return t("bookmark.chapter", { chapter: chapter + 1 });
}

function renderPdfBookmarks(): void {
  const list = $("bm-list");
  const items = doc.bookmarks
    .filter((b) => !b.epub)
    .sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);
  $("bm-empty").hidden = items.length > 0;
  list.innerHTML = "";
  for (const bm of items) {
    const item = document.createElement("div");
    item.className = "bm-item";
    item.dataset.id = bm.id;
    const title = document.createElement("div");
    title.className = "bm-title";
    title.textContent = pdfBookmarkLabel(bm);
    item.append(title);
    item.addEventListener("click", () => {
      hideContextMenu();
      jumpToPdfBookmark(bm);
    });
    item.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      showContextMenu(e.clientX, e.clientY, [
        { label: t("menu.deleteBookmark"), action: () => deleteBookmark(bm.id, "pdf") },
      ]);
    });
    list.append(item);
  }
}

function renderEpubBookmarks(): void {
  const list = $("epub-bm-list");
  const tab = activeEpubTab();
  const items = doc.bookmarks
    .filter((b) => b.epub)
    .sort(
      (a, b) =>
        a.epub!.chapter - b.epub!.chapter ||
        a.epub!.offset - b.epub!.offset ||
        a.createdAt - b.createdAt,
    );
  $("epub-bm-empty").hidden = items.length > 0;
  list.innerHTML = "";
  for (const bm of items) {
    const chapter = bm.epub!.chapter;
    const item = document.createElement("div");
    item.className = "bm-item";
    item.dataset.id = bm.id;
    const title = document.createElement("div");
    title.className = "bm-title";
    title.textContent = epubBookmarkLabel(tab, chapter);
    title.title = title.textContent;
    const meta = document.createElement("div");
    meta.className = "bm-meta";
    meta.textContent = t("bookmark.metaChapter", { chapter: chapter + 1 });
    item.append(title, meta);
    item.addEventListener("click", () => {
      hideContextMenu();
      jumpToEpubBookmark(bm);
    });
    item.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      showContextMenu(e.clientX, e.clientY, [
        { label: t("menu.deleteBookmark"), action: () => deleteBookmark(bm.id, "epub") },
      ]);
    });
    list.append(item);
  }
}

function addPdfBookmark(page: number): void {
  if (!activePdfTab() || !viewer.hasDocument) return;
  const target = Math.min(viewer.pageCount, Math.max(1, Math.floor(page) || 1));
  if (doc.bookmarks.some((b) => !b.epub && b.page === target)) {
    toast(t("bookmark.exists"));
    return;
  }
  doc.bookmarks.push({ id: newAnnotationId(), page: target, createdAt: Date.now() });
  scheduleAnnotationsSave();
  renderPdfBookmarks();
  toast(t("bookmark.added"));
}

function epubChapterAtPoint(target: EventTarget | null, clientY: number): HTMLElement | null {
  const content = $("epub-content");
  const direct = chapterElementOf(target instanceof Node ? target : null);
  if (direct && content.contains(direct)) return direct;
  const reader = $("epub-reader");
  const rect = reader.getBoundingClientRect();
  const y = Math.min(Math.max(clientY, rect.top), Math.max(rect.top, rect.bottom - 1));
  let best: HTMLElement | null = null;
  let bestDist = Infinity;
  for (const el of Array.from(content.querySelectorAll<HTMLElement>(".epub-chapter"))) {
    if (el.hidden) continue;
    const r = el.getBoundingClientRect();
    if (r.height <= 0) continue;
    const dist = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (dist < bestDist) {
      bestDist = dist;
      best = el;
    }
  }
  return best;
}

function addEpubBookmark(target: EventTarget | null, clientY: number): void {
  if (!activeEpubTab()) return;
  const chapterEl = epubChapterAtPoint(target, clientY);
  if (!chapterEl) return;
  const chapter = Number(chapterEl.dataset.index);
  if (!Number.isFinite(chapter)) return;
  const chRect = chapterEl.getBoundingClientRect();
  const offset =
    chRect.height > 0 ? Math.min(1, Math.max(0, (clientY - chRect.top) / chRect.height)) : 0;
  if (
    doc.bookmarks.some(
      (b) => b.epub && b.epub.chapter === chapter && Math.abs(b.epub.offset - offset) < 0.01,
    )
  ) {
    toast(t("bookmark.exists"));
    return;
  }
  doc.bookmarks.push({
    id: newAnnotationId(),
    page: chapter + 1,
    epub: { chapter, offset },
    createdAt: Date.now(),
  });
  scheduleAnnotationsSave();
  renderEpubBookmarks();
  toast(t("bookmark.added"));
}

function jumpToPdfBookmark(bm: Bookmark): void {
  if (!activePdfTab() || !viewer.hasDocument) return;
  jumpToPage(bm.page);
}

function jumpToEpubBookmark(bm: Bookmark): void {
  const tab = activeEpubTab();
  if (!tab || !bm.epub) return;
  const section = $("epub-content").querySelector<HTMLElement>(
    `.epub-chapter[data-index="${bm.epub.chapter}"]`,
  );
  if (!section) return;
  epubRestoreTabId = null;
  const reader = $("epub-reader");
  const readerRect = reader.getBoundingClientRect();
  const chRect = section.getBoundingClientRect();
  const chapterTop = reader.scrollTop + (chRect.top - readerRect.top);
  const target =
    chapterTop +
    Math.min(1, Math.max(0, bm.epub.offset)) * chRect.height -
    readerRect.height * 0.2;
  reader.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
}

function deleteBookmark(id: string, kind: "pdf" | "epub"): void {
  const idx = doc.bookmarks.findIndex((b) => b.id === id);
  if (idx < 0) return;
  doc.bookmarks.splice(idx, 1);
  scheduleAnnotationsSave();
  if (kind === "pdf") renderPdfBookmarks();
  else renderEpubBookmarks();
  toast(t("bookmark.deleted"));
}

function deleteEpubAnnotation(id: string): void {
  const tab = activeEpubTab();
  if (!tab) return;
  const idx = doc.annotations.findIndex((a) => a.id === id);
  if (idx < 0) return;
  doc.annotations.splice(idx, 1);
  if (selectedId === id) selectedId = null;
  scheduleAnnotationsSave();
  renderEpubContent(tab, true);
  renderEpubAnnotationList();
}

function createEpubAnnotation(
  withNote: boolean,
  type: TextAnnotationType = "highlight",
): void {
  const tab = activeEpubTab();
  if (!tab) return;
  const sel = getEpubSelection();
  if (!sel) {
    toast(t("notes.selectTextFirst"));
    return;
  }
  const now = Date.now();
  const ann: Annotation = {
    id: newAnnotationId(),
    page: sel.chapter + 1,
    type,
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    epub: { chapter: sel.chapter, start: sel.start, end: sel.end },
    quote: sel.text,
    color: getToolColor(type),
    opacity: type === "highlight" ? 0.45 : 1,
    text: "",
    createdAt: now,
    updatedAt: now,
  };
  doc.annotations.push(ann);
  selectedId = ann.id;
  epubSelection = null;
  window.getSelection()?.removeAllRanges();
  scheduleAnnotationsSave();
  renderEpubContent(tab, true);
  renderEpubAnnotationList();
  setEpubPanelTab("annotations");
  if (withNote) focusEpubAnnotationText(ann.id);
  else {
    const item = $("epub-ann-list").querySelector<HTMLElement>(
      `.ann-item[data-id="${CSS.escape(ann.id)}"]`,
    );
    item?.scrollIntoView({ block: "nearest" });
  }
  hideContextMenu();
}

function renderEpubNotesPreview(): void {
  renderMarkdownInto(epubNotesPreview, notesText);
}

function loadEpubNotesIntoUI(): void {
  epubNotesEditor.value = notesText;
  renderEpubNotesPreview();
  refreshAllMarkdownEditorOverlays(true);
}

async function copyEpubSelection(): Promise<void> {
  const sel = getEpubSelection();
  if (!sel) return;
  const text = sel.text;
  hideContextMenu();
  try {
    await navigator.clipboard.writeText(text);
    toast(t("notes.copyDone"));
    return;
  } catch {
    // 回退到 execCommand
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  ta.style.top = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try {
    const ok = document.execCommand("copy");
    toast(ok ? t("notes.copyDone") : t("notes.copyFailed"));
  } catch {
    toast(t("notes.copyFailed"));
  }
  ta.remove();
}

function showEpubTab(tab: EpubTab): void {
  doc = tab.doc;
  notesText = tab.notesText;
  currentPath = tab.path;
  annDirty = false;
  notesDirty = false;
  selectedId = null;
  epubSelection = null;
  workspace.hidden = true;
  noteWorkspace.hidden = true;
  epubWorkspace.hidden = false;
  $("doc-title").textContent = tab.title;
  $("doc-title").title = tab.path;
  $("epub-header-title").textContent = tab.title;
  $("epub-header-title").title = tab.path;
  setTool("select");
  setInteractionMode("text");
  applyEpubSettings(false);
  if (renderedEpubTabId !== tab.id) {
    epubRestoreTabId = null;
    renderEpubContent(tab, false);
    renderedEpubTabId = tab.id;
  }
  loadEpubNotesIntoUI();
  renderEpubAnnotationList();
  renderEpubBookmarks();
  setEpubPanelTab("annotations");
  refreshToolbarDisabled();
  hideContextMenu();
}

async function activateTab(id: string | null): Promise<void> {
  if (id === activeTabId) {
    renderTabs();
    return;
  }
  await flushActiveSaves();
  const prev = activeTab();
  if (prev?.kind === "pdf" || prev?.kind === "epub") prev.notesText = notesText;
  if (prev?.kind === "pdf") {
    capturePdfProgress(prev, true);
  } else if (prev?.kind === "note") {
    captureNoteProgress(prev, true);
  } else if (prev?.kind === "epub") {
    captureEpubProgress(prev, true);
    epubRestoreTabId = null;
  }
  activeTabId = id;
  epubSelection = null;
  closeEpubFootnotePopup();
  closeTocPopover();
  closeSearchPanel();
  window.getSelection()?.removeAllRanges();
  selectedId = null;
  pendingCrop = null;
  hideContextMenu();
  textSelector.clear();
  annotator.refreshSelection();
  if (!id) {
    renderTabs();
    showEmptyWorkspace();
    return;
  }
  const tab = tabs.find((t) => t.id === id);
  if (!tab) {
    renderTabs();
    showEmptyWorkspace();
    return;
  }
  renderTabs();
  if (tab.kind === "pdf") {
    await showPdfTab(tab);
  } else if (tab.kind === "note") {
    showNoteTab(tab);
  } else {
    showEpubTab(tab);
  }
  updateStatusBar();
}

async function closeTab(id: string): Promise<void> {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const tab = tabs[idx];
  const isActive = id === activeTabId;

  if (tab.kind === "pdf") capturePdfProgress(tab, true);
  if (tab.kind === "note" && isActive) captureNoteProgress(tab, true);
  if (noteTabSaveTarget?.id === id) await flushNoteTabSave();

  if (tab.kind === "epub") {
    if (renderedEpubTabId === tab.id) {
      captureEpubProgress(tab, true);
      epubRestoreTabId = null;
      renderedEpubTabId = null;
      $("epub-content").innerHTML = "";
    }
    if (epubSelection && activeTabId === tab.id) epubSelection = null;
    for (const url of tab.blobUrls) URL.revokeObjectURL(url);
    tab.blobUrls = [];
  }

  if (isActive) {
    await flushActiveSaves();
    if (tab.kind === "note" && tab.content.trim() === "" && !tab.filePath) {
      await deleteAppNote(tab.noteId).catch((err) => console.error("删除空笔记失败", err));
    }
    if (tab.kind === "pdf" && tab.path === viewerLoadedPath) {
      await viewer.destroyDocument();
      viewerLoadedPath = null;
    }
    tabs.splice(idx, 1);
    activeTabId = null;
    textSelector.clear();
    const next = tabs[Math.min(idx, tabs.length - 1)];
    if (next) {
      await activateTab(next.id);
    } else {
      renderTabs();
      showEmptyWorkspace();
    }
  } else {
    if (tab.kind === "note" && tab.content.trim() === "" && !tab.filePath) {
      await deleteAppNote(tab.noteId).catch((err) => console.error("删除空笔记失败", err));
    }
    if (tab.kind === "pdf" && tab.path === viewerLoadedPath) {
      await viewer.destroyDocument();
      viewerLoadedPath = null;
    }
    tabs.splice(idx, 1);
    renderTabs();
    updateStatusBar();
  }
}

async function closeAllTabs(): Promise<void> {
  while (tabs.length > 0) {
    await closeTab(tabs[tabs.length - 1].id);
  }
}

function ensureMarkdownExtension(path: string): string {
  return /\.(md|markdown)$/i.test(path) ? path : `${path}.md`;
}

/** 空白页“新建 Markdown 笔记”：先选择保存目录/文件名，再在该位置创建笔记 */
async function createNewNoteInChosenDir(): Promise<void> {
  const defaultName = `${t("noteTab.untitled")}.md`;
  let picked: string | null = null;
  try {
    picked = await pickNewNotePath(defaultName);
  } catch (err) {
    toast(t("toast.openDialogFailed", { err: String(err) }));
    return;
  }
  if (!picked) return;
  const path = ensureMarkdownExtension(picked);
  const existing = tabs.find(
    (tab): tab is NoteTab => tab.kind === "note" && tab.filePath === path,
  );
  if (existing) {
    await activateTab(existing.id);
    addRecentFile(path, "note");
    return;
  }
  try {
    const existingContent = await createNoteFile(path);
    if (existingContent !== null) toast(t("toast.noteExistsOpened"));
    const tab = makeNoteTab(existingContent ?? "", path);
    tabs.push(tab);
    await activateTab(tab.id);
    addRecentFile(path, "note");
    noteTabEditor.focus();
  } catch (err) {
    toast(t("toast.createNoteFailed", { err: String(err) }));
  }
}

async function openNoteFile(): Promise<void> {
  let path: string | null = null;
  try {
    path = await pickMarkdownFile();
  } catch (err) {
    toast(t("toast.openDialogFailed", { err: String(err) }));
    return;
  }
  if (!path) return;
  await openNoteFromPath(path);
}

async function openNoteFromPath(path: string): Promise<void> {
  const existing = tabs.find((t): t is NoteTab => t.kind === "note" && t.filePath === path);
  if (existing) {
    addRecentFile(path, "note");
    await activateTab(existing.id);
    return;
  }
  try {
    const content = await readTextFile(path);
    const tab = makeNoteTab(content, path);
    tabs.push(tab);
    await activateTab(tab.id);
    addRecentFile(path, "note");
  } catch (err) {
    toast(t("toast.openNoteFailed", { err: String(err) }));
  }
}

async function restoreAppNotes(): Promise<void> {
  try {
    const records = await listAppNotes();
    for (const rec of records) {
      tabs.push(makeNoteTab(rec.content, null, rec.id));
    }
    if (tabs.length > 0) {
      renderTabs();
      await activateTab(tabs[0].id);
    }
  } catch (err) {
    console.error("恢复笔记失败", err);
  }
}

/** 启动时恢复上次打开的标签页（PDF / EPUB / Markdown 笔记）与活动标签 */
async function restoreOpenTabs(): Promise<void> {
  const entries = loadPersistedTabs();
  if (entries === null) {
    // 旧版本没有会话记录：保留原有的应用内笔记恢复逻辑
    await restoreAppNotes();
    return;
  }
  let activeToRestore: DocTab | null = null;
  for (const entry of entries) {
    try {
      if (entry.kind === "pdf" && entry.path) {
        if (!(await pathExists(entry.path))) continue;
        const [rawAnnotations, notes] = await Promise.all([
          loadAnnotations(entry.path),
          loadNotes(entry.path),
        ]);
        let parsed: unknown = null;
        if (rawAnnotations) {
          try {
            parsed = JSON.parse(rawAnnotations);
          } catch {
            // 恢复阶段忽略损坏的标注文件
          }
        }
        const tab: PdfTab = {
          id: nextTabId(),
          kind: "pdf",
          title: baseName(entry.path),
          path: entry.path,
          doc: normalizeDoc(parsed, baseName(entry.path)),
          notesText: notes,
          progress: readStoredPdfProgress(entry.path),
        };
        tabs.push(tab);
        if (entry.active) activeToRestore = tab;
      } else if (entry.kind === "epub" && entry.path) {
        if (!(await pathExists(entry.path))) continue;
        const [buffer, rawAnnotations, notes] = await Promise.all([
          readPdf(entry.path),
          loadAnnotations(entry.path),
          loadNotes(entry.path),
        ]);
        let parsed: unknown = null;
        if (rawAnnotations) {
          try {
            parsed = JSON.parse(rawAnnotations);
          } catch {
            // 恢复阶段忽略损坏的标注文件
          }
        }
        const book = await parseEpub(new Uint8Array(buffer), baseName(entry.path));
        const tab: EpubTab = {
          id: nextTabId(),
          kind: "epub",
          title: book.title,
          path: entry.path,
          chapters: book.chapters,
          toc: book.toc,
          blobUrls: book.blobUrls,
          doc: normalizeDoc(parsed, baseName(entry.path)),
          notesText: notes,
          progressRatio: readStoredEpubProgress(entry.path),
        };
        tabs.push(tab);
        if (entry.active) activeToRestore = tab;
      } else if (entry.kind === "note") {
        if (entry.filePath) {
          if (!(await pathExists(entry.filePath))) continue;
          const content = await readTextFile(entry.filePath);
          const tab = makeNoteTab(content, entry.filePath);
          tabs.push(tab);
          if (entry.active) activeToRestore = tab;
        } else if (entry.noteId) {
          const content = (await loadAppNote(entry.noteId)) ?? "";
          const tab = makeNoteTab(content, null, entry.noteId);
          tabs.push(tab);
          if (entry.active) activeToRestore = tab;
        }
      }
    } catch (err) {
      console.warn("恢复标签页失败", entry, err);
    }
  }
  if (tabs.length === 0) {
    renderTabs();
    showEmptyWorkspace();
    return;
  }
  renderTabs();
  await activateTab((activeToRestore ?? tabs[0]).id);
}

/* ---------------- 打开 / 关闭 PDF ---------------- */

async function openPdf(): Promise<void> {
  let path: string | null = null;
  try {
    path = await pickPdf();
  } catch (err) {
    toast(t("toast.openDialogFailed", { err: String(err) }));
    return;
  }
  if (!path) return;
  await openPdfFromPath(path);
}

async function openPdfFromPath(path: string): Promise<void> {
  const existing = tabs.find((t): t is PdfTab => t.kind === "pdf" && t.path === path);
  if (existing) {
    addRecentFile(path, "pdf");
    await activateTab(existing.id);
    return;
  }
  await flushActiveSaves();
  let rawAnnotations: string | null = null;
  let notes = "";
  try {
    [rawAnnotations, notes] = await Promise.all([loadAnnotations(path), loadNotes(path)]);
  } catch (err) {
    toast(t("toast.openPdfFailed", { err: String(err) }));
    return;
  }
  let parsed: unknown = null;
  if (rawAnnotations) {
    try {
      parsed = JSON.parse(rawAnnotations);
    } catch {
      toast(t("toast.annotationParseFailed"));
    }
  }
  const tab: PdfTab = {
    id: nextTabId(),
    kind: "pdf",
    title: baseName(path),
    path,
    doc: normalizeDoc(parsed, baseName(path)),
    notesText: notes,
    progress: readStoredPdfProgress(path),
  };
  tabs.push(tab);
  try {
    await activateTab(tab.id);
    addRecentFile(path, "pdf");
  } catch (err) {
    console.error(err);
    toast(t("toast.openPdfFailed", { err: String(err) }));
    tabs = tabs.filter((t) => t.id !== tab.id) as typeof tabs;
    if (activeTabId === tab.id) {
      activeTabId = null;
      if (tab.path === viewerLoadedPath) {
        await viewer.destroyDocument();
        viewerLoadedPath = null;
      }
      const next = tabs[tabs.length - 1];
      if (next) await activateTab(next.id);
      else showEmptyWorkspace();
    } else {
      renderTabs();
    }
  }
}

/* ---------------- 打开 EPUB ---------------- */

async function openEpubFile(): Promise<void> {
  let path: string | null = null;
  try {
    path = await pickEpub();
  } catch (err) {
    toast(t("toast.openDialogFailed", { err: String(err) }));
    return;
  }
  if (!path) return;
  await openEpubFromPath(path);
}

async function openEpubFromPath(path: string): Promise<void> {
  const existing = tabs.find((t): t is EpubTab => t.kind === "epub" && t.path === path);
  if (existing) {
    addRecentFile(path, "epub");
    await activateTab(existing.id);
    return;
  }
  try {
    const [buffer, rawAnnotations, notes] = await Promise.all([
      readPdf(path),
      loadAnnotations(path),
      loadNotes(path),
    ]);
    let parsed: unknown = null;
    if (rawAnnotations) {
      try {
        parsed = JSON.parse(rawAnnotations);
      } catch {
        toast(t("toast.annotationParseFailed"));
      }
    }
    const book = await parseEpub(new Uint8Array(buffer), baseName(path));
    const tab: EpubTab = {
      id: nextTabId(),
      kind: "epub",
      title: book.title,
      path,
      chapters: book.chapters,
      toc: book.toc,
      blobUrls: book.blobUrls,
      doc: normalizeDoc(parsed, baseName(path)),
      notesText: notes,
      progressRatio: readStoredEpubProgress(path),
    };
    tabs.push(tab);
    await activateTab(tab.id);
    addRecentFile(path, "epub");
  } catch (err) {
    console.error(err);
    toast(t("toast.openEpubFailed", { err: String(err) }));
  }
}

$("btn-open-empty").addEventListener("click", () => void openPdf());
$("btn-open-epub-empty").addEventListener("click", () => void openEpubFile());
$("btn-open-note-empty").addEventListener("click", () => void openNoteFile());
$("btn-new-note-empty").addEventListener("click", () => void createNewNoteInChosenDir());
$("tab-add").addEventListener("click", () => {
  hideContextMenu();
  void activateTab(null);
});
$("tab-bar").addEventListener("contextmenu", (e) => {
  const target = e.target as HTMLElement;
  if (target.closest(".doc-tab") || target.closest("#tab-add")) return;
  e.preventDefault();
  if (tabs.length === 0) {
    hideContextMenu();
    return;
  }
  showContextMenu(e.clientX, e.clientY, [
    { label: t("menu.openStartPage"), action: () => void activateTab(null) },
    { label: t("menu.closeAllTabs"), action: () => void closeAllTabs() },
  ]);
});

noteTabEditor.addEventListener("input", () => {
  const tab = activeNoteTab();
  if (!tab) return;
  tab.content = noteTabEditor.value;
  tab.title = noteTitleFromContent(tab.content, tab.filePath);
  $("note-workspace-title").textContent = tab.filePath ? baseName(tab.filePath) : tab.title;
  refreshTabTitle(tab);
  renderNoteTabPreview();
  scheduleNoteTabSave(tab);
});

$("btn-zoom-in").addEventListener("click", () => viewer.zoomBy(0.15));
$("btn-zoom-out").addEventListener("click", () => viewer.zoomBy(-0.15));
$("btn-fit").addEventListener("click", () => viewer.fitToWidth());

/* ---------------- 高分屏高清渲染 ---------------- */

const HIDPI_KEY = "pdfnote:hiDpi";
function applyHiDpi(enabled: boolean): void {
  $("btn-hidpi").classList.toggle("active", enabled);
  viewer.setHiDpi(enabled);
  localStorage.setItem(HIDPI_KEY, enabled ? "1" : "0");
}
applyHiDpi(localStorage.getItem(HIDPI_KEY) === "1");
$("btn-hidpi").addEventListener("click", () => {
  const enabled = !$("btn-hidpi").classList.contains("active");
  applyHiDpi(enabled);
  toast(enabled ? t("toast.hidpiOn") : t("toast.hidpiOff"));
});

/* ---------------- EPUB 阅读设置初始化 ---------------- */

const savedEpubFamily = localStorage.getItem(EPUB_FAMILY_KEY) ?? "serif";
$<HTMLSelectElement>("epub-font-family").value = EPUB_FONT_FAMILIES.some(
  (f) => f.value === savedEpubFamily,
)
  ? savedEpubFamily
  : "serif";
const savedEpubFont = Number(localStorage.getItem(EPUB_FONT_KEY));
$<HTMLSelectElement>("epub-font-size").value = String(
  EPUB_FONT_SIZES.includes(savedEpubFont) ? savedEpubFont : 18,
);
const savedEpubLine = Number(localStorage.getItem(EPUB_LINE_KEY));
$<HTMLInputElement>("epub-line-height").value = String(
  Number.isFinite(savedEpubLine) && savedEpubLine >= 1 && savedEpubLine <= 2 ? savedEpubLine : 1.6,
);
const savedEpubMargin = Number(localStorage.getItem(EPUB_MARGIN_KEY));
$<HTMLSelectElement>("epub-margin").value = String(
  EPUB_MARGINS.includes(savedEpubMargin) ? savedEpubMargin : 48,
);
applyEpubSettings(false);
$("epub-font-family").addEventListener("change", () => applyEpubSettings(true));
$("epub-font-size").addEventListener("change", () => applyEpubSettings(true));
$("epub-line-height").addEventListener("input", () => applyEpubSettings(true));
$("epub-margin").addEventListener("change", () => applyEpubSettings(true));
let suppressEpubClick = false;
$("epub-content").addEventListener("click", (e) => {
  if (suppressEpubClick) {
    suppressEpubClick = false;
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  const target = e.target as HTMLElement;
  const link = target.closest<HTMLAnchorElement>("a");
  if (link) {
    e.preventDefault();
    handleEpubLinkClick(link);
    return;
  }
  const mark = target.closest<HTMLElement>(".epub-highlight[data-ann-id]");
  if (mark?.dataset.annId) {
    selectEpubAnnotation(mark.dataset.annId);
    return;
  }
  const selectionText = window.getSelection()?.toString() ?? "";
  if (!selectionText && selectedId) selectEpubAnnotation(null);
});
$("epub-reader").addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  const target = e.target as HTMLElement;
  if (!target.closest(".epub-content") && selectedId) selectEpubAnnotation(null);
});
// EPUB 浏览模式：按住左键拖拽滚动阅读区
$("epub-reader").addEventListener("mousedown", (e) => {
  if (e.button !== 0 || interactionMode !== "browse" || currentTool !== "select") return;
  if (!activeEpubTab()) return;
  const reader = $("epub-reader");
  e.preventDefault();
  hideContextMenu();
  const startX = e.clientX;
  const startY = e.clientY;
  const startLeft = reader.scrollLeft;
  const startTop = reader.scrollTop;
  let moved = false;
  reader.classList.add("panning");
  const onMove = (ev: MouseEvent): void => {
    if (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3) moved = true;
    reader.scrollLeft = startLeft - (ev.clientX - startX);
    reader.scrollTop = startTop - (ev.clientY - startY);
  };
  const onUp = (): void => {
    reader.classList.remove("panning");
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    if (moved) {
      suppressEpubClick = true;
      window.setTimeout(() => {
        suppressEpubClick = false;
      }, 0);
    }
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
});
$("epub-content").addEventListener("mouseup", () => {
  if (!activeEpubTab()) return;
  window.setTimeout(() => {
    if (!activeEpubTab()) return;
    const live = readEpubSelection();
    epubSelection = live;
    if (live && isTextAnnotationTool(currentTool)) {
      createEpubAnnotation(false, currentTool);
    }
  }, 0);
});
$("epub-content").addEventListener("mousemove", (e) => {
  if (!activeEpubTab()) return;
  const mark = (e.target as HTMLElement).closest<HTMLElement>(".epub-highlight[data-ann-id]");
  if (!mark?.dataset.annId) {
    hideAnnotationHoverTip();
    return;
  }
  const ann = doc.annotations.find((a) => a.id === mark.dataset.annId);
  if (ann && ann.text.trim()) showAnnotationHoverTip(ann, e.clientX, e.clientY);
  else hideAnnotationHoverTip();
});
$("epub-content").addEventListener("mouseleave", hideAnnotationHoverTip);
$("epub-content").addEventListener("contextmenu", (e) => {
  if (!activeEpubTab()) return;
  e.preventDefault();
  // 在已有 EPUB 批注（高亮/下划线标记）上右键：显示批注操作命令
  const mark = (e.target as HTMLElement).closest<HTMLElement>(".epub-highlight[data-ann-id]");
  if (mark?.dataset.annId) {
    const annId = mark.dataset.annId;
    const ann = doc.annotations.find((a) => a.id === annId);
    const items: MenuEntry[] = [
      { label: t("menu.jumpToAnnotation"), action: () => revealEpubAnnotation(annId) },
    ];
    if (ann) items.push({ label: t("menu.copyAnnotation"), action: () => void copyAnnotationText(ann) });
    items.push({
      label: t("menu.deleteAnnotation"),
      action: () => void confirmAndDeleteAnnotation(annId, "epub"),
    });
    items.push({ separator: true });
    items.push({
      label: t("menu.addBookmark"),
      action: () => addEpubBookmark(e.target, e.clientY),
    });
    showContextMenu(e.clientX, e.clientY, items);
    return;
  }
  const sel = getEpubSelection();
  if (!sel) {
    showContextMenu(e.clientX, e.clientY, [
      { label: t("menu.addBookmark"), action: () => addEpubBookmark(e.target, e.clientY) },
    ]);
    return;
  }
  showContextMenu(e.clientX, e.clientY, [
    { label: t("menu.highlightSelection"), action: () => createEpubAnnotation(false, "highlight") },
    { label: t("menu.underlineSelection"), action: () => createEpubAnnotation(false, "underline") },
    { label: t("menu.annotateSelection"), action: () => createEpubAnnotation(true) },
    { label: t("menu.copySelection"), action: () => void copyEpubSelection() },
    { separator: true },
    { label: t("menu.addBookmark"), action: () => addEpubBookmark(e.target, e.clientY) },
  ]);
});
for (const btn of document.querySelectorAll<HTMLButtonElement>(".panel-tab[data-epub-tab]")) {
  btn.addEventListener("click", () =>
    setEpubPanelTab(btn.dataset.epubTab as "annotations" | "bookmarks" | "notes"),
  );
}
epubNotesEditor.addEventListener("input", () => {
  notesText = epubNotesEditor.value;
  const tab = activeEpubTab();
  if (tab) tab.notesText = notesText;
  scheduleNotesSave();
  renderEpubNotesPreview();
});
function jumpToPage(page: number): void {
  if (!viewer.hasDocument) return;
  const num = Math.min(viewer.pageCount, Math.max(1, Math.floor(page) || 1));
  viewer.scrollToPage(num);
}

$("btn-prev-page").addEventListener("click", () => {
  if (viewer.hasDocument) jumpToPage(viewer.getCurrentPage() - 1);
});
$("btn-next-page").addEventListener("click", () => {
  if (viewer.hasDocument) jumpToPage(viewer.getCurrentPage() + 1);
});
$("status-page-input").addEventListener("change", () => {
  if (!viewer.hasDocument) return;
  const input = $<HTMLInputElement>("status-page-input");
  jumpToPage(Number(input.value));
  input.value = String(viewer.getCurrentPage());
});

const TOOLBAR_KEY = "pdfnote:toolbarHidden";
let toolbarHidden = localStorage.getItem(TOOLBAR_KEY) === "1";

function applyToolbarVisibilityLabels(): void {
  document.getElementById("app")!.classList.toggle("toolbar-hidden", toolbarHidden);
  $("btn-toggle-toolbar").textContent = toolbarHidden ? t("status.toolbarShow") : t("status.toolbarHide");
}
applyToolbarVisibilityLabels();
$("btn-toggle-toolbar").addEventListener("click", () => {
  toolbarHidden = !toolbarHidden;
  localStorage.setItem(TOOLBAR_KEY, toolbarHidden ? "1" : "0");
  applyToolbarVisibilityLabels();
});

$("btn-toggle-panel").addEventListener("click", () => {
  if (activeEpubTab()) epubMain.classList.toggle("panel-hidden");
  else workspace.classList.toggle("panel-hidden");
  window.requestAnimationFrame(refreshAnnotationTextareas);
});

/* ---------------- 文本选择、右键菜单、浏览拖拽 ---------------- */

function hideContextMenu(): void {
  if (!contextMenu.hidden) contextMenu.hidden = true;
  if (contextMenu.innerHTML !== "") contextMenu.innerHTML = "";
}

type MenuEntry = { label: string; action: () => void } | { separator: true };

function showContextMenu(x: number, y: number, items: MenuEntry[]): void {
  contextMenu.innerHTML = "";
  for (const item of items) {
    if ("separator" in item) {
      const sep = document.createElement("div");
      sep.className = "context-sep";
      contextMenu.appendChild(sep);
      continue;
    }
    const btn = document.createElement("button");
    btn.className = "context-item";
    btn.textContent = item.label;
    btn.addEventListener("click", () => {
      hideContextMenu();
      item.action();
    });
    contextMenu.appendChild(btn);
  }
  contextMenu.hidden = false;
  const rect = contextMenu.getBoundingClientRect();
  const left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 6));
  const top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 6));
  contextMenu.style.left = `${left}px`;
  contextMenu.style.top = `${top}px`;
}

function createTextAnnotation(
  withNote: boolean,
  type: TextAnnotationType = "highlight",
): void {
  const sel = textSelector.getSelection();
  if (!sel || sel.rects.length === 0) {
    toast(t("notes.dragSelectFirst"));
    return;
  }
  const rects: AnnotationRect[] = sel.rects.map((r) => ({ ...r }));
  const minX = Math.min(...rects.map((r) => r.x));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxX = Math.max(...rects.map((r) => r.x + r.w));
  const maxY = Math.max(...rects.map((r) => r.y + r.h));
  const now = Date.now();
  const ann: Annotation = {
    id: newAnnotationId(),
    page: sel.page,
    type,
    x: minX,
    y: minY,
    w: maxX - minX,
    h: maxY - minY,
    rects,
    quote: sel.text,
    color: getToolColor(type),
    opacity: type === "highlight" ? 0.38 : 1,
    text: "",
    createdAt: now,
    updatedAt: now,
  };
  doc.annotations.push(ann);
  selectedId = ann.id;
  textSelector.clear();
  scheduleAnnotationsSave();
  annotator.refreshAll();
  renderAnnotationList();
  setActiveTab("annotations");
  if (withNote) {
    focusAnnotationText(ann.id);
  } else {
    const item = $("ann-list").querySelector<HTMLElement>(
      `.ann-item[data-id="${CSS.escape(ann.id)}"]`,
    );
    item?.scrollIntoView({ block: "nearest" });
  }
  hideContextMenu();
}

async function copySelectedText(): Promise<void> {
  const sel = textSelector.getSelection();
  if (!sel) return;
  const text = sel.text;
  hideContextMenu();
  try {
    await navigator.clipboard.writeText(text);
    toast(t("notes.copyDone"));
    return;
  } catch {
    // 回退到 execCommand
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  ta.style.top = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try {
    const ok = document.execCommand("copy");
    toast(ok ? t("notes.copyDone") : t("notes.copyFailed"));
  } catch {
    toast(t("notes.copyFailed"));
  }
  ta.remove();
}

pdfScroll.addEventListener("contextmenu", (e) => {
  if (!viewer.hasDocument || !activePdfTab()) return;
  e.preventDefault();
  const target = e.target as HTMLElement;
  const pageEl = target.closest<HTMLElement>(".page-shell");
  const page = pageEl ? Number(pageEl.dataset.page) : 0;

  const bookmarkPage = page || viewer.getCurrentPage();

  // 批注上右键：显示批注操作命令
  const hitAnn = findAnnotationAt(e.clientX, e.clientY, pageEl);
  if (hitAnn) {
    showContextMenu(e.clientX, e.clientY, [
      { label: t("menu.jumpToAnnotation"), action: () => revealPdfAnnotation(hitAnn.id) },
      { label: t("menu.copyAnnotation"), action: () => void copyAnnotationText(hitAnn) },
      { label: t("menu.deleteAnnotation"), action: () => void confirmAndDeleteAnnotation(hitAnn.id, "pdf") },
      { separator: true },
      { label: t("menu.addBookmark"), action: () => addPdfBookmark(bookmarkPage) },
    ]);
    return;
  }

  let sel = textSelector.getSelection();
  if (sel && page && sel.page !== page) {
    textSelector.clear();
    sel = null;
  }
  const items: MenuEntry[] = [];
  if (sel && page && sel.page === page) {
    // 选中文字时只显示文本相关命令，不显示模式切换命令
    items.push({ label: t("menu.highlightSelection"), action: () => createTextAnnotation(false, "highlight") });
    items.push({ label: t("menu.underlineSelection"), action: () => createTextAnnotation(false, "underline") });
    items.push({ label: t("menu.annotateSelection"), action: () => createTextAnnotation(true) });
    items.push({ label: t("menu.copySelection"), action: () => void copySelectedText() });
  } else {
    items.push({
      label: `${interactionMode === "text" ? "✓ " : ""}${t("menu.textMode")}`,
      action: () => setInteractionMode("text"),
    });
    items.push({
      label: `${interactionMode === "browse" ? "✓ " : ""}${t("menu.browseMode")}`,
      action: () => {
        setTool("select");
        setInteractionMode("browse");
      },
    });
  }
  items.push({ separator: true });
  items.push({ label: t("menu.addBookmark"), action: () => addPdfBookmark(bookmarkPage) });
  showContextMenu(e.clientX, e.clientY, items);
});

function distanceToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy);
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** 根据屏幕坐标命中页面上的批注（用于批注右键菜单） */
function findAnnotationAt(
  clientX: number,
  clientY: number,
  pageEl: HTMLElement | null,
  onlyWithText = false,
): Annotation | null {
  if (!pageEl) return null;
  const page = Number(pageEl.dataset.page);
  if (!page) return null;
  const cropEl = pageEl.querySelector<HTMLElement>(".page-crop");
  if (!cropEl) return null;
  const rect = cropEl.getBoundingClientRect();
  const zoom = viewer.getZoom(page);
  const m = getMargins(page);
  const x = (clientX - rect.left) / zoom + m.left;
  const y = (clientY - rect.top) / zoom + m.top;
  const list = doc.annotations.filter((a) => a.page === page);
  for (let i = list.length - 1; i >= 0; i--) {
    const a = list[i];
    if (onlyWithText && !a.text.trim()) continue;
    if ((a.type === "highlight" || a.type === "underline") && a.rects && a.rects.length > 0) {
      const pad = 2;
      if (
        a.rects.some(
          (r) => x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad,
        )
      ) {
        return a;
      }
    } else if (a.type === "highlight" || a.type === "underline" || a.type === "rect") {
      const pad = 3;
      if (x >= a.x - pad && x <= a.x + a.w + pad && y >= a.y - pad && y <= a.y + a.h + pad) {
        return a;
      }
    } else if (a.type === "ink") {
      const tol = 6;
      if (x < a.x - tol || x > a.x + a.w + tol || y < a.y - tol || y > a.y + a.h + tol) continue;
      const pts = a.points ?? [];
      let near = false;
      for (let j = 0; j + 3 < pts.length; j += 2) {
        if (distanceToSegment(x, y, pts[j], pts[j + 1], pts[j + 2], pts[j + 3]) <= tol) {
          near = true;
          break;
        }
      }
      if (near || pts.length < 4) return a;
    }
  }
  return null;
}

function showAnnotationHoverTip(ann: Annotation, clientX: number, clientY: number): void {
  const text = ann.text.trim();
  if (!text) {
    hideAnnotationHoverTip();
    return;
  }
  if (hoverTipAnnotationId === ann.id && !annHoverTip.hidden) {
    if (annHoverTip.textContent !== ann.text) annHoverTip.textContent = ann.text;
    return;
  }
  hoverTipAnnotationId = ann.id;
  if (annHoverTip.textContent !== ann.text) annHoverTip.textContent = ann.text;
  annHoverTip.hidden = false;
  const rect = annHoverTip.getBoundingClientRect();
  let left = clientX + 14;
  let top = clientY + 16;
  if (left + rect.width > window.innerWidth - 8) {
    left = Math.max(8, window.innerWidth - rect.width - 8);
  }
  if (top + rect.height > window.innerHeight - 8) {
    top = Math.max(8, clientY - rect.height - 12);
  }
  annHoverTip.style.left = `${left}px`;
  annHoverTip.style.top = `${top}px`;
}

function hideAnnotationHoverTip(): void {
  hoverTipAnnotationId = null;
  if (!annHoverTip.hidden) annHoverTip.hidden = true;
}

pdfScroll.addEventListener("mousemove", (e) => {
  if (!viewer.hasDocument || !activePdfTab()) {
    hideAnnotationHoverTip();
    return;
  }
  const pageEl = (e.target as HTMLElement).closest<HTMLElement>(".page-shell");
  if (!pageEl) {
    hideAnnotationHoverTip();
    return;
  }
  const hit = findAnnotationAt(e.clientX, e.clientY, pageEl, true);
  if (hit && hit.text.trim()) showAnnotationHoverTip(hit, e.clientX, e.clientY);
  else hideAnnotationHoverTip();
});
pdfScroll.addEventListener("mouseleave", hideAnnotationHoverTip);
pdfScroll.addEventListener("scroll", hideAnnotationHoverTip, { passive: true });
pdfScroll.addEventListener("click", (e) => {
  if (e.button !== 0) return;
  const target = e.target as HTMLElement;
  if (target.closest(".page-crop")) return;
  if (selectedId) selectAnnotation(null);
});

document.addEventListener(
  "mousedown",
  (e) => {
    if (contextMenu.hidden) return;
    if (!contextMenu.contains(e.target as Node)) hideContextMenu();
  },
  true,
);
window.addEventListener("blur", hideContextMenu);
window.addEventListener("resize", hideContextMenu);
pdfScroll.addEventListener(
  "scroll",
  () => {
    hideContextMenu();
    if (pdfProgressRestoring) return;
    const tab = activePdfTab();
    if (!tab || viewerLoadedPath !== tab.path || !viewer.hasDocument) return;
    tab.progress = viewer.getReadingProgress();
    schedulePdfProgressPersist(tab);
  },
  { passive: true },
);

// 浏览模式：按住左键拖拽页面（滚动容器）
pdfScroll.addEventListener("mousedown", (e) => {
  if (e.button !== 0 || interactionMode !== "browse" || currentTool !== "select") return;
  if (!viewer.hasDocument || !activePdfTab()) return;
  e.preventDefault();
  hideContextMenu();
  const startX = e.clientX;
  const startY = e.clientY;
  const startLeft = pdfScroll.scrollLeft;
  const startTop = pdfScroll.scrollTop;
  pdfScroll.classList.add("panning");
  const onMove = (ev: MouseEvent): void => {
    pdfScroll.scrollLeft = startLeft - (ev.clientX - startX);
    pdfScroll.scrollTop = startTop - (ev.clientY - startY);
  };
  const onUp = (): void => {
    pdfScroll.classList.remove("panning");
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
});

/* ---------------- 右侧面板 ---------------- */

function setActiveTab(tab: "annotations" | "bookmarks" | "notes"): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".panel-tab[data-tab]")) {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  }
  $("tab-annotations").hidden = tab !== "annotations";
  $("tab-bookmarks").hidden = tab !== "bookmarks";
  $("tab-notes").hidden = tab !== "notes";
  if (tab === "bookmarks") renderPdfBookmarks();
  if (tab === "annotations") window.requestAnimationFrame(refreshAnnotationTextareas);
  refreshAllMarkdownEditorOverlays(true);
  updateMarkdownToolbarToggleVisibility();
  updateStatusBar();
}

for (const btn of document.querySelectorAll<HTMLButtonElement>(".panel-tab[data-tab]")) {
  btn.addEventListener("click", () =>
    setActiveTab(btn.dataset.tab as "annotations" | "bookmarks" | "notes"),
  );
}

function renderNotesPreview(): void {
  renderMarkdownInto(annPreview, notesText);
}

function loadNotesIntoUI(): void {
  annEditor.value = notesText;
  renderNotesPreview();
  refreshAllMarkdownEditorOverlays(true);
}

annEditor.addEventListener("input", () => {
  notesText = annEditor.value;
  const tab = activePdfTab();
  if (tab) tab.notesText = notesText;
  scheduleNotesSave();
  renderNotesPreview();
});

/* ---------------- 分屏布局与拖拽 ---------------- */

type PanelOrientation = "horizontal" | "vertical";
type PanelPosition = "start" | "end";

let panelOrientation: PanelOrientation =
  localStorage.getItem("pdfnote:panelLayout") === "bottom" ? "vertical" : "horizontal";
let panelPosition: PanelPosition =
  localStorage.getItem("pdfnote:panelPosition") === "start" ? "start" : "end";
let noteOrderReady = false;

function applyPanelLayout(): void {
  const vertical = panelOrientation === "vertical";
  for (const ws of [workspace, epubMain]) {
    ws.classList.toggle("panel-bottom", vertical);
    ws.classList.toggle("panel-first", panelPosition === "start");
  }
  const layoutLabel = vertical ? t("layout.toHorizontal") : t("layout.toVertical");
  const layoutTitle = vertical
    ? t("layout.toHorizontalTitle")
    : t("layout.toVerticalTitle");
  const swapLabel = vertical ? t("panel.swapVertical") : t("panel.swapHorizontal");
  const swapTitle = vertical
    ? t("panel.swapVerticalTitle")
    : t("panel.swapHorizontalTitle");
  for (const id of ["btn-toggle-layout", "epub-btn-toggle-layout"]) {
    const btn = $(id);
    btn.textContent = layoutLabel;
    btn.title = layoutTitle;
  }
  for (const id of ["btn-swap-panel", "epub-btn-swap-panel"]) {
    const btn = $(id);
    btn.textContent = swapLabel;
    btn.title = swapTitle;
  }
  localStorage.setItem("pdfnote:panelLayout", vertical ? "bottom" : "right");
  localStorage.setItem("pdfnote:panelPosition", panelPosition);
  if (noteOrderReady) applyNoteOrder();
}

applyPanelLayout();
for (const id of ["btn-toggle-layout", "epub-btn-toggle-layout"]) {
  $(id).addEventListener("click", () => {
    panelOrientation = panelOrientation === "vertical" ? "horizontal" : "vertical";
    applyPanelLayout();
  });
}
for (const id of ["btn-swap-panel", "epub-btn-swap-panel"]) {
  $(id).addEventListener("click", () => {
    panelPosition = panelPosition === "start" ? "end" : "start";
    applyPanelLayout();
  });
}

const savedPanelWidth = Number(localStorage.getItem("pdfnote:panelWidth"));
if (Number.isFinite(savedPanelWidth) && savedPanelWidth >= 260 && savedPanelWidth <= 1600) {
  document.documentElement.style.setProperty("--panel-width", `${savedPanelWidth}px`);
}
const savedPanelHeight = Number(localStorage.getItem("pdfnote:panelHeight"));
if (Number.isFinite(savedPanelHeight) && savedPanelHeight >= 140 && savedPanelHeight <= 900) {
  document.documentElement.style.setProperty("--panel-height", `${savedPanelHeight}px`);
}

function attachPanelSplitter(splitterEl: HTMLElement, panelEl: HTMLElement): void {
  splitterEl.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const rect = panelEl.getBoundingClientRect();
    const vertical = panelOrientation === "vertical";
    const atStart = panelPosition === "start";
    const container = splitterEl.closest<HTMLElement>(".workspace") ?? workspace;
    document.body.classList.add(vertical ? "resizing-y" : "resizing");
    const onMove = (ev: MouseEvent): void => {
      if (vertical) {
        const maxH = Math.max(200, container.getBoundingClientRect().height - 160);
        const raw = atStart
          ? rect.height + (ev.clientY - startY)
          : rect.height - (ev.clientY - startY);
        const height = Math.min(maxH, Math.max(140, raw));
        document.documentElement.style.setProperty("--panel-height", `${height}px`);
        localStorage.setItem("pdfnote:panelHeight", String(Math.round(height)));
      } else {
        // 左右布局时允许把批注/笔记面板拖得更宽（仅保留阅读区最小可用宽度）
        const wsWidth = container.getBoundingClientRect().width;
        const maxW = Math.max(360, Math.min(1600, wsWidth - 340));
        const raw = atStart ? rect.width + (ev.clientX - startX) : rect.width - (ev.clientX - startX);
        const width = Math.min(maxW, Math.max(260, raw));
        document.documentElement.style.setProperty("--panel-width", `${width}px`);
        localStorage.setItem("pdfnote:panelWidth", String(Math.round(width)));
      }
    };
    const onUp = (): void => {
      document.body.classList.remove(vertical ? "resizing-y" : "resizing");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}
attachPanelSplitter($("splitter"), sidePanel);
attachPanelSplitter($("epub-splitter"), epubSidePanel);

/* Markdown 编辑 / 预览分隔条拖拽与位置交换 */
const NOTE_ORDER_KEY = "pdfnote:noteOrderFlipped";
let noteOrderFlipped = localStorage.getItem(NOTE_ORDER_KEY) === "1";
const NOTE_PREVIEW_KEY = "pdfnote:notePreviewHidden";
let notePreviewHidden = localStorage.getItem(NOTE_PREVIEW_KEY) === "1";
const NOTE_WHITESPACE_KEY = "pdfnote:markdownWhitespace";
let markdownShowWhitespace = localStorage.getItem(NOTE_WHITESPACE_KEY) === "1";
const NOTE_LINE_NUMBERS_KEY = "pdfnote:markdownLineNumbers";
let markdownShowLineNumbers = localStorage.getItem(NOTE_LINE_NUMBERS_KEY) === "1";
const NOTE_LINE_HEIGHT_KEY = "pdfnote:markdownLineHeight";
const savedMarkdownLineHeight = Number(localStorage.getItem(NOTE_LINE_HEIGHT_KEY));
let markdownLineHeight =
  Number.isFinite(savedMarkdownLineHeight) &&
  savedMarkdownLineHeight >= 1 &&
  savedMarkdownLineHeight <= 2.5
    ? Math.round(savedMarkdownLineHeight * 10) / 10
    : 1.7;
const NOTE_CURSOR_LINE_KEY = "pdfnote:markdownCursorLine";
let markdownShowCursorLine = localStorage.getItem(NOTE_CURSOR_LINE_KEY) === "1";
let noteTabSplitRatio = 0.5;
let notesSplitRatio = 0.5;

interface EditorOverlayParts {
  shell: HTMLElement;
  area: HTMLElement;
  mirror: HTMLElement;
  mirrorContent: HTMLElement;
  gutter: HTMLElement;
  gutterContent: HTMLElement;
  cursorLine: HTMLElement | null;
  caret: HTMLElement | null;
  selection: HTMLElement | null;
}

const MARKDOWN_EDITORS: HTMLTextAreaElement[] = [annEditor, noteTabEditor, epubNotesEditor];
/** 记录鼠标点击的纵坐标（换算为内容坐标），用于软换行边界处判断光标落在上一行还是下一行 */
const pointerClickYs = new WeakMap<HTMLTextAreaElement, number>();
const annEditorShell = annEditor.closest<HTMLElement>("[data-editor-shell]");
const noteTabEditorShell = noteTabEditor.closest<HTMLElement>("[data-editor-shell]");
const epubNotesEditorShell = epubNotesEditor.closest<HTMLElement>("[data-editor-shell]");

function editorOverlayParts(ta: HTMLTextAreaElement): EditorOverlayParts | null {
  const shell = ta.closest<HTMLElement>("[data-editor-shell]");
  if (!shell) return null;
  const area = ta.closest<HTMLElement>(".md-editor-area") ?? shell;
  const mirror = shell.querySelector<HTMLElement>(".md-editor-mirror");
  const mirrorContent = shell.querySelector<HTMLElement>(".md-editor-mirror-content");
  const gutter = shell.querySelector<HTMLElement>(".md-editor-gutter");
  const gutterContent = shell.querySelector<HTMLElement>(".md-editor-gutter-content");
  if (!mirror || !mirrorContent || !gutter || !gutterContent) return null;
  const cursorLine = shell.querySelector<HTMLElement>(".md-cursor-line");
  const caret = shell.querySelector<HTMLElement>(".md-caret");
  const selection = shell.querySelector<HTMLElement>(".md-selection");
  return { shell, area, mirror, mirrorContent, gutter, gutterContent, cursorLine, caret, selection };
}

function caretLineIndex(ta: HTMLTextAreaElement): number {
  const pos = ta.selectionStart ?? 0;
  let line = 0;
  const value = ta.value;
  const end = Math.min(pos, value.length);
  for (let i = 0; i < end; i++) {
    if (value.charCodeAt(i) === 10) line++;
  }
  return line;
}

/** 根据镜像行位置与滚动偏移，在光标所在行绘制浅灰色边框 */
function updateCursorLineOverlay(ta: HTMLTextAreaElement): void {
  const parts = editorOverlayParts(ta);
  if (!parts) return;
  const cursorLine = parts.cursorLine;
  if (!cursorLine) return;
  if (
    !markdownShowCursorLine ||
    ta.getClientRects().length === 0 ||
    ta.clientWidth <= 0 ||
    ta.clientHeight <= 0
  ) {
    cursorLine.hidden = true;
    return;
  }
  const lineEl = parts.mirrorContent.children[caretLineIndex(ta)] as HTMLElement | undefined;
  if (!lineEl) {
    cursorLine.hidden = true;
    return;
  }
  const cs = getComputedStyle(ta);
  const padTop = parseFloat(cs.paddingTop) || 0;
  const padBottom = parseFloat(cs.paddingBottom) || 0;
  const taRect = ta.getBoundingClientRect();
  const areaRect = parts.area.getBoundingClientRect();
  const lineRect = lineEl.getBoundingClientRect();
  const visibleTop = taRect.top + padTop;
  const visibleBottom = taRect.bottom - padBottom;
  const top = Math.max(lineRect.top, visibleTop);
  const bottom = Math.min(lineRect.bottom, visibleBottom);
  if (bottom <= top || lineRect.width <= 0) {
    cursorLine.hidden = true;
    return;
  }
  cursorLine.hidden = false;
  cursorLine.style.left = `${lineRect.left - areaRect.left}px`;
  cursorLine.style.top = `${top - areaRect.top}px`;
  cursorLine.style.width = `${lineRect.width}px`;
  cursorLine.style.height = `${bottom - top}px`;
}

function caretOffsetInfo(ta: HTMLTextAreaElement): { lineIndex: number; offsetInLine: number } {
  const value = ta.value;
  const rawPos =
    ta.selectionDirection === "backward" ? ta.selectionStart : ta.selectionEnd;
  const pos = Math.min(Math.max(rawPos ?? 0, 0), value.length);
  let lineIndex = 0;
  let lineStart = 0;
  for (let i = 0; i < pos; i++) {
    if (value.charCodeAt(i) === 10) {
      lineIndex++;
      lineStart = i + 1;
    }
  }
  return { lineIndex, offsetInLine: pos - lineStart };
}

interface CaretBox {
  left: number;
  top: number;
}

/**
 * 直接测量镜像行中字符的布局矩形来定位光标，避免插入探针节点导致换行位置变化。
 * 光标位于偏移处字符的左侧（行尾时位于最后一个字符右侧）。
 */
function measureCaretBox(
  lineEl: HTMLElement,
  offset: number,
  lineHeight: number,
  pointerY?: number,
): CaretBox | null {
  interface Part {
    kind: "text" | "atom";
    node: Text | HTMLElement;
    start: number;
    len: number;
  }
  const parts: Part[] = [];
  let total = 0;
  const collect = (parent: Node): void => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const tn = child as Text;
        const len = tn.data.length;
        if (len > 0) {
          parts.push({ kind: "text", node: tn, start: total, len });
          total += len;
        }
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        if (el.classList.contains("ed-ws-newline")) continue;
        if (el.classList.contains("ed-ws-space") || el.classList.contains("ed-ws-tab")) {
          parts.push({ kind: "atom", node: el, start: total, len: 1 });
          total += 1;
        } else {
          collect(el);
        }
      }
    }
  };
  collect(lineEl);
  const lineRect = lineEl.getBoundingClientRect();
  const rowTopOf = (rect: DOMRect): number => {
    if (!lineHeight) return rect.top;
    const rowIndex = Math.max(0, Math.round((rect.top - lineRect.top) / lineHeight));
    return lineRect.top + rowIndex * lineHeight;
  };
  const rectAt = (index: number): DOMRect | null => {
    for (const part of parts) {
      if (index >= part.start && index < part.start + part.len) {
        if (part.kind === "atom") return (part.node as HTMLElement).getBoundingClientRect();
        const range = document.createRange();
        const local = index - part.start;
        range.setStart(part.node, local);
        range.setEnd(part.node, local + 1);
        return range.getBoundingClientRect();
      }
    }
    return null;
  };
  if (total === 0) {
    return { left: lineRect.left, top: lineRect.top };
  }
  const clamped = Math.min(Math.max(0, offset), total);
  if (clamped < total) {
    const rect = rectAt(clamped);
    if (!rect) {
      const last = parts[parts.length - 1];
      const lastRect = rectAt(last.start + last.len - 1);
      return lastRect
        ? { left: lastRect.right, top: rowTopOf(lastRect) }
        : { left: lineRect.left, top: lineRect.top };
    }
    const currTop = rowTopOf(rect);
    // 软换行边界处光标既可显示在上一行行尾，也可显示在下一行行首；
    // 鼠标点击时按点击所在行选择，键盘移动时默认落在下一行行首。
    if (clamped > 0) {
      const prevRect = rectAt(clamped - 1);
      if (prevRect) {
        const prevTop = rowTopOf(prevRect);
        if (Math.abs(currTop - prevTop) > lineHeight * 0.5) {
          if (typeof pointerY === "number") {
            const clickRow = Math.floor((pointerY - lineRect.top) / lineHeight);
            const prevRow = Math.round((prevTop - lineRect.top) / lineHeight);
            const currRow = Math.round((currTop - lineRect.top) / lineHeight);
            if (Math.abs(clickRow - prevRow) < Math.abs(clickRow - currRow)) {
              return { left: prevRect.right, top: prevTop };
            }
          }
        }
      }
    }
    return { left: rect.left, top: currTop };
  }
  const last = parts[parts.length - 1];
  const lastRect = rectAt(last.start + last.len - 1);
  if (!lastRect) return { left: lineRect.left, top: lineRect.top };
  return { left: lastRect.right, top: rowTopOf(lastRect) };
}

interface MirrorLinePart {
  kind: "text" | "atom";
  node: Text | HTMLElement;
  start: number;
  len: number;
}

/** 收集镜像行内的文本节点与空白原子节点，用于把字符偏移映射到 DOM 位置 */
function collectMirrorLineParts(lineEl: HTMLElement): { parts: MirrorLinePart[]; total: number } {
  const parts: MirrorLinePart[] = [];
  let total = 0;
  const collect = (parent: Node): void => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const tn = child as Text;
        const len = tn.data.length;
        if (len > 0) {
          parts.push({ kind: "text", node: tn, start: total, len });
          total += len;
        }
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        if (el.classList.contains("ed-ws-newline")) continue;
        if (el.classList.contains("ed-ws-space") || el.classList.contains("ed-ws-tab")) {
          parts.push({ kind: "atom", node: el, start: total, len: 1 });
          total += 1;
        } else {
          collect(el);
        }
      }
    }
  };
  collect(lineEl);
  return { parts, total };
}

/** 行内字符偏移转换为镜像 DOM 边界；end=true 时取该偏移对应的结束边界 */
function mirrorBoundaryAt(
  parts: MirrorLinePart[],
  offset: number,
  end: boolean,
): { node: Node; offset: number } | null {
  const target = end ? offset - 1 : offset;
  if (target < 0) return null;
  for (const part of parts) {
    if (target < part.start || target >= part.start + part.len) continue;
    if (part.kind === "text") {
      return { node: part.node, offset: offset - part.start };
    }
    const el = part.node as HTMLElement;
    const parent = el.parentNode;
    if (!parent) return null;
    const index = Array.prototype.indexOf.call(parent.childNodes, el);
    return { node: parent, offset: index + (end ? 1 : 0) };
  }
  return null;
}

/**
 * macOS / Linux（WebKit）下 textarea 原生选区高亮与文本行不对齐，
 * 改由镜像层字符矩形绘制选区，并在主题下用混合模式保留文字颜色。
 */
function updateSelectionOverlay(ta: HTMLTextAreaElement): void {
  const parts = editorOverlayParts(ta);
  if (!parts) return;
  const { selection: layer, mirrorContent, area } = parts;
  if (!layer) return;
  const clear = (): void => {
    if (!layer.hidden) layer.hidden = true;
    if (layer.childElementCount > 0) layer.replaceChildren();
  };
  if (!USE_CUSTOM_SELECTION) {
    clear();
    return;
  }
  const start = Math.min(ta.selectionStart ?? 0, ta.selectionEnd ?? 0);
  const end = Math.max(ta.selectionStart ?? 0, ta.selectionEnd ?? 0);
  if (
    document.activeElement !== ta ||
    end <= start ||
    ta.getClientRects().length === 0 ||
    ta.clientWidth <= 0 ||
    ta.clientHeight <= 0 ||
    mirrorContent.dataset.ready !== "1"
  ) {
    clear();
    return;
  }
  const lines = ta.value.split("\n");
  if (mirrorContent.children.length !== lines.length) {
    clear();
    return;
  }

  const cs = getComputedStyle(ta);
  const padTop = parseFloat(cs.paddingTop) || 0;
  const padBottom = parseFloat(cs.paddingBottom) || 0;
  const padLeft = parseFloat(cs.paddingLeft) || 0;
  const padRight = parseFloat(cs.paddingRight) || 0;
  const borderTop = parseFloat(cs.borderTopWidth) || 0;
  const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
  const fontSize = parseFloat(cs.fontSize) || 13;
  const areaRect = area.getBoundingClientRect();
  const clipLeft = ta.offsetLeft + borderLeft + padLeft;
  const clipTop = ta.offsetTop + borderTop + padTop;
  const clipRight = clipLeft + Math.max(0, ta.clientWidth - padLeft - padRight);
  const clipBottom = clipTop + Math.max(0, ta.clientHeight - padTop - padBottom);
  if (clipRight <= clipLeft || clipBottom <= clipTop) {
    clear();
    return;
  }

  const frag = document.createDocumentFragment();
  const addBox = (left: number, top: number, right: number, bottom: number): void => {
    const x1 = Math.max(left, clipLeft);
    const y1 = Math.max(top, clipTop);
    const x2 = Math.min(right, clipRight);
    const y2 = Math.min(bottom, clipBottom);
    if (x2 - x1 <= 0.2 || y2 - y1 <= 0.2) return;
    const box = document.createElement("div");
    box.className = "md-selection-box";
    box.style.left = `${x1}px`;
    box.style.top = `${y1}px`;
    box.style.width = `${x2 - x1}px`;
    box.style.height = `${y2 - y1}px`;
    frag.appendChild(box);
  };

  let lineStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i];
    const lineEnd = lineStart + lineText.length;
    const lineEl = mirrorContent.children[i] as HTMLElement;
    const { parts: lineParts, total } = collectMirrorLineParts(lineEl);
    const a = Math.max(start, lineStart) - lineStart;
    const b = Math.min(end, lineEnd) - lineStart;
    if (b > a && total > 0) {
      const startBoundary = mirrorBoundaryAt(lineParts, a, false);
      const endBoundary = mirrorBoundaryAt(lineParts, b, true);
      if (startBoundary && endBoundary) {
        try {
          const range = document.createRange();
          range.setStart(startBoundary.node, startBoundary.offset);
          range.setEnd(endBoundary.node, endBoundary.offset);
          for (const rect of Array.from(range.getClientRects())) {
            if (rect.width <= 0 || rect.height <= 0) continue;
            addBox(
              rect.left - areaRect.left,
              rect.top - areaRect.top,
              rect.right - areaRect.left,
              rect.bottom - areaRect.top,
            );
          }
        } catch {
          // 偏移与镜像不一致时跳过该行
        }
      }
    }
    // 选区包含行尾换行符时，在行末补一个小方块，保证空行也有选区提示
    if (i < lines.length - 1 && start <= lineEnd && lineEnd < end) {
      const lineRect = lineEl.getBoundingClientRect();
      let tailLeft = lineRect.left - areaRect.left;
      let tailTop = lineRect.top - areaRect.top;
      let tailBottom = lineRect.bottom - areaRect.top;
      if (total > 0) {
        const lastBoundary = mirrorBoundaryAt(lineParts, total, true);
        if (lastBoundary) {
          try {
            const range = document.createRange();
            range.setStart(lastBoundary.node, lastBoundary.offset);
            range.setEnd(lastBoundary.node, lastBoundary.offset);
            const rect = range.getBoundingClientRect();
            if (rect.height > 0) {
              tailLeft = rect.left - areaRect.left;
              tailTop = rect.top - areaRect.top;
              tailBottom = rect.bottom - areaRect.top;
            }
          } catch {
            // 保留整行矩形作为行尾位置
          }
        }
      }
      const width = Math.max(2, fontSize * 0.5);
      addBox(tailLeft, tailTop, tailLeft + width, tailBottom);
    }
    lineStart = lineEnd + 1;
  }

  layer.replaceChildren(frag);
  layer.hidden = layer.childElementCount === 0;
}

/** 绘制加粗的闪烁光标 */
function updateCaretOverlay(ta: HTMLTextAreaElement): void {
  const parts = editorOverlayParts(ta);
  if (!parts) return;
  const { caret, area, mirrorContent } = parts;
  if (!caret) return;
  const focused = document.activeElement === ta;
  const visible =
    ta.getClientRects().length > 0 && ta.clientWidth > 0 && ta.clientHeight > 0;
  if (!focused || !visible || mirrorContent.dataset.ready !== "1") {
    caret.hidden = true;
    return;
  }
  const { lineIndex, offsetInLine } = caretOffsetInfo(ta);
  const lineEl = mirrorContent.children[lineIndex] as HTMLElement | undefined;
  if (!lineEl) {
    caret.hidden = true;
    return;
  }
  const cs = getComputedStyle(ta);
  const padTop = parseFloat(cs.paddingTop) || 0;
  const padBottom = parseFloat(cs.paddingBottom) || 0;
  const lineHeightPx =
    parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 13) * markdownLineHeight;
  const taRect = ta.getBoundingClientRect();
  const areaRect = area.getBoundingClientRect();
  const visibleTop = taRect.top + padTop;
  const visibleBottom = taRect.bottom - padBottom;

  const hintContentY = pointerClickYs.get(ta);
  const pointerY = hintContentY === undefined ? undefined : hintContentY - ta.scrollTop;
  const box = measureCaretBox(lineEl, offsetInLine, lineHeightPx, pointerY);
  if (!box) {
    caret.hidden = true;
  } else {
    const top = Math.max(box.top, visibleTop);
    const bottom = Math.min(box.top + lineHeightPx, visibleBottom);
    if (bottom <= top) {
      caret.hidden = true;
    } else {
      caret.hidden = false;
      caret.style.left = `${box.left - areaRect.left}px`;
      caret.style.top = `${top - areaRect.top}px`;
      caret.style.height = `${bottom - top}px`;
    }
  }
}

/** 逐逻辑行构建编辑区镜像（空白标记）与行号文本，保证换行行号对齐 */
function renderEditorMirror(
  ta: HTMLTextAreaElement,
  mirrorContent: HTMLElement,
  gutterContent: HTMLElement,
): void {
  const lines = ta.value.split("\n");
  const useWhitespace = markdownShowWhitespace;
  const useNumbers = markdownShowLineNumbers;
  const mirrorFrag = document.createDocumentFragment();
  const gutterFrag = document.createDocumentFragment();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineEl = document.createElement("div");
    lineEl.className = "ed-line";
    if (useWhitespace) {
      let buffer = "";
      const flush = (): void => {
        if (buffer) {
          lineEl.appendChild(document.createTextNode(buffer));
          buffer = "";
        }
      };
      for (const ch of line) {
        if (ch === " " || ch === "\t") {
          flush();
          const mark = document.createElement("span");
          mark.className = "ed-ws " + (ch === " " ? "ed-ws-space" : "ed-ws-tab");
          mark.textContent = ch;
          mark.setAttribute("aria-hidden", "true");
          lineEl.appendChild(mark);
        } else {
          buffer += ch;
        }
      }
      flush();
      if (i < lines.length - 1) {
        const nl = document.createElement("span");
        nl.className = "ed-ws-newline";
        nl.setAttribute("aria-hidden", "true");
        lineEl.appendChild(nl);
      }
    } else {
      lineEl.textContent = line;
    }
    mirrorFrag.appendChild(lineEl);

    if (useNumbers) {
      const num = document.createElement("div");
      num.className = "ed-gutter-line";
      num.textContent = String(i + 1);
      gutterFrag.appendChild(num);
    }
  }

  mirrorContent.replaceChildren(mirrorFrag);
  gutterContent.replaceChildren(gutterFrag);
}

/** 同步编辑区镜像/行号的位置、换行行高与滚动偏移 */
function layoutMarkdownEditorOverlay(ta: HTMLTextAreaElement, rebuild = false): void {
  const parts = editorOverlayParts(ta);
  if (!parts) return;
  const { mirror, mirrorContent, gutter, gutterContent } = parts;
  if (ta.getClientRects().length === 0 || ta.clientWidth <= 0) return;

  const active =
    markdownShowWhitespace ||
    markdownShowLineNumbers ||
    markdownShowCursorLine ||
    document.activeElement === ta;
  if (!active) {
    mirrorContent.replaceChildren();
    gutterContent.replaceChildren();
    mirrorContent.dataset.ready = "";
    if (parts.cursorLine) parts.cursorLine.hidden = true;
    if (parts.caret) parts.caret.hidden = true;
    if (parts.selection) {
      parts.selection.replaceChildren();
      parts.selection.hidden = true;
    }
    return;
  }
  if (rebuild || mirrorContent.dataset.ready !== "1") {
    renderEditorMirror(ta, mirrorContent, gutterContent);
    mirrorContent.dataset.ready = "1";
  }

  const cs = getComputedStyle(ta);
  const padTop = parseFloat(cs.paddingTop) || 0;
  const padBottom = parseFloat(cs.paddingBottom) || 0;
  const padLeft = parseFloat(cs.paddingLeft) || 0;
  const padRight = parseFloat(cs.paddingRight) || 0;
  const borderTop = parseFloat(cs.borderTopWidth) || 0;
  const borderBottom = parseFloat(cs.borderBottomWidth) || 0;
  const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
  const borderRight = parseFloat(cs.borderRightWidth) || 0;
  // clientWidth 会取整，分数宽度（如分屏 711.5px）下会与 textarea 实际换行宽度不一致，导致镜像换行偏移
  const taRect = ta.getBoundingClientRect();
  const areaRect = parts.area.getBoundingClientRect();
  const offsetLeft = taRect.left - areaRect.left;
  const offsetTop = taRect.top - areaRect.top;
  const contentWidth = Math.max(0, taRect.width - borderLeft - borderRight - padLeft - padRight);
  const contentHeight = Math.max(0, taRect.height - borderTop - borderBottom - padTop - padBottom);

  mirror.style.left = `${offsetLeft + borderLeft + padLeft}px`;
  mirror.style.top = `${offsetTop + borderTop + padTop}px`;
  mirror.style.width = `${contentWidth}px`;
  mirror.style.height = `${contentHeight}px`;

  gutter.style.left = `${offsetLeft + borderLeft}px`;
  gutter.style.top = `${offsetTop + borderTop}px`;
  gutter.style.height = `${Math.max(0, taRect.height - borderTop - borderBottom)}px`;
  gutterContent.style.paddingTop = `${padTop}px`;
  gutterContent.style.paddingBottom = `${padBottom}px`;

  const lineEls = mirrorContent.children;
  const numEls = gutterContent.children;
  for (let i = 0; i < lineEls.length; i++) {
    const lineEl = lineEls[i] as HTMLElement;
    const numEl = numEls[i] as HTMLElement | undefined;
    if (numEl) numEl.style.height = `${lineEl.getBoundingClientRect().height}px`;
  }

  mirrorContent.style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
  gutterContent.style.transform = `translateY(${-ta.scrollTop}px)`;
  updateCursorLineOverlay(ta);
  updateCaretOverlay(ta);
  updateSelectionOverlay(ta);
}

function refreshAllMarkdownEditorOverlays(rebuild = true): void {
  for (const ta of MARKDOWN_EDITORS) layoutMarkdownEditorOverlay(ta, rebuild);
}

const editorOverlayObserver = new ResizeObserver((entries) => {
  for (const entry of entries) {
    const ta = entry.target as HTMLTextAreaElement;
    layoutMarkdownEditorOverlay(ta, false);
  }
});
for (const ta of MARKDOWN_EDITORS) {
  ta.addEventListener("mousedown", (e) => {
    pointerClickYs.set(ta, e.clientY + ta.scrollTop);
  });
  ta.addEventListener("keydown", () => {
    pointerClickYs.delete(ta);
  });
  ta.addEventListener("input", () => {
    pointerClickYs.delete(ta);
    layoutMarkdownEditorOverlay(ta, true);
    updateMarkdownStatusLine(ta);
  });
  ta.addEventListener("keyup", () => {
    updateCursorLineOverlay(ta);
    updateCaretOverlay(ta);
    updateSelectionOverlay(ta);
    updateMarkdownStatusLine(ta);
  });
  ta.addEventListener("click", () => {
    updateCursorLineOverlay(ta);
    updateCaretOverlay(ta);
    updateSelectionOverlay(ta);
    updateMarkdownStatusLine(ta);
  });
  ta.addEventListener("mouseup", () => {
    updateSelectionOverlay(ta);
  });
  ta.addEventListener("select", () => {
    updateCursorLineOverlay(ta);
    updateCaretOverlay(ta);
    updateSelectionOverlay(ta);
    updateMarkdownStatusLine(ta);
  });
  ta.addEventListener("focus", () => {
    layoutMarkdownEditorOverlay(ta, false);
    updateMarkdownStatusLine(ta);
  });
  ta.addEventListener("blur", () => {
    pointerClickYs.delete(ta);
    layoutMarkdownEditorOverlay(ta, false);
    const parts = editorOverlayParts(ta);
    if (parts?.caret) parts.caret.hidden = true;
    if (parts?.selection) {
      parts.selection.replaceChildren();
      parts.selection.hidden = true;
    }
  });
  ta.addEventListener("scroll", () => {
    const parts = editorOverlayParts(ta);
    if (!parts) return;
    parts.mirrorContent.style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
    parts.gutterContent.style.transform = `translateY(${-ta.scrollTop}px)`;
    updateCursorLineOverlay(ta);
    updateCaretOverlay(ta);
    updateSelectionOverlay(ta);
  });
  editorOverlayObserver.observe(ta);
}
document.addEventListener("selectionchange", () => {
  const active = document.activeElement;
  if (active instanceof HTMLTextAreaElement && MARKDOWN_EDITORS.includes(active)) {
    updateCursorLineOverlay(active);
    updateCaretOverlay(active);
    updateSelectionOverlay(active);
    updateMarkdownStatusLine(active);
  }
});

/**
 * 左右排列的 Markdown（独立笔记标签 / 上下分屏时宽面板）默认预览在左、编辑在右；
 * 上下排列的 Markdown（左右分屏时的侧栏窄面板）默认编辑在上、预览在下。
 * noteOrderFlipped 表示用户点击“交换位置”后与上述默认顺序相反。
 */
function noteLayoutIsHorizontal(el: HTMLElement): boolean {
  if (el.classList.contains("note-workspace-body")) return true;
  return !!el.closest(".workspace")?.classList.contains("panel-bottom");
}

function noteSwappedFor(horizontal: boolean): boolean {
  return horizontal ? !noteOrderFlipped : noteOrderFlipped;
}

function applyNoteTabSplit(ratio: number): void {
  noteTabSplitRatio = Math.min(0.82, Math.max(0.18, ratio));
  if (notePreviewHidden) {
    if (noteTabEditorShell) noteTabEditorShell.style.flex = "1 1 0";
    noteTabPreview.style.flex = "0 0 0";
    return;
  }
  // ratio 为从窗口起始边算起的第一栏占比；默认左右布局第一栏是预览区
  const editorRatio = noteSwappedFor(true) ? 1 - noteTabSplitRatio : noteTabSplitRatio;
  if (noteTabEditorShell) noteTabEditorShell.style.flex = `${editorRatio} 1 0`;
  noteTabPreview.style.flex = `${1 - editorRatio} 1 0`;
}
const savedNoteTabSplit = Number(localStorage.getItem("pdfnote:noteTabSplit"));
applyNoteTabSplit(Number.isFinite(savedNoteTabSplit) && savedNoteTabSplit > 0 ? savedNoteTabSplit : 0.5);

$("note-tab-splitter").addEventListener("mousedown", (e) => {
  e.preventDefault();
  const body = document.querySelector<HTMLElement>(".note-workspace-body");
  if (!body) return;
  const rect = body.getBoundingClientRect();
  document.body.classList.add("resizing");
  const onMove = (ev: MouseEvent): void => {
    const ratio = Math.min(0.82, Math.max(0.18, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    applyNoteTabSplit(ratio);
    localStorage.setItem("pdfnote:noteTabSplit", String(ratio));
  };
  const onUp = (): void => {
    document.body.classList.remove("resizing");
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
});

function applyNotesSplit(ratio: number): void {
  notesSplitRatio = Math.min(0.82, Math.max(0.18, ratio));
  const horizontal = panelOrientation === "vertical";
  const editorRatio = noteSwappedFor(horizontal) ? 1 - notesSplitRatio : notesSplitRatio;
  for (const [preview, shell] of [
    [annPreview, annEditorShell],
    [epubNotesPreview, epubNotesEditorShell],
  ] as [HTMLElement, HTMLElement | null][]) {
    if (!shell) continue;
    if (notePreviewHidden) {
      shell.style.flex = "1 1 0";
      preview.style.flex = "0 0 0";
      continue;
    }
    shell.style.flex = `${editorRatio} 1 0`;
    preview.style.flex = `${1 - editorRatio} 1 0`;
  }
}
const savedNotesSplit = Number(localStorage.getItem("pdfnote:notesSplit"));
applyNotesSplit(Number.isFinite(savedNotesSplit) && savedNotesSplit > 0 ? savedNotesSplit : 0.5);

function attachNotesSplitter(splitterEl: HTMLElement): void {
  splitterEl.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const live = splitterEl.closest<HTMLElement>(".notes-live");
    if (!live) return;
    const rect = live.getBoundingClientRect();
    // 上下分屏（面板在文件下方）时，面板宽而矮，Markdown 编辑/预览改为左右排列，分隔条横向拖动
    const horizontal = panelOrientation === "vertical";
    document.body.classList.add(horizontal ? "resizing" : "resizing-y");
    const onMove = (ev: MouseEvent): void => {
      const ratio = horizontal
        ? (ev.clientX - rect.left) / Math.max(1, rect.width)
        : (ev.clientY - rect.top) / Math.max(1, rect.height);
      applyNotesSplit(ratio);
      localStorage.setItem("pdfnote:notesSplit", String(Math.min(0.82, Math.max(0.18, ratio))));
    };
    const onUp = (): void => {
      document.body.classList.remove(horizontal ? "resizing" : "resizing-y");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}
attachNotesSplitter($("notes-split"));
attachNotesSplitter($("epub-notes-split"));

function applyNoteOrder(): void {
  for (const el of document.querySelectorAll<HTMLElement>(".notes-live, .note-workspace-body")) {
    el.classList.toggle("swapped", noteSwappedFor(noteLayoutIsHorizontal(el)));
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".note-swap-btn")) {
    btn.classList.toggle("active", noteOrderFlipped);
    btn.setAttribute("aria-pressed", noteOrderFlipped ? "true" : "false");
    btn.title = noteOrderFlipped ? t("notes.swapRestoreTitle") : t("notes.swapTitle");
  }
  applyNoteTabSplit(noteTabSplitRatio);
  applyNotesSplit(notesSplitRatio);
}
noteOrderReady = true;
applyNoteOrder();
for (const btn of document.querySelectorAll<HTMLButtonElement>(".note-swap-btn")) {
  btn.addEventListener("click", () => {
    noteOrderFlipped = !noteOrderFlipped;
    localStorage.setItem(NOTE_ORDER_KEY, noteOrderFlipped ? "1" : "0");
    applyNoteOrder();
  });
}

function applyNotePreviewVisibility(): void {
  for (const el of document.querySelectorAll<HTMLElement>(".notes-live, .note-workspace-body")) {
    el.classList.toggle("preview-hidden", notePreviewHidden);
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".note-preview-btn")) {
    btn.classList.toggle("active", notePreviewHidden);
    btn.textContent = notePreviewHidden ? t("notes.showPreview") : t("notes.hidePreview");
    btn.title = notePreviewHidden
      ? t("notes.showPreviewTitle")
      : t("notes.hidePreviewTitle");
  }
  applyNoteTabSplit(noteTabSplitRatio);
  applyNotesSplit(notesSplitRatio);
}
applyNotePreviewVisibility();
for (const btn of document.querySelectorAll<HTMLButtonElement>(".note-preview-btn")) {
  btn.addEventListener("click", () => {
    notePreviewHidden = !notePreviewHidden;
    localStorage.setItem(NOTE_PREVIEW_KEY, notePreviewHidden ? "1" : "0");
    applyNotePreviewVisibility();
  });
}

function applyMarkdownWhitespace(): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".note-whitespace-btn")) {
    btn.classList.toggle("active", markdownShowWhitespace);
    btn.setAttribute("aria-pressed", markdownShowWhitespace ? "true" : "false");
    btn.title = markdownShowWhitespace
      ? t("notes.whitespaceHideTitle")
      : t("notes.whitespaceShowTitle");
  }
  for (const shell of document.querySelectorAll<HTMLElement>("[data-editor-shell]")) {
    shell.classList.toggle("whitespace-on", markdownShowWhitespace);
  }
  renderNotesPreview();
  renderEpubNotesPreview();
  renderNoteTabPreview();
  refreshAllMarkdownEditorOverlays(true);
}
applyMarkdownWhitespace();
for (const btn of document.querySelectorAll<HTMLButtonElement>(".note-whitespace-btn")) {
  btn.addEventListener("click", () => {
    markdownShowWhitespace = !markdownShowWhitespace;
    localStorage.setItem(NOTE_WHITESPACE_KEY, markdownShowWhitespace ? "1" : "0");
    applyMarkdownWhitespace();
  });
}

function applyMarkdownLineNumbers(): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".note-line-numbers-btn")) {
    btn.classList.toggle("active", markdownShowLineNumbers);
    btn.setAttribute("aria-pressed", markdownShowLineNumbers ? "true" : "false");
    btn.title = markdownShowLineNumbers
      ? t("notes.lineNumbersHideTitle")
      : t("notes.lineNumbersShowTitle");
  }
  for (const shell of document.querySelectorAll<HTMLElement>("[data-editor-shell]")) {
    shell.classList.toggle("line-numbers-on", markdownShowLineNumbers);
  }
  refreshAllMarkdownEditorOverlays(true);
}
applyMarkdownLineNumbers();
for (const btn of document.querySelectorAll<HTMLButtonElement>(".note-line-numbers-btn")) {
  btn.addEventListener("click", () => {
    markdownShowLineNumbers = !markdownShowLineNumbers;
    localStorage.setItem(NOTE_LINE_NUMBERS_KEY, markdownShowLineNumbers ? "1" : "0");
    applyMarkdownLineNumbers();
  });
}

function applyMarkdownLineHeight(value: number): void {
  const clamped = Math.min(2.5, Math.max(1, Number.isFinite(value) ? value : 1.7));
  markdownLineHeight = Math.round(clamped * 10) / 10;
  document.documentElement.style.setProperty("--note-line-height", String(markdownLineHeight));
  for (const input of document.querySelectorAll<HTMLInputElement>(".note-line-height-range")) {
    input.value = String(markdownLineHeight);
  }
  for (const el of document.querySelectorAll<HTMLElement>(".note-line-height-value")) {
    el.textContent = `${markdownLineHeight.toFixed(1)}x`;
  }
  localStorage.setItem(NOTE_LINE_HEIGHT_KEY, String(markdownLineHeight));
  refreshAllMarkdownEditorOverlays(true);
}
applyMarkdownLineHeight(markdownLineHeight);
for (const input of document.querySelectorAll<HTMLInputElement>(".note-line-height-range")) {
  input.addEventListener("input", () => applyMarkdownLineHeight(Number(input.value)));
}

function applyMarkdownCursorLine(): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".note-cursor-line-btn")) {
    btn.classList.toggle("active", markdownShowCursorLine);
    btn.setAttribute("aria-pressed", markdownShowCursorLine ? "true" : "false");
    btn.title = markdownShowCursorLine
      ? t("notes.cursorLineHideTitle")
      : t("notes.cursorLineShowTitle");
  }
  refreshAllMarkdownEditorOverlays(true);
}
applyMarkdownCursorLine();
for (const btn of document.querySelectorAll<HTMLButtonElement>(".note-cursor-line-btn")) {
  btn.addEventListener("click", () => {
    markdownShowCursorLine = !markdownShowCursorLine;
    localStorage.setItem(NOTE_CURSOR_LINE_KEY, markdownShowCursorLine ? "1" : "0");
    applyMarkdownCursorLine();
  });
}

/* ---------------- 目录（PDF 书签 / EPUB 目录） ---------------- */

function closeTocPopover(): void {
  const popover = document.getElementById("toc-popover");
  if (popover) popover.hidden = true;
}

function scrollEpubToTocEntry(entry: EpubTocItem): void {
  if (!activeEpubTab()) return;
  const section = $("epub-content").querySelector<HTMLElement>(
    `.epub-chapter[data-index="${entry.chapter}"]`,
  );
  if (!section) return;
  let target: HTMLElement = section;
  if (entry.anchor) {
    const anchorEl =
      section.querySelector<HTMLElement>(`#${CSS.escape(entry.anchor)}`) ??
      $("epub-content").querySelector<HTMLElement>(`#${CSS.escape(entry.anchor)}`);
    if (anchorEl) target = anchorEl;
  }
  target.scrollIntoView({ block: "start", behavior: "smooth" });
}

const tocSearchInput = $<HTMLInputElement>("toc-search");

/** 按搜索框内容过滤目录条目 */
function filterTocList(): void {
  const query = tocSearchInput.value.trim().toLowerCase();
  const items = Array.from($("toc-list").querySelectorAll<HTMLElement>(".toc-item"));
  let visible = 0;
  for (const item of items) {
    const match = !query || (item.textContent ?? "").toLowerCase().includes(query);
    item.hidden = !match;
    if (match) visible++;
  }
  const noMatch = $("toc-nomatch");
  noMatch.textContent = t("toc.searchEmpty");
  noMatch.hidden = !(items.length > 0 && query.length > 0 && visible === 0);
}

tocSearchInput.addEventListener("input", filterTocList);

async function openTocPopover(): Promise<void> {
  const pdfTab = activePdfTab();
  const epubTab = activeEpubTab();
  if (!pdfTab && !epubTab) return;
  hideContextMenu();
  const titleEl = document.querySelector<HTMLElement>(".toc-title");
  const list = $("toc-list");
  list.innerHTML = "";
  tocSearchInput.value = "";
  if (pdfTab) {
    if (titleEl) titleEl.textContent = t("toc.pdfTitle");
    const entries = await viewer.getOutline();
    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "toc-empty";
      empty.textContent = t("toc.pdfEmpty");
      list.appendChild(empty);
    } else {
      for (const entry of entries) {
        const btn = document.createElement("button");
        btn.className = "toc-item";
        btn.style.paddingLeft = `${12 + entry.level * 16}px`;
        btn.textContent = entry.title;
        btn.title = t("toc.pageTitle", { page: entry.page });
        btn.addEventListener("click", () => {
          closeTocPopover();
          viewer.scrollToPage(entry.page);
        });
        list.appendChild(btn);
      }
    }
  } else if (epubTab) {
    if (titleEl) titleEl.textContent = t("toc.epubTitle");
    if (epubTab.toc.length === 0) {
      const empty = document.createElement("div");
      empty.className = "toc-empty";
      empty.textContent = t("toc.epubEmpty");
      list.appendChild(empty);
    } else {
      for (const entry of epubTab.toc) {
        const btn = document.createElement("button");
        btn.className = "toc-item";
        btn.textContent = entry.label;
        btn.title = entry.label;
        btn.addEventListener("click", () => {
          closeTocPopover();
          scrollEpubToTocEntry(entry);
        });
        list.appendChild(btn);
      }
    }
  }
  $("toc-popover").hidden = false;
  $("toc-list").scrollTop = 0;
  filterTocList();
}

$("btn-toc").addEventListener("click", () => {
  if ($("toc-popover").hidden) void openTocPopover();
  else closeTocPopover();
});
$("toc-close").addEventListener("click", closeTocPopover);
document.addEventListener(
  "mousedown",
  (e) => {
    if ($("toc-popover").hidden) return;
    const target = e.target as Node;
    if (!$("toc-popover").contains(target) && !$("btn-toc").contains(target)) {
      closeTocPopover();
    }
  },
  true,
);
window.addEventListener("blur", closeTocPopover);

/* ---------------- EPUB 页面工具栏显隐 ---------------- */

const EPUB_TOOLBAR_KEY = "pdfnote:epubToolbarHidden";
let epubToolbarHidden = localStorage.getItem(EPUB_TOOLBAR_KEY) === "1";

function applyEpubToolbarVisibility(): void {
  epubWorkspace.classList.toggle("epub-toolbar-hidden", epubToolbarHidden);
  const btn = $("btn-toggle-epub-toolbar");
  btn.textContent = epubToolbarHidden ? t("epub.toolbarShow") : t("epub.toolbarHide");
  btn.title = epubToolbarHidden
    ? t("epub.toolbarShowTitle")
    : t("epub.toolbarHideTitle");
}
applyEpubToolbarVisibility();
$("btn-toggle-epub-toolbar").addEventListener("click", () => {
  epubToolbarHidden = !epubToolbarHidden;
  localStorage.setItem(EPUB_TOOLBAR_KEY, epubToolbarHidden ? "1" : "0");
  applyEpubToolbarVisibility();
});

/* ---------------- Markdown 工具栏显隐 ---------------- */

const MD_TOOLBAR_KEY = "pdfnote:markdownToolbarHidden";
let markdownToolbarHidden = localStorage.getItem(MD_TOOLBAR_KEY) === "1";

function applyMarkdownToolbarVisibility(): void {
  $("app").classList.toggle("md-toolbar-hidden", markdownToolbarHidden);
  const btn = $("btn-toggle-md-toolbar");
  btn.textContent = markdownToolbarHidden ? t("status.mdToolbarShow") : t("status.mdToolbarHide");
  btn.title = markdownToolbarHidden
    ? t("status.mdToolbarShowTitle")
    : t("status.mdToolbarHideTitle");
}
applyMarkdownToolbarVisibility();
$("btn-toggle-md-toolbar").addEventListener("click", () => {
  markdownToolbarHidden = !markdownToolbarHidden;
  localStorage.setItem(MD_TOOLBAR_KEY, markdownToolbarHidden ? "1" : "0");
  applyMarkdownToolbarVisibility();
  refreshAllMarkdownEditorOverlays(true);
});

/* ---------------- 批注工具栏显隐 ---------------- */

const ANN_TOOLBAR_KEY = "pdfnote:annToolbarHidden";
let annToolbarHidden = localStorage.getItem(ANN_TOOLBAR_KEY) === "1";

function applyAnnToolbarVisibility(): void {
  $("app").classList.toggle("ann-toolbar-hidden", annToolbarHidden);
  const btn = $("btn-toggle-ann-toolbar");
  btn.textContent = annToolbarHidden ? t("status.annToolbarShow") : t("status.annToolbarHide");
  btn.title = annToolbarHidden
    ? t("status.annToolbarShowTitle")
    : t("status.annToolbarHideTitle");
}
applyAnnToolbarVisibility();
$("btn-toggle-ann-toolbar").addEventListener("click", () => {
  annToolbarHidden = !annToolbarHidden;
  localStorage.setItem(ANN_TOOLBAR_KEY, annToolbarHidden ? "1" : "0");
  applyAnnToolbarVisibility();
});

/* ---------------- 关于 ---------------- */

/* ---------------- 确认弹窗 ---------------- */

let confirmResolver: ((ok: boolean) => void) | null = null;

function openConfirmDialog(title: string, message: string, confirmText: string): Promise<boolean> {
  if (confirmResolver) {
    const prev = confirmResolver;
    confirmResolver = null;
    prev(false);
  }
  $("confirm-title").textContent = title;
  $("confirm-message").textContent = message;
  $("confirm-delete").textContent = confirmText;
  $("confirm-overlay").hidden = false;
  $("confirm-cancel").focus();
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function closeConfirmDialog(ok: boolean): void {
  const overlay = $("confirm-overlay");
  if (overlay.hidden) return;
  overlay.hidden = true;
  const resolver = confirmResolver;
  confirmResolver = null;
  resolver?.(ok);
}

$("confirm-cancel").addEventListener("click", () => closeConfirmDialog(false));
$("confirm-delete").addEventListener("click", () => closeConfirmDialog(true));
$("confirm-overlay").addEventListener("mousedown", (e) => {
  if (e.target === $("confirm-overlay")) closeConfirmDialog(false);
});

/* ---------------- 设置面板 ---------------- */

const STARTUP_MODE_KEY = "pdfnote:startupMode";

function getStartupMode(): "empty" | "restore" {
  try {
    return localStorage.getItem(STARTUP_MODE_KEY) === "empty" ? "empty" : "restore";
  } catch {
    return "restore";
  }
}

function applyStartupModeButtons(): void {
  const mode = getStartupMode();
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-startup-mode]")) {
    const active = btn.dataset.startupMode === mode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  }
}

function setStartupMode(mode: "empty" | "restore"): void {
  try {
    localStorage.setItem(STARTUP_MODE_KEY, mode);
  } catch {
    // 忽略存储失败
  }
  applyStartupModeButtons();
}

for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-startup-mode]")) {
  btn.addEventListener("click", () => {
    setStartupMode(btn.dataset.startupMode === "empty" ? "empty" : "restore");
  });
}
applyStartupModeButtons();

/* ---------------- 界面与文档主题 ---------------- */

type ThemeName = "light" | "eye" | "dark";
const THEME_KEY = "pdfnote:theme";

function getTheme(): ThemeName {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "eye" || value === "dark" ? value : "light";
  } catch {
    return "light";
  }
}

function applyTheme(theme: ThemeName = getTheme()): void {
  const prev = (document.documentElement.dataset.theme as ThemeName | undefined) ?? "light";
  if (theme === "light") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-theme-option]")) {
    const active = btn.dataset.themeOption === theme;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  }
  // 绿豆沙色调直接写入 PDF canvas，主题切换时重绘已渲染页面
  if (prev !== theme && (prev === "eye" || theme === "eye")) viewer.refreshRenderedPages();
}

function setTheme(theme: ThemeName): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // 忽略存储失败
  }
  applyTheme(theme);
}

for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-theme-option]")) {
  btn.addEventListener("click", () => {
    const value = btn.dataset.themeOption;
    setTheme(value === "eye" || value === "dark" ? value : "light");
  });
}
applyTheme();

/* ---------------- 批注删除确认开关 ---------------- */

const toggleConfirmDelete = $<HTMLButtonElement>("toggle-confirm-delete");

function applyConfirmDeleteSwitch(): void {
  const enabled = isConfirmDeleteEnabled();
  toggleConfirmDelete.setAttribute("aria-checked", enabled ? "true" : "false");
  toggleConfirmDelete.classList.toggle("active", enabled);
}

toggleConfirmDelete.addEventListener("click", () => {
  const next = !isConfirmDeleteEnabled();
  try {
    localStorage.setItem(CONFIRM_DELETE_KEY, next ? "1" : "0");
  } catch {
    // 忽略存储失败
  }
  applyConfirmDeleteSwitch();
});
applyConfirmDeleteSwitch();

/* ---------------- 批注 / 笔记保存路径设置 ---------------- */

const annotationDirValue = $<HTMLDivElement>("settings-annotation-dir");
const notesDirValue = $<HTMLDivElement>("settings-notes-dir");

function renderSaveDirSettings(): void {
  const annotationDir = getAnnotationSaveDir();
  annotationDirValue.textContent = annotationDir || t("settings.dirDefault");
  annotationDirValue.title = annotationDir || t("settings.dirDefault");
  annotationDirValue.classList.toggle("is-default", !annotationDir);

  const notesDir = getNotesSaveDir();
  notesDirValue.textContent = notesDir || t("settings.dirDefault");
  notesDirValue.title = notesDir || t("settings.dirDefault");
  notesDirValue.classList.toggle("is-default", !notesDir);
}

async function chooseSaveDir(kind: "annotation" | "notes"): Promise<void> {
  try {
    const dir = await pickDirectory();
    if (!dir) return;
    if (kind === "annotation") {
      setAnnotationSaveDir(dir);
      toast(t("toast.annotationDirSet"));
    } else {
      setNotesSaveDir(dir);
      toast(t("toast.notesDirSet"));
    }
    renderSaveDirSettings();
  } catch (err) {
    toast(t("toast.openDialogFailed", { err: String(err) }));
  }
}

$("btn-pick-annotation-dir").addEventListener("click", () => void chooseSaveDir("annotation"));
$("btn-reset-annotation-dir").addEventListener("click", () => {
  setAnnotationSaveDir("");
  renderSaveDirSettings();
  toast(t("toast.annotationDirReset"));
});
$("btn-pick-notes-dir").addEventListener("click", () => void chooseSaveDir("notes"));
$("btn-reset-notes-dir").addEventListener("click", () => {
  setNotesSaveDir("");
  renderSaveDirSettings();
  toast(t("toast.notesDirReset"));
});
renderSaveDirSettings();

const settingsOverlay = $("settings-overlay");

function openSettings(): void {
  applyLanguageButton();
  applyStartupModeButtons();
  applyTheme();
  applyConfirmDeleteSwitch();
  renderSaveDirSettings();
  settingsOverlay.hidden = false;
}

function closeSettings(): void {
  settingsOverlay.hidden = true;
}

$("btn-settings").addEventListener("click", () => {
  if (settingsOverlay.hidden) openSettings();
  else closeSettings();
});
$("settings-close").addEventListener("click", closeSettings);
settingsOverlay.addEventListener("mousedown", (e) => {
  if (e.target === settingsOverlay) closeSettings();
});

function closeAbout(): void {
  $("about-overlay").hidden = true;
  openSettings();
}
$("btn-about").addEventListener("click", () => {
  closeSettings();
  $("about-overlay").hidden = false;
});
$("about-close").addEventListener("click", closeAbout);
$("about-close-x").addEventListener("click", closeAbout);
$("about-overlay").addEventListener("mousedown", (e) => {
  if (e.target === $("about-overlay")) closeAbout();
});

/* ---------------- 裁切边距 ---------------- */

function readCropInput(id: string): number {
  const value = Number($<HTMLInputElement>(id).value);
  return Number.isFinite(value) ? value : NaN;
}

function roundedMargins(m: Margins): Margins {
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  return { top: r2(m.top), right: r2(m.right), bottom: r2(m.bottom), left: r2(m.left) };
}

function getCropScope(): "all" | "page" {
  return document.querySelector<HTMLInputElement>('input[name="crop-scope"]:checked')?.value === "page"
    ? "page"
    : "all";
}

function populateCropForm(): void {
  const page = viewer.hasDocument ? viewer.getCurrentPage() : 1;
  const m = getMargins(page);
  $<HTMLInputElement>("crop-top").value = String(Math.round(m.top * 100) / 100);
  $<HTMLInputElement>("crop-right").value = String(Math.round(m.right * 100) / 100);
  $<HTMLInputElement>("crop-bottom").value = String(Math.round(m.bottom * 100) / 100);
  $<HTMLInputElement>("crop-left").value = String(Math.round(m.left * 100) / 100);
  $("crop-page-num").textContent = String(page);
  const all = document.querySelector<HTMLInputElement>('input[name="crop-scope"][value="all"]');
  if (all) all.checked = true;
}

$("btn-crop").addEventListener("click", () => {
  if (cropPopover.hidden) {
    populateCropForm();
    cropPopover.hidden = false;
  } else {
    cropPopover.hidden = true;
  }
});

document.addEventListener("mousedown", (e) => {
  if (cropPopover.hidden) return;
  const target = e.target as Node;
  if (!cropPopover.contains(target) && !$("btn-crop").contains(target)) {
    cropPopover.hidden = true;
  }
});

$("crop-apply").addEventListener("click", () => {
  if (!viewer.hasDocument || !activePdfTab()) {
    toast(t("toast.cropOpenPdfFirst"));
    return;
  }
  const values = roundedMargins({
    top: readCropInput("crop-top"),
    right: readCropInput("crop-right"),
    bottom: readCropInput("crop-bottom"),
    left: readCropInput("crop-left"),
  });
  if (Object.values(values).some((v) => !Number.isFinite(v) || v < 0)) {
    toast(t("toast.cropNonNegative"));
    return;
  }
  const page = viewer.getCurrentPage();
  const info = viewer.getPageInfo(page);
  if (info) {
    if (
      values.left + values.right >= info.width - 20 ||
      values.top + values.bottom >= info.height - 20
    ) {
      toast(t("toast.cropTooLarge"));
      return;
    }
  }
  const scope = getCropScope();
  if (scope === "all") {
    doc.crop.default = values;
    doc.crop.pages = {};
    toast(t("toast.cropAppliedAll"));
  } else {
    doc.crop.pages[String(page)] = values;
    toast(t("toast.cropAppliedPage", { page }));
  }
  scheduleAnnotationsSave();
  viewer.relayout();
  cropPopover.hidden = true;
});

$("crop-reset-page").addEventListener("click", () => {
  if (!viewer.hasDocument || !activePdfTab()) return;
  const page = viewer.getCurrentPage();
  delete doc.crop.pages[String(page)];
  scheduleAnnotationsSave();
  viewer.relayout();
  populateCropForm();
  toast(t("toast.cropResetPage", { page }));
});

$("crop-reset-all").addEventListener("click", () => {
  if (!viewer.hasDocument || !activePdfTab()) return;
  doc.crop = { default: emptyMargins(), pages: {} };
  scheduleAnnotationsSave();
  viewer.relayout();
  populateCropForm();
  toast(t("toast.cropResetAll"));
});

function handleCropRectDrawn(page: number, rect: AnnotationRect): void {
  const scope = pendingCrop?.scope ?? "page";
  pendingCrop = null;
  setTool("select");
  const info = viewer.getPageInfo(page);
  if (!info) return;
  if (rect.w < 20 || rect.h < 20) {
    toast(t("toast.cropRectTooSmall"));
    return;
  }
  const values = roundedMargins({
    left: Math.max(0, Math.min(info.width - 20, rect.x)),
    top: Math.max(0, Math.min(info.height - 20, rect.y)),
    right: Math.max(0, info.width - (rect.x + rect.w)),
    bottom: Math.max(0, info.height - (rect.y + rect.h)),
  });
  if (
    values.left + values.right >= info.width - 20 ||
    values.top + values.bottom >= info.height - 20
  ) {
    toast(t("toast.cropRectTooSmall"));
    return;
  }
  if (scope === "all") {
    doc.crop.default = values;
    doc.crop.pages = {};
    toast(t("toast.cropRectAll"));
  } else {
    doc.crop.pages[String(page)] = values;
    toast(t("toast.cropRectPage", { page }));
  }
  scheduleAnnotationsSave();
  viewer.relayout();
}

$("crop-draw").addEventListener("click", () => {
  if (!viewer.hasDocument || !activePdfTab()) {
    toast(t("toast.cropOpenPdfFirst"));
    return;
  }
  const scope = getCropScope();
  cropPopover.hidden = true;
  setInteractionMode("text");
  setTool("crop");
  pendingCrop = { scope };
  toast(t("toast.cropDrawHint"));
});

$("crop-auto").addEventListener("click", () => {
  void (async () => {
    if (!viewer.hasDocument || !activePdfTab()) {
      toast(t("toast.cropOpenPdfFirst"));
      return;
    }
    const scope = getCropScope();
    const page = viewer.getCurrentPage();
    try {
      const result = await viewer.getAutoCrop(scope === "all" ? undefined : page);
      const entries = Object.entries(result);
      if (entries.length === 0) {
        toast(t("toast.cropAutoNoText"));
        return;
      }
      if (scope === "all") {
        const pages: Record<string, Margins> = {};
        for (const [p, m] of entries) pages[p] = roundedMargins(m);
        doc.crop = { default: emptyMargins(), pages };
      } else {
        const m = result[page] ?? result[Number(entries[0][0])];
        doc.crop.pages[String(page)] = roundedMargins(m);
      }
      scheduleAnnotationsSave();
      viewer.relayout();
      cropPopover.hidden = true;
      toast(
        scope === "all"
          ? t("toast.cropAutoAll", { count: entries.length })
          : t("toast.cropAutoPage", { page }),
      );
    } catch (err) {
      console.error(err);
      toast(t("toast.cropAutoFailed", { err: String(err) }));
    }
  })();
});

/* ---------------- 搜索（PDF / EPUB 文字、批注与笔记） ---------------- */

interface SearchHit {
  meta: string;
  before: string;
  match: string;
  after: string;
  jump: () => void;
}

interface SearchGroup {
  label: string;
  hits: SearchHit[];
}

const searchPanel = $<HTMLDivElement>("search-panel");
const searchInput = $<HTMLInputElement>("search-input");
const searchScope = $<HTMLDivElement>("search-scope");
const searchResults = $<HTMLDivElement>("search-results");
const searchBtn = $<HTMLButtonElement>("btn-search");
let searchSeq = 0;
let searchDebounce = 0;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findTextMatches(
  text: string,
  query: string,
  limit: number,
): { index: number; length: number }[] {
  const out: { index: number; length: number }[] = [];
  if (!text || !query) return out;
  const re = new RegExp(escapeRegExp(query), "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    out.push({ index: m.index, length: m[0].length });
    if (out.length >= limit) break;
  }
  return out;
}

function buildSnippet(
  text: string,
  index: number,
  length: number,
  radius = 32,
): { before: string; match: string; after: string } {
  const clean = (s: string): string => s.replace(/\s+/g, " ");
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  return {
    before: (start > 0 ? "…" : "") + clean(text.slice(start, index)),
    match: clean(text.slice(index, index + length)),
    after: clean(text.slice(index + length, end)) + (end < text.length ? "…" : ""),
  };
}

function lineNumberAt(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

function scrollTextareaToIndex(ta: HTMLTextAreaElement, index: number): void {
  const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 20;
  const line = ta.value.slice(0, index).split("\n").length - 1;
  ta.scrollTop = Math.max(0, line * lineHeight - ta.clientHeight / 2);
}

function updateSearchScope(): void {
  const tab = activeTab();
  let text = t("search.scopeNone");
  if (tab?.kind === "pdf") text = t("search.scopePdf");
  else if (tab?.kind === "epub") text = t("search.scopeEpub");
  else if (tab?.kind === "note") text = t("search.scopeNote");
  searchScope.textContent = text;
}

function renderSearchHint(message: string): void {
  searchResults.innerHTML = "";
  const el = document.createElement("div");
  el.className = "search-hint";
  el.textContent = message;
  searchResults.appendChild(el);
}

function renderSearchGroups(groups: SearchGroup[], query: string): void {
  searchResults.innerHTML = "";
  const nonEmpty = groups.filter((g) => g.hits.length > 0);
  if (nonEmpty.length === 0) {
    const empty = document.createElement("div");
    empty.className = "search-empty";
    empty.textContent = t("search.empty", { query });
    searchResults.appendChild(empty);
    return;
  }
  for (const group of nonEmpty) {
    const title = document.createElement("div");
    title.className = "search-group-title";
    title.textContent = t("search.groupFormat", { label: group.label, count: group.hits.length });
    searchResults.appendChild(title);
    for (const hit of group.hits) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "search-result";
      const meta = document.createElement("span");
      meta.className = "search-result-meta";
      meta.textContent = hit.meta;
      const snippet = document.createElement("span");
      snippet.className = "search-result-snippet";
      if (hit.before) snippet.append(document.createTextNode(hit.before));
      const mark = document.createElement("mark");
      mark.textContent = hit.match;
      snippet.append(mark);
      if (hit.after) snippet.append(document.createTextNode(hit.after));
      btn.append(meta, snippet);
      btn.addEventListener("click", () => hit.jump());
      searchResults.appendChild(btn);
    }
  }
  searchResults.scrollTop = 0;
}

function jumpToPdfText(page: number): void {
  closeSearchPanel();
  if (!activePdfTab() || !viewer.hasDocument) return;
  viewer.scrollToPage(page);
}

function jumpToPdfAnnotation(annId: string): void {
  closeSearchPanel();
  if (!activePdfTab()) return;
  workspace.classList.remove("panel-hidden");
  setActiveTab("annotations");
  selectAnnotation(annId);
  const item = $("ann-list").querySelector<HTMLElement>(
    `.ann-item[data-id="${CSS.escape(annId)}"]`,
  );
  item?.scrollIntoView({ block: "nearest" });
}

function jumpToPdfNote(index: number, length: number): void {
  closeSearchPanel();
  if (!activePdfTab()) return;
  workspace.classList.remove("panel-hidden");
  setActiveTab("notes");
  annEditor.focus();
  annEditor.setSelectionRange(index, index + length);
  scrollTextareaToIndex(annEditor, index);
}

function jumpToEpubAnnotation(annId: string): void {
  closeSearchPanel();
  if (!activeEpubTab()) return;
  epubMain.classList.remove("panel-hidden");
  setEpubPanelTab("annotations");
  selectEpubAnnotation(annId);
  const item = $("epub-ann-list").querySelector<HTMLElement>(
    `.ann-item[data-id="${CSS.escape(annId)}"]`,
  );
  item?.scrollIntoView({ block: "nearest" });
}

function jumpToEpubNote(index: number, length: number): void {
  closeSearchPanel();
  if (!activeEpubTab()) return;
  epubMain.classList.remove("panel-hidden");
  setEpubPanelTab("notes");
  epubNotesEditor.focus();
  epubNotesEditor.setSelectionRange(index, index + length);
  scrollTextareaToIndex(epubNotesEditor, index);
}

function jumpToNoteTab(index: number, length: number): void {
  closeSearchPanel();
  if (!activeNoteTab()) return;
  noteTabEditor.focus();
  noteTabEditor.setSelectionRange(index, index + length);
  scrollTextareaToIndex(noteTabEditor, index);
}

/** 在 EPUB 章节中按字符偏移选中匹配文本并滚动到可见位置 */
function selectEpubMatchRange(chapter: number, start: number, end: number): void {
  const section = $("epub-content").querySelector<HTMLElement>(
    `.epub-chapter[data-index="${chapter}"]`,
  );
  if (!section) return;
  const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const textNode = node as Text;
    const len = textNode.data.length;
    if (!startNode && start < pos + len) {
      startNode = textNode;
      startOffset = start - pos;
    }
    if (startNode && end <= pos + len) {
      endNode = textNode;
      endOffset = end - pos;
      break;
    }
    pos += len;
  }
  if (!startNode || !endNode) return;
  const range = document.createRange();
  range.setStart(startNode, Math.max(0, startOffset));
  range.setEnd(endNode, Math.max(0, endOffset));
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  const target =
    startNode.parentElement?.closest<HTMLElement>(
      "p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th",
    ) ??
    startNode.parentElement ??
    section;
  target.scrollIntoView({ block: "center", behavior: "smooth" });
}

async function collectPdfTextGroup(
  tab: PdfTab,
  query: string,
  seq: number,
  setProgress: (message: string) => void,
): Promise<SearchGroup> {
  const hits: SearchHit[] = [];
  if (!viewer.hasDocument) return { label: t("search.group.pdfText"), hits };
  const total = viewer.pageCount;
  for (let page = 1; page <= total; page++) {
    if (seq !== searchSeq || activeTab()?.id !== tab.id) break;
    setProgress(t("search.hintPdfProgress", { page, total }));
    const chars = await viewer.extractPageText(page);
    if (seq !== searchSeq || activeTab()?.id !== tab.id) break;
    if (chars.length === 0) continue;
    const text = chars.map((c) => c.ch).join("");
    for (const m of findTextMatches(text, query, 5)) {
      if (hits.length >= 100) break;
      const snip = buildSnippet(text, m.index, m.length);
      hits.push({
        meta: t("search.meta.page", { page }),
        ...snip,
        jump: () => jumpToPdfText(page),
      });
    }
    if (hits.length >= 100) break;
  }
  return { label: t("search.group.pdfText"), hits };
}

function collectEpubTextGroup(tab: EpubTab, query: string): SearchGroup {
  const hits: SearchHit[] = [];
  const content = $("epub-content");
  for (let chapter = 0; chapter < tab.chapters.length; chapter++) {
    if (hits.length >= 100) break;
    const section = content.querySelector<HTMLElement>(
      `.epub-chapter[data-index="${chapter}"]`,
    );
    const text = section?.textContent ?? "";
    if (!text) continue;
    for (const m of findTextMatches(text, query, 5)) {
      if (hits.length >= 100) break;
      const snip = buildSnippet(text, m.index, m.length);
      const index = m.index;
      const length = m.length;
      hits.push({
        meta: t("search.meta.chapter", { chapter: chapter + 1 }),
        ...snip,
        jump: () => {
          closeSearchPanel();
          selectEpubMatchRange(chapter, index, index + length);
        },
      });
    }
  }
  return { label: t("search.group.epubText"), hits };
}

function collectAnnotationGroup(
  query: string,
  filter: (ann: Annotation) => boolean,
  unit: "page" | "chapter",
  jump: (annId: string) => void,
): SearchGroup {
  const hits: SearchHit[] = [];
  const anns = doc.annotations
    .filter(filter)
    .sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);
  for (const ann of anns) {
    if (hits.length >= 100) break;
    const text = [ann.quote ?? "", ann.text].filter((s) => s.length > 0).join("\n");
    if (!text) continue;
    for (const m of findTextMatches(text, query, 5)) {
      if (hits.length >= 100) break;
      const snip = buildSnippet(text, m.index, m.length);
      const annId = ann.id;
      hits.push({
        meta: t(unit === "page" ? "search.meta.pageType" : "search.meta.chapterType", {
          page: ann.page,
          type: typeLabel(ann.type),
        }),
        ...snip,
        jump: () => jump(annId),
      });
    }
  }
  return { label: t("search.group.annotations"), hits };
}

function collectNotesGroup(
  text: string,
  query: string,
  jump: (index: number, length: number) => void,
): SearchGroup {
  const hits: SearchHit[] = [];
  for (const m of findTextMatches(text, query, 100)) {
    const snip = buildSnippet(text, m.index, m.length);
    const index = m.index;
    const length = m.length;
    hits.push({
      meta: t("search.meta.line", { line: lineNumberAt(text, m.index) }),
      ...snip,
      jump: () => jump(index, length),
    });
  }
  return { label: t("search.group.notes"), hits };
}

async function runSearch(): Promise<void> {
  const seq = ++searchSeq;
  const query = searchInput.value.trim();
  if (!query) {
    renderSearchHint(t("search.hintStart"));
    return;
  }
  const tab = activeTab();
  if (!tab) {
    renderSearchHint(t("search.hintNoDoc"));
    return;
  }
  renderSearchHint(t("search.hintSearching"));
  const setProgress = (message: string): void => {
    if (seq !== searchSeq) return;
    const hint = searchResults.querySelector<HTMLElement>(".search-hint");
    if (hint) hint.textContent = message;
  };
  if (tab.kind === "note") {
    const group = collectNotesGroup(tab.content, query, (index, length) =>
      jumpToNoteTab(index, length),
    );
    if (seq !== searchSeq) return;
    renderSearchGroups([group], query);
    return;
  }
  if (tab.kind === "pdf") {
    const textGroup = await collectPdfTextGroup(tab, query, seq, setProgress);
    if (seq !== searchSeq || activeTab()?.id !== tab.id) return;
    const annGroup = collectAnnotationGroup(
      query,
      () => true,
      "page",
      (annId) => jumpToPdfAnnotation(annId),
    );
    const notesGroup = collectNotesGroup(notesText, query, (index, length) =>
      jumpToPdfNote(index, length),
    );
    renderSearchGroups([textGroup, annGroup, notesGroup], query);
    return;
  }
  const textGroup = collectEpubTextGroup(tab, query);
  const annGroup = collectAnnotationGroup(
    query,
    (ann) => !!ann.epub,
    "chapter",
    (annId) => jumpToEpubAnnotation(annId),
  );
  const notesGroup = collectNotesGroup(notesText, query, (index, length) =>
    jumpToEpubNote(index, length),
  );
  renderSearchGroups([textGroup, annGroup, notesGroup], query);
}

function openSearchPanel(): void {
  hideContextMenu();
  closeTocPopover();
  updateSearchScope();
  searchPanel.hidden = false;
  searchBtn.classList.add("active");
  searchInput.focus();
  searchInput.select();
  if (searchInput.value.trim()) void runSearch();
  else renderSearchHint(t("search.hintStart"));
}

function closeSearchPanel(): void {
  searchSeq++;
  window.clearTimeout(searchDebounce);
  if (searchPanel.hidden) return;
  searchPanel.hidden = true;
  searchBtn.classList.remove("active");
}

searchBtn.addEventListener("click", () => {
  if (searchPanel.hidden) openSearchPanel();
  else closeSearchPanel();
});
$("search-close").addEventListener("click", closeSearchPanel);
searchInput.addEventListener("input", () => {
  window.clearTimeout(searchDebounce);
  searchDebounce = window.setTimeout(() => void runSearch(), 160);
});
searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    closeSearchPanel();
    return;
  }
  if (e.key === "Enter") {
    e.preventDefault();
    window.clearTimeout(searchDebounce);
    void runSearch();
  }
});
document.addEventListener(
  "mousedown",
  (e) => {
    if (searchPanel.hidden) return;
    const target = e.target as Node;
    if (!searchPanel.contains(target) && !searchBtn.contains(target)) closeSearchPanel();
  },
  true,
);
window.addEventListener("blur", closeSearchPanel);

/* ---------------- 界面语言（中文 / English） ---------------- */

const settingsLangGroup = $<HTMLDivElement>("settings-lang-group");

function applyLanguageButton(): void {
  const lang = getLang();
  for (const item of settingsLangGroup.querySelectorAll<HTMLButtonElement>(".lang-option")) {
    const active = item.dataset.lang === lang;
    item.classList.toggle("active", active);
    item.setAttribute("aria-pressed", active ? "true" : "false");
  }
}

function syncUntitledNoteTitles(): void {
  const untitled = ["未命名笔记", "Untitled Note"];
  const next = t("noteTab.untitled");
  for (const tab of tabs) {
    if (tab.kind !== "note" || tab.filePath) continue;
    if (tab.content.trim() !== "") continue;
    if (untitled.includes(tab.title)) tab.title = next;
  }
}

function applyLanguage(): void {
  hideContextMenu();
  closeTocPopover();
  applyI18nToDom();
  applyLanguageClass();
  applyLanguageButton();
  applyStartupModeButtons();
  applyConfirmDeleteSwitch();
  renderSaveDirSettings();
  applyPanelLayout();
  applyNoteOrder();
  applyNotePreviewVisibility();
  applyMarkdownWhitespace();
  applyMarkdownLineNumbers();
  applyMarkdownCursorLine();
  applyEpubToolbarVisibility();
  applyMarkdownToolbarVisibility();
  applyAnnToolbarVisibility();
  applyToolbarVisibilityLabels();
  syncUntitledNoteTitles();
  renderTabs();
  renderAnnotationList();
  renderEpubAnnotationList();
  renderPdfBookmarks();
  renderEpubBookmarks();
  renderRecentFiles();
  updateStatusBar();

  const active = activeTab();
  if (!active) {
    $("doc-title").textContent = t("toolbar.docTitleEmpty");
    $("doc-title").title = t("toolbar.docTitleEmptyTip");
  } else if (active.kind === "note") {
    $("note-workspace-title").textContent = active.filePath
      ? baseName(active.filePath)
      : active.title;
    $("note-workspace-title").title = active.filePath ?? t("noteTab.autoSavedTitle");
  } else {
    $("doc-title").textContent = active.title;
    $("doc-title").title = active.path;
    if (active.kind === "epub") {
      $("epub-header-title").textContent = active.title;
      $("epub-header-title").title = active.path;
    }
  }
  if (!searchPanel.hidden) {
    updateSearchScope();
    if (searchInput.value.trim()) void runSearch();
    else renderSearchHint(t("search.hintStart"));
  }
}

function setLanguage(lang: Lang): void {
  if (lang === getLang()) return;
  setLang(lang);
  applyLanguage();
}

for (const item of settingsLangGroup.querySelectorAll<HTMLButtonElement>(".lang-option")) {
  item.addEventListener("click", () => {
    setLanguage(item.dataset.lang === "en" ? "en" : "zh");
  });
}
applyLanguageButton();

/* ---------------- 快捷键 ---------------- */

window.addEventListener("keydown", (e) => {
  if (!$("confirm-overlay").hidden) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeConfirmDialog(false);
    }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
    e.preventDefault();
    void openPdf();
    return;
  }
  if (e.key === "Escape" && !colorEditorPopover.hidden) {
    e.preventDefault();
    closeColorEditor();
    return;
  }
  if (e.key === "Escape" && epubFootnotePopup) {
    closeEpubFootnotePopup();
    return;
  }
  if (e.key === "Escape" && !$("settings-overlay").hidden) {
    closeSettings();
    return;
  }
  if (e.key === "Escape" && !$("about-overlay").hidden) {
    closeAbout();
    return;
  }
  if (e.key === "Escape" && !$("toc-popover").hidden) {
    closeTocPopover();
    return;
  }
  if (e.key === "Escape" && !searchPanel.hidden) {
    closeSearchPanel();
    return;
  }
  const target = e.target as HTMLElement | null;
  const editing =
    !!target &&
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
  if (editing) return;

  if (e.key === "Delete" || e.key === "Backspace") {
    if (selectedId) {
      e.preventDefault();
      void confirmAndDeleteAnnotation(selectedId, activeEpubTab() ? "epub" : "pdf");
    }
    return;
  }
  if (e.key === "Escape") {
    if (!contextMenu.hidden) {
      hideContextMenu();
      return;
    }
    if (!cropPopover.hidden) {
      cropPopover.hidden = true;
      return;
    }
    if (currentTool === "crop") {
      pendingCrop = null;
      setTool("select");
      return;
    }
    if (textSelector.getSelection()) {
      textSelector.clear();
      return;
    }
    if (selectedId) selectAnnotation(null);
    return;
  }
  const key = e.key.toLowerCase();
  if (activeEpubTab()) {
    if (key === "v") setTool("select");
    else if (key === "h" || key === "u") {
      const tool: TextAnnotationType = key === "h" ? "highlight" : "underline";
      if (interactionMode !== "text") setInteractionMode("text");
      if (getEpubSelection()) createEpubAnnotation(false, tool);
      setTool(tool);
    }
    return;
  }
  if (!activePdfTab()) return;
  if (key === "v") setTool("select");
  else if (key === "h" || key === "u") {
    const tool: TextAnnotationType = key === "h" ? "highlight" : "underline";
    if (interactionMode !== "text") setInteractionMode("text");
    if (textSelector.getSelection()) createTextAnnotation(false, tool);
    setTool(tool);
  } else if (key === "r") setTool("rect");
  else if (key === "p") setTool("ink");
  else if (key === "+" || key === "=") viewer.zoomBy(0.15);
  else if (key === "-") viewer.zoomBy(-0.15);
});

window.addEventListener("beforeunload", () => {
  const tab = activeTab();
  if (tab?.kind === "pdf") capturePdfProgress(tab, true);
  else if (tab?.kind === "note") captureNoteProgress(tab, true);
  else if (tab?.kind === "epub") captureEpubProgress(tab, true);
  void flushActiveSaves();
});

/* ---------------- 初始化 ---------------- */

applyFontSize(Number(localStorage.getItem(FONT_SIZE_KEY)) || 13);
applyNoteEditorFont(localStorage.getItem(NOTE_EDITOR_FONT_KEY) || "mono");
applyAnnFontSize(Number(localStorage.getItem(ANN_FONT_SIZE_KEY)) || 13);
applyAnnFontFamily(localStorage.getItem(ANN_FONT_FAMILY_KEY) || "default");
setTool("select");
setInteractionMode("text");
renderAnnotationList();
renderPdfBookmarks();
renderEpubBookmarks();
renderTabs();
showEmptyWorkspace();

void (async () => {
  try {
    if (getStartupMode() === "empty") {
      // 启动为空会话：不恢复上次标签，也不覆盖已保存的上次会话记录
      renderTabs();
      showEmptyWorkspace();
      sessionRestoreDone = true;
    } else {
      await restoreOpenTabs();
      sessionRestoreDone = true;
      renderTabs();
      persistOpenTabs();
    }
  } catch (err) {
    console.error("恢复上次打开的标签页失败", err);
    sessionRestoreDone = true;
    renderTabs();
    showEmptyWorkspace();
  }
  try {
    const path = await startupPdf();
    if (path) await openPdfFromPath(path);
  } catch (err) {
    console.error("读取启动参数失败", err);
  }
})();

