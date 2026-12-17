# 绘制道路和建筑物

要绘制线和面，请将地理要素的 ID 和属性、顶点以及连接顶点的顺序传递给 `vector` 数据源。如果同一数据源被 `line` 图层引用，则可以绘制道路；如果被 `fill` 图层引用，则可以绘制建筑物的用地或外墙。

## 叠加道路和建筑物

在教程中绘制赤道上方四边形的 `main.ts` 末尾添加以下示例。隐藏四边形，从斜上方查看道路和建筑物。[在地球仪上绘制四边形](./tutorial.md#在地球仪上绘制正方形)

```ts
import type { VectorFeatureInput } from 'globe-map';

map.getLayer('square-fill')?.setState({ visible: false });
map.setView({ lng: 0, lat: -0.010, z: 1600, bearing: 0, pitch: 35 });
const district = data.addSource({ id: 'district', type: 'vector' });
const features: VectorFeatureInput[] = [
  {
    id: 'tower', properties: { height: 220 },
    geometry: {
      type: 'polygon',
      outer: [
        { lng: -0.001, lat: -0.001 }, { lng:  0.001, lat: -0.001 },
        { lng:  0.001, lat:  0.001 }, { lng: -0.001, lat:  0.001 },
      ],
    },
  },
  {
    id: 'street',
    geometry: {
      type: 'line',
      vertices: [{ lng: -0.008, lat: -0.002 }, { lng: 0.008, lat: -0.002 }],
    },
  },
];
district.replaceFeatures(features);
const buildings = map.addLayer({
  id: 'buildings', type: 'fill', source: district,
  extrusion: { heightProperty: 'height' },
  paint: { color: '#ff9858' },
});
map.addLayer({
  id: 'streets', type: 'line', source: district,
  paint: { lines: 'lines', width: 4, color: '#fff1a3', dash: [3, 2] },
});
```

对 `replaceFeatures()` 逐一添加道路或建筑物，将用该列表替换整个数据源的地理要素。每个地理要素都分配唯一的 `id`。`properties` 可省略。顶点指定经度 `lng` 和纬度 `lat`（单位为度），若已知高度则指定 `z`（单位为米）。

![从斜上方视角看到的橙色建筑物画面。建筑物前方有一条黄色虚线横穿。](../../images/road-and-building.png)

建筑物的外周按顺序排列一圈顶点到 `outer`。外周会自动闭合。要挖空庭院，请将每个庭院的顶点序列传递给同一多边形的 `holes`。如果一个地理要素有多个线或面，可以在 `geometry` 中指定这些数组。

在 `paint.lines` 中指定 `'lines'` 则仅以线绘制道路。建筑物的 `heightProperty` 应传入具有高度（米）的属性名称。省略 `extrusion` 则为平面填充。

## 查看所选建筑物

通过向 `pickExtrusion` 传递画布上的位置（以 CSS 像素为单位），可以获取该位置可见建筑物的 ID。在不存在对应建筑物的位置，将返回 `undefined`。以下示例中，点击建筑物时会在控制台显示其高度。

```ts
canvas.addEventListener('click', (event) => {
  const rect = canvas.getBoundingClientRect();
  const id = buildings.pickExtrusion({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  if (id !== undefined) console.log(id, district.getFeatureProperties(id)?.height);
});
```

## 更改建筑物的颜色或高度

在上方示例中创建的 `buildings` 添加以下两行后，建筑物颜色将变为蓝色，且 `tower` 的屋顶将从 220 m 升高至 330 m。

```ts
buildings.setPaint({ color: '#629ed1' });
buildings.setFeatureExtrusionScale('tower', 1.5);
```

高度倍率可通过 `setExtrusionScale` 应用于整个图层，或通过 `setFeatureExtrusionScale` 应用于单个建筑。若同时使用两者，倍率将相乘。可通过 `clearFeatureExtrusionScale('tower')` 移除单个建筑的倍率设置。地理要素的 `height` 属性仍保留原始值，因此点击后仍显示为 220 m。

## 读取地理要素的形状与属性

`district.getFeatureIds(offset, limit)` 按注册顺序返回 ID。若仅需读取属性，请使用 `getFeatureProperties(id)`；若需获取顶点和路径，请使用 `getFeature(id)`。若只需确认数量或更新状态而不读取形状，可使用 `getGeometryState()`。

要清除所有地理要素，请调用 `district.replaceFeatures([])`。若需同时替换用于图标的地点，请将地点列表作为第二个参数传入。各地理要素的 `pointIds` 应包含对应的地点 ID。若省略第二个参数，则继承当前的地点。若输入存在错误（如地理要素 ID 重复等），则更新前的地理要素和地点将保留。

## 同时绘制 GeoJSON 中的点、线和面

GeoJSON 用 JSON 描述坐标和属性。将已解析的几何对象、要素 `Feature` 或要素集合 `FeatureCollection` 传给 `convertGeoJson`，即可在创建地图之前查看转换结果。以下示例在 `district` 中添加道路和车站。要显示车站，请让[图标图层](./points-and-icons.md)使用同一数据源。

```ts
import { convertGeoJson } from 'globe-map';

const controller = new AbortController();
const result = await convertGeoJson({
  type: 'Feature',
  id: 'main',
  properties: { name: 'Main Street' },
  geometry: {
    type: 'GeometryCollection',
    geometries: [
      { type: 'LineString', coordinates: [[-0.008, -0.002], [0.008, -0.002]] },
      { type: 'Point', coordinates: [0, -0.002] },
    ],
  },
}, controller.signal);
district.replaceGeometry(result.data, result.points);
```

依次指定经度和纬度，单位为度。可选的第三个值是以米为单位的高度。未指定高度的点贴合地表。多边形的第一个环是外轮廓，其余环定义中庭等孔洞。每个环的最后一个坐标必须与第一个坐标相同。

数字 `7` 和字符串 `'7'` 是不同的 ID。缺少 ID 时，转换函数会生成不重复的 ID。`district.getFeature('main')` 返回原始属性、线和面的路径以及所属点的 ID。字符串、数字、布尔值和 `null` 属性也会复制到点上。

对于 `GeometryCollection` 和多部分几何对象，`component` 按从外到内的顺序列出从 0 开始的索引。线和环的索引在 `result.data.paths` 中，点的索引在 `result.pointComponents` 中，顺序与 `result.points` 一致。示例中车站的 `component` 是 `[1]`。`result.ignored` 统计空几何对象和 `null` 的数量。

可用 `controller.abort()` 中止大批量数据的转换。转换期间请勿修改输入。转换中止、坐标错误或 ID 重复时，原来的几何对象和点会保留在地图上。

## 批量更新地区或坐标列

若需为每个地区准备数据，可将组名与地理要素列表组合后进行注册。若要以上例中准备的 `features` 为中心街进行注册，写法如下：

```ts
const center = { group: 'center', features };
district.replaceGeometryParts([center]);
```

更新时请传入所有需要显示的地区。对于未发生变化的地区，传入与上次相同的对象即可复用已注册的形状；对于已更改地理要素的地区，请传入新的对象。颜色和线宽可通过 `setGroupPaints()` 按组名分别指定。

如果已有坐标列，可直接传递给 `replaceGeometry({ features, paths, coordinates })`。`coordinates` 是按经度、纬度、高度顺序排列的 `Float64Array`，省略高度用 `NaN` 表示。`paths` 的每一项需指定地理要素索引 `feature`、线/外周/孔的类型 `kind`、顶点级别的起始位置 `start` 和数量 `count`。外周和孔需将首顶点也加入末尾以闭合。即使传递投影后的瓦片坐标，也采用此格式。[坐标列与瓦片坐标的公开类型](../../globe-map/src/vector-types.ts)

加载保存的渲染设置时，可以使用 `globe-map` 的 `validateVectorPaint` 来检查值。
