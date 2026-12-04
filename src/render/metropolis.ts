import { PALETTE, halfExtentsKm, toKm } from '../model';
import type { OsmFeature, Place } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, boxesOverlap, el, length, n, pointAlong, resample } from './dom';
import { longestLine, offsetLine, slice, smooth } from './labels';
import type { ReliefGlyph } from './relief';

/**
 * A map drawn inside a great city (London, Paris, New York) names the city across the whole map
 * in large, widely spaced capitals, as old maps letter a realm, rather than putting a castle at
 * the one point OSM gives for it, which on such a map reads as a duplicate of its districts.
 */

/** The tiles' importance rank stands in for population as `100 - rank`: ranks 1–3 are metropolises. */
const MIN_POPULATION = 97;
/** Larger maps reach well beyond the city, so its name no longer stands for the whole map. */
const MAX_HALF_EXTENT_KM = toKm(8);
/** How near the centre the city's point must be, as a fraction of the map's radius. */
const MAX_OFFSET = 0.5;

export type Metropolis = { place: Place; x: number; y: number };

/**
 * The great city the map lies inside, if any. When the map was named after a place, the city must
 * appear in that name or the region beneath it, so a map of Jersey City is not lettered New York.
 */
export function findMetropolis(ctx: RenderContext): Metropolis | null {
  const { proj, data } = ctx;
  const { halfW, halfH } = halfExtentsKm(data.request.shape);
  if (Math.max(halfW, halfH) > MAX_HALF_EXTENT_KM) return null;

  const { place } = data.request;
  const naming = place.kind === 'coordinates' ? null : `${place.title} ${place.region}`.toLocaleLowerCase();
  let best: (Metropolis & { offset: number }) | null = null;
  for (const p of ctx.osm.places) {
    if (p.rank !== 'city' || p.population < MIN_POPULATION || p.feature.geometry.type !== 'Point') continue;
    if (naming !== null && !naming.includes(p.name.toLocaleLowerCase())) continue;
    const [lon, lat] = p.feature.geometry.coordinates;
    const [x, y] = proj.project(lon, lat);
    const offset = Math.hypot(x - proj.centre[0], y - proj.centre[1]) / proj.radius;
    if (offset > MAX_OFFSET || (best && offset >= best.offset)) continue;
    best = { place: p, x, y, offset };
  }
  return best && { place: best.place, x: best.x, y: best.y };
}

/** One upright letter of the lettering, centred on (x, y) at the baseline. */
export type MetropolisLetter = { char: string; x: number; y: number };
export type MetropolisLabel = { letters: MetropolisLetter[]; size: number };

/** Type size as a fraction of the map's radius: modest letters, made large by their spread. */
const SIZE = 0.085;
/** Length of the curve the letters spread along, as a fraction of the map's radius. */
const SPREAD = 1.35;
/** Letters never sit closer than this gap, as a fraction of the type size; long names shrink. */
const MIN_GAP = 0.5;
/** A word break is this many letter gaps wide, so "RIO DE JANEIRO" reads as three words. */
const WORD_GAP = 2.5;
/** A river or range shorter than this share of the spread is too short to letter along. */
const MIN_GUIDE = 0.7;
/** Lettering that follows a river or range wins over a plain arc unless it crosses more. */
const GUIDE_BONUS = 0.6;

type Candidate = { path: Point[]; bias: number };

/**
 * Plain arcs: a straight line through (or beside) the centre, bowed by a parabola peaking mid-way.
 * Ties go to the 32° diagonal through the middle with a slight bow.
 */
function arcCandidates(ctx: RenderContext, spread: number): Candidate[] {
  const { proj } = ctx;
  const r = proj.radius;
  const [cx, cy] = proj.centre;
  const half = spread / 2;
  const out: Candidate[] = [];
  for (const slope of [32, 22, 42, 12, 52, 0, -28, -40, -16]) {
    for (const shift of [0, 0.22, -0.22, 0.4, -0.4]) {
      for (const bow of [0.08, -0.08, 0.15, -0.15, 0]) {
        const a = (slope * Math.PI) / 180;
        const [ux, uy] = [Math.cos(a), Math.sin(a)];
        const [px, py] = [-uy, ux];
        const path: Point[] = [];
        for (let k = 0; k <= 24; k++) {
          const d = -half + (k / 24) * spread;
          const lift = bow * r * (1 - (d / half) ** 2);
          path.push([cx + shift * r * px + ux * d + px * lift, cy + shift * r * py + uy * d + py * lift]);
        }
        out.push({ path, bias: Math.abs(shift) + Math.abs(slope - 32) / 100 + Math.abs(Math.abs(bow) - 0.08) });
      }
    }
  }
  return out;
}

/**
 * Lettering beside a guide line (a river, a ridge, a chain of mountains), as Tolkien letters a
 * land along its river or range: the line is smoothed into a gentle curve, then stretches of it
 * the length of the spread are taken at several points along it, offset to either side.
 */
function guideCandidates(ctx: RenderContext, guide: Point[], spread: number, offsets: number[]): Candidate[] {
  if (guide.length < 2 || length(guide) < spread * MIN_GUIDE) return [];
  const step = 8;
  const even = resample(guide, step);
  const gentle = smooth(even, Math.max(2, Math.round((ctx.proj.radius * 0.12) / step)), 3);
  const total = length(gentle);
  const span = Math.min(spread, total);
  const out: Candidate[] = [];
  const starts = total > span ? [0, 0.25, 0.5, 0.75, 1].map((t) => t * (total - span)) : [0];
  for (const start of starts) {
    const stretch = slice(gentle, start, start + span);
    for (const offset of offsets) {
      let path = offsetLine(stretch, offset);
      // Read left to right.
      if (path[path.length - 1][0] < path[0][0]) path = [...path].reverse();
      out.push({ path, bias: -GUIDE_BONUS });
    }
  }
  return out;
}

/** The longest stretch of each named river, longest first. */
function riverGuides(ctx: RenderContext): Point[][] {
  const byName = new Map<string, OsmFeature[]>();
  for (const f of ctx.osm.waterways.river) {
    const name = f.properties.name;
    if (name) byName.set(name, [...(byName.get(name) ?? []), f]);
  }
  return [...byName.values()].map((features) => longestLine(features, ctx)).sort((a, b) => length(b) - length(a)).slice(0, 3);
}

/**
 * Mapped ridges, and the mountains as a whole when they lie in a long chain: the chain's line runs
 * along its main axis, through the average of the mountains in each stretch of it.
 */
function rangeGuides(ctx: RenderContext, relief: ReliefGlyph[]): Point[][] {
  const guides = ctx.osm.ridges.map((f) => longestLine([f], ctx));
  const mountains = relief.filter((g) => g.kind === 'mountain');
  if (mountains.length >= 4) {
    const mx = mountains.reduce((a, g) => a + g.x, 0) / mountains.length;
    const my = mountains.reduce((a, g) => a + g.y, 0) / mountains.length;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    for (const g of mountains) {
      sxx += (g.x - mx) ** 2;
      syy += (g.y - my) ** 2;
      sxy += (g.x - mx) * (g.y - my);
    }
    // Principal axis of the scatter; elongated enough to read as a range when its spread along
    // the axis is several times its spread across.
    const angle = Math.atan2(2 * sxy, sxx - syy) / 2;
    const [ux, uy] = [Math.cos(angle), Math.sin(angle)];
    const along = mountains.map((g) => ({ t: (g.x - mx) * ux + (g.y - my) * uy, s: -(g.x - mx) * uy + (g.y - my) * ux }));
    const varT = along.reduce((a, p) => a + p.t ** 2, 0);
    const varS = along.reduce((a, p) => a + p.s ** 2, 0);
    if (varT > 9 * varS) {
      const t0 = Math.min(...along.map((p) => p.t));
      const t1 = Math.max(...along.map((p) => p.t));
      const bins = 6;
      const chain: Point[] = [];
      for (let b = 0; b < bins; b++) {
        const lo = t0 + ((t1 - t0) * b) / bins;
        const hi = t0 + ((t1 - t0) * (b + 1)) / bins;
        const inBin = along.filter((p) => p.t >= lo && p.t <= hi);
        if (inBin.length === 0) continue;
        const t = (lo + hi) / 2;
        const sAvg = inBin.reduce((a, p) => a + p.s, 0) / inBin.length;
        chain.push([mx + ux * t - uy * sAvg, my + uy * t + ux * sAvg]);
      }
      guides.push(chain);
    }
  }
  return guides;
}

/**
 * Spread the name's capitals widely along a gentle curve across the map, each letter upright, as
 * old atlases letter a region (Tolkien's ERIADOR, a Rand McNally state name). Candidate curves are
 * plain arcs at several slopes, offsets and bows, and curves beside the map's rivers and mountain
 * ranges. The one whose letters cross the fewest names, pictures, mountains and waters wins; a
 * river or range curve wins ties.
 */
export function layoutMetropolis(ctx: RenderContext, city: Metropolis, obstacles: Box[], relief: ReliefGlyph[]): MetropolisLabel {
  const { proj, measure } = ctx;
  // Letters, each with the number of gaps before it: none for the first, WORD_GAP after a space.
  const glyphs: { char: string; gaps: number }[] = [];
  for (const word of city.place.name.toLocaleUpperCase().split(/\s+/).filter(Boolean)) {
    [...word].forEach((char, i) => glyphs.push({ char, gaps: glyphs.length === 0 ? 0 : i === 0 ? WORD_GAP : 1 }));
  }
  const r = proj.radius;
  const spread = SPREAD * r;
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const gapUnits = sum(glyphs.map((g) => g.gaps));
  let size = r * SIZE;
  const widthsAt = (s: number) => glyphs.map((g) => measure(g.char, s));
  // Long names: shrink the type until the letters fit the curve with at least the minimum gap.
  while (sum(widthsAt(size)) + MIN_GAP * size * gapUnits > spread && size > r * 0.04) size *= 0.92;
  const widths = widthsAt(size);
  const minPath = sum(widths) + MIN_GAP * size * gapUnits;

  const bank = [size * 1.6, r * 0.14];
  const candidates = [
    ...arcCandidates(ctx, spread),
    ...riverGuides(ctx).flatMap((g) => guideCandidates(ctx, g, spread, [...bank, ...bank.map((o) => -o)])),
    ...rangeGuides(ctx, relief).flatMap((g) => guideCandidates(ctx, g, spread, [size * 1.8, -size * 1.4, r * 0.12, -r * 0.12])),
  ];

  let best: (MetropolisLabel & { cost: number }) | null = null;
  for (const { path, bias } of candidates) {
    const total = length(path);
    if (total < minPath) continue;
    const gap = gapUnits > 0 ? (total - sum(widths)) / gapUnits : 0;
    let d = gapUnits > 0 ? 0 : total / 2 - widths[0] / 2;
    const letters: MetropolisLetter[] = [];
    let cost = bias;
    glyphs.forEach(({ char, gaps }, i) => {
      d += gaps * gap;
      const [x, y] = pointAlong(path, d + widths[i] / 2).p;
      d += widths[i];
      letters.push({ char, x, y });
      const box = { x0: x - widths[i] / 2, y0: y - size * 0.72, x1: x + widths[i] / 2, y1: y };
      if (!proj.inside(x, y - size * 0.36, size)) cost += 10;
      if (ctx.water.at(x, y - size * 0.36)) cost += 1;
      cost += obstacles.filter((b) => boxesOverlap(b, box)).length;
    });
    if (!best || cost < best.cost) best = { letters, size, cost };
  }
  const { cost: _, ...label } = best!;
  return label;
}

/** In red ink, as on Tolkien's maps, beneath the settlement pictures and every other name. */
export function drawMetropolis(layer: SVGGElement, label: MetropolisLabel): void {
  const group = el('g', {
    'font-size': n(label.size),
    'text-anchor': 'middle',
    fill: PALETTE.realm,
    stroke: PALETTE.parchment,
    'stroke-width': n(label.size * 0.08),
    'stroke-opacity': 0.8,
    'paint-order': 'stroke fill',
  }, layer);
  for (const { char, x, y } of label.letters) el('text', { x: n(x), y: n(y) }, group).textContent = char;
}
