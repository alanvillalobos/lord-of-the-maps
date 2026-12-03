import type { FeatureCollection } from 'geojson';
import { TREE_SPACING } from '../detail';
import { PALETTE } from '../model';
import type { OpenLandKind, OsmFeature } from '../osm';
import type { RenderContext } from './context';
import { el, n } from './dom';
import { Mask } from './mask';
import { mulberry32 } from './random';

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
 * A broadleaf tree as in Tolkien's Mirkwood: a cloud of scalloped lobes over a flat-ish base,
 * a short trunk and a tick of ground. `r` is the crown radius.
 */
function broadleaf(x: number, y: number, r: number, rnd: () => number): string {
  const cy = y - r * 1.05;
  const lobes = 4 + Math.floor(rnd() * 3);
  // Lobe points run from the lower left, over the top, to the lower right.
  const start = Math.PI * (0.92 + rnd() * 0.06);
  const end = Math.PI * (2.08 - rnd() * 0.06);
  // Taller than wide, like Mirkwood's crowns.
  const pt = (a: number, k = 1) => [x + Math.cos(a) * r * 0.9 * k, cy + Math.sin(a) * r * 1.05 * k] as const;
  let [px, py] = pt(start);
  let d = `M${n(px)},${n(py)}`;
  for (let i = 1; i <= lobes; i++) {
    const a = start + ((end - start) * i) / lobes;
    const [qx, qy] = pt(a, 0.92 + rnd() * 0.14);
    const bulge = Math.hypot(qx - px, qy - py) * (0.52 + rnd() * 0.12);
    d += `A${n(bulge)},${n(bulge)} 0 0,1 ${n(qx)},${n(qy)}`;
    [px, py] = [qx, qy];
  }
  // Slightly scooped underside back to the start, then trunk and ground.
  const [sx, sy] = pt(start);
  d += `Q${n(x)},${n(cy + r * 0.55)} ${n(sx)},${n(sy)}Z`;
  // A stub of trunk; in a packed forest the tree in front hides the rest.
  const trunkTop = cy + r * 0.7;
  d += `M${n(x)},${n(trunkTop)}L${n(x + (rnd() - 0.5))},${n(y)}`;
  if (rnd() < 0.3) d += `M${n(x - r * 0.3)},${n(y)}L${n(x + r * 0.25)},${n(y)}`;
  return d;
}

/** A spiky conifer: a narrow spire whose sides step outwards in ragged tiers. */
function conifer(x: number, y: number, r: number, rnd: () => number): string {
  const h = r * 2.6;
  const w = r * 0.75;
  const top = y - h;
  const baseY = top + h * 0.85;
  const tiers = 3 + Math.floor(rnd() * 2);
  // Right side, top to bottom: each tier juts out, then steps back in under the next.
  const right: [number, number][] = [];
  for (let i = 1; i <= tiers; i++) {
    const t = i / tiers;
    const ty = top + (baseY - top) * t;
    right.push([x + w * t, ty]);
    if (i < tiers) right.push([x + w * t * 0.55, ty - h * 0.02]);
  }
  const left = right.map(([px, py]) => [2 * x - px, py] as [number, number]).reverse();
  const outline = [[x, top] as [number, number], ...right, ...left];
  return `${outline.map(([px, py], i) => `${i ? 'L' : 'M'}${n(px)},${n(py)}`).join('')}Z` +
    `M${n(x)},${n(baseY)}L${n(x)},${n(y)}`;
}

/** Crown radius for a given tree spacing: wide enough that neighbours overlap, as in Mirkwood. */
const crownRadius = (spacing: number) => Math.max(7, Math.min(14, spacing * 0.8));

export function drawTrees(ctx: RenderContext, layer: SVGGElement, forestPath: string): void {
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
    // Conifers come in patches, broadleaves elsewhere.
    d = noise(x * 0.004, y * 0.004) > 0.35 ? conifer(x, y, size, rnd) : broadleaf(x, y, size, rnd);
    el('path', {
      d,
      fill: PALETTE.parchment,
      stroke: PALETTE.ink,
      'stroke-width': 0.95,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    }, layer);
  }
}
