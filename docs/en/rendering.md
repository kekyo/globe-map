# Lighting, stars, and rendering quality

You can fix the light direction relative to the camera or light the surface from the sun's position at a specific date and time. Add these examples to `main.ts` from [Draw a square on the globe](./tutorial.md#draw-a-square-on-the-globe), where you drew a square on the equator.

## Switch between day and night

Center the view on the equator near 0° longitude and compare the surface at noon on March 20 with the same view 12 hours later. Specify `utcTimeMs` as a Unix timestamp in milliseconds, using Coordinated Universal Time (UTC).

```ts
const noon = Date.UTC(2026, 2, 20, 12);
const midnight = noon + 12 * 60 * 60 * 1000;
map.setLighting({ mode: 'sunlight', utcTimeMs: noon, ambient: 0.12, softness: 0.2 });
map.setStars({ ...map.getStars(), brightness: 0.6 });

const changeTime = document.createElement('button');
changeTime.textContent = 'Switch between day and night';
let isDay = true;
changeTime.onclick = () => {
  isDay = !isDay;
  map.setSunlightTime(isDay ? noon : midnight);
};
canvas.after(changeTime);
```

![The globe from the same coordinates and altitude at noon on the left, with a bright blue surface, and 12 hours later on the right, with a dark surface.](../../images/sunlight.png)

`ambient` controls the brightness of areas outside direct light. `softness` controls how gradually light gives way to darkness. The time changes when your app calls `setSunlightTime`. Moving the camera preserves the sun's direction for the specified date and time. The `fixed` mode from the tutorial keeps the light direction fixed relative to the camera. To display the original tile colors, use `map.setLighting({ mode: 'none' })`.

You can configure the stars independently of the surface lighting. `setStars` takes the complete configuration, so use `getStars()` to keep the current values when changing just one setting.

To show the lighting settings on screen, read the current values with `getLighting()`. Subscribe to `observeLighting()` and `observeStars()` to keep a settings panel in sync with the map. Both notify you when the settings change, so you can leave the panel alone when the camera moves.

## Building shading and cast shadows

With `fixed` or `sunlight` lighting, walls and roofs facing the light appear brighter. Walls facing away from the light also vary in brightness with their orientation. This applies to buildings in Mapbox Vector Tiles (MVT) and to `fill` layers with a height.

Set `shadowStrength` to draw the shadows buildings cast on the ground and on neighboring buildings. A building can also cast shadows on its own surfaces, such as courtyard walls where it blocks the light.

```ts
map.setLighting({
  mode: 'fixed',
  directionToLight: [-0.6, 0.6, 1],
  ambient: 0.25,
  softness: 0.2,
  extrusionShading: true,
  shadowStrength: 0.75,
});
```

`shadowStrength` controls shadow intensity on a scale from 0 to 1. At the default of 0, globe-map skips shadow rendering. At 1, a surface completely shielded from the light retains only the brightness specified by `ambient`.

For finer shadow edges, use `map.setQuality({ shadowQuality: 'high' })`. This increases the shadow image from the standard 1024 × 1024 pixels to 2048 × 2048 pixels, increasing GPU memory use and rendering work. Switch back at any time with `map.setQuality({ shadowQuality: 'standard' })`. In the OSM example, use “Cast building shadows” to show shadows and “High-quality shadows” to switch quality levels.

To use one color for all walls and another for all roofs, set `extrusionShading` to `false`. Walls appear darker than roofs, and you can still adjust cast shadows with `shadowStrength`.

## Image quality and drawing buffer size

Pass the settings you want to change to `setQuality`. This example caps the rendering pixel ratio at 1. Even on a high-density screen, the globe's display size follows the CSS dimensions.

```ts
const stopInfo = map.on('render', () => {
  const info = map.getRenderingInfo();
  console.log(info.width, info.height, info.wasm, info.antialias);
  stopInfo();
});
map.setQuality({ maxPixelRatio: 1, textureFiltering: 'trilinear' });
```

`width` and `height` give the actual dimensions of the drawing buffer in pixels. `tileResolutionScale` is a multiplier that controls the level of detail of image tiles relative to the screen. `geometryErrorPixels` sets the allowable error on screen when approximating a curved surface with triangles. Smaller values require finer geometry.

`createGlobeData({ wasm: 'auto' })` selects `'simd'` when the browser supports processing several values in a single instruction (SIMD) and `'scalar'` otherwise. The default is `'auto'`. Check the selection in any view that uses the data with `map.getRenderingInfo().wasm`.

To smooth jagged edges, set `antialias` in the `options` argument to `data.createGlobeMap(canvas, options)`. The setting takes effect when the canvas first acquires a WebGL2 context. Multisample rendering in globe-map requires the `OES_shader_multisample_interpolation` extension. The tutorial uses `antialias: false`. See the [WebGL extension specification](https://registry.khronos.org/webgl/extensions/OES_shader_multisample_interpolation/) and [globe initialization options](../../globe-map/src/types.ts).

## Measure rendering under repeatable conditions

Use `createBenchmark` from `globe-map/benchmark` to measure multiple frames with a specified point count, number of updates, and camera motion. Save the PNG from [Display raster tiles](./sources-and-layers.md#display-raster-tiles) as `public/tiles/0/0/0.png` and add this example. The first call to `getContext` on the benchmark canvas also disables antialiasing.

```ts
import { createBenchmark } from 'globe-map/benchmark';

const benchCanvas = document.createElement('canvas');
benchCanvas.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(benchCanvas);
benchCanvas.getContext('webgl2', { alpha: false, antialias: false });

const session = await createBenchmark(benchCanvas, {
  wasm: 'scalar', pointCount: 200, updatedPointCount: 100,
  seed: 1, warmupFrames: 5, frames: 30, cameraMotion: true,
  reference: 'local-example',
  source: {
    tilingScheme: 'web-mercator', urlTemplate: '/tiles/{z}/{x}/{y}.png',
    tileSize: 256, minZoom: 0, maxZoom: 0,
  },
  onState: (state) => {
    if (state === 'completed' || state === 'aborted') {
      const report = session.getResult();
      console.log(report?.valid, report?.frames.length, report?.reason);
    }
  },
});
session.start();
window.addEventListener('pagehide', () => session.release(), { once: true });
```

The benchmark skips the first 5 frames and records 30 frames. On a complete run, the first two values in the console are `true` and `30`. Hiding the tab or resizing the canvas during the run stops recording and includes the reason in the result. For comparisons, keep the tiles, point count, screen size, and random seed the same. Give `reference` a name that identifies the environment or build.

To measure the sources and camera interactions in your own app, use `createObservedGlobeData` from the same `globe-map/benchmark` module. Register the data, create a view with `createObservedView`, and call `setRecording(true)` on the result to receive measurements for each frame in a callback. Use `resources()` to check current memory use and rendering resources. To measure just the calculations for playback time and timeline marks, use `createObservedTimelineCalculation` and `createObservedTimelineMarksCalculation`. See the [benchmark API parameters and return values](../../globe-map/src/benchmark.ts).

## Measure draw commands and GPU time

Call `startGpuMeasurement()` on a view created with `createObservedView`. This example measures the initial rendering on a new canvas. Each view can record its own interval independently of `setRecording`.

```ts
import { createObservedGlobeData } from 'globe-map/benchmark';

const surface = document.createElement('canvas');
surface.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(surface);
const dataset = await createObservedGlobeData();
const view = dataset.createObservedView(surface, {
  view: { lng: 0, lat: 0, z: 12000000, bearing: 0 },
}, () => {}, () => {});
try {
  const interval = view.startGpuMeasurement();
  await new Promise<void>((resolve) => {
    const off = view.map.on('idle', () => {
      off();
      resolve();
    });
  });
  const result = await interval.stop();
  console.log(result.drawArrays, result.drawElements, result.submitMs);
  console.log(result.peakTextureBytes, result.samples, result.status);
} finally {
  view.map.release();
  dataset.release();
}
```

`stop()` stops counting immediately. Wait for its result before starting another interval. The default wait limit is five seconds. Use `startGpuMeasurement(1000)` for one second.

| Metric | How to read the result |
| --- | --- |
| Draw commands | `drawArrays` and `drawElements` count ordinary draws. `drawArraysInstanced` and `drawElementsInstanced` count instanced draws. |
| CPU time | `submitMs` totals the milliseconds spent submitting these four types of draw calls. |
| Programs | `programCreations` counts programs created during the interval. `programs` counts those still live at the end. |
| Texture capacity | `textureBytesAtStart`, `textureBytes` and `peakTextureBytes` report initial, final and peak bytes. |

Logical texture capacity uses the dimensions and formats of 2D RGBA8, RGBA32F, R32F and R32UI textures, including mipmaps and scene color. It excludes depth and rendering buffers. Physical GPU memory and WebAssembly memory are separate measures. `view.resources().gpu` reports current capacity and program count even outside an interval.

`samples` lists frames in order. When a sample's `status` is `ready`, `ms` is elapsed GPU time in milliseconds, including gaps while waiting for commands. Otherwise `ms` is `null` and `status` explains why. Examples include `unsupported` for a missing [WebGL timer extension](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/), `disjoint` for a clock discontinuity and `timeout` when the wait expires. Avoid simultaneous elapsed-time queries on the same WebGL context.

The interval's `result.status` is normally `complete`. Losing the context sets it to `context-lost` and closing the view sets it to `released`. Both cancel outstanding queries. You can start a new interval after restoration.

## How buildings and labels overlap

By default, a building in the foreground hides the parts of place names and road names that overlap it. Text stays the same size on screen. MVT place names, road names, and point of interest (POI) symbols face the camera at the depth of their anchor points. Images placed along paths with `setLineLabels()` follow the depth of the path. Text embedded in a raster image appears on the ground with that image.

If a point of interest or address lies inside exactly one building on the same MVT basemap, its text and symbol remain visible over that building's roof and walls. Another building in front still hides the overlapping parts. The usual depth rules apply to points in courtyards, on building boundaries, or inside multiple buildings.

To show labels in front of buildings whenever the terrain and horizon allow them to be seen, set `labelDepthMode: "overlay"` when you create the map. On an existing map, switch with `map.setLabelDepthMode("overlay")` and restore the default with `"scene"`. In the OSM example's vector view, use “Always show labels in front.”
