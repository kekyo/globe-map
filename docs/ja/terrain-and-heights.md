# 地形の起伏と地点の高さ

標高の格子を `data.registerTerrain(...)` で登録し、その戻り値を `map.setTerrain(...)` に渡すと、タイルが地形の起伏に沿って描かれます。地点のアイコンは基準面から測った高さ、地表の上、地表から指定した距離のいずれにも置けます。

## 標高の格子で丘を作る

「地点にマーカーを置く」までを実行した `main.ts` に追加してください。この例では南北・東西に5点ずつ標高を与え、中央に高さ 2,400 m の丘を作ります。地表を斜め上から見るため、カメラを丘の南に置きます。[マーカーの準備](./points-and-icons.md#地点にマーカーを置く)

```ts
import { heightGridSamplesFromRows } from 'globe-map';

map.getLayer('square-fill')?.setState({ visible: false });
map.setGroundColor('#88a873');
map.setView({ lng: 0, lat: -0.123, z: 7600, bearing: 0, pitch: 60 });
map.setLighting({ mode: 'fixed', directionToLight: [-1, 0.45, 0.38], ambient: 0.16, softness: 0.12 });
const hill = data.registerTerrain({
  sourceId: 'example', id: 'hill', revision: '1',
  verticalReference: 'sphere', unit: 'meters', tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  bounds: { west: -0.08, north: 0.08, east: 0.08, south: -0.08 },
  ...heightGridSamplesFromRows([
    [0,    0,    0,    0, 0],
    [0,  400,  850,  400, 0],
    [0, 1000, 2400, 1000, 0],
    [0,  400,  850,  400, 0],
    [0,    0,    0,    0, 0],
  ]),
});
map.setTerrain(hill);
```

同じ丘を複数のビューに表示するときは、それぞれの `setTerrain(hill)` に同じ登録を渡します。最後のビューで選択した後は `hill.release()` で登録を解放できます。選択済みのビューは引き続き標高を参照できます。

`heightGridSamplesFromRows()` には北から南へ一行ずつ、各行では西から東へ標高を並べます。各行の長さをそろえると、行と列の数から格子の大きさが決まります。標高 0 m は `0`、欠測は `null` と書きます。`sampleLocation: 'nodes'` では指定範囲の四辺に外側の格子点が載ります。

`verticalReference` は高さを測る基準面の名前です。例の `'sphere'` は地球儀の基準球面で、地図を作るときの既定値です。格子を渡す前に標高を地図と同じ基準のメートル値にそろえてください。

## アイコンを地表に合わせる

丘を横切る白い線を地表に描き、矢印の下端を地点の高さに合わせます。左の矢印は基準面から 3,300 m、中央は山頂の地表、右はその地点の地表から 900 m 上に表示されます。

```ts
const transect = data.addSource({ id: 'transect', type: 'vector' });
transect.replaceFeatures([{
  id: 'crossing',
  geometry: { type: 'line', vertices: [-0.08, -0.04, 0, 0.04, 0.08].map(lng => ({ lng, lat: 0 })) },
}]);
map.addLayer({ id: 'profile', type: 'line', source: transect, paint: { color: '#f7e9bc', width: 2 } }, 'markers');
icons.setStyle({ anchor: [0.5, 1] });
points.replace([
  { id: 'absolute', lng: -0.025, lat: 0, z: 3300, placement: { mode: 'absolute' } },
  { id: 'ground',   lng:  0,     lat: 0, z: 0,    placement: { mode: 'clamp-to-terrain' } },
  { id: 'above',    lng:  0.025, lat: 0, z: 900,  placement: { mode: 'relative-to-terrain' } },
]);

const stopHeight = map.on('render', () => {
  const height = map.getPointView(points).getPointHeight('above');
  if (height?.status === 'resolved') {
    console.log(height.inputMeters, height.position?.z);
    stopHeight();
  }
});
```

![白い線は丘の斜面に沿っている。中央の矢印は山頂の線に接し、左右の矢印は線より高い位置にある。](../../images/terrain-heights.png)

コンソールの最初の値は入力した 900 m、次の値は地表の高さを足した表示位置の高さです。`clamp-to-terrain` は入力の `z` にかかわらず描画中の地表に置きます。`map.pickSurface` で指した地点の地表高を調べられます。元の球面に戻すときは `map.setTerrain(null)` を呼びます。[クリックした地点を調べる](./view-and-controls.md#クリックした地点を調べる)

## 標高をタイルから読み込む

広い範囲の標高を扱う場合は `map.createTerrainProvider(...)` に配信範囲とタイルの取得方法を指定します。視点が動くと、地図は必要なタイルを選び直して地形を更新します。[OSM サンプル](../../examples/osm/mountain-terrain.ts) では選んだ山の周辺を先に読み込みます。標高は Terrarium 形式の PNG の各画素に記録されています。[使用している標高データ](../../examples/osm/data/README_ja.md)

次の例では同じサーバーの `/terrain/` からタイルを取得します。`z` はズーム、`x` は西から数えた列、`y` は北から数えた行です。`minimumMeters` と `maximumMeters` には、まだ読み込んでいない範囲も含めて補正前の標高の下限と上限を指定します。

```ts
const terrain = map.createTerrainProvider({
  sourceId: 'mountains',
  tilingScheme: 'web-mercator',
  tileSize: 256,
  sampleLocation: 'cell-centers',
  minZoom: 0,
  maxZoom: 8,
  bounds: { west: -180, east: 180, north: 85.05, south: -85.05 },
  minimumMeters: -12000,
  maximumMeters: 10000,
  verticalReference: 'sphere',
  encoding: 'terrarium',
  load: async ({ z, x, y }, signal) => {
    const response = await fetch(`/terrain/${z}/${x}/${y}.png`, { signal });
    if (response.status === 204 || response.status === 404) return null;
    if (!response.ok) throw new Error(`Elevation HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  },
});
const stop = terrain.observeState().subscribe(() => {
  const { loading, ready, noData, failed, error } = terrain.getState();
  console.log({ loading, ready, noData, failed, error });
});
```

不要になった通信を中止できるように、`load` が受け取る `signal` を `fetch` に渡します。データがないときは `null` を返し、通信に失敗したときは例外を投げます。`noData` には全画素が欠測のタイルも含まれます。

通信に失敗した場合は `terrain.retry()` で現在の範囲を再取得できます。その間も地図は読み込み済みの標高を使います。取得結果を地図に渡す段階で失敗した場合は、同じ結果をもう一度渡します。タイルの枚数やメモリの上限に合わせて範囲や解像度を調整したときは `terrain.getState().limited` が `true` になります。

`encoding` には `terrain-rgb`、`gsi-png`、`gsi-txt` も指定できます。入力の基準面 `verticalReference` が地図と異なる場合は、下で説明する補正モデルを `correction: { model, toReference: 'sphere' }` のように指定します。`toReference` は地図の基準面です。地図は高さを補正してから隣り合うタイルの境界を補います。

通知を止めるには `stop()`、地形を解除するには `terrain.release()` を呼びます。別の地形を選んだときや地図を閉じたときも取得は終了します。タイルを自分で選ぶ場合は `map.getSurfaceTileRequests(...)`、登録済みの地形の標高範囲も考慮する場合は `map.getTerrainTileRequests(...)` を使えます。

`data.heightGrids` には、取得した PNG を読み込む `createPng`、標高のテキストや JSON を読む `createTxt`、`createJson` があります。格子を同じ基準にそろえたり、隣接するタイルの境界を補ったりしてから `registerTerrain` で地図に渡せます。ダウンロードの要求や再試行もタイル単位で管理するには、`createAcquisition` で取得状況を保持し、`map.updateTerrainAcquisition` で必要なタイルを更新します。ネットワーク通信はアプリが担当します。[格子の公開型](../../globe-map/src/height-grid-factory-types.ts)

キャンバスを作る前に格子を準備するには、`createHeightGridFactory()` で作ったファクトリを `createGlobeData({ heightGridFactory: factory })` に渡します。同じメモリ上で作業の単位ごとに格子を解放したいときは `createHeightGridScope(factory)` を使えます。

## 高さの基準が異なるデータを重ねる

地点が表す高さと、ビューが地表を描く基準面が異なる場合は、`data.registerHeightCorrection(...)` で補正を登録します。地点の `placement.reference` と `placement.correctionId` に入力の基準面と補正の ID を指定し、`map.setHeightCorrections([...])` でそのビューに補正を適用します。補正用の格子を使うと、地点の経緯度に応じた差分がメートル単位で加わります。

補正用の格子にも `heightGridSamplesFromRows()` を使えます。`data.heightGrids.createModel(geometry)` で補正モデルを作る場合は、返されたビルダーの `writeRows(rows)` に同じ形式で補正値を渡します。周囲にも格子点を持つモデルでは、指定した余白（`halo`）を含めて各行を用意してください。

基準面、地形、補正をまとめて切り替えるには `map.setHeightScene({ verticalReference, terrain, corrections })` を使います。表示時の高さを確認するときは、`map.getPointView(points).getPointHeight(id)` の `status` が `'resolved'` になってから `position` を読みます。元データの値や単位、基準面を地図に渡す前に確かめるには `validatePointHeight`、単位をそろえて表示可能か判定するには `evaluatePointHeight` が使えます。[高さと配置の公開型](../../globe-map/src/height.ts)
