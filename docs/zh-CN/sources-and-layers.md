# 使用栅格瓦片和矢量瓦片

将地图划分为固定范围进行分发的单位称为“瓦片”。globe-map 支持的瓦片类型有两种。

![tiling](../../images/tiling.png)

- 栅格瓦片是已渲染的地图图像。只需将图像贴附到地表，即可显示与数据提供方相同的地图。若要更改配色，则需要其他图像。
- 矢量瓦片包含地理要素的形状和属性。在浏览器中渲染时，可选择道路线宽、颜色、地名文字大小等。

用于定位坐标的 `XYZ` 格式通过列号 `x`（自西向东递增）、行号 `y`（自北向南递增）以及表示缩放级别的 `z` 来指定每个瓦片。

> 瓦片的 `z` 是缩放级别，摄像头的 `view.z` 是以米为单位的高度。

## 显示栅格瓦片

从教程中在赤道上画好正方形的地方继续。先在正方形下方铺一张由四种颜色组成的栅格瓦片。将示例 PNG 保存到 Vite 应用的 `public/tiles/0/0/0.png`，即可在浏览器中通过 `/tiles/0/0/0.png` 访问。[在地球仪上绘制正方形](./tutorial.md#在地球仪上绘制正方形) · [四色瓦片示例](../../globe-map/tests/fixtures/public/tiles/0/0/0.png)

在 `main.ts` 文件末尾添加以下代码。`raster-xyz` 数据源指定栅格瓦片的位置和投影方式，`raster` 图层指定要显示的数据源。向 `addLayer` 的第二个参数传递现有的图层 ID，即可将其添加在该图层正下方。

```ts
const imagery = data.addSource({
  id: 'imagery',
  type: 'raster-xyz',
  tilingScheme: 'web-mercator',
  urlTemplate: '/tiles/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
  attributions: [{ text: 'globe-map 示例图像' }],
});
const tiles = map.addLayer(
  { id: 'base-tiles', type: 'raster', source: imagery },
  'square-fill',
);
```

拖动时，四色瓦片随地球仪一起转动，正方形显示在瓦片上方。使用真实地图时，请按提供方的设置指定 `urlTemplate`、图像每边的像素数、缩放范围和署名。缩放级别为 0 时，`web-mercator` 只有 1 列 1 行，不包括两极。`equirectangular` 按等间距排列经纬度，在缩放级别 0 时有 2 列 1 行，覆盖两极。

当某个区域首次收到栅格瓦片时，图像会在地表逐渐显现。当更精细的瓦片到达时，同一位置会从低分辨率图像过渡到高分辨率图像。每个 `raster` 或 `mvt` 图层均可单独设置淡入淡出的时长，默认为 300 毫秒。例如，`addLayer({ id: 'base-tiles', type: 'raster', source: imagery, tileFadeDurationMs: 0 })` 会在收到图像的那一帧直接切换。

若要叠加云层图像于上空，请在绘制该图像的栅格图层中指定距基准面的高度（单位：米），例如 `setPlacement({ mode: 'constant', heightMeters: 2000 })`。若要恢复沿地表显示的视图，可使用 `setPlacement({ mode: 'terrain' })`。当从配置文件读取配置时，可将其传递给 `globe-map` 的 `validateRasterPlacement(value)` 函数，以便在应用到图层前验证模式与高度。

## 切换图层可见性和显示署名

“署名”的明示是指明确提供地图信息的团体或组织。
地图信息的管理和维护可能涉及许多人，因此经常要求公示署名信息。
在 globe-map 中，可以按数据源管理这些信息。

显示状态和不透明度可以按图层更改。署名栏针对的是显示中且不透明度大于 0 的图层。`map.getAttributions()` 返回这些署名，并将具有相同文本和链接的目标合并为一个。

将署名栏放置在 `index.html` 中 `canvas` 元素之后。

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

将以下代码添加到 `main.ts` 中。点击按钮隐藏瓦片后，蓝色地表将显现，示例图像的署名也会消失。

```ts
tiles.setState({ opacity: 0.8 });
const toggle = document.createElement('button');
toggle.textContent = '切换瓦片';
toggle.onclick = () => tiles.setState({ visible: !tiles.getState().visible });

const credit = document.querySelector<HTMLElement>('#attribution')!;
const showCredits = () => {
  credit.replaceChildren();
  for (const { text, url } of map.getAttributions()) {
    if (credit.firstChild) credit.append(' ');
    if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.textContent = text;
      credit.append(link);
    } else credit.append(text);
  }
  credit.hidden = !credit.firstChild;
};
showCredits();
const stopCredits = map.on('attributionschange', showCredits);
canvas.after(toggle);
```

每个数据源的显示文本通过 `text` 指定。当 `url` 指定 HTTP 或 HTTPS 地址时，在此示例中该文本将变为链接。若要移除署名栏，可通过 `stopCredits()` 取消订阅。

要重新排列后添加的图层，请使用 `map.moveLayer('base-tiles', 'square-fill')`。多个图层可以共享同一个数据源。删除数据源时，需先在各视图的 `map.removeLayer(...)` 中移除引用该数据源的图层，再调用 `data.removeSource(...)`。

## 切换到不同时间的图像

对于雨云图这类图像随时间变化的地图，可以调用 `raster-xyz` 数据源的 `setContext`，在保留现有图层的同时切换图像。下例假定服务端按 `/rain/time/{z}/{x}/{y}.png` 的格式提供图像，其中 `time` 表示图像对应的时刻。

```ts
const showRain = (stamp: string) => imagery.setContext({
  urlTemplate: `/rain/${encodeURIComponent(stamp)}/{z}/{x}/{y}.png`,
  cacheKey: stamp,
});
showRain('1200');
```

通过 URL 与 `cacheKey` 的组合来标识可复用的图像。在图像缺失时，传递 `setContext(null)` 可停止显示和请求。若需更改投影方式、缩放范围或署名，请使用 `getConfiguration()` 读取当前配置，并将修改后的完整配置传递给 `setConfiguration(...)`。更改将反映到所有引用同一数据源的图层。

| 加载目的 | 栅格瓦片数据源操作 |
| --- | --- |
| 从通信错误中恢复 | 使用 `retry()` 重新获取渲染所需的失败瓦片 |
| 从数据提供方重新加载当前时刻的图像 | 使用 `reload()` 丢弃当前图像并更新 HTTP 缓存 |
| 清空已加载图像的缓存 | 使用 `clearCache('all')` 丢弃所有时刻的图像。省略参数时，当前时刻将成为目标 |

## 加载矢量瓦片

Mapbox Vector Tile（MVT）是一种将道路、建筑物等形状和属性按图层收录的格式。安装 globe-map 后，可以读取以 Web Mercator XYZ 格式分发的 MVT v2。

添加四色瓦片后，用 `data.addSource(...)` 注册矢量瓦片数据源，再用 `map.addLayer(...)` 将图层叠加到地图上。下面的示例从 OpenStreetMap 基金会的 TileJSON 配置中读取瓦片 URL、缩放范围、所含图层的名称和署名。[教程中的矢量瓦片示例](./tutorial.md#用矢量瓦片显示地图) · [官方 TileJSON](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)

```ts
const osm = data.addSource({
  id: 'osm', type: 'mvt-xyz',
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});
const basemap = map.addLayer({ id: 'osm-map', type: 'mvt', source: osm, fallbackHeightMeters: 5 });
```

为了在浏览器输入处理的同时绘制瓦片，我们使用 Web Worker。如果浏览器报告的逻辑处理器数量大于等于 8，则默认每个数据源最多使用 4 个 Worker；如果小于 8 或数量未知，上限为 2 个。

通过 `data.addSource(...)` 指定 `workerCount` 为 0 到 4 之间的整数，可以为每个数据源设置上限。当打开多个地图时，若希望减少内存使用，请尝试 `workerCount: 1` 或 `workerCount: 2`。若指定 `workerCount: 0` 或无法启动 Worker，则将在主线程中将瓦片处理拆分为小块进行。

在首次显示地图后，通过平移或缩放进入新视野范围时，会立即显示本地可用的图像。当接收到更详细的图像时，将从同一位置的粗略图像通过淡入淡出效果进行切换。

`type: 'mvt'` 的渲染对象是数据提供方的所有图层。如果没有图层列表，则使用瓦片中收录的名称和形状来填充面、绘制线、用符号表示点。旋转地球仪时，地名保持横向显示，道路名称沿道路方向改变。在拥挤区域避免标注重叠。

移动过程中优先显示主要地名、站名以及已显示的名称。当视点停止时，从显示范围内的所有候选项中重新选择标注。当需要显示的新名称较多时，将其分若干帧显示。

道路名称的默认位置是沿显示瓦片内道路长度的中点。可通过 `labelLayout` 单独选择位置和方向。例如 `basemap.setLabelLayout({ placement: 'visible', rotation: 'viewport' })` 会将道路名称水平显示在画面上看起来最长的道路区间中点。`placement: 'fixed'` 将其固定在瓦片内的中点，若该点被遮挡则隐藏道路名称。`rotation: 'map'` 将道路名称与道路方向对齐，将地点名称与该地点的东西方向对齐。使用 `setLabelLayout({})` 可恢复默认配置。

OpenStreetMap 基金会提供的 `shortbread_v1` 包含 26 个图层。具体要素随位置和缩放级别变化。海洋从级别 0 开始提供，道路从级别 5 开始提供，建筑物和地址包含在级别 14 的瓦片中。继续放大时，系统会根据已加载的几何数据按新比例重新绘制道路和文字。[Shortbread 图层规范](https://shortbread-tiles.org/schema/1.0/) · [官方 TileJSON](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)

使用 OpenStreetMap 官方瓦片时，请在地图上放置指向版权声明的链接。TileJSON 的 `attribution` 可包含正文和链接。globe-map 加载数据提供方署名后，将反映到前述署名栏中。若获取前或显示文本未在分发设置中定义，则使用在源中指定的 `attributions`。[TileJSON 的 attribution](https://github.com/mapbox/tilejson-spec/blob/master/3.0.0/README.md#34-attribution) · [OSM 基金会的矢量瓦片使用政策](https://operations.osmfoundation.org/policies/vector/)

如果直接使用瓦片的 URL，请将 `tileJsonUrl` 替换为 `urlTemplate: 'https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt'`。此时需在数据源中指定缩放范围和署名。该服务器设置 `minZoom: 0`、`maxZoom: 14`，并在 `attributions` 中注册 OpenStreetMap 的说明文字和链接。

### 指定建筑物高度

在 `building` 和 `buildings` 图层中，使用 `render_height` 或 `height` 属性表示屋顶高度，使用 `render_min_height` 或 `min_height` 属性表示底面高度，省略时默认为 0 m。两者均表示相对于地表的高度。例如，若屋顶高 95 m、底面高 15 m，则侧面将从地表以上 15 m 处延伸至 95 m 处。[OpenMapTiles 的建筑物属性](https://openmaptiles.org/schema/#building)

![从斜向视角查看名古屋站前的地图，可见高度设为 5 m 的建筑物屋顶和侧面](../../images/openstreetmap-vector-buildings.png)

[地图数据 © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

建筑物的默认显示模式为 `"extruded"`。系统根据每组建筑物与相机的距离及建筑物高度，决定是否以三维方式显示。开启阴影后，还会考虑阴影的长度。对于高度相同的建筑物，垂直俯视时优先立体显示靠近屏幕中心的建筑物，斜视时则优先显示近处的建筑物。平移地图后，系统会根据新位置重新判断。

远处建筑物在屏幕上高度和阴影均变小，或无法容纳于立体显示所需内存的建筑物，仅在地表绘制其轮廓。两种显示模式均可通过 `pickBuilding` 进行选择。

要以平面方式显示所有建筑物，请在创建图层时指定 `buildingMode: "flat"`，或调用 `basemap.setBuildingMode("flat")`。两者均会保留中庭并将建筑物轮廓绘制在地表上。可通过 `basemap.setBuildingMode("extruded")` 恢复立体显示。

对于未收录高度的建筑物，可以使用 `fallbackHeightMeters` 指定默认高度。若省略该参数，则默认为 0 m，并将建筑物形状绘制在地表上。如果存在高度属性，则使用该值。上述示例使用固定高度，因此未收录高度的 Shortbread 建筑物将统一显示为 5 m。[Shortbread 建筑物图层](https://shortbread-tiles.org/schema/1.0/#layer-buildings)

若要实现与 OSM 演示相同的估算显示效果，请指定正基准高度和 `fallbackHeightMode: 'density'`。根据原始瓦片中建筑物所占面积，将基准高度最多调整为 2 倍，并将每栋建筑的高度调整为该值的 0.5～1.5 倍。颜色也会因每栋建筑而略有不同。对于延伸至原始瓦片边缘的建筑物，为了与相邻瓦片的显示保持一致，会使用指定的基准高度和基本颜色进行渲染。在任何模式下，外周和中庭都会带有边缘。

对于估算高度的建筑物，在确定立体显示范围时，会使用通过 `fallbackHeightMeters` 指定的通用基准高度。屋顶、侧面和阴影将根据每栋建筑的估算高度进行渲染。

`pickBuilding` 返回的 `height` 包含该栋建筑的屋顶高度 `roofMeters` 和基部高度 `baseMeters`，单位为米。对于屋顶高度经过插值的建筑，`estimated` 为 `true`。即使在平面视图中也可以获取设置的高度。如果作为立体对象没有有效的高度，则省略 `height`。

### 选择主题和要显示的图层

默认主题为 `'light'`。可通过 `basemap.setTheme('dark')` 切换为暗色。若要指定颜色和线宽，请将主题作为对象传递。以下示例基于暗色主题，将道路设为橙色，并指定地名属性按英文名称、现地名称的顺序排列。该主题也可保存为 JSON。

```ts
basemap.setTheme({
  base: 'dark',
  layers: {
    streets: { lineColor: '#eea85b', lineWidth: 3 },
    place_labels: { textColor: '#ffefd4', labelFields: ['name_en', 'name'] },
  },
});
```

`layers` 键中指定数据提供方的图层名称。面可使用 `fillColor`，线可使用 `lineColor` 和 `lineWidth`，点可使用 `pointColor` 和 `pointRadius`，文字可使用 `textColor` 和 `textSize`。若要更改整个主题的背景色，请指定 `background`。颜色使用 `#rrggbb` 格式，宽度、半径和文字大小以像素为单位。

要使用 `filter` 来缩小表示范围。省略 `include` 将针对所有图层，而从 `exclude` 中列出的图层将被排除。名称必须与数据提供方的图层名完全一致。创建地图时，可以在 `addLayer()` 中指定 `theme` 和 `filter`，并且在显示过程中可以对同一图层应用更改。

```ts
basemap.setFilter({ exclude: ['addresses', 'pois'] }); // 排除地址和设施
basemap.setFilter({ include: ['ocean', 'water_polygons', 'water_lines'] }); // 仅水域
basemap.setFilter(null); // 恢复所有图层
```

### 单独绘制部分地理要素

若要从地图中独立显示道路，请添加引用同一数据源的显示图层。`sourceLayer` 为数据提供方图层名称，`id` 为应用程序指定的显示图层名称。以下示例仅从基础地图中移除道路线，并在其上方叠加红色线条。由于道路名称包含在 `street_labels` 中，因此基础地图中仍保留道路名称。

```ts
basemap.setFilter({ exclude: ['streets'] });
const roads = map.addLayer({
  id: 'highlighted-roads', type: 'line', source: osm, sourceLayer: 'streets',
  paint: { lines: 'lines', color: '#bb3838', width: 3 },
});
```

使用 `roads.setState({ visible: false })` 可仅隐藏道路。单独填充面时指定 `fill`，为点位放置自定义图像时指定 `icons`。基础地图与独立图层共享同一数据源的瓦片获取。

### 查询已加载要素的属性

`getFeatureIds(sourceLayer, offset, limit)` 返回从指定图层中已加载的地理要素 ID。`offset` 表示跳过的起始数量，`limit` 表示一次获取的数量（最大 1,000 个）。以下示例在地图加载和渲染完成后，选择一条道路并将其属性显示在控制台中。

```ts
const visible = map.getMvtFeatures(osm);
map.on('idle', () => {
  const [id] = visible.getFeatureIds('streets', 0, 1);
  if (id === undefined) return;
  const road = visible.getFeature('streets', id);
  if (road) console.log(road.originalId, road.properties);
});
```

使用 `map.getMvtFeatures(osm)` 可以查询该视图所使用的瓦片。若要查询所有共享数据的视图的瓦片，请使用数据源的 `osm.getFeatureIds()` 和 `osm.getFeature()`。跨越瓦片的道路会在每个瓦片上分配不同的 ID。数据提供方在 MVT 中记录的原始 ID 可通过 `originalId` 获取。对于省略了原始 ID 的地理要素，其值为 `undefined`。

如需单独控制文字的绘制方式，请从 `getFeature()` 返回的 `properties.name` 创建文字图像，并通过 `data.addIcon()` 注册。该图像将被分配给地理要素 `pointIds` 中的每个点，这是 `icons` 图层 `setFeatureStyles()` 的功能。若需沿道路显示道路名称，请使用 `data.createLineLabelPath()` 注册路径，并将其与文字图像一同传递给 `setLineLabels()`。使用 MVT 路径时，请根据地理要素的 `space` 将瓦片坐标转换为经纬度。[图标与文字图像的布局](./points-and-icons.md)

`osm.getState()` 可通过 `loading` 检查是否正在加载，通过 `error` 检查失败内容。当通信恢复时，调用 `osm.retry()` 将重新获取之前加载失败的瓦片或分发配置。

`basemap.pickBuilding({ x, y })` 从画布上的 CSS 像素坐标选择建筑物。返回值 `footprintId` 用于唯一标识瓦片中收录的每个建筑物外形。对于同一外形，无论选择屋顶、侧面还是平面视图，ID 均相同。在中庭或无建筑物区域将返回 `undefined`。

某些瓦片中，多个建筑物的外形被合并为一个地理要素。此时，每个外形的 `footprintId` 不同，但原始地理要素的 `id` 和属性是共用的。查询原始属性时，向 `getFeature()` 传递 `sourceLayer` 和 `id`。对于被分割到相邻分发瓦片中的建筑物，每个瓦片会分配不同的外形 ID。

```ts
const hit = basemap.pickBuilding(point);
if (hit) {
  const feature = map.getMvtFeatures(osm).getFeature(hit.sourceLayer, hit.id);
  console.log(hit.footprintId, feature?.properties, feature?.originalId);
}
```

## 查看和筛选矢量瓦片

`readMvtMetadata` 只读取 TileJSON，无需下载地图瓦片。切换服务时，用 `controller.abort()` 取消上一次请求。缺少 `metadata.layers` 表示服务未提供图层列表，空列表表示没有可用图层。每个缩放范围都是服务与图层所支持范围的交集。将 `metadata` 传给数据源即可复用配置。

```ts
import { readMvtMetadata } from 'globe-map';

const controller = new AbortController();
const metadata = await readMvtMetadata(tileJsonUrl, controller.signal);
for (const [name, range] of metadata.layers ?? []) {
  console.log(name, range.minZoom, range.maxZoom);
}
const source = data.addSource({ id: 'streets', type: 'mvt-xyz', metadata });
```

单独绘制铁路时，应在底图中排除相同要素。示例中的线宽从缩放级别 10 的 2 像素线性增加到级别 14 的 6 像素，超出范围后保持端点值。桥梁绘制在道路上方，隧道绘制在下方，从级别 14 开始用虚线表示。

```ts
const rail = ['in', ['get', 'class'], ['literal', ['rail', 'transit']]];
basemap.setTheme({ layers: { transportation: {
  filter: ['!', rail],
  lineWidth: ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 6],
  bridgeFilter: ['==', ['get', 'brunnel'], 'bridge'],
  tunnelFilter: ['==', ['get', 'brunnel'], 'tunnel'],
} } });
const trains = map.addLayer({
  id: 'railways', type: 'line', source: osm, sourceLayer: 'transportation',
  filter: rail, joinBy: ['name', 'class'],
  paint: { lines: 'lines', color: '#606060', width: 2, dash: [4, 2] },
});
```

在 `line`、`fill` 或 `icons` 图层上调用 `setFeatureFilter` 可重新筛选已加载的要素。传入 `null` 可清除筛选。表达式无效时保留原有结果。`getDisplayedFeatureIds()` 返回符合条件和几何类型的 ID。通过 `getMvtFeatures` 仍可查看原始要素。

属性缺失时 `get` 返回 `null`。`coalesce` 选取首个非 `null` 值。`geometry-type` 返回 `point`、`line` 或 `polygon`。`zoom` 返回显示级别。比较时保留原类型。用 `in` 和 `literal` 数组判断成员关系，用 `all` 表示全部满足，`any` 表示至少满足一项，`!` 表示取反。 (`==`, `!=`, `>`, `>=`, `<`, `<=`)

`joinBy` 连接属性相同且连接方向唯一的端点，使虚线间距连续。`getJoinedLines()` 的每条路径包含按顺序排列的 `featureIds` 和地理坐标 `vertices`。将坐标传给 `data.createLineLabelPath`，调用 `setLineLabels` 后即可释放自己的引用。图层会保留所需的引用。 [MVT](../../globe-map/tests/mvt-inspector.html)

## 建筑高度与高亮显示

反向切换时从当前显示的高度开始。`getBuildingScale()` 从平面时的 0 变到完整高度的 1。将 `pickBuilding` 返回的 `footprintId` 传给 `setBuildingHighlight` 即可仅在当前视图高亮所选轮廓。传入 `null` 可清除高亮。

```ts
basemap.setBuildingMode('flat', { mode: 'feedback', durationMs: 500 });
const building = basemap.pickBuilding(point);
if (building) basemap.setBuildingHighlight(building.footprintId, '#ff9900');
```
