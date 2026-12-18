# 照明・星空・描画品質

光の向きをカメラに対して固定することも、日時を指定して太陽の方向から地表を照らすこともできます。以下の例は、チュートリアルで赤道上に四角形を描いた `main.ts` に追加します。[地球儀に四角形を描く](./tutorial.md#地球儀に四角形を描く)

## 昼と夜を切り替える

赤道上の経度 0 度付近に正面を向け、3月20日の正午と、その12時間後の地表を見比べます。`utcTimeMs` は協定世界時（UTC）の Unix 時刻をミリ秒で指定します。

```ts
const noon = Date.UTC(2026, 2, 20, 12);
const midnight = noon + 12 * 60 * 60 * 1000;
map.setLighting({ mode: 'sunlight', utcTimeMs: noon, ambient: 0.12, softness: 0.2 });
map.setStars({ ...map.getStars(), brightness: 0.6 });

const changeTime = document.createElement('button');
changeTime.textContent = '昼と夜を切り替える';
let isDay = true;
changeTime.onclick = () => {
  isDay = !isDay;
  map.setSunlightTime(isDay ? noon : midnight);
};
canvas.after(changeTime);
```

![同じ経緯度と高度から見た地球儀。左は正午で青い地表が明るく、右は12時間後で地表が暗い。](../../images/sunlight.png)

`ambient` は光が直接当たらない場所の明るさ、`softness` は明暗の境界のなだらかさです。日時はアプリが `setSunlightTime` を呼ぶと変わります。視点を動かしても、指定した日時に対する太陽の方向は保たれます。チュートリアルで使った `fixed` はカメラから見た向きに光を固定します。タイルの元の色をそのまま描くには `map.setLighting({ mode: 'none' })` を使います。

星空は地表の照明と別に設定できます。`setStars` には一式の設定を渡すので、一部を変更するときは `getStars()` で現在値を引き継ぎます。

照明の設定を画面に表示するには `getLighting()` で現在値を読みます。設定パネルを地図と連動させる場合は `observeLighting()` と `observeStars()` を購読できます。どちらも設定が変わったときに通知するので、カメラが動くたびに設定パネルを書き直す必要がありません。

## 建物の陰影と、建物が落とす影

照明を `fixed` または `sunlight` にすると、光に面した壁や屋根が明るくなります。光に背を向けた壁にも、面の向きに応じて明るさの差が付きます。MVT の建物と、高さを指定した `fill` レイヤーで使えます。

建物が地面や隣の建物に落とす影も描くには、`shadowStrength` を指定します。同じ建物でも、中庭の壁のように光が遮られる面には影が落ちます。

```ts
map.setLighting({
  mode: 'fixed',
  directionToLight: [-0.6, 0.6, 1],
  ambient: 0.25,
  softness: 0.2,
  extrusionShading: true,
  shadowStrength: 0.75,
});
```

`shadowStrength` は 0 から 1 の範囲で影の濃さを指定します。既定値は 0 です。このときは影を描くための処理を省きます。1 では光が完全に遮られた面に `ambient` で指定した明るさだけが残ります。

影の輪郭を細かく描くには `map.setQuality({ shadowQuality: 'high' })` を使います。影用の画像が標準の1024×1024画素から2048×2048画素になり、GPU のメモリ使用量と描画負荷が増えます。表示中に `map.setQuality({ shadowQuality: 'standard' })` で標準に戻せます。OSM サンプルでは「Cast building shadows」で影を表示し、「High-quality shadows」で画質を切り替えます。

壁と屋根をそれぞれ一定の色で塗り分けたいときは、`extrusionShading` を `false` にします。壁は屋根より暗い色になり、建物が落とす影の濃さは引き続き `shadowStrength` で調整できます。

## 画質と実際の描画サイズ

`setQuality` には変更したい項目を渡します。次の例では描画に使うピクセル比の上限を 1 にします。高密度の画面でも地球儀の表示サイズは CSS で指定した大きさです。

```ts
const stopInfo = map.on('render', () => {
  const info = map.getRenderingInfo();
  console.log(info.width, info.height, info.wasm, info.antialias);
  stopInfo();
});
map.setQuality({ maxPixelRatio: 1, textureFiltering: 'trilinear' });
```

`width` と `height` は描画バッファーの実ピクセル数です。`tileResolutionScale` は画面に対してどの細かさの画像タイルを選ぶかを決める倍率です。`geometryErrorPixels` には曲面を三角形で近似するときに許容する画面上の誤差を指定します。値を小さくするほど細かい形状が必要になります。

`createGlobeData({ wasm: 'auto' })` は、ブラウザが複数の値を一命令で処理する SIMD に対応していれば `'simd'`、それ以外では `'scalar'` を選びます。`'auto'` は既定値です。このデータを使う各ビューでは、`map.getRenderingInfo().wasm` で選ばれた方式を確認できます。

輪郭のギザギザを抑える `antialias` は `data.createGlobeMap(canvas, options)` の `options` に指定します。キャンバスが初めて WebGL2 コンテキストを取得するときに適用されます。globe-map のマルチサンプル描画には `OES_shader_multisample_interpolation` 拡張が必要です。チュートリアルでは `antialias: false` を指定しています。[WebGL 拡張の仕様](https://registry.khronos.org/webgl/extensions/OES_shader_multisample_interpolation/)・[地球儀の初期化オプション](../../globe-map/src/types.ts)

## 同じ条件で描画を計測する

`globe-map/benchmark` の `createBenchmark` では地点数、更新件数、カメラの動きなどを指定して複数フレームを計測できます。「ラスタータイルを表示する」で使った PNG を `public/tiles/0/0/0.png` に用意し、次の例を追加してください。計測用のキャンバスでも最初に `getContext` でアンチエイリアスを無効にしています。[サンプルタイルの準備](./sources-and-layers.md#ラスタータイルを表示する)

```ts
import { createBenchmark } from 'globe-map/benchmark';

const benchCanvas = document.createElement('canvas');
benchCanvas.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(benchCanvas);
benchCanvas.getContext('webgl2', { alpha: false, antialias: false });

const session = await createBenchmark(benchCanvas, {
  wasm: 'scalar', pointCount: 200, updatedPointCount: 100,
  seed: 1, warmupFrames: 5, frames: 30, cameraMotion: true,
  reference: 'local-example',
  source: {
    tilingScheme: 'web-mercator', urlTemplate: '/tiles/{z}/{x}/{y}.png',
    tileSize: 256, minZoom: 0, maxZoom: 0,
  },
  onState: (state) => {
    if (state === 'completed' || state === 'aborted') {
      const report = session.getResult();
      console.log(report?.valid, report?.frames.length, report?.reason);
    }
  },
});
session.start();
window.addEventListener('pagehide', () => session.release(), { once: true });
```

最初の5フレームを除いた30フレームを記録します。完走するとコンソールの先頭に `true` と `30` が出ます。タブを隠したり、計測中にキャンバスの寸法を変えたりすると記録は中断され、理由が結果に入ります。比較する際は同じタイル、地点数、画面サイズ、乱数の種を使い、`reference` に環境やビルドを識別できる名前を付けてください。

アプリで実際に使うソースやカメラ操作を計測したい場合は、同じ `globe-map/benchmark` の `createObservedGlobeData` を使います。データを登録して `createObservedView` でビューを作り、戻り値の `setRecording(true)` で記録を始めると、フレームごとの計測値をコールバックで受け取れます。`resources()` ではその時点のメモリや描画リソースを確認できます。再生時刻や目盛りの計算だけを計測する場合は `createObservedTimelineCalculation` と `createObservedTimelineMarksCalculation` が使えます。[計測 API の引数と戻り値](../../globe-map/src/benchmark.ts)

## 描画命令と GPU の処理時間を計測する

`createObservedView` で作ったビューでは `startGpuMeasurement()` で WebGL の計測を始められます。次の例では新しいキャンバスを用意し、最初の描画が終わるまでの結果を取得します。`setRecording` とは別にビューごとに計測できます。

```ts
import { createObservedGlobeData } from 'globe-map/benchmark';

const surface = document.createElement('canvas');
surface.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(surface);
const dataset = await createObservedGlobeData();
const view = dataset.createObservedView(surface, {
  view: { lng: 0, lat: 0, z: 12000000, bearing: 0 },
}, () => {}, () => {});
try {
  const interval = view.startGpuMeasurement();
  await new Promise<void>((resolve) => {
    const off = view.map.on('idle', () => {
      off();
      resolve();
    });
  });
  const result = await interval.stop();
  console.log(result.drawArrays, result.drawElements, result.submitMs);
  console.log(result.peakTextureBytes, result.samples, result.status);
} finally {
  view.map.release();
  dataset.release();
}
```

`stop()` を呼んだ時点で集計が止まり、GPU の結果を受け取ると次の計測を始められます。待ち時間の上限は既定で5秒です。`startGpuMeasurement(1000)` と指定すれば1秒に変更できます。

| 調べたいこと | 結果の読み方 |
| --- | --- |
| 描画命令の回数 | `drawArrays` と `drawElements` は通常の描画、`drawArraysInstanced` と `drawElementsInstanced` は同じ形をまとめて描く命令の回数です。 |
| CPU の処理時間 | `submitMs` は4種類の描画命令の呼び出しに費やした時間の合計です。単位はミリ秒です。 |
| プログラムの数 | `programCreations` は計測中に作成した数、`programs` は終了時に残っていた数です。 |
| テクスチャの容量 | 開始時は `textureBytesAtStart`、終了時は `textureBytes`、計測中の最大値は `peakTextureBytes` です。単位はバイトです。 |

テクスチャの容量は画像の寸法と形式から計算します。対象は RGBA8、RGBA32F、R32F、R32UI の2次元テクスチャで、縮小表示用の画像と画面の色を保存する画像も含みます。奥行きや描画用のバッファは除きます。GPU の物理メモリや WebAssembly の使用量とは別の値です。計測中以外にも `view.resources().gpu` で現在の容量とプログラム数を確認できます。

`samples` にはフレームごとの計測結果が順に入ります。`status` が `ready` のとき、`ms` は描画命令の開始から完了までに GPU 上で経過したミリ秒数です。命令の到着を待つ時間も含みます。計測できなかった場合は `ms` が `null` になり、`status` で理由を確認できます。例えば [WebGL のタイマー拡張](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/) が使えない場合は `unsupported`、時計が不連続になった場合は `disjoint`、待ち時間を超えた場合は `timeout` です。同じ WebGL コンテキストで別の経過時間計測を並行して行わないでください。

計測区間全体の `result.status` は通常 `complete` です。コンテキストを失ったときは `context-lost`、ビューを閉じたときは `released` になり、未完了の計測を中止します。コンテキストの復元後は新しい計測区間を開始できます。

## 建物とラベルの前後関係

既定では、手前に建物があると、地名や道路名のうち建物と重なった部分が隠れます。文字の大きさは画面上で一定です。MVT の地名・道路名と POI の記号は、配置した地点の奥行きでカメラに正対します。`setLineLabels()` で経路に沿わせた画像は、経路上の奥行きに従います。ラスター画像に含まれる文字は、その画像と一緒に地表に描かれます。

施設や住所を示す点が、同じ MVT ベースマップに描かれた建物1棟の内側にあると、その建物の屋根や壁に重なっても文字と記号が見えます。手前に別の建物があれば、重なった部分は隠れます。中庭や建物の境界にある点、複数の建物に含まれる点には通常の前後関係を使います。

地形や地平線から見えるラベルを建物の前にも表示したいときは、地図作成時に `labelDepthMode: "overlay"` を指定します。表示中の地図では `map.setLabelDepthMode("overlay")` で切り替え、`"scene"` で元に戻せます。OSM サンプルでは、ベクター表示の「Always show labels in front」で切り替えられます。
