import type { Feature, FeatureCollection, Geometry } from 'geojson';

type Props = Record<string, string | undefined>;
export type OsmFeature = Feature<Geometry, Props>;

// ---------------------------------------------------------------------------------------------
// Classification into the renderer's thematic layers.

export type OpenLandKind = 'meadow' | 'farmland' | 'heath' | 'scrub' | 'orchard' | 'wetland';
export type RoadClass = 'major' | 'minor' | 'street' | 'track';
export type PlaceRank = 'city' | 'town' | 'village' | 'hamlet' | 'suburb' | 'neighbourhood';
/** Buildings and grounds drawn as small pictures: castles, ruins, moot-halls, inns, schools, steeples, barrows. */
export type LandmarkKind = 'castle' | 'ruins' | 'hall' | 'inn' | 'school' | 'steeple' | 'barrows';
export const LANDMARK_KINDS: LandmarkKind[] = ['castle', 'ruins', 'hall', 'inn', 'school', 'steeple', 'barrows'];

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
  /** Towns and cities beyond the map's edge, for signpost arrows. */
  beyond: Place[];
  peaks: OsmFeature[];
  /** Named ridge and arête lines, used to place mountains. */
  ridges: OsmFeature[];
  /** Name points for lakes, bays and seas (vector tiles carry water names separately from shapes). */
  waterLabels: OsmFeature[];
  /** Named woods, heaths and protected areas, labelled but not drawn as outlines. */
  namedNatural: OsmFeature[];
  /** Points of interest with a picture of their own, tagged `landmark` with their LandmarkKind. */
  landmarks: OsmFeature[];
};

const PLACE_RANKS: PlaceRank[] = ['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood'];
// The drawn classes match the Roads slider's stops (src/detail.ts): highroads, roads, lanes, then tracks.
const MAJOR = new Set(['motorway', 'trunk', 'primary', 'secondary']);
const MINOR = new Set(['tertiary', 'unclassified']);
const STREET = new Set(['residential']);
const TRACK = new Set(['track', 'path']);

const isArea = (f: OsmFeature) => f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon';
const isLine = (f: OsmFeature) => f.geometry.type === 'LineString' || f.geometry.type === 'MultiLineString';

export function classify(collection: FeatureCollection): Classified {
  const out: Classified = {
    waterAreas: [],
    waterways: { river: [], canal: [], stream: [] },
    forests: [],
    openLand: { meadow: [], farmland: [], heath: [], scrub: [], orchard: [], wetland: [] },
    roads: { major: [], minor: [], street: [], track: [] },
    railways: [],
    places: [],
    beyond: [],
    peaks: [],
    ridges: [],
    waterLabels: [],
    namedNatural: [],
    landmarks: [],
  };

  for (const raw of collection.features) {
    const f = raw as OsmFeature;
    const p = f.properties ?? {};
    const { natural, landuse, waterway, railway, place } = p;
    // Junction links (`primary_link` …) draw as their parent road class.
    const highway = roadClass(p.highway);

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
      else if (STREET.has(highway)) out.roads.street.push(f);
      else if (TRACK.has(highway)) out.roads.track.push(f);
    }
    if (railway === 'rail' && isLine(f)) out.railways.push(f);
    if (natural === 'peak' && f.geometry.type === 'Point') out.peaks.push(f);
    if (natural === 'ridge' && isLine(f)) out.ridges.push(f);
    if (p.landmark && (LANDMARK_KINDS as string[]).includes(p.landmark) && f.geometry.type === 'Point') out.landmarks.push(f);
    if (p.water_label && p.name && (f.geometry.type === 'Point' || isLine(f))) out.waterLabels.push(f);
    if (p.name && isArea(f) && (p.protected_area || natural === 'wood' || landuse === 'forest' ||
      natural === 'heath' || natural === 'wetland' || natural === 'scrub')) {
      out.namedNatural.push(f);
    }

    if (place && p.name && (PLACE_RANKS as string[]).includes(place)) {
      (p.beyond ? out.beyond : out.places).push({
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

/** Castles and ruins: drawn on maps of any size and at any Settlements stop. */
export const isStronghold = (kind: string | undefined) => kind === 'castle' || kind === 'ruins';

export function roadClass(highway: string | undefined): string | undefined {
  return highway?.replace(/_link$/, '');
}

export function placeOrder(place: Place): number {
  return PLACE_RANKS.indexOf(place.rank);
}

/** Importance of places by class, below the tiles' world ranks for cities (1–10). */
const CLASS_IMPORTANCE: Record<PlaceRank, number> = { city: 10, town: 12, village: 14, hamlet: 15, suburb: 16, neighbourhood: 17 };

/**
 * How important a place is, on the tiles' rank scale (1 = a world city such as London, lower is
 * grander). Ranks 1–10 come from Natural Earth and hold worldwide, but only for cities; other places
 * carry ranks that only order them within one tile, so their class stands in instead.
 */
export function importance(place: Place): number {
  if (place.rank !== 'city' || !place.population) return CLASS_IMPORTANCE[place.rank];
  // The tile reader stores `100 - rank` as the population.
  return Math.min(CLASS_IMPORTANCE.city, Math.max(1, 100 - place.population));
}
