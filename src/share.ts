import { DETAIL_KEYS, toStop } from './detail';
import { DEFAULT_FORM, type FormValues } from './input';

/**
 * Shareable links: every setting lives in the page's query string (and nowhere else), so a copied
 * URL reproduces the same map. Only what differs from the defaults is written, to keep links short.
 *
 *   ?address=Keswick&radius=4&roads=3&names=1&rail=0&winter=1&arrows=0&home=1
 *   ?lat=54.6&lon=-3.13&shape=rect&width=12&height=9
 *
 * Each detail layer is its own parameter, named as in DETAIL_KEYS, holding its slider stop. `home`
 * appears only when the user has ticked or cleared the home box themselves.
 */

/** `hasPlace`: the link names a place, so the map can be drawn straight away. */
export type SharedState = { values: FormValues; home: boolean | null; hasPlace: boolean };

export function writeShareParams(values: FormValues, home: boolean | null): URLSearchParams {
  const params = new URLSearchParams();
  if (values.mode === 'coordinates') {
    if (values.lat.trim()) params.set('lat', values.lat.trim());
    if (values.lon.trim()) params.set('lon', values.lon.trim());
  } else if (values.address.trim()) {
    params.set('address', values.address.trim());
  }
  if (home !== null) params.set('home', home ? '1' : '0');

  if (values.shape === 'rect') {
    params.set('shape', 'rect');
    params.set('width', values.width);
    params.set('height', values.height);
  } else if (values.radius !== DEFAULT_FORM.radius) {
    params.set('radius', values.radius);
  }

  for (const key of DETAIL_KEYS) {
    const stop = toStop(key, values.detail[key]);
    if (stop !== toStop(key, DEFAULT_FORM.detail[key])) params.set(key, String(stop));
  }
  if (values.railways !== DEFAULT_FORM.railways) params.set('rail', values.railways ? '1' : '0');

  if (values.winter !== DEFAULT_FORM.winter) params.set('winter', values.winter ? '1' : '0');
  if (values.signposts !== DEFAULT_FORM.signposts) params.set('arrows', values.signposts ? '1' : '0');
  return params;
}

/** The settings in the page URL, on top of the defaults. */
export function readShareParams(params: URLSearchParams): SharedState {
  const address = params.get('address')?.trim() ?? '';
  const lat = params.get('lat')?.trim() ?? '';
  const lon = params.get('lon')?.trim() ?? '';
  const coordinates = lat !== '' || lon !== '';

  const flag = (name: string, fallback: boolean) => {
    const value = params.get(name);
    return value === null ? fallback : value !== '0' && value !== 'false';
  };

  const values: FormValues = {
    ...DEFAULT_FORM,
    mode: coordinates ? 'coordinates' : 'address',
    address,
    lat,
    lon,
    shape: params.get('shape') === 'rect' ? 'rect' : 'circle',
    radius: params.get('radius') ?? DEFAULT_FORM.radius,
    width: params.get('width') ?? DEFAULT_FORM.width,
    height: params.get('height') ?? DEFAULT_FORM.height,
    detail: { ...DEFAULT_FORM.detail },
    railways: flag('rail', DEFAULT_FORM.railways),
    winter: flag('winter', DEFAULT_FORM.winter),
    signposts: flag('arrows', DEFAULT_FORM.signposts),
  };

  for (const key of DETAIL_KEYS) {
    const stop = params.get(key);
    if (stop !== null) values.detail[key] = String(toStop(key, stop));
  }

  const home = params.get('home');
  return {
    values,
    home: home === null ? null : home !== '0' && home !== 'false',
    hasPlace: coordinates ? lat !== '' && lon !== '' : address !== '',
  };
}

/** Rewrite the address bar without adding a history entry. */
export function replaceUrl(params: URLSearchParams): void {
  const query = params.toString().replace(/%2C/gi, ',');
  const url = `${location.pathname}${query ? `?${query}` : ''}${location.hash}`;
  if (url !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(history.state, '', url);
}
