# 地形起伏与点位高度

通过 `data.registerTerrain(...)` 注册高程网格，并将其返回值传递给 `map.setTerrain(...)`，瓦片将沿地形起伏进行渲染。点位图标可放置于基准面、地表之上或距地表指定距离处。

## 创建高程网格中的山丘

请在已执行“在点位放置标记”的 `main.ts` 中添加此内容。本例中，南北方向各设 5 个点并赋予高程，中央构建一座高 2,400 m 的山丘。为从斜上方观察地表，将相机置于山丘南侧。[标记准备](./points-and-icons.md#在点位上放置标记)

```ts
import { heightGridSamplesFromRows } from 'globe-map';

map.getLayer('square-fill')?.setState({ visible: false });
map.setGroundColor('#88a873');
map.setView({ lng: 0, lat: -0.123, z: 7600, bearing: 0, pitch: 60 });
map.setLighting({ mode: 'fixed', directionToLight: [-1, 0.45, 0.38], ambient: 0.16, softness: 0.12 });
const hill = data.registerTerrain({
  sourceId: 'example', id: 'hill', revision: '1',
  verticalReference: 'sphere', unit: 'meters', tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  bounds: { west: -0.08, north: 0.08, east: 0.08, south: -0.08 },
  ...heightGridSamplesFromRows([
    [0,    0,    0,    0, 0],
    [0,  400,  850,  400, 0],
    [0, 1000, 2400, 1000, 0],
    [0,  400,  850,  400, 0],
    [0,    0,    0,    0, 0],
  ]),
});
map.setTerrain(hill);
```

当需要将同一丘陵显示在多个视图中时，请为每个视图的 `setTerrain(hill)` 传入相同的注册。在最后一个视图选择之后，可通过 `hill.release()` 释放注册。已选择的视图仍可继续引用该高程。

`heightGridSamplesFromRows()` 按从北到南逐行排列高程，每行内按从西到东排列。若使各行长度一致，则可根据行数与列数确定网格大小。高程 0 m 写作 `0`，缺失值写作 `null`。当 `sampleLocation: 'nodes'` 时，指定范围的四边将包含外部网格点。

`verticalReference` 是用于测量高度的基准面名称。示例中的 `'sphere'` 是地球仪的基准球面，也是绘制地图时的默认值。在传递网格之前，请将高程值转换为与地图相同的基准（米）。

## 让图标贴合地表

绘制一条横跨山丘的白色线条以贴合地表，并将箭头底部对齐到该点的高度。左侧箭头位于基准面以上 3,300 m，中央箭头接触山顶地表，右侧箭头则显示在该点地表以上 900 m 处。

```ts
const transect = data.addSource({ id: 'transect', type: 'vector' });
transect.replaceFeatures([{
  id: 'crossing',
  geometry: { type: 'line', vertices: [-0.08, -0.04, 0, 0.04, 0.08].map(lng => ({ lng, lat: 0 })) },
}]);
map.addLayer({ id: 'profile', type: 'line', source: transect, paint: { color: '#f7e9bc', width: 2 } }, 'markers');
icons.setStyle({ anchor: [0.5, 1] });
points.replace([
  { id: 'absolute', lng: -0.025, lat: 0, z: 3300, placement: { mode: 'absolute' } },
  { id: 'ground',   lng:  0,     lat: 0, z: 0,    placement: { mode: 'clamp-to-terrain' } },
  { id: 'above',    lng:  0.025, lat: 0, z: 900,  placement: { mode: 'relative-to-terrain' } },
]);

const stopHeight = map.on('render', () => {
  const height = map.getPointView(points).getPointHeight('above');
  if (height?.status === 'resolved') {
    console.log(height.inputMeters, height.position?.z);
    stopHeight();
  }
});
```

![白色线条沿着山丘的斜坡延伸。中央箭头与山顶线条相切，左右箭头位于线条上方。](../../images/terrain-heights.png)

控制台的首个值为输入的 900 m，后续值为叠加地表高度后的显示位置高度。`clamp-to-terrain` 无论输入的 `z` 为何值，均将其置于渲染中的地表上。可通过 `map.pickSurface` 查询所指点位的地表高度。若要恢复至原始球面，请调用 `map.setTerrain(null)`。[查询所点击地点](./view-and-controls.md#查询点击位置的信息)

## 从瓦片读取高程

在 `map.createTerrainProvider(...)` 中指定覆盖范围和瓦片加载函数。视点移动时，地图会重新选择所需的瓦片并更新地形。[OSM 示例](../../examples/osm/mountain-terrain.ts)会优先加载所选山峰周围的区域。Terrarium 格式的 PNG 用每个像素记录高程。参见[高程数据说明（日文）](../../examples/osm/data/README_ja.md)。

以下示例从同一服务器的 `/terrain/` 加载瓦片。`z` 表示缩放级别，`x` 是从西向东的列号，`y` 是从北向南的行号。`minimumMeters` 和 `maximumMeters` 分别指定修正前的高程下限和上限，范围涵盖尚未加载的区域。

```ts
const terrain = map.createTerrainProvider({
  sourceId: 'mountains',
  tilingScheme: 'web-mercator',
  tileSize: 256,
  sampleLocation: 'cell-centers',
  minZoom: 0,
  maxZoom: 8,
  bounds: { west: -180, east: 180, north: 85.05, south: -85.05 },
  minimumMeters: -12000,
  maximumMeters: 10000,
  verticalReference: 'sphere',
  encoding: 'terrarium',
  load: async ({ z, x, y }, signal) => {
    const response = await fetch(`/terrain/${z}/${x}/${y}.png`, { signal });
    if (response.status === 204 || response.status === 404) return null;
    if (!response.ok) throw new Error(`Elevation HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  },
});
const stop = terrain.observeState().subscribe(() => {
  const { loading, ready, noData, failed, error } = terrain.getState();
  console.log({ loading, ready, noData, failed, error });
});
```

把 `load` 收到的 `signal` 传给 `fetch`，让地图能够取消不再需要的请求。没有数据时返回 `null`，请求失败时抛出异常。`noData` 也统计所有像素都没有有效高程的瓦片。

网络请求失败后，可调用 `terrain.retry()` 重新加载当前区域。此时地图仍会使用已加载的高程。如果在向地图提交结果时失败，重试会再次提交同一份结果。瓦片数量或内存限制导致覆盖范围或分辨率调整时，`terrain.getState().limited` 为 `true`。

`encoding` 还支持 `terrain-rgb`、`gsi-png` 和 `gsi-txt`。如果输入的高程基准面 `verticalReference` 与地图不同，请按下文所述指定修正模型，例如 `correction: { model, toReference: 'sphere' }`。`toReference` 是地图的基准面。地图先修正高程，再利用相邻瓦片的数据补齐边缘。

调用 `stop()` 可取消订阅，调用 `terrain.release()` 可移除地形。更换地形或关闭地图也会停止加载。手动选择瓦片时可用 `map.getSurfaceTileRequests(...)`。如需考虑已注册地形的高程范围，可用 `map.getTerrainTileRequests(...)`。

`data.heightGrids` 包含用于读取获取的 PNG 的 `createPng`、读取高度文本或 JSON 的 `createTxt` 和 `createJson`。在将格子对齐到同一基准或修补相邻瓦片的边界后，可通过 `registerTerrain` 传递给地图。若要按瓦片级别管理下载请求和重试，请使用 `createAcquisition` 保持获取状态，并通过 `map.updateTerrainAcquisition` 更新所需的瓦片。网络通信由应用程序负责。[公开型格子](../../globe-map/src/height-grid-factory-types.ts)

在创建画布之前，若要准备网格，请将使用 `createHeightGridFactory()` 创建的工厂传递给 `createGlobeData({ heightGridFactory: factory })`。若希望在同一内存中按作业单元释放网格，可使用 `createHeightGridScope(factory)`。

## 叠加基准高度不同的数据

当地点所表示的高度与视图绘制地表基准面不同时，请使用 `data.registerHeightCorrection(...)` 注册校正。指定地点的 `placement.reference` 和 `placement.correctionId` 以输入基准面和校正 ID，并使用 `map.setHeightCorrections([...])` 将该校正应用于该视图。使用校正网格时，将根据地点的经纬度以米为单位添加差值。

也可以对校正用的网格使用 `heightGridSamplesFromRows()`。使用 `data.heightGrids.createModel(geometry)` 创建校正模型时，以相同格式将校正值传递给返回的构建器的 `writeRows(rows)`。对于周围也包含网格点的模型，请为每一行准备包含指定边距（`halo`）的数据。

若要统一切换基准面、地形和校正，请使用 `map.setHeightScene({ verticalReference, terrain, corrections })`。查看显示时的高度时，需等待 `map.getPointView(points).getPointHeight(id)` 的 `status` 变为 `'resolved'` 后再读取 `position`。在将元数据的值、单位或基准面传递给地图之前，可使用 `validatePointHeight` 进行确认；若要判断单位是否统一且可显示，可使用 `evaluatePointHeight`。[高度与布局的公开型](../../globe-map/src/height.ts)
