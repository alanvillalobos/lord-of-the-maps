import { type Classified, type OsmFeature, type PlaceRank, roadClass } from './osm';
import type { MapProjection } from './projection';

/**
 * Detail is a render-time filter: the cached data bundle always holds everything, and each layer's
 * slider decides how much of it is drawn. Changing detail never refetches. Each layer has only as
 * many stops as look different on the map; a stop is its 1-based position.
 */
export const DETAIL_KEYS = ['roads', 'water', 'mountains', 'forests', 'settlements', 'names'] as const;
export type DetailKey = (typeof DETAIL_KEYS)[number];
export type Detail = Record<DetailKey, number> & { railways: boolean };

export type Stop = { name: string; tip: string };
export type Layer = { label: string; stops: Stop[]; standard: number };

export const LAYERS: Record<DetailKey, Layer> = {
  roads: {
    label: 'Roads',
    standard: 2,
    stops: [
      { name: 'Main', tip: 'Highways and main roads.' },
      { name: 'Local', tip: 'Plus local roads.' },
      { name: 'All', tip: 'Plus streets, tracks and paths.' },
    ],
  },
  water: {
    label: 'Water',
    standard: 1,
    stops: [
      { name: 'Rivers & lakes', tip: 'Rivers, lakes and canals.' },
      { name: '+ Streams', tip: 'Plus every stream.' },
    ],
  },
  mountains: {
    label: 'Mountains',
    standard: 2,
    stops: [
      { name: 'Few', tip: 'Only the highest peaks.' },
      { name: 'Ranges', tip: 'Mountain ranges.' },
      { name: 'Many', tip: 'Every peak.' },
    ],
  },
  forests: {
    label: 'Forests & fields',
    standard: 3,
    stops: [
      { name: 'Tint', tip: 'Forests as a green tint.' },
      { name: 'Woods', tip: 'Trees drawn.' },
      { name: 'Woods & fields', tip: 'Plus fields and meadows.' },
    ],
  },
  settlements: {
    label: 'Settlements',
    standard: 2,
    stops: [
      { name: 'Towns', tip: 'Cities and towns.' },
      { name: 'Villages', tip: 'Plus villages and hamlets.' },
      { name: 'All', tip: 'Plus suburbs and neighbourhoods.' },
    ],
  },
  names: {
    label: 'Names',
    standard: 2,
    stops: [
      { name: 'Few', tip: 'Few names, large.' },
      { name: 'Some', tip: 'A balance.' },
      { name: 'Many', tip: 'Many names, small.' },
    ],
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

const ROADS_BY_STOP = [
  ['motorway', 'trunk', 'primary', 'secondary'],
  ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified'],
  ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'track', 'path'],
];

/** Smallest lake or pond drawn, in square SVG pixels. */
const MIN_LAKE_AREA = 400;

const PLACES_BY_STOP: PlaceRank[][] = [
  ['city', 'town', 'village'],
  ['city', 'town', 'village', 'hamlet'],
  ['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood'],
];
/** At the Towns stop only this many villages survive, best-ranked first, so country maps aren't empty. */
const SPARSE_VILLAGES = 5;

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
  const roads = new Set(ROADS_BY_STOP[detail.roads - 1]);
  const keepRoad = (f: OsmFeature) => roads.has(roadClass(f.properties.highway) ?? '');

  const ranks = new Set(PLACES_BY_STOP[detail.settlements - 1]);
  let villages = 0;
  const places = osm.places.filter((p) => {
    if (!ranks.has(p.rank)) return false;
    if (detail.settlements === 1 && p.rank === 'village') return ++villages <= SPARSE_VILLAGES;
    return true;
  });

  return {
    ...osm,
    roads: {
      major: osm.roads.major.filter(keepRoad),
      minor: osm.roads.minor.filter(keepRoad),
      track: osm.roads.track.filter(keepRoad),
    },
    railways: detail.railways ? osm.railways : [],
    // Pieces cut at a tile edge belong to larger water bodies, so they are never dropped by size.
    waterAreas: osm.waterAreas.filter((f) => f.properties.tile_piece === 'yes' || proj.path.area(f) >= MIN_LAKE_AREA),
    waterways: {
      river: osm.waterways.river,
      canal: osm.waterways.canal,
      stream: detail.water >= 2 ? osm.waterways.stream : [],
    },
    forests: osm.forests,
    openLand: showOpenLand(detail)
      ? osm.openLand
      : { meadow: [], farmland: [], heath: [], scrub: [], orchard: [], wetland: [] },
    places,
    peaks: osm.peaks,
    namedNatural: detail.forests >= 2 ? osm.namedNatural : [],
  };
}
