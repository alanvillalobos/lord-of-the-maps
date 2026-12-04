import type { Position } from 'geojson';
import { PALETTE } from '../model';
import type { OsmFeature } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { el, length, n, polyline, resample } from './dom';
import { type NetworkOptions, simplifyNetwork } from './network';

/**
 * Railways are drawn the way the roads are. First the parallel tracks of a line (double track,
 * four-track main lines, station throats) are collapsed into one, as divided roads are collapsed to
 * one carriageway. Then the lines are tidied as one network (src/render/network.ts): ends that stop
 * just short of a line join it, short dead ends (sidings, a terminus's fan of platforms) are
 * trimmed, and scraps connected to nothing much are dropped. Each line is inked with cross-ties.
 */

/** Track closer than this (px) to railway already drawn is part of the same corridor. */
const RAIL_MERGE = 30;

/** Railway tidying, in canvas pixels (2048 across); see NetworkOptions. Every railway is a main line. */
const RAIL_NETWORK: Omit<NetworkOptions, 'atEdge'> = {
  snap: 8, bridge: 45, mainBelow: 1, contract: 12, ring: 0, detour: 0, pair: RAIL_MERGE, spur: 250, orphan: 400,
};
/** Distance between cross-ties along a railway, px. */
const TIE_SPACING = 12;
/** Half the length of a cross-tie, px. */
const TIE_HALF = 3.2;

function lines(f: OsmFeature): Position[][] {
  if (f.geometry.type === 'LineString') return [f.geometry.coordinates];
  if (f.geometry.type === 'MultiLineString') return f.geometry.coordinates;
  return [];
}

/** The railway lines to draw, in canvas pixels. */
export function railwayLines(ctx: RenderContext): Point[][] {
  const pieces = ctx.osm.railways.flatMap((f) => lines(f).map((coords) => coords.map(([lon, lat]) => ctx.proj.project(lon, lat))));
  // The lengths are for a full-size map; the legend's small sample cards scale them down.
  const scale = Math.min(1, ctx.proj.width / 2048);
  const options = Object.fromEntries(Object.entries(RAIL_NETWORK).map(([k, v]) => [k, k === 'mainBelow' ? v : v * scale]));
  return simplifyNetwork(collapseParallelTracks(pieces).filter((run) => length(run) >= 4).map((pts) => ({ pts, cls: 0 })), { ...(options as typeof RAIL_NETWORK), atEdge: ([x, y]) => !ctx.proj.inside(x, y, 6) })
    .map((l) => l.pts);
}

export function drawRailways(ctx: RenderContext, layer: SVGGElement, line: Record<string, string>, ink: number): void {
  if (!ctx.osm.railways.length) return;
  let d = '';
  let ties = '';
  for (const run of railwayLines(ctx)) {
    d += polyline(run);
    const samples = resample(run, TIE_SPACING);
    for (let i = 1; i < samples.length - 1; i++) {
      const [ax, ay] = samples[i - 1];
      const [bx, by] = samples[i + 1];
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const nx = (-(by - ay) / len) * TIE_HALF;
      const ny = ((bx - ax) / len) * TIE_HALF;
      const [x, y] = samples[i];
      ties += `M${n(x - nx)},${n(y - ny)}L${n(x + nx)},${n(y + ny)}`;
    }
  }
  if (d) el('path', { ...line, d, stroke: PALETTE.ink, 'stroke-width': ink }, layer);
  if (ties) el('path', { d: ties, fill: 'none', stroke: PALETTE.ink, 'stroke-width': 1.1 }, layer);
}

/**
 * One line per corridor. Tracks are taken longest first, and any stretch near track already drawn
 * is dropped, so each corridor is drawn by its longest track and the rest add only where they part
 * from it.
 */
function collapseParallelTracks(pieces: Point[][]): Point[][] {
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

  return runs;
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
