# How it works

Technical notes for anyone working on the code. For what the app does and how to use it, see the [README](../README.md); the original specification is in [reference/fantasy-map-project-plan.md](../reference/fantasy-map-project-plan.md).

## Modules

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

Each layer has its own slider, with only as many stops as look different on the map, plus a **Railways** checkbox. **Sparse** sets every slider to its first stop and turns railways off; **Standard** (the default) and **Full** set the defaults and the last stops.

| Slider | Stops (default in bold) |
|---|---|
| Roads | Highroads: motorway, trunk, primary and secondary · **Roads**: + tertiary · Lanes: + residential streets (residential and unclassified roads are one "minor" class in the tiles) · Trails: + tracks and paths |
| Water | Rivers & lakes: rivers, canals, and lakes of at least 2,500 px² · **Streams & ponds**: + streams that are named or at least 200 px long, and ponds down to 400 px² · Brooks: + every stream and brook |
| Mountains | Summits: 115 px spacing, only the highest peaks · **Ranges**: 64 px · Most peaks: 44 px, nearly every mapped peak (summits still keep 44 px apart, hills 31 px) |
| Forests & fields | Woodland: forest shading only · Trees: trees every 15 px, names of woods, heaths and parks · **Fields & meadows**: + field, meadow, heath, scrub, orchard and reed marks, lone trees and roadside poplars |
| Settlements | Cities: cities only, plus castles and ruins · **Towns & villages**: + towns, villages and hamlets, and the other landmarks · Quarters: + the names of suburbs and neighbourhoods, written across them (only cities have these) |
| Names | Few: 15 names at 1.5× size · **Some**: 40 at 1.25× · Many: 80 at 1× |

The Names limit doesn't count settlements drawn as pictures (hamlets and up): every one is named, so the Settlements slider decides how many place names appear. A hamlet whose name finds no room is left off the map rather than drawn nameless.

Detail only filters what is drawn. The cached data is always complete, so moving a slider redraws the current map in about half a second without downloading anything. The rules live in `src/detail.ts`.

All procedural choices (ink jitter, symbol placement, tree rotation) use a seed derived from the rounded centre and radius, so the same request always produces the same map.

## Drawing style

The look follows antique hand-drawn maps. No artwork is copied: every symbol is drawn procedurally.

- **Mountains:** five shapes: tall spires, saw-toothed crests, twin summits with a saddle, crags that break off eastwards in a stepped cliff, and rounded domes. The east face of tall peaks is inked solid. Other east faces are hatched, either across the face or down the slope. Short strokes shade the west face, and skirt strokes trail from the foot. All shading is clipped to the mountain's outline.
- **Ranges:** mapped ridges, and links between neighbouring summits (never across water), are walked with overlapping peaks and smaller foothills on alternating sides.
- **Trees** stand only on land the map data marks for them, drawn back to front in ink on parchment. The tiles don't say what kind of tree grows anywhere, so each kind is chosen from its surroundings:
  - **Forests** are packed with oaks, with patches of jagged-crowned maples, and with patches of spiky pines. The patches come from smooth noise, and pines take over towards mountains: nearness to a peak (or, half as strongly, a hill) tips the noise towards pine, so slopes are mostly pine while lowland woods keep scattered pine patches. Right on the banks of lowland rivers, streams, lakes and marshes (about one tree's width from the water), about half the trees are weeping willows. Edge trees stand whole rather than clipped, over a faint wash.
  - **Meadow and heath** get a loose scattering of lone birches and oaks (sometimes willows right by water, pines on the slopes).
  - **Roads beside meadow, heath, scrub or orchard** are lined with stretches of tall, narrow poplars on the green side, where their crowns stay clear of the road. Not every such road gets them: they come and go like avenues. They appear at the Fields & meadows stop.
  - **Winter vegetation** (a checkbox under Detail) strips every tree but the pines to bare branches, including orchards, with weeping twigs on the willows. It redraws the current map without downloading again.
- **Open land** gets faint hand-drawn marks, scattered in loose clumps rather than tiled: grass tufts on meadow and fell, low heather clumps on heath, lumpy bushes on scrub, reeds over standing water on wetland, and small fruit trees in rough rows on orchards and vineyards. Each mark has its own proportions and pen weight. Farmland is ploughed instead: each field is filled edge to edge with wavering furrows in its own random direction, spacing and pen weight, with a narrow unploughed margin along its edges so neighbouring fields stay distinct. Fields cut apart at tile edges are rejoined first, so a field is never split into two directions.
- **Freehand variation:** every mountain and tree is drawn with its own random proportions and strokes, so no two match. Slopes break at a varying number of notches and meet at the summit. Hatching varies in spacing, length and angle, and pen pressure varies from stroke to stroke. Tree crowns lean and have uneven lobes, conifers vary their tier count, lean and drooping boughs, willow fronds fall independently, and bare trees fork differently every time.
- **Lines:** every road is a single solid pen line drawn four ways, one per Roads slider stop: highroads (motorway to secondary) twice as heavy as roads (tertiary), lanes (streets) finer still in a lighter brown ink, and tracks and paths dotted. Railways are a road line with single cross-ties. Double track, sidings and yards are mapped as parallel lines a few metres apart, so each railway corridor is drawn once: lines are joined across tile cuts, taken longest first, and any stretch within 6 px of railway already drawn is dropped. A faint displacement filter gives water, rivers and roads a hand tremor.
- **Settlements** are small side-view pictures in pen and ink, on one ladder from grandest to humblest: large city (a walled city with a spire, a dome and great roofs), city (a hill city), walled town, small town, village (cottage and spire), hamlet (two cottages), lookout (a lone tower) and farmstead (one cottage). Suburbs and neighbourhoods stay dots. A place starts on the ladder from its class in the data (cities on the first two steps, towns the next two, villages the next three, hamlets the last), leaning towards the grander for more important places and otherwise chosen at random but seeded by its name, so it always looks the same. Then the map's scale moves it: one step up for each halving of the map's half-extent below 5 km (about three miles), one step down for each doubling above. So a village is a small town on a half-mile map and a lookout or farmstead on a fifteen-mile one. A village rises no higher than a walled town and a hamlet no higher than a village; a city never falls below a walled town, and the map's leading city is always the large city. Names are lettered to suit the picture. On maps whose half-extent is under 5 km, pictures also grow, up to 1.6 times on half-mile maps, as landmarks do. Castles are drawn only for real castles (see Landmarks).
- **Great cities:** a map inside a metropolis (a city the tiles rank 1–3, such as London, Paris or New York) letters its name in red capitals spread widely along a gentle diagonal, as old atlases letter a region, instead of a castle at the one point OSM gives for it. That point otherwise reads as a duplicate of the city's own districts ("London" beside "City of London"). The city's point must lie in the middle half of the map, the map must be at most 8 miles across in half-width, and, unless the map was made from coordinates, the city must be named in the title or the line beneath, so a map of Jersey City keeps New York as a castle. The baseline follows the cartographic rules for spaced area names (Imhof 1975, Barrault 2001): always a single circular arc spanning at most 60° of its circle, its chord tilted at most 45° and read left to right, flatter and gentler arcs preferred, and letters kept off water. Candidates are plain arcs (nine tilts, five offsets, five bows) and arcs fitted to stretches beside the map's three longest named rivers, its mapped ridges and, when its mountains lie in a long chain, the chain's line. The one whose letters cross the fewest names, pictures, mountains and waters wins, and a river or range arc wins close calls (`src/render/metropolis.ts`). Word breaks are two and a half letter gaps wide.
- **Landmarks** are the few points of interest that suit an old map, each drawn in the same pen as the settlements: castles, ruins, moot-halls (town halls), inns (pubs, guest houses and hostels), schools (a hall with a bell-cote), steeples (any place of worship, drawn as a church: a nave with a spired tower at one end) and barrows (cemeteries). Everything else in the tiles' `poi` layer is left out, along with kindergartens, preschools, hotels and courthouses. Castles named as manors or palaces ("Maison Lambert", "Palais de l'Isle") are drawn as halls. Castles and ruins appear on maps of any size; the rest only on maps whose half-extent is 5 km or less, and only from the Towns & villages stop of the Settlements slider. A map holds at most 14 landmarks, and at most a few of each kind. Rarer kinds are placed first, and each kind nearest the centre first, clear of settlements, the home and water (castles and ruins may stand in water). A landmark touching the home or a settlement is moved straight away from it by up to 1.5 times its size rather than left out. The closer in the map, the larger landmarks are drawn, as settlements are: base size on maps whose half-extent is 5 km (about 3 miles), up to 1.6 times it on half-mile maps, where a school is the neighbourhood's landmark; their names grow half as much. Names are upright like settlements' (barrows' in italic) and go on a landmark's far side from the home. Names are shortened: an aside in brackets or after a comma is dropped, schools lose their grade ("Greenbrook Elementary School" becomes "Greenbrook School"), and a name over 30 letters, or one that only says what the place is ("Classrooms"), is left off. Steeples are never named. A school or inn whose name finds no room is left off the map, like a hamlet.
- **Home:** a map of an exact street address gets a burrow-home dug into a grassy mound at its centre, with a round door, a window and a smoking chimney. An address is exact when Nominatim's result has a house number or is itself a house or building. Towns, postcodes, regions and entered coordinates get no home. The **Mark home on the map** checkbox follows this rule (shown undecided until an address is looked up), and ticking or clearing it overrides the rule and redraws the current map without downloading again. Entering a new location returns it to automatic. A settlement at the home's spot is named beside the home instead of drawn under it.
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
