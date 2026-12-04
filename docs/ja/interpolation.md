# 地点の移動を補間する

位置を更新する間隔が長いと、アイコンは次の座標へ飛びます。補間時間を指定すると、その間に表示する位置を計算してアイコンを滑らかに動かせます。指定した座標まで移動する `feedback` と、前回からの移動量を使って次の位置まで予測する `feedforward` を選べます。

## 二つの矢印を動かす

「地点にマーカーを置く」までの `points` と `icons` を使います。次の例を追加すると、上下の矢印が同じ経度から同時に動きます。ボタンで何度でも再生できます。[マーカーの準備](./points-and-icons.md#地点にマーカーを置く)

```ts
const moveMarkers = () => {
  points.replace([
    { id: 'arrival', lng: -16, lat: 6, z: 0 },
    { id: 'prediction', lng: -16, lat: -6, z: 0 },
  ]);
  const startMs = performance.now();
  points.updateMany([
    { id: 'arrival', lng: { value: 0, interpolation: { mode: 'feedback', durationMs: 1600 } } },
    { id: 'prediction', lng: { value: 0, interpolation: { mode: 'feedforward', durationMs: 1600 } } },
  ], startMs);
};

const replay = document.createElement('button');
replay.textContent = 'もう一度動かす';
replay.onclick = moveMarkers;
canvas.after(replay);
moveMarkers();
```

前回の入力が西経 16 度、今回の入力が経度 0 度なので、東へ 16 度移動したことになります。上の矢印は今回の入力で止まり、下の矢印は同じ移動量をもう一度足した東経 16 度で止まります。両方とも 1,600 ミリ秒の直線的な補間です。

![二つの矢印が西経16度から東に動く。上の矢印は経度0度で止まり、下の矢印は東経16度まで進む。](../../images/interpolation.webp)

| 矢印 | 開始時 | 800 ミリ秒後 | 1,600 ミリ秒後 |
| --- | --- | --- | --- |
| 上（`feedback`） | 西経 16 度 | 西経 8 度 | 0 度 |
| 下（`feedforward`） | 西経 16 度 | 0 度 | 東経 16 度 |

## 更新時刻と補間の設定

`updateMany` の第2引数は `performance.now()` と同じ時計で測ったミリ秒です。省略すると現在の時刻を使います。途中で次の座標を渡すと、その時点の表示位置から新しい終点へ向かいます。

同じ地点の同じ項目に数値だけを渡すと、前の補間設定を引き継ぎます。次の例では上の矢印の補間を解除し、ただちに西経 8 度に移します。表示中の座標は `getPointState` の `current` で確認できます。

```ts
points.update({ id: 'arrival', lng: { value: -8, interpolation: null } });
console.log(points.getPointState('arrival')?.current.lng);
```

カメラの高度やレイヤーの不透明度にも同じ形式を使えます。たとえば `icons.setState({ opacity: { value: 0.5, interpolation: { mode: 'feedback', durationMs: 500 } } })` で、矢印が半秒かけて半透明になります。観測日時を指定して過去の位置を表示する方法は履歴のガイドで扱います。[タイムラインを操作する](./timeline.md)

## 球面上の経路を選ぶ

長距離の移動では、経度と緯度を別々に補間する方法と、二地点を通る大円に沿って動かす方法が選べます。大円とは地球の中心を通る平面で球面を切ったときの円です。以下は `arrival` の経度と緯度を `horizontal` で一組にし、短い側の大円弧に沿って移動させる例です。

```ts
points.update({
  id: 'arrival',
  horizontal: {
    path: 'great-circle', value: { lng: 25, lat: 35 },
    interpolation: { mode: 'feedback', durationMs: 2400, easing: { type: 'sine', mode: 'in-out' } },
  },
});
```

`easing` は移動中の速度の変化を指定します。ここでは始点と終点の近くでゆっくり動きます。`horizontal` で更新するときは同じ更新の `lng` と `lat` を省きます。高さ `z` は独立して更新できます。途中で高さを加えたい場合は、`z` の補間設定に `path: { type: 'arc', height: 1000 }` のように、軌道の中ほどで加える高さをメートルで指定します。
