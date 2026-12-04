import type { Point as GeoPoint } from 'geojson';
import { DEFAULT_DETAIL, nameScale } from '../detail';
import { PALETTE, halfExtentsKm } from '../model';
import type { Place } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, el, handPoints, handStroke, n, polyline } from './dom';
import { hashString, mulberry32 } from './random';

/** `home`: the place stands where the home mark is drawn, so the home stands in for its picture. */
/** `icon`: the picture drawn for it, chosen when it is placed (none for districts and the home). */
export type SettlementMark = { place: Place; x: number; y: number; radius: number; home?: boolean; icon?: SettlementIcon };

/** All settlement marks are drawn at this multiple of their base size. */
const MARK_SCALE = 1.8;

/**
 * Sizes at the default Names detail. Each picture stands about as tall as its name's lettering
 * (0.85–1× the font size), so a cottage doesn't look lost beside its name, nor a city beside a
 * small one.
 */
export const MARK_RADIUS: Record<Place['rank'], number> = {
  city: 19 * MARK_SCALE,
  town: 14 * MARK_SCALE,
  village: 11 * MARK_SCALE,
  hamlet: 7.2 * MARK_SCALE,
  suburb: 2.6 * MARK_SCALE,
  neighbourhood: 2.2 * MARK_SCALE,
};

/**
 * The closer in the map, the larger every building is drawn beside the land around it: settlement
 * pictures and landmarks (src/render/landmarks.ts) are drawn at their base size on maps whose
 * half-extent is 5 km (about three miles) or more, growing to `MAX_ZOOM` times it on the smallest
 * maps (0.5 mile radius), on a log scale in between. On a half-mile map a school or a village is
 * the landmark of the neighbourhood; on a three-mile map, one of many.
 */
const MAX_ZOOM = 1.6;
const ZOOM_FROM_HALF_EXTENT_KM = 5;
const SMALLEST_HALF_EXTENT_KM = 0.8;

export function zoomScale(halfExtentKm: number): number {
  const t = Math.log(ZOOM_FROM_HALF_EXTENT_KM / halfExtentKm) / Math.log(ZOOM_FROM_HALF_EXTENT_KM / SMALLEST_HALF_EXTENT_KM);
  return 1 + (MAX_ZOOM - 1) * Math.min(1, Math.max(0, t));
}

/** Half-size of the home mark at the map's centre. */
export const HOME_RADIUS = 20 * MARK_SCALE;

/** Pictures (towers, spires, pennants) rise higher above their centre than they reach below. */
export const hasPicture = (rank: Place['rank']) => rank === 'city' || rank === 'town' || rank === 'village' || rank === 'hamlet';

/** Suburbs and neighbourhoods get no mark: their names are written across the district itself. */
export const isDistrict = (m: SettlementMark) => !m.home && !hasPicture(m.place.rank);

export const markBox = (m: SettlementMark): Box => {
  const tall = hasPicture(m.place.rank) || m.home;
  return {
    x0: m.x - m.radius * (tall ? 1.1 : 1) - 2,
    y0: m.y - m.radius * (tall ? 1.4 : 1) - 2,
    x1: m.x + m.radius * (tall ? 1.1 : 1) + 2,
    y1: m.y + m.radius * (tall ? 0.8 : 1) + 2,
  };
};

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
    if (!Number.isFinite(x) || !Number.isFinite(y) || !ctx.proj.inside(x, y, 6)) continue;
    // Pictures grow and shrink with their names, which the Names detail scales.
    const scale = hasPicture(place.rank) ? nameScale(ctx.detail) / nameScale(DEFAULT_DETAIL) : 1;
    const mark: SettlementMark = { place, x, y, radius: MARK_RADIUS[place.rank] * scale };
    // A place right where the home mark goes is named beside the home instead of drawn under it.
    const [hx, hy] = ctx.proj.centre;
    if (ctx.data.request.pinpoint && Math.hypot(x - hx, y - hy) < HOME_RADIUS * 1.2 && !marks.some((m) => m.home)) {
      Object.assign(mark, { x: hx, y: hy, radius: HOME_RADIUS, home: true });
    }
    marks.push(mark);
  }
  // Pictures are chosen before anything is blocked out, as each picture has its own size.
  const { halfW, halfH } = halfExtentsKm(ctx.data.request.shape);
  const shift = scaleShift(Math.max(halfW, halfH));
  const scale = (nameScale(ctx.detail) / nameScale(DEFAULT_DETAIL)) * zoomScale(Math.max(halfW, halfH));
  const leading = marks.filter((m) => m.place.rank === 'city').sort((a, b) => b.place.population - a.place.population)[0];
  for (const m of marks) {
    if (m.home || isDistrict(m)) continue;
    m.icon = pictureFor(m, mulberry32(hashString(`${m.place.rank}:${m.place.name}`)), m === leading, shift);
    m.radius = ICON_RADIUS[m.icon] * scale;
  }
  for (const m of marks) if (!isDistrict(m)) ctx.blocked.addBox(markBox(m));
  return marks;
}

/**
 * Settlement pictures from grandest to humblest. A place's step on this ladder starts from what kind
 * of place it is and how important within that kind, then moves with the map's scale (`scaleShift`),
 * so the same village is a small town on a half-mile map and a farmstead on a fifteen-mile one.
 */
export const LADDER = ['walledCity', 'hillCity', 'walledTown', 'marketTown', 'chapel', 'cottages', 'watchtower', 'cottage'] as const;

/** Half-size of each picture at the default Names detail; its name is lettered to match (`iconRank`). */
export const ICON_RADIUS: Record<SettlementIcon, number> = {
  walledCity: 21 * MARK_SCALE,
  hillCity: 17 * MARK_SCALE,
  walledTown: 14 * MARK_SCALE,
  marketTown: 13 * MARK_SCALE,
  chapel: 11 * MARK_SCALE,
  cottages: 10.5 * MARK_SCALE,
  watchtower: 10 * MARK_SCALE,
  cottage: 7.2 * MARK_SCALE,
};

/** The class of place whose lettering a picture's name takes. */
export function iconRank(icon: SettlementIcon): 'city' | 'town' | 'village' | 'hamlet' {
  const step = LADDER.indexOf(icon);
  return step <= 1 ? 'city' : step <= 3 ? 'town' : step <= 6 ? 'village' : 'hamlet';
}

/**
 * Steps a place moves up the ladder (negative: down) at a map's half-extent: none at 5 km (about
 * three miles), about two and a half up on the smallest maps and two down on the largest.
 */
const NEUTRAL_HALF_EXTENT_KM = 5;
const STEPS_PER_DOUBLING = 1;
const scaleShift = (halfExtentKm: number) => STEPS_PER_DOUBLING * Math.log2(NEUTRAL_HALF_EXTENT_KM / halfExtentKm);

/** The home mark's footprint, or null when the map is not centred on one specific spot. */
export function homeBox(ctx: RenderContext): Box | null {
  if (!ctx.data.request.pinpoint) return null;
  const [x, y] = ctx.proj.centre;
  const r = HOME_RADIUS;
  return { x0: x - r * 1.15, y0: y - r * 1.05, x1: x + r * 1.15, y1: y + r * 0.75 };
}

// ---------------------------------------------------------------------------------------------
// Drawing kit: small side-view buildings in pen and ink, each line set down a little freehand.

export type Pen = {
  layer: SVGGElement;
  rnd: () => number;
  /** Outline stroke width. */
  w: number;
};

/**
 * A closed shape filled with parchment (or ink) and outlined, drawn freehand. A translucent fill
 * is a wash over solid parchment, so whatever lies beneath doesn't show through.
 */
export function shape(pen: Pen, pts: Point[], fill: string = PALETTE.parchment, fillOpacity = 1): void {
  const hand = handPoints(pts, pen.rnd, { jitter: pen.w * 0.18, wobble: pen.w * 0.2, step: 3, closed: true });
  if (fillOpacity < 1) el('path', { d: polyline(hand, true), fill: PALETTE.parchment }, pen.layer);
  el('path', {
    d: polyline(hand, true),
    fill,
    'fill-opacity': fillOpacity === 1 ? undefined : fillOpacity,
    stroke: PALETTE.ink,
    'stroke-width': n(pen.w),
    'stroke-linejoin': 'round',
  }, pen.layer);
}

export function stroke(pen: Pen, pts: Point[], width = pen.w, colour: string = PALETTE.ink): void {
  el('path', {
    d: handStroke(pts, pen.rnd, { jitter: pen.w * 0.15, wobble: pen.w * 0.2, step: 3 }),
    fill: 'none',
    stroke: colour,
    'stroke-width': n(width),
    'stroke-linecap': 'round',
  }, pen.layer);
}

/** Top edge of a crenellated wall from x0 to x1 at height y, as a run of points (left to right). */
export function crenels(x0: number, x1: number, y: number, merlon: number): Point[] {
  const count = Math.max(2, Math.round((x1 - x0) / (merlon * 2)) * 2 - 1);
  const step = (x1 - x0) / count;
  const pts: Point[] = [];
  for (let i = 0; i < count; i++) {
    const top = i % 2 === 0 ? y - merlon : y;
    pts.push([x0 + i * step, top], [x0 + (i + 1) * step, top]);
  }
  return pts;
}

/** A gabled house: walls, a pitched roof and a dark door. */
export function house(pen: Pen, cx: number, base: number, w: number, h: number, roof: number): void {
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  shape(pen, [[x0, base], [x0, base - h], [cx, base - h - roof], [x1, base - h], [x1, base]]);
  // Eaves line where the roof meets the walls.
  stroke(pen, [[x0, base - h], [x1, base - h]], pen.w * 0.7);
  const dw = w * 0.22;
  shape(pen, [[cx - dw / 2, base], [cx - dw / 2, base - h * 0.5], [cx + dw / 2, base - h * 0.5], [cx + dw / 2, base]], PALETTE.ink);
}

/** A round or square tower with a pointed (conical) roof or a crenellated top. */
export function tower(pen: Pen, cx: number, base: number, w: number, h: number, top: 'cone' | 'crenel', flag = false): void {
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  if (top === 'cone') {
    const roof = w * (1.1 + pen.rnd() * 0.4);
    shape(pen, [[x0, base], [x0, base - h], [x1, base - h], [x1, base]]);
    shape(pen, [[x0 - w * 0.12, base - h], [cx, base - h - roof], [x1 + w * 0.12, base - h]]);
    if (flag) pennant(pen, cx, base - h - roof);
  } else {
    const merlon = Math.max(1.6, w * 0.2);
    shape(pen, [[x0, base], ...crenels(x0, x1, base - h, merlon), [x1, base]]);
    if (flag) pennant(pen, cx, base - h - merlon);
  }
  // Arrow slit.
  const sw = Math.max(1, w * 0.1);
  shape(pen, [[cx - sw / 2, base - h * 0.45], [cx - sw / 2, base - h * 0.7], [cx + sw / 2, base - h * 0.7], [cx + sw / 2, base - h * 0.45]], PALETTE.ink);
}

/** A flagpole and a small swallow-tailed pennant. */
function pennant(pen: Pen, x: number, y: number): void {
  const pole = pen.w * 6;
  stroke(pen, [[x, y], [x, y - pole]], pen.w * 0.8);
  const f = pole * 0.55;
  const dir = pen.rnd() < 0.5 ? -1 : 1;
  shape(pen, [[x, y - pole], [x + dir * f, y - pole + f * 0.2], [x + dir * f * 0.7, y - pole + f * 0.32], [x + dir * f, y - pole + f * 0.48], [x, y - pole + f * 0.45]], PALETTE.ink);
}

/** A crenellated curtain wall with an arched gate. */
export function wall(pen: Pen, x0: number, x1: number, base: number, h: number): void {
  const merlon = Math.max(1.8, h * 0.28);
  shape(pen, [[x0, base], ...crenels(x0, x1, base - h, merlon), [x1, base]]);
  const cx = (x0 + x1) / 2;
  const gw = Math.min(h * 0.7, (x1 - x0) * 0.25);
  const arch: Point[] = [];
  for (let k = 0; k <= 6; k++) {
    const a = Math.PI - (k / 6) * Math.PI;
    arch.push([cx + Math.cos(a) * gw / 2, base - h * 0.55 - Math.sin(a) * gw / 2]);
  }
  shape(pen, [[cx - gw / 2, base], ...arch, [cx + gw / 2, base]], PALETTE.ink);
}

/** A short stroke of ground under a building, so it stands on the land. */
export function ground(pen: Pen, x0: number, x1: number, base: number): void {
  stroke(pen, [[x0, base + pen.w * 0.4], [x1, base + pen.w * 0.4]], pen.w * 0.8);
}

// ---------------------------------------------------------------------------------------------
// Settlement pictures. Each is centred on (x, y) and spans about 2r wide.

/**
 * A great castle: a tall keep behind a gated wall between two towers, flying a pennant. Drawn only
 * for real castles (src/render/landmarks.ts); cities and towns are drawn as walled places of houses.
 */
export function castle(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.7;
  tower(pen, x, base - r * 0.3, r * 0.62, r * 1.15, 'crenel', true);
  wall(pen, x - r * 0.78, x + r * 0.78, base, r * 0.6);
  tower(pen, x - r * 0.78, base, r * 0.4, r * 1.0, pen.rnd() < 0.5 ? 'cone' : 'crenel');
  tower(pen, x + r * 0.78, base, r * 0.4, r * 1.0, pen.rnd() < 0.5 ? 'cone' : 'crenel');
  ground(pen, x - r * 1.05, x + r * 1.05, base);
}

/** A domed hall on a drum, with a little finial. */
function dome(pen: Pen, cx: number, base: number, w: number, h: number): void {
  shape(pen, [[cx - w / 2, base], [cx - w / 2, base - h], [cx + w / 2, base - h], [cx + w / 2, base]]);
  const pts: Point[] = [];
  for (let k = 0; k <= 10; k++) {
    const a = Math.PI - (k / 10) * Math.PI;
    pts.push([cx + Math.cos(a) * w * 0.55, base - h - Math.sin(a) * w * 0.6]);
  }
  shape(pen, pts);
  stroke(pen, [[cx, base - h - w * 0.6], [cx, base - h - w * 0.82]], pen.w * 0.8);
}

/**
 * A walled city of old: a broad crenellated wall with a gate and corner towers, and above it a few
 * large forms rather than many small ones, so it reads at map size: a tall spire, a domed hall and
 * two great roofs.
 */
function walledCity(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.7;
  const behind = base - r * 0.35;
  const side = pen.rnd() < 0.5 ? -1 : 1;
  house(pen, x - side * r * 0.62, behind + r * 0.05, r * 0.55, r * 0.45, r * 0.35);
  tower(pen, x + side * r * 0.1, behind, r * 0.32, r * 1.15, 'cone');
  dome(pen, x - side * r * 0.22, behind + r * 0.05, r * 0.42, r * 0.38);
  house(pen, x + side * r * 0.55, behind + r * 0.05, r * 0.55, r * 0.5, r * 0.36);
  wall(pen, x - r * 0.9, x + r * 0.9, base, r * 0.48);
  tower(pen, x - r * 0.9, base, r * 0.34, r * 0.8, 'crenel');
  tower(pen, x + r * 0.9, base, r * 0.34, r * 0.8, 'crenel');
  ground(pen, x - r * 1.1, x + r * 1.1, base);
}

/** A hill city: a hill ringed by a low wall, a tier of houses on its slope and a tower and hall on its crown. */
function hillCity(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.7;
  const height = (t: number) => Math.pow(Math.sin(Math.PI * t), 0.9) * r * 0.8;
  const hill: Point[] = [];
  for (let k = 0; k <= 14; k++) {
    const t = k / 14;
    hill.push([x - r * 1.05 + t * r * 2.1, base - height(t)]);
  }
  shape(pen, hill, PALETTE.ink, 0.18);
  const at = (dx: number) => base - height((dx + 1.05) / 2.1) + r * 0.1;
  // Back to front: the crown, then the tier on the slope, then the wall at the foot.
  house(pen, x + r * 0.25, at(0.25), r * 0.5, r * 0.38, r * 0.28);
  tower(pen, x - r * 0.15, at(-0.15), r * 0.32, r * 1.0, 'cone', pen.rnd() < 0.5);
  house(pen, x - r * 0.58, at(-0.58) + r * 0.08, r * 0.48, r * 0.38, r * 0.3);
  house(pen, x + r * 0.62, at(0.62) + r * 0.08, r * 0.46, r * 0.36, r * 0.28);
  wall(pen, x - r * 1.0, x + r * 1.0, base, r * 0.28);
  ground(pen, x - r * 1.1, x + r * 1.1, base);
}

/** A walled town: roofs and a spire showing over a crenellated wall. */
function walledTown(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.65;
  const behind = base - r * 0.3;
  house(pen, x - r * 0.45, behind, r * 0.55, r * 0.55, r * 0.35);
  tower(pen, x + r * 0.1, behind, r * 0.32, r * 0.95, 'cone');
  house(pen, x + r * 0.55, behind, r * 0.5, r * 0.45, r * 0.3);
  wall(pen, x - r * 0.95, x + r * 0.95, base, r * 0.55);
  ground(pen, x - r * 1.1, x + r * 1.1, base);
}

/** A market town: a huddle of houses of different heights around a church spire. */
function marketTown(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.7;
  const rnd = pen.rnd;
  tower(pen, x + r * (rnd() - 0.5) * 0.3, base - r * 0.15, r * 0.34, r * 1.0, 'cone');
  house(pen, x - r * 0.55, base, r * 0.6, r * (0.5 + rnd() * 0.2), r * 0.35);
  house(pen, x + r * 0.55, base, r * 0.55, r * (0.45 + rnd() * 0.2), r * 0.32);
  house(pen, x, base, r * 0.5, r * 0.4, r * 0.3);
  ground(pen, x - r * 1.0, x + r * 1.0, base);
}

/** A village: two cottages. */
function cottages(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.6;
  house(pen, x - r * 0.42, base, r * 0.8, r * 0.6, r * 0.5);
  house(pen, x + r * 0.45, base + r * 0.05, r * 0.7, r * 0.5, r * 0.45);
  ground(pen, x - r * 1.0, x + r * 1.0, base);
}

/** A village chapel: a cottage with a little spire. */
function chapel(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.6;
  tower(pen, x - r * 0.4, base, r * 0.38, r * 0.95, 'cone');
  house(pen, x + r * 0.25, base, r * 0.95, r * 0.6, r * 0.45);
  ground(pen, x - r * 0.95, x + r * 0.95, base);
}

/** A watchtower with a pointed roof. */
function watchtower(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.75;
  tower(pen, x, base, r * 0.6, r * 1.1, 'cone', pen.rnd() < 0.4);
  ground(pen, x - r * 0.75, x + r * 0.75, base);
}

/** A hamlet: one small cottage. */
function cottage(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.55;
  house(pen, x, base, r * 1.3, r * 0.85, r * 0.65);
}

/**
 * Home, for a map centred on one specific spot: a burrow-home dug into a grassy mound, with a
 * round door and window and a chimney sending up a curl of smoke.
 */
export function drawHome(layer: SVGGElement, x: number, y: number, rnd: () => number): void {
  const r = HOME_RADIUS;
  const pen: Pen = { layer, rnd, w: 2.4 };
  const base = y + r * 0.6;
  // Chimney behind the hill's crest, and its smoke.
  const cx = x + r * 0.45;
  shape(pen, [[cx - r * 0.09, base - r * 0.7], [cx - r * 0.09, base - r * 1.02], [cx + r * 0.09, base - r * 1.02], [cx + r * 0.09, base - r * 0.7]], PALETTE.ink);
  const smoke: Point[] = [];
  for (let k = 0; k <= 8; k++) smoke.push([cx + Math.sin(k * 0.9) * r * 0.08 + k * r * 0.03, base - r * 1.08 - k * r * 0.05]);
  stroke(pen, smoke, 1.5);
  // The mound: a thin wash of ink over solid parchment, so it uses only palette colours.
  const hill: Point[] = [];
  for (let k = 0; k <= 12; k++) {
    const t = k / 12;
    hill.push([x - r * 1.1 + t * r * 2.2, base - Math.pow(Math.sin(Math.PI * t), 0.8) * r * 0.85]);
  }
  shape(pen, hill, PALETTE.ink, 0.25);
  // Grass tufts on the slope.
  for (const t of [0.2, 0.33, 0.7, 0.82]) {
    const gx = x - r * 1.1 + t * r * 2.2;
    const gy = base - Math.pow(Math.sin(Math.PI * t), 0.8) * r * 0.85 + r * 0.12;
    stroke(pen, [[gx - r * 0.05, gy], [gx - r * 0.07, gy - r * 0.1]], 1.4);
    stroke(pen, [[gx + r * 0.02, gy], [gx + r * 0.03, gy - r * 0.11]], 1.4);
  }
  // Round dark door with planks and a brass knob at its centre, and a round window with glazing bars.
  const doorY = base - r * 0.3;
  const ring = (rad: number, ox: number, oy: number): Point[] =>
    Array.from({ length: 18 }, (_, k) => [ox + Math.cos((k / 18) * Math.PI * 2) * rad, oy + Math.sin((k / 18) * Math.PI * 2) * rad] as Point);
  const dx = x - r * 0.1;
  const dr = r * 0.3;
  shape(pen, ring(dr * 1.18, dx, doorY));
  shape(pen, ring(dr, dx, doorY), PALETTE.ink);
  for (const f of [-0.5, 0, 0.5]) {
    const px = dx + f * dr;
    const half = Math.sqrt(1 - f * f) * dr * 0.92;
    stroke(pen, [[px, doorY - half], [px, doorY + half]], 1, PALETTE.parchment);
  }
  el('circle', { cx: n(dx), cy: n(doorY), r: n(r * 0.06), fill: PALETTE.parchment, stroke: PALETTE.ink, 'stroke-width': 1 }, layer);
  const wx = x + r * 0.5;
  const wy = doorY - r * 0.08;
  shape(pen, ring(r * 0.13, wx, wy), PALETTE.ink);
  stroke(pen, [[wx - r * 0.1, wy], [wx + r * 0.1, wy]], 1, PALETTE.parchment);
  stroke(pen, [[wx, wy - r * 0.1], [wx, wy + r * 0.1]], 1, PALETTE.parchment);
  // A path from the door.
  stroke(pen, [[x - r * 0.1, base], [x - r * 0.25, base + r * 0.18], [x - r * 0.15, base + r * 0.35]], 1.5);
  ground(pen, x - r * 1.25, x + r * 1.25, base);
}

const PICTURES = { walledCity, hillCity, walledTown, marketTown, cottages, chapel, watchtower, cottage } as const;
export type SettlementIcon = keyof typeof PICTURES;

export function drawSettlementIcon(
  layer: SVGGElement, icon: SettlementIcon, x: number, y: number, radius: number, rnd: () => number,
): void {
  PICTURES[icon]({ layer, rnd, w: Math.max(1.1, radius * 0.07) }, x, y, radius);
}

/**
 * Where each kind of place starts on the ladder, as the step range its importance and a random but
 * stable roll (seeded by its name) spread it across: [grandest, humblest].
 */
const START: Record<'city' | 'town' | 'village' | 'hamlet', [number, number]> = {
  city: [0, 1],
  town: [2, 3],
  village: [4, 6],
  hamlet: [7, 7],
};

/** The grandest step each kind of place may reach on close-in maps: a hamlet is never a city. */
const GRANDEST: Record<'city' | 'town' | 'village' | 'hamlet', number> = { city: 0, town: 0, village: 2, hamlet: 4 };

/**
 * Which picture a settlement gets: its step on the ladder from its kind and importance, moved by
 * `shift` for the map's scale, but no grander than `GRANDEST` for its kind. The leading city is
 * always the grandest. Cities never fall below a walled town, so a wide map of a great city still
 * shows it as a city among towns.
 */
function pictureFor(m: SettlementMark, rnd: () => number, leadingCity: boolean, shift: number): SettlementIcon {
  // Importance within its rank, 0–1 (the vector tiles' rank stands in for population).
  const importance = Math.min(1, Math.max(0, (m.place.population - 80) / 20));
  const roll = rnd() * 0.7 + importance * 0.3;
  const rank = m.place.rank === 'city' || m.place.rank === 'town' || m.place.rank === 'village' ? m.place.rank : 'hamlet';
  const [grand, humble] = START[rank];
  let step = humble - roll * (humble - grand + 0.98) + 0.49 - shift;
  step = Math.max(step, GRANDEST[rank]);
  if (rank === 'city') step = Math.min(step, 2);
  if (leadingCity) step = 0;
  return LADDER[Math.min(LADDER.length - 1, Math.max(0, Math.round(step)))];
}

/** Layer 11: pictures of cities, towns and villages, and the home mark. Districts are only named. */
export function drawSettlements(ctx: RenderContext, layer: SVGGElement, marks: SettlementMark[]): void {
  // Back to front so lower pictures overlap those above them, smaller places beneath larger.
  const order = [...marks].sort((a, b) => a.y - b.y || a.radius - b.radius);
  for (const m of order) {
    const rnd = mulberry32(hashString(`${m.place.rank}:${m.place.name}`));
    if (m.home || isDistrict(m)) continue;
    // The choice took the first number of the place's own sequence; skip it here too, so each
    // picture's freehand details are as they were before the choice moved to placement.
    rnd();
    drawSettlementIcon(layer, m.icon ?? 'cottage', m.x, m.y, m.radius, rnd);
  }
  if (ctx.data.request.pinpoint) {
    const [x, y] = ctx.proj.centre;
    drawHome(layer, x, y, mulberry32(hashString(`home:${x}:${y}`)));
  }
}
