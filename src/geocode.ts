import { DAY_MS, cacheGet, cacheSet } from './cache';
import { normalizeAddress } from './input';
import { type Coordinates, MapError } from './model';

/** `exactAddress`: the result is one house or building (a street address), not a town, postcode or landmark. */
export type GeocodeResult = { centre: Coordinates; displayName: string; exactAddress: boolean };

/** Nominatim address types that are one house or building. */
const EXACT_TYPES = new Set(['house', 'building']);

const ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const MIN_INTERVAL_MS = 1000;
let lastRequestAt = 0;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One Nominatim lookup per submitted address, never more than one request per second. */
export async function geocodeAddress(address: string): Promise<GeocodeResult> {
  const key = `geocode:${normalizeAddress(address)}`;
  const cached = await cacheGet<GeocodeResult>(key);
  // Results cached before `exactAddress` existed are looked up again.
  if (cached && cached.exactAddress !== undefined) return cached;

  const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();

  const url = `${ENDPOINT}?q=${encodeURIComponent(address)}&format=jsonv2&limit=1&addressdetails=1`;
  let response: Response;
  try {
    response = await fetch(url, { headers: { Accept: 'application/json' } });
  } catch (cause) {
    throw new MapError('geocode-rejected', undefined, { cause });
  }
  if (!response.ok) throw new MapError('geocode-rejected', `Nominatim HTTP ${response.status}`);

  let results: unknown;
  try {
    results = await response.json();
  } catch (cause) {
    throw new MapError('geocode-rejected', undefined, { cause });
  }
  if (!Array.isArray(results) || results.length === 0) throw new MapError('address-not-found');

  const first = results[0] as {
    lat?: string;
    lon?: string;
    display_name?: string;
    addresstype?: string;
    address?: { house_number?: string };
  };
  const lat = Number(first.lat);
  const lon = Number(first.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new MapError('address-not-found');

  const result: GeocodeResult = {
    centre: { lat, lon },
    displayName: first.display_name?.trim() || address,
    exactAddress: Boolean(first.address?.house_number) || EXACT_TYPES.has(first.addresstype ?? ''),
  };
  await cacheSet(key, result, 30 * DAY_MS);
  return result;
}
