# React で地図を表示する

React アプリでは `globe-map/react` から二つのコンポーネントを読み込みます。`GlobeDataProvider` は地理データを子に渡し、`GlobeView` はそのデータを描くキャンバスを一枚作ります。この章の例は、React と React DOM を使うアプリに `npm install globe-map` でライブラリを追加すると試せます。

## 地図をページに配置する

次のコンポーネントをページに配置すると、日本付近を中心にした地球儀が現れます。`GlobeDataProvider` がデータを用意し、`controls` でドラッグ、ホイール、タッチ操作が有効になります。高さは CSS で指定します。

```tsx
import { GlobeDataProvider, GlobeView } from 'globe-map/react';

export const MapPanel = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{ view: { lng: 137, lat: 35, z: 12_000_000, bearing: 0 }, antialias: false }}
      style={{ width: '100%', height: 320 }}
      aria-label="日本付近の地球儀"
      controls
    />
  </GlobeDataProvider>
);
```

`controls` を省略するか `false` にすると、地図は表示専用です。`controls={true}` では1本指で地図を動かせます。地図の上でも1本指でページを縦にスクロールしたい場合は、上の例の `controls` を次のように書き換えます。

```tsx
controls={{ touch: { mode: 'cooperative', rotate: false } }}
```

この設定では2本指で地図を移動、拡大・縮小できます。回転と傾きは無効です。タップで地点を選ぶには `touch.onTap` に関数を渡します。`GlobeView` は [`attachPointerControls` と同じ設定](./view-and-controls.md#指で地図を動かす)を受け取ります。

## データを準備して地図に重ねる

道路や地名を表示するには、地図データの配信元を「ソース」として登録し、描画方法を「レイヤー」としてビューに指定します。次は OpenStreetMap のラスタータイルを使う一画面の例です。アプリの HTML に `<div id="root"></div>` を置き、ブラウザで実行する `main.tsx` に次のコードを書きます。

`GlobeView` の子で `useGlobeSession()` を呼ぶと、そのビューの地図を取得できます。この例の `CreditLinks` は `map.observeAttributions()` を購読し、表示中のレイヤーの出典に合わせてリンクと本文を更新します。[React の useSyncExternalStore](https://react.dev/reference/react/useSyncExternalStore)

```tsx
import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { createGlobeData, type GlobeMap } from 'globe-map';
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const data = await createGlobeData();
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

const CreditLinks = ({ map }: { map: GlobeMap }) => {
  const { subscribe, getSnapshot } = map.observeAttributions();
  const credits = useSyncExternalStore(subscribe, getSnapshot);
  if (!credits.length) return null;
  return (
    <div style={{ position: 'absolute', right: 0, bottom: 0, background: 'white' }}>
      {credits.map(({ text, url }) => (
        <span key={JSON.stringify([text, url])}>
          {url ? <a href={url}>{text}</a> : text}{' '}
        </span>
      ))}
    </div>
  );
};

const MapCredits = () => {
  const { map } = useGlobeSession();
  return map ? <CreditLinks map={map} /> : null;
};

const root = createRoot(document.getElementById('root')!);
root.render(
  <GlobeDataProvider value={data}>
    <div style={{ position: 'relative' }}>
      <GlobeView
        initialOptions={{ view: { lng: 136.8815, lat: 35.1709, z: 3000, bearing: 0 }, antialias: false }}
        style={{ display: 'block', width: '100%', height: 320 }}
        aria-label="駅周辺の地図"
        controls
        onMapChange={(map) => {
          if (map) map.addLayer({ id: 'basemap', type: 'raster', source: osm });
        }}
      >
        <MapCredits />
      </GlobeView>
    </div>
  </GlobeDataProvider>
);

window.addEventListener('pagehide', (event) => {
  if (event.persisted) return;
  root.unmount();
  data.release();
});
```

`value={data}` で、ソースを登録したデータを Provider に渡します。`onMapChange` に準備済みの地図が届いた時点でレイヤーを追加すると、ビューの表示範囲に応じてタイルの読み込みが始まります。アプリが作った `data` は、そのデータを使う画面をすべて閉じた後にアプリが解放します。最初の例のように `value` を省略した場合は Provider が解放します。[タイルと出典の設定](./sources-and-layers.md)・[React の createRoot](https://react.dev/reference/react-dom/client/createRoot)

## 同じページに二枚の地図を置く

一つの Provider の下にビューを二つ置くと、ソースを共有したまま、それぞれの視点やレイヤーを選べます。上の例で同じタイルを両方に表示するなら、各ビューの `onMapChange` で同じ `osm` を参照するレイヤーを追加します。地理データも分けたい場合は、ビューごとに別の Provider で囲みます。

次の例では東京周辺の地球儀と全体図を並べます。

`GlobeView` は、 `globe-map/react` に定義されているので、これをインポートして参照します。
東京周辺の地図では `controls` を指定しているので、ドラッグ、ホイール、タッチ操作で視点を変えられます。
全体図の上でホイールを回すと、ページがスクロールします。`controls` は表示中も切り替え可能です。

```tsx
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const Status = () => {
  const session = useGlobeSession();
  if (session.status === 'error') return <p>{String(session.error)}</p>;
  if (session.status === 'loading') return <p>地図を準備しています。</p>;
  return null;
};

export const Maps = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{
        antialias: false,
        view: { lng: 139.7, lat: 35.7, z: 200_000, bearing: 0 },
      }}
      style={{ width: '100%', height: 320 }}
      aria-label="東京周辺"
      controls
    >
      <Status />
    </GlobeView>
    <GlobeView
      initialOptions={{
        antialias: false,
        view: { lng: 0, lat: 0, z: 20_000_000, bearing: 0 },
      }}
      style={{ width: '100%', height: 180 }}
      aria-label="全体図"
    />
  </GlobeDataProvider>
);
```

大きさは CSS で指定します。`className`、`id`、`aria-label`、`onClick` などは各キャンバスに渡ります。

`Status` のように `GlobeView` の子として書いた部品は、その地図を参照できます。
HTML 上ではキャンバスの直後に並びます。地図と凡例をまとめて配置したい場合は、両方を含む `GlobeView` を `section` などで囲んでください。

## 地図を操作する

`useGlobeSession()` は最も近い親の `GlobeView` の状態を返します。
`loading` は初期化中、`ready` は `session.map` で地図を操作できる状態、`error` は初期化失敗、`closed` は解放済みです。
タイルの読み込み完了を待つ場合は、地図の `idle` イベントを購読します。

`initialOptions` は地図を作るときの設定です。
表示中に視点を変えるには `map.setView(...)`、画質を変えるには `map.setQuality(...)` を使います。
アンチエイリアスなどの初期設定を変えて地図を作り直す場合は、`GlobeView` に別の `key` を指定します。

地図の外のツールバーなどから操作するには `onMapChange` を使います。
引数は地図の準備ができたときは `GlobeMap`、解放するときは `null` です。
地図の破棄は `GlobeView` が行います。

## 地点の更新を受け取る

`usePointState` は、その `GlobeView` に表示している地点のうち、指定した項目の変更を購読します。二画面で異なる時刻を再生しているときは、それぞれの時刻の位置と属性を返します。
`height` を指定すると、そのビューで選んだ地形や補正を反映した高さも取得できます。
次の部品を `GlobeView` の子に置くと、その地図の `vehicles` ソースから `bus` の名前を表示できます。
位置だけが変わっても、名前の表示は再描画されません。ソースの ID は Provider が渡すデータの中で一意です。

```tsx
import { usePointState } from 'globe-map/react';

const BusName = () => {
  const point = usePointState('vehicles', 'bus', ['attributes']);
  if (point.status === 'error') return <p>{String(point.error)}</p>;
  if (point.status === 'unprepared') return <p>ソースを待っています。</p>;
  if (!point.snapshot) return <p>車両は未登録です。</p>;
  return (
    <output>{String(point.snapshot.attributes?.name ?? '名称未設定')}</output>
  );
};
```

`useGlobeData()` は準備が済むと最も近い Provider の `GlobeData` を返します。その `addSource` で `points` または `vector` のソースを追加すると、購読が始まります。
対象のソースがある間は `status` が `ready` になり、地点が未登録なら `snapshot` は `undefined` です [(地点を登録する)](./points-and-icons.md)。

登録済みの車両に外から届いた更新を反映するには `usePointSourceEffect` を使います。
受信部品を Provider 直下に一つ置けば、複数のビューに一回の入力が届きます。次の例の `subscribe` はアプリが用意する受信関数です。
購読を始めるときに解除用の関数を返し、購読中に更新を一件受け取るたびに `receive` を呼びます。

```tsx
import type { PointUpdate } from 'globe-map';
import { usePointSourceEffect } from 'globe-map/react';

type Subscribe = (receive: (update: PointUpdate) => void) => () => void;

const VehicleFeed = ({ subscribe }: { subscribe: Subscribe }) => {
  usePointSourceEffect(
    'vehicles',
    (commands) =>
      subscribe((update) => {
        commands.updateMany([update]);
      }),
    [subscribe]
  );
  return null;
};
```

最後の引数には変わったときに受信をやり直したい値を並べます。
依存値の変更、ソースの削除、アンマウントのいずれでも受信は解除されます。
解除後に古い `commands` で更新しようとした場合の戻り値は `false` です。
同じ ID のソースを再作成すると、新しいソースで受信が始まります。

## サーバーで描画する

サーバーで生成する HTML にはキャンバスと `loading` 状態の子部品が含まれます。
WebGL と Wasm の初期化は、ブラウザーがこの HTML を引き継いだあとです。
ブラウザーの戻る・進むキャッシュにページが保存された場合は、復元後も同じ地図を使えます [(React の hydrateRoot)](https://react.dev/reference/react-dom/client/hydrateRoot)。
