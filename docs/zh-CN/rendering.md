# 光照、星空和渲染质量

可以将光照方向固定于相机，或指定日期时间以从太阳方向照射地表。以下示例将添加到教程中在赤道上绘制四边形的 `main.ts`。[在地球仪上绘制四边形](./tutorial.md#在地球仪上绘制正方形)

## 切换昼夜

面向赤道附近经度 0 度，对比 3 月 20 日中午与 12 小时后的地表。`utcTimeMs` 以毫秒指定协调世界时（UTC）的 Unix 时间戳。

```ts
const noon = Date.UTC(2026, 2, 20, 12);
const midnight = noon + 12 * 60 * 60 * 1000;
map.setLighting({ mode: 'sunlight', utcTimeMs: noon, ambient: 0.12, softness: 0.2 });
map.setStars({ ...map.getStars(), brightness: 0.6 });

const changeTime = document.createElement('button');
changeTime.textContent = '切换昼夜';
let isDay = true;
changeTime.onclick = () => {
  isDay = !isDay;
  map.setSunlightTime(isDay ? noon : midnight);
};
canvas.after(changeTime);
```

![从相同纬度和高度观察的地球仪。左侧为中午，地表呈蓝色且明亮；右侧为 12 小时后，地表较暗。](../../images/sunlight.png)

`ambient` 表示无直射光照区域的亮度，`softness` 表示明暗过渡的平滑度。时间设置会在调用 `setSunlightTime` 时生效。移动视角时，针对指定日时的太阳方向保持不变。教程中使用的 `fixed` 会将光照方向固定于相机视角。若要直接渲染瓦片的原始颜色，请使用 `map.setLighting({ mode: 'none' })`。

星空可独立于地表照明进行设置。`setStars` 接收完整配置，若需修改部分参数，请先通过 `getStars()` 获取当前值作为基础。

要将在屏幕上显示照明设置，请使用 `getLighting()` 读取当前值。若要将设置面板与地图联动，可订阅 `observeLighting()` 和 `observeStars()`。两者均会在设置变更时发出通知，因此无需在每次相机移动时重新绘制设置面板。

## 建筑物的明暗效果和投影

将照明设置为 `fixed` 或 `sunlight` 时，面向光源的墙壁和屋顶会变亮。背向光源的墙壁也会根据面的朝向产生亮度差异。此功能适用于 MVT 建筑物以及指定高度的 `fill` 图层。

要绘制建筑物投射在地面或相邻建筑物上的阴影，请指定 `shadowStrength`。即使是同一座建筑物，像中庭墙壁那样被光线遮挡的表面也会产生阴影。

```ts
map.setLighting({
  mode: 'fixed',
  directionToLight: [-0.6, 0.6, 1],
  ambient: 0.25,
  softness: 0.2,
  extrusionShading: true,
  shadowStrength: 0.75,
});
```

`shadowStrength` 的范围是 0 到 1，用于指定阴影的浓度。默认值为 0，此时将省略绘制阴影的处理。当值为 1 时，完全被光线遮挡的表面仅保留由 `ambient` 指定的亮度。

要精细绘制阴影轮廓，请使用 `map.setQuality({ shadowQuality: 'high' })`。阴影图像将从标准的 1024×1024 像素变为 2048×2048 像素，GPU 内存使用量和渲染负载会增加。在显示过程中，可通过 `map.setQuality({ shadowQuality: 'standard' })` 恢复为标准设置。OSM 示例中，`Cast building shadows` 用于显示阴影，`High-quality shadows` 用于切换画质。

当需要将墙壁和屋顶分别涂成特定颜色时，请将 `extrusionShading` 设置为 `false`。墙壁的颜色会比屋顶更暗，建筑物投射的阴影浓度仍可通过 `shadowStrength` 进行调整。

## 画质与实际渲染尺寸

向 `setQuality` 传递希望修改的项目。在下例中，将用于渲染的像素比上限设置为 1。即使在高分辨率屏幕上，地球仪的显示尺寸仍由 CSS 指定的大小决定。

```ts
const stopInfo = map.on('render', () => {
  const info = map.getRenderingInfo();
  console.log(info.width, info.height, info.wasm, info.antialias);
  stopInfo();
});
map.setQuality({ maxPixelRatio: 1, textureFiltering: 'trilinear' });
```

`width` 和 `height` 是渲染缓冲区的实际像素数。`tileResolutionScale` 是决定选择相对于屏幕多精细的图像瓦片的倍数。`geometryErrorPixels` 指定在将曲面近似为三角形时允许的屏幕误差。值越小，所需的形状越精细。

`createGlobeData({ wasm: 'auto' })` 会根据浏览器是否支持 SIMD 指令集自动选择 `'simd'` 或 `'scalar'`。`'auto'` 是默认值。在每个使用该数据的视图中，可以通过 `map.getRenderingInfo().wasm` 确认所选方式。

抑制轮廓锯齿的 `antialias` 需在 `data.createGlobeMap(canvas, options)` 的 `options` 中指定。它仅在画布首次获取 WebGL2 上下文时生效。globe-map 的多采样渲染需要 `OES_shader_multisample_interpolation` 扩展。教程中指定了 `antialias: false`。[WebGL 扩展规范](https://registry.khronos.org/webgl/extensions/OES_shader_multisample_interpolation/) · [地球仪初始化选项](../../globe-map/src/types.ts)

## 在相同条件下测量渲染性能

`globe-map/benchmark` 中的 `createBenchmark` 可指定点位数量、更新条目数及相机运动等参数以测量多帧性能。请将“显示栅格瓦片”中使用的 PNG 准备于 `public/tiles/0/0/0.png`，并添加以下示例。用于测量的画布在初始化时也通过 `getContext` 禁用了抗锯齿。[准备示例瓦片](./sources-and-layers.md#显示栅格瓦片)

```ts
import { createBenchmark } from 'globe-map/benchmark';

const benchCanvas = document.createElement('canvas');
benchCanvas.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(benchCanvas);
benchCanvas.getContext('webgl2', { alpha: false, antialias: false });

const session = await createBenchmark(benchCanvas, {
  wasm: 'scalar', pointCount: 200, updatedPointCount: 100,
  seed: 1, warmupFrames: 5, frames: 30, cameraMotion: true,
  reference: 'local-example',
  source: {
    tilingScheme: 'web-mercator', urlTemplate: '/tiles/{z}/{x}/{y}.png',
    tileSize: 256, minZoom: 0, maxZoom: 0,
  },
  onState: (state) => {
    if (state === 'completed' || state === 'aborted') {
      const report = session.getResult();
      console.log(report?.valid, report?.frames.length, report?.reason);
    }
  },
});
session.start();
window.addEventListener('pagehide', () => session.release(), { once: true });
```

记录除前 5 帧外的 30 帧。完成运行后，控制台开头将输出 `true` 和 `30`。隐藏标签页或在测量期间更改画布尺寸会导致记录中断，原因将包含在结果中。比较时请使用相同的瓦片、地点数、屏幕尺寸和随机数种子，并将 `reference` 命名为可识别环境或构建的名称。

若要在应用程序中实际测量使用的源或相机操作，请使用相同的 `globe-map/benchmark` 中的 `createObservedGlobeData`。注册数据后，使用 `createObservedView` 创建视图，并通过返回值的 `setRecording(true)` 开始记录，即可通过回调接收每帧的测量值。使用 `resources()` 可以查看该时刻的内存和渲染资源。若仅需测量播放时间和刻度计算，可使用 `createObservedTimelineCalculation` 和 `createObservedTimelineMarksCalculation`。[测量 API 的参数与返回值](../../globe-map/src/benchmark.ts)

## 建筑物与标注的前后关系

默认情况下，如果前方有建筑物，则与建筑物重叠的地名和道路名部分会被遮挡。文字大小在画面上保持恒定。MVT 地名和道路名以及 POI 符号会根据放置点位的深度正对相机。通过 `setLineLabels()` 设置的沿路径排列的图像将遵循路径上的深度。栅格图像中包含的文字会随该图像一同渲染在地表上。

如果设施或地址的点位落在同一 MVT 底图上某一栋建筑物的内部，即使文字和符号与这栋建筑的屋顶或墙壁重叠，也能看见它们。如果前方有其他建筑物，重叠的部分就会被遮挡。位于庭院内、建筑物边界上或同时落入多栋建筑物的点位仍按正常的前后关系显示。

若要在建筑物前方显示从地形或地平线可见的标注，请在地图创建时指定 `labelDepthMode: "overlay"`。在显示的地图中，使用 `map.setLabelDepthMode("overlay")` 进行切换，使用 `"scene"` 可恢复原状。OSM 示例中，可通过矢量显示的 `Always show labels in front` 进行切换。
