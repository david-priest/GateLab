// loadPlots.ts — install the Shiny shim, then eval GateLabR's D3 sources in global
// scope so they attach `window.d3` and `window.CytofD3` and register their message
// handlers on our shim. We then drive rendering via `window.CytofD3.render(...)`
// (the global entry, cytof_plot.js:1673/1844) and receive gate interactions via the
// shim's `on(...)` (the modules call `Shiny.setInputValue(...)` on drag-end etc.).

import { createPlotBus, installShim, type PlotBus } from "./shiny-shim";
import d3Src from "../../vendor/GateLabR/inst/app/www/d3.v7.min.js?raw";
import cytofSrc from "../../vendor/GateLabR/inst/app/www/cytof_plot.js?raw";
import miniSrc from "../../vendor/GateLabR/inst/app/www/mini_plot.js?raw";
import divisionSrc from "../../vendor/GateLabR/inst/app/www/division_plot.js?raw";

export interface CytofD3Api {
  /** True only when this call actually painted; false when the legacy engine deferred it. */
  render(payload: unknown, mode?: string): boolean;
  setMode(mode: string): void;
  clear(): void;
  clearPendingEdit(gateId: string, seq?: number): void;
  /** GateLab's addition: the selected polygon or rectangle grows until each side meets a facing gate edge or the plot's edge. */
  extendSelectedGateToEdges?(gateId?: string): boolean;
  /** GateLab's addition: the facing edges of neighbouring gates move onto one shared line; the gates named, or every one drawn. */
  closeGateGaps?(gateIds?: readonly string[], focus?: string): boolean;
  /** GateLab's addition: abandons a polygon being drawn; false when none is. */
  cancelPolygonDraft?(): boolean;
  /** GateLab's addition: takes back the last vertex of a polygon being drawn; false when none is. */
  undoPolygonVertex?(): boolean;
}

/** mini_plot.js — the Strategy / Illustration grid renderer (window.CytofMiniPlot). */
export interface MiniPlotApi {
  renderMiniPlot(container: HTMLElement, cfg: unknown): void;
  renderRidgelinePanel(container: HTMLElement, cfg: unknown): void;
  renderStrategyGrid(containerId: string, data: unknown): void;
  renderMultiStrategyGrid(containerId: string, data: unknown): void;
  renderIllustrationGrid(containerId: string, data: unknown): void;
  exportGridPNG(gridId: string, filename: string): void;
}

/** division_plot.js — the Division profiler (window.DivisionD3); emits "division_gates" on drag-end. */
export interface DivisionApi {
  render(data: unknown): void;
  clear(): void;
}

let loaded = false;
let cached: { CytofD3: CytofD3Api; bus: PlotBus } | null = null;

// GateLab adaptations kept OUT of the pristine vendored submodule.
/**
 * Ellipse handle geometry in PIXEL space, prepended to the plot script.
 *
 * The four handles must sit at the ellipse's on-screen vertices: the two points farthest from
 * the centre and the two nearest. Those are the axis ends of the ellipse as drawn in pixels,
 * which are not the axis ends in display units whenever the two axes have different pixel
 * scales, because per-axis scaling rotates an ellipse's principal axes. So the display-space
 * covariance is mapped through the linear part of the display→pixel map (M·Σ·Mᵀ), the axes are
 * re-derived from the result, and a handle drag goes back the same way (M⁻¹·Σ·M⁻ᵀ). Exported
 * so the mathematics can be tested outside the browser.
 */
export const ELLIPSE_PIXEL_GEOMETRY_SRC =
  "var _glEll = (function () {\n" +
  "    function mul(A, B) { return [[A[0][0] * B[0][0] + A[0][1] * B[1][0], A[0][0] * B[0][1] + A[0][1] * B[1][1]],\n" +
  "                                 [A[1][0] * B[0][0] + A[1][1] * B[1][0], A[1][0] * B[0][1] + A[1][1] * B[1][1]]]; }\n" +
  "    function tr(A) { return [[A[0][0], A[1][0]], [A[0][1], A[1][1]]]; }\n" +
  "    function inv(A) { var d = A[0][0] * A[1][1] - A[0][1] * A[1][0];\n" +
  "                      return [[A[1][1] / d, -A[0][1] / d], [-A[1][0] / d, A[0][0] / d]]; }\n" +
  "    function covFromAxes(a, b, th) { var ca = Math.cos(th), sa = Math.sin(th), l1 = a * a, l2 = b * b;\n" +
  "        return [[l1 * ca * ca + l2 * sa * sa, (l1 - l2) * ca * sa], [(l1 - l2) * ca * sa, l1 * sa * sa + l2 * ca * ca]]; }\n" +
  "    function axesFromCov(C) { var a = C[0][0], b = C[0][1], c = C[1][1]; var t = a + c, det = a * c - b * b;\n" +
  "        var disc = Math.sqrt(Math.max(0, t * t / 4 - det)); var l1 = t / 2 + disc, l2 = t / 2 - disc;\n" +
  "        var th = Math.abs(b) < 1e-300 ? (a >= c ? 0 : Math.PI / 2) : Math.atan2(l1 - a, b);\n" +
  "        return { a: Math.sqrt(Math.max(0, l1)), b: Math.sqrt(Math.max(0, l2)), th: th }; }\n" +
  "    // Linear part of the display→pixel map for the current scales; flipped swaps the axes.\n" +
  "    function M(zx, zy, flipped) { var sx = zx(1) - zx(0), sy = zy(1) - zy(0);\n" +
  "        return flipped ? [[0, sx], [sy, 0]] : [[sx, 0], [0, sy]]; }\n" +
  "    function toPx(m, zx, zy, flipped) { return flipped ? [zx(m[1]), zy(m[0])] : [zx(m[0]), zy(m[1])]; }\n" +
  "    function toPixelAxes(a, b, th, zx, zy, flipped) { var m = M(zx, zy, flipped);\n" +
  "        return axesFromCov(mul(mul(m, covFromAxes(a, b, th)), tr(m))); }\n" +
  "    function toDisplayAxes(a, b, th, zx, zy, flipped) { var mi = inv(M(zx, zy, flipped));\n" +
  "        return axesFromCov(mul(mul(mi, covFromAxes(a, b, th)), tr(mi))); }\n" +
  "    // The four handles in pixels: major ends (0, 1) then minor ends (2, 3); the third field is the index.\n" +
  "    function handlePx(c, P) { var ca = Math.cos(P.th), sa = Math.sin(P.th);\n" +
  "        return [[c[0] + P.a * ca, c[1] + P.a * sa, 0], [c[0] - P.a * ca, c[1] - P.a * sa, 1],\n" +
  "                [c[0] - P.b * sa, c[1] + P.b * ca, 2], [c[0] + P.b * sa, c[1] - P.b * ca, 3]]; }\n" +
  "    return { toPx: toPx, toPixelAxes: toPixelAxes, toDisplayAxes: toDisplayAxes, handlePx: handlePx, axesFromCov: axesFromCov, covFromAxes: covFromAxes };\n" +
  "})();\n";

/**
 * GateLab's per-point mark size: the payload may carry `size_b64`, one byte per plotted point with
 * the mark's radius in tenths of a pixel (0 = the plot's own size), which the dots and overlay
 * scatters honour. Sizing marks by a channel (a cell's image size, say) draws on it.
 */
export function patchPointSizes(src: string): string {
  let out = src;
  const decodeNeedle = `                decoded.color_indices = ci;
            }`;
  const decodePatch = `                decoded.color_indices = ci;
            }
            // GateLab: per-point mark radii in tenths of a pixel (0 = the plot's own size).
            if (plotData.size_b64) {
                var sbin = atob(plotData.size_b64);
                var si = new Uint8Array(sbin.length);
                for (var s = 0; s < sbin.length; s++) si[s] = sbin.charCodeAt(s);
                decoded.size_indices = si;
            }`;
  const radiusNeedle = "    var POINT_RADIUS_DEFAULT = 1.5;";
  const radiusPatch = `    // GateLab: the radius of one point, its own when the payload sizes points, else the plot's.
    function _pointRadiusAt(i) {
        var si = _plotData && _plotData.size_indices;
        if (si && si[i]) return Math.max(0.2, Math.min(8, si[i] / 10));
        return _pointRadius();
    }
    var POINT_RADIUS_DEFAULT = 1.5;`;
  const scatterNeedle = `            var px = _clampPointX(zx, x[i]);
            var py = _clampPointY(zy, y[i]);
            if (px < M.left - 2 || px > M.left + W + 2 ||
                py < M.top  - 2 || py > M.top  + H + 2) continue;
            _ctx.beginPath();
            _ctx.arc(px, py, _pointRadius(), 0, 6.2832);`;
  const scatterPatch = scatterNeedle.replace("_pointRadius()", "_pointRadiusAt(i)");
  const overlayNeedle = `                var idx = indices[j];
                var px = _clampPointX(zx, x[idx]);
                var py = _clampPointY(zy, y[idx]);
                if (px < M.left - 2 || px > M.left + W + 2 ||
                    py < M.top  - 2 || py > M.top  + H + 2) continue;
                _ctx.beginPath();
                _ctx.arc(px, py, _pointRadius(), 0, 6.2832);`;
  const overlayPatch = overlayNeedle.replace("_pointRadius()", "_pointRadiusAt(idx)");
  if (out.includes("function _pointRadiusAt(")) return out;
  if (out.includes(decodeNeedle) && out.includes(radiusNeedle) && out.includes(scatterNeedle) && out.includes(overlayNeedle)) {
    out = out.replace(decodeNeedle, decodePatch);
    out = out.replace(radiusNeedle, radiusPatch);
    out = out.split(scatterNeedle).join(scatterPatch);
    out = out.replace(overlayNeedle, overlayPatch);
  } else {
    console.warn("[GateLab] cytof point-size patch did not match — points cannot be sized by a channel.");
  }
  return out;
}

/**
 * GateLab's draw order for a coloured plot: the vendored overlay scatter batches points by colour,
 * so the class painted last hides every class under it. Points are drawn instead in one fixed
 * pseudo-random order, the brush switched when the colour changes, so no class masks another
 * (David, 2026-10-13). Runs after patchPointSizes, so the loop keeps each point's own radius.
 */
export function patchOverlayDrawOrder(src: string): string {
  let out = src;
  if (out.includes("function _glDrawOrder(")) return out;
  const bucketNeedle = (radius: string) => `        // Batch by color for fewer fillStyle switches
        var buckets = {};
        for (var i = 0; i < n; i++) {
            var c = ci[i] || 0;
            if (!buckets[c]) buckets[c] = [];
            buckets[c].push(i);
        }
        for (var c in buckets) {
            _ctx.fillStyle = palette[c] || palette[0];
            var indices = buckets[c];
            for (var j = 0; j < indices.length; j++) {
                var idx = indices[j];
                var px = _clampPointX(zx, x[idx]);
                var py = _clampPointY(zy, y[idx]);
                if (px < M.left - 2 || px > M.left + W + 2 ||
                    py < M.top  - 2 || py > M.top  + H + 2) continue;
                _ctx.beginPath();
                _ctx.arc(px, py, ${radius}, 0, 6.2832);
                _ctx.fill();
            }
        }`;
  const orderedPass = (radius: string) => `        // GateLab: one pass in a fixed pseudo-random order, so no colour class hides behind another.
        var order = _glDrawOrder(n);
        var lastC = -1;
        for (var j = 0; j < n; j++) {
            var idx = order[j];
            var c = ci[idx] || 0;
            if (c !== lastC) { _ctx.fillStyle = palette[c] || palette[0]; lastC = c; }
            var px = _clampPointX(zx, x[idx]);
            var py = _clampPointY(zy, y[idx]);
            if (px < M.left - 2 || px > M.left + W + 2 ||
                py < M.top  - 2 || py > M.top  + H + 2) continue;
            _ctx.beginPath();
            _ctx.arc(px, py, ${radius}, 0, 6.2832);
            _ctx.fill();
        }`;
  const helperAnchor = "    function _pointRadiusAt(i) {";
  const helperFallbackAnchor = "    var POINT_RADIUS_DEFAULT = 1.5;";
  const helper = `    // GateLab: a fixed pseudo-random draw order (xorshift Fisher-Yates), remade when the count changes.
    var _glOrderN = -1, _glOrder = null;
    function _glDrawOrder(n) {
        if (_glOrderN === n && _glOrder) return _glOrder;
        var order = new Uint32Array(n);
        for (var i = 0; i < n; i++) order[i] = i;
        var s = 2463534242;
        for (var k = n - 1; k > 0; k--) {
            s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
            var j = s % (k + 1);
            var t = order[k]; order[k] = order[j]; order[j] = t;
        }
        _glOrderN = n; _glOrder = order;
        return order;
    }
`;
  const radius = out.includes("function _pointRadiusAt(") ? "_pointRadiusAt(idx)" : "_pointRadius()";
  const needle = bucketNeedle(radius);
  const anchor = out.includes(helperAnchor) ? helperAnchor : helperFallbackAnchor;
  if (out.includes(needle) && out.includes(anchor)) {
    out = out.replace(needle, orderedPass(radius));
    out = out.replace(anchor, helper + anchor);
  } else {
    console.warn("[GateLab] cytof draw-order patch did not match — a coloured plot may hide one class behind another.");
  }
  return out;
}

/**
 * A polygon being drawn can be abandoned (Escape) or lose its last vertex (Backspace) without
 * leaving the polygon tool. The renderer keeps the draft in its closure, so the two calls are
 * added to its API here and the host decides which key does what.
 */
export function patchPolygonDraftKeys(src: string): string {
  if (src.includes("function _glCancelPolygonDraft()")) return src;
  const apiNeedle = "    window.CytofD3 = {\n        render: render,\n";
  if (src.split(apiNeedle).length - 1 !== 1) {
    console.warn("[GateLab] cytof polygon-draft patch found no API block; Escape and Backspace do not edit a polygon being drawn.");
    return src;
  }
  const helpers =
    "    function _glCancelPolygonDraft() {\n" +
    "        if (_mode !== 'draw-poly' || _polyVerts.length === 0) return false;\n" +
    "        _polyVerts = []; _mouseData = null;\n" +
    "        if (_g) _g.select('.draw-layer').selectAll('*').remove();\n" +
    "        return true;\n" +
    "    }\n" +
    "    function _glUndoPolygonVertex() {\n" +
    "        if (_mode !== 'draw-poly' || _polyVerts.length === 0) return false;\n" +
    "        _polyVerts.pop();\n" +
    "        if (_polyVerts.length === 0) _mouseData = null;\n" +
    "        if (_g) _drawPolyPreview();\n" +
    "        return true;\n" +
    "    }\n\n";
  return src.replace(
    apiNeedle,
    helpers + apiNeedle + "        cancelPolygonDraft: _glCancelPolygonDraft,\n        undoPolygonVertex: _glUndoPolygonVertex,\n",
  );
}

/**
 * Tailored gates (tailoredGates.ts). A payload may carry `gate_references`, the versions of gates
 * a file does not use -- on one file the tree's version of a gate the file tailors, pooled each
 * pooled file's own version of a gate it tailors -- drawn as faint dashed outlines under the gates,
 * never selected, dragged or labelled. And a gate may carry `tailored_tag`: a small branch mark
 * inside its label box (beside the crosshair for a quadrant); a click on it reports
 * gate_tailored_tag with the pointer's client position, where the app opens the gate's menu.
 */
export function patchTailoredGates(src: string): string {
  let out = src;
  const referenceNeedle =
    "        orderedGates.forEach(function (gate) {\n" +
    "            var isNormal  = gate.x_channel === xCh && gate.y_channel === yCh;\n";
  const referencePatch =
    "        // GateLab: the versions of gates the plotted file does not use, faint and dashed under\n" +
    "        // the gates (tailoredGates.ts). Pointer events never reach them.\n" +
    "        (_plotData.gate_references || []).forEach(function (ref) {\n" +
    "            var refFlipped = ref.x_channel === yCh && ref.y_channel === xCh;\n" +
    "            if (!(ref.x_channel === xCh && ref.y_channel === yCh) && !refFlipped) return;\n" +
    "            var rpx = function (pts) { return pts.map(function (v) {\n" +
    "                return refFlipped ? [zx(v[1]), zy(v[0])] : [zx(v[0]), zy(v[1])]; }); };\n" +
    "            var rg = gl.append('g').attr('class', 'gate-reference').style('pointer-events', 'none');\n" +
    "            var rstyle = function (el) {\n" +
    "                return el.attr('fill', 'none').attr('stroke', ref.color || '#888888')\n" +
    "                    .attr('stroke-width', 1.5).attr('stroke-dasharray', '5 4').attr('stroke-opacity', 0.6);\n" +
    "            };\n" +
    "            if (ref.gate_type === 'quadrant') {\n" +
    "                var c = ref.center || [0, 0];\n" +
    "                var rcx = refFlipped ? zx(c[1]) : zx(c[0]);\n" +
    "                var rcy = refFlipped ? zy(c[0]) : zy(c[1]);\n" +
    "                if (!isFinite(rcx) || !isFinite(rcy)) return;\n" +
    "                var rarms = ref.arms && ref.arms.h && ref.arms.v ? ref.arms : null;\n" +
    "                rstyle(rg.append('line').attr('x1', rcx).attr('y1', rarms ? rcy : 0).attr('x2', rcx).attr('y2', H));\n" +
    "                rstyle(rg.append('line').attr('x1', 0).attr('y1', rcy).attr('x2', rarms ? rcx : W).attr('y2', rcy));\n" +
    "                if (rarms) [rarms.h, rarms.v].forEach(function (arm) {\n" +
    "                    if (arm.length > 1) rstyle(rg.append('path').datum(rpx(arm)).attr('d', d3.line()));\n" +
    "                });\n" +
    "                return;\n" +
    "            }\n" +
    "            var rverts = typeof _gateOutlinePts === 'function' ? _gateOutlinePts(ref) : ref.vertices;\n" +
    "            if (!rverts || rverts.length < 2) return;\n" +
    "            rstyle(rg.append('path').datum(rpx(rverts)).attr('d', _closedLine()));\n" +
    "        });\n\n" +
    referenceNeedle;
  if (out.includes(referenceNeedle) && !out.includes("_plotData.gate_references")) {
    out = out.replace(referenceNeedle, referencePatch);
  } else if (!out.includes("_plotData.gate_references")) {
    console.warn("[GateLab] cytof gate-reference patch did not match — the tree's version of a tailored gate is not drawn.");
  }

  // The mark of a tailored gate: a small branch icon inside the label box, after the name (beside
  // the crosshair for a quadrant, on a small dark backing). A click on it reports it.
  const tagNeedle =
    "            bg.attr('x', bb.x - 3).attr('y', bb.y - 2)\n" +
    "              .attr('width', bb.width + 6).attr('height', bb.height + 4);\n";
  const tagHelper =
    "    // GateLab: the branch mark of a tailored gate, 10 px, its left edge at x, centred on cy, in\n" +
    "    // `parent`; `backed` puts it on a dark rounded backing where there is no label box.\n" +
    "    function _tailoredMark(parent, gate, x, cy, backed) {\n" +
    "        var s = 10, oy = cy - s / 2;\n" +
    "        var tg = parent.append('g').attr('class', 'gate-tailored-tag')\n" +
    "            .style('cursor', 'pointer').style('pointer-events', 'all');\n" +
    "        if (backed) tg.append('rect').attr('x', x - 3).attr('y', oy - 2).attr('width', s + 6).attr('height', s + 4)\n" +
    "            .attr('rx', 3).attr('fill', 'rgba(74,83,97,0.85)');\n" +
    "        tg.append('rect').attr('x', x - 1).attr('y', oy - 1).attr('width', s + 2).attr('height', s + 2).attr('fill', 'rgba(0,0,0,0)');\n" +
    "        var ic = tg.append('g').attr('transform', 'translate(' + x + ',' + oy + ') scale(' + (s / 16) + ')')\n" +
    "            .attr('fill', 'none').attr('stroke', 'white').attr('stroke-width', 1.8).attr('stroke-linecap', 'round');\n" +
    "        ic.append('circle').attr('cx', 4.5).attr('cy', 3.5).attr('r', 1.5);\n" +
    "        ic.append('circle').attr('cx', 4.5).attr('cy', 12.5).attr('r', 1.5);\n" +
    "        ic.append('circle').attr('cx', 11.5).attr('cy', 5.5).attr('r', 1.5);\n" +
    "        ic.append('path').attr('d', 'M4.5 5v6M11.5 7c0 2.6-7 2.2-7 4');\n" +
    "        if (gate.tailored_tag_hint) tg.append('title').text(gate.tailored_tag_hint);\n" +
    "        // The label's own drag, and the plot's pan, never start from the mark.\n" +
    "        tg.on('mousedown', function (event) { event.stopPropagation(); })\n" +
    "          .on('touchstart', function (event) { event.stopPropagation(); })\n" +
    "          .on('click', function (event) {\n" +
    "              event.stopPropagation();\n" +
    "              _shinyInput('gate_tailored_tag', { gate_id: gate.gate_id, client: [event.clientX, event.clientY] });\n" +
    "          });\n" +
    "        return tg;\n" +
    "    }\n\n";
  const tagPatch = tagNeedle +
    "            if (gate.tailored_tag) {\n" +
    "                bg.attr('width', bb.width + 6 + 13);\n" +
    "                _tailoredMark(labelG, gate, bb.x + bb.width + 4, bb.y + bb.height / 2, false);\n" +
    "            }\n";
  const quadrantTagNeedle = "        // Draggable centre handle (selected gate only).\n";
  const quadrantTagPatch =
    "        if (gate.tailored_tag) _tailoredMark(gg, gate, Math.min(W - 20, cxp + 8), Math.max(10, cyp - 12), true);\n\n" +
    quadrantTagNeedle;
  // The helper goes beside _closedLine: the text before _drawGates is another patch's needle.
  const helperNeedle = "    function _closedLine() {\n";
  if (!out.includes("function _tailoredMark(")) {
    if (out.includes(tagNeedle) && out.includes(quadrantTagNeedle) && out.includes(helperNeedle)) {
      out = out.replace(helperNeedle, tagHelper + helperNeedle)
        .replace(tagNeedle, tagPatch)
        .replace(quadrantTagNeedle, quadrantTagPatch);
    } else {
      console.warn("[GateLab] cytof tailored-mark patch did not match — a tailored gate's label carries no mark.");
    }
  }
  return out;
}

/**
 * The gates' line width, from the payload's `gate_line_width` (the Gating tab's Display popover):
 * every gate kind, quadrant arms included, and the tailoring view's dashed versions. A selected
 * gate is drawn 1 px thicker, as the renderer's 2.5 against 1.5 was; a halo under it read as a
 * shadow (David, 2026-10-23). The invisible hit strokes keep their own widths. Without a width the
 * renderer's 1.5 stands.
 */
export function patchGateLineWidth(src: string): string {
  if (src.includes("function _glGateLw(")) return src;
  const helperNeedle = "    function _closedLine() {\n";
  const edits = [
    ["        var lw = isSel ? 2.5 : 1.5;\n", "        var lw = _glGateLw(isSel);\n"],
    [".attr('stroke-width', isSel ? 2.5 : 1.5)", ".attr('stroke-width', _glGateLw(isSel))"],
  ] as const;
  if (!src.includes(helperNeedle) || edits.some(([needle]) => src.split(needle).length !== 2)) {
    console.warn("[GateLab] cytof gate-width patch did not match — gates are drawn at the renderer's own width.");
    return src;
  }
  let out = src.replace(helperNeedle,
    "    // GateLab: the gates' line width from the payload, 1.5 without one; a selected gate 1 px more.\n" +
    "    function _glGateLw(sel) {\n" +
    "        var w = _plotData ? Number(_plotData.gate_line_width) : NaN;\n" +
    "        return (isFinite(w) && w > 0 ? w : 1.5) + (sel ? 1 : 0);\n" +
    "    }\n" + helperNeedle);
  for (const [needle, replacement] of edits) out = out.replace(needle, replacement);
  // The tailoring view's dashed versions of a gate (patchTailoredGates) at the same width.
  out = out.split(".attr('stroke-width', 1.5).attr('stroke-dasharray', '5 4')")
    .join(".attr('stroke-width', _glGateLw()).attr('stroke-dasharray', '5 4')");
  return out;
}

/**
 * Gates without colour (the Display popover's "Coloured gates" off, gateInk.ts): the payload's
 * `gate_style` carries `pub_style` and `label_background`, as mini_plot's does, and the main plot
 * draws a gate's label as black text on a white backing of that opacity, in place of white text
 * on a chip of the gate's colour; a quadrant's labels take the same backing. The ink of the lines
 * comes in the payload as each gate's colour. A tailored gate's mark keeps a dark backing of its
 * own there, since it is drawn in white.
 */
export function patchGateInk(src: string): string {
  if (src.includes("function _glPub(")) return src;
  const helperNeedle = "    function _closedLine() {\n";
  const edits = [
    [".attr('rx', 3).attr('fill', color).attr('fill-opacity', 0.85);\n            var txt = labelG.append('text')\n" +
      "                .attr('text-anchor', 'middle')\n                .attr('fill', 'white').style('font-size', '12px');\n",
      ".attr('rx', 3).attr('fill', _glPub() ? '#ffffff' : color).attr('fill-opacity', _glPub() ? _glBacking() : 0.85);\n" +
      "            var txt = labelG.append('text')\n                .attr('text-anchor', 'middle')\n" +
      "                .attr('fill', _glPub() ? '#000000' : 'white').style('font-size', '12px');\n"],
    ["_tailoredMark(labelG, gate, bb.x + bb.width + 4, bb.y + bb.height / 2, false);",
      "_tailoredMark(labelG, gate, bb.x + bb.width + 4, bb.y + bb.height / 2, _glPub());"],
    [".attr('rx', 2).attr('fill', 'rgba(255,255,255,0.78)');",
      ".attr('rx', 2).attr('fill', '#ffffff').attr('fill-opacity', _glPub() ? _glBacking() : 0.78);"],
  ] as const;
  if (!src.includes(helperNeedle) || edits.some(([needle]) => src.split(needle).length !== 2)) {
    console.warn("[GateLab] cytof gate-ink patch did not match — gate labels keep their coloured chips.");
    return src;
  }
  let out = src.replace(helperNeedle,
    "    // GateLab: gates without colour, and their labels' white backing (0 to 1, 0.85 without one).\n" +
    "    function _glPub() { var gs = _plotData && _plotData.gate_style; return !!(gs && gs.pub_style); }\n" +
    "    function _glBacking() {\n" +
    "        var gs = _plotData && _plotData.gate_style, b = gs ? Number(gs.label_background) : NaN;\n" +
    "        return isFinite(b) ? Math.max(0, Math.min(1, b)) : 0.85;\n" +
    "    }\n" + helperNeedle);
  for (const [needle, replacement] of edits) out = out.replace(needle, replacement);
  return out;
}

/**
 * GateLab's control underlay: the payload may carry `underlay_x_b64` / `underlay_y_b64`, another
 * file's events (an unstimulated or FMO control, say) in the plot's display coordinates, drawn in
 * grey beneath everything else on the canvas so a gate can be placed against them. Grey dots, or
 * in contour mode grey contours (the plot's own density recipe, cached apart from the plot's).
 * `underlay_alpha` (0 to 1, default 0.3) is the dots' opacity; contours, thin lines, are drawn
 * at 8/3 of it, capped at 1, so the default draws them at 0.8.
 * Nothing about the plotted events, their counts or the gates changes.
 */
export function patchControlUnderlay(src: string): string {
  let out = src;
  if (out.includes("function _glDrawUnderlay(")) return out;
  const decodeNeedle =
    "            plotData = Object.assign({}, plotData, decoded);\n";
  const decodePatch =
    "            // GateLab: a control file's events drawn beneath the plot (patchControlUnderlay).\n" +
    "            if (plotData.underlay_x_b64 && plotData.underlay_y_b64) {\n" +
    "                decoded.underlay_x = _decodeFloats(plotData.underlay_x_b64);\n" +
    "                decoded.underlay_y = _decodeFloats(plotData.underlay_y_b64);\n" +
    "            }\n" +
    decodeNeedle;
  const drawNeedle =
    "    function _drawCanvas(zx, zy) {\n" +
    "        _ctx.clearRect(0, 0, PLOT_W, PLOT_H);\n";
  const drawPatch =
    "    // GateLab: the control underlay, grey and beneath everything else (patchControlUnderlay).\n" +
    "    var _glUnderlayCache = null;\n" +
    "    function _glDrawUnderlay(zx, zy) {\n" +
    "        var ux = _plotData && _plotData.underlay_x, uy = _plotData && _plotData.underlay_y;\n" +
    "        if (!ux || !uy || !ux.length) return;\n" +
    "        var n = Math.min(ux.length, uy.length);\n" +
    "        var ua = Number(_plotData.underlay_alpha);\n" +
    "        if (!(ua >= 0 && ua <= 1)) ua = 0.3;\n" +
    "        _ctx.save();\n" +
    "        _ctx.beginPath();\n" +
    "        _ctx.rect(M.left, M.top, W, H);\n" +
    "        _ctx.clip();\n" +
    "        if (_plotData.display_mode !== 'contour' || _panActive) {\n" +
    "            _ctx.fillStyle = '#8c8c8c';\n" +
    "            _ctx.globalAlpha = ua;\n" +
    "            var r = _pointRadius();\n" +
    "            for (var i = 0; i < n; i++) {\n" +
    "                _ctx.beginPath();\n" +
    "                _ctx.arc(_clampPointX(zx, ux[i]), _clampPointY(zy, uy[i]), r, 0, 6.2832);\n" +
    "                _ctx.fill();\n" +
    "            }\n" +
    "            _ctx.restore();\n" +
    "            return;\n" +
    "        }\n" +
    "        // Contours in base-scale pixels, as the plot's own: rebuilt when the points or the base\n" +
    "        // domain change, drawn through the zoom transform.\n" +
    "        var key = [n, ux[0], uy[0], ux[n - 1], uy[n - 1], _xBase.domain().join(','), _yBase.domain().join(','),\n" +
    "                   _plotData.contour_threshold || 5, _plotData.contour_levels || 18, _plotData.kde_bandwidth || 0].join('|');\n" +
    "        if (!_glUnderlayCache || _glUnderlayCache.key !== key) {\n" +
    "            var pts = [];\n" +
    "            for (var j = 0; j < n; j++) {\n" +
    "                var bx = _xBase(ux[j]), by = _yBase(uy[j]);\n" +
    "                if (bx >= 0 && bx <= W && by >= 0 && by <= H) pts.push([bx, by]);\n" +
    "            }\n" +
    "            var contours = [];\n" +
    "            if (pts.length) {\n" +
    "                var kde = d3.contourDensity().x(function (d) { return d[0]; }).y(function (d) { return d[1]; })\n" +
    "                    .size([W, H]).bandwidth(_computeBandwidth(pts));\n" +
    "                var coarse = kde.thresholds(20)(pts);\n" +
    "                var peak = coarse.length ? coarse[coarse.length - 1].value : 0;\n" +
    "                if (peak) {\n" +
    "                    var outer = Math.max(peak * ((_plotData.contour_threshold || 5) / 100), peak * 0.005);\n" +
    "                    var levels = Math.max(2, Math.min(30, Math.round(Number(_plotData.contour_levels) || 18)));\n" +
    "                    contours = kde.thresholds(d3.range(levels).map(function (k) {\n" +
    "                        return Math.exp(Math.log(outer) + (Math.log(peak) - Math.log(outer)) * k / (levels - 1));\n" +
    "                    }))(pts);\n" +
    "                }\n" +
    "            }\n" +
    "            _glUnderlayCache = { key: key, contours: contours };\n" +
    "        }\n" +
    "        _ctx.translate(M.left + _zt.x, M.top + _zt.y);\n" +
    "        _ctx.scale(_zt.k, _zt.k);\n" +
    "        _ctx.strokeStyle = '#9a9a9a';\n" +
    "        _ctx.lineWidth = 1.0 / _zt.k;\n" +
    "        _ctx.globalAlpha = Math.min(1, ua * 8 / 3);\n" +
    "        _glUnderlayCache.contours.forEach(function (contour) {\n" +
    "            contour.coordinates.forEach(function (polygon) {\n" +
    "                polygon.forEach(function (ring) {\n" +
    "                    _ctx.beginPath();\n" +
    "                    ring.forEach(function (pt, k) { if (k === 0) _ctx.moveTo(pt[0], pt[1]); else _ctx.lineTo(pt[0], pt[1]); });\n" +
    "                    _ctx.closePath();\n" +
    "                    _ctx.stroke();\n" +
    "                });\n" +
    "            });\n" +
    "        });\n" +
    "        _ctx.restore();\n" +
    "    }\n\n" +
    drawNeedle +
    "        if (_plotData) _glDrawUnderlay(zx, zy);\n";
  if (out.includes(decodeNeedle) && out.includes(drawNeedle)) {
    out = out.replace(decodeNeedle, decodePatch);
    out = out.replace(drawNeedle, drawPatch);
  } else {
    console.warn("[GateLab] cytof control-underlay patch did not match — a control file cannot be drawn beneath the plot.");
  }
  return out;
}

/**
 * The width the plot's side is taken from, for an area with padding. The plot measures the area's
 * whole width and draws its card 14 px narrower (its side is 32 px less, plus an 18 px Y-title
 * gutter), which fits an area padded 7 px a side, as the Gating tab's grid cells are. The single
 * Gating plot's area is padded 28 px a side, so a plot sized by width ran 42 px past the padding and
 * into the right-hand pane, where the pane's resize strip lay over the plot's grip (David,
 * 2026-11-21). The width used is now at most the area's inner width plus 14 px: an area padded 7 px
 * a side or less is measured as before, a wider padding is allowed for.
 */
export const AVAILABLE_WIDTH_SRC =
  "function _glAvailW(el) {\n" +
  "    var w = (el.getBoundingClientRect().width || el.clientWidth) | 0;\n" +
  "    var cs = window.getComputedStyle(el);\n" +
  "    var inner = w - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0) - (parseFloat(cs.borderLeftWidth) || 0) - (parseFloat(cs.borderRightWidth) || 0);\n" +
  "    return Math.min(w, Math.floor(inner) + 14);\n" +
  "}\n";

export function patchAvailableWidth(src: string): string {
  const pairs: [string, string][] = [
    ["_availW = (_el.getBoundingClientRect().width || _el.clientWidth) | 0;", "_availW = _glAvailW(_el); // GateLab: allows for the area's padding"],
    ["_chkW = (_chkEl.getBoundingClientRect().width || _chkEl.clientWidth) | 0;", "_chkW = _glAvailW(_chkEl); // GateLab: allows for the area's padding"],
  ];
  if (src.includes("_glAvailW(_el); // GateLab")) return src;
  if (pairs.some(([needle]) => src.split(needle).length !== 2) || src.split("    function _init() {").length !== 2) {
    console.warn("[GateLab] cytof available-width patch did not match; a plot in a padded area may run past its padding.");
    return src;
  }
  // Defined beside _init, in the scope both measurements run in.
  let out = src.replace("    function _init() {", `${AVAILABLE_WIDTH_SRC}    function _init() {`);
  for (const [needle, patched] of pairs) out = out.replace(needle, patched);
  return out;
}

/**
 * The plot's side follows the width of the area it sits in, between 380 and 630 px. On a phone
 * the area is about 360 px, so a 380 px plot ran past the right edge and the page scrolled
 * sideways. The floor is 300 px, which keeps 230 px of data between the axes. Gate coordinates
 * are in data units, so nothing but the drawn size changes.
 */
export function patchPlotWidthFloor(src: string): string {
  const needle = "PLOT_W = Math.min(Math.max(380, _availW - 32), 630);";
  const patched = "PLOT_W = Math.min(Math.max(300, _availW - 32), 630); // GateLab: 300 px floor, for phones";
  if (src.includes(patched)) return src;
  if (src.split(needle).length !== 2) {
    console.warn("[GateLab] cytof plot-width patch did not match — the plot is at least 380 px wide.");
    return src;
  }
  return src.replace(needle, patched);
}

/**
 * The plot is laid out again when the area it sits in changes width by more than 30 px; within
 * that it keeps the side it was first drawn at. With several plots on the Gating tab, each in a
 * cell of one size, that left plots a few px apart in size and place, so their 1 px axes and
 * frames fell on different pixels and some read heavier than others. A container marked
 * data-exact-size is laid out again at any change of width, so every plot takes its cell's size.
 */
export function patchExactPlotSize(src: string): string {
  const needle = "if (_chkW >= 50 && Math.abs(_targetW - PLOT_W) > 30) _init();";
  const patched = "if (_chkW >= 50 && Math.abs(_targetW - PLOT_W) > (ctnr.hasAttribute('data-exact-size') ? 0 : 30)) _init(); // GateLab: data-exact-size";
  // The size it compares with is the one _init gives, under the 300 px floor (patchPlotWidthFloor):
  // under the original 380 px one, a plot in an area under 412 px wide was laid out again at every render.
  const targetNeedle = "var _targetW = Math.min(Math.max(380, _chkW - 32), 630);";
  const targetPatched = "var _targetW = Math.min(Math.max(300, _chkW - 32), 630); // GateLab: the floor _init uses";
  // Already applied, perhaps since extended by patchPlotSide.
  if (src.includes("_init(); // GateLab: data-exact-size")) return src;
  if (src.split(needle).length !== 2 || src.split(targetNeedle).length !== 2) {
    console.warn("[GateLab] cytof exact-size patch did not match — several plots may differ in size by a few px.");
    return src;
  }
  return src.replace(targetNeedle, targetPatched).replace(needle, patched);
}

/**
 * No outer tick at either end of an axis. d3 draws one, 6 px long, at each end of the axis line
 * unless told not to; the decade axes were told (tickSizeOuter(0) in _buildLogicleAxis), the
 * evenly spaced and the scatter-log axes were not, so a CyTOF plot drew a short stray tick at the
 * top and bottom of its Y axis and at both ends of its X axis (David, 2026-11-20).
 */
export function patchNoOuterTicks(src: string): string {
  const pairs: [string, string][] = [
    ["d3.axisBottom(zx).ticks(6))", "d3.axisBottom(zx).ticks(6).tickSizeOuter(0))"],
    ["d3.axisLeft(zy).ticks(6))", "d3.axisLeft(zy).ticks(6).tickSizeOuter(0))"],
    ["d3.axisBottom(zx).ticks(5).tickFormat(_scatterTickFormat(xScCf))", "d3.axisBottom(zx).ticks(5).tickFormat(_scatterTickFormat(xScCf)).tickSizeOuter(0)"],
    ["d3.axisLeft(zy).ticks(5).tickFormat(_scatterTickFormat(yScCf))", "d3.axisLeft(zy).ticks(5).tickFormat(_scatterTickFormat(yScCf)).tickSizeOuter(0)"],
  ];
  let out = src;
  for (const [needle, patched] of pairs) {
    if (out.includes(patched)) continue;
    if (out.split(needle).length !== 2) {
      console.warn(`[GateLab] cytof outer-tick patch did not match ${needle}; that axis keeps its end ticks.`);
      continue;
    }
    out = out.replace(needle, patched);
  }
  return out;
}

/** The bounds of a plot side set by its resize grip (data-plot-side), in px. */
export const PLOT_SIDE_RANGE: [number, number] = [300, 1200];

/**
 * A plot side set by the user: a container carrying data-plot-side is drawn at that side (within
 * PLOT_SIDE_RANGE) instead of one fitted to the area it sits in, and is laid out again as soon as
 * it changes. Without the attribute nothing changes. Applied after patchPlotWidthFloor and
 * patchExactPlotSize, whose lines it extends.
 */
export function patchPlotSide(src: string): string {
  const side = (fallback: string) =>
    `(ctnr.hasAttribute('data-plot-side') ? Math.max(${PLOT_SIDE_RANGE[0]}, Math.min(${PLOT_SIDE_RANGE[1]}, Number(ctnr.getAttribute('data-plot-side')) || ${fallback})) : ${fallback})`;
  const pairs: [string, string][] = [
    [
      "PLOT_W = Math.min(Math.max(300, _availW - 32), 630); // GateLab: 300 px floor, for phones",
      `PLOT_W = Math.min(Math.max(300, _availW - 32), 630); // GateLab: 300 px floor, for phones\n        PLOT_W = ${side("PLOT_W")}; // GateLab: data-plot-side`,
    ],
    [
      "var _targetW = Math.min(Math.max(300, _chkW - 32), 630); // GateLab: the floor _init uses",
      `var _targetW = Math.min(Math.max(300, _chkW - 32), 630); // GateLab: the floor _init uses\n            _targetW = ${side("_targetW")}; // GateLab: data-plot-side`,
    ],
    [
      "(ctnr.hasAttribute('data-exact-size') ? 0 : 30)) _init(); // GateLab: data-exact-size",
      "(ctnr.hasAttribute('data-exact-size') || ctnr.hasAttribute('data-plot-side') ? 0 : 30)) _init(); // GateLab: data-exact-size",
    ],
  ];
  let out = src;
  for (const [needle, patched] of pairs) {
    if (out.includes(patched)) continue;
    if (out.split(needle).length !== 2) {
      console.warn("[GateLab] cytof plot-side patch did not match; the plot's resize grip has no effect.");
      return src;
    }
    out = out.replace(needle, patched);
  }
  return out;
}

/**
 * A drag that ends in an edit the renderer does not latch (a quadrant's centre, a curly or
 * spider arm, an ellipse handle, a label) no longer draws the render it deferred during the drag.
 * That payload was built before the edit, so drawing it put the gate back where it was until the
 * app's next paint; on a large file the user's next press could land in that window, on the
 * reverted handle, and the move was lost. The dragged geometry stays drawn, and GatingPlot paints
 * the latest payload itself (it retries a deferred paint, and the edit's commit schedules one).
 * Polygon and rectangle drags are latched (_pendingEdits) and keep their flush.
 */
export function patchStaleDeferredAfterEdit(src: string): string {
  const marker = "// GateLab: the deferred render predates this edit.";
  if (src.includes(marker)) return src;
  const drop = `_deferredPlot = null; ${marker}`;
  let out = src;
  let count = 0;
  // A flush right after one of these edits is reported.
  out = out.replace(
    /(_shinyInput\('(?:gate_quadrant_move|gate_quadrant_curl|gate_quadrant_arm|gate_label_move)',[^;]*?\);\s*\n\s*)_flushDeferredPlot\(\);/g,
    (_match, head: string) => { count++; return `${head}${drop}`; },
  );
  out = out.replace(
    /(_notifyLabelMove\([^;]*?\);\s*\n\s*)_flushDeferredPlot\(\);/g,
    (_match, head: string) => { count++; return `${head}${drop}`; },
  );
  // The ellipse handle's end reports and flushes nothing: its deferred render was left to be
  // drawn by the next flush, whenever that came.
  const ellipseEnd = /(_shinyInput\('ellipse_edit', \{ gate_id: gate\.gate_id,\s*mean: \[E\.m\[0\], E\.m\[1\]\], major: E\.a, minor: E\.b, angle: E\.th,\s*_ts: Date\.now\(\) \}\);)/;
  if (ellipseEnd.test(out)) {
    out = out.replace(ellipseEnd, (head: string) => { count++; return `${head} ${drop}`; });
  }
  if (count < 6) console.warn(`[GateLab] cytof stale-deferred patch matched ${count} of 6 drag ends -- a moved quadrant, arm, ellipse or label may flash back.`);
  return out;
}

/**
 * A gate held on Gating-ML 2.0's standard flog is drawn as it is counted: at or above the display
 * place of raw 0 on each flog axis, which the payload gives as `flog_floor` (gatePayload.ts). Flog
 * has no value at or below raw 0, so an event below it is in no flog gate (biex.ts flogTransform,
 * gates.ts), and a gate whose side reached below zero was drawn holding events it does not count.
 * A rectangle's or polygon's paths are clipped at the floor (its vertex handles are not, so every
 * vertex stays reachable), and a rectangle's side at or below it, open or not, is stroked on it
 * (drawn once per redraw: during a drag it stays where it was until the gate is redrawn); a
 * straight quadrant's lines stop at it, and the box they span, whose
 * lower-left corner is the floor, is drawn as a spider quadrant's box is (dashed, `q-spider-box`).
 * Runs after the curly-quadrant and open-rectangle patches, whose code it hooks into.
 */
export function patchFlogFloor(src: string): string {
  const marker = "// GateLab: gates on a standard flog axis are drawn at or above raw 0.";
  if (src.includes(marker)) return src;
  const helperAnchor = "    function _drawQuadrantGate(gl, gate, zx, zy, isFlipped, isSel) {\n";
  const helpers =
    `    ${marker}\n` +
    "    // The floor's pixel on each plot axis, null where the gate has none (flog_floor is in the\n" +
    "    // gate's own orientation; a flipped gate's x is the plot's y).\n" +
    "    var _flogClipTag = Math.random().toString(36).slice(2, 8), _flogClipSeq = 0;\n" +
    "    function _flogFloorPx(gate, zx, zy, isFlipped) {\n" +
    "        var f = gate.flog_floor || [null, null];\n" +
    "        var fx = isFlipped ? f[1] : f[0], fy = isFlipped ? f[0] : f[1];\n" +
    "        var px = fx == null || !isFinite(fx) ? null : zx(fx), py = fy == null || !isFinite(fy) ? null : zy(fy);\n" +
    "        return { x: px !== null && isFinite(px) ? px : null, y: py !== null && isFinite(py) ? py : null };\n" +
    "    }\n" +
    "    // A clip path over the half-planes at or above the floor (pixel y grows downward), in the\n" +
    "    // gate layer, which every redraw empties; its url, or null.\n" +
    "    function _flogFloorClip(gl, gate, zx, zy, isFlipped) {\n" +
    "        var p = _flogFloorPx(gate, zx, zy, isFlipped);\n" +
    "        if (p.x === null && p.y === null) return null;\n" +
    "        var id = 'gl-flog-clip-' + _flogClipTag + '-' + (++_flogClipSeq);\n" +
    "        var x0 = p.x === null ? -1e6 : p.x, y1 = p.y === null ? 1e6 : p.y;\n" +
    "        gl.append('clipPath').attr('id', id).attr('class', 'flog-floor-clip').append('rect')\n" +
    "            .attr('x', x0).attr('y', -1e6).attr('width', 2e6).attr('height', y1 + 1e6);\n" +
    "        return 'url(#' + id + ')';\n" +
    "    }\n" +
    "    // A straight quadrant's lines stop at the floor, and the box they span is drawn dashed.\n" +
    "    function _flogQuadrantBox(gg, gate, vline, hline, zx, zy, isFlipped, color) {\n" +
    "        var p = _flogFloorPx(gate, zx, zy, isFlipped);\n" +
    "        if (p.x === null && p.y === null) return;\n" +
    "        var bx = p.x === null ? -10 : p.x, by = p.y === null ? H + 10 : p.y;\n" +
    "        vline.attr('y2', Math.min(H, by));\n" +
    "        hline.attr('x1', Math.max(0, bx));\n" +
    "        // Its top and right edges lie past the frame, so only the floor's sides show.\n" +
    "        gg.append('rect').attr('class', 'q-spider-box q-flog-box')\n" +
    "            .attr('x', bx).attr('y', -10)\n" +
    "            .attr('width', Math.max(0, W + 10 - bx)).attr('height', Math.max(0, by + 10))\n" +
    "            .attr('fill', 'none').attr('stroke', color).attr('stroke-width', 1).attr('stroke-opacity', 0.6)\n" +
    "            .attr('stroke-dasharray', '4,3').attr('clip-path', 'url(#cytof-clip)').style('pointer-events', 'none');\n" +
    "    }\n\n";
  const quadNeedle = "        var armH = null, armV = null, armHpx = null, armVpx = null, armHandleSel = [];\n";
  const quadPatch =
    "        if (gate.flog_floor && !arms) _flogQuadrantBox(gg, gate, vline, hline, zx, zy, isFlipped, color);\n" +
    quadNeedle;
  const gateNeedle = "            if (gate.unbounded) gg.attr('clip-path', 'url(#cytof-clip)');\n";
  const gatePatch =
    gateNeedle +
    "            if (gate.flog_floor) {\n" +
    "                var _flc = _flogFloorClip(gl, gate, zx, zy, isFlipped), _flp = _flogFloorPx(gate, zx, zy, isFlipped);\n" +
    "                if (_flc) gg.attr('data-flog-clip', _flc).attr('data-flog-rect', gate.gate_type === 'rectangle' ? '1' : '0')\n" +
    "                    .attr('data-flog-x', _flp.x === null ? '' : _flp.x).attr('data-flog-y', _flp.y === null ? '' : _flp.y);\n" +
    "            }\n";
  const liftNeedle = "        // ── Lift all gate labels to a top layer ──────────────────────────────\n";
  const liftPatch =
    "        // GateLab: a gate on a standard flog axis has its paths clipped at raw 0 (flog_floor);\n" +
    "        // its vertex handles are not, so each stays reachable.\n" +
    "        gl.selectAll('.saved-gate[data-flog-clip]').each(function () {\n" +
    "            var url = this.getAttribute('data-flog-clip'), sel = d3.select(this);\n" +
    "            sel.selectAll('path.gate-hit, path.gate-fill, path.gate-outline, path.gate-bow').attr('clip-path', url);\n" +
    "            // A rectangle's side at or below the floor is drawn on it: the clip alone leaves it unstroked.\n" +
    "            var outline = sel.select('path.gate-outline');\n" +
    "            var pts = this.getAttribute('data-flog-rect') === '1' && !outline.empty() ? outline.datum() : null;\n" +
    "            if (!pts || pts.length < 2) return;\n" +
    "            var fx = this.getAttribute('data-flog-x'), fy = this.getAttribute('data-flog-y');\n" +
    "            fx = fx === '' || fx === null ? null : Number(fx); fy = fy === '' || fy === null ? null : Number(fy);\n" +
    "            var xs = pts.map(function (p) { return p[0]; }), ys = pts.map(function (p) { return p[1]; });\n" +
    "            var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);\n" +
    "            var side = function (ax, ay, bx, by) {\n" +
    "                sel.insert('line', '.gate-label').attr('class', 'gate-flog-side')\n" +
    "                    .attr('x1', ax).attr('y1', ay).attr('x2', bx).attr('y2', by)\n" +
    "                    .attr('stroke', outline.attr('stroke')).attr('stroke-width', outline.attr('stroke-width'))\n" +
    "                    .attr('clip-path', url).style('pointer-events', 'none');\n" +
    "            };\n" +
    "            if (fx !== null && x0 < fx && x1 > fx) side(fx, y0, fx, fy !== null ? Math.min(y1, fy) : y1);\n" +
    "            if (fy !== null && y0 < fy && y1 > fy) side(fx !== null ? Math.max(x0, fx) : x0, fy, x1, fy);\n" +
    "        });\n\n" +
    liftNeedle;
  const needles = [helperAnchor, quadNeedle, gateNeedle, liftNeedle];
  const missing = needles.filter((n) => src.split(n).length !== 2);
  if (missing.length) {
    console.warn(`[GateLab] cytof flog-floor patch matched ${needles.length - missing.length} of ${needles.length} sites -- a gate on a standard flog axis is drawn below raw 0.`);
    return src;
  }
  return src
    .replace(helperAnchor, helpers + helperAnchor)
    .replace(quadNeedle, quadPatch)
    .replace(gateNeedle, gatePatch)
    .replace(liftNeedle, liftPatch);
}

export function patchCytofForGateLab(src: string): string {
  let out = src;
  if (!out.includes("var _glEll = ")) out = ELLIPSE_PIXEL_GEOMETRY_SRC + out;
  out = patchPointSizes(out);
  out = patchOverlayDrawOrder(out);
  out = patchPolygonDraftKeys(out);
  out = patchControlUnderlay(out);
  out = patchAvailableWidth(out);
  out = patchPlotWidthFloor(out);
  out = patchExactPlotSize(out);
  out = patchNoOuterTicks(out);
  out = patchPlotSide(out);

  // In Shiny the plot bundle boots itself after a short delay, because the container may
  // appear after the script. GateLab's React wrapper instead calls render() as soon as the
  // first FCS payload is ready; render() initialises synchronously. Leaving the legacy timer
  // active re-runs _init() ~100 ms later, replacing the freshly painted canvas with a blank
  // one until the next user interaction happens to trigger a redraw.
  const bootNeedle = `if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
            setTimeout(_init, 100);
        });
    } else {
        setTimeout(_init, 100);
    }`;
  const bootPatchedNeedle = "// GateLab: React owns initialisation;";
  if (out.includes(bootNeedle)) {
    out = out.replace(
      bootNeedle,
      `${bootPatchedNeedle} render() calls _init() synchronously when needed.`,
    );
  } else if (!out.includes(bootPatchedNeedle)) {
    console.warn("[GateLab] cytof delayed-boot patch did not match — the first plot may be cleared.");
  }

  // The gates-only fast path copies just gates and selection, so the edge mode would go stale
  // there and switching it would do nothing until something else forced a full render. Carrying
  // it means changing the mode redraws the overlays and leaves the cells alone, like any other
  // gate-only change.
  const fastPathNeedle = "_plotData.selected_gate_id = plotData.selected_gate_id;";
  if (out.includes(fastPathNeedle) && !out.includes("_plotData.gate_edge_mode =")) {
    out = out.replace(
      fastPathNeedle,
      fastPathNeedle + "\n              _plotData.gate_edge_mode = plotData.gate_edge_mode;",
    );
  } else if (!out.includes("_plotData.gate_edge_mode =")) {
    console.warn("[GateLab] cytof gate-edge-mode fast-path patch did not match — the edge toggle may need a full redraw.");
  }

  // The grey companion path: drawn under the straight edges so the user can see how far the real
  // boundary departs from what they drew, without having to switch modes to find out.
  const bowCreateNeedle = "// ── Gate label — data-space centroid + draggable offset ──────";
  if (out.includes(bowCreateNeedle) && !out.includes("'gate-bow'")) {
    out = out.replace(
      bowCreateNeedle,
      "var _bowPts = _bowPx(gate, zx, zy, isFlipped);\n" +
        "              if (_bowPts) {\n" +
        "                  gg.append('path').attr('class', 'gate-bow')\n" +
        "                      .datum(_bowPts).attr('d', line)\n" +
        "                      .attr('fill', 'none')\n" +
        "                      .attr('stroke', '#8a8a8a')\n" +
        "                      .attr('stroke-width', 1)\n" +
        "                      .attr('stroke-opacity', 0.9)\n" +
        "                      .style('pointer-events', 'none');\n" +
        "              }\n\n              " +
        bowCreateNeedle,
    );
  }

  // ...and kept in step during a drag, alongside the three paths already updated in place.
  const bowUpdateNeedle = "gg.select('.gate-outline').datum(pts).attr('d', pathD);";
  if (out.includes(bowUpdateNeedle) && !out.includes("gg.select('.gate-bow')")) {
    out = out.replace(
      bowUpdateNeedle,
      bowUpdateNeedle +
        "\n          var _bowUpd = _bowPx(gate, zx, zy, flipped);\n" +
        "          gg.select('.gate-bow').attr('d', _bowUpd ? line(_bowUpd) : null);",
    );
  }

  // A live drag rewrites gate.vertices in place, but `outline` is computed by React from the
  // gating-space vertices and cannot be recomputed here -- the renderer has no access to the
  // channel transforms. Left alone, the path keeps drawing the pre-drag curve while the handles
  // move, so the edges detach from their own vertices. Dropping the stale outline as the
  // vertices change makes _gateOutlinePts fall back to them, so edges track the drag as straight
  // segments and settle onto the true boundary when React sends the next payload on release.
  // ── Ellipse gates: the payload marks them editable:false ──────────────────────────────────
  // An ellipse is presented to the renderer as its sampled boundary polygon. Body select/move
  // must keep working, but vertex handles would offer 64 draggable sample points whose edits
  // cannot be mapped back to a covariance — so the payload's editable flag now gates the
  // handles, where before the engine hardcoded every gate editable.
  const editableNeedle = "var isEditable = true;";
  if (out.includes(editableNeedle)) {
    out = out.replace(editableNeedle, "var isEditable = gate.editable !== false;");
  } else if (!out.includes("gate.editable !== false")) {
    console.warn("[GateLab] cytof editable patch: needle not found — ellipse gates may grow vertex handles.");
  }

  // ── Ellipse draw mode ─────────────────────────────────────────────────────────────────────
  // Reuses the rectangle rubber-band machinery wholesale: the same mousedown handler and the
  // same _rectStart/_rectCurrent state, so _applyMode's cancel path needs no change. The drag
  // reads centre-out — press at the centre, pull to set the radii — with a live <ellipse>
  // preview, and emits new_gate("ellipse", [[cx,cy],[cx+rx,cy+ry]]) in display coordinates.
  const ellipseModeNeedle = "if (_mode !== 'draw-rect') return;";
  if (out.includes(ellipseModeNeedle)) {
    out = out.replace(ellipseModeNeedle,
      "if (_mode !== 'draw-rect' && _mode !== 'draw-ellipse') return;");
  } else if (!out.includes("_mode !== 'draw-ellipse'")) {
    console.warn("[GateLab] cytof ellipse mode patch: mousedown needle not found — ellipse drawing disabled.");
  }

  const ellipsePreviewNeedle =
    "        dl.append('rect').attr('class', 'rubber-band')\n" +
    "            .attr('x', sx).attr('y', sy)\n" +
    "            .attr('width',  Math.max(0, ex - sx))\n" +
    "            .attr('height', Math.max(0, ey - sy));";
  const ellipsePreviewPatch =
    "        if (_mode === 'draw-ellipse') {\n" +
    "            dl.append('ellipse').attr('class', 'rubber-band')\n" +
    "                .attr('cx', zx(_rectStart.dx)).attr('cy', zy(_rectStart.dy))\n" +
    "                .attr('rx', Math.abs(zx(_rectCurrent.dx) - zx(_rectStart.dx)))\n" +
    "                .attr('ry', Math.abs(zy(_rectCurrent.dy) - zy(_rectStart.dy)));\n" +
    "        } else {\n" +
    ellipsePreviewNeedle + "\n" +
    "        }";
  // The needle survives inside the patch's own else-branch, so idempotency needs the
  // already-patched check on the PRIMARY condition, not only on the warning.
  if (out.includes(ellipsePreviewNeedle) && !out.includes("dl.append('ellipse')")) {
    out = out.replace(ellipsePreviewNeedle, ellipsePreviewPatch);
  } else if (!out.includes("dl.append('ellipse')")) {
    console.warn("[GateLab] cytof ellipse preview patch: needle not found — no live preview while drawing.");
  }

  // The finish branch runs BEFORE the rectangle's min/max, which would average the press point
  // away: for a centre-out ellipse the press point (_rectStart) IS the centre.
  const ellipseFinishNeedle =
    "        _rectCurrent = { dx: zx.invert(px), dy: zy.invert(py) };\n\n" +
    "        var x0 = Math.min(";
  const ellipseFinishPatch =
    "        _rectCurrent = { dx: zx.invert(px), dy: zy.invert(py) };\n\n" +
    "        if (_mode === 'draw-ellipse') {\n" +
    "            var ecx = _rectStart.dx, ecy = _rectStart.dy;\n" +
    "            var erx = Math.abs(_rectCurrent.dx - ecx), ery = Math.abs(_rectCurrent.dy - ecy);\n" +
    "            _rectStart = null; _rectCurrent = null;\n" +
    "            _g.select('.draw-layer').selectAll('*').remove();\n" +
    "            if (Math.abs(zx(ecx + erx) - zx(ecx)) < 5 || Math.abs(zy(ecy + ery) - zy(ecy)) < 5) return;\n" +
    "            _notifyNewGate('ellipse', [[ecx - erx, ecy - ery], [ecx + erx, ecy + ery]]);\n" +
    "            return;\n" +
    "        }\n\n" +
    "        var x0 = Math.min(";
  if (out.includes(ellipseFinishNeedle)) {
    out = out.replace(ellipseFinishNeedle, ellipseFinishPatch);
  } else if (!out.includes("_notifyNewGate('ellipse'")) {
    console.warn("[GateLab] cytof ellipse finish patch: needle not found — ellipse drawing disabled.");
  }

  // ── Ellipse axis handles: resize + rotate ──────────────────────────────────────────────────
  // Injected after the vertex-handle block. A selected gate carrying payload `ellipse` geometry
  // gets four handles at its on-screen vertices: the geometry is display-space (mean, major,
  // minor, angle), and _glEll maps it into pixels so the handles sit at the drawn ellipse's
  // axis ends however the two axes are scaled. Dragging a MAJOR handle sets that axis length
  // and rotates the ellipse to point at the cursor; a MINOR handle does the same with the
  // perpendicular constraint — so rotation needs no separate grip. The drag keeps its own
  // pixel-space axes so the handle under the cursor never swaps with its partner, converts
  // them back to display space for the live ring, and drag end emits ellipse_edit with the
  // display-space parameters, which the app maps back into the gate's covariance.
  const ellipseHandleAnchor =
    "                vertCircles.each(function (d, i) {\n" +
    "                    d3.select(this).call(\n" +
    "                        _makeVertexDrag(gate, i, gg, fillEl, outlineEl,\n" +
    "                                        vertCircles, labelG, zx, zy, isFlipped)\n" +
    "                    );\n" +
    "                });\n" +
    "            }";
  const ellipseHandleBlock = ellipseHandleAnchor + "\n" +
    "            if (isSel && gate.ellipse) {\n" +
    "                var E = { m: [gate.ellipse.mean[0], gate.ellipse.mean[1]],\n" +
    "                          a: gate.ellipse.major, b: gate.ellipse.minor, th: gate.ellipse.angle };\n" +
    "                var _ehC = function (zx2, zy2) { return _glEll.toPx(E.m, zx2, zy2, isFlipped); };\n" +
    "                var _ehPts = function (zx2, zy2) {\n" +
    "                    return _glEll.handlePx(_ehC(zx2, zy2), _glEll.toPixelAxes(E.a, E.b, E.th, zx2, zy2, isFlipped));\n" +
    "                };\n" +
    "                var _ehRing = function () {\n" +
    "                    var out = [], ca = Math.cos(E.th), sa = Math.sin(E.th);\n" +
    "                    for (var i = 0; i < 64; i++) {\n" +
    "                        var t = 2 * Math.PI * i / 64;\n" +
    "                        var px = E.a * Math.cos(t), py = E.b * Math.sin(t);\n" +
    "                        out.push([E.m[0] + px * ca - py * sa, E.m[1] + px * sa + py * ca]);\n" +
    "                    }\n" +
    "                    return out;\n" +
    "                };\n" +
    "                var ehCircles = gg.selectAll('circle.eh')\n" +
    "                    .data(_ehPts(zx, zy))\n" +
    "                    .enter().append('circle').attr('class', 'eh')\n" +
    "                    .attr('cx', function (d) { return d[0]; })\n" +
    "                    .attr('cy', function (d) { return d[1]; })\n" +
    "                    .attr('r', VRAD)\n" +
    "                    .attr('fill', color).attr('fill-opacity', 0.9)\n" +
    "                    .attr('stroke', 'white').attr('stroke-width', 2)\n" +
    "                    .style('cursor', 'grab').style('pointer-events', 'all');\n" +
    "                ehCircles.each(function (d0) {\n" +
    "                    var idx = d0[2], P = null;\n" +
    "                    d3.select(this).call(d3.drag()\n" +
    "                        .on('start', function (event) {\n" +
    "                            _dragging = true; event.sourceEvent.stopPropagation();\n" +
    "                            P = _glEll.toPixelAxes(E.a, E.b, E.th, _zx(), _zy(), isFlipped);\n" +
    "                        })\n" +
    "                        .on('drag', function (event) {\n" +
    "                            var p = _ptr(event), zx2 = _zx(), zy2 = _zy();\n" +
    "                            var c = _ehC(zx2, zy2);\n" +
    "                            var dx = p[0] - c[0], dy = p[1] - c[1];\n" +
    "                            var r = Math.hypot(dx, dy), phi = Math.atan2(dy, dx);\n" +
    "                            if (!(r > 1e-9) || !P) return;\n" +
    "                            // Keep the dragged handle under the cursor: each index has its own\n" +
    "                            // direction relative to the major axis.\n" +
    "                            if (idx === 0) { P.a = r; P.th = phi; }\n" +
    "                            else if (idx === 1) { P.a = r; P.th = phi + Math.PI; }\n" +
    "                            else if (idx === 2) { P.b = r; P.th = phi - Math.PI / 2; }\n" +
    "                            else { P.b = r; P.th = phi + Math.PI / 2; }\n" +
    "                            var D = _glEll.toDisplayAxes(P.a, P.b, P.th, zx2, zy2, isFlipped);\n" +
    "                            E.a = D.a; E.b = D.b; E.th = D.th;\n" +
    "                            gate.outline = null; // ring is stale during a handle drag\n" +
    "                            gate.vertices = _ehRing();\n" +
    "                            _updateGateElements(gate, gg, zx2, zy2, isFlipped);\n" +
    "                            gg.selectAll('circle.eh').data(_glEll.handlePx(c, P))\n" +
    "                                .attr('cx', function (d) { return d[0]; })\n" +
    "                                .attr('cy', function (d) { return d[1]; });\n" +
    "                        })\n" +
    "                        .on('end', function () {\n" +
    "                            _dragging = false;\n" +
    "                            _shinyInput('ellipse_edit', { gate_id: gate.gate_id,\n" +
    "                                mean: [E.m[0], E.m[1]], major: E.a, minor: E.b, angle: E.th,\n" +
    "                                _ts: Date.now() });\n" +
    "                        }));\n" +
    "                });\n" +
    "            }";
  if (out.includes(ellipseHandleAnchor) && !out.includes("gg.selectAll('circle.eh')")) {
    out = out.replace(ellipseHandleAnchor, ellipseHandleBlock);
  } else if (!out.includes("gg.selectAll('circle.eh')")) {
    console.warn("[GateLab] cytof ellipse handle patch: anchor not found — ellipse resize/rotate disabled.");
  }

  // Body-moving a gate goes through _updateGateElements, which repositions the fill, outline,
  // label and `circle.vh` vertex handles — but the ellipse's `circle.eh` axis handles were
  // injected later, so they froze in place until the drag-end payload rebuild. Reposition them
  // from the live ring: a body move only translates the ellipse, so the centre is the ring's
  // centroid and the axis offsets come unchanged from the payload's ellipse geometry. During a
  // HANDLE drag this runs with stale major/minor/angle, but that drag rewrites the same circles
  // from its own live parameters immediately after, in the same call.
  const ehFollowNeedle =
    "        // Update label position — data-space centroid + label_offset (preserves user-moved position)";
  const ehFollowBlock =
    "        // GateLab: ellipse axis handles follow the ring during a body move.\n" +
    "        if (gate.ellipse) {\n" +
    "            var ecx2 = d3.mean(gate.vertices, function (v) { return v[0]; });\n" +
    "            var ecy2 = d3.mean(gate.vertices, function (v) { return v[1]; });\n" +
    "            var ehc2 = _glEll.toPx([ecx2, ecy2], zx, zy, flipped);\n" +
    "            var ehP2 = _glEll.toPixelAxes(gate.ellipse.major, gate.ellipse.minor, gate.ellipse.angle, zx, zy, flipped);\n" +
    "            var ehp2 = _glEll.handlePx(ehc2, ehP2);\n" +
    "            gg.selectAll('circle.eh').each(function (d, i) {\n" +
    "                d3.select(this).attr('cx', ehp2[i][0]).attr('cy', ehp2[i][1]);\n" +
    "            });\n" +
    "        }\n\n" +
    ehFollowNeedle;
  if (out.includes(ehFollowNeedle) && !out.includes("ellipse axis handles follow the ring")) {
    out = out.replace(ehFollowNeedle, ehFollowBlock);
  } else if (!out.includes("ellipse axis handles follow the ring")) {
    console.warn(
      "[GateLab] cytof ellipse handle-follow patch: needle not found — handles will lag a body move.",
    );
  }

  // A dragged or drawn vertex snaps to another gate's vertex within 8 px, or onto its edge within
  // 6 px, so adjacent gates meet without a gap or an overlap where a quadrant gate does not fit.
  // Off with Alt held, or when the plot's snap_to_gates is false (the Gating tab's toggle).
  if (!out.includes("function _snapToGates(")) {
    const helpersAnchor = "    function _makeVertexDrag(gate, vertIdx, gg, fillEl, outlineEl,";
    // A rectangle's box, from its extents in pixels, as its corners in the gate's own order on its
    // own axes, [xmin, ymin], [xmax, ymin], [xmax, ymax], [xmin, ymax]: the order buildPlotGates
    // draws and App's keepOpenSides reads. Put together in pixel order, with the screen's y
    // running down, the corners came back as [xmin, ymax] first, and an open top was written
    // onto the bottom side (second code review, REND-2). Defined inside each function that
    // rebuilds a rectangle, so either can be read on its own.
    const rectInGateOrder =
      "        var _rectInGateOrder = function (x0, x1, y0, y1, flipped, zx, zy) {\n" +
      "            var sx = zx.invert(x1) >= zx.invert(x0) ? [x0, x1] : [x1, x0];\n" +
      "            var sy = zy.invert(y1) >= zy.invert(y0) ? [y0, y1] : [y1, y0];\n" +
      "            // A flipped gate's own x is the screen's y.\n" +
      "            var ga = flipped ? sy : sx, gb = flipped ? sx : sy;\n" +
      "            return [[0, 0], [1, 0], [1, 1], [0, 1]].map(function (c) { return flipped ? [gb[c[1]], ga[c[0]]] : [ga[c[0]], gb[c[1]]]; });\n" +
      "        };\n";
    const helpers =
      "    // GateLab: a dragged or drawn vertex snaps to another gate's vertex within 8 px, or onto\n" +
      "    // its edge within 6 px, so adjacent gates meet without a gap or an overlap. Off with Alt\n" +
      "    // held, or when the plot's snap_to_gates is false. See loadPlots.ts.\n" +
      "    function _otherGatePx(other, zx, zy) {\n" +
      "        if (!_plotData || !other || !other.vertices || other.vertices.length < 2) return null;\n" +
      "        if (other.gate_type !== 'polygon' && other.gate_type !== 'rectangle') return null;\n" +
      "        var xCh = _plotData.x_label, yCh = _plotData.y_label;\n" +
      "        if (other.x_channel === xCh && other.y_channel === yCh) return _toPx(other.vertices, zx, zy);\n" +
      "        if (other.x_channel === yCh && other.y_channel === xCh) return other.vertices.map(function (v) { return [zx(v[1]), zy(v[0])]; });\n" +
      "        return null;\n" +
      "    }\n" +
      "    function _nearestOnSegment(px, py, a, b) {\n" +
      "        var dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;\n" +
      "        var t = len2 > 0 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / len2)) : 0;\n" +
      "        return [a[0] + t * dx, a[1] + t * dy];\n" +
      "    }\n" +
      "    function _snapToGates(gate, px, py, zx, zy, sourceEvent) {\n" +
      "        if (!_plotData || _plotData.snap_to_gates === false || !_plotData.gates) return [px, py];\n" +
      "        // Alt places a point freely; Shift is the angle hold's, which has the last word instead.\n" +
      "        if (sourceEvent && (sourceEvent.altKey || sourceEvent.shiftKey)) return [px, py];\n" +
      "        var VERTEX_PX = 8, EDGE_PX = 6;\n" +
      "        var vertex = null, vertexD = Infinity, edge = null, edgeD = Infinity;\n" +
      "        _plotData.gates.forEach(function (other) {\n" +
      "            if (!other || (gate && other.gate_id === gate.gate_id)) return;\n" +
      "            var pts = _otherGatePx(other, zx, zy);\n" +
      "            if (!pts) return;\n" +
      "            for (var i = 0; i < pts.length; i++) {\n" +
      "                var d = Math.hypot(pts[i][0] - px, pts[i][1] - py);\n" +
      "                if (d < vertexD) { vertexD = d; vertex = pts[i]; }\n" +
      "                var q = _nearestOnSegment(px, py, pts[i], pts[(i + 1) % pts.length]);\n" +
      "                var e = Math.hypot(q[0] - px, q[1] - py);\n" +
      "                if (e < edgeD) { edgeD = e; edge = q; }\n" +
      "            }\n" +
      "        });\n" +
      "        if (vertex && vertexD <= VERTEX_PX) return [vertex[0], vertex[1]];\n" +
      "        if (edge && edgeD <= EDGE_PX) return edge;\n" +
      "        // The plot's own borders snap like a neighbour's edge: the axis limits, in pixels.\n" +
      "        if (_plotData.x_range && _plotData.y_range) {\n" +
      "            var sx = [zx(_plotData.x_range[0]), zx(_plotData.x_range[1])], sy = [zy(_plotData.y_range[0]), zy(_plotData.y_range[1])];\n" +
      "            var out = [px, py];\n" +
      "            sx.forEach(function (b) { if (Math.abs(px - b) <= EDGE_PX) out[0] = b; });\n" +
      "            sy.forEach(function (b) { if (Math.abs(py - b) <= EDGE_PX) out[1] = b; });\n" +
      "            return out;\n" +
      "        }\n" +
      "        return [px, py];\n" +
      "    }\n" +
      "    // A moved gate snaps as a whole: the vertex nearest another gate lands on it, and the\n" +
      "    // rest follow, so a whole border can be laid against a neighbour's.\n" +
      "    function _snapGateMove(gate, zx, zy, flipped, sourceEvent) {\n" +
      "        if (!_plotData || _plotData.snap_to_gates === false || !_plotData.gates) return;\n" +
      "        if (sourceEvent && (sourceEvent.altKey || sourceEvent.shiftKey)) return;\n" +
      "        var best = null, bestD = Infinity;\n" +
      "        gate.vertices.forEach(function (v) {\n" +
      "            var px = flipped ? zx(v[1]) : zx(v[0]), py = flipped ? zy(v[0]) : zy(v[1]);\n" +
      "            var s = _snapToGates(gate, px, py, zx, zy, null);\n" +
      "            var d = Math.hypot(s[0] - px, s[1] - py);\n" +
      "            if (d > 0 && d < bestD) { bestD = d; best = [s[0] - px, s[1] - py]; }\n" +
      "        });\n" +
      "        if (!best) return;\n" +
      "        var ddx = zx.invert(best[0]) - zx.invert(0), ddy = zy.invert(best[1]) - zy.invert(0);\n" +
      "        gate.vertices = gate.vertices.map(function (v) { return flipped ? [v[0] + ddy, v[1] + ddx] : [v[0] + ddx, v[1] + ddy]; });\n" +
      "    }\n" +
      "    // GateLab: \"Extend to edges\". The selected polygon or rectangle grows outward. A side is a run\n" +
      "    // of consecutive edges facing the same way (left, right, up or down), and it moves as one: to\n" +
      "    // the first facing edge of another gate in its way, landing on that edge's line when it faces\n" +
      "    // that one edge (a sloped one counts), else moving until it touches the nearer of them; to the\n" +
      "    // plot's edge when nothing is in the way. Both ways: a side short of its stop is pushed out, a\n" +
      "    // side past it is brought back, and no vertex ends beyond the axis range. A corner goes where\n" +
      "    // its two sides' lines meet. A rectangle stays a rectangle: its side stops where it touches.\n" +
      "    function _extendSelectedGateToEdges(gateId) {\n" +
      rectInGateOrder +
      "        if (!_plotData || !_plotData.gates || !_plotData.x_range || !_plotData.y_range || !_xBase) return false;\n" +
      "        var zx = _zx(), zy = _zy();\n" +
      "        var xCh = _plotData.x_label, yCh = _plotData.y_label;\n" +
      "        var orient = function (g) {\n" +
      "            if (!g || !g.vertices) return null;\n" +
      "            if (g.x_channel === xCh && g.y_channel === yCh) return 'normal';\n" +
      "            if (g.x_channel === yCh && g.y_channel === xCh) return 'flipped';\n" +
      "            return null;\n" +
      "        };\n" +
      "        var toPx = function (g, v) { return orient(g) === 'flipped' ? [zx(v[1]), zy(v[0])] : [zx(v[0]), zy(v[1])]; };\n" +
      "        var gate = null;\n" +
      "        var wanted = gateId || _plotData.selected_gate_id;\n" +
      "        _plotData.gates.forEach(function (g) { if (g && g.gate_id === wanted) gate = g; });\n" +
      "        if (!gate || !orient(gate) || gate.vertices.length < 3 || (gate.gate_type !== 'polygon' && gate.gate_type !== 'rectangle')) return false;\n" +
      "        var pts = gate.vertices.map(function (v) { return toPx(gate, v); });\n" +
      "        var n = pts.length;\n" +      "        var start = pts;\n" +
      "        var centroid = function (q) { var c = [0, 0]; q.forEach(function (p) { c[0] += p[0] / q.length; c[1] += p[1] / q.length; }); return c; };\n" +
      "        var segDist = function (p, a, b) {\n" +
      "            var ex = b[0] - a[0], ey = b[1] - a[1], L = ex * ex + ey * ey;\n" +
      "            var t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / L)) : 0;\n" +
      "            return Math.hypot(p[0] - a[0] - t * ex, p[1] - a[1] - t * ey);\n" +
      "        };\n" +
      "        // Every edge of every other gate on these axes, with the normal that points out of its gate:\n" +
      "        // only an edge facing the pushed side stands in its way, never a gate's far side.\n" +
      "        var walls = [];\n" +
      "        _plotData.gates.forEach(function (g) {\n" +
      "            if (!g || g === gate || g.gate_id === gate.gate_id || !orient(g) || g.vertices.length < 2) return;\n" +
      "            if (g.gate_type !== 'polygon' && g.gate_type !== 'rectangle') return;\n" +
      "            var q = g.vertices.map(function (v) { return toPx(g, v); });\n" +
      "            if (q.length === 2) q = [[q[0][0], q[0][1]], [q[1][0], q[0][1]], [q[1][0], q[1][1]], [q[0][0], q[1][1]]];\n" +
      "            var c = centroid(q);\n" +
      "            for (var i = 0; i < q.length; i++) {\n" +
      "                var a = q[i], b = q[(i + 1) % q.length], ex = b[0] - a[0], ey = b[1] - a[1], len = Math.hypot(ex, ey);\n" +
      "                if (len < 1e-6) continue;\n" +
      "                var nx = -ey / len, ny = ex / len;\n" +
      "                if ((c[0] - a[0]) * nx + (c[1] - a[1]) * ny > 0) { nx = -nx; ny = -ny; }\n" +
      "                walls.push({ a: a, b: b, nx: nx, ny: ny, poly: q, index: i });\n" +
      "            }\n" +
      "        });\n" +
      "        var xs = [zx(_plotData.x_range[0]), zx(_plotData.x_range[1])], ys = [zy(_plotData.y_range[0]), zy(_plotData.y_range[1])];\n" +
      "        var bx = [Math.min(xs[0], xs[1]), Math.max(xs[0], xs[1])], by = [Math.min(ys[0], ys[1]), Math.max(ys[0], ys[1])];\n" +
      "        var BEHIND = 12, SLACK = 4, ACROSS = Math.cos(45 * Math.PI / 180);\n" +
      "        var inside = function (p, poly) {\n" +
      "            var c = false;\n" +
      "            for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {\n" +
      "                var xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];\n" +
      "                if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) c = !c;\n" +
      "            }\n" +
      "            return c;\n" +
      "        };\n" +
      "        // A point that crossed into a gate is behind the gate's edge nearest to it, not behind\n" +
      "        // whichever of the gate's edges a ray happens to reach.\n" +
      "        var behindWall = function (p, w) {\n" +
      "            if (!inside(p, w.poly)) return false;\n" +
      "            var own = segDist(p, w.a, w.b);\n" +
      "            if (own <= 0.5) return false;\n" +
      "            for (var i = 0; i < w.poly.length; i++) {\n" +
      "                if (i !== w.index && segDist(p, w.poly[i], w.poly[(i + 1) % w.poly.length]) < own) return false;\n" +
      "            }\n" +
      "            return true;\n" +
      "        };\n" +
      "        // Where the ray from p along d meets the segment a-b: the distance along d, else null.\n" +
      "        var hit = function (p, d, a, b) {\n" +
      "            var ex = b[0] - a[0], ey = b[1] - a[1], den = d[0] * ey - d[1] * ex;\n" +
      "            if (Math.abs(den) < 1e-9) return null;\n" +
      "            var wx = a[0] - p[0], wy = a[1] - p[1];\n" +
      "            var t = (wx * ey - wy * ex) / den, s = (wx * d[1] - wy * d[0]) / den;\n" +
      "            var slack = SLACK / (Math.hypot(ex, ey) || 1);\n" +
      "            return s < -slack || s > 1 + slack ? null : t;\n" +
      "        };\n" +
      "        var meet = function (L1, L2) {\n" +
      "            var den = L1.u[0] * L2.u[1] - L1.u[1] * L2.u[0];\n" +
      "            if (Math.abs(den) < 1e-6) return null;\n" +
      "            var t = ((L2.p[0] - L1.p[0]) * L2.u[1] - (L2.p[1] - L1.p[1]) * L2.u[0]) / den;\n" +
      "            return [L1.p[0] + t * L1.u[0], L1.p[1] + t * L1.u[1]];\n" +
      "        };\n" +
      "        var along = function (p, L) { return meet({ p: p, u: L.d }, L) || p; };\n" +
      "        // One pass: the way each edge faces, the runs of edges facing one way, per run the line its\n" +
      "        // edges land on and the direction they travel, then each corner where its two lines meet.\n" +
      "        var settle = function (pts, prev, crossed) {\n" +
      "            var c0 = centroid(pts);\n" +
      "            var edges = pts.map(function (a, i) {\n" +
      "                var b = pts[(i + 1) % n], ex = b[0] - a[0], ey = b[1] - a[1], len = Math.hypot(ex, ey);\n" +
      "                if (len < 1e-6) return null;\n" +
      "                var nx = -ey / len, ny = ex / len;\n" +
      "                if ((c0[0] - a[0]) * nx + (c0[1] - a[1]) * ny > 0) { nx = -nx; ny = -ny; }\n" +
      "                var d = Math.abs(nx) >= Math.abs(ny) ? [nx > 0 ? 1 : -1, 0] : [0, ny > 0 ? 1 : -1];\n" +
      "                return { a: a, b: b, u: [ex / len, ey / len], d: d, key: d[0] + ',' + d[1], line: null };\n" +
      "            });\n" +
      "            // Runs of consecutive edges facing the same way, cyclic: start after a change of way.\n" +
      "            var first = 0;\n" +
      "            for (var i = 0; i < n; i++) { var prevEdge = edges[(i - 1 + n) % n], cur = edges[i]; if (cur && (!prevEdge || prevEdge.key !== cur.key)) { first = i; break; } }\n" +
      "            var runs = [], run = null;\n" +
      "            for (var k = 0; k < n; k++) {\n" +
      "                var ei = (first + k) % n, e = edges[ei];\n" +
      "                if (!e) { run = null; continue; }\n" +
      "                if (!run || run.key !== e.key) { run = { key: e.key, d: e.d, edges: [], first: ei, last: ei }; runs.push(run); }\n" +
      "                run.edges.push(e); run.last = ei;\n" +
      "            }\n" +
      "            // A wall lies along a line when both its ends are within a couple of pixels of it.\n" +
      "            var onLine = function (L, w) {\n" +
      "                if (!L) return false;\n" +
      "                var off = function (q) { return Math.abs((q[0] - L.p[0]) * L.u[1] - (q[1] - L.p[1]) * L.u[0]); };\n" +
      "                return off(w.a) <= 2 && off(w.b) <= 2;\n" +
      "            };\n" +
      "            runs.forEach(function (run) {\n" +
      "                var d = run.d, best = null, hits = [];\n" +
      "                // A neighbour the first pass grew over (crossed) stops the side even from behind it.\n" +
      "                // Only past the gate's own extent that way: a neighbour beside another side is that side's.\n" +
      "                var startFar = -Infinity; start.forEach(function (q) { startFar = Math.max(startFar, q[0] * d[0] + q[1] * d[1]); });\n" +
      "                var stops = function (w) { return crossed && crossed.indexOf(w.poly) !== -1 && Math.min(w.a[0] * d[0] + w.a[1] * d[1], w.b[0] * d[0] + w.b[1] * d[1]) >= startFar - 0.5; };\n" +
      "                var note = function (t, w, p) { if (t === null) return; if (t < -BEHIND && !behindWall(p, w) && !stops(w)) return; hits.push({ t: t, wall: w }); if (!best || t < best.t) best = { t: t, wall: w }; };\n" +
      "                var far = -Infinity;\n" +
      "                // A neighbour touching the side only at a corner does not block it when the side\n" +
      "                // adjacent at that corner lies on the neighbour's line (as the previous pass placed\n" +
      "                // it): the corner then slides along that line where the two sides' lines meet, and\n" +
      "                // the side goes on to its own stop. Otherwise the neighbour blocks as any other.\n" +
      "                var resting = [];\n" +
      "                if (prev) [[run.edges[0].a, prev[(run.first - 1 + n) % n]], [run.edges[run.edges.length - 1].b, prev[(run.last + 1) % n]]].forEach(function (end) {\n" +
      "                    walls.forEach(function (w) {\n" +
      "                        if (w.nx * d[0] + w.ny * d[1] > -0.1 || resting.indexOf(w) !== -1) return;\n" +
      "                        var t = hit(end[0], d, w.a, w.b);\n" +
      "                        if (t !== null && Math.abs(t) <= 2 && onLine(end[1], w)) resting.push(w);\n" +
      "                    });\n" +
      "                });\n" +
      "                run.edges.forEach(function (e) {\n" +
      "                    var m = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2];\n" +
      "                    [e.a, e.b].forEach(function (p) { far = Math.max(far, p[0] * d[0] + p[1] * d[1]); });\n" +
      "                    walls.forEach(function (w) {\n" +
      "                        if (w.nx * d[0] + w.ny * d[1] > -0.1) return; // not facing the side: a far side or one running alongside\n" +
      "                        if (resting.indexOf(w) !== -1) return;\n" +
      "                        [e.a, e.b, m].forEach(function (p) { note(hit(p, d, w.a, w.b), w, p); });\n" +
      "                        // The wall's own corners, which the side may reach before its corners reach the wall.\n" +
      "                        [w.a, w.b].forEach(function (q) { var t = hit(q, [-d[0], -d[1]], e.a, e.b); if (t !== null) note(t, w, [q[0] - d[0] * t, q[1] - d[1] * t]); });\n" +
      "                    });\n" +
      "                });\n" +
      "                var limit = d[0] ? (d[0] > 0 ? bx[1] : -bx[0]) - far : (d[1] > 0 ? by[1] : -by[0]) - far;\n" +
      "                if (best && best.t <= limit + SLACK) {\n" +
      "                    var w = best.wall, wx = w.b[0] - w.a[0], wy = w.b[1] - w.a[1], wl = Math.hypot(wx, wy) || 1;\n" +
      "                    var across = Math.abs((wx * d[0] + wy * d[1]) / wl) <= ACROSS;\n" +
      "                    var oneWall = hits.length >= 2 && hits.every(function (h) { return h.wall === w; });\n" +
      "                    var land = gate.gate_type === 'polygon' && across && oneWall ? { p: w.a, u: [wx / wl, wy / wl] } : null;\n" +
      "                    run.edges.forEach(function (e) { e.line = land ? { p: land.p, u: land.u, d: d } : { p: [e.a[0] + d[0] * best.t, e.a[1] + d[1] * best.t], u: e.u, d: d }; });\n" +
      "                } else {\n" +
      "                    var bound = d[0] ? { p: [d[0] > 0 ? bx[1] : bx[0], 0], u: [0, 1], d: d } : { p: [0, d[1] > 0 ? by[1] : by[0]], u: [1, 0], d: d };\n" +
      "                    run.edges.forEach(function (e) { e.line = bound; });\n" +
      "                }\n" +
      "            });\n" +
      "            return { lines: edges.map(function (e) { return e && e.line; }), pts: pts.map(function (p, i) {\n" +
      "                var before = edges[(i - 1 + n) % n], after = edges[i];\n" +
      "                var L1 = before && before.line, L2 = after && after.line;\n" +
      "                if (L1 && L2) return meet(L1, L2) || along(p, L2);\n" +
      "                return L2 ? along(p, L2) : L1 ? along(p, L1) : p;\n" +
      "            }) };\n" +
      "        };\n" +
      "        // Twice: a side measured before a neighbouring side moved is measured again after it did,\n" +
      "        // and a corner resting on a neighbour can slide once its adjacent side's line is known.\n" +
      "        // GateLab: a neighbour past a corner is in front of neither side, so both sides ran to the\n" +
      "        // plot's edge and the corner swept over it (the B3 geometry check, extend-over-diagonal-\n" +
      "        // sibling). A neighbour the first pass came to overlap, and the gate did not before, is a\n" +
      "        // stop for the second pass even though it is behind the side, which brings the sides that\n" +
      "        // swept over it back to its facing edges.\n" +
      "        var segsCross = function (a, b, c, e) {\n" +
      "            var d1 = (e[0] - c[0]) * (a[1] - c[1]) - (e[1] - c[1]) * (a[0] - c[0]);\n" +
      "            var d2 = (e[0] - c[0]) * (b[1] - c[1]) - (e[1] - c[1]) * (b[0] - c[0]);\n" +
      "            var d3 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);\n" +
      "            var d4 = (b[0] - a[0]) * (e[1] - a[1]) - (b[1] - a[1]) * (e[0] - a[0]);\n" +
      "            return d1 * d2 < 0 && d3 * d4 < 0;\n" +
      "        };\n" +
      "        var overlaps = function (P, Q) {\n" +
      "            var shrink = function (R) { var c = centroid(R); return R.map(function (p) { return [c[0] + (p[0] - c[0]) * 0.999, c[1] + (p[1] - c[1]) * 0.999]; }); };\n" +
      "            var p = shrink(P), q = shrink(Q);\n" +
      "            if (p.some(function (v) { return inside(v, q); }) || q.some(function (v) { return inside(v, p); })) return true;\n" +
      "            for (var i = 0; i < p.length; i++) for (var j = 0; j < q.length; j++) if (segsCross(p[i], p[(i + 1) % p.length], q[j], q[(j + 1) % q.length])) return true;\n" +
      "            return false;\n" +
      "        };\n" +
      "        var pass1 = settle(pts, null);\n" +
      "        var crossed = [], out = null;\n" +
      "        var cross = function (shape) {\n" +
      "            var more = false;\n" +
      "            walls.forEach(function (w) { if (crossed.indexOf(w.poly) === -1 && overlaps(shape, w.poly) && !overlaps(pts, w.poly)) { crossed.push(w.poly); more = true; } });\n" +
      "            return more;\n" +
      "        };\n" +
      "        cross(pass1.pts);\n" +
      "        for (var round = 0; round < 3; round++) {\n" +
      "            out = settle(pass1.pts, pass1.lines, crossed).pts;\n" +
      "            if (!cross(out)) break;\n" +
      "        }\n" +
      "        // Two sides that met on one line leave a corner twice over; keep one.\n" +
      "        var tidy = [];\n" +
      "        out.forEach(function (p) { var last = tidy[tidy.length - 1]; if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.5) tidy.push(p); });\n" +
      "        if (tidy.length > 1 && Math.hypot(tidy[0][0] - tidy[tidy.length - 1][0], tidy[0][1] - tidy[tidy.length - 1][1]) <= 0.5) tidy.pop();\n" +
      "        if (tidy.length < 3) return false;\n" +
      "        tidy = tidy.map(function (p) { return [Math.min(bx[1], Math.max(bx[0], p[0])), Math.min(by[1], Math.max(by[0], p[1]))]; });\n" +
      "        if (gate.gate_type === 'rectangle') {\n" +
      "            var qx = tidy.map(function (p) { return p[0]; }), qy = tidy.map(function (p) { return p[1]; });\n" +
      "            var x0 = Math.min.apply(null, qx), x1 = Math.max.apply(null, qx), y0 = Math.min.apply(null, qy), y1 = Math.max.apply(null, qy);\n" +
      "            tidy = _rectInGateOrder(x0, x1, y0, y1, orient(gate) === 'flipped', zx, zy);\n" +
      "        }\n" +
      "        var changed = tidy.length !== n || tidy.some(function (p, i) { return Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]) > 0.01; });\n" +
      "        if (!changed) return false;\n" +
      "        var flipped = orient(gate) === 'flipped';\n" +
      "        gate.vertices = tidy.map(function (p) { return flipped ? [zy.invert(p[1]), zx.invert(p[0])] : [zx.invert(p[0]), zy.invert(p[1])]; });\n" +
      "        _notifyGateEdit(gate);\n" +
      "        _drawGates(zx, zy);\n" +
      "        return true;\n" +
      "    }\n" +
      "    // GateLab: \"Close gaps\". The facing edges of neighbouring gates, near-parallel, within\n" +
      "    // GAP_PX of each other and overlapping along their length, are grouped; one line is fitted\n" +
      "    // through every endpoint of a group, axis-aligned when a rectangle's edge is in it, and the\n" +
      "    // endpoints move onto it, so the gates touch along a shared segment with neither a gap nor a\n" +
      "    // sliver of overlap. Acts on the gates named, else on every polygon and rectangle drawn here.\n" +
      "    function _closeGateGaps(gateIds, focus) {\n" +
      rectInGateOrder +
      "        if (!_plotData || !_plotData.gates || !_xBase) return false;\n" +
      "        var zx = _zx(), zy = _zy();\n" +
      "        var want = null;\n" +
      "        if (gateIds && gateIds.length) { want = {}; gateIds.forEach(function (id) { want[id] = true; }); }\n" +
      "        var xCh = _plotData.x_label, yCh = _plotData.y_label;\n" +
      "        var GAP_PX = 30, PARALLEL = Math.cos(30 * Math.PI / 180), MIN_OVERLAP = 12;\n" +
      "        var entries = [];\n" +
      "        _plotData.gates.forEach(function (g) {\n" +
      "            if (!g || !g.vertices || g.vertices.length < 3) return;\n" +
      "            if (g.gate_type !== 'polygon' && g.gate_type !== 'rectangle') return;\n" +
      "            if (want && !want[g.gate_id]) return;\n" +
      "            var flipped = g.x_channel === yCh && g.y_channel === xCh;\n" +
      "            if (!flipped && !(g.x_channel === xCh && g.y_channel === yCh)) return;\n" +
      "            var px = g.vertices.map(function (v) { return flipped ? [zx(v[1]), zy(v[0])] : [zx(v[0]), zy(v[1])]; });\n" +
      "            entries.push({ gate: g, flipped: flipped, px: px, changed: false });\n" +
      "        });\n" +
      "        if (entries.length < 2) return false;\n" +
      "        var edges = [];\n" +
      "        entries.forEach(function (e, gi) {\n" +
      "            var n = e.px.length, cx = 0, cy = 0;\n" +
      "            e.px.forEach(function (p) { cx += p[0] / n; cy += p[1] / n; });\n" +
      "            for (var i = 0; i < n; i++) {\n" +
      "                var a = e.px[i], b = e.px[(i + 1) % n];\n" +
      "                var dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);\n" +
      "                if (len < 1e-6) continue;\n" +
      "                // Outward normal: the perpendicular that points away from the gate's centroid.\n" +
      "                var nx = -dy / len, ny = dx / len;\n" +
      "                if ((cx - a[0]) * nx + (cy - a[1]) * ny > 0) { nx = -nx; ny = -ny; }\n" +
      "                edges.push({ g: gi, i: i, j: (i + 1) % n, a: a, b: b, ux: dx / len, uy: dy / len, nx: nx, ny: ny, len: len });\n" +
      "            }\n" +
      "        });\n" +
      "        var along = function (p, e) { return (p[0] - e.a[0]) * e.ux + (p[1] - e.a[1]) * e.uy; };\n" +
      "        var apart = function (p, e) { return Math.abs((p[0] - e.a[0]) * -e.uy + (p[1] - e.a[1]) * e.ux); };\n" +
      "        var parent = edges.map(function (_, i) { return i; });\n" +
      "        var find = function (i) { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };\n" +
      "        var any = false;\n" +
      "        for (var i = 0; i < edges.length; i++) for (var j = i + 1; j < edges.length; j++) {\n" +
      "            var e1 = edges[i], e2 = edges[j];\n" +
      "            if (e1.g === e2.g) continue;\n" +
      "            // With a focus gate, only the gaps between it and its neighbours close.\n" +
      "            if (focus && entries[e1.g].gate.gate_id !== focus && entries[e2.g].gate.gate_id !== focus) continue;\n" +
      "            if (Math.abs(e1.ux * e2.ux + e1.uy * e2.uy) < PARALLEL) continue;\n" +
      "            if (e1.nx * e2.nx + e1.ny * e2.ny > 0) continue; // both face the same way: not a gap\n" +
      "            if ((apart(e2.a, e1) + apart(e2.b, e1)) / 2 > GAP_PX) continue;\n" +
      "            var lo = Math.max(0, Math.min(along(e2.a, e1), along(e2.b, e1)));\n" +
      "            var hi = Math.min(e1.len, Math.max(along(e2.a, e1), along(e2.b, e1)));\n" +
      "            if (hi - lo < Math.min(MIN_OVERLAP, 0.4 * Math.min(e1.len, e2.len))) continue;\n" +
      "            parent[find(i)] = find(j); any = true;\n" +
      "        }\n" +
      "        if (!any) return false;\n" +
      "        var groups = {};\n" +
      "        edges.forEach(function (e, i) { var r = find(i); (groups[r] = groups[r] || []).push(e); });\n" +
      "        // One line per group; a vertex names every line it must lie on, and a vertex on two lines\n" +
      "        // goes to their intersection, so a corner shared by two closed gaps closes both.\n" +
      "        var lines = [], onLines = entries.map(function (e) { return e.px.map(function () { return []; }); });\n" +
      "        // GateLab: the line each edge (by its first vertex) was put on, for the vertex split below.\n" +
      "        var edgeLine = entries.map(function (e) { return e.px.map(function () { return -1; }); });\n" +
      "        Object.keys(groups).forEach(function (key) {\n" +
      "            var group = groups[key];\n" +
      "            if (group.length < 2) return;\n" +
      "            var pts = [];\n" +
      "            group.forEach(function (e) { pts.push(e.a, e.b); });\n" +
      "            var mx = 0, my = 0;\n" +
      "            pts.forEach(function (p) { mx += p[0]; my += p[1]; });\n" +
      "            mx /= pts.length; my /= pts.length;\n" +
      "            var rect = null;\n" +
      "            group.forEach(function (e) { if (entries[e.g].gate.gate_type === 'rectangle') rect = e; });\n" +
      "            var ux, uy;\n" +
      "            if (rect) { if (Math.abs(rect.ux) >= Math.abs(rect.uy)) { ux = 1; uy = 0; } else { ux = 0; uy = 1; } }\n" +
      "            else {\n" +
      "                var sxx = 0, sxy = 0, syy = 0;\n" +
      "                pts.forEach(function (p) { var dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; });\n" +
      "                var theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);\n" +
      "                ux = Math.cos(theta); uy = Math.sin(theta);\n" +
      "            }\n" +
      "            var li = lines.push({ mx: mx, my: my, ux: ux, uy: uy }) - 1;\n" +
      "            group.forEach(function (e) { onLines[e.g][e.i].push(li); onLines[e.g][e.j].push(li); edgeLine[e.g][e.i] = li; });\n" +
      "        });\n" +
      "        var project = function (p, L) { var t = (p[0] - L.mx) * L.ux + (p[1] - L.my) * L.uy; return [L.mx + t * L.ux, L.my + t * L.uy]; };\n" +
      "        // GateLab: a polygon vertex between two edges on two nearly parallel lines (a side running\n" +
      "        // over two neighbours) has no intersection to go to. Put on the first line only, the next\n" +
      "        // edge left its neighbour's line, leaving a gap and an overlap there; it is split instead,\n" +
      "        // one point on each line, so each edge lies on its own neighbour's line.\n" +
      "        var split = entries.map(function (e) { return e.px.map(function () { return null; }); });\n" +
      "        entries.forEach(function (entry, gi) {\n" +
      "            var n = entry.px.length;\n" +
      "            entry.px.forEach(function (p, i) {\n" +
      "                var ids = onLines[gi][i]; if (!ids.length) return;\n" +
      "                var seen = {}, own = ids.filter(function (id) { if (seen[id]) return false; seen[id] = true; return true; });\n" +
      "                var q = project(p, lines[own[0]]);\n" +
      "                if (own.length > 1) {\n" +
      "                    var A = lines[own[0]], B = lines[own[1]], cross = A.ux * B.uy - A.uy * B.ux;\n" +
      "                    if (Math.abs(cross) > 0.05) {\n" +
      "                        var t = ((B.mx - A.mx) * B.uy - (B.my - A.my) * B.ux) / cross;\n" +
      "                        q = [A.mx + t * A.ux, A.my + t * A.uy];\n" +
      "                    } else if (entry.gate.gate_type === 'polygon') {\n" +
      "                        var before = edgeLine[gi][(i - 1 + n) % n], after = edgeLine[gi][i];\n" +
      "                        if (before >= 0 && after >= 0 && before !== after) {\n" +
      "                            q = project(p, lines[before]);\n" +
      "                            var q2 = project(p, lines[after]);\n" +
      "                            if (Math.hypot(q2[0] - q[0], q2[1] - q[1]) > 0.5) { split[gi][i] = q2; entry.changed = true; }\n" +
      "                        }\n" +
      "                    }\n" +
      "                }\n" +
      "                if (Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-6) { entry.px[i] = q; entry.changed = true; }\n" +
      "            });\n" +
      "        });\n" +
      "        // GateLab: a polygon drawn curved on these axes (its payload carries an outline: its edges\n" +
      "        // are straight in its own space, not on the screen) takes the other gates' ends on each\n" +
      "        // shared line as vertices of its own, so the gates hold the same points along the line and\n" +
      "        // each stretch between two of them is one edge in their space. Each bent its own way\n" +
      "        // between its own ends before, leaving a gap and an overlap (second code review, REND-4).\n" +
      "        var added = entries.map(function (e) { return e.px.map(function () { return []; }); });\n" +
      "        Object.keys(groups).forEach(function (key) {\n" +
      "            var group = groups[key];\n" +
      "            if (group.length < 2) return;\n" +
      "            group.forEach(function (e) {\n" +
      "                var entry = entries[e.g];\n" +
      "                if (entry.gate.gate_type !== 'polygon' || !entry.gate.outline) return;\n" +
      "                var a = split[e.g][e.i] || entry.px[e.i], b = entry.px[e.j], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);\n" +
      "                if (L < 1e-6) return;\n" +
      "                group.forEach(function (o) {\n" +
      "                    if (o.g === e.g) return;\n" +
      "                    [entries[o.g].px[o.i], entries[o.g].px[o.j]].forEach(function (p) {\n" +
      "                        var t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L;\n" +
      "                        if (t <= 0.5 || t >= L - 0.5) return;\n" +
      "                        if (Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / L > 0.5) return;\n" +
      "                        added[e.g][e.i].push({ t: t, p: [p[0], p[1]] });\n" +
      "                    });\n" +
      "                });\n" +
      "            });\n" +
      "        });\n" +
      "        entries.forEach(function (entry, gi) {\n" +
      "            if (!added[gi].some(function (list) { return list.length; }) && !split[gi].some(function (q) { return q; })) return;\n" +
      "            var out = [];\n" +
      "            entry.px.forEach(function (p, i) {\n" +
      "                out.push(p);\n" +
      "                if (split[gi][i]) out.push(split[gi][i]);\n" +
      "                added[gi][i].sort(function (u, v) { return u.t - v.t; }).forEach(function (q) {\n" +
      "                    var last = out[out.length - 1];\n" +
      "                    if (Math.hypot(q.p[0] - last[0], q.p[1] - last[1]) > 0.5) out.push(q.p);\n" +
      "                });\n" +
      "            });\n" +
      "            entry.px = out;\n" +
      "            entry.changed = true;\n" +
      "        });\n" +
      "        var changed = false;\n" +
      "        entries.forEach(function (entry) {\n" +
      "            if (!entry.changed) return;\n" +
      "            var g = entry.gate;\n" +
      "            if (g.gate_type === 'rectangle') {\n" +
      "                var xs = entry.px.map(function (p) { return p[0]; }), ys = entry.px.map(function (p) { return p[1]; });\n" +
      "                var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);\n" +
      "                entry.px = _rectInGateOrder(x0, x1, y0, y1, entry.flipped, zx, zy);\n" +
      "            }\n" +
      "            g.vertices = entry.px.map(function (p) { return entry.flipped ? [zy.invert(p[1]), zx.invert(p[0])] : [zx.invert(p[0]), zy.invert(p[1])]; });\n" +
      "            _notifyGateEdit(g);\n" +
      "            changed = true;\n" +
      "        });\n" +
      "        if (changed) _drawGates(zx, zy);\n" +
      "        return changed;\n" +
      "    }\n\n";
    // The vertex drag alone: the gate move and label drags read the pointer the same way.
    const dragSite =
      "                var [px, py] = _ptr(event);\n" +
      "                // Screen coordinates → gate's native data coordinates\n";
    const dragSnapped =
      "                var [px, py] = _ptr(event);\n" +
      "                var _snapped = _snapToGates(gate, px, py, zx, zy, event.sourceEvent);\n" +
      "                px = _snapped[0]; py = _snapped[1];\n" +
      "                // Screen coordinates → gate's native data coordinates\n";
    const polySite = "        var dx = zx.invert(px), dy = zy.invert(py);\n        _polyVerts.push({ dx: dx, dy: dy });\n";
    const polySnapped =
      "        var _snappedPoly = _snapToGates(null, px, py, zx, zy, event);\n" +
      "        px = _snappedPoly[0]; py = _snappedPoly[1];\n" + polySite;
    const rectStartSite = "        _rectStart   = { dx: zx.invert(px), dy: zy.invert(py) };\n";
    const rectMoveSite = "        _rectCurrent = { dx: zx.invert(px), dy: zy.invert(py) };\n";
    const rectSnap = "        var _snappedRect = _snapToGates(null, px, py, zx, zy, event);\n        px = _snappedRect[0]; py = _snappedRect[1];\n";
    // The gate move drag: the multi-line map is this handler's alone.
    const moveSite =
      "                } else {\n" +
      "                    gate.vertices = origVerts.map(function (v) {\n" +
      "                        return [v[0] + ddx, v[1] + ddy];\n" +
      "                    });\n" +
      "                }\n";
    const moveSnapped = moveSite + "                _snapGateMove(gate, zx, zy, flipped, event.sourceEvent);\n";
    const apiSite = "        clearPendingEdit: clearPendingEdit\n    };";
    const apiPatched = "        clearPendingEdit: clearPendingEdit,\n        extendSelectedGateToEdges: _extendSelectedGateToEdges,\n        closeGateGaps: _closeGateGaps\n    };";
    const counts = [
      out.split(helpersAnchor).length - 1,
      out.split(dragSite).length - 1,
      out.split(polySite).length - 1,
      out.split(rectStartSite).length - 1,
      out.split(rectMoveSite).length - 1,
      out.split(moveSite).length - 1,
      out.split(apiSite).length - 1,
    ];
    if (counts.join(",") === "1,1,1,1,2,1,1") {
      out = out.replace(helpersAnchor, helpers + helpersAnchor);
      out = out.replace(dragSite, dragSnapped);
      out = out.replace(polySite, polySnapped);
      out = out.replace(rectStartSite, rectSnap + rectStartSite);
      out = out.split(rectMoveSite).join(rectSnap + rectMoveSite);
      out = out.replace(moveSite, moveSnapped);
      out = out.replace(apiSite, apiPatched);
    } else {
      console.warn(`[GateLab] cytof gate-snap patch matched ${counts.join("/")} of 1/1/1/1/2/1/1 sites — vertices do not snap to other gates.`);
    }
  }

  const dragVertexNeedle = "gate.vertices = origVerts.map(";
  if (!out.includes("gate.outline = null; // stale mid-drag")) {
    const hits = out.split(dragVertexNeedle).length - 1;
    if (hits === 4) {
      out = out.split(dragVertexNeedle)
        .join("gate.outline = null; // stale mid-drag\n                    gate.vertices = origVerts.map(");
    } else {
      console.warn(
        `[GateLab] cytof drag-outline patch matched ${hits}/4 vertex mutations — gate edges may ` +
          "lag their handles while dragging.",
      );
    }
  }

  // A polygon's edges are straight in GATING space, where membership is decided. Under a
  // non-linear axis their image is a curve, so joining the transformed vertices with straight
  // lines draws something that is not the gate -- on an arcsinh axis crossing zero the drawn edge
  // misses the real boundary by hundreds of pixels, and events sit on the visibly wrong side of
  // it. GateLab now sends a densified `outline` alongside `vertices`; the path follows it while
  // the drag handles stay bound to `vertices`, so the editable set is unchanged.
  const outlineFlipped = "gate.vertices.map(function (v) { return [zx(v[1]), zy(v[0])]; })";
  const outlineDirect = "_toPx(gate.vertices, zx, zy)";
  if (!out.includes("_gateOutlinePts")) {
    const flippedHits = out.split(outlineFlipped).length - 1;
    const directHits = out.split(outlineDirect).length - 1;
    const defAnchor = "    function _closedLine()";
    if (flippedHits === 2 && directHits === 2 && out.includes(defAnchor)) {
      out = out.split(outlineFlipped).join(
        "_gateOutlinePts(gate).map(function (v) { return [zx(v[1]), zy(v[0])]; })",
      );
      out = out.split(outlineDirect).join("_toPx(_gateOutlinePts(gate), zx, zy)");
      out = out.replace(
        defAnchor,
        "    function _gateEdgeMode() {\n" +
          "        return (_plotData && _plotData.gate_edge_mode) || 'straight-bow';\n" +
          "    }\n" +
          "    function _hasBow(g) { return !!(g.outline && g.outline.length > 2); }\n" +
          "    // The path the gate is drawn with: the true curve only when asked for it.\n" +
          "    function _gateOutlinePts(g) {\n" +
          "        return (_gateEdgeMode() === 'bowed' && _hasBow(g)) ? g.outline : g.vertices;\n" +
          "    }\n" +
          "    // The thin grey companion showing the real boundary behind straight edges.\n" +
          "    function _gateBowPts(g) {\n" +
          "        return (_gateEdgeMode() === 'straight-bow' && _hasBow(g)) ? g.outline : null;\n" +
          "    }\n" +
          "    function _bowPx(g, zx, zy, flipped) {\n" +
          "        var b = _gateBowPts(g);\n" +
          "        if (!b) return null;\n" +
          "        return flipped\n" +
          "            ? b.map(function (v) { return [zx(v[1]), zy(v[0])]; })\n" +
          "            : _toPx(b, zx, zy);\n" +
          "    }\n\n" +
          defAnchor,
      );
    } else {
      console.warn(
        `[GateLab] cytof gate-outline patch matched ${flippedHits}/2 flipped and ` +
          `${directHits}/2 direct sites — curved gate outlines are not applied.`,
      );
    }
  }

  // cytof caches contours by point data. Include the view range so pan/stretch cannot leave
  // the density frozen while axes and gates move.
  const contourNeedle = "pd.contour_threshold || 5];";
  const contourPatchedNeedle = "(pd.x_range || []).join(',')";
  if (out.includes(contourNeedle)) {
    out = out.replace(
      contourNeedle,
      "pd.contour_threshold || 5, (pd.x_range||[]).join(','), (pd.y_range||[]).join(',')];",
    );
  } else if (!out.includes(contourPatchedNeedle) && !out.includes("(pd.x_range||[]).join(',')")) {
    console.warn("[GateLab] cytof contour-key patch did not match — contour may lag on pan.");
  }

  // ...and the display binding, which is what actually changes when a logicle W is moved. The
  // range and the sampled point values are not reliable proxies for it: a W change can leave the
  // stated range untouched while remapping every point, and the contour is cached in display
  // pixel space. Pseudocolour never showed this because its cache is cleared on every render;
  // contour only clears when this fingerprint changes, so the density sat still while the axes
  // and gates moved under it.
  const bindingNeedle = "(pd.x_range || []).join(','), (pd.y_range || []).join(',')];";
  const bindingAlt = "(pd.x_range||[]).join(','), (pd.y_range||[]).join(',')];";
  const bindingPatched = "pd.x_binding || ''";
  if (!out.includes(bindingPatched)) {
    const needle = out.includes(bindingNeedle) ? bindingNeedle
      : out.includes(bindingAlt) ? bindingAlt : null;
    if (needle) {
      out = out.replace(
        needle,
        needle.slice(0, -2) + ", pd.x_binding || '', pd.y_binding || ''];",
      );
    } else {
      console.warn("[GateLab] cytof contour binding-key patch did not match — contour may freeze on a scale change.");
    }
  }

  // Draw the events at the display's real resolution.
  //
  // The canvas backing store was sized in CSS pixels, so on a 2x screen a 460x460 bitmap was
  // stretched over 920x920 physical pixels and every event was drawn at half the resolution the
  // display can show. mini_plot already renders at 2x "for crisp on-screen display" (mini_plot.js
  // :103), which is why the Strategy and Illustration grids look sharper than the main plot.
  //
  // The backing store grows; the CSS size does not, and the context is pre-scaled so every
  // drawing call keeps using the same logical 0..PLOT_W coordinates. Nothing downstream changes:
  // there is no setTransform anywhere in the renderer, and every save() is paired with a
  // restore(), so the base scale survives the zoom transform in _drawContour.
  //
  // Clamped to 3: beyond that the buffer grows quadratically for no visible gain (a 630px plot
  // at 4x is a 2520-square buffer, 25MB) and the density passes get slower with it.
  const dprNeedle = `        _canvas = document.createElement('canvas');
        _canvas.width  = PLOT_W;
        _canvas.height = PLOT_H;
        _canvas.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;';
        ctnr.appendChild(_canvas);
        _ctx = _canvas.getContext('2d');`;
  const dprPatched = "// GateLab: canvas at device resolution; see loadPlots.ts.";
  if (!out.includes(dprPatched)) {
    if (out.includes(dprNeedle)) {
      out = out.replace(
        dprNeedle,
        [
          `        ${dprPatched}`,
          "        var _dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));",
          "        _canvas = document.createElement('canvas');",
          "        _canvas.width  = Math.round(PLOT_W * _dpr);",
          "        _canvas.height = Math.round(PLOT_H * _dpr);",
          "        _canvas.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;' +",
          "            'width:' + PLOT_W + 'px;height:' + PLOT_H + 'px;';",
          "        ctnr.appendChild(_canvas);",
          "        _ctx = _canvas.getContext('2d');",
          "        _ctx.scale(_dpr, _dpr);",
        ].join("\n"),
      );
      // clear() wipes using the backing-store size, which is now _dpr times the logical extent.
      // Harmless (it over-clears past the edge) but wrong on its face, so it says what it means.
      out = out.replace(
        "_ctx.clearRect(0, 0, _canvas.width, _canvas.height);",
        "_ctx.clearRect(0, 0, PLOT_W, PLOT_H); // logical units: the context is pre-scaled",
      );
    } else {
      console.warn("[GateLab] cytof canvas-resolution patch did not match — the plot renders at CSS resolution.");
    }
  }

  // ONE owner for the view: GateLab's pan, not the renderer's.
  //
  // cytof binds `pointerdown.navigate` and runs a complete second pan/stretch implementation on
  // the same background drag that App's `mousedown` handler takes -- both fire, neither knows
  // about the other. They compute from different bases and write to different places: cytof
  // mutates _plotData.x_range/_y_range and _redraw()s immediately, while App writes React state
  // that paints a frame later. Whichever landed last in a given frame is what you saw, so the
  // gesture was nondeterministic -- most visibly with Shift, where the plot would keep panning
  // while the range fields showed a stretch.
  //
  // App's is the one to keep: it commits to globalScales so the Strategy and Illustration tabs
  // inherit the view, it keeps the Min/Max fields in lockstep, and it defers range writes in
  // contour mode. The renderer's is left over from the Shiny app and owns nothing GateLab needs.
  // Only the pan binding goes -- every gate gesture (mousedown.draw, mousemove.draw, click.draw)
  // and the axis-label pickers are untouched.
  //
  // _panActive therefore stays false throughout a drag. That is fine: the only thing it gated was
  // degrading contour to scatter for speed mid-pan, and App does that itself, drawing a
  // contour-mode drag as dots and restoring contours when the drag commits, so the KDE still
  // rebuilds exactly once.
  const navPanNeedle = "_svg.on('pointerdown.navigate', _onNavigatePointerDown)";
  const navPanPatched = "// GateLab: the renderer's pan is disabled; App owns the view. See loadPlots.ts.";
  if (!out.includes(navPanPatched)) {
    if (out.includes(navPanNeedle)) {
      out = out.replace(
        navPanNeedle,
        `${navPanPatched}\n        _svg.on('pointerdown.navigate', null)`,
      );
    } else {
      console.warn("[GateLab] cytof navigate-pan removal did not match — two pan handlers may race.");
    }
  }

  // Pan and shift-drag-stretch change the base scale domain directly and then call _redraw(),
  // which never touches the contour cache. The fingerprint is only consulted inside render(),
  // which these paths never call -- so the cached polygons, which are in BASE-SCALE PIXEL space,
  // get drawn against the new domain and the density sits still while the axes and gates move.
  // The comment on the _finishPan call claims "contour rebuilds at the final range"; nothing
  // rebuilds it. Pseudocolour is unaffected because _redraw() recomputes it from the scales.
  //
  // Clearing the cache where the domain is set is enough: during a drag App sends the plot as
  // dots, so _drawScatter runs instead of _drawContour and the KDE is recomputed exactly once,
  // on release.
  const panFlushNeedle = "_yBase.domain(_plotData.y_range);";
  const panFinishNeedle = "_xBase.domain(pend.x); _yBase.domain(pend.y);";
  const panPatched = "_contourCache = null; // GateLab: base domain changed";
  if (!out.includes(panPatched)) {
    let applied = 0;
    if (out.includes(panFlushNeedle)) {
      out = out.replace(panFlushNeedle, `${panFlushNeedle} ${panPatched}`);
      applied++;
    }
    if (out.includes(panFinishNeedle)) {
      out = out.replace(panFinishNeedle, `${panFinishNeedle} ${panPatched}`);
      applied++;
    }
    if (applied < 2) {
      console.warn("[GateLab] cytof pan contour-invalidation patch matched " + applied +
        "/2 sites — contour may freeze when panning or stretching.");
    }
  }

  // Opt-in diagnostic for the contour cache. It lives in a closure, so there is no way to see
  // from the console whether a redraw reused or rebuilt it -- which is exactly what you need to
  // know when the density sits still while the axes move. Set window.__glContourDebug = true and
  // reproduce; every render logs which part of the fingerprint moved, if any.
  const debugNeedle = "var newContourKey = _makeContourKey(plotData);";
  if (out.includes(debugNeedle) && !out.includes("__glContourDebug")) {
    out = out.replace(
      debugNeedle,
      debugNeedle +
        "\n          if (typeof window !== 'undefined' && window.__glContourDebug) {" +
        "\n              var _kOld = (_contourKey || '').split('|'), _kNew = (newContourKey || '').split('|');" +
        "\n              var _names = ['n','x_label','y_label','bandwidth','threshold','x_range','y_range','x_binding','y_binding'];" +
        "\n              var _changed = [];" +
        "\n              _names.forEach(function (nm, i) { if (_kOld[i] !== _kNew[i]) _changed.push(nm); });" +
        "\n              console.log('[GateLab contour]', newContourKey === _contourKey ? 'REUSED cache' : 'REBUILD'," +
        "\n                  '| changed:', _changed.length ? _changed.join(',') : 'none'," +
        "\n                  '| PLOT_W:', PLOT_W, '| canvas:', (document.querySelector('.gl-plot canvas')||{}).width," +
        "\n                  '| mode:', plotData.display_mode);" +
        "\n          }",
    );
  }

  // A polygon closed on mousedown sets this guard to swallow that physical click. React can
  // switch back to navigate before the click arrives, leaving the guard set; the first click of
  // the next polygon was then lost. A mode change always starts a fresh drawing transaction.
  const resetNeedle = "_polyVerts = []; _mouseData = null;\n        _rectStart = null; _rectCurrent = null;";
  if (out.includes(resetNeedle)) {
    out = out.replace(
      resetNeedle,
      "_polyVerts = []; _mouseData = null; _polyJustClosed = false;\n        _rectStart = null; _rectCurrent = null;",
    );
  } else if (!out.includes("_mouseData = null; _polyJustClosed = false;")) {
    console.warn("[GateLab] cytof polygon-close guard patch did not match.");
  }

  // A workspace can hold raw-space and display-space gates side by side and they look identical
  // on screen, so the space rides on the label as two letters (x then y): R raw, A arcsinh,
  // L logicle, N linear. Without it the two kinds are indistinguishable, which is the silent
  // footgun the whole gating-space design exists to prevent. Suppressed on CyTOF upstream.
  const badgeNeedle = `            var bb = txt.node().getBBox();`;
  const badgePatch = `            if (gate.space_badge) {
                txt.append('tspan')
                    .attr('x', 0).attr('dy', pctLine ? '1.25em' : '1.3em')
                    .style('font-size', '9px')
                    .style('letter-spacing', '0.09em')
                    .attr('fill-opacity', 0.8)
                    .text(gate.space_badge);
            }
            if (gate.space_hint) labelG.append('title').text(gate.space_hint);
${badgeNeedle}`;
  if (out.includes(badgeNeedle) && !out.includes("gate.space_badge")) {
    out = out.replace(badgeNeedle, badgePatch);
  } else if (!out.includes("gate.space_badge")) {
    console.warn("[GateLab] cytof gate space-badge patch did not match.");
  }

  // Quadrant labels: "55.7% (n = 747)", one per screen quadrant, each movable like a gate label
  // with its own offset (quadrant_label_offsets, Q1 to Q4, display units), reported through
  // gate_label_move with the quadrant index. The vendored labels sat fixed at the midpoints,
  // ignored pointer events and read "747  55.7%".
  const quadrantLabelNeedle =
    "        // Four quadrant count/% labels, one per screen quadrant. The data quadrant\n" +
    "        // for each screen corner is derived by inverting the midpoint, so it's\n" +
    "        // correct in both normal and flipped orientation.\n" +
    "        var counts = gate.quadrant_counts || [];\n" +
    "        var pcts   = gate.quadrant_pcts || [];\n" +
    "        var mids = [[cxp / 2, cyp / 2], [(cxp + W) / 2, cyp / 2],\n" +
    "                    [(cxp + W) / 2, (cyp + H) / 2], [cxp / 2, (cyp + H) / 2]];\n" +
    "        mids.forEach(function (pt) {\n" +
    "            var dataX = isFlipped ? zy.invert(pt[1]) : zx.invert(pt[0]);\n" +
    "            var dataY = isFlipped ? zx.invert(pt[0]) : zy.invert(pt[1]);\n" +
    "            var q = (dataX < cx) ? (dataY >= cy ? 1 : 4) : (dataY >= cy ? 2 : 3);\n" +
    "            var n = counts[q - 1], p = pcts[q - 1];\n" +
    "            var txt = (n != null ? Number(n).toLocaleString() : '') +\n" +
    "                      (p != null ? '  ' + Number(p).toFixed(1) + '%' : '');\n" +
    "            if (!txt) return;\n" +
    "            var lx = Math.max(6, Math.min(W - 6, pt[0]));\n" +
    "            var ly = Math.max(12, Math.min(H - 6, pt[1]));\n" +
    "            var lg = gg.append('g').attr('transform', 'translate(' + lx + ',' + ly + ')')\n" +
    "                .style('pointer-events', 'none');\n" +
    "            var t = lg.append('text').attr('text-anchor', 'middle').attr('fill', color)\n" +
    "                .style('font-size', '11px').style('font-weight', '600').text(txt);\n" +
    "            var bb = t.node().getBBox();\n" +
    "            lg.insert('rect', 'text').attr('x', bb.x - 3).attr('y', bb.y - 1)\n" +
    "                .attr('width', bb.width + 6).attr('height', bb.height + 2)\n" +
    "                .attr('rx', 2).attr('fill', 'rgba(255,255,255,0.78)');\n" +
    "        });\n";
  const quadrantLabelPatch =
    "        // GateLab: four quadrant labels, one per screen quadrant, reading \"55.7% (n = 747)\". Each\n" +
    "        // is movable like a gate label: its place is the screen quadrant's midpoint plus a dragged\n" +
    "        // offset in display units, kept per quadrant (quadrant_label_offsets, Q1 to Q4).\n" +
    "        var counts = gate.quadrant_counts || [];\n" +
    "        var pcts   = gate.quadrant_pcts || [];\n" +
    "        var qOffs  = gate.quadrant_label_offsets || [];\n" +
    "        var mids = [[cxp / 2, cyp / 2], [(cxp + W) / 2, cyp / 2],\n" +
    "                    [(cxp + W) / 2, (cyp + H) / 2], [cxp / 2, (cyp + H) / 2]];\n" +
    "        mids.forEach(function (pt) {\n" +
    "            var dataX = isFlipped ? zy.invert(pt[1]) : zx.invert(pt[0]);\n" +
    "            var dataY = isFlipped ? zx.invert(pt[0]) : zy.invert(pt[1]);\n" +
    "            var q = (dataX < cx) ? (dataY >= cy ? 1 : 4) : (dataY >= cy ? 2 : 3);\n" +
    "            var n = counts[q - 1], p = pcts[q - 1];\n" +
    "            var txt = (p != null ? Number(p).toFixed(1) + '%' +\n" +
    "                          (gate.percent_scope ? ' ' + gate.percent_scope : '') : '') +\n" +
    "                      (n != null ? ' (n = ' + Number(n).toLocaleString() + ')' : '');\n" +
    "            if (!txt) return;\n" +
    "            var off = qOffs[q - 1] || [0, 0];\n" +
    "            function qPos(o, zxs, zys) {\n" +
    "                return isFlipped ? [zxs(dataY + o[1]), zys(dataX + o[0])] : [zxs(dataX + o[0]), zys(dataY + o[1])];\n" +
    "            }\n" +
    "            var pos = qPos(off, zx, zy);\n" +
    "            var lg = gg.append('g').attr('class', 'quadrant-label')\n" +
    "                .attr('transform', 'translate(' + pos[0] + ',' + pos[1] + ')')\n" +
    "                .style('cursor', 'move').style('pointer-events', 'all');\n" +
    "            var t = lg.append('text').attr('text-anchor', 'middle').attr('fill', color)\n" +
    "                .style('font-size', '11px').style('font-weight', '600').text(txt);\n" +
    "            var bb = t.node().getBBox();\n" +
    "            lg.insert('rect', 'text').attr('x', bb.x - 3).attr('y', bb.y - 1)\n" +
    "                .attr('width', bb.width + 6).attr('height', bb.height + 2)\n" +
    "                .attr('rx', 2).attr('fill', 'rgba(255,255,255,0.78)');\n" +
    "            (function (g_ref, qi) {\n" +
    "                var origOffset, startX, startY;\n" +
    "                lg.call(d3.drag()\n" +
    "                    .on('start', function (event) {\n" +
    "                        _dragging = true; event.sourceEvent.stopPropagation();\n" +
    "                        origOffset = off.slice();\n" +
    "                        var p0 = _ptr(event);\n" +
    "                        startX = _zx().invert(p0[0]); startY = _zy().invert(p0[1]);\n" +
    "                    })\n" +
    "                    .on('drag', function (event) {\n" +
    "                        var p1 = _ptr(event), zx2 = _zx(), zy2 = _zy();\n" +
    "                        var ddx = zx2.invert(p1[0]) - startX, ddy = zy2.invert(p1[1]) - startY;\n" +
    "                        off = isFlipped ? [origOffset[0] + ddy, origOffset[1] + ddx]\n" +
    "                                        : [origOffset[0] + ddx, origOffset[1] + ddy];\n" +
    "                        var np = qPos(off, zx2, zy2);\n" +
    "                        lg.attr('transform', 'translate(' + np[0] + ',' + np[1] + ')');\n" +
    "                    })\n" +
    "                    .on('end', function () {\n" +
    "                        _dragging = false;\n" +
    "                        _shinyInput('gate_label_move', { gate_id: g_ref.gate_id, label_offset: off, quadrant: qi });\n" +
    "                        _flushDeferredPlot();\n" +
    "                    }));\n" +
    "            }(gate, q - 1));\n" +
    "        });\n";
  if (out.includes(quadrantLabelNeedle) && !out.includes("quadrant_label_offsets")) {
    out = out.replace(quadrantLabelNeedle, quadrantLabelPatch);
  } else if (!out.includes("quadrant_label_offsets")) {
    console.warn("[GateLab] cytof quadrant-label patch did not match — quadrant labels stay fixed.");
  }

  // A gate count is exact for the file it was taken from. When the plot pools several checked
  // files the app supplies counts pooled over the same files and names that scope, and the label
  // says so beside the percentage: a bare "0.0%" under a dense pooled cloud is the misreading
  // this prevents. The scope's hint takes the label tooltip, carrying the space hint with it,
  // since a browser shows only the first <title>.
  const scopeNeedle =
    "                ? Number(gate.percent_of_parent).toFixed(1) + '%'\n" +
    "                : null;";
  const scopePatch =
    "                ? Number(gate.percent_of_parent).toFixed(1) + '%' +\n" +
    "                  (gate.percent_scope ? ' ' + gate.percent_scope : '')\n" +
    "                : null;\n" +
    "            if (gate.percent_scope_hint) {\n" +
    "                labelG.append('title').text(gate.percent_scope_hint +\n" +
    "                    (gate.space_hint ? '\\n' + gate.space_hint : ''));\n" +
    "            }";
  // The quadrant labels carry the scope themselves (quadrantLabelPatch above).
  if (out.includes(scopeNeedle) && !out.includes("labelG.append('title').text(gate.percent_scope_hint")) {
    out = out.replace(scopeNeedle, scopePatch);
  } else if (!out.includes("labelG.append('title').text(gate.percent_scope_hint")) {
    console.warn("[GateLab] cytof gate count-scope patch did not match.");
  }

  // Curly quadrants: a quadrant payload may carry `arms`, the bent dividers beyond the crosshair
  // as display-space polylines (gatePayload.ts). They are drawn as paths, the straight halves
  // stay lines, and when the gate is selected a handle at the end of each arm sets its bend:
  // during the drag the arm's bend is scaled so its end follows the pointer, and on drop the
  // handle's display position goes to the host, which recomputes the coefficient exactly.
  const curlyLinesNeedle =
    "        // Visible crosshair (non-interactive).\n" +
    "        var vline = gg.append('line').attr('class', 'q-vline')\n" +
    "            .attr('x1', cxp).attr('y1', 0).attr('x2', cxp).attr('y2', H)\n" +
    "            .attr('stroke', color).attr('stroke-width', lw).style('pointer-events', 'none');\n" +
    "        var hline = gg.append('line').attr('class', 'q-hline')\n" +
    "            .attr('x1', 0).attr('y1', cyp).attr('x2', W).attr('y2', cyp)\n" +
    "            .attr('stroke', color).attr('stroke-width', lw).style('pointer-events', 'none');";
  const curlyLinesPatch =
    "        // Visible crosshair (non-interactive); with bent arms, the straight halves only, and\n" +
    "        // for a spider quadrant none: its four arms are drawn as paths from the centre.\n" +
    "        var arms = gate.arms && gate.arms.h && gate.arms.v ? gate.arms : null;\n" +
    "        var spiderArms = arms && arms.spider && arms.l && arms.d ? arms : null;\n" +
    "        var _armPx = function (pts) { return pts.map(function (p) {\n" +
    "            return isFlipped ? [zx(p[1]), zy(p[0])] : [zx(p[0]), zy(p[1])]; }); };\n" +
    "        var _armPath = function (pts) { return pts.map(function (p, i) {\n" +
    "            return (i ? 'L' : 'M') + p[0].toFixed(2) + ',' + p[1].toFixed(2); }).join(''); };\n" +
    "        var vline = gg.append('line').attr('class', 'q-vline')\n" +
    "            .attr('x1', cxp).attr('y1', arms ? cyp : 0).attr('x2', cxp).attr('y2', H)\n" +
    "            .attr('stroke', color).attr('stroke-width', lw).style('pointer-events', 'none')\n" +
    "            .style('display', spiderArms ? 'none' : null);\n" +
    "        var hline = gg.append('line').attr('class', 'q-hline')\n" +
    "            .attr('x1', 0).attr('y1', cyp).attr('x2', arms ? cxp : W).attr('y2', cyp)\n" +
    "            .attr('stroke', color).attr('stroke-width', lw).style('pointer-events', 'none')\n" +
    "            .style('display', spiderArms ? 'none' : null);\n" +
    "        var armH = null, armV = null, armHpx = null, armVpx = null, armHandleSel = [];\n" +
    "        var armL = null, armD = null, armLpx = null, armDpx = null;\n" +
    "        if (arms) {\n" +
    "            armHpx = _armPx(arms.h); armVpx = _armPx(arms.v);\n" +
    "            armH = gg.append('path').attr('class', 'q-arm-h').attr('d', _armPath(armHpx))\n" +
    "                .attr('fill', 'none').attr('stroke', color).attr('stroke-width', lw).style('pointer-events', 'none');\n" +
    "            armV = gg.append('path').attr('class', 'q-arm-v').attr('d', _armPath(armVpx))\n" +
    "                .attr('fill', 'none').attr('stroke', color).attr('stroke-width', lw).style('pointer-events', 'none');\n" +
    "        }\n" +
    "        if (spiderArms) {\n" +
    "            // A spider's arms and box can reach past the plotted range (the box covers every\n" +
    "            // event); they are cut at the plot's frame, and their ends' handles pinned to it.\n" +
    "            armH.attr('clip-path', 'url(#cytof-clip)'); armV.attr('clip-path', 'url(#cytof-clip)');\n" +
    "            armLpx = _armPx(spiderArms.l); armDpx = _armPx(spiderArms.d);\n" +
    "            armL = gg.append('path').attr('class', 'q-arm-l').attr('d', _armPath(armLpx))\n" +
    "                .attr('fill', 'none').attr('stroke', color).attr('stroke-width', lw).style('pointer-events', 'none');\n" +
    "            armD = gg.append('path').attr('class', 'q-arm-d').attr('d', _armPath(armDpx))\n" +
    "                .attr('fill', 'none').attr('stroke', color).attr('stroke-width', lw).style('pointer-events', 'none');\n" +
    "            armL.attr('clip-path', 'url(#cytof-clip)'); armD.attr('clip-path', 'url(#cytof-clip)');\n" +
    "            // The box the arms' ends span: an event outside it is in no quadrant.\n" +
    "            var _ends = [armHpx, armVpx, armLpx, armDpx].map(function (pxs) { return pxs[pxs.length - 1]; });\n" +
    "            var _bx = _ends.map(function (e) { return e[0]; }), _by = _ends.map(function (e) { return e[1]; });\n" +
    "            gg.append('rect').attr('class', 'q-spider-box')\n" +
    "                .attr('x', Math.min.apply(null, _bx)).attr('y', Math.min.apply(null, _by))\n" +
    "                .attr('width', Math.max.apply(null, _bx) - Math.min.apply(null, _bx))\n" +
    "                .attr('height', Math.max.apply(null, _by) - Math.min.apply(null, _by))\n" +
    "                .attr('fill', 'none').attr('stroke', color).attr('stroke-width', 1).attr('stroke-opacity', 0.6)\n" +
    "                .attr('stroke-dasharray', '4,3').attr('clip-path', 'url(#cytof-clip)').style('pointer-events', 'none');\n" +
    "        }";
  const curlyDragNeedle =
    "                    vline.attr('x1', ncxp).attr('x2', ncxp);\n" +
    "                    hline.attr('y1', ncyp).attr('y2', ncyp);\n" +
    "                    handle.attr('cx', ncxp).attr('cy', ncyp);";
  const curlyDragPatch =
    "                    vline.attr('x1', ncxp).attr('x2', ncxp);\n" +
    "                    hline.attr('y1', ncyp).attr('y2', ncyp);\n" +
    "                    handle.attr('cx', ncxp).attr('cy', ncyp);\n" +
    "                    if (spiderArms) {\n" +
    "                        // A spider's centre moves alone, held inside the box its arms' ends span (the\n" +
    "                        // store refuses one outside it); each arm runs from it to its end, which stays.\n" +
    "                        var _ce = [armHpx, armVpx, armLpx, armDpx].map(function (pxs) { return pxs[pxs.length - 1]; });\n" +
    "                        var _cx = _ce.map(function (e) { return e[0]; }), _cy = _ce.map(function (e) { return e[1]; });\n" +
    "                        ncxp = Math.max(Math.min.apply(null, _cx) + 1, Math.min(Math.max.apply(null, _cx) - 1, ncxp));\n" +
    "                        ncyp = Math.max(Math.min.apply(null, _cy) + 1, Math.min(Math.max.apply(null, _cy) - 1, ncyp));\n" +
    "                        gate.center = isFlipped ? [zy.invert(ncyp), zx.invert(ncxp)] : [zx.invert(ncxp), zy.invert(ncyp)];\n" +
    "                        handle.attr('cx', ncxp).attr('cy', ncyp);\n" +
    "                        [[armH, armHpx], [armV, armVpx], [armL, armLpx], [armD, armDpx]].forEach(function (a) {\n" +
    "                            var e = a[1][a[1].length - 1];\n" +
    "                            a[0].attr('d', _armPath([[ncxp, ncyp], e]));\n" +
    "                        });\n" +
    "                        // A handle pinned to the frame sits where its arm crosses it, which moves with\n" +
    "                        // the centre: it follows during the drag, not only on release (David, 2026-11-21).\n" +
    "                        var _endOf = { right: _ce[0], up: _ce[1], left: _ce[2], down: _ce[3] };\n" +
    "                        armHandleSel.forEach(function (c) {\n" +
    "                            var e = _endOf[c.attr('data-arm')];\n" +
    "                            if (c.attr('data-pinned') !== '1' || !e) return;\n" +
    "                            var t = 1;\n" +
    "                            if (e[0] < 0) t = Math.min(t, ncxp / (ncxp - e[0]));\n" +
    "                            if (e[0] > W) t = Math.min(t, (W - ncxp) / (e[0] - ncxp));\n" +
    "                            if (e[1] < 0) t = Math.min(t, ncyp / (ncyp - e[1]));\n" +
    "                            if (e[1] > H) t = Math.min(t, (H - ncyp) / (e[1] - ncyp));\n" +
    "                            t = Math.max(0, Math.min(1, t));\n" +
    "                            c.attr('cx', Math.max(0, Math.min(W, ncxp + (e[0] - ncxp) * t)))\n" +
    "                                .attr('cy', Math.max(0, Math.min(H, ncyp + (e[1] - ncyp) * t)));\n" +
    "                        });\n" +
    "                    } else if (arms) {\n" +
    "                        vline.attr('y1', ncyp); hline.attr('x2', ncxp);\n" +
    "                        // A bent arm runs from the centre to the plot's edge. It moves with the centre\n" +
    "                        // across its length and is stretched along it, so its end stays on the edge\n" +
    "                        // during the drag rather than falling short of it or running past (David,\n" +
    "                        // 2026-11-21); the redraw on release gives its exact shape.\n" +
    "                        var _follow = function (pxs) {\n" +
    "                            var e = pxs[pxs.length - 1];\n" +
    "                            var alongX = Math.abs(e[0] - cxp) >= Math.abs(e[1] - cyp);\n" +
    "                            var sx = alongX && Math.abs(e[0] - cxp) > 1 ? (e[0] - ncxp) / (e[0] - cxp) : 1;\n" +
    "                            var sy = !alongX && Math.abs(e[1] - cyp) > 1 ? (e[1] - ncyp) / (e[1] - cyp) : 1;\n" +
    "                            return function (q) {\n" +
    "                                return alongX ? [ncxp + (q[0] - cxp) * sx, q[1] + (ncyp - cyp)]\n" +
    "                                    : [q[0] + (ncxp - cxp), ncyp + (q[1] - cyp) * sy];\n" +
    "                            };\n" +
    "                        };\n" +
    "                        var _fh = armHpx ? _follow(armHpx) : null, _fv = armVpx ? _follow(armVpx) : null;\n" +
    "                        if (armH && _fh) armH.attr('d', _armPath(armHpx.map(_fh)));\n" +
    "                        if (armV && _fv) armV.attr('d', _armPath(armVpx.map(_fv)));\n" +
    "                        armHandleSel.forEach(function (c) {\n" +
    "                            var f = c.attr('data-arm') === 'v' ? _fv : _fh;\n" +
    "                            var at = [Number(c.attr('data-x')), Number(c.attr('data-y'))];\n" +
    "                            if (!f || !isFinite(at[0]) || !isFinite(at[1])) return;\n" +
    "                            var q = f(at);\n" +
    "                            c.attr('transform', 'translate(' + (q[0] - at[0]) + ',' + (q[1] - at[1]) + ')');\n" +
    "                        });\n" +
    "                    }";
  const curlyHandleNeedle =
    "            handle.call(drag);\n" +
    "        }\n" +
    "    }\n" +
    "\n" +
    "    function _drawGates(zx, zy) {";
  const curlyHandlePatch =
    "            handle.call(drag);\n" +
    "            if (arms && !spiderArms && armHpx && armVpx && armHpx.length > 1 && armVpx.length > 1) {\n" +
    "                var _armHandle = function (which, pathSel, pxs) {\n" +
    "                    // The arm runs to the plot's edge; its handle sits part-way along it,\n" +
    "                    // where it can be reached and where the bend is already visible.\n" +
    "                    var base = pxs[0], end = pxs[Math.max(1, Math.round((pxs.length - 1) * 0.6))];\n" +
    "                    // The arm runs along screen x when it is the data-x arm and the axes are\n" +
    "                    // not flipped, or the data-y arm and they are; its bend is on the other axis.\n" +
    "                    var alongX = (which === 'h') !== isFlipped;\n" +
    "                    var hx = end[0], hy = end[1];\n" +
    "                    var h = gg.append('circle').attr('class', 'vh')\n" +
    "                        .attr('data-arm', which).attr('data-x', hx).attr('data-y', hy)\n" +
    "                        .attr('cx', hx).attr('cy', hy).attr('r', VRAD)\n" +
    "                        .attr('fill', 'white').attr('stroke', color).attr('stroke-width', 2)\n" +
    "                        .style('cursor', alongX ? 'ns-resize' : 'ew-resize').style('pointer-events', 'all');\n" +
    "                    armHandleSel.push(h);\n" +
    "                    var moved = false;\n" +
    "                    var dragArm = d3.drag()\n" +
    "                        .on('start', function (event) { _dragging = true; event.sourceEvent.stopPropagation(); })\n" +
    "                        .on('drag', function (event) {\n" +
    "                            var p = _ptr(event); moved = true;\n" +
    "                            var n = pxs.length - 1, pts;\n" +
    "                            if (alongX) {\n" +
    "                                hy = p[1];\n" +
    "                                var have = end[1] - base[1], want = hy - base[1];\n" +
    "                                pts = pxs.map(function (q, i) { return [q[0], base[1] + (Math.abs(have) > 1\n" +
    "                                    ? (q[1] - base[1]) * (want / have) : want * Math.pow(i / n, 1.5))]; });\n" +
    "                            } else {\n" +
    "                                hx = p[0];\n" +
    "                                var haveX = end[0] - base[0], wantX = hx - base[0];\n" +
    "                                pts = pxs.map(function (q, i) { return [base[0] + (Math.abs(haveX) > 1\n" +
    "                                    ? (q[0] - base[0]) * (wantX / haveX) : wantX * Math.pow(i / n, 1.5)), q[1]]; });\n" +
    "                            }\n" +
    "                            h.attr('cx', hx).attr('cy', hy);\n" +
    "                            pathSel.attr('d', _armPath(pts));\n" +
    "                        })\n" +
    "                        .on('end', function () {\n" +
    "                            _dragging = false;\n" +
    "                            if (!moved) return;\n" +
    "                            _editSeq++;\n" +
    "                            var at = isFlipped ? [zy.invert(hy), zx.invert(hx)] : [zx.invert(hx), zy.invert(hy)];\n" +
    "                            _shinyInput('gate_quadrant_curl', { gate_id: gate.gate_id, arm: which, at: at, seq: _editSeq });\n" +
    "                            _flushDeferredPlot();\n" +
    "                        });\n" +
    "                    h.call(dragArm);\n" +
    "                };\n" +
    "                _armHandle('h', armH, armHpx);\n" +
    "                _armHandle('v', armV, armVpx);\n" +
    "            }\n" +
    "            if (spiderArms) {\n" +
    "                // A spider quadrant: each arm's end has a handle, which slides along the end's own\n" +
    "                // edge of the box, as in FlowJo; on drop the point goes to the host, which holds\n" +
    "                // the end on its edge and within the box.\n" +
    "                var _endsPx = [armHpx, armVpx, armLpx, armDpx].map(function (pxs) { return pxs[pxs.length - 1]; });\n" +
    "                var _bxs = _endsPx.map(function (e) { return e[0]; }), _bys = _endsPx.map(function (e) { return e[1]; });\n" +
    "                var _bx0 = Math.min.apply(null, _bxs), _bx1 = Math.max.apply(null, _bxs);\n" +
    "                var _by0 = Math.min.apply(null, _bys), _by1 = Math.max.apply(null, _bys);\n" +
    "                var _spiderHandle = function (arm, pathSel, pxs) {\n" +
    "                    if (!pathSel || !pxs || pxs.length < 2) return;\n" +
    "                    var end = pxs[pxs.length - 1], moved = false;\n" +
    "                    var inFrame = function (q) { return q[0] >= 0 && q[0] <= W && q[1] >= 0 && q[1] <= H; };\n" +
    "                    // An end past the plotted range has its handle pinned, dashed, where its arm\n" +
    "                    // crosses the plot's frame; dragging it slides it along that side of the frame and\n" +
    "                    // turns the arm about the centre, its end staying on the end's own edge.\n" +
    "                    var hx = end[0], hy = end[1], pinned = !inFrame(end);\n" +
    "                    if (pinned) {\n" +
    "                        var crossed = null;\n" +
    "                        for (var k = 1; k < pxs.length && !crossed; k++) {\n" +
    "                            var a = pxs[k - 1], b = pxs[k];\n" +
    "                            if (!inFrame(a) || inFrame(b)) continue;\n" +
    "                            var tt = 1;\n" +
    "                            if (b[0] < 0) tt = Math.min(tt, a[0] / (a[0] - b[0]));\n" +
    "                            if (b[0] > W) tt = Math.min(tt, (W - a[0]) / (b[0] - a[0]));\n" +
    "                            if (b[1] < 0) tt = Math.min(tt, a[1] / (a[1] - b[1]));\n" +
    "                            if (b[1] > H) tt = Math.min(tt, (H - a[1]) / (b[1] - a[1]));\n" +
    "                            crossed = [a[0] + (b[0] - a[0]) * tt, a[1] + (b[1] - a[1]) * tt];\n" +
    "                        }\n" +
    "                        if (!crossed) crossed = [Math.max(0, Math.min(W, end[0])), Math.max(0, Math.min(H, end[1]))];\n" +
    "                        hx = Math.max(0, Math.min(W, crossed[0])); hy = Math.max(0, Math.min(H, crossed[1]));\n" +
    "                    }\n" +
    "                    // The down and up ends slide along x in the data, the left and right along y; a\n" +
    "                    // pinned handle slides along the side of the frame it sits on.\n" +
    "                    var alongX = (arm === 'down' || arm === 'up') !== isFlipped;\n" +
    "                    var slideX = pinned ? (hy <= 0.5 || hy >= H - 0.5) : alongX;\n" +
    "                    var h = gg.append('circle').attr('class', 'vh q-spider-handle').attr('data-arm', arm)\n" +
    "                        .attr('data-pinned', pinned ? '1' : null)\n" +
    "                        .attr('cx', hx).attr('cy', hy).attr('r', VRAD)\n" +
    "                        .attr('fill', 'white').attr('stroke', color).attr('stroke-width', 2)\n" +
    "                        .attr('stroke-dasharray', pinned ? '2,2' : null)\n" +
    "                        .style('cursor', pinned ? (slideX ? 'ew-resize' : 'ns-resize') : 'move').style('pointer-events', 'all');\n" +
    "                    armHandleSel.push(h);\n" +
    "                    // Where the arm through the handle meets the end's own edge: the end it sets. A\n" +
    "                    // handle in view and dragged past its edge is the end itself, the edge going out\n" +
    "                    // with it, so the box grows (2026-11-10).\n" +
    "                    var reach = function () {\n" +
    "                        var c0 = gate.center, cpx = isFlipped ? [zx(c0[1]), zy(c0[0])] : [zx(c0[0]), zy(c0[1])];\n" +
    "                        var to = [hx, hy];\n" +
    "                        if (!pinned && (slideX ? hy !== end[1] : hx !== end[0])) return { from: cpx, to: to };\n" +
    "                        if (alongX && hy !== cpx[1]) to = [cpx[0] + (hx - cpx[0]) * (end[1] - cpx[1]) / (hy - cpx[1]), end[1]];\n" +
    "                        if (!alongX && hx !== cpx[0]) to = [end[0], cpx[1] + (hy - cpx[1]) * (end[0] - cpx[0]) / (hx - cpx[0])];\n" +
    "                        return { from: cpx, to: to };\n" +
    "                    };\n" +
    "                    h.call(d3.drag()\n" +
    "                        .on('start', function (event) { _dragging = true; event.sourceEvent.stopPropagation(); })\n" +
    "                        .on('drag', function (event) {\n" +
    "                            var p = _ptr(event); moved = true;\n" +
    "                            if (slideX) hx = Math.max(Math.max(_bx0, 0), Math.min(Math.min(_bx1, W), p[0]));\n" +
    "                            else hy = Math.max(Math.max(_by0, 0), Math.min(Math.min(_by1, H), p[1]));\n" +
    "                            // Away from the centre past its edge, in view, the handle follows: never inward.\n" +
    "                            if (!pinned) {\n" +
    "                                var _c = gate.center, _cp = isFlipped ? [zx(_c[1]), zy(_c[0])] : [zx(_c[0]), zy(_c[1])];\n" +
    "                                var _k = slideX ? 1 : 0, _out = end[_k] >= _cp[_k] ? 1 : -1;\n" +
    "                                var _lim = slideX ? H : W, _q = Math.max(0, Math.min(_lim, p[_k]));\n" +
    "                                var _v = (_q - end[_k]) * _out > 0 ? _q : end[_k];\n" +
    "                                if (slideX) hy = _v; else hx = _v;\n" +
    "                            }\n" +
    "                            h.attr('cx', hx).attr('cy', hy);\n" +
    "                            var r = reach();\n" +
    "                            pathSel.attr('d', _armPath([r.from, r.to]));\n" +
    "                        })\n" +
    "                        .on('end', function () {\n" +
    "                            _dragging = false;\n" +
    "                            if (!moved) return;\n" +
    "                            _editSeq++;\n" +
    "                            var t2 = reach().to;\n" +
    "                            var at = isFlipped ? [zy.invert(t2[1]), zx.invert(t2[0])] : [zx.invert(t2[0]), zy.invert(t2[1])];\n" +
    "                            _shinyInput('gate_quadrant_arm', { gate_id: gate.gate_id, arm: arm, at: at, seq: _editSeq });\n" +
    "                            _flushDeferredPlot();\n" +
    "                        }));\n" +
    "                };\n" +
    "                _spiderHandle('right', armH, armHpx);\n" +
    "                _spiderHandle('up', armV, armVpx);\n" +
    "                _spiderHandle('left', armL, armLpx);\n" +
    "                _spiderHandle('down', armD, armDpx);\n" +
    "            }\n" +
    "        }\n" +
    "    }\n" +
    "\n" +
    "    function _drawGates(zx, zy) {";
  if (out.includes(curlyLinesNeedle) && out.includes(curlyDragNeedle) && out.includes(curlyHandleNeedle)) {
    out = out.replace(curlyLinesNeedle, curlyLinesPatch)
      .replace(curlyDragNeedle, curlyDragPatch)
      .replace(curlyHandleNeedle, curlyHandlePatch);
  } else if (!out.includes("gate_quadrant_curl")) {
    console.warn("[GateLab] cytof curly-quadrant patch did not match — bent arms will draw as a straight crosshair.");
  }

  // Spider quadrants: the gate is selected by a click on any of its four arms rather than on the
  // crosshair it no longer draws (spiderArms comes from the curly-quadrant patch above), and each
  // quadrant's label sits at the place the payload gives inside its sector (quadrant_anchors),
  // where the midpoint of a screen quadrant can lie in another sector.
  const spiderHitNeedle =
    "        _hit(cxp, 0, cxp, H);\n" +
    "        _hit(0, cyp, W, cyp);";
  const spiderHitPatch =
    "        if (spiderArms) {\n" +
    "            // Along each arm as drawn, which a display other than the gate's own curves.\n" +
    "            [armHpx, armVpx, armLpx, armDpx].forEach(function (pxs) {\n" +
    "                if (!pxs) return;\n" +
    "                for (var k = 1; k < pxs.length; k++) _hit(pxs[k - 1][0], pxs[k - 1][1], pxs[k][0], pxs[k][1]);\n" +
    "            });\n" +
    "        } else {\n" +
    "            _hit(cxp, 0, cxp, H);\n" +
    "            _hit(0, cyp, W, cyp);\n" +
    "        }";
  const spiderLabelNeedle =
    "        mids.forEach(function (pt) {\n" +
    "            var dataX = isFlipped ? zy.invert(pt[1]) : zx.invert(pt[0]);\n" +
    "            var dataY = isFlipped ? zx.invert(pt[0]) : zy.invert(pt[1]);\n" +
    "            var q = (dataX < cx) ? (dataY >= cy ? 1 : 4) : (dataY >= cy ? 2 : 3);\n";
  const spiderLabelPatch =
    "        var qAnchors = gate.quadrant_anchors && gate.quadrant_anchors.length === 4 ? gate.quadrant_anchors : null;\n" +
    "        if (qAnchors) mids = qAnchors.map(function (a, i) { return { anchor: a, q: i + 1 }; });\n" +
    "        mids.forEach(function (pt) {\n" +
    "            var dataX = pt.anchor ? pt.anchor[0] : (isFlipped ? zy.invert(pt[1]) : zx.invert(pt[0]));\n" +
    "            var dataY = pt.anchor ? pt.anchor[1] : (isFlipped ? zx.invert(pt[0]) : zy.invert(pt[1]));\n" +
    "            var q = pt.anchor ? pt.q : (dataX < cx) ? (dataY >= cy ? 1 : 4) : (dataY >= cy ? 2 : 3);\n";
  // A spider's label place can lie past the plotted range with its quadrant; it is held inside the frame.
  const spiderLabelPosNeedle = "            var pos = qPos(off, zx, zy);\n";
  const spiderLabelPosPatch =
    "            var pos = qPos(off, zx, zy);\n" +
    "            if (pt.anchor) pos = [Math.max(6, Math.min(W - 6, pos[0])), Math.max(12, Math.min(H - 6, pos[1]))];\n";
  // ...wholly, once its text is measured.
  const spiderLabelFitNeedle =
    "                .style('font-size', '11px').style('font-weight', '600').text(txt);\n" +
    "            var bb = t.node().getBBox();\n";
  const spiderLabelFitPatch = spiderLabelFitNeedle +
    "            if (pt.anchor) {\n" +
    "                pos = [Math.max(-bb.x + 3, Math.min(W - bb.x - bb.width - 3, pos[0])), pos[1]];\n" +
    "                lg.attr('transform', 'translate(' + pos[0] + ',' + pos[1] + ')');\n" +
    "            }\n";
  if (out.includes(spiderHitNeedle) && out.includes(spiderLabelNeedle) && out.includes(spiderLabelPosNeedle)
    && out.split(spiderLabelFitNeedle).length === 2 && out.includes("spiderArms")) {
    out = out.replace(spiderHitNeedle, spiderHitPatch).replace(spiderLabelNeedle, spiderLabelPatch)
      .replace(spiderLabelPosNeedle, spiderLabelPosPatch).replace(spiderLabelFitNeedle, spiderLabelFitPatch);
  } else if (!out.includes("quadrant_anchors")) {
    console.warn("[GateLab] cytof spider-quadrant patch did not match — a spider quadrant is selected on its crosshair and labelled by screen quadrant.");
  }

  // Two fixes to axis-label crowding, both around zero.
  //
  // 1. The label thinning ran only for tick_mode 'asinh' and 'logicle'. Scatter axes were excluded
  //    on the stated grounds that "decade-spaced labels never overlap" — true of a pure log10
  //    axis, false of an ARCSINH scatter axis, which packs -100, -10, 0, 10, 100 into a few pixels
  //    either side of zero. Now run for every tick mode; it is a no-op when nothing is crowded.
  //
  // 2. The thinning kept labels left-to-right, so the crowd around zero was resolved by keeping
  //    whichever label happened to be leftmost and dropping the rest — including 0 itself. On a
  //    transformed axis 0 is the anchor that shows where the linear region sits, so it is now
  //    considered first and the rest fan outward from it.
  const thinNeedle = `    function _hideCompressedLabels(sel, scale, minSpacingPx) {`;
  const thinBody = /_hideCompressedLabels\(sel, scale, minSpacingPx\) \{[\s\S]*?\n    \}\n/;
  if (out.includes(thinNeedle) && !out.includes("labeled.sort(function (a, b) { return a.mag - b.mag; })")) {
    out = out.replace(
      thinBody,
      `_hideCompressedLabels(sel, scale, minSpacingPx) {
        var labeled = [];
        sel.selectAll('.tick text').each(function(d) {
            var el = d3.select(this);
            if (el.style('display') !== 'none' && el.text() !== '') {
                labeled.push({ el: el, px: scale(d), mag: Math.abs(Number(d)) });
            }
        });
        labeled.sort(function (a, b) { return a.mag - b.mag; });
        var kept = [];
        for (var i = 0; i < labeled.length; i++) {
            var clash = false;
            for (var j = 0; j < kept.length; j++) {
                if (Math.abs(labeled[i].px - kept[j]) < minSpacingPx) { clash = true; break; }
            }
            if (clash) labeled[i].el.style('display', 'none');
            else kept.push(labeled[i].px);
        }
    }\n`,
    );
  }
  const scatterThinX = `            if (xTicks.tick_mode === 'asinh' || xTicks.tick_mode === 'logicle') {
                _hideCompressedLabels(_g.select('.x-axis'), zx, 28);
            }`;
  const scatterThinY = `            if (yTicks.tick_mode === 'asinh' || yTicks.tick_mode === 'logicle') {
                _hideCompressedLabels(_g.select('.y-axis'), zy, 18);
            }`;
  let thinHits = 0;
  if (out.includes(scatterThinX)) {
    thinHits++;
    out = out.replace(scatterThinX, `            _hideCompressedLabels(_g.select('.x-axis'), zx, 28);`);
  }
  if (out.includes(scatterThinY)) {
    thinHits++;
    out = out.replace(scatterThinY, `            _hideCompressedLabels(_g.select('.y-axis'), zy, 18);`);
  }
  if (thinHits !== 2 && !out.includes("labeled.sort(function (a, b) { return a.mag - b.mag; })")) {
    console.warn(`[GateLab] cytof axis-label thinning patch matched ${thinHits}/2 axes.`);
  }

  // Saved gate fills have D3 drag handlers and cover large parts of the plot. While drawing, the
  // whole saved-gate layer must be transparent to pointer input so every click reaches the plot
  // overlay — otherwise a new gate cannot be started inside an existing one, and the move cursor
  // appears over gates mid-draw. The preview is visual-only; close detection is coordinate based.
  //
  // Derived from the CURRENT mode and re-asserted wherever the layer is rebuilt, rather than set
  // once when the mode changes. _init() recreates .gate-layer (first paint, a missing canvas, or a
  // >30px column resize) and _applyMode only runs on a CHANGE of mode, so the one-shot version was
  // silently dropped by the next re-init and gates started intercepting clicks again.
  const syncMarker = "function _syncGatePointerEvents()";
  const applyModeNeedle = "    function _applyMode(newMode) {";
  const modeNeedle = `_g.select('.cytof-overlay').style('cursor',
            newMode === 'navigate' ? 'default' : 'crosshair');`;
  const readyNeedle = "        _ready = true;";
  if (!out.includes(syncMarker)) {
    let hits = 0;
    if (out.includes(applyModeNeedle)) {
      hits++;
      out = out.replace(
        applyModeNeedle,
        `    // GateLab: gate pointer-events follow the current mode; see loadPlots.ts.
    function _syncGatePointerEvents() {
        if (!_g) return;
        var drawing = _mode !== 'navigate';
        // The class is what actually works: the gate children declare pointer-events inline, and
        // an inline value beats one inherited from this group. See .gl-gates-inert in styles.css.
        _g.select('.gate-layer').classed('gl-gates-inert', drawing)
            .style('pointer-events', drawing ? 'none' : null);
        _g.select('.draw-layer').style('pointer-events', 'none');
        _g.select('.cytof-overlay').style('cursor', drawing ? 'crosshair' : 'default');
    }

${applyModeNeedle}`,
      );
    }
    if (out.includes(modeNeedle)) {
      hits++;
      out = out.replace(modeNeedle, "_syncGatePointerEvents();");
    }
    if (out.includes(readyNeedle)) {
      hits++;
      out = out.replace(readyNeedle, `${readyNeedle}\n        _syncGatePointerEvents();`);
    }
    if (hits !== 3) {
      console.warn(
        `[GateLab] cytof draw-mode pointer patch matched ${hits}/3 sites — saved gates will ` +
          "intercept clicks while a gate tool is active.",
      );
    }
  }

  // A rectangle with an open side is drawn only within the plot.
  //
  // The gate layer is unclipped so a gate stays visible and editable past the plot edge, which is
  // right for a gate whose every side is finite. An open side sits at the end of the axis's range,
  // far past the plot, and its outline ran on through the margins, so a FlowJo quadrant imported
  // as four open rectangles looked many times its size until zoomed out. Its label is lifted to
  // the labels layer after this, so the clip does not reach it.
  const openRectMarker = "// GateLab: an open-sided rectangle is clipped to the plot.";
  const savedGateNeedle = "            var gg = gl.append('g').attr('class', 'saved-gate');";
  if (!out.includes(openRectMarker)) {
    if (out.includes(savedGateNeedle)) {
      out = out.replace(
        savedGateNeedle,
        `${savedGateNeedle}
            ${openRectMarker}
            if (gate.unbounded) gg.attr('clip-path', 'url(#cytof-clip)');`,
      );
    } else {
      console.warn("[GateLab] cytof open-rectangle clip patch: needle not found — open sides draw past the plot.");
    }
  }

  // After the curly-quadrant and open-rectangle patches, whose code it hooks into.
  out = patchFlogFloor(out);

  // The channel picker opens UPWARD when there is no room below it.
  //
  // The panel is anchored at labelRect.bottom + 4, which is right for the Y-axis label (up the
  // left edge) and wrong for the X-axis label, which sits at the BOTTOM of the plot: the list
  // then extends past the viewport and the channels at its end cannot be reached at all. The
  // panel is measured after mounting, because its height depends on how many channels the file
  // has -- `sel.size` is min(channels, 12), so a 13-channel file and a 40-channel file differ.
  const pickerFitMarker = "// GateLab: flip the channel picker above the label when it will not fit below.";
  const pickerAppendNeedle = "        document.body.appendChild(panel);";
  if (!out.includes(pickerFitMarker) && out.includes(pickerAppendNeedle)) {
    out = out.replace(
      pickerAppendNeedle,
      `${pickerAppendNeedle}
        ${pickerFitMarker}
        (function () {
            var margin = 4;
            var h = panel.getBoundingClientRect().height;
            var below = window.innerHeight - (labelRect.bottom + margin);
            var above = labelRect.top - margin;
            if (h <= below) return;                       // fits where it is
            if (above > below) {
                // Flip above, clamped so the top of the list stays reachable on a short window.
                panel.style.top = Math.max(margin, labelRect.top - margin - h) + 'px';
            } else {
                // More room below than above, but still not enough: sit against the bottom edge.
                panel.style.top = Math.max(margin, window.innerHeight - h - margin) + 'px';
            }
        })();`,
    );
  } else if (!out.includes(pickerFitMarker)) {
    console.warn("[GateLab] cytof channel-picker fit patch did not match — the X picker may open off-screen.");
  }

  // React must not accept plot interactions for a new sample/assay identity until that identity
  // is actually visible. The legacy renderer silently queues render() while a gate drag is active,
  // so a void return cannot distinguish a real paint from a deferred one. Give the wrapper an
  // explicit acknowledgement without changing GateLabR's source copy.
  const renderAckMarker = "// GateLab: report whether render() painted or deferred.";
  if (!out.includes(renderAckMarker)) {
    const renderAckPatches: [string, string][] = [
      [
        `    function render(plotData, mode) {
        if (!plotData) return;`,
        `    function render(plotData, mode) {
        ${renderAckMarker}
        if (!plotData) return false;`,
      ],
      [
        "        if (!forced && _isStalePlot(plotData)) return;",
        "        if (!forced && _isStalePlot(plotData)) return false;",
      ],
      [
        `            return;
        }

        var ctnr = document.getElementById(CTNR);
        if (!ctnr) return;`,
        `            return false;
        }

        var ctnr = document.getElementById(CTNR);
        if (!ctnr) return false;`,
      ],
      [
        `            if (!_dragging) _drawGates(_zx(), _zy());
            return;
        }`,
        `            if (!_dragging) _drawGates(_zx(), _zy());
            return true;
        }`,
      ],
      [
        `        _redraw();
    }

    function setMode(mode) {`,
        `        _redraw();
        return true;
    }

    function setMode(mode) {`,
      ],
    ];
    if (renderAckPatches.every(([needle]) => out.includes(needle))) {
      for (const [needle, replacement] of renderAckPatches) out = out.replace(needle, replacement);
    } else {
      console.warn("[GateLab] cytof render-acknowledgement patch did not match.");
    }
  }

  // GateLab exposes a shared pseudocolour transfer exponent. It affects only the mapping from
  // estimated density to the jet palette: event positions, density bins, and event inclusion are
  // unchanged. A value above one reserves yellow/red for the genuinely densest event cores.
  const densityPowerSetupNeedle = `_ctx.globalAlpha = _plotData.point_alpha || 0.85;

        for (var j = 0; j < n; j++) {`;
  const densityPowerSetupPatch = `_ctx.globalAlpha = _plotData.point_alpha || 0.85;
        var colourPower = Number(_plotData.density_color_power);
        if (!isFinite(colourPower) || colourPower <= 0) colourPower = 1.6;

        for (var j = 0; j < n; j++) {`;
  // The renderer now maps density by quantile rank (equal-probability, as FlowJo does).
  // The exponent composes with it as a bias on that ramp, which keeps its documented meaning
  // — above one still reserves yellow/red for the genuinely densest cores — while the ramp
  // itself stays self-normalising across samples.
  const densityPowerNeedle = "var t = cache.rank[i];";
  const densityPowerPatch = "var t = Math.pow(Math.min(1, cache.rank[i]), colourPower);";
  // Kept so an older pinned submodule, which still divides by the peak, is patched too.
  const legacyPeakNeedle = "var t = cache.densities[i] / cache.maxDens;";
  const legacyPeakPatch = "var t = Math.pow(Math.min(1, cache.densities[i] / cache.maxDens), colourPower);";
  if (out.includes(legacyPeakNeedle)) out = out.replace(legacyPeakNeedle, legacyPeakPatch);
  if (out.includes(densityPowerSetupNeedle)) out = out.replace(densityPowerSetupNeedle, densityPowerSetupPatch);
  if (out.includes(densityPowerNeedle)) out = out.replace(densityPowerNeedle, densityPowerPatch);
  if (
    !out.includes("_plotData.density_color_power") ||
    !(out.includes(densityPowerPatch) || out.includes(legacyPeakPatch))
  ) {
    console.warn("[GateLab] cytof pseudocolour-transfer patch did not match.");
  }

  // GateLab: a right-click on a polygon's vertex handle, or on its edge, asks the host for a
  // menu (gate_vertex_menu): the vertex's index, or the edge's index with the clicked point
  // projected onto it in display units, in the gate's own axis order. The host removes or
  // inserts the vertex through the edit a dragged vertex makes.
  const vertexMenuNeedle =
    "                vertCircles.each(function (d, i) {\n" +
    "                    d3.select(this).call(\n" +
    "                        _makeVertexDrag(gate, i, gg, fillEl, outlineEl,\n" +
    "                                        vertCircles, labelG, zx, zy, isFlipped)\n" +
    "                    );\n" +
    "                });\n";
  const vertexMenuPatch =
    "                vertCircles.each(function (d, i) {\n" +
    "                    d3.select(this).call(\n" +
    "                        _makeVertexDrag(gate, i, gg, fillEl, outlineEl,\n" +
    "                                        vertCircles, labelG, zx, zy, isFlipped)\n" +
    "                    );\n" +
    "                    if (gate.gate_type === 'polygon') d3.select(this).on('contextmenu', function (event) {\n" +
    "                        event.preventDefault(); event.stopPropagation();\n" +
    "                        _shinyInput('gate_vertex_menu', { gate_id: gate.gate_id, gate_type: gate.gate_type, vertex: i, client: [event.clientX, event.clientY] });\n" +
    "                    });\n" +
    "                });\n";
  // Bound on the edge's hit stroke and on the fill, which is above it and takes a click on the
  // boundary itself; from the fill the menu is offered only close to an edge.
  const edgeMenuNeedle =
    "                .attr('fill-opacity', 0.001)\n" +
    "                .attr('stroke', 'none')\n" +
    "                .style('pointer-events', 'all')\n" +
    "                .style('cursor', 'move');\n";
  // A right-click anywhere else on the gate (its body, or the boundary of a rectangle or an
  // ellipse) asks for the gate's own menu (body: true), where the host offers to fit the gate to
  // its events.
  const edgeMenuPatch = edgeMenuNeedle +
    "            fillEl.on('contextmenu', _edgeMenu).call(function () { hitEl.on('contextmenu', _edgeMenu); });\n" +
    "            function _edgeMenu(event) {\n" +
    "                var p = _ptr(event), verts = gate.vertices, best = null;\n" +
    "                if (gate.gate_type === 'polygon') for (var vi = 0; vi < verts.length; vi++) {\n" +
    "                    var a = verts[vi], b = verts[(vi + 1) % verts.length];\n" +
    "                    var ax = isFlipped ? zx(a[1]) : zx(a[0]), ay = isFlipped ? zy(a[0]) : zy(a[1]);\n" +
    "                    var bx = isFlipped ? zx(b[1]) : zx(b[0]), by = isFlipped ? zy(b[0]) : zy(b[1]);\n" +
    "                    var ex = bx - ax, ey = by - ay, L = ex * ex + ey * ey;\n" +
    "                    var t = L ? Math.max(0, Math.min(1, ((p[0] - ax) * ex + (p[1] - ay) * ey) / L)) : 0;\n" +
    "                    var qx = ax + t * ex, qy = ay + t * ey, dist = Math.hypot(p[0] - qx, p[1] - qy);\n" +
    "                    if (!best || dist < best.dist) best = { edge: vi, dist: dist, qx: qx, qy: qy };\n" +
    "                }\n" +
    "                event.preventDefault(); event.stopPropagation();\n" +
    "                if (!best || best.dist > 12) {\n" +
    "                    var box = fillEl.node().getBoundingClientRect();\n" +
    "                    _shinyInput('gate_vertex_menu', { gate_id: gate.gate_id, gate_type: gate.gate_type, body: true, box: [box.left, box.top, box.right, box.bottom], client: [event.clientX, event.clientY] });\n" +
    "                    return;\n" +
    "                }\n" +
    "                var dx = zx.invert(best.qx), dy = zy.invert(best.qy);\n" +
    "                _shinyInput('gate_vertex_menu', { gate_id: gate.gate_id, gate_type: gate.gate_type, edge: best.edge, point: isFlipped ? [dy, dx] : [dx, dy], client: [event.clientX, event.clientY] });\n" +
    "            }\n";
  if (!out.includes("gate_vertex_menu")) {
    if (out.includes(vertexMenuNeedle) && out.includes(edgeMenuNeedle)) {
      out = out.replace(vertexMenuNeedle, vertexMenuPatch).replace(edgeMenuNeedle, edgeMenuPatch);
    } else {
      console.warn("[GateLab] cytof vertex-menu patch did not match -- polygon vertices cannot be added or removed from the plot.");
    }
  }

  // GateLab: Shift while dragging a polygon's vertex, held at the press or pressed during the
  // drag, holds the edge to the previous vertex horizontal, vertical or at 45 degrees, whichever
  // is nearest the pointer, in pixel space, as shape editors do; let go of Shift and the vertex
  // follows the pointer again. Read from the drag's move events. A rectangle's corner is
  // axis-aligned already.
  // Anchored on the vertex drag's own comment, after the pointer is read (and after any snapping
  // another patch puts there), so the hold is the last word on where the vertex goes.
  const vertexHoldNeedle =
    "                // Screen coordinates → gate's native data coordinates\n";
  const vertexHoldPatch =
    "                if (gate.gate_type !== 'rectangle' && event.sourceEvent && event.sourceEvent.shiftKey && gate.vertices.length > 1) {\n" +
    "                    var prevV = gate.vertices[(vertIdx - 1 + gate.vertices.length) % gate.vertices.length];\n" +
    "                    var hx = flipped ? zx(prevV[1]) : zx(prevV[0]), hy = flipped ? zy(prevV[0]) : zy(prevV[1]);\n" +
    "                    var hAng = Math.round(Math.atan2(py - hy, px - hx) / (Math.PI / 4)) * (Math.PI / 4);\n" +
    "                    var hT = (px - hx) * Math.cos(hAng) + (py - hy) * Math.sin(hAng);\n" +
    "                    px = hx + hT * Math.cos(hAng); py = hy + hT * Math.sin(hAng);\n" +
    "                }\n" +
    "                // Screen coordinates → gate's native data coordinates\n";
  if (!out.includes("var hAng = ")) {
    if (out.includes(vertexHoldNeedle)) out = out.replace(vertexHoldNeedle, vertexHoldPatch);
    else console.warn("[GateLab] cytof vertex-hold patch did not match -- Shift during a vertex drag holds no angle.");
  }

  out = patchStaleDeferredAfterEdit(out);

  // Before the off-scale block below, which returns early on a current renderer.
  out = patchAxisLabelBoxes(out);

  // Robust auto ranges intentionally leave a small tail off-scale. Keep those events visible
  // as a pile-up on the corresponding plot edge (the FlowJo/Cytobank convention), while the
  // underlying scales remain unclamped so gates and pointer-coordinate inversion are untouched.
  // GateLabR now carries this behavior natively; keep the compatibility patch only for an older
  // pinned renderer so updating the submodule cannot apply the pile-up logic a second time.
  const nativeOffscaleNeedle = "function _offscalePts()";
  // patchTailoredGates goes last, on either return: it uses the gate-outline patch's
  // _gateOutlinePts, and that patch takes the name's presence for its own.
  if (out.includes(nativeOffscaleNeedle)) return patchTailoredGates(out);
  const canvasMarker = "    // ── Canvas rendering ──────────────────────────────────────────────────────";
  const clampHelperNeedle = "function _clampPointX(scale, value)";
  if (out.includes(canvasMarker) && !out.includes(clampHelperNeedle)) {
    out = out.replace(
      canvasMarker,
      `${canvasMarker}
    function _clampPointX(scale, value) {
        return Math.max(M.left + 1.5, Math.min(M.left + W - 1.5, scale(value) + M.left));
    }
    function _clampPointY(scale, value) {
        return Math.max(M.top + 1.5, Math.min(M.top + H - 1.5, scale(value) + M.top));
    }
    function _clampBaseX(value) {
        return Math.max(0, Math.min(W, _xBase(value)));
    }
    function _clampBaseY(value) {
        return Math.max(0, Math.min(H, _yBase(value)));
    }`,
    );
  } else if (!out.includes(clampHelperNeedle)) {
    console.warn("[GateLab] cytof off-scale point helper patch did not match.");
  }

  const indexedPointNeedle = `var px = zx(x[i]) + M.left;
            var py = zy(y[i]) + M.top;`;
  const indexedPointPatch = `var px = _clampPointX(zx, x[i]);
            var py = _clampPointY(zy, y[i]);`;
  const indexedPointMatches = out.split(indexedPointNeedle).length - 1;
  if (indexedPointMatches === 2) {
    out = out.split(indexedPointNeedle).join(indexedPointPatch);
  } else if (!out.includes(indexedPointPatch)) {
    console.warn("[GateLab] cytof off-scale scatter/pseudocolor patch did not match.");
  }

  const overlayPointNeedle = `var px = zx(x[idx]) + M.left;
                var py = zy(y[idx]) + M.top;`;
  const overlayPointPatch = `var px = _clampPointX(zx, x[idx]);
                var py = _clampPointY(zy, y[idx]);`;
  if (out.includes(overlayPointNeedle)) {
    out = out.replace(overlayPointNeedle, overlayPointPatch);
  } else if (!out.includes(overlayPointPatch)) {
    console.warn("[GateLab] cytof off-scale overlay patch did not match.");
  }

  const contourPointsNeedle = `    function _ptsInDomain() {
        // Return base-scale pixel coords filtered to the plot area [0,W]×[0,H]
        var x = _plotData.x, y = _plotData.y, pts = [];
        for (var i = 0; i < x.length; i++) {
            var px = _xBase(x[i]), py = _yBase(y[i]);
            if (px >= 0 && px <= W && py >= 0 && py <= H) pts.push([px, py]);
        }
        return pts;
    }`;
  const contourPointsPatch = `${contourPointsNeedle}

    function _offscalePts() {
        // Keep off-scale tails out of the KDE (which would create artificial edge contours),
        // but return clamped pixels so contour mode can draw them as boundary outlier dots.
        var x = _plotData.x, y = _plotData.y, pts = [];
        for (var i = 0; i < x.length; i++) {
            var px = _xBase(x[i]), py = _yBase(y[i]);
            if (px < 0 || px > W || py < 0 || py > H) {
                pts.push([_clampBaseX(x[i]), _clampBaseY(y[i])]);
            }
        }
        return pts;
    }`;
  if (out.includes(contourPointsNeedle)) {
    out = out.replace(contourPointsNeedle, contourPointsPatch);
  } else if (!out.includes(contourPointsPatch)) {
    console.warn("[GateLab] cytof off-scale contour-point patch did not match.");
  }

  const emptyContourNeedle = "_contourCache = { contours: [], outlierPts: [] }; return;";
  const emptyContourPatch = "_contourCache = { contours: [], outlierPts: _offscalePts() }; return;";
  const emptyContourMatches = out.split(emptyContourNeedle).length - 1;
  if (emptyContourMatches === 4) {
    out = out.split(emptyContourNeedle).join(emptyContourPatch);
  } else if (!out.includes(emptyContourPatch)) {
    console.warn("[GateLab] cytof empty-contour off-scale patch did not match.");
  }

  const contourOutlierNeedle = `            var outlierPts = pts.filter(function (pt) {
                var gx = Math.max(0, Math.min(offN - 1, Math.floor(pt[0] * oxS)));
                var gy = Math.max(0, Math.min(offN - 1, Math.floor(pt[1] * oyS)));
                return pixels[(gy * offN + gx) * 4] < 128;  // black = outside contour
            });`;
  const contourOutlierPatch = `${contourOutlierNeedle}
            outlierPts = outlierPts.concat(_offscalePts());`;
  if (out.includes(contourOutlierNeedle)) {
    out = out.replace(contourOutlierNeedle, contourOutlierPatch);
  } else if (!out.includes("outlierPts = outlierPts.concat(_offscalePts());")) {
    console.warn("[GateLab] cytof contour outlier-pile patch did not match.");
  }

  const densityPointNeedle = `pxArr[i] = _xBase(x[i]);
                pyArr[i] = _yBase(y[i]);`;
  const densityPointPatch = `pxArr[i] = _clampBaseX(x[i]);
                pyArr[i] = _clampBaseY(y[i]);`;
  if (out.includes(densityPointNeedle)) {
    out = out.replace(densityPointNeedle, densityPointPatch);
  } else if (!out.includes(densityPointPatch)) {
    console.warn("[GateLab] cytof off-scale density patch did not match.");
  }

  return patchTailoredGates(out);
}

/**
 * The scatter plot's axis titles drawn as the histogram view's channel field: the label inside a
 * thin box (`.gl-axis-label-box`, styled in styles.css), so both views show a channel picker the
 * same way. The titles are SVG text, which CSS cannot box, so each gets a rect sized to it after
 * every render and after the plot is cleared; the rect passes clicks through to the title, which
 * still opens the renderer's own channel picker.
 */
export function patchAxisLabelBoxes(src: string): string {
  if (src.includes("function _glAxisLabelBoxes()")) return src;
  const helper =
    "    function _glAxisLabelBoxes() {\n" +
    "        if (!_g) return;\n" +
    "        ['x', 'y'].forEach(function (axis) {\n" +
    "            var sel = axis === 'x' ? '.cytof-xlabel' : '.cytof-ylabel';\n" +
    "            var text = _g.select(sel);\n" +
    "            if (text.empty()) return;\n" +
    "            var box = _g.select('.gl-axis-label-box-' + axis);\n" +
    "            if (box.empty()) box = _g.insert('rect', sel).attr('class', 'gl-axis-label-box gl-axis-label-box-' + axis).style('pointer-events', 'none');\n" +
    "            var bb = null;\n" +
    "            try { bb = text.text() ? text.node().getBBox() : null; } catch (e) { bb = null; }\n" +
    "            if (!bb || !(bb.width > 0)) { box.attr('width', 0).attr('height', 0); return; }\n" +
    "            box.attr('x', bb.x - 5).attr('y', bb.y - 1).attr('width', bb.width + 10).attr('height', bb.height + 2)\n" +
    "               .attr('rx', 3).attr('transform', text.attr('transform'));\n" +
    "        });\n" +
    "    }\n\n";
  const helperAnchor = "    // ── Channel picker (clicking axis labels) ────────────────────────────────\n";
  const renderNeedle = "        _g.select('.cytof-ylabel').text(plotData.y_label || '');\n";
  const clearNeedle = "            _g.select('.cytof-ylabel').text('');\n";
  if (!src.includes(helperAnchor) || !src.includes(renderNeedle) || !src.includes(clearNeedle)) {
    console.warn("[GateLab] cytof axis-label box patch did not match; the axis titles are drawn unboxed.");
    return src;
  }
  return src
    .replace(helperAnchor, helper + helperAnchor)
    .replace(renderNeedle, renderNeedle + "        _glAxisLabelBoxes();\n")
    .replace(clearNeedle, clearNeedle + "            _glAxisLabelBoxes();\n");
}

// GateLab adaptation (kept OUT of the pristine vendored submodule): mini_plot's contour uses a
// FIXED 18 levels + 1.0px lines regardless of panel size, so shrinking a panel (e.g. more
// columns) crams 18 lines into a tiny plot and looks too busy. Scale the level count and line
// width with the panel's inner dimension (baseline ~270px = the original 18 levels / 1.0px).
export function patchMiniPlot(src: string): string {
  // Expose the existing renderer to the React figure compositor without modifying the submodule.
  src = src.replace("renderMiniPlot: renderMiniPlot,", "renderMiniPlot: renderMiniPlot, renderRidgelinePanel: renderRidgelinePanel,");
  // Default the grid canvases to the DISPLAY's resolution, as the gating plot now does.
  //
  // mini_plot already supersamples, but at a hardcoded 2x. That happens to be right on a 2x
  // screen, which is why the Strategy and Illustration grids looked sharper than the main plot
  // while it was still drawing at CSS resolution. It is wrong in both directions elsewhere: on a
  // 3x display the grids are now the soft ones, and on a 1x display every grid cell carries four
  // times the pixels for no visible gain, which matters when dozens are rendered at once.
  //
  // Only the DEFAULT changes. Callers that pass canvas_scale explicitly still win, so the
  // compensation inspector keeps its 3x and every export keeps its dpi/96.
  const gridDprNeedle = "if (!isFinite(CANVAS_SCALE) || CANVAS_SCALE <= 0) CANVAS_SCALE = 2;";
  const gridDprPatch =
    "if (!isFinite(CANVAS_SCALE) || CANVAS_SCALE <= 0) {\n" +
    "            // GateLab: match the display, capped like the gating plot. See loadPlots.ts.\n" +
    "            CANVAS_SCALE = Math.min(3, Math.max(1, window.devicePixelRatio || 1));\n" +
    "        }";
  const gridDprSites = src.split(gridDprNeedle).length - 1;

  let out = src;
  const marginNeedle = "var M = { top: 22, right: 8, bottom: 38, left: 42 };";
  const marginPatch = `var requestedMargins = cfg.plot_margins || {};
        function _resolvedMargin(name, fallback, minimum, maximum) {
            var value = Number(requestedMargins[name]);
            if (!isFinite(value)) value = fallback;
            return Math.max(minimum, Math.min(maximum, value));
        }
        var M = {
            top: _resolvedMargin('top', 22, 10, 40),
            right: _resolvedMargin('right', 8, 2, 30),
            bottom: _resolvedMargin('bottom', 50, 24, 90),
            left: _resolvedMargin('left', 54, 28, 100)
        };
        // Size the title offsets from the ACTUAL tick-label vocabulary. A fixed 32px offset put a
        // rotated y title through labels such as "100K"; a wider outer margin alone only moved the
        // overlap. Explicit compensation-inspector margins and offsets still win.
        // The y title sits past the widest tick label by a pad; the x title below the tick labels'
        // descent. A flow axis (logicle or arcsinh) lists its labels, "100K" wide; a CyTOF or
        // linear axis has none listed and takes D3's linear ticks, so its labels are read off the
        // same ticks D3 will draw ("0", "2", "4", "6" on an arcsinh CyTOF axis), not assumed as
        // wide as a flow axis's, which had put the title half an inch out.
        var _baseFs = cfg.font_sizes || {};
        var _tickFsForMargin = Number(_baseFs.tick);
        if (!isFinite(_tickFsForMargin)) _tickFsForMargin = 9;
        var _axisFsForMargin = Number(_baseFs.axis_label);
        if (!isFinite(_axisFsForMargin)) _axisFsForMargin = 11;
        function _widestLabel(ticks, range) {
            var labels = ticks && Array.isArray(ticks.major_labels) ? ticks.major_labels : null;
            if ((!labels || !labels.length) && range && isFinite(range[0]) && isFinite(range[1]) && range[1] > range[0]) {
                labels = d3.scaleLinear().domain(range).ticks(4).map(_formatLinearVal);
            }
            if (!labels || !labels.length) return 3;
            return Math.max.apply(null, labels.map(function (label) { return String(label).length; }));
        }
        var _estimatedYTickWidth = _widestLabel(cfg.y_logicle_ticks, cfg.y_range) * _tickFsForMargin * 0.62;
        if (!isFinite(Number(cfg.y_axis_label_offset))) {
            // Tick (6) + text inset (2) + the label + a pad (6) + the title's descent, which the
            // rotated title puts on the axis side of its baseline.
            cfg.y_axis_label_offset = Math.ceil(_estimatedYTickWidth + 14 + 0.25 * _axisFsForMargin);
        }
        if (!isFinite(Number(cfg.x_axis_label_offset))) {
            // Tick (6) + text inset (2) + the labels' baseline (0.71 em) and descent (0.22 em) + a
            // pad (5) + the title's ascent above its own baseline.
            cfg.x_axis_label_offset = Math.ceil(13 + 0.93 * _tickFsForMargin + 0.75 * _axisFsForMargin);
        }
        if (!isFinite(Number(requestedMargins.left)) && cfg.y_label) {
            var _neededLeft = Math.ceil(Number(cfg.y_axis_label_offset) + _axisFsForMargin + 4);
            if (_neededLeft > M.left) M.left = Math.min(140, _neededLeft);
        }
        if (!isFinite(Number(requestedMargins.bottom))) {
            var _neededBottom = Math.ceil(Number(cfg.x_axis_label_offset) + _axisFsForMargin + 4);
            if (_neededBottom > M.bottom) M.bottom = Math.min(100, _neededBottom);
        }
        // Keep every tick mark, but suppress labels that cannot fit at the actual panel size.
        // Zero has priority in the compressed region of a logicle axis.
        function _spacedTicks(ticks, range, pixels, vertical) {
            if (!ticks || !Array.isArray(ticks.major_pos) || !Array.isArray(ticks.major_labels) || !range || !(range[1] > range[0])) return ticks;
            var labels = ticks.major_labels.map(function () { return ''; }), occupied = [];
            var indices = ticks.major_pos.map(function (_, i) { return i; });
            indices.sort(function (a, b) { return (String(ticks.major_labels[b]) === '0' ? 1 : 0) - (String(ticks.major_labels[a]) === '0' ? 1 : 0) || a - b; });
            indices.forEach(function (i) {
                var label = String(ticks.major_labels[i] || '');
                var position = (ticks.major_pos[i] - range[0]) / (range[1] - range[0]) * pixels;
                var half = (vertical ? _tickFsForMargin : label.length * _tickFsForMargin * 0.62) / 2 + 4;
                if (label && occupied.every(function (other) { return position + half < other[0] || position - half > other[1]; })) {
                    labels[i] = label; occupied.push([position - half, position + half]);
                }
            });
            return Object.assign({}, ticks, { major_labels: labels });
        }
        cfg = Object.assign({}, cfg, {
            x_logicle_ticks: _spacedTicks(cfg.x_logicle_ticks, cfg.x_range, Number(cfg.plot_size || 200) - M.left - M.right, false),
            y_logicle_ticks: _spacedTicks(cfg.y_logicle_ticks, cfg.y_range, Number(cfg.plot_size || 200) - M.top - M.bottom, true)
        });`;
  if (out.includes(marginNeedle)) {
    out = out.replace(marginNeedle, marginPatch);
  } else if (!out.includes("var requestedMargins = cfg.plot_margins || {};")) {
    console.warn("[GateLab] mini_plot configurable-margin patch did not match.");
  }
  // GateLab: a grid (Illustration, Strategy, the multi-sample grid) builds each cell's config
  // from a fixed list of the grid's fields, so an axis-title distance set on the grid payload
  // (x_axis_label_offset / y_axis_label_offset, read by the margin patch above) has to be
  // carried into each cell here or it never reaches a cell.
  // The contour line count likewise: the Strategy grids build each cell from the grid's fields.
  const cellLevelsNeedle = "contour_threshold: contourThreshold,";
  const cellLevelsPatch = "contour_threshold: contourThreshold, contour_levels: data.contour_levels,";
  if (out.includes(cellLevelsNeedle)) {
    out = out.split(cellLevelsNeedle).join(cellLevelsPatch);
  } else {
    console.warn("[GateLab] mini_plot cell contour-levels patch did not match -- the Strategy tab's contour count will not apply.");
  }
  // Gate labels in bold when gate_style.label_weight asks (the Strategy and Illustration tabs'
  // "Bold gate labels"); the label's box is widened a little for the heavier face.
  const labelWeightNeedle =
    "            var text = label.append('text')\n" +
    "                .attr('text-anchor', 'middle')\n" +
    "                .attr('fill', pubStyle ? '#000000' : '#fff')\n" +
    "                .style('font-size', gateFs);\n";
  const labelWeightPatch =
    "            var text = label.append('text')\n" +
    "                .attr('text-anchor', 'middle')\n" +
    "                .attr('fill', pubStyle ? '#000000' : '#fff')\n" +
    "                .style('font-size', gateFs)\n" +
    "                .style('font-weight', (gateStyle && gateStyle.label_weight) || null);\n";
  const labelBoxNeedle = "            var estHalfW = longerTxt.length * fsNum * 0.32 + 4;\n";
  const labelBoxPatch = "            var estHalfW = longerTxt.length * fsNum * (gateStyle && gateStyle.label_weight === 'bold' ? 0.35 : 0.32) + 4;\n";
  if (out.includes(labelWeightNeedle) && out.includes(labelBoxNeedle)) {
    out = out.replace(labelWeightNeedle, labelWeightPatch).replace(labelBoxNeedle, labelBoxPatch);
  } else {
    console.warn("[GateLab] mini_plot label-weight patch did not match -- bold gate labels will not apply.");
  }
  // A gate label may be dragged past the axes, as far as the panel's margins go (the layer it is
  // drawn in is not clipped, above), rather than held inside the axes; and in publication style
  // it can take a white backing of the opacity asked for (gate_style.label_background), so it
  // reads on a black pile of points.
  const overlaySignatureNeedle = "    function _drawGateOverlay(g, gate, xScale, yScale, W, H, gateFs, gateStyle) {\n";
  const overlaySignaturePatch = "    function _drawGateOverlay(g, gate, xScale, yScale, W, H, gateFs, gateStyle, labelLayer, margins) {\n";
  const labelClampNeedle =
    "            var lx = Math.max(estHalfW, Math.min(W - estHalfW, cx + ox));\n" +
    "            var ly = Math.max(10, Math.min(H - 5, cy + oy));\n" +
    "\n" +
    "            var label = g.append('g').attr('transform', 'translate(' + lx + ',' + ly + ')');\n";
  // Only a label the user has placed (gate.label_placed: its gate holds a label offset) may sit
  // past the axes. One at its automatic place is kept inside them, as it always was: let out, a
  // label above a gate at the top of a plot sat on the panel's title. Its whole box is kept
  // inside, not its anchor alone: a two-line label reaches 1.46 em above its anchor (the first
  // line's baseline is 0.55 em up, under the font's ascent) and 0.96 em below, so held by its
  // anchor 10 px from the top it still stood several pixels over the axis, on the title.
  const labelClampPatch =
    "            var _placed = !!gate.label_placed;\n" +
    "            var _mL = _placed && margins ? Number(margins.left) || 0 : 0, _mR = _placed && margins ? Number(margins.right) || 0 : 0;\n" +
    "            var _mT = _placed && margins ? Number(margins.top) || 0 : 0, _mB = _placed && margins ? Number(margins.bottom) || 0 : 0;\n" +
    "            var lx = Math.max(estHalfW - _mL, Math.min(W + _mR - estHalfW, cx + ox));\n" +
    "            var _inT = (!_placed && pctLine) ? Math.max(10, Math.ceil(fsNum * 1.46 + 2)) : 10;\n" +
    "            var _inB = (!_placed && pctLine) ? Math.max(5, Math.ceil(fsNum * 0.96 + 1)) : 5;\n" +
    "            var ly = Math.max(_inT - _mT, Math.min(H + _mB - _inB, cy + oy));\n" +
    "\n" +
    "            var label = (labelLayer || g).append('g').attr('transform', 'translate(' + lx + ',' + ly + ')');\n";
  const labelBackingNeedle =
    "            if (!pubStyle) {\n" +
    "                // Background rect (guard getBBox for offscreen/non-rendered SVG contexts).\n";
  const labelBackingPatch =
    "            var _backing = pubStyle ? Math.max(0, Math.min(1, Number(gateStyle && gateStyle.label_background) || 0)) : 0;\n" +
    "            if (!pubStyle || _backing > 0) {\n" +
    "                // Background rect (guard getBBox for offscreen/non-rendered SVG contexts).\n";
  const labelFillNeedle = "                    .attr('fill', gate.color).attr('fill-opacity', 0.85);\n";
  const labelFillPatch = "                    .attr('fill', pubStyle ? '#ffffff' : gate.color).attr('fill-opacity', pubStyle ? _backing : 0.85);\n";
  if (out.includes(overlaySignatureNeedle) && out.includes(labelClampNeedle) && out.includes(labelBackingNeedle) && out.includes(labelFillNeedle)) {
    out = out.replace(overlaySignatureNeedle, overlaySignaturePatch).replace(labelClampNeedle, labelClampPatch)
      .replace(labelBackingNeedle, labelBackingPatch).replace(labelFillNeedle, labelFillPatch);
  } else {
    console.warn("[GateLab] mini_plot label-placement patch did not match -- gate labels stay inside the axes and have no backing.");
  }
  // The gap between a grid's cells can be asked for (grid_gap): the Strategy tab widens it when
  // its arrows run through the gutters.
  const gridGapNeedle = "var gapPx = 8;";
  const gridGapPatch = "var gapPx = (typeof data !== 'undefined' && Number(data.grid_gap) > 0) ? Number(data.grid_gap) : 8;";
  if (out.includes(gridGapNeedle)) {
    out = out.split(gridGapNeedle).join(gridGapPatch);
  } else {
    console.warn("[GateLab] mini_plot grid-gap patch did not match -- the Strategy tab's arrows will have 8 px to run in.");
  }
  // The multi-population grid's rows may sit closer than its columns (grid_row_gap): a tree's
  // arrows run down the gutters between the columns, so the rows need no room for them.
  const gridRowGapNeedle =
    "        gridDiv.style.gridTemplateRows    = 'repeat(' + nRows + ', ' + plotSize + 'px)';\n" +
    "        gridDiv.style.gap     = gapPx + 'px';\n";
  const gridRowGapPatch = gridRowGapNeedle +
    "        if (Number(data.grid_row_gap) > 0) gridDiv.style.rowGap = Number(data.grid_row_gap) + 'px';\n";
  if (out.includes(gridRowGapNeedle)) {
    out = out.replace(gridRowGapNeedle, gridRowGapPatch);
  } else {
    console.warn("[GateLab] mini_plot grid-row-gap patch did not match -- the strategy grid's rows stay as far apart as its columns.");
  }
  // A gate's shape carries its gate's id, as its label does, so the Strategy tab's arrows can
  // start level with the gate itself.
  const gateShapeNeedle =
    "        g.append('path')\n" +
    "            .attr('d', pathStr)\n" +
    "            .attr('fill', 'none')\n";
  const gateShapePatch =
    "        g.append('path')\n" +
    "            .attr('d', pathStr)\n" +
    "            .attr('data-gate-shape', gate.gate_id || null)\n" +
    "            .attr('fill', 'none')\n";
  if (out.includes(gateShapeNeedle)) out = out.replace(gateShapeNeedle, gateShapePatch);
  else console.warn("[GateLab] mini_plot gate-shape patch did not match -- strategy arrows cannot start level with a gate's centre.");
  // The single-population strip builds each step's gate from the step's fields: whether its label
  // was placed goes with it.
  const stepPlacedNeedle = "                    label_offset: step.label_offset\n";
  // ...and a quadrant step's crosshair and labels, which the step carries and a quadrant gate,
  // having no vertices, cannot be drawn without.
  const stepPlacedPatch = "                    label_offset: step.label_offset,\n                    label_placed: step.label_placed,\n" +
    "                    center: step.center, arms: step.arms, quadrant_anchors: step.quadrant_anchors,\n" +
    "                    quadrant_pcts: step.quadrant_pcts, quadrant_label_offsets: step.quadrant_label_offsets\n";
  if (out.includes(stepPlacedNeedle)) out = out.replace(stepPlacedNeedle, stepPlacedPatch);
  else console.warn("[GateLab] mini_plot step-label patch did not match -- a placed label on the strategy strip is held inside the axes.");
  const cellOffsetNeedle = "gate_style:      gateStyle,";
  // Likewise the canvas scale, so a grid drawn under a zoom (a strategy block on the Layout tab)
  // keeps its points sharp.
  const cellOffsetPatch = "gate_style:      gateStyle, x_axis_label_offset: data.x_axis_label_offset, y_axis_label_offset: data.y_axis_label_offset, canvas_scale: data.canvas_scale,";
  if (out.includes(cellOffsetNeedle)) {
    out = out.split(cellOffsetNeedle).join(cellOffsetPatch);
  } else {
    console.warn("[GateLab] mini_plot cell axis-title-offset patch did not match -- a set axis title distance will not reach grid cells.");
  }

  // The Illustration payload has always dropped quadrant gates because mini_plot only understood
  // closed polygons. Teach the shared static overlay renderer the same crosshair vocabulary as the
  // interactive plot: straight or bent positive arms, four percentages, and publication styling.
  const quadrantOverlayNeedle = `        var verts = gate.vertices;
        if (!verts || verts.length < 2) return;`;
  const quadrantOverlayPatch = `        if (gate.gate_type === 'quadrant') {
            var qc = gate.center || [];
            var qcx = xScale(qc[0]), qcy = yScale(qc[1]);
            if (!isFinite(qcx) || !isFinite(qcy)) return;
            var qColor = pubStyle ? '#000000' : (gate.color || '#e41a1c');
            var qArms = gate.arms && gate.arms.h && gate.arms.v ? gate.arms : null;
            var qg = g.append('g').attr('class', 'quadrant-gate mini-quadrant-gate');
            function qPath(points) {
                return points.map(function (point, index) {
                    return (index ? 'L' : 'M') + xScale(point[0]) + ',' + yScale(point[1]);
                }).join('');
            }
            // Negative halves remain straight. Positive x/y arms may carry FlowJo's curl. A spider
            // quadrant draws its four arms from the centre and no straight half at all.
            var qSpider = qArms && qArms.spider && qArms.l && qArms.d ? qArms : null;
            if (!qSpider) {
                qg.append('line').attr('x1', 0).attr('y1', qcy)
                    .attr('x2', qArms ? qcx : W).attr('y2', qcy)
                    .attr('stroke', qColor).attr('stroke-width', lineWidth);
                qg.append('line').attr('x1', qcx).attr('y1', H)
                    .attr('x2', qcx).attr('y2', qArms ? qcy : 0)
                    .attr('stroke', qColor).attr('stroke-width', lineWidth);
            }
            if (qArms) {
                (qSpider ? [qArms.h, qArms.v, qSpider.l, qSpider.d] : [qArms.h, qArms.v]).forEach(function (arm) {
                    qg.append('path').attr('d', qPath(arm)).attr('fill', 'none')
                        .attr('stroke', qColor).attr('stroke-width', lineWidth);
                });
            }
            if (qSpider) {
                // The box the arms' ends span: an event outside it is in no quadrant.
                var qEnds = [qArms.h, qArms.v, qSpider.l, qSpider.d].map(function (arm) { return arm[arm.length - 1]; });
                var qBx = qEnds.map(function (e) { return xScale(e[0]); }), qBy = qEnds.map(function (e) { return yScale(e[1]); });
                qg.append('rect').attr('x', Math.min.apply(null, qBx)).attr('y', Math.min.apply(null, qBy))
                    .attr('width', Math.max.apply(null, qBx) - Math.min.apply(null, qBx))
                    .attr('height', Math.max.apply(null, qBy) - Math.min.apply(null, qBy))
                    .attr('fill', 'none').attr('stroke', qColor).attr('stroke-width', Math.max(0.5, lineWidth / 2))
                    .attr('stroke-opacity', 0.6).attr('stroke-dasharray', '4,3');
            }
            var qCounts = gate.quadrant_counts || [];
            var qPcts = gate.quadrant_pcts || [];
            var qMids = [[qcx / 2, qcy / 2], [(qcx + W) / 2, qcy / 2],
                         [(qcx + W) / 2, (qcy + H) / 2], [qcx / 2, (qcy + H) / 2]];
            // A spider quadrant's labels sit inside their sectors (quadrant_anchors, screen order).
            if (gate.quadrant_anchors && gate.quadrant_anchors.length === 4) {
                qMids = gate.quadrant_anchors.map(function (a) { return [xScale(a[0]), yScale(a[1])]; });
            }
            var qFs = parseFloat(gateFs);
            if (!isFinite(qFs) || qFs <= 0) qFs = 9;
            var qOffs = gate.quadrant_label_offsets || [];
            qMids.forEach(function (point, index) {
                var count = qCounts[index], pct = qPcts[index];
                var qFormat = (gateStyle && gateStyle.label_format) || 'name-percent';
                var qPctText = pct != null ? Number(pct).toFixed(1) : null;
                var text = qFormat === 'none' ? ''
                    : qFormat === 'number' ? (qPctText !== null ? qPctText : '')
                    : qFormat === 'percent' ? (qPctText !== null ? qPctText + '%' : '')
                    : qFormat === 'name' ? (count != null ? 'n = ' + Number(count).toLocaleString() : '')
                    : (qPctText !== null ? qPctText + '%' : '') +
                      (count != null ? ' (n = ' + Number(count).toLocaleString() + ')' : '');
                if (!text) return;
                // A label the user moved on the gating plot sits at the same offset here.
                var qOff = qOffs[index];
                if (qOff) point = [xScale(xScale.invert(point[0]) + qOff[0]), yScale(yScale.invert(point[1]) + qOff[1])];
                var label = qg.append('g').attr('class', 'quadrant-label')
                    .attr('transform', 'translate(' + point[0] + ',' + point[1] + ')');
                // The host may let the label move: report its offset from the crosshair-relative
                // resting point, in display units, with the quadrant it belongs to.
                if (gateStyle && typeof gateStyle.on_label_move === 'function' && gate.gate_id) {
                    var rest = qMids[index], qx = point[0], qy = point[1], qMoved = false;
                    label.style('cursor', 'move').style('pointer-events', 'all')
                        .call(d3.drag()
                            .on('start', function (event) { if (event.sourceEvent) event.sourceEvent.stopPropagation(); })
                            .on('drag', function (event) {
                                qx += event.dx; qy += event.dy; qMoved = true;
                                label.attr('transform', 'translate(' + qx + ',' + qy + ')');
                            })
                            .on('end', function () {
                                if (!qMoved) return;
                                gateStyle.on_label_move(gate.gate_id,
                                    [xScale.invert(qx) - xScale.invert(rest[0]), yScale.invert(qy) - yScale.invert(rest[1])], index);
                            }));
                }
                var textNode = label.append('text').attr('text-anchor', 'middle')
                    .attr('fill', qColor).style('font-size', gateFs).style('font-weight', 600)
                    .text(text);
                // The white backing: 78% ordinarily; under publication style the opacity asked
                // for (gate_style.label_background), as a gate's own label takes it, where a
                // quadrant's had none and read badly over a dark pile of points.
                var qBacking = pubStyle ? Math.max(0, Math.min(1, Number(gateStyle && gateStyle.label_background) || 0)) : 0.78;
                if (qBacking > 0) {
                    var box;
                    try { box = textNode.node().getBBox(); }
                    catch (_quadrantBoxError) {
                        box = { x: -text.length * qFs * 0.3, y: -qFs * 0.8,
                                width: text.length * qFs * 0.6, height: qFs };
                    }
                    label.insert('rect', 'text').attr('x', box.x - 3).attr('y', box.y - 1)
                        .attr('width', box.width + 6).attr('height', box.height + 2)
                        .attr('rx', 2).attr('fill', '#ffffff').attr('fill-opacity', qBacking);
                }
            });
            return;
        }

        var verts = gate.vertices;
        if (!verts || verts.length < 2) return;`;
  if (out.includes(quadrantOverlayNeedle)) {
    out = out.replace(quadrantOverlayNeedle, quadrantOverlayPatch);
  } else if (!out.includes("mini-quadrant-gate")) {
    console.warn("[GateLab] mini_plot quadrant-overlay patch did not match.");
  }
  // Both grids measure the room they have from the container's bounding box, which takes in its
  // padding and border (10 px and 1 px each side in GateLab) and the vertical scrollbar; a row
  // fitted to that width ran past the right edge by that much. The room is the content box.
  const availWidthNeedle = "var availWidth = container.getBoundingClientRect().width || (plotSize * nColumns);";
  const availWidthPatch = "var availWidth = (function () { var cs = window.getComputedStyle(container); var w = container.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0); return w > 0 ? w : 0; })() || (plotSize * nColumns);";
  if (out.includes(availWidthNeedle)) {
    out = out.split(availWidthNeedle).join(availWidthPatch);
  } else if (!out.includes("container.clientWidth - (parseFloat(cs.paddingLeft)")) {
    console.warn("[GateLab] mini_plot fit-to-columns width patch did not match — a fitted grid may run past the container's edge.");
  }
  const illustrationFitNeedle = `                // Expand to fit if possible, but never shrink below requested size.
                effectivePlotSize = Math.max(plotSize, fitSize);`;
  const illustrationFitPatch = `                // Fit is a ceiling: preserve the requested size when it fits and shrink only
                // when the chosen columns would otherwise overflow. It must never inflate a
                // 150px request into the same viewport-filling panel as a 500px request.
                effectivePlotSize = Math.max(120, Math.min(plotSize, fitSize));`;
  if (out.includes(illustrationFitNeedle)) {
    out = out.replace(illustrationFitNeedle, illustrationFitPatch);
  } else if (!out.includes("Fit is a ceiling")) {
    console.warn("[GateLab] mini_plot illustration fit-to-columns patch did not match.");
  }
  // The strategy grid had the opposite rule: with Fit to columns on it inflated every plot to
  // fill the row, so the Plot size control did nothing. The same ceiling applies: the plot is the
  // size asked for, and Fit shrinks it only when the chosen columns would not otherwise fit.
  const strategyFitNeedle = `            if (isFinite(fitSize) && fitSize > 60) {
                effectivePlotSize = Math.max(plotSize, fitSize);
            }`;
  const strategyFitPatch = `            if (isFinite(fitSize) && fitSize > 60) {
                effectivePlotSize = Math.max(120, Math.min(plotSize, fitSize));
            }`;
  if (out.includes(strategyFitNeedle)) {
    out = out.replace(strategyFitNeedle, strategyFitPatch);
  } else if (!out.includes("Math.max(120, Math.min(plotSize, fitSize))")) {
    console.warn("[GateLab] mini_plot strategy fit-to-columns patch did not match — Plot size has no effect while Fit to columns is on.");
  }
  // A gate is straight only in the space it was drawn in, so it bows once an axis is shown on a
  // different scale. The main gating plot has offered straight / straight+grey bow / bowed since
  // v0.6.0, but the Strategy and Illustration grids always drew straight chords — and those are
  // the views that become figures, so a published gate could differ from the one actually applied.
  // gate_style already reaches both grids, so the mode rides along with no other plumbing.
  const edgeNeedle =
    "        var pathStr = 'M' + points.map(function (p) {\n" +
    "            return p[0] + ',' + p[1];\n" +
    "        }).join('L') + 'Z';";
  const edgePatch =
    "        var _edgeMode = gateStyle.gate_edge_mode || 'straight-bow';\n" +
    "        function _toPath(pts) {\n" +
    "            return 'M' + pts.map(function (p) { return p[0] + ',' + p[1]; }).join('L') + 'Z';\n" +
    "        }\n" +
    "        // Same test the gating plot uses: rectangles and quadrants carry no outline and\n" +
    "        // provably never bow, so they are unaffected by the mode.\n" +
    "        var _bowPts = (gate.outline && gate.outline.length > 2)\n" +
    "            ? gate.outline.map(function (v) { return [xScale(v[0]), yScale(v[1])]; })\n" +
    "            : null;\n" +
    "        if (_edgeMode === 'straight-bow' && _bowPts) {\n" +
    "            g.append('path')\n" +
    "                .attr('d', _toPath(_bowPts))\n" +
    "                .attr('fill', 'none')\n" +
    "                .attr('stroke', '#8a8a8a')\n" +
    "                .attr('stroke-width', Math.max(0.5, lineWidth * 0.67))\n" +
    "                .attr('stroke-opacity', 0.9);\n" +
    "        }\n" +
    "        // The label stays on the straight centroid so it does not shift with the mode.\n" +
    "        var pathStr = _toPath((_edgeMode === 'bowed' && _bowPts) ? _bowPts : points);";
  if (out.includes(edgeNeedle)) {
    out = out.replace(edgeNeedle, edgePatch);
  } else if (!out.includes("var _edgeMode = gateStyle.gate_edge_mode")) {
    console.warn("[GateLab] mini_plot gate-edge-mode patch did not match.");
  }

  // The density behind a contour is estimated in the Gating plot's own pixel space (its inner
  // width at full size, 560 px, or cfg.contour_reference_size) with the Gating plot's bandwidth,
  // and the contours are scaled to the panel afterwards, so a panel of any size carries the
  // Gating tab's contours. The vendored code estimated in the panel's own pixels with a bandwidth
  // scaled from 320 px, so a small panel was smoother and its contours another shape.
  const kdeNeedle =
    "        var bw = _computeContourBandwidth(pts, cfg || {}, W, H);\n" +
    "        var kde = d3.contourDensity()\n" +
    "            .x(function (d) { return d[0]; })\n" +
    "            .y(function (d) { return d[1]; })\n" +
    "            .size([W, H])\n" +
    "            .bandwidth(bw);";
  const kdePatch =
    "        // GateLab: the density is estimated in the Gating plot's pixel space and the contours are\n" +
    "        // scaled to this panel, so every panel carries the Gating tab's contours. See loadPlots.ts.\n" +
    "        var _refSize = Number((cfg || {}).contour_reference_size);\n" +
    "        if (!isFinite(_refSize) || _refSize <= 0) _refSize = 560;\n" +
    "        var _refSx = _refSize / W, _refSy = _refSize / H;\n" +
    "        var _refPts = pts.map(function (p) { return [p[0] * _refSx, p[1] * _refSy]; });\n" +
    "        var bw = (cfg && isFinite(cfg.kde_bandwidth) && cfg.kde_bandwidth > 0)\n" +
    "            ? cfg.kde_bandwidth\n" +
    "            : Math.max(2, Math.min(10, Math.round(1200 / Math.sqrt(_refPts.length || 1))));\n" +
    "        var kde = d3.contourDensity()\n" +
    "            .x(function (d) { return d[0]; })\n" +
    "            .y(function (d) { return d[1]; })\n" +
    "            .size([_refSize, _refSize])\n" +
    "            .bandwidth(bw);";
  const coarseNeedle = "var coarseC = kde.thresholds(20)(pts);";
  const contoursNeedle = "var contours = kde.thresholds(logThresholds)(pts);";
  const contoursPatch =
    "var contours = kde.thresholds(logThresholds)(_refPts);\n" +
    "        contours.forEach(function (contour) {\n" +
    "            contour.coordinates.forEach(function (polygon) {\n" +
    "                polygon.forEach(function (ring) {\n" +
    "                    ring.forEach(function (pt) { pt[0] /= _refSx; pt[1] /= _refSy; });\n" +
    "                });\n" +
    "            });\n" +
    "        });";
  if (out.includes(kdeNeedle) && out.includes(coarseNeedle) && out.includes(contoursNeedle)) {
    out = out.replace(kdeNeedle, kdePatch).replace(coarseNeedle, "var coarseC = kde.thresholds(20)(_refPts);").replace(contoursNeedle, contoursPatch);
  } else if (!out.includes("_refPts")) {
    console.warn("[GateLab] mini_plot contour reference-space patch did not match — grid contours may differ from the Gating tab's.");
  }

  const levelNeedle = "var nLevels = 18;";
  const levelPatchedNeedle = "var nLevels = Math.max(6, Math.min(18, Math.round(18 * Math.min(W, H) / 270)));";
  const lineNeedle = "ctx.lineWidth = 1.0;";
  if (out.includes(levelNeedle)) {
    out = out.replace(levelNeedle, levelPatchedNeedle);
  } else if (!out.includes(levelPatchedNeedle) && !out.includes("var requestedLevels = Number((cfg || {}).contour_levels)")) {
    console.warn("[GateLab] mini_plot contour-levels patch did not match.");
  }
  if (out.includes(lineNeedle)) {
    out = out.replace(lineNeedle, "ctx.lineWidth = Math.max(0.5, Math.min(1.0, Math.min(W, H) / 270));");
  }

  // Compensation biplots can contain a very large exact-zero pile. Scaling the colour ramp to
  // the single densest point makes every informative off-axis population faint. When explicitly
  // requested, match SpillQC's robust hexbin convention: cap the colour ceiling at a quantile of
  // OCCUPIED density cells (not events), then apply the shared colour transfer. Compensation callers
  // provide a power-adjusted shared ceiling so clipped red plateaus contract at higher settings.
  // All events are still drawn; this changes only colour normalisation and cannot hide a zero pile.
  const pseudocolorCall = "_drawPseudocolor(ctx, x, y, xScale, yScale, M, W, H, dotR, cfgAlpha);";
  const robustPseudocolorCall = "_drawPseudocolor(ctx, x, y, xScale, yScale, M, W, H, dotR, cfgAlpha, cfg.density_clip_quantile, cfg.density_color_power, cfg.density_color_ceiling, cfg.density_smoothing);";
  const pseudocolorSignature = "function _drawPseudocolor(ctx, x, y, xScale, yScale, M, W, H, dotR, pointAlpha) {";
  const robustPseudocolorSignature = "function _drawPseudocolor(ctx, x, y, xScale, yScale, M, W, H, dotR, pointAlpha, densityClipQuantile, densityColorPower, densityColorCeiling, densitySmoothing) {";
  const densityGridSizeNeedle = "var gridN = 128, pad = 2, extSize = gridN + 2 * pad;";
  const densityGridSizePatch = `var blurRadius = Math.round(Number(densitySmoothing));
        if (!isFinite(blurRadius)) blurRadius = 3;
        blurRadius = Math.max(1, Math.min(24, blurRadius));
        // Match the gating editor: a 256 × 256 density grid padded by the blur radius.
        // GateLab scales the supplied radius to plot size before calling this renderer.
        var gridN = 256, pad = blurRadius, extSize = gridN + 2 * pad;`;
  const densityBlurNeedle = `        // Simple box blur (2 passes)
        var blurred = new Float32Array(extSize * extSize);
        for (var pass = 0; pass < 2; pass++) {
            var src = pass === 0 ? grid : blurred;
            var dst = pass === 0 ? blurred : grid;
            for (var ry = 1; ry < extSize - 1; ry++) {
                for (var rx = 1; rx < extSize - 1; rx++) {
                    var sum = 0;
                    for (var dy = -1; dy <= 1; dy++)
                        for (var dx = -1; dx <= 1; dx++)
                            sum += src[(ry + dy) * extSize + (rx + dx)];
                    dst[ry * extSize + rx] = sum / 9;
                }
            }
        }`;
  const densityBlurPatch = `        // One configurable box blur, matching the gating editor's pseudocolour kernel at
        // radius 3. A summed-area table keeps this O(grid cells), which matters when dozens of
        // cached gallery plots are rendered together. Both assay layers use the same radius.
        var blurred = new Float32Array(extSize * extSize);
        var kernelWidth = blurRadius * 2 + 1;
        var kernelArea = kernelWidth * kernelWidth;
        var integralStride = extSize + 1;
        var integralGrid = new Float64Array(integralStride * integralStride);
        for (var iy = 0; iy < extSize; iy++) {
            var rowTotal = 0;
            for (var ix = 0; ix < extSize; ix++) {
                rowTotal += grid[iy * extSize + ix];
                integralGrid[(iy + 1) * integralStride + ix + 1] =
                    integralGrid[iy * integralStride + ix + 1] + rowTotal;
            }
        }
        for (var ry = blurRadius; ry < extSize - blurRadius; ry++) {
            var y0 = ry - blurRadius, y1 = ry + blurRadius + 1;
            for (var rx = blurRadius; rx < extSize - blurRadius; rx++) {
                var x0 = rx - blurRadius, x1 = rx + blurRadius + 1;
                var sum = integralGrid[y1 * integralStride + x1]
                    - integralGrid[y0 * integralStride + x1]
                    - integralGrid[y1 * integralStride + x0]
                    + integralGrid[y0 * integralStride + x0];
                blurred[ry * extSize + rx] = sum / kernelArea;
            }
        }
        var densityGrid = blurred;

        // Compute per-point density`;
  const densityLookupNeedle = "densities[i] = grid[gy * extSize + gx];";
  const densityLookupPatch = "densities[i] = densityGrid[gy * extSize + gx];";
  const densityCeilingNeedle = `        if (!maxDens) return;

        // Sort by density`;
  const densityCeilingPatch = `        if (!maxDens) return;

        var requestedCeiling = Number(densityColorCeiling);
        var colourCeiling = isFinite(requestedCeiling) && requestedCeiling > 0
            ? requestedCeiling : maxDens;
        var clipQ = Number(densityClipQuantile);
        if (!(isFinite(requestedCeiling) && requestedCeiling > 0) && isFinite(clipQ) && clipQ > 0 && clipQ < 1) {
            var occupied = [];
            for (var qy = pad; qy < pad + gridN; qy++) {
                for (var qx = pad; qx < pad + gridN; qx++) {
                    var qd = densityGrid[qy * extSize + qx];
                    if (qd > 0) occupied.push(qd);
                }
            }
            if (occupied.length) {
                occupied.sort(function (a, b) { return a - b; });
                var qi = Math.max(0, Math.min(occupied.length - 1,
                    Math.floor(clipQ * (occupied.length - 1))));
                colourCeiling = Math.max(occupied[qi], 1e-12);
            }
        }
        var colourPower = Number(densityColorPower);
        if (!isFinite(colourPower) || colourPower <= 0) colourPower = 1;

        // Sort by density`;
  // Carry the gate's true boundary into the strategy grid.
  //
  // The grid builder rebuilds each gate as a fresh object from the step, and its field list left
  // out `outline` — the densified true edge. Everything downstream was already correct: the
  // payload computes the outline, the gate-edge mode reaches the renderer, and the draw code
  // reads gate.outline. It was simply never on the object, so _bowPts was always null and the
  // Strategy grid drew straight chords no matter which mode was selected.
  const strategyOutlineNeedle = "                    label_offset: step.label_offset";
  const strategyOutlinePatch =
    "                    label_offset: step.label_offset,\n" +
    "                    outline: step.outline";
  if (out.includes(strategyOutlineNeedle) && !out.includes("outline: step.outline")) {
    out = out.replace(strategyOutlineNeedle, strategyOutlinePatch);
  } else if (!out.includes("outline: step.outline")) {
    console.warn("[GateLab] mini_plot strategy-outline patch did not match — the grid cannot draw true gate edges.");
  }

  // Contours are drawn dark in the grids, as they are on the gating plot.
  //
  // The strategy-grid builder hardcodes pop_color '#3182ce', which is right for a histogram fill
  // and wrong for a contour: the contour path took it for both its lines and its outlier dots, so
  // every Strategy panel in contour mode came out blue while the same population on the gating
  // plot was black. Reading a dedicated contour_color instead leaves histograms their fill and
  // leaves the back-gated overlay its orange, which is doing real work distinguishing the two.
  const contourColourNeedle =
    "                    line_color: cfg.pop_color || '#111111',\n" +
    "                    outlier_color: cfg.pop_color || '#111111',";
  const contourColourPatch =
    "                    line_color: cfg.contour_color || '#111111',\n" +
    "                    outlier_color: cfg.contour_color || '#111111',";
  if (out.includes(contourColourNeedle)) {
    out = out.replace(contourColourNeedle, contourColourPatch);
  } else if (!out.includes("cfg.contour_color")) {
    console.warn("[GateLab] mini_plot contour-colour patch did not match — grid contours stay population-coloured.");
  }

  // Colour by QUANTILE RANK, the same mapping the gating plot uses, so a population does not
  // change colour when you look at it in a grid instead of on the main plot.
  //
  // The two renderers had drifted apart: cytof_plot maps by equal-probability rank (as FlowJo
  // does), while this one mapped density as a fraction of a ceiling. Rank is self-normalising,
  // which is what the ceiling was working around -- an exact-zero pile occupies the bottom of
  // the ramp by construction rather than dragging the top of it upward. Ties share a mid-rank,
  // so two events in the same density bin cannot take different colours from their sort order.
  //
  // The ceiling machinery above still runs; it now only bounds the smoothing/clip path, and an
  // explicit density_color_ceiling is still honoured by callers that set one.
  const densityRatioNeedle = "var t = densities[idx] / maxDens;";
  const densityRatioPatch =
    "var t = Math.pow(Math.min(1, _rank[idx]), colourPower);";
  // The rank array, built from the sort this renderer already performs.
  const rankSetupNeedle = "        ctx.globalAlpha = pointAlpha;";
  const rankSetupPatch = `        var _rank = new Float32Array(n);
        var _denom = n > 1 ? n - 1 : 1;
        for (var _r = 0; _r < n; ) {
            var _runStart = _r;
            while (_r + 1 < n && densities[indices[_r + 1]] === densities[indices[_runStart]]) _r++;
            var _mid = ((_runStart + _r) / 2) / _denom;
            for (var _k = _runStart; _k <= _r; _k++) _rank[indices[_k]] = _mid;
            _r++;
        }

        ctx.globalAlpha = pointAlpha;`;
  if (out.includes(pseudocolorCall)) out = out.replace(pseudocolorCall, robustPseudocolorCall);
  if (out.includes(pseudocolorSignature)) out = out.replace(pseudocolorSignature, robustPseudocolorSignature);
  if (out.includes(densityGridSizeNeedle)) out = out.replace(densityGridSizeNeedle, densityGridSizePatch);
  if (out.includes(densityBlurNeedle)) out = out.replace(densityBlurNeedle, densityBlurPatch);
  if (out.includes(densityLookupNeedle)) out = out.replace(densityLookupNeedle, densityLookupPatch);
  if (out.includes(densityCeilingNeedle)) out = out.replace(densityCeilingNeedle, densityCeilingPatch);
  if (out.includes(rankSetupNeedle)) out = out.replace(rankSetupNeedle, rankSetupPatch);
  if (out.includes(densityRatioNeedle)) out = out.replace(densityRatioNeedle, densityRatioPatch);
  if (!out.includes("var _rank = new Float32Array(n);") || !out.includes("_rank[idx]")) {
    console.warn("[GateLab] mini_plot quantile-rank pseudocolour patch did not match — grids will not match the gating plot.");
  }

  // The grid renderers unpack a top-level style payload into each mini-plot configuration. Keep
  // the shared density transfer setting intact through that boundary for Strategy/Illustration.
  const compactPointStyleNeedle = `point_alpha: pointAlpha,
                point_size: pointSize,`;
  const compactPointStylePatch = `point_alpha: pointAlpha,
                density_color_power: data.density_color_power,
                point_size: pointSize,`;
  const alignedPointStyleNeedle = "point_alpha:     pointAlpha,";
  const alignedPointStylePatch = `point_alpha:     pointAlpha,
                    density_color_power: data.density_color_power,`;
  if (out.includes(compactPointStyleNeedle)) out = out.replace(compactPointStyleNeedle, compactPointStylePatch);
  if (out.includes(alignedPointStyleNeedle)) out = out.split(alignedPointStyleNeedle).join(alignedPointStylePatch);
  out = out.replace(
    "if (!isFinite(colourPower) || colourPower <= 0) colourPower = 1;",
    "if (!isFinite(colourPower) || colourPower <= 0) colourPower = 1.6;",
  );

  // Compensation biplots use a tighter label inset than publication-oriented mini-plots.
  // Keeping this configurable avoids changing Strategy and Illustration output.
  const titleFontNeedle = "var titleFs = (fs.title || 11) + 'px';";
  const axisOffsetPatch = `${titleFontNeedle}
        var axisLabelOffset = Number(cfg.axis_label_offset);
        if (!isFinite(axisLabelOffset)) axisLabelOffset = 34;
        axisLabelOffset = Math.max(14, Math.min(100, axisLabelOffset));
        var xAxisLabelOffset = Number(cfg.x_axis_label_offset);
        if (!isFinite(xAxisLabelOffset)) xAxisLabelOffset = axisLabelOffset;
        xAxisLabelOffset = Math.max(14, Math.min(100, xAxisLabelOffset));
        var yAxisLabelOffset = Number(cfg.y_axis_label_offset);
        if (!isFinite(yAxisLabelOffset)) yAxisLabelOffset = axisLabelOffset;
        yAxisLabelOffset = Math.max(14, Math.min(100, yAxisLabelOffset));
        var axisTickSize = Number(cfg.axis_tick_size);
        if (!isFinite(axisTickSize)) axisTickSize = 6;
        axisTickSize = Math.max(2, Math.min(8, axisTickSize));
        var axisOuterTickSize = Number(cfg.axis_outer_tick_size);
        if (!isFinite(axisOuterTickSize)) axisOuterTickSize = 6;
        axisOuterTickSize = Math.max(0, Math.min(8, axisOuterTickSize));`;
  const xLabelNeedle = ".attr('x', W / 2).attr('y', H + 32)";
  const yLabelNeedle = ".attr('x', -H / 2).attr('y', -32)";
  const xTickNeedle = "xAxisSel.selectAll('text').style('font-size', tickFs);";
  // The tick size applies to the major ticks; a minor tick, which _styleLogicleAxis had already
  // drawn at half length, keeps that ratio rather than being stretched to the major length.
  const xTickPatch = `${xTickNeedle}
        xAxisSel.selectAll('.tick line').attr('y2', function () {
            var was = Math.abs(Number(d3.select(this).attr('y2'))) || 6;
            return was < 6 ? axisTickSize / 2 : axisTickSize;
        });
        xAxisSel.selectAll('.tick text').attr('y', axisTickSize + 2);
        if (axisOuterTickSize === 0) {
            xAxisSel.select('.domain').attr('d', 'M0.5,0.5H' + (W + 0.5));
        }`;
  const yTickNeedle = "yAxisSel.selectAll('text').style('font-size', tickFs);";
  const yTickPatch = `${yTickNeedle}
            yAxisSel.selectAll('.tick line').attr('x2', function () {
                var was = Math.abs(Number(d3.select(this).attr('x2'))) || 6;
                return -(was < 6 ? axisTickSize / 2 : axisTickSize);
            });
            yAxisSel.selectAll('.tick text').attr('x', -(axisTickSize + 2));
            if (axisOuterTickSize === 0) {
                yAxisSel.select('.domain').attr('d', 'M-0.5,' + (H + 0.5) + 'V0.5');
            }`;
  if (out.includes(titleFontNeedle)) out = out.replace(titleFontNeedle, axisOffsetPatch);
  if (out.includes(xLabelNeedle)) out = out.replace(xLabelNeedle, ".attr('x', W / 2).attr('y', H + xAxisLabelOffset)");
  if (out.includes(yLabelNeedle)) out = out.replace(yLabelNeedle, ".attr('x', -H / 2).attr('y', -yAxisLabelOffset)");
  // Illustration labels move: when the host passes `on_label_move`, each gate label carries a
  // d3 drag that shifts it during the drag and reports the new offset, in the axes' display
  // units, on release. The handler travels in gate_style: the label code runs in
  // _drawGateOverlay, which sees the gate style and not the panel config. The host places the
  // reported offset in the store, where it is the gate's own on every tab.
  const labelNeedle = "            var label = (labelLayer || g).append('g').attr('transform', 'translate(' + lx + ',' + ly + ')');\n";
  const labelPatch = labelNeedle +
    // Named, so the Strategy tab can draw an arrow from the gate's label to the panel it leads to.
    "            if (gate.gate_id) label.attr('data-gate-id', gate.gate_id);\n" +
    "            if (gateStyle && typeof gateStyle.on_label_move === 'function' && gate.gate_id) {\n" +
    "                var _lx = lx, _ly = ly, _moved = false;\n" +
    "                label.style('cursor', 'move').style('pointer-events', 'all')\n" +
    "                    .call(d3.drag()\n" +
    "                        .on('start', function (event) { if (event.sourceEvent) event.sourceEvent.stopPropagation(); })\n" +
    "                        .on('drag', function (event) {\n" +
    "                            _lx += event.dx; _ly += event.dy; _moved = true;\n" +
    "                            label.attr('transform', 'translate(' + _lx + ',' + _ly + ')');\n" +
    "                        })\n" +
    "                        .on('end', function () {\n" +
    "                            if (!_moved) return;\n" +
    "                            // The offset the label now has from the gate's centre, in display units.\n" +
    "                            var ox2 = xScale.invert(_lx) - xScale.invert(cx);\n" +
    "                            var oy2 = yScale.invert(_ly) - yScale.invert(cy);\n" +
    "                            gateStyle.on_label_move(gate.gate_id, [ox2, oy2]);\n" +
    "                        }));\n" +
    "            }\n";
  if (out.includes(labelNeedle)) out = out.replace(labelNeedle, labelPatch);
  else console.warn("[GateLab] mini_plot label-drag patch did not match -- figure labels will not move.");
  // Gate labels say what gate_style.label_format asks: the name and the percentage (the default,
  // as before), the percentage alone, the number alone with no sign (how a quadrant plot reads in
  // a paper figure), the name alone, or nothing. Quadrant labels, added by the overlay patch
  // above, follow the same setting; "name" gives them their count, since a quadrant has no name.
  // A share that is not the named population's (gate.percent_scope, set by the Strategy grid for
  // a population made by gates on several panels: the share is that panel's gate's alone) says
  // so after the number wherever the number is shown, and gate.percent_scope_hint becomes the
  // label's tooltip, which takes the pointer for it.
  const labelFormatNeedle = "        // Label (name on line 1, percentage on line 2 — matching gating editor)\n        if (gate.name) {\n";
  const labelFormatPatch =
    "        // Label (name on line 1, percentage on line 2 — matching gating editor)\n" +
    "        // GateLab: gate_style.label_format chooses what the label says; see loadPlots.ts.\n" +
    "        var _glFormat = (gateStyle && gateStyle.label_format) || 'name-percent';\n" +
    "        var _glPct = (gate.percent_of_parent != null) ? Number(gate.percent_of_parent).toFixed(1) : null;\n" +
    "        var _glName = String(gate.name || '');\n" +
    "        var _glScope = (_glPct !== null && gate.percent_scope) ? ' ' + gate.percent_scope : '';\n" +
    "        var _glLines = _glFormat === 'none' ? []\n" +
    "            : _glFormat === 'name' ? [_glName]\n" +
    "            : _glFormat === 'percent' ? (_glPct !== null ? [_glPct + '%' + _glScope] : [])\n" +
    "            : _glFormat === 'number' ? (_glPct !== null ? [_glPct + _glScope] : [])\n" +
    "            : (_glPct !== null ? [_glName, _glPct + '%' + _glScope] : [_glName]);\n" +
    "        var _glScoped = !!_glScope && _glFormat !== 'name' && _glFormat !== 'none';\n" +
    "        if (gate.name && _glLines.length) {\n";
  const labelLinesNeedle =
    "            text.append('tspan')\n" +
    "                .attr('x', 0)\n" +
    "                .attr('dy', pctLine ? '-0.55em' : '0.35em')\n" +
    "                .text(gate.name);\n" +
    "            if (pctLine) {\n" +
    "                text.append('tspan')\n" +
    "                    .attr('x', 0).attr('dy', '1.3em')\n" +
    "                    .style('font-size', (fsNum - 1) + 'px')\n" +
    "                    .text(pctLine);\n" +
    "            }\n";
  const labelLinesPatch =
    "            if (_glScoped && gate.percent_scope_hint) {\n" +
    "                label.insert('title', ':first-child').text(gate.percent_scope_hint);\n" +
    "                label.style('pointer-events', 'all');\n" +
    "            }\n" +
    "            _glLines.forEach(function (line, index) {\n" +
    "                var span = text.append('tspan').attr('x', 0)\n" +
    "                    .attr('dy', index === 0 ? (_glLines.length > 1 ? '-0.55em' : '0.35em') : '1.3em')\n" +
    "                    .text(line);\n" +
    "                if (index > 0) span.style('font-size', (fsNum - 1) + 'px');\n" +
    "            });\n";
  const labelWidthNeedle = "            var longerTxt = nameTxt.length > pctTxt.length ? nameTxt : pctTxt;\n";
  const labelWidthPatch = "            var longerTxt = _glLines.reduce(function (a, b) { return b.length > a.length ? b : a; }, '');\n";
  const labelHeightNeedle = "                    var estH = pctLine ? fsNum * 2.2 : fsNum * 1.1;\n";
  const labelHeightPatch = "                    var estH = _glLines.length > 1 ? fsNum * 2.2 : fsNum * 1.1;\n";
  if (out.includes(labelFormatNeedle) && out.includes(labelLinesNeedle) && out.includes(labelWidthNeedle) && out.includes(labelHeightNeedle)) {
    out = out.replace(labelFormatNeedle, labelFormatPatch).replace(labelLinesNeedle, labelLinesPatch)
      .replace(labelWidthNeedle, labelWidthPatch).replace(labelHeightNeedle, labelHeightPatch);
  } else if (!out.includes("_glFormat")) {
    console.warn("[GateLab] mini_plot label-format patch did not match -- labels keep the name and percentage.");
  }
  if (out.includes(xTickNeedle)) out = out.replace(xTickNeedle, xTickPatch);
  if (out.includes(yTickNeedle)) out = out.replace(yTickNeedle, yTickPatch);
  if (
    !out.includes(robustPseudocolorCall) ||
    !out.includes(robustPseudocolorSignature) ||
    !out.includes("var requestedMargins = cfg.plot_margins || {};") ||
    !out.includes("var gridN = 256, pad = blurRadius, extSize = gridN + 2 * pad;") ||
    !out.includes("var integralGrid = new Float64Array(integralStride * integralStride);") ||
    !out.includes(densityLookupPatch) ||
    !out.includes("var requestedCeiling = Number(densityColorCeiling);") ||
    !out.includes(densityRatioPatch) ||
    !out.includes("density_color_power: data.density_color_power") ||
    !out.includes("H + xAxisLabelOffset") ||
    !out.includes("-yAxisLabelOffset") ||
    !out.includes("axisTickSize + 2") ||
    !out.includes("axisOuterTickSize === 0")
  ) {
    console.warn("[GateLab] mini_plot robust-density patch did not match.");
  }
  if (gridDprSites > 0 && !out.includes("GateLab: match the display, capped like the gating plot")) {
    const before = out;
    out = out.split(gridDprNeedle).join(gridDprPatch);
    if (out === before) {
      console.warn("[GateLab] mini_plot canvas-resolution patch did not match — grids stay at a fixed 2x.");
    }
  }

  // A Layout plot's title is what the user asked for (a file name, a condition), which is
  // often longer than the plot is wide; the vendored title just ran off the edge. The font size
  // stays as set (shrinking it to fit made the Title font control look broken).
  const titleFitNeedle = "        if (cfg.title) {\n            svg.append('text')\n                .attr('x', size / 2).attr('y', 14)\n                .attr('text-anchor', 'middle')\n                .style('font-size', titleFs)\n                .style('font-weight', '600')\n                .text(cfg.title);";
  const titleFitPatch = "        if (cfg.title) {\n            svg.append('text')\n                .attr('x', size / 2).attr('y', 14)\n                .attr('text-anchor', 'middle')\n                .style('font-size', titleFs)\n                .style('font-weight', '600')\n                .text(cfg.title)\n                .each(function () {\n                    // GateLab: a title longer than the plot is wide loses its end at the font\n                    // size asked for, the whole title as its tooltip; the size is the user's.\n                    if (typeof this.getComputedTextLength !== 'function') return;\n                    var el = d3.select(this), full = String(cfg.title), room = Math.max(20, size - 8);\n                    var shown = full;\n                    while (shown.length > 1 && this.getComputedTextLength() > room) { shown = shown.slice(0, -1); el.text(shown + '\\u2026'); }\n                    if (shown !== full) el.append('title').text(full);\n                });";
  if (out.includes(titleFitNeedle)) out = out.replace(titleFitNeedle, titleFitPatch);
  else console.warn("[GateLab] mini_plot title-fit patch did not match -- long plot titles will overflow.");
  // Gates drawn past a panel's axes (a file's tailored gate, or one extended to a wider range
  // than the panel shows) ran over the margins and into the neighbouring panel.
  const gateClipNeedle = "        if (cfg.gates && cfg.gates.length > 0) {\n            var gateStyle = cfg.gate_style || {};\n            cfg.gates.forEach(function (gate) {\n                _drawGateOverlay(g, gate, xScale, yScale, W, H, gateFs, gateStyle);\n            });\n        }";
  const gateClipPatch = "        if (cfg.gates && cfg.gates.length > 0) {\n            var gateStyle = cfg.gate_style || {};\n            // GateLab: a panel's gates stay inside its axes. A gate tailored or extended beyond\n            // the range drawn here is cut at the frame instead of running over the margins.\n            // The labels sit in a layer of their own above, unclipped, so a label can be put\n            // past the axes, over the margins, where the data leave no room for it.\n            var gateClipId = 'gl-gate-clip-' + Math.random().toString(36).slice(2);\n            svg.append('defs').append('clipPath').attr('id', gateClipId)\n                .append('rect').attr('width', W).attr('height', H);\n            var gateLayer = g.append('g').attr('class', 'gate-overlays').attr('clip-path', 'url(#' + gateClipId + ')');\n            var gateLabelLayer = g.append('g').attr('class', 'gate-overlay-labels');\n            cfg.gates.forEach(function (gate) {\n                _drawGateOverlay(gateLayer, gate, xScale, yScale, W, H, gateFs, gateStyle, gateLabelLayer, M);\n            });\n        }";
  if (out.includes(gateClipNeedle)) out = out.replace(gateClipNeedle, gateClipPatch);
  else console.warn("[GateLab] mini_plot gate-clip patch did not match -- gates may draw outside a panel's axes.");
  return out;
}

/**
 * division_plot.js: the per-division labels sit at their band's centre on one row, so the labels
 * of narrow bands overlapped. Each label now takes the highest of four rows where it clears the
 * labels already placed, reads on a white halo over the bars, and carries its name as a tooltip.
 */
export function patchDivisionPlot(src: string): string {
  let out = src;
  const refreshNeedle = '              return (S.binLabels[lv] || ("Div" + lv));\n            });\n';
  const refreshPatch = refreshNeedle +
    '    // GateLab: stagger the labels of narrow bands rather than draw them over each other.\n' +
    '    var placed = [];\n' +
    '    S.labels.each(function () {\n' +
    '      var el = d3.select(this), text = String(el.text()), x = +el.attr("x");\n' +
    '      var w = (typeof this.getComputedTextLength === "function" && this.getComputedTextLength()) || text.length * 7;\n' +
    '      var lo = x - w / 2 - 3, hi = x + w / 2 + 3, row = 0;\n' +
    '      while (row < 3 && placed.some(function (p) { return p.row === row && lo < p.hi && hi > p.lo; })) row++;\n' +
    '      placed.push({ row: row, lo: lo, hi: hi });\n' +
    '      el.attr("y", 12 + row * 14);\n' +
    '      el.append("title").text(text);\n' +
    '    });\n';
  if (out.includes(refreshNeedle)) out = out.replace(refreshNeedle, refreshPatch);
  else console.warn("[GateLab] division label-stagger patch did not match -- narrow divisions' labels may overlap.");
  const haloNeedle = '.attr("font-weight", "600").attr("fill", "#333");';
  if (out.includes(haloNeedle)) {
    out = out.replace(haloNeedle, '.attr("font-weight", "600").attr("fill", "#333")\n      .attr("stroke", "#fff").attr("stroke-width", 3).attr("paint-order", "stroke");');
  }
  return out;
}

export function loadPlots(): { CytofD3: CytofD3Api; bus: PlotBus } {
  if (cached) return cached;
  const bus = installShim();
  if (!loaded) {
    // Indirect eval → runs in global scope so UMD/IIFE assignments land on window.
    const globalEval = eval;
    globalEval(d3Src); // → window.d3
    globalEval(patchGateInk(patchGateLineWidth(patchCytofForGateLab(cytofSrc)))); // → window.CytofD3 (+ registers updatePlot/setMode/... on window.Shiny)
    globalEval(patchMiniPlot(miniSrc)); // → window.CytofMiniPlot (Strategy / Illustration grids)
    globalEval(patchDivisionPlot(divisionSrc)); // → window.DivisionD3 (Division profiler)
    loaded = true;
  }
  const CytofD3 = (window as unknown as { CytofD3?: CytofD3Api }).CytofD3;
  if (!CytofD3 || typeof CytofD3.render !== "function") {
    throw new Error("[GateLab] CytofD3 failed to load from the GateLabR D3 bundle.");
  }
  cached = { CytofD3, bus };
  return cached;
}

/** The id of the element the gating plot of this instance draws into; instance 0 is the page's first plot. */
export function plotContainerId(instance: number): string {
  return instance === 0 ? "cytof-plot-container" : `cytof-plot-container-${instance + 1}`;
}

/**
 * The patched gating-plot script as one more instance of it reads it: its own container, its own
 * clip paths (an id is the page's, and a second plot's `url(#cytof-clip)` would resolve to the
 * first plot's rectangle), and its api on the object it is handed. Exported for its test.
 */
export function gatingPlotInstanceSource(patched: string, instance: number): string {
  const expect = (needle: string) => {
    if (!patched.includes(needle)) throw new Error(`[GateLab] the gating plot script no longer contains ${needle}; a second plot cannot be made from it.`);
  };
  expect("'cytof-plot-container'");
  expect("window.CytofD3");
  expect("cytof-clip");
  return patched
    .split("'cytof-plot-container'").join(JSON.stringify(plotContainerId(instance)))
    .split("window.CytofD3").join("__gatelabPlot.CytofD3")
    .split("cytof-clip").join(`cytof-clip-i${instance + 1}`);
}

const plotInstances = new Map<number, { CytofD3: CytofD3Api; bus: PlotBus }>();

/**
 * The gating plot's engine for one plot of several. Instance 0 is loadPlots(): the script as it
 * has always been evaluated. Each further instance is the same patched script evaluated again as
 * a function, so its state (canvas, zoom, gate drafts, pending edits) is its own, drawing into
 * plotContainerId(instance) and reporting to a bus of its own.
 */
export function loadPlotInstance(instance: number): { CytofD3: CytofD3Api; bus: PlotBus } {
  if (instance === 0) return loadPlots();
  const existing = plotInstances.get(instance);
  if (existing) return existing;
  loadPlots(); // d3, and the page's shim for the script's `window.Shiny` checks
  const { shim, bus } = createPlotBus();
  const holder: { CytofD3?: CytofD3Api } = {};
  const source = gatingPlotInstanceSource(patchGateInk(patchGateLineWidth(patchCytofForGateLab(cytofSrc))), instance);
  // `Shiny` is a parameter here, so the script's bare references reach this instance's bus.
  new Function("Shiny", "__gatelabPlot", source)(shim, holder);
  if (!holder.CytofD3 || typeof holder.CytofD3.render !== "function") {
    throw new Error("[GateLab] a further gating plot failed to load from the GateLabR D3 bundle.");
  }
  const made = { CytofD3: holder.CytofD3, bus };
  plotInstances.set(instance, made);
  return made;
}

/** Access the mini-plot grid renderer (loads the bundle if needed). */
export function loadMiniPlots(): MiniPlotApi {
  loadPlots(); // ensures d3 + shim + mini_plot are eval'd
  const api = (window as unknown as { CytofMiniPlot?: MiniPlotApi }).CytofMiniPlot;
  if (!api || typeof api.renderStrategyGrid !== "function") {
    throw new Error("[GateLab] CytofMiniPlot failed to load from the GateLabR D3 bundle.");
  }
  return api;
}

/** Access the Division profiler (loads the bundle if needed). Returns the api + the event bus. */
export function loadDivisionPlots(): { api: DivisionApi; bus: PlotBus } {
  const { bus } = loadPlots(); // ensures d3 + shim + division_plot are eval'd
  const api = (window as unknown as { DivisionD3?: DivisionApi }).DivisionD3;
  if (!api || typeof api.render !== "function") {
    throw new Error("[GateLab] DivisionD3 failed to load from the GateLabR D3 bundle.");
  }
  return { api, bus };
}
