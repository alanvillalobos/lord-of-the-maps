import type { FeatureCollection, Geometry, Position } from 'geojson';
import { PALETTE } from '../model';
import type { OsmFeature } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { el, length, pointInRing, polyline, resample } from './dom';

export type PolygonRings = Point[][]; // first ring exterior, the rest holes

const collection = (features: OsmFeature[]): FeatureCollection => ({ type: 'FeatureCollection', features });

/** Project a (Multi)Polygon into SVG-space rings. */
export function projectPolygons(ctx: RenderContext, geometry: Geometry): PolygonRings[] {
  const ring = (r: Position[]) => r.map(([lon, lat]) => ctx.proj.project(lon, lat));
  if (geometry.type === 'Polygon') return [geometry.coordinates.map(ring)];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.map((poly) => poly.map(ring));
  return [];
}

export function ringsToPath(polygons: PolygonRings[]): string {
  return polygons.map((rings) => rings.map((r) => polyline(r, true)).join('')).join('');
}

/** An irregular line following a shoreline at a distance, on the land side, broken into strokes. */
function rippleLines(ctx: RenderContext, ring: Point[], isHole: boolean, offset: number): Point[][] {
  if (ring.length < 4 || length(ring) < 90) return [];
  const pts = resample(ring, 5);
  const count = pts.length;
  if (count < 6) return [];

  const normalAt = (i: number): Point => {
    const [ax, ay] = pts[(i - 1 + count) % count];
    const [bx, by] = pts[(i + 1) % count];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    return [-(by - ay) / len, (bx - ax) / len];
  };

  // Majority vote over a few samples: which side of the ring is "away from the water"?
  let votes = 0;
  for (let k = 0; k < 7; k++) {
    const i = Math.floor(((k + 0.5) / 7) * count);
    const [nx, ny] = normalAt(i);
    const inside = pointInRing(pts[i][0] + nx * offset, pts[i][1] + ny * offset, ring);
    votes += inside === isHole ? 1 : -1;
  }
  const sign = votes >= 0 ? 1 : -1;

  const noise = ctx.random.noise;
  const lines: Point[][] = [];
  let current: Point[] = [];
  for (let i = 0; i <= count; i++) {
    const idx = i % count;
    const [x, y] = pts[idx];
    const offCanvas = x < -20 || y < -20 || x > ctx.proj.width + 20 || y > ctx.proj.height + 20;
    const gap = offCanvas || noise(x * 0.011 + offset, y * 0.011) > 0.55;
    if (gap) {
      if (current.length > 2) lines.push(current);
      current = [];
      continue;
    }
    const [nx, ny] = normalAt(idx);
    const d = (offset + noise(x * 0.04, y * 0.04) * 1.5) * sign;
    current.push([x + nx * d, y + ny * d]);
  }
  if (current.length > 2) lines.push(current);
  return lines;
}

/** Layer 5: sea (derived from elevation when OSM reports a coastline) and OSM water bodies. */
export function drawWaterAreas(ctx: RenderContext, layer: SVGGElement, sea: PolygonRings[]): void {
  const ripples: string[] = [];

  if (sea.length) {
    el('path', { d: ringsToPath(sea), fill: PALETTE.water, stroke: PALETTE.ink, 'stroke-width': 1.8, 'stroke-linejoin': 'round' }, layer);
    for (const rings of sea) {
      rings.forEach((ring, i) => {
        for (const line of rippleLines(ctx, ring, i > 0, 8)) ripples.push(polyline(line));
        for (const line of rippleLines(ctx, ring, i > 0, 16)) ripples.push(polyline(line));
      });
    }
  }

  const lakes = ctx.osm.waterAreas;
  if (lakes.length) {
    el('path', {
      d: ctx.proj.path(collection(lakes)) ?? '',
      fill: PALETTE.water,
      stroke: PALETTE.ink,
      'stroke-width': 1.3,
      'stroke-linejoin': 'round',
    }, layer);
    for (const lake of lakes) {
      for (const rings of projectPolygons(ctx, lake.geometry)) {
        rings.forEach((ring, i) => {
          for (const line of rippleLines(ctx, ring, i > 0, 6)) ripples.push(polyline(line));
        });
      }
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

/** Layer 6: rivers, canals and streams as a pale water stroke beneath a narrower ink stroke. */
export function drawWaterways(ctx: RenderContext, layer: SVGGElement): void {
  for (const kind of ['stream', 'canal', 'river'] as const) {
    const features = ctx.osm.waterways[kind];
    if (!features.length) continue;
    const d = ctx.proj.path(collection(features)) ?? '';
    const style = WATERWAY_STYLE[kind];
    const common = { d, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    el('path', { ...common, stroke: PALETTE.water, 'stroke-width': style.under }, layer);
    el('path', { ...common, stroke: PALETTE.ink, 'stroke-width': style.over }, layer);
  }
}

/**
 * Water shapes that symbols must avoid. Streams are left out: in hill country they are dense enough
 * at map scale to exclude nearly every mountain, and engraved relief conventionally sits over them.
 */
export function waterMaskPaths(ctx: RenderContext, sea: PolygonRings[]) {
  const paths: { d: string; fill?: boolean; strokeWidth?: number }[] = [];
  if (sea.length) paths.push({ d: ringsToPath(sea), fill: true, strokeWidth: 4 });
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
