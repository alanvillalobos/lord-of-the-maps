import { type GeoPath, type GeoProjection, geoMercator, geoPath } from 'd3-geo';
import type { Polygon } from 'geojson';
import { CANVAS_SIZE, GRID_SIZE, MAP_INSET, type MapData } from './model';

export type Point = [number, number];

export type MapProjection = {
  projection: GeoProjection;
  path: GeoPath;
  /** Projected input coordinate: the centre of the circular map. */
  centre: Point;
  /** Projected radius in SVG pixels. */
  radius: number;
  pxPerKm: number;
  project(lon: number, lat: number): Point;
  /** Convert terrain-grid coordinates (0…256, row 0 = north) into SVG pixels. */
  gridToSvg(gx: number, gy: number): Point;
  insideCircle(x: number, y: number, margin?: number): boolean;
};

export function createProjection(data: MapData): MapProjection {
  const { bounds: b, request } = data;
  // Clockwise ring: d3-geo's convention for an exterior ring.
  const bboxPolygon: Polygon = {
    type: 'Polygon',
    coordinates: [[[b.west, b.south], [b.west, b.north], [b.east, b.north], [b.east, b.south], [b.west, b.south]]],
  };

  const projection = geoMercator().fitExtent(
    [[MAP_INSET, MAP_INSET], [CANVAS_SIZE - MAP_INSET, CANVAS_SIZE - MAP_INSET]],
    bboxPolygon,
  );
  // Trim path output to the canvas. Large features (administrative areas, big lakes) otherwise reach
  // thousands of pixels off-canvas, which bloats the SVG and makes resvg allocate enormous buffers.
  projection.clipExtent([[-16, -16], [CANVAS_SIZE + 16, CANVAS_SIZE + 16]]);
  const path = geoPath(projection).digits(1);

  const project = (lon: number, lat: number): Point => projection([lon, lat]) as Point;
  const { lat, lon } = request.centre;
  const centre = project(lon, lat);
  const lonDelta = request.radiusKm / (111.32 * Math.cos((lat * Math.PI) / 180));
  const east = project(lon + lonDelta, lat);
  const radius = Math.hypot(east[0] - centre[0], east[1] - centre[1]);

  const lonSpan = b.east - b.west;
  const latSpan = b.north - b.south;

  return {
    projection,
    path,
    centre,
    radius,
    pxPerKm: radius / request.radiusKm,
    project,
    gridToSvg: (gx, gy) => project(b.west + (gx / GRID_SIZE) * lonSpan, b.north - (gy / GRID_SIZE) * latSpan),
    insideCircle: (x, y, margin = 0) => Math.hypot(x - centre[0], y - centre[1]) <= radius - margin,
  };
}
