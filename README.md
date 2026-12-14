# globe-map

A JavaScript library for displaying a 3D globe in the browser

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

---

[日本語はこちら](./README_ja.md)

## What is globe-map?

globe-map displays an interactive 3D globe in the browser. It uses a vertical near-sided perspective projection, which places the camera above the Earth. You can look straight down or tilt the camera toward the horizon, much as you would in Google Earth.

With a little HTML and JavaScript, you can add a globe to your app. Use the mouse to pan to a different longitude and latitude, zoom, or rotate the view. Overlay image tiles, roads, buildings, and icons on the surface.

You can also display an OpenStreetMap basemap directly.

![A globe centered on East Asia, showing Japan and the islands of Southeast Asia.](./images/openstreetmap-globe.png)

[Map data © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

![Railway tracks and streets around Nagoya Station, with raster tiles on the left and vector tiles on the right.](./images/openstreetmap-raster-vector.png)

[Map data © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

globe-map supports common geographic information system (GIS) tasks such as placing icons at feature locations and drawing roads and buildings. You can also record changes on a timeline and revisit the map as it appeared at an earlier time.

Many mapping libraries use an immutable API. globe-map uses an imperative API so you can update individual features quickly. You can change coordinates, adjust properties such as color, and interpolate between values for smooth animations with little overhead.

### Features

- Run globe-map in modern browsers such as Chromium and Firefox using JavaScript, WebGL2, and WebAssembly.
- Install the npm package with TypeScript declarations and add a working map viewer to your app in a few lines of code.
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

---

## Orient moving icons and attach labels

To point an arrow along its course, set the icon layer's `style.rotationAlignment` to `'map'` and supply a clockwise bearing from geographic north as `rotation`. For example, `45` points northeast. In `billboard-perspective` mode, the arrow points northeast as it appears in the current view, even when you tilt the camera. The default alignment, `'image'`, rotates the image relative to its orientation in the selected display mode.

To attach a label to a parent image, set the label's `mode` to `'parent-image'` in `setLinkedImages()`. The label lies in the same plane and turns with the parent. Its `distance` uses the parent's units. Both `bearing` (where to place the label) and `rotation` (which way the label faces) are measured clockwise from the top of the parent image.

## Try the demos

Open the [demo gallery](https://kekyo.github.io/globe-map/) to try both examples in your browser. The heading on each control panel shows the version of globe-map in use.

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) lets you navigate the globe and choose a mountain to explore its terrain.
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) lets you animate anywhere from 1 to 100,000 arrows around Nagoya Station. Switch basemaps, compare coordinate update methods, draw leader lines, and follow a moving arrow. [Controls and measurements (in Japanese)](./examples/many-icons/README_ja.md)

To run the demos locally, run `npm ci` and then `npm run build` at the repository root. Start OpenStreetMap with `npm run dev` or Many icons with `npm run dev --workspace=examples/many-icons`.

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

---

## About this project

globe-map builds on [maplibre-gl-layers](https://github.com/kekyo/maplibre-gl-layers/) and [massive-sprites](https://github.com/kekyo/massive-sprites/). If you've used either project, much of the globe-map API will look familiar.

## License

Released under the MIT License.
