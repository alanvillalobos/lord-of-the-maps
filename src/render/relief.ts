import type { LineString, MultiLineString, Point as GeoPoint } from 'geojson';
import { RELIEF_PARAMS } from '../detail';
import { PALETTE } from '../model';
import type { OsmFeature } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, el, length, n, polyline, resample } from './dom';

/**
 * Mountains come straight from OpenStreetMap: a glyph on every mapped peak (sized by its recorded
 * height relative to the map's other peaks) and a chain of glyphs along every mapped ridge.
 */
export type ReliefGlyph = { kind: 'mountain' | 'hill'; x: number; y: number; size: number; seed: number };

const MIN_MOUNTAIN = 30;
const MAX_MOUNTAIN = 70;
const RIDGE_MOUNTAIN = 38;
const HILL = 27;

export function glyphBox(kind: ReliefGlyph['kind'], x: number, y: number, size: number): Box {
  if (kind === 'mountain') {
    const w = size * 0.85;
    return { x0: x - w, y0: y - size * 0.6, x1: x + w, y1: y + size * 0.42 };
  }
  return { x0: x - size * 0.55, y0: y - size * 0.45, x1: x + size * 0.55, y1: y + size * 0.2 };
}


function tryPlaceFactory(ctx: RenderContext, glyphs: ReliefGlyph[], stream: string) {
  const rng = ctx.random.fork(stream).rng;
  return (kind: ReliefGlyph['kind'], x: number, y: number, size: number, spacing: number, ignoreBlocked = false) => {
    if (!ctx.proj.inside(x, y, size * 0.7)) return null;
    if (!ctx.relief.free(x, y, spacing)) return null;
    const box = glyphBox(kind, x, y, size);
    if (!ignoreBlocked && ctx.blocked.hitsBox(box)) return null;
    ctx.relief.add(x, y, spacing);
    ctx.blocked.addBox(box);
    const glyph: ReliefGlyph = { kind, x, y, size, seed: rng() };
    glyphs.push(glyph);
    return glyph;
  };
}

const elevation = (f: OsmFeature) => {
  const v = Number.parseFloat(f.properties.ele ?? '');
  return Number.isFinite(v) ? v : null;
};

/**
 * Peaks are placed before labels, highest first, so each summit keeps its own mountain and its name
 * is set beside it. Returns the glyphs keyed by peak, for the label placer to keep clear of.
 */
export function placePeaks(ctx: RenderContext): Map<OsmFeature, ReliefGlyph> {
  const placed = new Map<OsmFeature, ReliefGlyph>();
  const glyphs: ReliefGlyph[] = [];
  const tryPlace = tryPlaceFactory(ctx, glyphs, 'peaks');
  const { mountainSpacing } = RELIEF_PARAMS[ctx.detail.relief];

  const known = ctx.osm.peaks.map(elevation).filter((v): v is number => v !== null);
  const lo = known.length ? Math.min(...known) : 0;
  const hi = known.length ? Math.max(...known) : 0;
  const range = hi - lo;
  const peaks = [...ctx.osm.peaks].sort((a, b) => (elevation(b) ?? -Infinity) - (elevation(a) ?? -Infinity));

  for (const peak of peaks) {
    const [lon, lat] = (peak.geometry as GeoPoint).coordinates;
    const [x, y] = ctx.proj.project(lon, lat);
    const ele = elevation(peak);
    const t = ele === null || range < 1 ? 0.5 : (ele - lo) / range;
    // The lowest third of the map's summits read better as hills, when the map has real relief.
    const hill = range >= 150 && t < 0.33;
    const glyph = hill
      ? tryPlace('hill', x, y, HILL, mountainSpacing * 0.7, true)
      : tryPlace('mountain', x, y, MIN_MOUNTAIN + (MAX_MOUNTAIN - MIN_MOUNTAIN) * t, mountainSpacing, true);
    if (glyph) placed.set(peak, glyph);
  }
  return placed;
}

/** Ridges are placed after labels: glyphs walk along each ridge line, avoiding names and water. */
export function placeRidges(ctx: RenderContext): ReliefGlyph[] {
  const glyphs: ReliefGlyph[] = [];
  const tryPlace = tryPlaceFactory(ctx, glyphs, 'ridges');
  const { mountainSpacing } = RELIEF_PARAMS[ctx.detail.relief];
  const noise = ctx.random.noise;

  for (const ridge of ctx.osm.ridges) {
    const g = ridge.geometry as LineString | MultiLineString;
    const lines = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
    for (const coords of lines) {
      const pts: Point[] = coords.map(([lon, lat]) => ctx.proj.project(lon, lat));
      if (length(pts) < 4) continue;
      // Walk the ridge at half spacing; the spacing check thins it to one glyph per step.
      for (const [x, y] of resample(pts, mountainSpacing / 2)) {
        const size = RIDGE_MOUNTAIN * (0.85 + 0.3 * ((noise(x * 0.01, y * 0.01) + 1) / 2));
        tryPlace('mountain', x, y, size, mountainSpacing);
      }
    }
  }
  return glyphs;
}

function drawPeak(
  group: SVGGElement,
  cx: number,
  base: number,
  pw: number,
  ph: number,
  skew: number,
  wobble: (x: number, y: number) => number,
  strokeWidth: number,
): void {
  const L: Point = [cx - pw / 2, base];
  const A: Point = [cx + skew, base - ph];
  const R: Point = [cx + pw / 2, base];
  const mid = (p: Point, q: Point, k: number): Point => {
    const mx = (p[0] + q[0]) / 2;
    const my = (p[1] + q[1]) / 2;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const w = wobble(mx, my) * k;
    return [mx + (-(q[1] - p[1]) / len) * w, my + ((q[0] - p[0]) / len) * w];
  };
  const LA = mid(L, A, ph * 0.05);
  const AR = mid(A, R, ph * 0.05);
  const foot: Point = [cx + skew * 0.35 + pw * 0.08, base];

  el('path', { d: polyline([L, LA, A, AR, R], true), fill: PALETTE.parchment }, group);
  el('path', { d: polyline([A, AR, R, foot], true), fill: PALETTE.highland, 'fill-opacity': 0.5 }, group);

  let strokes = polyline([L, LA, A, AR, R]);
  // Short ridge line falling from the summit.
  const ridgeEnd: Point = [A[0] + (foot[0] - A[0]) * 0.55, A[1] + (foot[1] - A[1]) * 0.55];
  strokes += polyline([A, ridgeEnd]);
  // Hatching on the shadowed (windward) face, finer than the outline.
  let hatches = '';
  const hatchCount = 2 + Math.round(ph / 14);
  for (let k = 0; k < hatchCount; k++) {
    const tt = 0.22 + (0.62 * (k + 0.5)) / hatchCount;
    const sx = L[0] + (A[0] - L[0]) * tt;
    const sy = L[1] + (A[1] - L[1]) * tt;
    const len = (base - sy) * 0.42;
    hatches += polyline([[sx + 1.5, sy + 1.5], [sx + 1.5 + len * 0.32, sy + 1.5 + len]]);
  }
  el('path', {
    d: hatches,
    fill: 'none',
    stroke: PALETTE.ink,
    'stroke-width': n(strokeWidth * 0.55),
    'stroke-linecap': 'round',
  }, group);
  el('path', {
    d: strokes,
    fill: 'none',
    stroke: PALETTE.ink,
    'stroke-width': n(strokeWidth),
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }, group);
}

/** Layer 9: hills and mountains, drawn back to front. */
export function drawRelief(ctx: RenderContext, layer: SVGGElement, glyphs: ReliefGlyph[]): void {
  const noise = ctx.random.noise;
  const sorted = [...glyphs].sort((a, b) => a.y - b.y || a.x - b.x);
  let hillStrokes = '';

  for (const g of sorted) {
    if (g.kind === 'hill') {
      const w = g.size;
      const h = g.size * 0.42;
      const base = g.y + h * 0.4;
      const lift = noise(g.x * 0.05, g.y * 0.05) * 1.5;
      hillStrokes += `M${n(g.x - w / 2)},${n(base)}C${n(g.x - w / 4)},${n(base - h * 1.3 + lift)} ${n(g.x + w / 4)},${n(base - h * 1.3 - lift)} ${n(g.x + w / 2)},${n(base)}`;
      for (let k = 0; k < 2; k++) {
        const hx = g.x + w * (0.12 + k * 0.16);
        const hy = base - h * (0.62 - k * 0.22);
        hillStrokes += `M${n(hx)},${n(hy)}l${n(1.2)},${n(h * 0.45)}`;
      }
      continue;
    }

    const group = el('g', {}, layer);
    const h = g.size;
    const base = g.y + h * 0.42;
    const wobble = (x: number, y: number) => noise(x * 0.08, y * 0.08);
    const sub = g.seed < 0.35 ? 0 : g.seed < 0.75 ? 1 : 2;
    const stroke = 1.1 + h * 0.022;
    const side = g.seed * 7 % 1 < 0.5 ? -1 : 1;
    if (sub >= 1) drawPeak(group, g.x + side * h * 0.42, base - h * 0.04, h * 0.95, h * 0.62, h * 0.05, wobble, stroke * 0.85);
    if (sub >= 2) drawPeak(group, g.x - side * h * 0.45, base - h * 0.02, h * 0.85, h * 0.5, -h * 0.04, wobble, stroke * 0.8);
    drawPeak(group, g.x, base, h * 1.15, h, (g.seed - 0.5) * h * 0.2, wobble, stroke);
  }

  if (hillStrokes) {
    el('path', {
      d: hillStrokes,
      fill: 'none',
      stroke: PALETTE.ink,
      'stroke-width': 1.3,
      'stroke-linecap': 'round',
      'stroke-opacity': 0.85,
    }, layer);
  }
}
