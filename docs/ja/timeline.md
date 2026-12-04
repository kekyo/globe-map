# Experimental: タイムラインを操作する

地点の観測記録に時刻があると、過去の位置を選んで表示できます。観測日時には UTC（協定世界時）の Unix 時刻をミリ秒で渡します。以下は「地点にマーカーを置く」で作った `points` ソースとアイコンを使います。[マーカーの準備](./points-and-icons.md#地点にマーカーを置く)

> 注意: この機能はまだ実験的です。APIは予告なく変更される可能性があります。

## 指定時刻の位置を表示する

12時に西経 16 度、10 秒後に東経 16 度にいた地点を登録します。`createPointHistory` で履歴を作り、`map.getPointView(points)` でその地図に表示する地点を選びます。そこから作る `createHistoryDisplay()` は、この地図の再生位置を管理します。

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
slider.setAttribute('aria-label', '開始からの経過時間（ミリ秒）');
slider.oninput = () => showTime(startUtc + Number(slider.value));
canvas.after(slider);
showTime(startUtc + Number(slider.value));
```

最初の表示は12時00分05秒です。矢印は経度 0 度に現れ、スライダーを動かすと左右に移動します。`maxGapMs` は補間を許す観測間隔の上限です。この例では同じ区間 `'trip'` に属する二つの観測を結びます。通常のサンプルで補間を省略した場合は直前の観測値を表示します。

同じ `data` から作った別の地図は、この地図で `seek` を呼んでも現在位置を表示し続けます。別の地図でも同じ履歴を選べば、二つの時刻を並べて表示できます。`pointView.followSource()` を呼ぶと、この地図も最新の位置に戻ります。

## 再生ボタンと時間軸の目盛り

`createTimelineCalculation` で再生位置を計算します。次の例は表示中の位置から2倍速で再生し、最後の観測で止まります。最後まで進んだ後に押すと先頭から再生します。フレームの要求とスライダーの更新はアプリが行います。

```ts
import { createTimelineCalculation, createTimelineMarksCalculation } from 'globe-map';

const playback = createTimelineCalculation(data.heightGrids);
const play = document.createElement('button');
play.textContent = '2倍速で再生';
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
], '選択中');
console.table(marks.layout(startUtc + 5000));
marks.release();
```

目盛りの例では幅 360 CSS ピクセルの時間軸に、両端と選択時刻のラベルを配置します。`layout` は各ラベルの時刻、幅、配置を返します。表示する文字列やラベルの描画方法はアプリで決められます。履歴の表示を取り外す際は再生を止め、`display.release()`、`track.release()`、`playback.release()` で解放します。

## 後から届いた観測を調べる

観測を受け取りながら履歴を蓄積する場合は `createPointLiveHistory` を使います。`receivedUtcTimeMs` は受け取った日時、`eventUtcTimeMs` はデータが表す日時です。`clock: 'event'` を選ぶと、遅れて到着したデータも元の日時で参照できます。以下では5秒時点の観測が11秒時点に到着します。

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

コンソールには後から届いた西経 3 度の値 `-3` が出ます。`accept` はその時刻の全地点を受け取ります。追加・更新・削除の差分だけが届くデータには `acceptBatch` を使います。保持期間やメモリの上限はアプリが必要とする履歴の長さに合わせて選びます。

## 次の記録時刻に進む

「次の記録」ボタンには `createRecordTimeQuery` を使えます。上のスライダーの例で、`track` の解放前に次のコードを実行してください。開始から 5 秒の位置で次の記録を探すと、2件目の観測がある 10 秒までスライダーが進みます。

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

検索方向は `'previous'` と `'next'` から選べます。指定した時刻と同じ記録は飛ばし、候補が尽きると `null` を返します。配信予定の時刻も候補に含めたい場合は、`data.createRecordTimeSchedule` に日時の一覧、または開始・終了・間隔を渡します。その戻り値を `{ kind: 'schedule', schedule }` として履歴と一緒に検索でき、使い終えたら `schedule.release()` で解放できます。

複数の履歴を一本の時間軸にまとめるには、同じ検索オブジェクトの `range` で記録範囲を、`latestTime` で最新時刻を調べます。指定した表示幅に記録の有無を描き分ける場合は `coverageBins` が使えます。

記録をファイルから少しずつ読むときは、`data.beginPointHistory()` の `append` に順に渡し、`finish()` で履歴を確定します。受信中の履歴から選んだ観測を地図に表示する場合は `pointView.createLiveProjection()`、元のソースの表示に戻るには `pointView.followSource()` を使います。[記録時刻の検索](../../globe-map/src/record-time-types.ts)・[受信中の履歴の表示](../../globe-map/src/point-live-projection-types.ts)
