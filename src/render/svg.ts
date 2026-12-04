import { type Detail, MAX_DETAIL, applyDetail } from '../detail';
import { seedString } from '../input';
import { FONT_FAMILY, MapError, type MapData } from '../model';
import { classify } from '../osm';
import { createProjection } from '../projection';
import type { RenderContext } from './context';
import { decorationBoxes, drawFrame, drawTitleAndCredit, layoutTitle } from './decorations';
import { SVG_NS, el } from './dom';
import { drawLabels, labelBox, labelFrame, placeLabels } from './labels';
import { drawLandmarks, landmarkBox, landmarkName, needsName, placeLandmarks } from './landmarks';
import { drawMetropolis, findMetropolis, layoutMetropolis } from './metropolis';
import { Mask, SpacingIndex } from './mask';
import { drawSignposts, placeSignposts } from './signposts';
import { drawParchment } from './parchment';
import { createRandom } from './random';
import { drawRoutes } from './routes';
import { drawSettlements, homeBox, isDistrict, markBox, placeSettlements } from './settlements';
import { drawRelief, glyphBox, placePeaks, placeRidges } from './relief';
import { drawForestWash, drawOpenLand, drawTrees } from './vegetation';
import { drawWaterAreas, drawWaterways, waterMaskPaths } from './water';

export type Measure = RenderContext['measure'];

const LAYER_NAMES = [
  'parchment',
  'land-use',
  'forest-wash',
  'water',
  'waterways',
  'routes',
  'relief',
  'trees',
  'settlements',
  // Names sit above the border and frame, so those spilling past the map's edge stay readable.
  // They never collide with the title, compass or scale, which are reserved during placement.
  'decorations',
  'labels',
] as const;

let renderCount = 0;

/** Drawing choices that need no new data: the map redraws from what it already has. */
export type RenderOptions = {
  winter?: boolean;
  /** Arrows to larger towns and cities beyond the edge; on unless turned off. */
  signposts?: boolean;
};

export type RenderStats = { labels: number; relief: number; settlements: number; landmarks: number };

/** Compose the complete map as a detached SVG element. */
export function renderMap(
  data: MapData,
  measure: Measure,
  detail: Detail = MAX_DETAIL,
  options: RenderOptions = {},
): { svg: SVGSVGElement; stats: RenderStats } {
  const steps = renderSteps(data, measure, detail, options);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * A point between stages of rendering: the stage about to run, named as a progress line such as
 * "Following the ridges…", and the map so far, whose layers fill in as the stages run. `blank`
 * until the parchment is down, so there is nothing yet worth showing.
 */
export type RenderStage = { label: string; svg: SVGSVGElement; blank: boolean };

/**
 * The same as `renderMap`, but in stages: before each one it hands `onStage` the stage and waits on
 * `pause`, so the page can show the stage's name, and the map so far if it shows the SVG, and repaint
 * between stages instead of freezing for the whole render. The SVG is the same element every stage.
 */
export async function renderMapInStages(
  data: MapData,
  measure: Measure,
  detail: Detail,
  options: RenderOptions,
  onStage: (stage: RenderStage) => void,
  pause: () => Promise<void>,
): Promise<{ svg: SVGSVGElement; stats: RenderStats }> {
  const steps = renderSteps(data, measure, detail, options);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    onStage(step.value);
    await pause();
  }
}

type RenderSteps = Generator<RenderStage, { svg: SVGSVGElement; stats: RenderStats }, void>;

function* renderSteps(data: MapData, measure: Measure, detail: Detail, options: RenderOptions): RenderSteps {
  try {
    return yield* compose(data, measure, detail, options);
  } catch (cause) {
    if (cause instanceof MapError) throw cause;
    throw new MapError('render-failed', cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

function* compose(data: MapData, measure: Measure, detail: Detail, options: RenderOptions): RenderSteps {
  const prefix = `fm${++renderCount}-`;
  const proj = createProjection(data);
  const { width, height } = proj;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('xmlns', SVG_NS);
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('font-family', `'${FONT_FAMILY}', serif`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Fantasy map of ${data.request.displayName}`);
  const defs = el('defs', {}, svg);
  let blank = true;
  const stage = (label: string): RenderStage => ({ label, svg, blank });

  yield stage('Sorting the surveyors’ notes…');
  const classified = classify(data.features);

  const ctx: RenderContext = {
    data,
    proj,
    osm: applyDetail(classified, detail, proj),
    detail,
    winter: options.winter ?? false,
    random: createRandom(seedString(data.request.centre, data.request.shape)),
    defs,
    id: (name) => prefix + name,
    blocked: new Mask(width, height),
    water: new Mask(width, height),
    relief: new SpacingIndex(),
    measure,
  };

  // A map inside a great city letters the city across the map instead of marking its point.
  const metropolis = findMetropolis(ctx);
  if (metropolis) ctx.osm = { ...ctx.osm, places: ctx.osm.places.filter((p) => p !== metropolis.place) };

  // Geographic clip (circle or rectangle) for layers 2–11; rectangular frame clip for labels.
  const geoClip = ctx.id('geo-clip');
  const geoClipPath = el('clipPath', { id: geoClip }, defs);
  if (proj.shape === 'circle') {
    el('circle', { cx: proj.centre[0], cy: proj.centre[1], r: proj.radius }, geoClipPath);
  } else {
    const f = proj.frame;
    el('rect', { x: f.x0, y: f.y0, width: f.x1 - f.x0, height: f.y1 - f.y0 }, geoClipPath);
  }
  const frame = labelFrame(proj);
  const frameClip = ctx.id('frame-clip');
  el('rect', {
    x: frame.x0,
    y: frame.y0,
    width: frame.x1 - frame.x0,
    height: frame.y1 - frame.y0,
  }, el('clipPath', { id: frameClip }, defs));

  const layers = {} as Record<(typeof LAYER_NAMES)[number], SVGGElement>;
  let geoGroup: SVGGElement | null = null;
  const unclipped = new Set(['parchment', 'labels', 'decorations']);
  LAYER_NAMES.forEach((name) => {
    let parent: Element = svg;
    if (!unclipped.has(name)) {
      geoGroup ??= el('g', { 'clip-path': `url(#${geoClip})` }, svg);
      parent = geoGroup;
    }
    layers[name] = el('g', { id: ctx.id(`layer-${name}`), 'data-layer': name }, parent);
  });
  layers.labels.setAttribute('clip-path', `url(#${frameClip})`);

  // A faint pen tremor on every inked line: smooth noise displaces water, rivers and roads by
  // about a pixel, so they waver like hand drawing instead of sitting on perfect vector curves.
  const penId = ctx.id('pen');
  const pen = el('filter', { id: penId, filterUnits: 'userSpaceOnUse', x: 0, y: 0, width, height }, defs);
  el('feTurbulence', { type: 'fractalNoise', baseFrequency: 0.03, numOctaves: 2, seed: 7, result: 'tremor' }, pen);
  el('feDisplacementMap', { in: 'SourceGraphic', in2: 'tremor', scale: 3.2, xChannelSelector: 'R', yChannelSelector: 'G' }, pen);
  for (const name of ['water', 'waterways', 'routes'] as const) layers[name].setAttribute('filter', `url(#${penId})`);

  yield stage('Stretching the parchment…');
  drawParchment(ctx, layers.parchment);
  blank = false;

  // The frame goes in early, so a map drawn live has its border, compass and scale from the
  // start; it sits in the top layer, so it still ends up above everything drawn after it.
  yield stage('Ruling the border, compass and scale…');
  drawFrame(ctx, layers.decorations);

  const waterPaths = waterMaskPaths(ctx);
  ctx.blocked.paint(waterPaths);
  ctx.water.paint(waterPaths);

  yield stage('Washing in fields and forests…');
  drawOpenLand(ctx, layers['land-use']);
  const forestPath = drawForestWash(ctx, layers['forest-wash']);
  yield stage('Filling lakes and seas…');
  drawWaterAreas(ctx, layers.water);
  yield stage('Tracing the rivers…');
  drawWaterways(ctx, layers.waterways);
  yield stage('Laying the roads…');
  drawRoutes(ctx, layers.routes);

  // Placement order: settlements, then peaks, then names (clear of both), then ridge mountains and
  // trees in the space that is left.
  yield stage('Founding the settlements…');
  const marks = placeSettlements(ctx);
  // The home mark at the centre keeps names, mountains and trees clear of it.
  // (When a settlement stands at the centre, its mark already covers the home.)
  const home = marks.some((m) => m.home) ? null : homeBox(ctx);
  if (home) ctx.blocked.addBox(home);
  yield stage('Raising castles, halls and inns…');
  const landmarks = placeLandmarks(ctx, [...marks.filter((m) => !isDistrict(m)).map(markBox), ...(home ? [home] : [])]);
  yield stage('Finding the peaks…');
  const peaks = placePeaks(ctx);
  yield stage('Placing the names…');
  const title = layoutTitle(ctx, classified.places);
  const reserved = [title.box, ...decorationBoxes(ctx), ...(home ? [home] : [])];
  // Arrows toward larger towns and cities beyond the edge, placed before names so names avoid them.
  const signposts = options.signposts === false ? [] : placeSignposts(ctx, classified.places, reserved);
  for (const s of signposts) reserved.push(...s.boxes);
  const labels = placeLabels(ctx, marks, peaks, reserved, landmarks);
  // A hamlet whose name found no room is left out rather than drawn as a nameless cottage; so is a
  // school or inn, which without its name is only a house.
  const named = new Set(labels.map((l) => l.text));
  const drawn = marks.filter((m) => m.place.rank !== 'hamlet' || m.home || named.has(m.place.name));
  const shownLandmarks = landmarks.filter((l) => !needsName(l.kind) || named.has(landmarkName(l) ?? ''));
  // On rectangular maps the compass and scale sit over the land; keep symbols out from under them.
  for (const box of reserved) ctx.blocked.addBox(box);
  yield stage('Following the ridges…');
  const relief = [...peaks.values(), ...placeRidges(ctx, peaks)];
  for (const g of relief) ctx.blocked.addBox(glyphBox(g.kind, g.x, g.y, g.size));
  const metropolisLabel = metropolis && layoutMetropolis(ctx, metropolis, [
    ...drawn.filter((m) => !isDistrict(m)).map(markBox),
    ...shownLandmarks.map(landmarkBox),
    ...labels.map((l) => labelBox(l, measure)),
    ...relief.map((g) => glyphBox(g.kind, g.x, g.y, g.size)),
  ], relief);

  yield stage('Raising hills and mountains…');
  drawRelief(ctx, layers.relief, relief);
  yield stage('Planting the trees…');
  drawTrees(ctx, layers.trees, forestPath, relief);
  // Beneath the settlement pictures and every other name.
  yield stage('Lettering towns and names…');
  if (metropolisLabel) drawMetropolis(layers.settlements, metropolisLabel);
  drawLandmarks(layers.settlements, shownLandmarks);
  drawSettlements(ctx, layers.settlements, drawn);
  drawLabels(layers.labels, labels, ctx.id);
  yield stage('Lettering the title…');
  drawTitleAndCredit(ctx, layers.decorations, title);
  drawSignposts(layers.decorations, signposts);

  return { svg, stats: { labels: labels.length, relief: relief.length, settlements: drawn.length, landmarks: shownLandmarks.length } };
}
