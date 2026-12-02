import type { FeatureCollection } from 'geojson';

export type Coordinates = { lat: number; lon: number };

export type MapShape =
  | { kind: 'circle'; radiusKm: number }
  | { kind: 'rect'; widthKm: number; heightKm: number };

export type MapRequest = {
  centre: Coordinates;
  shape: MapShape;
  displayName: string;
};

export type Bounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

export type TerrainGrid = {
  width: 256;
  height: 256;
  elevations: Float32Array;
  bounds: Bounds;
};

export type MapData = {
  request: MapRequest;
  bounds: Bounds;
  features: FeatureCollection;
  terrain: TerrainGrid;
  /** OSM has coastline inside the bounds. Absent in bundles cached before it was stored here. */
  hasCoastline?: boolean;
};

export const CANVAS_SIZE = 2048;
export const MAP_INSET = 72;
export const GRID_SIZE = 256;
/**
 * Everything the user sees is in miles; geometry is computed in kilometres. Limits are in miles
 * and stay inside the plan's metric caps (radius ≤ 25 km, so 15 mi ≈ 24.1 km).
 */
export const KM_PER_MILE = 1.609344;
export const toKm = (miles: number) => miles * KM_PER_MILE;
export const toMiles = (km: number) => km / KM_PER_MILE;

export const MIN_RADIUS_MI = 0.5;
export const MAX_RADIUS_MI = 15;
export const DEFAULT_RADIUS_MI = 5;
export const MAX_ABS_LATITUDE = 85;
export const MIN_SIDE_MI = 1;
export const MAX_SIDE_MI = 30;
/** Longest rectangle side may be at most this many times the shortest. */
export const MAX_ASPECT = 3;

/** Half-extents of the requested area in kilometres. */
export function halfExtentsKm(shape: MapShape): { halfW: number; halfH: number } {
  return shape.kind === 'circle'
    ? { halfW: shape.radiusKm, halfH: shape.radiusKm }
    : { halfW: shape.widthKm / 2, halfH: shape.heightKm / 2 };
}

/** Canvas in SVG pixels: 2048 square for circles; longest side 2048 for rectangles. */
export function canvasSize(shape: MapShape): { width: number; height: number } {
  if (shape.kind === 'circle') return { width: CANVAS_SIZE, height: CANVAS_SIZE };
  const { widthKm: w, heightKm: h } = shape;
  return w >= h
    ? { width: CANVAS_SIZE, height: Math.round((CANVAS_SIZE * h) / w) }
    : { width: Math.round((CANVAS_SIZE * w) / h), height: CANVAS_SIZE };
}

/** Miles to at most two decimals, without trailing zeros. */
export const milesText = (km: number) => String(Number(toMiles(km).toFixed(2)));

/** "5 mi" for circles, "12 × 9 mi" for rectangles. */
export function describeShape(shape: MapShape): string {
  return shape.kind === 'circle'
    ? `${milesText(shape.radiusKm)} mi`
    : `${milesText(shape.widthKm)} × ${milesText(shape.heightKm)} mi`;
}

export const FONT_FAMILY = 'IM FELL English';

export const PALETTE = {
  parchment: '#e5d2a2',
  parchmentShadow: '#bda474',
  ink: '#2b2118',
  inkSoft: '#5b4631',
  water: '#aebca9',
  forest: '#68775a',
  highland: '#9a8463',
} as const;

export const ATTRIBUTION =
  'Map data © OpenStreetMap contributors (ODbL) · Elevation: Mapzen/AWS Open Data';

export type ErrorCode =
  | 'address-not-found'
  | 'invalid-input'
  | 'outside-range'
  | 'geocode-rejected'
  | 'overpass-failed'
  | 'terrain-failed'
  | 'render-failed'
  | 'export-failed';

export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  'address-not-found': 'That address could not be found. Try a fuller address or enter coordinates instead.',
  'invalid-input':
    'Please enter a valid latitude (−90 to 90), longitude (−180 to 180), and a radius between 0.5 and 15 miles (or rectangle sides between 1 and 30 miles).',
  'outside-range':
    'That area is outside the supported range. Maps must lie between 85° north and 85° south and must not cross the 180° meridian.',
  'geocode-rejected': 'The address service refused the request. Wait a moment and try again, or enter coordinates.',
  'overpass-failed':
    'Every OpenStreetMap feature server is busy or not responding right now. Please try again in a few minutes, or use a smaller area.',
  'terrain-failed': 'The elevation tiles could not be downloaded. Check your connection and try again.',
  'render-failed': 'Your browser ran out of memory or could not complete a drawing operation. Try a smaller radius.',
  'export-failed': 'The map could not be exported. Try again, or use the other export format.',
};

export class MapError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, detail?: string, options?: { cause?: unknown }) {
    super(detail ?? ERROR_MESSAGES[code], options);
    this.code = code;
    this.name = 'MapError';
  }

  get userMessage(): string {
    return ERROR_MESSAGES[this.code];
  }
}

export type ProgressReporter = (stage: string) => void;
