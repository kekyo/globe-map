# Terrain relief and point heights

Register an elevation grid with `data.registerTerrain(...)` and pass the result to `map.setTerrain(...)` to make tiles follow the terrain. You can place a point's icon at a height above the reference surface, directly on the ground, or at a specified distance above the ground.

## Create a hill from an elevation grid

Add this example to `main.ts` after [Place a marker at a point](./points-and-icons.md#place-a-marker-at-a-point). It supplies elevations at five positions in each direction to create a hill 2,400 m high in the center of the grid. The camera sits south of the hill so you can see the slope from above at an angle.

```ts
import { heightGridSamplesFromRows } from 'globe-map';

map.getLayer('square-fill')?.setState({ visible: false });
map.setGroundColor('#88a873');
map.setView({ lng: 0, lat: -0.123, z: 7600, bearing: 0, pitch: 60 });
map.setLighting({ mode: 'fixed', directionToLight: [-1, 0.45, 0.38], ambient: 0.16, softness: 0.12 });
const hill = data.registerTerrain({
  sourceId: 'example', id: 'hill', revision: '1',
  verticalReference: 'sphere', unit: 'meters', tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  bounds: { west: -0.08, north: 0.08, east: 0.08, south: -0.08 },
  ...heightGridSamplesFromRows([
    [0,    0,    0,    0, 0],
    [0,  400,  850,  400, 0],
    [0, 1000, 2400, 1000, 0],
    [0,  400,  850,  400, 0],
    [0,    0,    0,    0, 0],
  ]),
});
map.setTerrain(hill);
```

To show the same hill in several views, pass the same registration to `setTerrain(hill)` in each view. Once the last view has selected the terrain, you can call `hill.release()` to release the registration. Views that have already selected it can still use the elevations.

Pass rows to `heightGridSamplesFromRows()` from north to south, with elevations in each row running from west to east. Give every row the same length. The row and column counts determine the grid dimensions. Use `0` for an elevation of 0 m and `null` for a missing sample. With `sampleLocation: 'nodes'`, the outermost grid points lie on the four edges of the specified bounds.

`verticalReference` names the surface from which heights are measured. In this example, `'sphere'` is the globe's reference sphere and the default when creating a map. Before passing in the grid, convert the elevations to meters relative to the same surface the map uses.

## Align icons with the terrain

Draw a white line across the hill along the ground and align the bottom of each arrow with its point's height. The left arrow is 3,300 m above the reference surface, the center arrow sits on the summit, and the right arrow is 900 m above the ground at its location.

```ts
const transect = data.addSource({ id: 'transect', type: 'vector' });
transect.replaceFeatures([{
  id: 'crossing',
  geometry: { type: 'line', vertices: [-0.08, -0.04, 0, 0.04, 0.08].map(lng => ({ lng, lat: 0 })) },
}]);
map.addLayer({ id: 'profile', type: 'line', source: transect, paint: { color: '#f7e9bc', width: 2 } }, 'markers');
icons.setStyle({ anchor: [0.5, 1] });
points.replace([
  { id: 'absolute', lng: -0.025, lat: 0, z: 3300, placement: { mode: 'absolute' } },
  { id: 'ground',   lng:  0,     lat: 0, z: 0,    placement: { mode: 'clamp-to-terrain' } },
  { id: 'above',    lng:  0.025, lat: 0, z: 900,  placement: { mode: 'relative-to-terrain' } },
]);

const stopHeight = map.on('render', () => {
  const height = map.getPointView(points).getPointHeight('above');
  if (height?.status === 'resolved') {
    console.log(height.inputMeters, height.position?.z);
    stopHeight();
  }
});
```

![A white line follows the slope of the hill. The center arrow touches the line at the summit, and the arrows on either side sit above it.](../../images/terrain-heights.png)

The first value in the console is the input of 900 m. The second is the displayed height, which includes the ground elevation. `clamp-to-terrain` places the point on the rendered surface regardless of the input `z`. Use `map.pickSurface` to check the ground elevation under the pointer. Call `map.setTerrain(null)` to return to the original sphere. See [Inspect a point on click](./view-and-controls.md#inspect-a-point-on-click).

## Load elevations from tiles

For large areas, use the current view to determine which tiles your app needs to fetch. The OSM example uses `map.getSurfaceTileRequests(...)` to choose tiles that cover the screen and loads tiles near the summit first. Each tile is a Terrarium PNG with elevation encoded in each pixel's RGB channels. Use `map.getTerrainTileRequests(...)` to account for the height range of registered terrain when choosing elevation tiles. See the [terrain code in the OSM example](../../examples/osm/mountain-terrain.ts) and the [elevation data it uses (in Japanese)](../../examples/osm/data/README_ja.md).

`data.heightGrids` provides `createPng` to read downloaded PNGs and `createTxt` and `createJson` to read elevation data in text or JSON. You can convert grids to a common reference surface and fill gaps at tile boundaries before passing them to the map with `registerTerrain`. To manage download requests and retries per tile, keep track of their status with `createAcquisition` and update the set of required tiles with `map.updateTerrainAcquisition`. Your app handles network requests. See the [public grid types](../../globe-map/src/height-grid-factory-types.ts).

To prepare grids before you create a canvas, create a factory with `createHeightGridFactory()` and pass it to `createGlobeData({ heightGridFactory: factory })`. Use `createHeightGridScope(factory)` to release grids in groups as you finish each task while sharing the same memory.

## Combine data that uses different height references

If a point's height uses a different reference surface from the one the view uses to draw the ground, register a correction with `data.registerHeightCorrection(...)`. Set `placement.reference` to the input reference surface and `placement.correctionId` to the correction ID. Apply the correction to the view with `map.setHeightCorrections([...])`. A correction grid adds an offset in meters based on each point's longitude and latitude.

You can also use `heightGridSamplesFromRows()` for a correction grid. If you create a correction model with `data.heightGrids.createModel(geometry)`, pass correction values in the same format to `writeRows(rows)` on the returned builder. If the model has extra grid points around its edges, include the specified margin (`halo`) when preparing the rows.

Use `map.setHeightScene({ verticalReference, terrain, corrections })` to switch the reference surface, terrain, and corrections together. To check the displayed height, wait until `status` in the result of `map.getPointView(points).getPointHeight(id)` is `'resolved'`, then read `position`. Use `validatePointHeight` to check the input value, unit, and reference surface before passing them to the map. Use `evaluatePointHeight` to convert units and determine whether the point can be displayed. See the [public height and placement types](../../globe-map/src/height.ts).
