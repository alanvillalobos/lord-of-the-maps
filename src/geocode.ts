import { DAY_MS, cacheGet, cacheSet } from './cache';
import { normalizeAddress } from './input';
import { type Coordinates, MapError, type PlaceName } from './model';

/** `exactAddress`: the result is one house or building (a street address), not a town, postcode or landmark. */
export type GeocodeResult = { centre: Coordinates; displayName: string; exactAddress: boolean; place: PlaceName };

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
  // Results cached before `place` existed are looked up again.
  if (cached && cached.place !== undefined) return cached;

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
    name?: string;
    addresstype?: string;
    address?: Address;
  };
  const lat = Number(first.lat);
  const lon = Number(first.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new MapError('address-not-found');

  const exactAddress = Boolean(first.address?.house_number) || EXACT_TYPES.has(first.addresstype ?? '');
  const result: GeocodeResult = {
    centre: { lat, lon },
    displayName: first.display_name?.trim() || address,
    exactAddress,
    place: placeName(first, exactAddress, address),
  };
  await cacheSet(key, result, 30 * DAY_MS);
  return result;
}

type Address = Partial<Record<
  'house_number' | 'road' | 'hamlet' | 'village' | 'town' | 'city' | 'municipality' | 'county' | 'state' |
  'country' | 'postcode',
  string
>>;

/** Nominatim address types for a settlement or larger area, named with its state and country. */
const SETTLEMENT_TYPES = new Set([
  'city', 'town', 'village', 'hamlet', 'municipality', 'county', 'state', 'region', 'country', 'island',
]);

/** Names for the title banner, from Nominatim's result and its address breakdown. */
function placeName(
  result: { name?: string; addresstype?: string; display_name?: string; address?: Address },
  exactAddress: boolean,
  query: string,
): PlaceName {
  const a = result.address ?? {};
  // Town and village before city: in the UK, `city` is often the district ("Borough of Swale").
  const locality = a.town ?? a.village ?? a.city ?? a.hamlet ?? a.municipality;
  const first = result.display_name?.split(',')[0]?.trim() || query;
  /** Up to two names for the wider area, skipping any that repeat the title. */
  const regionOf = (title: string, names: (string | undefined)[]) =>
    [...new Set(names.filter((v): v is string => Boolean(v) && v !== title))].slice(0, 2).join(', ');

  if (exactAddress) {
    const street = [a.house_number, a.road].filter(Boolean).join(' ');
    // Typed as a street address, it is titled by that address, even if a shop or office stands
    // there. Searched by name (the White House, a manor), it goes by its name.
    // (Compared by leading number, so "8 Station Street" matches a result numbered 8-10.)
    const lead = a.house_number?.match(/\d+/)?.[0];
    const typedNumber = lead !== undefined && new RegExp(`(^|\\D)${lead}(\\D|$)`).test(query);
    const name = !typedNumber && result.name && result.name !== a.house_number ? result.name : '';
    const title = name || street || first;
    return { kind: 'address', title, region: regionOf(title, [locality, a.state, a.country]) };
  }
  if (result.addresstype === 'postcode') {
    const title = locality ?? a.county ?? a.state ?? first;
    return { kind: 'postcode', title, region: regionOf(title, [a.state, a.country]), postcode: a.postcode ?? first };
  }
  const title = result.name || first;
  // A town or larger lies in its state and country; a landmark or district in its town and state.
  const settlement = SETTLEMENT_TYPES.has(result.addresstype ?? '');
  return { kind: 'place', title, region: regionOf(title, settlement ? [a.state, a.country] : [locality, a.state]) };
}
