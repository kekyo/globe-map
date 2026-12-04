# globe-map

A WebGL 3D globe map rendering library

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP – Initial development is in progress, but there has not yet been a stable, usable release suitable for the public.](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

---

[(For Japanese language/日本語はこちら)](./README_ja.md)

> Please note that this English version of the document was machine-translated and then partially edited, so it may contain inaccuracies.
> We welcome pull requests to correct any errors in the text.

## What Is This?

globe-map renders an interactive 3D globe in the browser using WebGL2 and WebAssembly. It can display OpenStreetMap raster or vector tiles, draw roads and buildings, and place markers at geographic coordinates. The npm package includes TypeScript declarations and an optional React component.

The Japanese tutorial builds a map of Nagoya and adds markers and a line connecting them. [Tutorial (Japanese)](./docs/ja/tutorial.md) · [API guide (Japanese)](./docs/ja/api.md)

---

## Orient moving icons and attach labels

To point an arrow along its course, set the icon layer's `style.rotationAlignment` to `'map'` and supply a clockwise bearing from geographic north as `rotation`. For example, `45` points northeast. In `billboard-perspective` mode, the arrow points toward northeast as it appears in the current view, including when the camera tilts. The default alignment, `'image'`, rotates the image relative to its orientation in the selected display mode.

To attach a label to a parent image, set the label's `mode` to `'parent-image'` in `setLinkedImages()`. The label lies in the same plane and turns with the parent. Its `distance` uses the parent's units. Both `bearing` (where to place the label) and `rotation` (which way the label faces) are measured clockwise from the top of the parent image.

## Try the demos

Open the [demo gallery](https://kekyo.github.io/globe-map/) to try both examples in your browser. The heading on each control panel shows the version of globe-map in use.

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) lets you navigate the globe and choose a mountain to explore its terrain.
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) lets you move up to 100,000 arrows around Nagoya Station. Switch basemaps, compare coordinate update methods, draw leader lines, and follow a moving arrow. [Controls and measurements (Japanese)](./examples/many-icons/README_ja.md)

To run the demos locally, run `npm ci` and then `npm run build` at the repository root. Start OpenStreetMap with `npm run dev` or Many icons with `npm run dev --workspace=examples/many-icons`.

## License

Under MIT.
