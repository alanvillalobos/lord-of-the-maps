import { DETAIL_KEYS, type DetailKey, toLevel } from './detail';
import { DEFAULT_FORM, type FormValues } from './input';

/**
 * Shareable links: every setting lives in the page's query string (and nowhere else), so a copied
 * URL reproduces the same map. Only what differs from the defaults is written, to keep links short.
 *
 *   ?address=Keswick&radius=4&detail=243444&winter=1&arrows=0&home=1
 *   ?lat=54.6&lon=-3.13&shape=rect&width=12&height=9
 *
 * `detail` is one digit (every layer the same) or six, in DETAIL_KEYS order. `home` appears only
 * when the user has ticked or cleared the home box themselves.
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

  const levels = DETAIL_KEYS.map((k) => toLevel(values.detail[k]));
  const detail = levels.every((l) => l === levels[0]) ? String(levels[0]) : levels.join('');
  const defaults = DETAIL_KEYS.map((k) => toLevel(DEFAULT_FORM.detail[k]));
  const defaultDetail = defaults.every((l) => l === defaults[0]) ? String(defaults[0]) : defaults.join('');
  if (detail !== defaultDetail) params.set('detail', detail);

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
    winter: flag('winter', DEFAULT_FORM.winter),
    signposts: flag('arrows', DEFAULT_FORM.signposts),
  };

  const digits = params.get('detail') ?? '';
  if (/^[1-5]$/.test(digits) || new RegExp(`^[1-5]{${DETAIL_KEYS.length}}$`).test(digits)) {
    DETAIL_KEYS.forEach((key: DetailKey, i) => {
      values.detail[key] = digits.length === 1 ? digits : digits[i];
    });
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
