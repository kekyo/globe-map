# globe-map

ブラウザに3D地球儀を表示する JavaScript ライブラリ

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

---

[(English language is here)](./README.md)

## これは何？

ブラウザに3D地球儀を表示する JavaScript ライブラリです。
地球から離れた位置に視点を置く外射図法 (vertical near-sided perspective) で、地表を真上からも斜めからも眺められます。
端的に言えば、Google Earthのような地球儀のビューを表示出来ます。

globe-map を使うと、HTML+JavaScriptでアプリの画面に地球儀を簡単に表示できます。
マウスインタラクションで、地球儀の緯経度の移動・ズーム・回転を直感的に操作出来ます。
地表に画像タイル、道路、建物、地点のアイコンを重ねることも出来ます。

もちろん、OpenStreetMap の地図をそのまま表示することもできます:

![東アジアを中心にした地球儀。日本列島と東南アジアの島々が見える。](./images/openstreetmap-globe.png)

[地図データ © OpenStreetMap contributors](https://www.openstreetmap.org/copyright) 

![名古屋駅の線路と周辺の街路を、左に画像タイル、右にベクタータイルで表示した比較](./images/openstreetmap-raster-vector.png)

[地図データ © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

globe-map は、地物位置にアイコンを配置したり、道路や建物を描画したりと、GISで想定される様々な表現を手軽に実現できます。
加えて、globe-map はタイムライン管理を行うこともでき、過去に遡って地図を再現させることもできます。

一般的に、地図描画ライブラリが「イミュータブル」なAPIを採用するのに対し、 globe-map のAPIは「命令的」です。
これは、描画要素を高速に変更できるようにするためです。
例えば、座標を変更したり、色などの表示属性を変更したり、アニメーション補間を簡単に実装できて、高速であり低コストです。

### 特徴

- JavaScript / WebGL2 / WebAssembly を使用し、ChromiumやFirefoxなどのモダンブラウザ上で動作します。
- NPMパッケージとして提供され、TypeScriptの型定義を含みます。
  あなたのウェブアプリケーションに、最小のコード記述だけで、すぐに使える地図ビューアーを組み込めます。
- 地面、道路、建物を別々の層（レイヤー）に描き、重ね順や不透明度を変更できます。
- 標高データから地形の起伏を描いたり、建物は高さに応じて立体表示でき、クリックした建物の ID を取得できます。
- 地点のアイコンは画面に正対させたり、地表に沿わせたりできます。道路や航路に沿って文字を配置することもできます。
- ラスタータイル画像に基づく地図を地平面に描画できます。また、ベクタータイルに基づく地図を直接描画することもできます。
- ドラッグやホイールで視点を動かし、画面で指した地表の経緯度と高さを取得できます。
- Experimental: タイムラインを管理できます。座標点移動を情報として蓄積して、時間を指定して表示を再現させたりすることができます。
- オプションの React コンポーネントを使用して、React ページ内で簡単に地図を表示できます。

### 動作環境

- WebGL2 と WebAssembly に対応したブラウザで動作します。現代的なブラウザであれば、問題なく動作するはずです。
- React の使用はオプションです。React 18 以降に対応します。

---

## インストール

ウェブアプリのディレクトリで npm パッケージをインストールします [(globe-map のパッケージページ)](https://www.npmjs.com/package/globe-map)。

```sh
npm install globe-map
```

## クイックスタート

OpenStreetMap の地図を表示する例です。
HTML に地図用のキャンバスと空の出典欄を置き、CSS でキャンバスの表示サイズを指定します。出典の文言とリンク先はタイルのソースに登録します。

### index.html

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
      #attribution { position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px; }
    </style>
  </head>
  <body>
    <!-- 地球儀を配置する位置 -->
    <canvas id="globe"></canvas>
    <div id="attribution" hidden></div>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

### main.ts

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// データを一元管理するGlobeDataを生成
const data = await createGlobeData();

// OpenStreetMapのラスタータイルソースを追加
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// GlobeMapオブジェクトを表示位置に関連付けて生成
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  view: { lng: 136.88515351281148, lat: 35.170400346340735, z: 12_000_000, bearing: 0 },
  antialias: false,
});
map.addLayer({
  id: 'osm-map', type: 'raster', source: osm,
});
const controls = attachPointerControls(map, canvas);

// 表示中のレイヤーに合わせて出典欄を更新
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

// ページを離れるとき、戻る・進むキャッシュに保存される場合は地図を保持する
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    stopCredits();
    controls.release();
    map.release();
    data.release();
  }
});
```

より詳しい手順は、[チュートリアル](./docs/ja/tutorial.md) で紹介します。

---

## 移動するアイコンの向きとラベル

矢印を進行方向に向けるには、アイコンレイヤーの `style.rotationAlignment` に `'map'` を指定し、`rotation` に北を 0 度とする時計回りの方位を渡します。たとえば `45` は北東です。`billboard-perspective` では地図を傾けても、矢印は画面に映る北東の方向を指します。既定値の `'image'` では、選んだ表示モードでの画像の向きを基準に回転します。

ラベルを親画像に固定するには、`setLinkedImages()` でラベルの `mode` に `'parent-image'` を指定します。ラベルは親と同じ面に描かれ、親の回転に合わせて動きます。`distance` の単位は親画像と同じです。ラベルを置く方向は `bearing`、ラベル自身の向きは `rotation` で指定し、いずれも親画像の上方向を 0 度として時計回りに測ります。

## デモを試す

[デモ一覧](https://kekyo.github.io/globe-map/) から二つのデモをブラウザで試せます。どちらも操作パネルの見出しに globe-map のバージョンが表示されます。

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) では地図を動かしたり、山を選んで地形の起伏を眺めたりできます。
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) では名古屋駅周辺で1〜10万件の矢印を動かせます。背景地図、座標の更新方式、引き出し線、カメラの追従を切り替えられます。[デモの操作と計測](./examples/many-icons/README_ja.md)

手元で試す場合は、リポジトリのルートで `npm ci` と `npm run build` を順に実行します。OpenStreetMap は `npm run dev`、Many icons は `npm run dev --workspace=examples/many-icons` で起動できます。

## ドキュメント

- [チュートリアル](./docs/ja/tutorial.md)
- [公開 API 概要](./docs/ja/api.md)
- [視点を変える・画面の位置から経緯度を調べる](./docs/ja/view-and-controls.md)
- [ラスタータイルとベクタータイルを使用する](./docs/ja/sources-and-layers.md)
- [地点にアイコンとラベルを表示する](./docs/ja/points-and-icons.md)
- [道路と建物を描く・指した建物を調べる](./docs/ja/vector-layers.md)
- [地形に起伏を付ける・地表にアイコンを置く](./docs/ja/terrain-and-heights.md)
- [地点の移動を補間する](./docs/ja/interpolation.md)
- [Experimental: タイムラインを操作する](./docs/ja/timeline.md)
- [照明や星空を変える・画質と描画性能を確かめる](./docs/ja/rendering.md)
- [React で地図を表示する・地点の更新を受け取る](./docs/ja/react.md)

---

## このプロジェクトについて

globe-map は [maplibre-gl-layers](https://github.com/kekyo/maplibre-gl-layers/) と [massive-sprites](https://github.com/kekyo/massive-sprites/) の成果をもとに開発しています。
これらの事を知っていれば、globe-map のAPIがかなり似せて作られていることがわかるはずです。

## ライセンス

Under MIT.
