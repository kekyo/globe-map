# Use raster and vector tiles

A tile is a section of a map that a provider delivers as a unit. globe-map supports two kinds of tiles.

![How the map divides into tiles at different zoom levels](../../images/tiling.png)

- Raster tiles are images of a map that the provider has already drawn. Applying them to the surface gives you the provider's map. Changing the color scheme requires a different set of images.
- Vector tiles contain the geometry and attributes of map features. When the browser draws the map, you can choose the width and color of roads, the size of place names, and other styles.

In the `XYZ` scheme, each tile has a column number `x` that increases from west to east, a row number `y` that increases from north to south, and a zoom level `z`.

> A tile's `z` is its zoom level. The camera's `view.z` is its altitude in meters.

## Display raster tiles

Start from the square on the equator in [Draw a square on the globe](./tutorial.md#draw-a-square-on-the-globe). First, you'll add a four-color raster tile beneath the square. Save the [sample tile](../../globe-map/tests/fixtures/public/tiles/0/0/0.png) as `public/tiles/0/0/0.png` in your Vite app. The browser can load it from `/tiles/0/0/0.png`.

Add this code to the end of `main.ts`. The `raster-xyz` source specifies where to find the tiles and which projection to use. The `raster` layer specifies the source to display. Pass the ID of an existing layer as the second argument to `addLayer` to insert the new layer directly beneath it.

```ts
const imagery = data.addSource({
  id: 'imagery',
  type: 'raster-xyz',
  tilingScheme: 'web-mercator',
  urlTemplate: '/tiles/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
  attributions: [{ text: 'globe-map sample image' }],
});
const tiles = map.addLayer(
  { id: 'base-tiles', type: 'raster', source: imagery },
  'square-fill',
);
```

Drag the globe to see the four-color tile rotate with it, with the square on top. For a real map, set `urlTemplate`, the tile size in pixels, the zoom range, and the attribution to match the provider. At zoom 0, `web-mercator` uses one column and one row and excludes both poles. The `equirectangular` scheme spaces longitude and latitude evenly and uses two columns and one row at zoom 0, covering both poles.

When the first raster image for an area arrives, it fades in over the ground. As more detailed tiles arrive, the coarse image fades into the detailed one at the same surface location. You can set the fade duration for each `raster` and `mvt` layer. The default is 300 ms. For example, `addLayer({ id: 'base-tiles', type: 'raster', source: imagery, tileFadeDurationMs: 0 })` switches images in the frame in which they arrive.

To show an image such as cloud cover above the ground, call `setPlacement({ mode: 'constant', heightMeters: 2000 })` on its raster layer, specifying the height above the reference surface in meters. Call `setPlacement({ mode: 'terrain' })` to follow the terrain again. If you read the placement from a configuration file, use `validateRasterPlacement(value)` from `globe-map` to check the mode and height before applying them to the layer.

## Toggle visibility and display attribution

Attribution identifies the people or organizations that provide the map data. Many people may contribute to maintaining a map, and providers often require you to display a credit. globe-map lets you manage these credits for each source.

You can set visibility and opacity independently for each layer. `map.getAttributions()` returns credits for visible layers with an opacity greater than 0. It combines entries that have the same text and link.

In `index.html`, place an attribution element immediately after the `canvas`.

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

Add this code to `main.ts`. When you hide the tiles with the button, the blue surface appears and the sample image credit disappears.

```ts
tiles.setState({ opacity: 0.8 });
const toggle = document.createElement('button');
toggle.textContent = 'Toggle tiles';
toggle.onclick = () => tiles.setState({ visible: !tiles.getState().visible });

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
canvas.after(toggle);
```

Set `text` to the credit you want to display for each entry. If you supply an HTTP or HTTPS address in `url`, this example turns the text into a link. Call `stopCredits()` to unsubscribe when you remove the attribution element.

To reorder layers later, use `map.moveLayer('base-tiles', 'square-fill')`. Several layers can use the same source. To remove the source too, first call `map.removeLayer(...)` in each view to remove any layers that reference it, then call `data.removeSource(...)`.

## Switch to imagery from a different time

For maps with time-dependent images, such as rain radar, use `setContext` on a `raster-xyz` source to switch images while keeping the existing layer. This example assumes the provider serves images at `/rain/time/{z}/{x}/{y}.png`, where `time` is a timestamp.

```ts
const showRain = (stamp: string) => imagery.setContext({
  urlTemplate: `/rain/${encodeURIComponent(stamp)}/{z}/{x}/{y}.png`,
  cacheKey: stamp,
});
showRain('1200');
```

The URL and `cacheKey` together identify which images can be reused. If there are no images for a particular time, call `setContext(null)` to stop displaying and requesting images. To change the provider, including its projection, zoom range, and attribution, read the current settings with `getConfiguration()` and pass the complete updated configuration to `setConfiguration(...)`. The change applies to all views that use the source.

| Task | Raster source operation |
| --- | --- |
| Recover from a network error | `retry()` requests failed tiles that the view still needs. |
| Fetch fresh images for the current time | `reload()` discards the current images and refreshes the HTTP cache. |
| Clear the cache of loaded images | `clearCache('all')` discards images for all times. Omit the argument to clear only the current time. |

## Load vector tiles

Mapbox Vector Tile (MVT) is a format that groups the geometry and attributes of features such as roads and buildings into layers. globe-map includes support for MVT v2 served as Web Mercator XYZ tiles.

After the four-color tile example, register a vector tile provider with `data.addSource(...)` and overlay it on the map with `map.addLayer(...)`. This example reads tile URLs, the zoom range, layer names, and attribution from the OpenStreetMap Foundation's tile configuration (TileJSON). See the [vector tile tutorial](./tutorial.md#display-a-map-with-vector-tiles) and the [official TileJSON](https://vector.openstreetmap.org/shortbread_v1/tilejson.json).

```ts
const osm = data.addSource({
  id: 'osm', type: 'mvt-xyz',
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});
const basemap = map.addLayer({ id: 'osm-map', type: 'mvt', source: osm, fallbackHeightMeters: 5 });
```

globe-map uses Web Workers to draw tiles while the browser handles input. By default, each source uses up to four workers if the browser reports at least eight logical processors. The limit is two if the browser reports fewer than eight or the count is unknown.

To set a limit for a source, pass an integer from 0 to 4 as `workerCount` in `data.addSource(...)`. Try `workerCount: 1` or `workerCount: 2` to reduce memory use, for example when you open several maps. With `workerCount: 0`, or if workers can't start, globe-map processes tiles in small batches on the main thread.

After the first map appears, panning or zooming into a new area immediately displays any available images. Detailed images fade in over coarser images at the same location as they arrive.

`type: 'mvt'` draws all layers from the provider. If the provider supplies no layer list, globe-map uses the names and geometry in the tiles to fill polygons, draw lines, and mark points with symbols. As you rotate the map, place names stay horizontal on the screen and road names turn with the roads. The map avoids overlapping labels in crowded areas.

While the camera moves, major place names, station names, and names that were already visible take priority. When the camera stops, globe-map selects labels again from all candidates in view. If many new names need to appear, it adds them over several frames.

By default, a road name sits halfway along the length of the road within the displayed tile. Use `labelLayout` to choose placement and orientation independently. For example, `basemap.setLabelLayout({ placement: 'visible', rotation: 'viewport' })` places a horizontal name at the midpoint of the longest continuous stretch of road visible on screen. With `placement: 'fixed'`, the name stays at the midpoint within the tile and disappears when that point is hidden. With `rotation: 'map'`, road names follow their roads and point labels follow the local east–west direction. Call `setLabelLayout({})` to restore the defaults.

The OpenStreetMap Foundation's `shortbread_v1` serves 26 layers. Features vary by location and zoom level. Oceans appear from zoom 0, roads from zoom 5, and buildings and addresses at zoom 14. As you zoom in further, globe-map redraws roads and text at the new scale using the geometry it has loaded. See the [Shortbread layer schema](https://shortbread-tiles.org/schema/1.0/) and the [official TileJSON](https://vector.openstreetmap.org/shortbread_v1/tilejson.json).

When you use the official OpenStreetMap tiles, include a link to the copyright notice on the map. The TileJSON `attribution` field can contain text and links. Once globe-map loads the provider's attribution, the attribution element you added earlier updates automatically. Until then, or if the configuration contains no displayable text, globe-map uses the source's `attributions`. See [Attribution in TileJSON](https://github.com/mapbox/tilejson-spec/blob/master/3.0.0/README.md#34-attribution) and the [OSM Foundation's vector tile usage policy](https://operations.osmfoundation.org/policies/vector/).

To use a tile URL directly, replace `tileJsonUrl` with `urlTemplate: 'https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt'`. In this case, supply the zoom range and attribution on the source as well. For this server, use `minZoom: 0` and `maxZoom: 14` and register the OpenStreetMap credit and link in `attributions`.

### Set building heights

In the `building` and `buildings` layers, `render_height` or `height` gives the roof height. The base height comes from `render_min_height` or `min_height` and defaults to 0 m. Both are heights above the ground. For example, if the roof is at 95 m and the base is at 15 m, the walls extend from 15 m to 95 m above the ground. See [OpenMapTiles building attributes](https://openmaptiles.org/schema/#building).

![An oblique view of the area in front of Nagoya Station, showing the roofs and sides of buildings set to a height of 5 m.](../../images/openstreetmap-vector-buildings.png)

[Map data © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

The default building mode is `"extruded"`. For each group of buildings, globe-map decides whether to draw them in 3D based on their distance from the camera and their height. When shadows are on, the decision also accounts for shadow length. For buildings of equal height, those near the center of the screen take priority when you look straight down. In a tilted view, those in the foreground take priority. Panning updates the selection for the new position.

Distant buildings whose height and shadow would both appear small on screen are drawn as flat footprints. The same applies to buildings that exceed the memory available for 3D rendering. You can select buildings in either form with `pickBuilding`.

To show all buildings as flat footprints, set `buildingMode: "flat"` when you create the layer or call `basemap.setBuildingMode("flat")`. Both options leave courtyards open. Call `basemap.setBuildingMode("extruded")` to restore 3D rendering.

Use `fallbackHeightMeters` to supply a height for buildings with no height data. The default is 0 m, which fills the footprint on the ground. A height attribute takes precedence when present. The example above uses a fixed fallback height, so all Shortbread buildings without height data are 5 m tall. See the [Shortbread buildings layer](https://shortbread-tiles.org/schema/1.0/#layer-buildings).

To estimate heights as in the OSM demo, set a positive reference height and `fallbackHeightMode: 'density'`. Depending on the area that buildings cover in the source tile, globe-map increases the reference height by up to a factor of 2. It then assigns each building a height between 0.5 and 1.5 times that adjusted value. Colors also vary slightly by building. Buildings touching the edge of a source tile use the original reference height and base color to match the adjacent tile. Both modes draw outlines around the exterior and courtyards.

For buildings with estimated heights, globe-map uses the common reference height in `fallbackHeightMeters` to determine the range for 3D rendering. It draws roofs, walls, and shadows using the estimate for each building.

The `height` object returned by `pickBuilding` gives the roof height in `roofMeters` and the base height in `baseMeters`, both in meters. If globe-map supplied the roof height, `estimated` is `true`. You can read the configured height even in flat mode. The result omits `height` if there is no valid height for extrusion.

### Choose a theme and layers to display

The default theme is `'light'`. Switch to the dark theme with `basemap.setTheme('dark')`. To set colors and line widths, pass a theme object. This example starts with the dark theme, colors roads orange, and looks for an English place name first, then the local name. You can also save this theme as JSON.

```ts
basemap.setTheme({
  base: 'dark',
  layers: {
    streets: { lineColor: '#eea85b', lineWidth: 3 },
    place_labels: { textColor: '#ffefd4', labelFields: ['name_en', 'name'] },
  },
});
```

Use the provider's layer names as keys in `layers`. Set `fillColor` for polygons, `lineColor` and `lineWidth` for lines, `pointColor` and `pointRadius` for points, and `textColor` and `textSize` for text. Set `background` to change the base color of the entire theme. Use `#rrggbb` for colors and pixels for widths, radii, and text sizes.

Use `filter` to narrow the selection. Omitting `include` starts with all layers. Any layers in `exclude` are then removed from the selection. Names must match the provider's layer names exactly. You can specify `theme` and `filter` in `addLayer()` when you create the map and update the same layer while it's on screen.

```ts
basemap.setFilter({ exclude: ['addresses', 'pois'] }); // Hide addresses and points of interest.
basemap.setFilter({ include: ['ocean', 'water_polygons', 'water_lines'] }); // Show only water features.
basemap.setFilter(null); // Restore all layers.
```

### Draw selected features separately

To control roads independently of the basemap, add another display layer that uses the same source. The `sourceLayer` is the provider's layer name and `id` is the name your app assigns to the display layer. This example removes only the road lines from the basemap and draws red lines on top. Road names remain on the basemap because they come from `street_labels`.

```ts
basemap.setFilter({ exclude: ['streets'] });
const roads = map.addLayer({
  id: 'highlighted-roads', type: 'line', source: osm, sourceLayer: 'streets',
  paint: { lines: 'lines', color: '#bb3838', width: 3 },
});
```

Hide just the roads with `roads.setState({ visible: false })`. Use `fill` to color polygons separately or `icons` to place your own images at points. The basemap and the individual layers share tile requests for the same source.

### Inspect the attributes of loaded features

`getFeatureIds(sourceLayer, offset, limit)` returns the IDs of features already loaded for the specified layer. `offset` is the number of entries to skip and `limit` is the number to retrieve at once, up to 1,000. This example picks one road when the map finishes loading and rendering and logs its attributes to the console.

```ts
const visible = map.getMvtFeatures(osm);
map.on('idle', () => {
  const [id] = visible.getFeatureIds('streets', 0, 1);
  if (id === undefined) return;
  const road = visible.getFeature('streets', id);
  if (road) console.log(road.originalId, road.properties);
});
```

`map.getMvtFeatures(osm)` lets you inspect tiles that the current view uses for display. To inspect tiles across all views sharing the data, use `osm.getFeatureIds()` and `osm.getFeature()` on the source. A road that crosses multiple tiles has a different ID in each tile. Read `originalId` for the ID the provider recorded in the MVT data. Its value is `undefined` if the provider omitted the ID.

To control how the text looks, create a text image from `properties.name` in the result of `getFeature()` and register it with `data.addIcon()`. Use `setFeatureStyles()` on an `icons` layer to assign that image to each point in the feature's `pointIds`. To display a road name along a line, register the path with `data.createLineLabelPath()` and pass it to `setLineLabels()` along with the text image. For paths from MVT data, use the feature's `space` to convert tile coordinates to longitude and latitude. See [Place icons and text images](./points-and-icons.md).

Check `loading` and `error` in the result of `osm.getState()` to see whether data is loading or what went wrong. Once the network recovers, call `osm.retry()` to retry failed requests for tiles and provider metadata needed for the current view.

`basemap.pickBuilding({ x, y })` selects a building using CSS pixel coordinates on the canvas. The returned `footprintId` identifies one building footprint within a tile. The same footprint has the same ID whether you select its roof, a wall, or its flat representation. A courtyard or an area without buildings returns `undefined`.

Some tiles group several building footprints into a single feature. In that case, each footprint has its own `footprintId`, but they share the original feature's `id` and attributes. Pass `sourceLayer` and `id` to `getFeature()` to inspect those attributes. A building split across adjacent source tiles has a different footprint ID in each tile.

```ts
const hit = basemap.pickBuilding(point);
if (hit) {
  const feature = map.getMvtFeatures(osm).getFeature(hit.sourceLayer, hit.id);
  console.log(hit.footprintId, feature?.properties, feature?.originalId);
}
```

## Inspect and filter vector tiles

`readMvtMetadata` reads the TileJSON document without fetching map tiles. Abort the previous request with `controller.abort()` when switching services. An absent `metadata.layers` means the service omitted its inventory. An empty map means no layers are available. Each zoom range is the intersection of the service and layer ranges. Pass `metadata` directly to a source to reuse it.

```ts
import { readMvtMetadata } from 'globe-map';

const controller = new AbortController();
const metadata = await readMvtMetadata(tileJsonUrl, controller.signal);
for (const [name, range] of metadata.layers ?? []) {
  console.log(name, range.minZoom, range.maxZoom);
}
const source = data.addSource({ id: 'streets', type: 'mvt-xyz', metadata });
```

To draw railways separately, exclude the same features from the basemap. The example interpolates the line width from 2 pixels at zoom 10 to 6 at zoom 14 and clamps it outside that range. Bridges draw above other roads. Tunnels draw below them and use dashes from zoom 14.

```ts
const rail = ['in', ['get', 'class'], ['literal', ['rail', 'transit']]];
basemap.setTheme({ layers: { transportation: {
  filter: ['!', rail],
  lineWidth: ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 6],
  bridgeFilter: ['==', ['get', 'brunnel'], 'bridge'],
  tunnelFilter: ['==', ['get', 'brunnel'], 'tunnel'],
} } });
const trains = map.addLayer({
  id: 'railways', type: 'line', source: osm, sourceLayer: 'transportation',
  filter: rail, joinBy: ['name', 'class'],
  paint: { lines: 'lines', color: '#606060', width: 2, dash: [4, 2] },
});
```

Use `setFeatureFilter` on a named `line`, `fill` or `icons` layer to reselect resident features. Pass `null` to clear it. Invalid expressions leave the previous selection in place. `getDisplayedFeatureIds()` returns matching IDs for that geometry kind. `getMvtFeatures` still exposes the source features.

`get` returns `null` for a missing field. `coalesce` selects the first non-null value. `geometry-type` returns `point`, `line` or `polygon`. `zoom` reads the display zoom. Comparisons use matching types. Use `in` with a `literal` array, `all` for conjunction, `any` for alternatives and `!` for negation. (`==`, `!=`, `>`, `>=`, `<`, `<=`)

`joinBy` connects unique endpoints with matching fields and keeps dashes continuous. Each path from `getJoinedLines()` has ordered `featureIds` and geographic `vertices`. Pass the vertices to `data.createLineLabelPath`, call `setLineLabels` and release your path handle. The layer retains its own reference. [MVT](../../globe-map/tests/mvt-inspector.html)

## Building height and selection

Reversing the transition starts at the displayed height. `getBuildingScale()` ranges from 0 for flat footprints to 1 for full height. Pass the `footprintId` from `pickBuilding` to `setBuildingHighlight` to color just that footprint in this view. Pass `null` to clear it.

```ts
basemap.setBuildingMode('flat', { mode: 'feedback', durationMs: 500 });
const building = basemap.pickBuilding(point);
if (building) basemap.setBuildingHighlight(building.footprintId, '#ff9900');
```
