# Responsiveness and display times while loading new vector tiles

When we panned east across a city map, the time to first visible motion fell from 79 ms to 39 ms. The time to finish displaying the map at the destination fell from 1,399 ms to 779 ms. A second pan during loading appeared on screen after 30.5 ms, down from 190.4 ms. These are medians for our test environment.

We improved Mapbox Vector Tile (MVT) processing in three rounds. The table shows the results for panning. All times below are in milliseconds unless otherwise noted.

| Metric | Baseline | Round 1 | Round 2 | Round 3 | Provisional target | Result |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Time to first visible motion | 78.9 | 78.8 | 59.0 | 39.1 | ≤ 50 | Met |
| Response to a follow-up during loading | 190.4 | 175.3 | 93.9 | 30.5 | ≤ 50 | Met |
| Longest frame gap | 200 | 260 | 180 | 80 | ≤ 50 | Missed |
| Time until all tiles appear | 1,179.4 | 1,059.2 | 738.4 | 518.7 | ≤ 700 | Met |
| Time to completion | 1,399.4 | 1,279.4 | 998.8 | 778.7 | ≤ 1,000 | Met |

The longest frame gap is the longest wait for the next screen update in each trial. For each pan in round 3, we compared the two frames on either side of that gap. The median time between drawing command submissions for those frames was 22.2 ms. During that interval, the main thread spent 1.2 ms decoding and storing tiles and 0 ms drawing them.

For example, in the fourth trial, the submissions were about 24 ms apart. The wait from submission to presentation rose from 16 ms to 72 ms, bringing the frame gap to 80 ms. We haven't established how much of the wait came from processing in the browser and how much from the GPU.

## Test conditions

We measured the baseline again under the same conditions as the [previous tile loading study](mvt-tile-transitions.md). The system ran Linux and Chrome 154 on a Core i9-9980XE and a GeForce GTX 1660 Ti with an 800 × 600 pixel view. We disabled terrain and antialiasing and drew buildings as flat footprints. We fetched real tiles over HTTP from a server on the local area network (LAN). We disabled the browser's HTTP cache and kept the map's cache enabled.

We opened a new map for each trial and waited for `idle` to confirm that loading and rendering had settled at the starting position. We started at 136.8815° E, 35.167° N, at an altitude of 4,200 m, a pitch of 25°, and a bearing of 0°. Zooming out raised the altitude to 16,800 m, panning moved the view 0.08° east, and rotating changed the bearing to 90°.

- For regular interactions, we used 180 ms of camera interpolation and a 300 ms tile fade. We ran nine trials per interaction.
- For follow-up input, we disabled interpolation and requested 90% of the movement first. We requested the remaining 10% in the first frame where we could confirm that the camera had moved and newly requested tiles were loading. We measured how long it took the target view to appear, with six trials per interaction.
- Timing started at the call to `setView`. We used the browser's reported presentation times and marked unavailable timestamps as missing. Measurements with actual input events appear later in this report.

A new tile is one that the starting view didn't request and the destination used. “All tiles” means that the map is drawing every image needed for the final view at the destination. “Completion” means that the browser has presented the frame in which the map emitted `idle` after fading and label placement finished. We counted fading images once their opacity exceeded 0.

| Stage | Branch | Commit tested | Reduction in pan completion time (vs. previous stage / vs. baseline) |
| --- | --- | --- | ---: |
| Baseline | `feature/mvt-tile-transitions` | `70bb06d` | — |
| Round 1 | `feature/mvt-demand` | `77f5b4f` | 120.0 / 120.0 |
| Round 2 | `feature/mvt-canvas` | `3fc4ac6` | 280.6 / 400.6 |
| Round 3 | `feature/mvt-workers` | `dab4c17` | 220.1 / 620.7 |

## Results by interaction

“Initial display” measures the time from opening the map to `idle` at the starting position. “First new tile” marks the first appearance of a new tile on screen. “Images ready” marks the completion of the last new image. Each cell shows a median.

| Interaction | Stage | Initial display | First motion | Camera arrival | First new tile | Images ready | All tiles | Completion | Longest gap | Follow-up |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Zoom out | Baseline | 2,081.4 | 79.2 | 318.5 | 199.5 | 445.1 | 559.2 | 859.5 | 80 | 87.6 |
| | Round 1 | 1,904.7 | 79.0 | 339.0 | 319.2 | 650.6 | 739.2 | 999.2 | 100 | 48.4 |
| | Round 2 | 1,873.6 | 79.1 | 319.0 | 299.1 | 588.3 | 698.5 | 939.1 | 120 | 43.5 |
| | Round 3 | 1,534.0 | 58.8 | 299.3 | 178.8 | 477.1 | 618.8 | 859.1 | 80 | 34.0 |
| Pan | Baseline | 1,996.9 | 78.9 | 459.3 | 459.3 | 1,067.6 | 1,179.4 | 1,399.4 | 200 | 190.4 |
| | Round 1 | 1,948.1 | 78.8 | 339.4 | 339.4 | 1,004.0 | 1,059.2 | 1,279.4 | 260 | 175.3 |
| | Round 2 | 1,975.6 | 59.0 | 358.7 | 358.7 | 663.6 | 738.4 | 998.8 | 180 | 93.9 |
| | Round 3 | 1,467.6 | 39.1 | 278.7 | 199.0 | 408.4 | 518.7 | 778.7 | 80 | 30.5 |
| Rotate | Baseline | 1,925.9 | 78.6 | 418.6 | 418.6 | 951.6 | 1,079.4 | 1,239.5 | 220 | 63.2 |
| | Round 1 | 2,016.7 | 79.0 | 478.6 | 478.6 | 991.7 | 1,118.6 | 1,299.4 | 320 | 250.7 |
| | Round 2 | 1,795.2 | 78.7 | 398.7 | 399.2 | 640.9 | 819.2 | 978.9 | 220 | 264.9 |
| | Round 3 | 1,433.3 | 39.0 | 299.0 | 198.7 | 413.6 | 598.7 | 819.0 | 120 | 34.3 |

Zooming out showed the first motion sooner and responded faster to follow-up input. All tiles appeared 59.6 ms later than at baseline, and completion time was nearly unchanged. We discuss the effects of changes to the area drawn at the destination and to building detail below.

The next table shows the slowest trials for each metric. For the 95th percentile (P95), we sorted the observations in ascending order and took the value at rank 95% of the trial count, rounded up. With six or nine trials, P95 equals the maximum.

| Interaction | Stage | First motion | Follow-up | Longest gap | All tiles | Completion |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Zoom out | Baseline | 98.9 | 197.7 | 6,140 | 599.5 | 6,959.2 |
| | Round 1 | 139.0 | 84.9 | 140 | 839.0 | 1,099.0 |
| | Round 2 | 118.4 | 64.3 | 200 | 798.8 | 1,038.8 |
| | Round 3 | 59.3 | 38.2 | 80 | 638.8 | 898.5 |
| Pan | Baseline | 99.4 | 215.0 | 360 | 1,478.9 | 1,718.9 |
| | Round 1 | 79.4 | 435.7 | 6,160 | 1,238.8 | 7,418.5 |
| | Round 2 | 79.4 | 118.3 | 260 | 799.4 | 1,039.4 |
| | Round 3 | 59.0 | 41.1 | 80 | 578.8 | 819.1 |
| Rotate | Baseline | 99.4 | 74.9 | 6,160 | 1,239.2 | 7,474.7 |
| | Round 1 | 98.8 | 367.1 | 400 | 1,298.6 | 1,478.6 |
| | Round 2 | 98.7 | 304.3 | 260 | 878.7 | 1,019.2 |
| | Round 3 | 59.0 | 64.4 | 160 | 639.0 | 859.0 |

In some trials, the recorded presentation time for the final frame was about 6.2 seconds after `idle`. The table includes these observations as recorded. This also happened once during rotation partway through round 3 (`6fd2ed6`). We haven't identified the cause and can't conclude that the final version resolved it.

We reversed the test order to round 3, round 2, round 1, and baseline, running two regular trials and two follow-up trials at each stage. In that order, pan completion times were 809.0, 908.9, 1,318.7, and 1,248.9 ms. Follow-up times were 43.1, 53.8, 97.9, and 197.7 ms. The round 3 improvement held. Round 1 alone sometimes took longer to complete than the baseline. When we tested round 3 in reverse order, the difference in building detail between the left and right sides of the view described below was still present. The regular trials used `cabde22` and the follow-up trials used `2caf658`.

## Round 1 – Reduce the number of unused images

A parent tile covers the same area as a given tile, plus its neighbors, at the next coarser zoom level. The more detailed tile is a child of that parent. Parents that never appeared at the destination were delaying both the drawing of children and the response to the next input.

We stopped requesting extra parents where existing images could maintain coverage and began checking whether a parent was still needed when a child arrived. Requests continue for tiles at the requested zoom level and for parents needed to fill gaps. Once tiles arrive, areas with no alternative image take priority, starting with those closest to the center of the screen. If the camera moves again, the map cancels work that no view still needs.

| Interaction | New tiles requested | Completed but unused | Unused parents | Time spent on unused images | Cancellations |
| --- | ---: | ---: | ---: | ---: | ---: |
| Zoom out | 42.5 → 32 | 13 → 1 | 12 → 0 | 110.4 → 7.7 | 8.5 → 3 |
| Pan | 20 → 14 | 4 → 0 | 4 → 0 | 62.0 → 0.0 | 0 → 0 |
| Rotate | 14 → 10 | 3.5 → 0 | 3.5 → 0 | 84.8 → 0.0 | 0 → 0 |

This table covers only trials that recorded work per tile. The values to the left of each arrow are medians from two additional baseline trials per interaction. Those to the right are medians from nine trials after the change. Median time spent processing tiles on the main thread after a cancellation notification was 0 ms both before and after the change, so we found no savings there.

Data received during a pan fell from 5.15 MB to 4.31 MB. The number of new tiles drawn at the destination after zooming out rose from 19 to 27. With fewer opportunities to reuse parents drawn at the starting position, zooms and rotations took longer to complete. During pans, drawing several images in succession also increased the longest frame gap from 200 ms to 260 ms.

## Round 2 – Reduce the cost of drawing building outlines

We used a fixed set of six real tiles from the city map at zoom level 14, with X coordinates 14424–14426 and Y coordinates 6478–6479. Together they contained 1,987,898 bytes, 14,359 features, and 4,020 label candidates. We excluded network and tile selection time. We ran ten trials, discarded the first, and compared the medians of the remaining nine.

In a separate breakdown of rendering work, combining building outlines accounted for 61,193 calls and 295.5 ms in one run. Computing building bounds took 11.4 ms. Drawing roads and other lines took 2.1 ms across 1,525 calls. Extracting segments for road names took 0.6 ms across 268 calls. We turned off detailed recording for the following comparison because it adds overhead.

| Implementation | Time for 6 tiles | Time spent drawing | Main thread heap growth (MB) |
| --- | ---: | ---: | ---: |
| End of round 1 | 481.6 | 382.8 | 48.3 |
| Build picking geometry on demand | 509.9 | 415.9 | 46.5 |
| Skip duplicate work on outlines clipped at tile edges | 372.6 | 273.4 | 51.4 |
| Combine both changes | 371.2 | 273.1 | 46.7 |
| Combine both and batch 128 outlines at a time | 287.5 | 184.6 | 58.1 |
| Combine both and batch 32 outlines at a time | 226.1 | 142.3 | 46.5 |

Heap growth is the difference between the peak memory use observed during processing and the value at the start. Here, 1 MB is 1,000,000 bytes.

To reduce the cost of adding outlines one by one to a long drawing path, we built batches of 32 outlines and then combined them. We kept the order of fills by color and the order in which edges are drawn. For clicks, the map reconstructs the relevant building geometry from shared coordinate arrays. In a test with 400 buildings, the number of calls to set outline starting points fell from 1,600 to 802. Total drawing time during an actual pan also fell from 615.5 ms to 278.7 ms.

We tried three other approaches as prototypes. The table shows two sets of measurements in opposite orders. Time covers all six tiles, and memory is heap growth as defined above.

| Configuration | Time (forward / reverse) | Growth (MB, forward / reverse) | Reason for decision |
| --- | ---: | ---: | --- |
| Selected rendering method | 239.1 / 249.4 | 47.5 / 47.0 | Reference for comparison |
| Store feature bounds during decoding | 231.0 / 209.1 | 49.5 / 49.4 | Added about 2 MB, and computing bounds already took little time. |
| Batch roads that do not overlap | 203.9 / 235.8 | 53.7 / 50.7 | In a roads-only test, draw calls dropped from 1,000 to 32, but time rose from 1.0 ms to 1.1 ms. |
| Prepare road names after creating the background image | 238.1 / 235.5 | 50.4 / 49.5 | Extracting the image took little time, and displaying the background and road names separately showed no clear benefit. |

## Round 3 – Process input and draw tiles in parallel

### Limit how long tile processing runs at a time

We set a time budget for tile processing on the main thread across all views sharing the same source. The targets were 5 ms immediately after a camera update and 12 ms once 80 ms had passed. Processing checks elapsed time and cancellation at layer boundaries and between groups of features. When it resumes, it uses fresh references in case memory growth has moved the coordinates. Partially drawn images stay off screen.

In a detailed recording of one pan, drawing paused 69 times and held up to three canvases at once. Total wait time was 1,124 ms, counting each tile's wait separately even when they overlapped. Breaking up the work made follow-up pans appear sooner but delayed completion of the full set of images.

### Number of Web Workers and how they share the work

Web Workers can run alongside the main thread that updates the screen. The map keeps received bytes in the cache and sends a copy to a worker. The worker draws the background on an off-screen drawing surface, `OffscreenCanvas`. The main thread receives the image, coordinate arrays, label candidates, and building outline IDs for picking features and placing labels. It reads feature attributes on demand.

We requested the same six tiles at once. For this comparison we used the actual tile source and measured from the data already in memory to the point when both images and picking information were ready. This differs from the round 2 comparison. Startup is the longest worker startup time observed on the first request. Apart from the first run and startup, the figures are medians over the next nine runs.

| Work distribution | First run | Startup | After startup | Main thread work | Message transfer | Peak heap (MB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Main thread in batches | 691.2 | — | 277.2 | 238.5 | 0.0 | 138.7 |
| 1 worker for decoding only | 803.5 | 53.6 | 311.1 | 137.2 | 163.2 | 149.8 |
| 1 worker for decoding and drawing | 634.8 | 63.4 | 267.7 | 3.6 | 44.1 | 44.9 |
| 2 workers for decoding and drawing | 632.5 | 65.7 | 187.0 | 3.7 | 46.0 | 44.9 |

Main thread work covers observed time for decoding, storing coordinates, and drawing. Message transfer covers the round trip from preparing to send a message to receiving the reply, including time waiting for execution. Both are sums across tiles. Since the work runs in parallel, these times don't add up to the elapsed time. For the six tiles, workers received copies totaling 1,987,898 bytes and returned 11,498,136 bytes of coordinate arrays. Moving only decoding to a worker made transferring attributes and other data expensive. Moving drawing there too lowered that cost.

Peak heap is the largest JavaScript heap size observed from the main thread. To include the cost of workers, we reran the four configurations in reverse order. We sampled memory use for each Chrome renderer process every 80 ms through `/proc` on Linux and selected the process with the largest resident anonymous memory (RssAnon). The table shows that process's peak total resident memory (VmHWM) and the largest RssAnon value we observed. Here, 1 MiB is 1,048,576 bytes.

| Work distribution | Time for 6 tiles | Peak resident memory (MiB) | Peak anonymous memory (MiB) |
| --- | ---: | ---: | ---: |
| Main thread in batches | 241.9 | 397.5 | 276.5 |
| 1 worker for decoding only | 306.5 | 511.3 | 391.1 |
| 1 worker for decoding and drawing | 269.2 | 368.6 | 249.7 |
| 2 workers for decoding and drawing | 157.4 | 470.4 | 337.6 |

Increasing the number of rendering workers from one to two reduced the time for six tiles but increased peak resident memory by about 102 MiB. These figures include the browser's own work in the renderer process and exclude GPU memory in a separate process. We measured one process per configuration, so we can't isolate the memory used by the workers alone.

We then panned the map with the same four configurations. These results predate the label placement changes. We ran three regular and three follow-up trials for each of the first three configurations. With two rendering workers, we ran nine regular and six follow-up trials.

| Work distribution | Initial display | Follow-up | All tiles | Completion | Longest gap | Message transfer |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Main thread in batches | 2,323.9 | 64.6 | 979.2 | 1,279.2 | 60 | 0.0 |
| 1 worker for decoding only | 2,197.3 | 63.5 | 939.0 | 1,199.0 | 60 | 430.1 |
| 1 worker for decoding and drawing | 1,882.5 | 50.3 | 738.7 | 1,018.7 | 60 | 100.4 |
| 2 workers for decoding and drawing | 1,562.1 | 85.9 | 639.1 | 898.5 | 80 | 121.8 |

At this stage we made two workers the default because they completed the map sooner. We addressed the delay in follow-up input in the next step. You can set `workerCount: 1` or `workerCount: 0` in the [MVT source configuration](sources-and-layers.md). With zero workers, or if workers can't start, the main thread processes tiles in batches.

### Images and labels during motion

Even with two workers, the first frame of motion spent 1–2 ms selecting tiles, 20–33 ms placing labels, and 5–37 ms preparing text. During motion, we limited labels to names that were already visible, major place names, and station names, recalculating their positions for the current view. In detailed recordings of two trials per interaction with the final version, initial placement fell to 1–2 ms and text preparation to 1–6 ms. Once motion stops, the map evaluates every candidate before emitting `idle`. This can still cause long pauses. At the end of one rotation, placement took 42 ms and text preparation took 40 ms.

With continuous input, median latency from a pan event to presentation was 95.7 ms. A prototype that deferred detailed drawing where existing imagery provided coverage reduced it to 57.7 ms. We therefore added a wait for tiles received during pointer interaction. If an image already covers the tile's center, the map waits until 80 ms after the last input. Each deferral is capped at 300 ms so work can resume even during a long drag. There is no delay for areas without imagery or for drawing needed by another view.

### Buildings missing on one side after zooming out

Video of the completed map showed buildings in the lower left toward Kiyosu, but a stretch without buildings in the lower right toward Yada and Kachigawa. We projected screen positions (130, 540) and (670, 540) onto the ground, measuring from the upper left of the 800 × 600 pixel view. Both locations were about 17.95 km from the camera.

This tile provider includes building outlines starting at zoom level 13. The map selected `13/7209/3239` on the left and `12/3606/1619` on the right. On the right, tile `13/7212/3239` also contained 1,221 outlines. The outline count includes holes in buildings and can differ from the number of buildings.

The distance from the camera to the tile used for zoom selection included the lateral offset. Even at the same depth along the line of sight, the position of the camera relative to tile boundaries could cause just one side to switch to a coarser image.

We changed [tile selection](../../globe-map/native/raster.c) to project each tile position onto the vertical plane of the camera's tilt before measuring distance. This removes the lateral offset while retaining distance toward the horizon, so the map can still use coarser imagery in the distance. We ran a [regression test](../../globe-map/tests/mvt-viewport.test.ts) in eight directions, changing the bearing in 45° increments. After zooming out, the left, center, and right of the foreground all used level 13, while the distant view used coarser tiles.

The table compares the results before (`2caf658`) and after (`dab4c17`) this fix. The round 3 figures at the beginning of this report include the fix.

| Interaction | New tiles at destination | Data received (MB) | All tiles | Completion | Longest gap | Follow-up |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Zoom out | 27 → 30 | 3.97 → 4.12 | 578.7 → 618.8 | 818.7 → 859.1 | 80 → 80 | 29.1 → 34.0 |
| Pan | 14 → 14 | 4.31 → 4.31 | 518.7 → 518.7 | 778.7 → 778.7 | 80 → 80 | 48.2 → 30.5 |
| Rotate | 10 → 10 | 4.47 → 4.47 | 578.7 → 598.7 | 798.5 → 819.0 | 100 → 120 | 28.6 → 34.3 |

Zooming out required three more images at the destination and took 40.4 ms longer to complete. We gave priority to keeping buildings visible on streets at equal distances in the foreground. For pans and rotations, the number of destination tiles and the amount of data received stayed the same. We can't attribute all the differences between trials to this fix.

## Continuous input and returning to the starting position

The [measurement script](../../globe-map/tests/manual/measure-mvt.ts) sent 40 inputs at 12 ms intervals to Chrome opened through Playwright MCP. Without waiting for the next frame, it moved forward 28 times and then reversed direction for 12 inputs. Continuous zoom used the wheel, panning used a drag, and rotation used a Shift-drag. We disabled camera interpolation and ran three trials per interaction.

The table gives the time from the input event timestamp to the app receiving the event, submitting drawing commands, and the browser presenting the frame. Each timing cell shows the median, P95, and maximum across all received events. “Received” counts the events the browser delivered out of 120 sent. “Coalesced” counts those received events that shared a frame with another input. All received inputs had presentation times.

| Interaction | Configuration | Received | Coalesced | To receipt | To submission | To presentation |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Zoom | Before | 75 | 19 | 77.6 / 297.7 / 349.5 | 96.6 / 307.9 / 353.5 | 138.2 / 402.3 / 414.2 |
| Zoom | After | 113 | 45 | 29.6 / 48.7 / 103.5 | 41.6 / 66.8 / 108.2 | 75.3 / 113.2 / 143.2 |
| Pan | Before | 52 | 6 | 8.1 / 21.7 / 64.1 | 20.8 / 55.8 / 71.3 | 63.2 / 110.2 / 138.3 |
| Pan | After | 87 | 18 | 8.3 / 14.1 / 14.5 | 15.3 / 32.9 / 47.7 | 48.3 / 76.2 / 93.3 |
| Rotate | Before | 57 | 11 | 8.2 / 21.2 / 40.0 | 27.0 / 81.1 / 87.0 | 99.3 / 165.3 / 188.2 |
| Rotate | After | 85 | 24 | 9.2 / 14.2 / 24.6 | 17.1 / 47.7 / 71.5 | 84.3 / 137.2 / 149.2 |

For wheel gestures, the browser can combine different numbers of inputs even for the same sequence of commands. Just before returning to the starting position after zooming, there were 16 new tiles before the changes and 24 afterward. The “Results by interaction” section covers movements with fixed destinations.

Before fixing the difference in building detail between the two sides, we measured the baseline again. Median times to presentation were 196.2 ms for zooms, 56.3 ms for pans, and 88.2 ms for rotations. P95 for pans was 113.2 ms in the repeat measurement and 76.2 ms in the final version. With so few trials, some differences, including those in median rotation times, depend on conditions during the run.

After each interaction, we returned to the starting position and then changed the bearing by just 0.05°. This small rotation requested zero new tiles in every trial. The table shows the median time from each command to presentation.

| Previous interaction | Return to start (before → after) | Small rotation (before → after) |
| --- | ---: | ---: |
| Zoom | 136.5 → 117.5 | 80.1 → 90.4 |
| Pan | 113.2 → 106.9 | 81.1 → 88.9 |
| Rotate | 97.1 → 98.7 | 73.4 → 69.9 |

Small rotations using only cached images took about 8–10 ms longer after zooms and pans. These trials required no new tile rendering, so workers were unlikely to save any processing time.

## Image quality and behavior checks

We recorded videos of the three regular interactions separately from the timing runs. We gave the ground a distinctive color to detect frames that exposed it during motion, and also checked for frames where the starting view filled the screen again. Previously, zooming out and rotating could expose the ground. After the first map appears, the updated version immediately covers newly visible areas with available images and keeps the fade to more detailed images.

After the change, we examined 10 intermediate frames for zooming out, 9 for panning, and 7 for rotation. None showed exposed ground or a return to the starting view. During a large pan, the map can briefly look almost uniform where only coarse images are available. Detailed roads and names appear later. We reduced each final image to 80 × 60 pixels and compared it with the earlier recording. On a scale of 0–255, the mean absolute differences across RGB components were 3.00, 0.72, and 0.71 for zooming out, panning, and rotating, respectively. We visually confirmed that buildings appeared on the right after zooming out. Video compression also affects the comparison.

We used Playwright MCP to exercise `examples/osm` and `examples/many-icons`, checking map switching, zooming, icon motion, and camera tracking. Tests also covered rendering with and without workers, selecting road names and buildings, cancellation, out-of-order completion, startup and runtime errors, and sharing and releasing resources across views.

We ran `npm run check` and `npm test -- --reporter=verbose`, which includes the build and static analysis of the C code. The final run passed 4,351 tests, skipped 5, and had no failures. The skipped tests covered playback of an external recording, three raster overlay cases, and a terrain performance comparison. In the first full run, the test that installs the package in a separate app couldn't retrieve the map initialization result. It passed both in isolation and in the final full run. The cause of the first failure remains unknown.

## Reproduce the measurements

Build the working tree first and run the following commands from the repository root. Regular measurements use a 300 ms fade and 180 ms of camera interpolation. To compare implementations, replace the `globe-map` package argument with the directory of the package under test and set `MVT_RUN` to keep the outputs separate. The results go under `artifacts/mvt-perf/`.

```sh
export MVT_SERVER_URL=http://baseserver2.kekyo.work:8081/osm
driver=globe-map/tests/manual/measure-mvt.ts

MVT_TRIALS=9 MVT_RUN=move node "$driver" transition city globe-map 300 180
MVT_TRIALS=6 MVT_FOLLOWUP=1 MVT_RUN=follow node "$driver" transition city globe-map 300 0
MVT_TRIALS=3 MVT_GESTURES=1 MVT_RUN=inputs node "$driver" transition city globe-map 300 0
MVT_TRIALS=1 MVT_VIDEO=1 MVT_RUN=video node "$driver" transition city globe-map 300 180

MVT_RECORD=1 MVT_TRIALS=10 MVT_RUN=tiles node "$driver" tile city globe-map
for count in 0 decode 1 2
do
  MVT_WORKERS=$count MVT_TRIALS=10 MVT_RUN=tile-$count node "$driver" tile city globe-map
  MVT_WORKERS=$count MVT_TRIALS=3 MVT_RUN=map-$count node "$driver" transition city globe-map 300 180
  MVT_WORKERS=$count MVT_TRIALS=3 MVT_FOLLOWUP=1 MVT_RUN=extra-$count node "$driver" transition city globe-map 300 0
done
```

`MVT_RECORD=1` fetches each missing tile once. `MVT_WORKERS=decode` is available only for measurements. Add `MVT_DISPLAY_TRACE=1` to record a separate breakdown of processing time. For regular movements, this shows how work is distributed within a frame. For the six-tile test with no worker setting, it shows draw times and call counts by layer.
