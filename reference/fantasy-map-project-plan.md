# Browser-Only Fantasy Map Generator: Project Plan

## 1. Goal

Build a static web application that accepts either:

- a street address, or
- a latitude and longitude,

plus a radius in kilometres, then generates an original, engraved high-fantasy map of the surrounding real-world area. The result is rendered entirely in the browser and can be exported as SVG or PNG.

The visual language should evoke antique fantasy cartography—inked coastlines, mountain symbols, forests, parchment, decorative borders, and calligraphic labels—without copying protected artwork, logos, names, or lettering from *The Lord of the Rings*.

## 2. Fixed implementation path

There is one choice for every role in the system:

| Role | Choice | Purpose |
|---|---|---|
| Language | TypeScript | Application and rendering logic |
| Build tool | Vite | Local development and static production build |
| UI | Native HTML and CSS | Form, progress display, preview, and export controls |
| Address geocoding | OpenStreetMap Nominatim public API | Convert one submitted address to coordinates |
| Geographic features | OpenStreetMap via `overpass-api.de` | Fetch water, roads, railways, land use, natural areas, and settlements |
| OSM-to-GeoJSON conversion | `osmtogeojson` | Convert Overpass JSON into GeoJSON |
| Elevation | AWS Open Data Mapzen Terrarium tiles | Decode terrain heights in the browser |
| Projection and SVG paths | `d3-geo` | Fit the selected geographic area to the drawing canvas |
| Terrain contours | `d3-contour` | Derive elevation bands from a sampled height grid |
| Deterministic randomness | `simplex-noise` with a coordinate-derived seed | Produce repeatable ink variation and symbol placement |
| Font | IM FELL English | Open-licensed antique typography, bundled with the app |
| Working cache | IndexedDB through `idb-keyval` | Cache responses and decoded terrain data locally |
| Vector output | Native SVG DOM APIs | Construct and serialize the map |
| Raster output | `@resvg/resvg-wasm` | Convert the completed SVG to a high-resolution PNG locally |
| Hosting | GitHub Pages | Serve the static build over HTTPS at no charge |

No application server, API key, account, database, generative-AI service, or paid service is required.

## 3. User experience

The page contains:

1. A location mode selector: **Address** or **Coordinates**.
2. An address field, or latitude and longitude fields.
3. A radius field constrained to 1–25 km; default 8 km.
4. A **Create map** button.
5. A progress label showing the current stage.
6. An SVG preview.
7. **Download SVG** and **Download PNG** buttons.

Address lookup happens only when the user submits the form. There is no autocomplete. Coordinate input bypasses Nominatim completely.

The form's values live in the page URL's query string, updated as the user edits them, so a copied link reproduces the same map; opening a link that names a location draws it straight away. The form values are not stored anywhere else. Completed data bundles are cached in IndexedDB, so repeating the same request reuses the cached bundle.

## 4. System flow

```text
User input
  -> resolve address once with Nominatim, or accept coordinates
  -> calculate a radius bounding box
  -> request selected OSM features from overpass-api.de
  -> request intersecting Terrarium elevation tiles from AWS Open Data
  -> normalize OSM data and sample an elevation grid
  -> project all geometry into the SVG canvas
  -> derive terrain bands, ridges, mountains, forests, water, routes, and labels
  -> compose the decorated SVG
  -> serialize SVG or rasterize it to PNG
```

Every remote request is a browser `fetch`. Rendering, caching, and export remain local.

## 5. External data contracts

### 5.1 Address lookup: Nominatim

Use exactly this endpoint:

```text
GET https://nominatim.openstreetmap.org/search
    ?q={encoded address}
    &format=jsonv2
    &limit=1
```

The application makes one request per submitted address, displays OpenStreetMap attribution, and does not provide client-side autocomplete. The public service requires light use and an absolute maximum of one request per second. Browser requests identify the application through the page's HTTPS referrer.

Read `lat`, `lon`, and `display_name` from the first result. If the result array is empty, show a location-not-found message and stop.

### 5.2 Geographic features: Overpass API

Use exactly this endpoint with an HTTP POST body:

```text
https://overpass-api.de/api/interpreter
```

Create one bounding-box query per map. `south`, `west`, `north`, and `east` are calculated from the centre and radius.

```overpass
[out:json][timeout:45];
(
  nwr["natural"~"water|wood|scrub|heath|wetland|peak"](south,west,north,east);
  nwr["waterway"~"river|stream|canal"](south,west,north,east);
  nwr["landuse"~"forest|meadow|grass|farmland|orchard"](south,west,north,east);
  nwr["highway"~"motorway|trunk|primary|secondary|tertiary|unclassified|residential|track|path"](south,west,north,east);
  nwr["railway"="rail"](south,west,north,east);
  nwr["place"~"city|town|village|hamlet|suburb|neighbourhood"](south,west,north,east);
  nwr["boundary"="administrative"](south,west,north,east);
);
out body geom;
```

Replace the four symbolic bounds before sending. Convert the response with `osmtogeojson` and clip the resulting features to a circular geographic mask centred on the requested point.

### 5.3 Elevation: Mapzen Terrarium on AWS Open Data

Use zoom level 12 and exactly this URL template:

```text
https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/{x}/{y}.png
```

Calculate all Web Mercator XYZ tiles intersecting the bounding box. Draw each PNG into an offscreen canvas and decode every sampled pixel as:

```text
elevationMetres = red * 256 + green + blue / 256 - 32768
```

Resample the covered area to a 256 × 256 floating-point height grid. This fixed grid bounds memory use and gives `d3-contour` its required row-major input.

## 6. Geometry and projection

### Bounding box

For centre latitude `lat`, longitude `lon`, and radius `rKm`:

```ts
const latDelta = rKm / 110.574;
const lonDelta = rKm / (111.320 * Math.cos((lat * Math.PI) / 180));
const bbox = {
  south: lat - latDelta,
  west: lon - lonDelta,
  north: lat + latDelta,
  east: lon + lonDelta,
};
```

Reject centres above 85° north or below 85° south because Web Mercator tiles do not cover the poles.

### Projection

Use `d3.geoMercator()` for the local map. Build a GeoJSON polygon from the bounding box and call `fitExtent([[72, 72], [1976, 1976]], polygon)` for a 2048 × 2048 SVG. The 72-pixel inset reserves space for the border.

Use one `d3.geoPath(projection)` instance for all geographic SVG paths. Apply a circular clip path centred on the projected input coordinate with a radius equal to the projected eastward radius point.

## 7. Deterministic art direction

All procedural choices must repeat for the same input. Create a seed from rounded centre coordinates and radius:

```text
seed = `${lat.toFixed(5)}:${lon.toFixed(5)}:${radiusKm.toFixed(2)}`
```

Hash that string to a 32-bit integer, then initialize `simplex-noise`. Do not use `Math.random()`.

### Palette

```css
--parchment: #e5d2a2;
--parchment-shadow: #bda474;
--ink: #2b2118;
--ink-soft: #5b4631;
--water: #aebca9;
--forest: #68775a;
--highland: #9a8463;
```

### Parchment

Draw a parchment rectangle, then overlay an SVG `feTurbulence` filter at low opacity. Add a radial vignette and two irregular inset border strokes. Noise changes stroke positions by no more than 3 pixels so the border remains clean.

### Water

Render natural-water polygons first. Render rivers and streams as tapered-looking strokes by drawing the same path twice: a wider pale-water stroke under a narrower ink stroke. Coast and lake edges receive a second offset ripple line generated by sampling and perturbing their path.

### Elevation bands and ridges

Calculate the 35th, 55th, 70th, 82nd, and 92nd percentiles of land elevation. Pass those values to `d3.contours().size([256, 256]).thresholds(...)`. Transform returned grid coordinates to SVG coordinates and draw bands from low to high with progressively darker translucent fills.

For ridges, compute central-difference slope and local elevation prominence on the same grid. Keep cells above the 82nd elevation percentile and above the 70th slope percentile. Join neighbouring qualifying cells into ridge chains and simplify each chain.

### Mountains and hills

Place mountain glyphs along ridge chains at a minimum projected spacing of 34 pixels. Scale each glyph from 18 to 54 pixels according to local prominence. Each glyph is an original procedural group of two or three triangular ink strokes with one pale leeward face and short hatch marks.

Place smaller rounded hill glyphs between the 70th and 82nd elevation percentiles with a minimum spacing of 24 pixels. Symbols must not overlap water, labels, or settlements.

### Forests

Use OSM polygons tagged `natural=wood` or `landuse=forest`. Fill them with a muted green wash. Poisson-sample points inside each polygon at 18-pixel spacing and draw a compact tree symbol at each point. Rotate and scale symbols by deterministic noise. Clip every tree to its source polygon.

### Open land

Meadow, grass, farmland, heath, scrub, orchard, and wetland polygons receive distinct sparse hatch patterns. Keep their opacity below 0.25 so terrain and labels remain dominant.

### Routes

Map OSM routes into three visual classes:

- motorway, trunk, primary: 3.0-pixel ink stroke with 7.0-pixel parchment casing;
- secondary, tertiary, unclassified, residential: 1.8-pixel ink stroke with 4.5-pixel parchment casing;
- track and path: 1.4-pixel dashed ink stroke.

Railways use a 1.4-pixel line with short perpendicular tick marks. Modern road shields and route numbers are never drawn.

### Settlements and labels

Rank settlements by `place`: city, town, village, hamlet, suburb, neighbourhood. Draw an original circular fortress mark for cities and towns, a tower mark for villages, and a dot for smaller places.

Build label candidates from settlement names, named water features, named natural features, and named administrative areas. Sort by feature rank, then population when present. Try eight anchor positions around each feature and accept the first bounding box that does not collide with a higher-priority label or symbol. Stop when 80 labels have been placed.

Use IM FELL English in dark brown, with a thin parchment halo created by `paint-order: stroke fill`. Preserve real names; do not invent fantasy translations.

### Decorations

Add one compass rose in the lower-right margin, one scale bar in the lower-left margin, and a title centred above the map. The title is the Nominatim display name or the coordinate pair, followed by `— {radius} km realm`.

## 8. SVG layer order

Create one `<g>` element for each layer in this order:

1. parchment background and texture;
2. elevation bands;
3. land-use washes and hatching;
4. forest washes;
5. water polygons;
6. waterways;
7. administrative boundaries;
8. roads and railways;
9. hills and mountains;
10. tree symbols;
11. settlement marks;
12. labels;
13. title, scale, compass, attribution, and border.

Layers 2–11 use the geographic circular clip path. Labels are clipped only to the inner rectangular frame so text near the circle edge remains readable.

## 9. Application structure

```text
fantasy-map/
├── public/
│   └── fonts/
│       ├── im-fell-english-regular.woff2
│       └── im-fell-english-italic.woff2
├── src/
│   ├── main.ts
│   ├── styles.css
│   ├── model.ts
│   ├── input.ts
│   ├── geocode.ts
│   ├── overpass.ts
│   ├── osm.ts
│   ├── terrain.ts
│   ├── projection.ts
│   ├── cache.ts
│   ├── render/
│   │   ├── svg.ts
│   │   ├── parchment.ts
│   │   ├── water.ts
│   │   ├── terrain.ts
│   │   ├── vegetation.ts
│   │   ├── routes.ts
│   │   ├── settlements.ts
│   │   ├── labels.ts
│   │   └── decorations.ts
│   └── export.ts
├── index.html
├── package.json
├── tsconfig.json
└── vite.config.ts
```

## 10. Core types

```ts
type Coordinates = { lat: number; lon: number };

type MapRequest = {
  centre: Coordinates;
  radiusKm: number;
  displayName: string;
};

type Bounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

type TerrainGrid = {
  width: 256;
  height: 256;
  elevations: Float32Array;
  bounds: Bounds;
};

type MapData = {
  request: MapRequest;
  bounds: Bounds;
  features: GeoJSON.FeatureCollection;
  terrain: TerrainGrid;
};
```

## 11. Cache design

Use `idb-keyval` with two key families:

```text
geocode:{normalized-address}
map:{lat-5dp}:{lon-5dp}:{radius-2dp}
```

Store Nominatim results for 30 days and complete map bundles for 7 days. Each record contains `createdAt`, `expiresAt`, and `value`. Delete an expired record when it is read. Do not cache failed responses.

## 12. Error handling

The form shows one plain-language error for each stopping condition:

- address not found;
- invalid latitude, longitude, or radius;
- requested area outside the supported Mercator latitude range;
- Nominatim request rejected;
- Overpass request rejected or timed out;
- terrain tile request failed;
- browser memory or canvas operation failed;
- SVG or PNG export failed.

Disable export controls until a complete SVG exists. A failed generation leaves the previous completed preview intact.

## 13. Export

### SVG

Clone the preview SVG, inline the palette and typography styles, embed the two WOFF2 font files as data URLs in an internal `<style>`, add XML namespaces, and serialize with `XMLSerializer`. Download it as `fantasy-map-{lat}-{lon}-{radius}km.svg`.

Include this attribution in the lower margin of both formats:

```text
Map data © OpenStreetMap contributors (ODbL) · Elevation: Mapzen/AWS Open Data
```

### PNG

Pass the same serialized SVG to `@resvg/resvg-wasm` with a target width of 4096 pixels. Convert the returned PNG bytes to a Blob and download it as `fantasy-map-{lat}-{lon}-{radius}km.png`.

## 14. Dependencies

```json
{
  "dependencies": {
    "@resvg/resvg-wasm": "latest",
    "d3-contour": "latest",
    "d3-geo": "latest",
    "idb-keyval": "latest",
    "osmtogeojson": "latest",
    "simplex-noise": "latest"
  },
  "devDependencies": {
    "@types/d3-contour": "latest",
    "@types/d3-geo": "latest",
    "typescript": "latest",
    "vite": "latest"
  }
}
```

Commit the package-manager lockfile so implementation builds use exact resolved versions.

## 15. Implementation roadmap

### Phase 1: Application shell

- Create the Vite TypeScript project.
- Build the address/coordinate form, radius validation, progress state, SVG preview, and export controls.
- Bundle IM FELL English and establish the palette and 2048 × 2048 canvas.

### Phase 2: Data acquisition

- Implement the single-submit Nominatim request.
- Calculate bounds and construct the one Overpass query.
- Convert Overpass JSON to GeoJSON.
- Calculate, fetch, decode, mosaic, and resample Terrarium tiles.
- Add the IndexedDB cache.

### Phase 3: Geographic rendering

- Configure the Mercator projection and circular clip path.
- Draw water, waterways, land use, roads, railways, boundaries, and basic settlement marks.
- Derive elevation bands, slope, prominence, and ridge chains.

### Phase 4: Fantasy illustration

- Add procedural mountain, hill, tree, hatch, ripple, and settlement symbols.
- Add deterministic variation and collision-aware label placement.
- Add parchment texture, border, title, compass rose, scale bar, and attribution.

### Phase 5: Export and release

- Implement self-contained SVG serialization.
- Implement 4096-pixel PNG rendering with resvg-wasm.
- Configure Vite's GitHub Pages base path.
- Publish the static `dist` build through GitHub Pages.

## 16. Operating limits

- Radius is capped at 25 km to keep the single Overpass query and terrain tile set modest.
- Only one map generation runs at a time.
- Address search occurs only on explicit submission and never more than once per second.
- The browser fetches only the features and elevation tiles intersecting the requested area.
- The application is intended for personal and light public use. It is not designed for bulk generation or commercial geocoding traffic.
- OpenStreetMap attribution remains visible in the preview and exported files.
- OSM-derived data is governed by the Open Database License; application source code should use the MIT license, while generated map-data extracts retain applicable ODbL obligations.

## 17. Primary references

- [Nominatim search API](https://nominatim.org/release-docs/latest/api/Search/)
- [Nominatim public usage policy](https://operations.osmfoundation.org/policies/nominatim/)
- [Overpass API](https://wiki.openstreetmap.org/wiki/Overpass_API)
- [OpenStreetMap copyright and license](https://www.openstreetmap.org/copyright)
- [AWS Open Data Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)
- [d3-geo documentation](https://d3js.org/d3-geo)
- [d3-contour documentation](https://d3js.org/d3-contour)
- [IM FELL English at Google Fonts](https://fonts.google.com/specimen/IM+FELL+English)
- [resvg-wasm repository](https://github.com/thx/resvg-js/tree/main/packages/resvg-wasm)
- [GitHub Pages documentation](https://docs.github.com/en/pages)

This document is the complete implementation specification. It deliberately defines one provider, library, algorithm, and deployment route for each responsibility.
