# Many icons demo

This demo follows the design of the [maplibre-gl-layers demo](https://github.com/kekyo/maplibre-gl-layers/). If you have tried that demo, you can compare how the two libraries behave.

By default, 1,000 arrows move around a region on the map. Each arrow heads toward a new set of coordinates once a second.

From the repository root, run `npm ci`, `npm run build`, and `npm run dev --workspace=examples/many-icons` in that order. Open the URL that Vite prints. To explore the OpenStreetMap (OSM) basemap and terrain in a separate demo, run `npm run dev`.

![The control panel and 1,000 arrows moving across a vector map of the area around Nagoya Station](../../images/many-icons.webp)

## Control the arrows and leader lines

The demo starts with an OSM raster map. Under “Basemap”, choose the light or dark vector map to make “Apply building heights” available. Buildings start out flat. In 3D, buildings with no recorded height use a height of 5 m.

Click “Select first” to select the first arrow, or click near an arrow's anchor on the map. Set “Follow” to “Position” to keep the selected point centered as it moves. “Position & heading” also turns the camera with the arrow. Click “Clear” to deselect the arrow and stop following it.

With “Random walk”, the arrows move in straight lines within a common area. At the east and west edges they reverse their east–west velocity. At the north and south edges they reverse their north–south velocity.

Use “Movement” to control how arrows move between coordinate updates. With “feedback”, each arrow moves to the coordinates it just received. With “feedforward”, it predicts the next position from previous updates. Clear “Face direction of travel” to set the heading manually. Position and rotation can use different easing curves.

Under “Linked image & leader line”, set “Placement” to “orbit” and enable “Draw leader line”. A line connects each arrow to a rectangle that orbits it. Enable “Show point ID” to display each point's number on its rectangle.

Under “Arrow appearance”, set “Arrow anchor” to “tail” or “tip”. As the arrow turns, switch “Parent origin” between “anchor” and “center”. Watch where the line starts in each case. It can start at the arrow's anchor or at the center of the rotated image.

In “orbit” mode, the rectangle moves around the arrow at a fixed radius. To spin the rectangle as it orbits, enable “Rotate child around its anchor” and choose the pivot with “Child anchor”. The number stays fixed to the rectangle in either case. “Child rotation offset” sets the rectangle's orientation. “Orbit angle” controls how its angle around the arrow is interpolated.

Use “Draw behind parent” to change the stacking order. You can set “Image plane” separately for the arrow and the rectangle. Tilt the map to compare images that lie along the surface, face the screen, or face the camera from each point.

## Measure how fast all points update

Set “Active points” to a number from 1 to 100,000 and click “Fit fleet” to see the full area the points move through. “Position API” lets you send the same input in two ways. `updateMany()` takes one object per feature. `createCoordinateBatch()` lets you repeatedly supply longitude and latitude arrays in a fixed ID order. Set “Update frequency” to 1 or 10 updates per second.

The status panel at the top right shows the number of frames submitted per second (FPS), completed updates of the entire set per second (updates/s), and points per update. This lets you compare the input and rendering rates independently.

- “API” shows the time spent in the call that supplies coordinates.
- “prepare” shows the time spent preparing paths and other values for display.
- Both times are medians for the reporting interval. “frame p95” is the 95th percentile of the intervals between frames.

Once interpolation ends and the view stops changing, FPS drops to zero until the next redraw. A dash (—) means there were no relevant inputs or frame intervals to measure during that reporting interval.

Keep the camera and viewport size fixed while measuring. To isolate the cost of coordinate updates, clear “Face direction of travel” and set the linked image's “Placement” to “hidden”. To measure the combined cost, keep the other settings the same and enable rotation, rectangles, numbers, and lines.

“Save metrics” saves the latest results to JSON along with the point count, basemap, camera settings, Wasm variant, rendering dimensions, and GPU name reported by the browser. After changing a setting, wait for the new results to appear before saving.

Under “Renderer”, you can adjust the rendering resolution, pixel ratio limit, raster image filter, and level of anisotropic filtering. Tilt the map to see how the filters affect the appearance of road surfaces. “Antialiasing (MSAA, reload)” smooths edges and is off by default. Changing it reloads the demo.

## Measurements on the map

These measurements were taken with version 0.2.0, before the fixes to paths and labels. The demo displayed tiles served by OSM and sent all points' longitudes and latitudes in a coordinate batch 10 times per second. The table compares rendering FPS with the number of full updates actually completed per second.

|  Points | Raster FPS | Raster updates/s | Dark vector FPS | Dark vector updates/s |
| ------: | ---------: | ---------------: | --------------: | --------------------: |
|  10,000 |       49.1 |             10.0 |            49.0 |                  10.0 |
|  50,000 |       31.8 |             10.0 |            29.7 |                  10.0 |
| 100,000 |       14.0 |              9.2 |            13.0 |                   8.9 |

The measurements were taken on December 11, 2026, using Chromium 154.0.8037.0 on Linux, a Core i9-9980XE, and a GeForce GTX 1660 Ti. The viewport was 960 × 540 pixels at a pixel ratio of 1 and a refresh rate of 50 Hz. Wasm used SIMD. “Fit fleet” set the camera to look straight down from 6,500 m with all points in view.

Position updates used linear feedback interpolation over 250 ms. Automatic rotation, linked images, and distance-based visibility were off. Data collection started 1.5 seconds after each settings change. The rates are the total frame and input counts over four consecutive intervals divided by the measured duration in seconds, excluding time spent loading tiles.

To keep tile delivery consistent, we also used local tiles to compare the update APIs and measure the cost of additional graphics. With 100,000 points, 10 updates per second, and a vector basemap, coordinate arrays yielded 14.3 FPS and feature objects yielded 5.9 FPS. The median time spent in the coordinate API per interval ranged from 32.2 to 32.3 ms for arrays and from 132.9 to 142.0 ms for objects.

With orbiting rectangles, point numbers, leader lines, automatic arrow rotation, and opacity interpolation enabled, one batch per second yielded 22.6 FPS for 10,000 points and 1.8 FPS for 100,000 points. At 100,000 points, each number has five digits, so each point requires an arrow, a rectangle, five digit images, and a line.

The [measurement results (CSV)](./measurements.csv) cover 32 configurations. They include the minimum and maximum of the per-interval 95th percentile frame times, plus the actual frame and update counts. Rows marked `fixture` in the `background_data` column used a solid-color PNG or a zoom-level-0 Shortbread vector tile. All other rows used live OSM tiles.

[Public API for points and icons](../../docs/en/points-and-icons.md)
