import type { Point as GeoPoint } from 'geojson';
import { PALETTE, halfExtentsKm } from '../model';
import { LANDMARK_KINDS, type LandmarkKind, type OsmFeature, isStronghold } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, boxesOverlap } from './dom';
import { hashString, mulberry32 } from './random';
import { type Pen, castle, ground, house, shape, stroke, zoomScale } from './settlements';

/**
 * Buildings and grounds that have a place on an old map, each drawn as a small picture in the same
 * pen as the settlements: castles, ruins, moot-halls (town halls), inns (pubs and guest houses),
 * schools, steeples (places of worship) and barrows (cemeteries).
 */
/** `zoom`: how much larger than its base size the picture and its name are drawn (see `zoomScale`). */
export type Landmark = { kind: LandmarkKind; name?: string; x: number; y: number; radius: number; zoom?: number };

/** Half-size of each picture, in px (a village is 20, a hamlet 13, the home 36). */
export const LANDMARK_RADIUS: Record<LandmarkKind, number> = {
  castle: 28,
  ruins: 21,
  hall: 20,
  inn: 18,
  school: 25,
  steeple: 19,
  barrows: 18,
};

/** How far each picture reaches from its point, as multiples of its radius. */
const REACH: Record<LandmarkKind, { half: number; up: number; down: number }> = {
  castle: { half: 1.1, up: 1.4, down: 0.8 },
  ruins: { half: 1.0, up: 0.6, down: 0.8 },
  hall: { half: 1.0, up: 1.0, down: 0.7 },
  inn: { half: 1.1, up: 0.9, down: 0.7 },
  school: { half: 0.95, up: 0.95, down: 0.7 },
  steeple: { half: 1.05, up: 1.3, down: 0.7 },
  barrows: { half: 1.15, up: 0.6, down: 0.6 },
};

/**
 * Most of each kind on one map. Landmarks are taken in order of importance: the first of each kind
 * (castles before ruins, halls, inns, schools, churches and graveyards), then the second of each,
 * and so on, each kind nearest the map's centre first. So a town's one castle is never crowded out
 * by its schools, and even a map with few landmarks shows a mix.
 */
const MAX_OF_KIND: Record<LandmarkKind, number> = { castle: 4, ruins: 3, hall: 2, inn: 3, school: 4, steeple: 3, barrows: 2 };
/** Most landmarks on one map at each stop of the Landmarks slider: Few, Some, Many. */
const MAX_LANDMARKS = [5, 14, 21];
/** At Many, each kind's limit is raised by this factor. */
const MANY_FACTOR = 1.5;

/**
 * Buildings stand out only on maps of a town or less: beyond this half-extent a school or inn is
 * lost among the settlements. Castles and ruins are drawn on maps of any size.
 */
const MAX_TOWN_HALF_EXTENT_KM = 5;
/**
 * A larger map that is quiet (farmland, open hills, one town) has room to spare, and its schools
 * and churches fill it: up to this half-extent (about 10 miles), when it shows few settlements.
 */
const MAX_QUIET_HALF_EXTENT_KM = 16;
const MAX_QUIET_SETTLEMENTS = 5;

/** Names that are always set beside their picture; a school or inn whose name finds no room is left out. */
export const needsName = (kind: LandmarkKind) => kind === 'school' || kind === 'inn';

export function landmarkBox(l: Landmark): Box {
  const { half, up, down } = REACH[l.kind];
  return { x0: l.x - l.radius * half - 2, y0: l.y - l.radius * up - 2, x1: l.x + l.radius * half + 2, y1: l.y + l.radius * down + 2 };
}

/** Longest name written beside a landmark; a longer one is left off (and a school or inn with it). */
const MAX_NAME_LENGTH = 30;

/**
 * The name written beside a landmark: without asides in brackets or after a comma ("The Market Tap
 * (Tap Social)", "Hochschule Ansbach, Campus Rothenburg"), and schools without their grade or
 * "School", which the schoolhouse already says ("Greenbrook Elementary School" becomes
 * "Greenbrook"). Steeples go unnamed: the picture says enough.
 */
export function landmarkName(l: Landmark): string | undefined {
  if (!l.name || l.kind === 'steeple') return undefined;
  let name = l.name.replace(/\s*\([^)]*\)/g, '').split(/,\s/)[0];
  if (l.kind === 'school') {
    const short = name.replace(new RegExp(`(\\s+${GRADE.source})*(\\s+School)?\\s*$`, 'i'), '').trim();
    // Keep a name that would be left with nothing but a grade ("High School").
    if (short.length >= 3 && !new RegExp(`^${GRADE.source}$`, 'i').test(short)) name = short;
  }
  name = name.replace(/\s+/g, ' ').trim();
  return name && name.length <= MAX_NAME_LENGTH && !PLACEHOLDER.test(name) ? name : undefined;
}

/** The grade in a school's name, dropped with "School". */
const GRADE = /(Elementary|Primary|Middle|Junior|Senior|High|Intermediate|Infant|Public|Charter)/;

/** Names that only say what the thing is ("Classrooms", "Church"), which are not written. */
const PLACEHOLDER = /^(the )?(classrooms?|school|church|chapel|cemetery|graveyard|pub|inn|town hall|building|portables?)$/i;

/** Schools for the very young, which the tiles class with schools. */
const PRESCHOOL = /maternelle|kindergarten|pre-?school|nursery|day ?care|\bkita\b|crèche|krippe|montessori/i;

/**
 * Castles in the data include manor houses and palaces ("Maison Lambert", "Palais de l'Isle"),
 * which are drawn as halls instead.
 */
const MANOR = /^(maison|manoir|palais|palazzo|palacio|villa|herrenhaus|schlösschen|landhaus)\b|\b(house|manor|palace|hall|villa)$/i;

function kindOf(f: OsmFeature): LandmarkKind | undefined {
  const kind = f.properties.landmark as LandmarkKind;
  const name = f.properties.name ?? '';
  if (kind === 'castle' && MANOR.test(name)) return 'hall';
  if (kind === 'school' && PRESCHOOL.test(name)) return undefined;
  return kind;
}

/**
 * Choose and place the landmarks, clear of the settlement pictures, the home and each other.
 * `occupied`: the footprints already taken. `settlements`: how many settlement pictures the map
 * shows. Pictures on dry land only, except castles and ruins, which may stand on an island or a moat.
 */
export function placeLandmarks(ctx: RenderContext, occupied: Box[], settlements: number): Landmark[] {
  const { halfW, halfH } = halfExtentsKm(ctx.data.request.shape);
  const extent = Math.max(halfW, halfH);
  // At Many, buildings are drawn on maps of any size, and more of each kind.
  const many = ctx.detail.landmarks >= 3;
  const town = many || extent <= MAX_TOWN_HALF_EXTENT_KM ||
    (extent <= MAX_QUIET_HALF_EXTENT_KM && settlements <= MAX_QUIET_SETTLEMENTS);
  const factor = many ? MANY_FACTOR : 1;
  const maxLandmarks = MAX_LANDMARKS[ctx.detail.landmarks - 1];
  const zoom = zoomScale(extent);
  const scale = zoom;
  const [cx, cy] = ctx.proj.centre;

  const candidates: (Landmark & { order: number; rank: number; turn: number })[] = [];
  for (const f of ctx.osm.landmarks as OsmFeature[]) {
    const kind = kindOf(f);
    if (!kind || (!town && !isStronghold(kind))) continue;
    const [lon, lat] = (f.geometry as GeoPoint).coordinates;
    const [x, y] = ctx.proj.project(lon, lat);
    const radius = LANDMARK_RADIUS[kind] * scale;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !ctx.proj.inside(x, y, radius * 1.4)) continue;
    candidates.push({
      kind,
      name: f.properties.name,
      x,
      y,
      radius,
      order: LANDMARK_KINDS.indexOf(kind),
      rank: Number(f.properties.rank) || 99,
      turn: 0,
    });
  }
  // Within each kind, nearest the centre first; then take turns between kinds.
  candidates.sort((a, b) => a.order - b.order || Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy) || a.rank - b.rank);
  candidates.forEach((c, i) => { c.turn = i > 0 && candidates[i - 1].kind === c.kind ? candidates[i - 1].turn + 1 : 0; });
  candidates.sort((a, b) => a.turn - b.turn || a.order - b.order);

  const placed: Landmark[] = [];
  const taken = [...occupied];
  const counts = new Map<LandmarkKind, number>();
  for (const c of candidates) {
    if (placed.length >= maxLandmarks) break;
    if ((counts.get(c.kind) ?? 0) >= Math.round(MAX_OF_KIND[c.kind] * factor)) continue;
    // The same place is often in the data twice, as a building and as its grounds.
    if (placed.some((p) => p.kind === c.kind && (p.name === c.name || Math.hypot(p.x - c.x, p.y - c.y) < c.radius * 2))) continue;
    const at: Landmark = { kind: c.kind, name: c.name, x: c.x, y: c.y, radius: c.radius, zoom };
    if (needsName(c.kind) && !landmarkName(at)) continue;
    // A castle with no name in the data is usually a coastal battery or a bunker, not a castle.
    if (c.kind === 'castle' && !c.name?.trim()) continue;
    const landmark = clearSpot(at, taken);
    if (!landmark) continue;
    const box = landmarkBox(landmark);
    if (!isStronghold(c.kind) && ctx.water.hitsBox(box)) continue;
    placed.push(landmark);
    taken.push(box);
    counts.set(c.kind, (counts.get(c.kind) ?? 0) + 1);
    ctx.blocked.addBox(box);
  }
  return placed;
}

/** Farthest a landmark is moved, in radii, to stand clear of the home or a settlement it touches. */
const MAX_NUDGE = 1.5;

/**
 * The landmark where it is if that is clear of `taken`; otherwise moved straight away from what it
 * touches (a school beside the home, say) until it is clear, by at most `MAX_NUDGE` radii; or null.
 */
function clearSpot(l: Landmark, taken: Box[]): Landmark | null {
  const hit = taken.find((b) => boxesOverlap(b, landmarkBox(l)));
  if (!hit) return l;
  let dx = l.x - (hit.x0 + hit.x1) / 2;
  let dy = l.y - (hit.y0 + hit.y1) / 2;
  const len = Math.hypot(dx, dy) || 1;
  [dx, dy] = len < 1 ? [1, 0] : [dx / len, dy / len];
  for (let step = 0.25; step <= MAX_NUDGE + 1e-9; step += 0.25) {
    const moved = { ...l, x: l.x + dx * step * l.radius, y: l.y + dy * step * l.radius };
    const box = landmarkBox(moved);
    if (!taken.some((b) => boxesOverlap(b, box))) return moved;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Pictures. Each is centred on (x, y) and spans about 2r wide, drawn with the settlements' pen.

const ring = (cx: number, cy: number, rx: number, ry = rx, steps = 16): Point[] =>
  Array.from({ length: steps }, (_, k) => [cx + Math.cos((k / steps) * Math.PI * 2) * rx, cy + Math.sin((k / steps) * Math.PI * 2) * ry] as Point);

/** A round-headed opening (door, window or belfry) from `bottom` up to `top`, filled with ink. */
function arch(pen: Pen, cx: number, bottom: number, top: number, w: number): void {
  const pts: Point[] = [[cx - w / 2, bottom], [cx - w / 2, top + w / 2]];
  for (let k = 1; k < 6; k++) {
    const a = Math.PI - (k / 6) * Math.PI;
    pts.push([cx + (Math.cos(a) * w) / 2, top + w / 2 - (Math.sin(a) * w) / 2]);
  }
  pts.push([cx + w / 2, top + w / 2], [cx + w / 2, bottom]);
  shape(pen, pts, PALETTE.ink);
}

function windowAt(pen: Pen, cx: number, top: number, w: number, h: number): void {
  shape(pen, [[cx - w / 2, top + h], [cx - w / 2, top], [cx + w / 2, top], [cx + w / 2, top + h]], PALETTE.ink);
}

/** A schoolhouse: a long, low hall with windows down its side and a bell hung in a cote on the ridge. */
function school(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.6;
  const h = r * 0.6;
  const ridge = base - h - r * 0.4;
  // The bell-cote's posts stand on the ridge, behind the roof's outline.
  stroke(pen, [[x - r * 0.12, ridge + r * 0.05], [x - r * 0.12, ridge - r * 0.32]]);
  stroke(pen, [[x + r * 0.12, ridge + r * 0.05], [x + r * 0.12, ridge - r * 0.32]]);
  house(pen, x, base, r * 1.75, h, r * 0.4);
  shape(pen, [[x - r * 0.2, ridge - r * 0.3], [x, ridge - r * 0.52], [x + r * 0.2, ridge - r * 0.3]]);
  // The bell.
  const bt = ridge - r * 0.28;
  const bb = ridge - r * 0.06;
  shape(pen, [[x - r * 0.08, bb], [x - r * 0.06, bt + r * 0.08], [x, bt], [x + r * 0.06, bt + r * 0.08], [x + r * 0.08, bb]], PALETTE.ink);
  for (const f of [-0.62, -0.38, 0.38, 0.62]) windowAt(pen, x + f * r, base - h * 0.8, r * 0.13, h * 0.38);
  ground(pen, x - r * 1.0, x + r * 1.0, base);
}

/** An inn: a deep-roofed house with a smoking chimney and a sign hung from a bracket. */
function inn(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.6;
  const hx = x - r * 0.15;
  const h = r * 0.7;
  const roof = r * 0.5;
  // The chimney rises from behind the roof's right slope.
  const chx = hx + r * 0.28;
  const roofAt = base - h - roof * (1 - 0.28 / 0.6);
  shape(pen, [[chx - r * 0.07, roofAt + r * 0.08], [chx - r * 0.07, roofAt - r * 0.22], [chx + r * 0.07, roofAt - r * 0.22], [chx + r * 0.07, roofAt + r * 0.08]], PALETTE.ink);
  const smoke: Point[] = [];
  for (let k = 0; k <= 6; k++) smoke.push([chx + Math.sin(k * 0.9) * r * 0.06 + k * r * 0.03, roofAt - r * 0.27 - k * r * 0.05]);
  stroke(pen, smoke, pen.w * 0.7);
  house(pen, hx, base, r * 1.2, h, roof);
  windowAt(pen, hx - r * 0.38, base - h * 0.75, r * 0.14, h * 0.3);
  windowAt(pen, hx + r * 0.38, base - h * 0.75, r * 0.14, h * 0.3);
  // A post beside the door, its arm holding out a hanging sign.
  const px = x + r * 0.62;
  const top = base - r * 1.0;
  stroke(pen, [[px, base], [px, top]], pen.w * 1.1);
  stroke(pen, [[px, top], [px + r * 0.42, top]], pen.w);
  stroke(pen, [[px, top + r * 0.18], [px + r * 0.16, top]], pen.w * 0.6);
  const sx0 = px + r * 0.06;
  const sx1 = px + r * 0.42;
  stroke(pen, [[sx0 + r * 0.04, top], [sx0 + r * 0.04, top + r * 0.1]], pen.w * 0.6);
  stroke(pen, [[sx1 - r * 0.04, top], [sx1 - r * 0.04, top + r * 0.1]], pen.w * 0.6);
  shape(pen, [[sx0, top + r * 0.1], [sx1, top + r * 0.1], [sx1, top + r * 0.48], [sx0, top + r * 0.48]]);
  shape(pen, ring((sx0 + sx1) / 2, top + r * 0.29, r * 0.09), PALETTE.ink);
  ground(pen, x - r * 0.9, x + r * 1.1, base);
}

/**
 * A steeple: a church seen side-on, a long nave with arched windows and, at its west end, a square
 * tower with paired belfry openings under a tall spire. (A lone tower would read as a watchtower.)
 */
function steeple(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.65;
  const side = pen.rnd() < 0.5 ? -1 : 1;
  const tx = x - side * r * 0.15;
  const hw = r * 0.22;
  // Nave: walls and a long pitched roof seen from the side, running from behind the tower, so the
  // church reads as one building.
  const n0 = tx;
  const n1 = x + side * r * 1.0;
  const [nl, nr] = side > 0 ? [n0, n1] : [n1, n0];
  const wall = r * 0.42;
  const roof = r * 0.3;
  shape(pen, [[nl, base], [nl, base - wall], [nl + r * 0.08, base - wall - roof], [nr - r * 0.08, base - wall - roof], [nr, base - wall], [nr, base]]);
  stroke(pen, [[nl, base - wall], [nr, base - wall]], pen.w * 0.7);
  // Windows along the part of the nave that shows beside the tower.
  const shown = tx + side * hw;
  for (const t of [0.25, 0.5, 0.75]) {
    const wx = shown + (n1 - shown) * t;
    arch(pen, wx, base - wall * 0.25, base - wall * 0.8, r * 0.1);
  }
  // Tower in front of the nave's end, its spire with a little finial.
  const top = base - r * 1.0;
  shape(pen, [[tx - hw, base], [tx - hw, top], [tx + hw, top], [tx + hw, base]]);
  stroke(pen, [[tx - hw, top + r * 0.38], [tx + hw, top + r * 0.38]], pen.w * 0.6);
  arch(pen, tx - hw * 0.45, top + r * 0.3, top + r * 0.08, r * 0.1);
  arch(pen, tx + hw * 0.45, top + r * 0.3, top + r * 0.08, r * 0.1);
  arch(pen, tx, base, base - r * 0.3, r * 0.16);
  const apex = base - r * 1.85;
  shape(pen, [[tx - hw * 1.15, top], [tx, apex], [tx + hw * 1.15, top]]);
  shape(pen, ring(tx, apex - r * 0.05, r * 0.045, r * 0.045, 10), PALETTE.ink);
  ground(pen, x - r * 1.05, x + r * 1.05, base);
}

/** A moot-hall: a broad timbered hall with a great arched door and a lantern on its ridge. */
function hall(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.6;
  const x0 = x - r * 0.9;
  const x1 = x + r * 0.9;
  const h = r * 0.6;
  const ridge = base - h - r * 0.45;
  // Lantern, behind the roof.
  shape(pen, [[x - r * 0.1, ridge + r * 0.05], [x - r * 0.1, ridge - r * 0.22], [x + r * 0.1, ridge - r * 0.22], [x + r * 0.1, ridge + r * 0.05]]);
  shape(pen, [[x - r * 0.15, ridge - r * 0.22], [x, ridge - r * 0.48], [x + r * 0.15, ridge - r * 0.22]]);
  // Hipped roof over the walls.
  shape(pen, [[x0, base], [x0, base - h], [x0 + r * 0.35, ridge], [x1 - r * 0.35, ridge], [x1, base - h], [x1, base]]);
  stroke(pen, [[x0, base - h], [x1, base - h]], pen.w * 0.7);
  // Timbers.
  for (const f of [-0.6, -0.3, 0.3, 0.6]) stroke(pen, [[x + f * r, base - h], [x + f * r, base]], pen.w * 0.55);
  arch(pen, x, base, base - h * 0.75, r * 0.32);
  windowAt(pen, x - r * 0.45, base - h * 0.75, r * 0.12, h * 0.3);
  windowAt(pen, x + r * 0.45, base - h * 0.75, r * 0.12, h * 0.3);
  ground(pen, x - r * 1.05, x + r * 1.05, base);
}

/** Barrows: grassy burial mounds, the largest crowned with a standing stone. */
function barrows(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.5;
  const mound = (cx: number, w: number, h: number): Point[] => {
    const pts: Point[] = [];
    for (let k = 0; k <= 10; k++) {
      const t = k / 10;
      pts.push([cx - w / 2 + t * w, base - Math.pow(Math.sin(Math.PI * t), 0.7) * h]);
    }
    return pts;
  };
  const stone = (sx: number, top: number, w: number, h: number) =>
    shape(pen, [[sx - w / 2, top + h], [sx - w / 2, top + w * 0.4], [sx, top], [sx + w / 2, top + w * 0.4], [sx + w / 2, top + h]]);
  shape(pen, mound(x - r * 0.6, r * 0.9, r * 0.42), PALETTE.ink, 0.18);
  stone(x + r * 0.62, base - r * 0.36 - r * 0.32, r * 0.16, r * 0.38);
  shape(pen, mound(x + r * 0.62, r * 0.85, r * 0.36), PALETTE.ink, 0.18);
  stone(x - r * 0.1, base - r * 0.62 - r * 0.42, r * 0.2, r * 0.5);
  stone(x + r * 0.14, base - r * 0.6 - r * 0.32, r * 0.17, r * 0.4);
  shape(pen, mound(x, r * 1.15, r * 0.62), PALETTE.ink, 0.25);
  ground(pen, x - r * 1.1, x + r * 1.1, base);
}

/** Ruins: a broken tower with a gaping window, the stubs of its walls and fallen stones. */
function ruins(pen: Pen, x: number, y: number, r: number): void {
  const base = y + r * 0.7;
  const t = (dx: number, dy: number): Point => [x + dx * r, base - dy * r];
  shape(pen, [t(-0.85, 0), t(-0.85, 0.3), t(-0.68, 0.38), t(-0.55, 0.24), t(-0.3, 0.27), t(-0.3, 0)]);
  shape(pen, [t(0.3, 0), t(0.3, 0.48), t(0.47, 0.52), t(0.58, 0.32), t(0.8, 0.27), t(0.88, 0.14), t(0.88, 0)]);
  shape(pen, [t(-0.3, 0), t(-0.3, 1.1), t(-0.16, 1.22), t(-0.06, 0.98), t(0.08, 1.04), t(0.18, 0.86), t(0.3, 0.74), t(0.3, 0)]);
  arch(pen, x - r * 0.02, base - r * 0.42, base - r * 0.78, r * 0.18);
  // A crack down from the broken top.
  stroke(pen, [t(0.18, 0.86), t(0.12, 0.7), t(0.16, 0.58)], pen.w * 0.6);
  for (const [dx, w] of [[0.98, 0.1], [1.1, 0.07], [-0.98, 0.08]] as const) {
    shape(pen, [t(dx - w, 0), t(dx - w * 0.8, w * 0.9), t(dx + w * 0.7, w), t(dx + w, 0)]);
  }
  ground(pen, x - r * 1.15, x + r * 1.15, base);
}

const PICTURES: Record<LandmarkKind, (pen: Pen, x: number, y: number, r: number) => void> = {
  castle,
  ruins,
  hall,
  inn,
  school,
  steeple,
  barrows,
};

/** Landmark pictures, back to front, on the settlements layer beneath the settlements themselves. */
export function drawLandmarks(layer: SVGGElement, landmarks: Landmark[]): void {
  for (const l of [...landmarks].sort((a, b) => a.y - b.y)) {
    const rnd = mulberry32(hashString(`${l.kind}:${l.name ?? ''}:${Math.round(l.x)}:${Math.round(l.y)}`));
    PICTURES[l.kind]({ layer, rnd, w: Math.max(1.1, l.radius * 0.07) }, l.x, l.y, l.radius);
  }
}
