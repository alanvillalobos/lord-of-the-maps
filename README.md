# Fantasy Map Generator

Turn any real place into an antique, hand-engraved fantasy map.

**[Make a map →](https://alanvillalobos.github.io/lord-of-the-maps/)**

![A map of central London drawn by the app: the Thames, parks and districts in pen and ink on parchment, with LONDON lettered across the city in red](docs/example-london.jpg)

Type in your address, your town or any coordinates, and the app draws the area around it from real map data. Rivers, lakes, coasts, roads, railways, forests, fields, hills, villages and towns all appear in pen and ink on parchment, with names in old-style lettering. A street address gets a little burrow-home, dug into a grassy mound, marking home.

Everything happens in your browser. There's nothing to install, no account and no sign-up.

## Making a map

1. Enter an **address** (a street address, a town, a landmark or a postcode) or switch to **coordinates**.
2. Choose a **circle** (0.5–15 miles in radius) or a **rectangle** (1–30 miles a side).
3. Press **Create map**. The first draw downloads the map data and can take a few seconds.
4. Adjust as you like. These redraw the map straight away, without downloading again:
   - **Detail** has a slider for each of roads, water, mountains, forests & fields, settlements and names, plus a **Railways** checkbox. Hover over a slider to see what its setting draws. **Sparse**, **Standard** and **Full** set them all at once.
   - **Mark home on the map** adds or removes the burrow-home.
   - **Winter vegetation** draws the trees bare, except the pines.
   - **Arrows to nearby towns and cities** adds signposts at the edge pointing to places beyond the map.
5. **Download SVG** for a scalable file, or **Download PNG** for a 4096-pixel image to print.

The same place and settings always produce the same map.

## Sharing a map

The page's address always holds your current settings, so you can copy it from the address bar and send it to anyone. Opening the link draws the same map.

Links are short and readable, for example:

```
https://alanvillalobos.github.io/lord-of-the-maps/?address=London,+UK&radius=4&roads=3&names=1
```

| In the link | Means |
|---|---|
| `address=…`, or `lat=…&lon=…` | the place |
| `radius=…` | a circle this many miles in radius |
| `shape=rect&width=…&height=…` | a rectangle, in miles |
| `roads=…`, `water=…`, `mountains=…`, `forests=…`, `settlements=…`, `names=…` | a detail slider's setting, counted from 1 at its left end |
| `rail=0` | no railways |
| `winter=1` | winter vegetation |
| `arrows=0` | no arrows to nearby towns |
| `home=1` or `home=0` | show or hide the home mark |

## Where the data comes from

The maps are drawn from [OpenStreetMap](https://www.openstreetmap.org/), the free map of the world made by volunteers. If something is missing or wrong on your map, it's probably missing or wrong there too, and anyone can fix it.

- **Map data:** © OpenStreetMap contributors, available under the [Open Database License](https://www.openstreetmap.org/copyright), in the [OpenMapTiles](https://openmaptiles.org/) format.
- **Map tiles:** served by [OpenStreetMap US](https://tiles.openstreetmap.us/), with [OpenFreeMap](https://openfreemap.org/) as a fallback.
- **Address lookup:** [Nominatim](https://nominatim.org/).

Every map and export carries this attribution. OpenStreetMap US's tiles are free for low-volume, non-commercial use, and commercial use needs its permission.

## Running it yourself

The app is a static site built with [Vite](https://vite.dev/) and TypeScript.

```sh
npm install
npm run dev       # http://localhost:5173
npm run build     # typecheck and build into dist/
npm run preview   # serve dist/
```

Pushing to `main` publishes the site to GitHub Pages through [.github/workflows/deploy.yml](.github/workflows/deploy.yml).

To learn how the maps are drawn (the detail rules, the drawing style and the data handling), read [docs/how-it-works.md](docs/how-it-works.md).

## Licences

- **Source code:** MIT ([LICENSE](LICENSE)).
- **Typeface:** IM FELL English by Igino Marini, under the SIL Open Font License ([public/fonts/OFL.txt](public/fonts/OFL.txt)).
- **Map data:** © OpenStreetMap contributors (ODbL), © OpenMapTiles.

Every mountain, tree and town is drawn by code.
