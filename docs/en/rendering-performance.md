# Measuring vector tile rendering and camera movement

We measured a map with 28 Mapbox Vector Tiles (MVT) before and after three rounds of changes. Rotation showed the largest difference. Median CPU time per frame fell from 7.3 ms to 4.3 ms. Across all interactions, the median time from requesting a view change to finishing submission of the drawing commands was about 20 ms. Some frames took longer to arrive during zooms and pans.

## Zoom, pan, and rotation

We measured 48 frames for each interaction. In each pair of values, the left value is the median (P50) and the right value is the 95th percentile (P95). P95 gives an indication of how long you wait for slower frames. We ran five trials at each stage and report the median of the five P50 values and the median of the five P95 values. All times are in milliseconds.

Here, CPU time is the elapsed time from the start of rendering until the app finishes submitting drawing commands to the browser.

| Stage | Zoom P50 / P95 | Pan P50 / P95 | Rotate P50 / P95 |
| --- | ---: | ---: | ---: |
| Before | 5.1 / 8.0 | 4.6 / 7.4 | 7.3 / 8.4 |
| Round 1 | 4.2 / 7.7 | 4.0 / 7.1 | 7.2 / 7.7 |
| Round 2 | 4.2 / 7.8 | 4.0 / 7.1 | 7.2 / 8.0 |
| Round 3 | 4.0 / 6.7 | 4.0 / 4.4 | 4.3 / 5.1 |

The next table measures the time from just before the app calls `setView` until it finishes submitting drawing commands for that frame. This includes the wait for the browser to start rendering. It excludes mouse or touch input processing and the time for the GPU to finish drawing and the frame to appear on screen.

| Stage | Zoom P50 / P95 | Pan P50 / P95 | Rotate P50 / P95 |
| --- | ---: | ---: | ---: |
| Before | 20.0 / 23.8 | 19.9 / 25.5 | 19.9 / 27.6 |
| Round 1 | 19.9 / 28.6 | 20.0 / 41.5 | 19.8 / 26.8 |
| Round 2 | 20.1 / 28.0 | 19.8 / 27.6 | 19.9 / 39.4 |
| Round 3 | 20.2 / 35.7 | 20.2 / 39.9 | 20.1 / 25.2 |

## Initial tile display

We measured the time from adding the layer to the map until each of three events.

- The center pixel changes from the ground color.
- At least 90% of the edges in the final image match within the central 64 × 64 pixels.
- Rendering settles and the map emits `idle`.

Each value is the median of five trials and includes pixel readback time. The rightmost column shows how long the browser took to decode the 28 tiles separately from map rendering. In each trial, we discarded the first run and took the median of the next three. We then took the median across five trials.

| Stage | Center pixel | Central edges | `idle` | Decoding only |
| --- | ---: | ---: | ---: | ---: |
| Before | 259.2 | 511.7 | 787.6 | 96.0 |
| Round 1 | 249.3 | 511.7 | 822.7 | 82.8 |
| Round 2 | 274.2 | 488.1 | 773.6 | 84.4 |
| Round 3 | 291.3 | 482.1 | 774.6 | 77.0 |

The central edges matched 29.6 ms sooner, but the center pixel changed 32.1 ms later. The result depends on which milestone you use to measure initial display.

## Results with the test order reversed

We labeled the baseline A and round 3 B. We launched the browser in the order A, B, B, A, B, A, A, B and ran three trials per launch. The table shows the medians of 12 trials for each version. We paired adjacent launches and compared trials in the same position within each launch.

| Interaction | CPU time P50 (baseline → round 3) | CPU time P95 | Including wait P50 | Including wait P95 |
| --- | ---: | ---: | ---: | ---: |
| Zoom | 5.0 → 4.2 | 8.20 → 6.75 | 20.10 → 20.00 | 34.85 → 36.05 |
| Pan | 4.7 → 4.0 | 7.45 → 4.45 | 20.05 → 19.90 | 37.35 → 40.45 |
| Rotate | 7.5 → 4.3 | 8.40 → 4.90 | 19.90 → 19.95 | 41.10 → 40.75 |

For every interaction, CPU time fell at both P50 and P95 in all 12 pairs. P95 including the wait varied considerably between trials. For pans, it fell in 4 of the 12 pairs. These measurements don't establish that the CPU time savings translated directly into lower interaction latency.

The time to the first change in the center pixel went from 258.35 ms to 254.15 ms, the time to matching central edges from 513.3 ms to 506.9 ms, and the time to `idle` from 789.7 ms to 785.5 ms. For each of the two image metrics, the time fell in only 6 of the 12 pairs. Initial display times showed no consistent improvement. Decoding alone fell from 103.55 ms to 91.75 ms.

## What we measured and changed in each round

### Round 1 – Calculate road name positions and orientations together

We repeatedly changed the bearing from 0.1° to 1.6° and timed each part of the work. Label placement took 5.2 ms per frame. Determining road name orientations required a median of 1,957 individual calls from JavaScript to WebAssembly. Selecting geometry to display took 0.39 ms on average, and selecting tiles to request took 0.24 ms.

We also considered changing how geometry and tiles were selected. We started by calculating road name orientations alongside label positions. That eliminated the individual calls and cut label placement time to 1.6 ms. The detailed timings include the cost of recording calls. We turned off that recording for the interaction tables.

### Round 2 – Reduce allocations when reading tiles

A CPU profile of decoding in Node.js attributed 17.93% of samples to creating `BinaryReader` instances, 7.17% to extracting byte sequences, and 6.18% to enumerating fields. We switched to a single `BinaryReader` per layer and stopped extracting separate byte sequences for each feature and coordinate array. Each field read still checks the end of the data, so truncated input continues to produce an error.

Across 45 runs of the 28 tiles in Node.js, the median fell from 70.35 ms to 52.60 ms. Browser decoding went from 82.8 ms in round 1 to 84.4 ms in round 2. This change alone showed no clear speedup in the browser.

### Round 3 – Reduce label sorting and road coordinate processing

Tests over a wider range of rotation revealed that each frame sorted about 7,586 labels on average. Sorting took about 1.43 ms and copying positions and orientations took about 0.5 ms. We grouped labels by priority within each tile and reused coordinates and surface normal vectors even when the tile order changed. Labels with the same priority retain their previous order. Keeping the data for reuse costs extra memory.

At this point, median CPU time for rotation had fallen from 7.2 ms to 4.4 ms. Another cost remained during initial display. The map prepared 9,996 coordinate paths along roads even when road names had fixed positions. We deferred building the paths until the map first needed them to place names along visible road segments (`placement: 'visible'`). The first frame after switching to this setting now incurs that cost.

## Test conditions and reproduction

We ran the tests on Linux with Chrome 154, a Core i9-9980XE, and a GeForce GTX 1660 Ti. The view was 800 × 600 pixels. We drew buildings as flat footprints and disabled terrain and antialiasing. To avoid network effects, we used the same recorded data, `tokyo-bay.mvt`, for every tile. The resulting distribution of roads and place names differs from that of a real city.

The camera started at an altitude of 4,200 m and a pitch of 25°. We varied altitude by ±10% for zooms, longitude by ±0.002° for pans, and bearing by ±12° for rotations. We disabled camera interpolation and waited for each frame to render. For each interaction, we discarded the first 16 frames and measured the next 48.

The comparison covered 49 trials, including five partway through round 3. The images matched across all trials once the map settled. For small rotations, every trial had the same median counts of 2,132 label candidates and 58 labels drawn.

We used Node.js 24.15.0 and Chromium with a graphical display. Install the dependencies and run this command from the root of the working tree.

```sh
MVT_TRIALS=5 MVT_RUN=sample node globe-map/tests/manual/measure-mvt.ts fixture city globe-map
```

The [measurement script](../../globe-map/tests/manual/measure-mvt.ts) drives the browser through Playwright MCP and saves `trials.json` and a still image for each trial in `artifacts/mvt-perf/<commit-id>-city-fixture-sample/`. To measure a different commit with the same script, pass the `globe-map` directory of the working tree you want to compare as the final argument.

| Stage | Branch | Code tested |
| --- | --- | --- |
| Before | `main` | `61455c9` |
| Round 1 | `feature/render-performance-1` | `6f3e1df` |
| Round 2 | `feature/render-performance-2` | `4ad6515` |
| Round 3 | `feature/render-performance-3` | `f667c52` |
