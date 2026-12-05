import { geoContains } from 'd3-geo';
import type { Feature, Point as GeoPoint, Position } from 'geojson';
import { maxNames, nameScale } from '../detail';
import { PALETTE } from '../model';
import type { OsmFeature } from '../osm';
import type { MapProjection, Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, boxesOverlap, el, length, n, pointAlong, polyline, resample } from './dom';
import { MIN_EDGE_PEAK, RIDGE_FOOTPRINT, type ReliefGlyph, glyphBox } from './relief';
import { type Landmark, landmarkBox, landmarkName } from './landmarks';
import { type SettlementMark, hasPicture, iconRank, isDistrict, markBox } from './settlements';
import { groupAcrossTiles } from './water';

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
  /**
   * `box`: the symbol's footprint; the name is set just outside it rather than `gap` from the point.
   * `awayFrom`: a point the name should not face (the home, beside a landmark), tried last.
   */
  | { type: 'point'; x: number; y: number; gap: number; box?: Box; awayFrom?: Point }
  | { type: 'area'; x: number; y: number }
  /**
   * `curve`: the name bends along the line (rivers); otherwise it is set straight beside it.
   * `fallback`: where to centre the name, set horizontally, when the line is too short for it.
   * `clearOf`: the space each symbol along the line takes around its point (a ridge's mountains);
   * the lettering is set clear of it, and kept that clear of every line in `keepOff` (every piece
   * of a ridge, which may bend or come in parts).
   */
  | { type: 'line'; points: Point[]; curve?: boolean; fallback?: Point; clearOf?: Box; keepOff?: Point[][] };

type Candidate = {
  text: string;
  rank: number;
  population: number;
  weight: number;
  style: Style;
  anchor: Anchor;
  /** Names of pictured settlements are always set when there is room; the name limit skips them. */
  pictured?: boolean;
};

export type PlacedLabel = {
  text: string;
  x: number;
  y: number;
  style: Style;
  rotation?: { angle: number; cx: number; cy: number };
  /** Baseline for a name set along a curve (`<textPath>`), read left to right; text centred on it. */
  path?: Point[];
};

const SETTLEMENT_STYLE: Record<SettlementMark['place']['rank'], Style & { rank: number }> = {
  city: { rank: 0, size: 42, italic: false, spacing: 1.5, fill: PALETTE.ink },
  town: { rank: 1, size: 32, italic: false, spacing: 1, fill: PALETTE.ink },
  village: { rank: 3, size: 23, italic: false, spacing: 0.5, fill: PALETTE.ink },
  // Hamlets come before peaks, so a fell's name doesn't take the only spot beside a hamlet.
  hamlet: { rank: 3.8, size: 18, italic: false, spacing: 0.3, fill: PALETTE.ink },
  suburb: { rank: 7, size: 16, italic: false, spacing: 3, fill: PALETTE.inkSoft, upper: true },
  neighbourhood: { rank: 9, size: 15, italic: true, spacing: 0.5, fill: PALETTE.inkSoft },
};

export function longestLine(features: OsmFeature[], ctx: RenderContext): Point[] {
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

/** Every line of the features, projected. */
function allLines(features: OsmFeature[], ctx: RenderContext): Point[][] {
  return features.flatMap((f) => {
    const parts: Position[][] =
      f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [];
    return parts.map((part) => part.map(([lon, lat]) => ctx.proj.project(lon, lat)));
  });
}

/** Distance from a point to a polyline. */
function distanceToLine(x: number, y: number, line: Point[]): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1];
    const [bx, by] = line[i];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}

/**
 * The open water on the map nearest a name line that lies off the map: a point well inside the
 * map whose surroundings are all water. Seas and bays may be named anywhere on their own (sea)
 * water; lakes only within about a quarter of the canvas of their line.
 */
function projectedLines(ctx: RenderContext, f: OsmFeature): Point[][] {
  const g = f.geometry;
  const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
  return parts.map((part) => part.map(([lon, lat]) => ctx.proj.project(lon, lat)));
}

function nearestOpenWater(ctx: RenderContext, f: OsmFeature, sea: boolean): Point | null {
  const lines = projectedLines(ctx, f);
  if (!lines.length) return null;
  // Other off-map seas and bays: a spot nearer one of their name lines is that water's, not this
  // one's. (Water named on the map itself is labelled along its own line and doesn't compete.)
  const isSea = (o: OsmFeature) => ['bay', 'ocean', 'sea', 'strait'].includes(o.properties.water_label ?? '');
  const rivals = ctx.osm.waterLabels
    .filter((o) => isSea(o) && o.geometry.type !== 'Point' && o.properties.name !== f.properties.name)
    .map((o) => projectedLines(ctx, o))
    .filter((ls) => !ls.some((line) => line.some(([x, y]) => ctx.proj.inside(x, y, 20))))
    .flat();
  const { width, height } = ctx.proj;
  // Bays are often only a strip along the map's rim, so "open" asks for little room.
  const reach = 16;
  const limit = sea ? Infinity : Math.max(width, height) / 4;
  const spots: { p: Point; d: number }[] = [];
  for (let y = reach; y < height - reach; y += 8) {
    for (let x = reach; x < width - reach; x += 8) {
      if (!ctx.proj.inside(x, y, 24) || !ctx.water.at(x, y)) continue;
      let open = true;
      for (let k = 0; k < 8 && open; k++) {
        const a = (k / 8) * Math.PI * 2;
        open = ctx.water.at(x + Math.cos(a) * reach, y + Math.sin(a) * reach);
      }
      if (!open) continue;
      const d = Math.min(...lines.map((line) => distanceToLine(x, y, line)));
      if (d >= limit || rivals.some((line) => distanceToLine(x, y, line) < d)) continue;
      spots.push({ p: [x, y], d });
    }
  }
  spots.sort((a, b) => a.d - b.d);
  if (!sea) return spots[0]?.p ?? null;
  // A sea's name goes only on sea water, never on a lake or reservoir that happens to be nearer.
  const seaWater = ctx.osm.waterAreas.filter((w) => w.properties.water === 'ocean');
  for (const { p } of spots.slice(0, 200)) {
    const lonLat = ctx.proj.projection.invert?.(p);
    if (lonLat && seaWater.some((w) => geoContains(w, lonLat))) return p;
  }
  return null;
}

function buildCandidates(
  ctx: RenderContext,
  marks: SettlementMark[],
  peakGlyphs: Map<OsmFeature, ReliefGlyph>,
  landmarks: Landmark[],
): Candidate[] {
  const out: Candidate[] = [];
  const { proj } = ctx;

  for (const m of marks) {
    // A pictured place is lettered to suit its picture, which the map's scale may have moved.
    const { rank, ...style } = SETTLEMENT_STYLE[m.icon ? iconRank(m.icon) : m.place.rank];
    out.push({
      text: m.place.name,
      rank,
      population: m.place.population,
      weight: 0,
      style,
      // A district's name is centred on it; anything else is set beside its picture.
      anchor: isDistrict(m)
        ? { type: 'area', x: m.x, y: m.y }
        : { type: 'point', x: m.x, y: m.y, gap: m.radius + 4, box: markBox(m) },
      pictured: hasPicture(m.place.rank),
    });
  }

  // Buildings are named upright, like settlements: castles and ruins as large as a hamlet, the rest a
  // little smaller, and barrows in italic like other features of the land. Every pictured building but barrows is named whenever there is room.
  // Beside the home, a landmark's name goes on its far side rather than in the gap between them.
  const home = ctx.data.request.pinpoint ? proj.centre : undefined;
  for (const l of landmarks) {
    const text = landmarkName(l);
    if (!text) continue;
    const grand = l.kind === 'castle' || l.kind === 'ruins';
    // Names grow half as fast as pictures, so a school's name never outgrows a village's.
    const size = (grand ? 18 : 16) * (1 + ((l.zoom ?? 1) - 1) / 2);
    out.push({
      text,
      rank: l.kind === 'castle' ? 3.6 : l.kind === 'ruins' ? 3.9 : 6,
      population: 0,
      weight: 0,
      style: { size, italic: l.kind === 'barrows', spacing: 0.3, fill: PALETTE.ink },
      anchor: {
        type: 'point', x: l.x, y: l.y, gap: l.radius + 4, box: landmarkBox(l),
        awayFrom: home && Math.hypot(l.x - home[0], l.y - home[1]) < l.radius * 8 ? home : undefined,
      },
      pictured: l.kind !== 'barrows',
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
        anchor: { type: 'line', points, curve: true },
      });
    }
  }

  for (const f of ctx.osm.peaks) {
    const name = f.properties.name;
    if (!name) continue;
    const [lon, lat] = (f.geometry as GeoPoint).coordinates;
    const [x, y] = proj.project(lon, lat);
    // Set the name clear of the peak's own mountain symbol. A summit too near the rim for even a
    // small mountain goes unnamed, rather than naming a spot with nothing drawn there.
    const glyph = peakGlyphs.get(f);
    if (!glyph && !proj.inside(x, y, MIN_EDGE_PEAK * 0.7)) continue;
    out.push({
      text: name,
      rank: 4,
      population: 0,
      weight: Number.parseFloat(f.properties.ele ?? '') || 0,
      style: { size: 16, italic: true, spacing: 0.5, fill: PALETTE.ink },
      anchor: { type: 'point', x, y, gap: glyph ? glyph.size * 0.75 + 4 : 14 },
    });
  }

  // Ridges are named along their line, bending with it like rivers, but beside the range rather than over it.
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
      anchor: { type: 'line', points, curve: true, clearOf: RIDGE_FOOTPRINT, keepOff: allLines(features, ctx) },
    });
  }

  // Vector tiles name lakes, bays and seas with separate points that carry no size. Each name is
  // sized by the drawn water it sits in; names over no visible water (pools, museums) are skipped.
  // Water cut at tile edges is measured whole: a piece's area alone understates a big lake, but a
  // pond that merely straddles a tile edge must not be lettered like one.
  const waterArea = new Map<Feature, number>();
  if (ctx.osm.waterLabels.length) {
    for (const group of groupAcrossTiles(ctx, ctx.osm.waterAreas)) {
      const total = group.reduce((sum, w) => sum + area(w), 0);
      for (const w of group) waterArea.set(w, total);
    }
  }
  for (const f of ctx.osm.waterLabels) {
    if (f.geometry.type !== 'Point') {
      // A centre line through a lake: set the name along it, sized to the lake. On smaller-scale
      // maps the line is often shorter than the name, which is then centred on the lake instead.
      const points = longestLine([f], ctx);
      if (points.length < 2) {
        // The line runs through water beyond the map's edge (a bay seen only at its margin): name
        // the nearest open water that is on the map instead.
        const sea = ['bay', 'ocean', 'sea', 'strait'].includes(f.properties.water_label ?? '');
        const spot = nearestOpenWater(ctx, f, sea);
        if (spot) {
          out.push({
            text: f.properties.name!,
            rank: sea ? 1.5 : 2.5,
            population: 0,
            weight: 0,
            style: { size: sea ? 24 : 18, italic: true, spacing: sea ? 3 : 1.5, fill: PALETTE.inkSoft },
            anchor: { type: 'area', x: spot[0], y: spot[1] },
          });
        }
        continue;
      }
      const lineLength = length(points);
      const name = f.properties.name!;
      const size = Math.max(18, Math.min(24, (lineLength / name.length) * 1.5));
      out.push({
        text: name,
        rank: 2.5,
        population: 0,
        weight: lineLength,
        style: { size, italic: true, spacing: size >= 20 ? 3 : 1.5, fill: PALETTE.inkSoft },
        anchor: { type: 'line', points, fallback: pointAlong(points, lineLength / 2).p },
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
    const size = waterArea.get(container) ?? area(container);
    if (!sea && !inlet && size < MIN_NAMED_WATER_AREA) continue;
    out.push({
      text: f.properties.name!,
      rank: sea ? 1.5 : inlet ? 5 : size >= 40000 ? 2.5 : size >= 8000 ? 4.5 : 7,
      population: 0,
      weight: size,
      style: {
        size: sea ? 32 : inlet ? 18 : Math.max(15, Math.min(30, Math.sqrt(Math.min(size, 90000)) / 10)),
        italic: true,
        spacing: sea ? 6 : 2,
        fill: PALETTE.inkSoft,
      },
      anchor: { type: 'area', x, y },
    });
  }

  // An area named after something already named inside it ("Lafayette Reservoir Recreation Area"
  // around Lafayette Reservoir) would only repeat that name, larger; it is left out.
  const anchorPoint = (l: Candidate): Point =>
    l.anchor.type === 'line' ? (l.anchor.fallback ?? pointAlong(l.anchor.points, length(l.anchor.points) / 2).p) : [l.anchor.x, l.anchor.y];
  // Bounds per name, over every piece: tiles cut an area into pieces, and the name it repeats may
  // sit in a different piece from the one being named.
  const namedBounds = new Map<string, Box>();
  for (const f of ctx.osm.namedNatural) {
    const [[x0, y0], [x1, y1]] = proj.path.bounds(f);
    const b = namedBounds.get(f.properties.name!);
    namedBounds.set(f.properties.name!, b
      ? { x0: Math.min(b.x0, x0), y0: Math.min(b.y0, y0), x1: Math.max(b.x1, x1), y1: Math.max(b.y1, y1) }
      : { x0, y0, x1, y1 });
  }
  for (const f of ctx.osm.namedNatural) {
    const a = area(f);
    const c = centroidInside(f);
    if (!c || a < 6000) continue;
    const name = f.properties.name!.toLocaleLowerCase();
    const b = namedBounds.get(f.properties.name!)!;
    const words = ` ${name} `;
    const repeats = out.some((l) => {
      // Whole words only, and a different name: other pieces of this same area carry its own name.
      const text = l.text.trim().toLocaleLowerCase();
      if (!text || text === name || !words.includes(` ${text} `)) return false;
      const [x, y] = anchorPoint(l);
      return x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
    });
    if (repeats) continue;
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

type Attempt = {
  x: number;
  y: number;
  box: Box;
  rotation?: PlacedLabel['rotation'];
  /** Curved names: the baseline, and boxes along it that stand in for the label's footprint. */
  path?: Point[];
  boxes?: Box[];
};

/** The part of a polyline between two distances along it. */
export function slice(points: Point[], from: number, to: number): Point[] {
  const out: Point[] = [pointAlong(points, from).p];
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    walked += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    if (walked > from && walked < to) out.push(points[i]);
    if (walked >= to) break;
  }
  out.push(pointAlong(points, to).p);
  return out;
}

/** Moving-average smoothing; the ends stay put. */
export function smooth(points: Point[], radius: number, passes: number): Point[] {
  let pts = points;
  for (let pass = 0; pass < passes; pass++) {
    pts = pts.map((p, i) => {
      if (i === 0 || i === pts.length - 1) return p;
      const r = Math.min(radius, i, pts.length - 1 - i);
      let x = 0;
      let y = 0;
      for (let k = i - r; k <= i + r; k++) {
        x += pts[k][0];
        y += pts[k][1];
      }
      return [x / (2 * r + 1), y / (2 * r + 1)] as Point;
    });
  }
  return pts;
}

/** Shift every point of a polyline sideways by `offset` (positive: right of travel, i.e. below). */
export function offsetLine(points: Point[], offset: number): Point[] {
  return points.map((p, i) => {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [p[0] - ((b[1] - a[1]) / len) * offset, p[1] + ((b[0] - a[0]) / len) * offset] as Point;
  });
}

/** Largest change of heading (radians) over any stretch of `span` samples. */
function maxBend(points: Point[], span: number): number {
  const heading = (i: number) => Math.atan2(points[i + 1][1] - points[i][1], points[i + 1][0] - points[i][0]);
  let worst = 0;
  for (let i = 0; i + span + 1 < points.length; i++) {
    let turn = Math.abs(heading(i + span) - heading(i));
    if (turn > Math.PI) turn = 2 * Math.PI - turn;
    worst = Math.max(worst, turn);
  }
  return worst;
}

/**
 * Names that bend with a river or ridge, as on old hand-lettered maps. A stretch of the line a
 * little longer than the name is smoothed, oriented to read left to right and offset to one side;
 * stretches that bend too sharply for lettering are skipped. With `clearOf` (a ridge), the
 * lettering is set clear of the symbols along the line and kept off every line in `keepOff`.
 */
function curvedAttempts(
  points: Point[],
  w: number,
  size: number,
  ascent: number,
  descent: number,
  ctx: RenderContext,
  clearOf?: Box,
  keepOff?: Point[][],
): Attempt[] {
  const total = length(points);
  const span = w * 1.25;
  if (total < span) return [];
  const step = Math.max(3, size * 0.3);
  const gap = size * 0.3;
  const half = (ascent + descent) / 2;
  const lift = (ascent - descent) / 2;
  const out: Attempt[] = [];
  for (const [t, side] of [[0.5, 1], [0.5, -1], [0.33, 1], [0.67, -1], [0.33, -1], [0.67, 1], [0.2, 1], [0.8, -1]] as const) {
    const centre = total * t;
    if (centre - span / 2 < 0 || centre + span / 2 > total) continue;
    // A ridge line wiggles more than a river's course, and its name sits further off it, where
    // every wiggle would be magnified: smooth it harder.
    const radius = Math.round((clearOf ? size * 2.5 : size) / step);
    let centreLine = smooth(resample(slice(points, centre - span / 2, centre + span / 2), step), radius, 3);
    if (centreLine.length < 4) continue;
    if (centreLine[centreLine.length - 1][0] < centreLine[0][0]) centreLine = centreLine.reverse();
    // Lettering on a tight bend crowds on one side and splays on the other.
    if (maxBend(centreLine, Math.max(1, Math.round(size / step))) > 0.45) continue;
    if (maxBend(centreLine, centreLine.length - 2) > 1.2) continue;

    // Below the line the baseline sits a full letter height off; above it, just clear of the line.
    // Beside a ridge, the lettering also clears the mountains' reach on that side.
    let clear = gap;
    if (clearOf) {
      const [a, b] = [centreLine[0], centreLine[centreLine.length - 1]];
      const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const nx = -Math.sin(angle) * side;
      const ny = Math.cos(angle) * side;
      clear = Math.max(nx * clearOf.x0, nx * clearOf.x1) + Math.max(ny * clearOf.y0, ny * clearOf.y1) + 2;
    }
    const build = (extra: number) => {
      const baseline = offsetLine(centreLine, side > 0 ? clear + extra + ascent : -(clear + extra + descent));
      const baseLength = length(baseline);
      // Footprint: overlapping squares along the lettered part of the baseline, lifted to mid-height.
      const boxes: Box[] = [];
      for (let d = (baseLength - w) / 2; d <= (baseLength + w) / 2 + 0.01; d += half) {
        const { p, dx, dy } = pointAlong(baseline, Math.min(Math.max(d, 0), baseLength));
        const cx = p[0] + dy * lift;
        const cy = p[1] - dx * lift;
        boxes.push({ x0: cx - half, y0: cy - half, x1: cx + half, y1: cy + half });
      }
      return { baseline, baseLength, boxes };
    };

    let extra = 0;
    let at = build(extra);
    if (clearOf && keepOff) {
      // Where the lettering comes too near any part of the ridge, move it further out, up to the
      // range's own reach again, rather than give up on the spot.
      const shortfall = () => Math.max(0, ...keepOff.flatMap((line) =>
        at.boxes.map((b) => clear + half - distanceToLine((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, line))));
      for (let i = 0; i < 4 && shortfall() > 0.5; i++) {
        extra += shortfall() + 2;
        at = build(extra);
      }
      if (shortfall() > 0.5 || extra > clear) continue;
    }
    const { baseline, baseLength, boxes } = at;
    if (baseLength < w * 1.02) continue;
    if (!baseline.every(([x, y]) => ctx.proj.inside(x, y, size * 0.4))) continue;
    const box = {
      x0: Math.min(...boxes.map((b) => b.x0)),
      y0: Math.min(...boxes.map((b) => b.y0)),
      x1: Math.max(...boxes.map((b) => b.x1)),
      y1: Math.max(...boxes.map((b) => b.y1)),
    };
    out.push({ x: 0, y: 0, box, path: baseline, boxes });
  }
  return out;
}

function attempts(c: Candidate, w: number, ctx: RenderContext): Attempt[] {
  const { size } = c.style;
  const ascent = size * 0.7;
  const descent = size * 0.25;
  const at = (x: number, base: number): Attempt => ({ x, y: base, box: { x0: x, y0: base - ascent, x1: x + w, y1: base + descent } });

  if (c.anchor.type === 'point') {
    const { x, y, gap, box, awayFrom } = c.anchor;
    if (box && awayFrom) {
      // Spots on the side facing `awayFrom` go last, keeping the usual order otherwise.
      const near = (a: Attempt) => {
        const cx = (a.box.x0 + a.box.x1) / 2;
        const cy = (a.box.y0 + a.box.y1) / 2;
        return (cx - x) * (awayFrom[0] - x) + (cy - y) * (awayFrom[1] - y) > 0;
      };
      const all = attempts({ ...c, anchor: { ...c.anchor, awayFrom: undefined } }, w, ctx);
      return [...all.filter((a) => !near(a)), ...all.filter(near)];
    }
    if (box) {
      // Settlement pictures are taller than wide and stand above their point: set the name just
      // clear of the picture on each side, centred on it, then at its corners.
      const g = 3;
      const cx = (box.x0 + box.x1) / 2;
      const midY = (box.y0 + box.y1) / 2 + (ascent - descent) / 2;
      return [
        at(box.x1 + g, midY),
        at(box.x0 - g - w, midY),
        at(cx - w / 2, box.y1 + g + ascent),
        at(cx - w / 2, box.y0 - g - descent),
        at(box.x1 + g, box.y1 + ascent * 0.3),
        at(box.x1 + g, box.y0 + ascent * 0.7),
        at(box.x0 - g - w, box.y1 + ascent * 0.3),
        at(box.x0 - g - w, box.y0 + ascent * 0.7),
      ];
    }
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

  const areaAttempts = (x: number, y: number) => {
    const base = y + (ascent - descent) / 2;
    const s = size * 0.9;
    return [
      [0, 0], [0, -s], [0, s], [-w / 4, 0], [w / 4, 0], [-w / 4, -s], [w / 4, s], [0, 2 * s],
    ].map(([dx, dy]) => at(x - w / 2 + dx, base + dy));
  };
  if (c.anchor.type === 'area') return areaAttempts(c.anchor.x, c.anchor.y);

  const { points, fallback } = c.anchor;
  if (c.anchor.curve) return curvedAttempts(points, w, size, ascent, descent, ctx, c.anchor.clearOf, c.anchor.keepOff);
  const total = length(points);
  if (total < w * 1.15) return fallback ? areaAttempts(fallback[0], fallback[1]) : [];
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
    const hh = (ascent + descent) / 2;
    const hw = w / 2;
    const offset = size * 0.75 * side;
    const cx = mid[0] - Math.sin(angle) * offset;
    const cy = mid[1] + Math.cos(angle) * offset;
    if (!ctx.proj.inside(cx, cy, w / 2)) continue;

    // Axis-aligned bounds of the rotated label rectangle.
    const cos = Math.abs(Math.cos(angle));
    const sin = Math.abs(Math.sin(angle));
    const ex = hw * cos + hh * sin;
    const ey = hw * sin + hh * cos;
    out.push({
      x: cx - hw,
      y: cy + (ascent - descent) / 2,
      box: { x0: cx - ex, y0: cy - ey, x1: cx + ex, y1: cy + ey },
      // A slanted name's bounds take in a wide margin of map around it: the footprint is
      // overlapping squares along the lettering instead, as for curved names.
      boxes: alongBoxes(cx, cy, angle, hw, hh),
      rotation: { angle: (angle * 180) / Math.PI, cx, cy },
    });
  }
  // A crowded lake line can still take its name centred on the lake.
  return fallback ? [...out, ...areaAttempts(fallback[0], fallback[1])] : out;
}

/** Overlapping squares of side 2·hh along a label of half-width hw centred on (cx, cy) at `angle`. */
function alongBoxes(cx: number, cy: number, angle: number, hw: number, hh: number): Box[] {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const boxes: Box[] = [];
  for (let d = -hw + hh; ; d += hh) {
    const t = Math.min(d, hw - hh);
    const x = cx + dx * t;
    const y = cy + dy * t;
    boxes.push({ x0: x - hh, y0: y - hh, x1: x + hh, y1: y + hh });
    if (t >= hw - hh) break;
  }
  return boxes;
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
  landmarks: Landmark[] = [],
): PlacedLabel[] {
  const placed: PlacedLabel[] = [];
  const placedBoxes: Box[] = [...reserved];
  const markBoxes = [...marks.filter((m) => !isDistrict(m)).map(markBox), ...[...peakGlyphs.values()].map((g) => glyphBox(g.kind, g.x, g.y, g.size)), ...landmarks.map(landmarkBox)];
  const usedText = new Set<string>();
  const frame = labelFrame(ctx.proj);
  const maxLabels = maxNames(ctx.detail);

  const scale = nameScale(ctx.detail);
  // The Names limit trims peaks, streams and other names; settlements the Settlements slider chose
  // to draw as pictures are always named, so no picture stands nameless.
  let counted = 0;
  for (const candidate of buildCandidates(ctx, marks, peakGlyphs, landmarks)) {
    if (!candidate.pictured && counted >= maxLabels) continue;
    const c = { ...candidate, style: { ...candidate.style, size: candidate.style.size * scale } };
    const text = c.style.upper ? c.text.toLocaleUpperCase() : c.text;
    if (usedText.has(text)) continue;
    const w = ctx.measure(text, c.style.size, c.style.italic, c.style.spacing);
    const pad = (b: Box): Box => ({ x0: b.x0 - 2, y0: b.y0 - 1, x1: b.x1 + 2, y1: b.y1 + 1 });
    for (const attempt of attempts(c, w, ctx)) {
      if (!inside(pad(attempt.box), frame)) continue;
      const boxes = (attempt.boxes ?? [attempt.box]).map(pad);
      if (boxes.some((box) => placedBoxes.some((b) => boxesOverlap(b, box)))) continue;
      if (boxes.some((box) => markBoxes.some((b) => boxesOverlap(b, box)))) continue;
      placed.push({ text, x: attempt.x, y: attempt.y, style: c.style, rotation: attempt.rotation, path: attempt.path });
      placedBoxes.push(...boxes);
      usedText.add(text);
      if (!c.pictured) counted++;
      for (const box of boxes) ctx.blocked.addBox(box);
      break;
    }
  }
  return placed;
}

/**
 * Rough footprint of a placed name, for later layout that should avoid names. A curved name's box
 * covers its baseline; a rotated one is taken unrotated.
 */
export function labelBox(label: PlacedLabel, measure: RenderContext['measure']): Box {
  const { size, italic, spacing } = label.style;
  if (label.path) {
    const xs = label.path.map((p) => p[0]);
    const ys = label.path.map((p) => p[1]);
    return { x0: Math.min(...xs), y0: Math.min(...ys) - size, x1: Math.max(...xs), y1: Math.max(...ys) + size * 0.3 };
  }
  const w = measure(label.text, size, italic, spacing);
  return { x0: label.x, y0: label.y - size * 0.75, x1: label.x + w, y1: label.y + size * 0.25 };
}

/** Layer 12: real names in IM FELL English with a thin parchment halo. */
export function drawLabels(layer: SVGGElement, labels: PlacedLabel[], id: (name: string) => string): void {
  const defs = el('defs', {}, layer);
  labels.forEach((label, i) => {
    const { size, italic, spacing, fill } = label.style;
    const pathId = id(`label-path-${i}`);
    if (label.path) el('path', { id: pathId, d: polyline(label.path) }, defs);
    const node = el('text', {
      x: label.path ? undefined : n(label.x),
      y: label.path ? undefined : n(label.y),
      'text-anchor': label.path ? 'middle' : undefined,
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
    if (label.path) {
      el('textPath', { href: `#${pathId}`, startOffset: '50%' }, node).textContent = label.text;
    } else {
      node.textContent = label.text;
    }
  });
}
