import { Resvg, initWasm } from '@resvg/resvg-wasm';
import wasmUrl from '@resvg/resvg-wasm/index_bg.wasm?url';
import { type MapRequest, FONT_FAMILY, MapError, PALETTE } from './model';

const kmText = (v: number) => String(Number(v.toFixed(2)));

const fontUrl = (file: string) => `${import.meta.env.BASE_URL}fonts/${file}`;

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

let embeddedFontCss: Promise<string> | null = null;
function fontFaceCss(): Promise<string> {
  embeddedFontCss ??= Promise.all([
    fetchBytes(fontUrl('im-fell-english-regular.woff2')),
    fetchBytes(fontUrl('im-fell-english-italic.woff2')),
  ]).then(([regular, italic]) => `
@font-face { font-family: '${FONT_FAMILY}'; font-style: normal; font-weight: 400;
  src: url(data:font/woff2;base64,${toBase64(regular)}) format('woff2'); }
@font-face { font-family: '${FONT_FAMILY}'; font-style: italic; font-weight: 400;
  src: url(data:font/woff2;base64,${toBase64(italic)}) format('woff2'); }`);
  embeddedFontCss.catch(() => (embeddedFontCss = null));
  return embeddedFontCss;
}

export function exportBaseName(request: MapRequest): string {
  const { lat, lon } = request.centre;
  const { shape } = request;
  const size = shape.kind === 'circle' ? kmText(shape.radiusKm) : `${kmText(shape.widthKm)}x${kmText(shape.heightKm)}`;
  return `fantasy-map-${lat.toFixed(5)}-${lon.toFixed(5)}-${size}km`;
}

/** A self-contained SVG document: inline styles, embedded fonts, XML namespaces. */
export async function serializeSvg(preview: SVGSVGElement): Promise<string> {
  try {
    const clone = preview.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    clone.setAttribute('version', '1.1');
    clone.removeAttribute('class');
    clone.removeAttribute('style');

    const palette = Object.entries(PALETTE)
      .map(([key, value]) => `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}: ${value};`)
      .join(' ');
    const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = `${await fontFaceCss()}
svg { ${palette} }
text { font-family: '${FONT_FAMILY}', serif; }`;
    clone.insertBefore(style, clone.firstChild);

    return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
  } catch (cause) {
    throw new MapError('export-failed', undefined, { cause });
  }
}

let resvgReady: Promise<Uint8Array[]> | null = null;
function prepareResvg(): Promise<Uint8Array[]> {
  // resvg needs TrueType data; it cannot read WOFF2.
  resvgReady ??= Promise.all([
    initWasm(fetch(wasmUrl)),
    fetchBytes(fontUrl('im-fell-english-regular.ttf')),
    fetchBytes(fontUrl('im-fell-english-italic.ttf')),
  ]).then(([, regular, italic]) => [regular, italic]);
  resvgReady.catch(() => (resvgReady = null));
  return resvgReady;
}

/** Rasterize the serialized SVG with its longest side at 4096 px, entirely in the browser. */
export async function renderPng(svgText: string, portrait: boolean): Promise<Blob> {
  try {
    const fontBuffers = await prepareResvg();
    const resvg = new Resvg(svgText, {
      fitTo: { mode: portrait ? 'height' : 'width', value: 4096 },
      font: { fontBuffers, defaultFontFamily: FONT_FAMILY, serifFamily: FONT_FAMILY },
      shapeRendering: 2,
      textRendering: 1,
    });
    const image = resvg.render();
    const png = image.asPng();
    image.free();
    resvg.free();
    return new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' });
  } catch (cause) {
    throw new MapError('export-failed', undefined, { cause });
  }
}

export function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
