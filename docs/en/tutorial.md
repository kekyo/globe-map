# Tutorial

In this tutorial, you'll use TypeScript and Vite to display a globe and add markers to an OpenStreetMap basemap.
Start in an empty directory.

1. Run `npm init -y` to create a project.
2. Install the development tools with `npm install -D vite typescript`. See the [Vite guide](https://vite.dev/guide/).
3. Run `npm install globe-map` to add globe-map to your project.

## Draw a square on the globe

Create `index.html` and `main.ts` in the same directory. The CSS below sizes the canvas to match the browser window so the globe fills the page.

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>The globe</title>
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
    </style>
  </head>
  <body>
    <canvas id="globe" aria-label="The globe"></canvas>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

In `main.ts`, create the globe and draw a square in the center.

In globe-map, a source is an object that holds data such as positions and shapes. You register sources with a `GlobeData` object, which is independent of any canvas.
In this example, you first store the coordinates of the square in a vector source called `region`. Then you create a view to display the data.
A layer tells the view how to draw a source, for example as lines or filled shapes. Here you'll add a layer that fills the square.

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// Create a GlobeData instance to manage the shared data.
const data = await createGlobeData();
// Create a vector source for the coordinates.
const region = data.addSource({ id: 'region', type: 'vector' });
// Define the vertices of the square.
region.replaceFeatures([{
  id: 'square',
  geometry: {
    type: 'polygon',
    outer: [
      { lng: -8, lat: -8 }, { lng: 8, lat: -8 },
      { lng:  8, lat:  8 }, { lng: -8, lat: 8 },
    ],
  },
}]);

// Create a GlobeMap for this canvas.
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  // Set the initial camera position and orientation.
  view: { lng: 0, lat: 0, z: 12_000_000, bearing: 0 },
  antialias: false,
  // Optional lighting settings give the globe a more natural appearance.
  lighting: {
    mode: 'fixed',
    directionToLight: [-0.6, 0.6, 1],
    ambient: 0.25,
    softness: 0.2,
  },
});
// Set the ground color.
map.setGroundColor('#397ea1');
// Add a layer to fill the square on this map.
map.addLayer({
  id: 'square-fill',
  type: 'fill',
  source: region,
  paint: { color: '#ff9858' },
});

// Enable pointer controls.
const controls = attachPointerControls(map, canvas);

// Keep the map if the browser saves the page in the back/forward cache.
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    controls.release();
    map.release();
    data.release();
  }
});
```

To show the same data on another canvas, call `createGlobeMap` again on the same `data` object.
Add a layer that uses the same `region` source to each view. You can then update the square's coordinates once and see the change in both views.

> This example uses plain TypeScript. Once the globe is on screen, the basic operations are the same in React.
> See [Display a map in React](./react.md).

In `view`, `lng` and `lat` are longitude and latitude in degrees, `z` is the camera altitude in meters, and `bearing` is the heading in degrees, with north at 0°.
For the square's outline, list the `lng` and `lat` pairs in `outer` in order around the perimeter. globe-map connects the last vertex to the first automatically. This example omits the vertex height `z` so the square lies on the surface.

Run `npx vite` and open the URL it prints. You should see an orange square on the surface of a blue globe, right in the center.

![A blue globe against a starry sky with an orange square in the center.](../../images/first-globe.png)

Drag the surface to turn the globe. The square stays in place on the globe as it turns. Scroll the wheel to zoom in and out around the point under the pointer.
With no other landmarks it can be hard to tell, but you're rotating the globe and moving the camera closer to or farther from the surface.

## Display a world map from OpenStreetMap

Now that you can draw a square on the globe, try displaying an OpenStreetMap basemap.
For this example, you'll use raster tiles. At each zoom level, the provider divides the map into a grid and serves each cell as an image.

> When you use the official OpenStreetMap tiles, you must display attribution on the map. See the [tile usage policy](https://operations.osmfoundation.org/policies/tiles/).
> Raster tiles don't include attribution, so supply it yourself in `attributions` as shown below.
> Later in this tutorial, you'll see how to display the attribution on the page and keep it up to date.

Remove `const region = data.addSource(...)` and `region.replaceFeatures(...)` for the square from `main.ts`.
Replace the code from `map.setGroundColor(...)` through the square's `map.addLayer(...)` call with the following code.
The ground color matches the ocean in the tiles.

```typescript
// Create an OpenStreetMap raster tile source.
const rasterSource = data.addSource({
  id: 'osm',
  // Use raster tiles.
  type: 'raster-xyz',
  // Use the Web Mercator tiling scheme.
  tilingScheme: 'web-mercator',
  // Request tiles using this URL pattern.
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  // Tile width and height in pixels.
  tileSize: 256,
  // Minimum and maximum zoom levels.
  minZoom: 0,
  maxZoom: 19,
  // Attribution.
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// Add the source to the map as a layer.
map.addLayer({
  id: 'osm-map',
  type: 'raster',
  source: rasterSource,
});

// Set the initial camera coordinates.
map.setView({ lng: 136.88515351281148, lat: 35.170400346340735 });
// Set the ground color.
map.setGroundColor('#aad3df');
```

As you zoom in with the wheel, globe-map automatically loads images for the area in view.
Hold Ctrl and drag to tilt the camera. Even flat raster images give a sense of depth from this angle.
The globe uses the same perspective projection at every zoom level, so you may still notice the Earth's curvature even when the map looks almost flat.

![A tilted view of Nagoya Station in Japan and the surrounding area.](../../images/openstreetmap-detail.png)

[Map data © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

`minZoom` and `maxZoom` specify the range of zoom levels available from the provider.
For your own tiles, set that range and `urlTemplate` to match your tile server.

## Display a map with vector tiles

In a raster tile, the provider has already drawn everything from road colors to place names. Changing the colors of the ground, sea, or roads requires different images.

Vector tiles contain coordinates for points, lines, and polygons that represent features such as roads and buildings, along with the attributes of those features.
The browser draws the map, so you can use the same tiles to change the color and width of roads or give buildings height.

globe-map can draw points, lines, and polygons and load some vector tile formats directly as layers.
In this example, you'll switch the globe to vector tiles in Mapbox Vector Tile (MVT) format from OpenStreetMap's public server.

Replace `const rasterSource = data.addSource(...)` and `map.addLayer(...)` in the raster example with the code below.
Keep the camera and ground color settings.

> OpenStreetMap includes attribution in the TileJSON metadata for its vector tiles, so you can omit `attributions`.

```ts
// Create an OpenStreetMap vector tile source.
const vectorSource = data.addSource({
  id: 'osm',
  // Use MVT vector tiles.
  type: 'mvt-xyz',
  // The provider's metadata includes tile URLs, zoom levels, and attribution.
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});

// Add the source to the map as a layer.
map.addLayer({
  id: 'osm-map',
  type: 'mvt',
  source: vectorSource,
  fallbackHeightMeters: 5
});
```

This provider publishes its tile configuration in a format called TileJSON.
Set `tileJsonUrl` to the URL of that document and globe-map reads the tile URLs, zoom range, and attribution.
Each tile contains several layers for features such as oceans, roads, and rivers. See [OpenStreetMap's TileJSON](https://vector.openstreetmap.org/shortbread_v1/tilejson.json).

With `type: 'mvt'`, globe-map uses all the provider's layers to draw roads, buildings, and place names on a light map.
For a dark map, add `theme: 'dark'` to `addLayer()`.

If a building in the MVT data has no height attribute, globe-map draws it at the height in meters you specify in `fallbackHeightMeters`.
Zoom in to street level and tilt the camera to see the sides of the buildings. See [Set building heights](./sources-and-layers.md#set-building-heights).

Here is the same area with raster tiles on the left and vector tiles in the light theme on the right.

![Railway tracks and streets around Nagoya Station, with raster tiles on the left and vector tiles on the right.](../../images/openstreetmap-raster-vector.png)

[Map data © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## Place markers at geographic coordinates

You can add markers to a raster or vector map in the same way.
Create a `public` directory in your Vite app and save the [sample pin image](../../globe-map/assets/drop-pin.svg) as `public/pin.svg`.

Add the following code to the end of `main.ts`.
Register the locations in a `points` source and specify the image and its display size in an `icons` layer.
Center the view between the two locations. You should see red pins at the lower left and upper right.

```ts
// Landmark coordinates.
const landmarks = [
  { id: 'station', lng: 136.8815, lat: 35.1709, z: 10, attributes: { name: 'Nagoya station' } },
  { id: 'castle', lng: 136.8997, lat: 35.1848, z: 10, attributes: { name: 'Nagoya castle' } },
];

// Register the landmark positions with GlobeData.
const places = data.addSource({ id: 'places', type: 'points' });
places.add(landmarks);

// Register the pin icon with GlobeData.
const pin = await data.addIcon({ id: 'pin', image: './pin.svg' });

// Add a layer that sets the positions, color, and alignment of the pins.
map.addLayer({
  id: 'landmark-pins', type: 'icons', source: places,
  style: { image: pin, width: 24, height: 32, anchor: [0.5, 1], color: [0.85, 0.1, 0.12, 1] },
});

// Position the camera.
map.setView({ lng: 136.8906, lat: 35.1778, z: 6500, bearing: 0, pitch: 0 });
```

`anchor: [0.5, 1]` aligns the bottom center of the image with the point.
Here, `z` places the pins 10 m above the reference sphere so they remain visible above the buildings.
For terrain with varying elevations, see [Align icons with the terrain](./terrain-and-heights.md#align-icons-with-the-terrain).

## Connect two points with a line

Connect Nagoya Station and Nagoya Castle. Pass the longitude and latitude of each pin to `vertices` in order to draw a line along the surface.

```ts
// Register a vector source with GlobeData.
const connection = data.addSource({ id: 'connection', type: 'vector' });

// Set the two endpoints of the line in the vector source.
connection.replaceFeatures([{
  id: 'station-to-castle',
  geometry: { type: 'line', vertices: landmarks.map(({ lng, lat }) => ({ lng, lat })) },
}]);

// Add a layer for the vector data.
map.addLayer({
  id: 'connection-line', type: 'line', source: connection,
  paint: { lines: 'lines', width: 4, color: '#4632bc' },  // Set the line width and color.
}, 'landmark-pins');
```

Passing the pin layer ID as the second argument to `addLayer` places the purple line between the basemap and the pins. To follow a road, add intermediate vertices in the order you'd pass them along the route. See [Draw lines and polygons](./vector-layers.md).

![A map with red pins at Nagoya Station and Nagoya Castle connected by a purple line.](../../images/openstreetmap-markers-and-line.png)

[Map data © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## Display data attribution

Many map data providers, including OpenStreetMap, require attribution.
globe-map stores attribution as metadata that you supply with the data. This makes it possible to update the attribution on the page automatically.

In `index.html`, add an attribution element immediately after the `canvas`. It will appear in the lower right corner of the map.

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

Next, add the following code to `main.ts`. `map.getAttributions()` returns the credits for the visible layers.
Display them once at startup, then update the links and text whenever you receive an `attributionschange` event.

```ts
// Find the attribution div.
const credit = document.querySelector<HTMLElement>('#attribution')!;

// Display the attribution.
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

// Refresh the attribution when it changes.
const stopCredits = map.on('attributionschange', showCredits);
```

When you release the map in the `pagehide` handler, call `stopCredits()` before `controls.release()` to unsubscribe.

---

## Run the OSM example from the repository

The globe-map repository includes a complete OpenStreetMap example.
Clone the repository and run these commands from its root directory.
You only need to run `npm ci` the first time.

```sh
npm ci
npm run dev
```

Use the “Map type” control to switch between raster tiles and the light and dark vector maps. See the [demo source code](../../examples/osm/main.ts).

When you're ready to move points, load terrain, or share data across views, use the [public API overview](./api.md) to find the right API for each task.
