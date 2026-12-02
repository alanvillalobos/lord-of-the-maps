import { geoContains } from 'd3-geo';
import type { Feature, Point as GeoPoint, Position } from 'geojson';
import { LABEL_SCALE, MAX_LABELS } from '../detail';
import { PALETTE } from '../model';
import type { OsmFeature } from '../osm';
import type { MapProjection, Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, boxesOverlap, el, length, n, pointAlong } from './dom';
import { type ReliefGlyph, glyphBox } from './relief';
import { type SettlementMark, markBox } from './settlements';

/** Water smaller than this (square px) is too small to carry a name at map scale. */
const MIN_NAMED_WATER_AREA = 1500;

/**
 * Circle maps: labels may spill into the margin up to the inner border, so names near the rim stay
 * readable. Rectangular maps: labels stay inside the neatline.
 */
export function labelFrame(proj: MapProjection): Box {
  if (proj.shape === 'rect') {
    const f = proj.frame;
    return { x0: f.x0 + 4, y0: f.y0 + 4, x1: f.x1 - 4, y1: f.y1 - 4 };
  }
  return { x0: 34, y0: 34, x1: proj.width - 34, y1: proj.height - 34 };
}

type Style = { size: number; italic: boolean; spacing: number; fill: string; upper?: boolean };

type Anchor =
  | { type: 'point'; x: number; y: number; gap: number }
  | { type: 'area'; x: number; y: number }
  | { type: 'line'; points: Point[] };

type Candidate = { text: string; rank: number; population: number; weight: number; style: Style; anchor: Anchor };

export type PlacedLabel = {
  text: string;
  x: number;
  y: number;
  style: Style;
  rotation?: { angle: number; cx: number; cy: number };
};

const SETTLEMENT_STYLE: Record<SettlementMark['place']['rank'], Style & { rank: number }> = {
  city: { rank: 0, size: 42, italic: false, spacing: 1.5, fill: PALETTE.ink },
  town: { rank: 1, size: 32, italic: false, spacing: 1, fill: PALETTE.ink },
  village: { rank: 3, size: 23, italic: false, spacing: 0.5, fill: PALETTE.ink },
  hamlet: { rank: 6, size: 18, italic: false, spacing: 0.3, fill: PALETTE.ink },
  suburb: { rank: 7, size: 16, italic: false, spacing: 3, fill: PALETTE.inkSoft, upper: true },
  neighbourhood: { rank: 9, size: 15, italic: true, spacing: 0.5, fill: PALETTE.inkSoft },
};

function longestLine(features: OsmFeature[], ctx: RenderContext): Point[] {
  let best: Point[] = [];
  let bestLength = 0;
  for (const f of features) {
    const parts: Position[][] =
      f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [];
    for (const part of parts) {
      // Only the part of the line inside the map circle is useful for a label.
      const pts = part.map(([lon, lat]) => ctx.proj.project(lon, lat)).filter(([x, y]) => ctx.proj.inside(x, y, 20));
      const len = length(pts);
      if (len > bestLength) {
        best = pts;
        bestLength = len;
      }
    }
  }
  return best;
}

function buildCandidates(
  ctx: RenderContext,
  marks: SettlementMark[],
  peakGlyphs: Map<OsmFeature, ReliefGlyph>,
): Candidate[] {
  const out: Candidate[] = [];
  const { proj } = ctx;

  for (const m of marks) {
    const { rank, ...style } = SETTLEMENT_STYLE[m.place.rank];
    out.push({
      text: m.place.name,
      rank,
      population: m.place.population,
      weight: 0,
      style,
      anchor: { type: 'point', x: m.x, y: m.y, gap: m.radius + 4 },
    });
  }

  const area = (f: Feature) => proj.path.area(f);
  const centroidInside = (f: Feature): [number, number] | null => {
    const [x, y] = proj.path.centroid(f);
    return Number.isFinite(x) && proj.inside(x, y, 24) ? [x, y] : null;
  };

  for (const f of ctx.osm.waterAreas) {
    const name = f.properties.name;
    if (!name) continue;
    const a = area(f);
    const c = centroidInside(f);
    if (!c || a < 2500) continue;
    const size = Math.max(16, Math.min(32, Math.sqrt(a) / 9));
    out.push({
      text: name,
      rank: a >= 20000 ? 2 : 4.5,
      population: 0,
      weight: a,
      style: { size, italic: true, spacing: 2, fill: PALETTE.inkSoft },
      anchor: { type: 'area', x: c[0], y: c[1] },
    });
  }

  for (const kind of ['river', 'canal', 'stream'] as const) {
    const byName = new Map<string, OsmFeature[]>();
    for (const f of ctx.osm.waterways[kind]) {
      const name = f.properties.name;
      if (name) byName.set(name, [...(byName.get(name) ?? []), f]);
    }
    for (const [name, features] of byName) {
      const points = longestLine(features, ctx);
      if (points.length < 2) continue;
      out.push({
        text: name,
        rank: kind === 'river' ? 3.5 : kind === 'canal' ? 7.5 : 8.5,
        population: 0,
        weight: length(points),
        style: { size: kind === 'river' ? 19 : 14, italic: true, spacing: kind === 'river' ? 2 : 1, fill: PALETTE.inkSoft },
        anchor: { type: 'line', points },
      });
    }
  }

  for (const f of ctx.osm.peaks) {
    const name = f.properties.name;
    if (!name) continue;
    const [lon, lat] = (f.geometry as GeoPoint).coordinates;
    const [x, y] = proj.project(lon, lat);
    if (!proj.inside(x, y, 10)) continue;
    // Set the name clear of the peak's own mountain symbol.
    const glyph = peakGlyphs.get(f);
    out.push({
      text: name,
      rank: 4,
      population: 0,
      weight: Number.parseFloat(f.properties.ele ?? '') || 0,
      style: { size: 16, italic: true, spacing: 0.5, fill: PALETTE.ink },
      anchor: { type: 'point', x, y, gap: glyph ? glyph.size * 0.75 + 4 : 14 },
    });
  }

  // Ridges are named along their line, like rivers.
  const ridgesByName = new Map<string, OsmFeature[]>();
  for (const f of ctx.osm.ridges) {
    const name = f.properties.name;
    if (name) ridgesByName.set(name, [...(ridgesByName.get(name) ?? []), f]);
  }
  for (const [name, features] of ridgesByName) {
    const points = longestLine(features, ctx);
    if (points.length < 2) continue;
    out.push({
      text: name,
      rank: 5.5,
      population: 0,
      weight: length(points),
      style: { size: 15, italic: true, spacing: 2, fill: PALETTE.inkSoft },
      anchor: { type: 'line', points },
    });
  }

  // Vector tiles name lakes, bays and seas with separate points that carry no size. Each name is
  // sized by the drawn water it sits in; names over no visible water (pools, museums) are skipped.
  for (const f of ctx.osm.waterLabels) {
    if (f.geometry.type !== 'Point') {
      // A centre line through a large lake: set the name along it, like a river.
      const points = longestLine([f], ctx);
      if (points.length < 2) continue;
      out.push({
        text: f.properties.name!,
        rank: 2.5,
        population: 0,
        weight: length(points),
        style: { size: 24, italic: true, spacing: 3, fill: PALETTE.inkSoft },
        anchor: { type: 'line', points },
      });
      continue;
    }
    const [lon, lat] = (f.geometry as GeoPoint).coordinates;
    const [x, y] = proj.project(lon, lat);
    if (!proj.inside(x, y, 24)) continue;
    const cls = f.properties.water_label ?? 'lake';
    const container = ctx.osm.waterAreas.find((w) => geoContains(w, [lon, lat]));
    if (!container) continue;
    const sea = cls === 'ocean' || cls === 'sea';
    const inlet = cls === 'bay' || cls === 'strait' || cls === 'lagoon';
    // Tile pieces of large water are cut at tile edges, so a piece's area understates the whole.
    const waterArea = container.properties.tile_piece === 'yes' ? Infinity : area(container);
    if (!sea && !inlet && waterArea < MIN_NAMED_WATER_AREA) continue;
    out.push({
      text: f.properties.name!,
      rank: sea ? 1.5 : inlet ? 5 : waterArea >= 40000 ? 2.5 : waterArea >= 8000 ? 4.5 : 7,
      population: 0,
      weight: Number.isFinite(waterArea) ? waterArea : 1e9,
      style: {
        size: sea ? 32 : inlet ? 18 : Math.max(15, Math.min(30, Math.sqrt(Math.min(waterArea, 90000)) / 10)),
        italic: true,
        spacing: sea ? 6 : 2,
        fill: PALETTE.inkSoft,
      },
      anchor: { type: 'area', x, y },
    });
  }

  for (const f of ctx.osm.namedNatural) {
    const a = area(f);
    const c = centroidInside(f);
    if (!c || a < 6000) continue;
    out.push({
      text: f.properties.name!,
      rank: 5,
      population: 0,
      weight: a,
      style: { size: 19, italic: true, spacing: 3, fill: PALETTE.inkSoft },
      anchor: { type: 'area', x: c[0], y: c[1] },
    });
  }

  return out.sort((a, b) => a.rank - b.rank || b.population - a.population || b.weight - a.weight || a.text.localeCompare(b.text));
}

type Attempt = { x: number; y: number; box: Box; rotation?: PlacedLabel['rotation'] };

function attempts(c: Candidate, w: number, ctx: RenderContext): Attempt[] {
  const { size } = c.style;
  const ascent = size * 0.7;
  const descent = size * 0.25;
  const at = (x: number, base: number): Attempt => ({ x, y: base, box: { x0: x, y0: base - ascent, x1: x + w, y1: base + descent } });

  if (c.anchor.type === 'point') {
    const { x, y, gap } = c.anchor;
    const mid = y + (ascent - descent) / 2;
    const d = gap * 0.75;
    return [
      at(x + gap, mid),
      at(x - gap - w, mid),
      at(x - w / 2, y - gap - descent),
      at(x - w / 2, y + gap + ascent),
      at(x + d, y - d - descent),
      at(x + d, y + d + ascent),
      at(x - d - w, y - d - descent),
      at(x - d - w, y + d + ascent),
    ];
  }

  if (c.anchor.type === 'area') {
    const { x, y } = c.anchor;
    const base = y + (ascent - descent) / 2;
    const s = size * 0.9;
    return [
      [0, 0], [0, -s], [0, s], [-w / 4, 0], [w / 4, 0], [-w / 4, -s], [w / 4, s], [0, 2 * s],
    ].map(([dx, dy]) => at(x - w / 2 + dx, base + dy));
  }

  const { points } = c.anchor;
  const total = length(points);
  if (total < w * 1.15) return [];
  const out: Attempt[] = [];
  for (const [t, side] of [[0.5, 1], [0.5, -1], [0.33, 1], [0.67, -1], [0.33, -1], [0.67, 1], [0.2, 1], [0.8, -1]] as const) {
    const centre = total * t;
    if (centre - w / 2 < 0 || centre + w / 2 > total) continue;
    const a = pointAlong(points, centre - w / 2).p;
    const b = pointAlong(points, centre + w / 2).p;
    let angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    if (angle > Math.PI / 2) angle -= Math.PI;
    if (angle < -Math.PI / 2) angle += Math.PI;
    const mid = pointAlong(points, centre).p;
    const offset = size * 0.75 * side;
    const cx = mid[0] - Math.sin(angle) * offset;
    const cy = mid[1] + Math.cos(angle) * offset;
    if (!ctx.proj.inside(cx, cy, w / 2)) continue;

    // Axis-aligned bounds of the rotated label rectangle.
    const hw = w / 2;
    const hh = (ascent + descent) / 2;
    const cos = Math.abs(Math.cos(angle));
    const sin = Math.abs(Math.sin(angle));
    const ex = hw * cos + hh * sin;
    const ey = hw * sin + hh * cos;
    out.push({
      x: cx - hw,
      y: cy + (ascent - descent) / 2,
      box: { x0: cx - ex, y0: cy - ey, x1: cx + ex, y1: cy + ey },
      rotation: { angle: (angle * 180) / Math.PI, cx, cy },
    });
  }
  return out;
}

const inside = (inner: Box, outer: Box) =>
  inner.x0 >= outer.x0 && inner.y0 >= outer.y0 && inner.x1 <= outer.x1 && inner.y1 <= outer.y1;

/**
 * Priority-ordered, collision-aware placement: each label tries eight anchors and takes the first
 * that does not collide with an already-placed label or settlement mark.
 */
export function placeLabels(
  ctx: RenderContext,
  marks: SettlementMark[],
  peakGlyphs: Map<OsmFeature, ReliefGlyph>,
  reserved: Box[],
): PlacedLabel[] {
  const placed: PlacedLabel[] = [];
  const placedBoxes: Box[] = [...reserved];
  const markBoxes = [...marks.map(markBox), ...[...peakGlyphs.values()].map((g) => glyphBox(g.kind, g.x, g.y, g.size))];
  const usedText = new Set<string>();
  const frame = labelFrame(ctx.proj);
  const maxLabels = MAX_LABELS[ctx.detail.labels];

  const scale = LABEL_SCALE[ctx.detail.labels];
  for (const candidate of buildCandidates(ctx, marks, peakGlyphs)) {
    if (placed.length >= maxLabels) break;
    const c = { ...candidate, style: { ...candidate.style, size: candidate.style.size * scale } };
    const text = c.style.upper ? c.text.toLocaleUpperCase() : c.text;
    if (usedText.has(text)) continue;
    const w = ctx.measure(text, c.style.size, c.style.italic, c.style.spacing);
    for (const attempt of attempts(c, w, ctx)) {
      const box = { x0: attempt.box.x0 - 2, y0: attempt.box.y0 - 1, x1: attempt.box.x1 + 2, y1: attempt.box.y1 + 1 };
      if (!inside(box, frame)) continue;
      if (placedBoxes.some((b) => boxesOverlap(b, box))) continue;
      if (markBoxes.some((b) => boxesOverlap(b, box))) continue;
      placed.push({ text, x: attempt.x, y: attempt.y, style: c.style, rotation: attempt.rotation });
      placedBoxes.push(box);
      usedText.add(text);
      ctx.blocked.addBox(box);
      break;
    }
  }
  return placed;
}

/** Layer 12: real names in IM FELL English with a thin parchment halo. */
export function drawLabels(layer: SVGGElement, labels: PlacedLabel[]): void {
  for (const label of labels) {
    const { size, italic, spacing, fill } = label.style;
    const node = el('text', {
      x: n(label.x),
      y: n(label.y),
      'font-size': n(size),
      'font-style': italic ? 'italic' : undefined,
      'letter-spacing': spacing ? n(spacing) : undefined,
      fill,
      stroke: PALETTE.parchment,
      'stroke-width': n(Math.max(2.5, size * 0.16)),
      'stroke-opacity': 0.9,
      'stroke-linejoin': 'round',
      'paint-order': 'stroke fill',
      transform: label.rotation
        ? `rotate(${n(label.rotation.angle)} ${n(label.rotation.cx)} ${n(label.rotation.cy)})`
        : undefined,
    }, layer);
    node.textContent = label.text;
  }
}
