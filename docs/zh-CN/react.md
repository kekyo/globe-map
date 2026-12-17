# 在 React 中显示地图

在 React 应用中，从 `globe-map/react` 导入两个组件。`GlobeDataProvider` 将地理数据传递给子组件，`GlobeView` 则创建一块用于绘制该数据的画布。本章节的示例可在 React 和 React DOM 应用中使用 `npm install globe-map` 添加该库后运行。

## 将地图放置到页面中

在页面中放置以下组件，将显示以日本附近为中心的地球仪。`GlobeDataProvider` 准备数据，`controls` 启用拖拽、滚轮和触控手势。高度通过 CSS 指定。

```tsx
import { GlobeDataProvider, GlobeView } from 'globe-map/react';

export const MapPanel = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{ view: { lng: 137, lat: 35, z: 12_000_000, bearing: 0 }, antialias: false }}
      style={{ width: '100%', height: 320 }}
      aria-label="日本附近的地球仪"
      controls
    />
  </GlobeDataProvider>
);
```

省略 `controls` 或将其设为 `false` 时，地图仅供查看。设置 `controls={true}` 可用单指平移地图。要在地图上用单指竖直滚动页面，请将上例中的 `controls` 替换为以下属性。

```tsx
controls={{ touch: { mode: 'cooperative', rotate: false } }}
```

此设置允许用双指平移和缩放地图，同时禁用旋转和倾斜。向 `touch.onTap` 传入函数即可选择地点。`GlobeView` 支持[与 `attachPointerControls` 相同的设置](./view-and-controls.md#触控手势)。

## 准备数据并叠加到地图上

要显示道路和地名，请将地图数据数据提供方注册为“数据源”，并将渲染方法指定为“图层”到视图中。接下来是一个使用 OpenStreetMap 栅格瓦片的一页示例。在应用的 HTML 中放置 `<div id="root"></div>`，并在浏览器中运行的 `main.tsx` 中编写以下代码。

在 `GlobeView` 的子组件中调用 `useGlobeSession()` 即可获取该视图的地图。本例中的 `CreditLinks` 订阅了 `map.observeAttributions()`，并根据当前显示的图层署名更新链接和文本。[React 的 useSyncExternalStore](https://react.dev/reference/react/useSyncExternalStore)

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
        aria-label="火车站周边地图"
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

通过 `value={data}` 把已注册数据源的数据对象传给 Provider。当 `onMapChange` 收到准备就绪的地图时，添加图层即可开始加载视图范围内的瓦片。应用创建的 `data` 应由应用在关闭所有使用该数据的视图后释放。如果像第一个示例那样省略 `value`，则由 Provider 负责释放。[配置瓦片和署名](./sources-and-layers.md) · [React 的 createRoot](https://react.dev/reference/react-dom/client/createRoot)

## 在同一页面放置两张地图

在一个 Provider 下放置两个视图，可以在共享数据源的同时，为每个视图选择各自的视角和图层。在上例中，如果要在两个视图中显示相同的瓦片，请在每个视图的 `onMapChange` 中添加引用相同 `osm` 的图层。如果也想分开地理数据，则用不同的 Provider 包裹每个视图。

下一个示例将并排显示东京周边的地球仪和整体图。

`GlobeView` 定义在 `globe-map/react` 中，因此导入并引用它。
东京周边的地图启用了 `controls`，可以通过拖拽、滚轮和触控手势改变视角。
在整体图上滚动滚轮，页面将滚动。`controls` 即使在显示中也可切换。

```tsx
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const Status = () => {
  const session = useGlobeSession();
  if (session.status === 'error') return <p>{String(session.error)}</p>;
  if (session.status === 'loading') return <p>正在准备地图。</p>;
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
      aria-label="东京周边"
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
      aria-label="整体图"
    />
  </GlobeDataProvider>
);
```

大小由 CSS 指定。`className`、`id`、`aria-label`、`onClick` 等会传递给每个画布。

作为 `GlobeView` 的子组件编写的部件（如 `Status`）可以引用该地图。
在 HTML 上，画布将紧随其后排列。如果希望将地图和图例一起布局，请用 `section` 等包含两者的 `GlobeView` 包裹。

## 操作地图

`useGlobeSession()` 返回最近的父级 `GlobeView` 的状态。
`loading` 表示初始化中，`ready` 表示可在 `session.map` 中操作地图，`error` 表示初始化失败，`closed` 表示已释放。
若需等待瓦片加载完成，请订阅地图的 `idle` 事件。

`initialOptions` 是创建地图时的配置。
若要改变视角，请使用 `map.setView(...)`；若要改变画质，请使用 `map.setQuality(...)`。
若要更改初始设置（如抗锯齿等）并重新创建地图，请为 `GlobeView` 指定另一个 `key`。

若要使用地图外的工具栏等进行操作，请使用 `onMapChange`。
参数在地图准备就绪时为 `GlobeMap`，释放时为 `null`。
地图的销毁由 `GlobeView` 执行。

## 接收地点的更新

`usePointState` 订阅该 `GlobeView` 中显示的地点中指定项目的变更。当在双屏中播放不同时刻时，返回各自时刻的位置和属性。
指定 `height` 时，还可获取该视图中所选地形和校正后的高度。
将以下组件作为 `GlobeView` 的子组件，即可从该地图的 `vehicles` 数据源中显示 `bus` 的名称。
即使位置发生变化，名称也不会重新渲染。数据源 ID 在 Provider 传递的数据中是唯一的。

```tsx
import { usePointState } from 'globe-map/react';

const BusName = () => {
  const point = usePointState('vehicles', 'bus', ['attributes']);
  if (point.status === 'error') return <p>{String(point.error)}</p>;
  if (point.status === 'unprepared') return <p>正在等待数据源。</p>;
  if (!point.snapshot) return <p>车辆未注册。</p>;
  return (
    <output>{String(point.snapshot.attributes?.name ?? '名称未设置')}</output>
  );
};
```

`useGlobeData()` 在准备就绪后返回最近的 Provider 的 `GlobeData`。通过其 `addSource` 添加 `points` 或 `vector` 类型的源后，订阅即开始。
只要存在目标源，`status` 即为 `ready`；若点位尚未注册，则 `snapshot` 为 `undefined` [(注册点位)](./points-and-icons.md)。

若要反映外部传入的已注册车辆更新，请使用 `usePointSourceEffect`。
在 Provider 正下方放置一个接收组件，即可将一次输入传递给多个视图。下例中的 `subscribe` 是应用提供的接收函数。
开始订阅时返回一个取消函数，并在订阅期间每次接收到更新时调用 `receive`。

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

最后一个参数列出希望在变化时重新接收的值。
无论依赖值变更、源删除还是卸载，接收都会被取消。
取消后尝试用旧的 `commands` 进行更新时，返回值为 `false`。
重新创建具有相同 ID 的源时，将在新源上开始接收。

## 在服务器端渲染

在服务器端生成的 HTML 包含画布和 `loading` 状态子组件。
WebGL 和 Wasm 的初始化发生在浏览器接管此 HTML 之后。
如果页面被保存在浏览器的前进/后退缓存中，恢复后仍可使用相同的地图 [React 的 hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot)。
