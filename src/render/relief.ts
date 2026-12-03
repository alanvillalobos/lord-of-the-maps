import type { LineString, MultiLineString, Point as GeoPoint } from 'geojson';
import { RELIEF_PARAMS } from '../detail';
import { PALETTE } from '../model';
import type { OsmFeature } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, el, length, n, penLine, polyline, resample } from './dom';
import { mulberry32 } from './random';

/**
 * Mountains come straight from OpenStreetMap: a glyph on every mapped peak (sized by its recorded
 * height relative to the map's other peaks) and a chain of glyphs along every mapped ridge.
 */
export type ReliefGlyph = { kind: 'mountain' | 'hill'; x: number; y: number; size: number; seed: number };

const MIN_MOUNTAIN = 30;
const MAX_MOUNTAIN = 70;
const RIDGE_MOUNTAIN = 38;
const HILL = 27;
/** Only peaks at least this tall get a solid-inked east face; the rest are hatched. */
const SOLID_FACE_HEIGHT = 46;
/** Ridge glyphs sit this fraction of the mountain spacing apart, so ranges overlap. */
const RANGE_PACKING = 0.6;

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
    // Mountains may overlap one another (ranges are drawn that way); their boxes are added to the
    // collision mask only once all relief is placed, so trees keep clear of them. Each glyph
    // reserves only range spacing around itself: summits still keep their full spacing from one
    // another (they ask with it), but range peaks may pack in beside them.
    ctx.relief.add(x, y, Math.min(spacing, RELIEF_PARAMS[ctx.detail.relief].mountainSpacing * RANGE_PACKING));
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

/** Summits closer than this many mountain spacings are joined by a ridge of smaller peaks. */
const SUMMIT_LINK = 3.4;

/**
 * Ridges are placed after labels: glyphs walk along each mapped ridge line, and along links between
 * neighbouring summits (each to its two nearest, never across water), so peaks read as ranges.
 */
export function placeRidges(ctx: RenderContext, peaks: Map<OsmFeature, ReliefGlyph>): ReliefGlyph[] {
  const glyphs: ReliefGlyph[] = [];
  const tryPlace = tryPlaceFactory(ctx, glyphs, 'ridges');
  const { mountainSpacing } = RELIEF_PARAMS[ctx.detail.relief];
  const noise = ctx.random.noise;

  const ridgeLines: { pts: Point[]; scale: number }[] = [];
  for (const ridge of ctx.osm.ridges) {
    const g = ridge.geometry as LineString | MultiLineString;
    const lines = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
    for (const coords of lines) ridgeLines.push({ pts: coords.map(([lon, lat]) => ctx.proj.project(lon, lat)), scale: 1 });
  }

  const summits = [...peaks.values()].filter((g) => g.kind === 'mountain');
  const linked = new Set<string>();
  summits.forEach((a, i) => {
    const near = summits
      .map((b, j) => ({ b, j, d: Math.hypot(b.x - a.x, b.y - a.y) }))
      .filter(({ j, d }) => j !== i && d < mountainSpacing * SUMMIT_LINK)
      .sort((p, q) => p.d - q.d)
      .slice(0, 2);
    for (const { b, j, d } of near) {
      const key = i < j ? `${i}-${j}` : `${j}-${i}`;
      if (linked.has(key)) continue;
      linked.add(key);
      // Mountains don't march across lakes or rivers.
      let wet = false;
      for (let t = 0.1; t <= 0.9 && !wet; t += 6 / d) wet = ctx.water.at(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
      if (!wet) ridgeLines.push({ pts: [[a.x, a.y], [b.x, b.y]], scale: 0.72 });
    }
  });

  for (const { pts, scale } of ridgeLines) {
    if (length(pts) < 4) continue;
    // Tolkien's ranges overlap: walk the ridge with glyphs closer together than their width,
    // and flank it with smaller foothill peaks on alternating sides.
    const step = mountainSpacing * RANGE_PACKING;
    const samples = resample(pts, step / 2);
    samples.forEach(([x, y], i) => {
      const size = RIDGE_MOUNTAIN * scale * (0.85 + 0.3 * ((noise(x * 0.01, y * 0.01) + 1) / 2));
      if (!tryPlace('mountain', x, y, size, step)) return;
      const [px, py] = samples[Math.min(samples.length - 1, i + 1)];
      const [qx, qy] = samples[Math.max(0, i - 1)];
      const len = Math.hypot(px - qx, py - qy) || 1;
      const side = i % 2 === 0 ? 1 : -1;
      const off = size * 0.6 * side;
      tryPlace('mountain', x + (-(py - qy) / len) * off, y + ((px - qx) / len) * off, size * 0.62, step * 0.8);
    });
  }
  return glyphs;
}

type Noise = (x: number, y: number) => number;

const lerp = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/**
 * One slope from foot to summit with a shoulder and a notch part-way up, as in the Wilderland
 * Misty Mountains: never a clean straight edge. `out` pushes the shoulder away from the peak's axis.
 */
function slope(foot: Point, apex: Point, out: number, rnd: () => number): Point[] {
  const at = 0.45 + rnd() * 0.15;
  const len = Math.hypot(apex[0] - foot[0], apex[1] - foot[1]) || 1;
  const nx = (-(apex[1] - foot[1]) / len) * out;
  const ny = ((apex[0] - foot[0]) / len) * out;
  const shoulder = lerp(foot, apex, at);
  const notch = lerp(foot, apex, at + 0.08);
  return [
    foot,
    lerp(foot, apex, at * 0.5),
    [shoulder[0] + nx, shoulder[1] + ny],
    [notch[0] - nx * 0.4, notch[1] - ny * 0.4],
    lerp(foot, apex, 0.82),
    apex,
  ];
}

/**
 * A peak in the manner of Tolkien's Wilderland: a jagged pen outline over parchment, the east face
 * inked solid (large peaks) or hatched (small ones), short horizontal strokes on the lit west face,
 * and a few skirt strokes trailing from the foot.
 */
function drawPeak(
  group: SVGGElement,
  cx: number,
  base: number,
  pw: number,
  ph: number,
  skew: number,
  rnd: () => number,
  noise: Noise,
  strokeWidth: number,
): void {
  const L: Point = [cx - pw / 2, base];
  const A: Point = [cx + skew, base - ph];
  const R: Point = [cx + pw / 2, base];
  const left = slope(L, A, -ph * (0.05 + rnd() * 0.06), rnd);
  const right = slope(R, A, ph * (0.05 + rnd() * 0.06), rnd).reverse();
  const outline = [...left, ...right.slice(1)];
  const amp = Math.max(0.6, ph * 0.025);
  const inked = penLine(outline, noise, amp, 3);

  el('path', { d: polyline(inked, true), fill: PALETTE.parchment }, group);

  // East face: a solid wedge between the right slope and an inner line falling from the summit.
  const innerFoot: Point = [cx + skew * 0.3 + pw * (0.2 + rnd() * 0.08), base];
  const solid = ph >= SOLID_FACE_HEIGHT;
  if (solid) {
    const inner = penLine([A, lerp(A, innerFoot, 0.5), innerFoot], noise, amp * 1.4, 3);
    const face = [...penLine(right, noise, amp, 3), ...inner.reverse()];
    el('path', { d: polyline(face, true), fill: PALETTE.ink, 'fill-opacity': 0.92 }, group);
  }

  let hatch = '';
  // Most peaks: hatch the east face instead of inking it solid.
  if (!solid) {
    const count = 4 + Math.round(ph / 7);
    for (let k = 0; k < count; k++) {
      const p = lerp(A, R, 0.18 + (0.7 * (k + 0.5)) / count);
      const q = lerp(A, innerFoot, 0.18 + (0.7 * (k + 0.5)) / count);
      hatch += polyline(penLine([p, [q[0] + 1, q[1]]], noise, 0.4, 3));
    }
  }
  // West face: short, near-horizontal strokes reaching in from the left slope.
  const strokes = 2 + Math.round(ph / 16);
  for (let k = 0; k < strokes; k++) {
    const p = lerp(L, A, 0.25 + (0.6 * (k + 0.5)) / strokes);
    const reach = pw * (0.12 + rnd() * 0.1);
    hatch += polyline(penLine([[p[0] + 1.5, p[1] + 1], [p[0] + 1.5 + reach, p[1] + 1 + reach * 0.22]], noise, 0.4, 3));
  }
  // Skirts: one or two strokes trailing out from the foot.
  hatch += polyline(penLine([L, [L[0] - pw * (0.15 + rnd() * 0.2), L[1] - ph * 0.04]], noise, 0.6, 3));
  if (rnd() < 0.6) hatch += polyline(penLine([R, [R[0] + pw * (0.12 + rnd() * 0.18), R[1] - ph * 0.03]], noise, 0.6, 3));

  el('path', {
    d: hatch,
    fill: 'none',
    stroke: PALETTE.ink,
    'stroke-width': n(strokeWidth * 0.6),
    'stroke-linecap': 'round',
  }, group);
  el('path', {
    d: polyline(inked),
    fill: 'none',
    stroke: PALETTE.ink,
    'stroke-width': n(strokeWidth),
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }, group);
}

/** Layer 9: hills and mountains, drawn back to front so nearer peaks overlap those behind. */
export function drawRelief(ctx: RenderContext, layer: SVGGElement, glyphs: ReliefGlyph[]): void {
  const noise = ctx.random.noise;
  const sorted = [...glyphs].sort((a, b) => a.y - b.y || a.x - b.x);
  let hillStrokes = '';

  for (const g of sorted) {
    const rnd = mulberry32(Math.floor(g.seed * 2 ** 32));
    if (g.kind === 'hill') {
      // A low pen arc with two short strokes of shading underneath, as on the Beleriand map.
      const w = g.size;
      const h = g.size * 0.42;
      const base = g.y + h * 0.4;
      const arc: Point[] = [];
      for (let k = 0; k <= 8; k++) {
        const t = k / 8;
        arc.push([g.x - w / 2 + w * t, base - Math.sin(Math.PI * t) * h * (1 + (rnd() - 0.5) * 0.15)]);
      }
      hillStrokes += polyline(penLine(arc, noise, 0.6, 3));
      for (let k = 0; k < 2; k++) {
        const hx = g.x + w * (0.1 + k * 0.17);
        const hy = base - h * (0.55 - k * 0.2);
        hillStrokes += polyline(penLine([[hx, hy], [hx + w * 0.12, hy + h * 0.35]], noise, 0.3, 3));
      }
      continue;
    }

    const group = el('g', {}, layer);
    const h = g.size;
    const base = g.y + h * 0.42;
    const sub = g.seed < 0.3 ? 0 : g.seed < 0.7 ? 1 : 2;
    const stroke = 0.9 + h * 0.018;
    const side = rnd() < 0.5 ? -1 : 1;
    // Lesser peaks behind the main one, so a single glyph already reads as a small massif.
    if (sub >= 1) drawPeak(group, g.x + side * h * 0.45, base - h * 0.05, h * 0.85, h * 0.6, h * 0.06, rnd, noise, stroke * 0.85);
    if (sub >= 2) drawPeak(group, g.x - side * h * 0.48, base - h * 0.03, h * 0.75, h * 0.48, -h * 0.05, rnd, noise, stroke * 0.8);
    drawPeak(group, g.x, base, h * 0.95, h, (rnd() - 0.5) * h * 0.22, rnd, noise, stroke);
  }

  if (hillStrokes) {
    el('path', {
      d: hillStrokes,
      fill: 'none',
      stroke: PALETTE.ink,
      'stroke-width': 1.2,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }, layer);
  }
}
