# Fantasy Map Generator

A static web app that turns any real place into an engraved, antique-style fantasy map. Enter an address or a latitude/longitude, then choose a circular map with a radius (0.5–15 miles) or a rectangular map with a width and height (1–30 miles each, at most 3:1). All distances shown are in miles; geometry is computed in kilometres internally. The app fetches OpenStreetMap features and terrain elevation, then draws everything in your browser: parchment, elevation bands, mountains, forests, rivers, roads, settlements, and calligraphic labels. You can export the map as SVG or as a 4096 px PNG.

It needs no server, API key, or account. The full specification is in [fantasy-map-project-plan.md](fantasy-map-project-plan.md).

## Development

```sh
npm install
npm run dev       # http://localhost:5173
npm run build     # typecheck + static build into dist/
npm run preview   # serve dist/
```

## Deployment

Pushing to `main` runs [.github/workflows/deploy.yml](.github/workflows/deploy.yml), which builds the site and publishes `dist/` to GitHub Pages. Before the first deploy, enable it under **Settings → Pages → Source: GitHub Actions**. The Vite `base` is relative (`./`), so the same build works at a project path or a custom domain.

## How it works

| Stage | Module |
|---|---|
| Form parsing, validation, bounding box | `src/input.ts` |
| Address lookup (Nominatim, one request per submit, ≤ 1/s) | `src/geocode.ts` |
| Feature query (Overpass, with European failover servers) | `src/overpass.ts` |
| GeoJSON conversion, circular filtering, d3 winding, classification | `src/osm.ts` |
| Terrarium tile decoding → 256 × 256 height grid | `src/terrain.ts` |
| Mercator fit to the 2048 px canvas | `src/projection.ts` |
| IndexedDB cache (geocodes 30 days, map bundles 7 days) | `src/cache.ts` |
| Layered SVG composition (12 layers) | `src/render/*.ts` |
| Self-contained SVG and resvg-wasm PNG export | `src/export.ts` |

## Detail

The **Overall** slider (Sparse → Full, default Medium) moves six per-layer sliders together, and each layer can then be adjusted on its own:

| Slider | Full (5) | Sparse (1) |
|---|---|---|
| Roads & railways | every road class down to footpaths | motorway, trunk and primary roads only; no railways |
| Rivers & lakes | all rivers, canals, streams and lakes | rivers and large lakes only |
| Mountains & hills | 34 px mountain spacing, up to 700 hills | 90 px spacing along ridge lines, no hills |
| Forests & fields | trees every 18 px, field hatching | forest wash only |
| Settlements | every place rank | cities, towns and the top five villages |
| Names | 80 labels at normal size | 12 labels at 1.6× size |

Detail only filters what is drawn. The cached data is always complete, so moving a slider redraws the current map in about half a second without downloading anything. The rules live in `src/detail.ts`.

All procedural choices (ink jitter, symbol placement, tree rotation) use a seed derived from the rounded centre and radius, so the same request always produces the same map.

## Departures from the plan

- **Sea.** The plan's Overpass query has no coastline data, so the sea would render as land. The query now also fetches `natural=coastline`. When coastline ways are present, sea areas come from the elevation grid (Terrarium includes bathymetry, so water is below 0 m). Inland depressions don't flood because the sea is drawn only when a coastline exists.
- **A lighter query.** Administrative boundaries are not fetched or drawn, and neither is `landuse=grass` (tiny lawns, nearly invisible as hatching). Lines (waterways, roads, rail) are fetched as ways only, so a river relation can't pull hundreds of kilometres of geometry. Regexes are anchored: unanchored `river` also matched large obsolete `riverbank` polygons. Place areas come back as a single centre point, and the coastline is a one-element existence check. Road `_link` ramps are drawn with their parent class. See `buildOverpassQuery` in `src/overpass.ts`.
- **Overpass failover.** The plan names only overpass-api.de, which is often at capacity. The app tries a list of European servers in turn: overpass-api.de (Germany), its Finnish mirror lz4.overpass-api.de, and Private.coffee (Austria, which also runs overpass.kumi.systems). It skips to the next server on an overload, timeout or network error, and makes two passes with a 10 s pause between them. A server gets 90 s to start answering. After that a download continues as long as data keeps arriving, so a slow but working mirror isn't cut off mid-stream. The last server that worked is tried first next time. Servers in Russia, China and similar jurisdictions are deliberately excluded. The list is `OVERPASS_SERVERS` in `src/overpass.ts`.
- **Fonts.** The plan bundles WOFF2 files only, but resvg can't read WOFF2. TTF copies are bundled for the PNG renderer, and the WOFF2 files are used for the page and for embedding in exported SVGs.
- **Flat terrain.** Elevation bands and hills are skipped when land relief (p92 − p35) is under 12 m. Mountains are skipped when it is under 40 m. Without these limits, percentile thresholds would put "mountains" on tiny bumps in flat cities.
- **Rectangular maps** use the same pipeline with a rectangular bounding box, clip and neatline. The canvas keeps its longest side at 2048 px, and PNG export scales the longest side to 4096 px. Cache keys and seeds for rectangles are `map:rect:{lat}:{lon}:{w}x{h}` (in km). Circles keep the plan's format.
- **Streams don't block symbols.** Mountains, hills and trees avoid rivers, canals, lakes and sea, but not streams. In hill country at map scale, streams would otherwise exclude almost every mountain.
- **Miles.** Inputs, the title, the scale bar, neatline graduations and export filenames use miles. The limits stay within the plan's metric caps: 15 mi ≈ 24.1 km radius.
- **Path clipping.** All geographic paths are clipped to the canvas (d3 `clipExtent`). Large features such as county outlines otherwise extend thousands of pixels off-canvas, which made resvg crash during PNG export.

## Licences

- Source code: MIT ([LICENSE](LICENSE)).
- IM FELL English typeface: SIL Open Font License ([public/fonts/OFL.txt](public/fonts/OFL.txt)).
- Map data: © OpenStreetMap contributors, ODbL. Elevation: Mapzen Terrain Tiles on AWS Open Data. Attribution is printed on every map and export.
