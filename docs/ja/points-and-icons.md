# 地点にアイコンとラベルを表示する

地点の ID と座標を `points` ソースに登録し、`icons` レイヤーで画像を描きます。同じソースに複数のレイヤーを重ねると、同じ地点に異なる大きさや向きの画像を表示できます。

## 画面上のアイコンや地名を選ぶ

`map.pickSymbol({ x, y })` は、最後に描画した画面で指定位置に重なる記号のうち、最前面のものを返します。座標の単位はキャンバス左上からの CSS ピクセルです。対象がなければ `undefined` を返します。クリックとタップを同じ関数で扱えます。

結果の `layerId` は表示レイヤーの ID です。`kind` が `icon` なら `id` は地点 ID、`line-label` なら経路ラベルに指定した ID です。経路ラベルの ID を省くと画像 ID を使います。ベクタータイルの地名や記号は `sourceLayer` と `featureId` から元の地物を調べられます。

重なりを避けたいレイヤーに同じ `group` を指定すると、`priority` が大きい順に表示場所を確保します。既定値は 0 です。同順位なら上のレイヤーが優先されます。次の例では町を選んだときだけ、その町を都市より優先します。

```ts
map.setSymbolLayout('cities', { group: 'names', priority: 10 });
map.setSymbolLayout('towns', { group: 'names', preferredId: townId });
map.setSymbolLayout('towns', { group: 'names' }); // 選択を解除
map.setSymbolLayout('towns', null); // 他のレイヤーとの重なりを許す
```

## 地点にマーカーを置く

チュートリアルで赤道上に四角形を描いた `main.ts` の末尾に次の例を追加すると、四角形の左側に黄色い矢印が現れます。この例はブラウザで矢印を描きます。手元に画像がある場合は `addIcon` の `image` にその URL を渡せます。[地球儀に四角形を描く](./tutorial.md#地球儀に四角形を描く)

```ts
const symbol = document.createElement('canvas');
symbol.width = symbol.height = 24;
const pen = symbol.getContext('2d')!;
pen.fillStyle = '#ffeb74';
pen.beginPath();
pen.moveTo(12, 1);
pen.lineTo(22, 22);
pen.lineTo(12, 17);
pen.lineTo(2, 22);
pen.closePath();
pen.fill();
const arrow = await data.addIcon({ id: 'arrow', image: pen.getImageData(0, 0, 24, 24) });

const points = data.addSource({ id: 'vehicles', type: 'points' });
points.add([{ id: 'vehicle', lng: -16, lat: 4, z: 0 }]);
const icons = map.addLayer({
  id: 'markers', type: 'icons', source: points,
  style: { image: arrow, width: 24, height: 24, mode: 'billboard' },
});
```

既定の `billboard` は画面に正対し、`surface` は地表に沿います。`width` と `height` の単位は既定で CSS ピクセルです。実寸で描くときは `sizeUnit: 'meters'` を指定します。地図の座標に重ねる画像内の位置は `anchor` で指定でき、`[0.5, 0.5]` が中央、`[0.5, 1]` が下辺の中央です。

## 地点を移動する

同じ ID を指定して位置を更新すると、矢印が四角形の右に移ります。矢印の向きはレイヤーで変更できます。個々の地点の `rotation` は時計回りの角度です。

地理的な進行方位で矢印を回すときは、`rotation` に北を0度とする時計回りの角度を指定します。たとえば東へ進む矢印は `rotation: 90` です。ビルボードの向きは `rotationAlignment` で選べます。

- `icons.setStyle({ mode: 'billboard', rotationAlignment: 'bearing' })` は進行方位からカメラの方位角を引きます。東が画面の上なら東へ進む矢印は上を向き、地図の傾きだけを変えても角度を保ちます。
- `icons.setStyle({ mode: 'billboard-perspective', rotationAlignment: 'map' })` は、各地点の進行方向を画面に投影します。地図を傾けたときも矢印の先端が画面上の進行方向を向きます。

既定の `rotationAlignment: 'image'` は画像の上方向を基準に回転します。

```ts
points.update({ id: 'vehicle', lng: 16, lat: 4 });
icons.setFeatureStyles([{ id: 'vehicle', rotation: 90 }]);
```

地点を取り除くには `points.remove(['vehicle'])` を使います。地点を残してアイコンをまとめて隠すには `icons.setState({ visible: false })` を指定します。

## 地点の名前を一覧に出す

名称など地物に属する情報は地点の `attributes` に保存できます。次の例は名称を設定し、地図の横にある一覧でも使えるように、その変更を購読します。

```ts
points.update({ id: 'vehicle', attributes: { name: '巡回車' } });
const point = points.observePoint('vehicle', ['attributes']);
const showName = () => console.log(point.getSnapshot()?.attributes?.name);
showName();
const stopName = point.subscribe(showName);
// 一覧を閉じるときに stopName() を呼ぶ。
```

購読する項目に `current` を加えると表示座標の変更も届きます。一回だけ読むときは `getPointState(id)`、複数の ID をまとめて読むときは `getPointStates(ids)` を使います。履歴を再生している地図から読む場合は、`map.getPointView(points)` に対して同じ操作を行います。[タイムライン](./timeline.md)

地点の名前や座標はビュー間で共有されます。色や向きはレイヤーごとの設定です。`icons.setStyle(...)` はレイヤーの既定値を変え、`setFeatureStyles(...)` は指定した地点だけに設定を追加します。`getFeatureStyle(id)` で適用中の値を読み、`clearFeatureStyles([id])` で地点を既定の表示に戻せます。

## 座標をまとめて更新する

複数の地点に別々の変更を適用するときは、地点ごとに ID と変更したい項目を並べて `points.updateMany(...)` に渡します。次の例は巡回車の経緯度と車庫の高さを一度に更新します。

```ts
points.add([{ id: 'depot', lng: 12, lat: 4, z: 0 }]);
points.updateMany([
  { id: 'vehicle', lng: 16, lat: 4 },
  { id: 'depot', z: 12 },
]);
```

同じ地点群の座標が経度と緯度の列で繰り返し届く場合は、先に `createCoordinateBatch(ids)` で登録順を決めておくと、更新のたびに ID を渡す手間が省けます。

```ts
const batch = points.createCoordinateBatch(['vehicle']);
batch.update({ lng: Float64Array.of(16), lat: Float64Array.of(4) });
batch.release();
```

経度だけを渡せば緯度と高さを保持します。地点を削除して同じ ID で作り直した場合、以前の登録を使った更新は `false` を返します。その地点を更新するには、新しい登録を作ってください。

## 動く地点をカメラで追う

同じ地点の経緯度と向きを更新しながら、その地点を地図の中央に表示できます。次の例は、矢印が移動しながら90度回る1秒間、カメラの方位も矢印とともに変えます。

```ts
const t = performance.now();
const smooth = { mode: 'feedback', durationMs: 1000 } as const;
map.setCameraTracking({ source: points, id: 'vehicle', headingLayer: icons });
points.update({
  id: 'vehicle',
  lng: { value: 18, interpolation: smooth },
  lat: { value: 5, interpolation: smooth },
}, t);
icons.setFeatureStyles([{
  id: 'vehicle', rotation: { value: 180, interpolation: smooth },
}], t);
```

位置だけを追うときは `headingLayer` を省きます。地図は各フレームで補間した値を使うので、入力と入力の間も同じ地点を追えます。追従の基準は地球の基準球面上の経緯度です。高度と傾きはカメラ側で調整できます。地図を複数開いた場合はビューごとに追従先を選べます。`map.setCameraTracking(null)` で解除できます。追従中の地点を削除すると、後で同じIDを使っても追従は再開しません。

## 矢印に別の画像と引き出し線を付ける

画像の中で地図に固定する位置をアンカーと呼びます。次の例は、各矢印の中心から右に36ピクセル離れた位置に小さな矢印を置き、両者を線で結びます。主画像の下端をアンカーにしたので、主画像を回すと線の始点も移動します。同じ画像を2回使う場合も、別々の画像を登録する場合も指定方法は同じです。

```ts
icons.setStyle({ anchor: [0.5, 1] });
icons.setLinkedImages([{
  id: 'pointer', image: arrow, width: 12, height: 12,
  mode: 'billboard', origin: { at: 'center' },
  distance: 36, bearing: 90, order: 1,
  leaderLine: { width: 2, color: [1, 1, 1, 1] },
}]);
const smoothOrbit = { mode: 'feedback', durationMs: 1200 } as const;
icons.updateLinkedImage('pointer', {
  bearing: { value: 180, interpolation: smoothOrbit },
  rotation: { value: 90, interpolation: smoothOrbit },
});
```

`bearing` は親から見て子を置く方位、`rotation` は子自身のアンカーを中心とする回転角です。子が `billboard` または `billboard-perspective` なら、画面の上を0度として時計回りに方位を指定します。地図を傾けても、同じ距離で子を一周させると画面上では円を描きます。子が `surface` なら親画像の平面上を回るので、地図を傾けると地表に沿った軌道は奥行き方向に縮んで見えます。

距離（`distance`）と不透明度（`opacity`）にも別々の補間を指定できます。原点を親のアンカーにするには `origin: { at: 'anchor' }`、別の副画像を親にするには `origin: { image: 'pointer', at: 'center' }` を渡します。距離と線幅はレイヤーの `sizeUnit` と同じ単位です。

子画像の大きさを変えるには、`icons.updateLinkedImage('pointer', { width: 18, height: 18 })` を使います。引き出し線を付けた画像では `leaderLineWidth` で線の太さも変えられます。画像の大きさと線の太さを変えても、親子の間の距離や進行中の回転は保たれます。

`order` が小さい画像から描きます。主画像は0、線は両端の画像よりも背面です。親と子の表示モードは個別に選べます。`surface` は地表に沿って画像を描きます。`billboard` と `billboard-perspective` はどちらも画面に平行に描き、後者は各地点からカメラを見た方角を画像の向きに反映します。地点ごとに別の文字や記号を置くときは、副画像に `featureImages: [{ id: 'vehicle', image: arrow }]` の形で画像を指定します。`icons.setLinkedImages([])` で副画像と線をまとめて消せます。

回転する画像の上に文字を載せるには、文字の画像に `mode: 'parent-image'` を指定します。このモードでは親画像の上方向が `bearing` と `rotation` の基準です。たとえば `bearing: 90` で右側に置いた文字は、親が回転する途中も画像の右側に表示されます。

背景と文字をこの方法で重ねたラベルは、地点ごとにまとまり、奥のラベルから順に描かれます。2つのラベルが重なると、手前の背景が奥の文字を覆います。背景が半透明なら、その分だけ奥の文字が透けます。文字の `order` は1つのラベルの中での順番を、背景の `order` はラベル全体を他の画像と重ねる順番を決めます。

## カメラからの距離に応じてアイコンを薄くする

`icons.setDistanceFade` に、薄くなり始める距離（`startMeters`）と完全に消える距離（`endMeters`）をメートル単位で指定します。開始距離は0以上、終了距離は開始距離より大きい有限の値を指定してください。

```ts
icons.setDistanceFade({
  startMeters: 8500,
  endMeters: 10000,
  features: [{ id: 'vehicle', startMeters: 4250, endMeters: 5000 }],
});
```

この例では、カメラから8,500 m以内の地点は元の不透明度で表示され、9,250 mで半分、10,000 m以上で透明になります。`vehicle` だけは4,250 mから薄くなり、5,000 mで消えます。

距離にはカメラと地点の高低差も含まれます。カメラや地点が動くと、各ビューで描画中の位置に応じて不透明度が変わります。同じ地点に属する副画像や引き出し線にも、それぞれの不透明度に同じ係数が掛かります。`icons.setDistanceFade(null)` で距離によるフェードを解除できます。

## 線に沿って文字を描く

道や航路に沿って文字を表示するときは、横書きの文字列を画像にして `addIcon` で登録します。次の例は四角形の南側に「航路」を表示します。`width` と `height` は画面上の CSS ピクセル数です。経路にはラベルの幅を収められる長さが必要です。

```ts
const labelCanvas = document.createElement('canvas');
labelCanvas.width = 64;
labelCanvas.height = 24;
const ink = labelCanvas.getContext('2d')!;
ink.font = '20px sans-serif';
ink.fillStyle = 'white';
ink.textAlign = 'center';
ink.textBaseline = 'middle';
ink.fillText('航路', 32, 12);
const caption = await data.addIcon({
  id: 'route-label', image: ink.getImageData(0, 0, 64, 24),
});
icons.setLineLabels([{
  image: caption, width: 64, height: 24,
  path: data.createLineLabelPath([
    { lng: -22, lat: -12 }, { lng: 0, lat: -15 }, { lng: 22, lat: -12 },
  ]),
}]);
```

経路ラベルは、画面上で最も長く続いて見える区間の中点に現れ、経路の曲がりに沿って向きを変えます。各ラベルに `placement: 'fixed'` を指定すると、渡した経路全体の中点に位置を固定できます。中心が画面外や地形の陰に入ると、そのラベルは表示されません。`rotation: 'viewport'` を指定すると、どちらの配置でも文字を水平に保ちます。

`data.createLineLabelPath` が返す経路は、同じデータを使うほかのビューでも表示できます。`setLineLabels` はそのレイヤーのラベルをまとめて置き換えます。`icons.setLineLabels([])` で消去できます。

![右向きの黄色い矢印と、経路に沿って並んだ「航路」の文字](../../images/marker-and-label.png)
