import { type DetailKey, LAYERS, toStop } from './detail';
import { DEFAULT_FORM, type FormValues } from './input';
import { type Coordinates, MAX_ABS_LATITUDE, MAX_RADIUS_MI, MAX_SIDE_MI, MIN_RADIUS_MI, MIN_SIDE_MI } from './model';

/**
 * Shareable links: every setting lives in the page's query string (and nowhere else), so a copied
 * URL reproduces the same map. The place and optional panned center stay readable. The other
 * settings are packed into one short base64url token, `s`, left out when they are all at defaults:
 *
 *   ?address=Keswick&s=EastA            a 4-mile circle, every other setting at its default
 *   ?lat=54.6&lon=-3.13&s=m4odVG        a 12 × 9 mile rectangle at Full detail, no railways, no home
 *
 * Bits, most significant first: shape (1: rectangle); the radius, or the width then the height,
 * in tenths of a mile above the minimum (8 bits, or 9 + 9); each detail layer's stop minus one, in
 * `FIRST_KEYS` order, in as few bits as its stops need; railways, winter, arrows (1 bit each); home
 * (2 bits: 0 follows the address, 1 shown, 2 hidden). The last character is padded with zeros.
 *
 * Layers added later (`LATER_KEYS`) come after the home bits, each counted from its standard stop
 * (0 is the standard), so an older link, whose padding reads as 0 or which simply ends, still
 * decodes to the standard stop. A layer since removed (Names, 3 stops) keeps its place among the
 * first layers: it is written as its old standard and ignored when read.
 */

/** The first layers in link order; null marks the removed Names slider's 2 bits. */
const FIRST_KEYS: (DetailKey | null)[] = ['roads', 'water', 'mountains', 'forests', 'settlements', null];
const RETIRED_BITS = 2;
const RETIRED_STANDARD = 1;
/** Detail layers added after links were first shared, in the order they were added. */
const LATER_KEYS = ['landmarks'] as const satisfies readonly DetailKey[];

/** `center` overrides the location's center after panning. */
export type SharedState = { values: FormValues; home: boolean | null; hasPlace: boolean; center?: Coordinates };

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const RADIUS_BITS = 8;
const SIDE_BITS = 9;
const HOME_BITS = 2;

/** Bits needed for a layer's stops. */
const stopBits = (count: number) => Math.ceil(Math.log2(count));

/** A distance in miles as tenths above `min`, clamped to the range; the default when unreadable. */
function toTenths(text: string, fallback: string, min: number, max: number): number {
  const miles = Number(text.trim() === '' ? Number.NaN : text);
  const value = Number.isFinite(miles) ? miles : Number(fallback);
  return Math.round((Math.min(max, Math.max(min, value)) - min) * 10);
}
const fromTenths = (tenths: number, min: number) => String(Math.round((min * 10 + tenths)) / 10);

function encode(values: FormValues, home: boolean | null): string {
  const bits: number[] = [];
  const push = (value: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };

  push(values.shape === 'rect' ? 1 : 0, 1);
  if (values.shape === 'rect') {
    push(toTenths(values.width, DEFAULT_FORM.width, MIN_SIDE_MI, MAX_SIDE_MI), SIDE_BITS);
    push(toTenths(values.height, DEFAULT_FORM.height, MIN_SIDE_MI, MAX_SIDE_MI), SIDE_BITS);
  } else {
    push(toTenths(values.radius, DEFAULT_FORM.radius, MIN_RADIUS_MI, MAX_RADIUS_MI), RADIUS_BITS);
  }
  for (const key of FIRST_KEYS) {
    if (key === null) push(RETIRED_STANDARD, RETIRED_BITS);
    else push(toStop(key, values.detail[key]) - 1, stopBits(LAYERS[key].stops.length));
  }
  push(values.railways ? 1 : 0, 1);
  push(values.winter ? 1 : 0, 1);
  push(values.signposts ? 1 : 0, 1);
  push(home === null ? 0 : home ? 1 : 2, HOME_BITS);
  for (const key of LATER_KEYS) {
    const { stops, standard } = LAYERS[key];
    push((toStop(key, values.detail[key]) - standard + stops.length) % stops.length, stopBits(stops.length));
  }

  let token = '';
  for (let i = 0; i < bits.length; i += 6) {
    let sextet = 0;
    for (let j = 0; j < 6; j++) sextet = (sextet << 1) | (bits[i + j] ?? 0);
    token += ALPHABET[sextet];
  }
  return token;
}

/** The settings in a token, or null when it isn't one. */
function decode(token: string): { values: FormValues; home: boolean | null } | null {
  const bits: number[] = [];
  for (const char of token) {
    const sextet = ALPHABET.indexOf(char);
    if (sextet < 0) return null;
    for (let j = 5; j >= 0; j--) bits.push((sextet >> j) & 1);
  }
  let at = 0;
  const pull = (count: number) => {
    if (at + count > bits.length) throw new RangeError('short token');
    let value = 0;
    for (let i = 0; i < count; i++) value = (value << 1) | bits[at++];
    return value;
  };

  try {
    const values: FormValues = { ...DEFAULT_FORM, detail: { ...DEFAULT_FORM.detail } };
    if (pull(1) === 1) {
      values.shape = 'rect';
      values.width = fromTenths(pull(SIDE_BITS), MIN_SIDE_MI);
      values.height = fromTenths(pull(SIDE_BITS), MIN_SIDE_MI);
    } else {
      values.shape = 'circle';
      values.radius = fromTenths(pull(RADIUS_BITS), MIN_RADIUS_MI);
    }
    for (const key of FIRST_KEYS) {
      if (key === null) pull(RETIRED_BITS);
      else values.detail[key] = String(toStop(key, pull(stopBits(LAYERS[key].stops.length)) + 1));
    }
    values.railways = pull(1) === 1;
    values.winter = pull(1) === 1;
    values.signposts = pull(1) === 1;
    const home = pull(HOME_BITS);
    for (const key of LATER_KEYS) {
      const { stops, standard } = LAYERS[key];
      const count = stopBits(stops.length);
      // An older link may end here: the layer keeps its standard stop.
      const offset = at + count <= bits.length ? pull(count) : 0;
      values.detail[key] = String(toStop(key, ((standard - 1 + offset) % stops.length) + 1));
    }
    return { values, home: home === 0 ? null : home === 1 };
  } catch {
    return null;
  }
}

export function writeShareParams(values: FormValues, home: boolean | null, center?: Coordinates): URLSearchParams {
  const params = new URLSearchParams();
  if (values.mode === 'coordinates') {
    if (values.lat.trim()) params.set('lat', values.lat.trim());
    if (values.lon.trim()) params.set('lon', values.lon.trim());
  } else if (values.address.trim()) {
    params.set('address', values.address.trim());
  }
  if (center) params.set('center', `${center.lat},${center.lon}`);
  // The compact token stores tenths. Proportional zoom can produce finer dimensions.
  const sizes = values.shape === 'rect' ? ['width', 'height'] as const : ['radius'] as const;
  for (const key of sizes) {
    const miles = Number(values[key]);
    if (Number.isFinite(miles) && !Number.isInteger(miles * 10)) params.set(key, String(miles));
  }
  const token = encode(values, home);
  if (token !== encode(DEFAULT_FORM, null)) params.set('s', token);
  return params;
}

function readCenter(value: string | null): Coordinates | undefined {
  const parts = value?.split(',').map((part) => part.trim());
  if (parts?.length !== 2 || parts.some((part) => !part)) return undefined;
  const [lat, lon] = parts.map(Number);
  if (Math.abs(lat) <= MAX_ABS_LATITUDE && Math.abs(lon) <= 180) return { lat, lon };
}

/** The settings in the page URL, on top of the defaults. */
export function readShareParams(params: URLSearchParams): SharedState {
  const address = params.get('address')?.trim() ?? '';
  const lat = params.get('lat')?.trim() ?? '';
  const lon = params.get('lon')?.trim() ?? '';
  const coordinates = lat !== '' || lon !== '';
  const hasPlace = coordinates ? lat !== '' && lon !== '' : address !== '';
  const settings = decode(params.get('s') ?? '') ?? { values: DEFAULT_FORM, home: null };
  const values = { ...settings.values };
  const sizes = values.shape === 'rect' ? ['width', 'height'] as const : ['radius'] as const;
  for (const key of sizes) {
    const raw = params.get(key);
    const miles = Number(raw);
    const min = key === 'radius' ? MIN_RADIUS_MI : MIN_SIDE_MI;
    const max = key === 'radius' ? MAX_RADIUS_MI : MAX_SIDE_MI;
    if (raw && miles >= min && miles <= max) values[key] = String(miles);
  }

  return {
    values: {
      ...values,
      mode: coordinates ? 'coordinates' : 'address',
      address,
      lat,
      lon,
    },
    home: settings.home,
    hasPlace,
    center: hasPlace ? readCenter(params.get('center')) : undefined,
  };
}

/**
 * History: each map drawn is one step back. An entry whose map has been drawn is marked
 * (`markDrawn`); the first change of settings after that opens a new entry, and further changes
 * rewrite that entry until its map is drawn in turn. So Back returns to the previous map, never to
 * a half-typed address.
 */
type HistoryState = { drawn?: boolean } | null;

/** Put the settings in the address bar: a new history entry after a drawn map, else in place. */
export function updateUrl(params: URLSearchParams, options: { replace?: boolean } = {}): void {
  const query = params.toString().replace(/%2C/gi, ',');
  const url = `${location.pathname}${query ? `?${query}` : ''}${location.hash}`;
  if (url === `${location.pathname}${location.search}${location.hash}`) return;
  if ((history.state as HistoryState)?.drawn && !options.replace) history.pushState(null, '', url);
  else history.replaceState(history.state, '', url);
}

/** The current history entry's map has been drawn. */
export function markDrawn(): void {
  history.replaceState({ drawn: true } satisfies HistoryState, '', location.href);
}
