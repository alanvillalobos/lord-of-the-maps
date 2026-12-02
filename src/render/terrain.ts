import { contours } from 'd3-contour';
import type { MultiPolygon, Point as GeoPoint } from 'geojson';
import { RELIEF_PARAMS } from '../detail';
import { GRID_SIZE, PALETTE } from '../model';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, el, n, polyline, simplify } from './dom';
import type { PolygonRings } from './water';
import { ringsToPath } from './water';

const N = GRID_SIZE;
const BAND_PERCENTILES = [35, 55, 70, 82, 92];
/** Below this land relief (p92 − p35, metres) the area is treated as flat: no bands or hills. */
const MIN_RELIEF_BANDS = 12;
/** Below this relief there are no mountain glyphs, however the percentiles fall. */
const MIN_RELIEF_MOUNTAINS = 40;

export type TerrainAnalysis = {
  smooth: Float32Array;
  land: Uint8Array;
  slope: Float32Array;
  prominence: Float32Array;
  /** Percentile of land elevation. */
  pct(p: number): number;
  relief: number;
  sea: PolygonRings[];
};

function blur(values: Float32Array, passes: number): Float32Array {
  let src = values;
  for (let pass = 0; pass < passes; pass++) {
    const dst = new Float32Array(src.length);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        let sum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= N) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= N) continue;
            sum += src[yy * N + xx];
            count++;
          }
        }
        dst[y * N + x] = sum / count;
      }
    }
    src = dst;
  }
  return src;
}

function percentileFn(sorted: Float32Array | number[]): (p: number) => number {
  return (p) => {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
    return sorted[idx];
  };
}

function gridPolygonsToSvg(ctx: RenderContext, geometry: MultiPolygon): PolygonRings[] {
  return geometry.coordinates.map((poly) =>
    poly.map((ring) => ring.map(([gx, gy]) => ctx.proj.gridToSvg(gx, gy))),
  );
}

export function analyseTerrain(ctx: RenderContext): TerrainAnalysis {
  const smooth = blur(ctx.data.terrain.elevations, 2);
  const land = new Uint8Array(N * N).fill(1);
  let sea: PolygonRings[] = [];

  if (ctx.osm.hasCoastline) {
    // Terrarium carries bathymetry, so sea is below zero. Only trusted when OSM reports a coastline,
    // which keeps inland depressions (polders, rift valleys) from flooding.
    const depth = Array.from(smooth, (v) => -v);
    const [seaContour] = contours().size([N, N]).thresholds([0.5])(depth);
    sea = gridPolygonsToSvg(ctx, seaContour);
    for (let i = 0; i < smooth.length; i++) if (smooth[i] < -0.5) land[i] = 0;
  }

  const landValues: number[] = [];
  for (let i = 0; i < smooth.length; i++) if (land[i]) landValues.push(smooth[i]);
  landValues.sort((a, b) => a - b);
  const pct = percentileFn(landValues);

  const slope = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const at = (xx: number, yy: number) => smooth[Math.min(N - 1, Math.max(0, yy)) * N + Math.min(N - 1, Math.max(0, xx))];
      const dx = (at(x + 1, y) - at(x - 1, y)) / 2;
      const dy = (at(x, y + 1) - at(x, y - 1)) / 2;
      slope[y * N + x] = Math.hypot(dx, dy);
    }
  }

  // Local prominence: height above the mean of a 9 × 9 neighbourhood (summed-area table).
  const sat = new Float64Array((N + 1) * (N + 1));
  for (let y = 0; y < N; y++) {
    let row = 0;
    for (let x = 0; x < N; x++) {
      row += smooth[y * N + x];
      sat[(y + 1) * (N + 1) + x + 1] = sat[y * (N + 1) + x + 1] + row;
    }
  }
  const prominence = new Float32Array(N * N);
  const R = 4;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const x0 = Math.max(0, x - R);
      const y0 = Math.max(0, y - R);
      const x1 = Math.min(N, x + R + 1);
      const y1 = Math.min(N, y + R + 1);
      const sum = sat[y1 * (N + 1) + x1] - sat[y0 * (N + 1) + x1] - sat[y1 * (N + 1) + x0] + sat[y0 * (N + 1) + x0];
      prominence[y * N + x] = smooth[y * N + x] - sum / ((x1 - x0) * (y1 - y0));
    }
  }

  return { smooth, land, slope, prominence, pct, relief: pct(92) - pct(35), sea };
}

/** Layer 2: translucent elevation bands, darker as they climb. */
export function drawElevationBands(ctx: RenderContext, layer: SVGGElement, t: TerrainAnalysis): void {
  if (t.relief < MIN_RELIEF_BANDS) return;
  const thresholds: number[] = [];
  for (const p of BAND_PERCENTILES) {
    const v = t.pct(p);
    if (thresholds.length === 0 || v > thresholds[thresholds.length - 1] + 1) thresholds.push(v);
  }
  const bands = contours().size([N, N]).thresholds(thresholds)(Array.from(t.smooth));
  bands.forEach((band, i) => {
    const d = ringsToPath(gridPolygonsToSvg(ctx, band));
    if (!d) return;
    el('path', {
      d,
      fill: PALETTE.highland,
      'fill-opacity': n(0.1 + i * 0.015),
      stroke: PALETTE.inkSoft,
      'stroke-width': 0.9,
      'stroke-opacity': 0.35,
      'stroke-linejoin': 'round',
    }, layer);
  });
}

// ---------------------------------------------------------------------------------------------
// Relief symbols

export type ReliefGlyph = { kind: 'mountain' | 'hill'; x: number; y: number; size: number; seed: number };


function glyphBox(kind: ReliefGlyph['kind'], x: number, y: number, size: number): Box {
  if (kind === 'mountain') {
    const w = size * 0.85;
    return { x0: x - w, y0: y - size * 0.6, x1: x + w, y1: y + size * 0.42 };
  }
  return { x0: x - size * 0.55, y0: y - size * 0.45, x1: x + size * 0.55, y1: y + size * 0.2 };
}

/** Join qualifying cells into ridge chains: connected components, ordered along their principal axis. */
function ridgeChains(qualify: Uint8Array, smooth: Float32Array): Point[][] {
  const seen = new Uint8Array(N * N);
  const chains: Point[][] = [];
  for (let start = 0; start < N * N; start++) {
    if (!qualify[start] || seen[start]) continue;
    const cells: number[] = [];
    const queue = [start];
    seen[start] = 1;
    while (queue.length) {
      const c = queue.pop()!;
      cells.push(c);
      const cx = c % N;
      const cy = (c - cx) / N;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= N || y >= N) continue;
          const k = y * N + x;
          if (qualify[k] && !seen[k]) {
            seen[k] = 1;
            queue.push(k);
          }
        }
      }
    }
    if (cells.length < 3) continue;

    let mx = 0;
    let my = 0;
    for (const c of cells) {
      mx += c % N;
      my += Math.floor(c / N);
    }
    mx /= cells.length;
    my /= cells.length;
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    for (const c of cells) {
      const dx = (c % N) - mx;
      const dy = Math.floor(c / N) - my;
      sxx += dx * dx;
      sxy += dx * dy;
      syy += dy * dy;
    }
    const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const ax = Math.cos(angle);
    const ay = Math.sin(angle);

    // Highest cell in each 2-cell bin along the axis.
    const bins = new Map<number, number>();
    for (const c of cells) {
      const t = Math.floor((((c % N) - mx) * ax + (Math.floor(c / N) - my) * ay) / 2);
      const best = bins.get(t);
      if (best === undefined || smooth[c] > smooth[best]) bins.set(t, c);
    }
    const ordered = [...bins.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => [(c % N) + 0.5, Math.floor(c / N) + 0.5] as Point);
    chains.push(simplify(ordered, 0.8));
  }
  return chains;
}

export function placeRelief(ctx: RenderContext, t: TerrainAnalysis): ReliefGlyph[] {
  const glyphs: ReliefGlyph[] = [];
  if (t.relief < MIN_RELIEF_BANDS) return glyphs;
  const { proj, blocked, relief: spacing } = ctx;
  const rng = ctx.random.fork('relief').rng;
  const { mountainSpacing: MOUNTAIN_SPACING, hillSpacing: HILL_SPACING, maxHills, fillMassifs } =
    RELIEF_PARAMS[ctx.detail.relief];
  const { smooth, land, slope, prominence } = t;

  const landSlopes: number[] = [];
  for (let i = 0; i < N * N; i++) if (land[i]) landSlopes.push(slope[i]);
  landSlopes.sort((a, b) => a - b);
  const slope70 = percentileFn(landSlopes)(70);
  const p70 = t.pct(70);
  const p82 = t.pct(82);

  const cellAt = (x: number, y: number) => {
    // Inverse of gridToSvg is close enough to linear over a ≤ 50 km box.
    const [ox, oy] = proj.gridToSvg(0, 0);
    const [ex, ey] = proj.gridToSvg(N, N);
    const gx = Math.min(N - 1, Math.max(0, Math.floor(((x - ox) / (ex - ox)) * N)));
    const gy = Math.min(N - 1, Math.max(0, Math.floor(((y - oy) / (ey - oy)) * N)));
    return gy * N + gx;
  };

  const tryPlace = (kind: ReliefGlyph['kind'], x: number, y: number, size: number, minSpacing: number) => {
    if (!proj.inside(x, y, size * 0.7)) return false;
    if (!spacing.free(x, y, minSpacing)) return false;
    const box = glyphBox(kind, x, y, size);
    if (blocked.hitsBox(box)) return false;
    spacing.add(x, y, minSpacing);
    glyphs.push({ kind, x, y, size, seed: rng() });
    return true;
  };

  const hasMountains = t.relief >= MIN_RELIEF_MOUNTAINS;
  // Taller symbols only where the land actually rises far.
  const maxMountain = 18 + 36 * Math.min(1, Math.max(0.35, (t.relief - MIN_RELIEF_MOUNTAINS) / 500));

  const qualify = new Uint8Array(N * N);
  const promValues: number[] = [];
  if (hasMountains) {
    for (let i = 0; i < N * N; i++) {
      if (land[i] && smooth[i] >= p82 && slope[i] >= slope70) {
        qualify[i] = 1;
        promValues.push(prominence[i]);
      }
    }
  }
  promValues.sort((a, b) => a - b);
  const promRank = (v: number) => {
    if (promValues.length < 2) return 0.5;
    let lo = 0;
    let hi = promValues.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (promValues[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    return lo / promValues.length;
  };
  const mountainSize = (cell: number) => 18 + (maxMountain - 18) * promRank(prominence[cell]);

  // Named OSM peaks first.
  for (const peak of ctx.osm.peaks) {
    if (peak.geometry.type !== 'Point') continue;
    const [lon, lat] = (peak.geometry as GeoPoint).coordinates;
    const [x, y] = proj.project(lon, lat);
    const cell = cellAt(x, y);
    if (hasMountains) tryPlace('mountain', x, y, Math.max(26, mountainSize(cell)), MOUNTAIN_SPACING);
    else tryPlace('hill', x, y, 20, HILL_SPACING);
  }

  if (hasMountains) {
    for (const chain of ridgeChains(qualify, smooth)) {
      const svg = chain.map(([gx, gy]) => proj.gridToSvg(gx, gy));
      if (svg.length === 1) {
        tryPlace('mountain', svg[0][0], svg[0][1], mountainSize(cellAt(svg[0][0], svg[0][1])), MOUNTAIN_SPACING);
        continue;
      }
      for (let i = 1; i < svg.length; i++) {
        const [ax, ay] = svg[i - 1];
        const [bx, by] = svg[i];
        const seg = Math.hypot(bx - ax, by - ay);
        for (let d = 0; d <= seg; d += MOUNTAIN_SPACING / 2) {
          const x = ax + ((bx - ax) * d) / seg;
          const y = ay + ((by - ay) * d) / seg;
          tryPlace('mountain', x, y, mountainSize(cellAt(x, y)), MOUNTAIN_SPACING);
        }
      }
    }
    // Fill out broad massifs from the highest qualifying cells down.
    const cells: number[] = [];
    if (fillMassifs) for (let i = 0; i < N * N; i++) if (qualify[i]) cells.push(i);
    cells.sort((a, b) => smooth[b] - smooth[a]);
    for (const c of cells) {
      const [x, y] = proj.gridToSvg((c % N) + 0.5, Math.floor(c / N) + 0.5);
      tryPlace('mountain', x, y, mountainSize(c), MOUNTAIN_SPACING);
    }
  }

  // Hills: the band between the 70th and 82nd percentiles, local bumps first.
  const hillCells: number[] = [];
  for (let i = 0; i < N * N; i++) {
    if (land[i] && smooth[i] >= p70 && smooth[i] < p82 && prominence[i] > 0) hillCells.push(i);
  }
  hillCells.sort((a, b) => prominence[b] - prominence[a]);
  const maxProm = hillCells.length ? prominence[hillCells[0]] || 1 : 1;
  let hills = 0;
  for (const c of hillCells) {
    if (hills >= maxHills) break;
    const [x, y] = proj.gridToSvg((c % N) + 0.5, Math.floor(c / N) + 0.5);
    const jitterX = (rng() - 0.5) * 6;
    const jitterY = (rng() - 0.5) * 6;
    const size = 14 + 8 * Math.min(1, prominence[c] / maxProm);
    if (tryPlace('hill', x + jitterX, y + jitterY, size, HILL_SPACING)) hills++;
  }

  for (const g of glyphs) blocked.addBox(glyphBox(g.kind, g.x, g.y, g.size));
  return glyphs;
}

function drawPeak(
  group: SVGGElement,
  cx: number,
  base: number,
  pw: number,
  ph: number,
  skew: number,
  wobble: (x: number, y: number) => number,
  strokeWidth: number,
): void {
  const L: Point = [cx - pw / 2, base];
  const A: Point = [cx + skew, base - ph];
  const R: Point = [cx + pw / 2, base];
  const mid = (p: Point, q: Point, k: number): Point => {
    const mx = (p[0] + q[0]) / 2;
    const my = (p[1] + q[1]) / 2;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const w = wobble(mx, my) * k;
    return [mx + (-(q[1] - p[1]) / len) * w, my + ((q[0] - p[0]) / len) * w];
  };
  const LA = mid(L, A, ph * 0.05);
  const AR = mid(A, R, ph * 0.05);
  const foot: Point = [cx + skew * 0.35 + pw * 0.08, base];

  el('path', { d: polyline([L, LA, A, AR, R], true), fill: PALETTE.parchment }, group);
  el('path', { d: polyline([A, AR, R, foot], true), fill: PALETTE.highland, 'fill-opacity': 0.5 }, group);

  let strokes = polyline([L, LA, A, AR, R]);
  // Short ridge line falling from the summit.
  const ridgeEnd: Point = [A[0] + (foot[0] - A[0]) * 0.55, A[1] + (foot[1] - A[1]) * 0.55];
  strokes += polyline([A, ridgeEnd]);
  // Hatching on the shadowed (windward) face, finer than the outline.
  let hatches = '';
  const hatchCount = 2 + Math.round(ph / 14);
  for (let k = 0; k < hatchCount; k++) {
    const tt = 0.22 + (0.62 * (k + 0.5)) / hatchCount;
    const sx = L[0] + (A[0] - L[0]) * tt;
    const sy = L[1] + (A[1] - L[1]) * tt;
    const len = (base - sy) * 0.42;
    hatches += polyline([[sx + 1.5, sy + 1.5], [sx + 1.5 + len * 0.32, sy + 1.5 + len]]);
  }
  el('path', {
    d: hatches,
    fill: 'none',
    stroke: PALETTE.ink,
    'stroke-width': n(strokeWidth * 0.55),
    'stroke-linecap': 'round',
  }, group);
  el('path', {
    d: strokes,
    fill: 'none',
    stroke: PALETTE.ink,
    'stroke-width': n(strokeWidth),
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }, group);
}

/** Layer 9: hills and mountains, drawn back to front. */
export function drawRelief(ctx: RenderContext, layer: SVGGElement, glyphs: ReliefGlyph[]): void {
  const noise = ctx.random.noise;
  const sorted = [...glyphs].sort((a, b) => a.y - b.y || a.x - b.x);
  let hillStrokes = '';

  for (const g of sorted) {
    if (g.kind === 'hill') {
      const w = g.size;
      const h = g.size * 0.42;
      const base = g.y + h * 0.4;
      const lift = noise(g.x * 0.05, g.y * 0.05) * 1.5;
      hillStrokes += `M${n(g.x - w / 2)},${n(base)}C${n(g.x - w / 4)},${n(base - h * 1.3 + lift)} ${n(g.x + w / 4)},${n(base - h * 1.3 - lift)} ${n(g.x + w / 2)},${n(base)}`;
      for (let k = 0; k < 2; k++) {
        const hx = g.x + w * (0.12 + k * 0.16);
        const hy = base - h * (0.62 - k * 0.22);
        hillStrokes += `M${n(hx)},${n(hy)}l${n(1.2)},${n(h * 0.45)}`;
      }
      continue;
    }

    const group = el('g', {}, layer);
    const h = g.size;
    const base = g.y + h * 0.42;
    const wobble = (x: number, y: number) => noise(x * 0.08, y * 0.08);
    const sub = g.seed < 0.35 ? 0 : g.seed < 0.75 ? 1 : 2;
    const stroke = 1.1 + h * 0.022;
    const side = g.seed * 7 % 1 < 0.5 ? -1 : 1;
    if (sub >= 1) drawPeak(group, g.x + side * h * 0.42, base - h * 0.04, h * 0.95, h * 0.62, h * 0.05, wobble, stroke * 0.85);
    if (sub >= 2) drawPeak(group, g.x - side * h * 0.45, base - h * 0.02, h * 0.85, h * 0.5, -h * 0.04, wobble, stroke * 0.8);
    drawPeak(group, g.x, base, h * 1.15, h, (g.seed - 0.5) * h * 0.2, wobble, stroke);
  }

  if (hillStrokes) {
    el('path', {
      d: hillStrokes,
      fill: 'none',
      stroke: PALETTE.ink,
      'stroke-width': 1.3,
      'stroke-linecap': 'round',
      'stroke-opacity': 0.85,
    }, layer);
  }
}
