import DOMPurify from "dompurify";
import { t } from "./i18n";

export interface EpubChapter {
  html: string;
  /** 非 spine 但被链接引用的文档（如独立脚注文件），仅用于脚注/锚点查找，不显示在正文中 */
  hidden?: boolean;
}

export interface EpubTocItem {
  label: string;
  chapter: number;
  anchor?: string;
}

export interface ParsedEpub {
  title: string;
  chapters: EpubChapter[];
  blobUrls: string[];
  toc: EpubTocItem[];
}

const textDecoder = new TextDecoder("utf-8");

function u16(dv: DataView, offset: number): number {
  return dv.getUint16(offset, true);
}

function u32(dv: DataView, offset: number): number {
  return dv.getUint32(offset, true);
}

/** 使用浏览器内置 DecompressionStream 解压 ZIP 中的 raw deflate 数据 */
async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(
    new DecompressionStream("deflate-raw" as CompressionFormat),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 解析 EPUB（ZIP）容器，返回路径到文件内容的映射 */
async function unzip(data: Uint8Array): Promise<Map<string, Uint8Array>> {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let eocd = -1;
  const minEocd = Math.max(0, data.length - 65557);
  for (let i = data.length - 22; i >= minEocd; i--) {
    if (u32(dv, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(t("epub.invalid"));
  const count = u16(dv, eocd + 10);
  const cdOffset = u32(dv, eocd + 16);
  const entries = new Map<string, Uint8Array>();
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > data.length || u32(dv, p) !== 0x02014b50) break;
    const method = u16(dv, p + 10);
    const compSize = u32(dv, p + 20);
    const nameLen = u16(dv, p + 28);
    const extraLen = u16(dv, p + 30);
    const commentLen = u16(dv, p + 32);
    const localOffset = u32(dv, p + 42);
    const rawName = data.subarray(p + 46, p + 46 + nameLen);
    const name = textDecoder.decode(rawName);
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/") || localOffset + 30 > data.length) continue;
    if (u32(dv, localOffset) !== 0x04034b50) continue;
    const lNameLen = u16(dv, localOffset + 26);
    const lExtraLen = u16(dv, localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > data.length) continue;
    const comp = data.subarray(dataStart, dataStart + compSize);
    let content: Uint8Array;
    if (method === 0) {
      content = comp.slice();
    } else if (method === 8) {
      content = await inflateRaw(comp);
    } else {
      continue;
    }
    entries.set(name, content);
  }
  if (entries.size === 0) throw new Error(t("epub.emptyContent"));
  return entries;
}

function decodeText(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

function dirname(p: string): string {
  const idx = p.lastIndexOf("/");
  return idx < 0 ? "" : p.slice(0, idx);
}

function resolvePath(baseDir: string, href: string): string {
  const withoutHash = href.split("#")[0].split("?")[0];
  let decoded = withoutHash;
  try {
    decoded = decodeURIComponent(withoutHash);
  } catch {
    // 保留原样
  }
  const absolute = decoded.startsWith("/");
  const baseParts = absolute || !baseDir ? [] : baseDir.split("/");
  const parts = baseParts.concat(decoded.split("/"));
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function elementsByLocalName(root: Document | Element, local: string): Element[] {
  return Array.from(root.getElementsByTagName("*")).filter((el) => el.localName === local);
}

function directChildByLocalName(el: Element, local: string): Element | null {
  for (const child of Array.from(el.children)) {
    if (child.localName === local) return child;
  }
  return null;
}

function parseXml(text: string): Document {
  return new DOMParser().parseFromString(text, "application/xml");
}

function extractBodyHtml(raw: string): string {
  try {
    const doc = new DOMParser().parseFromString(raw, "application/xhtml+xml");
    if (!doc.querySelector("parsererror")) {
      const body = elementsByLocalName(doc, "body")[0];
      if (body) return body.innerHTML;
    }
  } catch {
    // 回退到 HTML 解析
  }
  try {
    const doc = new DOMParser().parseFromString(raw, "text/html");
    return doc.body?.innerHTML ?? "";
  } catch {
    return "";
  }
}

function mimeForPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    jfif: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    svg: "image/svg+xml",
    webp: "image/webp",
    bmp: "image/bmp",
    avif: "image/avif",
    ico: "image/x-icon",
    tif: "image/tiff",
    tiff: "image/tiff",
  };
  return map[ext] ?? "application/octet-stream";
}

/** 解析 EPUB 字节，提取标题与按 spine 顺序排列的章节 HTML（图片已转为 Blob URL） */
export async function parseEpub(data: Uint8Array, fallbackTitle: string): Promise<ParsedEpub> {
  const entries = await unzip(data);
  const lowerMap = new Map<string, string>();
  for (const key of entries.keys()) lowerMap.set(key.toLowerCase(), key);
  const findEntry = (path: string): string | undefined =>
    entries.has(path) ? path : lowerMap.get(path.toLowerCase());
  const readEntry = (path: string): Uint8Array | undefined => {
    const key = findEntry(path);
    return key ? entries.get(key) : undefined;
  };

  let opfPath = "";
  const containerBytes = readEntry("META-INF/container.xml");
  if (containerBytes) {
    try {
      const cdoc = parseXml(decodeText(containerBytes));
      const rootfile = elementsByLocalName(cdoc, "rootfile")[0];
      opfPath = rootfile?.getAttribute("full-path") ?? "";
    } catch {
      opfPath = "";
    }
  }
  if (!opfPath) {
    for (const key of entries.keys()) {
      if (key.toLowerCase().endsWith(".opf")) {
        opfPath = key;
        break;
      }
    }
  }
  if (!opfPath) throw new Error(t("epub.missingOpf"));
  const opfBytes = readEntry(opfPath);
  if (!opfBytes) throw new Error(t("epub.unreadableOpf"));
  const opfDoc = parseXml(decodeText(opfBytes));
  const opfDir = dirname(opfPath);

  let title = fallbackTitle;
  const titleEl = elementsByLocalName(opfDoc, "title")[0];
  if (titleEl?.textContent?.trim()) title = titleEl.textContent.trim();

  const manifest = new Map<string, { href: string; mediaType: string; properties: string }>();
  for (const el of elementsByLocalName(opfDoc, "item")) {
    const id = el.getAttribute("id");
    const href = el.getAttribute("href");
    if (!id || !href) continue;
    manifest.set(id, {
      href,
      mediaType: el.getAttribute("media-type") ?? "",
      properties: el.getAttribute("properties") ?? "",
    });
  }

  const spineEl = elementsByLocalName(opfDoc, "spine")[0];
  const spineTocId = spineEl?.getAttribute("toc") ?? "";
  const hrefList: string[] = [];
  for (const el of elementsByLocalName(opfDoc, "itemref")) {
    const idref = el.getAttribute("idref");
    if (!idref) continue;
    const item = manifest.get(idref);
    if (item) hrefList.push(item.href);
  }
  if (hrefList.length === 0) {
    for (const item of manifest.values()) {
      if (item.mediaType.includes("html") || /\.x?html?$/i.test(item.href)) hrefList.push(item.href);
    }
  }

  const blobUrls: string[] = [];
  const chapters: EpubChapter[] = [];
  const chapterPaths: string[] = [];
  const rawBodies: string[] = [];
  for (const href of hrefList) {
    const chapterPath = resolvePath(opfDir, href);
    const bytes = readEntry(chapterPath);
    if (!bytes) continue;
    const bodyHtml = extractBodyHtml(decodeText(bytes));
    if (!bodyHtml.trim()) continue;
    rawBodies.push(bodyHtml);
    chapterPaths.push(chapterPath);
  }
  if (rawBodies.length === 0) {
    throw new Error(t("epub.noChapters"));
  }

  const pathToChapter = new Map<string, number>();
  chapterPaths.forEach((p, i) => pathToChapter.set(p, i));

  // 部分 EPUB 把脚注/注释放在未列入 spine 的独立 XHTML 文件中；
  // 将被正文链接引用的这类文档作为隐藏章节加载，以便脚注小窗和锚点跳转能定位内容。
  const baseChapterCount = rawBodies.length;
  const extraPaths = new Set<string>();
  let scanIndex = 0;
  while (scanIndex < rawBodies.length) {
    const scanDoc = document.createElement("div");
    scanDoc.innerHTML = rawBodies[scanIndex];
    const scanDir = dirname(chapterPaths[scanIndex]);
    for (const a of Array.from(scanDoc.querySelectorAll("a[href]"))) {
      const rawHref = (a.getAttribute("href") ?? "").trim();
      if (
        !rawHref ||
        /^(https?:|mailto:)/i.test(rawHref) ||
        /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawHref)
      ) {
        continue;
      }
      const hashIdx = rawHref.indexOf("#");
      const pathPart = (hashIdx >= 0 ? rawHref.slice(0, hashIdx) : rawHref).split("?")[0];
      if (!pathPart) continue;
      const targetPath = resolvePath(scanDir, pathPart);
      if (pathToChapter.has(targetPath) || extraPaths.has(targetPath)) continue;
      extraPaths.add(targetPath);
      if (!/\.(x?html?|xml)$/i.test(targetPath)) continue;
      const extraBytes = readEntry(targetPath);
      if (!extraBytes) continue;
      const extraHtml = extractBodyHtml(decodeText(extraBytes));
      if (!extraHtml.trim()) continue;
      rawBodies.push(extraHtml);
      chapterPaths.push(targetPath);
      pathToChapter.set(targetPath, rawBodies.length - 1);
    }
    scanIndex++;
  }

  const rawDocs = rawBodies.map((html) => {
    const div = document.createElement("div");
    div.innerHTML = html;
    return div;
  });
  // 兼容旧式 HTML 命名锚点 <a name="...">
  for (const doc of rawDocs) {
    for (const el of Array.from(doc.querySelectorAll<HTMLElement>("[name]"))) {
      if (!el.id && el.getAttribute("name")) el.id = el.getAttribute("name")!;
    }
  }
  const findById = (root: ParentNode, id: string): HTMLElement | null => {
    if (!id) return null;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("[id],[name]"))) {
      if (el.id === id || el.getAttribute("name") === id) return el;
    }
    return null;
  };
  const looksLikeFootnoteTarget = (el: Element): boolean => {
    const type = `${el.getAttribute("epub:type") ?? ""} ${el.getAttribute("role") ?? ""}`.toLowerCase();
    if (/footnote|endnote|rearnote|doc-footnote|doc-endnote|doc-noteref|note-ref|noteref/.test(type)) {
      return true;
    }
    const clsId = `${el.getAttribute("class") ?? ""} ${el.id ?? ""}`.toLowerCase();
    if (/footnote|endnote|rearnote|_ftn|ftnref|fnref/.test(clsId)) return true;
    return /(^|[\s_-])(fn|ftn|note|notes|endnote|footnote|n)([\s_-]*\d+[a-z]?)?($|[\s_-])/.test(
      clsId,
    );
  };
  const isFootnoteRef = (a: Element, target: HTMLElement | null): boolean => {
    const type = `${a.getAttribute("epub:type") ?? ""} ${a.getAttribute("role") ?? ""}`.toLowerCase();
    const clsId = `${a.getAttribute("class") ?? ""} ${a.id ?? ""}`.toLowerCase();
    if (/noteref|doc-noteref|fnref|ftnref|_ftnref|note-ref|footnote-ref|footnote-link/.test(type)) {
      return true;
    }
    if (/noteref|fnref|ftnref|_ftnref|note-ref|footnote-ref|footnote-link|msofootnotereference/.test(clsId)) {
      return true;
    }
    if (!target) return false;
    const text = (a.textContent ?? "").replace(/\s+/g, "");
    const inSup = !!a.closest("sup") || !!a.querySelector("sup");
    const numericLabel =
      text.length > 0 &&
      text.length <= 8 &&
      /^[\d*†‡§¶#\[\]()（）.,，、\-]+$/.test(text);
    const footnoteClass = /footnote|endnote|rearnote|note/.test(type + " " + clsId);
    if (footnoteClass && (inSup || text.length <= 8)) return true;
    const targetTextLen = (target.textContent ?? "").trim().length;
    if ((inSup || numericLabel) && !/^h[1-6]$/i.test(target.tagName) && targetTextLen <= 500) {
      return true;
    }
    if (looksLikeFootnoteTarget(target) && (inSup || text.length <= 8)) return true;
    return false;
  };
  const isBacklinkAnchor = (a: Element): boolean => {
    const type = `${a.getAttribute("epub:type") ?? ""} ${a.getAttribute("role") ?? ""} ${a.getAttribute("class") ?? ""}`.toLowerCase();
    if (/backlink|footnote-back|noteref-back|doc-backlink|footnote-return/.test(type)) return true;
    const text = (a.textContent ?? "").replace(/\s+/g, "");
    return /^[↩↑↵←⏎🔙]+$/.test(text);
  };

  const xlinkNs = "http://www.w3.org/1999/xlink";
  for (let ci = 0; ci < rawDocs.length; ci++) {
    const rawContainer = rawDocs[ci];
    const chapterPath = chapterPaths[ci];
    const chapterDir = dirname(chapterPath);

    // 解析链接：内部链接记录目标章节与锚点，外部链接记录地址，脚注引用额外标记
    for (const a of Array.from(rawContainer.querySelectorAll("a"))) {
      const rawHref = (a.getAttribute("href") ?? "").trim();
      let internalChapter: number | undefined;
      let internalAnchor: string | undefined;
      let external: string | undefined;
      if (/^(https?:|mailto:)/i.test(rawHref)) {
        external = rawHref;
      } else if (rawHref && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawHref)) {
        const hashIdx = rawHref.indexOf("#");
        const pathPart = (hashIdx >= 0 ? rawHref.slice(0, hashIdx) : rawHref).split("?")[0];
        let anchorPart = hashIdx >= 0 ? rawHref.slice(hashIdx + 1) : "";
        try {
          anchorPart = decodeURIComponent(anchorPart);
        } catch {
          // 保留原始锚点
        }
        const targetPath = pathPart ? resolvePath(chapterDir, pathPart) : chapterPath;
        const targetChapter = pathToChapter.get(targetPath);
        if (targetChapter !== undefined) {
          internalChapter = targetChapter;
          internalAnchor = anchorPart || undefined;
        }
      }

      let footnote = false;
      let backlink = isBacklinkAnchor(a);
      if (internalChapter !== undefined && internalAnchor) {
        const target = findById(rawDocs[internalChapter], internalAnchor);
        if (target) {
          const targetMarker = `${target.getAttribute("epub:type") ?? ""} ${target.getAttribute("role") ?? ""} ${target.getAttribute("class") ?? ""} ${target.id ?? ""}`.toLowerCase();
          if (/noteref|footnote-ref|fnref|_ftnref|ftnref/.test(targetMarker)) backlink = true;
          footnote = isFootnoteRef(a, target);
        }
      }
      a.removeAttribute("href");
      if (backlink) a.setAttribute("data-epub-backlink", "1");
      if (external) {
        a.setAttribute("data-epub-external", external);
      } else if (internalChapter !== undefined) {
        a.setAttribute("data-epub-link", "internal");
        a.setAttribute("data-epub-chapter", String(internalChapter));
        if (internalAnchor) a.setAttribute("data-epub-anchor", internalAnchor);
        if (footnote) a.setAttribute("data-epub-footnote", "1");
      }
    }

    const sanitized = DOMPurify.sanitize(rawContainer.innerHTML, {
      FORBID_TAGS: [
        "style",
        "link",
        "script",
        "iframe",
        "object",
        "embed",
        "form",
        "input",
        "button",
        "textarea",
        "select",
      ],
      FORBID_ATTR: ["style", "class", "onclick", "onerror", "onload"],
    }) as string;

    const container = document.createElement("div");
    container.innerHTML = sanitized;

    const toBlobUrl = (rawSrc: string): string | null => {
      const src = rawSrc.trim();
      if (!src || /^(data:|https?:|blob:)/i.test(src)) return src || null;
      const imgPath = resolvePath(chapterDir, src);
      const imgBytes = readEntry(imgPath);
      if (!imgBytes) return null;
      const copy = new Uint8Array(imgBytes.length);
      copy.set(imgBytes);
      const url = URL.createObjectURL(new Blob([copy], { type: mimeForPath(imgPath) }));
      blobUrls.push(url);
      return url;
    };
    for (const img of Array.from(container.querySelectorAll("img"))) {
      const src = img.getAttribute("src");
      if (!src) continue;
      const url = toBlobUrl(src);
      if (!url) {
        img.remove();
        continue;
      }
      if (url !== src.trim()) {
        img.setAttribute("src", url);
        img.removeAttribute("srcset");
        img.removeAttribute("width");
        img.removeAttribute("height");
      }
    }
    // 封面等页面常使用 SVG <image xlink:href> 引用图片，也需要替换为 Blob URL
    for (const image of Array.from(container.querySelectorAll("image"))) {
      const href =
        image.getAttribute("href") ??
        image.getAttributeNS(xlinkNs, "href") ??
        image.getAttribute("xlink:href");
      if (!href) continue;
      const url = toBlobUrl(href);
      if (!url) {
        image.remove();
        continue;
      }
      if (url !== href.trim()) {
        image.setAttribute("href", url);
        if (image.hasAttributeNS(xlinkNs, "href") || image.hasAttribute("xlink:href")) {
          image.setAttributeNS(xlinkNs, "xlink:href", url);
        }
      }
    }

    chapters.push({
      html: container.innerHTML,
      ...(ci >= baseChapterCount ? { hidden: true } : {}),
    });
  }

  // ---------- 解析目录（EPUB3 nav 或 EPUB2 NCX） ----------
  const toc: EpubTocItem[] = [];
  const pushTocEntry = (label: string, href: string, baseDir: string): void => {
    const cleanLabel = label.replace(/\s+/g, " ").trim();
    if (!cleanLabel || !href) return;
    const hashIdx = href.indexOf("#");
    let anchor: string | undefined;
    if (hashIdx >= 0) {
      try {
        anchor = decodeURIComponent(href.slice(hashIdx + 1));
      } catch {
        anchor = href.slice(hashIdx + 1);
      }
    }
    const fullPath = resolvePath(baseDir, href);
    const chapter = pathToChapter.get(fullPath);
    if (chapter === undefined) return;
    toc.push({ label: cleanLabel, chapter, ...(anchor ? { anchor } : {}) });
  };

  let navParsed = false;
  const navItems = Array.from(manifest.values()).filter(
    (item) => item.properties.split(/\s+/).includes("nav"),
  );
  for (const navItem of navItems) {
    const navPath = resolvePath(opfDir, navItem.href);
    const navBytes = readEntry(navPath);
    if (!navBytes) continue;
    try {
      const navDoc = new DOMParser().parseFromString(decodeText(navBytes), "application/xhtml+xml");
      if (navDoc.querySelector("parsererror")) continue;
      const navEls = elementsByLocalName(navDoc, "nav");
      const tocNav =
        navEls.find((el) => {
          const typeAttr =
            el.getAttribute("epub:type") ??
            Array.from(el.attributes).find((a) => a.localName === "type")?.value ??
            "";
          return typeAttr.includes("toc");
        }) ?? navEls[0];
      if (!tocNav) continue;
      const navDir = dirname(navPath);
      for (const a of Array.from(tocNav.getElementsByTagName("a"))) {
        const href = a.getAttribute("href");
        if (href) pushTocEntry(a.textContent ?? "", href, navDir);
      }
      if (toc.length > 0) {
        navParsed = true;
        break;
      }
    } catch {
      // 忽略该 nav 解析错误
    }
  }

  if (!navParsed) {
    const ncxItem =
      (spineTocId ? manifest.get(spineTocId) : undefined) ??
      Array.from(manifest.values()).find((i) => i.mediaType === "application/x-dtbncx+xml");
    if (ncxItem) {
      const ncxPath = resolvePath(opfDir, ncxItem.href);
      const ncxBytes = readEntry(ncxPath);
      if (ncxBytes) {
        try {
          const ncxDoc = parseXml(decodeText(ncxBytes));
          const ncxDir = dirname(ncxPath);
          for (const navPoint of elementsByLocalName(ncxDoc, "navPoint")) {
            const navLabel = directChildByLocalName(navPoint, "navLabel");
            const content = directChildByLocalName(navPoint, "content");
            if (!navLabel || !content) continue;
            const textEl = elementsByLocalName(navLabel, "text")[0] ?? navLabel;
            const src = content.getAttribute("src");
            if (src) pushTocEntry(textEl.textContent ?? "", src, ncxDir);
          }
        } catch {
          // 忽略 NCX 解析错误
        }
      }
    }
  }
  if (toc.length === 0) {
    chapters.forEach((_, i) => toc.push({ label: t("epub.chapterFallback", { n: i + 1 }), chapter: i }));
  }
  return { title, chapters, blobUrls, toc };
}
