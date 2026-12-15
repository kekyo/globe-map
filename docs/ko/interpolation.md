# 지점의 이동 보간하기

위치 업데이트 간격이 길 경우 아이콘은 다음 좌표로 점프합니다. 보간 시간을 지정하면 그 사이에 표시할 위치를 계산하여 아이콘을 부드럽게 움직일 수 있습니다. 지정된 좌표까지 이동하는 `feedback`과 이전 이동량을 사용하여 다음 위치까지 예측하는 `feedforward`를 선택할 수 있습니다.

## 두 개의 화살표를 움직입니다

‘지점에 마커 놓기’에서 만든 `points`와 `icons`를 사용합니다. 다음 예제를 추가하면 위아래 화살표가 같은 경도에서 동시에 출발합니다. 버튼을 눌러 몇 번이든 재생할 수 있습니다. [마커 준비](./points-and-icons.md#지점에-마커-놓기)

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
replay.textContent = '다시 움직입니다';
replay.onclick = moveMarkers;
canvas.after(replay);
moveMarkers();
```

이전 입력이 서경 16도, 이번 입력이 경도 0도이므로 동쪽으로 16도 이동한 것입니다. 위의 화살표는 이번 입력에서 멈추고, 아래의 화살표는 동일한 이동량을 다시 더한 동경 16도에서 멈춥니다. 둘 다 1,600밀리초의 직선적인 보간입니다.

![두 개의 화살표가 서경 16도에서 동쪽으로 움직입니다. 위의 화살표는 경도 0도에서 멈추고, 아래의 화살표는 동경 16도까지 진행합니다.](../../images/interpolation.webp)

| 화살표 | 시작 시 | 800밀리초 후 | 1,600밀리초 후 |
| --- | --- | --- | --- |
| 위 (`feedback`) | 서경 16도 | 서경 8도 | 0도 |
| 아래 (`feedforward`) | 서경 16도 | 0도 | 동경 16도 |

## 업데이트 시간과 보간 설정

`updateMany`의 두 번째 인수는 `performance.now()`와 동일한 시계로 측정된 밀리초입니다. 생략하면 현재 시간을 사용합니다. 중간에 다음 좌표를 전달하면, 그 시점의 표시 위치에서 새로운 종점 방향으로 이동합니다.

동일한 지점의 동일한 항목에 수치만 전달하면 이전 보간 설정을 계승합니다. 다음 예에서는 위의 화살표의 보간을 해제하고 즉시 서경 8도로 이동합니다. 표시 중인 좌표는 `getPointState`의 `current`에서 확인할 수 있습니다.

```ts
points.update({ id: 'arrival', lng: { value: -8, interpolation: null } });
console.log(points.getPointState('arrival')?.current.lng);
```

카메라의 높이 또는 레이어의 불투명도에도 동일한 형식을 사용할 수 있습니다. 예를 들어 `icons.setState({ opacity: { value: 0.5, interpolation: { mode: 'feedback', durationMs: 500 } } })`를 사용하면 화살표가 0.5초 동안 반투명해집니다. 과거의 위치를 표시하기 위해 관측 시일을 지정하는 방법은 역사 가이드에서 다룹니다. [타임라인 조작하기](./timeline.md)

## 구면상의 경로를 선택합니다

장거리 이동에서는 경도와 위도를 각각 보간하는 방법과 두 지점을 지나는 대원 (great circle) 을 따라 이동하는 방법을 선택할 수 있습니다. 대원은 지구의 중심을 지나는 평면으로 구면을 잘랐을 때 생기는 원입니다. 다음은 `arrival`의 경도와 위도를 `horizontal`으로 한 쌍으로 묶어 짧은 쪽의 대원 호를 따라 이동시키는 예시입니다.

```ts
points.update({
  id: 'arrival',
  horizontal: {
    path: 'great-circle', value: { lng: 25, lat: 35 },
    interpolation: { mode: 'feedback', durationMs: 2400, easing: { type: 'sine', mode: 'in-out' } },
  },
});
```

`easing`은 이동 중의 속도 변화를 지정합니다. 여기서는 시작점과 끝점 근처에서 천천히 움직입니다. `horizontal`으로 업데이트할 때는 동일한 업데이트의 `lng`과 `lat`을 생략합니다. 높이 `z`는 독립적으로 업데이트할 수 있습니다. 중간에 높이를 추가하려면, `z`의 보간 설정에 `path: { type: 'arc', height: 1000 }` 처럼, 궤도의 중간에서 추가할 높이를 미터로 지정합니다.
