// layoutExport.ts — export a Layout sheet as SVG, PNG or PDF. The page is composed the way the
// Strategy and Illustration grids are (gridExport.ts): every plot's data layer is re-rendered at
// the export resolution and embedded as an image, its axes and gates stay vector from the cell's
// own <svg>, and text blocks and titles become <text>. The page is the sheet's physical size.

import { zipSync, strToU8 } from "fflate";
import { cellDataUrlAtDpi, maxRasterDpi, rasterizeSvg } from "./gridExport";
import type { LayoutSheet } from "../engine/layout";
import { pageOrigins, pageSizeMm, pageSizePx, SCREEN_PX_PER_MM } from "../engine/layout";
import { sanitizeFilePart } from "../engine/fcsExport";
import { composeProportionsChartSvg } from "../ui/PlottingTab";
import { EXPORT_FONT, exportId, finishExportSvg, nameCell, nextTurn, pdfVectorPage, pngBlob } from "./exportSvg";
import { writeLayoutShape } from "./layoutShapeExport";
import { headingLineBoxes, placeHeadingLines, writeHeadingLines, type HeadingBox } from "./layoutHeadingExport";
import { writeLayoutImage } from "./layoutImageExport";
import { writeLayoutCanvas } from "./layoutCanvasExport";
import { formattedTextLines } from "./layoutTextExport";
import { exportTurn, setTurnTransform, unturnedBox } from "./layoutRotationExport";
import { objectExportId } from "../ui/layout/objectExportId";

const SVG_NS = "http://www.w3.org/2000/svg";

export type LayoutExportFormat = "svg" | "png" | "pdf";

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A rectangle in page pixels, from client rects that the on-screen zoom has scaled, relative to the page being written. */
function pageRect(el: Element, origin: DOMRect, zoom: number, offset: { x: number; y: number } = { x: 0, y: 0 }) {
  const r = el.getBoundingClientRect();
  return {
    left: (r.left - origin.left) / zoom - offset.x,
    top: (r.top - origin.top) / zoom - offset.y,
    width: r.width / zoom,
    height: r.height / zoom,
  };
}

interface ExportLine { text: string; left: number; top: number }

/** Text lines under `parent`, each at its own offset from the block's top-left corner, the baseline 0.82 em below its line's top. */
function textLines(parent: Element, lines: readonly ExportLine[], left: number, top: number, fontSize: number, style: CSSStyleDeclaration) {
  lines.forEach((line) => {
    if (!line.text) return;
    const t = document.createElementNS(SVG_NS, "text");
    t.setAttribute("x", String(left + line.left));
    t.setAttribute("y", String(top + line.top + fontSize * 0.82));
    t.setAttribute("font-size", String(fontSize));
    t.setAttribute("font-family", style.fontFamily || EXPORT_FONT);
    t.setAttribute("font-weight", style.fontWeight || "400");
    t.setAttribute("fill", style.color || "#1e293b");
    t.setAttribute("xml:space", "preserve");
    t.textContent = line.text;
    parent.appendChild(t);
  });
}

/**
 * The lines a text block shows, from the browser's own line boxes: a mirror of the block, the
 * same width and font, is laid out off screen and read character by character, so text that
 * wraps on the page exports wrapped. Null where line boxes cannot be measured, and the block's
 * newlines alone decide.
 */
function wrappedLines(block: HTMLElement, content: string): ExportLine[] | null {
  if (typeof document.createRange !== "function" || !content.trim()) return null;
  const range = document.createRange();
  if (typeof range.getBoundingClientRect !== "function") return null;
  const style = getComputedStyle(block);
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed", left: "-100000px", top: "0", visibility: "hidden",
    width: `${Math.max(1, block.clientWidth - padding)}px`, boxSizing: "content-box",
    padding: "0", margin: "0", border: "0",
    fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, fontStyle: style.fontStyle,
    lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
    whiteSpace: "pre-wrap", overflowWrap: "break-word", wordBreak: style.wordBreak,
  } as Partial<CSSStyleDeclaration>);
  mirror.textContent = content;
  document.body.appendChild(mirror);
  try {
    const node = mirror.firstChild;
    if (!node) return null;
    const origin = mirror.getBoundingClientRect();
    const lines: ExportLine[] = [];
    for (let i = 0; i < content.length; i++) {
      if (content[i] === "\n") continue;
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = range.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      const top = r.top - origin.top;
      const previous = lines.at(-1);
      if (previous && Math.abs(previous.top - top) < 1) previous.text += content[i];
      else lines.push({ text: content[i], left: r.left - origin.left, top });
    }
    return lines.length ? lines : null;
  } finally {
    mirror.remove();
  }
}

/** One plot cell: the data layer as an image at `dpi`, the cell's own <svg> (axes, gates) on top. */
function addCell(root: SVGSVGElement, cell: HTMLElement, origin: DOMRect, zoom: number, dpi: number, offset: { x: number; y: number }, base: string) {
  const rect = pageRect(cell, origin, zoom, offset);
  const g = document.createElementNS(SVG_NS, "g");
  g.setAttribute("transform", `translate(${Math.round(rect.left)},${Math.round(rect.top)})`);
  const canvas = cell.querySelector("canvas");
  if (canvas) {
    const img = document.createElementNS(SVG_NS, "image");
    const size = pageRect(canvas, origin, zoom, offset);
    img.setAttribute("x", "0");
    img.setAttribute("y", "0");
    img.setAttribute("width", String(Math.round(size.width || rect.width)));
    img.setAttribute("height", String(Math.round(size.height || rect.height)));
    // A cell shown scaled (an item's zoom, or a block fitted to its frame) was drawn at its own
    // size and is shown smaller or larger as a whole. Its data layer is drawn again at that same
    // size, where the events sit under the axes and gates exactly as on screen, and the image is
    // placed at the size shown; drawn at the size shown instead, the renderer's fixed margins and
    // point size take another share of the panel, and the events leave their gates. The
    // resolution asked for is that of the image as placed.
    const placed = size.width || rect.width;
    const drawn = canvas.offsetWidth || placed;
    const shown = drawn > 0 ? placed / drawn : 1;
    img.setAttribute("href", cellDataUrlAtDpi(cell, dpi * shown, Math.round(drawn)) ?? canvas.toDataURL("image/png"));
    g.appendChild(img);
  }
  const svg = cell.querySelector("svg");
  if (svg) {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    // A figure block draws its grid under a CSS zoom to fit its frame; the cloned <svg> keeps its
    // own size, so it is scaled by the ratio of the cell as placed to the cell as laid out.
    const natural = svg.clientWidth || Number(svg.getAttribute("width")) || rect.width;
    const scale = natural > 0 ? rect.width / natural : 1;
    if (Math.abs(scale - 1) > 1e-3) {
      const scaled = document.createElementNS(SVG_NS, "g");
      scaled.setAttribute("transform", `scale(${scale})`);
      scaled.appendChild(clone);
      g.appendChild(scaled);
    } else g.appendChild(clone);
  }
  nameCell(g, base);
  root.appendChild(g);
}

/** The items of the canvas in stacking order, each with its frame relative to `offset` in page pixels. */
function pageItems(canvas: HTMLElement, origin: DOMRect, zoom: number, offset: { x: number; y: number }) {
  return [...canvas.querySelectorAll<HTMLElement>(".gl-layout-item")]
    .sort((a, b) => (Number(a.style.zIndex) || 0) - (Number(b.style.zIndex) || 0))
    .map((item) => ({ item, frame: pageRect(item, origin, zoom, offset) }));
}

/**
 * The part of the page an export cropped to its content covers: the items on the page, with
 * `paddingMm` of white around them, and never beyond the page itself. Null when nothing is on
 * the page, and the page is written whole.
 */
function cropBox(items: readonly { frame: { left: number; top: number; width: number; height: number } }[], width: number, height: number, paddingMm: number) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { frame } of items) {
    if (frame.left >= width || frame.top >= height || frame.left + frame.width <= 0 || frame.top + frame.height <= 0) continue;
    left = Math.min(left, frame.left);
    top = Math.min(top, frame.top);
    right = Math.max(right, frame.left + frame.width);
    bottom = Math.max(bottom, frame.top + frame.height);
  }
  if (!Number.isFinite(left)) return null;
  const pad = Math.max(0, paddingMm) * SCREEN_PX_PER_MM;
  const x = Math.max(0, Math.floor(left - pad));
  const y = Math.max(0, Math.floor(top - pad));
  return { x, y, width: Math.min(width, Math.ceil(right + pad)) - x, height: Math.min(height, Math.ceil(bottom + pad)) - y };
}

/**
 * Compose one page of the sheet's canvas element into an SVG the size of the page. Items are
 * taken in stacking order from the live DOM; `zoom` is the on-screen scale, so the composition
 * is the same at any zoom; `pageIndex` picks a page of the sheet's grid (row-major). Anything
 * beyond the page is clipped by the page. With `crop`, the page is cut down to its items plus
 * the padding, so a figure comes out without the blank paper around it.
 */
export function composeLayoutSVG(
  canvas: HTMLElement,
  sheet: LayoutSheet,
  options: { dpi: number; zoom: number; pageIndex?: number; crop?: { paddingMm: number } },
): ComposedPage {
  const page = pageSizePx(sheet.page);
  const pageOrigin = pageOrigins(sheet.page)[options.pageIndex ?? 0] ?? { x: 0, y: 0 };
  // Items are placed from inside the page's edge line, so the export measures from there too.
  const box = canvas.getBoundingClientRect();
  const origin = new DOMRect(box.left + canvas.clientLeft * options.zoom, box.top + canvas.clientTop * options.zoom, box.width, box.height);
  const crop = options.crop ? cropBox(pageItems(canvas, origin, options.zoom, pageOrigin), page.width, page.height, options.crop.paddingMm) : null;
  const offset = crop ? { x: pageOrigin.x + crop.x, y: pageOrigin.y + crop.y } : pageOrigin;
  const width = crop ? crop.width : page.width;
  const height = crop ? crop.height : page.height;
  const root = document.createElementNS(SVG_NS, "svg");
  root.setAttribute("xmlns", SVG_NS);
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  root.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const bg = document.createElementNS(SVG_NS, "rect");
  bg.setAttribute("width", "100%");
  bg.setAttribute("height", "100%");
  bg.setAttribute("fill", "#ffffff");
  root.appendChild(bg);

  // Items are numbered in stacking order and named by their heading, so an editor's layers
  // panel reads plot-3-Lymphocytes rather than a row of anonymous groups.
  let index = 0;
  const named = new Set<string>();
  for (const { item, frame } of pageItems(canvas, origin, options.zoom, offset)) {
    // An item wholly outside this page is left to the page it is on.
    if (frame.left >= width || frame.top >= height || frame.left + frame.width <= 0 || frame.top + frame.height <= 0) continue;
    index += 1;
    const heading = item.dataset.title ?? item.querySelector(".gl-layout-item-head span")?.textContent ?? "";
    // An item named in the objects list is its name, which an editor's layers panel shows.
    const own = objectExportId(item.dataset.objectName, named);
    // A line or shape is vector art of its own.
    if (writeLayoutShape(root, item, frame, index, heading, own)) continue;
    if (item.classList.contains("has-frame")) {
      const r = document.createElementNS(SVG_NS, "rect");
      r.setAttribute("x", String(Math.round(frame.left) + 0.5));
      r.setAttribute("y", String(Math.round(frame.top) + 0.5));
      r.setAttribute("width", String(Math.round(frame.width) - 1));
      r.setAttribute("height", String(Math.round(frame.height) - 1));
      r.setAttribute("fill", "none");
      r.setAttribute("stroke", "#94a3b8");
      r.setAttribute("id", exportId("frame", index, heading));
      root.appendChild(r);
    }
    // A placed image: a placed SVG as vector art, a bitmap as an image.
    if (writeLayoutImage(root, item, frame, own ?? exportId("image", index, heading))) continue;
    const text = item.querySelector<HTMLTextAreaElement | HTMLElement>(".gl-layout-text-surface");
    if (text) {
      const content = text instanceof HTMLTextAreaElement ? text.value : (text.textContent ?? "");
      const style = getComputedStyle(text);
      const rect = unturnedBox(pageRect(text, origin, options.zoom, offset), frame, exportTurn(item));
      // A zoomed item (data-zoom) draws its text at the size written and scales it as a whole;
      // computed lengths are as written, so the item's zoom is applied here.
      const itemZoom = Number(item.dataset.zoom) || 1;
      const fontSize = (parseFloat(style.fontSize) || 14) * itemZoom;
      const padLeft = (parseFloat(style.paddingLeft) || 0) * itemZoom;
      const padTop = (parseFloat(style.paddingTop) || 0) * itemZoom;
      const lines = wrappedLines(text, content)?.map((line) => ({ text: line.text, left: line.left * itemZoom, top: line.top * itemZoom }))
        ?? content.split("\n").map((line, row) => ({ text: line, left: 0, top: row * fontSize * 1.3 }));
      const block = document.createElementNS(SVG_NS, "g");
      block.setAttribute("id", own ?? exportId("text", index, content.trim().split(/\s+/).slice(0, 4).join(" ")));
      setTurnTransform(block, frame, exportTurn(item));
      if (!formattedTextLines(block, text, rect, itemZoom)) textLines(block, lines, rect.left + padLeft, rect.top + padTop, fontSize, style);
      root.appendChild(block);
      continue;
    }
    // An image wall or a cell panel: its tiles as an image, its caption and labels as text.
    if (writeLayoutCanvas(root, item, (el) => pageRect(el, origin, options.zoom, offset), options.dpi, own, index, heading)) continue;
    const host = item.querySelector<HTMLElement>(".gl-layout-plot-host");
    if (!host) continue;
    if ((host as unknown as { __miniPlotCfg?: unknown }).__miniPlotCfg) {
      addCell(root, host, origin, options.zoom, options.dpi, offset, own ?? exportId("plot", index, heading));
      continue;
    }
    // A Plotting chart block is the tab's card: its panels and legend composed as one SVG at the
    // card's own scale, placed and scaled to where the card sits on the page. A chart drawn inside
    // an Illustration figure's grid is one of the figure's panels, written by the figure branch below.
    const chart = Array.from(host.querySelectorAll<HTMLElement>(".gl-prop-chart"))
      .find((el) => !el.closest(".gl-figure-grid, .gl-figure-chart"));
    if (chart) {
      const composed = composeProportionsChartSvg(chart);
      if (composed) {
        const rect = pageRect(chart, origin, options.zoom, offset);
        const scale = composed.width > 0 ? rect.width / composed.width : 1;
        const g = document.createElementNS(SVG_NS, "g");
        g.setAttribute("id", own ?? exportId("chart", index, heading));
        g.setAttribute("transform", `translate(${rect.left},${rect.top}) scale(${scale})`);
        g.appendChild(composed.root);
        root.appendChild(g);
      }
      continue;
    }
    // A strategy block is a grid of cells with an HTML title; a figure block is the Illustration
    // grid with its HTML row and column headings, drawn under a zoom that the placed size shows.
    // Each heading is written where the page shows its words: line by line as it wraps, centred
    // or set right as it is, below its padding.
    host.querySelectorAll<HTMLElement>(".strategy-context-title, .illustration-row-header").forEach((title) => {
      const text = (title.textContent ?? "").trim();
      if (!text) return;
      const style = getComputedStyle(title);
      const rect = pageRect(title, origin, options.zoom, offset);
      const zoomed = title.offsetWidth > 0 ? rect.width / title.offsetWidth : 1;
      const fontSize = (parseFloat(style.fontSize) || 12) * zoomed;
      const padding = {
        left: (parseFloat(style.paddingLeft) || 0) * zoomed,
        right: (parseFloat(style.paddingRight) || 0) * zoomed,
        top: (parseFloat(style.paddingTop) || 0) * zoomed,
      };
      const toPage = (box: HeadingBox) => ({ left: (box.left - origin.left) / options.zoom - offset.x, top: (box.top - origin.top) / options.zoom - offset.y, width: box.width / options.zoom, height: box.height / options.zoom });
      const lines = placeHeadingLines(text, headingLineBoxes(title), { box: rect, padding, align: style.textAlign, fontSize }, toPage);
      writeHeadingLines(root, lines, fontSize, style);
    });
    const block = own ?? exportId(host.querySelector(".gl-figure-grid") ? "figure" : "strategy", index, heading);
    host.querySelectorAll<HTMLElement>(".mini-plot-cell").forEach((cell, k) => addCell(root, cell, origin, options.zoom, options.dpi, offset, `${block}-panel-${k + 1}`));
    // A strategy block's arrows, drawn over its grid in an SVG of their own: copied over the
    // panels at the same place, scaled as the grid is.
    host.querySelectorAll<SVGSVGElement>("svg.gl-strategy-arrows").forEach((overlay) => {
      const rect = pageRect(overlay, origin, options.zoom, offset);
      const natural = Number(overlay.getAttribute("width")) || overlay.clientWidth || rect.width;
      const scale = natural > 0 ? rect.width / natural : 1;
      const g = document.createElementNS(SVG_NS, "g");
      g.setAttribute("transform", `translate(${Math.round(rect.left)},${Math.round(rect.top)}) scale(${scale})`);
      Array.from(overlay.childNodes).forEach((node) => g.appendChild(node.cloneNode(true)));
      nameCell(g, `${block}-arrows`);
      root.appendChild(g);
    });
    // A figure block's chart panels (a violin, box, statistic or composition), vector throughout,
    // as the Illustration export writes them (gridExport.ts): each SVG copied as drawn at its
    // place in the grid, scaled as the grid is.
    host.querySelectorAll<SVGSVGElement>(".gl-figure-chart svg.gl-prop-panel").forEach((svg, k) => {
      const rect = pageRect(svg, origin, options.zoom, offset);
      const natural = Number(svg.getAttribute("width")) || svg.clientWidth || rect.width;
      const scale = natural > 0 ? rect.width / natural : 1;
      const g = document.createElementNS(SVG_NS, "g");
      g.setAttribute("transform", `translate(${Math.round(rect.left)},${Math.round(rect.top)}) scale(${scale})`);
      g.setAttribute("font-family", getComputedStyle(svg).fontFamily || EXPORT_FONT);
      g.appendChild(svg.cloneNode(true));
      g.setAttribute("id", `${block}-chart-${k + 1}`);
      root.appendChild(g);
    });
  }
  // The physical size: the sheet's page, or the cropped part of it at the page's pixels per mm.
  const size = crop
    ? { widthMm: width / SCREEN_PX_PER_MM, heightMm: height / SCREEN_PX_PER_MM }
    : pageSizeMm(sheet.page);
  finishExportSvg(root, { widthPx: width, heightPx: height, ...size });
  return { root, width, height, ...size };
}

function serialize(root: SVGSVGElement): string {
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(root);
}

export interface ComposedPage {
  root: SVGSVGElement;
  /** The drawing's size in page pixels, what its coordinates are in. */
  width: number;
  height: number;
  /** Its physical size. */
  widthMm: number;
  heightMm: number;
  /** What the page is drawn for on an iterated sheet (a file, population or value), for its file name in a zip. */
  label?: string;
}

export interface ComposeOptions {
  zoom: number;
  /** Cut each page down to the items on it plus this much white around them. */
  crop?: { paddingMm: number };
}

/** Every page of the sheet's grid, composed from the canvas as it is now. */
export function composeSheetPages(canvas: HTMLElement, sheet: LayoutSheet, options: ComposeOptions): ComposedPage[] {
  return pageOrigins(sheet.page).map((_, pageIndex) => composeLayoutSVG(canvas, sheet, { dpi: sheet.page.dpi, zoom: options.zoom, pageIndex, crop: options.crop }));
}

const PT_PER_MM = 72 / 25.4;

/** A page's name in a zip: its number, and on an iterated sheet what it is drawn for. */
function pageFileName(filename: string, page: ComposedPage, index: number, extension: string): string {
  const label = page.label ? sanitizeFilePart(page.label) : "";
  return `${filename}-p${index + 1}${label ? `-${label}` : ""}.${extension}`;
}

/** What a write did otherwise than asked, for the export's message. */
export interface ExportReport {
  /** The lowest dpi a page was drawn at as an image where the sheet's dpi would have made an image larger than a browser draws; null when none was lowered. */
  loweredDpi: number | null;
  /** The PDF's pages, numbered from 1, that the writer could not take as vector art and that are drawn as one image each. */
  rasterPages: number[];
}

/**
 * Write composed pages as the chosen format; the file is named after the sheet. One page is one
 * file; several are one PDF with a page each, or a zip of one SVG or PNG each.
 */
export async function writeComposedPages(composed: readonly ComposedPage[], sheet: LayoutSheet, format: LayoutExportFormat): Promise<ExportReport> {
  const dpi = sheet.page.dpi;
  const report: ExportReport = { loweredDpi: null, rasterPages: [] };
  // A page drawn as one image is drawn at the sheet's dpi, or at the most a browser draws a page
  // of its size at, and the report says so, rather than the whole export failing.
  const rasterDpi = (page: ComposedPage) => {
    const most = maxRasterDpi(page.width, page.height);
    if (dpi <= most) return dpi;
    report.loweredDpi = Math.min(report.loweredDpi ?? most, most);
    return most;
  };
  const filename = sanitizeFilePart(sheet.name) || "layout";
  if (!composed.length) return report;
  if (format === "svg") {
    if (composed.length === 1) {
      downloadBlob(new Blob([serialize(composed[0].root)], { type: "image/svg+xml" }), `${filename}.svg`);
      return report;
    }
    const files: Record<string, Uint8Array> = {};
    composed.forEach((page, index) => { files[pageFileName(filename, page, index, "svg")] = strToU8(serialize(page.root)); });
    downloadBlob(new Blob([zipSync(files) as BlobPart], { type: "application/zip" }), `${filename}.zip`);
    return report;
  }
  // One page at a time: a page's raster is tens of megabytes at print resolution, and it is let
  // go before the next is drawn; a turn of the event loop between pages keeps the tab responsive.
  if (format === "png") {
    if (composed.length === 1) {
      const at = rasterDpi(composed[0]);
      downloadBlob(await pngBlob(await rasterizeSvg(composed[0], at), at), `${filename}.png`);
      return report;
    }
    const files: Record<string, Uint8Array> = {};
    for (const [index, page] of composed.entries()) {
      const at = rasterDpi(page);
      const raster = await rasterizeSvg(page, at);
      files[pageFileName(filename, composed[index], index, "png")] = new Uint8Array(await (await pngBlob(raster, at)).arrayBuffer());
      await nextTurn();
    }
    downloadBlob(new Blob([zipSync(files) as BlobPart], { type: "application/zip" }), `${filename}.zip`);
    return report;
  }
  // The PDF page is the physical page, each page at its own size once cropped. It is written as
  // vector art, axes, gates and text as such and the events image embedded at the sheet's dpi;
  // a page the writer cannot take is drawn as one raster instead, deflated, since jsPDF stores
  // an image uncompressed unless told otherwise, at fifty times the size. The document is in
  // points, the unit the writer measures text in: in any other unit it scales an em offset such
  // as the one under every tick label by the unit's factor, and the labels drop off the axis.
  const pageSize = (page: ComposedPage) => {
    const width = page.widthMm * PT_PER_MM, height = page.heightMm * PT_PER_MM;
    return { width, height, orientation: width >= height ? "landscape" as const : "portrait" as const };
  };
  const { jsPDF } = await import("jspdf");
  const first = pageSize(composed[0]);
  // With the document compressed, jsPDF deflates the images the writer embeds as well.
  const pdf = new jsPDF({ orientation: first.orientation, unit: "pt", format: [first.width, first.height], compress: true });
  for (const [index, page] of composed.entries()) {
    const { width, height, orientation } = pageSize(page);
    if (index > 0) pdf.addPage([width, height], orientation);
    if (!(await pdfVectorPage(pdf, page.root, { width, height }))) {
      const raster = await rasterizeSvg(page, rasterDpi(page));
      pdf.addImage(raster, "PNG", 0, 0, width, height, undefined, "FAST");
      report.rasterPages.push(index + 1);
    }
    await nextTurn();
  }
  pdf.save(`${filename}.pdf`);
  return report;
}

/** Write the sheet as it is on the canvas now, every page of its grid. */
export async function exportLayoutSheet(
  canvas: HTMLElement,
  sheet: LayoutSheet,
  format: LayoutExportFormat,
  options: ComposeOptions,
): Promise<void> {
  await writeComposedPages(composeSheetPages(canvas, sheet, options), sheet, format);
}
