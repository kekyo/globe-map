# 公共 API 概览

如果是第一次创建地图，可以跟着教程显示地球仪并在地图上添加图钉和连线。如果已有地图，请从下表选择要执行的操作。[教程](./tutorial.md)

## 数据与显示的关系

将 `createGlobeData()` 返回的 `GlobeData` 中的地图瓦片数据提供方和地点坐标注册为“数据源”。`data.createGlobeMap(canvas, options)` 返回的 `GlobeMap` 是单个画布对应的“视图”。向视图添加“图层”将决定如何绘制哪些数据源。同一数据源可以在某个视图中以线条形式绘制，而在另一个视图中以填充形式绘制。

| 想要实现的功能 | 调用的 API | 使用方法 |
| --- | --- | --- |
| 打开地图前查看数据源图层 | `readMvtMetadata` | [矢量瓦片](./sources-and-layers.md) |
| 按当前视图加载高程瓦片 | `map.createTerrainProvider` | [地形](./terrain-and-heights.md) |
| 导入 GeoJSON 要素 | `convertGeoJson`, `source.replaceGeometry` | [矢量](./vector-layers.md) |
| 筛选要素并连接线段 | `setFeatureFilter`, `getDisplayedFeatureIds`, `getJoinedLines` | [矢量瓦片](./sources-and-layers.md) |
| 选取图标和标注 | `map.setSymbolLayout`, `map.pickSymbol` | [点和图标](./points-and-icons.md) |
| 调整建筑高度和高亮颜色 | `setBuildingMode`, `getBuildingScale`, `setBuildingHighlight` | [矢量瓦片](./sources-and-layers.md) |
| 测量绘制调用次数和 GPU 耗时 | `view.startGpuMeasurement`, `view.resources` | [渲染](./rendering.md) |
| 叠加地图瓦片以显示署名 | `data.addSource`, `map.addLayer`, `map.getAttributions` | [数据源与图层](./sources-and-layers.md) |
| 更新地点的坐标和属性，并更改图标 | 地点源的 `updateMany`、`observePoint` 和图标图层的 `setFeatureStyles` | [地点与图标](./points-and-icons.md) |
| 绘制道路和建筑物，并通过点击读取属性 | 矢量数据源的 `replaceFeatures`、图层的 `pickExtrusion` 和瓦片地图的 `pickBuilding` | [自定义地理要素](./vector-layers.md) · [分发瓦片内的地理要素](./sources-and-layers.md#查询已加载要素的属性) |
| 移动视角，将屏幕位置与经纬度对应起来 | `map.setView`, `map.project`, `map.unproject`, `map.pickSurface` | [视角与操作](./view-and-controls.md) |
| 让位置或外观逐渐变化 | 更新值中的 `interpolation` 和点位数据源的 `getPointState` | [插值](./interpolation.md) |
| 读取海拔，为地表和地点赋予高度 | `heightGridSamplesFromRows`, `data.heightGrids`, `data.registerTerrain`, `map.setHeightScene` | [地形与高度](./terrain-and-heights.md) |
| 记录观测以显示指定时刻的状态 | `data.createPointHistory`, `data.createPointLiveHistory`, `map.getPointView`, `data.createRecordTimeQuery` | [历史与时间轴](./timeline.md) |
| 选择光源、星空和画质 | `map.setLighting`, `map.setStars`, `map.setQuality`, `map.getRenderingInfo` | [渲染设置与测量](./rendering.md) |

已注册的源可通过 `data.getSources()` 枚举，若已知 ID 则使用 `data.getSource(id)` 获取。`map.getLayers()` 按从下到上的顺序返回该视图的图层，`map.getLayer(id)` 返回单个图层。关闭地图时调用 `map.release()`，当所有共享的视图均使用完毕后，通过 `data.release()` 释放数据。

## 订阅视图变更通知

用 `map.on(eventName, listener)` 订阅事件。需要让界面跟随视图变化时用 `viewchange`，每帧渲染时执行的操作用 `render`，等可见区域内的请求处理完毕再执行的操作用 `idle`。瓦片加载失败等错误会触发 `error`，WebGL 上下文丢失和恢复时分别触发 `contextlost` 和 `contextrestored`。

图层列表的变化可通过 `layerschange` 接收。署名栏显示 `map.getAttributions()` 的当前值，并在收到 `attributionschange` 时重新读取。此通知在切换图层或加载瓦片分发设置（TileJSON）导致当前显示的署名发生变化时触发。共享数据源的变化可通过 `data.on('sourceschange', ...)` 接收。调用 `on` 返回的函数可取消订阅。

`observeLayers()` 和 `observeAttributions()` 返回用于读取当前值的 `getSnapshot()` 和用于订阅变更的 `subscribe()`。以下示例首先显示一次图层列表，并在顺序或配置发生变化时才进行更新。

```ts
const layers = map.observeLayers();
const showLayers = () => console.log(layers.getSnapshot().map(layer => layer.id));
showLayers();
const stop = layers.subscribe(showLayers);
// 在关闭列表时调用 stop()。
```

## 导入路径

| 导入路径 | 主要公开 API |
| --- | --- |
| `globe-map` | 用于创建地理数据的 `createGlobeData`、处理高度网格和播放时间的函数，以及 `GlobeMap`、`PointInput` 等 TypeScript 类型。[公开定义](../../globe-map/src/index.ts) |
| `globe-map/controls` | `attachPointerControls` 启用拖拽、滚轮和触控手势。使用 `PointerControlsOptions` 的 `touch` 选项可以设置页面滚动、旋转起始角度和轻触通知。 [指针操作](./view-and-controls.md#使用指针操作地图) |
| `globe-map/react` | 通过 `GlobeDataProvider`、`GlobeView` 和钩子共享数据，从而可以从 React 组件中操作地图。[在 React 中显示地图](./react.md) |
| `globe-map/benchmark` | 使用 `createBenchmark` 可以重现相同的渲染条件。若要测量应用自身的地图，请使用 `createObservedGlobeData`。[测量渲染](./rendering.md#在相同条件下测量渲染性能) |
