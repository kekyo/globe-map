# 시점 변경 및 지표면 좌표

카메라 위치를 경도 `lng`, 위도 `lat`, 높이 `z`로 지정합니다. 경도와 위도는 도, 높이는 미터입니다. 다음 예제에서는 튜토리얼에서 사각형을 그은 `main.ts`의 `map`과 `canvas`를 사용합니다. [지구본에 사각형 그리기](./tutorial.md#지구본에-사각형-그리기)

## 카메라 이동

`setView`에는 변경할 항목만 전달하면 됩니다. 다음 예제에서는 카메라 고도를 낮추고 북쪽에서 시계 방향으로 25도 회전합니다. `pitch`는 카메라가 바로 아래를 향할 때를 0도로 하여 지평선 쪽으로 기울이는 각도입니다. 허용 범위는 고도에 따라 달라집니다.

```ts
map.setView({ z: 8_000_000, bearing: 25, pitch: 8 });
console.log(map.getView());
```

초기 시점은 첫 번째 프레임에서 지정된 위치에 표시됩니다. `setView`, `rotateBy`, `tiltBy`, `scaleAltitude`는 기본적으로 180밀리초 동안 목표에 도달합니다. 중간에 동일한 항목을 지정하면, 그 시점의 표시 값에서 새로운 목표 방향으로 이동합니다. `getView()`는 현재 표시 값을 반환하며, 예를 들어 `getViewInterpolationState().bearing.target`은 목표의 방위를 반환합니다.

시간을 변경하려면 지도 생성 시 `cameraMotion: { durationMs: 250 }`를 지정합니다. `cameraMotion: false`를 지정하면 보간을 명시하지 않은 작업은 즉시 반영됩니다. 항목별로 `map.setView({ bearing: { value: 90, interpolation: null } })`를 사용하여 즉시 동작을 선택할 수도 있습니다.

`map.zoomBy(0.5, { x, y })`와 같이 배율과 화면상의 위치를 전달하여 지구의 한 점을 중심으로 확대 및 축소합니다. 배율 0.5는 높이가 절반이 됩니다. 계산된 높이가 지도의 최소 높이보다 낮을 경우 최소 높이에서 멈춥니다. 위도와 경도를 유지하면서 높이를 변경하려면 `map.scaleAltitude(0.5)`를 사용합니다.

최상한도와 최하한도를 설정할 경우, 지도 생성 시 `limits: { minAltitude: 200, maxAltitude: 8_000_000 }`와 같이 양쪽 모두 미터 단위로 지정합니다. '거리 구획이 보일 때까지 확대'와 같은 버튼으로 알려진 높이로 이동하려면 `map.zoomTo(1200)`를, 일정한 각도만큼 방향을 바꾸려면 `map.rotateBy(15)` 또는 `map.tiltBy(5)`를 사용할 수 있습니다.

`panBy`와 `orientBy`는 잡은 지표면의 점을 화면상의 지정 위치까지 이동시킵니다. `zoomTo`와 `zoomBy`는 각 프레임에서 포인터 바로 아래의 지표면의 점을 유지합니다. 줌에서는 높이를 로그 스케일로 보간합니다. 연속적으로 휠을 돌리면, 이전 목표 높이에 다음 배율을 곱합니다. 지평선이나 위도의 상한으로 지정된 위치를 따라갈 수 없으면, 추적 가능한 범위 내에서 이동합니다.

## 포인터로 조작하기

튜토리얼의 `attachPointerControls(map, canvas)`를 통해 다음 조작이 활성화됩니다.

| 조작 | 지도의 움직임 |
| --- | --- |
| 지표면을 드래그 | 드래그한 지점이 포인터에 따라옵니다 |
| 휠 | 포인터의 위치를 중심으로 확대 및 축소합니다 |
| Shift를 누른 채로 지표를 드래그합니다 | 화면 중앙에 보이는 지표의 점을 중심으로 방위를 변경합니다 |
| Ctrl를 누른 채로 상하로 드래그합니다 | 위로 드래그하면 지평선 쪽으로 기울고 아래로 드래그하면 다시 바로 아래를 향합니다 |
| Ctrl를 누른 채로 휠을 사용합니다 | 시점의 위도를 유지하고 고도를 변경합니다 |

Shift 키를 누른 채 드래그하여 회전하거나, 이동 시에는 빠르게 움직인 후 손을 떼면 짧게 미끄러졌다 멈춥니다. 지도를 기울여 회전시키더라도 드래그를 시작한 순간 중앙에 보였던 지점의 위치는 관성에 의해 회전하는 동안에도 중앙에 머뭅니다. 속도는 마우스 이벤트에 기록된 시간과 위치로부터 계산됩니다. 최근 입력이 적을 때, 미세 조정을 할 때, 포인터를 정지한 후 떼었을 때는 그 위치에서 멈춥니다. 미끄러지는 거리는 떼기 직전에 실제로 움직인 거리에 따라 제한됩니다. 다음 드래그 또는 포커스 이동 시 미끄러짐은 종료됩니다. 관성만 멈추도록 카메라 보간을 사용하려면 지도 생성 시 `cameraMotion: { inertia: false }`를 지정합니다.

뷰마다 드래그 및 휠에 할당할 키를 변경할 수 있습니다. 회전과 기울기에는 별도의 키를 지정합니다. 두 키를 동시에 누르고 드래그하면 먼저 누른 키의 동작이 포인터를 놓을 때까지 계속됩니다. 누른 순서를 알 수 없는 경우 기울기가 우선시됩니다. 선택 가능한 키는 `Shift`, `Control`, `Alt`, `Super` 입니다. Command 키나 Windows 키에는 `Super`를 지정합니다.

```ts
const controls = attachPointerControls(map, canvas, {
  modifiers: { rotateDrag: "Alt", pitchDrag: "Super", altitudeWheel: "Control" },
});
```

React의 `GlobeView`는 동일한 설정을 `controls` 속성에 전달할 수 있습니다.

인터랙션을 일시적으로 멈추려면 `attachPointerControls`가 반환한 `controls.release()`를 호출합니다. 다른 컴포넌트에서의 `setView` 나 `zoomTo`는 계속 사용할 수 있습니다. 포인터 조작을 재개하려면 동일한 캔버스에 다시 `attachPointerControls`를 호출합니다.

### 터치 제스처

`attachPointerControls(map, canvas)`의 기본 모드는 `direct`입니다. 한 손가락으로 지도를 끌다가 빠르게 떼면 지도가 잠시 더 움직입니다. 두 손가락을 대면 두 손가락의 중점 아래에 있는 지표면을 잡을 수 있습니다.

- 두 손가락을 벌리면 확대되고 오므리면 축소됩니다. 확대·축소하거나 회전하면서 중점을 움직이면 지도도 함께 이동합니다.
- 처음부터 두 손가락을 나란히 위로 움직이면 시선이 지평선을 향하고, 아래로 움직이면 다시 수직으로 내려다봅니다. 기울기를 조절하다가 다른 동작으로 바꾸려면 손가락을 뗐다가 다시 대세요.
- 두 손가락을 15° 넘게 돌리면 초과한 각도만큼 지도가 회전합니다. 20° 돌리면 지도가 5° 회전하고, 이후에는 반대 방향으로 조금씩 조정할 수 있습니다. 손가락 사이가 48 CSS 픽셀 미만이면 회전을 잠시 멈추고, 손가락을 떼면 회전이 끝납니다.

`touch.rotationThreshold`에 회전을 시작할 각도를 도 단위로 0 이상 지정합니다. `touch.rotate`, `touch.zoom`, `touch.pitch`를 각각 `false`로 설정하면 회전, 두 손가락 확대·축소, 기울기 조절을 개별적으로 끌 수 있습니다.

### 페이지 스크롤

긴 페이지에서는 지도마다 `cooperative`를 선택할 수 있습니다. 한 손가락으로 페이지를 위아래로 스크롤합니다. 지도를 이동하려면 스크롤이 시작되기 전에 두 손가락을 대세요. [브라우저에서 스크롤이 이미 시작됐다면](https://www.w3.org/TR/pointerevents3/#determining-supported-direct-manipulation-behavior) 손가락을 뗐다가 다시 대세요. 이 모드에서는 지도를 위아래로 이동할 수 있도록 기울기 조절이 기본적으로 꺼져 있습니다. `pitch: true`로 켤 수 있습니다.

다음 예제는 탭한 위치의 지표면을 조회합니다. `onTap`은 캔버스 콘텐츠 영역의 왼쪽 위를 원점으로 하는 CSS 픽셀 좌표를 받습니다.

```ts
const controls = attachPointerControls(map, canvas, {
  touch: {
    mode: 'cooperative',
    onTap: point => console.log(map.pickSurface(point)),
  },
});
```

두 번 탭한 시간 간격이 300ms 이내이고 위치 차이가 24 CSS 픽셀 이내이면 두 번째 탭 위치를 중심으로 고도를 절반으로 낮춥니다. 최저 고도와 카메라 보간 설정은 `zoomBy`와 같습니다.

탭할 때 손가락이 4 CSS 픽셀까지 움직여도 지도는 움직이지 않습니다. 한 번 탭하면 더블 탭 대기 시간이 지난 후 `onTap`이 한 번 호출됩니다. 더블 탭, 드래그, 두 손가락 조작에는 호출되지 않습니다. `doubleTapZoom: false`로 더블 탭 확대를 끄면 탭한 손가락을 떼는 즉시 알림을 받습니다.

## 클릭한 지점 확인하기

`pickSurface`는 화면상의 위치에서 렌더링된 지표면의 경도·위도·고도를 반환합니다. 우주나 캔버스 바깥을 가리키면 `null`을 반환합니다. 다음 예시는 테두리선, 내부 여백, CSS 변형이 없는 캔버스에서 사용할 수 있습니다.

```ts
canvas.addEventListener('click', (event) => {
  if (event.pointerType === 'touch') return; // 터치 선택은 onTap에서 처리합니다.
  const rect = canvas.getBoundingClientRect();
  const ground = map.pickSurface({
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  });
  if (ground) console.log(ground.lng, ground.lat, ground.z);
});
```

화면 좌표는 캔버스의 렌더링 영역의 왼쪽 위가 원점이며, 단위는 CSS 픽셀입니다. 위도와 경도만 구할 때는 `unproject`, 화면상의 위치를 구할 때는 `project`를 사용합니다. `project` 도 해당 지점이 보이지 않는 경우 `null`을 반환합니다.

시점의 변화에 다른 UI를 연동하려면 `map.on('viewchange', listener)`를 통해 변경된 후의 시점을 받을 수 있습니다. 반환된 함수를 호출하면 구독을 해제할 수 있습니다.

동시적으로 이동 목표와 현재 위치를 표시하려는 UI 에는 `map.observeViewInterpolation()`을 사용할 수 있습니다. `getSnapshot()`를 통해 `z.current`와 `z.target`을 읽으며, `subscribe`를 통해 그 변화를 구독합니다. 캔버스의 표시 크기를 변경한 직후, 다음 렌더링에 맞춰 화면 좌표를 업데이트하려면 `map.resize()`를 호출할 수 있습니다.
