# Interaction latency while loading new vector tiles

When we panned east from a stationary map, the first motion appeared after 78.6 ms and the map settled at the destination after 1,319.3 ms. When we panned again while tiles were loading, it took 228.8 ms for the second input to appear on screen. These are median times for Mapbox Vector Tiles (MVT) fetched from a server on the local area network (LAN).

In the [previous measurements](rendering-performance.md), we made small camera movements and measured 48 frames per interaction. We repeated that procedure twice to count tile requests. During warm-up, zooming requested two tiles and rotation requested three. During measurement, every interaction made zero requests in both runs.

## From the starting view to the destination

We recreated the map for each interaction and requested 28 tiles at the starting position. After loading and rendering finished and the map emitted `idle` to signal that it had settled, we performed one of these actions.

- To zoom out, we raised the altitude from 4,200 m to 16,800 m.
- To pan, we moved 0.08° east in longitude.
- To rotate, we changed the bearing from 0° to 90°.

We measured from the call to `setView` that changed the camera position to the presentation time Chromium reported for each frame. This excludes the time for mouse or touch input to reach the app. Camera motion (interpolation) lasted 180 ms and tile transitions (fades) lasted 300 ms.

The next two tables show medians over nine trials per interaction. All times below are in milliseconds.

| Interaction | First motion | Camera arrival | All tiles | Completion | Longest frame gap |
| --- | ---: | ---: | ---: | ---: | ---: |
| Zoom out | 78.5 | 298.4 | 559.0 | 818.5 | 80 |
| Pan | 78.6 | 458.5 | 1,098.8 | 1,319.3 | 200 |
| Rotate | 78.9 | 398.8 | 999.2 | 1,158.9 | 220 |

“All tiles” is the first time the destination view drew every tile used in the final frame. We counted a fading tile once its opacity exceeded 0. We didn't measure coverage pixel by pixel. “Completion” is the presentation time of the frame in which the map emitted `idle` after fades and loading in the surrounding area had finished. “Longest frame gap” is the largest difference between consecutive presentation times in a trial.

## Displaying new tiles

The new tile count includes tiles that the starting view didn't request. We counted each coordinate once, including tiles needed only during motion. A trial fails if the destination uses no new tiles.

For new tiles used at the destination, we measured from the start of the interaction to the first new tile appearing on screen and to the last new tile image being ready. Once an image is ready, it takes additional time to incorporate it into the map and present the frame.

| Interaction | New tiles requested | New tiles used at destination | First new tile shown | Last new image ready |
| --- | ---: | ---: | ---: | ---: |
| Zoom out | 44 | 19 | 218.7 | 435.8 |
| Pan | 20 | 14 | 458.5 | 1,020.9 |
| Rotate | 14 | 10 | 398.8 | 886.4 |

## Follow-up input during loading

We disabled camera interpolation and specified 90% of the movement in the first call. In the first frame where the camera had moved and tiles had started loading, we confirmed that loading was still in progress and requested the remaining 10%. The table shows the time from the second `setView` call until the destination view appeared on screen. We ran six trials per interaction.

| Interaction | Minimum | Median | Maximum |
| --- | ---: | ---: | ---: |
| Zoom out | 39.7 | 57.4 | 177.4 |
| Pan | 208.3 | 228.8 | 264.8 |
| Rotate | 39.6 | 50.0 | 97.1 |

All six pans took more than 200 ms. In three of them, decoding and drawing tile images alone accounted for 128.1–178.2 ms between the follow-up input and the end of command submission for the next view.

## Where time went during the longest gaps

In three of the nine trials of each regular interaction, we examined the longest interval between the ends of two consecutive drawing command submissions by the app. This differs from the frame gap on screen because the browser sometimes reports the same presentation time for multiple frames.

Decoding included reading each MVT layer and storing its coordinates and other data. Tile rendering included drawing the map on a canvas and preparing label candidates. Both measurements cover synchronous work on the main thread. They exclude time waiting for the network or for `createImageBitmap` to convert images.

| Interaction | Longest submission gap | Decoding | Tile rendering | Share of gap spent on both tasks |
| --- | ---: | ---: | ---: | ---: |
| Zoom out | 96.1 | 37.7 | 34.8 | 73.9% |
| Pan | 179.5 | 21.2 | 129.9 | 93.1% |
| Rotate | 199.3 | 48.1 | 124.4 | 89.5% |

We calculated times and percentages for each trial and then took the median of each column. As a result, the percentages can differ from the ratios you would calculate using the times in the table. From the start of a pan to completion, median tile rendering time across nine trials was 635.4 ms. Decoding took 239.9 ms.

## Effects of tile providers and display settings

We compared completion times at the same location with different tile providers and settings. The first row shows the median of nine trials. All other rows show medians of three trials each. For local delivery, we kept 100 tiles from the LAN server in memory and served them locally over HTTP. For comparison, we also repeated the small `tokyo-bay.mvt` tile at every coordinate, as in the previous measurements.

| Configuration | Zoom out | Pan | Rotate |
| --- | ---: | ---: | ---: |
| Real tiles over the LAN | 818.5 | 1,319.3 | 1,158.9 |
| Real tiles served locally | 846.2 | 1,359.2 | 1,159.3 |
| Same small tile repeated | 819.1 | 858.9 | 759.1 |
| LAN, fade disabled | 569.1 | 1,178.8 | 1,058.5 |
| LAN, interpolation disabled | 678.6 | 1,439.3 | 1,198.6 |
| LAN, interpolation and fade disabled | 388.3 | 1,242.8 | 1,058.5 |
| LAN, original code (`61455c9`) | 898.5 | 1,445.6 | 1,171.8 |

Even when we served real tiles locally, the longest frame gap was 200 ms for pans and 220 ms for rotations. Disabling both interpolation and fading left the same gaps. We didn't measure server response time in isolation. Even with the regular settings, pan completion times ranged from 1,177.0 to 1,619.2 ms. The difference in medians from the original code alone is insufficient to determine whether the changes helped.

For pans and rotations, the next priority is to test whether the map can respond to a new camera position while drawing a stream of incoming tiles. Possible approaches include limiting the number of tiles processed per frame and skipping tiles that the camera movement has made unnecessary. Responding sooner to follow-up input may delay completion, so both times need to be compared.

## Reproduce the measurements

We measured on Linux with Node.js 24.15.0, Chrome 154, a Core i9-9980XE, and a GeForce GTX 1660 Ti. The view was 800 × 600 pixels, starting at 136.8815° E, 35.167° N with a pitch of 25°. We drew buildings as flat footprints, disabled terrain and antialiasing, and disabled the browser's HTTP cache while keeping the map's cache enabled.

The map code under test was `feature/render-performance-3` (`3d763f9`). We extended the [measurement script](../../globe-map/tests/manual/measure-mvt.ts) on `feature/mvt-tile-transitions`. Install the dependencies, make sure Chromium can run with a graphical display, and run the commands from the root of the working tree.

Set `MVT_SERVER_URL` to the URL of the TileJSON document that lists the tile endpoints. Omit it to use the small local tile.

```sh
export MVT_SERVER_URL=http://baseserver2.kekyo.work:8081/osm
MVT_TRIALS=3 MVT_RUN=normal node globe-map/tests/manual/measure-mvt.ts transition city globe-map 300 180
MVT_TRIALS=3 MVT_RUN=follow MVT_FOLLOWUP=1 node globe-map/tests/manual/measure-mvt.ts transition city globe-map 300 0
```

The last two arguments are the fade duration and the camera interpolation duration, in that order. `MVT_TRIALS` sets the number of trials per interaction. The order of the three interactions changes on each run. `MVT_RUN` names the run so you can keep the results separate. Set `MVT_VIDEO=1` to record video. We excluded recorded trials from these results.

Under `artifacts/mvt-perf/`, the script saves timings for each trial in `trials.json`, requested coordinates and per-frame drawing details in `observations-*.json`, and Chromium presentation times in `timeline.json`. Missing presentation times appear as `null`. In these 99 trials, all 2,179 frames had a presentation time.
