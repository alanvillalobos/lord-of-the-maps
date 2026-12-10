import './styles.css';
import { DAY_MS, cacheGet, cacheSet, removeStaleBundles } from './cache';
import { DETAIL_KEYS, LAYERS, PRESET_NAMES, type Preset, presetDetail, toStop } from './detail';
import { download, exportBaseName, renderPng, serializeSvg } from './export';
import { buttonFill, workEstimate } from './fill';
import { geocodeAddress } from './geocode';
import { computeBounds, mapCacheKey, parseDetail, parseInput, readForm, writeForm } from './input';
import { type Coordinates, FONT_FAMILY, MapError, type MapData, type MapRequest, type MapShape, type PlaceName, formatCoordinates, toMiles, zoomShape } from './model';
import { type RenderStats, renderMapInStages } from './render/svg';
import { markDrawn, readShareParams, updateUrl, writeShareParams } from './share';
import type { FormValues } from './input';
import { fetchMapFeatures } from './tiles';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>('map-form');
const createButton = $<HTMLButtonElement>('create');
const progress = $<HTMLParagraphElement>('progress');
const errorBox = $<HTMLParagraphElement>('error');
const preview = $<HTMLDivElement>('preview');
const previewArt = $<HTMLDivElement>('preview-art');
const mapPosition = $<HTMLDivElement>('map-position');
const mapCenter = $<HTMLOutputElement>('map-center');
const recenterButton = $<HTMLButtonElement>('recenter');
const panControls = $<HTMLDivElement>('pan-controls');
const panSteps = [
  { button: $<HTMLButtonElement>('pan-north'), dx: 0, dy: 1 },
  { button: $<HTMLButtonElement>('pan-south'), dx: 0, dy: -1 },
  { button: $<HTMLButtonElement>('pan-west'), dx: -1, dy: 0 },
  { button: $<HTMLButtonElement>('pan-east'), dx: 1, dy: 0 },
];
const PAN_FRACTION = 0.1;
const zoomSteps = [
  { button: $<HTMLButtonElement>('zoom-in'), direction: -1 },
  { button: $<HTMLButtonElement>('zoom-out'), direction: 1 },
] as const;
const svgButton = $<HTMLButtonElement>('download-svg');
const pngButton = $<HTMLButtonElement>('download-png');
const copyButton = $<HTMLButtonElement>('copy-link');
const presetButtons = $<HTMLDivElement>('presets');
const layerSliders = $<HTMLDivElement>('detail-layers');
const railwaysBox = $<HTMLInputElement>('railways');
const homeBox = $<HTMLInputElement>('home');
const createFill = buttonFill(createButton);
const exportFills = { svg: buttonFill(svgButton), png: buttonFill(pngButton) };

/** Shares of the Create button's fill: finding the place, then gathering tiles, then inking. */
const GEOCODE_END = 0.1;
const TILES_END = 0.8;
/** Inking and SVG export scale with the map's features; PNG rendering with the SVG's length. */
const inkTime = workEstimate(10000);
const svgTime = workEstimate(1000);
const pngTime = workEstimate(20000);

let busy = false;
let redrawPending = false;
let current: { svg: SVGSVGElement; data: MapData } | null = null;
/** Where the current map was drawn (`placeKey`), and whether the home followed an exact address. */
let drawnPlace: string | null = null;
let drawnExact = false;
let centerOverride: Coordinates | undefined;

// ---------------------------------------------------------------------------------------------
// Home mark: on for an exact street address, off for a town, postcode or coordinates. The
// checkbox follows that rule until the user ticks or clears it; a new location restores the rule.

/** The user's own choice, or null to follow the rule. */
let homeOverride: boolean | null = null;

/**
 * A new location: the rule applies again. Coordinates are off straight away; an address is
 * undecided (shown as a dash) until it is looked up.
 */
function resetHome(): void {
  homeOverride = null;
  const coordinates = readForm(form).mode === 'coordinates';
  homeBox.indeterminate = !coordinates;
  if (coordinates) homeBox.checked = false;
}

homeBox.addEventListener('change', () => {
  homeOverride = homeBox.checked;
  // Redraw the current map with or without its home; the data doesn't change.
  if (current) {
    current.data = { ...current.data, request: { ...current.data.request, pinpoint: homeBox.checked } };
    scheduleRedraw();
  }
});

// ---------------------------------------------------------------------------------------------
// Fonts: bundled with the app and loaded before any text is measured.

const fontsReady = (async () => {
  const base = import.meta.env.BASE_URL;
  const faces = [
    new FontFace(FONT_FAMILY, `url(${base}fonts/im-fell-english-regular.woff2) format('woff2')`, { style: 'normal' }),
    new FontFace(FONT_FAMILY, `url(${base}fonts/im-fell-english-italic.woff2) format('woff2')`, { style: 'italic' }),
  ];
  await Promise.all(faces.map(async (face) => document.fonts.add(await face.load())));
})();

const measureContext = document.createElement('canvas').getContext('2d')!;
function measure(text: string, size: number, italic = false, letterSpacing = 0): number {
  measureContext.font = `${italic ? 'italic ' : ''}${size}px "${FONT_FAMILY}"`;
  return measureContext.measureText(text).width + letterSpacing * text.length;
}

// ---------------------------------------------------------------------------------------------
// Detail: a slider per layer, each with its own stops, and presets that set them all at once.

for (const key of DETAIL_KEYS) {
  const { label, stops } = LAYERS[key];
  const row = document.createElement('div');
  row.className = 'slider';
  row.innerHTML = `
    <label for="detail-${key}">${label}</label>
    <input id="detail-${key}" name="detail-${key}" type="range" min="1" max="${stops.length}" step="1" />
    <output for="detail-${key}"></output>`;
  layerSliders.appendChild(row);
}
const sliderFor = (key: string) => form.elements.namedItem(`detail-${key}`) as HTMLInputElement;

for (const preset of Object.keys(PRESET_NAMES) as Preset[]) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.preset = preset;
  button.textContent = PRESET_NAMES[preset];
  button.setAttribute('aria-pressed', 'false');
  presetButtons.appendChild(button);
}

/** Refresh each slider's stop name, and mark the preset the sliders match, if any. */
function syncDetailLabels(): void {
  for (const key of DETAIL_KEYS) {
    const input = sliderFor(key);
    const name = LAYERS[key].stops[toStop(key, input.value) - 1];
    (input.nextElementSibling as HTMLOutputElement).value = name;
    input.setAttribute('aria-valuetext', name);
  }
  for (const button of presetButtons.querySelectorAll<HTMLButtonElement>('button')) {
    const detail = presetDetail(button.dataset.preset as Preset);
    const matches =
      detail.railways === railwaysBox.checked && DETAIL_KEYS.every((key) => toStop(key, sliderFor(key).value) === detail[key]);
    button.setAttribute('aria-pressed', String(matches));
  }
}

presetButtons.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-preset]');
  // The sliders already match this preset: nothing would change, so don't redraw.
  if (!button || button.getAttribute('aria-pressed') === 'true') return;
  const detail = presetDetail(button.dataset.preset as Preset);
  for (const key of DETAIL_KEYS) sliderFor(key).value = String(detail[key]);
  railwaysBox.checked = detail.railways;
  syncDetailLabels();
  syncUrl();
  scheduleRedraw();
});
layerSliders.addEventListener('input', syncDetailLabels);
railwaysBox.addEventListener('change', syncDetailLabels);

let redrawTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleRedraw(): void {
  clearTimeout(redrawTimer);
  redrawTimer = setTimeout(() => void redraw(), 250);
}
railwaysBox.addEventListener('change', scheduleRedraw);
$<HTMLInputElement>('winter').addEventListener('change', scheduleRedraw);
$<HTMLInputElement>('signposts').addEventListener('change', scheduleRedraw);
layerSliders.addEventListener('change', scheduleRedraw);

// ---------------------------------------------------------------------------------------------
// UI state

function syncVisibility(): void {
  const { mode, shape } = readForm(form);
  for (const node of form.querySelectorAll<HTMLElement>('[data-mode]')) node.hidden = node.dataset.mode !== mode;
  for (const node of form.querySelectorAll<HTMLElement>('[data-shape]')) node.hidden = node.dataset.shape !== shape;
}

function setProgress(text: string): void {
  progress.textContent = text;
}

function showError(error: unknown): void {
  console.error(error);
  const message = error instanceof MapError ? error.userMessage : 'Something went wrong while drawing the map. Please try again.';
  errorBox.textContent = error instanceof MapError && error.code === 'invalid-input' && error.message !== error.userMessage
    ? error.message
    : error instanceof MapError && error.code === 'render-failed' && error.message !== error.userMessage
      // The browser's own reason, so a failure can be traced.
      ? `${message} (${error.message})`
      : message;
  errorBox.hidden = false;
  setProgress('');
}

function setBusy(value: boolean): void {
  busy = value;
  createButton.disabled = value;
  createButton.textContent = value ? 'Drawing…' : 'Create map';
  // Lock the settings while drawing. Inert rather than disabled: disabled controls drop out of
  // FormData, and the drawing reads the form after it starts.
  form.inert = value;
  const exportable = !value && current !== null;
  svgButton.disabled = !exportable;
  pngButton.disabled = !exportable;
  copyButton.disabled = !exportable;
  syncMapNavigation();
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));


/** Put a map in the preview, fitted to its aspect ratio and as large as the window allows. */
function showMap(svg: SVGSVGElement): void {
  previewArt.replaceChildren(svg);
  preview.classList.add('has-map');
  const ratio = svg.width.baseVal.value / svg.height.baseVal.value;
  preview.style.aspectRatio = String(ratio);
  preview.style.width = `min(100%, calc((100vh - 48px) * ${ratio.toFixed(4)}))`;
}

/** Render with the current detail settings; the preview swaps only once the new map is complete. */
async function draw(data: MapData, commit?: () => void): Promise<void> {
  setProgress('Inking the map…');
  await fontsReady;
  // Each stage of inking blocks the page, so the fill is set running towards the end before it
  // starts; between stages the page repaints and the progress line names the next one.
  const size = data.features.features.length;
  createFill.to(0.97, inkTime.fillMs(size));
  const started = performance.now();
  await nextFrame();
  const values = readForm(form);
  const { svg, stats } = await renderMapInStages(
    data,
    measure,
    parseDetail(values),
    { winter: values.winter, signposts: values.signposts },
    (stage) => setProgress(stage.label),
    nextFrame,
  );
  inkTime.record(performance.now() - started, size);
  // Back or Forward was pressed while drawing. The selected entry will be restored next.
  if (restorePending) return;
  commit?.();
  showMap(svg);
  current = { svg, data };
  markDrawn();
  setProgress(summary(data, stats));
}

function summary(data: MapData, stats: RenderStats): string {
  return `${data.request.displayName} — ${stats.settlements} settlements, ${stats.landmarks} landmarks, ${stats.relief} hills and peaks, ${stats.labels} names.`;
}

// ---------------------------------------------------------------------------------------------
// Generation

async function loadMapData(request: MapRequest): Promise<MapData> {
  const { centre, shape } = request;
  const bounds = computeBounds(centre, shape);
  const key = mapCacheKey(centre, shape);
  const cached = await cacheGet<MapData>(key);
  if (cached) {
    setProgress('Unrolling the cached chart…');
    createFill.to(TILES_END, 150);
    return { ...cached, request };
  }

  setProgress('Gathering rivers, roads and settlements…');
  const { features, zoom } = await fetchMapFeatures(bounds, centre, shape, (done, total, source) => {
    setProgress(`Gathering rivers, roads and settlements from ${source}… (${done} of ${total} tiles)`);
    createFill.to(GEOCODE_END + ((TILES_END - GEOCODE_END) * done) / total, 200, true);
  });
  const data: MapData = { request, bounds, features, tileZoom: zoom };
  await cacheSet(key, data, 7 * DAY_MS);
  return data;
}

async function generate(): Promise<void> {
  if (busy) return;
  errorBox.hidden = true;
  const values = readForm(form);

  setBusy(true);
  createFill.start();
  try {
    const input = parseInput(values);
    let homeLocation: Coordinates;
    let displayName: string;
    let exactAddress = false;
    let place: PlaceName = { kind: 'coordinates' };
    if (input.kind === 'address') {
      setProgress('Seeking the place…');
      createFill.to(GEOCODE_END, 1500);
      ({ centre: homeLocation, displayName, exactAddress, place } = await geocodeAddress(input.address));
    } else {
      homeLocation = input.centre;
      displayName = formatCoordinates(centerOverride ?? homeLocation);
    }
    const pinpoint = homeOverride ?? exactAddress;
    homeBox.checked = pinpoint;
    homeBox.indeterminate = false;
    const data = await loadMapData({ centre: centerOverride ?? homeLocation, shape: input.shape, displayName, place, pinpoint, homeLocation });
    await draw(data, () => {
      drawnPlace = placeKey(values);
      drawnExact = exactAddress;
    });
    createFill.finish();
  } catch (error) {
    createFill.cancel();
    showError(error);
  } finally {
    setBusy(false);
    flushPendingRedraw();
  }
}

function syncMapNavigation(): void {
  const hasMatchingMap = current !== null && drawnPlace === placeKey(readForm(form));
  panControls.hidden = !hasMatchingMap;
  for (const { button } of panSteps) button.setAttribute('aria-disabled', String(busy));
  for (const { button, direction } of zoomSteps) {
    button.disabled = busy || !current || !zoomShape(current.data.request.shape, direction);
  }
  mapPosition.hidden = !hasMatchingMap || !centerOverride;
  if (centerOverride) mapCenter.value = formatCoordinates(centerOverride);
}

async function moveMap(nextCenter?: Coordinates, nextShape?: MapShape): Promise<void> {
  if (!current || busy || panControls.hidden) return;
  const { request } = current.data;
  const center = nextCenter ?? request.homeLocation ?? request.centre;
  const displayName = request.place.kind === 'coordinates' ? formatCoordinates(center) : request.displayName;

  clearTimeout(redrawTimer);
  errorBox.hidden = true;
  setBusy(true);
  createFill.start();
  try {
    const data = await loadMapData({ ...request, centre: center, shape: nextShape ?? request.shape, displayName });
    await draw(data, () => {
      centerOverride = nextCenter;
      if (nextShape) {
        const miles = (km: number) => String(Number(toMiles(km).toFixed(12)));
        if (nextShape.kind === 'circle') $<HTMLInputElement>('radius').value = miles(nextShape.radiusKm);
        else {
          $<HTMLInputElement>('width').value = miles(nextShape.widthKm);
          $<HTMLInputElement>('height').value = miles(nextShape.heightKm);
        }
      }
      drawnPlace = placeKey(readForm(form));
      syncUrl();
    });
    createFill.finish();
  } catch (error) {
    createFill.cancel();
    showError(error);
  } finally {
    setBusy(false);
    flushPendingRedraw();
  }
}

for (const { button, dx, dy } of panSteps) {
  button.addEventListener('click', () => {
    if (!current) return;
    const { bounds, request } = current.data;
    void moveMap({
      lat: request.centre.lat + dy * PAN_FRACTION * (bounds.north - bounds.south),
      lon: request.centre.lon + dx * PAN_FRACTION * (bounds.east - bounds.west),
    });
  });
}
recenterButton.addEventListener('click', () => void moveMap());
for (const { button, direction } of zoomSteps) {
  button.addEventListener('click', () => {
    const shape = current && zoomShape(current.data.request.shape, direction);
    if (shape) void moveMap(centerOverride, shape);
  });
}

let panIdleTimer: ReturnType<typeof setTimeout> | undefined;
let lastMouseX: number | undefined;
let lastMouseY: number | undefined;
function hideMouseArrows(): void {
  clearTimeout(panIdleTimer);
  panControls.dataset.input = 'mouse-idle';
}
function revealMouseArrows(event: PointerEvent): void {
  if (event.pointerType !== 'mouse') return;
  // A redraw can retarget the pointer without the user moving it.
  if (event.type === 'pointermove' && event.clientX === lastMouseX && event.clientY === lastMouseY) return;
  lastMouseX = event.clientX;
  lastMouseY = event.clientY;
  if (panControls.dataset.input !== 'mouse-active') panControls.dataset.input = 'mouse-active';
  clearTimeout(panIdleTimer);
  panIdleTimer = setTimeout(hideMouseArrows, 3000);
}
preview.addEventListener('pointerenter', revealMouseArrows);
preview.addEventListener('pointermove', revealMouseArrows);
preview.addEventListener('pointerleave', (event) => {
  if (event.pointerType === 'mouse') hideMouseArrows();
});
window.addEventListener('blur', () => {
  if (panControls.dataset.input === 'mouse-active') hideMouseArrows();
});
preview.addEventListener('pointerdown', (event) => {
  if (event.pointerType === 'mouse') return;
  clearTimeout(panIdleTimer);
  panControls.dataset.input = 'touch';
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab') return;
  clearTimeout(panIdleTimer);
  panControls.dataset.input = 'keyboard';
});

/** Re-render the current map's cached data at the new detail level. */
async function redraw(): Promise<void> {
  if (!current) return;
  if (busy) {
    redrawPending = true;
    return;
  }
  errorBox.hidden = true;
  setBusy(true);
  createFill.start();
  try {
    await draw(current.data);
    createFill.finish();
  } catch (error) {
    createFill.cancel();
    showError(error);
  } finally {
    setBusy(false);
    flushPendingRedraw();
  }
}

function flushPendingRedraw(): void {
  if (restorePending) {
    restorePending = false;
    restoreFromUrl();
    return;
  }
  if (!redrawPending) return;
  redrawPending = false;
  void redraw();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  void generate();
});
form.addEventListener('change', (event) => {
  const name = (event.target as HTMLInputElement).name;
  if (name === 'mode' || name === 'shape') syncVisibility();
});
form.addEventListener('input', (event) => {
  const name = (event.target as HTMLInputElement).name;
  if (name === 'mode' || name === 'address' || name === 'lat' || name === 'lon') {
    centerOverride = undefined;
    resetHome();
  }
});

// ---------------------------------------------------------------------------------------------
// Shareable URL: the address bar always holds the current settings. Registered after the
// listeners above, so it sees the form (and home override) once they have updated it.

const syncUrl = () => updateUrl(writeShareParams(readForm(form), homeOverride, centerOverride));

/** The settings that need the map data fetched again when they change: the place and its size. */
function placeKey(v: FormValues): string {
  const where = v.mode === 'coordinates' ? [v.lat.trim(), v.lon.trim()] : [v.address.trim()];
  const size = v.shape === 'rect' ? [v.width, v.height] : [v.radius];
  return JSON.stringify([v.mode, ...where, v.shape, ...size, centerOverride]);
}

/**
 * Back and Forward: put the entry's settings in the form and draw them, from the data in hand when
 * only the detail or the home changed. Waits for a drawing in progress to finish.
 */
let restorePending = false;
function restoreFromUrl(): void {
  if (busy) {
    restorePending = true;
    return;
  }
  clearTimeout(redrawTimer);
  const shared = readShareParams(new URLSearchParams(location.search));
  centerOverride = shared.center;
  writeForm(form, shared.values);
  syncVisibility();
  syncDetailLabels();
  resetHome();
  if (shared.home !== null) {
    homeOverride = shared.home;
    homeBox.checked = shared.home;
    homeBox.indeterminate = false;
  }
  if (!shared.hasPlace) {
    syncMapNavigation();
    return;
  }
  if (current && drawnPlace === placeKey(shared.values)) {
    const pinpoint = shared.home ?? drawnExact;
    homeBox.checked = pinpoint;
    homeBox.indeterminate = false;
    current.data = { ...current.data, request: { ...current.data.request, pinpoint } };
    void redraw();
  } else {
    void generate();
  }
}
window.addEventListener('popstate', restoreFromUrl);

// Examples: each is a share link, drawn in place (a new history step) rather than reloading.
const examples = $<HTMLDetailsElement>('examples');
examples.addEventListener('click', (event) => {
  const link = (event.target as HTMLElement).closest('a');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  examples.open = false;
  updateUrl(new URL(link.href).searchParams);
  restoreFromUrl();
});
document.addEventListener('click', (event) => {
  if (examples.open && !examples.contains(event.target as Node)) examples.open = false;
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && examples.open) {
    examples.open = false;
    examples.querySelector('summary')?.focus();
  }
});

form.addEventListener('input', syncUrl);
form.addEventListener('change', syncUrl);
form.addEventListener('input', syncMapNavigation);
form.addEventListener('change', syncMapNavigation);

// ---------------------------------------------------------------------------------------------
// Export

async function runExport(kind: 'svg' | 'png'): Promise<void> {
  if (!current || busy) return;
  const { svg, data } = current;
  const fill = exportFills[kind];
  setBusy(true);
  errorBox.hidden = true;
  // Serializing and rendering block the page, so the fill is set running before each starts.
  const size = data.features.features.length;
  fill.start();
  fill.to(kind === 'svg' ? 0.97 : 0.05, kind === 'svg' ? svgTime.fillMs(size) : 500);
  const started = performance.now();
  try {
    setProgress(kind === 'svg' ? 'Preparing SVG…' : 'Engraving a high-resolution PNG… this can take a few seconds.');
    await nextFrame();
    const text = await serializeSvg(svg);
    const base = exportBaseName(data.request);
    if (kind === 'svg') {
      download(new Blob([text], { type: 'image/svg+xml' }), `${base}.svg`);
      svgTime.record(performance.now() - started, size);
    } else {
      fill.to(0.97, pngTime.fillMs(text.length));
      await nextFrame();
      const renderStarted = performance.now();
      download(await renderPng(text, svg.height.baseVal.value > svg.width.baseVal.value), `${base}.png`);
      pngTime.record(performance.now() - renderStarted, text.length);
    }
    fill.finish();
    setProgress(`Saved ${base}.${kind}`);
  } catch (error) {
    fill.cancel();
    showError(error instanceof MapError ? error : new MapError('export-failed', undefined, { cause: error }));
  } finally {
    setBusy(false);
    flushPendingRedraw();
  }
}

// Sharing: the address bar holds every setting, so the link is the map.
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
const copyLabel = copyButton.textContent;
copyButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    copyButton.textContent = 'Link copied';
  } catch {
    copyButton.textContent = 'Copy the address bar instead';
  }
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => (copyButton.textContent = copyLabel), 2000);
});

svgButton.addEventListener('click', () => void runExport('svg'));
pngButton.addEventListener('click', () => void runExport('png'));

// ---------------------------------------------------------------------------------------------
// Startup: settings come from the URL; a link that names a place draws its map straight away.

const shared = readShareParams(new URLSearchParams(location.search));
centerOverride = shared.center;
writeForm(form, shared.values);
syncVisibility();
syncDetailLabels();
resetHome();
if (shared.home !== null) {
  homeOverride = shared.home;
  homeBox.checked = shared.home;
  homeBox.indeterminate = false;
}
updateUrl(writeShareParams(readForm(form), homeOverride, centerOverride), { replace: true });
if (shared.hasPlace) void generate();
void removeStaleBundles();
