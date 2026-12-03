import type { FeatureCollection, Position } from 'geojson';
import { PALETTE } from '../model';
import type { OsmFeature } from '../osm';
import type { Point } from '../projection';
import type { RenderContext } from './context';
import { el, n, resample } from './dom';

const collection = (features: OsmFeature[]): FeatureCollection => ({ type: 'FeatureCollection', features });

/**
 * Road styles after Tolkien's own maps: major roads as a thin double line (like the Old Forest Road
 * in Wilderland), minor roads as a single pen line, tracks and paths dotted.
 */
const ROAD_STYLE = {
  major: { outer: 4.6, inner: 2.2 },
  minor: { ink: 1.3 },
  track: { ink: 1.3, dash: '0.1 4.5' },
} as const;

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

  // Dotted tracks first, then single-line roads; double-line major roads cross over both.
  if (paths.track) {
    el('path', { ...line, d: paths.track, stroke: PALETTE.inkSoft, 'stroke-width': ROAD_STYLE.track.ink, 'stroke-dasharray': ROAD_STYLE.track.dash }, layer);
  }
  if (paths.minor) {
    el('path', { ...line, d: paths.minor, stroke: PALETTE.ink, 'stroke-width': ROAD_STYLE.minor.ink }, layer);
  }
  if (paths.major) {
    el('path', { ...line, d: paths.major, stroke: PALETTE.ink, 'stroke-width': ROAD_STYLE.major.outer }, layer);
    el('path', { ...line, d: paths.major, stroke: PALETTE.parchment, 'stroke-width': ROAD_STYLE.major.inner }, layer);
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
