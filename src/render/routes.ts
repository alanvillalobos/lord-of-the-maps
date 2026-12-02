import type { FeatureCollection, Position } from 'geojson';
import { PALETTE } from '../model';
import type { OsmFeature } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { el, n, resample } from './dom';

const collection = (features: OsmFeature[]): FeatureCollection => ({ type: 'FeatureCollection', features });

const ROAD_STYLE = {
  major: { ink: 3.0, casing: 7.0, dash: undefined },
  minor: { ink: 1.8, casing: 4.5, dash: undefined },
  track: { ink: 1.4, casing: 0, dash: '5 4' },
} as const;

/** Layer 7: administrative boundaries as a faint dash-dot line. */
export function drawBoundaries(ctx: RenderContext, layer: SVGGElement): void {
  if (!ctx.osm.boundaries.length) return;
  el('path', {
    d: ctx.proj.path(collection(ctx.osm.boundaries)) ?? '',
    fill: 'none',
    stroke: PALETTE.inkSoft,
    'stroke-width': 1.6,
    'stroke-dasharray': '12 5 2 5',
    'stroke-opacity': 0.55,
    'stroke-linejoin': 'round',
  }, layer);
}

function lines(f: OsmFeature): Position[][] {
  if (f.geometry.type === 'LineString') return [f.geometry.coordinates];
  if (f.geometry.type === 'MultiLineString') return f.geometry.coordinates;
  return [];
}

/** Layer 8: roads in three visual classes, then railways with cross-ties. Never shields or numbers. */
export function drawRoutes(ctx: RenderContext, layer: SVGGElement): void {
  const { roads } = ctx.osm;
  const paths = {
    major: roads.major.length ? ctx.proj.path(collection(roads.major)) ?? '' : '',
    minor: roads.minor.length ? ctx.proj.path(collection(roads.minor)) ?? '' : '',
    track: roads.track.length ? ctx.proj.path(collection(roads.track)) ?? '' : '',
  };
  const line = { fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };

  // Tracks first, so the cased roads cross over them cleanly.
  if (paths.track) {
    el('path', { ...line, d: paths.track, stroke: PALETTE.inkSoft, 'stroke-width': ROAD_STYLE.track.ink, 'stroke-dasharray': ROAD_STYLE.track.dash, 'stroke-linecap': 'butt' }, layer);
  }
  for (const cls of ['minor', 'major'] as const) {
    if (!paths[cls]) continue;
    el('path', { ...line, d: paths[cls], stroke: PALETTE.parchment, 'stroke-width': ROAD_STYLE[cls].casing }, layer);
    el('path', { ...line, d: paths[cls], stroke: PALETTE.ink, 'stroke-width': ROAD_STYLE[cls].ink }, layer);
  }

  if (ctx.osm.railways.length) {
    const railPath = ctx.proj.path(collection(ctx.osm.railways)) ?? '';
    let ticks = '';
    for (const rail of ctx.osm.railways) {
      for (const coords of lines(rail)) {
        const pts: Point[] = coords.map(([lon, lat]) => ctx.proj.project(lon, lat));
        const samples = resample(pts, 12);
        for (let i = 1; i < samples.length - 1; i++) {
          const [ax, ay] = samples[i - 1];
          const [bx, by] = samples[i + 1];
          const len = Math.hypot(bx - ax, by - ay) || 1;
          const nx = (-(by - ay) / len) * 3.2;
          const ny = ((bx - ax) / len) * 3.2;
          const [x, y] = samples[i];
          ticks += `M${n(x - nx)},${n(y - ny)}L${n(x + nx)},${n(y + ny)}`;
        }
      }
    }
    el('path', { ...line, d: railPath, stroke: PALETTE.ink, 'stroke-width': 1.4 }, layer);
    if (ticks) el('path', { d: ticks, fill: 'none', stroke: PALETTE.ink, 'stroke-width': 1.1 }, layer);
  }
}
