import type { FeatureCollection } from 'geojson';
import { TREE_SPACING } from '../detail';
import { PALETTE } from '../model';
import type { OpenLandKind, OsmFeature } from '../osm';
import type { RenderContext } from './context';
import { el, n } from './dom';
import { Mask } from './mask';
import { outlinePath } from './water';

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
  el('path', { d, fill: PALETTE.forest, 'fill-opacity': 0.26, 'fill-rule': 'nonzero' }, layer);
  // Dashed edge along real forest boundaries only, not where tiles cut the shape.
  el('path', {
    d: outlinePath(ctx, ctx.osm.forests),
    fill: 'none',
    stroke: PALETTE.forest,
    'stroke-width': 1.2,
    'stroke-opacity': 0.5,
    'stroke-dasharray': '2 3',
  }, layer);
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

/** Tree symbols are drawn at this multiple of their base size. */
const TREE_SCALE = 1.3;

function deciduous(x: number, y: number, s: number, rot: number): string {
  const r = 5.2 * TREE_SCALE * s;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const p = (dx: number, dy: number) => `${n(x + dx * cos - dy * sin)},${n(y + dx * sin + dy * cos)}`;
  // Three-lobed crown and a short trunk.
  return `M${p(-r, 0)}A${n(r * 0.6)},${n(r * 0.6)} 0 0,1 ${p(-r * 0.25, -r * 0.95)}` +
    `A${n(r * 0.62)},${n(r * 0.62)} 0 0,1 ${p(r * 0.7, -r * 0.55)}` +
    `A${n(r * 0.55)},${n(r * 0.55)} 0 0,1 ${p(r, r * 0.35)}` +
    `Q${p(0, r * 0.75)} ${p(-r, 0)}Z` +
    `M${p(0, r * 0.45)}L${p(0, r * 1.25)}`;
}

function conifer(x: number, y: number, s: number, rot: number): string {
  const h = 13 * TREE_SCALE * s;
  const w = 4.6 * TREE_SCALE * s;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const p = (dx: number, dy: number) => `${n(x + dx * cos - dy * sin)},${n(y + dx * sin + dy * cos)}`;
  return `M${p(0, -h * 0.62)}L${p(w * 0.7, -h * 0.1)}L${p(w * 0.35, -h * 0.12)}L${p(w, h * 0.32)}` +
    `L${p(-w, h * 0.32)}L${p(-w * 0.35, -h * 0.12)}L${p(-w * 0.7, -h * 0.1)}Z` +
    `M${p(0, h * 0.32)}L${p(0, h * 0.5)}`;
}

/** Layer 10: compact tree symbols, Poisson-sampled (18 px at full detail) and clipped to their forests. */
export function drawTrees(ctx: RenderContext, layer: SVGGElement, forestPath: string): void {
  const spacing = TREE_SPACING[ctx.detail.vegetation];
  if (!forestPath || spacing === null) return;
  const forestMask = new Mask(ctx.proj.width, ctx.proj.height);
  forestMask.paint([{ d: forestPath, fill: true }]);

  const clipId = ctx.id('forest-clip');
  const clip = el('clipPath', { id: clipId }, ctx.defs);
  el('path', { d: forestPath, 'clip-rule': 'nonzero' }, clip);
  layer.setAttribute('clip-path', `url(#${clipId})`);

  const { rng } = ctx.random.fork('trees');
  const noise = ctx.random.noise;
  const points = poissonDisc(ctx.proj.width, ctx.proj.height, spacing, rng, (x, y) =>
    forestMask.at(x, y) && ctx.proj.inside(x, y, 4) && !ctx.blocked.hitsBox({ x0: x - 6.5, y0: y - 8, x1: x + 6.5, y1: y + 8 }),
  );
  points.sort((a, b) => a[1] - b[1] || a[0] - b[0]);

  for (const [x, y] of points) {
    const v = noise(x * 0.004, y * 0.004);
    const rot = noise(x * 0.07 + 31, y * 0.07) * 0.14;
    const scale = 0.85 + (noise(x * 0.09, y * 0.09 + 17) + 1) * 0.15;
    const d = v > 0.15 ? conifer(x, y, scale, rot) : deciduous(x, y, scale, rot);
    el('path', {
      d,
      fill: '#8f9a73',
      stroke: PALETTE.ink,
      'stroke-width': 0.9,
      'stroke-linejoin': 'round',
    }, layer);
  }
}
