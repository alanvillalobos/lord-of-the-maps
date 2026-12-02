import './styles.css';
import { DAY_MS, cacheGet, cacheSet, loadFormValues, saveFormValues } from './cache';
import { download, exportBaseName, renderPng, serializeSvg } from './export';
import { geocodeAddress } from './geocode';
import { DEFAULT_FORM, computeBounds, mapCacheKey, parseInput, readForm, writeForm } from './input';
import { type Coordinates, FONT_FAMILY, MapError, type MapData } from './model';
import { overpassToFeatures } from './osm';
import { fetchOverpass } from './overpass';
import { renderMap } from './render/svg';
import { fetchTerrain } from './terrain';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>('map-form');
const createButton = $<HTMLButtonElement>('create');
const progress = $<HTMLParagraphElement>('progress');
const errorBox = $<HTMLParagraphElement>('error');
const preview = $<HTMLDivElement>('preview');
const svgButton = $<HTMLButtonElement>('download-svg');
const pngButton = $<HTMLButtonElement>('download-png');

let busy = false;
let current: { svg: SVGSVGElement; data: MapData } | null = null;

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
// UI state

function syncMode(): void {
  const mode = readForm(form).mode;
  for (const node of form.querySelectorAll<HTMLElement>('[data-mode]')) {
    node.hidden = node.dataset.mode !== mode;
  }
}

function setProgress(text: string): void {
  progress.textContent = text;
}

function showError(error: unknown): void {
  console.error(error);
  const message = error instanceof MapError ? error.userMessage : 'Something went wrong while drawing the map. Please try again.';
  errorBox.textContent = error instanceof MapError && error.code === 'invalid-input' && error.message !== error.userMessage
    ? error.message
    : message;
  errorBox.hidden = false;
  setProgress('');
}

function setBusy(value: boolean): void {
  busy = value;
  createButton.disabled = value;
  createButton.textContent = value ? 'Drawing…' : 'Create map';
  preview.classList.toggle('busy', value);
  const exportable = !value && current !== null;
  svgButton.disabled = !exportable;
  pngButton.disabled = !exportable;
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

function formatCoordinates({ lat, lon }: Coordinates): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(5)}° ${ns}, ${Math.abs(lon).toFixed(5)}° ${ew}`;
}

// ---------------------------------------------------------------------------------------------
// Generation

async function loadMapData(centre: Coordinates, radiusKm: number, displayName: string): Promise<MapData> {
  const bounds = computeBounds(centre, radiusKm);
  const key = mapCacheKey(centre, radiusKm);
  const cached = await cacheGet<MapData>(key);
  if (cached) {
    setProgress('Unrolling the cached chart…');
    return { ...cached, request: { ...cached.request, displayName } };
  }

  setProgress('Gathering rivers, roads and settlements, and surveying the heights…');
  const [raw, terrain] = await Promise.all([
    fetchOverpass(bounds, (attempt, waitMs) =>
      setProgress(`The OpenStreetMap server is busy; trying again in ${waitMs / 1000} s (retry ${attempt} of 2)…`),
    ),
    fetchTerrain(bounds),
  ]);
  setProgress('Sorting the surveyors’ notes…');
  await nextFrame();
  const features = overpassToFeatures(raw, centre, radiusKm);
  const data: MapData = { request: { centre, radiusKm, displayName }, bounds, features, terrain };
  await cacheSet(key, data, 7 * DAY_MS);
  return data;
}

async function generate(): Promise<void> {
  if (busy) return;
  errorBox.hidden = true;
  const values = readForm(form);
  await saveFormValues(values);

  setBusy(true);
  try {
    const input = parseInput(values);
    let centre: Coordinates;
    let displayName: string;
    if (input.kind === 'address') {
      setProgress('Seeking the place…');
      ({ centre, displayName } = await geocodeAddress(input.address));
    } else {
      centre = input.centre;
      displayName = formatCoordinates(centre);
    }
    computeBounds(centre, input.radiusKm); // validate before any network traffic

    const data = await loadMapData(centre, input.radiusKm, displayName);

    setProgress('Inking the map…');
    await fontsReady;
    await nextFrame();
    const { svg, stats } = renderMap(data, measure);

    // Only replace the preview once the new map is complete.
    preview.replaceChildren(svg);
    preview.classList.add('has-map');
    current = { svg, data };
    setProgress(
      `${data.request.displayName} — ${stats.settlements} settlements, ${stats.relief} hills and peaks, ${stats.labels} names.`,
    );
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  void generate();
});
form.addEventListener('change', (event) => {
  if ((event.target as HTMLInputElement).name === 'mode') syncMode();
});

// ---------------------------------------------------------------------------------------------
// Export

async function runExport(kind: 'svg' | 'png'): Promise<void> {
  if (!current || busy) return;
  const { svg, data } = current;
  setBusy(true);
  errorBox.hidden = true;
  try {
    setProgress(kind === 'svg' ? 'Preparing SVG…' : 'Engraving a 4096 px PNG… this can take a few seconds.');
    await nextFrame();
    const text = await serializeSvg(svg);
    const base = exportBaseName(data.request);
    if (kind === 'svg') {
      download(new Blob([text], { type: 'image/svg+xml' }), `${base}.svg`);
    } else {
      download(await renderPng(text), `${base}.png`);
    }
    setProgress(`Saved ${base}.${kind}`);
  } catch (error) {
    showError(error instanceof MapError ? error : new MapError('export-failed', undefined, { cause: error }));
  } finally {
    setBusy(false);
  }
}

svgButton.addEventListener('click', () => void runExport('svg'));
pngButton.addEventListener('click', () => void runExport('png'));

// ---------------------------------------------------------------------------------------------
// Startup: restore the last form values.

void (async () => {
  writeForm(form, (await loadFormValues()) ?? DEFAULT_FORM);
  syncMode();
})();
