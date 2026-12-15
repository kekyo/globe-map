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

处理大范围高程时，需从视点查询所需瓦片并在应用中获取。OSM 示例使用 `map.getSurfaceTileRequests(...)` 选择覆盖屏幕的瓦片，并优先加载山顶区域。每个瓦片均为 Terrarium 格式的 PNG，其中像素的 RGB 值记录了高程。若需结合已注册地形的高度范围来选择高程瓦片，可使用 `map.getTerrainTileRequests(...)`。[OSM 示例的地形显示](../../examples/osm/mountain-terrain.ts) · [所用的高程数据（日文）](../../examples/osm/data/README_ja.md)

`data.heightGrids` 包含用于读取获取的 PNG 的 `createPng`、读取高度文本或 JSON 的 `createTxt` 和 `createJson`。在将格子对齐到同一基准或修补相邻瓦片的边界后，可通过 `registerTerrain` 传递给地图。若要按瓦片级别管理下载请求和重试，请使用 `createAcquisition` 保持获取状态，并通过 `map.updateTerrainAcquisition` 更新所需的瓦片。网络通信由应用程序负责。[公开型格子](../../globe-map/src/height-grid-factory-types.ts)

在创建画布之前，若要准备网格，请将使用 `createHeightGridFactory()` 创建的工厂传递给 `createGlobeData({ heightGridFactory: factory })`。若希望在同一内存中按作业单元释放网格，可使用 `createHeightGridScope(factory)`。

## 叠加基准高度不同的数据

当地点所表示的高度与视图绘制地表基准面不同时，请使用 `data.registerHeightCorrection(...)` 注册校正。指定地点的 `placement.reference` 和 `placement.correctionId` 以输入基准面和校正 ID，并使用 `map.setHeightCorrections([...])` 将该校正应用于该视图。使用校正网格时，将根据地点的经纬度以米为单位添加差值。

也可以对校正用的网格使用 `heightGridSamplesFromRows()`。使用 `data.heightGrids.createModel(geometry)` 创建校正模型时，以相同格式将校正值传递给返回的构建器的 `writeRows(rows)`。对于周围也包含网格点的模型，请为每一行准备包含指定边距（`halo`）的数据。

若要统一切换基准面、地形和校正，请使用 `map.setHeightScene({ verticalReference, terrain, corrections })`。查看显示时的高度时，需等待 `map.getPointView(points).getPointHeight(id)` 的 `status` 变为 `'resolved'` 后再读取 `position`。在将元数据的值、单位或基准面传递给地图之前，可使用 `validatePointHeight` 进行确认；若要判断单位是否统一且可显示，可使用 `evaluatePointHeight`。[高度与布局的公开型](../../globe-map/src/height.ts)
