import type { FeatureCollection } from 'geojson';
import { TREE_SPACING } from '../detail';
import { PALETTE } from '../model';
import type { OpenLandKind, OsmFeature } from '../osm';
import type { RenderContext } from './context';
import { el, n, polyline, smoothPath } from './dom';
import { Mask, SpacingIndex } from './mask';
import { mulberry32 } from './random';
import type { Point } from '../projection';
import type { ReliefGlyph } from './relief';
import { type PolygonRings, outlineRuns, projectPolygons } from './water';

const collection = (features: OsmFeature[]): FeatureCollection => ({ type: 'FeatureCollection', features });

type Rnd = () => number;

/** A random number in [lo, hi). */
const between = (rnd: Rnd, lo: number, hi: number) => lo + rnd() * (hi - lo);

/** A slightly bowed pen stroke from a to b. */
function stroke(rnd: Rnd, ax: number, ay: number, bx: number, by: number, bow: number): string {
  const len = Math.hypot(bx - ax, by - ay) || 1;
  const k = (rnd() - 0.5) * 2 * bow * len;
  const cx = (ax + bx) / 2 + (-(by - ay) / len) * k;
  const cy = (ay + by) / 2 + ((bx - ax) / len) * k;
  return `M${n(ax)},${n(ay)}Q${n(cx)},${n(cy)} ${n(bx)},${n(by)}`;
}

/** A small closed loop with a wavering radius, as a pen draws a little circle. */
function loop(rnd: Rnd, x: number, y: number, r: number): string {
  const count = 6;
  const start = rnd() * Math.PI * 2;
  const pts: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const a = start + (i / count) * Math.PI * 2;
    const rr = r * between(rnd, 0.8, 1.15);
    pts.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr]);
  }
  return smoothPath(pts, true);
}

/** Meadow: a tuft of 3–5 grass blades fanning from one root, each a different height and bend. */
function grassTuft(x: number, y: number, rnd: Rnd): string {
  const blades = 3 + Math.floor(rnd() * 3);
  const lean = (rnd() - 0.5) * 0.5;
  const tall = between(rnd, 4.5, 8);
  let d = '';
  for (let i = 0; i < blades; i++) {
    const t = i - (blades - 1) / 2;
    const bx = x + t * between(rnd, 0.9, 1.6);
    const angle = lean + t * between(rnd, 0.22, 0.42);
    const h = tall * between(rnd, 0.6, 1) * (1 - Math.abs(t) * 0.12);
    d += stroke(rnd, bx, y, bx + Math.sin(angle) * h, y - Math.cos(angle) * h, 0.25);
  }
  return d;
}

/** Heath: a low clump of heather, a run of small uneven bumps with a sprig or two rising. */
function heather(x: number, y: number, rnd: Rnd): string {
  const bumps = 2 + Math.floor(rnd() * 3);
  let cx = x - bumps * 1.4;
  let d = `M${n(cx)},${n(y)}`;
  const tops: [number, number][] = [];
  for (let i = 0; i < bumps; i++) {
    const w = between(rnd, 2.2, 3.4);
    const h = between(rnd, 1.6, 3.2);
    d += `Q${n(cx + w / 2 + (rnd() - 0.5))},${n(y - h * 1.7)} ${n(cx + w)},${n(y + (rnd() - 0.5) * 0.6)}`;
    tops.push([cx + w / 2, y - h]);
    cx += w;
  }
  for (const [tx, ty] of tops) {
    if (rnd() < 0.45) d += stroke(rnd, tx, ty, tx + (rnd() - 0.5) * 2.5, ty - between(rnd, 1.8, 3.2), 0.3);
  }
  return d;
}

/** Scrub: one to three small, lumpy bushes with a tick of ground beneath. */
function bushes(x: number, y: number, rnd: Rnd): string {
  const count = 1 + Math.floor(rnd() * 3);
  let d = '';
  let left = x;
  let right = x;
  for (let i = 0; i < count; i++) {
    const r = between(rnd, 2, 3.6);
    const bx = x + (i - (count - 1) / 2) * r * 1.7 + (rnd() - 0.5) * 1.5;
    d += loop(rnd, bx, y - r, r);
    left = Math.min(left, bx - r);
    right = Math.max(right, bx + r);
  }
  return d + stroke(rnd, left - 1, y + 0.6, right + 1, y + 0.6 + (rnd() - 0.5), 0.1);
}

/** Orchard: a small round fruit tree on a short trunk. */
function fruitTree(x: number, y: number, rnd: Rnd): string {
  const r = between(rnd, 2.6, 3.8);
  const trunk = between(rnd, 2, 3.2);
  return loop(rnd, x + (rnd() - 0.5) * 0.6, y - trunk - r, r) + stroke(rnd, x, y - trunk, x + (rnd() - 0.5) * 0.6, y, 0.1);
}

/** Wetland: a dash or two of standing water with a few reeds rising from it. */
function marsh(x: number, y: number, rnd: Rnd): string {
  const w = between(rnd, 7, 11);
  let d = stroke(rnd, x - w / 2, y, x + w / 2, y + (rnd() - 0.5) * 0.6, 0.05);
  if (rnd() < 0.6) {
    const w2 = w * between(rnd, 0.4, 0.7);
    const dx = (rnd() - 0.5) * w * 0.5;
    d += stroke(rnd, x + dx - w2 / 2, y + 2.6, x + dx + w2 / 2, y + 2.6, 0.05);
  }
  const reeds = 2 + Math.floor(rnd() * 3);
  for (let i = 0; i < reeds; i++) {
    const t = i - (reeds - 1) / 2;
    const bx = x + t * 1.6 + (rnd() - 0.5) * 0.6;
    const h = between(rnd, 3.5, 7);
    d += stroke(rnd, bx, y - 0.6, bx + t * between(rnd, 0.4, 1.1), y - 0.6 - h, 0.2);
  }
  return d;
}

type MarkSpec = {
  /** Mean distance between marks, px. Orchards stand in rows; everything else is scattered. */
  spacing: number;
  rows?: boolean;
  width: number;
  draw: (x: number, y: number, rnd: Rnd) => string;
};

/** Hand-drawn marks for each kind of open land, scattered so no grid shows. Farmland is ploughed instead. */
const MARKS: Record<Exclude<OpenLandKind, 'farmland'>, MarkSpec> = {
  meadow: { spacing: 24, width: 1, draw: grassTuft },
  heath: { spacing: 20, width: 1, draw: heather },
  scrub: { spacing: 24, width: 1, draw: bushes },
  orchard: { spacing: 15, rows: true, width: 1, draw: fruitTree },
  wetland: { spacing: 28, width: 1, draw: marsh },
};

/** Pen pressure varies from mark to mark: each mark is inked at one of these stroke weights. */
const PRESSURE = [0.8, 1, 1.2];

/** Layer 3: open land, marked with faint hand-drawn symbols so terrain and labels dominate. */
export function drawOpenLand(ctx: RenderContext, layer: SVGGElement): void {
  layer.setAttribute('opacity', '0.32');
  fieldCount = 0;
  const { width, height } = ctx.proj;
  const noise: Noise = ctx.random.noise;
  for (const [kind, features] of Object.entries(ctx.osm.openLand) as [OpenLandKind, OsmFeature[]][]) {
    if (!features.length) continue;
    if (kind === 'farmland') {
      drawFields(ctx, layer, features);
      continue;
    }
    const spec = MARKS[kind];
    const { rng } = ctx.random.fork(`open-${kind}`);
    const mask = new Mask(width, height);
    mask.paint([{ d: ctx.proj.path(collection(features)) ?? '', fill: true }]);
    // Marks gather in loose clumps with thinner ground between, as an engraver would set them,
    // rather than an even texture. Each kind clumps on its own stretch of the noise field.
    const shift = kind.length * 97;
    const clumped = (x: number, y: number) =>
      spec.rows || rng() < 0.6 + 0.5 * noise(x * 0.012 + shift, y * 0.012 - shift);
    const accept = (x: number, y: number) => mask.at(x, y) && !ctx.water.at(x, y) && clumped(x, y);

    let points: [number, number][];
    if (spec.rows) {
      // Planted in rows, but each tree a little off its line, and the odd one missing.
      points = [];
      for (let y = spec.spacing / 2; y < height; y += spec.spacing) {
        for (let x = spec.spacing / 2; x < width; x += spec.spacing) {
          const px = x + (rng() - 0.5) * 2.4;
          const py = y + (rng() - 0.5) * 2.4;
          if (rng() > 0.1 && accept(px, py)) points.push([px, py]);
        }
      }
    } else {
      points = poissonDisc(width, height, spec.spacing, rng, accept);
    }

    const paths = PRESSURE.map(() => '');
    for (const [x, y] of points) {
      const rnd = mulberry32(((x * 73856093) ^ (y * 19349663) ^ kind.length) >>> 0);
      const draw = kind === 'orchard' && ctx.winter ? bareFruitTree : spec.draw;
      paths[Math.floor(rnd() * PRESSURE.length)] += draw(x, y, rnd);
    }
    paths.forEach((d, i) => {
      if (!d) return;
      el('path', {
        d,
        fill: 'none',
        stroke: PALETTE.ink,
        'stroke-width': n(spec.width * PRESSURE[i]),
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      }, layer);
    });
  }
}

/**
 * Group farmland pieces into whole fields. Vector tiles cut a field at every tile edge, so pieces
 * that meet along a cut (and the parts of one multipolygon) are rejoined, and each field is ploughed
 * in one direction.
 */
function fieldGroups(ctx: RenderContext, features: OsmFeature[]): PolygonRings[][] {
  const pieces: PolygonRings[] = [];
  const featureOf: number[] = [];
  features.forEach((f, fi) => {
    for (const rings of projectPolygons(ctx, f.geometry)) {
      pieces.push(rings);
      featureOf.push(fi);
    }
  });
  const parent = pieces.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const union = (a: number, b: number) => {
    parent[find(a)] = find(b);
  };
  const firstOfFeature = new Map<number, number>();
  featureOf.forEach((fi, i) => {
    const first = firstOfFeature.get(fi);
    if (first === undefined) firstOfFeature.set(fi, i);
    else union(first, i);
  });

  // Sample every tile-cut segment; pieces on either side of a cut share the same samples.
  const owner = new Map<string, number>();
  const { onTileEdge } = ctx.proj;
  pieces.forEach((rings, i) => {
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
  });

  const groups = new Map<number, PolygonRings[]>();
  pieces.forEach((rings, i) => {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), rings]);
  });
  return [...groups.values()];
}

/**
 * Farmland: every field filled edge to edge with hand-drawn furrows, each field ploughed in its own
 * direction. A narrow unploughed margin along each field's real edges keeps neighbouring fields
 * apart even when their furrows happen to run the same way.
 */
function drawFields(ctx: RenderContext, layer: SVGGElement, features: OsmFeature[]): void {
  const { width, height } = ctx.proj;
  const group = el('g', {}, layer);
  let outlines = '';

  for (const field of fieldGroups(ctx, features)) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let d = '';
    for (const rings of field) {
      for (const ring of rings) {
        d += polyline(ring, true);
        for (const run of outlineRuns(ctx, ring)) outlines += polyline(run);
        for (const [x, y] of ring) {
          x0 = Math.min(x0, x);
          y0 = Math.min(y0, y);
          x1 = Math.max(x1, x);
          y1 = Math.max(y1, y);
        }
      }
    }
    x0 = Math.max(x0, 0);
    y0 = Math.max(y0, 0);
    x1 = Math.min(x1, width);
    y1 = Math.min(y1, height);
    if (x1 - x0 < 2 || y1 - y0 < 2) continue;

    // Each field gets its own direction, furrow spacing and pen weight, seeded by where it lies.
    const rnd = mulberry32(((Math.round(x0) * 73856093) ^ (Math.round(y0) * 19349663) ^ 0x51ed) >>> 0);
    const angle = rnd() * Math.PI;
    const gap = between(rnd, 4.2, 5.8);
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const reach = Math.hypot(x1 - x0, y1 - y0) / 2 + 4;

    let furrows = '';
    for (let off = -reach; off <= reach; off += gap) {
      const o = off + (rnd() - 0.5) * gap * 0.25;
      const px = cx - uy * o;
      const py = cy + ux * o;
      // Furrows only inside the field's box; the clip trims them to its outline.
      const line: [number, number][] = [];
      const step = 16;
      for (let t = -reach; t <= reach + step / 2; t += step) {
        const x = px + ux * t;
        const y = py + uy * t;
        if (x < x0 - step || x > x1 + step || y < y0 - step || y > y1 + step) {
          if (line.length > 1) break;
          line.length = 0;
          continue;
        }
        const wobble = (rnd() - 0.5) * 0.9;
        line.push([x - uy * wobble, y + ux * wobble]);
      }
      if (line.length > 1) furrows += smoothPath(line);
    }
    if (!furrows) continue;

    const clipId = ctx.id(`field-${fieldCount++}`);
    el('path', { d, 'clip-rule': 'evenodd' }, el('clipPath', { id: clipId }, ctx.defs));
    el('path', {
      d: furrows,
      fill: 'none',
      stroke: PALETTE.ink,
      'stroke-width': n(between(rnd, 0.65, 0.95)),
      'stroke-linecap': 'round',
      'clip-path': `url(#${clipId})`,
    }, group);
  }

  if (!outlines) return;
  // The margin: a mask that hides furrows along every real field edge (tile cuts excluded).
  const maskId = ctx.id('field-margins');
  const mask = el('mask', { id: maskId, maskUnits: 'userSpaceOnUse', x: 0, y: 0, width, height }, ctx.defs);
  el('rect', { x: 0, y: 0, width, height, fill: '#fff' }, mask);
  el('path', { d: outlines, fill: 'none', stroke: '#000', 'stroke-width': 3.2, 'stroke-linejoin': 'round' }, mask);
  group.setAttribute('mask', `url(#${maskId})`);
}

let fieldCount = 0;

/** Layer 4: the muted green wash beneath forest symbols. */
export function drawForestWash(ctx: RenderContext, layer: SVGGElement): string {
  if (!ctx.osm.forests.length) return '';
  const d = ctx.proj.path(collection(ctx.osm.forests)) ?? '';
  // Tolkien's forests are made of the trees themselves; the wash only hints at the extent.
  el('path', { d, fill: PALETTE.forest, 'fill-opacity': 0.12, 'fill-rule': 'nonzero' }, layer);
  return d;
}

/** Bridson Poisson-disc sampling over the canvas. */
function poissonDisc(
  width: number,
  height: number,
  radius: number,
  rng: () => number,
  accept: (x: number, y: number) => boolean,
): [number, number][] {
  const cell = radius / Math.SQRT2;
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const grid = new Int32Array(cols * rows).fill(-1);
  const points: [number, number][] = [];
  const active: number[] = [];
  const out: [number, number][] = [];

  const insert = (x: number, y: number) => {
    points.push([x, y]);
    grid[Math.floor(y / cell) * cols + Math.floor(x / cell)] = points.length - 1;
    active.push(points.length - 1);
    if (accept(x, y)) out.push([x, y]);
  };
  const far = (x: number, y: number) => {
    const gx = Math.floor(x / cell);
    const gy = Math.floor(y / cell);
    for (let j = Math.max(0, gy - 2); j <= Math.min(rows - 1, gy + 2); j++) {
      for (let i = Math.max(0, gx - 2); i <= Math.min(cols - 1, gx + 2); i++) {
        const k = grid[j * cols + i];
        if (k >= 0 && Math.hypot(points[k][0] - x, points[k][1] - y) < radius) return false;
      }
    }
    return true;
  };

  insert(width / 2, height / 2);
  while (active.length) {
    const ai = Math.floor(rng() * active.length);
    const [px, py] = points[active[ai]];
    let found = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      const angle = rng() * Math.PI * 2;
      const dist = radius * (1 + rng());
      const x = px + Math.cos(angle) * dist;
      const y = py + Math.sin(angle) * dist;
      if (x < 0 || y < 0 || x >= width || y >= height || !far(x, y)) continue;
      insert(x, y);
      found = true;
      break;
    }
    if (!found) active.splice(ai, 1);
  }
  return out;
}

type Noise = (x: number, y: number) => number;

/**
 * A tree symbol in two parts, as an engraver draws it: `outline` is the foliage, filled with
 * parchment so it hides what stands behind and inked round its edge; `ink` is the trunk and
 * branches, filled solid with ink and drawn over the foliage.
 */
type Glyph = { outline: string; ink: string };

/** A tapering limb from a to b, `wa` wide at a and `wb` at b, bowed sideways by `bend` px. */
function limb(ax: number, ay: number, bx: number, by: number, wa: number, wb: number, bend = 0): string {
  const len = Math.hypot(bx - ax, by - ay) || 1;
  const nx = -(by - ay) / len;
  const ny = (bx - ax) / len;
  const mx = (ax + bx) / 2 + nx * bend;
  const my = (ay + by) / 2 + ny * bend;
  const wm = (wa + wb) / 4;
  return `M${n(ax + (nx * wa) / 2)},${n(ay + (ny * wa) / 2)}` +
    `Q${n(mx + nx * wm)},${n(my + ny * wm)} ${n(bx + (nx * wb) / 2)},${n(by + (ny * wb) / 2)}` +
    `L${n(bx - (nx * wb) / 2)},${n(by - (ny * wb) / 2)}` +
    `Q${n(mx - nx * wm)},${n(my - ny * wm)} ${n(ax - (nx * wa) / 2)},${n(ay - (ny * wa) / 2)}Z`;
}

/**
 * A trunk rising from the ground at (x, y), flaring a little at the root, to a fork at `forkY`,
 * where it splits into branches reaching up to each of `tops`.
 */
function trunk(x: number, y: number, forkY: number, w: number, tops: Point[], rnd: Rnd): string {
  const fx = x + (rnd() - 0.5) * w * 0.6;
  let d = limb(x, y, fx, forkY, w, w * 0.75, (rnd() - 0.5) * w * 0.4);
  // Root flare, wound the same way as every limb so overlapping shapes never cancel out.
  d += `M${n(x + w * 1.1)},${n(y)}Q${n(x + w * 0.45)},${n(y - w * 0.15)} ${n(x + w * 0.4)},${n(y - w * 1.6)}` +
    `L${n(x - w * 0.4)},${n(y - w * 1.6)}Q${n(x - w * 0.45)},${n(y - w * 0.15)} ${n(x - w * 1.1)},${n(y)}Z`;
  for (const [tx, ty] of tops) d += limb(fx, forkY + w * 0.4, tx, ty, w * 0.6, w * 0.18, (rnd() - 0.5) * w * 0.8);
  return d;
}

/**
 * A closed, scalloped crown round (cx, cy): `lobes` bumps of uneven size, bigger over the top
 * than underneath, where `flat` squashes the outline (0 keeps it round, 1 flattens it entirely).
 */
function scallops(cx: number, cy: number, rx: number, ry: number, lobes: number, flat: number, rnd: Rnd): string {
  const start = rnd() * Math.PI * 2;
  const weights = Array.from({ length: lobes }, () => between(rnd, 0.7, 1.3));
  const sum = weights.reduce((a, b) => a + b, 0);
  const at = (a: number, k: number): Point => {
    const s = Math.sin(a);
    return [cx + Math.cos(a) * rx * k, cy + s * ry * k * (s > 0 ? 1 - flat : 1)];
  };
  let a = start;
  let [px, py] = at(a, between(rnd, 0.95, 1.02));
  const [sx, sy] = [px, py];
  let d = `M${n(px)},${n(py)}`;
  weights.forEach((wt, i) => {
    a += (Math.PI * 2 * wt) / sum;
    const [qx, qy] = i === lobes - 1 ? [sx, sy] : at(a, between(rnd, 0.93, 1.03));
    const len = Math.hypot(qx - px, qy - py) || 1;
    // Lobes over the top bulge more than those underneath.
    const under = Math.sin(a - (Math.PI * wt) / sum) > 0.3;
    const bulge = len * (under ? between(rnd, 0.25, 0.4) : between(rnd, 0.45, 0.7));
    const tx = (qx - px) / len;
    const ty = (qy - py) / len;
    d += `Q${n((px + qx) / 2 + ty * bulge)},${n((py + qy) / 2 - tx * bulge)} ${n(qx)},${n(qy)}`;
    [px, py] = [qx, qy];
  });
  return `${d}Z`;
}

/**
 * An oak: a broad, spreading cloud of a crown with many small scallops, flatter underneath, on a
 * stout trunk that forks into branches reaching up into the foliage.
 */
function oak(x: number, y: number, r: number, rnd: Rnd): Glyph {
  const rx = r * between(rnd, 1, 1.15);
  const ry = r * between(rnd, 0.62, 0.75);
  const cx = x + (rnd() - 0.5) * r * 0.2;
  const under = y - r * between(rnd, 0.62, 0.78);
  const cy = under - ry * 0.55;
  const outline = scallops(cx, cy, rx, ry, 9 + Math.floor(rnd() * 4), 0.4, rnd);
  const w = r * 0.24;
  const tops: Point[] = [[cx - rx * between(rnd, 0.3, 0.45), cy + ry * 0.05], [cx + rx * between(rnd, 0.3, 0.45), cy]];
  if (rnd() < 0.6) tops.push([cx + (rnd() - 0.5) * rx * 0.2, cy - ry * 0.2]);
  return { outline, ink: trunk(x, y, under + r * 0.05, w, tops, rnd) };
}

/**
 * A maple: a rounded crown whose lobes each end in a pointed tip between two smaller teeth, so
 * the outline is jagged like the leaf itself, on a trunk forking into the crown.
 */
function maple(x: number, y: number, r: number, rnd: Rnd): Glyph {
  const rx = r * between(rnd, 0.85, 1);
  const ry = r * between(rnd, 0.8, 0.95);
  const cx = x + (rnd() - 0.5) * r * 0.2;
  const under = y - r * between(rnd, 0.5, 0.65);
  const cy = under - ry * 0.75;
  const pt = (a: number, k: number): Point => [cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k];
  const lobes = 5 + Math.floor(rnd() * 2);
  const start = rnd() * Math.PI * 2;
  const span = (Math.PI * 2) / lobes;
  const pts: Point[] = [];
  for (let i = 0; i < lobes; i++) {
    const a = start + i * span;
    pts.push(
      pt(a, between(rnd, 0.7, 0.78)),
      pt(a + span * 0.22, between(rnd, 0.92, 1)),
      pt(a + span * 0.35, 0.85),
      pt(a + span * 0.5, between(rnd, 1.06, 1.16)),
      pt(a + span * 0.65, 0.85),
      pt(a + span * 0.78, between(rnd, 0.92, 1)),
    );
  }
  const outline = `${pts.map(([px, py], i) => `${i ? 'L' : 'M'}${n(px)},${n(py)}`).join('')}Z`;
  const tops: Point[] = [[cx - rx * 0.35, cy], [cx + rx * 0.35, cy - ry * 0.05]];
  return { outline, ink: trunk(x, y, under + r * 0.05, r * 0.2, tops, rnd) };
}

/**
 * A pine: tiers of drooping branches, each swooping out and down to a point, widening towards the
 * ground, on a short trunk.
 */
function pine(x: number, y: number, r: number, rnd: Rnd): Glyph {
  const h = r * between(rnd, 2.3, 2.8);
  const base = y - r * between(rnd, 0.3, 0.42);
  const top = y - h;
  const w = r * between(rnd, 0.72, 0.88);
  const tiers = 4 + Math.floor(rnd() * 2);
  const tierH = (base - top) / tiers;
  const apex: Point = [x + (rnd() - 0.5) * r * 0.2, top];
  // One side from the apex down: for each tier, a swoop out and down to its tip, then a short
  // step back in and up to where the next tier springs from.
  type Seg = { c?: Point; p: Point };
  const side = (dir: number): Seg[] => {
    const segs: Seg[] = [];
    let [px, py] = apex;
    for (let i = 1; i <= tiers; i++) {
      const t = i / tiers;
      const tip: Point = [x + dir * w * t ** 0.85 * between(rnd, 0.9, 1.08), top + tierH * i + (rnd() - 0.5) * tierH * 0.15];
      // The swoop bows upwards: out first, then down to the tip.
      const c: Point = [px + (tip[0] - px) * 0.55, py + (tip[1] - py) * 0.25 - tierH * 0.15];
      segs.push({ c, p: tip });
      if (i < tiers) {
        const notch: Point = [x + dir * w * t * between(rnd, 0.35, 0.5), tip[1] - tierH * between(rnd, 0.2, 0.35)];
        segs.push({ p: notch });
        [px, py] = notch;
      }
    }
    return segs;
  };
  const right = side(1);
  const left = side(-1);
  const pts = (s: Seg) => (s.c ? `Q${n(s.c[0])},${n(s.c[1])} ${n(s.p[0])},${n(s.p[1])}` : `L${n(s.p[0])},${n(s.p[1])}`);
  let d = `M${n(apex[0])},${n(apex[1])}${right.map(pts).join('')}`;
  // Across the underside, then back up the left side (each segment reversed).
  const leftTip = left[left.length - 1].p;
  d += `Q${n(x)},${n(base - tierH * 0.2)} ${n(leftTip[0])},${n(leftTip[1])}`;
  for (let i = left.length - 1; i >= 0; i--) {
    const to = i === 0 ? apex : left[i - 1].p;
    const c = left[i].c;
    d += c ? `Q${n(c[0])},${n(c[1])} ${n(to[0])},${n(to[1])}` : `L${n(to[0])},${n(to[1])}`;
  }
  return { outline: `${d}Z`, ink: limb(x, y, x + (rnd() - 0.5) * 0.6, base - tierH * 0.3, r * 0.2, r * 0.13) };
}

/**
 * A weeping willow for riverbanks: a dome of foliage with strands arching out from the crown and
 * falling to an open hem of rounded strand-ends, the trunk showing up through them.
 */
function willow(x: number, y: number, r: number, rnd: Rnd): Glyph {
  const w = r * between(rnd, 1, 1.15);
  const cx = x + (rnd() - 0.5) * r * 0.2;
  const hem = y - r * between(rnd, 0.35, 0.5);
  const top = hem - r * between(rnd, 1.35, 1.6);
  const shoulder = hem - r * 0.2;
  const tall = hem - top;
  let d = `M${n(cx - w)},${n(shoulder)}` +
    `C${n(cx - w * 1.05)},${n(top + tall * 0.25)} ${n(cx - w * 0.6)},${n(top)} ${n(cx + (rnd() - 0.5) * w * 0.15)},${n(top)}` +
    `C${n(cx + w * 0.6)},${n(top)} ${n(cx + w * 1.05)},${n(top + tall * 0.25)} ${n(cx + w)},${n(shoulder)}`;
  // The hem, right to left: strand bundles with rounded ends, the gaps between them reaching up.
  const strands = 6 + Math.floor(rnd() * 3);
  const step = (2 * w) / strands;
  for (let i = 0; i < strands; i++) {
    const sx = cx + w - step * (i + 0.5);
    const tip = hem + r * between(rnd, -0.05, 0.25);
    const gapX = cx + w - step * (i + 1);
    const gapY = i === strands - 1 ? shoulder : hem - r * between(rnd, 0.2, 0.45);
    d += `Q${n(sx + step * 0.5)},${n(tip)} ${n(sx)},${n(tip)}Q${n(sx - step * 0.5)},${n(tip)} ${n(gapX)},${n(gapY)}`;
  }
  d += 'Z';
  // Strands arching out of the crown's top like a fountain and falling to the hem.
  const arcs = 4 + Math.floor(rnd() * 3);
  for (let i = 0; i < arcs; i++) {
    const u = (i + 0.5) / arcs - 0.5;
    const sx = cx + u * w * 0.5;
    const sy = top + tall * between(rnd, 0.08, 0.18);
    const ex = cx + u * w * 1.75;
    const ey = hem - r * between(rnd, 0.05, 0.3);
    d += `M${n(sx)},${n(sy)}Q${n(cx + u * w * 1.6)},${n(top - tall * 0.02)} ${n(ex)},${n(ey)}`;
  }
  const tops: Point[] = [[cx - w * 0.25, hem - tall * 0.45], [cx + w * 0.2, hem - tall * 0.5]];
  return { outline: d, ink: trunk(x, y, hem - r * 0.1, r * 0.22, tops, rnd) };
}

/** A birch on open ground: a small round, scalloped crown high on a long, slender trunk. */
function birch(x: number, y: number, r: number, rnd: Rnd): Glyph {
  const cr = r * between(rnd, 0.6, 0.72);
  const stem = r * between(rnd, 0.85, 1.05);
  const cx = x + (rnd() - 0.5) * r * 0.15;
  const cy = y - stem - cr * 0.8;
  const outline = scallops(cx, cy, cr * 0.92, cr, 6 + Math.floor(rnd() * 3), 0.1, rnd);
  const tops: Point[] = [[cx - cr * 0.35, cy - cr * 0.1], [cx + cr * 0.3, cy - cr * 0.2]];
  return { outline, ink: trunk(x, y, cy + cr * 0.5, r * 0.15, tops, rnd) };
}

/** A Lombardy poplar by a road: a tall, narrow flame of a crown with wavy sides, on a short trunk. */
function poplar(x: number, y: number, r: number, rnd: Rnd): Glyph {
  const h = r * between(rnd, 2.6, 3.1);
  const w = r * between(rnd, 0.36, 0.44);
  const base = y - r * 0.4;
  const tip = x + (rnd() - 0.5) * r * 0.2;
  // Half-widths up the crown, widest a third of the way up; bumps between them make the waves.
  const steps = 6;
  const sidePts = (dir: number): Point[] => Array.from({ length: steps - 1 }, (_, i) => {
    const t = (i + 1) / steps;
    const k = Math.sin(Math.PI * Math.min(1, t ** 0.75 + 0.12)) * between(rnd, 0.9, 1.1);
    return [x + (tip - x) * t + dir * w * k, base - h * t];
  });
  const right = sidePts(1);
  const left = sidePts(-1).reverse();
  const chain = [[x + w * 0.45, base] as Point, ...right, [tip, base - h] as Point, ...left, [x - w * 0.45, base] as Point];
  let d = `M${n(chain[0][0])},${n(chain[0][1])}`;
  for (let i = 1; i < chain.length; i++) {
    const [px, py] = chain[i - 1];
    const [qx, qy] = chain[i];
    const len = Math.hypot(qx - px, qy - py) || 1;
    // Travelling anticlockwise (up the right, down the left), outward is to the right of travel.
    const bulge = len * between(rnd, 0.15, 0.3);
    d += `Q${n((px + qx) / 2 - ((qy - py) / len) * bulge)},${n((py + qy) / 2 + ((qx - px) / len) * bulge)} ${n(qx)},${n(qy)}`;
  }
  d += `Q${n(x)},${n(base + w * 0.35)} ${n(chain[0][0])},${n(chain[0][1])}Z`;
  return { outline: d, ink: limb(x, y, x, base - w * 0.4, r * 0.16, r * 0.1) };
}

/** How a leafless tree branches: wide and spreading, upright, a tight column, or weeping. */
type Habit = 'spread' | 'upright' | 'column' | 'weeping';

const HABITS: Record<Habit, { height: number; fork: number; limbs: [number, number]; spread: number; depth: number; width: number }> = {
  spread: { height: 2.1, fork: 0.32, limbs: [3, 3], spread: 0.55, depth: 2, width: 0.26 },
  upright: { height: 2.4, fork: 0.4, limbs: [3, 3], spread: 0.5, depth: 2, width: 0.16 },
  column: { height: 2.9, fork: 0.3, limbs: [3, 3], spread: 0.22, depth: 1, width: 0.18 },
  weeping: { height: 1.9, fork: 0.42, limbs: [2, 2], spread: 1, depth: 1, width: 0.24 },
};

/**
 * A tree in winter: a tapering trunk forking into tapering limbs and twigs, solid ink like the
 * trunks of trees in leaf. Willows also trail long, fine strands down from their twigs.
 */
function bareTree(x: number, y: number, r: number, rnd: Rnd, habit: Habit): string {
  const spec = HABITS[habit];
  const h = r * spec.height * between(rnd, 0.92, 1.08);
  const w = r * spec.width;
  const forkY = y - h * spec.fork;
  const levels = spec.depth + 1;
  // Each level of branching is about 0.68 as long as the one below it.
  const first = (forkY - (y - h)) / ((1 - 0.68 ** levels) / (1 - 0.68));
  let d = '';
  const grow = (px: number, py: number, angle: number, len: number, width: number, depth: number) => {
    const ex = px + Math.sin(angle) * len;
    const ey = py - Math.cos(angle) * len;
    const end = Math.max(0.3, width * 0.6);
    d += limb(px, py, ex, ey, width, end, (rnd() - 0.5) * len * 0.15);
    if (depth === 0) {
      if (habit === 'weeping') {
        // Fine strands arc over from the twig's end and hang down, short of the ground.
        const dir = Math.sign(Math.sin(angle)) || 1;
        for (const out of [0.25, 0.6, 1]) {
          const fall = ey + (y - ey) * between(rnd, 0.5, 0.7);
          d += limb(ex, ey, ex + dir * r * 0.45 * out, fall, 0.45, 0.2, -dir * r * 0.25 * out);
        }
      }
      return;
    }
    const kids = 2 + (rnd() < 0.35 ? 1 : 0);
    for (let k = 0; k < kids; k++) {
      const a = angle + (k - (kids - 1) / 2) * spec.spread * between(rnd, 0.7, 1.2);
      grow(ex, ey, a, len * between(rnd, 0.6, 0.76), end, depth - 1);
    }
  };
  const fx = x + (rnd() - 0.5) * w * 0.6;
  d += trunk(x, y, forkY, w, [], rnd);
  const [lo, hi] = spec.limbs;
  const limbs = lo + Math.floor(rnd() * (hi - lo + 1));
  for (let i = 0; i < limbs; i++) {
    const angle = (i - (limbs - 1) / 2) * spec.spread * 0.9 + (rnd() - 0.5) * 0.2;
    grow(fx, forkY + w * 0.3, angle, first * between(rnd, 0.85, 1.1), w * 0.7, spec.depth);
  }
  return d;
}

/** Orchard in winter: a small fruit tree with a few bare, forking branches, in pen strokes. */
function bareFruitTree(x: number, y: number, rnd: Rnd): string {
  const trunkTop = y - between(rnd, 2.2, 3.2);
  let d = stroke(rnd, x, y, x + (rnd() - 0.5) * 0.5, trunkTop, 0.1);
  for (const a of [-0.7, 0, 0.7]) {
    const angle = a + (rnd() - 0.5) * 0.3;
    const len = between(rnd, 2.6, 3.8);
    const ex = x + Math.sin(angle) * len;
    const ey = trunkTop - Math.cos(angle) * len;
    d += stroke(rnd, x, trunkTop, ex, ey, 0.15);
    if (rnd() < 0.6) d += stroke(rnd, (x + ex) / 2, (trunkTop + ey) / 2, ex + Math.sin(angle + 0.6) * 1.5, ey - 1.2, 0.1);
  }
  return d;
}

/** Crown radius for a given tree spacing: wide enough that neighbours overlap, as in Mirkwood. */
const crownRadius = (spacing: number) => Math.max(6, Math.min(11, spacing * 0.8));

/**
 * How mountainous the ground at (x, y) is, from 0 (far from any relief) to 1 (at a summit).
 * Each mountain's influence fades smoothly over about three times its size, and hills count half.
 */
function upland(relief: ReliefGlyph[], x: number, y: number): number {
  let best = 0;
  for (const g of relief) {
    const reach = g.size * (g.kind === 'mountain' ? 3 : 2);
    const d2 = (x - g.x) ** 2 + (y - g.y) ** 2;
    if (d2 >= reach * reach) continue;
    const t = 1 - Math.sqrt(d2) / reach;
    const v = t * t * (3 - 2 * t) * (g.kind === 'mountain' ? 1 : 0.5);
    if (v > best) best = v;
  }
  return best;
}

type TreeKind = 'oak' | 'maple' | 'pine' | 'willow' | 'birch' | 'poplar';

const LEAFY: Record<TreeKind, (x: number, y: number, r: number, rnd: Rnd) => Glyph> = { oak, maple, pine, willow, birch, poplar };

/** Every tree but the pine loses its leaves in winter. */
const BARE: Record<Exclude<TreeKind, 'pine'>, Habit> = {
  oak: 'spread',
  maple: 'spread',
  willow: 'weeping',
  birch: 'upright',
  poplar: 'column',
};

/** How tall each kind stands, in crown radii: the box kept clear of names and symbols. */
const TALL: Record<TreeKind, number> = { oak: 1.6, maple: 1.6, pine: 2.5, willow: 1.9, birch: 2.1, poplar: 3 };

type Tree = { x: number; y: number; kind: TreeKind; size: number; rnd: Rnd };

/** A mask of the given features' areas, or null when there are none. */
function areaMask(ctx: RenderContext, features: OsmFeature[]): Mask | null {
  if (!features.length) return null;
  const mask = new Mask(ctx.proj.width, ctx.proj.height);
  mask.paint([{ d: ctx.proj.path(collection(features)) ?? '', fill: true }]);
  return mask;
}

/** Projected road centrelines. */
function roadLines(ctx: RenderContext): Point[][] {
  const lines: Point[][] = [];
  const { major, minor, track } = ctx.osm.roads;
  for (const f of [...major, ...minor, ...track]) {
    const g = f.geometry;
    const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const part of parts) lines.push(part.map(([lon, lat]) => ctx.proj.project(lon, lat)));
  }
  return lines;
}

/**
 * Layer 9: trees. Every tree stands on land the map data marks for it:
 * - forests, packed with pines towards the mountains and in patches, willows by lowland water,
 *   and oaks with patches of maple elsewhere;
 * - meadow and heath, with a scattering of lone birches and oaks (sometimes willows by water, pines on
 *   the slopes);
 * - roadsides, where a road runs beside meadow, heath, scrub or orchard: stretches of poplars.
 * In winter all but the pines are bare.
 */
export function drawTrees(
  ctx: RenderContext,
  layer: SVGGElement,
  forestPath: string,
  relief: ReliefGlyph[] = [],
): void {
  const spacing = TREE_SPACING[ctx.detail.vegetation];
  if (spacing === null) return;
  const { width, height } = ctx.proj;
  const noise: Noise = ctx.random.noise;
  const r = crownRadius(spacing);
  const forest = new Mask(width, height);
  if (forestPath) forest.paint([{ d: forestPath, fill: true }]);
  // Trees stand where their base falls on their land; whole trees overhang the edge, as in
  // Tolkien's maps, rather than being clipped to it.
  const fits = (x: number, y: number, size: number, kind: TreeKind) => ctx.proj.inside(x, y, size) &&
    !ctx.blocked.hitsBox({ x0: x - size * 0.8, y0: y - size * TALL[kind], x1: x + size * 0.8, y1: y });
  // Trees off the forest keep the roads clear: none stands with its crown across one.
  const offRoad = (x: number, y: number, size: number, kind: TreeKind) =>
    !roads.hitsBox({ x0: x - size * 0.4, y0: y - size * TALL[kind], x1: x + size * 0.4, y1: y });

  // Willows line the water: a band either side of every river, canal, stream, lake and marsh.
  const riverside = new Mask(width, height);
  // About one tree's width either side of the water: only the trees right on the bank.
  const bank = Math.max(14, spacing * 1.2) * 2;
  const { river, canal, stream } = ctx.osm.waterways;
  const wet = [...ctx.osm.waterAreas, ...ctx.osm.openLand.wetland];
  riverside.paint([
    { d: ctx.proj.path(collection([...river, ...canal, ...stream])) ?? '', strokeWidth: bank },
    ...(wet.length ? [{ d: ctx.proj.path(collection(wet)) ?? '', fill: true, strokeWidth: bank }] : []),
  ]);
  const roads = new Mask(width, height);
  const lines = roadLines(ctx);
  roads.paint(lines.map((line) => ({ d: polyline(line), strokeWidth: 8 })));

  const trees: Tree[] = [];
  const seeded = (x: number, y: number, salt = 0) => mulberry32(((x * 73856093) ^ (y * 19349663) ^ salt) >>> 0);

  // Forests.
  if (forestPath) {
    const { rng } = ctx.random.fork('trees');
    const points = poissonDisc(width, height, spacing, rng, (x, y) => forest.at(x, y) && fits(x, y, r, 'oak'));
    for (const [x, y] of points) {
      const rnd = seeded(x, y);
      const size = r * (0.85 + rnd() * 0.3);
      // Conifers come in patches, broadleaves elsewhere, and they take over towards the mountains:
      // nearness to relief tips the noise towards conifers, so slopes are mostly pine but the
      // patches keep their ragged edges, and lowland pine patches remain. By lowland water,
      // about half the trees are willows.
      const high = upland(relief, x, y);
      let kind: TreeKind = noise(x * 0.004, y * 0.004) + 1.3 * high > 0.35 ? 'pine' : 'oak';
      if (high < 0.3 && riverside.at(x, y) && rnd() < 0.55) kind = 'willow';
      else if (kind === 'oak' && noise(x * 0.006 + 311, y * 0.006 - 177) > 0.45) kind = 'maple';
      trees.push({ x, y, kind, size, rnd });
    }
  }

  // Lone trees on meadow and heath, gathered loosely in clumps.
  const spaced = new SpacingIndex(32);
  const plains = areaMask(ctx, [...ctx.osm.openLand.meadow, ...ctx.osm.openLand.heath]);
  if (plains) {
    const { rng } = ctx.random.fork('lone-trees');
    const size = r * 0.8;
    const points = poissonDisc(width, height, spacing * 4, rng, (x, y) =>
      plains.at(x, y) && !forest.at(x, y) && !ctx.water.at(x, y) && offRoad(x, y, size, 'birch') &&
      rng() < 0.45 + 0.4 * noise(x * 0.01 - 91, y * 0.01 + 53) && fits(x, y, size, 'birch'));
    for (const [x, y] of points) {
      const rnd = seeded(x, y, 0x10e);
      const high = upland(relief, x, y);
      const kind: TreeKind = high > 0.4 ? 'pine' : riverside.at(x, y) && rnd() < 0.5 ? 'willow' : rnd() < 0.6 ? 'birch' : 'oak';
      trees.push({ x, y, kind, size: size * between(rnd, 0.85, 1.15), rnd });
      spaced.add(x, y, size * 1.5);
    }
  }

  // Poplars along stretches of road beside open green land, on whichever side is green.
  const { meadow, heath, scrub, orchard } = ctx.osm.openLand;
  const green = ctx.detail.vegetation >= 3 ? areaMask(ctx, [...meadow, ...heath, ...scrub, ...orchard]) : null;
  if (green) {
    const gap = Math.max(8, spacing * 0.7);
    const offset = 6;
    const size = r * 0.75;
    for (const line of lines) {
      let carry = 0;
      for (let i = 1; i < line.length; i++) {
        const [ax, ay] = line[i - 1];
        const [bx, by] = line[i];
        const len = Math.hypot(bx - ax, by - ay);
        if (len === 0) continue;
        const nx = -(by - ay) / len;
        const ny = (bx - ax) / len;
        let t = gap - carry;
        for (; t <= len; t += gap) {
          const px = ax + ((bx - ax) * t) / len;
          const py = ay + ((by - ay) * t) / len;
          // Avenues, not every road: poplars line some stretches and stop.
          if (noise(px * 0.005 + 700, py * 0.005 - 300) < 0.15) continue;
          for (const side of [-1, 1]) {
            const x = px + nx * side * offset;
            const y = py + ny * side * offset;
            if (!green.at(x, y) || forest.at(x, y) || !offRoad(x, y, size, 'poplar') || ctx.water.at(x, y)) continue;
            if (!spaced.free(x, y, gap * 0.85) || !fits(x, y, size, 'poplar')) continue;
            const rnd = seeded(x, y, 0x909);
            trees.push({ x, y, kind: 'poplar', size: size * between(rnd, 0.9, 1.1), rnd });
            spaced.add(x, y, gap * 0.85);
          }
        }
        carry = len - (t - gap);
      }
    }
  }

  // Back to front: each row of trees overlaps the row behind it.
  trees.sort((a, b) => a.y - b.y || a.x - b.x);
  for (const { x, y, kind, size, rnd } of trees) {
    const glyph = ctx.winter && kind !== 'pine'
      ? { outline: '', ink: bareTree(x, y, size, rnd, BARE[kind]) }
      : LEAFY[kind](x, y, size, rnd);
    if (glyph.outline) {
      el('path', {
        d: glyph.outline,
        fill: PALETTE.parchment,
        stroke: PALETTE.ink,
        // Pen pressure varies from tree to tree.
        'stroke-width': n(0.8 + rnd() * 0.35),
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
      }, layer);
    }
    el('path', { d: glyph.ink, fill: PALETTE.ink, stroke: PALETTE.ink, 'stroke-width': 0.3, 'stroke-linejoin': 'round' }, layer);
  }
}
