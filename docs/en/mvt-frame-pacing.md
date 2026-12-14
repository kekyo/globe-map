# Frame pacing and responsiveness while loading vector tiles

In central Nagoya, the longest pause between screen updates during a pan fell from 80 ms to 40 ms, measured as the median over nine trials. The longest gap fell from 80 ms to 40 ms for zooming out and from 120 ms to 40 ms for rotation. After a rotation, all tiles appeared about 100 ms sooner.

The first new tile appeared about 20 ms later for every interaction. We also saw no consistent improvement in response to a second pan during loading.

## Maps and interactions compared

The [previous three rounds of changes](mvt-rendering-performance.md) corrected a difference in building detail between the left and right sides of a tilted map. We compared the version with that fix, `dab4c17`, with `531a00c` on `feature/mvt-frame-pacing`. Both versions include the fix.

We ran the tests on Linux with Chrome 154, a Core i9-9980XE, and a GeForce GTX 1660 Ti. The view was 800 × 600 pixels. We disabled terrain and antialiasing and drew buildings as flat footprints. We disabled the browser's HTTP cache and fetched real Mapbox Vector Tiles (MVT) over HTTP from a server on the local area network.

For each trial, we opened a new map and waited for `idle` to confirm that loading and rendering had settled at the starting position. We started at 136.8815° E, 35.167° N, at an altitude of 4,200 m, a pitch of 25°, and a bearing of 0°. We zoomed out to 16,800 m, panned 0.08° east, or rotated to a bearing of 90°.

- For regular interactions, we set camera interpolation to 180 ms and tile fading to 300 ms. We ran nine trials per interaction.
- For follow-up input, we disabled interpolation and requested 90% of the movement first. We requested the remaining 10% in the first frame where we could confirm that the camera had moved and newly requested tiles were loading. We ran six trials per interaction.
- Before and after the changes, the destination view displayed 30 new tiles for zooming out, 14 for panning, and 10 for rotation. We obtained presentation times for every frame in all 54 regular trials.

## Time until the destination map appears

All times in the tables are in milliseconds. “Initial display” measures the time from opening the map until `idle` at the starting position. “Follow-up” runs from the second command until the target view appears. “First motion,” “Camera arrival,” and “First new tile” measure the time from a regular command until the corresponding change first appears on screen.

“All tiles” measures the time until every image needed for the final view appears at the destination. We counted fading images once their opacity exceeded 0. “Completion” measures the time until the screen shows the frame in which the map emitted `idle` after fading and label preparation finished. “Longest gap” is the largest difference between consecutive frame presentation times in each trial.

### Medians

| Interaction | Configuration | Initial display | First motion | Camera arrival | First new tile | All tiles | Completion | Longest gap | Follow-up |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Zoom out | Before | 1534.0 | 58.8 | 299.3 | 178.8 | 618.8 | 859.1 | 80.0 | 34.0 |
| Zoom out | After | 1270.2 | 58.7 | 238.7 | 198.8 | 618.6 | 898.6 | 40.0 | 41.5 |
| Pan | Before | 1467.6 | 39.1 | 278.7 | 199.0 | 518.7 | 778.7 | 80.0 | 30.5 |
| Pan | After | 1278.2 | 38.9 | 238.8 | 219.0 | 498.7 | 778.7 | 40.0 | 50.6 |
| Rotate | Before | 1433.3 | 39.0 | 299.0 | 198.7 | 598.7 | 819.0 | 120.0 | 34.3 |
| Rotate | After | 1261.7 | 38.7 | 238.5 | 219.2 | 498.5 | 778.6 | 40.0 | 36.2 |

For pans, first motion and the longest gap were both within the provisional target of 50 ms. All tiles appeared within 700 ms and the map finished within 1,000 ms. Follow-up input exceeded its 50 ms target by 0.6 ms. Since the [start of the previous study](mvt-rendering-performance.md), the longest gap during pans has fallen from 200 ms to 40 ms and completion time from 1,399.4 ms to 778.7 ms.

### Slower trials

The table shows the 95th percentile (P95) for each metric. We sorted the values in ascending order and used the rank given by 95% of the number of trials, rounded up. With nine regular trials and six follow-up trials per interaction, P95 equals the maximum in each case.

| Interaction | Configuration | First motion | Camera arrival | First new tile | All tiles | Completion | Longest gap | Follow-up |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Zoom out | Before | 59.3 | 339.2 | 218.5 | 638.8 | 898.5 | 80.0 | 38.2 |
| Zoom out | After | 59.2 | 259.2 | 238.7 | 738.7 | 1018.7 | 40.0 | 43.5 |
| Pan | Before | 59.0 | 318.6 | 218.6 | 578.8 | 819.1 | 80.0 | 41.1 |
| Pan | After | 58.7 | 278.7 | 258.7 | 619.0 | 899.0 | 40.0 | 53.0 |
| Rotate | Before | 59.0 | 399.0 | 279.0 | 639.0 | 859.0 | 160.0 | 64.4 |
| Rotate | After | 39.2 | 239.2 | 278.8 | 539.2 | 819.2 | 40.0 | 56.4 |

For zooming out, the median time until all tiles appeared was nearly unchanged, yet the median time to completion increased by 39.5 ms and the maximum by 120.2 ms. The maximum completion time for pans also increased by 79.9 ms.

After measuring the updated version, we ran three more regular trials per interaction on `18f2482`, which has the same map code as the baseline. The median longest gap was 80 ms for zooming out, 60 ms for panning, and 120 ms for rotation.

## What happened during gaps between frames

### Tile rendering and screen updates

We extended the [measurement script](../../globe-map/tests/manual/mvt-transition.ts) to measure the time between drawing command submissions for the two frames separated by the longest gap on screen. Subtracting the submission gap from the presentation gap shows how much longer the second frame waited between submission and presentation. We excluded trials with missing presentation times from this calculation.

In a separate detailed recording of a pan before the change, only 26.8 ms separated the submissions, yet 80 ms passed between screen updates. During that interval, work from a Web Worker drawing tiles occupied the browser's GPU thread for about 43 ms. During rotation, the longest such interval was about 63 ms. In a diagnostic run without building outlines, total GPU thread time spent on worker tasks during rotation fell from 351 ms to 175 ms. We kept the outlines on the regular map.

For a [worker limit](sources-and-layers.md) of three or more, we enabled a setting on the tile canvas that favors reading pixels back. The [HTML standard's willReadFrequently option](https://html.spec.whatwg.org/multipage/canvas.html) gives the browser an optimization hint. The browser chooses how to render. In two detailed recordings per interaction after this change, no worker rendering appeared on the same GPU thread in this environment.

A prototype using that setting with a fixed limit of two workers brought the median longest gap for pans down to 40 ms, but all tiles took 718.7 ms to appear. We therefore chose a limit of four workers when the browser reports at least eight logical processors and two workers otherwise. We chose eight to leave capacity for input and screen updates while drawing four tiles at once. We haven't verified this threshold on other CPUs.

The median total time spent in calls that pass images to WebGL increased from 0.4 ms to 46.0 ms for zooming out, from 0.4 ms to 18.1 ms for panning, and from 0.1 ms to 10.9 ms for rotation. Transfer costs and the wait for the first new image remain concerns.

Median data received from the server stayed at 4.31 MB for pans and 4.47 MB for rotations. For zooming out, the median fell from 4.12 MB to 3.97 MB, and the median number of cancellations fell from 3 to 2. For every interaction, the median number of completed parent tiles that were never used was 0.

### Time and memory to draw the same six tiles

We requested the same six city tiles simultaneously and measured how long it took for the images and feature picking data to become available. We ran the test ten times. The table shows the first run and the median of the next nine. We sampled renderer process memory every 80 ms using `/proc` on Linux and selected the process with the highest peak resident anonymous memory (RssAnon). One MiB is 1,048,576 bytes.

| Worker limit | First run (ms) | After startup (ms) | Peak resident memory (MiB) | Peak anonymous memory (MiB) |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 370.9 | 173.8 | 582.2 | 432.8 |
| 3 | 379.2 | 190.9 | 760.7 | 640.7 |
| 4 | 394.5 | 189.9 | 728.6 | 620.2 |

Two workers were fastest for this six-tile test. Four workers increased peak resident memory by 146.4 MiB. The figures include the browser's own work and exclude GPU memory in a separate process. We measured one process per configuration. On the actual map, using four workers helped the screen keep updating as new tiles were drawn.

### Label placement and text images

During motion, the map reuses a filtered set of place and station name candidates for each tile. Once the camera stops, it evaluates all candidates. If the label's orientation after rotation, text height, and padding alone show that it would overlap another name, the map skips measuring the text width. In a detailed recording of one rotation, width measurements fell from 2,697 to 1,489 while the map continued to show 605 of the 15,016 candidates on screen.

When many text images are needed after a move, the map uses existing images immediately and creates up to 32 new ones per frame. If the camera or tiles change, it discards any remaining work for the old position. The map waits until the last image is ready before emitting `idle`.

We also tried deferring the detailed view for just the first stationary frame during loading. We dropped this approach because median latency rose to 58.6 ms for a follow-up pan and 71.4 ms for continuous dragging.

## Continuous input and repeat measurements

We sent 40 inputs at 12 ms intervals to Chrome opened through Playwright MCP. We zoomed with the wheel, panned by dragging, and rotated by holding Shift while dragging. We moved forward for 28 inputs and then reversed direction for 12.

The input columns measure the time from each received event's timestamp to presentation across three trials per interaction. The browser combines some inputs, so the number of events received varies between trials. “Return” and “Small rotation” give the median times for returning to the starting position and then changing the bearing by just 0.05°. The small rotations made zero new tile requests in every trial. All times are in milliseconds.

| Interaction | Configuration | Median input latency | P95 input latency | Maximum input latency | Return | Small rotation |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Zoom | Before | 75.3 | 113.2 | 143.2 | 117.5 | 90.4 |
| Zoom | After | 74.3 | 114.3 | 132.2 | 127.7 | 89.1 |
| Pan | Before | 48.3 | 76.2 | 93.3 | 106.9 | 88.9 |
| Pan | After | 52.3 | 88.2 | 100.2 | 87.3 | 67.1 |
| Rotate | Before | 84.3 | 137.2 | 149.2 | 98.7 | 69.9 |
| Rotate | After | 48.2 | 71.2 | 96.2 | 76.7 | 57.9 |

We also repeated the measurements in the order before, after, after, before. For each configuration we ran six trials of follow-up input and four trials of continuous input per interaction. The table shows medians for the repeat measurements alone.

| Interaction | Follow-up before | Follow-up after | Continuous input before | Continuous input after |
| --- | ---: | ---: | ---: | ---: |
| Zoom | 36.4 | 41.1 | 97.8 | 74.2 |
| Pan | 34.0 | 36.7 | 67.2 | 66.3 |
| Rotate | 30.0 | 37.5 | 87.3 | 67.3 |

Continuous rotation inputs appeared sooner in both comparisons. Follow-up pans came in under 50 ms in the repeat measurements, but the results don't establish an improvement over the previous version. For continuous dragging, the direction of the difference reversed between comparisons.

## Video and feature picking checks

We recorded the three interactions separately from the timing runs. We checked nine intermediate frames for zooming out, nine for panning, and eight for rotation. None showed exposed ground or a return to the starting view. During a large pan, areas covered by the coarsest available map can briefly look almost uniform until new images arrive.

After zooming out, we confirmed that buildings appeared both in the lower left toward Kiyosu and in the lower right toward Yada and Kachigawa. We reduced the recorded frames of the completed views to 80 × 60 pixels and compared them with the previous version. On a scale of 0–255, the mean absolute differences across RGB components were 0.85, 1.33, and 1.25 for zooming out, panning, and rotating, respectively. Video compression also affects these results. In a separate browser test, we compared road images, road names, and building selection results with no workers, two workers, and four workers.

## Reproduce the measurements

Run the [measurement script](../../globe-map/tests/manual/measure-mvt.ts) from the root of a working tree you've already built. Results go under `artifacts/mvt-perf/`. Run the regular measurements and detailed recordings separately.

```sh
export MVT_SERVER_URL=http://baseserver2.kekyo.work:8081/osm
driver=globe-map/tests/manual/measure-mvt.ts
MVT_TRIALS=9 MVT_RUN=move node "$driver" transition city globe-map 300 180
MVT_TRIALS=6 MVT_FOLLOWUP=1 MVT_RUN=follow node "$driver" transition city globe-map 300 0
MVT_TRIALS=3 MVT_GESTURES=1 MVT_RUN=inputs node "$driver" transition city globe-map 300 0
MVT_TRIALS=1 MVT_VIDEO=1 MVT_RUN=video node "$driver" transition city globe-map 300 180
MVT_TRIALS=1 MVT_DISPLAY_TRACE=1 MVT_RUN=trace node "$driver" transition city globe-map 300 180
MVT_TRIALS=10 MVT_RECORD=1 MVT_RUN=tiles node "$driver" tile city globe-map
for count in 2 3 4
do
  MVT_TRIALS=10 MVT_WORKERS=$count MVT_RUN=tile-$count node "$driver" tile city globe-map
done
```
