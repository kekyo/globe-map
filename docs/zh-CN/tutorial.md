# 教程

使用 TypeScript 和 Vite 显示地球仪，并在 OpenStreetMap 地图上叠加地理要素标记。
请在空目录中准备项目。

1. 运行 `npm init -y` 生成项目模板。
2. 运行 `npm install -D vite typescript` 准备开发环境 [(Vite 的使用方法)](https://vite.dev/guide/)。
3. 运行 `npm install globe-map` 将 globe-map 添加到项目中。

## 在地球仪上绘制正方形

创建 `index.html` 和 `main.ts` 于同一目录。以下 CSS 将画布调整为与窗口相同大小，并在整个页面显示地球仪。

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>The globe</title>
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
    </style>
  </head>
  <body>
    <canvas id="globe" aria-label="The globe"></canvas>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

在 `main.ts` 中创建地球仪，并在中心渲染一个正方形。

在 globe-map 中，“数据源”是保存位置、形状等数据的对象。
将数据源注册到独立于画布的 `GlobeData` 中。
在下面的示例中，先将正方形的坐标注册到矢量数据源 `region`，再创建显示这些数据的视图。
随后，添加引用该源的“图层”，并指定线条、填充等绘制方式。

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// 生成用于统一管理的 GlobeData
const data = await createGlobeData();
// 生成提供坐标群的矢量源
const region = data.addSource({ id: 'region', type: 'vector' });
// 定义四边形坐标点群
region.replaceFeatures([{
  id: 'square',
  geometry: {
    type: 'polygon',
    outer: [
      { lng: -8, lat: -8 }, { lng: 8, lat: -8 },
      { lng:  8, lat:  8 }, { lng: -8, lat: 8 },
    ],
  },
}]);

// 将 GlobeMap 对象与显示位置关联并生成
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  // 如相机的初始位置等
  view: { lng: 0, lat: 0, z: 12_000_000, bearing: 0 },
  antialias: false,
  // 光源定义（虽非必需，但定义后可获得更自然的布光效果）
  lighting: {
    mode: 'fixed',
    directionToLight: [-0.6, 0.6, 1],
    ambient: 0.25,
    softness: 0.2,
  },
});
// 指定地表颜色
map.setGroundColor('#397ea1');
// 向本地图添加用于填充四边形的图层
map.addLayer({
  id: 'square-fill',
  type: 'fill',
  source: region,
  paint: { color: '#ff9858' },
});

// 启用鼠标指针交互
const controls = attachPointerControls(map, canvas);

// 离开页面时，若需保存至前进/后退缓存，则保留地图状态
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    controls.release();
    map.release();
    data.release();
  }
});
```

要在另一个画布上显示相同的数据，请再次从相同的 `data` 调用 `createGlobeMap`。
如果为每个视图传递相同的 `region` 并添加图层，只需更新一次四边形的坐标，两者即可同步反映。

> 本示例未使用 React，但显示地球仪后的基本操作方法相同。
> 关于 React，请参阅 [React 章节](./react.md)。

`view` 的 `lng` 和 `lat` 是经度和纬度（度），`z` 是相机高度（米），`bearing` 是以北为 0 度的方位角。
四角形的外周在 `outer` 中按顺序排列一组经度 `lng` 和纬度 `lat`。最后一个顶点到第一个顶点会自动连接。本例中省略顶点高度 `z`，在地表上绘制四角形。

运行 `npx vite` 并打开显示的 URL，可以看到蓝色地球仪中央有一个贴在地表上的橙色四角形。

![以星空为背景的蓝色地球仪，中央可见橙色四角形。](../../images/first-globe.png)

拖动地表时，地球仪会带着四角形旋转。滚动滚轮时，将以指针下方的点位为中心进行缩放。
由于没有其他地理要素等，可能不太清楚，但这是在旋转地球仪或拉近/拉远相机。

## 显示 OpenStreetMap 的世界地图

globe-map 能够成功在地球仪上渲染四边形。
虽然还存在多种用于渲染的 API，但这里我们将尝试显示 OpenStreetMap 的地图。
我们将使用“栅格瓦片”，即按缩放级别将地图划分为网格状，并将每个网格作为图像进行分发。

> 注意：使用 OpenStreetMap 官方瓦片时，需要在地图上显示署名 [(Tile Usage Policy)](https://operations.osmfoundation.org/policies/tiles/)。
> 由于栅格瓦片格式不会自动提供署名信息，因此需要像以下 `attributions` 那样手动添加。
> 此外，如何自动在页面上展示此信息，将在后续章节中讲解。

从 `main.ts` 中删除用于四边形的 `const region = data.addSource(...)` 和 `region.replaceFeatures(...)`。
接下来，将 `map.setGroundColor(...)` 到 `map.addLayer(...)` 四边形的代码替换为以下代码。
地表颜色与瓦片的海洋颜色相匹配。

```typescript
// 生成 OpenStreetMap 栅格瓦片数据源
const rasterSource = data.addSource({
  id: 'osm',
  // 使用栅格瓦片
  type: 'raster-xyz',
  // 将栅格瓦片的配置设置为 web-mercator
  tilingScheme: 'web-mercator',
  // 通过此 URL 格式访问栅格瓦片
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  // 瓦片图像一边的像素数
  tileSize: 256,
  // 最小和最大缩放级别
  minZoom: 0,
  maxZoom: 19,
  // 署名信息
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// 作为图层添加
map.addLayer({
  id: 'osm-map',
  type: 'raster',
  source: rasterSource,
});

// 指定相机的初始显示坐标
map.setView({ lng: 136.88515351281148, lat: 35.170400346340735 });
// 指定地表颜色
map.setGroundColor('#aad3df');
```

使用滚轮进行缩放时，系统会自动加载与显示范围相匹配的地图瓦片。
按住 Ctrl 拖动鼠标即可调整相机的倾斜角度，让平面的栅格瓦片也能呈现纵深感。
无论放大到什么程度，地图都采用垂直近侧透视投影。因此，即使地面看起来很平，你也可能感受到地球的曲率。

![放大日本名古屋站附近区域，并调整仰角以俯瞰全局。](../../images/openstreetmap-detail.png)

[地图数据 © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

`minZoom` 和 `maxZoom` 指定了数据源提供的瓦片缩放级别范围。
如果您自行准备瓦片，请将其范围与 `urlTemplate` 与数据提供方对齐。

## 用矢量瓦片显示地图

在栅格瓦片中，道路颜色和地名文字均由数据提供方的图像进行渲染。
因此，除非更改提供的地图图像，否则无法更改或自定义地平面、海洋、道路等的配色方案。

相比之下，“矢量瓦片”包含表示道路、建筑物等地理要素的点、线、面坐标以及该地理要素的属性。
由于在浏览器中进行渲染，因此可以使用相同的瓦片更改道路颜色和宽度，或为建筑物添加高度。

globe-map 内部支持点、线、面的绘制，并可直接读取部分矢量瓦片格式作为图层。
此处改为从 OpenStreetMap 公开服务器获取矢量瓦片数据（MVT 格式），以显示地球仪。

将图像瓦片示例中的 `const rasterSource = data.addSource(...)` 和 `map.addLayer(...)` 替换为以下代码。
视点与地表颜色的设置继续使用。

> OpenStreetMap 提供的矢量瓦片 (TileJSON) 包含署名信息，因此无需手动提供 `attributions`。

```ts
// 生成 OpenStreetMap 矢量瓦片数据源
const vectorSource = data.addSource({
  id: 'osm',
  // 使用 MVT 矢量瓦片
  type: 'mvt-xyz',
  // 包含瓦片 URL、缩放级别和署名的分发配置
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});

// 作为图层添加
map.addLayer({
  id: 'osm-map',
  type: 'mvt',
  source: vectorSource,
  fallbackHeightMeters: 5
});
```

此数据源以 TileJSON 格式公开分发配置。
指定 `tileJsonUrl` 为该 URL 后，globe-map 将读取瓦片 URL、缩放级别和署名。
瓦片中包含多个图层，用于表示海洋、道路、河流等
[(OpenStreetMap 的 TileJSON)](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)。

`type: 'mvt'` 针对数据提供方的所有图层，在浅色地图上渲染道路、建筑物和地名。
若要渲染为暗色，请在 `addLayer()` 中添加 `theme: 'dark'`。

如果 MVT 数据中的建筑物没有高度属性，则将以 `fallbackHeightMeters` 指定的高度（米）进行渲染。
放大至街区级别并倾斜视图时，可以看到建筑物的侧面 [(指定建筑物高度)](./sources-and-layers.md#指定建筑物高度)。

以下为显示同一地点周边的示例，左侧为图像瓦片，右侧为浅色矢量瓦片。

![比较名古屋车站轨道及周边街道，左侧为栅格瓦片，右侧为矢量瓦片](../../images/openstreetmap-raster-vector.png)

[地图数据 © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## 在坐标点放置标记

可在栅格地图和矢量地图上以相同步骤叠加标记。
在 Vite 应用中创建 `public` 目录，并将引脚图像保存为 `public/pin.svg`。[示例引脚图像](../../globe-map/assets/drop-pin.svg)

在 `main.ts` 末尾添加以下代码。
在 `points` 数据源中注册点位，并在 `icons` 图层中指定每个点位使用的图像及其显示尺寸。
将视点置于两个点位的中间时，可以看到左下角和右上角有红色图钉。

```ts
// 地标位置
const landmarks = [
  { id: 'station', lng: 136.8815, lat: 35.1709, z: 10, attributes: { name: 'Nagoya station' } },
  { id: 'castle', lng: 136.8997, lat: 35.1848, z: 10, attributes: { name: 'Nagoya castle' } },
];

// 将地标位置注册到 GlobeData
const places = data.addSource({ id: 'places', type: 'points' });
places.add(landmarks);

// 将图钉图标注册到 GlobeData
const pin = await data.addIcon({ id: 'pin', image: './pin.svg' });

// 指定图钉图标的位置、颜色和布局，并将其注册为一个图层
map.addLayer({
  id: 'landmark-pins', type: 'icons', source: places,
  style: { image: pin, width: 24, height: 32, anchor: [0.5, 1], color: [0.85, 0.1, 0.12, 1] },
});

// 指定相机位置
map.setView({ lng: 136.8906, lat: 35.1778, z: 6500, bearing: 0, pitch: 0 });
```

`anchor: [0.5, 1]` 是指定将图像下边中央与点位对齐。
为了使建筑物上方的图钉可见，将高度 `z` 设置为距基准球面 10 m。
关于如何配合地形起伏的方法，在高度的指南中有说明 [(将图标贴合到地表)](./terrain-and-heights.md#让图标贴合地表)。

## 用线连接两个点位

用线连接名古屋站和名古屋城。按顺序将图钉的经度和纬度传递给 `vertices`，即可沿地表绘制线条。

```ts
// 将矢量数据注册到 GlobeData
const connection = data.addSource({ id: 'connection', type: 'vector' });

// 将矢量数据中直线的两点坐标注册进去
connection.replaceFeatures([{
  id: 'station-to-castle',
  geometry: { type: 'line', vertices: landmarks.map(({ lng, lat }) => ({ lng, lat })) },
}]);

// 将矢量数据注册为图层之一
map.addLayer({
  id: 'connection-line', type: 'line', source: connection,
  paint: { lines: 'lines', width: 4, color: '#4632bc' },  // 指定粗细和颜色
}, 'landmark-pins');
```

向 `addLayer` 的第 2 个参数传递图钉图层 ID 时，紫色线条会出现在地图与图钉之间。弯曲以贴合道路时，请确保中间顶点也按路径顺序排列。[线条与面的绘制方式](./vector-layers.md)

![在名古屋站和名古屋城设置红色图钉，并用紫色线条连接两个点位的地图](../../images/openstreetmap-markers-and-line.png)

[地图数据 © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## 显示数据来源和署名

不仅限于 OpenStreetMap，许多地图数据都要求明确标注其署名信息。
在 globe-map 中，署名信息在提供数据时一并供给，并将其视为元数据的一种。
通过这种方式，可以自动将署名信息反映到页面中，如下所示。

首先，在 `index.html` 的 `canvas` 之后，放置一个显示在地图右下角的署名栏。

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

然后，添加以下代码。`map.getAttributions()` 返回当前显示的图层署名。
首次显示一次，之后每当收到 `attributionschange` 事件时，更新链接和正文。

```ts
// 获取 div 的显示位置
const credit = document.querySelector<HTMLElement>('#attribution')!;

// 显示署名信息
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

// 在署名信息更新时进行反映
const stopCredits = map.on('attributionschange', showCredits);
```

使用 `pagehide` 释放地图时，请在调用 `controls.release()` 之前调用 `stopCredits()` 以取消订阅。

---

## 运行仓库中的 OSM 示例

globe-map 的仓库中包含显示 OpenStreetMap 的完整代码示例。
克隆仓库后，在仓库根目录执行以下命令。
`npm ci` 仅在首次需要。

```sh
npm ci
npm run dev
```

在 `Map type` 中可切换图像瓦片和亮色/暗色矢量瓦片。[演示源代码](../../examples/osm/main.ts)

当您需要移动地点、加载地形或在多个视图中共享数据时，可按用途查找相应的 API。[公开 API 概要](./api.md)
