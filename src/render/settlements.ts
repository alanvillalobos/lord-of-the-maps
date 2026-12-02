import type { Point as GeoPoint } from 'geojson';
import { PALETTE } from '../model';
import type { Place } from '../osm';
import type { RenderContext } from './context';
import { type Box, el, n } from './dom';

export type SettlementMark = { place: Place; x: number; y: number; radius: number };

const MARK_RADIUS: Record<Place['rank'], number> = {
  city: 15,
  town: 11,
  village: 7,
  hamlet: 3.4,
  suburb: 2.6,
  neighbourhood: 2.2,
};

export const markBox = (m: SettlementMark): Box => ({
  x0: m.x - m.radius - 2,
  y0: m.y - m.radius - 2,
  x1: m.x + m.radius + 2,
  y1: m.y + m.radius + 2,
});

export function placeSettlements(ctx: RenderContext): SettlementMark[] {
  const marks: SettlementMark[] = [];
  for (const place of ctx.osm.places) {
    const geometry = place.feature.geometry;
    let x: number;
    let y: number;
    if (geometry.type === 'Point') {
      const [lon, lat] = (geometry as GeoPoint).coordinates;
      [x, y] = ctx.proj.project(lon, lat);
    } else {
      [x, y] = ctx.proj.path.centroid(place.feature);
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) || !ctx.proj.insideCircle(x, y, 6)) continue;
    const mark = { place, x, y, radius: MARK_RADIUS[place.rank] };
    marks.push(mark);
    ctx.blocked.addBox(markBox(mark));
  }
  return marks;
}

function fortress(layer: SVGGElement, x: number, y: number, r: number, city: boolean): void {
  // Ring of square merlons around a walled circle.
  let merlons = '';
  const count = city ? 12 : 8;
  const side = city ? 3.6 : 3;
  for (let k = 0; k < count; k++) {
    const a = (k / count) * Math.PI * 2;
    const cx = x + Math.cos(a) * (r + side * 0.35);
    const cy = y + Math.sin(a) * (r + side * 0.35);
    const ux = Math.cos(a) * side * 0.5;
    const uy = Math.sin(a) * side * 0.5;
    merlons += `M${n(cx - ux - uy)},${n(cy - uy + ux)}L${n(cx + ux - uy)},${n(cy + uy + ux)}L${n(cx + ux + uy)},${n(cy + uy - ux)}L${n(cx - ux + uy)},${n(cy - uy - ux)}Z`;
  }
  el('path', { d: merlons, fill: PALETTE.ink }, layer);
  el('circle', { cx: n(x), cy: n(y), r: n(r), fill: PALETTE.parchment, stroke: PALETTE.ink, 'stroke-width': 2.2 }, layer);
  if (city) el('circle', { cx: n(x), cy: n(y), r: n(r * 0.68), fill: 'none', stroke: PALETTE.ink, 'stroke-width': 1.1 }, layer);
  // Keep: a small square tower at the centre.
  const k = r * (city ? 0.32 : 0.36);
  el('rect', { x: n(x - k), y: n(y - k), width: n(k * 2), height: n(k * 2), fill: PALETTE.ink }, layer);
}

function tower(layer: SVGGElement, x: number, y: number): void {
  const d = `M${n(x - 4.5)},${n(y + 6)}V${n(y - 5)}h1.8v-2.6h1.8v2.6h1.8v-2.6h1.8v2.6h1.8V${n(y + 6)}Z`;
  el('path', { d, fill: PALETTE.parchment, stroke: PALETTE.ink, 'stroke-width': 1.5, 'stroke-linejoin': 'miter' }, layer);
  el('path', { d: `M${n(x - 1.3)},${n(y + 6)}v-3a1.3,1.3 0 0,1 2.6,0v3Z`, fill: PALETTE.ink }, layer);
}

/** Layer 11: fortress marks for cities and towns, towers for villages, dots for smaller places. */
export function drawSettlements(layer: SVGGElement, marks: SettlementMark[]): void {
  // Smallest first so major marks sit on top.
  for (const m of [...marks].reverse()) {
    switch (m.place.rank) {
      case 'city':
        fortress(layer, m.x, m.y, m.radius - 3, true);
        break;
      case 'town':
        fortress(layer, m.x, m.y, m.radius - 2.5, false);
        break;
      case 'village':
        tower(layer, m.x, m.y);
        break;
      default:
        el('circle', {
          cx: n(m.x),
          cy: n(m.y),
          r: n(m.radius),
          fill: m.place.rank === 'hamlet' ? PALETTE.ink : PALETTE.inkSoft,
        }, layer);
    }
  }
}
