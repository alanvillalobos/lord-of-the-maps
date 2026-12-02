import { seedString } from '../input';
import { CANVAS_SIZE, FONT_FAMILY, MapError, type MapData } from '../model';
import { classify } from '../osm';
import { createProjection } from '../projection';
import type { RenderContext } from './context';
import { drawDecorations, layoutTitle } from './decorations';
import { SVG_NS, el } from './dom';
import { LABEL_FRAME, drawLabels, placeLabels } from './labels';
import { Mask, SpacingIndex } from './mask';
import { drawParchment } from './parchment';
import { createRandom } from './random';
import { drawRoutes, drawBoundaries } from './routes';
import { drawSettlements, placeSettlements } from './settlements';
import { analyseTerrain, drawElevationBands, drawRelief, placeRelief } from './terrain';
import { drawForestWash, drawOpenLand, drawTrees } from './vegetation';
import { drawWaterAreas, drawWaterways, waterMaskPaths } from './water';

export type Measure = RenderContext['measure'];

const LAYER_NAMES = [
  'parchment',
  'elevation',
  'land-use',
  'forest-wash',
  'water',
  'waterways',
  'boundaries',
  'routes',
  'relief',
  'trees',
  'settlements',
  'labels',
  'decorations',
] as const;

/** Areas outside the circle that labels must leave free for the compass and scale bar. */
const RESERVED = [
  { x0: 1730, y0: 1700, x1: 2048, y1: 2048 },
  { x0: 0, y0: 1880, x1: 500, y1: 2048 },
];

let renderCount = 0;

export type RenderStats = { labels: number; relief: number; settlements: number };

/** Compose the complete map as a detached SVG element. */
export function renderMap(data: MapData, measure: Measure): { svg: SVGSVGElement; stats: RenderStats } {
  try {
    return compose(data, measure);
  } catch (cause) {
    if (cause instanceof MapError) throw cause;
    throw new MapError('render-failed', cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

function compose(data: MapData, measure: Measure): { svg: SVGSVGElement; stats: RenderStats } {
  const prefix = `fm${++renderCount}-`;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('xmlns', SVG_NS);
  svg.setAttribute('viewBox', `0 0 ${CANVAS_SIZE} ${CANVAS_SIZE}`);
  svg.setAttribute('width', String(CANVAS_SIZE));
  svg.setAttribute('height', String(CANVAS_SIZE));
  svg.setAttribute('font-family', `'${FONT_FAMILY}', serif`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Fantasy map of ${data.request.displayName}`);
  const defs = el('defs', {}, svg);

  const ctx: RenderContext = {
    data,
    proj: createProjection(data),
    osm: classify(data.features),
    random: createRandom(seedString(data.request.centre, data.request.radiusKm)),
    defs,
    id: (name) => prefix + name,
    blocked: new Mask(),
    relief: new SpacingIndex(),
    measure,
  };

  // Circular geographic clip for layers 2–11; rectangular frame clip for labels.
  const geoClip = ctx.id('geo-clip');
  el('circle', { cx: ctx.proj.centre[0], cy: ctx.proj.centre[1], r: ctx.proj.radius }, el('clipPath', { id: geoClip }, defs));
  const frameClip = ctx.id('frame-clip');
  el('rect', {
    x: LABEL_FRAME.x0,
    y: LABEL_FRAME.y0,
    width: LABEL_FRAME.x1 - LABEL_FRAME.x0,
    height: LABEL_FRAME.y1 - LABEL_FRAME.y0,
  }, el('clipPath', { id: frameClip }, defs));

  const layers = {} as Record<(typeof LAYER_NAMES)[number], SVGGElement>;
  let geoGroup: SVGGElement | null = null;
  LAYER_NAMES.forEach((name, index) => {
    const order = index + 1;
    let parent: Element = svg;
    if (order >= 2 && order <= 11) {
      geoGroup ??= el('g', { 'clip-path': `url(#${geoClip})` }, svg);
      parent = geoGroup;
    }
    layers[name] = el('g', { id: ctx.id(`layer-${name}`), 'data-layer': name }, parent);
  });
  layers.labels.setAttribute('clip-path', `url(#${frameClip})`);

  drawParchment(ctx, layers.parchment);

  const terrain = analyseTerrain(ctx);
  ctx.blocked.paint(waterMaskPaths(ctx, terrain.sea));

  drawElevationBands(ctx, layers.elevation, terrain);
  drawOpenLand(ctx, layers['land-use']);
  const forestPath = drawForestWash(ctx, layers['forest-wash']);
  drawWaterAreas(ctx, layers.water, terrain.sea);
  drawWaterways(ctx, layers.waterways);
  drawBoundaries(ctx, layers.boundaries);
  drawRoutes(ctx, layers.routes);

  // Placement order: settlements, then labels, then relief and trees avoid both.
  const marks = placeSettlements(ctx);
  const title = layoutTitle(ctx);
  const labels = placeLabels(ctx, marks, [title.box, ...RESERVED]);
  const relief = placeRelief(ctx, terrain);

  drawRelief(ctx, layers.relief, relief);
  drawTrees(ctx, layers.trees, forestPath);
  drawSettlements(layers.settlements, marks);
  drawLabels(layers.labels, labels);
  drawDecorations(ctx, layers.decorations, title);

  return { svg, stats: { labels: labels.length, relief: relief.length, settlements: marks.length } };
}
