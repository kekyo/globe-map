# Work with the timeline (experimental)

Timestamped observations let you select and display a point's past positions. Supply each observation time as a Unix timestamp in milliseconds, using Coordinated Universal Time (UTC). These examples use the `points` source and icon from [Place a marker at a point](./points-and-icons.md#place-a-marker-at-a-point).

> This feature is experimental. The API may change without notice.

## Display the position at a given time

Record a point at 16° W at noon and at 16° E ten seconds later. Create a history with `createPointHistory` and use `map.getPointView(points)` to select the points for this map. Call `createHistoryDisplay()` on that point view to manage the playback position for this map.

```ts
const startUtc = Date.UTC(2026, 0, 1, 12);
const endUtc = startUtc + 10_000;
const track = data.createPointHistory([-16, 16].map((lng, index) => ({
  kind: 'sample', id: 'vehicle', utcTimeMs: startUtc + index * 10_000,
  endUtcTimeMs: null, segment: 'trip',
  point: { id: 'vehicle', lng, lat: 0, z: 0, attributes: {} },
})));
const pointView = map.getPointView(points);
const display = pointView.createHistoryDisplay();
const showTime = (utcTimeMs: number) =>
  display.seek(track, utcTimeMs, { interpolation: { maxGapMs: 10_000 } });

const slider = document.createElement('input');
slider.type = 'range';
slider.min = '0';
slider.max = '10000';
slider.step = '1';
slider.value = '5000';
slider.setAttribute('aria-label', 'Elapsed time in milliseconds');
slider.oninput = () => showTime(startUtc + Number(slider.value));
canvas.after(slider);
showTime(startUtc + Number(slider.value));
```

The initial time is 12:00:05. The arrow appears at 0° longitude and moves left and right as you drag the slider. `maxGapMs` is the largest gap between observations that permits interpolation. Here, the two observations belong to the same segment, `'trip'`, so the arrow moves between them. If you omit interpolation for regular samples, the map shows the most recent observation at or before the selected time.

Another map created from the same `data` keeps showing the current position when you call `seek` on this map. Select the same history on the other map to compare two times side by side. Call `pointView.followSource()` to return this map to the latest position.

## Add a play button and timeline marks

Use `createTimelineCalculation` to calculate the playback position. This example plays at twice normal speed from the displayed position and stops at the last observation. Press the button again at the end to restart from the beginning. Your app requests animation frames and updates the slider.

```ts
import { createTimelineCalculation, createTimelineMarksCalculation } from 'globe-map';

const playback = createTimelineCalculation(data.heightGrids);
const play = document.createElement('button');
play.textContent = 'Play at 2× speed';
slider.after(play);
let frame = 0;
play.onclick = () => {
  cancelAnimationFrame(frame);
  const anchor = playback.start(startUtc, endUtc, startUtc + Number(slider.value));
  const clock = performance.now();
  const tick = (now: number) => {
    const next = playback.advance(anchor.utcTimeMs, clock, now, 2, endUtc);
    slider.value = String(next.utcTimeMs - startUtc);
    showTime(next.utcTimeMs);
    if (next.playing) frame = requestAnimationFrame(tick);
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

The timeline example places labels for both endpoints and the selected time across a width of 360 CSS pixels. `layout` returns the time, width, and placement of each label. Your app chooses the text and how to draw the labels. When removing the history display, stop playback and call `display.release()`, `track.release()`, and `playback.release()`.

## Inspect observations that arrive late

Use `createPointLiveHistory` to build a history as observations arrive. `receivedUtcTimeMs` is the time the data arrived, and `eventUtcTimeMs` is the time it represents. With `clock: 'event'`, you can look up delayed observations at their original times. In this example, the observation from the 5-second mark arrives at the 11-second mark.

```ts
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
receive(5000, 11_000, -3);
const atFive = live.selectAt(startUtc + 5000, null);
console.log(atFive.read(0, 1)[0]?.point.lng);
atFive.release();
live.release();
budget.release();
```

The console prints `-3`, the longitude of 3° W from the delayed observation. `accept` takes all points for a given time. If you receive only additions, updates, and deletions, use `acceptBatch`. Choose the retention period and memory limit based on how much history your app needs.

## Jump to the next record

Use `createRecordTimeQuery` for a “Next record” button. Run the code below in the slider example before releasing `track`. Searching for the next record from the 5-second mark advances the slider to the second observation, 10 seconds after the start.

```ts
const query = data.createRecordTimeQuery();
const nextTime = query.adjacentRecordTime(
  [{ kind: 'history', history: track }], startUtc + 5000, 'next',
);
if (nextTime !== null) {
  slider.value = String(nextTime - startUtc);
  showTime(nextTime);
}
query.release();
```

Choose `'previous'` or `'next'` for the search direction. The query skips records at the exact time you specify and returns `null` when there are no more candidates. To include scheduled data releases, pass a list of timestamps or a start time, end time, and interval to `data.createRecordTimeSchedule`. Include the result as `{ kind: 'schedule', schedule }` alongside the history in your query and call `schedule.release()` when you're done.

To combine several histories on one timeline, use `range` on the same query object to find the time span and `latestTime` to find the most recent timestamp. Use `coverageBins` to show which parts of the timeline contain records at a given display width.

To read a history from a file in chunks, call `data.beginPointHistory()`, pass each chunk to `append` in order, and finalize the history with `finish()`. Use `pointView.createLiveProjection()` to display observations selected from an incoming history and `pointView.followSource()` to return to the original source. See [Record time queries](../../globe-map/src/record-time-types.ts) and [Display a live history](../../globe-map/src/point-live-projection-types.ts).
