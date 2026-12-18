# ラスタータイルとベクタータイルを使用する

地図を一定の範囲に区切って配信する単位を「タイル」と呼びます。globe-map で使えるタイルには次の二種類があります。

![tiling](../../images/tiling.png)

- ラスタータイルは描画済みの地図画像です。画像を地表に貼るだけで配信元と同じ地図を表示できます。配色を変えるには別の画像が必要です。
- ベクタータイルには地物の形状と属性が入っています。ブラウザで描画する際に道路の線幅や色、地名の文字サイズなどを選べます。

座標を特定する `XYZ` 形式とは、西から東へ増える列番号 `x`、北から南へ増える行番号 `y`、ズームレベルを示す `z` で各タイルを指定します。

> タイルの `z` はズームレベル、カメラの `view.z` はメートル単位の高度です。

## ラスタータイルを表示する

この章では、チュートリアルで赤道上に四角形を描いたところから始めます。まず、四角形の下に4色のラスタータイルを重ねます。サンプルの PNG を Vite アプリの `public/tiles/0/0/0.png` に保存してください。ブラウザからは `/tiles/0/0/0.png` で読めます。[地球儀に四角形を描く](./tutorial.md#地球儀に四角形を描く)・[サンプル画像（4色のタイル）](../../globe-map/tests/fixtures/public/tiles/0/0/0.png)

`main.ts` の末尾に次のコードを追加します。`raster-xyz` ソースにはラスタータイルの所在と投影方式を、`raster` レイヤーには表示するソースを指定します。`addLayer` の第2引数に既存のレイヤー ID を渡すと、その直下に追加できます。

```ts
const imagery = data.addSource({
  id: 'imagery',
  type: 'raster-xyz',
  tilingScheme: 'web-mercator',
  urlTemplate: '/tiles/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
  attributions: [{ text: 'globe-map サンプル画像' }],
});
const tiles = map.addLayer(
  { id: 'base-tiles', type: 'raster', source: imagery },
  'square-fill',
);
```

ドラッグすると地球儀に貼った4色のタイルが回り、四角形がその上に見えます。実際の地図を使うときは `urlTemplate`、画像の一辺のピクセル数、配信するズーム範囲、出典を配信元に合わせます。`web-mercator` はズーム 0 が1列1行で、両極を含みません。経緯度を等間隔に並べた `equirectangular` はズーム 0 が2列1行で、両極まで覆います。

ラスタータイルの画像が初めて届いた範囲では下の地表から画像が現れ、詳細タイルが届くと同じ地表位置で粗い画像から詳細画像へ切り替わります。フェード時間は `raster` と `mvt` のレイヤーごとに指定できます。既定は 300 ミリ秒です。たとえば `addLayer({ id: 'base-tiles', type: 'raster', source: imagery, tileFadeDurationMs: 0 })` は画像が届いたフレームで切り替えます。

雲の画像を上空に重ねる場合は、その画像を描くラスターのレイヤーで `setPlacement({ mode: 'constant', heightMeters: 2000 })` のように基準面からの高さをメートルで指定します。`setPlacement({ mode: 'terrain' })` で地表に沿う表示に戻せます。配置を設定ファイルから読むときは、`globe-map` の `validateRasterPlacement(value)` に渡すと、レイヤーに適用する前にモードと高さを検査できます。

## 表示の切り替えと出典

「出典」の明示とは、地図の情報を提供している団体や組織を明らかにすることです。
地図情報の管理と保守には、多くの人々が関わっている可能性があり、その出典情報を掲示することが義務とされることが多いです。
globe-map では、これらの情報をソース毎に管理することができます。

表示状態と不透明度はレイヤーごとに変えられます。出典欄の対象は、表示中で不透明度が 0 より大きいレイヤーです。`map.getAttributions()` はそれらの出典を返し、同じ文言とリンク先を持つものを一つにまとめます。

`index.html` の `canvas` の直後に出典欄を置きます。

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

次のコードを `main.ts` に追加します。ボタンでタイルを隠すと青い地表が現れ、サンプル画像の出典も消えます。

```ts
tiles.setState({ opacity: 0.8 });
const toggle = document.createElement('button');
toggle.textContent = 'タイルを切り替える';
toggle.onclick = () => tiles.setState({ visible: !tiles.getState().visible });

const credit = document.querySelector<HTMLElement>('#attribution')!;
const showCredits = () => {
  credit.replaceChildren();
  for (const { text, url } of map.getAttributions()) {
    if (credit.firstChild) credit.append(' ');
    if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.textContent = text;
      credit.append(link);
    } else credit.append(text);
  }
  credit.hidden = !credit.firstChild;
};
showCredits();
const stopCredits = map.on('attributionschange', showCredits);
canvas.after(toggle);
```

各出典には表示する文言を `text` で指定します。`url` に HTTP または HTTPS の URL を指定すると、この例では文言がリンクになります。出典欄を取り外す際は `stopCredits()` で購読を解除できます。

レイヤーを後から並べ替えるには `map.moveLayer('base-tiles', 'square-fill')` を使います。複数のレイヤーが同じソースを利用できます。ソースも削除するときは、それを参照するレイヤーを各ビューの `map.removeLayer(...)` で取り除いてから `data.removeSource(...)` を呼びます。

## 時刻の異なる画像に切り替える

雨雲のように配信時刻ごとに画像が変わる地図では、`raster-xyz` ソースの `setContext` で、既存のレイヤーを使いながら画像を切り替えられます。次は、配信元に `/rain/時刻/{z}/{x}/{y}.png` という形式で画像が用意されている場合の例です。

```ts
const showRain = (stamp: string) => imagery.setContext({
  urlTemplate: `/rain/${encodeURIComponent(stamp)}/{z}/{x}/{y}.png`,
  cacheKey: stamp,
});
showRain('1200');
```

URL と `cacheKey` の組み合わせで、再利用できる画像を識別します。画像がない時刻には `setContext(null)` を渡すと、表示とリクエストが止まります。投影方式やズーム範囲、出典を含めて配信元を変える場合は、`getConfiguration()` で現在の設定を読み、変更後の設定一式を `setConfiguration(...)` に渡します。変更は同じソースを参照するすべてのビューに反映されます。

| 読み込みの目的 | ラスターソースの操作 |
| --- | --- |
| 通信エラーから復帰する | `retry()` で表示に必要な失敗タイルを再取得する |
| 現在の時刻の画像を配信元から読み直す | `reload()` で現在の画像を破棄し、HTTP キャッシュも更新する |
| 読み込んだ画像のキャッシュを空にする | `clearCache('all')` ですべての時刻の画像を破棄する。引数を省くと現在の時刻が対象になる |

## ベクタータイルを読み込む

Mapbox Vector Tile（MVT）は、道路や建物などの形状と属性をレイヤーに分けて収録する形式です。globe-map をインストールすると、Web Mercator の XYZ 形式で配信される MVT v2 を読み込めます。

先ほどの4色のタイルに続けて、`data.addSource(...)` でベクタータイルの配信元を登録し、`map.addLayer(...)` で地図に重ねます。次の例では OpenStreetMap 財団の配信設定（TileJSON）からタイルの URL、ズーム範囲、収録レイヤー名と出典を読み込みます。[チュートリアルのベクタータイルの例](./tutorial.md#ベクタータイルで地図を表示する)・[公式 TileJSON](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)

```ts
const osm = data.addSource({
  id: 'osm', type: 'mvt-xyz',
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});
const basemap = map.addLayer({ id: 'osm-map', type: 'mvt', source: osm, fallbackHeightMeters: 5 });
```

ブラウザの入力処理と並行してタイルを描くために Web Worker を使います。ブラウザが報告する論理プロセッサ数が8以上なら、既定ではソースごとに最大4つの Worker を使います。8未満の場合や数が分からない場合の上限は2つです。

`data.addSource(...)` で `workerCount` に0から4までの整数を指定すると、ソースごとに上限を設定できます。複数の地図を開くときなど、メモリの使用量を抑えたい場合は `workerCount: 1` や `workerCount: 2` を試してください。`workerCount: 0` を指定した場合や Worker を起動できない場合は、メインスレッドでタイルの処理を小分けにして進めます。

最初の地図を表示した後にパンやズームで新しく画面に入る範囲には、手元にある画像をすぐに表示します。詳細な画像が届くと、同じ位置の粗い画像からフェードで切り替わります。

`type: 'mvt'` の描画対象は配信元の全レイヤーです。レイヤーの一覧がなければ、タイルに収録された名前と形状を使って面を塗り、線を引き、点を記号で表します。地図を回すと、地名は画面の横向きを保ち、道路名は道路に沿って向きを変えます。混み合う場所ではラベルの重なりを避けます。

移動中に優先して表示するのは、主要な地名や駅名と、すでに見えていた名前です。視点が止まると、表示範囲にあるすべての候補からラベルを選び直します。新しく表示する名前が多いときは、数フレームに分けて表示します。

道路名の既定の位置は、表示タイル内にある道路の長さをたどった中点です。`labelLayout` で位置と向きを個別に選べます。たとえば `basemap.setLabelLayout({ placement: 'visible', rotation: 'viewport' })` は、画面上で最も長く続いて見える道路区間の中点に道路名を水平に表示します。`placement: 'fixed'` はタイル内の中点に固定し、その点が隠れると道路名を非表示にします。`rotation: 'map'` は道路名を道路の向きに、地点名をその地点の東西方向に合わせます。`setLabelLayout({})` で既定の配置に戻ります。

OpenStreetMap 財団の `shortbread_v1` が配信するのは26層です。地物は場所とズームで変わり、海はズーム0から、道路は5から、建物と住所は14に収録されます。さらに拡大すると、読み込んだ形状からその縮尺で道路や文字を描き直します。[Shortbread のレイヤー仕様](https://shortbread-tiles.org/schema/1.0/)・[公式 TileJSON](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)

OpenStreetMap の公式タイルを利用するときは、地図上に著作権表示へのリンクを置いてください。TileJSON の `attribution` には本文とリンクを含められます。globe-map が配信元の出典を読み込むと、先ほどの出典欄に反映されます。取得前や、表示できる文言が配信設定にない場合には、ソースに指定した `attributions` が使われます。[TileJSON の attribution](https://github.com/mapbox/tilejson-spec/blob/master/3.0.0/README.md#34-attribution)・[OSM 財団のベクタータイル利用ポリシー](https://operations.osmfoundation.org/policies/vector/)

タイルの URL を直接使う場合は、`tileJsonUrl` を `urlTemplate: 'https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt'` に置き換えてください。この場合はズーム範囲と出典もソースに指定します。このサーバーでは `minZoom: 0`、`maxZoom: 14` とし、`attributions` に OpenStreetMap の文言とリンク先を登録します。

### 地図を開く前に配信レイヤーを調べる

`readMvtMetadata` はタイルの配信設定を記した TileJSON を読みます。地図タイルは取得しません。配信元を選び直したときは、前の読み込みを `controller.abort()` で中止できます。

```ts
import { readMvtMetadata } from 'globe-map';

const controller = new AbortController();
const metadata = await readMvtMetadata(tileJsonUrl, controller.signal);
for (const [name, range] of metadata.layers ?? []) {
  console.log(name, range.minZoom, range.maxZoom);
}
const source = data.addSource({ id: 'streets', type: 'mvt-xyz', metadata });
```

`metadata.layers` が `undefined` なら配信元が一覧を省いています。空の一覧なら利用できる層がありません。各層のズーム範囲は配信元の範囲と重なる部分です。取得済みの設定をソースに渡すと、TileJSON を再取得せずに使えます。

### 建物の高さを指定する

`building` と `buildings` レイヤーでは、屋根の高さに `render_height` または `height` を使います。底面の高さは `render_min_height` または `min_height` で、省略時は 0 m です。どちらも地表からの高さを表します。たとえば屋根が 95 m、底面が 15 m なら、側面は地表から 15 m の位置から 95 m の位置まで続きます。[OpenMapTiles の建物属性](https://openmaptiles.org/schema/#building)

![名古屋駅前を斜めから見た地図。高さを 5 m に設定した建物の屋根と側面が見える](../../images/openstreetmap-vector-buildings.png)

[地図データ © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

建物の表示は既定で `"extruded"` です。建物のまとまりごとに、カメラからの距離と建物の高さから立体表示の要否を決めます。影を有効にすると影の長さも判定に含まれます。同じ高さの建物なら、真下を向いたときは画面中央に近いものから、斜めに見たときは手前にあるものから立体表示します。パンすると新しい位置で判定し直します。

画面上で高さも影も小さくなる遠方の建物や、立体表示に使えるメモリに収まらない建物は、地表に外形だけを描きます。どちらの表示でも `pickBuilding` で選択できます。

すべての建物を平面で表示するには、レイヤー作成時に `buildingMode: "flat"` を指定するか、`basemap.setBuildingMode("flat")` を呼びます。どちらも中庭を残して建物の外形を地表に描きます。`basemap.setBuildingMode("extruded")` で立体表示に戻せます。

高さが未収録の建物には `fallbackHeightMeters` で仮の高さを指定できます。省略時は 0 m で、建物の形を地表に塗ります。高さの属性があれば、その値を使います。上の例は固定高を使うので、高さを収録していない Shortbread の建物は一律 5 m になります。[Shortbread の建物レイヤー](https://shortbread-tiles.org/schema/1.0/#layer-buildings)

OSM デモと同じ推定表示にするには、正の基準高と `fallbackHeightMode: 'density'` を指定します。元タイルで建物が占める面積に応じて基準を最大 2 倍にし、各棟の高さをその 0.5～1.5 倍にします。色も棟ごとに少し変わります。元タイルの端にかかる建物は隣のタイルと表示を合わせるため、指定した基準高と基本色で描きます。いずれのモードでも外周と中庭に縁が付きます。

高さを推定した建物では、立体表示の範囲を決めるときに `fallbackHeightMeters` で指定した共通の基準高を使います。屋根や側面、影は棟ごとの推定高で描きます。

`pickBuilding` が返す `height` には、その棟の屋根高 `roofMeters` と基部の高さ `baseMeters` がメートル単位で入ります。屋根高を補った棟では `estimated` が `true` です。平面表示でも設定高を取得できます。立体として有効な高さがない場合、`height` は省略されます。

高さを徐々に変えるには、`basemap.setBuildingMode('flat', { mode: 'feedback', durationMs: 500 })` のように補間を指定します。途中で立体表示に戻すと、表示中の倍率から上昇します。`getBuildingScale()` は平面で 0、立体で 1、その間は現在の倍率を返します。

`pickBuilding` が返した建物の外形を `basemap.setBuildingHighlight(hit.footprintId, '#ff9900')` で強調できます。解除するには `basemap.setBuildingHighlight(null)` を呼びます。強調色はこのビューのこのレイヤーにだけ適用します。

### テーマと表示するレイヤーを選ぶ

既定のテーマは `'light'` です。`basemap.setTheme('dark')` で暗色に切り替えられます。色や線幅を指定するには、テーマをオブジェクトとして渡してください。次の例は暗色をもとに道路をオレンジ色にし、地名に使う属性を英語名、現地名の順で指定しています。このテーマは JSON としても保存できます。

```ts
basemap.setTheme({
  base: 'dark',
  layers: {
    streets: { lineColor: '#eea85b', lineWidth: 3 },
    place_labels: { textColor: '#ffefd4', labelFields: ['name_en', 'name'] },
  },
});
```

`layers` のキーには配信元のレイヤー名を指定します。面には `fillColor`、線には `lineColor` と `lineWidth`、点には `pointColor` と `pointRadius`、文字には `textColor` と `textSize` を使えます。テーマ全体の地色を変えるには `background` を指定します。色は `#rrggbb`、幅・半径・文字サイズはピクセル単位です。

表示を絞るには `filter` を使います。`include` を省略すると全層が対象になり、`exclude` に挙げた層はそこから除かれます。名前は配信元のレイヤー名と完全に一致させてください。地図を作るときは `addLayer()` に `theme` と `filter` を指定でき、表示中は同じレイヤーに変更を適用できます。

```ts
basemap.setFilter({ exclude: ['addresses', 'pois'] }); // 住所と施設を除く
basemap.setFilter({ include: ['ocean', 'water_polygons', 'water_lines'] }); // 水域だけ
basemap.setFilter(null); // 全層に戻す
```

### 一部の地物を個別に描く

道路を地図から独立させたい場合は、同じソースを参照する表示レイヤーを追加します。`sourceLayer` は配信元のレイヤー名、`id` はアプリが付ける表示レイヤー名です。次の例は基本地図から道路の線だけを外し、その上に赤い線を重ねます。道路名は `street_labels` に収録されているため、基本地図に残ります。

```ts
basemap.setFilter({ exclude: ['streets'] });
const roads = map.addLayer({
  id: 'highlighted-roads', type: 'line', source: osm, sourceLayer: 'streets',
  paint: { lines: 'lines', color: '#bb3838', width: 3 },
});
```

`roads.setState({ visible: false })` で道路だけを隠せます。面を個別に塗るときは `fill`、点に独自の画像を置くときは `icons` を指定します。基本地図と個別レイヤーは同じソースのタイル取得を共有します。

### 同じ配信レイヤーの中で地物を選ぶ

次の例は、配信元が `transportation` に収めた線のうち、鉄道だけを別のレイヤーに描きます。基本地図からは同じ条件で鉄道を除きます。

```ts
const rail = ['in', ['get', 'class'], ['literal', ['rail', 'transit']]];
basemap.setTheme({ layers: { transportation: {
  filter: ['!', rail],
  lineWidth: ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 6],
  bridgeFilter: ['==', ['get', 'brunnel'], 'bridge'],
  tunnelFilter: ['==', ['get', 'brunnel'], 'tunnel'],
} } });
const trains = map.addLayer({
  id: 'railways', type: 'line', source: osm, sourceLayer: 'transportation',
  filter: rail, joinBy: ['name', 'class'],
  paint: { lines: 'lines', color: '#606060', width: 2, dash: [4, 2] },
});
```

条件式は演算名と引数を順に並べた配列です。`line`、`fill`、`icons` の各レイヤーで `setFeatureFilter(式)` を呼ぶと、読み込み済みの地物を選び直せます。`null` で条件を解除します。不正な式は適用前に拒否します。`getDisplayedFeatureIds()` はそのレイヤーの条件と形状に合う地物を返します。元の属性と一覧は下の `getMvtFeatures` から調べます。

| 演算 | 結果 |
| --- | --- |
| `get`、`coalesce` | 指定名の属性。欠けていれば `null`。`coalesce` は引数のうち、最初に見つかった `null` 以外の値を返します。 |
| `geometry-type`、`zoom` | 形状は `point`、`line`、`polygon` のいずれかです。ズームは表示に使う縮尺を示します。 |
| `==`、`!=`、`<`、`<=`、`>`、`>=` | 型を変換せずに比較します。大小の比較は数値同士か文字列同士で行います。 |
| `in`、`literal` | `in` は値が一覧に含まれるかを調べます。一覧は `['literal', 配列]` で渡します。 |
| `all`、`any`、`!` | すべて成立、どれかが成立、条件の否定を表します。 |

基本地図の `lineWidth` は、例ではズーム 10 の 2 ピクセルから 14 の 6 ピクセルまで直線的に変わり、範囲外では端の値を使います。橋は地上の線より上、トンネルは下に描きます。ズーム 14 からトンネルを破線で描きます。

`joinBy` に指定した属性が一致し、接続先が一つに決まる線は、タイル境界をまたいでも破線が続きます。上の例では `trains.getJoinedLines()` の各要素が一つの経路です。`featureIds` は経路順に並んだ元の地物の ID です。`vertices` を `data.createLineLabelPath` に渡し、アイコンレイヤーの `setLineLabels` で経路に名前を付けられます。登録後に呼び出し側の経路を `release()` しても、表示中のレイヤーが経路を保持します。[操作例](../../globe-map/tests/mvt-inspector.html)

### 読み込んだ地物の属性を調べる

`getFeatureIds(sourceLayer, offset, limit)` は、指定した層から読み込み済みの地物の ID を返します。`offset` は先頭から飛ばす件数、`limit` は一度に取得する件数（最大1,000件）です。次の例では、地図の読み込みと描画が落ち着いたときに道路を1件選び、その属性をコンソールに表示します。

```ts
const visible = map.getMvtFeatures(osm);
map.on('idle', () => {
  const [id] = visible.getFeatureIds('streets', 0, 1);
  if (id === undefined) return;
  const road = visible.getFeature('streets', id);
  if (road) console.log(road.originalId, road.properties);
});
```

`map.getMvtFeatures(osm)` で調べられるのは、そのビューが表示に使っているタイルです。データを共有する全ビューのタイルを調べるには、ソースの `osm.getFeatureIds()` と `osm.getFeature()` を使います。タイルをまたぐ道路には、タイルごとに別の ID が付きます。配信元が MVT に記録した元の ID は `originalId` で取得できます。元の ID が省略された地物では `undefined` です。

文字の描き方を個別に制御する場合は、`getFeature()` が返す `properties.name` から文字画像を作り、`data.addIcon()` で登録します。その画像を地物の `pointIds` にある各点に割り当てるのが、`icons` レイヤーの `setFeatureStyles()` です。道路名を線に沿って表示する場合は、`data.createLineLabelPath()` で経路を登録し、文字画像と一緒に `setLineLabels()` に渡します。MVT の経路を使うときは、地物の `space` に従ってタイル座標を経緯度に変換してください。[アイコンと文字画像の配置](./points-and-icons.md)

`osm.getState()` では読み込み中かどうかを `loading`、失敗の内容を `error` で確認できます。通信が回復したら `osm.retry()` を呼ぶと、表示に必要なタイルや配信設定のうち、取得に失敗したものを再度読み込みます。

`basemap.pickBuilding({ x, y })` は、キャンバス上の CSS ピクセル座標から建物を選びます。戻り値の `footprintId` は、タイルに収録された建物の外形を一つずつ識別します。同じ外形なら、屋根、側面、平面表示のどこを選んでも同じ ID です。中庭や建物のない場所では `undefined` が返ります。

タイルによっては、複数の建物の外形が一つの地物にまとめられています。その場合、外形ごとに `footprintId` が異なり、元地物の `id` と属性は共通です。元の属性を調べるときは、`getFeature()` に `sourceLayer` と `id` を渡します。隣接する配信タイルに分割された建物には、タイルごとに別の外形 ID が付きます。

```ts
const hit = basemap.pickBuilding(point);
if (hit) {
  const feature = map.getMvtFeatures(osm).getFeature(hit.sourceLayer, hit.id);
  console.log(hit.footprintId, feature?.properties, feature?.originalId);
}
```
