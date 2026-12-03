import { DEFAULT_DETAIL, DETAIL_KEYS, type Detail, type DetailKey, toLevel } from './detail';
import {
  type Bounds,
  type Coordinates,
  DEFAULT_RADIUS_MI,
  MAX_ABS_LATITUDE,
  MAX_ASPECT,
  MAX_RADIUS_MI,
  MAX_SIDE_MI,
  MIN_RADIUS_MI,
  MIN_SIDE_MI,
  MapError,
  type MapShape,
  halfExtentsKm,
  toKm,
} from './model';

export type LocationMode = 'address' | 'coordinates';
export type ShapeMode = 'circle' | 'rect';

export type FormValues = {
  mode: LocationMode;
  address: string;
  lat: string;
  lon: string;
  shape: ShapeMode;
  radius: string;
  width: string;
  height: string;
  detail: Record<DetailKey, string>;
  /** Draw the trees as in winter: bare, except the conifers. */
  winter: boolean;
  /** Arrows at the edge pointing to larger towns and cities beyond the map. */
  signposts: boolean;
};

export type ParsedInput =
  | { kind: 'address'; address: string; shape: MapShape }
  | { kind: 'coordinates'; centre: Coordinates; shape: MapShape };

export const DEFAULT_FORM: FormValues = {
  mode: 'address',
  address: '',
  lat: '',
  lon: '',
  shape: 'circle',
  radius: String(DEFAULT_RADIUS_MI),
  width: '12',
  height: '9',
  detail: Object.fromEntries(DETAIL_KEYS.map((k) => [k, String(DEFAULT_DETAIL[k])])) as Record<DetailKey, string>,
  winter: false,
  signposts: true,
};

/** Fill in fields that older saved form values do not have. */
export function withDefaults(saved: Partial<FormValues> | undefined): FormValues {
  return { ...DEFAULT_FORM, ...saved, detail: { ...DEFAULT_FORM.detail, ...saved?.detail } };
}

function field(form: HTMLFormElement, name: string): HTMLInputElement {
  const input = form.elements.namedItem(name);
  if (!(input instanceof HTMLInputElement)) throw new Error(`Missing form field ${name}`);
  return input;
}

function setRadio(form: HTMLFormElement, name: string, value: string): void {
  for (const radio of form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) {
    radio.checked = radio.value === value;
  }
}

export function readForm(form: HTMLFormElement): FormValues {
  const data = new FormData(form);
  const text = (name: string) => String(data.get(name) ?? '');
  return {
    mode: data.get('mode') === 'coordinates' ? 'coordinates' : 'address',
    address: text('address'),
    lat: text('lat'),
    lon: text('lon'),
    shape: data.get('shape') === 'rect' ? 'rect' : 'circle',
    radius: text('radius'),
    width: text('width'),
    height: text('height'),
    detail: Object.fromEntries(DETAIL_KEYS.map((k) => [k, text(`detail-${k}`)])) as Record<DetailKey, string>,
    winter: data.get('winter') !== null,
    signposts: data.get('signposts') !== null,
  };
}

export function writeForm(form: HTMLFormElement, values: FormValues): void {
  setRadio(form, 'mode', values.mode);
  setRadio(form, 'shape', values.shape);
  field(form, 'address').value = values.address;
  field(form, 'lat').value = values.lat;
  field(form, 'lon').value = values.lon;
  field(form, 'radius').value = values.radius;
  field(form, 'width').value = values.width;
  field(form, 'height').value = values.height;
  for (const key of DETAIL_KEYS) field(form, `detail-${key}`).value = values.detail[key];
  field(form, 'winter').checked = values.winter;
  field(form, 'signposts').checked = values.signposts;
}

function parseNumber(text: string): number {
  const trimmed = text.trim();
  if (trimmed === '') return Number.NaN;
  return Number(trimmed);
}

export function parseShape(values: FormValues): MapShape {
  if (values.shape === 'circle') {
    const radiusMi = parseNumber(values.radius);
    if (!Number.isFinite(radiusMi) || radiusMi < MIN_RADIUS_MI || radiusMi > MAX_RADIUS_MI) {
      throw new MapError('invalid-input', `The radius must be between ${MIN_RADIUS_MI} and ${MAX_RADIUS_MI} miles.`);
    }
    return { kind: 'circle', radiusKm: toKm(radiusMi) };
  }
  const widthMi = parseNumber(values.width);
  const heightMi = parseNumber(values.height);
  const valid = (v: number) => Number.isFinite(v) && v >= MIN_SIDE_MI && v <= MAX_SIDE_MI;
  if (!valid(widthMi) || !valid(heightMi)) {
    throw new MapError('invalid-input', `Width and height must each be between ${MIN_SIDE_MI} and ${MAX_SIDE_MI} miles.`);
  }
  if (Math.max(widthMi, heightMi) / Math.min(widthMi, heightMi) > MAX_ASPECT) {
    throw new MapError('invalid-input', `The longer side can be at most ${MAX_ASPECT} times the shorter side.`);
  }
  return { kind: 'rect', widthKm: toKm(widthMi), heightKm: toKm(heightMi) };
}

export function parseDetail(values: FormValues): Detail {
  return Object.fromEntries(DETAIL_KEYS.map((k) => [k, toLevel(values.detail[k])])) as Detail;
}

export function parseInput(values: FormValues): ParsedInput {
  const shape = parseShape(values);

  if (values.mode === 'address') {
    const address = values.address.trim();
    if (address.length === 0) throw new MapError('invalid-input', 'Enter an address.');
    return { kind: 'address', address, shape };
  }

  const lat = parseNumber(values.lat);
  const lon = parseNumber(values.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new MapError('invalid-input', 'Enter a latitude between −90 and 90 and a longitude between −180 and 180.');
  }
  return { kind: 'coordinates', centre: { lat, lon }, shape };
}

/** Bounding box from the plan (§6), generalised to rectangles. Throws when Mercator tiles cannot cover it. */
export function computeBounds(centre: Coordinates, shape: MapShape): Bounds {
  const { lat, lon } = centre;
  if (Math.abs(lat) > MAX_ABS_LATITUDE) throw new MapError('outside-range');

  const { halfW, halfH } = halfExtentsKm(shape);
  const latDelta = halfH / 110.574;
  const lonDelta = halfW / (111.32 * Math.cos((lat * Math.PI) / 180));
  const bbox = {
    south: lat - latDelta,
    west: lon - lonDelta,
    north: lat + latDelta,
    east: lon + lonDelta,
  };

  if (bbox.west < -180 || bbox.east > 180 || Math.abs(bbox.north) > MAX_ABS_LATITUDE || Math.abs(bbox.south) > MAX_ABS_LATITUDE) {
    throw new MapError('outside-range');
  }
  return bbox;
}

/** The plan's circle seed (`lat:lon:radius`); rectangles append `WxH`. */
export function seedString(centre: Coordinates, shape: MapShape): string {
  const at = `${centre.lat.toFixed(5)}:${centre.lon.toFixed(5)}`;
  return shape.kind === 'circle'
    ? `${at}:${shape.radiusKm.toFixed(2)}`
    : `${at}:${shape.widthKm.toFixed(2)}x${shape.heightKm.toFixed(2)}`;
}

/**
 * Bump when the cached feature data changes shape, so stale bundles are refetched.
 * v2: vector tiles. v3: no ramps, divided roads collapsed to one line.
 * v5: divided streets no longer chained into out-and-back loops. v6: frontage roads drawn again.
 * v7: towns and cities beyond the map's edge (tagged `beyond`), for signpost arrows.
 */
export const MAP_CACHE_VERSION = 'v7';

export function mapCacheKey(centre: Coordinates, shape: MapShape): string {
  return `map:${MAP_CACHE_VERSION}:${shape.kind}:${seedString(centre, shape)}`;
}

export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase().replace(/\s+/g, ' ');
}
