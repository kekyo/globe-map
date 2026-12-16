# 操作时间轴（实验性功能）

> 此功能仍处于实验阶段，API 可能会在不通知的情况下发生变更。

时间轴可用于追踪地点的最新位置，或选择过去的时间点回放移动过程。负责处理历史记录的检索、显示及变更通知的是提供者。即使切换历史记录存储位置，来自应用程序的回放操作依然保持一致。

## 选择历史记录存储位置

共享用于管理地理数据的 `GlobeData` 后，用于管理地点显示的 `PointView` 仍按地图独立存在。可在两张地图中打开同一历史记录，一张地图追踪最新位置，另一张地图则查询历史观测数据。

```text
按地图显示 PointTimelineDisplay
└─ 通用于所有提供方的操作 PointTimelineProvider
   ├─ 内置的内存实现
   ├─ 标准适配器
   │  └─ 通过 TypeScript 传递外部记录 PointTimelineSource
   └─ 自行实现显示处理的外部提供方
```

| 记录观测的位置与方法 | 选择实现方式 |
| --- | --- |
| 应用程序批量注册本地观测 | 已确定的内存历史 `PointHistory` |
| 应用程序在接收观测的同时进行记录 | 接收中的内存历史 `PointLiveHistory` |
| 服务器自行记录，应用程序仅获取显示所需的部分 | `PointTimelineSource` 与标准适配器 |
| 根据分发格式自行进行解码或插值 | 直接实现 `PointTimelineProvider` 的外部提供者 |

内置实现在 WebAssembly（WASM）内存上评估历史记录。如果外部数据可以以 TypeScript 值传递，则标准适配器可负责向 WASM 的传输与释放。应用程序无需知晓外部数据提供方何时记录观测。

[时间线演示](../../examples/timeline/) 通过在仓库根目录执行 `npm run dev --workspace=examples/timeline` 来启动。左侧地图显示最新位置，右侧地图显示播放位置。外部数据源由浏览器内的 Web Worker 模拟服务器处理。

## 显示指定时刻的位置

使用 [在地点放置标记](./points-and-icons.md#在点位上放置标记) 创建的地图和 `points` 数据源。请指定 UTC（协调世界时）的 Unix 时间，单位为毫秒。首先创建一个地点的历史记录：该地点在正午时位于西经 16 度，10 秒后位于东经 16 度。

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
slider.setAttribute('aria-label', '从开始起经过的时间（毫秒）');
slider.oninput = () => showTime(startUtc + Number(slider.value));
canvas.after(slider);
showTime(startUtc + Number(slider.value));
```

初始显示时间为 12 时 00 分 05 秒。箭头出现在经度 0 度处，拖动滑块可左右移动。`maxGapMs` 是应用程序允许进行插值的观测间隔上限。本例中连接属于同一区间 `'trip'` 的两个观测。在常规样本中省略插值将显示前一个观测值。

分割文件读取时，请使用 `data.beginPointHistory()` 开始导入，并将各部分传递给 `append()`。`finish()` 返回已确定的历史记录。

## 使用同一滑块切换至外部历史记录

这是一个示例，用前两个异步返回项替代了数据提供方。实现了时间搜索和读取，并通过 `data.createPointTimelineProvider()` 将其传递给标准适配器。最新位置使用已评估的点位列表，过去的显示则使用包含播放位置前后观测记录的记录。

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

滑块指向同一时刻，获取完成后箭头出现在同一位置。切换的是用于显示的记录。不包含在保存位置之间复制记录的处理。调用 `display.followLatest()` 可跟踪记录的最新值。移动滑块即可返回到指定时刻的显示。

`seek()` 会就地返回状态。对于内存中的历史记录和已获取的区间，评估也会就地完成。如果需要从外部获取，请使用 `subscribe()` 接收完成通知。调用返回的函数将停止通知。

| 状态 | 屏幕与应用程序操作 |
| --- | --- |
| `ready` | 显示已确定。`count` 为点位数量，`expiredCount` 为过期数量。可通过 `getSelected(id)` 查询坐标、高度、原始观测时间以及插值所使用的两端时间。 |
| `pending` | 获取期间保持上一帧显示。`requestedTime` 为请求时刻，在最新追踪时为 `null`。`displayedTime` 为当前显示时刻。 |
| `empty` | 未找到符合指定条件的点位。 |
| `gap` | 记录存在缺失。不跨越缺失进行插值。 |
| `out-of-range` | 指定时刻不在记录范围内。 |
| `error` | 因获取或输入验证失败，保持上一帧显示。请检查 `error`，可通过 `refresh()` 重试。 |

## 播放按钮与时间轴刻度

`createTimelineCalculation()` 计算播放位置。点击按钮将从当前位置以 2 倍速播放至最后观测点，再次点击则从头开始播放。帧请求和滑块更新由应用负责。本例中，在获取过程中不叠加下一次跳转，获取完成后跳转至与经过时间相符的位置。

```ts
import { createTimelineCalculation, createTimelineMarksCalculation } from 'globe-map';

const playback = createTimelineCalculation(data.heightGrids);
const play = document.createElement('button');
play.textContent = '以 2 倍速播放';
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
], '选中中');
console.table(marks.layout(startUtc + 5000));
marks.release();
```

刻度示例中，在宽度为 360 CSS 像素的时间轴上配置两端和选中时刻的标注。`layout()` 的返回值是各标注的时刻、宽度和布局。标注的字符串和绘制方式由应用决定。

## 搜索前后记录时刻

从开始位置搜索 5 秒后的位置，滑杆将推进到第 2 个观测点所在的 10 秒处。由于外部搜索可能需要时间，因此使用 `await` 接收结果。

```ts
const nextTime = await display.getAdjacentRecordTime(startUtc + 5000, 'next');
if (nextTime !== null) {
  slider.value = String(nextTime - startUtc);
  showTime(nextTime);
}
```

搜索方向可从 `'previous'` 和 `'next'` 中选择。会跳过与指定时刻相同的记录，当候选项耗尽时返回 `null`。通过 `getRange()` 可知当前保持的整个历史范围，通过 `getLatestTime()` 可知最新观测时刻。若观测的有效期限晚于最后记录，则两者的终点将不同。

若要同时搜索多个保存目的地，请将各地图的视图传递给 `combinePointTimelines([left, right])`。该方法可从各历史记录的候选项中计算出最新时间、前后记录时间以及覆盖整体的范围。仅凭范围的两端无法判断记录是否存在缺失，也无法确定所有历史记录共有的区间。

查询内存历史记录和分发计划时，可使用 `data.createRecordTimeQuery()`。向 `data.createRecordTimeSchedule()` 传入日期时间列表或开始/结束/间隔参数，并将返回值 `{ kind: 'schedule', schedule }` 与历史记录一同进行搜索。`range` 为记录范围，`latestTime` 为最新时刻，`resolveRange` 为包含所选时刻的显示范围，`coverageBins` 为按指定宽度划分记录分布的查询操作。使用完毕后，同时调用搜索和分发计划的 `release()` 方法。[记录时刻的查询](../../globe-map/src/record-time-types.ts)

## 查询后续到达的观测

`receivedUtcTimeMs` 是接收时间，`eventUtcTimeMs` 是观测时间。选择 `clock: 'event'` 后，即使观测数据延迟到达，也可以按原始观测时间查询。下面的示例中，第 5 秒的观测数据在第 11 秒到达。创建新的时间轴显示对象时，同一视图原先使用的显示对象会自动关闭。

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

2.5 秒时刻的经度由西经 8 度变为西经 9.5 度，后续记录的时间由 10 秒变为 5 秒。最新观测仍为 10 秒。收到记录追加或更正的通知后，指定时刻的显示将按同一时刻重新评估。在最新追踪期间，会重新读取最新值。

要固定观测结果，请在获取完成后调用 `display.pin()`。固定期间若收到变更通知，`display.getState().stale` 将变为 `true`。要反映变更，请使用 `display.unpin()` 解除固定。

`accept()` 接收该时刻的所有点位。若仅收到增删改的差分，请使用 `acceptBatch()`。保持时长和内存上限可由应用自行设定。若需按接收时间查询，请指定 `clock: 'arrival'`。即使停止记录，最新值仍可能发生变化。

### 结束播放

`pointView.followSource()` 会关闭历史显示，并将地图恢复到原始的 `points` 数据源。如果只想关闭显示，请使用 `display.release()`。两者都会结束对该显示的订阅和未完成获取。共享的历史应在最后使用者使用完毕后释放。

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

## 用 TypeScript 创建外部提供者

### 连接到数据提供方

接下来是一个使用 [演示通信客户端](../../examples/timeline/providers/server-client.ts) 的独立示例。将以下函数放入 `examples/timeline/providers/source.ts`。如果您使用自己的数据源，请替换各方法的连接目标。传递 `signal` 以便在不再需要获取时中止通信处理。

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

从已准备地图和地点源的应用程序按以下方式连接。演示中用于测试延迟的区间起始时间为 0 毫秒。将地图中心移到演示打开时显示的区域，即可查看各点在 2.5 秒时的位置。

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

### 选择读取结果的格式

`read()` 会针对每个请求返回下列结果之一。若 `request.time` 为 `null`，则持续跟踪最新状态。`request.interest` 指定目标区域和时间段，`request.options` 指定插值、有效期等显示条件。

| 格式 | 数据提供方返回内容 | 演示中的选项 |
| --- | --- | --- |
| `PointTimelineSnapshot` | 针对指定时刻与目标区域已评估的所有点位与观测信息。每个 ID 仅包含一次。 | External / Snapshot |
| `PointTimelineWindow` | 可恢复包含指定时刻的连续区间的观测记录。标准适配器使用 WASM 进行插值。 | External / Window |

返回地点列表时，由发布端判断是否进行插值或处理过期数据。即使结果为无地点，也需区分 `empty`、`gap`、`out-of-range`。通信失败时抛出异常。

连续播放适合按区间获取。`windowMs` 是以播放位置为中心的先读时间范围。返回的区间应包含在请求范围内，并在记录缺失处、时间基准（`clock`）变更处以及记录重新开始的世代（`generation`）切换处进行分割。如需最新跟随，请返回地点列表。

对于区间开始时已存在的点位，请包含区间开始前最近的一次观测，也要包含没有时间戳的点位。保留区间内的删除记录、同一时刻的观测顺序，以及在区间末尾插值所需的下一次观测。如果某个点位曾被删除后重新注册，请用 `lifetimes` 指定传入的第一条观测对应该点位的第几次注册。省略时从 1 开始。表示移动连续性的 `segment`、观测有效期、发布时间和插值方式也应与原始记录一致。

标准适配器为每个视图保留一个区间。当历史记录超过 `maxBytes` 上限时，在渲染后释放该区间。可通过 `past.getCacheStats()` 获取访问次数、复用次数、保留量以及 WASM 内存总容量。

### 添加更新通知

在创建连接示例的 `reader` 之后，添加以下代码，并将 `updating` 传递给 `createPointTimelineProvider()` 的第一个参数。[演示的实现](../../examples/timeline/providers/demo-source.ts)也采用相同方式接收通知。

```ts
import type { PointTimelineSource } from 'globe-map';

const updating: PointTimelineSource = {
  ...reader,
  subscribe: (interest, listener) => client.subscribe(interest, listener),
  subscribeIndex: listener => client.subscribeIndex(listener),
};
```

`subscribe()` 应在首次读取之前开始订阅。发布源应在能够读取变更后的记录后调用 `listener()`。通过返回值中的 `setInterest()` 修改订阅条件，并通过 `release()` 取消订阅，以便在重新连接时也能捕获断开期间的变更。对于不提供通知的发布源，可从应用程序中调用 `past.refresh()`。

如果仅在地图外部更新了最新时间和记录范围，可以通过任意 `subscribeIndex()` 接收搜索结果变更的通知。应用程序可以仅订阅此通知，使用 `past.subscribeIndex?.(listener)`。

### 选择与地图相关的更新

用经纬线将地表划分成的矩形区域称为瓦片。`getTimelineTiles()` 会考虑视角的倾斜和旋转，选取足以覆盖可见地表并留有余量的瓦片。在连接示例中创建 `past` 后，添加以下代码。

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

即使在地表另一侧也能看到的航空机会通过指定 `trackedIds` 进行追踪。如果无法安全地限定区域，可以订阅初始设置的全球范围。当区域发生变化时，会获取新的列表，因此即使静止的点位也会被显示。

服务器会通知订阅中的瓦片和时段内的变更。当点位离开区域，或路径两端虽在区域外但路径穿越区域时，也属于通知范围。在更正或删除时，会检查变更前后的路径。[选择分发目标的示例](../../examples/timeline/server/subscriptions.ts)

结束时应使用 `offView()` 和 `offIdle()` 停止地图监控，并使用 `past.release()` 关闭显示。当不再使用通信客户端的显示时，调用 `client.release()`。

### 自行实现显示逻辑

[External / Custom 示例](../../examples/timeline/providers/demo-provider.ts) 直接实现了 `PointTimelineProvider`。它通过 `createDisplay(target)` 为每张地图创建一个 `PointTimelineRenderer`，负责时间查询、数据获取、订阅以及必要的验证和缓存管理。

`render(request, signal)` 方法将接收到的请求直接用于向渲染目标 `target` 传递一次结果。对于已评估的列表，请使用 `target.snapshot()`；对于已确定的历史记录，请使用 `target.history()`。若要从接收中的历史记录中选择结果传递，请使用 `target.latest()` 获取最新值，或使用 `target.evaluation()` 获取指定时刻的评估结果。[公开接口](../../globe-map/src/point-timeline-types.ts) · [显示接收中的历史记录](../../globe-map/src/point-live-projection-types.ts)

渲染目标由视图拥有。WASM 上的历史记录和选择结果仅限于使用相同 `GlobeData` 创建的对象。渲染目标仅借用结果，且仅限于同步调用期间。自行创建的临时历史记录和选择结果应在 `finally` 中释放，并在关闭显示时通过渲染器的 `release()` 终止订阅和通信。
