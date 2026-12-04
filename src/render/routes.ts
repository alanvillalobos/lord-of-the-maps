import type { FeatureCollection, Position } from 'geojson';
import { PALETTE } from '../model';
import type { OsmFeature } from '../osm';
import type { RenderContext } from './context';
import { el, polyline } from './dom';
import { simplifyNetwork } from './network';
import { drawRailways } from './railways';

const collection = (features: OsmFeature[]): FeatureCollection => ({ type: 'FeatureCollection', features });

/**
 * Road styles of old hand-drawn maps: every road a single solid pen line, highroads drawn
 * heavier than roads, lanes finer and in a lighter ink; tracks and paths dotted. Railways
 * are a local-road line with cross-ties.
 */
const ROAD_STYLE = {
  major: { ink: 2.6 },
  minor: { ink: 1.3 },
  street: { ink: 1 },
  track: { ink: 1.3, dash: '0.1 4.5' },
} as const;

/** Road network tidying, in canvas pixels (2048 across); see simplifyNetwork. */
const NETWORK = { snap: 3, bridge: 16, mainBelow: 2, contract: 12, ring: 100, detour: 200, pair: 28, spur: 30, orphan: 80 };

function lines(f: OsmFeature): Position[][] {
  if (f.geometry.type === 'LineString') return [f.geometry.coordinates];
  if (f.geometry.type === 'MultiLineString') return f.geometry.coordinates;
  return [];
}

/** Layer 8: roads in four visual classes, then railways with cross-ties. Never shields or numbers. */
export function drawRoutes(ctx: RenderContext, layer: SVGGElement): void {
  const { roads } = ctx.osm;
  // Highroads, roads and lanes are tidied as one network (src/render/network.ts); tracks are a
  // dotted network of their own and drawn as they come.
  const classes = ['major', 'minor', 'street'] as const;
  const net = simplifyNetwork(
    classes.flatMap((name, cls) => roads[name].flatMap((f) =>
      lines(f).map((coords) => ({ cls, oneway: f.properties.oneway === 'yes', pts: coords.map(([lon, lat]) => ctx.proj.project(lon, lat)) })))),
    { ...NETWORK, atEdge: ([x, y]) => !ctx.proj.inside(x, y, 6) },
  );
  const drawn = classes.map((_, cls) => net.filter((l) => l.cls === cls).map((l) => polyline(l.pts)).join(''));
  const paths = {
    major: drawn[0],
    minor: drawn[1],
    street: drawn[2],
    track: roads.track.length ? ctx.proj.path(collection(roads.track)) ?? '' : '',
  };
  const line = { fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };

  // Dotted tracks first, then streets, then local roads; main roads are inked over them all.
  if (paths.track) {
    el('path', { ...line, d: paths.track, stroke: PALETTE.trailInk, 'stroke-width': ROAD_STYLE.track.ink, 'stroke-dasharray': ROAD_STYLE.track.dash }, layer);
  }
  if (paths.street) {
    el('path', { ...line, d: paths.street, stroke: PALETTE.laneInk, 'stroke-width': ROAD_STYLE.street.ink }, layer);
  }
  if (paths.minor) {
    el('path', { ...line, d: paths.minor, stroke: PALETTE.roadInk, 'stroke-width': ROAD_STYLE.minor.ink }, layer);
  }
  if (paths.major) {
    el('path', { ...line, d: paths.major, stroke: PALETTE.roadInk, 'stroke-width': ROAD_STYLE.major.ink }, layer);
  }

  drawRailways(ctx, layer, line, ROAD_STYLE.minor.ink);
}
