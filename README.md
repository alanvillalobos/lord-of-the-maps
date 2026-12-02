# Fantasy Map Generator

A static web app that turns any real place into an engraved, antique-style fantasy map. Enter an address or a latitude/longitude and a radius (1–25 km). The app fetches OpenStreetMap features and terrain elevation, then draws everything in your browser: parchment, elevation bands, mountains, forests, rivers, roads, settlements, and calligraphic labels. You can export the map as SVG or as a 4096 px PNG.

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

All procedural choices (ink jitter, symbol placement, tree rotation) use a seed derived from the rounded centre and radius, so the same request always produces the same map.

## Departures from the plan

- **Sea.** The plan's Overpass query has no coastline data, so the sea would render as land. The query now also fetches `natural=coastline`. When coastline ways are present, sea areas come from the elevation grid (Terrarium includes bathymetry, so water is below 0 m). Inland depressions don't flood because the sea is drawn only when a coastline exists.
- **Administrative boundaries** are limited to `admin_level` 5–10. With `out geom`, national and state relations would download their entire outlines, often several megabytes.
- **Overpass retries.** The public server often answers 429/502/504 when it is at capacity. The app retries twice, after 5 s and then 15 s, and the progress label explains the wait.
- **Fonts.** The plan bundles WOFF2 files only, but resvg can't read WOFF2. TTF copies are bundled for the PNG renderer, and the WOFF2 files are used for the page and for embedding in exported SVGs.
- **Flat terrain.** Elevation bands and hills are skipped when land relief (p92 − p35) is under 12 m. Mountains are skipped when it is under 40 m. Without these limits, percentile thresholds would put "mountains" on tiny bumps in flat cities.
- **Path clipping.** All geographic paths are clipped to the canvas (d3 `clipExtent`). Large features such as county outlines otherwise extend thousands of pixels off-canvas, which made resvg crash during PNG export.

## Licences

- Source code: MIT ([LICENSE](LICENSE)).
- IM FELL English typeface: SIL Open Font License ([public/fonts/OFL.txt](public/fonts/OFL.txt)).
- Map data: © OpenStreetMap contributors, ODbL. Elevation: Mapzen Terrain Tiles on AWS Open Data. Attribution is printed on every map and export.
