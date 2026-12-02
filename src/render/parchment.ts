import { CANVAS_SIZE, PALETTE } from '../model';
import type { RenderContext } from './context';
import { el } from './dom';

/** Layer 1: parchment, fibrous texture and vignette. */
export function drawParchment(ctx: RenderContext, layer: SVGGElement): void {
  const seed = Math.floor(ctx.random.fork('parchment').rng() * 1000);
  const textureId = ctx.id('parchment-texture');
  const stainId = ctx.id('parchment-stains');
  const vignetteId = ctx.id('vignette');

  const texture = el('filter', { id: textureId, x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' }, ctx.defs);
  el('feTurbulence', { type: 'fractalNoise', baseFrequency: '0.9 0.35', numOctaves: 3, seed, result: 'grain' }, texture);
  el('feColorMatrix', {
    in: 'grain',
    type: 'matrix',
    // Brown ink colour, alpha driven by the noise's red channel.
    values: '0 0 0 0 0.36  0 0 0 0 0.27  0 0 0 0 0.19  0.9 0 0 0 -0.35',
  }, texture);

  const stains = el('filter', { id: stainId, x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' }, ctx.defs);
  el('feTurbulence', { type: 'fractalNoise', baseFrequency: 0.0035, numOctaves: 4, seed: seed + 7, result: 'clouds' }, stains);
  el('feColorMatrix', {
    in: 'clouds',
    type: 'matrix',
    values: '0 0 0 0 0.74  0 0 0 0 0.64  0 0 0 0 0.45  1.6 0 0 0 -0.62',
  }, stains);

  const vignette = el('radialGradient', { id: vignetteId, cx: '50%', cy: '50%', r: '72%' }, ctx.defs);
  el('stop', { offset: '55%', 'stop-color': PALETTE.parchmentShadow, 'stop-opacity': 0 }, vignette);
  el('stop', { offset: '88%', 'stop-color': PALETTE.parchmentShadow, 'stop-opacity': 0.55 }, vignette);
  el('stop', { offset: '100%', 'stop-color': PALETTE.inkSoft, 'stop-opacity': 0.55 }, vignette);

  const full = { x: 0, y: 0, width: CANVAS_SIZE, height: CANVAS_SIZE };
  el('rect', { ...full, fill: PALETTE.parchment }, layer);
  el('rect', { ...full, fill: '#fff', filter: `url(#${stainId})`, opacity: 0.55 }, layer);
  el('rect', { ...full, fill: '#fff', filter: `url(#${textureId})`, opacity: 0.16 }, layer);
  el('rect', { ...full, fill: `url(#${vignetteId})` }, layer);
}
