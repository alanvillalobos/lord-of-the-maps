import type { Point } from '../projection';

export const SVG_NS = 'http://www.w3.org/2000/svg';

type Attrs = Record<string, string | number | undefined>;

export function el<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  parent?: Element,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined) node.setAttribute(key, String(value));
  }
  parent?.appendChild(node);
  return node;
}

/** Compact number formatting for path data. */
export function n(value: number): string {
  return (Math.round(value * 10) / 10).toString();
}

export function polyline(points: Point[], closed = false): string {
  if (points.length === 0) return '';
  let d = `M${n(points[0][0])},${n(points[0][1])}`;
  for (let i = 1; i < points.length; i++) d += `L${n(points[i][0])},${n(points[i][1])}`;
  return closed ? `${d}Z` : d;
}

export function length(points: Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return total;
}

/** Resample a polyline at a fixed spacing. */
export function resample(points: Point[], spacing: number): Point[] {
  if (points.length < 2) return points.slice();
  const out: Point[] = [points[0]];
  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    const seg = Math.hypot(bx - ax, by - ay);
    let t = spacing - carry;
    while (t <= seg) {
      out.push([ax + ((bx - ax) * t) / seg, ay + ((by - ay) * t) / seg]);
      t += spacing;
    }
    carry = seg - (t - spacing);
  }
  return out;
}

/** Point and unit tangent at a distance along a polyline. */
export function pointAlong(points: Point[], distance: number): { p: Point; dx: number; dy: number } {
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    const seg = Math.hypot(bx - ax, by - ay);
    if (walked + seg >= distance && seg > 0) {
      const t = (distance - walked) / seg;
      return { p: [ax + (bx - ax) * t, ay + (by - ay) * t], dx: (bx - ax) / seg, dy: (by - ay) / seg };
    }
    walked += seg;
  }
  const last = points[points.length - 1];
  return { p: last, dx: 1, dy: 0 };
}

export function pointInRing(x: number, y: number, ring: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Ramer–Douglas–Peucker simplification. */
export function simplify(points: Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let maxDist = 0;
    let index = -1;
    for (let i = a + 1; i < b; i++) {
      const dist = Math.abs((bx - ax) * (ay - points[i][1]) - (ax - points[i][0]) * (by - ay)) / len;
      if (dist > maxDist) {
        maxDist = dist;
        index = i;
      }
    }
    if (maxDist > tolerance && index > 0) {
      keep[index] = 1;
      stack.push([a, index], [index, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

export type Box = { x0: number; y0: number; x1: number; y1: number };

export const boxesOverlap = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/**
 * A pen stroke: the polyline is subdivided every `step` px and each point is nudged sideways by
 * smooth noise (at most `amp` px), so straight geometry wavers like a hand-inked line.
 */
export function penLine(
  points: Point[],
  noise: (x: number, y: number) => number,
  amp: number,
  step = 4,
): Point[] {
  if (points.length < 2) return points;
  const out: Point[] = [];
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    const len = Math.hypot(bx - ax, by - ay);
    const nx = len ? -(by - ay) / len : 0;
    const ny = len ? (bx - ax) / len : 0;
    const steps = Math.max(1, Math.round(len / step));
    for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
      const t = k / steps;
      const x = ax + (bx - ax) * t;
      const y = ay + (by - ay) * t;
      // Ends stay put so joined strokes still meet.
      const edge = (i === 1 && k === 0) || (i === points.length - 1 && k === steps) ? 0 : 1;
      const w = noise(x * 0.09, y * 0.09) * amp * edge;
      out.push([x + nx * w, y + ny * w]);
    }
  }
  return out;
}
