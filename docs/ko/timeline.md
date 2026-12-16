# 타임라인 사용하기(실험적 기능)

> 이 기능은 아직 실험적입니다. API는 예고 없이 변경될 수 있습니다.

타임라인에서는 지점의 최신 위치를 추적하거나 과거의 시간을 선택하여 이동을 재생할 수도 있습니다. 기록의 검색, 표시, 변경 알림을 담당하는 것이 프로바이더입니다. 기록의 저장소를 변경해도 앱에서의 재생 조작은 동일합니다.

## 기록의 저장소를 선택합니다

지리 데이터를 관리하는 `GlobeData`를 공유하더라도 지점의 표시를 관리하는 `PointView`는 지도마다 독립적입니다. 두 개의 지도에서 동일한 기록을 열고, 한쪽에서는 최신 위치를 추적하고 다른 쪽에서는 과거의 관측을 조사할 수 있습니다.

```text
지도별 표시 PointTimelineDisplay
└─ 제공자 공통 작업 PointTimelineProvider
   ├─ 내장 온메모리 구현
   ├─ 표준 어댑터
   │  └─ TypeScript를 사용한 외부 기록 전달 PointTimelineSource
   └─ 표시 처리도 직접 구현하는 외부 제공자
```

| 관측을 기록할 위치와 방법 | 선택할 구현 |
| --- | --- |
| 앱이 로컬 관측을 일괄 등록 | 확정된 온메모리 기록 `PointHistory` |
| 앱이 관측을 수신하며 기록 | 수신 중인 온메모리 기록 `PointLiveHistory` |
| 서버가 자체적으로 기록하며, 앱은 표시에 필요한 부분만 가져옵니다. | `PointTimelineSource`와 표준 어댑터 |
| 배포 형식에 따라 자체적으로 디코딩 또는 보간을 수행합니다. | `PointTimelineProvider`를 직접 구현하는 외부 프로바이더 |

내장 구현은 WebAssembly (WASM) 메모리 위에서 역사를 평가합니다. 외부 데이터를 TypeScript 값으로 전달할 수 있는 경우, 표준 어댑터가 WASM으로의 전송 및 해제를 담당합니다. 외부 배포원이 언제 관측을 기록하는지 앱이 알아야 할 필요는 없습니다.

[타임라인 데모](../../examples/timeline/)는 리포지토리의 루트에서 `npm run dev --workspace=examples/timeline`를 실행하여 시작합니다. 왼쪽 지도는 최신 위치, 오른쪽 지도는 재생 위치입니다. 외부 배포원은 브라우저 내 Web Worker에서 작동하는 모의 서버입니다.

## 지정된 시점의 위치를 표시합니다

[지점에 마커 배치](./points-and-icons.md#지점에-마커-놓기)로 만든 지도와 `points` 소스를 사용합니다. 날짜와 시간은 UTC(협정 세계시)의 Unix 시간을 밀리초 단위로 지정하세요. 먼저 정오에 서경 16도, 10초 후 동경 16도에 있던 지점의 이력을 만듭니다.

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
slider.setAttribute('aria-label', '시작부터 경과한 시간 (밀리초)');
slider.oninput = () => showTime(startUtc + Number(slider.value));
canvas.after(slider);
showTime(startUtc + Number(slider.value));
```

초기 표시는 12 시 00 분 05초입니다. 화살표는 경도 0도에 나타나며, 슬라이더를 움직이면 좌우로 이동합니다. `maxGapMs`는 앱이 보간을 허용하는 관측 간격의 상한입니다. 이 예에서는 동일한 구간 `'trip'`에 속하는 두 관측을 연결합니다. 일반적인 샘플에서 보간을 생략하면 직전 관측 값을 표시합니다.

파일을 분할하여 읽을 때는 `data.beginPointHistory()`로 읽기를 시작하고, 각 부분을 `append()`에 전달하세요. `finish()`가 확정된 역사를 반환합니다.

## 동일한 슬라이더로 외부 역사를 전환합니다

이전 두 항목을 비동기적으로 반환하는 예시입니다. 시간 검색과 읽기를 구현하여 `data.createPointTimelineProvider()`를 통해 표준 어댑터에 전달합니다. 최신 위치에는 평가된 지점 목록을, 과거 표시에는 재생 위치의 앞뒤를 포함한 관측 기록을 사용합니다.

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

슬라이더는 동일한 시점을 가리키며, 가져오기가 완료되면 동일한 위치에 화살표가 나타납니다. 전환되는 것은 표시에 사용되는 기록입니다. 저장 위치 간에 기록을 복사하는 처리는 포함하지 않습니다. `display.followLatest()`를 호출하면 기록의 최신 값을 따릅니다. 슬라이더를 움직이면 지정된 시점의 표시로 돌아갑니다.

`seek()`은 현재 위치에서 상태를 반환합니다. 온메모리 히스토리와 이미 획득된 구간에서는 평가도 즉시 완료됩니다. 외부에서 획득이 필요한 경우 `subscribe()`를 통해 완료를 받으십시오. 반환된 함수를 호출하면 알림이 중지됩니다.

| 상태 | 화면 및 앱 조작 |
| --- | --- |
| `ready` | 표시가 확정되었습니다. `count`는 지점 수, `expiredCount`는 만료된 수입니다. `getSelected(id)`를 통해 좌표나 높이, 원래 관측 시간, 보간에 사용된 양쪽 끝 시간을 확인할 수 있습니다. |
| `pending` | 데이터를 가져오는 동안에는 이전 표시를 유지합니다. `requestedTime`은 요청한 시점으로, 최신 추종 중에는 `null` 입니다. `displayedTime`은 현재 표시 중인 시점입니다. |
| `empty` | 지정 조건에 해당하는 지점이 없습니다. |
| `gap` | 기록에 결손이 있습니다. 결손을 건너뛰어 보간하지 않습니다. |
| `out-of-range` | 지정 시점이 기록 범위를 벗어납니다. |
| `error` | 취득 또는 입력 검증에 실패하여 이전 표시를 유지합니다. `error`를 확인하고, `refresh()`로 재시도할 수 있습니다. |

## 재생 버튼과 시간축 눈금

`createTimelineCalculation()` 함수를 사용하여 재생 위치를 계산합니다. 버튼을 누르면 현재 위치에서 2배 속도로 마지막 관측까지 재생되며, 다시 누르면 처음부터 재생합니다. 프레임 요청과 슬라이더 업데이트는 애플리케이션의 역할입니다. 이 예시에서는 다음 시크를 겹치지 않고 가져오며, 가져오기가 완료되면 경과 시간에 맞는 위치로 이동합니다.

```ts
import { createTimelineCalculation, createTimelineMarksCalculation } from 'globe-map';

const playback = createTimelineCalculation(data.heightGrids);
const play = document.createElement('button');
play.textContent = '2배 속도로 재생';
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
], '선택 중');
console.table(marks.layout(startUtc + 5000));
marks.release();
```

눈금의 예에서는 너비 360 CSS 픽셀의 시간축에 양쪽 끝과 선택 시점의 라벨을 배치합니다. `layout()`의 반환값은 각 라벨의 시점, 너비, 배치입니다. 라벨의 문자열과 렌더링 방식은 애플리케이션에서 결정합니다.

## 이전과 이후의 기록 시점을 검색합니다

시작부터 5초 후의 위치에서 다음 기록을 찾으면, 슬라이더는 2번째 관측이 있는 10초까지 진행됩니다. 외부 검색에는 시간이 걸릴 수 있으므로 `await`를 사용하여 결과를 받습니다.

```ts
const nextTime = await display.getAdjacentRecordTime(startUtc + 5000, 'next');
if (nextTime !== null) {
  slider.value = String(nextTime - startUtc);
  showTime(nextTime);
}
```

검색 방향은 `'previous'`와 `'next'`에서 선택할 수 있습니다. 지정된 시간과 동일한 기록은 건너뛰며, 후보가 모두 소진되면 `null`을 반환합니다. `getRange()`로 알 수 있는 것은 유지하고 있는 전체 기록의 범위이고, `getLatestTime()`로 알 수 있는 것은 최신 관측 시간입니다. 관측의 유효 기간이 마지막 기록보다 늦다면, 두 시간의 끝은 다릅니다.

여러 저장소를 한 번에 검색하려면 `combinePointTimelines([left, right])` 함수에 각 지도의 뷰를 전달합니다. 각 기록의 후보에서 최신 시간, 앞뒤 기록 시간, 전체를 덮는 범위를 구할 수 있습니다. 범위의 양쪽 끝만으로는 기록의 누락이나 모든 기록에 공통된 구간을 알 수 없습니다.

온메모리 히스토리와 배포 일정을 함께 조회할 때는 `data.createRecordTimeQuery()`를 사용할 수 있습니다. `data.createRecordTimeSchedule()`에 날짜와 시간의 목록 또는 시작/종료/간격을 전달하고, 반환값을 `{ kind: 'schedule', schedule }`로 하여 히스토리와 함께 검색합니다. `range`는 기록 범위, `latestTime`은 최신 시간, `resolveRange`는 선택된 시간을 포함한 표시 범위, `coverageBins`는 지정된 폭으로 구분된 기록의 분포를 확인하는 작업입니다. 사용이 끝나면 검색과 배포 일정 모두에서 `release()`를 호출합니다. [기록 시간 검색](../../globe-map/src/record-time-types.ts)

## 후에 도착한 관측을 조사합니다

`receivedUtcTimeMs`는 수신 시각이고 `eventUtcTimeMs`는 관측 시각입니다. `clock: 'event'`를 선택하면 늦게 도착한 관측도 원래 관측 시각으로 조회할 수 있습니다. 다음 예제에서는 5초 시점의 관측이 11초 시점에 도착합니다. 새 타임라인 표시를 만들면 같은 뷰에서 사용하던 이전 표시가 자동으로 닫힙니다.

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

2.5초 시점의 경도는 서경 8도에서 서경 9.5도로 바뀌고, 다음 기록은 10초에서 5초로 바뀝니다. 최신 관측은 10초로 그대로입니다. 기록 추가나 수정 통지가 도착하면, 지정 시점의 표시는 동일한 시점으로 재평가됩니다. 최신 추종 중에는 최신 값을 다시 읽습니다.

관측 결과를 고정하려면 `display.pin()`을 호출합니다. 고정 중 변경 알림이 오면 `display.getState().stale`이 `true`가 됩니다. 변경을 반영하려면 `display.unpin()`으로 고정을 해제하세요.

`accept()`는 해당 시점의 모든 지점을 받습니다. 추가·변경·삭제 차이만 오는 경우 `acceptBatch()`를 사용합니다. 유지 기간이나 메모리 상한은 앱에서 선택할 수 있습니다. 수신 시점으로 조회하려면 `clock: 'arrival'`을 지정하세요. 기록을 멈추는 동안에도 최신 값은 바뀔 수 있습니다.

### 재생을 종료합니다

`pointView.followSource()`는 히스토리 표시를 닫고 지도를 원래 `points` 소스로 되돌립니다. 표시만 닫고 싶다면 `display.release()`를 사용하세요. 둘 다 해당 표시의 구독 및 미완료 항목의 취소를 종료합니다. 공유 중인 히스트리는 마지막 사용자가 사용이 끝난 후 해제해 주세요.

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

## TypeScript로 외부 제공자를 만듭니다

### 배포처에 연결합니다

이제부터는 [데모 통신 클라이언트](../../examples/timeline/providers/server-client.ts) 를 사용하는 독립적인 예제입니다. 다음 함수를 `examples/timeline/providers/source.ts`에 배치합니다. 자신의 소스를 사용할 경우 각 메서드의 연결 대상은 교체하십시오. 더 이상 필요하지 않을 때 중단할 수 있도록 통신 처리에 `signal`을 전달합니다.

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

지도와 지점 소스를 준비한 앱에서 다음과 같이 연결합니다. 데모에서 지연 도착을 테스트하는 구간의 시작은 0밀리초입니다. 데모를 처음 열었을 때 표시되는 지역에 지도를 맞추면 2.5초 시점의 위치를 확인할 수 있습니다.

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

### 읽기 결과의 형식을 선택합니다

`read()`는 하나의 요청에 대해 다음 중 하나를 반환합니다. `request.time`이 `null` 이면 최신 추종입니다. `request.interest`는 대상 지역과 시간대이며, `request.options`는 보간이나 유효기간 등의 표시 조건입니다.

| 형식 | 배포원이 반환하는 것 | 데모에서의 선택지 |
| --- | --- | --- |
| `PointTimelineSnapshot` | 지정 시간과 대상 지역으로 평가를 완료한 모든 지점과 관측 정보입니다. 각 ID는 한 번만 포함됩니다. | External / Snapshot |
| `PointTimelineWindow` | 지정 시간을 포함하는 연속된 구간을 복원할 수 있는 관측 기록입니다. 표준 어댑터가 WASM으로 보간합니다. | External / Window |

지점 목록을 반환할 때는 보간이나 만료 여부를 소스에서 판단합니다. 지점이 없는 결과라도 `empty`, `gap`, `out-of-range`를 구별해야 합니다. 통신에 실패한 경우 예외를 던집니다.

연속 재생에는 구간별 취득이 적합합니다. `windowMs`는 재생 위치를 중심으로 선취할 시간 폭입니다. 반환하는 구간은 요청 범위 내에 포함되도록 하며, 기록의 결손이나 시간 기준 (`clock`), 기록을 재개한 세대 (`generation`) 의 변경 지점에서 구분합니다. 최신 추종에는 지점 목록을 반환하세요.

구간 시작 시점에 존재하는 지점의 직전 관측과 시각 정보가 없는 지점도 포함합니다. 구간 내 삭제 기록과 같은 시각의 관측 순서, 구간 끝에서 보간하는 데 필요한 직후 관측도 유지하세요. 삭제 후 다시 등록한 지점은 처음 전달하는 관측이 몇 번째 등록에 속하는지 `lifetimes`로 지정합니다. 생략하면 1부터 시작합니다. 이동의 연속성을 나타내는 `segment`, 관측의 유효 기한, 발행 시각, 보간 방식도 원래 기록에 맞춥니다.

표준 어댑터는 각 뷰마다 1개 구간만 유지합니다. 히스토리가 `maxBytes`의 상한을 초과하면 표시 후 해당 구간을 해제합니다. `past.getCacheStats()`를 통해 호출 횟수, 재사용 횟수, 유지량, WASM의 전체 메모리 용량을 확인할 수 있습니다.

### 업데이트 알림을 추가합니다

연결 예시의 `reader`를 만든 다음 다음 코드를 추가하고, `createPointTimelineProvider()`의 첫 번째 인수에 `updating`을 전달합니다. [데모의 구현](../../examples/timeline/providers/demo-source.ts)도 동일한 방법으로 알림을 받습니다.

```ts
import type { PointTimelineSource } from 'globe-map';

const updating: PointTimelineSource = {
  ...reader,
  subscribe: (interest, listener) => client.subscribe(interest, listener),
  subscribeIndex: listener => client.subscribeIndex(listener),
};
```

`subscribe()`는 첫 번째 읽기보다 먼저 구독을 시작합니다. 배포원은 변경된 기록을 읽을 수 있게 된 후 `listener()`를 호출해 주세요. 반환값인 `setInterest()`를 통해 구독 조건을 변경하고, `release()`를 통해 구독을 해제할 수 있도록 합니다. 재연결 시에도 통지를 하면 연결 중의 변경사항을 포함할 수 있습니다. 통지가 없는 배포원에서는 앱에서 `past.refresh()`를 호출할 수 있습니다.

지도 외부에서 최신 시간이나 기록 범위만 변경된 경우, 임의의 `subscribeIndex()`를 통해 검색 결과의 변경을 알릴 수 있습니다. 앱은 `past.subscribeIndex?.(listener)`를 사용하여이 알림만 구독할 수 있습니다.

### 지도와 관련된 업데이트를 선택합니다

지표면을 위도와 경도로 나눈 사각형을 타일이라고 합니다. `getTimelineTiles()`는 시점의 기울기와 회전을 고려하여 보이는 지표면을 여백을 포함하여 덮는 타일을 선택합니다. `past`를 만든 후 다음 코드를 추가하세요.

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

`trackedIds`에 ID를 지정하여 지구본 반대편에서도 보이는 항공기를 추적합니다. 지역을 안전하게 제한할 수 없는 경우, 초기 설정의 전 세계를 구독할 수 있습니다. 영역을 변경하면 새로운 목록을 가져오므로 움직이지 않은 지점도 표시됩니다.

서버는 구독 중인 타일과 시간대에 영향을 주는 변경 사항을 알립니다. 지점이 영역을 벗어나거나 양 끝점이 모두 영역 밖에 있어도 경로가 영역을 가로지르면 알림을 보냅니다. 수정이나 삭제가 발생하면 변경 전후의 경로를 모두 확인합니다. [알림을 받을 대상 선택 예제](../../examples/timeline/server/subscriptions.ts)

종료 시 `offView()`와 `offIdle()`을 사용하여 지도의 감시를 중지하고, `past.release()`를 사용하여 표시를 닫습니다. 통신 클라이언트를 사용하는 표시가 사라지면 `client.release()`를 호출합니다.

### 표시 처리도 직접 구현합니다

[External / Custom의 구현](../../examples/timeline/providers/demo-provider.ts)은 `PointTimelineProvider`를 직접 구현합니다. `createDisplay(target)`를 사용하여 각 지도마다 `PointTimelineRenderer`를 생성하고, 시간 검색, 취득, 구독, 필요한 검증 및 캐시 관리를 담당합니다.

`render(request, signal)` 메서드는 받은 요청을 그대로 사용하여 렌더링 대상 `target`에 한 번만 결과를 전달합니다. 평가된 목록에는 `target.snapshot()`을, 확정된 기록에는 `target.history()`를 사용합니다. 수신 중인 기록에서 선택한 결과를 전달할 경우, 최신 값에는 `target.latest()`를, 지정된 시점의 평가에는 `target.evaluation()`을 사용하세요. [공개 인터페이스](../../globe-map/src/point-timeline-types.ts) · [수신 중인 기록 표시](../../globe-map/src/point-live-projection-types.ts)

렌더링 대상은 뷰가 소유합니다. WASM 상의 이력 또는 선택 결과는 동일한 `GlobeData`로 생성된 것만 가능합니다. 렌더링 대상이 결과를 빌리는 것은 동기 호출 기간 동안뿐입니다. 직접 생성한 일시적인 이력이나 선택 결과는 `finally`에서 해제하고, 표시를 닫을 때는 렌더러의 `release()`로 구독 및 통신을 종료하세요.
