import { ATTRIBUTION, KM_PER_MILE, PALETTE, describeShape, formatCoordinates } from '../model';
import type { Place } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, el, n, polyline } from './dom';

const TITLE_Y = 64;

export type TitleLayout = { title: string; subtitle: string; size: number; subSize: number; width: number; box: Box };

/** Where the compass and scale bar sit; shared by drawing and by the label/symbol reservations. */
function layout(ctx: RenderContext) {
  const { width: W, height: H } = ctx.proj;
  const pxPerMile = ctx.proj.pxPerKm * KM_PER_MILE;
  const options = [0.25, 0.5, 1, 2, 3, 5, 10, 15, 20, 25];
  const maxPx = Math.min(340, W * 0.28);
  const scaleMiles = options.filter((m) => m * pxPerMile <= maxPx).pop() ?? options[0];
  return {
    compass: { cx: W - 182, cy: H - 186, R: 112 },
    scale: { x0: 118, y: H - 110, miles: scaleMiles, total: scaleMiles * pxPerMile },
  };
}

/**
 * The credit line along the bottom margin: small and faint, so it stays out of the way, but always
 * on the map, since exports are shared without the page's own credits. Shrunk to fit narrow maps.
 */
const CREDIT_SIZE = 12;
function attributionLayout(ctx: RenderContext) {
  const size = Math.min(CREDIT_SIZE, (CREDIT_SIZE * (ctx.proj.width - 120)) / ctx.measure(ATTRIBUTION, CREDIT_SIZE));
  return { size, y: ctx.proj.height - 38, width: ctx.measure(ATTRIBUTION, size) };
}

/** Areas that labels, symbols and signposts leave free for the compass, scale bar and credits. */
export function decorationBoxes(ctx: RenderContext): Box[] {
  const { compass, scale } = layout(ctx);
  const { width: W, height: H } = ctx.proj;
  const credit = attributionLayout(ctx);
  return [
    { x0: compass.cx - compass.R - 16, y0: compass.cy - compass.R - 52, x1: W, y1: H },
    { x0: 0, y0: scale.y - 60, x1: scale.x0 + scale.total + 50, y1: H },
    { x0: (W - credit.width) / 2 - 10, y0: credit.y - credit.size - 6, x1: (W + credit.width) / 2 + 10, y1: H },
  ];
}

/** Settlement ranks that can name a map given only coordinates, most important first. */
const NAMING_RANKS: Place['rank'][] = ['city', 'town', 'village', 'hamlet'];

/**
 * For a map given by coordinates: the settlement that best names it, weighing importance against
 * distance from the centre (a town at the centre beats a city at the rim). Null on empty land.
 */
function namingSettlement(ctx: RenderContext, places: Place[]): string | null {
  const [cx, cy] = ctx.proj.centre;
  const reach = Math.min(ctx.proj.width, ctx.proj.height) / 2;
  let best: { name: string; score: number } | null = null;
  for (const place of places) {
    const rank = NAMING_RANKS.indexOf(place.rank);
    if (rank < 0 || !place.name) continue;
    const [x, y] = ctx.proj.path.centroid(place.feature);
    if (!Number.isFinite(x) || !ctx.proj.inside(x, y)) continue;
    const score = rank + 1.5 * (Math.hypot(x - cx, y - cy) / reach);
    if (!best || score < best.score) best = { name: place.name, score };
  }
  return best?.name ?? null;
}

/** The banner's two lines: the place's name, and where it lies with the realm's extent. */
function titleLines(ctx: RenderContext, places: Place[]): { title: string; subtitle: string[] } {
  const { request } = ctx.data;
  const extent = describeShape(request.shape);
  const place = request.place;
  switch (place.kind) {
    case 'coordinates': {
      const settlement = namingSettlement(ctx, places);
      return {
        title: settlement ? `The Lands about ${settlement}` : 'Uncharted Lands',
        subtitle: [formatCoordinates(request.centre), extent],
      };
    }
    case 'postcode':
      return { title: place.title, subtitle: [`Postcode ${place.postcode}`, place.region, extent] };
    default:
      return { title: place.title, subtitle: [place.region, extent] };
  }
}

/**
 * The title banner: the place's name large, and an italic line beneath giving where it lies and
 * the realm's extent. The name shrinks, then shortens, to fit; the subtitle drops its middle parts
 * before the extent.
 */
export function layoutTitle(ctx: RenderContext, places: Place[]): TitleLayout {
  const maxWidth = Math.min(1380, ctx.proj.width - 320);
  const cx = ctx.proj.width / 2;
  const lines = titleLines(ctx, places);

  let size = 42;
  const measureTitle = (t: string) => ctx.measure(t, size, false, 1);
  while (measureTitle(lines.title) > maxWidth && size > 30) size -= 2;
  let title = lines.title;
  while (measureTitle(title) > maxWidth && title.length > 4) title = `${title.slice(0, -2).trimEnd()}…`;

  const subSize = 21;
  const measureSub = (t: string) => ctx.measure(t, subSize, true, 0.5);
  let parts = lines.subtitle.filter(Boolean);
  const join = (p: string[]) => p.join(' · ');
  while (measureSub(join(parts)) > maxWidth && parts.length > 1) parts = [...parts.slice(0, -2), parts[parts.length - 1]];
  const subtitle = join(parts);

  const width = Math.max(measureTitle(title), measureSub(subtitle));
  const half = width / 2 + 56;
  return {
    title,
    subtitle,
    size,
    subSize,
    width,
    box: { x0: cx - half - 70, y0: 20, x1: cx + half + 70, y1: TITLE_Y + 72 },
  };
}

function drawTitle(ctx: RenderContext, layer: SVGGElement, title: TitleLayout): void {
  const cx = ctx.proj.width / 2;
  const half = title.width / 2 + 56;
  const x0 = cx - half;
  const x1 = cx + half;
  const y0 = TITLE_Y - 34;
  const y1 = TITLE_Y + 54;
  const tail = 64;
  const drop = 16;

  const tailStyle = { fill: PALETTE.parchmentShadow, stroke: PALETTE.ink, 'stroke-width': 2, 'stroke-linejoin': 'round' };
  for (const dir of [-1, 1]) {
    const edge = dir < 0 ? x0 : x1;
    const inner = edge - dir * 26;
    const outer = edge + dir * tail;
    const notch = edge + dir * (tail - 22);
    el('path', {
      ...tailStyle,
      d: polyline([[inner, y0 + drop], [outer, y0 + drop], [notch, (y0 + y1) / 2 + drop], [outer, y1 + drop], [inner, y1 + drop]], true),
    }, layer);
    // The fold where the ribbon turns behind the panel.
    el('path', { ...tailStyle, fill: PALETTE.inkSoft, d: polyline([[edge, y1], [inner, y1 + drop], [inner, y1]], true) }, layer);
  }
  el('path', {
    d: `M${n(x0)},${n(y0)}Q${n(cx)},${n(y0 - 10)} ${n(x1)},${n(y0)}L${n(x1)},${n(y1)}Q${n(cx)},${n(y1 - 10)} ${n(x0)},${n(y1)}Z`,
    fill: PALETTE.parchment,
    stroke: PALETTE.ink,
    'stroke-width': 2.4,
    'stroke-linejoin': 'round',
  }, layer);
  el('path', {
    d: `M${n(x0 + 8)},${n(y0 + 7)}Q${n(cx)},${n(y0 - 3)} ${n(x1 - 8)},${n(y0 + 7)}M${n(x0 + 8)},${n(y1 - 7)}Q${n(cx)},${n(y1 - 17)} ${n(x1 - 8)},${n(y1 - 7)}`,
    fill: 'none',
    stroke: PALETTE.inkSoft,
    'stroke-width': 0.9,
  }, layer);
  const name = el('text', {
    x: cx,
    y: n(TITLE_Y + title.size * 0.28 - 6),
    'text-anchor': 'middle',
    'font-size': title.size,
    'letter-spacing': 1,
    fill: PALETTE.ink,
  }, layer);
  name.textContent = title.title;
  const sub = el('text', {
    x: cx,
    y: n(TITLE_Y + 33),
    'text-anchor': 'middle',
    'font-size': title.subSize,
    'font-style': 'italic',
    'letter-spacing': 0.5,
    fill: PALETTE.inkSoft,
  }, layer);
  sub.textContent = title.subtitle;
}

function drawBorder(ctx: RenderContext, layer: SVGGElement): void {
  const noise = ctx.random.fork('border').noise;
  const { width: W, height: H } = ctx.proj;
  const frame = (inset: number, salt: number): string => {
    const lo = inset;
    const right = W - inset;
    const bottom = H - inset;
    const pts: Point[] = [];
    const step = 16;
    const jitter = (x: number, y: number) => noise(x * 0.01 + salt, y * 0.01 - salt) * 1.4;
    for (let x = lo; x < right; x += step) pts.push([x, lo + jitter(x, lo)]);
    for (let y = lo; y < bottom; y += step) pts.push([right + jitter(right, y), y]);
    for (let x = right; x > lo; x -= step) pts.push([x, bottom + jitter(x, bottom)]);
    for (let y = bottom; y > lo; y -= step) pts.push([lo + jitter(lo, y), y]);
    return polyline(pts, true);
  };
  el('path', { d: frame(12, 3), fill: 'none', stroke: PALETTE.ink, 'stroke-width': 3.2, 'stroke-linejoin': 'round' }, layer);
  el('path', { d: frame(22, 11), fill: 'none', stroke: PALETTE.ink, 'stroke-width': 1.2, 'stroke-linejoin': 'round' }, layer);
}

/** Rectangular maps: a double neatline with alternating graduations, like an engraved survey sheet. */
function drawNeatline(ctx: RenderContext, layer: SVGGElement): void {
  const { x0, y0, x1, y1 } = ctx.proj.frame;
  const gap = 8;
  el('rect', { x: n(x0), y: n(y0), width: n(x1 - x0), height: n(y1 - y0), fill: 'none', stroke: PALETTE.ink, 'stroke-width': 2.6 }, layer);
  el('rect', {
    x: n(x0 - gap), y: n(y0 - gap), width: n(x1 - x0 + 2 * gap), height: n(y1 - y0 + 2 * gap),
    fill: 'none', stroke: PALETTE.ink, 'stroke-width': 1.1,
  }, layer);
  // Fill every other graduation between the two lines, one mile each where that is wide enough.
  const step = Math.max(24, ctx.proj.pxPerKm * KM_PER_MILE);
  let d = '';
  const horizontal = (y: number) => {
    for (let x = x0, i = 0; x < x1; x += step, i++) {
      if (i % 2 === 0) d += `M${n(x)},${n(y)}h${n(Math.min(step, x1 - x))}v${gap}h${n(-Math.min(step, x1 - x))}Z`;
    }
  };
  const vertical = (x: number) => {
    for (let y = y0, i = 0; y < y1; y += step, i++) {
      if (i % 2 === 0) d += `M${n(x)},${n(y)}v${n(Math.min(step, y1 - y))}h${gap}v${n(-Math.min(step, y1 - y))}Z`;
    }
  };
  horizontal(y0 - gap);
  horizontal(y1);
  vertical(x0 - gap);
  vertical(x1);
  el('path', { d, fill: PALETTE.ink }, layer);
}

function drawRim(ctx: RenderContext, layer: SVGGElement): void {
  if (ctx.proj.shape === 'rect') {
    drawNeatline(ctx, layer);
    return;
  }
  const [cx, cy] = ctx.proj.centre;
  const r = ctx.proj.radius;
  el('circle', { cx: n(cx), cy: n(cy), r: n(r), fill: 'none', stroke: PALETTE.ink, 'stroke-width': 2.6 }, layer);
  el('circle', { cx: n(cx), cy: n(cy), r: n(r + 8), fill: 'none', stroke: PALETTE.ink, 'stroke-width': 1.1 }, layer);
  let ticks = '';
  for (let deg = 0; deg < 360; deg += 2.5) {
    const a = (deg * Math.PI) / 180;
    const outer = deg % 10 === 0 ? r + 8 : r + 4.5;
    ticks += `M${n(cx + Math.cos(a) * r)},${n(cy + Math.sin(a) * r)}L${n(cx + Math.cos(a) * outer)},${n(cy + Math.sin(a) * outer)}`;
  }
  el('path', { d: ticks, stroke: PALETTE.ink, 'stroke-width': 0.9, fill: 'none' }, layer);
}

function drawScaleBar(ctx: RenderContext, layer: SVGGElement): void {
  const { x0, y, miles, total } = layout(ctx).scale;
  if (ctx.proj.shape === 'rect') {
    // Over the map, the scale needs its own parchment cartouche.
    el('rect', {
      x: n(x0 - 26), y: n(y - 46), width: n(total + 64), height: 96, rx: 4,
      fill: PALETTE.parchment, 'fill-opacity': 0.88, stroke: PALETTE.ink, 'stroke-width': 1.2,
    }, layer);
  }
  const segments = 4;
  const seg = total / segments;
  for (let i = 0; i < segments; i++) {
    el('rect', {
      x: n(x0 + i * seg),
      y: y,
      width: n(seg),
      height: 9,
      fill: i % 2 === 0 ? PALETTE.ink : PALETTE.parchment,
      stroke: PALETTE.ink,
      'stroke-width': 1.2,
    }, layer);
  }
  const label = (x: number, text: string, anchor = 'middle') => {
    const t = el('text', { x: n(x), y: y + 32, 'font-size': 18, 'text-anchor': anchor, fill: PALETTE.ink }, layer);
    t.textContent = text;
  };
  const fmt = (v: number) => String(Number(v.toFixed(2)));
  label(x0, '0');
  label(x0 + total / 2, fmt(miles / 2));
  label(x0 + total, `${fmt(miles)} ${miles === 1 ? 'mile' : 'miles'}`);
  const caption = el('text', { x: n(x0 + total / 2), y: y - 14, 'font-size': 21, 'font-style': 'italic', 'text-anchor': 'middle', fill: PALETTE.ink }, layer);
  caption.textContent = 'Scale of Miles';
}

function drawCompass(ctx: RenderContext, layer: SVGGElement): void {
  const { cx, cy, R } = layout(ctx).compass;
  const g = el('g', {}, layer);

  el('circle', { cx, cy, r: n(R * 0.74), fill: PALETTE.parchment, 'fill-opacity': 0.6, stroke: PALETTE.ink, 'stroke-width': 1.6 }, g);
  el('circle', { cx, cy, r: n(R * 0.66), fill: 'none', stroke: PALETTE.ink, 'stroke-width': 0.9 }, g);
  let ticks = '';
  for (let k = 0; k < 64; k++) {
    const a = (k / 64) * Math.PI * 2;
    const inner = k % 4 === 0 ? R * 0.62 : R * 0.66;
    ticks += `M${n(cx + Math.cos(a) * inner)},${n(cy + Math.sin(a) * inner)}L${n(cx + Math.cos(a) * R * 0.74)},${n(cy + Math.sin(a) * R * 0.74)}`;
  }
  el('path', { d: ticks, stroke: PALETTE.ink, 'stroke-width': 0.8 }, g);

  // Each point is a kite: centre, two shoulders, tip. The shoulders sit on the bisectors 45° to
  // either side, so neighbouring points share an edge instead of overlapping at the hub.
  const point = (angleDeg: number, len: number, halfWidth: number) => {
    const a = ((angleDeg - 90) * Math.PI) / 180;
    const tip: Point = [cx + Math.cos(a) * len, cy + Math.sin(a) * len];
    const s = halfWidth * Math.SQRT2;
    const left: Point = [cx + Math.cos(a - Math.PI / 4) * s, cy + Math.sin(a - Math.PI / 4) * s];
    const right: Point = [cx + Math.cos(a + Math.PI / 4) * s, cy + Math.sin(a + Math.PI / 4) * s];
    const centre: Point = [cx, cy];
    el('path', { d: polyline([centre, left, tip], true), fill: PALETTE.parchment, stroke: PALETTE.ink, 'stroke-width': 1.3, 'stroke-linejoin': 'round' }, g);
    el('path', { d: polyline([centre, tip, right], true), fill: PALETTE.ink, stroke: PALETTE.ink, 'stroke-width': 1.3, 'stroke-linejoin': 'round' }, g);
  };
  for (const deg of [45, 135, 225, 315]) point(deg, R * 0.6, R * 0.1);
  for (const deg of [0, 90, 180, 270]) point(deg, R, R * 0.14);
  el('circle', { cx, cy, r: 5, fill: PALETTE.parchment, stroke: PALETTE.ink, 'stroke-width': 1.5 }, g);

  const north = el('text', { x: cx, y: n(cy - R - 10), 'font-size': 34, 'text-anchor': 'middle', fill: PALETTE.ink }, g);
  north.textContent = 'N';
}

/** Layer 13: border, map rim, title, scale, compass and attribution. */
/** The map's furniture that needs no placement: rim, border, scale bar and compass. */
export function drawFrame(ctx: RenderContext, layer: SVGGElement): void {
  drawRim(ctx, layer);
  drawBorder(ctx, layer);
  drawScaleBar(ctx, layer);
  drawCompass(ctx, layer);
}

/** The title cartouche and the data credit, once names have been placed around the title. */
export function drawTitleAndCredit(ctx: RenderContext, layer: SVGGElement, title: TitleLayout): void {
  drawTitle(ctx, layer, title);
  const credit = attributionLayout(ctx);
  const attribution = el('text', {
    x: n(ctx.proj.width / 2),
    y: credit.y,
    'font-size': n(credit.size),
    'text-anchor': 'middle',
    fill: PALETTE.inkLight,
  }, layer);
  attribution.textContent = ATTRIBUTION;
}
