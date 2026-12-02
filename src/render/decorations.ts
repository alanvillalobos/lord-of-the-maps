import { ATTRIBUTION, CANVAS_SIZE, PALETTE } from '../model';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { type Box, el, n, polyline } from './dom';

const MAX_TITLE_WIDTH = 1380;
const TITLE_Y = 64;

export type TitleLayout = { text: string; size: number; width: number; box: Box };

function formatRadius(km: number): string {
  return String(Number(km.toFixed(2)));
}

/** Fit "{place} — {radius} km realm" inside the banner, shrinking then shortening the place name. */
export function layoutTitle(ctx: RenderContext): TitleLayout {
  const { request } = ctx.data;
  const suffix = ` — ${formatRadius(request.radiusKm)} km realm`;
  let parts = request.displayName.split(',').map((s) => s.trim()).filter(Boolean);
  let size = 40;
  const measure = (t: string) => ctx.measure(t, size, false, 1);
  let text = parts.join(', ') + suffix;

  while (measure(text) > MAX_TITLE_WIDTH && size > 28) {
    size -= 2;
  }
  while (measure(text) > MAX_TITLE_WIDTH && parts.length > 1) {
    parts = parts.slice(0, -1);
    text = parts.join(', ') + suffix;
  }
  let base = parts.join(', ');
  while (measure(text) > MAX_TITLE_WIDTH && base.length > 4) {
    base = base.slice(0, -2);
    text = `${base.trimEnd()}…${suffix}`;
  }

  const width = measure(text);
  const half = width / 2 + 56;
  return {
    text,
    size,
    width,
    box: { x0: CANVAS_SIZE / 2 - half - 70, y0: 20, x1: CANVAS_SIZE / 2 + half + 70, y1: TITLE_Y + 48 },
  };
}

function drawTitle(layer: SVGGElement, title: TitleLayout): void {
  const cx = CANVAS_SIZE / 2;
  const half = title.width / 2 + 56;
  const x0 = cx - half;
  const x1 = cx + half;
  const y0 = TITLE_Y - 30;
  const y1 = TITLE_Y + 28;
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
  const text = el('text', {
    x: cx,
    y: n(TITLE_Y + title.size * 0.28 - 4),
    'text-anchor': 'middle',
    'font-size': title.size,
    'letter-spacing': 1,
    fill: PALETTE.ink,
  }, layer);
  text.textContent = title.text;
}

function drawBorder(ctx: RenderContext, layer: SVGGElement): void {
  const noise = ctx.random.fork('border').noise;
  const frame = (inset: number, salt: number): string => {
    const lo = inset;
    const hi = CANVAS_SIZE - inset;
    const pts: Point[] = [];
    const step = 16;
    const jitter = (x: number, y: number) => noise(x * 0.01 + salt, y * 0.01 - salt) * 1.4;
    for (let x = lo; x < hi; x += step) pts.push([x, lo + jitter(x, lo)]);
    for (let y = lo; y < hi; y += step) pts.push([hi + jitter(hi, y), y]);
    for (let x = hi; x > lo; x -= step) pts.push([x, hi + jitter(x, hi)]);
    for (let y = hi; y > lo; y -= step) pts.push([lo + jitter(lo, y), y]);
    return polyline(pts, true);
  };
  el('path', { d: frame(12, 3), fill: 'none', stroke: PALETTE.ink, 'stroke-width': 3.2, 'stroke-linejoin': 'round' }, layer);
  el('path', { d: frame(22, 11), fill: 'none', stroke: PALETTE.ink, 'stroke-width': 1.2, 'stroke-linejoin': 'round' }, layer);
}

function drawRim(ctx: RenderContext, layer: SVGGElement): void {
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
  const options = [0.25, 0.5, 1, 2, 3, 5, 10, 15, 20];
  const maxPx = 340;
  const km = options.filter((k) => k * ctx.proj.pxPerKm <= maxPx).pop() ?? options[0];
  const total = km * ctx.proj.pxPerKm;
  const x0 = 118;
  const y = 1938;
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
  label(x0 + total / 2, fmt(km / 2));
  label(x0 + total, `${fmt(km)} km`);
  const caption = el('text', { x: n(x0 + total / 2), y: y - 14, 'font-size': 21, 'font-style': 'italic', 'text-anchor': 'middle', fill: PALETTE.ink }, layer);
  caption.textContent = 'Scale of Kilometres';
}

function drawCompass(layer: SVGGElement): void {
  const cx = 1866;
  const cy = 1862;
  const R = 112;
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

  const point = (angleDeg: number, len: number, halfWidth: number) => {
    const a = ((angleDeg - 90) * Math.PI) / 180;
    const tip: Point = [cx + Math.cos(a) * len, cy + Math.sin(a) * len];
    const left: Point = [cx + Math.cos(a - Math.PI / 2) * halfWidth, cy + Math.sin(a - Math.PI / 2) * halfWidth];
    const right: Point = [cx + Math.cos(a + Math.PI / 2) * halfWidth, cy + Math.sin(a + Math.PI / 2) * halfWidth];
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
export function drawDecorations(ctx: RenderContext, layer: SVGGElement, title: TitleLayout): void {
  drawRim(ctx, layer);
  drawBorder(ctx, layer);
  drawScaleBar(ctx, layer);
  drawCompass(layer);
  drawTitle(layer, title);
  const attribution = el('text', {
    x: CANVAS_SIZE / 2,
    y: CANVAS_SIZE - 38,
    'font-size': 16,
    'text-anchor': 'middle',
    fill: PALETTE.inkSoft,
  }, layer);
  attribution.textContent = ATTRIBUTION;
}
