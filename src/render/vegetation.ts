import type { FeatureCollection } from 'geojson';
import { TREE_SPACING } from '../detail';
import { PALETTE } from '../model';
import type { OpenLandKind, OsmFeature } from '../osm';
import type { RenderContext } from './context';
import { el, n } from './dom';
import { Mask } from './mask';
import { mulberry32 } from './random';
import type { ReliefGlyph } from './relief';

const collection = (features: OsmFeature[]): FeatureCollection => ({ type: 'FeatureCollection', features });

type PatternSpec = { size: number; d: string; rotate?: number; width?: number };

/** Sparse, distinct hatch motifs for each kind of open land. */
const PATTERNS: Record<OpenLandKind, PatternSpec> = {
  meadow: { size: 30, d: 'M8,14l-2,-5M10,14l0,-6M12,14l2,-5M23,29l-2,-5M25,29l0,-6M27,29l2,-5', width: 1.1 },
  grass: { size: 24, d: 'M6,10l-1,-4M8,10l1,-4M18,22l-1,-4M20,22l1,-4', width: 1 },
  farmland: { size: 14, d: 'M0,7H14', rotate: 32, width: 1 },
  heath: { size: 16, d: 'M4,4h0.1M12,12h0.1M12,4.5h0.1', width: 2.2 },
  scrub: { size: 22, d: 'M8,8m-2.6,0a2.6,2.6 0 1,0 5.2,0a2.6,2.6 0 1,0 -5.2,0M19,19m-2,0a2,2 0 1,0 4,0a2,2 0 1,0 -4,0', width: 1 },
  orchard: { size: 22, d: 'M11,11m-3.5,0a3.5,3.5 0 1,0 7,0a3.5,3.5 0 1,0 -7,0M11,11h0.1', width: 1.1 },
  wetland: { size: 28, d: 'M3,10h9M16,24h9M6,8l-1,-4M8,8l0,-5M10,8l1,-4M19,22l-1,-4M21,22l0,-5M23,22l1,-4', width: 1 },
};

/** Layer 3: open-land hatch patterns, kept faint so terrain and labels dominate. */
export function drawOpenLand(ctx: RenderContext, layer: SVGGElement): void {
  layer.setAttribute('opacity', '0.22');
  for (const [kind, features] of Object.entries(ctx.osm.openLand) as [OpenLandKind, OsmFeature[]][]) {
    if (!features.length) continue;
    const spec = PATTERNS[kind];
    const id = ctx.id(`hatch-${kind}`);
    const pattern = el('pattern', {
      id,
      width: spec.size,
      height: spec.size,
      patternUnits: 'userSpaceOnUse',
      patternTransform: spec.rotate ? `rotate(${spec.rotate})` : undefined,
    }, ctx.defs);
    el('path', {
      d: spec.d,
      fill: 'none',
      stroke: PALETTE.ink,
      'stroke-width': spec.width ?? 1,
      'stroke-linecap': 'round',
    }, pattern);
    el('path', { d: ctx.proj.path(collection(features)) ?? '', fill: `url(#${id})`, 'fill-rule': 'nonzero' }, layer);
  }
}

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
