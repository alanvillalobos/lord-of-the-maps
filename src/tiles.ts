import { VectorTile, classifyRings } from '@mapbox/vector-tile';
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';
import { PbfReader } from 'pbf';
import { type Bounds, type Coordinates, MapError, type MapShape, halfExtentsKm } from './model';

/**
 * Map features come from OpenMapTiles-schema vector tiles: small, CDN-cached pieces of
 * OpenStreetMap data. Each tile is tried on OpenStreetMap US (a US non-profit) first and falls back
 * to OpenFreeMap (Hungary). Both serve the same schema, so a map can mix tiles from either.
 */
export type TileSource = {
  name: string;
  template: () => Promise<string>;
  /** Most requests this source may have in flight at once. */
  maxParallel: number;
};

const OSM_US: TileSource = {
  name: 'OpenStreetMap US',
  template: async () => 'https://tiles.openstreetmap.us/vector/openmaptiles/{z}/{x}/{y}.mvt',
  maxParallel: 8,
};

let openFreeMapTemplate: Promise<string> | null = null;
const OPENFREEMAP: TileSource = {
  name: 'OpenFreeMap',
  // Its terms allow at most 4 parallel requests for downloads like this one.
  maxParallel: 4,
  // The tile URL contains the build date, so read it from the TileJSON once.
  template: () => {
    openFreeMapTemplate ??= fetch('https://tiles.openfreemap.org/planet')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((tilejson: { tiles?: string[] }) => tilejson.tiles?.[0] ?? Promise.reject(new Error('No tile URL')));
    openFreeMapTemplate.catch(() => (openFreeMapTemplate = null));
    return openFreeMapTemplate;
  },
};

export const TILE_SOURCES = [OSM_US, OPENFREEMAP];

/** Tiles in flight at once overall; each source is further limited by its own `maxParallel`. */
const CONCURRENCY = 8;
const TILE_TIMEOUT_MS = 20_000;
/** Use the most detailed zoom (≤ 14) whose tile count stays at or under this. */
const MAX_TILES = 300;
const MAX_ZOOM = 14;
/** After this many consecutive failures on the primary source, send remaining tiles to the fallback. */
const PRIMARY_FAILURE_LIMIT = 3;

// ---------------------------------------------------------------------------------------------
// Tile maths

const lonToTileX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
const latToTileY = (lat: number, z: number) => {
  const phi = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * 2 ** z;
};
const tileXToLon = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const tileYToLat = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

type TileId = { x: number; y: number; z: number };

function tilesFor(bounds: Bounds, z: number): TileId[] {
  const tiles: TileId[] = [];
  const x0 = Math.floor(lonToTileX(bounds.west, z));
  const x1 = Math.floor(lonToTileX(bounds.east, z));
  const y0 = Math.floor(latToTileY(bounds.north, z));
  const y1 = Math.floor(latToTileY(bounds.south, z));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tiles.push({ x, y, z });
  return tiles;
}

export function chooseZoom(bounds: Bounds): number {
  for (let z = MAX_ZOOM; z > 8; z--) if (tilesFor(bounds, z).length <= MAX_TILES) return z;
  return 8;
}

// ---------------------------------------------------------------------------------------------
// Fetching

const inFlight = new Map<TileSource, number>();
const waiting = new Map<TileSource, (() => void)[]>();

/** Run `task` once fewer than `source.maxParallel` requests to that source are in flight. */
async function limited<T>(source: TileSource, task: () => Promise<T>): Promise<T> {
  while ((inFlight.get(source) ?? 0) >= source.maxParallel) {
    await new Promise<void>((resolve) => waiting.set(source, [...(waiting.get(source) ?? []), resolve]));
  }
  inFlight.set(source, (inFlight.get(source) ?? 0) + 1);
  try {
    return await task();
  } finally {
    inFlight.set(source, (inFlight.get(source) ?? 1) - 1);
    waiting.get(source)?.shift()?.();
  }
}

async function fetchTileFrom(source: TileSource, tile: TileId): Promise<Uint8Array | null> {
  return limited(source, () => fetchTileUnlimited(source, tile));
}

async function fetchTileUnlimited(source: TileSource, tile: TileId): Promise<Uint8Array | null> {
  const url = (await source.template())
    .replace('{z}', String(tile.z))
    .replace('{x}', String(tile.x))
    .replace('{y}', String(tile.y));
  const response = await fetch(url, { signal: AbortSignal.timeout(TILE_TIMEOUT_MS) });
  // Empty tiles (open ocean, empty land) may come back as "no content".
  if (response.status === 204 || response.status === 404) return null;
  if (!response.ok) throw new Error(`${source.name} HTTP ${response.status}`);
  let bytes = new Uint8Array(await response.arrayBuffer());
  // Some servers send gzip-compressed tiles without a Content-Encoding header.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return bytes;
}

export type TileProgress = (done: number, total: number, source: string) => void;

/** Fetch every tile covering the bounds and convert them to GeoJSON features in tag-style properties. */
export async function fetchMapFeatures(
  bounds: Bounds,
  centre: Coordinates,
  shape: MapShape,
  onProgress?: TileProgress,
): Promise<{ features: FeatureCollection; zoom: number }> {
  const zoom = chooseZoom(bounds);
  const tiles = tilesFor(bounds, zoom);
  const decoded: Feature[][] = new Array(tiles.length);
  let done = 0;
  let primaryFailures = 0;
  let lastSource = TILE_SOURCES[0].name;
  let next = 0;

  const worker = async () => {
    while (next < tiles.length) {
      const index = next++;
      const tile = tiles[index];
      let bytes: Uint8Array | null = null;
      let fetched = false;
      const sources = primaryFailures >= PRIMARY_FAILURE_LIMIT ? TILE_SOURCES.slice(1) : TILE_SOURCES;
      const errors: string[] = [];
      for (const source of sources) {
        try {
          bytes = await fetchTileFrom(source, tile);
          fetched = true;
          lastSource = source.name;
          if (source === TILE_SOURCES[0]) primaryFailures = 0;
          break;
        } catch (error) {
          if (source === TILE_SOURCES[0]) primaryFailures++;
          errors.push(error instanceof Error ? error.message : String(error));
        }
      }
      if (!fetched) throw new MapError('tiles-failed', `Tile ${tile.z}/${tile.x}/${tile.y}: ${errors.join('; ')}`);
      decoded[index] = bytes ? decodeTile(bytes, tile) : [];
      onProgress?.(++done, tiles.length, lastSource);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tiles.length) }, worker));

  const all = collapseDualCarriageways(stitchLines(decoded.flat(), zoom));
  const inside = keepInside(all, centre, shape);
  // Detailed tiles name only nearby water; the names of large bays and seas come from a few
  // regional tiles. Their name lines often run beyond the map, so they skip the inside filter.
  const known = new Set(inside.map((f) => f.properties?.water_label && f.properties.name).filter(Boolean));
  const [seaFeatures, neighbours] = await Promise.all([fetchSeaNames(bounds, zoom), fetchNeighbours(centre, shape, inside)]);
  const seaNames = seaFeatures.filter((f) => !known.has(f.properties?.name));
  return { features: { type: 'FeatureCollection', features: [...inside, ...seaNames, ...neighbours] }, zoom };
}

/** Fetch one tile from the first source that answers, or nothing: for optional extras. */
async function fetchOptionalTile(tile: TileId): Promise<Feature[]> {
  for (const source of TILE_SOURCES) {
    try {
      const bytes = await fetchTileFrom(source, tile);
      return bytes ? decodeTile(bytes, tile) : [];
    } catch {
      // Try the next source.
    }
  }
  return [];
}

/** How far from the centre to look for a larger town or city beyond the map's edge. */
export function neighbourReachKm(shape: MapShape): number {
  const { halfW, halfH } = halfExtentsKm(shape);
  return Math.min(100, Math.max(30, 4 * Math.max(halfW, halfH)));
}

/**
 * Coarse tiles for cities further off. A city's map looks wide, at major cities only (zoom 4 carries
 * ranks 1–5); other maps look nearer, at any city (zoom 6 reaches down to Oxford and Cheltenham).
 */
const FAR_FROM_CITY = { reachKm: 400, zoom: 4, maxTiles: 2 };
const FAR_FROM_TOWN = { reachKm: 150, zoom: 6, maxTiles: 4 };
/** On a city's map, other cities this many ranks smaller still count (matches the signposts' rule). */
const FAR_RANK_SLACK = 4;
const SETTLEMENTS = new Set(['city', 'town', 'village', 'hamlet']);

/** The tiles' importance rank of a city feature (1 = a world city), or undefined for other places. */
function cityRank(f: Feature): number | undefined {
  const p = f.properties ?? {};
  return p.place === 'city' && f.geometry.type === 'Point' ? 100 - Number(p.population) : undefined;
}

/**
 * Towns and cities beyond the map's edge, tagged `beyond` so the map can point arrows at them.
 * Nearby towns (and villages, on a map with no settlement of its own) come from a few regional
 * tiles; cities further off from one to four coarse tiles, so London can point to Paris and a
 * Cotswold village to Oxford. Missing tiles are skipped.
 */
async function fetchNeighbours(centre: Coordinates, shape: MapShape, onMap: Feature[]): Promise<Feature[]> {
  const kmPerDegLon = 111.32 * Math.cos((centre.lat * Math.PI) / 180);
  const kmFrom = (f: Feature) => {
    const [lon, lat] = (f.geometry as GeoJSON.Point).coordinates;
    return Math.hypot((lon - centre.lon) * kmPerDegLon, (lat - centre.lat) * KM_PER_DEG_LAT);
  };
  const around = (reach: number): Bounds => ({
    south: centre.lat - reach / KM_PER_DEG_LAT,
    north: centre.lat + reach / KM_PER_DEG_LAT,
    west: centre.lon - reach / kmPerDegLon,
    east: centre.lon + reach / kmPerDegLon,
  });
  // The most detailed zoom from `zoom` down whose tiles stay within `maxTiles`.
  const fetchAround = async (reach: number, zoom: number, maxTiles: number) => {
    let z = zoom;
    while (z > 0 && tilesFor(around(reach), z).length > maxTiles) z--;
    return (await Promise.all(tilesFor(around(reach), z).map(fetchOptionalTile))).flat();
  };

  const isPoint = (f: Feature) => f.geometry.type === 'Point';
  const homeRank = Math.min(...onMap.map(cityRank).filter((r): r is number => r !== undefined));
  const settled = onMap.some((f) => isPoint(f) && SETTLEMENTS.has(f.properties?.place));
  const nearClasses = settled ? ['city', 'town'] : ['city', 'town', 'village'];
  const reach = neighbourReachKm(shape);
  const far = Number.isFinite(homeRank) ? FAR_FROM_CITY : FAR_FROM_TOWN;
  const [nearTiles, farTiles] = await Promise.all([
    fetchAround(reach, 10, 9),
    fetchAround(far.reachKm, far.zoom, far.maxTiles),
  ]);
  const candidates = [
    ...nearTiles.filter((f) => isPoint(f) && nearClasses.includes(f.properties?.place) && kmFrom(f) <= reach),
    ...farTiles.filter((f) => (cityRank(f) ?? Infinity) <= homeRank + FAR_RANK_SLACK && kmFrom(f) <= far.reachKm),
  ];
  const inside = new Set(keepInside(candidates, centre, shape));
  const seen = new Set<string>();
  return candidates.filter((f) => {
    const p = f.properties ?? {};
    if (inside.has(f) || seen.has(p.name)) return false;
    seen.add(p.name);
    p.beyond = 'yes';
    return true;
  });
}

/** Zoom of the regional tiles that carry the names of large bays and seas. */
const REGIONAL_ZOOM = 10;
const SEA_LABELS = new Set(['bay', 'ocean', 'sea', 'strait']);

/**
 * Name lines of bays and seas from the 1–4 regional tiles covering the map. These are extras:
 * a tile that cannot be fetched is skipped rather than failing the map.
 */
async function fetchSeaNames(bounds: Bounds, zoom: number): Promise<Feature[]> {
  if (zoom <= REGIONAL_ZOOM) return [];
  const tiles = tilesFor(bounds, REGIONAL_ZOOM);
  const pieces = await Promise.all(tiles.map(fetchOptionalTile));
  const names = pieces.flat().filter((f) => SEA_LABELS.has(String(f.properties?.water_label)) && f.geometry.type !== 'Point');
  return stitchLines(names, REGIONAL_ZOOM);
}

// ---------------------------------------------------------------------------------------------
// Decoding: OpenMapTiles schema → OSM-style tags the classifier understands

type Props = Record<string, string | undefined>;

const LANDCOVER: Record<string, Props> = {
  wood: { natural: 'wood' },
  forest: { landuse: 'forest' },
  scrub: { natural: 'scrub' },
  heath: { natural: 'heath' },
  meadow: { landuse: 'meadow' },
  grassland: { landuse: 'meadow' },
  fell: { landuse: 'meadow' },
  farmland: { landuse: 'farmland' },
  farm: { landuse: 'farmland' },
  orchard: { landuse: 'orchard' },
  vineyard: { landuse: 'orchard' },
};
const WATER_CLASSES = new Set(['ocean', 'lake', 'river', 'pond', 'basin', 'reservoir', 'lagoon']);
const ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
const PLACE_CLASSES = new Set(['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood']);
const PARK_CLASSES = new Set(['national_park', 'nature_reserve', 'protected_area', 'state_park', 'wilderness_area']);

/**
 * The points of interest that have a place on an old map, by the drawing they get (see
 * src/render/landmarks.ts). Everything else in the layer (shops, parking, bus stops…) is left out,
 * as are kindergartens, hotels and courthouses: mostly preschools, chains and offices.
 */
function landmarkKind(cls: string | undefined, subclass: string | undefined): string | undefined {
  switch (cls) {
    case 'castle':
      return subclass === 'ruins' ? 'ruins' : 'castle';
    case 'town_hall':
      return subclass === 'townhall' ? 'hall' : undefined;
    case 'beer':
      return subclass === 'pub' ? 'inn' : undefined;
    case 'lodging':
      return subclass === 'guest_house' || subclass === 'hostel' ? 'inn' : undefined;
    case 'school':
      return subclass === 'school' ? 'school' : undefined;
    case 'place_of_worship':
      return 'steeple';
    case 'cemetery':
      return 'barrows';
    default:
      return undefined;
  }
}

/** Translate one tile feature, or return null for features the renderer does not draw. */
function tagsFor(layer: string, p: Record<string, unknown>, type: number): Props | null {
  const s = (k: string) => (p[k] === undefined || p[k] === null ? undefined : String(p[k]));
  const name = s('name:latin') ?? s('name');
  const cls = s('class');
  const subclass = s('subclass');
  const isLine = type === 2;
  const isArea = type === 3;
  switch (layer) {
    case 'landcover': {
      if (!isArea) return null;
      if (cls === 'wetland') return { natural: 'wetland' };
      const tags = LANDCOVER[subclass ?? ''] ?? (cls === 'wood' ? { natural: 'wood' } : null);
      return tags ? { ...tags } : null;
    }
    case 'water':
      return isArea && cls && WATER_CLASSES.has(cls) ? { natural: 'water', water: cls } : null;
    case 'waterway':
      return isLine && (cls === 'river' || cls === 'stream' || cls === 'canal') ? { waterway: cls, name } : null;
    case 'transportation': {
      if (!isLine) return null;
      // Main lines only: no yard, siding, spur or crossover track, and nothing in tunnel, which old
      // maps leave out and which in a city is a tangle of lines under the streets.
      if (cls === 'rail') return subclass === 'rail' && !s('service') && s('brunnel') !== 'tunnel' ? { railway: 'rail' } : null;
      // Ramps, slip roads and interchange loops are left out: each road should read as one line.
      if (s('ramp') === '1') return null;
      // One-way flags let divided roads (two carriageways) be collapsed to a single line later.
      const oneway = s('oneway') === '1' || s('oneway') === '-1' ? 'yes' : undefined;
      if (cls && ROAD_CLASSES.has(cls)) return { highway: cls, oneway };
      // OpenMapTiles merges residential and unclassified roads into "minor".
      if (cls === 'minor') return { highway: 'residential' };
      if (cls === 'track') return { highway: 'track' };
      if (cls === 'path' && (subclass === 'path' || subclass === 'bridleway')) return { highway: 'path' };
      return null;
    }
    case 'mountain_peak':
      if (type === 1 && (cls === 'peak' || cls === 'volcano')) return { natural: 'peak', name, ele: s('ele') };
      if (isLine && (cls === 'ridge' || cls === 'arete')) return { natural: 'ridge', name };
      return null;
    case 'place':
      if (type !== 1 || !name || !cls || !PLACE_CLASSES.has(cls)) return null;
      // No population in the schema; its importance rank (1 = most important) stands in for it.
      return { place: cls, name, population: String(Math.max(0, 100 - Number(s('rank') ?? 50))) };
    case 'water_name':
      // Points for small water; big lakes are named along a centre line instead.
      return (type === 1 || isLine) && name ? { water_label: cls ?? 'lake', name } : null;
    case 'park':
      return isArea && name && cls && PARK_CLASSES.has(cls) ? { protected_area: cls, name } : null;
    case 'poi': {
      const landmark = type === 1 ? landmarkKind(cls, subclass) : undefined;
      return landmark ? { landmark, name, rank: s('rank') } : null;
    }
    default:
      return null;
  }
}

type XY = { x: number; y: number };

/** Clip a ring to the tile square (Sutherland–Hodgman), so neighbouring tiles abut instead of overlap. */
function clipRing(ring: XY[], size: number): XY[] {
  let out = ring;
  const edges: [(p: XY) => boolean, (a: XY, b: XY) => XY][] = [
    [(p) => p.x >= 0, (a, b) => ({ x: 0, y: a.y + ((b.y - a.y) * (0 - a.x)) / (b.x - a.x) })],
    [(p) => p.x <= size, (a, b) => ({ x: size, y: a.y + ((b.y - a.y) * (size - a.x)) / (b.x - a.x) })],
    [(p) => p.y >= 0, (a, b) => ({ x: a.x + ((b.x - a.x) * (0 - a.y)) / (b.y - a.y), y: 0 })],
    [(p) => p.y <= size, (a, b) => ({ x: a.x + ((b.x - a.x) * (size - a.y)) / (b.y - a.y), y: size })],
  ];
  for (const [inside, intersect] of edges) {
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const current = input[i];
      const previous = input[(i + input.length - 1) % input.length];
      if (inside(current)) {
        if (!inside(previous)) out.push(intersect(previous, current));
        out.push(current);
      } else if (inside(previous)) {
        out.push(intersect(previous, current));
      }
    }
    if (out.length === 0) break;
  }
  return out;
}

/** Clip a polyline to the tile square (Liang–Barsky per segment), returning the inside runs. */
function clipLine(line: XY[], size: number): XY[][] {
  const runs: XY[][] = [];
  let run: XY[] = [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    let t0 = 0;
    let t1 = 1;
    let visible = true;
    for (const [p, q] of [[-dx, a.x], [dx, size - a.x], [-dy, a.y], [dy, size - a.y]]) {
      if (p === 0) {
        if (q < 0) visible = false;
      } else {
        const t = q / p;
        if (p < 0) t0 = Math.max(t0, t);
        else t1 = Math.min(t1, t);
      }
    }
    if (!visible || t0 > t1) {
      if (run.length > 1) runs.push(run);
      run = [];
      continue;
    }
    const start = { x: a.x + dx * t0, y: a.y + dy * t0 };
    const end = { x: a.x + dx * t1, y: a.y + dy * t1 };
    if (run.length === 0) run.push(start);
    run.push(end);
    if (t1 < 1) {
      if (run.length > 1) runs.push(run);
      run = [];
    }
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

function decodeTile(bytes: Uint8Array, tile: TileId): Feature[] {
  const vt = new VectorTile(new PbfReader(bytes));
  const features: Feature[] = [];
  for (const [layerName, layer] of Object.entries(vt.layers)) {
    const size = layer.extent;
    const toLonLat = (p: XY): Position => [
      tileXToLon(tile.x + p.x / size, tile.z),
      tileYToLat(tile.y + p.y / size, tile.z),
    ];
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      const tags = tagsFor(layerName, feature.properties, feature.type);
      if (!tags) continue;
      const geometry = feature.loadGeometry() as XY[][];
      let geo: Geometry | null = null;

      if (feature.type === 1) {
        // Points in the tile buffer belong to the neighbouring tile; keeping them would duplicate.
        const p = geometry[0]?.[0];
        if (p && p.x >= 0 && p.y >= 0 && p.x < size && p.y < size) geo = { type: 'Point', coordinates: toLonLat(p) };
      } else if (feature.type === 2) {
        const runs = geometry.flatMap((line) => clipLine(line, size)).map((run) => run.map(toLonLat));
        if (runs.length) geo = runs.length === 1 ? { type: 'LineString', coordinates: runs[0] } : { type: 'MultiLineString', coordinates: runs };
      } else if (feature.type === 3) {
        let clipped = false;
        const polygons = classifyRings(geometry as never)
          .map((rings: XY[][]) =>
            rings
              .map((ring) => {
                const out = clipRing(ring, size);
                if (out.length !== ring.length) clipped = true;
                return out;
              })
              .filter((ring) => ring.length >= 3)
              .map((ring) => {
                const coords = ring.map(toLonLat);
                coords.push(coords[0]);
                return coords;
              }),
          )
          .filter((rings: Position[][]) => rings.length > 0);
        if (polygons.length) {
          geo = polygons.length === 1 ? { type: 'Polygon', coordinates: polygons[0] } : { type: 'MultiPolygon', coordinates: polygons };
          // A piece cut at a tile edge belongs to something larger; detail filters must not drop it by size.
          if (clipped) tags.tile_piece = 'yes';
        }
      }
      if (geo) features.push({ type: 'Feature', properties: tags, geometry: rewindForD3(geo) });
    }
  }
  return features;
}

// ---------------------------------------------------------------------------------------------
// Lines cut at tile edges are joined back together (by matching endpoints within the same kind),
// so rivers can carry one label and dashed paths keep an even rhythm.

/**
 * Each tile simplifies its own geometry, so the two halves of a line cut at a tile edge end a metre
 * or so apart rather than at exactly the same point. Only ends lying on a tile edge are joined
 * (ordinary road junctions are left alone), matching within JOIN_TOLERANCE degrees (about 3 m).
 */
const JOIN_TOLERANCE = 3e-5;
/** How close (in tile units) an end must be to a tile edge to count as a cut. */
const EDGE_TOLERANCE = 1e-3;

function joinPieces(lines: Position[][], z: number): Position[][] {
  const onEdge = ([lon, lat]: Position) => {
    const fx = lonToTileX(lon, z);
    const fy = latToTileY(lat, z);
    return Math.abs(fx - Math.round(fx)) < EDGE_TOLERANCE || Math.abs(fy - Math.round(fy)) < EDGE_TOLERANCE;
  };
  const cell = (p: Position) => [Math.round(p[0] / 1e-4), Math.round(p[1] / 1e-4)];
  const endpoints = new Map<string, { line: number; atStart: boolean }[]>();
  lines.forEach((line, i) => {
    for (const atStart of [true, false]) {
      const p = atStart ? line[0] : line[line.length - 1];
      if (!onEdge(p)) continue;
      const [cx, cy] = cell(p);
      const k = `${cx},${cy}`;
      endpoints.set(k, [...(endpoints.get(k) ?? []), { line: i, atStart }]);
    }
  });
  const used = new Uint8Array(lines.length);
  const near = (a: Position, b: Position) =>
    Math.abs(a[0] - b[0]) <= JOIN_TOLERANCE && Math.abs(a[1] - b[1]) <= JOIN_TOLERANCE;
  /** An unused piece with a cut end near `p`, oriented so that it continues from `p`. */
  const takeNear = (p: Position): Position[] | null => {
    if (!onEdge(p)) return null;
    const [cx, cy] = cell(p);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const { line, atStart } of endpoints.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (used[line]) continue;
          const pts = lines[line];
          if (!near(atStart ? pts[0] : pts[pts.length - 1], p)) continue;
          used[line] = 1;
          return atStart ? pts : [...pts].reverse();
        }
      }
    }
    return null;
  };

  const merged: Position[][] = [];
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    // Grow forwards in place, then collect backward pieces and prepend them once.
    const line = [...lines[i]];
    for (let next = takeNear(line[line.length - 1]); next; next = takeNear(line[line.length - 1])) {
      for (let k = 1; k < next.length; k++) line.push(next[k]);
    }
    const before: Position[] = [];
    for (let prev = takeNear(before.length ? before[0] : line[0]); prev; prev = takeNear(before[0])) {
      // `prev` runs away from the current start; reversed, it leads into it.
      const lead = [...prev].reverse();
      lead.pop();
      before.unshift(...lead);
    }
    merged.push(before.length ? before.concat(line) : line);
  }
  return merged;
}

// ---------------------------------------------------------------------------------------------
// Divided roads (freeways, dual carriageways) are mapped as two one-way lines a few tens of metres
// apart, which draw as a doubled road. Where two one-way lines of the same class run side by side
// in opposite directions, only one is kept: at most ~20 m off the true centre, invisible at map scale.

const TWIN_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
/** Carriageways further apart than this (metres) are separate roads. */
const TWIN_DISTANCE_M = 60;
/** Share of a line's length that must run beside an opposite twin for it to count as one half. */
const TWIN_SHARE = 0.5;
const SAMPLE_STEP_M = 30;
const CELL_M = 100;

type Seg = { line: number; ax: number; ay: number; bx: number; by: number; ux: number; uy: number };

/** Join one-way pieces end-to-start (they share exact nodes at junctions) into whole carriageways. */
function chainCarriageways(pieces: { coords: Position[]; cls: string }[]): { coords: Position[]; cls: string }[] {
  const key = (p: Position) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`;
  const byStart = new Map<string, number[]>();
  const byEnd = new Map<string, number[]>();
  pieces.forEach((piece, i) => {
    const s = key(piece.coords[0]);
    const e = key(piece.coords[piece.coords.length - 1]);
    byStart.set(s, [...(byStart.get(s) ?? []), i]);
    byEnd.set(e, [...(byEnd.get(e) ?? []), i]);
  });
  const used = new Uint8Array(pieces.length);
  const chains: { coords: Position[]; cls: string }[] = [];
  const kx = Math.cos(((pieces[0]?.coords[0][1] ?? 0) * Math.PI) / 180);
  /** Unit direction from a to b, with longitude shrunk to match latitude. */
  const dir = (a: Position, b: Position): [number, number] => {
    const dx = (b[0] - a[0]) * kx;
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    return [dx / len, dy / len];
  };
  /**
   * Direction over the first ~30 m of `pts` (from its start), so a few metres of jog where pieces
   * meet don't decide it: the U-turn at a divided street's end is often spread over several tiny pieces.
   */
  const reach = 30 / 110_574;
  const lead = (pts: Position[]): [number, number] => {
    let k = 1;
    while (k < pts.length - 1 && Math.hypot((pts[k][0] - pts[0][0]) * kx, pts[k][1] - pts[0][1]) < reach) k++;
    return dir(pts[0], pts[k]);
  };
  /** Direction arriving at the end of `pts`, over its last ~30 m. */
  const trail = (pts: Position[]): [number, number] => {
    const [x, y] = lead([...pts].reverse());
    return [-x, -y];
  };
  for (let i = 0; i < pieces.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const { cls } = pieces[i];
    const coords = [...pieces[i].coords];
    // The piece that carries on most nearly straight from `at` (travelling `[ux, uy]`). Where a
    // divided street ends, its two halves meet at one node; chaining them there would make one
    // line running out along one half and back along the other, which can never be paired with
    // a twin and so stays doubled. A join that turns back on itself is never made.
    const next = (map: Map<string, number[]>, at: Position, [ux, uy]: [number, number], forward: boolean) => {
      let best: number | undefined;
      let bestStraight = 0;
      for (const j of map.get(key(at)) ?? []) {
        if (used[j] || pieces[j].cls !== cls) continue;
        const c = pieces[j].coords;
        const [vx, vy] = forward ? lead(c) : trail(c);
        const straight = ux * vx + uy * vy;
        if (straight > bestStraight) [best, bestStraight] = [j, straight];
      }
      return best;
    };
    const tail = () => trail(coords);
    for (let j = next(byStart, coords[coords.length - 1], tail(), true); j !== undefined; j = next(byStart, coords[coords.length - 1], tail(), true)) {
      used[j] = 1;
      for (let k = 1; k < pieces[j].coords.length; k++) coords.push(pieces[j].coords[k]);
    }
    const before: Position[] = [];
    const head = () => lead(before.length ? [...before, ...coords] : coords);
    for (let j = next(byEnd, before[0] ?? coords[0], head(), false); j !== undefined; j = next(byEnd, before[0] ?? coords[0], head(), false)) {
      used[j] = 1;
      before.unshift(...pieces[j].coords.slice(0, -1));
    }
    chains.push({ coords: before.length ? before.concat(coords) : coords, cls });
  }
  return chains;
}

function collapseDualCarriageways(features: Feature[]): Feature[] {
  const others: Feature[] = [];
  const pieces: { coords: Position[]; cls: string }[] = [];
  for (const f of features) {
    const p = f.properties as Props | null;
    if (f.geometry.type === 'LineString' && p?.oneway === 'yes' && p.highway && TWIN_CLASSES.has(p.highway)) {
      pieces.push({ coords: f.geometry.coordinates, cls: p.highway });
    } else {
      others.push(f);
    }
  }
  if (pieces.length < 2) return features;
  const candidates = chainCarriageways(pieces).map((c) => ({ ...c, pts: [] as [number, number][] }));

  // Local metric coordinates (equirectangular is exact enough over a map-sized area).
  const lat0 = candidates[0].coords[0][1];
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110_574;
  const grid = new Map<string, Seg[]>();
  candidates.forEach((c, line) => {
    c.pts = c.coords.map(([lon, lat]) => [lon * kx, lat * ky]);
    for (let i = 1; i < c.pts.length; i++) {
      const [ax, ay] = c.pts[i - 1];
      const [bx, by] = c.pts[i];
      const len = Math.hypot(bx - ax, by - ay);
      if (len === 0) continue;
      const seg: Seg = { line, ax, ay, bx, by, ux: (bx - ax) / len, uy: (by - ay) / len };
      for (let gx = Math.floor(Math.min(ax, bx) / CELL_M); gx <= Math.floor(Math.max(ax, bx) / CELL_M); gx++) {
        for (let gy = Math.floor(Math.min(ay, by) / CELL_M); gy <= Math.floor(Math.max(ay, by) / CELL_M); gy++) {
          const k = `${gx},${gy}`;
          const list = grid.get(k);
          if (list) list.push(seg);
          else grid.set(k, [seg]);
        }
      }
    }
  });

  const distance = (x: number, y: number, s: Seg) => {
    const t = Math.max(0, Math.min(1, ((x - s.ax) * s.ux + (y - s.ay) * s.uy) / Math.hypot(s.bx - s.ax, s.by - s.ay)));
    return Math.hypot(x - (s.ax + (s.bx - s.ax) * t), y - (s.ay + (s.by - s.ay) * t));
  };

  // For each carriageway: what share of it runs beside an opposite twin, and which line that twin mostly is.
  const share: number[] = [];
  const partner: number[] = [];
  candidates.forEach((c, line) => {
    let total = 0;
    let twinned = 0;
    const tally = new Map<number, number>();
    for (let i = 1; i < c.pts.length; i++) {
      const [ax, ay] = c.pts[i - 1];
      const [bx, by] = c.pts[i];
      const len = Math.hypot(bx - ax, by - ay);
      if (len === 0) continue;
      const ux = (bx - ax) / len;
      const uy = (by - ay) / len;
      const steps = Math.max(1, Math.round(len / SAMPLE_STEP_M));
      for (let k = 0; k < steps; k++) {
        const x = ax + (bx - ax) * ((k + 0.5) / steps);
        const y = ay + (by - ay) * ((k + 0.5) / steps);
        const weight = len / steps;
        total += weight;
        let best: Seg | null = null;
        let bestDistance = TWIN_DISTANCE_M;
        const gx = Math.floor(x / CELL_M);
        const gy = Math.floor(y / CELL_M);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (const s of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
              if (s.line === line || candidates[s.line].cls !== c.cls || ux * s.ux + uy * s.uy >= -0.7) continue;
              const d = distance(x, y, s);
              if (d <= bestDistance) {
                bestDistance = d;
                best = s;
              }
            }
          }
        }
        if (best) {
          twinned += weight;
          tally.set(best.line, (tally.get(best.line) ?? 0) + weight);
        }
      }
    }
    share[line] = total ? twinned / total : 0;
    partner[line] = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1;
  });

  // Keep exactly one of each pair, by a rule that doesn't depend on the road's compass direction:
  // a twinned carriageway is dropped if its twin is kept (the twin is not itself mostly twinned,
  // e.g. a longer line it runs beside, or the pair's lower-numbered member).
  const kept = candidates.filter((_, line) => {
    if (share[line] < TWIN_SHARE) return true;
    const p = partner[line];
    if (p < 0) return true;
    return !(share[p] < TWIN_SHARE || p < line);
  });
  return [
    ...others,
    ...kept.map((c): Feature => ({
      type: 'Feature',
      properties: { highway: c.cls, oneway: 'yes' },
      geometry: { type: 'LineString', coordinates: c.coords },
    })),
  ];
}

function stitchLines(features: Feature[], z: number): Feature[] {
  const out: Feature[] = [];
  const groups = new Map<string, Position[][]>();
  const props = new Map<string, Props>();
  for (const f of features) {
    const g = f.geometry;
    if (g.type !== 'LineString' && g.type !== 'MultiLineString') {
      out.push(f);
      continue;
    }
    const p = f.properties as Props;
    const key = JSON.stringify(p);
    props.set(key, p);
    const list = groups.get(key) ?? [];
    if (g.type === 'LineString') list.push(g.coordinates);
    else list.push(...g.coordinates);
    groups.set(key, list);
  }

  for (const [key, lines] of groups) {
    const merged = joinPieces(lines, z);
    const p = props.get(key)!;
    for (const line of merged) out.push({ type: 'Feature', properties: p, geometry: { type: 'LineString', coordinates: line } });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Shape filtering and d3 winding

const KM_PER_DEG_LAT = 110.574;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function geometryBounds(geometry: Geometry): [number, number, number, number] | null {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  const visit = ([lon, lat]: Position) => {
    if (lon < w) w = lon;
    if (lon > e) e = lon;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  };
  switch (geometry.type) {
    case 'Point':
      visit(geometry.coordinates);
      break;
    case 'LineString':
      geometry.coordinates.forEach(visit);
      break;
    case 'MultiLineString':
    case 'Polygon':
      geometry.coordinates.forEach((l) => l.forEach(visit));
      break;
    case 'MultiPolygon':
      geometry.coordinates.forEach((poly) => poly.forEach((r) => r.forEach(visit)));
      break;
    default:
      return null;
  }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

/** Keep features that touch the map's circle or rectangle. */
function keepInside(features: Feature[], centre: Coordinates, shape: MapShape): Feature[] {
  const { halfW, halfH } = halfExtentsKm(shape);
  const kmPerDegLon = 111.32 * Math.cos((centre.lat * Math.PI) / 180);
  return features.filter((f) => {
    const box = geometryBounds(f.geometry);
    if (!box) return false;
    const dx = (clamp(centre.lon, box[0], box[2]) - centre.lon) * kmPerDegLon;
    const dy = (clamp(centre.lat, box[1], box[3]) - centre.lat) * KM_PER_DEG_LAT;
    return shape.kind === 'circle' ? Math.hypot(dx, dy) <= halfW : Math.abs(dx) <= halfW && Math.abs(dy) <= halfH;
  });
}

function planarArea(ring: Position[]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  }
  return sum / 2;
}

/**
 * d3-geo treats polygons spherically: exterior rings must be clockwise and holes counter-clockwise,
 * otherwise a small lake is read as "the whole world except this lake".
 */
function rewindPolygon(rings: Position[][]): Position[][] {
  return rings.map((ring, index) => {
    const ccw = planarArea(ring) > 0;
    const wantCcw = index > 0;
    return ccw === wantCcw ? ring : [...ring].reverse();
  });
}

function rewindForD3(geometry: Geometry): Geometry {
  if (geometry.type === 'Polygon') return { ...geometry, coordinates: rewindPolygon(geometry.coordinates) };
  if (geometry.type === 'MultiPolygon') return { ...geometry, coordinates: geometry.coordinates.map(rewindPolygon) };
  return geometry;
}

/** Tile grid helpers for the renderer: tile edges are straight lines in Web Mercator. */
export const tileMath = { lonToTileX, latToTileY, tileXToLon, tileYToLat };
