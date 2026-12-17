# 视角变更与地表坐标

通过经度 `lng`、纬度 `lat` 和高度 `z` 指定相机位置。经纬度单位为度，高度单位为米。以下示例使用教程中绘制四边形的 `main.ts` 的 `map` 和 `canvas`。[在地球仪上绘制四边形](./tutorial.md#在地球仪上绘制正方形)

## 移动相机

调用 `setView` 时只需传入要更改的参数。下面的示例降低相机高度，并从正北方向顺时针旋转 25 度。`pitch` 表示相机向地平线倾斜的角度，垂直向下时为 0 度。允许的角度范围随高度而变。

```ts
map.setView({ z: 8_000_000, bearing: 25, pitch: 8 });
console.log(map.getView());
```

初始视图将从指定位置显示于第一帧。`setView`、`rotateBy`、`tiltBy`、`scaleAltitude` 默认以 180 毫秒的时间到达目标。如果在途中指定相同项，则将从当前显示值向新目标移动。`getView()` 返回当前显示值，例如 `getViewInterpolationState().bearing.target` 返回目标方位。

要更改时间，请在创建地图时指定 `cameraMotion: { durationMs: 250 }`。指定 `cameraMotion: false` 时，未明确指定插值的操作会立即反映。也可以针对每个项目使用 `map.setView({ bearing: { value: 90, interpolation: null } })` 选择即时动作。

要围绕地表某一点进行放大或缩小，请像 `map.zoomBy(0.5, { x, y })` 那样传入倍率和屏幕位置。倍率 0.5 时高度减半。当计算出的高度低于地图最低高度时，将停止在最低高度。若要在保持经纬度的同时改变高度，请使用 `map.scaleAltitude(0.5)`。

设置高度上限和下限时，在创建地图时像这样以米为单位同时指定：`limits: { minAltitude: 200, maxAltitude: 8_000_000 }`。要从“放大到街区”等按钮跳转到已知高度，请使用 `map.zoomTo(1200)`；若要每次以固定角度旋转，请使用 `map.rotateBy(15)` 或 `map.tiltBy(5)`。

`panBy` 和 `orientBy` 将抓取的地球表面点移动至屏幕上的指定位置。`zoomTo` 和 `zoomBy` 则在每一帧中保持指针正下方的地球表面点。缩放时以对数方式插值高度。连续滚动滚轮时，将当前目标高度乘以下一个放大倍数。当无法跟随地平线或纬度上限指定的位置时，将在可跟随范围内移动。

## 使用指针操作地图

通过教程中的 `attachPointerControls(map, canvas)` 启用以下操作。

| 操作 | 地图运动 |
| --- | --- |
| 拖拽地球表面 | 捕获的点位跟随指针 |
| 滚轮 | 以指针位置为中心进行缩放 |
| 按住 Shift 键并拖动地表 | 以画面中央可见的地表点为中心改变方位 |
| 按住 Ctrl 键并上下拖动 | 向上拖动使相机向地平线倾斜，向下拖动恢复垂直俯视 |
| 按住 Ctrl 键并滚动滚轮 | 保持视角经纬度不变，仅改变高度 |

通过平移和 Shift+ 拖动旋转时，快速移动后松开会短距离滑动并停止。即使倾斜地球仪进行旋转，在开始拖动时位于中央的地表点位，在因惯性旋转期间也会保持在中央。速度是根据鼠标事件记录的时间和位置计算得出的。当最近输入较少、进行微调、或停止指针后松开时，会在该位置停止。滑动距离会根据松开前实际移动的距离进行限制。后续的拖动或焦点移动将结束滑动。若要在使用相机插值的同时仅停止惯性，请在创建地图时指定 `cameraMotion: { inertia: false }`。

分配给拖拽和滚轮的按键可按视图进行更改。旋转和倾斜可分别指定不同的按键。同时按下两个按键进行拖拽时，先按下的按键操作将持续直到释放指针。若无法确定按键顺序，则优先使用倾斜操作。可选按键为 `Shift`、`Control`、`Alt`、`Super`。Command 键或 Windows 键应指定为 `Super`。

```ts
const controls = attachPointerControls(map, canvas, {
  modifiers: { rotateDrag: "Alt", pitchDrag: "Super", altitudeWheel: "Control" },
});
```

在 React 的 `GlobeView` 中，可将相同设置通过 `controls` 属性传递。

要暂时停止交互，请调用 `attachPointerControls` 返回的 `controls.release()`。来自其他组件的 `setView` 和 `zoomTo` 仍可继续使用。若要重新启用指针操作，请在同一画布上再次调用 `attachPointerControls`。

### 触控手势

`attachPointerControls(map, canvas)` 默认使用 `direct` 模式。用一根手指拖动地图，快速滑动后松手，地图会继续滑行一小段距离。用两根手指按住地图时，操作以两指中点下方的地表为基准。

- 两指张开放大，合拢缩小。缩放或旋转的同时，移动两指的中点即可平移地图。
- 开始时双指同时向上滑动，视角便向地平线倾斜。向下滑动可回到俯视视角。要从调整倾角切换到其他手势，请先抬起手指。
- 双指转动超过 15° 后，地图只旋转超出的角度。例如，双指转动 20° 时，地图旋转 5°。之后可以向反方向微调。两指间距小于 48 个 CSS 像素时暂停旋转，松手即停止旋转。

`touch.rotationThreshold` 指定开始旋转的角度，单位为度，取值须大于或等于 0。将 `touch.rotate`、`touch.zoom` 或 `touch.pitch` 设为 `false`，可分别禁用旋转、双指缩放或倾斜。

### 滚动页面

在长页面中，可以为每幅地图单独选择 `cooperative` 模式。单指上下滑动可以滚动页面。要移动地图，请在页面开始滚动前放下两根手指。[浏览器开始滚动页面后](https://www.w3.org/TR/pointerevents3/#determining-supported-direct-manipulation-behavior)，请抬起手指重新操作。此模式默认禁用倾斜，便于上下平移地图。设置 `pitch: true` 可启用倾斜。

下例查询轻触位置的地表信息。`onTap` 接收的坐标以画布内容区的左上角为原点，单位为 CSS 像素。

```ts
const controls = attachPointerControls(map, canvas, {
  touch: {
    mode: 'cooperative',
    onTap: point => console.log(map.pickSurface(point)),
  },
});
```

如果两次轻触的时间间隔不超过 300 毫秒，位置相距不超过 24 个 CSS 像素，地图会以第二次轻触的位置为中心，将高度减半。最低高度和相机插值设置与 `zoomBy` 相同。

轻触时手指移动不超过 4 个 CSS 像素，地图会保持不动。单击时，双击判定时间结束后调用一次 `onTap`。双击、拖动和双指操作都不会触发该回调。设置 `doubleTapZoom: false` 可禁用双击放大，并在轻触后抬起手指时立即收到通知。

## 查询点击位置的信息

`pickSurface` 从屏幕位置返回已渲染地表经度、纬度和高度。指向宇宙或画布外部时返回 `null`。以下示例适用于无边框、无内边距且无 CSS 变换的画布。

```ts
canvas.addEventListener('click', (event) => {
  if (event.pointerType === 'touch') return; // 通过 onTap 处理触控选择。
  const rect = canvas.getBoundingClientRect();
  const ground = map.pickSurface({
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  });
  if (ground) console.log(ground.lng, ground.lat, ground.z);
});
```

画面坐标以画布绘制区域的左上角为原点，单位为 CSS 像素。仅求经纬度时使用 `unproject`，从经纬度求画面位置时使用 `project`。`project` 也会在其点位不可见时返回 `null`。

若需将视图变化与另一 UI 联动，可通过 `map.on('viewchange', listener)` 获取变化后的视图。调用返回值函数可取消订阅。

若需同时显示移动的目标与当前位置的 UI，可使用 `map.observeViewInterpolation()`。通过 `getSnapshot()` 读取 `z.current` 与 `z.target`，并通过 `subscribe` 订阅其变化。若需在调整画布显示尺寸后立即更新屏幕坐标以配合下一帧的渲染，可调用 `map.resize()`。
