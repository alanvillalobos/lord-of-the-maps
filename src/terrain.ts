import { type Bounds, GRID_SIZE, MapError, type TerrainGrid } from './model';

const ZOOM = 12;
const TILE = 256;
const WORLD_PX = TILE * 2 ** ZOOM;
const TILE_URL = (x: number, y: number) =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${ZOOM}/${x}/${y}.png`;

const lonToPx = (lon: number) => ((lon + 180) / 360) * WORLD_PX;
const latToPx = (lat: number) => {
  const phi = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * WORLD_PX;
};

async function loadTile(x: number, y: number): Promise<ImageBitmap> {
  let response: Response;
  try {
    response = await fetch(TILE_URL(x, y), { mode: 'cors' });
  } catch (cause) {
    throw new MapError('terrain-failed', undefined, { cause });
  }
  if (!response.ok) throw new MapError('terrain-failed', `Terrain tile ${x}/${y}: HTTP ${response.status}`);
  try {
    const blob = await response.blob();
    // Colour management or premultiplication would corrupt the encoded heights.
    return await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  } catch (cause) {
    throw new MapError('terrain-failed', 'Terrain tile could not be decoded', { cause });
  }
}

/** Fetch the Terrarium tiles that intersect the bounds and resample them into a 256 × 256 grid. */
export async function fetchTerrain(bounds: Bounds): Promise<TerrainGrid> {
  const x0 = Math.floor(lonToPx(bounds.west) / TILE);
  const x1 = Math.floor(lonToPx(bounds.east) / TILE);
  const y0 = Math.floor(latToPx(bounds.north) / TILE);
  const y1 = Math.floor(latToPx(bounds.south) / TILE);
  const cols = x1 - x0 + 1;
  const rows = y1 - y0 + 1;

  const jobs: Promise<{ x: number; y: number; image: ImageBitmap }>[] = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) jobs.push(loadTile(x, y).then((image) => ({ x, y, image })));
  }
  const tiles = await Promise.all(jobs);

  let pixels: Uint8ClampedArray;
  const width = cols * TILE;
  const height = rows * TILE;
  try {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2D canvas unavailable');
    ctx.imageSmoothingEnabled = false;
    for (const { x, y, image } of tiles) {
      ctx.drawImage(image, (x - x0) * TILE, (y - y0) * TILE);
      image.close();
    }
    pixels = ctx.getImageData(0, 0, width, height).data;
  } catch (cause) {
    throw new MapError('render-failed', 'Terrain mosaic failed', { cause });
  }

  const decode = (px: number, py: number) => {
    const cx = Math.min(width - 1, Math.max(0, px));
    const cy = Math.min(height - 1, Math.max(0, py));
    const i = (cy * width + cx) * 4;
    return pixels[i] * 256 + pixels[i + 1] + pixels[i + 2] / 256 - 32768;
  };

  const originX = x0 * TILE;
  const originY = y0 * TILE;
  const elevations = new Float32Array(GRID_SIZE * GRID_SIZE);
  const lonSpan = bounds.east - bounds.west;
  const latSpan = bounds.north - bounds.south;

  for (let j = 0; j < GRID_SIZE; j++) {
    const lat = bounds.north - ((j + 0.5) / GRID_SIZE) * latSpan;
    // Pixel centres sit at +0.5, so subtract it before bilinear interpolation.
    const py = latToPx(lat) - originY - 0.5;
    const py0 = Math.floor(py);
    const ty = py - py0;
    for (let i = 0; i < GRID_SIZE; i++) {
      const lon = bounds.west + ((i + 0.5) / GRID_SIZE) * lonSpan;
      const px = lonToPx(lon) - originX - 0.5;
      const px0 = Math.floor(px);
      const tx = px - px0;
      const top = decode(px0, py0) * (1 - tx) + decode(px0 + 1, py0) * tx;
      const bottom = decode(px0, py0 + 1) * (1 - tx) + decode(px0 + 1, py0 + 1) * tx;
      elevations[j * GRID_SIZE + i] = top * (1 - ty) + bottom * ty;
    }
  }

  return { width: GRID_SIZE, height: GRID_SIZE, elevations, bounds };
}
