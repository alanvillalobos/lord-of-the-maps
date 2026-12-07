import type { FeatureCollection, Geometry, Position } from 'geojson';
import { PALETTE } from '../model';
import type { OsmFeature } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { el, length, pointInRing, polyline, resample, simplify } from './dom';

export type PolygonRings = Point[][]; // first ring exterior, the rest holes

const collection = (features: OsmFeature[]): FeatureCollection => ({ type: 'FeatureCollection', features });

/** Project a (Multi)Polygon into SVG-space rings. */
export function projectPolygons(ctx: RenderContext, geometry: Geometry): PolygonRings[] {
  const ring = (r: Position[]) => r.map(([lon, lat]) => ctx.proj.project(lon, lat));
  if (geometry.type === 'Polygon') return [geometry.coordinates.map(ring)];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.map((poly) => poly.map(ring));
  return [];
}

/**
 * The visible outline of a ring: its segments minus any lying along a vector-tile edge, where the
 * shape was cut rather than where the real shoreline or forest edge is.
 */
export function outlineRuns(ctx: RenderContext, ring: Point[]): Point[][] {
  const runs: Point[][] = [];
  let run: Point[] = [];
  const onEdge = (a: Point, b: Point) =>
    ctx.proj.onTileEdge(a[0], a[1]) && ctx.proj.onTileEdge(b[0], b[1]) &&
    (Math.abs(a[0] - b[0]) < 0.6 || Math.abs(a[1] - b[1]) < 0.6);
  for (let i = 1; i < ring.length; i++) {
    if (onEdge(ring[i - 1], ring[i])) {
      if (run.length > 1) runs.push(run);
      run = [];
      continue;
    }
    if (run.length === 0) run.push(ring[i - 1]);
    run.push(ring[i]);
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

/**
 * Rejoin polygon features that vector tiles cut apart. Pieces that meet along a tile cut (and the
 * parts of one multipolygon) end up in the same group, so a lake or field is treated as a whole.
 */
export function groupAcrossTiles(ctx: RenderContext, features: OsmFeature[]): OsmFeature[][] {
  const parent = features.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const union = (a: number, b: number) => {
    parent[find(a)] = find(b);
  };

  // Sample every tile-cut segment; pieces on either side of a cut share the same samples.
  const owner = new Map<string, number>();
  const { onTileEdge } = ctx.proj;
  features.forEach((f, i) => {
    for (const rings of projectPolygons(ctx, f.geometry)) {
      for (const ring of rings) {
        for (let k = 1; k < ring.length; k++) {
          const [ax, ay] = ring[k - 1];
          const [bx, by] = ring[k];
          if (!onTileEdge(ax, ay) || !onTileEdge(bx, by)) continue;
          const vertical = Math.abs(ax - bx) < 0.6;
          if (!vertical && Math.abs(ay - by) >= 0.6) continue;
          const steps = Math.max(1, Math.floor(Math.hypot(bx - ax, by - ay) / 3));
          for (let s = 0; s <= steps; s++) {
            const x = ax + ((bx - ax) * s) / steps;
            const y = ay + ((by - ay) * s) / steps;
            const across = Math.round(vertical ? x : y);
            const along = Math.round((vertical ? y : x) / 3);
            for (let d = -1; d <= 1; d++) {
              const other = owner.get(`${vertical ? 'v' : 'h'}${across + d}:${along}`);
              if (other !== undefined) union(other, i);
            }
            owner.set(`${vertical ? 'v' : 'h'}${across}:${along}`, i);
          }
        }
      }
    }
  });

  const groups = new Map<number, OsmFeature[]>();
  features.forEach((f, i) => {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), f]);
  });
  return [...groups.values()];
}

/**
 * Outline path data for polygon features, without tile seams. A `tolerance` (px) thins the points:
 * a detailed coast can carry a point every pixel, more than the map can show and slow to paint.
 */
export function outlinePath(ctx: RenderContext, features: OsmFeature[], tolerance = 0): string {
  let d = '';
  for (const f of features) {
    for (const rings of projectPolygons(ctx, f.geometry)) {
      for (const ring of rings) {
        for (const run of outlineRuns(ctx, ring)) d += polyline(tolerance > 0 ? simplify(run, tolerance) : run);
      }
    }
  }
  return d;
}

/**
 * Simplify a closed ring. Douglas–Peucker measures against the line from first to last point, which
 * for a closed ring is a single point, so the ring is simplified as two halves instead.
 */
function simplifyRing(ring: Point[], tolerance: number): Point[] {
  if (ring.length < 8) return ring;
  const mid = Math.floor(ring.length / 2);
  return [...simplify(ring.slice(0, mid + 1), tolerance).slice(0, -1), ...simplify(ring.slice(mid), tolerance)];
}

/** An irregular line following a shoreline at a distance, out in the water, broken into strokes. */
function rippleLines(ctx: RenderContext, ring: Point[], isHole: boolean, offset: number): Point[][] {
  if (ring.length < 4 || length(ring) < 90) return [];
  // Ripples follow the general run of the shore, not every pier and slipway: offsetting a detailed
  // outline makes the copy cross itself into scribbles. Simplify more for wider ripples.
  const pts = resample(simplifyRing(ring, Math.max(3, offset * 0.6)), 5);
  const count = pts.length;
  if (count < 6) return [];

  const normalAt = (i: number): Point => {
    const [ax, ay] = pts[(i - 1 + count) % count];
    const [bx, by] = pts[(i + 1) % count];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    return [-(by - ay) / len, (bx - ax) / len];
  };

  // Majority vote over a few samples: which side of the ring is the water? As in old-map
  // waterlining, ripples run parallel to the shore out in the water.
  let votes = 0;
  for (let k = 0; k < 7; k++) {
    const i = Math.floor(((k + 0.5) / 7) * count);
    const [nx, ny] = normalAt(i);
    const inside = pointInRing(pts[i][0] + nx * offset, pts[i][1] + ny * offset, ring);
    votes += inside !== isHole ? 1 : -1;
  }
  const sign = votes >= 0 ? 1 : -1;

  const noise = ctx.random.noise;
  const lines: Point[][] = [];
  let current: Point[] = [];
  for (let i = 0; i <= count; i++) {
    const idx = i % count;
    const [x, y] = pts[idx];
    const offCanvas = x < -20 || y < -20 || x > ctx.proj.width + 20 || y > ctx.proj.height + 20;
    // No ripples along tile seams: that edge is a cut, not a shore.
    const gap = offCanvas || ctx.proj.onTileEdge(x, y, 1) || noise(x * 0.011 + offset, y * 0.011) > 0.55;
    if (gap) {
      if (current.length > 2) lines.push(current);
      current = [];
      continue;
    }
    const [nx, ny] = normalAt(idx);
    const d = (offset + noise(x * 0.04, y * 0.04) * 1.5) * sign;
    const px = x + nx * d;
    const py = y + ny * d;
    // In narrow water the ripple would run down the middle like a second outline, and along an
    // edge shared with another piece of the same lake there is no shore: break the line there.
    const far = d * 2.2;
    const shared = ctx.water.at(x - nx * 4 * sign, y - ny * 4 * sign);
    if (shared || !ctx.water.at(px, py) || !ctx.water.at(x + nx * far, y + ny * far)) {
      if (current.length > 2) lines.push(current);
      current = [];
      continue;
    }
    current.push([px, py]);
  }
  if (current.length > 2) lines.push(current);
  return lines;
}

/** Water areas narrower than this on average (px) are drawn without an ink outline. */
const NARROW_WATER = 10;
/** Ponds smaller than this (px²) are drawn without an ink outline too. */
const SMALL_WATER = 1200;

/**
 * Whether a whole water body (all its tile pieces together) is drawn without an outline: a pond,
 * or a thin channel or narrow lake whose mean width (2 × area ÷ shoreline) is under NARROW_WATER.
 * Tile cuts don't count as shoreline.
 */
function isNarrowWater(ctx: RenderContext, body: OsmFeature[]): boolean {
  if (body.some((f) => f.properties.water === 'ocean')) return false;
  const area = body.reduce((sum, f) => sum + ctx.proj.path.area(f), 0);
  if (area < SMALL_WATER) return true;
  let shore = 0;
  for (const f of body) {
    for (const rings of projectPolygons(ctx, f.geometry)) {
      for (const ring of rings) for (const run of outlineRuns(ctx, ring)) shore += length(run);
    }
  }
  return shore > 0 && (2 * area) / shore < NARROW_WATER;
}

function segmentDistance(px: number, py: number, [ax, ay]: Point, [bx, by]: Point): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** Whether two water bodies touch or lie within `gap` px of each other. */
function touches(ctx: RenderContext, a: OsmFeature[], b: OsmFeature[], gap = 3): boolean {
  const boxOf = (body: OsmFeature[]) =>
    body.map((f) => ctx.proj.path.bounds(f)).reduce(([[x0, y0], [x1, y1]], [[u0, v0], [u1, v1]]) =>
      [[Math.min(x0, u0), Math.min(y0, v0)], [Math.max(x1, u1), Math.max(y1, v1)]]);
  const [[ax0, ay0], [ax1, ay1]] = boxOf(a);
  const [[bx0, by0], [bx1, by1]] = boxOf(b);
  if (ax0 > bx1 + gap || bx0 > ax1 + gap || ay0 > by1 + gap || by0 > ay1 + gap) return false;
  const ringsOf = (body: OsmFeature[]) => body.flatMap((f) => projectPolygons(ctx, f.geometry));
  // Only the stretches of b's outline near a can come within `gap` of it: a sea's coast may have
  // tens of thousands of points, and measuring every one against every point of a pond was slow.
  const [lo, hi] = [[ax0 - gap, ay0 - gap], [ax1 + gap, ay1 + gap]];
  const near = (p: Point, q: Point) =>
    Math.max(p[0], q[0]) >= lo[0] && Math.min(p[0], q[0]) <= hi[0] && Math.max(p[1], q[1]) >= lo[1] && Math.min(p[1], q[1]) <= hi[1];
  const others = ringsOf(b).map((poly) => {
    const ring = poly[0];
    const segments: [Point, Point][] = [];
    for (let i = 1; i < ring.length; i++) if (near(ring[i - 1], ring[i])) segments.push([ring[i - 1], ring[i]]);
    return { ring, segments };
  });
  for (const poly of ringsOf(a)) {
    const points = resample(poly[0], 2);
    if (points.length === 0) continue;
    for (const { ring, segments } of others) {
      if (points.some(([x, y]) => segments.some(([s, t]) => segmentDistance(x, y, s, t) < gap))) return true;
      // Nowhere near b's outline, so a lies wholly inside b or wholly outside it: one point decides.
      if (pointInRing(points[0][0], points[0][1], ring)) return true;
    }
  }
  return false;
}

/** Water bodies: lakes, reservoirs, wide rivers and the sea, each piece cut at tile edges. */
export function drawWaterAreas(ctx: RenderContext, layer: SVGGElement): void {
  if (!ctx.osm.waterAreas.length) return;
  const narrowBodies: OsmFeature[][] = [];
  const waterBodies: OsmFeature[][] = [];
  for (const body of groupAcrossTiles(ctx, ctx.osm.waterAreas)) (isNarrowWater(ctx, body) ? narrowBodies : waterBodies).push(body);
  // OSM often maps one lake as several touching polygons. A small piece touching an outlined lake
  // is part of that lake, not a pond, so it gets the outline too (repeated for chains of pieces).
  for (let changed = true; changed;) {
    changed = false;
    for (let i = narrowBodies.length - 1; i >= 0; i--) {
      if (waterBodies.some((body) => touches(ctx, narrowBodies[i], body))) {
        waterBodies.push(...narrowBodies.splice(i, 1));
        changed = true;
      }
    }
  }
  const narrow = narrowBodies.flat();
  const water = waterBodies.flat();
  // Ponds, narrow lakes, drains and thin channels: an inked outline would swallow them into a black
  // squiggle, so they are drawn in water blue alone, widened a little along the shore (not along
  // tile cuts, where the widening would stick out as a bar) so they still read.
  if (narrow.length) {
    el('path', { d: ctx.proj.path(collection(narrow)) ?? '', fill: PALETTE.water }, layer);
    el('path', {
      d: outlinePath(ctx, narrow),
      fill: 'none',
      stroke: PALETTE.water,
      'stroke-width': 2.4,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    }, layer);
  }
  if (!water.length) return;
  // The outline goes down first and the water on top, grown 1.5 px along the shore, so only the
  // outline's outer 1.4 px shows. Where pieces of one lake touch or overlap their shared edges
  // vanish under the water, and slivers of land under 3 px between them close up instead of
  // showing as a heavy double line.
  const grow = 1.5;
  // Thinned well inside the grown margin, so the water still covers the outline's inner edge.
  const shore = outlinePath(ctx, water, 0.6);
  const round = { 'stroke-linejoin': 'round', 'stroke-linecap': 'round' } as const;
  el('path', { d: shore, fill: 'none', stroke: PALETTE.ink, 'stroke-width': 2 * (grow + 1.4), ...round }, layer);
  el('path', { d: ctx.proj.path(collection(water)) ?? '', fill: PALETTE.water, 'fill-rule': 'nonzero' }, layer);
  el('path', { d: shore, fill: 'none', stroke: PALETTE.water, 'stroke-width': 2 * grow, ...round }, layer);

  const ripples: string[] = [];
  for (const f of water) {
    // The sea gets a second, wider ripple line, as on engraved coastal charts.
    const offsets = f.properties.water === 'ocean' ? [8, 16] : [6];
    for (const rings of projectPolygons(ctx, f.geometry)) {
      rings.forEach((ring, i) => {
        for (const offset of offsets) for (const line of rippleLines(ctx, ring, i > 0, offset)) ripples.push(polyline(line));
      });
    }
  }
  if (ripples.length) {
    el('path', {
      d: ripples.join(''),
      fill: 'none',
      stroke: PALETTE.inkSoft,
      'stroke-width': 0.9,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'stroke-opacity': 0.65,
    }, layer);
  }
}

const WATERWAY_STYLE = {
  river: { under: 7, over: 2.1 },
  canal: { under: 5, over: 1.5 },
  stream: { under: 3, over: 0.9 },
} as const;

/** Layer 6: rivers, canals and streams as a pale water stroke beneath a narrower dark-blue stroke. */
export function drawWaterways(ctx: RenderContext, layer: SVGGElement): void {
  for (const kind of ['stream', 'canal', 'river'] as const) {
    const features = ctx.osm.waterways[kind];
    if (!features.length) continue;
    const d = ctx.proj.path(collection(features)) ?? '';
    const style = WATERWAY_STYLE[kind];
    const common = { d, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    el('path', { ...common, stroke: PALETTE.water, 'stroke-width': style.under }, layer);
    el('path', { ...common, stroke: PALETTE.waterInk, 'stroke-width': style.over }, layer);
  }
}

/**
 * Water shapes that symbols must avoid. Streams are left out: in hill country they are dense enough
 * at map scale to exclude nearly every mountain, and engraved relief conventionally sits over them.
 */
export function waterMaskPaths(ctx: RenderContext) {
  const paths: { d: string; fill?: boolean; strokeWidth?: number }[] = [];
  if (ctx.osm.waterAreas.length) {
    paths.push({ d: ctx.proj.path(collection(ctx.osm.waterAreas)) ?? '', fill: true, strokeWidth: 4 });
  }
  for (const kind of ['river', 'canal'] as const) {
    const features = ctx.osm.waterways[kind];
    if (features.length) {
      paths.push({ d: ctx.proj.path(collection(features)) ?? '', strokeWidth: WATERWAY_STYLE[kind].under + 6 });
    }
  }
  return paths;
}
