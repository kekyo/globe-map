# 对点位移动进行插值

如果更新位置的时间间隔较长，图标会直接跳转到下一个坐标。指定插值时间后，可计算其间显示的位置，使图标平滑移动。可选择使用到达指定坐标的 `feedback` 或基于上次移动量预测下一位置的 `feedforward`。

## 移动两个箭头

使用“在地点放置标记”中的 `points` 和 `icons`。添加以下示例后，上下箭头将从同一经度同时移动。可多次通过按钮播放。[准备标记](./points-and-icons.md#在点位上放置标记)

```ts
const moveMarkers = () => {
  points.replace([
    { id: 'arrival', lng: -16, lat: 6, z: 0 },
    { id: 'prediction', lng: -16, lat: -6, z: 0 },
  ]);
  const startMs = performance.now();
  points.updateMany([
    { id: 'arrival', lng: { value: 0, interpolation: { mode: 'feedback', durationMs: 1600 } } },
    { id: 'prediction', lng: { value: 0, interpolation: { mode: 'feedforward', durationMs: 1600 } } },
  ], startMs);
};

const replay = document.createElement('button');
replay.textContent = '再次移动';
replay.onclick = moveMarkers;
canvas.after(replay);
moveMarkers();
```

由于上次输入为西经 16 度，本次输入为经度 0 度，因此向东移动了 16 度。上方的箭头在经度 0 度处停止，下方的箭头则在此基础上再增加相同的移动量，最终停在东经 16 度。两者均为 1,600 毫秒的线性插值。

![两个箭头从西经 16 度向东移动。上方箭头在经度 0 度处停止，下方箭头继续移动至东经 16 度。](../../images/interpolation.webp)

| 箭头 | 开始时 | 800 毫秒后 | 1,600 毫秒后 |
| --- | --- | --- | --- |
| 上（`feedback`） | 西经 16 度 | 西经 8 度 | 0 度 |
| 下（`feedforward`） | 西经 16 度 | 0 度 | 东经 16 度 |

## 更新时间和插值的设置

`updateMany` 的第二个参数是以与 `performance.now()` 相同时钟测量的毫秒数。省略则使用当前时间。中途传入下一个坐标时，将从当前显示位置向新的终点移动。

若仅向同一地点的同一项目传入数值，将继承之前的插值设置。下例中解除上方箭头的插值，并立即移至西经 8 度。显示中的坐标可通过 `getPointState` 的 `current` 确认。

```ts
points.update({ id: 'arrival', lng: { value: -8, interpolation: null } });
console.log(points.getPointState('arrival')?.current.lng);
```

同样适用于相机高度和图层不透明度。例如，使用 `icons.setState({ opacity: { value: 0.5, interpolation: { mode: 'feedback', durationMs: 500 } } })` 可使箭头在半秒内变为半透明。指定观测时间以显示历史位置的方法在历史指南中处理。[操作时间线](./timeline.md)

## 选择球面上的路径

在长距离移动中，可以选择分别插值经度和纬度的方法，或沿通过两地点的大圆移动。大圆是指通过地球中心的平面切割球面时形成的圆。以下示例将 `arrival` 的经度和纬度的值组合为 `horizontal`，并沿较短的大圆弧进行移动。

```ts
points.update({
  id: 'arrival',
  horizontal: {
    path: 'great-circle', value: { lng: 25, lat: 35 },
    interpolation: { mode: 'feedback', durationMs: 2400, easing: { type: 'sine', mode: 'in-out' } },
  },
});
```

`easing` 指定移动过程中的速度变化。此处将在起点和终点附近缓慢移动。使用 `horizontal` 更新时，省略相同的更新 `lng` 和 `lat`。高度 `z` 可独立更新。若想在途中添加高度，可在 `z` 的插值设置中指定轨道中间处添加的高度（以米为单位），例如 `path: { type: 'arc', height: 1000 }`。
