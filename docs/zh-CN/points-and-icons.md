# 在点位上显示图标和标注

将地点的 ID 和坐标注册到 `points` 数据源，并在 `icons` 图层中渲染图像。在同一数据源上叠加多个图层，可以在同一地点显示不同大小和方向的图像。

## 在点位上放置标记

在教程的 `main.ts` 末尾添加以下示例，将在赤道绘制一个四边形，并在其左侧显示黄色箭头。此示例在浏览器中绘制箭头。如果手头有图像，可以将该图像的 URL 传递给 `addIcon` 的 `image` 参数。[在地球仪上绘制四边形](./tutorial.md#在地球仪上绘制正方形)

```ts
const symbol = document.createElement('canvas');
symbol.width = symbol.height = 24;
const pen = symbol.getContext('2d')!;
pen.fillStyle = '#ffeb74';
pen.beginPath();
pen.moveTo(12, 1);
pen.lineTo(22, 22);
pen.lineTo(12, 17);
pen.lineTo(2, 22);
pen.closePath();
pen.fill();
const arrow = await data.addIcon({ id: 'arrow', image: pen.getImageData(0, 0, 24, 24) });

const points = data.addSource({ id: 'vehicles', type: 'points' });
points.add([{ id: 'vehicle', lng: -16, lat: 4, z: 0 }]);
const icons = map.addLayer({
  id: 'markers', type: 'icons', source: points,
  style: { image: arrow, width: 24, height: 24, mode: 'billboard' },
});
```

默认的 `billboard` 面向屏幕，`surface` 沿地表方向。`width` 和 `height` 的默认单位是 CSS 像素。若要按实际尺寸绘制，请指定 `sizeUnit: 'meters'`。叠加在地图坐标上的图像位置可通过 `anchor` 指定，其中 `[0.5, 0.5]` 表示中心，`[0.5, 1]` 表示下边中心。

## 移动点位

通过指定相同 ID 来更新位置时，箭头会移至四边形的右侧。箭头的方向可在图层中更改。单个点位的 `rotation` 为顺时针角度。

使用地理方位旋转箭头时，请指定 `rotation` 属性为以北方为 0 度的顺时针角度。例如，指向东方的箭头应设置为 `rotation: 90`。广告牌的方向可通过 `rotationAlignment` 进行选择。

- `icons.setStyle({ mode: 'billboard', rotationAlignment: 'bearing' })` 会从行进方位中减去相机方位角。如果东方位于屏幕上方，则指向东方的箭头将朝上，即使仅改变地图倾斜角度，其方向也会保持不变。
- `icons.setStyle({ mode: 'billboard-perspective', rotationAlignment: 'map' })` 会将每个地点的前进方向投影到屏幕上。即使倾斜地图，箭头尖端也会指向屏幕上的前进方向。

默认的 `rotationAlignment: 'image'` 以图像的上方向为基准进行旋转。

```ts
points.update({ id: 'vehicle', lng: 16, lat: 4 });
icons.setFeatureStyles([{ id: 'vehicle', rotation: 90 }]);
```

使用 `points.remove(['vehicle'])` 可以移除地点。若要保留地点并统一隐藏图标，请指定 `icons.setState({ visible: false })`。

## 列出地点名称

名称等属于地理要素的信息可保存在地点的 `attributes` 中。以下示例设置名称，并订阅该变更以便在地图侧边栏的一览中使用。

```ts
points.update({ id: 'vehicle', attributes: { name: '巡回车' } });
const point = points.observePoint('vehicle', ['attributes']);
const showName = () => console.log(point.getSnapshot()?.attributes?.name);
showName();
const stopName = point.subscribe(showName);
// 关闭一览时调用 stopName()。
```

在订阅项中添加 `current` 可接收显示坐标的变更。仅读取一次时使用 `getPointState(id)`，批量读取多个 ID 时使用 `getPointStates(ids)`。若从正在回放历史的地图中读取，则对 `map.getPointView(points)` 执行相同操作。[时间轴](./timeline.md)

地点的名称和坐标在视图之间共享。颜色和方向是每层独立的设置。`icons.setStyle(...)` 会更改层的默认值，`setFeatureStyles(...)` 会为指定的地点添加设置。使用 `getFeatureStyle(id)` 读取当前应用的值，使用 `clearFeatureStyles([id])` 可将地点恢复为默认显示。

## 批量更新坐标

当您需要对多个地点应用不同的更改时，请将每个地点的 ID 和要更改的项目并列传递给 `points.updateMany(...)`。以下示例将同时更新巡回车的经纬度和车库的高度。

```ts
points.add([{ id: 'depot', lng: 12, lat: 4, z: 0 }]);
points.updateMany([
  { id: 'vehicle', lng: 16, lat: 4 },
  { id: 'depot', z: 12 },
]);
```

如果同一地点群的坐标以经度和纬度的列形式重复传入，请先使用 `createCoordinateBatch(ids)` 确定注册顺序，这样可以省去每次更新时传递 ID 的麻烦。

```ts
const batch = points.createCoordinateBatch(['vehicle']);
batch.update({ lng: Float64Array.of(16), lat: Float64Array.of(4) });
batch.release();
```

如果只传入经度，纬度和高度将被保留。如果删除地点并用相同 ID 重新创建，则使用先前注册的更新将返回 `false`。若要更新该地点，请创建新的注册。

## 用相机追踪移动的点位

可以在更新同一地点的经纬度和方向的同时，将该地点显示在地图中央。下一个示例中，在箭头移动并旋转90度的1秒内，相机的方位也会随箭头一起改变。

```ts
const t = performance.now();
const smooth = { mode: 'feedback', durationMs: 1000 } as const;
map.setCameraTracking({ source: points, id: 'vehicle', headingLayer: icons });
points.update({
  id: 'vehicle',
  lng: { value: 18, interpolation: smooth },
  lat: { value: 5, interpolation: smooth },
}, t);
icons.setFeatureStyles([{
  id: 'vehicle', rotation: { value: 180, interpolation: smooth },
}], t);
```

仅追踪位置时省略 `headingLayer`。地图会在每一帧使用插值值，因此可以在输入之间追踪同一地点。追踪的基准是地球基准球面上的经纬度。高度和倾斜可在相机侧调整。如果打开多个地图，可以为每个视图选择追踪目标。可通过 `map.setCameraTracking(null)` 解除追踪。删除追踪中的点位后，即使之后使用相同的ID，追踪也不会重新开始。

## 为箭头添加不同的图像和引出线

在图像中固定于地图的位置称为锚点。接下来的示例将一个小箭头放置在每个主箭头中心右侧 36 像素处，并用线连接两者。由于主图像的下端被设为锚点，因此旋转主图像时，线的起点也会随之移动。即使重复使用同一图像或注册不同的图像，指定方法也完全相同。

```ts
icons.setStyle({ anchor: [0.5, 1] });
icons.setLinkedImages([{
  id: 'pointer', image: arrow, width: 12, height: 12,
  mode: 'billboard', origin: { at: 'center' },
  distance: 36, bearing: 90, order: 1,
  leaderLine: { width: 2, color: [1, 1, 1, 1] },
}]);
const smoothOrbit = { mode: 'feedback', durationMs: 1200 } as const;
icons.updateLinkedImage('pointer', {
  bearing: { value: 180, interpolation: smoothOrbit },
  rotation: { value: 90, interpolation: smoothOrbit },
});
```

`bearing` 表示子相对于父元素的方位角，`rotation` 表示以子元素自身锚点为中心的旋转角度。若子元素为 `billboard` 或 `billboard-perspective`，则方位角以屏幕上方为 0 度，按顺时针方向指定。即使倾斜地图，以相同距离绕子元素一周，在屏幕上仍会形成圆形轨迹。若子元素为 `surface`，则子元素沿父元素所在的平面旋转，因此倾斜地图时，沿地表运行的轨迹在深度方向上会显得缩短。

可以为距离（`distance`）和不透明度（`opacity`）分别指定不同的插值。要将原点设置为父元素的锚点，请传递 `origin: { at: 'anchor' }`；要将另一个子图像设置为父元素，请传递 `origin: { image: 'pointer', at: 'center' }`。距离和线宽与图层 `sizeUnit` 使用相同的单位。

要更改子图像的大小，请使用 `icons.updateLinkedImage('pointer', { width: 18, height: 18 })`。对于带有引出线的图像，也可通过 `leaderLineWidth` 更改线的粗细。即使更改了图像大小和线的粗细，父子之间的相对距离以及当前的旋转角度仍会保持不变。

按 `order` 值从小到大的顺序进行渲染。主图像为 0，线位于两端图像的后方。父级与子级的显示模式可分别设置。`surface` 沿地表渲染图像。`billboard` 和 `billboard-perspective` 均平行于屏幕渲染，后者将各点位处从相机视角观察的方向映射为图像朝向。若需为不同点位设置不同的文字或符号，请在副图像中以 `featureImages: [{ id: 'vehicle', image: arrow }]` 的形式指定图像。使用 `icons.setLinkedImages([])` 可一并移除副图像与线。

要在旋转的图像上叠加文字，请在文字图像中指定 `mode: 'parent-image'`。在此模式下，父图像的上方向是 `bearing` 和 `rotation` 的参考基准。例如，当 `bearing: 90` 时，放置在右侧的文字即使在父图像旋转过程中，也会始终显示在图像的右侧。

使用此方法叠加的背景和文字标注会按点位分组，并从后方的标注开始依次渲染。当两个标注重叠时，前方的背景会覆盖后方的文字。若背景为半透明，则后方文字会相应透出。文字 `order` 决定单个标注内部的顺序，背景 `order` 决定整个标注与其他图像的重叠顺序。

## 随相机距离增大逐渐淡化图标

为 `icons.setDistanceFade` 指定开始变淡的距离（`startMeters`）和完全消失的距离（`endMeters`），单位为米。开始距离必须大于等于 0，结束距离必须是一个大于开始距离的有限值。

```ts
icons.setDistanceFade({
  startMeters: 8500,
  endMeters: 10000,
  features: [{ id: 'vehicle', startMeters: 4250, endMeters: 5000 }],
});
```

本例中，距离相机 8,500 m 以内的点位以原始不透明度显示，9,250 m 处变为半透明，10,000 m 及以上则完全透明。`vehicle` 仅在 4,250 m 处开始变淡，并在 5,000 m 处消失。

距离包含相机与点位之间的高差。当相机或点位移动时，不透明度会根据各视图中渲染位置而变化。属于同一点位的副图像和引出线也会乘以各自的不透明度系数。可通过 `icons.setDistanceFade(null)` 禁用基于距离的淡出效果。

## 沿线条绘制文字

要沿道路或航线显示文字，请将横排文字制成图像，再用 `addIcon` 注册。下面的示例在正方形南侧显示“航线”。`width` 和 `height` 的单位是屏幕上的 CSS 像素。路径的长度必须足以容纳整个标注。

```ts
const labelCanvas = document.createElement('canvas');
labelCanvas.width = 64;
labelCanvas.height = 24;
const ink = labelCanvas.getContext('2d')!;
ink.font = '20px sans-serif';
ink.fillStyle = 'white';
ink.textAlign = 'center';
ink.textBaseline = 'middle';
ink.fillText('航线', 32, 12);
const caption = await data.addIcon({
  id: 'route-label', image: ink.getImageData(0, 0, 64, 24),
});
icons.setLineLabels([{
  image: caption, width: 64, height: 24,
  path: data.createLineLabelPath([
    { lng: -22, lat: -12 }, { lng: 0, lat: -15 }, { lng: 22, lat: -12 },
  ]),
}]);
```

路径标注会出现在屏幕上看起来最长路段的中点，并沿路径弯曲方向旋转。为每个标注指定 `placement: 'fixed'` 可将其位置固定在所给路径整体的中点。若中心位于屏幕外或被地形遮挡，则该标注不会显示。指定 `rotation: 'viewport'` 可保持文字水平，无论采用哪种布局。

`data.createLineLabelPath` 返回的路径可以在使用相同数据的其他视图中显示。`setLineLabels` 会替换该图层的所有标注。可通过 `icons.setLineLabels([])` 清除。

![向右的黄色箭头，路径上排列着表示“航线”的日文文字。](../../images/marker-and-label.png)

## 选取图标和标注

`map.pickSymbol({ x, y })` 接收相对画布左上角的 CSS 像素坐标，返回最后一帧中位于最前方的符号，无匹配时返回 `undefined`。`layerId` 标识显示图层。对于 `icon`，`id` 为点 ID。对于 `line-label`，它是标注 ID，省略时使用图像 ID。用 `sourceLayer` 和 `featureId` 查询原始 MVT 要素。

同一 `group` 中的图层按 `priority` 从高到低占用空间。默认值为 0，同等优先级时上层优先。使用 `preferredId` 可让所选符号优先，省略可恢复原有顺序。传入 `null` 允许重叠。

```ts
map.setSymbolLayout('cities', { group: 'names', priority: 10 });
map.setSymbolLayout('towns', { group: 'names', preferredId: townId });
map.setSymbolLayout('towns', { group: 'names' });
map.setSymbolLayout('towns', null);
```
