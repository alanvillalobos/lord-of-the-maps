import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';
import osmtogeojson from 'osmtogeojson';
import { type Coordinates, type MapShape, halfExtentsKm } from './model';

type Props = Record<string, string | undefined>;
export type OsmFeature = Feature<Geometry, Props>;

const KM_PER_DEG_LAT = 110.574;

type RawElement = { type: string; tags?: Record<string, string>; nodes?: unknown[]; geometry?: unknown[] };

/**
 * Convert Overpass JSON to GeoJSON, keep features touching the map's circle or rectangle, and fix
 * winding for d3. The coastline check comes back as a tag-only way (no geometry), which
 * osmtogeojson cannot convert, so it is removed and reported as a flag instead.
 */
export function overpassToFeatures(
  raw: unknown,
  centre: Coordinates,
  shape: MapShape,
): { features: FeatureCollection; hasCoastline: boolean } {
  const { halfW, halfH } = halfExtentsKm(shape);
  const elements = ((raw as { elements?: RawElement[] }).elements ?? []);
  const isCoastCheck = (e: RawElement) => e.type === 'way' && e.tags?.natural === 'coastline' && !e.geometry;
  const hasCoastline = elements.some(isCoastCheck);
  const converted = osmtogeojson({ ...(raw as object), elements: elements.filter((e) => !isCoastCheck(e)) }, { flatProperties: true });
  const kmPerDegLon = 111.32 * Math.cos((centre.lat * Math.PI) / 180);

  const features: Feature[] = [];
  for (const feature of converted.features) {
    if (!feature.geometry) continue;
    const box = geometryBounds(feature.geometry);
    if (!box) continue;
    // Distance from the centre to the nearest point of the feature's bounding box.
    const nearestLon = clamp(centre.lon, box[0], box[2]);
    const nearestLat = clamp(centre.lat, box[1], box[3]);
    const dx = (nearestLon - centre.lon) * kmPerDegLon;
    const dy = (nearestLat - centre.lat) * KM_PER_DEG_LAT;
    const outside = shape.kind === 'circle' ? Math.hypot(dx, dy) > halfW : Math.abs(dx) > halfW || Math.abs(dy) > halfH;
    if (outside) continue;

    features.push({ ...feature, geometry: rewindForD3(feature.geometry) } as Feature);
  }
  return { features: { type: 'FeatureCollection', features }, hasCoastline };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function eachPosition(geometry: Geometry, visit: (p: Position) => void): void {
  switch (geometry.type) {
    case 'Point':
      visit(geometry.coordinates);
      break;
    case 'MultiPoint':
    case 'LineString':
      geometry.coordinates.forEach(visit);
      break;
    case 'MultiLineString':
    case 'Polygon':
      geometry.coordinates.forEach((line) => line.forEach(visit));
      break;
    case 'MultiPolygon':
      geometry.coordinates.forEach((poly) => poly.forEach((ring) => ring.forEach(visit)));
      break;
    case 'GeometryCollection':
      geometry.geometries.forEach((g) => eachPosition(g, visit));
      break;
  }
}

function geometryBounds(geometry: Geometry): [number, number, number, number] | null {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  eachPosition(geometry, ([lon, lat]) => {
    if (lon < w) w = lon;
    if (lon > e) e = lon;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  });
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

function planarArea(ring: Position[]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  }
  // Positive for counter-clockwise rings with longitude right and latitude up.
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
  if (geometry.type === 'MultiPolygon') {
    return { ...geometry, coordinates: geometry.coordinates.map(rewindPolygon) };
  }
  return geometry;
}

// ---------------------------------------------------------------------------------------------
// Classification into the renderer's thematic layers.

export type OpenLandKind = 'meadow' | 'grass' | 'farmland' | 'heath' | 'scrub' | 'orchard' | 'wetland';
export type RoadClass = 'major' | 'minor' | 'track';
export type PlaceRank = 'city' | 'town' | 'village' | 'hamlet' | 'suburb' | 'neighbourhood';

export type Place = {
  rank: PlaceRank;
  name: string;
  population: number;
  feature: OsmFeature;
};

export type Classified = {
  waterAreas: OsmFeature[];
  waterways: { river: OsmFeature[]; canal: OsmFeature[]; stream: OsmFeature[] };
  forests: OsmFeature[];
  openLand: Record<OpenLandKind, OsmFeature[]>;
  roads: Record<RoadClass, OsmFeature[]>;
  railways: OsmFeature[];
  places: Place[];
  peaks: OsmFeature[];
  namedNatural: OsmFeature[];
  hasCoastline: boolean;
};

const PLACE_RANKS: PlaceRank[] = ['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood'];
const MAJOR = new Set(['motorway', 'trunk', 'primary']);
const MINOR = new Set(['secondary', 'tertiary', 'unclassified', 'residential']);
const TRACK = new Set(['track', 'path']);

const isArea = (f: OsmFeature) => f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon';
const isLine = (f: OsmFeature) => f.geometry.type === 'LineString' || f.geometry.type === 'MultiLineString';

export function classify(collection: FeatureCollection): Classified {
  const out: Classified = {
    waterAreas: [],
    waterways: { river: [], canal: [], stream: [] },
    forests: [],
    openLand: { meadow: [], grass: [], farmland: [], heath: [], scrub: [], orchard: [], wetland: [] },
    roads: { major: [], minor: [], track: [] },
    railways: [],
    places: [],
    peaks: [],
    namedNatural: [],
    hasCoastline: false,
  };

  for (const raw of collection.features) {
    const f = raw as OsmFeature;
    const p = f.properties ?? {};
    const { natural, landuse, waterway, railway, place } = p;
    // Junction links (`primary_link` …) draw as their parent road class.
    const highway = roadClass(p.highway);

    if (natural === 'coastline') out.hasCoastline = true;

    if (natural === 'water' && isArea(f)) out.waterAreas.push(f);
    if (waterway && isLine(f) && (waterway === 'river' || waterway === 'canal' || waterway === 'stream')) {
      out.waterways[waterway].push(f);
    }
    if ((natural === 'wood' || landuse === 'forest') && isArea(f)) out.forests.push(f);
    if (isArea(f)) {
      const kind = (natural === 'heath' || natural === 'scrub' || natural === 'wetland' ? natural : landuse) as
        | OpenLandKind
        | undefined;
      if (kind && kind in out.openLand) out.openLand[kind].push(f);
    }
    if (highway && isLine(f)) {
      if (MAJOR.has(highway)) out.roads.major.push(f);
      else if (MINOR.has(highway)) out.roads.minor.push(f);
      else if (TRACK.has(highway)) out.roads.track.push(f);
    }
    if (railway === 'rail' && isLine(f)) out.railways.push(f);
    if (natural === 'peak' && f.geometry.type === 'Point') out.peaks.push(f);
    if (p.name && isArea(f) && (natural === 'wood' || landuse === 'forest' || natural === 'heath' ||
      natural === 'wetland' || natural === 'scrub')) {
      out.namedNatural.push(f);
    }

    if (place && p.name && (PLACE_RANKS as string[]).includes(place)) {
      out.places.push({
        rank: place as PlaceRank,
        name: p.name,
        population: Number.parseInt((p.population ?? '').replace(/[^0-9]/g, ''), 10) || 0,
        feature: f,
      });
    }
  }

  // Deduplicate places that OSM maps both as a node and as an area with the same name.
  const seen = new Set<string>();
  out.places.sort((a, b) => placeOrder(a) - placeOrder(b) || b.population - a.population ||
    Number(b.feature.geometry.type === 'Point') - Number(a.feature.geometry.type === 'Point'));
  out.places = out.places.filter((pl) => {
    const key = `${pl.rank}:${pl.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return out;
}

export function roadClass(highway: string | undefined): string | undefined {
  return highway?.replace(/_link$/, '');
}

export function placeOrder(place: Place): number {
  return PLACE_RANKS.indexOf(place.rank);
}
