# Fantasy Map Generator

A static web app that turns any real place into an engraved, antique-style fantasy map. Enter an address or a latitude/longitude, then choose a circular map with a radius (0.5–15 miles) or a rectangular map with a width and height (1–30 miles each, at most 3:1). All distances shown are in miles; geometry is computed in kilometres internally. The app fetches OpenStreetMap data as vector tiles, then draws everything in your browser: parchment, mountains, forests, rivers, roads, settlements, and calligraphic labels. You can export the map as SVG or as a 4096 px PNG.

It needs no server, API key, or account. The full specification is in [reference/fantasy-map-project-plan.md](reference/fantasy-map-project-plan.md).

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
| Vector tiles: zoom choice, fetching with fallback, decoding, clipping, joining | `src/tiles.ts` |
| Classification into thematic layers | `src/osm.ts` |
| Mountains on mapped peaks and ridges | `src/render/relief.ts` |
| Mercator fit to the 2048 px canvas | `src/projection.ts` |
| IndexedDB cache (geocodes 30 days, map bundles 7 days) | `src/cache.ts` |
| Layered SVG composition (11 layers) | `src/render/*.ts` |
| Self-contained SVG and resvg-wasm PNG export | `src/export.ts` |

## Detail

The **Overall** slider (Sparse → Full, default Medium) moves six per-layer sliders together, and each layer can then be adjusted on its own:

| Slider | Full (5) | Sparse (1) |
|---|---|---|
| Roads & railways | every road class down to footpaths (residential and unclassified roads are one "minor" class in the tiles) | motorway, trunk and primary roads only; no railways |
| Rivers & lakes | all rivers, canals, streams and lakes | rivers and large lakes only |
| Mountains | 44 px spacing: every mapped peak, dense ridges | 115 px spacing: only the highest peaks, sparse ridges |
| Forests & fields | packed trees every 11 px, open-land marks | forest wash only |
| Settlements | every place rank | cities, towns and the top five villages |
| Names | 80 labels at normal size | 12 labels at 1.6× size |

The Names limit doesn't count settlements drawn as pictures (hamlets and up): every one is named, so the Settlements slider decides how many place names appear. A hamlet whose name finds no room is left off the map rather than drawn nameless.

Detail only filters what is drawn. The cached data is always complete, so moving a slider redraws the current map in about half a second without downloading anything. The rules live in `src/detail.ts`.

All procedural choices (ink jitter, symbol placement, tree rotation) use a seed derived from the rounded centre and radius, so the same request always produces the same map.

## Sharing

The address bar always holds the current settings, so copying it shares the map. A link that names a place draws it as soon as it opens. Only settings that differ from the defaults are written (`src/share.ts`):

| Parameter | Meaning |
|---|---|
| `address`, or `lat` and `lon` | the location |
| `shape=rect`, `width`, `height` | a rectangular map, in miles; otherwise a circle of `radius` miles |
| `detail` | one digit for every layer, or six in the order roads, water, mountains, forests, settlements, names |
| `winter=1`, `arrows=0` | winter vegetation on; arrows to nearby towns off |
| `home=1` or `home=0` | the home mark, only when it was ticked or cleared by hand |

## Drawing style

The look follows J.R.R. Tolkien's own maps, especially *Wilderland* (1937) and his Beleriand map (see [reference/](reference/)). No artwork is copied: every symbol is drawn procedurally.

- **Mountains:** five shapes, after the Middle-earth and Wilderland maps: tall spires, saw-toothed crests, twin summits with a saddle, crags that break off eastwards in a stepped cliff, and rounded domes. The east face of tall peaks is inked solid, as on the Misty Mountains. Other east faces are hatched, either across the face or down the slope. Short strokes shade the west face, and skirt strokes trail from the foot. All shading is clipped to the mountain's outline.
- **Ranges:** mapped ridges, and links between neighbouring summits (never across water), are walked with overlapping peaks and smaller foothills on alternating sides.
- **Trees** stand only on land the map data marks for them, drawn back to front in ink on parchment. The tiles don't say what kind of tree grows anywhere, so each kind is chosen from its surroundings:
  - **Forests** are packed with oaks, with patches of jagged-crowned maples, and with patches of spiky pines. The patches come from smooth noise, and pines take over towards mountains: nearness to a peak (or, half as strongly, a hill) tips the noise towards pine, so slopes are mostly pine while lowland woods keep scattered pine patches. Right on the banks of lowland rivers, streams, lakes and marshes (about one tree's width from the water), about half the trees are weeping willows. Edge trees stand whole rather than clipped, over a faint wash.
  - **Meadow and heath** get a loose scattering of lone birches and oaks (sometimes willows right by water, pines on the slopes).
  - **Roads beside meadow, heath, scrub or orchard** are lined with stretches of tall, narrow poplars on the green side, where their crowns stay clear of the road. Not every such road gets them: they come and go like avenues. They appear from Medium vegetation detail up.
  - **Winter vegetation** (a checkbox under Detail) strips every tree but the pines to bare branches, including orchards, with weeping twigs on the willows. It redraws the current map without downloading again.
- **Open land** gets faint hand-drawn marks, scattered in loose clumps rather than tiled: grass tufts on meadow and fell, low heather clumps on heath, lumpy bushes on scrub, reeds over standing water on wetland, and small fruit trees in rough rows on orchards and vineyards. Each mark has its own proportions and pen weight. Farmland is ploughed instead: each field is filled edge to edge with wavering furrows in its own random direction, spacing and pen weight, with a narrow unploughed margin along its edges so neighbouring fields stay distinct. Fields cut apart at tile edges are rejoined first, so a field is never split into two directions.
- **Freehand variation:** every mountain and tree is drawn with its own random proportions and strokes, so no two match. Slopes break at a varying number of notches and meet at the summit. Hatching varies in spacing, length and angle, and pen pressure varies from stroke to stroke. Tree crowns lean and have uneven lobes, conifers vary their tier count, lean and drooping boughs, willow fronds fall independently, and bare trees fork differently every time.
- **Lines:** every road is a single solid pen line, major roads twice as heavy as minor ones, and tracks are dotted. Railways are a minor-road line with single cross-ties. Double track, sidings and yards are mapped as parallel lines a few metres apart, so each railway corridor is drawn once: lines are joined across tile cuts, taken longest first, and any stretch within 6 px of railway already drawn is dropped. A faint displacement filter gives water, rivers and roads a hand tremor.
- **Settlements** are small side-view pictures in pen and ink, varied per place. Cities get a castle or a walled town, and the map's leading city is always a castle. Towns get a walled town, a market town around a church spire, or a keep. Villages get a chapel, cottages or a watchtower, and hamlets a single cottage. Suburbs and neighbourhoods stay dots. More important places lean towards the grander pictures, and the choice is seeded by the place's name, so a town always looks the same.
- **Great cities:** a map inside a metropolis (a city the tiles rank 1–3, such as London, Paris or New York) letters its name in red capitals spread widely along a gentle diagonal, as Tolkien letters ERIADOR, instead of a castle at the one point OSM gives for it. That point otherwise reads as a duplicate of the city's own districts ("London" beside "City of London"). The city's point must lie in the middle half of the map, the map must be at most 8 miles across in half-width, and, unless the map was made from coordinates, the city must be named in the title or the line beneath, so a map of Jersey City keeps New York as a castle. The baseline follows the cartographic rules for spaced area names (Imhof 1975, Barrault 2001): always a single circular arc spanning at most 60° of its circle, its chord tilted at most 45° and read left to right, flatter and gentler arcs preferred, and letters kept off water. Candidates are plain arcs (nine tilts, five offsets, five bows) and arcs fitted to stretches beside the map's three longest named rivers, its mapped ridges and, when its mountains lie in a long chain, the chain's line. The one whose letters cross the fewest names, pictures, mountains and waters wins, and a river or range arc wins close calls (`src/render/metropolis.ts`). Word breaks are two and a half letter gaps wide.
- **Home:** a map of an exact street address gets a hobbit-hole at its centre, with a round door, a window and a smoking chimney. An address is exact when Nominatim's result has a house number or is itself a house or building. Towns, postcodes, regions and entered coordinates get no home. The **Mark home on the map** checkbox follows this rule (shown undecided until an address is looked up), and ticking or clearing it overrides the rule and redraws the current map without downloading again. Entering a new location returns it to automatic. A settlement at the home's spot is named beside the home instead of drawn under it.
- **Title banner:** a ribbon with the place's name in large type and an italic line beneath saying where it lies and the realm's extent ("a realm 3 miles about"). The name depends on how the location was given. An exact street address shows its house number and street as typed ("21 Lake Road", even when a shop stands there), or the building's name when it was searched by name ("White House"), with the town and state beneath. A town, region or landmark shows its own name, with state and country (or, for a landmark, town and state). A postcode shows its town, with "Postcode …" beneath. Coordinates have no name of their own, so the map is called "The Lands about …" after its leading settlement near the centre, or "Uncharted Lands" if there is none, with the coordinates beneath.
- **River names** bend along the river (SVG `<textPath>`), set beside a smoothed stretch of it and reading left to right. Stretches that bend too sharply for lettering are skipped. Other names stay straight.
- **Coasts:** parallel waterlines run out in the water, following a simplified shore so piers and marinas don't tangle them.

## Where the data comes from

**Map features.** OpenStreetMap data comes as [OpenMapTiles](https://openmaptiles.org/)-schema vector tiles: small, CDN-cached pieces of the map. Each tile is requested from [OpenStreetMap US](https://tiles.openstreetmap.us/), a US non-profit (no key, up to 8 requests at a time). If that fails, the app falls back to [OpenFreeMap](https://openfreemap.org/), run from Hungary (no key, at most 4 parallel requests under its terms). After 3 consecutive failures on OSM US, every remaining tile goes straight to OpenFreeMap. Both serve the same schema, so a map can mix tiles from either.

**Tile zoom.** A map uses zoom 14, the most detailed, unless that needs more than 300 tiles. Large maps then step down to zoom 13 or lower, which drops some small paths and streams. A 5-mile map is about 90 tiles, roughly 2 MB.

**Bay and sea names.** Detailed tiles name only nearby water, so the 1–4 zoom-10 tiles covering the map are also fetched, for the names of large bays and seas only. When a name's line runs beyond the map (a bay seen only at the rim), the name is set on the nearest open sea water on the map. Water nearer another off-map bay's line is left to that bay. If these extra tiles fail, the map is drawn without those names.

**Tile edges.** Shapes are clipped exactly at tile edges so neighbouring tiles abut instead of overlapping. Outlines and shore ripples skip those artificial cut lines. Lines cut at tile edges are rejoined (ends within about 3 m), so rivers and lakes keep one label.

**Mountains.** Mountains come from OSM itself, not elevation data. Every mapped peak gets a glyph sized by its recorded height relative to the map's other peaks. The lowest third become hills. Summits near the map's edge are drawn smaller so they fit inside the rim, and a summit too close to the rim even for that is left unnamed, so no name stands beside empty ground. Named ridges and arêtes get a chain of glyphs. Peaks are placed before labels, so each summit's name sits beside its own mountain.

**Address lookup** uses Nominatim.

**Usage terms.** OSM US is free for low-volume, non-commercial use, and revenue-generating use needs its written permission. OpenFreeMap allows commercial use.

## Departures from the plan

- **No Overpass and no elevation tiles.** The plan's Overpass server was constantly at capacity, so map data now comes from vector tiles (above). The Terrarium elevation tiles are gone too, along with what depended on them: shaded elevation bands, terrain-derived hills and ridges, and sea derived from bathymetry. The sea is now the tiles' own ocean shapes.
- **No administrative boundaries** are drawn.
- **One line per road.** Ramps, slip roads and interchange loops are left out. Divided roads (freeways, dual carriageways) are mapped as two one-way carriageways. Each carriageway's pieces are chained, and where two of the same class run side by side (within 60 m) in opposite directions, one is dropped. See `collapseDualCarriageways` in `src/tiles.ts`.
- **Larger symbols.** Settlement marks are 1.8× their base size and mountains about 1.35× (spacing widened to match). Village and hamlet pictures are larger again, so each settlement picture stands about as tall as its name's lettering, and pictures scale with the Names detail along with their names.
- **Hand-drawn style** instead of the plan's tan-faced mountain triangles and cased roads (see *Drawing style*). Trees are not clipped to their forest.
- **Fonts.** The plan bundles WOFF2 files only, but resvg can't read WOFF2. TTF copies are bundled for the PNG renderer, and the WOFF2 files are used for the page and for embedding in exported SVGs.
- **Rectangular maps** use the same pipeline with a rectangular bounding box, clip and neatline. The canvas keeps its longest side at 2048 px, and PNG export scales the longest side to 4096 px.
- **Cache keys** are `map:{version}:{circle|rect}:{seed}` (`MAP_CACHE_VERSION` in `src/input.ts`). Bundles cached under another version are deleted on startup.
- **Thin water in blue only.** Water areas averaging under 3 px wide (ditches, drains, narrow channels) are drawn in water blue without the ink outline or ripples, which would turn them into black squiggles.
- **Streams don't block symbols.** Mountains and trees avoid rivers, canals, lakes and sea, but not streams.
- **Miles.** Inputs, the title, the scale bar, neatline graduations and export filenames use miles. The limits stay within the plan's metric caps: 15 mi ≈ 24.1 km radius.
- **Path clipping.** All geographic paths are clipped to the canvas (d3 `clipExtent`), which keeps resvg from allocating huge buffers during PNG export.

## Licences

- Source code: MIT ([LICENSE](LICENSE)).
- IM FELL English typeface: SIL Open Font License ([public/fonts/OFL.txt](public/fonts/OFL.txt)).
- Map data: © OpenStreetMap contributors (ODbL), © OpenMapTiles. Tiles by OpenStreetMap US and OpenFreeMap. This attribution is printed on every map and export.
