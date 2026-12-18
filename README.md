# globe-map

A WebGL 3D globe map rendering library

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP – Initial development is in progress, but there has not yet been a stable, usable release suitable for the public.](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/globe-map.svg)](https://www.npmjs.com/package/globe-map)

---

English · [العربية](./README_ar.md) · [Español](./README_es.md) · [Français](./README_fr.md) · [हिन्दी](./README_hi.md) · [日本語](./README_ja.md) · [한국어](./README_ko.md) · [Português](./README_pt.md) · [Русский](./README_ru.md) · [简体中文](./README_zh-CN.md)

> This page was machine-translated from Japanese and partially edited. It may contain errors. Corrections are welcome via pull request.

## What is globe-map?

globe-map displays an interactive 3D globe in the browser. It uses a vertical near-sided perspective projection, which places the camera above the Earth. You can look straight down or tilt the camera toward the horizon, much as you would in Google Earth.

With a little HTML and JavaScript, you can add a globe to your app. Use the mouse to pan to a different longitude and latitude, zoom, or rotate the view. Overlay image tiles, roads, buildings, and icons on the surface.

You can also display an OpenStreetMap basemap directly.

![A globe centered on East Asia, showing Japan and the islands of Southeast Asia.](./images/openstreetmap-globe.png)

[Map data © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

![Railway tracks and streets around Nagoya Station, with raster tiles on the left and vector tiles on the right.](./images/openstreetmap-raster-vector.png)

[Map data © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

globe-map supports common geographic information system (GIS) tasks such as placing icons at feature locations and drawing roads and buildings. You can also record changes on a timeline and revisit the map as it appeared at an earlier time.

[Try the live demos](https://kekyo.github.io/globe-map/)

Many mapping libraries use an immutable API. globe-map uses an imperative API so you can update individual features quickly. You can change coordinates, adjust properties such as color, and interpolate between values for smooth animations with little overhead.

### Features

- Runs in modern browsers such as Chromium and Firefox using JavaScript, WebGL2, and WebAssembly.
- Ships as an npm package with TypeScript declarations. A few lines of code give your web app a working map viewer.
- Draw the ground, roads, and buildings in separate layers and adjust their order and opacity.
- Use elevation data to show terrain relief, draw buildings in 3D based on their height, and get the ID of a building when you click it.
- Make icons face the screen or lie along the surface. Place text along roads and shipping routes.
- Cover the globe with raster map tiles or render vector tiles directly.
- Drag and scroll to move the camera. Read the longitude, latitude, and height of the surface under the pointer.
- Record point movements on a timeline and display their positions at a time you choose (experimental).
- Embed a map in a React page with the optional React component.

### Requirements

- A browser with WebGL2 and WebAssembly support. Most modern browsers meet these requirements.
- React is optional. The React component supports React 18 and later.

---

## Installation

Install the [globe-map npm package](https://www.npmjs.com/package/globe-map) in your web app's directory.

```sh
npm install globe-map
```

## Quick start

This example displays an OpenStreetMap basemap. In the HTML, add a canvas for the map and an empty element for the attribution. Set the size of the canvas in CSS and supply the attribution text and link when you register the tile source.

### index.html

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
      #attribution { position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px; }
    </style>
  </head>
  <body>
    <!-- The globe appears here. -->
    <canvas id="globe"></canvas>
    <div id="attribution" hidden></div>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

### main.ts

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// Create a GlobeData instance to manage the shared data.
const data = await createGlobeData();

// Add an OpenStreetMap raster tile source.
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// Create a GlobeMap for this canvas.
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  view: { lng: 136.88515351281148, lat: 35.170400346340735, z: 12_000_000, bearing: 0 },
  antialias: false,
});
map.addLayer({
  id: 'osm-map', type: 'raster', source: osm,
});
const controls = attachPointerControls(map, canvas);

// Update the attribution for the visible layers.
const credit = document.querySelector<HTMLElement>('#attribution')!;
const showCredits = () => {
  credit.replaceChildren();
  for (const { text, url } of map.getAttributions()) {
    if (credit.firstChild) credit.append(' ');
    if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.textContent = text;
      credit.append(link);
    } else credit.append(text);
  }
  credit.hidden = !credit.firstChild;
};
showCredits();
const stopCredits = map.on('attributionschange', showCredits);

// Keep the map if the browser saves the page in the back/forward cache.
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    stopCredits();
    controls.release();
    map.release();
    data.release();
  }
});
```

For step-by-step instructions, see the [tutorial](./docs/en/tutorial.md).

## Try the demos

Open the [demo gallery](https://kekyo.github.io/globe-map/) to try all three demos in your browser. Each demo shows the version of globe-map in its header.

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) lets you navigate the globe and choose a mountain to explore its terrain.
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) lets you move between 1 and 100,000 arrows around the area. Switch basemaps, compare coordinate update methods, draw leader lines, and follow a moving arrow. [Controls and measurements](./examples/many-icons/README.md)
- [Timeline](https://kekyo.github.io/globe-map/timeline/) lets you follow the latest positions on the map on the left while replaying past movements on the right.

To run a demo locally, run `npm ci` and then `npm run build` at the repository root. Start the demo with the corresponding command.

| Demo | Command |
| --- | --- |
| OpenStreetMap | `npm run dev` |
| Many icons | `npm run dev --workspace=examples/many-icons` |
| Timeline | `npm run dev --workspace=examples/timeline` |

---

## Documentation

- [Tutorial](./docs/en/tutorial.md)
- [Public API overview](./docs/en/api.md)
- [Move the camera and get geographic coordinates from a screen position](./docs/en/view-and-controls.md)
- [Use raster and vector tiles](./docs/en/sources-and-layers.md)
- [Display icons and labels at points](./docs/en/points-and-icons.md)
- [Draw roads and buildings and inspect a building under the pointer](./docs/en/vector-layers.md)
- [Add terrain relief and place icons on the ground](./docs/en/terrain-and-heights.md)
- [Interpolate point movements](./docs/en/interpolation.md)
- [Work with the timeline (experimental)](./docs/en/timeline.md)
- [Adjust lighting and stars, check image quality, and measure rendering performance](./docs/en/rendering.md)
- [Display a map in React and subscribe to point updates](./docs/en/react.md)

### Rendering performance reports

- [Measuring vector tile rendering and camera movement](./docs/en/rendering-performance.md)
- [Interaction latency while loading new vector tiles](./docs/en/mvt-tile-transitions.md)
- [Responsiveness and display times while loading new vector tiles](./docs/en/mvt-rendering-performance.md)
- [Frame pacing and responsiveness while loading vector tiles](./docs/en/mvt-frame-pacing.md)

---

## About this project

globe-map builds on [maplibre-gl-layers](https://github.com/kekyo/maplibre-gl-layers/) and [massive-sprites](https://github.com/kekyo/massive-sprites/). If you've used either project, much of the globe-map API will look familiar.

## License

[MIT License](./LICENSE)

---

## History

- 0.7.0
  - Added `map.createTerrainProvider` to [load elevation tiles](./docs/en/terrain-and-heights.md#load-elevations-from-tiles) as the camera moves.
  - Added `convertGeoJson` to [import GeoJSON points, lines, and polygons](./docs/en/vector-layers.md#draw-geojson-points-lines-and-polygons-together) for icon and vector layers.
  - Added `readMvtMetadata` to inspect available layers and zoom ranges before downloading vector tiles. You can now [filter features by layer](./docs/en/sources-and-layers.md#inspect-and-filter-vector-tiles) and use `joinBy` to connect lines across tile boundaries for continuous dashes and labels.
  - Use `map.setSymbolLayout` to [prioritize icons and labels across layers](./docs/en/points-and-icons.md#pick-icons-and-labels). `map.pickSymbol` returns the topmost visible icon or label at a screen position.
  - Added [animated transitions between flat and 3D buildings](./docs/en/sources-and-layers.md#building-height-and-selection). In either mode, `setBuildingHighlight` highlights a single footprint without repainting tiles. Click or tap a building in the [OpenStreetMap demo](https://kekyo.github.io/globe-map/osm/) to highlight it and inspect its attributes.
  - Extended [`globe-map/benchmark`](./docs/en/rendering.md#measure-draw-commands-and-gpu-time) to report draw call counts, texture capacity, and GPU time where supported.
- 0.6.0
  - Expanded [touch controls](./docs/en/view-and-controls.md#touch-gestures) in `attachPointerControls` and React's `GlobeView`. Drag with one finger to pan, pinch to zoom, or slide two fingers up or down to tilt.
  - Added two-finger rotation. To prevent accidental turns while pinching, the map ignores the first 15° of a twist by default. Set `touch.rotationThreshold` to change this angle.
  - Added [`cooperative` mode](./docs/en/view-and-controls.md#scrolling-the-page) for embedded maps. Use one finger to scroll the page and two fingers to pan the map.
  - Added double-tap zoom and a `touch.onTap` callback for single taps. You can now tap a location in the OpenStreetMap demo or an arrow in the Many icons demo to select it.
- 0.5.0
  - Translated the README, tutorial, API guides, and rendering performance reports into eight more languages, bringing the total to ten.
  - Published the [Many icons demo guide](./examples/many-icons/README.md) in English, covering the controls and performance measurements.
  - Fixed an issue that could leave both maps blank in Firefox when running the [Timeline demo](https://kekyo.github.io/globe-map/timeline/).
  - Added a Timeline preview to the [demo gallery](https://kekyo.github.io/globe-map/). The demo and its source code now open in new tabs.
- 0.4.0
  - Fixed the release checks to verify each demo's URL and version even when the gallery opens it in a new tab.
  - Updated the Timeline demo test to select providers and viewpoints from the dropdown menus using Playwright MCP.
- 0.3.0
  - Extended the experimental timeline API so apps can use the same controls to replay point movements from memory or a remote server. Apps can subscribe to updates by map area and time range. [Timeline guide](./docs/en/timeline.md)
  - Added a [Timeline demo](./examples/timeline/) that shows live positions and past movements on two maps side by side.
- 0.2.0
  - Expanded the README and published the tutorial, API guides, and rendering performance reports in English.
- 0.1.0
  - Initial release.
