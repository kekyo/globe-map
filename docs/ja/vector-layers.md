# 道路と建物を描く

線と面を描くには、地物の ID と属性、頂点、頂点を結ぶ順序を `vector` ソースに渡します。同じソースを `line` レイヤーで参照すれば道路を、`fill` レイヤーで参照すれば建物の敷地や外壁を描けます。

## 道路と建物を重ねる

チュートリアルで赤道上に四角形を描いた `main.ts` の末尾に次の例を追加します。四角形を隠し、道路と建物を斜め上から見ます。[地球儀に四角形を描く](./tutorial.md#地球儀に四角形を描く)

```ts
import type { VectorFeatureInput } from 'globe-map';

map.getLayer('square-fill')?.setState({ visible: false });
map.setView({ lng: 0, lat: -0.010, z: 1600, bearing: 0, pitch: 35 });
const district = data.addSource({ id: 'district', type: 'vector' });
const features: VectorFeatureInput[] = [
  {
    id: 'tower', properties: { height: 220 },
    geometry: {
      type: 'polygon',
      outer: [
        { lng: -0.001, lat: -0.001 }, { lng:  0.001, lat: -0.001 },
        { lng:  0.001, lat:  0.001 }, { lng: -0.001, lat:  0.001 },
      ],
    },
  },
  {
    id: 'street',
    geometry: {
      type: 'line',
      vertices: [{ lng: -0.008, lat: -0.002 }, { lng: 0.008, lat: -0.002 }],
    },
  },
];
district.replaceFeatures(features);
const buildings = map.addLayer({
  id: 'buildings', type: 'fill', source: district,
  extrusion: { heightProperty: 'height' },
  paint: { color: '#ff9858' },
});
map.addLayer({
  id: 'streets', type: 'line', source: district,
  paint: { lines: 'lines', width: 4, color: '#fff1a3', dash: [3, 2] },
});
```

`replaceFeatures()` に道路や建物を一件ずつ並べると、ソースの地物全体をその一覧で置き換えます。各地物には一意の `id` を付けます。`properties` は省略できます。頂点には経度 `lng` と緯度 `lat` を度で指定し、高さが分かる場合は `z` をメートルで指定します。

![オレンジ色の建物を斜め上から見た画面。建物の手前を黄色の破線が横切る。](../../images/road-and-building.png)

建物の外周は `outer` に一周分の頂点を順に並べます。外周は自動で閉じます。中庭をくり抜くには、同じ多角形の `holes` に中庭ごとの頂点列を渡します。一つの地物に複数の線や面がある場合は `geometry` にそれらの配列を指定できます。

`paint.lines` に `'lines'` を指定すると道路だけを線で描きます。建物の `heightProperty` には高さ（メートル）を持つ属性名を渡します。`extrusion` を省略すると平面の塗りつぶしになります。

## 指した建物を調べる

`pickExtrusion` にキャンバス上の位置を CSS ピクセルで渡すと、そこに見えている建物の ID を取得できます。該当する建物がない位置では `undefined` が返ります。次の例では建物をクリックするとコンソールに高さが表示されます。

```ts
canvas.addEventListener('click', (event) => {
  const rect = canvas.getBoundingClientRect();
  const id = buildings.pickExtrusion({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  if (id !== undefined) console.log(id, district.getFeatureProperties(id)?.height);
});
```

## 建物の色や高さを変える

上の例で作った `buildings` に次の二行を追加すると、建物の色が青に変わり、`tower` の屋根が 220 m から 330 m に上がります。

```ts
buildings.setPaint({ color: '#629ed1' });
buildings.setFeatureExtrusionScale('tower', 1.5);
```

高さの倍率は、レイヤー全体に対しては `setExtrusionScale`、個別の建物には `setFeatureExtrusionScale` で指定できます。両方を使うと倍率は掛け合わされます。`clearFeatureExtrusionScale('tower')` で個別の倍率を解除できます。地物の `height` 属性には元の値が残るので、クリックすれば引き続き 220 m と表示されます。

## 地物の形状や属性を読み出す

`district.getFeatureIds(offset, limit)` は登録順に ID を返します。属性だけを読む場合は `getFeatureProperties(id)`、頂点と経路も必要な場合は `getFeature(id)` を使います。形状を読み出さずに件数や更新状況だけを確認するには `getGeometryState()` が使えます。

地物をすべて消すには `district.replaceFeatures([])` を呼びます。アイコン用の地点も同時に置き換える場合は、第2引数に地点の一覧を渡します。各地物の `pointIds` には対応する地点の ID を並べます。第2引数を省略すると現在の地点を引き継ぎます。地物の ID が重複するなど、入力に誤りがあれば更新前の地物と地点が残ります。

## GeoJSON の地点と線と面をまとめて描く

GeoJSON は地点や線、面の座標と属性を JSON で表す形式です。`convertGeoJson` に読み込み済みの形状、地物（`Feature`）、地物の一覧（`FeatureCollection`）のいずれかを渡すと、地図を作る前でも変換結果を確認できます。次の例では上の `district` に道路と停留所を登録します。停留所の表示には同じソースを参照する [アイコンレイヤー](./points-and-icons.md) を使います。

```ts
import { convertGeoJson } from 'globe-map';

const controller = new AbortController();
const result = await convertGeoJson({
  type: 'Feature',
  id: 'main',
  properties: { name: 'Main Street' },
  geometry: {
    type: 'GeometryCollection',
    geometries: [
      { type: 'LineString', coordinates: [[-0.008, -0.002], [0.008, -0.002]] },
      { type: 'Point', coordinates: [0, -0.002] },
    ],
  },
}, controller.signal);
district.replaceGeometry(result.data, result.points);
```

座標は経度、緯度の順に度で指定し、高さがあれば3番目にメートルで指定します。高さを省いた地点は地表に沿います。面の最初の頂点列は外周、残りは中庭などの穴です。各頂点列の末尾には先頭と同じ座標を置いてください。

地物の ID は数値の `7` と文字列の `'7'` を区別します。ID がない地物には他と重ならない ID が付きます。`district.getFeature('main')` で元の属性、線や面、所属する地点の ID を取得できます。値が文字列、数値、真偽値、`null` の属性は地点にも付きます。

形状をまとめた `GeometryCollection` の中や複数の点、線、面の中での位置は、0から数えた添字を外側から順に並べた `component` で分かります。線や面では `result.data.paths`、地点では `result.points` と同じ順に並ぶ `result.pointComponents` を参照します。上の例で停留所の `component` は `[1]` です。空の形状や `null` の件数は `result.ignored` に入ります。

大きな入力の変換は `controller.abort()` で中止できます。変換中に入力を変更しないでください。変換を中止した場合や座標の誤り、ID の重複がある場合は、更新前の地物と地点が残ります。

## 地区や座標列をまとめて更新する

地区ごとにデータを用意する場合は、グループ名と地物の一覧を組にして登録できます。上の例で用意した `features` を中心街として登録するには、次のように書きます。

```ts
const center = { group: 'center', features };
district.replaceGeometryParts([center]);
```

更新時には表示する地区をすべて渡します。変更のない地区には前回と同じオブジェクトを渡すと、登録済みの形状を再利用できます。地物を変更した地区には新しいオブジェクトを渡してください。色や線幅は `setGroupPaints()` でグループ名ごとに指定できます。

すでに座標列が手元にある場合は `replaceGeometry({ features, paths, coordinates })` に直接渡せます。`coordinates` は経度・緯度・高さを順に並べた `Float64Array` で、高さの省略は `NaN` で表します。`paths` の各項目には地物の添字 `feature`、線・外周・穴の区分 `kind`、頂点単位の開始位置 `start` と個数 `count` を指定します。外周と穴は先頭の頂点を末尾にも入れて閉じます。投影済みのタイル座標を渡すときもこの形式を使います。[座標列とタイル座標の公開型](../../globe-map/src/vector-types.ts)

保存した描画設定を読み込む際は、`globe-map` の `validateVectorPaint` で値を検査できます。
