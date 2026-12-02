import {
  type Bounds,
  type Coordinates,
  DEFAULT_RADIUS_KM,
  MAX_ABS_LATITUDE,
  MAX_RADIUS_KM,
  MIN_RADIUS_KM,
  MapError,
} from './model';

export type LocationMode = 'address' | 'coordinates';

export type FormValues = {
  mode: LocationMode;
  address: string;
  lat: string;
  lon: string;
  radius: string;
};

export type ParsedInput =
  | { kind: 'address'; address: string; radiusKm: number }
  | { kind: 'coordinates'; centre: Coordinates; radiusKm: number };

export const DEFAULT_FORM: FormValues = {
  mode: 'address',
  address: '',
  lat: '',
  lon: '',
  radius: String(DEFAULT_RADIUS_KM),
};

function field(form: HTMLFormElement, name: string): HTMLInputElement {
  const input = form.elements.namedItem(name);
  if (!(input instanceof HTMLInputElement)) throw new Error(`Missing form field ${name}`);
  return input;
}

export function readForm(form: HTMLFormElement): FormValues {
  const data = new FormData(form);
  return {
    mode: data.get('mode') === 'coordinates' ? 'coordinates' : 'address',
    address: String(data.get('address') ?? ''),
    lat: String(data.get('lat') ?? ''),
    lon: String(data.get('lon') ?? ''),
    radius: String(data.get('radius') ?? ''),
  };
}

export function writeForm(form: HTMLFormElement, values: FormValues): void {
  for (const radio of form.querySelectorAll<HTMLInputElement>('input[name="mode"]')) {
    radio.checked = radio.value === values.mode;
  }
  field(form, 'address').value = values.address;
  field(form, 'lat').value = values.lat;
  field(form, 'lon').value = values.lon;
  field(form, 'radius').value = values.radius;
}

function parseNumber(text: string): number {
  const trimmed = text.trim();
  if (trimmed === '') return Number.NaN;
  return Number(trimmed);
}

export function parseInput(values: FormValues): ParsedInput {
  const radiusKm = parseNumber(values.radius);
  if (!Number.isFinite(radiusKm) || radiusKm < MIN_RADIUS_KM || radiusKm > MAX_RADIUS_KM) {
    throw new MapError('invalid-input');
  }

  if (values.mode === 'address') {
    const address = values.address.trim();
    if (address.length === 0) throw new MapError('invalid-input', 'Enter an address.');
    return { kind: 'address', address, radiusKm };
  }

  const lat = parseNumber(values.lat);
  const lon = parseNumber(values.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new MapError('invalid-input');
  }
  return { kind: 'coordinates', centre: { lat, lon }, radiusKm };
}

/** Radius bounding box from the plan (§6). Throws when Web Mercator tiles cannot cover it. */
export function computeBounds(centre: Coordinates, rKm: number): Bounds {
  const { lat, lon } = centre;
  if (Math.abs(lat) > MAX_ABS_LATITUDE) throw new MapError('outside-range');

  const latDelta = rKm / 110.574;
  const lonDelta = rKm / (111.32 * Math.cos((lat * Math.PI) / 180));
  const bbox = {
    south: lat - latDelta,
    west: lon - lonDelta,
    north: lat + latDelta,
    east: lon + lonDelta,
  };

  if (bbox.west < -180 || bbox.east > 180) throw new MapError('outside-range');
  return bbox;
}

export function seedString(centre: Coordinates, radiusKm: number): string {
  return `${centre.lat.toFixed(5)}:${centre.lon.toFixed(5)}:${radiusKm.toFixed(2)}`;
}

export function mapCacheKey(centre: Coordinates, radiusKm: number): string {
  return `map:${seedString(centre, radiusKm)}`;
}

export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase().replace(/\s+/g, ' ');
}
