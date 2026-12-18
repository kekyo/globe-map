# 公開 API 概要

初めて地図を作る場合は、チュートリアルで地球儀を表示し、地図にピンと線を重ねるところまで試せます。すでに地図がある場合は、次の表から操作したい対象を選んでください。[チュートリアル](./tutorial.md)

## データと表示の関係

`createGlobeData()` が返す `GlobeData` に、地図タイルの配信元や地点の座標を「ソース」として登録します。`data.createGlobeMap(canvas, options)` が返す `GlobeMap` は、一枚のキャンバスに対応する「ビュー」です。ビューに「レイヤー」を追加すると、どのソースをどのように描くかが決まります。同じソースを、あるビューでは線、別のビューでは塗りつぶしとして描くこともできます。

| したいこと | 呼び出す API | 使い方 |
| --- | --- | --- |
| 地図を開く前に配信レイヤーを調べる | `readMvtMetadata` | [タイルの設定](./sources-and-layers.md) |
| 標高タイルを視点に合わせて読み込む | `map.createTerrainProvider` | [地形と高さ](./terrain-and-heights.md) |
| GeoJSON の点、線、面を取り込む | `convertGeoJson`、`source.replaceGeometry` | [ベクター](./vector-layers.md) |
| 地物を絞り込み、線をつなぐ | `setFeatureFilter`、`getDisplayedFeatureIds`、`getJoinedLines` | [配信タイル内の地物](./sources-and-layers.md) |
| アイコンや地名を選ぶ | `map.setSymbolLayout`、`map.pickSymbol` | [地点とアイコン](./points-and-icons.md) |
| 建物の高さと選択色を変える | `setBuildingMode`、`getBuildingScale`、`setBuildingHighlight` | [建物](./sources-and-layers.md) |
| 描画回数と GPU の処理時間を調べる | 計測用ビューの `startGpuMeasurement`、`resources` | [描画設定と計測](./rendering.md) |
| 地図タイルを重ねて出典を表示する | `data.addSource`、`map.addLayer`、`map.getAttributions` | [ソースとレイヤー](./sources-and-layers.md) |
| 地点の座標や属性を更新し、アイコンを変える | 地点ソースの `updateMany`、`observePoint`、アイコンレイヤーの `setFeatureStyles` | [地点とアイコン](./points-and-icons.md) |
| 道路や建物を描き、クリックで属性を読む | ベクターソースの `replaceFeatures`、レイヤーの `pickExtrusion`、タイル地図の `pickBuilding` | [自分で用意した地物](./vector-layers.md)・[配信タイル内の地物](./sources-and-layers.md#読み込んだ地物の属性を調べる) |
| 視点を動かし、画面上の位置と経緯度を対応付ける | `map.setView`、`map.project`、`map.unproject`、`map.pickSurface` | [視点と操作](./view-and-controls.md) |
| 位置や表示の変化に時間をかける | 更新値の `interpolation`、地点ソースの `getPointState` | [補間](./interpolation.md) |
| 標高を読み、地表や地点に高さを与える | `heightGridSamplesFromRows`、`data.heightGrids`、`data.registerTerrain`、`map.setHeightScene` | [地形と高さ](./terrain-and-heights.md) |
| 観測を記録して指定時刻の状態を表示する | `data.createPointHistory`、`data.createPointLiveHistory`、`map.getPointView`、`data.createRecordTimeQuery` | [履歴とタイムライン](./timeline.md) |
| 光源、星空、画質を選ぶ | `map.setLighting`、`map.setStars`、`map.setQuality`、`map.getRenderingInfo` | [描画設定と計測](./rendering.md) |

登録済みのソースは `data.getSources()` で列挙し、ID が分かっていれば `data.getSource(id)` で取得できます。`map.getLayers()` はそのビューのレイヤーを下から上の順に返し、`map.getLayer(id)` は一つのレイヤーを返します。地図を閉じるときは `map.release()` を呼び、共有したすべてのビューを使い終えたら `data.release()` でデータも解放します。

## 画面の変化を受け取る

`map.on(イベント名, 関数)` で通知を受け取れます。視点に連動する UI には `viewchange`、フレームが描かれるたびに行う処理には `render`、表示範囲のリクエストが落ち着いてから行う処理には `idle` を使います。タイル取得などの失敗は `error`、WebGL コンテキストの喪失と復元は `contextlost` と `contextrestored` で分かります。

レイヤー一覧の変更は `layerschange` で受け取れます。出典欄には `map.getAttributions()` の現在値を表示し、`attributionschange` が届いたら読み直します。この通知は、レイヤーの切り替えやタイルの配信設定（TileJSON）の読み込みで、表示中の出典が変わったときに届きます。共有データのソースの変更は `data.on('sourceschange', ...)` で受け取ります。`on` が返した関数を呼ぶと購読を解除できます。

`observeLayers()` や `observeAttributions()` は、現在値を読む `getSnapshot()` と変更を購読する `subscribe()` を返します。次の例はレイヤー一覧を最初に一度表示し、順番や構成が変わったときだけ更新します。

```ts
const layers = map.observeLayers();
const showLayers = () => console.log(layers.getSnapshot().map(layer => layer.id));
showLayers();
const stop = layers.subscribe(showLayers);
// 一覧を閉じるときに stop() を呼ぶ。
```

## インポート先

| インポート先 | 主な公開 API |
| --- | --- |
| `globe-map` | 地理データを作る `createGlobeData`、高さの格子や再生時刻を扱う関数、`GlobeMap` や `PointInput` などの TypeScript 型。[公開定義](../../globe-map/src/index.ts) |
| `globe-map/controls` | `attachPointerControls` でドラッグ、ホイール、タッチ操作を有効にします。`PointerControlsOptions` の `touch` でページのスクロール、回転の開始角度、タップの通知を設定できます。[ポインター操作](./view-and-controls.md#ポインターで操作する) |
| `globe-map/react` | `GlobeDataProvider`、`GlobeView` とフックを使ってデータを共有し、React の部品から地図を操作できます。[React で地図を表示する](./react.md) |
| `globe-map/benchmark` | `createBenchmark` で同じ描画条件を再現できます。アプリ自身の地図を計測する場合は `createObservedGlobeData` を使います。[描画を計測する](./rendering.md#同じ条件で描画を計測する) |
