import type { Point } from '../projection';

/**
 * Road network generalisation, in canvas pixels, for a map that is simple to look at.
 *
 * The drawn roads are a filtered slice of a much finer network: a road shown as a highroad turns
 * into a lesser class part way along and seems to stop dead; a side street meets the half of a
 * dual carriageway that was dropped and ends just short of the half that was kept; roundabouts and
 * one-way pairs survive in fragments. This pass treats the drawn roads as one network and tidies
 * it the way a draughtsman would: ends that nearly reach a road are joined to it, junctions closer
 * together than a pen-width or two become one, small rings and side-by-side pairs between the same
 * two junctions become a single line, short dead ends are trimmed, and scraps of road connected to
 * nothing worth drawing are dropped.
 */
export type NetLine = { pts: Point[]; cls: number; oneway?: boolean };

export type NetworkOptions = {
  /** An end within this of another road joins it, whatever its heading. */
  snap: number;
  /** An end heading towards a road within this distance is extended to meet it. */
  bridge: number;
  /**
   * Classes below this are main roads; the rest are streets. Only main roads are bridged and have
   * their junctions and rings merged. Streets are only snapped: their loose ends are mostly real
   * dead ends (tens of thousands in a city), and where blocks are smaller than `contract`, merging
   * their junctions would redraw the street grid as a coarse web.
   */
  mainBelow: number;
  /** Junctions joined by less road than this become one junction. */
  contract: number;
  /** A ring of one-way road (roundabout, gyratory) shorter than this all round becomes one junction. */
  ring: number;
  /** A one-way edge shorter than this that wanders far from a straight line is drawn straight. */
  detour: number;
  /** Two roads between the same junctions, closer than this midway, become their centre line. */
  pair: number;
  /** Dead ends shorter than this are trimmed. */
  spur: number;
  /** A connected piece of network with less road than this in all is dropped. */
  orphan: number;
  /** Whether a point lies at or beyond the map's edge, where a road may end without being a dead end. */
  atEdge: (p: Point) => boolean;
};

type Edge = { pts: Point[]; cls: number; oneway?: boolean; a: number; b: number; len: number; dead?: boolean };

const dist = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]);

function lengthOf(pts: Point[]): number {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1], pts[i]);
  return total;
}

/** A uniform grid over segments or points, for finding what lies near a point. */
class Grid<T> {
  private cells = new Map<number, T[]>();
  constructor(private size: number) {}
  private static key(gx: number, gy: number): number {
    return gx * 1_000_003 + gy;
  }
  addBox(x0: number, y0: number, x1: number, y1: number, item: T): void {
    const s = this.size;
    for (let gx = Math.floor(Math.min(x0, x1) / s); gx <= Math.floor(Math.max(x0, x1) / s); gx++) {
      for (let gy = Math.floor(Math.min(y0, y1) / s); gy <= Math.floor(Math.max(y0, y1) / s); gy++) {
        const k = Grid.key(gx, gy);
        const list = this.cells.get(k);
        if (list) list.push(item);
        else this.cells.set(k, [item]);
      }
    }
  }
  /** Items in the cells within `r` of the point; an item spanning several cells may come more than once. */
  near([x, y]: Point, r: number): T[] {
    const s = this.size;
    const out: T[] = [];
    for (let gx = Math.floor((x - r) / s); gx <= Math.floor((x + r) / s); gx++) {
      for (let gy = Math.floor((y - r) / s); gy <= Math.floor((y + r) / s); gy++) {
        const list = this.cells.get(Grid.key(gx, gy));
        if (list) for (const item of list) out.push(item);
      }
    }
    return out;
  }
}

/**
 * Douglas–Peucker: drop points within `tolerance` px of the line through their neighbours, except
 * those `pinned` (where another road ends).
 */
function thin(pts: Point[], tolerance: number, pinned: (p: Point) => boolean): Point[] {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  for (let k = 1; k < pts.length - 1; k++) if (pinned(pts[k])) keep[k] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const [a, b] = [pts[i], pts[j]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const len = Math.hypot(dx, dy);
    let [worst, at] = [0, -1];
    for (let k = i + 1; k < j; k++) {
      const d = len ? Math.abs((pts[k][0] - a[0]) * dy - (pts[k][1] - a[1]) * dx) / len : dist(pts[k], a);
      if (d > worst) [worst, at] = [d, k];
    }
    if (at >= 0 && worst > tolerance) {
      keep[at] = 1;
      stack.push([i, at], [at, j]);
    }
  }
  return pts.filter((_, k) => keep[k]);
}

class UnionFind {
  private parent: number[] = [];
  add(): number {
    this.parent.push(this.parent.length);
    return this.parent.length - 1;
  }
  find(i: number): number {
    while (this.parent[i] !== i) i = this.parent[i] = this.parent[this.parent[i]];
    return i;
  }
  union(a: number, b: number): number {
    const [ra, rb] = [this.find(a), this.find(b)];
    if (ra !== rb) this.parent[rb] = ra;
    return ra;
  }
}

/** Direction pointing out of a line's end, over its last few pixels. */
function outward(pts: Point[], atStart: boolean): Point {
  const at = (k: number) => pts[atStart ? k : pts.length - 1 - k];
  const end = at(0);
  let k = 1;
  while (k < pts.length - 1 && dist(at(k), end) < 6) k++;
  const len = dist(at(k), end) || 1;
  return [(end[0] - at(k)[0]) / len, (end[1] - at(k)[1]) / len];
}

/** The two polylines resampled to the same number of points along their length, and averaged. */
function centreLine(p: Point[], q: Point[]): Point[] {
  const at = (pts: Point[], total: number) => {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
    return (f: number): Point => {
      const target = f * total;
      let i = 1;
      while (i < pts.length - 1 && cum[i] < target) i++;
      const t = (target - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
    };
  };
  const [lp, lq] = [lengthOf(p), lengthOf(q)];
  const [fp, fq] = [at(p, lp), at(q, lq)];
  const n = Math.max(2, Math.ceil(Math.max(lp, lq) / 8));
  return Array.from({ length: n + 1 }, (_, i) => {
    const [a, b] = [fp(i / n), fq(i / n)];
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Point;
  });
}

export function simplifyNetwork(input: NetLine[], o: NetworkOptions): NetLine[] {
  // Points to the nearest 1/20 px, as one number (exact: canvas coordinates are a few thousand px).
  const vertexKey = (p: Point) => Math.round(p[0] * 20) * 4_000_000 + Math.round(p[1] * 20);
  const endKeys = new Set(input.flatMap((l) => (l.pts.length ? [vertexKey(l.pts[0]), vertexKey(l.pts[l.pts.length - 1])] : [])));
  const lines = input
    .filter((l) => l.pts.length >= 2)
    .map((l) => ({ pts: thin(l.pts, 0.4, (p) => endKeys.has(vertexKey(p))), cls: l.cls, oneway: l.oneway }));

  // 1. Ends that touch or head towards another road join it there: the end is extended to the
  // nearest point on that road, and the road is later split at that point.
  type Seg = { line: number; k: number };
  const segs = new Grid<Seg>(6);
  lines.forEach((l, line) => {
    for (let k = 0; k < l.pts.length - 1; k++) {
      const [a, b] = [l.pts[k], l.pts[k + 1]];
      segs.addBox(a[0], a[1], b[0], b[1], { line, k });
    }
  });
  const splits: { k: number; t: number; p: Point }[][] = lines.map(() => []);
  const extend: { line: number; atStart: boolean; p: Point }[] = [];
  const cosAhead = Math.cos((50 * Math.PI) / 180);
  // Most ends sit exactly on a point of the road they meet (OpenStreetMap shares the node), so
  // they are looked up in a table of points first; only the rest are searched for nearby.
  const vertices = new Map<number, { line: number; k: number }[]>();
  lines.forEach((l, line) => {
    l.pts.forEach((p, k) => {
      const key = vertexKey(p);
      const list = vertices.get(key);
      if (list) list.push({ line, k });
      else vertices.set(key, [{ line, k }]);
    });
  });
  lines.forEach((l, line) => {
    for (const atStart of [true, false]) {
      const p = atStart ? l.pts[0] : l.pts[l.pts.length - 1];
      const shared = vertices.get(vertexKey(p))?.find((v) => v.line !== line);
      if (shared) {
        // A segment index and 0 put the split exactly on that point (its last point: the segment before, at 1).
        const last = shared.k === lines[shared.line].pts.length - 1;
        splits[shared.line].push({ k: last ? shared.k - 1 : shared.k, t: last ? 1 : 0, p: lines[shared.line].pts[shared.k] });
        continue;
      }
      if (o.atEdge(p)) continue;
      const reach = l.cls < o.mainBelow ? o.bridge : o.snap;
      const [ux, uy] = outward(l.pts, atStart);
      let best: { seg: Seg; t: number; q: Point; d: number } | null = null;
      for (const seg of segs.near(p, reach)) {
        if (seg.line === line) continue;
        const pts = lines[seg.line].pts;
        const [ax, ay] = pts[seg.k];
        const [bx, by] = pts[seg.k + 1];
        const dx = bx - ax;
        const dy = by - ay;
        const len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2)) : 0;
        const qx = ax + dx * t;
        const qy = ay + dy * t;
        const d = Math.hypot(p[0] - qx, p[1] - qy);
        if (best && d >= best.d) continue;
        if (d <= o.snap || (d <= reach && ((qx - p[0]) * ux + (qy - p[1]) * uy) / d >= cosAhead)) best = { seg, t, q: [qx, qy], d };
      }
      if (!best) continue;
      splits[best.seg.line].push({ k: best.seg.k, t: best.t, p: best.q });
      if (best.d > 0.01) extend.push({ line, atStart, p: best.q });
    }
  });
  const extendedStart = new Set<number>();
  for (const { line, atStart, p } of extend) {
    if (atStart) {
      lines[line].pts.unshift(p);
      extendedStart.add(line);
    } else {
      lines[line].pts.push(p);
    }
  }

  // 2. Split roads where others join them, so every junction is the end of an edge.
  const pieces: { pts: Point[]; cls: number; oneway?: boolean }[] = [];
  lines.forEach((l, line) => {
    // Extending the start shifted this line's own points by one.
    const shift = extendedStart.has(line) ? 1 : 0;
    const cuts = splits[line]
      .map((s) => ({ at: s.k + shift + s.t, p: s.p }))
      .sort((a, b) => a.at - b.at);
    let current: Point[] = [l.pts[0]];
    let k = 0;
    for (const cut of cuts) {
      const seg = Math.min(Math.floor(cut.at), l.pts.length - 2);
      while (k < seg) current.push(l.pts[++k]);
      if (dist(current[current.length - 1], cut.p) > 0.01) current.push(cut.p);
      if (current.length >= 2 && lengthOf(current) > 0.01) pieces.push({ pts: current, cls: l.cls, oneway: l.oneway });
      current = [cut.p];
    }
    while (k < l.pts.length - 1) current.push(l.pts[++k]);
    if (current.length >= 2 && lengthOf(current) > 0.01) pieces.push({ pts: current, cls: l.cls, oneway: l.oneway });
  });

  // 3. Junctions: ends within a pixel of each other are one node.
  const nodes = new UnionFind();
  const nodePos: Point[] = [];
  const ends = new Grid<number>(4);
  const nodeAt = (p: Point): number => {
    for (const id of ends.near(p, 1)) if (dist(nodePos[id], p) <= 1) return nodes.find(id);
    const id = nodes.add();
    nodePos.push(p);
    ends.addBox(p[0], p[1], p[0], p[1], id);
    return id;
  };
  let edges: Edge[] = pieces.map((piece) => ({
    ...piece,
    a: nodeAt(piece.pts[0]),
    b: nodeAt(piece.pts[piece.pts.length - 1]),
    len: lengthOf(piece.pts),
  }));

  // 4. Junctions joined by a very short edge merge into one, at their mean position; then so do
  // the junctions round a small ring that is mostly one-way road, so a roundabout or a gyratory
  // such as Parliament Square becomes a plain junction. Ordinary blocks are mostly two-way.
  // Each merged junction remembers the junctions it was made from. A merge is refused if it would
  // spread them wider than `reach` from their mean, so merges cannot cascade across a dense city
  // into one point with every road drawn to it; and if it would move any road joining there by
  // more than a third of that road's length, which would bend a short street into a spoke.
  const original = nodePos.slice();
  const joining = new Map<number, Edge[]>();
  for (const e of edges) {
    for (const n of [e.a, e.b]) {
      const list = joining.get(n);
      if (list) list.push(e);
      else joining.set(n, [e]);
    }
  }
  const members = new Map<number, number[]>();
  const merge = (group: number[], reach: number, removing: Set<Edge>): boolean => {
    const roots = [...new Set(group.map((n) => nodes.find(n)))];
    if (roots.length < 2) return true;
    const ids = roots.flatMap((r) => members.get(r) ?? [r]);
    const centre: Point = [
      ids.reduce((t, id) => t + original[id][0], 0) / ids.length,
      ids.reduce((t, id) => t + original[id][1], 0) / ids.length,
    ];
    if (ids.some((id) => dist(original[id], centre) > reach)) return false;
    const inside = new Set(ids);
    for (const id of ids) {
      const moved = dist(original[id], centre);
      for (const e of joining.get(id) ?? []) {
        if (e.dead || removing.has(e) || (inside.has(e.a) && inside.has(e.b))) continue;
        if (e.len < 3 * moved) return false;
      }
    }
    let root = roots[0];
    for (const r of roots.slice(1)) root = nodes.union(root, r);
    nodePos[root] = centre;
    members.set(root, ids);
    return true;
  };
  for (const e of [...edges].sort((x, y) => x.len - y.len)) {
    if (e.len >= o.contract) break;
    if (e.cls < o.mainBelow && merge([e.a, e.b], o.contract, new Set([e]))) e.dead = true;
  }
  // Edges by junction, kept up to date as junctions merge.
  const live = edges.filter((e) => !e.dead);
  const around = new Map<number, Edge[]>();
  for (const e of live) {
    for (const n of new Set([nodes.find(e.a), nodes.find(e.b)])) {
      const list = around.get(n);
      if (list) list.push(e);
      else around.set(n, [e]);
    }
  }
  /** The shortest way from `from` to `to` over live edges other than `skip`, within `limit`. */
  const wayRound = (from: number, to: number, skip: Edge, limit: number): Edge[] | null => {
    const start = nodes.find(from);
    const target = nodes.find(to);
    const best = new Map<number, { d: number; via: Edge | null; prev: number }>([[start, { d: 0, via: null, prev: -1 }]]);
    const queue = [start];
    while (queue.length) {
      // Rings are small, so the queue stays short and a sort is quicker than a heap to write.
      queue.sort((p, q) => best.get(q)!.d - best.get(p)!.d);
      const n = queue.pop()!;
      if (n === target) {
        const path: Edge[] = [];
        for (let k = n; best.get(k)!.via; k = best.get(k)!.prev) path.push(best.get(k)!.via!);
        return path;
      }
      const here = best.get(n)!.d;
      for (const e of around.get(n) ?? []) {
        if (e === skip || e.dead || e.cls >= o.mainBelow) continue;
        const [ra, rb] = [nodes.find(e.a), nodes.find(e.b)];
        const other = ra === n ? rb : ra;
        const d = here + e.len;
        if (other === n || d > limit || (best.get(other)?.d ?? Infinity) <= d) continue;
        best.set(other, { d, via: e, prev: n });
        queue.push(other);
      }
    }
    return null;
  };
  for (const e of live.filter((x) => x.oneway && x.cls < o.mainBelow).sort((x, y) => x.len - y.len)) {
    if (e.dead || e.len >= o.ring || nodes.find(e.a) === nodes.find(e.b)) continue;
    const path = wayRound(e.a, e.b, e, o.ring - e.len);
    if (!path) continue;
    const ring = [e, ...path];
    const oneway = ring.reduce((t, p) => t + (p.oneway ? p.len : 0), 0);
    if (oneway < ring.reduce((t, p) => t + p.len, 0) / 2) continue;
    const roots = [...new Set(ring.flatMap((p) => [nodes.find(p.a), nodes.find(p.b)]))];
    // A ring of perimeter P spans at most P/2; anything wider has run into a neighbouring ring.
    if (!merge(roots, o.ring / 4, new Set(ring))) continue;
    for (const p of ring) p.dead = true;
    const root = nodes.find(roots[0]);
    around.set(root, [...new Set(roots.flatMap((r) => around.get(r) ?? []))]);
  }
  edges = edges.filter((e) => !e.dead);
  for (const e of edges) {
    e.a = nodes.find(e.a);
    e.b = nodes.find(e.b);
    e.pts = [nodePos[e.a], ...e.pts.slice(1, -1), nodePos[e.b]];
    e.len = lengthOf(e.pts);
  }
  // A small ring left joined to one junction (a roundabout whose entries merged) is dropped.
  edges = edges.filter((e) => e.a !== e.b || e.len >= o.orphan);

  // A short one-way edge that wanders far from the line between its ends is what is left of a
  // gyratory whose other side was dropped as a dual carriageway's twin (Parliament Square drawn as
  // three sides of a box): the road through it is drawn straight across instead.
  for (const e of edges) {
    if (!e.oneway || e.cls >= o.mainBelow || e.a === e.b || e.len >= o.detour) continue;
    const [p, q] = [e.pts[0], e.pts[e.pts.length - 1]];
    if (e.len > 1.5 * dist(p, q)) {
      e.pts = [p, q];
      e.len = dist(p, q);
    }
  }

  // 5. Two roads between the same two junctions running close together (a one-way pair, the two
  // halves of a small roundabout) are drawn as one line down their middle.
  const byPair = new Map<string, Edge[]>();
  for (const e of edges) {
    if (e.a === e.b) continue;
    const key = e.a < e.b ? `${e.a},${e.b}` : `${e.b},${e.a}`;
    const list = byPair.get(key);
    if (list) list.push(e);
    else byPair.set(key, [e]);
  }
  for (const group of byPair.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const [p, q] = [group[i], group[j]];
        if (p.dead || q.dead || Math.max(p.len, q.len) > 2 * Math.min(p.len, q.len)) continue;
        const qPts = q.a === p.a ? q.pts : [...q.pts].reverse();
        const mid = centreLine(p.pts, qPts);
        const [mp, mq] = [centreLine(p.pts, p.pts), centreLine(qPts, qPts)];
        if (dist(mp[mp.length >> 1], mq[mq.length >> 1]) > o.pair) continue;
        p.pts = mid;
        p.cls = Math.min(p.cls, q.cls);
        p.oneway = false;
        p.len = lengthOf(mid);
        q.dead = true;
      }
    }
  }
  edges = edges.filter((e) => !e.dead);

  // 6. Short dead ends are trimmed: a run of edges from a loose end, through junctions where only
  // two roads meet, up to a real junction. Trimming can leave a new short dead end, so twice.
  for (let round = 0; round < 2; round++) {
    const incident = new Map<number, Edge[]>();
    for (const e of edges) {
      for (const n of [e.a, e.b]) {
        const list = incident.get(n);
        if (list) list.push(e);
        else incident.set(n, [e]);
      }
    }
    const degree = (n: number) => incident.get(n)?.length ?? 0;
    for (const start of incident.keys()) {
      if (degree(start) !== 1 || o.atEdge(nodePos[start])) continue;
      const run: Edge[] = [];
      let node = start;
      let edge: Edge | undefined = incident.get(start)![0];
      let total = 0;
      while (edge && !edge.dead && total < o.spur) {
        run.push(edge);
        total += edge.len;
        node = edge.a === node ? edge.b : edge.a;
        if (degree(node) !== 2) break;
        edge = incident.get(node)!.find((x) => x !== edge);
      }
      // Remove only a run that ends at a junction of three or more; a short road that ends loose at
      // both ends is an orphan, handled below.
      if (total < o.spur && degree(node) >= 3) for (const e of run) e.dead = true;
    }
    edges = edges.filter((e) => !e.dead);
  }

  // 7. Pieces of network with little road in all are dropped.
  const parts = new UnionFind();
  const partOf = new Map<number, number>();
  const part = (n: number) => {
    if (!partOf.has(n)) partOf.set(n, parts.add());
    return partOf.get(n)!;
  };
  for (const e of edges) parts.union(part(e.a), part(e.b));
  const totals = new Map<number, number>();
  for (const e of edges) {
    const r = parts.find(part(e.a));
    totals.set(r, (totals.get(r) ?? 0) + e.len);
  }
  return edges
    .filter((e) => (totals.get(parts.find(part(e.a))) ?? 0) >= o.orphan)
    .map((e) => ({ pts: e.pts, cls: e.cls }));
}
