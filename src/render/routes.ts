import type { FeatureCollection, Position } from 'geojson';
import { PALETTE } from '../model';
import type { OsmFeature } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { el, length, n, polyline, resample } from './dom';
import { simplifyNetwork } from './network';

const collection = (features: OsmFeature[]): FeatureCollection => ({ type: 'FeatureCollection', features });

/**
 * Road styles of old hand-drawn maps: every road a single solid pen line, highroads drawn
 * heavier than roads, lanes finer and in a lighter ink; tracks and paths dotted. Railways
 * are a local-road line with cross-ties.
 */
const ROAD_STYLE = {
  major: { ink: 2.6 },
  minor: { ink: 1.3 },
  street: { ink: 1 },
  track: { ink: 1.3, dash: '0.1 4.5' },
} as const;

/** Road network tidying, in canvas pixels (2048 across); see simplifyNetwork. */
const NETWORK = { snap: 3, bridge: 16, mainBelow: 2, contract: 12, ring: 100, detour: 200, pair: 28, spur: 30, orphan: 80 };

/** Track closer than this (px) to railway already drawn is part of the same corridor. */
const RAIL_MERGE = 30;
/**
 * Railway left shorter than this (px) once corridors are merged, and ending loose inside the map,
 * is a platform road or a scrap of station throat, and is dropped.
 */
const RAIL_SPUR = 250;
/** A run's end within this (px) of another run is joined to it; otherwise it ends loose. */
const RAIL_JOIN = 8;
/** A scrap of railway shorter than this (px) is never drawn, however it connects. */
const RAIL_SCRAP = 40;
/** Distance between cross-ties along a railway, px. */
const TIE_SPACING = 12;

function lines(f: OsmFeature): Position[][] {
  if (f.geometry.type === 'LineString') return [f.geometry.coordinates];
  if (f.geometry.type === 'MultiLineString') return f.geometry.coordinates;
  return [];
}

/** Layer 8: roads in four visual classes, then railways with cross-ties. Never shields or numbers. */
export function drawRoutes(ctx: RenderContext, layer: SVGGElement): void {
  const { roads } = ctx.osm;
  // Highroads, roads and lanes are tidied as one network (src/render/network.ts); tracks are a
  // dotted network of their own and drawn as they come.
  const classes = ['major', 'minor', 'street'] as const;
  const net = simplifyNetwork(
    classes.flatMap((name, cls) => roads[name].flatMap((f) =>
      lines(f).map((coords) => ({ cls, oneway: f.properties.oneway === 'yes', pts: coords.map(([lon, lat]) => ctx.proj.project(lon, lat)) })))),
    { ...NETWORK, atEdge: ([x, y]) => !ctx.proj.inside(x, y, 6) },
  );
  const drawn = classes.map((_, cls) => net.filter((l) => l.cls === cls).map((l) => polyline(l.pts)).join(''));
  const paths = {
    major: drawn[0],
    minor: drawn[1],
    street: drawn[2],
    track: roads.track.length ? ctx.proj.path(collection(roads.track)) ?? '' : '',
  };
  const line = { fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };

  // Dotted tracks first, then streets, then local roads; main roads are inked over them all.
  if (paths.track) {
    el('path', { ...line, d: paths.track, stroke: PALETTE.trailInk, 'stroke-width': ROAD_STYLE.track.ink, 'stroke-dasharray': ROAD_STYLE.track.dash }, layer);
  }
  if (paths.street) {
    el('path', { ...line, d: paths.street, stroke: PALETTE.laneInk, 'stroke-width': ROAD_STYLE.street.ink }, layer);
  }
  if (paths.minor) {
    el('path', { ...line, d: paths.minor, stroke: PALETTE.roadInk, 'stroke-width': ROAD_STYLE.minor.ink }, layer);
  }
  if (paths.major) {
    el('path', { ...line, d: paths.major, stroke: PALETTE.roadInk, 'stroke-width': ROAD_STYLE.major.ink }, layer);
  }

  drawRailways(ctx, layer, line);
}

/**
 * Railways, one line per corridor. Double track, sidings and station yards are mapped as several
 * parallel lines a few metres apart; drawn as they are, they bundle into a thick smear with doubled
 * cross-ties. Lines are taken longest first, and any stretch near track already drawn is dropped.
 */
function drawRailways(ctx: RenderContext, layer: SVGGElement, line: Record<string, string>): void {
  if (!ctx.osm.railways.length) return;
  const pieces: Point[][] = [];
  for (const rail of ctx.osm.railways) {
    for (const coords of lines(rail)) pieces.push(coords.map(([lon, lat]) => ctx.proj.project(lon, lat)));
  }
  const runs = railRuns(pieces, ([x, y]) => ctx.proj.inside(x, y, 6));

  let d = '';
  let ties = '';
  for (const run of runs) {
    d += polyline(run);
    const samples = resample(run, TIE_SPACING);
    for (let i = 1; i < samples.length - 1; i++) {
      const [ax, ay] = samples[i - 1];
      const [bx, by] = samples[i + 1];
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const nx = (-(by - ay) / len) * 3.2;
      const ny = ((bx - ax) / len) * 3.2;
      const [x, y] = samples[i];
      ties += `M${n(x - nx)},${n(y - ny)}L${n(x + nx)},${n(y + ny)}`;
    }
  }
  if (d) el('path', { ...line, d, stroke: PALETTE.ink, 'stroke-width': ROAD_STYLE.minor.ink }, layer);
  if (ties) el('path', { d: ties, fill: 'none', stroke: PALETTE.ink, 'stroke-width': 1.1 }, layer);
}

/**
 * Railway runs to draw, one line per corridor. Tracks are taken longest first, and any stretch near
 * track already drawn is dropped; short spurs that end loose inside the map (platform roads, the
 * fan of a terminus) go too. `inside` says whether a point is inside the map.
 */
export function railRuns(pieces: Point[][], inside: (p: Point) => boolean): Point[][] {
  const tracks = joinPieces(pieces).map((t) => resample(t, 3));
  tracks.sort((a, b) => b.length - a.length);

  // Every drawn sample is indexed with its track and position along it. A sample counts as near
  // drawn railway if it lies within RAIL_MERGE of another track, or of this same track further back
  // than the stretch just walked (so a line that doubles back along its twin is caught too).
  type Sample = { x: number; y: number; track: number; index: number };
  const cell = RAIL_MERGE;
  const grid = new Map<string, Sample[]>();
  const recent = Math.ceil((RAIL_MERGE * 4) / 3);
  const near = (x: number, y: number, track: number, index: number) => {
    const gx = Math.floor(x / cell);
    const gy = Math.floor(y / cell);
    for (let j = gy - 1; j <= gy + 1; j++) {
      for (let i = gx - 1; i <= gx + 1; i++) {
        for (const q of grid.get(`${i},${j}`) ?? []) {
          if (q.track === track && index - q.index <= recent) continue;
          if (Math.hypot(q.x - x, q.y - y) < RAIL_MERGE) return true;
        }
      }
    }
    return false;
  };
  const add = (s: Sample) => {
    const k = `${Math.floor(s.x / cell)},${Math.floor(s.y / cell)}`;
    const list = grid.get(k);
    if (list) list.push(s);
    else grid.set(k, [s]);
  };

  const runs: Point[][] = [];
  tracks.forEach((track, t) => {
    let run: Point[] = [];
    let prev: Point | null = null;
    let prevNear = false;
    track.forEach((p, index) => {
      const isNear = near(p[0], p[1], t, index);
      if (isNear) {
        // A branch rejoining the corridor runs on to meet it, rather than stopping short.
        if (run.length) run.push(p);
        if (run.length > 1) runs.push(run);
        run = [];
      } else {
        if (!run.length && prev && prevNear) run.push(prev);
        run.push(p);
        add({ x: p[0], y: p[1], track: t, index });
      }
      prev = p;
      prevNear = isNear;
    });
    if (run.length > 1) runs.push(run);
  });

  // A run's end is loose if it lies inside the map and no other run passes within RAIL_JOIN of it.
  const samples = new Map<string, number[]>();
  const cellKey = (x: number, y: number) => `${Math.floor(x / RAIL_JOIN)},${Math.floor(y / RAIL_JOIN)}`;
  runs.forEach((run, r) => {
    for (const [x, y] of resample(run, RAIL_JOIN / 2)) samples.set(cellKey(x, y), [...(samples.get(cellKey(x, y)) ?? []), r]);
  });
  const loose = ([x, y]: Point, r: number) => {
    if (!inside([x, y])) return false;
    const [gx, gy] = [Math.floor(x / RAIL_JOIN), Math.floor(y / RAIL_JOIN)];
    for (let j = gy - 1; j <= gy + 1; j++) {
      for (let i = gx - 1; i <= gx + 1; i++) if ((samples.get(`${i},${j}`) ?? []).some((o) => o !== r)) return false;
    }
    return true;
  };

  return runs.filter((run, r) => {
    const len = length(run);
    return len >= RAIL_SCRAP && (len >= RAIL_SPUR || (!loose(run[0], r) && !loose(run[run.length - 1], r)));
  });
}

/**
 * Rejoin lines whose ends meet (tile cuts split one railway into pieces), so each railway is walked
 * as one line; otherwise a piece starting where the last one ended would begin a few pixels late.
 */
function joinPieces(pieces: Point[][]): Point[][] {
  const meet = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1;
  // Line ends indexed by the 1-px cell they fall in, so a meeting end is looked for only among the
  // ends nearby. A big city has thousands of rail pieces; comparing every pair is far too slow.
  const ends = new Map<string, Set<number>>();
  const cellOf = (p: Point) => [Math.round(p[0]), Math.round(p[1])];
  const index = (id: number, line: Point[], add: boolean) => {
    for (const p of [line[0], line[line.length - 1]]) {
      const [cx, cy] = cellOf(p);
      const key = `${cx},${cy}`;
      const set = ends.get(key);
      if (add) {
        if (set) set.add(id);
        else ends.set(key, new Set([id]));
      } else {
        set?.delete(id);
      }
    }
  };
  const nearby = (p: Point): number[] => {
    const [cx, cy] = cellOf(p);
    const out: number[] = [];
    for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) out.push(...(ends.get(`${x},${y}`) ?? []));
    return out;
  };

  // Double track is often mapped as two lines with the same ends; keep one, or the join below
  // would run out along one and back along its twin.
  const lines: (Point[] | null)[] = [];
  for (const p of pieces) {
    if (p.length < 2) continue;
    const [s, e] = [p[0], p[p.length - 1]];
    const twin = nearby(s).some((id) => {
      const q = lines[id]!;
      const [qs, qe] = [q[0], q[q.length - 1]];
      return (meet(s, qs) && meet(e, qe)) || (meet(s, qe) && meet(e, qs));
    });
    if (twin) continue;
    lines.push(p.slice());
    index(lines.length - 1, p, true);
  }

  // Extend each line from its end, joining the first line (in order) that starts or ends there,
  // until none does. Joining never makes a new end, so one pass leaves no ends that still meet.
  for (let i = 0; i < lines.length; i++) {
    for (;;) {
      const a = lines[i];
      if (!a) break;
      const tail = a[a.length - 1];
      let j = -1;
      let reversed = false;
      for (const id of nearby(tail)) {
        const b = lines[id];
        if (id === i || !b || (j >= 0 && id > j)) continue;
        if (meet(tail, b[0])) [j, reversed] = [id, false];
        else if (meet(tail, b[b.length - 1])) [j, reversed] = [id, true];
      }
      if (j < 0) break;
      const b = lines[j]!;
      index(i, a, false);
      index(j, b, false);
      lines[i] = reversed ? [...a, ...b.slice(0, -1).reverse()] : [...a, ...b.slice(1)];
      lines[j] = null;
      index(i, lines[i]!, true);
    }
  }
  return lines.filter((l): l is Point[] => l !== null);
}
