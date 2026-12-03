import type { FeatureCollection } from 'geojson';
import { TREE_SPACING } from '../detail';
import { PALETTE } from '../model';
import type { OpenLandKind, OsmFeature } from '../osm';
import type { RenderContext } from './context';
import { el, n, polyline, smoothPath } from './dom';
import { Mask } from './mask';
import { mulberry32 } from './random';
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
      paths[Math.floor(rnd() * PRESSURE.length)] += spec.draw(x, y, rnd);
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
 * A broadleaf tree as in Tolkien's Mirkwood: a cloud of scalloped lobes over a scooped base, a
 * short trunk and sometimes a tick of ground. Drawn freehand, so no two match: the crown leans and
 * squashes, lobes come in uneven sizes with lopsided bulges, and the pen rarely closes the outline
 * exactly where it began. `r` is the crown radius.
 */
function broadleaf(x: number, y: number, r: number, rnd: () => number): string {
  const lean = (rnd() - 0.5) * r * 0.3;
  const rx = r * (0.78 + rnd() * 0.22);
  const ry = r * (0.95 + rnd() * 0.22);
  const cx = x + lean;
  const cy = y - ry - r * 0.05;
  // Lobe points run from the lower left, over the top, to the lower right, unevenly spaced.
  const start = Math.PI * (0.9 + rnd() * 0.1);
  const end = Math.PI * (2.1 - rnd() * 0.1);
  const lobes = 4 + Math.floor(rnd() * 4);
  const weights = Array.from({ length: lobes }, () => 0.55 + rnd());
  const sum = weights.reduce((a, b) => a + b, 0);
  const pt = (a: number, k: number): [number, number] => [cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k];

  let [px, py] = pt(start, 0.95 + rnd() * 0.1);
  const [sx, sy] = [px, py];
  let d = `M${n(px)},${n(py)}`;
  let a = start;
  for (const w of weights) {
    a += ((end - start) * w) / sum;
    const [qx, qy] = pt(a, 0.88 + rnd() * 0.2);
    const len = Math.hypot(qx - px, qy - py) || 1;
    // Outward bulge, pushed a little forwards or back along the lobe so it is never symmetrical.
    const bulge = len * (0.6 + rnd() * 0.45);
    const slide = len * (rnd() - 0.5) * 0.35;
    const tx = (qx - px) / len;
    const ty = (qy - py) / len;
    const ctlX = (px + qx) / 2 + ty * bulge + tx * slide;
    const ctlY = (py + qy) / 2 - tx * bulge + ty * slide;
    d += `Q${n(ctlX)},${n(ctlY)} ${n(qx)},${n(qy)}`;
    [px, py] = [qx, qy];
  }
  // Scooped underside back towards the start, landing a touch short or past it.
  const miss = (rnd() - 0.5) * r * 0.15;
  const [ux, uy] = [cx + (rnd() - 0.5) * r * 0.3, cy + ry * (0.35 + rnd() * 0.35)];
  d += `Q${n(ux)},${n(uy)} ${n(sx + miss)},${n(sy + miss * 0.5)}`;
  // A stub of trunk, slightly bent, starting from the underside's lowest point; in a packed forest
  // the tree in front hides the rest.
  const trunkTop = (py + sy) / 4 + uy / 2;
  const footX = x + (rnd() - 0.5) * 1.5;
  d += `M${n((px + sx) / 4 + ux / 2)},${n(trunkTop)}Q${n(x + (rnd() - 0.5) * 2)},${n((trunkTop + y) / 2)} ${n(footX)},${n(y)}`;
  if (rnd() < 0.3) d += `M${n(footX - r * (0.2 + rnd() * 0.2))},${n(y + (rnd() - 0.5))}L${n(footX + r * (0.15 + rnd() * 0.2))},${n(y + (rnd() - 0.5))}`;
  return d;
}

/**
 * A spiky conifer: a narrow spire whose sides step outwards in ragged tiers. Each side is drawn on
 * its own, so tiers don't line up across the trunk, and the spire may lean.
 */
function conifer(x: number, y: number, r: number, rnd: () => number): string {
  const h = r * (2.3 + rnd() * 0.6);
  const top = y - h;
  const baseY = top + h * (0.8 + rnd() * 0.08);
  const apex: [number, number] = [x + (rnd() - 0.5) * r * 0.3, top];
  const tiers = 3 + Math.floor(rnd() * 2);
  // One side, top to bottom: each tier juts out, then steps back in under the next.
  const side = (dir: number) => {
    const w = r * (0.62 + rnd() * 0.25);
    const pts: [number, number][] = [];
    for (let i = 1; i <= tiers; i++) {
      const t = Math.min(1, (i + (rnd() - 0.5) * 0.35) / tiers);
      const ty = top + (baseY - top) * t;
      const cx = apex[0] + (x - apex[0]) * t;
      pts.push([cx + dir * w * t * (0.85 + rnd() * 0.3), ty + (rnd() - 0.5) * 1.2]);
      if (i < tiers) pts.push([cx + dir * w * t * (0.4 + rnd() * 0.25), ty - h * (0.01 + rnd() * 0.03)]);
    }
    return pts;
  };
  const right = side(1);
  const left = side(-1).reverse();
  const outline = [apex, ...right, ...left];
  const trunkX = x + (rnd() - 0.5) * 1.2;
  return `${outline.map(([px, py], i) => `${i ? 'L' : 'M'}${n(px)},${n(py)}`).join('')}Z` +
    `M${n(x)},${n(baseY)}L${n(trunkX)},${n(y + (rnd() - 0.5))}`;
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

export function drawTrees(
  ctx: RenderContext,
  layer: SVGGElement,
  forestPath: string,
  relief: ReliefGlyph[] = [],
): void {
  const spacing = TREE_SPACING[ctx.detail.vegetation];
  if (!forestPath || spacing === null) return;
  const forestMask = new Mask(ctx.proj.width, ctx.proj.height);
  forestMask.paint([{ d: forestPath, fill: true }]);

  const { rng } = ctx.random.fork('trees');
  const noise: Noise = ctx.random.noise;
  const r = crownRadius(spacing);
  // Trees stand where their base falls inside a forest; whole trees overhang the edge, as in
  // Tolkien's maps, rather than being clipped to it.
  const points = poissonDisc(ctx.proj.width, ctx.proj.height, spacing, rng, (x, y) =>
    forestMask.at(x, y) && ctx.proj.inside(x, y, r) &&
    !ctx.blocked.hitsBox({ x0: x - r * 0.8, y0: y - r * 1.6, x1: x + r * 0.8, y1: y }),
  );
  // Back to front: each row of trees overlaps the row behind it.
  points.sort((a, b) => a[1] - b[1] || a[0] - b[0]);

  let d = '';
  for (const [x, y] of points) {
    const rnd = mulberry32(((x * 73856093) ^ (y * 19349663)) >>> 0);
    const size = r * (0.85 + rnd() * 0.3);
    // Conifers come in patches, broadleaves elsewhere, and they take over towards the mountains:
    // nearness to relief tips the noise towards conifers, so slopes are mostly pine but the patches
    // keep their ragged edges, and lowland pine patches remain.
    const pine = noise(x * 0.004, y * 0.004) + 1.3 * upland(relief, x, y) > 0.35;
    d = pine ? conifer(x, y, size, rnd) : broadleaf(x, y, size, rnd);
    el('path', {
      d,
      fill: PALETTE.parchment,
      stroke: PALETTE.ink,
      // Pen pressure varies from tree to tree.
      'stroke-width': n(0.8 + rnd() * 0.35),
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    }, layer);
  }
}
