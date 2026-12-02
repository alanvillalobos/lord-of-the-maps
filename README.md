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
| Feature query (Overpass, retries when the server is busy) | `src/overpass.ts` |
| GeoJSON conversion, circular filtering, d3 winding, classification | `src/osm.ts` |
| Terrarium tile decoding → 256 × 256 height grid | `src/terrain.ts` |
| Mercator fit to the 2048 px canvas | `src/projection.ts` |
| IndexedDB cache (geocodes 30 days, map bundles 7 days) | `src/cache.ts` |
| Layered SVG composition (13 layers) | `src/render/*.ts` |
| Self-contained SVG and resvg-wasm PNG export | `src/export.ts` |

## Detail

The **Overall** slider (Sparse → Full, default Medium) moves six per-layer sliders together, and each layer can then be adjusted on its own:

| Slider | Full (5) | Sparse (1) |
|---|---|---|
| Roads & railways | every road class down to footpaths | motorway, trunk and primary roads only; no railways |
| Rivers & lakes | all rivers, canals, streams and lakes | rivers and large lakes only |
| Mountains & hills | 34 px mountain spacing, up to 700 hills | 90 px spacing along ridge lines, no hills |
| Forests & fields | trees every 18 px, field hatching | forest wash only |
| Settlements & borders | every place rank, admin levels ≤ 10 | cities, towns and the top five villages; no borders |
| Names | 80 labels at normal size | 12 labels at 1.6× size |

Detail only filters what is drawn. The cached data is always complete, so moving a slider redraws the current map in about half a second without downloading anything. The rules live in `src/detail.ts`.

All procedural choices (ink jitter, symbol placement, tree rotation) use a seed derived from the rounded centre and radius, so the same request always produces the same map.

## Departures from the plan

- **Sea.** The plan's Overpass query has no coastline data, so the sea would render as land. The query now also fetches `natural=coastline`. When coastline ways are present, sea areas come from the elevation grid (Terrarium includes bathymetry, so water is below 0 m). Inland depressions don't flood because the sea is drawn only when a coastline exists.
- **Administrative boundaries** are limited to `admin_level` 5–10. With `out geom`, national and state relations would download their entire outlines, often several megabytes.
- **Overpass retries.** The public server often answers 429/502/504 when it is at capacity. The app retries twice, after 5 s and then 15 s, and the progress label explains the wait.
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
