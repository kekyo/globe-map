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

## 批量更新地区或坐标列

若需为每个地区准备数据，可将组名与地理要素列表组合后进行注册。若要以上例中准备的 `features` 为中心街进行注册，写法如下：

```ts
const center = { group: 'center', features };
district.replaceGeometryParts([center]);
```

更新时请传入所有需要显示的地区。对于未发生变化的地区，传入与上次相同的对象即可复用已注册的形状；对于已更改地理要素的地区，请传入新的对象。颜色和线宽可通过 `setGroupPaints()` 按组名分别指定。

如果已有坐标列，可直接传递给 `replaceGeometry({ features, paths, coordinates })`。`coordinates` 是按经度、纬度、高度顺序排列的 `Float64Array`，省略高度用 `NaN` 表示。`paths` 的每一项需指定地理要素索引 `feature`、线/外周/孔的类型 `kind`、顶点级别的起始位置 `start` 和数量 `count`。外周和孔需将首顶点也加入末尾以闭合。即使传递投影后的瓦片坐标，也采用此格式。[坐标列与瓦片坐标的公开类型](../../globe-map/src/vector-types.ts)

加载保存的渲染设置时，可以使用 `globe-map` 的 `validateVectorPaint` 来检查值。
