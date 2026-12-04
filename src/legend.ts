import { geoMercator, geoPath } from 'd3-geo';
import { MAX_DETAIL } from './detail';
import { FONT_FAMILY, type MapData } from './model';
import { LANDMARK_KINDS, type LandmarkKind, classify, type OsmFeature } from './osm';
import type { MapProjection, Point } from './projection';
import type { RenderContext } from './render/context';
import { el } from './render/dom';
import { Mask, SpacingIndex } from './render/mask';
import { createRandom, hashString, mulberry32 } from './render/random';
import { drawPeak, drawRelief, type PeakShape } from './render/relief';
import { drawRoutes } from './render/routes';
import { LANDMARK_RADIUS, drawLandmarks } from './render/landmarks';
import { ICON_RADIUS, drawHome, drawSettlementIcon, type SettlementIcon } from './render/settlements';
import { renderMap } from './render/svg';
import { drawForestWash, drawOpenLand, drawTreeGlyph, type TreeKind } from './render/vegetation';
import { drawWaterAreas, drawWaterways, waterMaskPaths } from './render/water';
import './styles.css';
import './legend.css';

type Tags = OsmFeature['properties'];

/** Author the fixtures as small drawings, then give the renderer geographic coordinates. */
function features(coordinate: (p: Point) => Point) {
  return {
    area(properties: Tags, points: Point[]): OsmFeature {
      const ring = points.map(coordinate);
      return { type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } };
    },
    line(properties: Tags, points: Point[]): OsmFeature {
      return { type: 'Feature', properties, geometry: { type: 'LineString', coordinates: points.map(coordinate) } };
    },
    point(properties: Tags, p: Point): OsmFeature {
      return { type: 'Feature', properties, geometry: { type: 'Point', coordinates: coordinate(p) } };
    },
  };
}

const map = features(([x, y]) => [(x - 50) * 0.003, (50 - y) * 0.002]);
const sampleMap: MapData = {
  request: {
    centre: { lon: 0, lat: 0 },
    shape: { kind: 'rect', widthKm: 33.396, heightKm: 22.264 },
    displayName: 'Alder Vale',
    place: { kind: 'place', title: 'Alder Vale', region: 'The North March' },
    pinpoint: true,
  },
  bounds: { north: 0.1, south: -0.1, west: -0.15, east: 0.15 },
  tileZoom: 14,
  features: {
    type: 'FeatureCollection',
    features: [
      map.area({ natural: 'wood', name: 'Tarnwood' }, [[23, 25], [42, 22], [53, 33], [46, 50], [27, 54], [17, 44]]),
      map.area({ natural: 'water' }, [[60, 29], [74, 27], [86, 36], [84, 46], [73, 51], [65, 45], [59, 37]]),
      map.point({ name: 'Silver Tarn', water_label: 'lake' }, [73, 38]),
      map.line({ waterway: 'river', name: 'River Alder' }, [[0, 69], [13, 63], [21, 64], [30, 53], [39, 54], [50, 46], [58, 47], [64, 43]]),
      map.line({ waterway: 'stream' }, [[33, 17], [30, 26], [32, 35], [28, 41], [30, 53]]),
      map.line({ highway: 'primary' }, [[2, 75], [19, 73], [31, 68], [48, 61], [65, 63], [87, 69], [100, 62]]),
      map.line({ highway: 'path' }, [[48, 61], [49, 54], [50, 50], [57, 55], [65, 63]]),
      map.line({ highway: 'tertiary' }, [[87, 69], [89, 58], [91, 47], [95, 36], [100, 31]]),
      // Alderwick's streets: one each way out of town, a lane round its west side and a back street.
      map.line({ highway: 'residential' }, [[19, 72.8], [18.7, 69.5], [19.3, 66.5]]),
      map.line({ highway: 'residential' }, [[19, 72.9], [19.5, 76], [19.2, 78]]),
      map.line({ highway: 'residential' }, [[13.5, 73.7], [13.2, 70.6], [15.2, 67.9], [18.8, 67.5]]),
      map.line({ highway: 'residential' }, [[19.4, 75.6], [23.5, 75.2], [27.5, 74]]),
      map.line({ railway: 'rail' }, [[3, 82], [32, 79], [49, 75], [67, 74], [88, 79], [100, 74]]),
      map.area({ landuse: 'farmland' }, [[55, 65], [63, 65], [74, 69], [69, 73], [56, 74]]),
      map.area({ landuse: 'orchard' }, [[72, 67], [80, 69], [82, 74], [70, 73]]),
      map.area({ landuse: 'meadow' }, [[29, 56], [40, 54], [51, 52], [49, 59], [37, 64], [27, 67]]),
      map.area({ natural: 'wetland' }, [[61, 44], [68, 48], [74, 51], [68, 57], [58, 53]]),
      map.point({ natural: 'peak', name: 'The High Horn', ele: '1210' }, [21, 16]),
      map.point({ natural: 'peak', name: 'Wren Crag', ele: '810' }, [35, 15]),
      map.point({ natural: 'peak', name: 'Low Fell', ele: '260' }, [48, 22]),
      map.line({ natural: 'ridge' }, [[14, 20], [22, 15], [29, 17], [35, 15], [43, 19]]),
      map.point({ place: 'city', name: 'Alderwick', population: '100' }, [19, 72]),
      map.point({ place: 'town', name: 'Fordham', population: '94' }, [48, 61]),
      map.point({ place: 'village', name: 'Tarn End', population: '87' }, [87, 69]),
      map.point({ place: 'hamlet', name: 'Little Ash', population: '82' }, [50, 50]),
      // Off the map and grander than Alderwick, so the sample shows signpost arrows to them.
      map.point({ place: 'city', name: 'Kingsbridge', population: '120', beyond: 'yes' }, [140, 5]),
      map.point({ place: 'city', name: 'Porthaven', population: '110', beyond: 'yes' }, [40, 135]),
    ],
  },
};

const width = 180;
const height = 84;
const projection = geoMercator().scale(1000).translate([width / 2, height / 2]);
const proj: MapProjection = {
  projection,
  path: geoPath(projection).digits(1),
  project: (lon, lat) => projection([lon, lat])!,
  width,
  height,
  shape: 'rect',
  centre: [width / 2, height / 2],
  radius: height / 2,
  frame: { x0: 0, y0: 0, x1: width, y1: height },
  pxPerKm: 1,
  onTileEdge: () => false,
  inside: (x, y, margin = 0) => x >= margin && y >= margin && x <= width - margin && y <= height - margin,
};
const sample = features((p) => projection.invert!(p)!);
const region: Point[] = [[17, 24], [71, 14], [145, 18], [164, 43], [145, 68], [61, 69], [23, 59]];
const course: Point[] = [[22, 51], [52, 40], [78, 43], [109, 30], [137, 37], [159, 28]];
const element = (id: string) => document.getElementById(id)!;
const rng = (label: string) => mulberry32(hashString(label));

const canvas = document.createElement('canvas').getContext('2d')!;
const measure: RenderContext['measure'] = (text, size, italic = false, spacing = 0) => {
  canvas.font = `${italic ? 'italic ' : ''}${size}px "${FONT_FAMILY}"`;
  return canvas.measureText(text).width + spacing * text.length;
};

let nextId = 0;
function specimen(parent: Element, label: string, viewBox = `0 0 ${width} ${height}`) {
  const svg = el('svg', { viewBox, role: 'img', 'aria-label': label }, parent);
  const defs = el('defs', {}, svg);
  const layer = el('g', {}, svg);
  const prefix = `specimen-${++nextId}-`;
  return { defs, layer, id: (name: string) => prefix + name };
}

function card(container: string, label: string) {
  const figure = document.createElement('figure');
  element(container).append(figure);
  const drawing = specimen(figure, label);
  const caption = document.createElement('figcaption');
  caption.textContent = label;
  figure.append(caption);
  return drawing;
}

function context(defs: SVGDefsElement, id: RenderContext['id'], data: OsmFeature[], winter = false): RenderContext {
  return {
    data: sampleMap, proj, defs, id, winter, measure,
    osm: classify({ type: 'FeatureCollection', features: data }),
    detail: MAX_DETAIL,
    blocked: new Mask(width, height),
    water: new Mask(width, height),
    relief: new SpacingIndex(),
    random: createRandom('legend'),
  };
}

const TREE_LABELS: Record<TreeKind, string> = {
  oak: 'Oak', maple: 'Maple', pine: 'Pine', willow: 'Willow', birch: 'Birch', poplar: 'Poplar',
};

function trees(): void {
  const table = element('tree-specimens') as HTMLTableSectionElement;
  const species = Object.keys(TREE_LABELS) as TreeKind[];
  for (const kind of [...species, 'orchard'] as const) {
    const name = kind === 'orchard' ? 'Orchard tree' : TREE_LABELS[kind];
    const row = table.insertRow();
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.textContent = name;
    row.append(heading);
    for (const winter of [false, true]) {
      const { layer, defs, id } = specimen(row.insertCell(), `${name}, ${winter ? 'winter' : 'summer'}`, '0 10 180 61');
      if (kind === 'orchard') {
        const orchard = sample.area({ landuse: 'orchard' }, [[22, 30], [158, 30], [158, 66], [22, 66]]);
        drawOpenLand(context(defs, id, [orchard], winter), layer);
      } else {
        [0.82, 1.08, 0.96].forEach((scale, i) => {
          drawTreeGlyph(layer, kind, 40 + 50 * i, 62, 13 * scale, rng(`tree:${kind}:${i}`), winter);
        });
      }
    }
  }
}

/** Settlement pictures from grandest to humblest; which a place gets depends on the map's scale too. */
function settlements(): void {
  const icons: Record<SettlementIcon, [string, number]> = {
    walledCity: ['Large city', ICON_RADIUS.walledCity],
    hillCity: ['City', ICON_RADIUS.hillCity],
    walledTown: ['Walled town', ICON_RADIUS.walledTown],
    marketTown: ['Small town', ICON_RADIUS.marketTown],
    chapel: ['Village', ICON_RADIUS.chapel],
    cottages: ['Hamlet', ICON_RADIUS.cottages],
    watchtower: ['Lookout', ICON_RADIUS.watchtower],
    cottage: ['Farmstead', ICON_RADIUS.cottage],
  };
  for (const icon of Object.keys(icons) as (keyof typeof icons)[]) {
    const [name, radius] = icons[icon];
    drawSettlementIcon(card('settlement-specimens', name).layer, icon, 90, 49, radius, rng(`place:${icon}`));
  }
  drawHome(card('settlement-specimens', 'Home').layer, 90, 46, rng('home'));
}

function landmarks(): void {
  const names: Record<LandmarkKind, string> = {
    castle: 'Castle', ruins: 'Ruins', hall: 'Town hall', inn: 'Inn', school: 'School',
    steeple: 'Place of worship', barrows: 'Cemetery',
  };
  for (const kind of LANDMARK_KINDS) {
    drawLandmarks(card('landmark-specimens', names[kind]).layer, [{ kind, x: 90, y: 49, radius: LANDMARK_RADIUS[kind] }]);
  }
}

function relief(): void {
  const peaks: Record<PeakShape, string> = {
    spire: 'Spire', jagged: 'Jagged crest', twin: 'Twin summit', crag: 'Crag', dome: 'Rounded dome',
  };
  for (const shape of Object.keys(peaks) as PeakShape[]) {
    const drawing = card('relief-specimens', peaks[shape]);
    drawPeak(drawing, drawing.layer, 90, 65, 60, 48, 2, rng(`peak:${shape}`), 1.8, shape);
  }
  const hills = card('relief-specimens', 'Hills');
  drawRelief(context(hills.defs, hills.id, []), hills.layer, [
    { kind: 'hill', x: 68, y: 48, size: 32, seed: 0.24 },
    { kind: 'hill', x: 107, y: 58, size: 27, seed: 0.66 },
  ]);
  const range = card('relief-specimens', 'Mountain range');
  drawRelief(context(range.defs, range.id, []), range.layer, [
    { kind: 'mountain', x: 53, y: 43, size: 32, seed: 0.4 },
    { kind: 'mountain', x: 93, y: 48, size: 54, seed: 0.83 },
    { kind: 'mountain', x: 121, y: 56, size: 35, seed: 0.1 },
  ]);
}

function land(): void {
  const swatches: [string, Tags][] = [
    ['Meadow', { landuse: 'meadow' }], ['Heath', { natural: 'heath' }],
    ['Scrub', { natural: 'scrub' }], ['Wetland', { natural: 'wetland' }],
    ['Farmland', { landuse: 'farmland' }],
  ];
  for (const [label, tags] of swatches) {
    const { defs, layer, id } = card('land-specimens', label);
    drawOpenLand(context(defs, id, [sample.area(tags, region)]), layer);
  }
  const { defs, layer, id } = card('land-specimens', 'Forest wash');
  drawForestWash(context(defs, id, [sample.area({ natural: 'wood' }, region)]), layer);
}

/** A rough oval, for ponds. */
const blob = (cx: number, cy: number, rx: number, ry: number): Point[] =>
  Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2;
    const k = 1 + 0.12 * Math.sin(i * 2.3);
    return [cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k];
  });

function water(): void {
  const areas: [string, OsmFeature[]][] = [
    ['Lake', [sample.area({ natural: 'water' }, region)]],
    ['Narrow lake', [sample.area({ natural: 'water' }, [[20, 54], [50, 42], [85, 40], [120, 30], [160, 25], [161, 33], [122, 39], [87, 49], [52, 51], [22, 62]])]],
    ['Ponds', [
      sample.area({ natural: 'water' }, blob(62, 44, 22, 13)),
      sample.area({ natural: 'water' }, blob(122, 38, 12, 8)),
      sample.area({ natural: 'water' }, blob(110, 60, 7, 5)),
    ]],
    ['Coastline', [sample.area({ natural: 'water', water: 'ocean' }, [[22, 84], [33, 57], [56, 50], [85, 19], [123, 28], [151, 5], [189, -4], [189, 87]])]],
    ['Drain', [sample.area({ natural: 'water' }, [[19, 53], [59, 41], [87, 42], [118, 32], [158, 29], [158, 30.6], [118, 33.6], [87, 43.6], [59, 42.6], [19, 54.6]])]],
  ];
  for (const [label, features] of areas) {
    const { defs, layer, id } = card('water-specimens', label);
    const ctx = context(defs, id, features);
    ctx.water.paint(waterMaskPaths(ctx));
    drawWaterAreas(ctx, layer);
  }
  for (const way of ['river', 'canal', 'stream']) {
    const { defs, layer, id } = card('water-specimens', way[0].toUpperCase() + way.slice(1));
    drawWaterways(context(defs, id, [sample.line({ waterway: way }, course)]), layer);
  }
}

function routes(): void {
  const ways: [string, Tags][] = [
    ['Highroad', { highway: 'primary' }], ['Road', { highway: 'tertiary' }],
    ['Lane', { highway: 'residential' }], ['Trail', { highway: 'track' }], ['Railway', { railway: 'rail' }],
  ];
  for (const [label, tags] of ways) {
    const { defs, layer, id } = card('route-specimens', label);
    const ctx = context(defs, id, [sample.line(tags, course)]);
    // A short railway that ends inside the map is dropped as a station spur, so let the sample's
    // ends count as running on off the card.
    if (tags.railway) ctx.proj = { ...proj, inside: () => false };
    drawRoutes(ctx, layer);
  }
}

async function renderGallery(): Promise<void> {
  trees();
  settlements();
  landmarks();
  relief();
  land();
  water();
  routes();
  // Give the same typeface that the map uses time to load before fitting its labels.
  await Promise.allSettled([
    document.fonts.load(`16px "${FONT_FAMILY}"`),
    document.fonts.load(`italic 16px "${FONT_FAMILY}"`),
  ]);
  element('composition').append(renderMap(sampleMap, measure, MAX_DETAIL).svg);
}

void renderGallery().catch((error: unknown) => {
  const status = element('gallery-error');
  status.textContent = `Could not finish drawing the gallery. ${error instanceof Error ? error.message : String(error)}`;
  status.hidden = false;
});
