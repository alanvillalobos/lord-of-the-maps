import type { FeatureCollection } from 'geojson';

export type Coordinates = { lat: number; lon: number };

export type MapShape =
  | { kind: 'circle'; radiusKm: number }
  | { kind: 'rect'; widthKm: number; heightKm: number };

/**
 * How the location was given, with the names the title banner is built from. `title` is the
 * place's own name; `region` the wider area it lies in (town and state, or state and country).
 */
export type PlaceName =
  | { kind: 'address'; title: string; region: string }
  | { kind: 'place'; title: string; region: string; island?: Bounds }
  | { kind: 'postcode'; title: string; region: string; postcode: string }
  | { kind: 'coordinates' };

export type MapRequest = {
  centre: Coordinates;
  shape: MapShape;
  displayName: string;
  /** Names for the title banner. */
  place: PlaceName;
  /** Whether to draw a home at the original location. */
  pinpoint?: boolean;
  /** The location entered by the user, which can differ from the chart center after panning. */
  homeLocation?: Coordinates;
};

export type Bounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

export type MapData = {
  request: MapRequest;
  bounds: Bounds;
  features: FeatureCollection;
  /** Zoom of the vector tiles the features came from; tile edges are where shapes were cut. */
  tileZoom: number;
};

export const CANVAS_SIZE = 2048;
export const MAP_INSET = 72;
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

/** Zoom by half a mile in radius or along the rectangle's longer side. */
export function zoomShape(shape: MapShape, direction: -1 | 1): MapShape | undefined {
  const step = direction * 0.5;
  if (shape.kind === 'circle') {
    const radius = Number((toMiles(shape.radiusKm) + step).toFixed(12));
    if (radius >= MIN_RADIUS_MI && radius <= MAX_RADIUS_MI) return { kind: 'circle', radiusKm: toKm(radius) };
    return;
  }
  const longest = Math.max(shape.widthKm, shape.heightKm);
  const scale = (longest + toKm(step)) / longest;
  const width = Number(toMiles(shape.widthKm * scale).toFixed(12));
  const height = Number(toMiles(shape.heightKm * scale).toFixed(12));
  if (Math.min(width, height) < MIN_SIDE_MI || Math.max(width, height) > MAX_SIDE_MI) return;
  return { kind: 'rect', widthKm: toKm(width), heightKm: toKm(height) };
}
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
export function formatCoordinates({ lat, lon }: Coordinates): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(5)}° ${ns}, ${Math.abs(lon).toFixed(5)}° ${ew}`;
}

/** The map's extent in words, for the banner: "a realm 3 miles about", "a realm 12 by 9 miles". */
export function describeShape(shape: MapShape): string {
  if (shape.kind === 'circle') {
    const r = milesText(shape.radiusKm);
    return `a realm ${r} ${r === '1' ? 'mile' : 'miles'} about`;
  }
  return `a realm ${milesText(shape.widthKm)} by ${milesText(shape.heightKm)} miles`;
}

export const FONT_FAMILY = 'IM FELL English';

export const PALETTE = {
  parchment: '#e5d2a2',
  parchmentShadow: '#bda474',
  ink: '#2b2118',
  inkSoft: '#5b4631',
  /** Lanes (streets): the faintest road, so roads and highroads stand out in towns. */
  inkLight: '#8a7457',
  /**
   * Roads and trees are inked a little lighter than names, settlements and mountains, so those
   * stand out above them: highroads and roads, lanes, and trails.
   */
  roadInk: '#5d4c39',
  laneInk: '#a69277',
  trailInk: '#806b53',
  treeInk: '#5d4c39',
  water: '#aebca9',
  /** Rivers, canals and streams are inked in dark blue rather than brown-black. */
  waterInk: '#3b6994',
  forest: '#68775a',
  highland: '#9a8463',
  /** Great cities lettered across the map, in the red ink old maps use for region names. */
  realm: '#9b4a33',
} as const;

export const ATTRIBUTION =
  'Map data © OpenStreetMap contributors (ODbL) · © OpenMapTiles · Tiles by OpenStreetMap US and OpenFreeMap';

export type ErrorCode =
  | 'address-not-found'
  | 'invalid-input'
  | 'outside-range'
  | 'geocode-rejected'
  | 'tiles-failed'
  | 'render-failed'
  | 'export-failed';

export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  'address-not-found': 'That address could not be found. Try a fuller address or enter coordinates instead.',
  'invalid-input':
    'Please enter a valid latitude (−90 to 90), longitude (−180 to 180), and a radius between 0.5 and 15 miles (or rectangle sides between 1 and 30 miles).',
  'outside-range':
    'That area is outside the supported range. Maps must lie between 85° north and 85° south and must not cross the 180° meridian.',
  'geocode-rejected': 'The address service refused the request. Wait a moment and try again, or enter coordinates.',
  'tiles-failed':
    'The map tiles could not be downloaded from OpenStreetMap US or OpenFreeMap. Check your connection and try again.',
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

