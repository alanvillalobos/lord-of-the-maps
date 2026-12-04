# Fantasy Map Generator

Turn any real place into an antique, hand-engraved fantasy map.

- **[Make a map →](https://alanvillalobos.github.io/lord-of-the-maps/)**
- [Legend](https://alanvillalobos.github.io/lord-of-the-maps/legend.html): every symbol the maps use, from trees to towns

| [Lewistown, PA](https://alanvillalobos.github.io/lord-of-the-maps/?address=Lewistown,+PA&s=Fq0tA) | [Lake Placid, NY](https://alanvillalobos.github.io/lord-of-the-maps/?address=Lake+Placid,+NY) |
| --- | --- |
| ![Map of Lewistown, Pennsylvania, where the Juniata River winds between Jacks, Shade and Blue Mountains](docs/example-lewistown.jpg) | ![Map of Lake Placid in the Adirondacks](docs/example-lake-placid.jpg) |
| [**Portland, ME**](https://alanvillalobos.github.io/lord-of-the-maps/?address=Portland,+ME&s=FostA) | [**Rio de Janeiro**](https://alanvillalobos.github.io/lord-of-the-maps/?lat=-22.93&lon=-43.19) |
| ![Map of Portland, Maine, with Casco Bay and its islands](docs/example-portland.jpg) | ![Map of Rio de Janeiro, with RIO DE JANEIRO lettered across the city in red above Guanabara Bay and Sugarloaf](docs/example-rio.jpg) |

Enter an address, town or coordinates and the app draws the surrounding area from OpenStreetMap data: water, roads, railways, forests, hills and settlements in pen and ink, with old-style lettering. A street address gets a little burrow-home marking the spot.

It runs entirely in your browser. No install or sign-up.

## Using it

- Pick a **circle** (0.5–15 mile radius) or **rectangle** (up to 30 miles a side) and press **Create map**.
- Tune **detail** per layer, or choose **Sparse**, **Standard** or **Full**. Toggle railways, the home mark, winter trees and signposts to nearby towns.
- Download as **SVG**, or as a 4096-pixel **PNG** for printing.
- The page URL holds all your settings, so copy it to share the exact map.

## Running it locally

There's no command-line map maker; the app runs in a browser. To serve it from your own machine:

```sh
git clone https://github.com/alanvillalobos/lord-of-the-maps.git
cd lord-of-the-maps
npm install
npm run dev       # open http://localhost:5173
```

`npm run build` makes a static site in `dist/`. For how the maps are drawn, see [docs/how-it-works.md](docs/how-it-works.md).

## Credits and licences

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL), © [OpenMapTiles](https://openmaptiles.org/). Tiles from [OpenStreetMap US](https://tiles.openstreetmap.us/) (free for low-volume, non-commercial use) and [OpenFreeMap](https://openfreemap.org/). Address lookup by [Nominatim](https://nominatim.org/).
- Typeface: IM FELL English by Igino Marini, [SIL Open Font License](public/fonts/OFL.txt).
- Code: [MIT](LICENSE).
