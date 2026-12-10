import { type GeoPath, type GeoProjection, geoMercator, geoPath } from 'd3-geo';
import type { Polygon } from 'geojson';
import { MAP_INSET, type MapData, canvasSize, halfExtentsKm } from './model';
import { tileMath } from './tiles';

export type Point = [number, number];

export type MapProjection = {
  projection: GeoProjection;
  path: GeoPath;
  shape: 'circle' | 'rect';
  /** Canvas size in SVG pixels. */
  width: number;
  height: number;
  /** Projected input coordinate. */
  centre: Point;
  /** Projected home mark, when enabled and within the chart. */
  home?: Point;
  /** Circle maps: projected radius in pixels. Rectangles: half the shorter side. */
  radius: number;
  /** Projected bounding box of the requested area (the map frame for rectangles). */
  frame: { x0: number; y0: number; x1: number; y1: number };
  pxPerKm: number;
  project(lon: number, lat: number): Point;
  /**
   * Whether an SVG point lies on a vector-tile edge, where shapes were cut. Tile edges are evenly
   * spaced straight lines in Web Mercator, so outlines can skip these artificial seams.
   */
  onTileEdge(x: number, y: number, tolerance?: number): boolean;
  /** Whether a point lies inside the map area, at least `margin` px from its edge. */
  inside(x: number, y: number, margin?: number): boolean;
};

export function createProjection(data: MapData): MapProjection {
  const { bounds: b, request } = data;
  const { width, height } = canvasSize(request.shape);
  // Clockwise ring: d3-geo's convention for an exterior ring.
  const bboxPolygon: Polygon = {
    type: 'Polygon',
    coordinates: [[[b.west, b.south], [b.west, b.north], [b.east, b.north], [b.east, b.south], [b.west, b.south]]],
  };

  const projection = geoMercator().fitExtent(
    [[MAP_INSET, MAP_INSET], [width - MAP_INSET, height - MAP_INSET]],
    bboxPolygon,
  );
  // Trim path output to the canvas. Large features (administrative areas, big lakes) otherwise reach
  // thousands of pixels off-canvas, which bloats the SVG and makes resvg allocate enormous buffers.
  projection.clipExtent([[-16, -16], [width + 16, height + 16]]);
  const path = geoPath(projection).digits(1);

  const project = (lon: number, lat: number): Point => projection([lon, lat]) as Point;
  const { lat, lon } = request.centre;
  const centre = project(lon, lat);
  const [x0, y0] = project(b.west, b.north);
  const [x1, y1] = project(b.east, b.south);
  const frame = { x0, y0, x1, y1 };

  const { halfW } = halfExtentsKm(request.shape);
  const lonDelta = halfW / (111.32 * Math.cos((lat * Math.PI) / 180));
  const east = project(lon + lonDelta, lat);
  const halfWidthPx = Math.hypot(east[0] - centre[0], east[1] - centre[1]);
  const isCircle = request.shape.kind === 'circle';
  const radius = isCircle ? halfWidthPx : Math.min(x1 - x0, y1 - y0) / 2;
  const inside: MapProjection['inside'] = isCircle
    ? (x, y, margin = 0) => Math.hypot(x - centre[0], y - centre[1]) <= radius - margin
    : (x, y, margin = 0) => x >= x0 + margin && x <= x1 - margin && y >= y0 + margin && y <= y1 - margin;
  const homeLocation = request.homeLocation ?? request.centre;
  const home = request.pinpoint ? project(homeLocation.lon, homeLocation.lat) : undefined;

  // Two adjacent tile corners give the grid origin and spacing in SVG pixels.
  const z = data.tileZoom;
  const tx = Math.floor(tileMath.lonToTileX(b.west, z));
  const ty = Math.floor(tileMath.latToTileY(b.north, z));
  const [gx0, gy0] = project(tileMath.tileXToLon(tx, z), tileMath.tileYToLat(ty, z));
  const [gx1, gy1] = project(tileMath.tileXToLon(tx + 1, z), tileMath.tileYToLat(ty + 1, z));
  const nearGrid = (v: number, origin: number, step: number, tol: number) => {
    const r = (v - origin) / step;
    return Math.abs(r - Math.round(r)) * Math.abs(step) <= tol;
  };

  return {
    projection,
    path,
    shape: request.shape.kind,
    width,
    height,
    centre,
    home: home && inside(...home) ? home : undefined,
    radius,
    frame,
    pxPerKm: halfWidthPx / halfW,
    project,
    onTileEdge: (x, y, tol = 0.6) => nearGrid(x, gx0, gx1 - gx0, tol) || nearGrid(y, gy0, gy1 - gy0, tol),
    inside,
  };
}
