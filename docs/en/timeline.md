# Work with the timeline (experimental)

> This feature is experimental. The API may change without notice.

Use the timeline to follow the latest positions or replay movement at a time you choose. A provider handles time searches, display updates, and change notifications. Your app uses the same playback controls when you switch storage backends.

## Choose where to keep observations

Maps can share a `GlobeData` dataset. Each map has its own `PointView` for a point source. Open the same history on two maps to follow the latest positions on one while examining older observations on the other.

```text
Per-map display PointTimelineDisplay
└─ Common provider interface PointTimelineProvider
   ├─ Built-in in-memory implementation
   ├─ Standard adapter
   │  └─ PointTimelineSource supplies external records as TypeScript values
   └─ External provider with its own renderer
```

| Where and how observations are recorded | Implementation |
| --- | --- |
| Your app imports a set of observations at once | A finalized in-memory `PointHistory` |
| Your app records observations as they arrive | An in-memory `PointLiveHistory` |
| A server records observations independently and your app fetches only what it needs | A `PointTimelineSource` and the standard adapter |
| Your data format requires custom decoding or interpolation | An external implementation of `PointTimelineProvider` |

The built-in implementation evaluates history in WebAssembly (WASM) memory. When you supply TypeScript values, the standard adapter handles transfers to WASM and releases the resources it allocates. Your app can work independently of the external writer's schedule.

Run `npm run dev --workspace=examples/timeline` from the repository root to open the [timeline demo](../../examples/timeline/). The left map follows the latest positions. The right map shows playback. A Web Worker in the browser simulates the external server.

## Display the position at a given time

Use the map and `points` source from [Place a marker at a point](./points-and-icons.md#place-a-marker-at-a-point). Supply UTC times as Unix timestamps in milliseconds. Start with a point at 16° W at noon and at 16° E ten seconds later.

```ts
const startUtc = Date.UTC(2026, 0, 1, 12);
const endUtc = startUtc + 10_000;
const observations = [-16, 16].map((lng, index) => ({
  kind: 'sample' as const, id: 'vehicle', utcTimeMs: startUtc + index * 10_000,
  endUtcTimeMs: null, segment: 'trip',
  point: { id: 'vehicle', lng, lat: 0, z: 0, attributes: {} },
}));
const track = data.createPointHistory(observations);
const pointView = map.getPointView(points);
const options = { interpolation: { maxGapMs: 10_000 } };
let display = pointView.createTimelineDisplay(track, options);
const showTime = (utcTimeMs: number) => display.seek(utcTimeMs);

const slider = document.createElement('input');
slider.type = 'range';
slider.min = '0';
slider.max = '10000';
slider.step = '1';
slider.value = '5000';
slider.setAttribute('aria-label', 'Milliseconds from start');
slider.oninput = () => showTime(startUtc + Number(slider.value));
canvas.after(slider);
showTime(startUtc + Number(slider.value));
```

The initial time is 12:00:05 UTC. The arrow appears at longitude 0° and moves left or right with the slider. The `maxGapMs` setting limits the interval over which the app allows interpolation. Both observations here belong to the same segment, `'trip'`. Ordinary samples hold the previous value when you omit interpolation.

To read a file in batches, start with `data.beginPointHistory()`, pass each batch to `append()`, and call `finish()` to obtain the finalized history.

## Switch the same slider to external storage

This example simulates a remote source by returning the two observations asynchronously. Implement the time queries and read operation, then pass the source to `data.createPointTimelineProvider()`. This source returns an evaluated list for the latest positions and a window of records around the playhead for historical playback.

```ts
import type { PointTimelineSource } from 'globe-map';

const source: PointTimelineSource = {
  getRange: async () => ({ startUtcTimeMs: startUtc, endUtcTimeMs: endUtc }),
  getLatestTime: async () => endUtc,
  getAdjacentRecordTime: async (time, direction) => {
    const times = [startUtc, endUtc];
    return direction === 'next'
      ? times.find(t => t > time) ?? null
      : times.reverse().find(t => t < time) ?? null;
  },
  read: async ({ time, interest }, signal) => {
    signal.throwIfAborted();
    if (time === null) {
      return {
        kind: 'snapshot', utcTimeMs: endUtc, status: 'ready',
        rows: [{
          point: observations[1].point,
          record: { id: 'vehicle', lifetime: 1,
            observedUtcTimeMs: endUtc, interpolation: null },
        }],
      };
    }
    if (time < startUtc || time > endUtc || interest.time.kind !== 'range') {
      return { kind: 'snapshot', utcTimeMs: time, status: 'out-of-range', rows: [] };
    }
    return {
      kind: 'window', clock: 'event', generation: 1, records: observations,
      range: {
        startUtcTimeMs: Math.max(startUtc, interest.time.startUtcTimeMs),
        endUtcTimeMs: Math.min(endUtc, interest.time.endUtcTimeMs),
      },
    };
  },
};
const remote = data.createPointTimelineProvider(source, { windowMs: 10_000 });
display.release();
display = pointView.createTimelineDisplay(remote, options);
display.subscribe(state => {
  console.log(state.status, state.requestedTime, state.displayedTime);
  if (state.status === 'error') console.error(state.error);
});
showTime(startUtc + Number(slider.value));
```

The slider stays at the same time. The arrow appears in the same place when the read finishes. Switching changes the history used for display. It does not copy observations between stores. Call `display.followLatest()` to follow the latest value in the history. Move the slider to return to a specific time.

`seek()` returns a state immediately. In-memory playback and seeks within a cached window finish synchronously. Use `subscribe()` to receive the result when a remote read completes. Call the returned function to stop notifications.

| State | Display and available actions |
| --- | --- |
| `ready` | The display has committed the selection. Check `count` and `expiredCount`. Use `getSelected(id)` for coordinates, height, the observation time, and the interpolation endpoints. |
| `pending` | The last selection remains visible. The requested time is `requestedTime`, or `null` when following the latest value. The time currently on screen is `displayedTime`. |
| `empty` | No points match the request. |
| `gap` | Records are missing. Interpolation stops at the gap. |
| `out-of-range` | The requested time falls outside recorded coverage. |
| `error` | A read or validation failed. The last selection remains visible. Inspect `error` and retry with `refresh()`. |

## Add a play button and time labels

Use `createTimelineCalculation()` to compute the playhead position. Press the button to play at twice normal speed until the last observation. Press it again to restart from the beginning. Your app requests frames and updates the slider. This example waits for each pending read before seeking to the position that matches the elapsed time.

```ts
import { createTimelineCalculation, createTimelineMarksCalculation } from 'globe-map';

const playback = createTimelineCalculation(data.heightGrids);
const play = document.createElement('button');
play.textContent = 'Play at 2×';
slider.after(play);
let frame = 0;
play.onclick = () => {
  cancelAnimationFrame(frame);
  const anchor = playback.start(startUtc, endUtc, startUtc + Number(slider.value));
  let clock: number | undefined;
  const tick = (now: number) => {
    clock ??= now;
    const { status } = display.getState();
    if (status === 'error') return;
    if (status !== 'pending') {
      const next = playback.advance(anchor.utcTimeMs, clock, now, 2, endUtc);
      slider.value = String(next.utcTimeMs - startUtc);
      showTime(next.utcTimeMs);
      if (!next.playing) return;
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
};
slider.addEventListener('input', () => cancelAnimationFrame(frame));
window.addEventListener('pagehide', () => cancelAnimationFrame(frame));

const marks = createTimelineMarksCalculation(data.heightGrids);
marks.prepare(startUtc, endUtc, 360, [
  { value: startUtc, label: '12:00:00' },
  { value: endUtc, label: '12:00:10' },
], 'Selected');
console.table(marks.layout(startUtc + 5000));
marks.release();
```

The marks example places labels for the endpoints and the selected time on a timeline 360 CSS pixels wide. The result of `layout()` gives each label's time, width, and position. Your app chooses the text and draws the labels.

## Find the previous or next record

Looking for the next record five seconds after the start moves the slider to the second observation at ten seconds. Use `await` to allow for an asynchronous remote query.

```ts
const nextTime = await display.getAdjacentRecordTime(startUtc + 5000, 'next');
if (nextTime !== null) {
  slider.value = String(nextTime - startUtc);
  showTime(nextTime);
}
```

Choose `'previous'` or `'next'`. The search skips records at the specified time and returns `null` when no candidate remains. Use `getRange()` for the extent of the entire retained history and `getLatestTime()` for the latest observation time. A validity period can extend past the last observation.

To query multiple backends, pass the displays to `combinePointTimelines([left, right])`. It combines the candidates from each history for the latest time, adjacent times, and the overall extent. Extents alone cannot establish gaps or the exact intervals that all histories share.

Use `data.createRecordTimeQuery()` to query in-memory histories and schedules together. Pass a list of timestamps or a start, end, and interval to `data.createRecordTimeSchedule()`. Include the result as `{ kind: 'schedule', schedule }` alongside the histories. Use `range` for recorded coverage, `latestTime` for the latest timestamp, `resolveRange` for a display range that includes the selection, and `coverageBins` for the distribution of records at a given width. Call `release()` on both the query and the schedule when finished. See [record time queries](../../globe-map/src/record-time-types.ts).

## Inspect a late observation

`receivedUtcTimeMs` is the receipt time and `eventUtcTimeMs` is the observation time. With `clock: 'event'`, late observations appear at their original times. In this example the observation at five seconds arrives at eleven seconds. Creating a new display automatically closes the previous one on the same point view.

```ts
cancelAnimationFrame(frame);
const budget = data.createPointLiveHistoryBudget(1024 * 1024);
const live = data.createPointLiveHistory({ clock: 'event', retentionMs: 60_000 }, budget);
const receive = (eventMs: number, receiptMs: number, lng: number) => {
  live.accept({
    eventUtcTimeMs: startUtc + eventMs, receivedUtcTimeMs: startUtc + receiptMs,
    points: [{ id: 'vehicle', lng, lat: 0, z: 0, attributes: {},
      observedUtcTimeMs: startUtc + eventMs }],
  });
};
receive(0, 0, -16);
receive(10_000, 10_000, 16);
display = pointView.createTimelineDisplay(live, options);
display.seek(startUtc + 2500);
console.log(display.getSelected('vehicle')?.point.lng);
receive(5000, 11_000, -3);
console.log(display.getSelected('vehicle')?.point.lng);
console.log(await display.getAdjacentRecordTime(startUtc + 2500, 'next'));
display.followLatest();
```

At 2.5 seconds, the longitude changes from 8° W to 9.5° W and the next record changes from ten seconds to five seconds. The latest observation stays at ten seconds. A notification about an insertion or correction causes the display to evaluate the selected time again. A display following the latest value reads that value again.

To freeze confirmed observations, wait for the read to finish and call `display.pin()`. A change notification sets `display.getState().stale` to `true` while pinned. Use `display.unpin()` to apply the changes.

`accept()` takes a complete set of points at one time. Use `acceptBatch()` for additions, updates, and deletions supplied as changes. Your app sets the retention period and memory limit. Choose `clock: 'arrival'` to search by receipt time. The latest values can change while recording is paused.

### End playback

`pointView.followSource()` closes the history display and returns the map to the original `points` source. To close only the display, call `display.release()`. Both operations stop that display's subscriptions and cancel pending reads. Release a shared history after its last user has finished.

```ts
cancelAnimationFrame(frame);
play.remove();
slider.remove();
pointView.followSource();
playback.release();
track.release();
live.release();
budget.release();
```

## Implement an external provider in TypeScript

### Connect to a data source

This independent example uses the [demo's transport client](../../examples/timeline/providers/server-client.ts). Put this function in `examples/timeline/providers/source.ts`. To connect your own source, replace the calls inside each method. Forward `signal` to the transport so that obsolete reads can be canceled.

```ts
import type { PointTimelineSource } from 'globe-map';
import type { DemoServerClient } from './server-client.ts';

export const createSource = (client: DemoServerClient): PointTimelineSource => ({
  getRange: async signal => await client.getRange(signal),
  getLatestTime: async signal => await client.getLatestTime(signal),
  getAdjacentRecordTime: async (time, direction, signal) =>
    await client.getAdjacentRecordTime(time, direction, signal),
  read: async (request, signal) => await client.read(request, signal),
});
```

Connect from an app with a map and point source. The demo's late-arrival example starts at zero milliseconds. Center the map on the area shown when the demo opens to see positions at 2.5 seconds.

```ts
import { createClient } from './providers/server-client.ts';
import { createSource } from './providers/source.ts';

const client = createClient();
const reader = createSource(client);
const provider = data.createPointTimelineProvider(reader, {
  windowMs: 10_000, maxBytes: 1024 * 1024,
});
const past = map.getPointView(points).createTimelineDisplay(provider, {
  interpolation: { maxGapMs: 10_000 },
});
past.seek(2500);
```

### Choose a response format

Return one of the following from `read()`. A `null` value for `request.time` selects the latest observations. The requested area and time span are in `request.interest`. The evaluation policy, including interpolation and maximum age, is in `request.options`.

| Format | What the source supplies | Demo mode |
| --- | --- | --- |
| `PointTimelineSnapshot` | All evaluated points in the requested area at the selected time, with observation details. Include each ID only once. | External / Snapshot |
| `PointTimelineWindow` | Observations sufficient to reconstruct a continuous interval containing the selected time. The adapter interpolates in WASM. | External / Window |

For snapshots, the source handles interpolation and expiry. Distinguish `empty`, `gap`, and `out-of-range` even when the list has no points. Throw an error on transport failure.

Windows suit continuous playback. Set `windowMs` to the total prefetch interval centered on the playhead. Keep each response inside the requested interval. Split windows at gaps, changes to the time basis (`clock`), or changes to the recording generation (`generation`). Return snapshots when following the latest value.

Include the preceding observations for points present at the start of the window, along with timeless points. Preserve deletions, ordering at equal timestamps, and the observations just beyond the end needed for interpolation. For re-registered points, set `lifetimes` to the one-based lifetime of the first sample you supply for each ID. The default is one. Preserve the original continuity group (`segment`), validity end, issue time, and interpolation method.

The adapter retains one window per display. If a history exceeds `maxBytes`, the adapter releases it after display. Use `past.getCacheStats()` for read counts, cache hits, retained bytes, and the capacity of the entire WASM heap.

### Add change notifications

Insert the following after creating `reader` in the connection example. Pass `updating` as the first argument to `createPointTimelineProvider()`. The [demo source](../../examples/timeline/providers/demo-source.ts) uses the same subscription pattern.

```ts
import type { PointTimelineSource } from 'globe-map';

const updating: PointTimelineSource = {
  ...reader,
  subscribe: (interest, listener) => client.subscribe(interest, listener),
  subscribeIndex: listener => client.subscribeIndex(listener),
};
```

`subscribe()` starts the subscription before the first read. Call `listener()` once the changed data is readable. Return a subscription with `setInterest()` to replace its criteria and `release()` to stop delivery. Notify on reconnect to pick up changes missed while disconnected. If the source has no notifications, the app can call `past.refresh()`.

When a change outside the map affects only the latest timestamp or recorded range, use the optional `subscribeIndex()` to announce changes to search results. Apps can subscribe separately with `past.subscribeIndex?.(listener)`.

### Select updates relevant to the map

Tiles are rectangles bounded by lines of latitude and longitude. `getTimelineTiles()` accounts for camera tilt and rotation and covers the visible ground with a margin. Add this code after creating `past` in the connection example.

```ts
import { getTimelineTiles } from 'globe-map';

import { flightId } from './server/simulator.ts';

const updateArea = () => {
  const tiles = getTimelineTiles(map, { maxTiles: 64 });
  past.setInterest({ tiles, trackedIds: [flightId] });
};
updateArea();
const offView = map.on('viewchange', updateArea);
const offIdle = map.on('idle', updateArea);
```

Use `trackedIds` for aircraft visible beyond the ground horizon. Leave the default worldwide subscription in place when you cannot safely limit the area. Changing the area fetches a new selection, so stationary points also appear.

The server notifies subscribers of changes affecting their tiles and time spans. Include exits and paths that cross the area even when both endpoints are outside. Check the paths before and after a correction or deletion. See [how the demo selects recipients](../../examples/timeline/server/subscriptions.ts).

When finished, call `offView()` and `offIdle()` to stop watching the map, then `past.release()` to close the display. Call `client.release()` when no displays use the transport client.

### Implement your own renderer

The [External / Custom example](../../examples/timeline/providers/demo-provider.ts) implements `PointTimelineProvider` directly. Use `createDisplay(target)` to create a `PointTimelineRenderer` for each map. It handles time queries, reads, subscriptions, and any necessary validation or caching.

In `render(request, signal)`, publish exactly one result to `target` with the original request object. Use `target.snapshot()` for an evaluated list and `target.history()` for a finalized history. For a live history, use `target.latest()` for the latest selection or `target.evaluation()` for a historical evaluation. See the [public interfaces](../../globe-map/src/point-timeline-types.ts) and [live history projections](../../globe-map/src/point-live-projection-types.ts).

The view owns the target. Native histories and selections must come from the same `GlobeData`. The target borrows each result only during the synchronous call. Release temporary histories and selections you create in `finally`. Stop subscriptions and communication in the renderer's `release()` method when the display closes.
