# タイムラインを操作する（実験的機能）

> この機能はまだ実験的です。API は予告なく変更される可能性があります。

タイムラインでは地点の最新位置を追うことも、過去の時刻を選んで移動を再生することもできます。履歴の検索、表示、変更通知を引き受けるのがプロバイダーです。履歴の保存先を切り替えても、アプリからの再生操作は同じです。

## 履歴の保存先を選ぶ

地理データを管理する `GlobeData` を共有しても、地点の表示を管理する `PointView` は地図ごとに独立しています。二つの地図で同じ履歴を開き、一方では最新位置を追い、もう一方では過去の観測を調べられます。

```text
地図ごとの表示 PointTimelineDisplay
└─ プロバイダー共通の操作 PointTimelineProvider
   ├─ 組み込みのオンメモリ実装
   ├─ 標準アダプター
   │  └─ TypeScript で外部の記録を渡す PointTimelineSource
   └─ 表示処理も自分で実装する外部プロバイダー
```

| 観測を記録する場所と方法 | 選ぶ実装 |
| --- | --- |
| アプリが手元の観測を一括で登録する | 確定済みのオンメモリ履歴 `PointHistory` |
| アプリが観測を受信しながら記録する | 受信中のオンメモリ履歴 `PointLiveHistory` |
| サーバーが独自に記録し、アプリは表示に必要な分だけ取得する | `PointTimelineSource` と標準アダプター |
| 配信形式に合わせて独自にデコードや補間を行う | `PointTimelineProvider` を直接実装する外部プロバイダー |

組み込み実装は WebAssembly（WASM）のメモリ上で履歴を評価します。外部のデータを TypeScript の値で渡せる場合は、標準アダプターに WASM への転送や解放を任せられます。外部の配信元がいつ観測を記録するかをアプリが知る必要はありません。

[タイムラインのデモ](../../examples/timeline/)はリポジトリのルートで `npm run dev --workspace=examples/timeline` を実行して起動します。左の地図が最新位置、右の地図が再生位置です。外部の配信元はブラウザ内の Web Worker で動く模擬サーバーです。

## 指定時刻の位置を表示する

[地点にマーカーを置く](./points-and-icons.md#地点にマーカーを置く)で作った地図と `points` ソースを使います。日時は UTC（協定世界時）の Unix 時刻をミリ秒で指定してください。まず正午に西経16度、10秒後に東経16度にいた地点の履歴を作ります。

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
slider.setAttribute('aria-label', '開始からの経過時間（ミリ秒）');
slider.oninput = () => showTime(startUtc + Number(slider.value));
canvas.after(slider);
showTime(startUtc + Number(slider.value));
```

最初の表示は12時00分05秒です。矢印は経度0度に現れ、スライダーを動かすと左右に移動します。`maxGapMs` はアプリが補間を許す観測間隔の上限です。この例では同じ区間 `'trip'` に属する二つの観測を結びます。通常のサンプルで補間を省略すると直前の観測値を表示します。

ファイルを分割して読み込むときは `data.beginPointHistory()` で取り込みを始め、各部分を `append()` に渡してください。`finish()` が確定した履歴を返します。

## 同じスライダーで外部の履歴に切り替える

配信元の代わりに先ほどの2件を非同期に返す例です。時刻検索と読み取りを実装し、`data.createPointTimelineProvider()` で標準アダプターに渡します。最新位置には評価済みの地点一覧、過去の表示には再生位置の前後を含む観測記録を使います。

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

スライダーは同じ時刻を指し、取得が終わると同じ位置に矢印が現れます。切り替わるのは表示に使う履歴です。保存先の間で記録をコピーする処理は含みません。`display.followLatest()` を呼ぶと履歴の最新値を追います。スライダーを動かせば指定時刻の表示に戻ります。

`seek()` はその場で状態を返します。オンメモリ履歴と取得済みの区間では評価もその場で完了します。外部からの取得が必要な場合は `subscribe()` で完了を受け取ってください。戻り値の関数を呼ぶと通知が止まります。

| 状態 | 画面とアプリの操作 |
| --- | --- |
| `ready` | 表示が確定しました。`count` は地点数、`expiredCount` は期限が切れた件数です。`getSelected(id)` で座標や高さ、元の観測時刻、補間に使った両端の時刻を調べられます。 |
| `pending` | 取得中は直前の表示を保ちます。`requestedTime` は要求した時刻で、最新追従中は `null` です。`displayedTime` は現在表示している時刻です。 |
| `empty` | 指定条件に該当する地点がありません。 |
| `gap` | 記録に欠落があります。欠落をまたいで補間しません。 |
| `out-of-range` | 指定時刻が記録範囲の外にあります。 |
| `error` | 取得や入力の検証に失敗したため直前の表示を保ちます。`error` を確認し、`refresh()` で再試行できます。 |

## 再生ボタンと時間軸の目盛り

`createTimelineCalculation()` で再生位置を計算します。ボタンを押すと現在位置から2倍速で最後の観測まで再生し、もう一度押すと先頭から再生します。フレームの要求とスライダーの更新はアプリの役割です。この例では取得中に次のシークを重ねず、取得が終わったら経過時間に合う位置へ進みます。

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
], '選択中');
console.table(marks.layout(startUtc + 5000));
marks.release();
```

目盛りの例では幅360 CSS ピクセルの時間軸に両端と選択時刻のラベルを配置します。`layout()` の戻り値は各ラベルの時刻、幅、配置です。ラベルの文字列や描き方はアプリで決められます。

## 前後の記録時刻を検索する

開始から5秒の位置で次の記録を探すと、2件目の観測がある10秒までスライダーが進みます。外部の検索には時間がかかる場合があるので `await` で結果を受け取ります。

```ts
const nextTime = await display.getAdjacentRecordTime(startUtc + 5000, 'next');
if (nextTime !== null) {
  slider.value = String(nextTime - startUtc);
  showTime(nextTime);
}
```

検索方向は `'previous'` と `'next'` から選べます。指定時刻と同じ記録は飛ばし、候補が尽きると `null` を返します。`getRange()` で分かるのは保持している履歴全体の範囲、`getLatestTime()` で分かるのは最新の観測時刻です。観測の有効期限が最後の記録より後なら、両者の終端は異なります。

複数の保存先をまとめて検索するには `combinePointTimelines([left, right])` に各地図の表示を渡します。各履歴の候補から最新時刻、前後の記録時刻、全体を覆う範囲を求められます。範囲の両端だけでは記録の欠落や、全履歴に共通する区間は分かりません。

オンメモリ履歴と配信予定をまとめて調べるときは `data.createRecordTimeQuery()` を使えます。`data.createRecordTimeSchedule()` に日時の一覧または開始・終了・間隔を渡し、戻り値を `{ kind: 'schedule', schedule }` として履歴と一緒に検索します。`range` は記録範囲、`latestTime` は最新時刻、`resolveRange` は選択時刻を含めた表示範囲、`coverageBins` は指定幅で区切った記録の分布を調べる操作です。使い終えたら検索と配信予定の両方で `release()` を呼びます。[記録時刻の検索](../../globe-map/src/record-time-types.ts)

## 後から届いた観測を調べる

`receivedUtcTimeMs` は受信日時、`eventUtcTimeMs` は観測日時です。`clock: 'event'` を選ぶと、遅れて届いた観測も元の日時で参照できます。次の例では5秒時点の観測が11秒時点に届きます。新しい表示を作ると、同じビューで使っていた表示は自動的に閉じます。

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

2.5秒時点の経度は西経8度から西経9.5度に変わり、次の記録は10秒から5秒に変わります。最新の観測は10秒のままです。記録の追加や訂正の通知が届くと、指定時刻の表示は同じ時刻で再評価されます。最新追従中は最新値を読み直します。

表示中の観測結果を固定するには取得の完了後に `display.pin()` を呼びます。固定中に変更通知が届くと `display.getState().stale` が `true` になります。変更を反映するには `display.unpin()` で固定を解除してください。

`accept()` はその時刻の全地点を受け取ります。追加・更新・削除の差分だけが届く場合は `acceptBatch()` を使います。保持期間やメモリの上限はアプリで選べます。受信時刻で調べる場合は `clock: 'arrival'` を指定してください。記録を止めている間も最新値は変わることがあります。

### 再生を終える

`pointView.followSource()` は履歴の表示を閉じ、地図を元の `points` ソースに戻します。表示だけを閉じる場合は `display.release()` です。どちらもその表示の購読や未完了の取得を終了します。共有している履歴は最後の利用者が使い終えてから解放してください。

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

## 外部プロバイダーを TypeScript で作る

### 配信元に接続する

ここからは[デモの通信クライアント](../../examples/timeline/providers/server-client.ts)を使う独立した例です。`examples/timeline/providers/source.ts` に次の関数を置きます。自分の配信元を使う場合は各メソッドの接続先を差し替えてください。取得が不要になったときに中止できるよう、通信処理に `signal` を渡します。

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

地図と地点ソースを用意したアプリから次のように接続します。デモで遅着を試す区間の始まりは0ミリ秒です。デモの初期表示と同じ地域に視点を合わせると、2.5秒時点の地点を確認できます。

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

### 読み取り結果の形式を選ぶ

`read()` は一つの要求に対して次のいずれかを返します。`request.time` が `null` なら最新追従です。`request.interest` は対象地域と時間帯、`request.options` は補間や有効期限などの表示条件です。

| 形式 | 配信元が返すもの | デモでの選択肢 |
| --- | --- | --- |
| `PointTimelineSnapshot` | 指定時刻と対象地域で評価を済ませた全地点と観測情報。各 ID は1回だけ含めます。 | External / Snapshot |
| `PointTimelineWindow` | 指定時刻を含む連続した区間を復元できる観測記録。標準アダプターが WASM で補間します。 | External / Window |

地点一覧を返すときは補間や期限切れを配信元で判定します。地点のない結果でも `empty`、`gap`、`out-of-range` を区別してください。通信に失敗した場合は例外を投げます。

連続再生には区間ごとの取得が向いています。`windowMs` は再生位置を中心に先読みする時間幅です。返す区間は要求範囲内に収め、記録の欠落や時刻の基準（`clock`）、記録を再開した世代（`generation`）の変わり目で区切ります。最新追従には地点一覧を返してください。

区間の先頭で存在する地点については、直前の観測と時刻を持たない地点も含めます。区間内の削除や同時刻の順序、末尾の補間に必要な直後の観測も残してください。削除後に再登録した地点には、最初に渡す観測が何回目の登録かを `lifetimes` で指定します。省略すると1から始まります。移動の連続性を示す `segment`、観測の有効期限、発行時刻、補間方法も元の記録に合わせます。

標準アダプターが表示ごとに保持するのは1区間です。履歴が `maxBytes` の上限を超えた場合は表示後にその区間を解放します。`past.getCacheStats()` で取得回数、再利用回数、保持量、WASM のメモリ全体の容量を確認できます。

### 更新通知を追加する

接続例の `reader` を作った後に次のコードを加え、`createPointTimelineProvider()` の第1引数に `updating` を渡します。[デモの実装](../../examples/timeline/providers/demo-source.ts)も同じ方法で通知を受け取ります。

```ts
import type { PointTimelineSource } from 'globe-map';

const updating: PointTimelineSource = {
  ...reader,
  subscribe: (interest, listener) => client.subscribe(interest, listener),
  subscribeIndex: listener => client.subscribeIndex(listener),
};
```

`subscribe()` は最初の読み取りより先に購読を始めます。配信元は変更後の記録を読み取れるようになってから `listener()` を呼んでください。戻り値の `setInterest()` で購読条件を変更し、`release()` で購読を解除できるようにします。再接続時にも通知すれば切断中の変更を取り込めます。通知のない配信元ではアプリから `past.refresh()` を呼べます。

地図の外で最新時刻や記録範囲だけが変わった場合は、任意の `subscribeIndex()` で検索結果の変更を伝えられます。アプリは `past.subscribeIndex?.(listener)` でこの通知だけを購読できます。

### 地図に関係する更新を選ぶ

地表を緯度と経度で区切った矩形をタイルと呼びます。`getTimelineTiles()` は視点の傾きや回転を考慮し、見えている地表を余白付きで覆うタイルを選びます。接続例で `past` を作った後に次のコードを加えてください。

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

地表の向こう側でも見える航空機は `trackedIds` に ID を指定して追います。安全に地域を絞れない場合は、初期設定の全世界を購読できます。領域を変えると新しい一覧を取得するため、動いていない地点も表示されます。

サーバーは購読中のタイルと時間帯に影響する変更を通知します。地点が領域を出る場合や、両端が領域外でも経路が領域を横切る場合も通知の対象です。訂正や削除では変更の前後で経路を調べます。[配信先を選ぶ例](../../examples/timeline/server/subscriptions.ts)

終了時は `offView()` と `offIdle()` で地図の監視を止め、`past.release()` で表示を閉じます。通信クライアントを使う表示がなくなったら `client.release()` を呼びます。

### 表示処理も自分で実装する

[External / Custom の実装](../../examples/timeline/providers/demo-provider.ts)は `PointTimelineProvider` を直接実装します。`createDisplay(target)` で地図ごとに `PointTimelineRenderer` を作り、時刻検索、取得、購読、必要な検証やキャッシュの管理を引き受けます。

`render(request, signal)` では受け取った要求をそのまま使って描画先 `target` に1回だけ結果を渡します。評価済みの一覧には `target.snapshot()`、確定済みの履歴には `target.history()` を使います。受信中の履歴から選んだ結果を渡す場合は、最新値には `target.latest()`、指定時刻の評価には `target.evaluation()` を使ってください。[公開インターフェイス](../../globe-map/src/point-timeline-types.ts)・[受信中の履歴の表示](../../globe-map/src/point-live-projection-types.ts)

描画先はビューが所有します。WASM 上の履歴や選択結果は同じ `GlobeData` で作ったものに限られます。描画先が結果を借りるのは同期呼び出しの間だけです。自分で作った一時的な履歴や選択結果は `finally` で解放し、表示を閉じるときはレンダラーの `release()` で購読や通信を終了してください。
