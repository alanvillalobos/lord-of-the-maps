import { type Classified, type OsmFeature, type PlaceRank, isStronghold, roadClass } from './osm';
import type { MapProjection } from './projection';

/**
 * Detail is a render-time filter: the cached data bundle always holds everything, and each layer's
 * slider decides how much of it is drawn. Changing detail never refetches. Each layer has only as
 * many stops as look different on the map; a stop is its 1-based position.
 */
export const DETAIL_KEYS = ['roads', 'water', 'mountains', 'forests', 'settlements', 'names'] as const;
export type DetailKey = (typeof DETAIL_KEYS)[number];
export type Detail = Record<DetailKey, number> & { railways: boolean };

/** `stops` are the names shown beside the slider, left to right. */
export type Layer = { label: string; stops: string[]; standard: number };

export const LAYERS: Record<DetailKey, Layer> = {
  roads: {
    label: 'Roads',
    standard: 2,
    stops: ['Highroads', 'Roads', 'Lanes', 'Trails'],
  },
  water: {
    label: 'Water',
    standard: 2,
    stops: ['Rivers & lakes', 'Streams & ponds', 'Brooks'],
  },
  mountains: {
    label: 'Mountains',
    standard: 2,
    stops: ['Summits', 'Ranges', 'Most peaks'],
  },
  forests: {
    label: 'Forests & fields',
    standard: 3,
    stops: ['Woodland', 'Trees', 'Fields & meadows'],
  },
  settlements: {
    label: 'Settlements',
    standard: 2,
    stops: ['Cities', 'Towns & villages', 'Quarters'],
  },
  names: {
    label: 'Names',
    standard: 2,
    stops: ['Few', 'Some', 'Many'],
  },
};

export type Preset = 'sparse' | 'standard' | 'full';
export const PRESET_NAMES: Record<Preset, string> = { sparse: 'Sparse', standard: 'Standard', full: 'Full' };

/** Sparse: every slider at its first stop, no railways. Full: every slider at its last stop. */
export function presetDetail(preset: Preset): Detail {
  const level = (key: DetailKey) =>
    preset === 'sparse' ? 1 : preset === 'full' ? LAYERS[key].stops.length : LAYERS[key].standard;
  return {
    ...(Object.fromEntries(DETAIL_KEYS.map((k) => [k, level(k)])) as Record<DetailKey, number>),
    railways: preset !== 'sparse',
  };
}

export const DEFAULT_DETAIL = presetDetail('standard');
export const MAX_DETAIL = presetDetail('full');

/** A layer's stop from any value, clamped to its range; the standard stop when unreadable. */
export function toStop(key: DetailKey, value: unknown): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && String(value).trim() !== '' ? Math.min(LAYERS[key].stops.length, Math.max(1, n)) : LAYERS[key].standard;
}

// ---------------------------------------------------------------------------------------------
// Per-layer rules

/** Road classes from most to least important, as the tiles name them. */
const ROAD_ORDER = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'track', 'path'];

/**
 * Each stop adds one of the four ways roads are drawn (src/render/routes.ts): `upTo` is how far
 * down `ROAD_ORDER` it may reach. The first two stops also have an ink budget, total road length in
 * map-widths (length over the square root of the map's area): on a dense map they stop at the last
 * whole class that fits, so London at 15 miles shows motorways and trunk roads as its highroads
 * rather than every A and B road. Measured on real maps, the full classes run to about 4 map-widths
 * in the countryside, 10 for Cambridge and 63 for London. A floor keeps the first stop from coming
 * out nearly empty: it goes on past the budget until it has about what a country map shows, so
 * central London, with barely any trunk road, still draws its primary roads.
 */
const ROAD_STOPS = [
  { upTo: 'secondary', budget: 12, atLeast: 'trunk', floor: 3 },
  { upTo: 'unclassified', budget: 30 },
  { upTo: 'residential' },
  { upTo: 'path' },
];

/** Total drawn length of each road class, in map-widths, per data bundle and projection. */
const roadLengths = new WeakMap<Classified, WeakMap<MapProjection, Map<string, number>>>();

function lengthsOf(osm: Classified, proj: MapProjection): Map<string, number> {
  let byProj = roadLengths.get(osm);
  if (!byProj) roadLengths.set(osm, (byProj = new WeakMap()));
  let lengths = byProj.get(proj);
  if (!lengths) {
    const { x0, y0, x1, y1 } = proj.frame;
    const width = proj.shape === 'circle' ? Math.sqrt(Math.PI) * proj.radius : Math.sqrt((x1 - x0) * (y1 - y0));
    lengths = new Map();
    for (const f of Object.values(osm.roads).flat()) {
      const cls = roadClass(f.properties.highway) ?? '';
      lengths.set(cls, (lengths.get(cls) ?? 0) + proj.path.measure(f) / width);
    }
    byProj.set(proj, lengths);
  }
  return lengths;
}

/** The road classes drawn at a stop: the stop's classes, trimmed to its ink budget on dense maps. */
function roadsAt(stop: number, osm: Classified, proj: MapProjection): Set<string> {
  const lengths = lengthsOf(osm, proj);
  let from = 0;
  let total = 0;
  let count = 0;
  for (let s = 0; s < stop; s++) {
    const { upTo, budget, atLeast, floor = 0 } = ROAD_STOPS[s];
    const end = ROAD_ORDER.indexOf(upTo) + 1;
    // A stop always adds a class with some road in it, so each step on the slider shows something new.
    let added = false;
    for (let i = from; i < end; i++) {
      const more = lengths.get(ROAD_ORDER[i]) ?? 0;
      const required = (atLeast && i <= ROAD_ORDER.indexOf(atLeast)) || total < floor || (!added && more > 0 && s > 0);
      if (budget !== undefined && total + more > budget && !required) break;
      total += more;
      count = i + 1;
      added ||= more > 0;
    }
    from = count;
  }
  return new Set(ROAD_ORDER.slice(0, count));
}

/** Smallest lake drawn at the Rivers & lakes stop, and smallest pond from Streams & ponds on, in square SVG pixels. */
const MIN_LAKE_AREA = 2500;
const MIN_POND_AREA = 400;
/** At the Streams & ponds stop, an unnamed stream is drawn only if at least this long, in px. */
const MIN_BROOK_LENGTH = 200;

/** Cities only; then every pictured place; then the names of districts (suburbs, neighbourhoods). */
const PLACES_BY_STOP: PlaceRank[][] = [
  ['city'],
  ['city', 'town', 'village', 'hamlet'],
  ['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood'],
];

const MAX_NAMES = [15, 40, 80];
/** Fewer names leave room for larger ones: every label is scaled by this factor. */
const NAME_SCALE = [1.5, 1.25, 1];

export const maxNames = (detail: Detail) => MAX_NAMES[detail.names - 1];
export const nameScale = (detail: Detail) => NAME_SCALE[detail.names - 1];

/** Poisson spacing for tree symbols in px; null means no trees, only the tint. */
export const treeSpacing = (detail: Detail): number | null => (detail.forests >= 2 ? 15 : null);
/** Field, meadow, heath, scrub, orchard and reed marks, lone trees and roadside poplars. */
export const showOpenLand = (detail: Detail) => detail.forests >= 3;

/**
 * Minimum distance in px between mountain symbols. Peaks are placed highest first, so tighter
 * spacing admits lesser summits and denser ridge chains.
 */
export const mountainSpacing = (detail: Detail) => [115, 64, 44][detail.mountains - 1];

/** Filter the classified OSM layers down to the requested detail. */
export function applyDetail(osm: Classified, detail: Detail, proj: MapProjection): Classified {
  const roads = roadsAt(detail.roads, osm, proj);
  const keepRoad = (f: OsmFeature) => roads.has(roadClass(f.properties.highway) ?? '');

  const ranks = new Set(PLACES_BY_STOP[detail.settlements - 1]);
  const places = osm.places.filter((p) => ranks.has(p.rank));

  return {
    ...osm,
    roads: {
      major: osm.roads.major.filter(keepRoad),
      minor: osm.roads.minor.filter(keepRoad),
      street: osm.roads.street.filter(keepRoad),
      track: osm.roads.track.filter(keepRoad),
    },
    railways: detail.railways ? osm.railways : [],
    // Pieces cut at a tile edge belong to larger water bodies, so they are never dropped by size.
    waterAreas: osm.waterAreas.filter(
      (f) => f.properties.tile_piece === 'yes' || proj.path.area(f) >= (detail.water >= 2 ? MIN_POND_AREA : MIN_LAKE_AREA),
    ),
    waterways: {
      river: osm.waterways.river,
      canal: osm.waterways.canal,
      stream:
        detail.water >= 3
          ? osm.waterways.stream
          : detail.water === 2
            ? osm.waterways.stream.filter((f) => Boolean(f.properties.name) || proj.path.measure(f) >= MIN_BROOK_LENGTH)
            : [],
    },
    forests: osm.forests,
    openLand: showOpenLand(detail)
      ? osm.openLand
      : { meadow: [], farmland: [], heath: [], scrub: [], orchard: [], wetland: [] },
    places,
    peaks: osm.peaks,
    namedNatural: detail.forests >= 2 ? osm.namedNatural : [],
    // Castles and ruins are rare enough to draw at every stop; other landmarks from Towns & villages on.
    landmarks: osm.landmarks.filter((f) => detail.settlements >= 2 || isStronghold(f.properties.landmark)),
  };
}
