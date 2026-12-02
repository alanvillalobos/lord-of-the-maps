import type { Classified, OsmFeature, PlaceRank } from './osm';
import type { MapProjection } from './projection';

/**
 * Detail is a render-time filter: the cached data bundle always holds everything, and each level
 * (1 = sparse … 5 = everything) decides how much of it is drawn. Changing detail never refetches.
 */
export type DetailLevel = 1 | 2 | 3 | 4 | 5;

export const DETAIL_KEYS = ['roads', 'water', 'relief', 'vegetation', 'settlements', 'labels'] as const;
export type DetailKey = (typeof DETAIL_KEYS)[number];
export type Detail = Record<DetailKey, DetailLevel>;

export const DETAIL_LABELS: Record<DetailKey, string> = {
  roads: 'Roads & railways',
  water: 'Rivers & lakes',
  relief: 'Mountains & hills',
  vegetation: 'Forests & fields',
  settlements: 'Settlements & borders',
  labels: 'Names',
};

export const LEVEL_NAMES: Record<DetailLevel, string> = {
  1: 'Sparse',
  2: 'Low',
  3: 'Medium',
  4: 'High',
  5: 'Full',
};

export const MAX_DETAIL: Detail = { roads: 5, water: 5, relief: 5, vegetation: 5, settlements: 5, labels: 5 };
/** Starting point for new visitors. */
export const DEFAULT_DETAIL: Detail = { roads: 3, water: 3, relief: 3, vegetation: 3, settlements: 3, labels: 3 };

export function toLevel(value: unknown): DetailLevel {
  const n = Math.round(Number(value));
  return (Number.isFinite(n) ? Math.min(5, Math.max(1, n)) : 5) as DetailLevel;
}

// ---------------------------------------------------------------------------------------------
// Per-layer rules

const ROADS_BY_LEVEL: Record<DetailLevel, string[]> = {
  5: ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'track', 'path'],
  4: ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'track'],
  3: ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified'],
  2: ['motorway', 'trunk', 'primary', 'secondary'],
  1: ['motorway', 'trunk', 'primary'],
};

/** Smallest lake drawn, in square SVG pixels. */
const MIN_LAKE_AREA: Record<DetailLevel, number> = { 5: 0, 4: 0, 3: 400, 2: 2500, 1: 10000 };

const PLACES_BY_LEVEL: Record<DetailLevel, PlaceRank[]> = {
  5: ['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood'],
  4: ['city', 'town', 'village', 'hamlet', 'suburb'],
  3: ['city', 'town', 'village', 'hamlet'],
  2: ['city', 'town', 'village'],
  1: ['city', 'town', 'village'],
};
/** At the sparsest level only this many villages survive, best-ranked first. */
const SPARSE_VILLAGES = 5;

/** Highest administrative level whose outline is drawn (0 = none). */
const MAX_ADMIN_LEVEL: Record<DetailLevel, number> = { 5: 10, 4: 9, 3: 8, 2: 6, 1: 0 };

export const MAX_LABELS: Record<DetailLevel, number> = { 5: 80, 4: 60, 3: 40, 2: 25, 1: 12 };
/** Fewer names leave room for larger ones: every label is scaled by this factor. */
export const LABEL_SCALE: Record<DetailLevel, number> = { 5: 1, 4: 1.12, 3: 1.25, 2: 1.42, 1: 1.6 };

/** Poisson spacing for tree symbols in px; null means no trees, only the wash. */
export const TREE_SPACING: Record<DetailLevel, number | null> = { 5: 18, 4: 24, 3: 32, 2: 46, 1: null };
export const showOpenLand = (level: DetailLevel) => level >= 3;

export type ReliefParams = {
  mountainSpacing: number;
  hillSpacing: number;
  maxHills: number;
  /** Fill broad massifs beyond the ridge chains. */
  fillMassifs: boolean;
};

export const RELIEF_PARAMS: Record<DetailLevel, ReliefParams> = {
  5: { mountainSpacing: 34, hillSpacing: 24, maxHills: 700, fillMassifs: true },
  4: { mountainSpacing: 40, hillSpacing: 30, maxHills: 350, fillMassifs: true },
  3: { mountainSpacing: 50, hillSpacing: 38, maxHills: 160, fillMassifs: true },
  2: { mountainSpacing: 64, hillSpacing: 50, maxHills: 0, fillMassifs: true },
  1: { mountainSpacing: 90, hillSpacing: 60, maxHills: 0, fillMassifs: false },
};

/** Filter the classified OSM layers down to the requested detail. */
export function applyDetail(osm: Classified, detail: Detail, proj: MapProjection): Classified {
  const roads = new Set(ROADS_BY_LEVEL[detail.roads]);
  const keepRoad = (f: OsmFeature) => roads.has(f.properties.highway ?? '');

  const minLake = MIN_LAKE_AREA[detail.water];
  const keepStream = (f: OsmFeature) =>
    detail.water >= 5 || (detail.water === 4 && (Boolean(f.properties.name) || proj.path.measure(f) >= 200));

  const ranks = new Set(PLACES_BY_LEVEL[detail.settlements]);
  let villages = 0;
  const places = osm.places.filter((p) => {
    if (!ranks.has(p.rank)) return false;
    if (detail.settlements === 1 && p.rank === 'village') return ++villages <= SPARSE_VILLAGES;
    return true;
  });
  const maxAdmin = MAX_ADMIN_LEVEL[detail.settlements];

  return {
    ...osm,
    roads: {
      major: osm.roads.major.filter(keepRoad),
      minor: osm.roads.minor.filter(keepRoad),
      track: osm.roads.track.filter(keepRoad),
    },
    railways: detail.roads >= 2 ? osm.railways : [],
    waterAreas: minLake ? osm.waterAreas.filter((f) => proj.path.area(f) >= minLake) : osm.waterAreas,
    waterways: {
      river: osm.waterways.river,
      canal: detail.water >= 3 ? osm.waterways.canal : [],
      stream: detail.water >= 4 ? osm.waterways.stream.filter(keepStream) : [],
    },
    forests: osm.forests,
    openLand: showOpenLand(detail.vegetation)
      ? osm.openLand
      : { meadow: [], grass: [], farmland: [], heath: [], scrub: [], orchard: [], wetland: [] },
    places,
    boundaries: osm.boundaries.filter((f) => {
      const level = Number.parseInt(f.properties.admin_level ?? '', 10);
      return Number.isFinite(level) && level <= maxAdmin;
    }),
    peaks: osm.peaks,
    namedNatural: detail.vegetation >= 2 ? osm.namedNatural : [],
  };
}
