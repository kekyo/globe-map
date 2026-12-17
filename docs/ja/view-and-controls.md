# 視点の変更と地表の座標

カメラの位置を経度 `lng`、緯度 `lat`、高度 `z` で指定します。経緯度は度、高度はメートルです。以下の例では、チュートリアルで四角形を描いた `main.ts` の `map` と `canvas` を使います。[地球儀に四角形を描く](./tutorial.md#地球儀に四角形を描く)

## カメラを移動する

`setView` には変更したい項目だけを渡せます。次の例では高度を下げ、北から時計回りに 25 度向きを変えます。`pitch` は真下を 0 度として地平線に向かって傾ける角度です。指定できる傾きは高度によって変わります。

```ts
map.setView({ z: 8_000_000, bearing: 25, pitch: 8 });
console.log(map.getView());
```

初期視点は最初のフレームから指定した位置に表示されます。`setView`、`rotateBy`、`tiltBy`、`scaleAltitude` は既定で 180 ミリ秒かけて目標に到達します。途中で同じ項目を指定すると、その時点の表示値から新しい目標に向かいます。`getView()` は現在の表示値を返し、たとえば `getViewInterpolationState().bearing.target` は目標の方位を返します。

時間を変えるには、地図の作成時に `cameraMotion: { durationMs: 250 }` を指定します。`cameraMotion: false` を指定すると、補間を明示していない操作は即座に反映されます。項目ごとに `map.setView({ bearing: { value: 90, interpolation: null } })` で即時動作を選ぶこともできます。

地表の一点を中心に拡大・縮小するには `map.zoomBy(0.5, { x, y })` のように倍率と画面上の位置を渡します。倍率 0.5 では高度が半分になります。計算した高度が地図の最低高度を下回るときは、最低高度で止まります。経緯度を保ったまま高度を変えるには `map.scaleAltitude(0.5)` を使います。

高度に上限と下限を設ける場合は、地図の作成時に `limits: { minAltitude: 200, maxAltitude: 8_000_000 }` のように両方をメートルで指定します。「街区まで拡大」などのボタンから既知の高度に移るには `map.zoomTo(1200)`、一定の角度ずつ向きを変えるには `map.rotateBy(15)` や `map.tiltBy(5)` を使えます。

`panBy` と `orientBy` はつかんだ地表の点を画面上の指定位置まで移動します。`zoomTo` と `zoomBy` は各フレームでポインター直下の地表の点を保ちます。ズームでは高度を対数で補間します。連続してホイールを回すと、それまでの目標高度に次の倍率を掛けます。地平線や緯度の上限で指定した位置を追えなくなると、追従可能な範囲で移動します。

## ポインターで操作する

チュートリアルの `attachPointerControls(map, canvas)` で次の操作が有効になります。

| 操作 | 地図の動き |
| --- | --- |
| 地表をドラッグ | つかんだ地点がポインターについてくる |
| ホイール | ポインターの位置を中心に拡大・縮小する |
| Shift を押しながら地表をドラッグ | 画面中央に見える地表の点を中心に方位を変える |
| Ctrl を押しながら上下にドラッグ | 上に動かすと地平線の方向へ傾き、下に動かすと真下に戻る |
| Ctrl を押しながらホイール | 視点の経緯度を保って高度を変える |

パンと Shift＋ドラッグで回転したときは、素早く動かして離すと短く滑って止まります。地図を傾けて回転させても、ドラッグを始めたときに中央に見えていた地表の点は、慣性で回転している間も中央に留まります。速度はマウスのイベントに記録された時刻と位置から求めます。直近の入力が少ないとき、微調整したとき、ポインターを止めてから離したときは、その位置で止まります。滑る距離は離す直前に実際に動かした距離に応じて制限されます。次のドラッグやフォーカスの移動で滑走は終了します。カメラ補間を使いながら慣性だけを止めるには、地図の作成時に `cameraMotion: { inertia: false }` を指定します。

ドラッグとホイールに割り当てるキーは、ビューごとに変更できます。回転と傾きには別々のキーを指定します。両方を押してドラッグすると、先に押したキーの操作がポインターを離すまで続きます。押した順序が分からないときは傾きが優先されます。選べるキーは `Shift`、`Control`、`Alt`、`Super` です。Command キーや Windows キーには `Super` を指定します。

```ts
const controls = attachPointerControls(map, canvas, {
  modifiers: { rotateDrag: "Alt", pitchDrag: "Super", altitudeWheel: "Control" },
});
```

React の `GlobeView` では同じ設定を `controls` プロパティに渡せます。

インタラクションを一時的に止めるには、`attachPointerControls` が返した `controls.release()` を呼びます。ほかの部品からの `setView` や `zoomTo` は引き続き使えます。ポインター操作を再開するときは同じキャンバスに改めて `attachPointerControls` を呼びます。

### 指で地図を動かす

`attachPointerControls(map, canvas)` の既定のタッチ操作は `direct` です。1本指で地図を動かし、素早く離すと短く滑ります。2本の指を置くと、指の中点にある地表をつかめます。

- 指の間隔を広げると拡大し、狭めると縮小します。中点を移動しながら拡大・縮小や回転ができます。
- 最初に2本の指を揃えて上へ動かすと地平線の方向へ傾き、下へ動かすと真下に戻ります。傾きの調整から別の操作に移るには、いったん指を離します。
- ひねりが15°を超えると、超えた分だけ回転します。20°ひねると地図は5°回り、その後は小さな逆向きの動きにも追従します。指の間隔が48 CSS ピクセル未満の間は回転を休止し、指を離すと回転が止まります。

`touch.rotationThreshold` には回転を始める角度を0以上の度数で指定します。`touch.rotate`、`touch.zoom`、`touch.pitch` をそれぞれ `false` にすると、回転、指の開閉によるズーム、傾きを個別に無効にできます。

### ページをスクロールしながら地図を使う

縦に長いページでは、地図ごとに `cooperative` を選べます。1本指でページを縦にスクロールし、地図を動かすときはスクロールが始まる前に2本の指を置きます。[ブラウザがスクロールを始めた後](https://www.w3.org/TR/pointerevents3/#determining-supported-direct-manipulation-behavior)は、指を置き直してください。上下にも地図を動かせるよう、このモードでは傾きが既定で無効です。`pitch: true` で有効にできます。

次の例ではタップした地点の地表を調べます。`onTap` が受け取る位置は、キャンバスの描画領域の左上を原点とする CSS ピクセル座標です。

```ts
const controls = attachPointerControls(map, canvas, {
  touch: {
    mode: 'cooperative',
    onTap: point => console.log(map.pickSurface(point)),
  },
});
```

2回のタップの間隔が300 ミリ秒以内で、位置の差が24 CSS ピクセル以内なら、2回目の位置を中心に高度を半分にします。最低高度とカメラ補間の設定は `zoomBy` と同じです。

タップ中に指が4 CSS ピクセルまで動いても、地図は動きません。1回だけタップすると、ダブルタップの判定後に `onTap` が一度だけ呼ばれます。ダブルタップ、ドラッグ、2本指の操作では呼ばれません。`doubleTapZoom: false` でダブルタップによる拡大を無効にすると、タップした指を離した時点で通知を受け取れます。

## クリックした地点を調べる

`pickSurface` は画面上の位置から、描画されている地表の経度・緯度・高さを返します。宇宙やキャンバスの外を指すと `null` を返します。次の例は、枠線、内側の余白、CSS 変形のないキャンバスで使えます。

```ts
canvas.addEventListener('click', (event) => {
  if (event.pointerType === 'touch') return; // タッチでの選択は onTap で扱う。
  const rect = canvas.getBoundingClientRect();
  const ground = map.pickSurface({
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  });
  if (ground) console.log(ground.lng, ground.lat, ground.z);
});
```

画面座標はキャンバスの描画領域の左上が原点で、単位は CSS ピクセルです。経緯度だけを求めるときは `unproject`、経緯度から画面上の位置を求めるときは `project` を使います。`project` も、その地点が見えない場合は `null` を返します。

視点の変化に別の UI を連動させる場合は、`map.on('viewchange', listener)` で変更後の視点を受け取れます。戻り値の関数を呼ぶと購読を解除できます。

移動の目標と現在位置を同時に示したい UI には `map.observeViewInterpolation()` が使えます。`getSnapshot()` で `z.current` と `z.target` を読み、`subscribe` でその変化を購読します。キャンバスの表示サイズを変更した直後に、次の描画に合わせて画面座標を更新したい場合は `map.resize()` を呼べます。
