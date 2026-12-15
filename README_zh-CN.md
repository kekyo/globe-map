# globe-map

在浏览器中显示三维地球仪的 JavaScript 库

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/globe-map.svg)](https://www.npmjs.com/package/globe-map)

---

[English](./README.md) · [العربية](./README_ar.md) · [Español](./README_es.md) · [Français](./README_fr.md) · [हिन्दी](./README_hi.md) · [日本語](./README_ja.md) · [한국어](./README_ko.md) · [Português](./README_pt.md) · [Русский](./README_ru.md) · 简体中文

> 本页由日文原稿机器翻译而来，可能存在错误。欢迎提交拉取请求指正。

## 什么是 globe-map？

globe-map 可以在浏览器中显示可交互的三维地球仪。它采用垂直近侧透视投影（vertical near-sided perspective），将相机放在地球上方。和使用 Google Earth 一样，你既可以垂直俯视地表，也可以倾斜相机观察地表。

只需少量 HTML 和 JavaScript 代码，就能在应用中嵌入地球仪。你可以用鼠标改变视图中心的经纬度、缩放和旋转地球仪，还可以在地表叠加影像瓦片、道路、建筑物和点位图标。

你也可以直接显示 OpenStreetMap 地图。

![以东亚为中心的地球仪，可以看到日本列岛和东南亚的岛屿。](./images/openstreetmap-globe.png)

[地图数据 © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

![名古屋站的铁路和周边街道，左侧使用栅格瓦片，右侧使用矢量瓦片。](./images/openstreetmap-raster-vector.png)

[地图数据 © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

使用 globe-map 可以轻松实现地理信息系统（GIS）中的常见操作，例如在地理要素所在的位置放置图标、绘制道路和建筑物。你还可以在时间轴上记录点位的移动，重现过去某一时刻的地图。

[在浏览器中试用演示](https://kekyo.github.io/globe-map/)

许多地图绘制库采用基于不可变对象的 API。globe-map 采用命令式 API，便于快速修改地图上的各个元素。更改坐标、调整颜色等显示属性，或通过插值实现动画，都很简单，计算开销也很小。

### 主要功能

- 使用 JavaScript、WebGL2 和 WebAssembly，可在 Chromium、Firefox 等现代浏览器中运行。
- npm 包含有 TypeScript 类型声明。只需几行代码就能在 Web 应用中嵌入地图查看器。
- 将地面、道路和建筑物绘制在不同的图层中，分别调整叠放顺序和不透明度。
- 用高程数据表现地形起伏，根据建筑物的高度进行三维显示，点击建筑物即可获取其 ID。
- 让点位图标正对屏幕或贴合地表，还能沿道路和航线排列文字。
- 在地表铺设栅格地图瓦片，或直接根据矢量瓦片绘制地图。
- 通过拖动鼠标和滚动滚轮移动相机，获取指针所指地表位置的经度、纬度和高度。
- 在时间轴上记录点位的移动，并重现指定时刻的位置（实验性功能）。
- 使用可选的 React 组件在 React 页面中嵌入地图。

### 运行环境

- 浏览器需支持 WebGL2 和 WebAssembly。大多数现代浏览器都满足这一要求。
- React 为可选依赖，支持 React 18 及以上版本。

---

## 安装

在 Web 应用的目录中安装 [globe-map 的 npm 包](https://www.npmjs.com/package/globe-map)。

```sh
npm install globe-map
```

## 快速开始

下面的示例展示如何显示 OpenStreetMap 地图。在 HTML 中添加绘制地图的画布和用于显示署名的空元素，通过 CSS 设置画布的显示尺寸。注册瓦片数据源时指定署名文本及链接。

### index.html

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
      #attribution { position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px; }
    </style>
  </head>
  <body>
    <!-- 在此处显示地球仪。 -->
    <canvas id="globe"></canvas>
    <div id="attribution" hidden></div>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

### main.ts

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// 创建 GlobeData 实例，统一管理数据。
const data = await createGlobeData();

// 添加 OpenStreetMap 栅格瓦片数据源。
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// 创建与画布关联的 GlobeMap 实例。
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  view: { lng: 136.88515351281148, lat: 35.170400346340735, z: 12_000_000, bearing: 0 },
  antialias: false,
});
map.addLayer({
  id: 'osm-map', type: 'raster', source: osm,
});
const controls = attachPointerControls(map, canvas);

// 根据当前可见的图层更新署名。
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

// 如果浏览器将页面保存在往返缓存中，则保留地图。
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    stopCredits();
    controls.release();
    map.release();
    data.release();
  }
});
```

详细步骤请参阅[教程](./docs/zh-CN/tutorial.md)。

## 试用演示

打开[演示列表](https://kekyo.github.io/globe-map/)，即可在浏览器中试用三个示例。每个示例的标题栏都会显示所用的 globe-map 版本。

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) 可以移动地图、选择山峰，观察地形起伏。
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) 可以让 1 到 100,000 个箭头同时移动。你可以切换底图和坐标更新方式，控制引线的显示以及相机是否跟随箭头。[操作与测量方法（英文）](./examples/many-icons/README.md)
- [Timeline](https://kekyo.github.io/globe-map/timeline/) 可以在左侧地图上跟踪点位的最新位置，同时在右侧地图上回放过去的移动轨迹。

如需在本地试用，请在仓库根目录依次执行 `npm ci` 和 `npm run build`，然后运行对应的命令启动示例。

| 示例 | 启动命令 |
| --- | --- |
| OpenStreetMap | `npm run dev` |
| Many icons | `npm run dev --workspace=examples/many-icons` |
| Timeline | `npm run dev --workspace=examples/timeline` |

---

## 文档

- [教程](./docs/zh-CN/tutorial.md)
- [公共 API 概览](./docs/zh-CN/api.md)
- [移动相机并根据屏幕位置获取经纬度](./docs/zh-CN/view-and-controls.md)
- [使用栅格瓦片和矢量瓦片](./docs/zh-CN/sources-and-layers.md)
- [在点位上显示图标和标注](./docs/zh-CN/points-and-icons.md)
- [绘制道路和建筑物，查询指针所指的建筑物](./docs/zh-CN/vector-layers.md)
- [表现地形起伏并在地表放置图标](./docs/zh-CN/terrain-and-heights.md)
- [对点位移动进行插值](./docs/zh-CN/interpolation.md)
- [操作时间轴（实验性功能）](./docs/zh-CN/timeline.md)
- [调整光照和星空，检查画质并测量渲染性能](./docs/zh-CN/rendering.md)
- [在 React 中显示地图并订阅点位更新](./docs/zh-CN/react.md)

### 渲染性能测试报告

- [测量矢量瓦片的渲染性能和相机操作耗时](./docs/zh-CN/rendering-performance.md)
- [加载新矢量瓦片时的操作延迟](./docs/zh-CN/mvt-tile-transitions.md)
- [加载新矢量瓦片期间的操作响应和地图显示耗时](./docs/zh-CN/mvt-rendering-performance.md)
- [加载矢量瓦片期间的画面更新间隔和操作响应](./docs/zh-CN/mvt-frame-pacing.md)

---

## 关于本项目

globe-map 基于 [maplibre-gl-layers](https://github.com/kekyo/maplibre-gl-layers/) 和 [massive-sprites](https://github.com/kekyo/massive-sprites/) 的开发成果。用过其中任何一个项目，你就会发现 globe-map 的 API 十分熟悉。

## 许可证

[MIT 许可证](./LICENSE)
