import type { LineString, MultiLineString, Point as GeoPoint } from 'geojson';
import { mountainSpacing as spacingFor } from '../detail';
import { PALETTE } from '../model';
import type { OsmFeature } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, el, handPoints, handStroke, length, n, pointAlong, polyline, resample, smoothPath } from './dom';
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
/**
 * The space the largest ridge mountain takes up around its point on the ridge line. Ridge names are
 * set clear of it, so the range runs unbroken beside its name.
 */
export const RIDGE_FOOTPRINT = glyphBoxAt('mountain', RIDGE_MOUNTAIN * 1.15);
/** Ridge glyphs sit this fraction of the mountain spacing apart, so ranges overlap. */
const RANGE_PACKING = 0.6;

function glyphBoxAt(kind: ReliefGlyph['kind'], size: number): Box {
  return glyphBox(kind, 0, 0, size);
}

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
    ctx.relief.add(x, y, Math.min(spacing, spacingFor(ctx.detail) * RANGE_PACKING));
    const glyph: ReliefGlyph = { kind, x, y, size, seed: rng() };
    glyphs.push(glyph);
    return glyph;
  };
}

/** Smallest size a summit near the rim is shrunk to before it is left undrawn. */
export const MIN_EDGE_PEAK = 20;

/** The largest size, up to `size`, at which a glyph at (x, y) fits inside the map; null if none does. */
function fitInside(ctx: RenderContext, x: number, y: number, size: number): number | null {
  for (let s = size; s >= MIN_EDGE_PEAK; s *= 0.85) if (ctx.proj.inside(x, y, s * 0.7)) return s;
  return ctx.proj.inside(x, y, MIN_EDGE_PEAK * 0.7) ? MIN_EDGE_PEAK : null;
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
  const mountainSpacing = spacingFor(ctx.detail);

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
    // Near the map's edge a summit is drawn smaller, so it still fits inside the rim with its name.
    const fitted = fitInside(ctx, x, y, hill ? HILL : MIN_MOUNTAIN + (MAX_MOUNTAIN - MIN_MOUNTAIN) * t);
    const glyph = fitted === null ? null : hill
      ? tryPlace('hill', x, y, fitted, mountainSpacing * 0.7, true)
      : tryPlace('mountain', x, y, fitted, mountainSpacing, true);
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
  const mountainSpacing = spacingFor(ctx.detail);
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
    // Ranges overlap: walk the ridge with glyphs closer together than their width,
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


const lerp = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/**
 * One slope from foot to summit, never a clean straight edge: as on hand-drawn maps it breaks at one or two shoulders and notches, placed differently on every slope. `out` pushes
 * the shoulders away from the peak's axis. Returned from foot to summit.
 */
function slope(foot: Point, apex: Point, out: number, rnd: () => number): Point[] {
  const len = Math.hypot(apex[0] - foot[0], apex[1] - foot[1]) || 1;
  const nx = -(apex[1] - foot[1]) / len;
  const ny = (apex[0] - foot[0]) / len;
  const at = (t: number, push: number): Point => {
    const p = lerp(foot, apex, t);
    return [p[0] + nx * push, p[1] + ny * push];
  };
  const pts: Point[] = [foot, at(0.15 + rnd() * 0.15, out * (rnd() - 0.3) * 0.5)];
  const breaks = rnd() < 0.25 ? 0 : rnd() < 0.7 ? 1 : 2;
  let t = 0.35 + rnd() * 0.1;
  for (let b = 0; b < breaks; b++) {
    const size = 0.5 + rnd() * 0.8;
    pts.push(at(t, out * size), at(t + 0.05 + rnd() * 0.06, -out * 0.4 * size));
    t += 0.2 + rnd() * 0.12;
  }
  if (t < 0.85) pts.push(at(0.8 + rnd() * 0.08, out * (rnd() - 0.5) * 0.4));
  pts.push(apex);
  return pts;
}

/**
 * The kinds of mountain drawn: tall spires, saw-toothed
 * crests, twin summits with a saddle, crags that break off in a cliff, and older, rounded domes.
 */
export type PeakShape = 'spire' | 'jagged' | 'twin' | 'crag' | 'dome';

function pickShape(rnd: () => number): PeakShape {
  const r = rnd();
  return r < 0.3 ? 'spire' : r < 0.55 ? 'jagged' : r < 0.7 ? 'twin' : r < 0.85 ? 'crag' : 'dome';
}

/**
 * A peak's outline as two runs that meet at `apex`, the summit whose east face is shaded:
 * `left` from the west foot up to it and `right` from it down to the east foot.
 */
type Profile = { left: Point[]; right: Point[]; apex: Point; solidOk: boolean };

function profile(shape: PeakShape, cx: number, base: number, pw: number, ph: number, skew: number, rnd: () => number): Profile {
  // Crests with several summits need a broader base, or their outer slopes stand near vertical.
  if (shape === 'twin' || shape === 'jagged') {
    pw *= 1.3;
    ph *= 0.92;
  }
  const L: Point = [cx - pw / 2 + (rnd() - 0.5) * pw * 0.1, base + (rnd() - 0.5) * ph * 0.04];
  const R: Point = [cx + pw / 2 + (rnd() - 0.5) * pw * 0.1, base + (rnd() - 0.5) * ph * 0.04];
  const jag = ph * (0.04 + rnd() * 0.05);
  const at = (fx: number, fy: number): Point => [cx + pw * fx, base - ph * fy];
  switch (shape) {
    case 'jagged': {
      // A saw-toothed crest: the summit and one or two lesser teeth falling away to the east.
      const apex = at(-0.12 + skew / pw, 1);
      const right: Point[] = [apex];
      const teeth = 1 + Math.floor(rnd() * 2);
      let x = apex[0];
      let h = 1;
      for (let k = 0; k < teeth; k++) {
        const stepX = (R[0] - x) / (teeth - k + 1);
        h *= 0.62 + rnd() * 0.2;
        right.push([x + stepX * (0.45 + rnd() * 0.15), base - ph * h * (0.72 + rnd() * 0.1)]);
        right.push([x + stepX * (0.85 + rnd() * 0.15), base - ph * h]);
        x += stepX;
      }
      right.push(lerp(right[right.length - 1], R, 0.5 + (rnd() - 0.5) * 0.2), R);
      return { left: slope(L, apex, -jag, rnd), right, apex, solidOk: true };
    }
    case 'twin': {
      // Two summits of nearly equal height either side of a saddle.
      const west = at(-0.18 + (rnd() - 0.5) * 0.06, 0.9 + rnd() * 0.1);
      const saddle = at(0.02 + (rnd() - 0.5) * 0.06, 0.62 + rnd() * 0.1);
      const apex = at(0.18 + (rnd() - 0.5) * 0.06, 0.9 + rnd() * 0.1);
      const left = [...slope(L, west, -jag, rnd), saddle, apex];
      return { left, right: slope(R, apex, jag, rnd).reverse(), apex, solidOk: true };
    }
    case 'crag': {
      // A long western slope up to a summit that breaks off eastwards in a cliff.
      const apex = at(0.12 + rnd() * 0.08, 1);
      // The cliff steps down in broken ledges rather than one sheer drop.
      const a = apex[0] - cx;
      const right: Point[] = [
        apex,
        [cx + a + pw * (0.04 + rnd() * 0.03), base - ph * (0.74 + rnd() * 0.08)],
        [cx + a + pw * (0.1 + rnd() * 0.04), base - ph * (0.62 + rnd() * 0.06)],
        [cx + a + pw * (0.13 + rnd() * 0.04), base - ph * (0.4 + rnd() * 0.08)],
        [cx + pw * (0.38 + rnd() * 0.04), base - ph * (0.14 + rnd() * 0.06)],
        R,
      ];
      return { left: slope(L, apex, -jag * 1.4, rnd), right, apex, solidOk: true };
    }
    case 'dome': {
      // A rounded, weathered summit: no ink-black face, only hatching.
      const top = 0.66 + rnd() * 0.12;
      const peakAt = 0.45 + rnd() * 0.1;
      const arc: Point[] = [];
      for (let k = 0; k <= 10; k++) {
        const t = k / 10;
        const u = t < peakAt ? (t / peakAt) * 0.5 : 0.5 + ((t - peakAt) / (1 - peakAt)) * 0.5;
        arc.push([L[0] + (R[0] - L[0]) * t, base - ph * top * Math.pow(Math.sin(Math.PI * u), 0.85)]);
      }
      arc[0] = L;
      arc[10] = R;
      const mid = Math.round(peakAt * 10);
      return { left: arc.slice(0, mid + 1), right: arc.slice(mid), apex: arc[mid], solidOk: false };
    }
    default: {
      const apex: Point = [cx + skew, base - ph];
      return { left: slope(L, apex, -jag, rnd), right: slope(R, apex, jag, rnd).reverse(), apex, solidOk: true };
    }
  }
}

/** Numbers each peak's clip path; reset per map. */
let peakClipCount = 0;

/** Stroke width for one pen stroke: the pressure of a real nib is never quite the same twice. */
const pressure = (base: number, rnd: () => number) => n(base * (0.85 + rnd() * 0.3));

/**
 * A peak in the manner of old hand-drawn maps: a pen outline over
 * parchment, the east face inked solid (large peaks) or hatched, short strokes on the lit west
 * face, and a skirt stroke or two at the foot. Shading is clipped to the outline, so no stroke
 * strays outside the mountain. The two slopes are separate pen strokes meeting at the summit.
 */
export function drawPeak(
  ctx: Pick<RenderContext, 'defs' | 'id'>,
  group: SVGGElement,
  cx: number,
  base: number,
  pw: number,
  ph: number,
  skew: number,
  rnd: () => number,
  strokeWidth: number,
  shape = pickShape(rnd),
): void {
  const prof = profile(shape, cx, base, pw, ph, skew, rnd);
  const hand = { jitter: Math.max(0.3, ph * 0.006), wobble: Math.max(0.4, ph * 0.01), bow: 0.01, step: 3 };
  const left = handPoints(prof.left, rnd, hand);
  const right = handPoints(prof.right, rnd, hand);
  const apex = left[left.length - 1];
  const L = left[0];
  const R = right[right.length - 1];
  const outline = [...left, ...right.slice(1)];

  // Parchment behind the outline, so peaks in front hide those behind; the same shape clips shading.
  const d = polyline(outline, true);
  el('path', { d, fill: PALETTE.parchment }, group);
  const clipId = ctx.id(`peak-${peakClipCount++}`);
  el('path', { d }, el('clipPath', { id: clipId }, ctx.defs));
  const shading = el('g', { 'clip-path': `url(#${clipId})` }, group);

  // East face: a solid wedge between the right slope and an inner line falling from the summit.
  const innerFoot: Point = [apex[0] + (R[0] - apex[0]) * (0.1 + rnd() * 0.3), base];
  const solid = prof.solidOk && ph >= SOLID_FACE_HEIGHT;
  if (solid) {
    const inner = handPoints([apex, lerp(apex, innerFoot, 0.4 + rnd() * 0.2), innerFoot], rnd, { ...hand, bow: 0.03 });
    el('path', { d: polyline([...right, ...inner.reverse()], true), fill: PALETTE.ink, 'fill-opacity': 0.9 }, shading);
  }

  const strokes: { d: string; w: number; clipped: boolean }[] = [];
  const line = (pts: Point[], w: number, clipped = true) =>
    strokes.push({ d: handStroke(pts, rnd, { jitter: 0.3, wobble: 0.35, bow: 0.05, step: 3 }), w, clipped });
  const rightLength = length(right);
  const leftLength = length(left);

  if (!solid) {
    // Shade the east face: either strokes running across it towards the face line, or strokes
    // running down the slope.
    const down = rnd() < 0.45;
    const count = 3 + Math.round(ph / 9) + Math.floor(rnd() * 2);
    for (let k = 0; k < count; k++) {
      const t = 0.1 + (0.78 * (k + 0.25 + rnd() * 0.5)) / count;
      const p = pointAlong(right, rightLength * t).p;
      if (down) {
        const drop = ph * (0.25 + rnd() * 0.3) * (1 - t * 0.6);
        line([p, [p[0] - drop * (0.2 + rnd() * 0.15), p[1] + drop]], strokeWidth * 0.55);
      } else {
        const q = lerp(apex, innerFoot, t + (rnd() - 0.5) * 0.06);
        line([p, lerp(p, q, 0.6 + rnd() * 0.4)], strokeWidth * 0.55);
      }
    }
  }
  // West face: a few short strokes reaching in from the left slope.
  const west = 1 + Math.round(ph / 18) + Math.floor(rnd() * 2);
  for (let k = 0; k < west; k++) {
    const p = pointAlong(left, leftLength * (0.2 + (0.6 * (k + 0.25 + rnd() * 0.5)) / west)).p;
    const reach = pw * (0.08 + rnd() * 0.12);
    line([p, [p[0] + reach, p[1] + reach * (0.15 + rnd() * 0.25)]], strokeWidth * 0.5);
  }
  // Skirts: a stroke or two trailing out along the ground from the foot.
  if (rnd() < 0.7) line([L, [L[0] - pw * (0.08 + rnd() * 0.2), L[1] - ph * 0.02 * rnd()]], strokeWidth * 0.55, false);
  if (rnd() < 0.5) line([R, [R[0] + pw * (0.06 + rnd() * 0.18), R[1] - ph * 0.02 * rnd()]], strokeWidth * 0.55, false);

  // The outline: two pen strokes that meet at the summit.
  strokes.push({ d: smoothPath(left), w: strokeWidth, clipped: false }, { d: smoothPath(right), w: strokeWidth, clipped: false });

  for (const s of strokes) {
    el('path', {
      d: s.d,
      fill: 'none',
      stroke: PALETTE.ink,
      'stroke-width': pressure(s.w, rnd),
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }, s.clipped ? shading : group);
  }
}

/** Layer 9: hills and mountains, drawn back to front so nearer peaks overlap those behind. */
export function drawRelief(ctx: RenderContext, layer: SVGGElement, glyphs: ReliefGlyph[]): void {
  const sorted = [...glyphs].sort((a, b) => a.y - b.y || a.x - b.x);
  peakClipCount = 0;
  let hillStrokes = '';

  for (const g of sorted) {
    const rnd = mulberry32(Math.floor(g.seed * 2 ** 32));
    if (g.kind === 'hill') {
      // A low pen arc with two short strokes of shading underneath.
      const w = g.size;
      const h = g.size * 0.42;
      const base = g.y + h * 0.4;
      // Lopsided: the crest sits off-centre and the two ends rarely land level.
      const crest = 0.35 + rnd() * 0.3;
      const arc: Point[] = [];
      for (let k = 0; k <= 8; k++) {
        const t = k / 8;
        const u = t < crest ? (t / crest) * 0.5 : 0.5 + ((t - crest) / (1 - crest)) * 0.5;
        arc.push([g.x - w / 2 + w * t, base - Math.sin(Math.PI * u) * h * (0.85 + rnd() * 0.25)]);
      }
      hillStrokes += handStroke(arc, rnd, { jitter: 0.4, wobble: 0.6, overshoot: 1.5, step: 3 });
      const shading = 1 + Math.floor(rnd() * 3);
      for (let k = 0; k < shading; k++) {
        const hx = g.x + w * (0.05 + k * 0.15 + rnd() * 0.08);
        const hy = base - h * (0.6 - k * 0.18) + (rnd() - 0.5) * 2;
        const reach = 0.08 + rnd() * 0.08;
        hillStrokes += handStroke([[hx, hy], [hx + w * reach, hy + h * (0.25 + rnd() * 0.2)]], rnd, { jitter: 0.4, wobble: 0.3, step: 3 });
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
    // No two mountains share proportions: width, height and lean vary per glyph.
    const vary = (lo: number, hi: number) => lo + rnd() * (hi - lo);
    if (sub >= 1) {
      drawPeak(ctx, group, g.x + side * h * vary(0.38, 0.55), base - h * vary(0.02, 0.08), h * vary(0.75, 0.95),
        h * vary(0.5, 0.7), h * vary(-0.06, 0.12), rnd, stroke * 0.85);
    }
    if (sub >= 2) {
      drawPeak(ctx, group, g.x - side * h * vary(0.4, 0.56), base - h * vary(0.0, 0.06), h * vary(0.65, 0.85),
        h * vary(0.4, 0.56), h * vary(-0.1, 0.04), rnd, stroke * 0.8);
    }
    drawPeak(ctx, group, g.x, base, h * vary(0.85, 1.08), h * vary(0.92, 1.06), (rnd() - 0.5) * h * 0.26, rnd, stroke);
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
