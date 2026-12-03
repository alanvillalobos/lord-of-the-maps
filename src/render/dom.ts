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

export type HandOptions = {
  /** Random displacement of each vertex, px. */
  jitter?: number;
  /** Amplitude of the stroke's own slow waver, px. */
  wobble?: number;
  /** Open strokes: sideways bow at the middle, as a fraction of the stroke's length. */
  bow?: number;
  /** Open strokes: how far the pen may run past (or stop short of) each end, px. */
  overshoot?: number;
  /** Subdivision step, px. */
  step?: number;
  closed?: boolean;
};

/**
 * Points for a stroke as a hand draws it, unique to this stroke: vertices land a little off,
 * the line bows and wavers with a rhythm of its own, and open strokes over- or undershoot their
 * ends. Corners survive because each segment is subdivided separately.
 */
export function handPoints(points: Point[], rnd: () => number, options: HandOptions = {}): Point[] {
  const { jitter = 0, wobble = 0, bow = 0, overshoot = 0, step = 4, closed = false } = options;
  if (points.length < 2) return points.slice();
  let pts: Point[] = points.map(([x, y]) => [x + (rnd() - 0.5) * 2 * jitter, y + (rnd() - 0.5) * 2 * jitter]);
  if (closed) {
    pts.push(pts[0]);
  } else if (overshoot) {
    const extend = (a: Point, b: Point): Point => {
      const len = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
      const k = (overshoot * (rnd() * 1.3 - 0.3)) / len;
      return [a[0] + (a[0] - b[0]) * k, a[1] + (a[1] - b[1]) * k];
    };
    pts[0] = extend(pts[0], pts[1]);
    pts[pts.length - 1] = extend(pts[pts.length - 1], pts[pts.length - 2]);
  }
  const total = length(pts) || 1;
  // Integer frequencies keep closed outlines continuous where they meet.
  const f1 = 1 + Math.floor(rnd() * 2);
  const f2 = 3 + Math.floor(rnd() * 3);
  const p1 = rnd() * Math.PI * 2;
  const p2 = rnd() * Math.PI * 2;
  const bowAmount = (rnd() - 0.5) * 2 * bow * total;
  const out: Point[] = [];
  let walked = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const seg = Math.hypot(bx - ax, by - ay);
    const nx = seg ? -(by - ay) / seg : 0;
    const ny = seg ? (bx - ax) / seg : 0;
    const steps = Math.max(1, Math.round(seg / step));
    for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
      if (closed && i === pts.length - 1 && k === steps) break;
      const t = (walked + (seg * k) / steps) / total;
      const wave = wobble * (0.65 * Math.sin(2 * Math.PI * f1 * t + p1) + 0.35 * Math.sin(2 * Math.PI * f2 * t + p2));
      const shift = closed ? wave : wave * Math.sin(Math.PI * t) + bowAmount * Math.sin(Math.PI * t);
      out.push([ax + ((bx - ax) * k) / steps + nx * shift, ay + ((by - ay) * k) / steps + ny * shift]);
    }
    walked += seg;
  }
  return out;
}

/** A smooth path through points (Catmull–Rom converted to cubic Béziers). */
export function smoothPath(points: Point[], closed = false): string {
  const m = points.length;
  if (m < 3) return polyline(points, closed);
  const at = (i: number) => (closed ? points[(i + m) % m] : points[Math.max(0, Math.min(m - 1, i))]);
  let d = `M${n(points[0][0])},${n(points[0][1])}`;
  const last = closed ? m : m - 1;
  for (let i = 0; i < last; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    d += `C${n(p1[0] + (p2[0] - p0[0]) / 6)},${n(p1[1] + (p2[1] - p0[1]) / 6)} ` +
      `${n(p2[0] - (p3[0] - p1[0]) / 6)},${n(p2[1] - (p3[1] - p1[1]) / 6)} ${n(p2[0])},${n(p2[1])}`;
  }
  return closed ? `${d}Z` : d;
}

/** A hand-drawn stroke as path data. */
export const handStroke = (points: Point[], rnd: () => number, options: HandOptions = {}) =>
  smoothPath(handPoints(points, rnd, options), options.closed);
