import { KM_PER_MILE, PALETTE } from '../model';
import { type Place, placeOrder } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, boxesOverlap, el, n, polyline } from './dom';

/**
 * Signposts: arrows at the map's edge pointing toward a larger town or city that lies beyond it,
 * labelled with its name and distance, as on old road maps ("To London 14 miles").
 */
export type Signpost = {
  name: string;
  miles: number;
  /** Outer end of the arrow (the head), and the unit direction it points. */
  tip: Point;
  dir: Point;
  length: number;
  boxes: Box[];
};

const MAX_SIGNPOSTS = 4;
/** Minimum angle between two signposts, so arrows don't crowd one stretch of the rim. */
const MIN_SEPARATION = (50 * Math.PI) / 180;
const NAME_SIZE = 22;
const DIST_SIZE = 18;
/** Gap between the rim and the arrowhead. */
const RIM_GAP = 16;

const label = (s: Pick<Signpost, 'name' | 'miles'>) => ({
  name: `To ${s.name}`,
  dist: `${s.miles < 10 ? s.miles.toFixed(1).replace(/\.0$/, '') : Math.round(s.miles)} miles`,
});

/** Distance along `dir` from `from` to the map's edge (circle rim or rectangle frame). */
function toEdge(ctx: RenderContext, [x, y]: Point, [dx, dy]: Point): number {
  const { proj } = ctx;
  if (proj.shape === 'circle') {
    const [cx, cy] = proj.centre;
    const ox = x - cx;
    const oy = y - cy;
    const b = ox * dx + oy * dy;
    return -b + Math.sqrt(Math.max(0, b * b - (ox * ox + oy * oy - proj.radius * proj.radius)));
  }
  const f = proj.frame;
  const tx = dx > 0 ? (f.x1 - x) / dx : dx < 0 ? (f.x0 - x) / dx : Infinity;
  const ty = dy > 0 ? (f.y1 - y) / dy : dy < 0 ? (f.y0 - y) / dy : Infinity;
  return Math.min(tx, ty);
}

/** The places worth pointing to: beyond the map, and grander than anything on it. */
function candidates(ctx: RenderContext, onMap: Place[]): (Place & { km: number; angle: number })[] {
  const best = onMap
    .filter((p) => p.rank === 'city' || p.rank === 'town' || p.rank === 'village' || p.rank === 'hamlet')
    .sort((a, b) => placeOrder(a) - placeOrder(b) || b.population - a.population)[0];
  const { lat, lon } = ctx.data.request.centre;
  const kmPerDegLon = 111.32 * Math.cos((lat * Math.PI) / 180);
  const [cx, cy] = ctx.proj.centre;
  return ctx.osm.beyond
    .filter((p) => !best || placeOrder(p) < placeOrder(best) ||
      (p.rank === 'city' && best.rank === 'city' && p.population > best.population))
    .map((p) => {
      const [plon, plat] = (p.feature.geometry as GeoJSON.Point).coordinates;
      const [x, y] = ctx.proj.project(plon, plat);
      const km = Math.hypot((plon - lon) * kmPerDegLon, (plat - lat) * 110.574);
      return { ...p, km, angle: Math.atan2(y - cy, x - cx) };
    })
    .filter((p) => Number.isFinite(p.angle))
    // Grander class first; within a class, importance weighed against distance (the tiles' rank
    // stands in for population), so London beats the nearer City of London, and a nearby town
    // beats a slightly bigger one twice as far.
    .sort((a, b) => placeOrder(a) - placeOrder(b) || (b.population - 0.3 * b.km) - (a.population - 0.3 * a.km));
}

/**
 * Choose and lay out signposts clear of `reserved` (title, compass, scale bar, home). Each is
 * placed on the line toward its place; if that spot is taken it slides sideways a little.
 */
export function placeSignposts(ctx: RenderContext, onMap: Place[], reserved: Box[]): Signpost[] {
  const placed: Signpost[] = [];
  const angles: number[] = [];
  const [cx, cy] = ctx.proj.centre;
  for (const c of candidates(ctx, onMap)) {
    if (placed.length >= MAX_SIGNPOSTS) break;
    if (angles.some((a) => Math.abs(Math.atan2(Math.sin(a - c.angle), Math.cos(a - c.angle))) < MIN_SEPARATION)) continue;
    const dir: Point = [Math.cos(c.angle), Math.sin(c.angle)];
    const side: Point = [-dir[1], dir[0]];
    const text = label({ name: c.name, miles: c.km / KM_PER_MILE });
    const textWidth = ctx.measure(text.name, NAME_SIZE, false, 0.5) + 10 + ctx.measure(text.dist, DIST_SIZE, true);
    const length = textWidth + 50;
    // Slide sideways first; if the whole stretch of edge is taken (say by the compass), step inward.
    const spots = [0, 100, 200, 300].flatMap((back) => [0, 40, -40, 80, -80, 120, -120].map((shift) => ({ back, shift })));
    for (const { back, shift } of spots) {
      const from: Point = [cx + side[0] * shift, cy + side[1] * shift];
      const reach = toEdge(ctx, from, dir) - RIM_GAP - back;
      if (!Number.isFinite(reach) || reach < length + 40) continue;
      const tip: Point = [from[0] + dir[0] * reach, from[1] + dir[1] * reach];
      // Boxes along the shaft, covering the arrow and the words above it.
      const boxes: Box[] = [];
      for (let d = 0; d <= length; d += 18) {
        const x = tip[0] - dir[0] * d - side[0] * 12;
        const y = tip[1] - dir[1] * d - side[1] * 12;
        boxes.push({ x0: x - 16, y0: y - 16, x1: x + 16, y1: y + 16 });
      }
      if (boxes.some((b) => reserved.some((r) => boxesOverlap(b, r)) || placed.some((p) => p.boxes.some((q) => boxesOverlap(b, q))))) continue;
      placed.push({ name: c.name, miles: c.km / KM_PER_MILE, tip, dir, length, boxes });
      angles.push(c.angle);
      break;
    }
  }
  return placed;
}

/** Draw signposts: a slender inked arrow along the line to the place, its name written above. */
export function drawSignposts(layer: SVGGElement, signposts: Signpost[]): void {
  for (const s of signposts) {
    const [tx, ty] = s.tip;
    const [dx, dy] = s.dir;
    const tail: Point = [tx - dx * s.length, ty - dy * s.length];
    const g = el('g', {}, layer);
    const ink = { stroke: PALETTE.ink, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' } as const;
    el('path', { d: polyline([tail, [tx - dx * 6, ty - dy * 6]]), 'stroke-width': 1.6, ...ink }, g);
    // Barbed head, and a small fletching at the tail.
    const head = 16;
    const barb = (along: number, across: number): Point => [tx - dx * along - dy * across, ty - dy * along + dx * across];
    el('path', { d: polyline([barb(head, -7), [tx, ty], barb(head, 7), barb(head * 0.7, 0)], true), fill: PALETTE.ink, stroke: PALETTE.ink, 'stroke-width': 1, 'stroke-linejoin': 'round' }, g);
    for (const k of [0, 7]) {
      const at = (across: number): Point => [tail[0] + dx * (k + 8) - dy * across, tail[1] + dy * (k + 8) + dx * across];
      el('path', { d: polyline([at(-6), [tail[0] + dx * k, tail[1] + dy * k], at(6)]), 'stroke-width': 1.2, ...ink }, g);
    }

    // Text sits along the shaft, upright: on arrows pointing left it is turned the other way.
    let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    const flip = dx < 0;
    if (flip) angle += 180;
    const mid: Point = [(tail[0] + tx) / 2, (ty + tail[1]) / 2];
    const text = el('text', {
      x: n(mid[0]),
      y: n(mid[1] - 8),
      'text-anchor': 'middle',
      fill: PALETTE.ink,
      stroke: PALETTE.parchment,
      'stroke-width': 3.5,
      'stroke-opacity': 0.9,
      'stroke-linejoin': 'round',
      'paint-order': 'stroke fill',
      transform: `rotate(${n(angle)} ${n(mid[0])} ${n(mid[1])})`,
    }, g);
    const words = label(s);
    el('tspan', { 'font-size': NAME_SIZE, 'letter-spacing': 0.5 }, text).textContent = words.name;
    el('tspan', { 'font-size': DIST_SIZE, 'font-style': 'italic', dx: 10 }, text).textContent = words.dist;
  }
}
