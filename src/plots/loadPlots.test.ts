import { describe, expect, it, vi } from "vitest";
import cytofSrc from "../../vendor/GateLabR/inst/app/www/cytof_plot.js?raw";
import miniSrc from "../../vendor/GateLabR/inst/app/www/mini_plot.js?raw";
import { AVAILABLE_WIDTH_SRC, ELLIPSE_PIXEL_GEOMETRY_SRC, patchAvailableWidth, patchControlUnderlay, patchCytofForGateLab, patchMiniPlot, patchExactPlotSize, patchNoOuterTicks, patchPlotSide, patchOverlayDrawOrder, patchPlotWidthFloor, patchPointSizes, patchPolygonDraftKeys, patchStaleDeferredAfterEdit, patchTailoredGates } from "./loadPlots";

describe("GateLab cytof plot width", () => {
  it("lets the plot shrink to 300 px so it fits a phone's width", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched = patchPlotWidthFloor(cytofSrc);
    expect(warn).not.toHaveBeenCalled();
    expect(patched).toContain("PLOT_W = Math.min(Math.max(300, _availW - 32), 630);");
    expect(patched).not.toContain("Math.max(380, _availW - 32)");
    // Idempotent, and part of the full patch set.
    expect(patchPlotWidthFloor(patched)).toBe(patched);
    expect(patchCytofForGateLab(cytofSrc)).toContain("Math.max(300, _availW - 32)");
    warn.mockRestore();
  });
});

describe("GateLab cytof available width", () => {
  it("measures the area through _glAvailW in both places the plot reads its width", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched = patchAvailableWidth(cytofSrc);
    expect(warn).not.toHaveBeenCalled();
    expect(patched).toContain(`${AVAILABLE_WIDTH_SRC}    function _init() {`);
    expect(patched).toContain("_availW = _glAvailW(_el);");
    expect(patched).toContain("_chkW = _glAvailW(_chkEl);");
    expect(patchAvailableWidth(patched)).toBe(patched);
    expect(patchCytofForGateLab(cytofSrc)).toContain("_glAvailW(_chkEl)");
    warn.mockRestore();
  });

  const availW = (width: number, padding: number) => {
    const glAvailW = new Function("window", `${AVAILABLE_WIDTH_SRC}return _glAvailW;`)({
      getComputedStyle: () => ({ paddingLeft: `${padding}px`, paddingRight: `${padding}px`, borderLeftWidth: "0px", borderRightWidth: "0px" }),
    }) as (el: unknown) => number;
    return glAvailW({ getBoundingClientRect: () => ({ width }), clientWidth: width });
  };

  it("keeps an unpadded area's and a 7 px padded grid cell's width", () => {
    expect(availW(500, 0)).toBe(500);
    expect(availW(484, 7)).toBe(484);
  });

  it("fits the plot card inside a 28 px padded area", () => {
    // The card is the side (width - 32) plus its 18 px gutter: 534 px inside a 590 px area padded 28 px a side.
    expect(availW(590, 28) - 32 + 18).toBe(590 - 56);
  });
});

describe("GateLab cytof exact plot size", () => {
  it("lays a plot marked data-exact-size out again at any change of width, measured against the 300 px floor", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched = patchExactPlotSize(cytofSrc);
    expect(warn).not.toHaveBeenCalled();
    expect(patched).toContain("Math.abs(_targetW - PLOT_W) > (ctnr.hasAttribute('data-exact-size') ? 0 : 30)) _init();");
    expect(patched).toContain("var _targetW = Math.min(Math.max(300, _chkW - 32), 630);");
    expect(patchExactPlotSize(patched)).toBe(patched);
    expect(patchCytofForGateLab(cytofSrc)).toContain("data-exact-size");
    warn.mockRestore();
  });
});

describe("GateLab cytof axis ends", () => {
  it("draws no outer tick at the ends of the evenly spaced and scatter-log axes", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched = patchNoOuterTicks(cytofSrc);
    expect(warn).not.toHaveBeenCalled();
    expect(patched).toContain("d3.axisBottom(zx).ticks(6).tickSizeOuter(0))");
    expect(patched).toContain("d3.axisLeft(zy).ticks(6).tickSizeOuter(0))");
    expect(patched.match(/_scatterTickFormat\([xy]ScCf\)\)\.tickSizeOuter\(0\)/g)).toHaveLength(2);
    expect(patchNoOuterTicks(patched)).toBe(patched);
    expect(patchCytofForGateLab(cytofSrc)).toContain("d3.axisLeft(zy).ticks(6).tickSizeOuter(0))");
    warn.mockRestore();
  });
});

describe("GateLab cytof plot side", () => {
  it("draws a container carrying data-plot-side at that side, laid out again when it changes", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const full = patchCytofForGateLab(cytofSrc);
    expect(warn).not.toHaveBeenCalled();
    expect(full).toContain("PLOT_W = (ctnr.hasAttribute('data-plot-side') ? Math.max(300, Math.min(1200, Number(ctnr.getAttribute('data-plot-side')) || PLOT_W)) : PLOT_W);");
    expect(full).toContain("_targetW = (ctnr.hasAttribute('data-plot-side')");
    expect(full).toContain("ctnr.hasAttribute('data-exact-size') || ctnr.hasAttribute('data-plot-side') ? 0 : 30");
    expect(patchPlotSide(full)).toBe(full);
    warn.mockRestore();
  });
});

describe("GateLab cytof point sizes", () => {
  it("decodes per-point radii from the payload and draws dots and overlay points at their own size", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched = patchPointSizes(cytofSrc);
    expect(warn).not.toHaveBeenCalled();
    expect(patched).toContain("decoded.size_indices = si;");
    expect(patched).toContain("function _pointRadiusAt(i)");
    expect(patched).toContain("_ctx.arc(px, py, _pointRadiusAt(i), 0, 6.2832);");
    expect(patched).toContain("_ctx.arc(px, py, _pointRadiusAt(idx), 0, 6.2832);");
    // Idempotent, and part of the full patch set.
    expect(patchPointSizes(patched)).toBe(patched);
    expect(patchCytofForGateLab(cytofSrc)).toContain("function _pointRadiusAt(i)");
    warn.mockRestore();
  });
});

describe("GateLab cytof control underlay", () => {
  it("decodes a control file's events and draws them first on the canvas, before the plot's own", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched = patchControlUnderlay(cytofSrc);
    expect(warn).not.toHaveBeenCalled();
    expect(patched).toContain("decoded.underlay_x = _decodeFloats(plotData.underlay_x_b64);");
    expect(patched).toContain("function _glDrawUnderlay(zx, zy)");
    // Drawn straight after the canvas is cleared, before the plot returns early for no events
    // and before any of its own layers.
    const draw = patched.indexOf("function _drawCanvas(zx, zy) {");
    const call = patched.indexOf("if (_plotData) _glDrawUnderlay(zx, zy);", draw);
    expect(call).toBeGreaterThan(draw);
    expect(call).toBeLessThan(patched.indexOf("if (!_plotData || !_plotData.x || !_plotData.x.length) return;", draw));
    // Opacity from the payload, 0.3 when absent or out of range; contours at 8/3 of it.
    expect(patched).toContain("var ua = Number(_plotData.underlay_alpha);");
    expect(patched).toContain("if (!(ua >= 0 && ua <= 1)) ua = 0.3;");
    expect(patched).toContain("_ctx.globalAlpha = Math.min(1, ua * 8 / 3);");
    // Idempotent, and part of the full patch set.
    expect(patchControlUnderlay(patched)).toBe(patched);
    expect(patchCytofForGateLab(cytofSrc)).toContain("function _glDrawUnderlay(zx, zy)");
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("GateLab cytof draw order", () => {
  it("draws a coloured plot in one fixed pseudo-random order instead of colour by colour", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const sized = patchPointSizes(cytofSrc);
    const patched = patchOverlayDrawOrder(sized);
    expect(warn).not.toHaveBeenCalled();
    expect(patched).toContain("function _glDrawOrder(n)");
    expect(patched).toContain("var order = _glDrawOrder(n);");
    expect(patched).not.toContain("// Batch by color for fewer fillStyle switches");
    expect(patched).toContain("_ctx.arc(px, py, _pointRadiusAt(idx), 0, 6.2832);");
    // Idempotent, applies to the unsized source too, and is part of the full patch set.
    expect(patchOverlayDrawOrder(patched)).toBe(patched);
    expect(patchOverlayDrawOrder(cytofSrc)).toContain("_ctx.arc(px, py, _pointRadius(), 0, 6.2832);\n            _ctx.fill();\n        }");
    expect(patchCytofForGateLab(cytofSrc)).toContain("var order = _glDrawOrder(n);");
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("GateLab cytof interaction patches", () => {
  it("asks the host for a menu on a right-click on a polygon's vertex handle or edge, or on any gate's body", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched = patchCytofForGateLab(cytofSrc);
    expect(warn).not.toHaveBeenCalled();
    // One report from a handle (the vertex's index), one from an edge (its index and the point on
    // it), one from the body of a gate of any kind but a quadrant (body: true).
    expect(patched.match(/_shinyInput\('gate_vertex_menu'/g) ?? []).toHaveLength(3);
    expect(patched).toContain("vertex: i, client: [event.clientX, event.clientY]");
    expect(patched).toContain("edge: best.edge, point: isFlipped ? [dy, dx] : [dx, dy]");
    expect(patched).toContain("body: true, box: [box.left, box.top, box.right, box.bottom], client: [event.clientX, event.clientY]");
    // Every gate's fill and hit stroke take the right-click; only a polygon looks for an edge.
    expect(patched).toContain("fillEl.on('contextmenu', _edgeMenu).call(function () { hitEl.on('contextmenu', _edgeMenu); });");
    expect(patched).not.toContain("if (gate.gate_type === 'polygon') fillEl.on('contextmenu'");
    expect(patched).toContain("if (gate.gate_type === 'polygon') for (var vi = 0;");
    expect(() => new Function(patched)).not.toThrow();
    // Applied once: a second pass leaves the patched source alone.
    expect(patchCytofForGateLab(patched)).toBe(patched);
    warn.mockRestore();
  });

  it("holds a dragged vertex's edge to the previous vertex at a multiple of 45 degrees while Shift is down", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched = patchCytofForGateLab(cytofSrc);
    expect(warn).not.toHaveBeenCalled();
    expect(patched.match(/var hAng = Math\.round\(Math\.atan2\(py - hy, px - hx\) \/ \(Math\.PI \/ 4\)\) \* \(Math\.PI \/ 4\);/g) ?? []).toHaveLength(1);
    expect(patched).toContain("event.sourceEvent.shiftKey && gate.vertices.length > 1");
    expect(() => new Function(patched)).not.toThrow();
    expect(patchCytofForGateLab(patched)).toBe(patched);
    warn.mockRestore();
  });

  it("clips a rectangle with an open side to the plot, and leaves closed gates unclipped", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched = patchCytofForGateLab(cytofSrc);
    expect(warn).not.toHaveBeenCalled();
    expect(patched.match(/if \(gate\.unbounded\) gg\.attr\('clip-path', 'url\(#cytof-clip\)'\);/g) ?? []).toHaveLength(1);
    expect(() => new Function(patched)).not.toThrow();
    expect(patchCytofForGateLab(patched)).toBe(patched);
    warn.mockRestore();
  });

  it("removes the delayed Shiny boot that clears GateLab's first painted FCS canvas", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(cytofSrc).toContain("setTimeout(_init, 100)");
    expect(patched).not.toContain("setTimeout(_init, 100)");
    expect(patched).toContain("React owns initialisation");

    warning.mockRestore();
  });

  it("carries the gate's true boundary into the strategy grid", () => {
    // The grid builder rebuilt each gate from the step and left `outline` off the field list, so
    // _bowPts was always null and the Strategy tab drew straight chords whatever edge mode was
    // chosen. Everything either side of it was already right.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchMiniPlot(miniSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(miniSrc).not.toContain("outline: step.outline");
    expect(patched).toContain("outline: step.outline");
    // The draw code that consumes it must still be present.
    expect(patched).toContain("gate.outline && gate.outline.length > 2");
  });

  it("lets a figure's gate labels be dragged when the host listens, reporting display-unit offsets", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched = patchMiniPlot(miniSrc);
    warning.mockRestore();
    expect(miniSrc).not.toContain("on_label_move");
    expect(patched).toContain("typeof gateStyle.on_label_move === 'function'");
    expect(patched).toContain("gateStyle.on_label_move(gate.gate_id, [ox2, oy2])");

    warning.mockRestore();
  });

  it("lets gate_style.label_format choose what a gate label and a quadrant label say", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchMiniPlot(miniSrc);
    expect(warning).not.toHaveBeenCalled();
    expect(miniSrc).not.toContain("label_format");
    // The polygon and rectangle label: lines chosen by the format, drawn as before by default.
    expect(patched).toContain("var _glFormat = (gateStyle && gateStyle.label_format) || 'name-percent';");
    expect(patched).toContain("_glFormat === 'number' ? (_glPct !== null ? [_glPct + _glScope] : [])");
    // A share given in a scope (STRAT-5: one panel's gate's) says so after the number.
    expect(miniSrc).not.toContain("percent_scope");
    expect(patched).toContain("var _glScope = (_glPct !== null && gate.percent_scope) ? ' ' + gate.percent_scope : '';");
    expect(patched).not.toContain(".text(gate.name);");
    // The quadrant label, added by GateLab's own overlay patch, follows the same setting.
    expect(patched).toContain("var qFormat = (gateStyle && gateStyle.label_format) || 'name-percent';");
    expect(patched).toContain("if (!text) return;");
    warning.mockRestore();
  });

  it("applies the edge mode under publication style too", () => {
    // Publication style only swaps colours (black stroke, black label fill). It must keep using
    // the same path the edge-mode patch produces, or figures would silently revert to straight
    // chords exactly where it matters most.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchMiniPlot(miniSrc);

    expect(warning).not.toHaveBeenCalled();
    const pathAssign = patched.indexOf("var pathStr = _toPath(");
    const pubStroke = patched.indexOf("pubStyle ? '#000000' : gate.color");
    expect(pathAssign).toBeGreaterThan(-1);
    expect(pubStroke).toBeGreaterThan(pathAssign);   // the stroke uses the patched path
    expect(patched).not.toContain("var pathStr = 'M' + points.map(");

    warning.mockRestore();
  });

  it("estimates a grid contour's density in the Gating plot's pixel space, then scales it to the panel", () => {
    // The vendored renderer estimated in the panel's own pixels with a bandwidth scaled from
    // 320 px, so a small panel was smoother and its contours another shape from the Gating tab's.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchMiniPlot(miniSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(miniSrc).toContain("var bw = _computeContourBandwidth(pts, cfg || {}, W, H);");
    expect(patched).not.toContain("var bw = _computeContourBandwidth(pts, cfg || {}, W, H);");
    expect(patched).toContain(".size([_refSize, _refSize])");
    expect(patched).toContain("if (!isFinite(_refSize) || _refSize <= 0) _refSize = 560;");
    // The Gating plot's bandwidth: from the point count alone, or the smoothing setting.
    expect(patched).toContain("Math.max(2, Math.min(10, Math.round(1200 / Math.sqrt(_refPts.length || 1))))");
    expect(patched).toContain("kde.thresholds(20)(_refPts)");
    expect(patched).toContain("kde.thresholds(logThresholds)(_refPts)");
    expect(patched).toContain("pt[0] /= _refSx; pt[1] /= _refSy;");
    // Applied again, the patch finds its own work and leaves it.
    expect(patchMiniPlot(patched)).toContain("var coarseC = kde.thresholds(20)(_refPts);");
    expect(patchMiniPlot(patched).match(/_refPts = pts\.map/g) ?? []).toHaveLength(1);
    expect(() => new Function(patched)).not.toThrow();

    warning.mockRestore();
  });

  it("draws grid contours dark rather than in the population colour", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchMiniPlot(miniSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(miniSrc).toContain("line_color: cfg.pop_color || '#111111'");
    expect(patched).not.toContain("line_color: cfg.pop_color || '#111111'");
    expect(patched).toContain("line_color: cfg.contour_color || '#111111'");
    // Histograms keep the population colour, and back-gating keeps its orange.
    expect(patched).toContain("cfg.pop_color || '#444444'");
    expect(patched).toContain("back_color");

    warning.mockRestore();
  });

  it("defaults the grid canvases to the display too, without overriding explicit callers", () => {
    // mini_plot supersampled at a hardcoded 2x. Right on a 2x screen, wrong on a 3x one (the
    // grids become the soft ones) and wasteful on a 1x one, where every cell carries four times
    // the pixels for nothing.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchMiniPlot(miniSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(miniSrc).toContain("CANVAS_SCALE = 2;");
    expect(patched).not.toContain("CANVAS_SCALE = 2;");
    expect(patched).toContain("window.devicePixelRatio");
    expect(patched).toContain("Math.min(3, Math.max(1,");

    // Both render paths in mini_plot, not just the first.
    const sites = patched.split("GateLab: match the display").length - 1;
    expect(sites).toBe(miniSrc.split("CANVAS_SCALE = 2;").length - 1);

    // An explicit canvas_scale must still win — the compensation inspector passes 3 and every
    // export passes dpi/96, and neither may be silently reduced to the screen's ratio.
    expect(patched).toContain("var CANVAS_SCALE = Number(cfg.canvas_scale);");
    const guard = patched.indexOf("var CANVAS_SCALE = Number(cfg.canvas_scale);");
    const fallback = patched.indexOf("window.devicePixelRatio", guard);
    expect(fallback).toBeGreaterThan(guard);

    warning.mockRestore();
  });

  it("sizes the plot canvas to the display, not to CSS pixels", () => {
    // The backing store was PLOT_W x PLOT_H CSS pixels, so on a 2x screen every event was drawn
    // at half the resolution the display can show. mini_plot already renders at 2x.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(cytofSrc).toContain("_canvas.width  = PLOT_W;");
    expect(patched).not.toContain("_canvas.width  = PLOT_W;");
    expect(patched).toContain("Math.round(PLOT_W * _dpr)");
    expect(patched).toContain("window.devicePixelRatio");
    expect(patched).toContain("_ctx.scale(_dpr, _dpr);");
    // The element must stay its original size on screen; only the buffer grows.
    expect(patched).toContain("'width:' + PLOT_W + 'px;height:' + PLOT_H + 'px;'");
    // The scale must be applied AFTER the context exists, or it is a no-op on undefined.
    expect(patched.indexOf("_ctx.scale(_dpr, _dpr);"))
      .toBeGreaterThan(patched.indexOf("_ctx = _canvas.getContext('2d');"));
    // clear() must not wipe in backing-store units once the context is pre-scaled.
    expect(patched).not.toContain("_ctx.clearRect(0, 0, _canvas.width, _canvas.height);");

    warning.mockRestore();
  });

  it("ellipsises a long mini-plot title at the font size asked for, keeping the whole as a tooltip", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchMiniPlot(miniSrc);
    expect(warning).not.toHaveBeenCalled();
    expect(miniSrc).not.toContain("getComputedTextLength");
    expect(patched.split("el.append('title').text(full)").length - 1).toBe(1);
    expect(patched).toContain("shown = shown.slice(0, -1); el.text(shown + '\\u2026');");
    // The size the user set is never shrunk to fit.
    expect(patched).not.toContain("fs -= 0.5");
    warning.mockRestore();
  });

  it("clips a mini plot's gate overlays to its axes", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchMiniPlot(miniSrc);
    expect(warning).not.toHaveBeenCalled();
    expect(miniSrc).not.toContain("gl-gate-clip-");
    expect(patched.split("attr('class', 'gate-overlays')").length - 1).toBe(1);
    expect(patched).toContain("_drawGateOverlay(gateLayer, gate, xScale, yScale, W, H, gateFs, gateStyle, gateLabelLayer, M);");
    // A gate's shape is named by its gate, for the Strategy tab's arrows.
    expect(patched).toContain(".attr('data-gate-shape', gate.gate_id || null)");
    // A quadrant step on the strategy strip hands its crosshair and labels to the cell's gate.
    expect(patched).toContain("center: step.center, arms: step.arms,");
    expect(patched).toContain("quadrant_pcts: step.quadrant_pcts, quadrant_label_offsets: step.quadrant_label_offsets");
    // The multi-population grid's rows may sit closer than its columns.
    expect(patched.split("if (Number(data.grid_row_gap) > 0) gridDiv.style.rowGap = Number(data.grid_row_gap) + 'px';").length - 1).toBe(1);
    // The labels are drawn above the clipped shapes, unclipped, bounded by the panel's margins.
    expect(patched).toContain("var gateLabelLayer = g.append('g').attr('class', 'gate-overlay-labels');");
    expect(patched).toContain("var lx = Math.max(estHalfW - _mL, Math.min(W + _mR - estHalfW, cx + ox));");
    // Only a label the user placed is let past the axes; an automatic one has no margin to use.
    expect(patched).toContain("var _placed = !!gate.label_placed;");
    expect(patched).toContain("var _mT = _placed && margins ? Number(margins.top) || 0 : 0, _mB = _placed && margins ? Number(margins.bottom) || 0 : 0;");
    expect(patched).toContain("label_placed: step.label_placed");
    expect(patched).toContain(".attr('fill', pubStyle ? '#ffffff' : gate.color).attr('fill-opacity', pubStyle ? _backing : 0.85);");
    warning.mockRestore();
  });

  it("leaves exactly one pan implementation bound to the plot", () => {
    // Two pans ran on the same background drag -- the renderer's and App's -- writing to
    // different places from different bases. Whichever painted last in a frame won, so Shift
    // sometimes appeared not to switch to stretch at all.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(cytofSrc).toContain("_svg.on('pointerdown.navigate', _onNavigatePointerDown)");
    expect(patched).not.toContain("_svg.on('pointerdown.navigate', _onNavigatePointerDown)");
    // Must be LIVE code, not a line the inserted comment swallowed: the whole d3 chain hangs off
    // it, so a comment marker anywhere before it on the same line would silently unbind every
    // gate gesture as well. Assert the statement starts its own line.
    const navLine = patched
      .split("\n")
      .find((line) => line.includes("_svg.on('pointerdown.navigate', null)"));
    expect(navLine, "the disabled-pan binding should be on its own line").toBeDefined();
    expect(navLine!.trimStart().startsWith("_svg.on('pointerdown.navigate', null)")).toBe(true);

    // The gate gestures and the axis-label pickers must survive untouched.
    for (const kept of [
      "on('mousedown.draw', _onMousedown)",
      "on('mousemove.draw', _onMousemove)",
      "on('click.draw',    _onClick)",
    ]) {
      expect(patched).toContain(kept);
    }

    warning.mockRestore();
  });

  it("opens the channel picker upward when it would not fit below the label", () => {
    // The X-axis label sits at the bottom of the plot, so a picker anchored under it ran past
    // the viewport and its last channels could not be reached.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    // The unpatched source positions the panel below the label and never reconsiders.
    expect(cytofSrc).toContain("panel.style.top  = (labelRect.bottom + 4) + 'px';");
    expect(cytofSrc).not.toContain("labelRect.top - margin - h");
    expect(patched).toContain("flip the channel picker above the label");
    expect(patched).toContain("labelRect.top - margin - h");
    // Measured after mounting -- the height depends on the channel count.
    const appendAt = patched.indexOf("document.body.appendChild(panel);");
    const measureAt = patched.indexOf("panel.getBoundingClientRect().height");
    expect(appendAt).toBeGreaterThan(-1);
    expect(measureAt).toBeGreaterThan(appendAt);

    warning.mockRestore();
  });

  it("keeps polygon vertex clicks out of saved-gate drag handlers", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(patched).toContain("_mouseData = null; _polyJustClosed = false;");
    expect(patched).toContain("_g.select('.draw-layer').style('pointer-events', 'none');");
    expect(patched).toMatch(/\(pd\.x_range\s*\|\|\s*\[\]\)\.join\(','\)/);

    // Derived from the CURRENT mode, not from the mode-change argument: _applyMode only runs on
    // a CHANGE, so a one-shot set was dropped the next time _init() rebuilt .gate-layer and
    // saved gates silently began intercepting clicks again mid-draw.
    expect(patched).toContain("var drawing = _mode !== 'navigate';");
    // The layer-level style alone is inert: cytof_plot.js sets pointer-events INLINE on each
    // gate's fill ('all') and hit path ('stroke'), and an inline value beats an inherited one.
    // Only the class, backed by !important in styles.css, actually stops them.
    expect(patched).toContain("classed('gl-gates-inert', drawing)");
    expect(cytofSrc).toContain(".style('pointer-events', 'all')"); // the reason the class is needed
    expect(patched).not.toContain("newMode === 'navigate' ? null : 'none'");
    // Re-asserted at both places the layer can come back: mode change and re-init.
    expect(patched).toContain("_ready = true;\n        _syncGatePointerEvents();");
    expect((patched.match(/_syncGatePointerEvents\(\);/g) ?? []).length).toBe(2);

    warning.mockRestore();
  });

  // The badge is what makes a raw gate and a display gate distinguishable on screen. If this
  // patch silently stops matching, the two become identical again and nothing else would say so.
  it("draws the gating-space badge and its tooltip on the gate label", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(cytofSrc).not.toContain("space_badge");
    expect(patched).toContain("if (gate.space_badge) {");
    expect(patched).toContain("labelG.append('title').text(gate.space_hint)");
    // Below the percentage when there is one, so it never displaces the name.
    expect(patched).toContain("pctLine ? '1.25em' : '1.3em'");
    // Applied once, not once per re-patch.
    expect((patched.match(/if \(gate\.space_badge\) \{/g) ?? []).length).toBe(1);

    warning.mockRestore();
  });

  it("labels each quadrant as percent then n, movable with its own offset", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(cytofSrc).not.toContain("quadrant_label_offsets");
    // "55.7% (n = 747)", not the vendored "747  55.7%".
    expect(patched).toContain("(n != null ? ' (n = ' + Number(n).toLocaleString() + ')' : '')");
    expect(patched).not.toContain("(n != null ? Number(n).toLocaleString() : '') +");
    // Each label is a drag target reporting its quadrant, and sits at midpoint + its own offset.
    expect(patched).toContain("var qOffs  = gate.quadrant_label_offsets || [];");
    expect(patched).toContain("_shinyInput('gate_label_move', { gate_id: g_ref.gate_id, label_offset: off, quadrant: qi });");
    expect(patched).toContain(".style('cursor', 'move').style('pointer-events', 'all');\n            var t = lg.append('text')");
    // Applied once, not once per re-patch.
    expect(patchCytofForGateLab(patched)).toBe(patched);

    warning.mockRestore();
  });

  it("names the scope of a pooled count beside the percentage, on plain and quadrant labels", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(cytofSrc).not.toContain("percent_scope");
    expect(patched).toContain("(gate.percent_scope ? ' ' + gate.percent_scope : '')");
    // Both label kinds carry it: the gate label's percentage line and the four quadrant labels.
    expect((patched.match(/gate\.percent_scope \? ' ' \+ gate\.percent_scope/g) ?? []).length).toBe(2);
    // The hint takes the tooltip and carries the space hint with it (only the first title shows).
    expect(patched).toContain("labelG.append('title').text(gate.percent_scope_hint +");
    // Applied once, not once per re-patch.
    expect(patchCytofForGateLab(patched)).toBe(patched);

    warning.mockRestore();
  });

  // An arcsinh scatter axis packs -100, -10, 0, 10, 100 into a few pixels around zero. The
  // thinning that handles this was gated to tick_mode 'asinh'/'logicle', so scatter axes — the
  // ones that actually crowd — never got it, and the labels collided.
  it("thins crowded axis labels on every tick mode, keeping zero", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    // The vendored source only thins two of the three branches per axis.
    expect(cytofSrc).toContain("xTicks.tick_mode === 'asinh' || xTicks.tick_mode === 'logicle'");
    expect(patched).not.toContain("xTicks.tick_mode === 'asinh' || xTicks.tick_mode === 'logicle'");
    expect(patched).not.toContain("yTicks.tick_mode === 'asinh' || yTicks.tick_mode === 'logicle'");
    // Thinning now runs for both axes in every branch: 3 call sites each.
    expect((patched.match(/_hideCompressedLabels\(_g\.select\('\.x-axis'\)/g) ?? []).length).toBe(3);
    expect((patched.match(/_hideCompressedLabels\(_g\.select\('\.y-axis'\)/g) ?? []).length).toBe(3);
    // Zero first, then outward — dropping the anchor is what made the axis unreadable.
    expect(patched).toContain("labeled.sort(function (a, b) { return a.mag - b.mag; })");
    expect(patched).not.toContain("labeled.sort(function(a, b) { return a.px - b.px; })");

    warning.mockRestore();
  });

  it("reports whether a render painted or was deferred by an active drag", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(patched).toContain("// GateLab: report whether render() painted or deferred.");
    expect(patched).toContain("if (!plotData) return false;");
    expect(patched).toMatch(/if \(_dragging\) \{[\s\S]*?return false;\n        \}\n\n        var ctnr/);
    expect(patched).toMatch(/var ctnr = document\.getElementById\(CTNR\);\n        if \(!ctnr\) return false;/);
    expect(patched.match(/if \(!ctnr\) return false;/g)).toHaveLength(1);
    expect(patched).toMatch(/_redraw\(\);\n        return true;\n    \}/);

    warning.mockRestore();
  });

  it("uses the pinned native edge-pile behavior without clamping gate scales", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(cytofSrc).toContain("function _clampPointX(scale, value)");
    expect(patched).toContain("function _clampPointX(scale, value)");
    expect(patched.match(/_clampPointX\(zx, x\[i\]\)/g)).toHaveLength(2);
    expect(patched).toContain("_clampPointX(zx, x[idx])");
    expect(patched).toContain("function _offscalePts()");
    expect(patched).toContain("outlierPts = outlierPts.concat(_offscalePts());");
    expect(patched).toContain("outlierPts: _offscalePts()");
    expect(patched).toContain("pxArr[i] = _clampBaseX(x[i]);");
    expect(patched).not.toContain("d3.scaleLinear().domain(xr).range([0, W]).clamp(true)");

    warning.mockRestore();
  });

  it("biases the quantile pseudocolour ramp without changing density", () => {
    // The renderer maps density by quantile rank (equal-probability, as FlowJo does); the
    // exponent composes with that ramp. Event positions, density bins and event inclusion
    // are untouched either way.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(patched).toContain("var colourPower = Number(_plotData.density_color_power);");
    expect(patched).toContain("colourPower = 1.6;");
    expect(patched).toContain("Math.pow(Math.min(1, cache.rank[i]), colourPower)");
    // The peak-relative mapping must be gone, or the ramp is no longer self-normalising.
    expect(patched).not.toContain("cache.densities[i] / cache.maxDens");
    expect(() => new Function(patched)).not.toThrow();

    warning.mockRestore();
  });

  it("still patches an older pinned renderer that divides by the peak", () => {
    // The submodule can legitimately sit behind GateLabR main, so the pre-quantile form
    // must keep working rather than silently losing the exponent.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const legacy = cytofSrc.replace("var t = cache.rank[i];", "var t = cache.densities[i] / cache.maxDens;");
    const patched = patchCytofForGateLab(legacy);

    expect(warning).not.toHaveBeenCalled();
    expect(patched).toContain("Math.pow(Math.min(1, cache.densities[i] / cache.maxDens), colourPower)");

    warning.mockRestore();
  });

  it("does not duplicate edge-pile logic after GateLabR carries it natively", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const nativeRenderer = patchCytofForGateLab(cytofSrc);
    const repatched = patchCytofForGateLab(nativeRenderer);

    expect(repatched.match(/function _offscalePts\(\)/g)).toHaveLength(1);
    expect(repatched.match(/outlierPts = outlierPts\.concat\(_offscalePts\(\)\);/g)).toHaveLength(1);

    warning.mockRestore();
  });
});

describe("GateLab mini-plot gate-edge patches", () => {
  // The Strategy and Illustration grids drew straight chords regardless of the edge mode, and
  // those are the views that become figures — so a published gate could differ from the one
  // actually applied. The patch degrades to a console.warn if the vendored source moves, which
  // is invisible in a browser, so the match is asserted here.
  it("honours gate_edge_mode in the Strategy / Illustration grid overlays", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchMiniPlot(miniSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(miniSrc).not.toContain("gate_edge_mode");
    expect(patched).toContain("var _edgeMode = gateStyle.gate_edge_mode || 'straight-bow';");
    // Straight chords stay the default path; the true boundary is opt-in.
    expect(patched).toContain("_toPath((_edgeMode === 'bowed' && _bowPts) ? _bowPts : points)");
    // The grey companion only in straight-bow, and only when an outline exists.
    expect(patched).toContain("if (_edgeMode === 'straight-bow' && _bowPts) {");
    expect(patched).toContain("var _bowPts = (gate.outline && gate.outline.length > 2)");
    // The label centroid still comes from the straight vertices, so it cannot shift with the mode.
    expect(patched).toContain("d3.mean(points, function (p) { return p[0]; })");

    warning.mockRestore();
  });
});

describe("GateLab mini-plot density patches", () => {
  it("renders Illustration quadrant crosshairs, arms and four labels", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchMiniPlot(miniSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(patched).toContain("mini-quadrant-gate");
    expect(patched).toContain("gate.quadrant_counts || []");
    expect(patched).toContain("gate.quadrant_pcts || []");
    expect(patched).toContain("qArms.h");
    expect(patched).toContain("qArms.v");
    // The labels read as on the gating plot, and a label moved there sits at the same offset.
    expect(patched).toContain("(count != null ? ' (n = ' + Number(count).toLocaleString() + ')' : '')");
    expect(patched).toContain("var qOffs = gate.quadrant_label_offsets || [];");
    expect(() => new Function(patched)).not.toThrow();

    warning.mockRestore();
  });

  it("treats fit-to-columns as a maximum and sizes axis-title offsets from tick labels", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchMiniPlot(miniSrc);

    expect(warning).not.toHaveBeenCalled();
    // Both grids: the plot is the size asked for, and Fit shrinks it only when the columns would
    // not otherwise fit; no grid inflates a plot to fill the row.
    expect(patched.match(/Math\.max\(120, Math\.min\(plotSize, fitSize\)\)/g) ?? []).toHaveLength(2);
    expect(patched).not.toContain("Math.max(plotSize, fitSize)");
    // The room a fitted row has is the container's content box, not its bounding box.
    expect(patched).not.toContain("container.getBoundingClientRect().width || (plotSize * nColumns)");
    expect(patched.match(/container\.clientWidth - \(parseFloat\(cs\.paddingLeft\)/g) ?? []).toHaveLength(2);
    // The y title's distance follows the widest tick label of THAT axis: listed for a flow axis,
    // read off D3's own linear ticks for a CyTOF or linear one, never assumed five characters
    // wide (which had put a CyTOF title half an inch from its "0 2 4 6").
    expect(patched).toContain("_widestLabel(cfg.y_logicle_ticks, cfg.y_range)");
    expect(patched).toContain("d3.scaleLinear().domain(range).ticks(4).map(_formatLinearVal)");
    expect(patched).not.toContain(": 5;\n        var _estimatedYTickWidth");
    expect(patched).toContain("cfg.y_axis_label_offset = Math.ceil(_estimatedYTickWidth + 14 + 0.25 * _axisFsForMargin);");
    expect(patched).toContain("cfg.x_axis_label_offset = Math.ceil(13 + 0.93 * _tickFsForMargin + 0.75 * _axisFsForMargin);");
    expect(patched).toContain("Math.min(140, _neededLeft)");
    // A distance set on a grid's payload reaches every cell of the three grids.
    expect(patched.match(/x_axis_label_offset: data\.x_axis_label_offset, y_axis_label_offset: data\.y_axis_label_offset, canvas_scale: data\.canvas_scale/g) ?? []).toHaveLength(3);

    warning.mockRestore();
  });

  it("uses opt-in clipping, a gating-matched density kernel, and a shared ceiling without dropping events", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchMiniPlot(miniSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(miniSrc).not.toContain("density_clip_quantile");
    expect(patched).toContain("cfg.density_clip_quantile, cfg.density_color_power, cfg.density_color_ceiling, cfg.density_smoothing");
    expect(patched).toContain("var requestedMargins = cfg.plot_margins || {};");
    expect(patched).toContain("!isFinite(Number(requestedMargins.left)) && cfg.y_label");
    expect(patched).toContain("var gridN = 256, pad = blurRadius, extSize = gridN + 2 * pad;");
    expect(patched).toContain("Math.min(24, blurRadius)");
    expect(patched).toContain("var integralGrid = new Float64Array(integralStride * integralStride);");
    expect(patched).toContain("var densityGrid = blurred;");
    expect(patched).toContain("densities[i] = densityGrid[gy * extSize + gx]");
    expect(patched).toContain("var requestedCeiling = Number(densityColorCeiling);");
    expect(patched).toContain("? requestedCeiling : maxDens;");
    expect(patched).toContain("if (qd > 0) occupied.push(qd);");
    expect(patched).toContain("Math.floor(clipQ * (occupied.length - 1))");
    // The colour mapping is now quantile RANK, matching the gating plot; the ceiling still
    // bounds the clip/smoothing path but no longer sets the ramp.
    expect(patched).toContain("Math.pow(Math.min(1, _rank[idx]), colourPower)");
    expect(patched).toContain("var _rank = new Float32Array(n);");
    expect(patched).not.toContain("var t = densities[idx] / maxDens;");
    expect(patched).toContain("density_color_power: data.density_color_power");
    expect(patched).toContain("ctx.arc(px, py, dotR, 0, 6.2832)");
    expect(patched).toContain("H + xAxisLabelOffset");
    expect(patched).toContain("-yAxisLabelOffset");
    expect(patched).toContain("cfg.x_axis_label_offset");
    expect(patched).toContain("cfg.y_axis_label_offset");
    expect(patched).toContain("axisTickSize + 2");
    expect(patched).toContain("axisOuterTickSize === 0");
    expect(() => new Function(patched)).not.toThrow();

    warning.mockRestore();
  });

  it("applies the contour patches once, however many times it runs", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const once = patchCytofForGateLab(cytofSrc);
    const twice = patchCytofForGateLab(once);

    expect(warning).not.toHaveBeenCalled();
    expect(twice).toBe(once);
    expect(once.match(/__glContourDebug/g) ?? []).toHaveLength(1);

    warning.mockRestore();
  });

  it("snaps a dragged or drawn vertex to another gate's vertex or edge", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(cytofSrc).not.toContain("_snapToGates");
    expect(patched.match(/function _snapToGates\(/g) ?? []).toHaveLength(1);
    // The vertex drag, a polygon's click, and a rectangle's start, move and release.
    expect(patched.match(/_snapToGates\(gate, px, py, zx, zy, event\.sourceEvent\)/g) ?? []).toHaveLength(1);
    expect(patched.match(/_snappedPoly = _snapToGates\(null, px, py, zx, zy, event\)/g) ?? []).toHaveLength(1);
    expect(patched.match(/_snappedRect = _snapToGates\(null, px, py, zx, zy, event\)/g) ?? []).toHaveLength(3);
    // A moved gate snaps as a whole, and the selected gate can be pushed out to the plot's edges.
    expect(patched.match(/_snapGateMove\(gate, zx, zy, flipped, event\.sourceEvent\)/g) ?? []).toHaveLength(1);
    expect(patched).toContain("extendSelectedGateToEdges: _extendSelectedGateToEdges");
    expect(patched.match(/function _closeGateGaps\(/g) ?? []).toHaveLength(1);
    expect(patched).toContain("closeGateGaps: _closeGateGaps");
    // Alt places freely and Shift leaves the point to the angle hold.
    expect(patched).toContain("if (sourceEvent && (sourceEvent.altKey || sourceEvent.shiftKey)) return [px, py];");
    // The plot's own borders snap like a neighbour's edge.
    expect(patched).toContain("sx.forEach(function (b) { if (Math.abs(px - b) <= EDGE_PX) out[0] = b; });");
    // Off with Alt, or the plot's setting.
    expect(patched).toContain("if (sourceEvent && (sourceEvent.altKey || sourceEvent.shiftKey)) return [px, py];");
    expect(patched).toContain("_plotData.snap_to_gates === false");
    expect(() => new Function(patched)).not.toThrow();

    warning.mockRestore();
  });

  it("drops the contour cache wherever pan or stretch changes the base domain", () => {
    // Pan and shift-drag-stretch set the base scale domain and call _redraw(), which never
    // touches the contour cache; the fingerprint is only consulted in render(), which these
    // paths never reach. The cached polygons are in base-scale PIXEL space, so they were drawn
    // against the new domain and the density stayed put while the axes and gates moved.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(cytofSrc).not.toContain("_contourCache = null; // GateLab: base domain changed");
    // Both sites: the rAF flush during a drag, and the commit on release.
    expect(patched.match(/_contourCache = null; \/\/ GateLab: base domain changed/g) ?? [])
      .toHaveLength(2);
    expect(patched).toContain(
      "_yBase.domain(_plotData.y_range); _contourCache = null; // GateLab: base domain changed");
    expect(patched).toContain(
      "_xBase.domain(pend.x); _yBase.domain(pend.y); _contourCache = null; // GateLab: base domain changed");

    warning.mockRestore();
  });

  it("draws gate outlines from the densified path while handles stay on the vertices", () => {
    // A polygon's edges are straight in gating space; under a non-linear axis their image is a
    // curve. Joining transformed vertices with straight lines draws something that is not the
    // gate. The path follows `outline`; the drag handles must keep binding to `vertices`.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(cytofSrc).not.toContain("_gateOutlinePts");
    expect(patched).toContain("function _gateOutlinePts(g)");
    // Both path-building sites: initial draw and the in-place update during a drag.
    expect(patched.match(/_toPx\(_gateOutlinePts\(gate\), zx, zy\)/g) ?? []).toHaveLength(2);
    expect(patched.match(/_gateOutlinePts\(gate\)\.map\(function \(v\)/g) ?? []).toHaveLength(2);
    // Handles are untouched.
    expect(patched).toContain(".data(gate.vertices)");
    expect(patched).not.toContain("_toPx(gate.vertices, zx, zy)");

    warning.mockRestore();
  });

  it("drops the stale outline wherever a drag rewrites the vertices", () => {
    // The outline is computed by React from gating-space vertices; the renderer cannot recompute
    // it, having no access to the channel transforms. A drag rewrites gate.vertices in place, so
    // without this the path keeps drawing the pre-drag curve while the handles move and the edges
    // visibly detach from their own vertices.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(cytofSrc).not.toContain("gate.outline = null");
    // All four: whole-gate move and vertex drag, each in normal and flipped orientation.
    expect(patched.match(/gate\.outline = null; \/\/ stale mid-drag/g) ?? []).toHaveLength(4);

    warning.mockRestore();
  });

  it("renders gate edges in three modes without repainting the cells to switch", () => {
    // Straight edges are what other tools draw but are not the gate on a non-linear axis; the
    // default shows both, so the difference is visible without going looking for it.
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);

    expect(warning).not.toHaveBeenCalled();
    expect(patched).toContain("function _gateEdgeMode()");
    // The main path takes the curve only when asked; the grey companion only in the middle mode.
    expect(patched).toContain("_gateEdgeMode() === 'bowed'");
    expect(patched).toContain("_gateEdgeMode() === 'straight-bow'");
    // Created and kept in step during a drag.
    expect(patched).toContain("'gate-bow'");
    expect(patched).toContain("gg.select('.gate-bow')");
    // Carried on the gates-only path, so switching mode does not repaint the canvas.
    expect(patched).toContain("_plotData.gate_edge_mode = plotData.gate_edge_mode;");

    warning.mockRestore();
  });
});

describe("tailored gate patches", () => {
  it("draws the references dashed under the gates and tags a tailored gate's label, on every return of the patch set", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const patched = patchCytofForGateLab(cytofSrc);
    expect(warning).not.toHaveBeenCalled();
    // The references, never reachable by the pointer, drawn before the gates so they sit under them.
    expect(patched).toContain("(_plotData.gate_references || []).forEach(function (ref) {");
    expect(patched).toContain("rg = gl.append('g').attr('class', 'gate-reference').style('pointer-events', 'none')");
    expect(patched.indexOf("_plotData.gate_references")).toBeLessThan(patched.indexOf("orderedGates.forEach(function (gate) {"));
    // The tag after a gate's label and beside a quadrant's crosshair, reporting its click.
    expect(patched).toContain("function _tailoredMark(parent, gate, x, cy, backed)");
    expect(patched).toContain("_tailoredMark(labelG, gate, bb.x + bb.width + 4, bb.y + bb.height / 2, false);");
    expect(patched).toContain("bg.attr('width', bb.width + 6 + 13);");
    expect(patched).toContain("if (gate.tailored_tag) _tailoredMark(gg, gate,");
    expect(patched).toContain("_shinyInput('gate_tailored_tag', { gate_id: gate.gate_id, client: [event.clientX, event.clientY] });");
    // The full set reaches it on the early return this renderer takes (it piles off-scale events
    // itself); it patches a renderer without that too, and only once.
    expect(cytofSrc).toContain("function _offscalePts()");
    expect(patchTailoredGates(cytofSrc.replace("function _offscalePts()", "function _offscalePtsOld()"))).toContain("function _tailoredMark(");
    expect(patchTailoredGates(patched)).toBe(patched);
    warning.mockRestore();
  });
});

describe("ellipse draw patches", () => {
  it("lands all three surgical patches in the vendored source", () => {
    const out = patchCytofForGateLab(cytofSrc);
    // Mode admission, live preview, and the centre-out finish that emits the new gate.
    expect(out).toContain("_mode !== 'draw-ellipse'");
    expect(out).toContain("dl.append('ellipse')");
    expect(out).toContain("_notifyNewGate('ellipse'");
    // The axis handles: four circles, resize+rotate, emitting ellipse_edit.
    expect(out).toContain("gg.selectAll('circle.eh')");
    expect(out).toContain("_shinyInput('ellipse_edit'");
    // Handles track a body move: _updateGateElements repositions circle.eh with everything else.
    expect(out).toContain("ellipse axis handles follow the ring");
    // And the payload-controlled editable flag that keeps vertex handles off ellipses.
    expect(out).toContain("gate.editable !== false");
    // Idempotent, like every other patch in this file.
    expect(patchCytofForGateLab(out)).toBe(out);
  });
});

describe("ellipse handle geometry in pixel space", () => {
  // Evaluate the injected helper exactly as the browser would.
  const glEll = new Function(`${ELLIPSE_PIXEL_GEOMETRY_SRC}; return _glEll;`)() as {
    toPx: (m: [number, number], zx: (v: number) => number, zy: (v: number) => number, flipped: boolean) => [number, number];
    toPixelAxes: (a: number, b: number, th: number, zx: (v: number) => number, zy: (v: number) => number, flipped: boolean) => { a: number; b: number; th: number };
    toDisplayAxes: (a: number, b: number, th: number, zx: (v: number) => number, zy: (v: number) => number, flipped: boolean) => { a: number; b: number; th: number };
    handlePx: (c: [number, number], P: { a: number; b: number; th: number }) => [number, number, number][];
  };
  // Display units → pixels with very different scales per axis, y pointing down.
  const zx = (u: number) => 40 + 30 * u;
  const zy = (v: number) => 300 - 90 * v;
  const ring = (m: [number, number], a: number, b: number, th: number): [number, number][] => {
    const out: [number, number][] = [];
    for (let i = 0; i < 720; i++) {
      const t = (2 * Math.PI * i) / 720;
      const px = a * Math.cos(t);
      const py = b * Math.sin(t);
      out.push([m[0] + px * Math.cos(th) - py * Math.sin(th), m[1] + px * Math.sin(th) + py * Math.cos(th)]);
    }
    return out;
  };

  it("puts the handles at the drawn ellipse's farthest and nearest boundary points", () => {
    for (const flipped of [false, true]) {
      const m: [number, number] = [2, 1.5];
      const [a, b, th] = [3, 1, Math.PI / 4];
      const c = glEll.toPx(m, zx, zy, flipped);
      const P = glEll.toPixelAxes(a, b, th, zx, zy, flipped);
      const handles = glEll.handlePx(c, P);
      // The pixel image of the boundary: its max and min distances from the centre are the
      // pixel-space half-axes, and the handles sit on the boundary at those distances.
      const px = ring(m, a, b, th).map((v) => glEll.toPx(v, zx, zy, flipped));
      const dist = (p: [number, number]) => Math.hypot(p[0] - c[0], p[1] - c[1]);
      const ds = px.map(dist);
      expect(P.a).toBeCloseTo(Math.max(...ds), 1);
      expect(P.b).toBeCloseTo(Math.min(...ds), 1);
      const onBoundary = (h: [number, number, number]) => Math.min(...px.map((p) => Math.hypot(p[0] - h[0], p[1] - h[1])));
      for (const h of handles) expect(onBoundary(h)).toBeLessThan(1.5);
      expect(dist([handles[0][0], handles[0][1]])).toBeCloseTo(P.a, 6);
      expect(dist([handles[2][0], handles[2][1]])).toBeCloseTo(P.b, 6);
      // The display-space axis ends are NOT where the handles go under these scales.
      const displayEnd = glEll.toPx([m[0] + b * -Math.sin(th), m[1] + b * Math.cos(th)], zx, zy, flipped);
      expect(Math.abs(dist(displayEnd) - P.b)).toBeGreaterThan(5);
    }
  });

  it("maps pixel-space axes back to display space losslessly", () => {
    for (const flipped of [false, true]) {
      const [a, b, th] = [2.5, 0.8, 0.6];
      const P = glEll.toPixelAxes(a, b, th, zx, zy, flipped);
      const D = glEll.toDisplayAxes(P.a, P.b, P.th, zx, zy, flipped);
      expect(D.a).toBeCloseTo(a, 9);
      expect(D.b).toBeCloseTo(b, 9);
      // The angle comes back modulo π (an ellipse is symmetric under a half turn).
      const dth = ((D.th - th) % Math.PI + Math.PI) % Math.PI;
      expect(Math.min(dth, Math.PI - dth)).toBeLessThan(1e-9);
    }
  });

  it("is prepended to the plot script once", () => {
    const out = patchCytofForGateLab(cytofSrc);
    expect(out.startsWith("var _glEll = ")).toBe(true);
    expect(patchCytofForGateLab(out).split("var _glEll = ").length).toBe(2);
    expect(out).toContain("_glEll.handlePx(_ehC(zx2, zy2)");
  });
});

describe("GateLab spider quadrants in the renderers", () => {
  it("patches the gating plot and the small plots with no needle missed, and the result parses", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cytof = patchCytofForGateLab(cytofSrc);
    const mini = patchMiniPlot(miniSrc);
    expect(warn.mock.calls.filter((c) => /spider|curly|quadrant/i.test(String(c[0])))).toEqual([]);
    // Four arms and the box, cut at the frame; end handles that slide along their edges and are
    // pinned to the frame when the end lies past it; arms selectable along their length; labels
    // at the payload's places, held inside the frame.
    for (const piece of [
      "q-arm-l", "q-spider-box", "url(#cytof-clip)", "q-spider-handle", "data-pinned",
      "gate_quadrant_arm", "qAnchors", "if (pt.anchor) pos = [", "lg.attr('transform', 'translate(' + pos[0]",
    ]) expect(cytof).toContain(piece);
    expect(mini).toContain("qSpider");
    expect(mini).toContain("quadrant_anchors");
    // While the centre is dragged, a pinned handle follows its arm's crossing of the frame, and a
    // bent arm is stretched so its end stays on the plot's edge (2026-11-21).
    expect(cytof).toContain("c.attr('data-pinned') !== '1'");
    expect(cytof).toContain("if (armH && _fh) armH.attr('d', _armPath(armHpx.map(_fh)));");
    expect(cytof).toContain(".attr('data-arm', which).attr('data-x', hx).attr('data-y', hy)");
    expect(cytof).not.toContain("if (armH) armH.attr('transform', tr);");
    expect(() => new Function(cytof)).not.toThrow();
    expect(() => new Function(mini)).not.toThrow();
    warn.mockRestore();
  });
});

describe("GateLab cytof polygon draft", () => {
  it("adds calls that cancel a polygon being drawn and take back its last vertex", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const patched = patchPolygonDraftKeys(cytofSrc);
    expect(warn).not.toHaveBeenCalled();
    expect(patched).toContain("function _glCancelPolygonDraft()");
    expect(patched).toContain("function _glUndoPolygonVertex()");
    expect(patched).toContain("        cancelPolygonDraft: _glCancelPolygonDraft,\n        undoPolygonVertex: _glUndoPolygonVertex,\n");
    // Both act only on a polygon under way, and redraw from the renderer's own preview.
    expect(patched.match(/if \(_mode !== 'draw-poly' \|\| _polyVerts\.length === 0\) return false;/g) ?? []).toHaveLength(2);
    expect(patched).toContain("_polyVerts.pop();");
    // Idempotent, part of the full patch set, and the full set still parses.
    expect(patchPolygonDraftKeys(patched)).toBe(patched);
    const full = patchCytofForGateLab(cytofSrc);
    expect(full).toContain("undoPolygonVertex: _glUndoPolygonVertex,");
    expect(full).toContain("closeGateGaps: _closeGateGaps");
    expect(() => new Function(full)).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("GateLab cytof drag ends that the renderer does not latch", () => {
  it("drop the render deferred during the drag instead of drawing it, for each of the six", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const full = patchCytofForGateLab(cytofSrc);
    expect(warn).not.toHaveBeenCalled();
    const marker = "_deferredPlot = null; // GateLab: the deferred render predates this edit.";
    // A quadrant's centre, a curly arm, a spider arm, a quadrant label, a gate label, an ellipse handle.
    expect(full.split(marker).length - 1).toBe(6);
    for (const report of ["'gate_quadrant_move'", "'gate_quadrant_curl'", "'gate_quadrant_arm'", "'gate_label_move'", "_notifyLabelMove(g_ref", "'ellipse_edit'"]) {
      const at = full.indexOf(report);
      expect(at, report).toBeGreaterThan(0);
      const after = full.slice(at, full.indexOf("});", full.indexOf(marker, at)) + 3);
      expect(after, report).toContain(marker);
      expect(after, report).not.toContain("_flushDeferredPlot();");
    }
    // Latched polygon and rectangle drags keep their flush: the latch is drawn over the payload.
    const vertexEnd = full.indexOf("_notifyGateEdit(gate);\n                _flushDeferredPlot();");
    expect(vertexEnd).toBeGreaterThan(0);
    // Idempotent, and the patched renderer still parses.
    expect(patchStaleDeferredAfterEdit(full)).toBe(full);
    expect(() => new Function(full)).not.toThrow();
    warn.mockRestore();
  });
});
