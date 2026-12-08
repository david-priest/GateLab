// pointShapes.tsx — a replicate unit's point drawn in the shape its value of a column gives (a
// donor's shape in every panel, a sex or a batch), and the key that names each shape. The key is an
// SVG heading, so a chart's export draws it where it sits.

import type { ReactNode } from "react";
import { TICK_CHAR_EM, textWidth } from "./chartLayout";

export const POINT_SHAPES = ["circle", "triangle", "square", "diamond", "triangleDown", "cross"] as const;
export type PointShape = (typeof POINT_SHAPES)[number];

/** The shape of each value of a column. */
export interface UnitShapes {
  /** The column, the key's title. */
  title: string;
  /** Its values in order: the nth is drawn in the nth shape, the shapes reused past the sixth. */
  levels: readonly string[];
  /** Each replicate unit's value. */
  byUnit: ReadonlyMap<string, string>;
}

/** A unit's shape: its value's, or a circle when it has none or no column is chosen. */
export function shapeOfUnit(shapes: UnitShapes | undefined, unit: string): PointShape {
  if (!shapes) return "circle";
  const at = shapes.levels.indexOf(shapes.byUnit.get(unit) ?? "\0");
  return at < 0 ? "circle" : POINT_SHAPES[at % POINT_SHAPES.length];
}

/** An SVG path of the shape about (cx, cy), of about the area of a circle of radius r. */
export function shapePath(shape: Exclude<PointShape, "circle">, cx: number, cy: number, r: number): string {
  const f = (v: number) => Number(v.toFixed(2));
  switch (shape) {
    case "square": {
      const h = r * 0.886;
      return `M${f(cx - h)},${f(cy - h)}H${f(cx + h)}V${f(cy + h)}H${f(cx - h)}Z`;
    }
    case "diamond": {
      const h = r * 1.25;
      return `M${f(cx)},${f(cy - h)}L${f(cx + h)},${f(cy)}L${f(cx)},${f(cy + h)}L${f(cx - h)},${f(cy)}Z`;
    }
    case "triangle":
    case "triangleDown": {
      const h = r * 1.35;
      const s = shape === "triangle" ? 1 : -1;
      return `M${f(cx)},${f(cy - s * h)}L${f(cx + h * 0.866)},${f(cy + s * h * 0.5)}L${f(cx - h * 0.866)},${f(cy + s * h * 0.5)}Z`;
    }
    case "cross": {
      const a = r * 1.2;
      const w = r * 0.42;
      return [
        `M${f(cx - w)},${f(cy - a)}H${f(cx + w)}V${f(cy - w)}H${f(cx + a)}V${f(cy + w)}H${f(cx + w)}V${f(cy + a)}`,
        `H${f(cx - w)}V${f(cy + w)}H${f(cx - a)}V${f(cy - w)}H${f(cx - w)}Z`,
      ].join("");
    }
  }
}

interface PointMarkProps {
  shape: PointShape;
  cx: number;
  cy: number;
  r: number;
  className?: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  opacity?: number;
  fillOpacity?: number;
  children?: ReactNode;
}

/** A point in its shape: a circle, or a path of about its area. */
export function PointMark({ shape, className, cx, cy, r, children, ...paint }: PointMarkProps) {
  // The class first, as the charts' circles are written.
  if (shape === "circle") return <circle className={className} cx={cx} cy={cy} r={r} {...paint}>{children}</circle>;
  return <path className={className} d={shapePath(shape, cx, cy, r)} data-shape={shape} {...paint}>{children}</path>;
}

/** The key to the shapes: the column, then each value beside its shape, in one row. */
export function ShapeKey({ shapes, fontSize }: { shapes: UnitShapes; fontSize: number }) {
  const r = 4;
  const row = fontSize + 8;
  const title = textWidth(shapes.title.length, fontSize, TICK_CHAR_EM) + 12;
  const entries = shapes.levels.map((level, i) => ({ level, shape: POINT_SHAPES[i % POINT_SHAPES.length], width: 2 * r + 6 + textWidth(level.length, fontSize, TICK_CHAR_EM) + 14 }));
  const width = Math.ceil(title + entries.reduce((sum, entry) => sum + entry.width, 0) + 4);
  let x = title;
  return (
    <svg className="gl-prop-heading gl-prop-shape-key" role="img" aria-label={`Shapes: ${shapes.title}`} width={width} height={row} viewBox={`0 0 ${width} ${row}`}>
      <text x={0} y={row / 2} dy="0.35em" fontSize={fontSize} fontWeight="bold" fill="#334155">{shapes.title}</text>
      {entries.map((entry) => {
        const at = x;
        x += entry.width;
        return (
          <g key={entry.level} className="gl-prop-shape-key-item">
            <PointMark shape={entry.shape} cx={at + r} cy={row / 2} r={r} fill="#94a3b8" stroke="#1f2937" strokeWidth={0.6} />
            <text x={at + 2 * r + 6} y={row / 2} dy="0.35em" fontSize={fontSize} fill="#334155">{entry.level}</text>
          </g>
        );
      })}
    </svg>
  );
}
