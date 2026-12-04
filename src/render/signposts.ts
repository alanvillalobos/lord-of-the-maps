import { KM_PER_MILE, PALETTE } from '../model';
import { type Place, importance } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, boxesOverlap, el, n, polyline } from './dom';

/**
 * Signposts: arrows at the map's edge pointing toward a larger town or city that lies beyond it,
 * labelled with its name and distance, as on old road maps ("To London 14 miles"). The words sit
 * in a small parchment cartouche on the shaft, styled like the scale bar's.
 */
export type Signpost = {
  name: string;
  miles: number;
  /** Outer end of the arrow (the head, past the edge), and the unit direction it points. */
  tip: Point;
  dir: Point;
  length: number;
  /** The level cartouche on the shaft inside the map: its size and how much shaft it covers. */
  card: { w: number; h: number; span: number };
  /** Distance from the tip back to the near side of the cartouche. */
  cardFrom: number;
  boxes: Box[];
};

const MAX_SIGNPOSTS = 4;
/** Minimum angle between two signposts, so arrows don't crowd one stretch of the rim. */
const MIN_SEPARATION = (50 * Math.PI) / 180;
/** Type sizes match the scale bar: italic caption, roman figures. */
const NAME_SIZE = 21;
const DIST_SIZE = 18;
const CARD_H = 64;
/** Shaft showing behind the cartouche, where the fletching goes. */
const TAIL = 44;
/** How far the arrowhead reaches out past the map's edge, as if leaving the map. */
const OVERSHOOT = 34;
/** Clear shaft between the words and the edge. */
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

/** Importance (see `importance`) of open country with no settlement on the map. */
const NO_SETTLEMENT = 16;
/** On a city's map, other cities this many ranks smaller still earn an arrow (Oakland from San Francisco). */
const CITY_SLACK = 4;

/**
 * The places worth pointing to, best first. In open country that is any town or city; from a
 * village or town, places grander than it; from a city, other cities of some standing, even
 * smaller ones. Each is scored by importance against distance, one rank being worth a doubling of
 * distance, so a city a little further off beats a modest town nearby.
 */
function candidates(ctx: RenderContext, onMap: Place[]): (Place & { km: number; angle: number })[] {
  const settlements = onMap.filter((p) => p.rank === 'city' || p.rank === 'town' || p.rank === 'village' || p.rank === 'hamlet');
  const home = Math.min(NO_SETTLEMENT, ...settlements.map(importance));
  const homeIsCity = settlements.some((p) => p.rank === 'city');
  const { lat, lon } = ctx.data.request.centre;
  const kmPerDegLon = 111.32 * Math.cos((lat * Math.PI) / 180);
  const [cx, cy] = ctx.proj.centre;
  const score = (p: Place & { km: number }) => importance(p) + Math.log2(Math.max(1, p.km));
  return ctx.osm.beyond
    .filter((p) => importance(p) < home || (homeIsCity && p.rank === 'city' && importance(p) <= home + CITY_SLACK))
    .map((p) => {
      const [plon, plat] = (p.feature.geometry as GeoJSON.Point).coordinates;
      const [x, y] = ctx.proj.project(plon, plat);
      const km = Math.hypot((plon - lon) * kmPerDegLon, (plat - lat) * 110.574);
      return { ...p, km, angle: Math.atan2(y - cy, x - cx) };
    })
    .filter((p) => Number.isFinite(p.angle))
    .sort((a, b) => score(a) - score(b));
}

/**
 * Choose and lay out signposts clear of `reserved` (title, compass, scale bar, home). Each is
 * placed on the line toward its place, its head crossing the edge; if that spot is taken it
 * slides sideways along the edge.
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
    const w = Math.max(ctx.measure(text.name, NAME_SIZE, true), ctx.measure(text.dist, DIST_SIZE)) + 40;
    // The card stays level, so the length of shaft it covers depends on the arrow's slope.
    const span = Math.min(w / Math.max(Math.abs(dir[0]), 1e-6), CARD_H / Math.max(Math.abs(dir[1]), 1e-6));
    const card = { w, h: CARD_H, span };
    // Head across the edge if there is room anywhere along it; failing that (the credit line
    // spans most of the bottom margin), stop just inside the edge rather than leave it out.
    const spots = [OVERSHOOT, -10].flatMap((overshoot) =>
      Array.from({ length: 15 }, (_, k) => ({ overshoot, shift: (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 40 })));
    for (const { overshoot, shift } of spots) {
      // Bare shaft between the card and the edge, and always room for the head clear of the card.
      const cardFrom = Math.max(overshoot + RIM_GAP, 30);
      const length = cardFrom + card.span + TAIL;
      const from: Point = [cx + side[0] * shift, cy + side[1] * shift];
      const reach = toEdge(ctx, from, dir);
      if (!Number.isFinite(reach) || reach < RIM_GAP + card.span + TAIL + 30) continue;
      const tip: Point = [from[0] + dir[0] * (reach + overshoot), from[1] + dir[1] * (reach + overshoot)];
      // The card's box, and small boxes along the bare shaft.
      const inset = cardFrom + card.span / 2;
      const [mx, my] = [tip[0] - dir[0] * inset, tip[1] - dir[1] * inset];
      const boxes: Box[] = [{ x0: mx - card.w / 2 - 4, y0: my - card.h / 2 - 4, x1: mx + card.w / 2 + 4, y1: my + card.h / 2 + 4 }];
      for (let d = 0; d <= length; d += 16) {
        const x = tip[0] - dir[0] * d;
        const y = tip[1] - dir[1] * d;
        boxes.push({ x0: x - 12, y0: y - 12, x1: x + 12, y1: y + 12 });
      }
      if (boxes.some((b) => reserved.some((r) => boxesOverlap(b, r)) || placed.some((p) => p.boxes.some((q) => boxesOverlap(b, q))))) continue;
      placed.push({ name: c.name, miles: c.km / KM_PER_MILE, tip, dir, length, card, cardFrom, boxes });
      angles.push(c.angle);
      break;
    }
  }
  return placed;
}

/** Draw signposts: a slender inked arrow along the line to the place, with its cartouche. */
export function drawSignposts(layer: SVGGElement, signposts: Signpost[]): void {
  for (const s of signposts) {
    const [tx, ty] = s.tip;
    const [dx, dy] = s.dir;
    const tail: Point = [tx - dx * s.length, ty - dy * s.length];
    const g = el('g', {}, layer);
    const ink = { stroke: PALETTE.ink, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' } as const;
    el('path', { d: polyline([tail, [tx - dx * 6, ty - dy * 6]]), 'stroke-width': 1.6, ...ink }, g);
    // Barbed head, and fletching at the tail: feathers sweeping back from the shaft.
    const head = 16;
    const barb = (along: number, across: number): Point => [tx - dx * along - dy * across, ty - dy * along + dx * across];
    el('path', { d: polyline([barb(head, -7), [tx, ty], barb(head, 7), barb(head * 0.7, 0)], true), fill: PALETTE.ink, stroke: PALETTE.ink, 'stroke-width': 1, 'stroke-linejoin': 'round' }, g);
    for (const k of [0, 7]) {
      const back = (across: number): Point => [tail[0] + dx * k - dy * across, tail[1] + dy * k + dx * across];
      el('path', { d: polyline([back(-6), [tail[0] + dx * (k + 8), tail[1] + dy * (k + 8)], back(6)]), 'stroke-width': 1.2, ...ink }, g);
    }

    // The cartouche sits level on the shaft, like the scale bar's.
    const inset = s.cardFrom + s.card.span / 2;
    const [mx, my] = [tx - dx * inset, ty - dy * inset];
    const card = el('g', {}, g);
    el('rect', {
      x: n(mx - s.card.w / 2), y: n(my - s.card.h / 2), width: n(s.card.w), height: s.card.h, rx: 4,
      fill: PALETTE.parchment, 'fill-opacity': 0.92, stroke: PALETTE.ink, 'stroke-width': 1.2,
    }, card);
    const words = label(s);
    el('text', { x: n(mx), y: n(my - 5), 'font-size': NAME_SIZE, 'font-style': 'italic', 'text-anchor': 'middle', fill: PALETTE.ink }, card)
      .textContent = words.name;
    el('text', { x: n(mx), y: n(my + 21), 'font-size': DIST_SIZE, 'text-anchor': 'middle', fill: PALETTE.ink }, card)
      .textContent = words.dist;
  }
}
