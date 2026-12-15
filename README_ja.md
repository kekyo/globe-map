# globe-map

ブラウザに3D地球儀を表示する JavaScript ライブラリ

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/globe-map.svg)](https://www.npmjs.com/package/globe-map)

---

[English](./README.md) · [العربية](./README_ar.md) · [Español](./README_es.md) · [Français](./README_fr.md) · [हिन्दी](./README_hi.md) · 日本語 · [한국어](./README_ko.md) · [Português](./README_pt.md) · [Русский](./README_ru.md) · [简体中文](./README_zh-CN.md)

## これは何？

ブラウザに3D地球儀を表示する JavaScript ライブラリです。
地球から離れた位置に視点を置く外射図法 (vertical near-sided perspective) で、地表を真上からも斜めからも眺められます。
Google Earth のように地球儀を表示できます。

globe-map を使うと、HTML と JavaScript でアプリの画面に地球儀を簡単に表示できます。
マウスで直感的に操作でき、表示する経度や緯度を変えたり、ズームや回転をしたりできます。
地表には画像タイル、道路、建物、地点のアイコンを重ねられます。

OpenStreetMap の地図もそのまま表示できます。

![東アジアを中心にした地球儀。日本列島と東南アジアの島々が見える。](./images/openstreetmap-globe.png)

[地図データ © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

![名古屋駅の線路と周辺の街路を、左に画像タイル、右にベクタータイルで表示した比較](./images/openstreetmap-raster-vector.png)

[地図データ © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

地物の位置にアイコンを配置したり、道路や建物を描いたりと、地理情報システム（GIS）で想定されるさまざまな表現を手軽に実現できます。
タイムラインに地点の移動を記録して、過去の地図を再現することもできます。

[ブラウザでデモを試す](https://kekyo.github.io/globe-map/)

多くの地図描画ライブラリはイミュータブルな API を採用しています。globe-map は描画要素を素早く変更できるように、命令的な API を採用しています。
座標の変更、色などの表示属性の変更、アニメーションの補間を簡単に実装でき、処理の負荷も抑えられます。

### 特徴

- JavaScript / WebGL2 / WebAssembly を使用し、ChromiumやFirefoxなどのモダンブラウザ上で動作します。
- npm パッケージには TypeScript の型定義が含まれます。少ないコードでウェブアプリに地図ビューアーを組み込めます。
- 地面、道路、建物を別々の層（レイヤー）に描き、重ね順や不透明度を変更できます。
- 標高データから地形の起伏を描き、建物を高さに応じて立体表示できます。建物をクリックすると、その ID を取得できます。
- 地点のアイコンは画面に正対させたり、地表に沿わせたりできます。道路や航路に沿って文字を配置することもできます。
- 地表にラスタータイルの地図画像を貼ったり、ベクタータイルから直接地図を描いたりできます。
- ドラッグやホイールで視点を動かし、画面で指した地表の経緯度と高さを取得できます。
- タイムラインに地点の移動を記録し、指定した時刻の位置を再現できます（実験的機能）。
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

詳しい手順は[チュートリアル](./docs/ja/tutorial.md)で紹介します。

## デモを試す

[デモ一覧](https://kekyo.github.io/globe-map/)から3つのデモをブラウザで試せます。各デモの見出しには globe-map のバージョンが表示されます。

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) では地図を動かしたり、山を選んで地形の起伏を眺めたりできます。
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) では1件から10万件までの矢印を動かせます。背景地図、座標の更新方式、引き出し線、カメラの追従を切り替えられます。[デモの操作と計測](./examples/many-icons/README_ja.md)
- [Timeline](https://kekyo.github.io/globe-map/timeline/) では左の地図で地点の最新位置を追いながら、右の地図で過去の移動を再生できます。

手元で試す場合は、リポジトリのルートで `npm ci` と `npm run build` を順に実行し、試したいデモを起動します。

| デモ | 起動コマンド |
| --- | --- |
| OpenStreetMap | `npm run dev` |
| Many icons | `npm run dev --workspace=examples/many-icons` |
| Timeline | `npm run dev --workspace=examples/timeline` |

---

## ドキュメント

- [チュートリアル](./docs/ja/tutorial.md)
- [公開 API 概要](./docs/ja/api.md)
- [視点を変える・画面の位置から経緯度を調べる](./docs/ja/view-and-controls.md)
- [ラスタータイルとベクタータイルを使用する](./docs/ja/sources-and-layers.md)
- [地点にアイコンとラベルを表示する](./docs/ja/points-and-icons.md)
- [道路と建物を描く・指した建物を調べる](./docs/ja/vector-layers.md)
- [地形に起伏を付ける・地表にアイコンを置く](./docs/ja/terrain-and-heights.md)
- [地点の移動を補間する](./docs/ja/interpolation.md)
- [タイムラインを操作する（実験的機能）](./docs/ja/timeline.md)
- [照明や星空を変える・画質と描画性能を確かめる](./docs/ja/rendering.md)
- [React で地図を表示する・地点の更新を受け取る](./docs/ja/react.md)

### 描画性能の計測結果

- [ベクタータイルの表示と視点操作の計測](./docs/ja/rendering-performance.md)
- [新しいベクタータイルを読み込むときの操作の遅れ](./docs/ja/mvt-tile-transitions.md)
- [新しいベクタータイルを読み込む間の操作応答と表示時間](./docs/ja/mvt-rendering-performance.md)
- [ベクタータイルを読み込む間の画面更新と操作応答](./docs/ja/mvt-frame-pacing.md)

---

## このプロジェクトについて

globe-map は [maplibre-gl-layers](https://github.com/kekyo/maplibre-gl-layers/) と [massive-sprites](https://github.com/kekyo/massive-sprites/) の成果をもとに開発しています。
どちらかを使ったことがあれば、globe-map の API がよく似ていることに気づくはずです。

## ライセンス

[MIT ライセンス](./LICENSE)
