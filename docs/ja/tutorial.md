# チュートリアル

TypeScript と Vite で地球儀を表示し、OpenStreetMap の地図に地物マーカーを重ねます。
空のディレクトリでプロジェクトを準備してください。

1. `npm init -y` を実行して、プロジェクトの雛形を生成します。
2. `npm install -D vite typescript` で、開発環境を用意します [(Vite の使い方)](https://vite.dev/guide/)。
3. `npm install globe-map` で、プロジェクトに globe-map を追加します。

## 地球儀に四角形を描く

`index.html` と `main.ts` を同じディレクトリに作成します。次の CSS はキャンバスをウィンドウと同じ大きさにして、ページ全体に地球儀を表示します。

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>The globe</title>
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
    </style>
  </head>
  <body>
    <canvas id="globe" aria-label="The globe"></canvas>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

`main.ts` で地球儀を作り、中央に四角形を一つ描きます。

globe-map の「ソース」とは、位置や形状などのデータを保持するオブジェクトです。
ソースはキャンバスから独立した `GlobeData` に登録します。
以下の例では、ベクターソース `region` に四角形の座標を登録してから、そのデータを表示するビューを作ります。
その後、そのソースを参照した「レイヤー」を追加して、線や塗りつぶしなどの描き方を指定します。

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// データを一元管理するGlobeDataを生成
const data = await createGlobeData();
// 座標群を供給するベクターソースを生成
const region = data.addSource({ id: 'region', type: 'vector' });
// 四角形座標点群を定義
region.replaceFeatures([{
  id: 'square',
  geometry: {
    type: 'polygon',
    outer: [
      { lng: -8, lat: -8 }, { lng: 8, lat: -8 },
      { lng:  8, lat:  8 }, { lng: -8, lat: 8 },
    ],
  },
}]);

// GlobeMapオブジェクトを表示位置に関連付けて生成
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  // カメラの初期位置など
  view: { lng: 0, lat: 0, z: 12_000_000, bearing: 0 },
  antialias: false,
  // ライト定義（無くても問題ないが定義すると自然な配光となる）
  lighting: {
    mode: 'fixed',
    directionToLight: [-0.6, 0.6, 1],
    ambient: 0.25,
    softness: 0.2,
  },
});
// 地平面色を指定
map.setGroundColor('#397ea1');
// 四角形を塗りつぶすレイヤーをこの地図に追加
map.addLayer({
  id: 'square-fill',
  type: 'fill',
  source: region,
  paint: { color: '#ff9858' },
});

// マウスポインタによるインタラクションを可能にする
const controls = attachPointerControls(map, canvas);

// ページを離れるとき、戻る・進むキャッシュに保存される場合は地図を保持する
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    controls.release();
    map.release();
    data.release();
  }
});
```

同じデータを別のキャンバスにも表示するには、同じ `data` から `createGlobeMap` をもう一度呼びます。
各ビューに同じ `region` を渡してレイヤーを追加すれば、四角形の座標を一度更新するだけで両方に反映されます。

> この例では React を使用していませんが、地球儀を表示した後の基本的な操作方法は同じです。
> React については、 [Reactの章](./react.md) を参照してください。

`view` の `lng` と `lat` は経度と緯度（度）、`z` はカメラの高度（メートル）、`bearing` は北を 0 度とした方位です。
四角形の外周は `outer` に経度 `lng` と緯度 `lat` の組を一周分並べます。最後の頂点から最初の頂点までは自動で結ばれます。この例では頂点の高さ `z` を省略し、地表に四角形を描きます。

`npx vite` を実行して表示された URL を開くと、青い地球儀の中央に、地平面に張り付いたオレンジ色の四角形が見えます。

![星空を背景にした青い地球儀。中央にオレンジ色の四角形が見える。](../../images/first-globe.png)

地表をドラッグすると、四角形を載せたまま地球儀が回ります。ホイールを回すとポインターの下の地点を中心に拡大・縮小します。
他に地物などが無いためわかりにくいですが、地球儀を回転させたり、カメラを寄せたり遠ざけたりしていることになります。

## OpenStreetMap の世界地図を表示する

globe-map が地球儀に四角形を描画出来ることがわかりました。
他にも描画のための API は色々な種類が存在しますが、ここでは、OpenStreetMap の地図を表示してみましょう。
ズームレベルごとに地図を格子状に区切り、各区画を画像として配信する「ラスタータイル」を使います。

> 注意: OpenStreetMap の公式タイルを使うときは、地図上に出典を表示する必要があります [(タイル利用ポリシー)](https://operations.osmfoundation.org/policies/tiles/)。
> ラスタータイル形式では、出典情報が自動的に供給されないため、以下の `attributions` のように手動で与える必要があります。
> また、これを自動的にページに掲示する方法は、後の節で解説します。

`main.ts` から四角形用の `const region = data.addSource(...)` と `region.replaceFeatures(...)` を削除します。
次に、`map.setGroundColor(...)` から四角形の `map.addLayer(...)` までを次のコードに置き換えます。
地表の色はタイルの海の色に合わせています。

```typescript
// OpenStreetMapのラスタータイルソースを生成
const rasterSource = data.addSource({
  id: 'osm',
  // ラスタータイルを使用
  type: 'raster-xyz',
  // ラスタータイルの配置をweb-mercatorとする
  tilingScheme: 'web-mercator',
  // このURL形式でラスタータイルにアクセスする
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  // タイル画像の一辺のピクセル数
  tileSize: 256,
  // 最小・最大ズームレベル
  minZoom: 0,
  maxZoom: 19,
  // 出典情報
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// レイヤーとして追加
map.addLayer({
  id: 'osm-map',
  type: 'raster',
  source: rasterSource,
});

// カメラの初期表示座標を指定
map.setView({ lng: 136.88515351281148, lat: 35.170400346340735 });
// 地平面色を指定
map.setGroundColor('#aad3df');
```

ホイールで拡大すると、表示範囲に合わせた地図画像が自動的に読み込まれます。
Ctrl+ドラッグで仰角を変更すれば、平面的なラスタータイルでも奥行きを表現できます。
しかも、どこまで拡大しても外射図法で描画されているので、平面を見ているつもりでも「地球の丸さ」を感じられるかも知れません。

![日本の名古屋駅付近を拡大して、仰角を変えて大域を俯瞰する。](../../images/openstreetmap-detail.png)

[地図データ © OpenStreetMap contributors](https://www.openstreetmap.org/copyright) 

`minZoom` と `maxZoom` は配信元が用意しているタイルのズーム範囲です。
自分でタイルを用意する場合は、その範囲と `urlTemplate` を配信元に合わせます。

## ベクタータイルで地図を表示する

ラスタータイルでは、道路の色も地名の文字も配信元の画像に描かれています。
従って、供給される地図画像を変更しない限り、地平面・海・道路などの配色を変更したりカスタマイズしたりすることはできません。

それに対して、「ベクタータイル」には、道路や建物などの地物を表す点・線・面の座標と、その地物の属性が入っています。
ブラウザで描画するので、同じタイルを使って道路の色や幅を変えたり、建物に高さを付けたりできます。

globe-map は、内部では点・線・面の描画もサポートしており、更に一部のベクタータイル形式をそのままレイヤーとして読み込むことができます。
ここでは、OpenStreetMap が公開するサーバーから、ベクタータイルデータ (MVTフォーマット) を取得するように変更して、地球儀を表示させます。

画像タイルの例の `const rasterSource = data.addSource(...)` と `map.addLayer(...)` を次のコードに置き換えます。
視点と地表の色の設定は引き続き使います。

> OpenStreetMap で供給されるベクタータイル (TileJSON) では、出典情報も供給されるため、手動で `attributions` を与える必要はありません。

```ts
// OpenStreetMapのベクタータイルソースを生成
const vectorSource = data.addSource({
  id: 'osm',
  // MVTベクタータイルを使用
  type: 'mvt-xyz',
  // タイルの URL、ズーム範囲、出典を含む配信設定
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});

// レイヤーとして追加
map.addLayer({
  id: 'osm-map',
  type: 'mvt',
  source: vectorSource,
  fallbackHeightMeters: 5
});
```

この配信元は TileJSON という形式で配信設定を公開しています。
`tileJsonUrl` にその URL を指定すると、globe-map はタイルの URL やズーム範囲・出典を読み込みます。
タイルの中には海、道路、河川などを表す複数のレイヤーがあります
[(OpenStreetMap の TileJSON)](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)。

`type: 'mvt'` は配信元の全レイヤーを対象に、道路や建物、地名を明色の地図に描きます。
暗色にするには `addLayer()` に `theme: 'dark'` を加えます。

MVTデータ内の建物に高さ属性が存在しない場合は、`fallbackHeightMeters` で指定した高さ（メートル）で描画されます。
街区まで拡大して視点を傾けると、建物の側面が見えます [(建物の高さの指定)](./sources-and-layers.md#建物の高さを指定する)。

以下は同じ地点の周辺を表示した例で、左が画像タイル、右が明色のベクタータイルです。

![名古屋駅の線路と周辺の街路を、左にラスタータイル、右にベクタータイルで表示した比較](../../images/openstreetmap-raster-vector.png)

[地図データ © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## 座標点にマーカーを置く

ラスター、ベクターのどちらの地図にも同じ手順でマーカーを重ねられます。
Vite アプリに `public` ディレクトリを作り、ピンの画像を `public/pin.svg` として保存してください。[サンプルのピン画像](../../globe-map/assets/drop-pin.svg)

`main.ts` の末尾に次のコードを追加します。
`points` ソースに地点を登録し、`icons` レイヤーに、各地点で使う画像とその表示サイズを指定します。
視点を二つの地点の中間に置くと、左下と右上に赤いピンが見えます。

```ts
// ランドマークの位置
const landmarks = [
  { id: 'station', lng: 136.8815, lat: 35.1709, z: 10, attributes: { name: 'Nagoya station' } },
  { id: 'castle', lng: 136.8997, lat: 35.1848, z: 10, attributes: { name: 'Nagoya castle' } },
];

// ランドマーク位置を GlobeData に登録
const places = data.addSource({ id: 'places', type: 'points' });
places.add(landmarks);

// ピンアイコンを GlobeData に登録
const pin = await data.addIcon({ id: 'pin', image: './pin.svg' });

// ピンアイコンの位置・色・配置を指定して、レイヤーの一つとして登録
map.addLayer({
  id: 'landmark-pins', type: 'icons', source: places,
  style: { image: pin, width: 24, height: 32, anchor: [0.5, 1], color: [0.85, 0.1, 0.12, 1] },
});

// カメラ位置の指定
map.setView({ lng: 136.8906, lat: 35.1778, z: 6500, bearing: 0, pitch: 0 });
```

`anchor: [0.5, 1]` は画像の下辺の中央を地点に合わせる指定です。
ここでは建物の上からもピンが見えるよう、高さ `z` を基準球面から 10 m にしています。
地形の起伏に合わせる方法は高さのガイドで説明しています [(アイコンを地表に合わせる)](./terrain-and-heights.md#アイコンを地表に合わせる)。

## 2つの地点を線で結ぶ

名古屋駅と名古屋城を線で結びます。ピンの経度と緯度を `vertices` に順に渡すと、地表に沿って線を描けます。

```ts
// ベクターデータを GlobeData に登録
const connection = data.addSource({ id: 'connection', type: 'vector' });

// ベクターデータに直線の2点の座標を登録
connection.replaceFeatures([{
  id: 'station-to-castle',
  geometry: { type: 'line', vertices: landmarks.map(({ lng, lat }) => ({ lng, lat })) },
}]);

// ベクターデータをレイヤーの一つとして登録
map.addLayer({
  id: 'connection-line', type: 'line', source: connection,
  paint: { lines: 'lines', width: 4, color: '#4632bc' },  // 太さや色を指定
}, 'landmark-pins');
```

`addLayer` の第2引数にピンのレイヤー ID を渡すと、紫の線が地図とピンの間に入ります。道路に沿って曲げるときは、途中の頂点も道順に並べてください。[線と面の描き方](./vector-layers.md)

![名古屋駅と名古屋城に赤いピンを立て、2地点を紫の線で結んだ地図](../../images/openstreetmap-markers-and-line.png)

[地図データ © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## データの出典情報を表示させる

OpenStreetMap に限らず、多くの地図データではその出典情報を明示する義務を課せられることがあります。
globe-map では、出典情報はデータを与える時に供給して、メタデータの一種として扱います。
こうすることで、以下のように、出典情報をページに自動的に反映させることができます。

まず、 `index.html` の `canvas` の直後に、地図の右下に表示する出典欄を置きます。

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

そして、次のコードを追加します。`map.getAttributions()` は表示中のレイヤーの出典を返します。
最初に一度表示し、その後は `attributionschange` が届くたびにリンクと本文を更新します。

```ts
// divの表示位置を取得
const credit = document.querySelector<HTMLElement>('#attribution')!;

// 出典情報を表示する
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

// 出典情報が更新される時に反映させる
const stopCredits = map.on('attributionschange', showCredits);
```

`pagehide` で地図を解放する際は、`controls.release()` の前に `stopCredits()` を呼んで購読を解除します。

---

## リポジトリの OSM サンプルを動かす

globe-map のリポジトリには、 OpenStreetMap を表示する完全なコード例があります。
リポジトリをクローンして、次のコマンドをリポジトリのルートで実行します。
`npm ci` は初回だけ必要です。

```sh
npm ci
npm run dev
```

「Map type」で画像タイルと明色・暗色のベクタータイルを切り替えられます。[デモのソースコード](../../examples/osm/main.ts)

地点の移動、地形の読み込み、複数のビューでのデータ共有に進むときは、目的別に API を探せます。[公開 API 概要](./api.md)
