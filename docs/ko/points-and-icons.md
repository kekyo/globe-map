# 지점에 아이콘과 라벨 표시하기

지점의 ID와 좌표를 `points` 소스에 등록하고, `icons` 레이어에서 이미지를 렌더링합니다. 동일한 소스에 여러 레이어를 중첩하면 동일한 지점에 크기와 방향이 다른 이미지를 표시할 수 있습니다.

## 지점에 마커 놓기

튜토리얼의 `main.ts` 파일 끝에 다음 예제를 추가하면 사각형 왼쪽에 노란색 화살표가 나타납니다. 이 예제는 브라우저에서 화살표를 렌더링합니다. 이미지가 있는 경우 `addIcon`의 `image` 속성에 해당 URL을 전달할 수 있습니다. [지구본에 사각형 그리기](./tutorial.md#지구본에-사각형-그리기)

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

기본 `billboard`은 화면에 직각으로 맞닿게 되며, `surface`는 지표면을 따라 배치됩니다. `width`와 `height`의 기본 단위는 CSS 픽셀입니다. 실제 크기로 렌더링하려면 `sizeUnit: 'meters'`를 지정합니다. 지도 좌표 위에 겹쳐진 이미지 내의 위치는 `anchor`로 지정할 수 있으며, `[0.5, 0.5]`는 중앙, `[0.5, 1]`은 하단 중앙을 의미합니다.

## 지점을 이동합니다

같은 ID를 지정하여 위치를 업데이트하면 화살표가 사각형의 오른쪽으로 이동합니다. 화살표의 방향은 레이어에서 변경할 수 있습니다. 개별 지점의 `rotation`은 시계 방향의 각도입니다.

지리적 진행 방향에 따라 화살표를 회전시킬 때는 `rotation` 속성에 북쪽을 0도로 하는 시계 방향 각도를 지정합니다. 예를 들어 동쪽으로 향하는 화살표는 `rotation: 90` 입니다. 빌보드 방향은 `rotationAlignment`로 선택할 수 있습니다.

- `icons.setStyle({ mode: 'billboard', rotationAlignment: 'bearing' })`는 진행 방향에서 카메라의 방위각을 뺍니다. 동쪽이 화면 위라면 동쪽으로 향하는 화살표는 위를 향하며, 지도의 기울기를 변경해도 각도를 유지합니다.
- `icons.setStyle({ mode: 'billboard-perspective', rotationAlignment: 'map' })`는 각 지점의 진행 방향을 화면에 투영합니다. 지도를 기울여도 화살표의 끝이 화면상의 진행 방향을 향합니다.

기본 `rotationAlignment: 'image'`는 이미지의 상방을 기준으로 회전합니다.

```ts
points.update({ id: 'vehicle', lng: 16, lat: 4 });
icons.setFeatureStyles([{ id: 'vehicle', rotation: 90 }]);
```

지점을 제거하려면 `points.remove(['vehicle'])`를 사용합니다. 지점은 유지하면서 아이콘을 모두 숨기려면 `icons.setState({ visible: false })`를 지정합니다.

## 지점의 이름을 목록으로 표시합니다

이름과 같은 지형지물에 속하는 정보는 지점의 `attributes`에 저장할 수 있습니다. 다음 예시는 이름을 설정하고, 지도 옆에 있는 목록에서도 사용할 수 있도록 그 변경 사항을 구독합니다.

```ts
points.update({ id: 'vehicle', attributes: { name: '순찰차' } });
const point = points.observePoint('vehicle', ['attributes']);
const showName = () => console.log(point.getSnapshot()?.attributes?.name);
showName();
const stopName = point.subscribe(showName);
// 목록을 닫을 때 stopName() 을 호출합니다.
```

`current`을 구독 항목에 추가하면 표시 좌표 변경 사항도 수신됩니다. 한 번만 읽을 때는 `getPointState(id)`, 여러 ID를 한 번에 읽을 때는 `getPointStates(ids)`를 사용합니다. 재생 중인 지도에서 읽을 경우, `map.getPointView(points)`에 대해 동일한 작업을 수행합니다. [타임라인](./timeline.md)

지점의 이름과 좌표는 뷰 간에 공유됩니다. 색상과 방향은 레이어별 설정입니다. `icons.setStyle(...)`은 레이어의 기본값을 변경하고, `setFeatureStyles(...)`은 지정된 지점에만 설정을 추가합니다. `getFeatureStyle(id)`로 적용 중인 값을 읽을 수 있으며, `clearFeatureStyles([id])`로 지점을 기본 표시로 되돌릴 수 있습니다.

## 좌표를 한 번에 업데이트합니다

여러 지점에 각각 다른 변경을 적용할 때는 지점별로 ID와 변경하려는 항목을 나열하여 `points.updateMany(...)`에 전달합니다. 다음 예시는 순회차량의 위도와 경도를 한 번에 업데이트합니다.

```ts
points.add([{ id: 'depot', lng: 12, lat: 4, z: 0 }]);
points.updateMany([
  { id: 'vehicle', lng: 16, lat: 4 },
  { id: 'depot', z: 12 },
]);
```

동일한 지점군의 좌표가 위도와 경도의 열로 반복되어 전달되는 경우, 먼저 `createCoordinateBatch(ids)`로 등록 순서를 결정해 두면, 업데이트 때마다 ID를 전달하는 번거로움을 줄일 수 있습니다.

```ts
const batch = points.createCoordinateBatch(['vehicle']);
batch.update({ lng: Float64Array.of(16), lat: Float64Array.of(4) });
batch.release();
```

경도만 전달하면 위도와 높이는 유지됩니다. 지점을 삭제하고 동일한 ID로 다시 생성한 경우, 이전 등록을 사용한 업데이트는 `false`를 반환합니다. 해당 지점을 업데이트하려면 새 등록을 생성하세요.

## 움직이는 지점을 카메라로 추적합니다

동일한 지점의 위도와 경도를 업데이트하면서 그 지점을 지도 중앙에 표시할 수 있습니다. 다음 예제는 화살표가 이동하며 1초 동안 90도 회전하는 동안 카메라의 방위도 화살표와 함께 변경됩니다.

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

위치만 추적할 때는 `headingLayer`를 생략합니다. 지도는 각 프레임에서 보간된 값을 사용하므로, 입력과 입력 사이에서도 동일한 지점을 추적할 수 있습니다. 추적 기준은 지구 기준 구면상의 위도와 경도입니다. 고도와 기울기는 카메라 측에서 조정할 수 있습니다. 여러 개의 지도를 열 경우 뷰마다 추적 대상이 선택 가능합니다. `map.setCameraTracking(null)`으로 해제할 수 있습니다. 추적 중인 지점을 삭제하면 나중에 동일한 ID를 사용해도 추적은 재개되지 않습니다.

## 화살표에 다른 이미지와 지시선을 추가합니다

이미지 내에서 지도에 고정되는 위치를 앵커라고 합니다. 다음 예시는 각 화살표의 중심에서 오른쪽으로 36 픽셀 떨어진 위치에 작은 화살표를 배치하고, 두 화살표를 선으로 연결합니다. 주 이미지의 하단 끝을 앵커로 설정했으므로, 주 이미지를 회전시키면 선의 시작점도 이동합니다. 같은 이미지를 두 번 사용할 경우나 별도의 이미지를 등록할 경우에도 지정 방법은 동일합니다.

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

`bearing`은 부모에서 자를 배치하는 방향이며, `rotation`은 자 자신의 앵커를 중심으로 하는 회전 각도입니다. 자의 타입이 `billboard` 또는 `billboard-perspective` 인 경우, 화면 위쪽을 0도로 하여 시계 방향으로 방향을 지정합니다. 지도를 기울여도 같은 거리로 자를 한 바퀴 돌리면 화면에서는 원을 그립니다. 자의 타입이 `surface` 인 경우 부모 이미지의 평면 위를 회전하므로, 지도를 기울이면 지표면을 따라가는 궤적은 깊이 방향으로 줄어들어 보입니다.

거리 (`distance`) 와 불투명도 (`opacity`) 에도 별도의 보간을 지정할 수 있습니다. 원점을 부모의 앵커로 설정하려면 `origin: { at: 'anchor' }`, 다른 서브 이미지를 부모로 설정하려면 `origin: { image: 'pointer', at: 'center' }`를 전달합니다. 거리와 선 너비는 레이어의 `sizeUnit`과 동일한 단위입니다.

자아상의 크기를 변경하려면 `icons.updateLinkedImage('pointer', { width: 18, height: 18 })`를 사용합니다. 지시선이 있는 이미지에서는 `leaderLineWidth`를 사용하여 선의 두께도 변경할 수 있습니다. 자아상의 크기와 선의 두께를 변경하더라도 부모와 자식 사이의 거리나 진행 중인 회전은 유지됩니다.

작은 `order` 값을 가진 이미지부터 렌더링합니다. 주 이미지는 0, 선은 양쪽 끝 이미지보다 뒤쪽에 위치합니다. 부모와 자식의 표시 모드는 개별적으로 선택할 수 있습니다. `surface`는 지표를 따라 이미지를 렌더링합니다. `billboard`와 `billboard-perspective`는 모두 화면에 평행하게 렌더링되지만, 후자는 각 지점에서 카메라를 바라보는 방향을 이미지의 방향에 반영합니다. 지점마다 다른 문자나 기호를 배치하려면, 보조 이미지에 `featureImages: [{ id: 'vehicle', image: arrow }]` 형식으로 이미지를 지정합니다. `icons.setLinkedImages([])`를 사용하면 보조 이미지와 선을 모두 제거할 수 있습니다.

텍스트를 회전하는 이미지 위에 배치하려면 텍스트 이미지에 `mode: 'parent-image'`를 지정합니다. 이 모드에서는 부모 이미지의 상방이 `bearing` 및 `rotation`의 기준이 됩니다. 예를 들어 `bearing: 90`으로 오른쪽에 배치한 텍스트는 부모가 회전하는 과정 중에도 이미지의 오른쪽에 표시됩니다.

이 방법으로 배경과 텍스트를 겹친 라벨은 지점별로 묶이며, 뒤쪽의 라벨부터 순서대로 렌더링됩니다. 두 라벨이 겹치면 앞쪽의 배경이 뒤쪽의 텍스트를 가립니다. 배경이 반투명하면 그 정도만큼 뒤쪽의 텍스트가 보입니다. 텍스트의 `order`는 하나의 라벨 내에서의 순서를, 배경의 `order`는 라벨 전체를 다른 이미지와 겹치는 순서를 결정합니다.

## 카메라에서 멀어질수록 아이콘을 흐리게 표시하기

`icons.setDistanceFade` 메서드에는 페이드아웃이 시작되는 거리 (`startMeters`) 와 완전히 사라지는 거리 (`endMeters`) 를 미터 단위로 지정합니다. 시작 거리는 0 이상, 종료 거리는 시작 거리보다 큰 유한한 값을 지정하세요.

```ts
icons.setDistanceFade({
  startMeters: 8500,
  endMeters: 10000,
  features: [{ id: 'vehicle', startMeters: 4250, endMeters: 5000 }],
});
```

이 예시에서는 카메라에서 8,500 m 이내의 지점은 원래의 불투명도로 표시되고, 9,250 m에서 절반, 10,000 m 이상에서는 투명해집니다. `vehicle`은 4,250 m 에서부터 페이드아웃되어 5,000 m에서 사라집니다.

카메라와 지점의 높이 차이도 거리에 포함됩니다. 카메라나 지점이 움직이면 각 뷰에서 그리는 위치에 따라 불투명도가 달라집니다. 같은 지점의 보조 이미지와 지시선도 각각의 불투명도에 같은 계수를 곱합니다. 거리별 페이드를 해제하려면 `icons.setDistanceFade(null)`을 호출합니다.

## 선을 따라 텍스트를 렌더링합니다

도로나 항로를 따라 글자를 표시하려면 가로로 쓴 문자열을 이미지로 만들어 `addIcon`으로 등록합니다. 다음 예제는 사각형 남쪽에 ‘항로’를 표시합니다. `width`와 `height`는 화면의 CSS 픽셀 단위입니다. 경로는 라벨의 너비를 수용할 만큼 길어야 합니다.

```ts
const labelCanvas = document.createElement('canvas');
labelCanvas.width = 64;
labelCanvas.height = 24;
const ink = labelCanvas.getContext('2d')!;
ink.font = '20px sans-serif';
ink.fillStyle = 'white';
ink.textAlign = 'center';
ink.textBaseline = 'middle';
ink.fillText('항로', 32, 12);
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

경로 라벨은 화면에서 가장 길게 이어져 보이는 구간의 중점에 나타나며, 경로의 굽은 부분을 따라 방향을 바꿉니다. 각 라벨에 `placement: 'fixed'`를 지정하면 전달한 경로 전체의 중점에 위치를 고정할 수 있습니다. 중심이 화면 밖이나 지형의 그림자에 가려지면 해당 라벨은 표시되지 않습니다. `rotation: 'viewport'`를 지정하면 어느 배치에서도 문자를 수평으로 유지합니다.

`data.createLineLabelPath`가 반환하는 경로는 동일한 데이터를 사용하는 다른 뷰에서도 표시할 수 있습니다. `setLineLabels`는 해당 레이어의 라벨을 한 번에 대체합니다. `icons.setLineLabels([])`로 지울 수 있습니다.

![오른쪽을 가리키는 노란색 화살표와 경로를 따라 표시된 ‘항로’라는 뜻의 일본어 글자](../../images/marker-and-label.png)

## 아이콘과 지명 선택하기

`map.pickSymbol({ x, y })`에 캔버스 왼쪽 위를 기준으로 CSS 픽셀 좌표를 전달합니다. 마지막 프레임의 맨 앞 기호를 반환하며 대상이 없으면 `undefined`를 반환합니다. `layerId`는 표시 레이어를 가리킵니다. `icon`의 `id`는 지점 ID이고 `line-label`은 라벨 ID 또는 생략 시 이미지 ID입니다. `sourceLayer`와 `featureId`로 원본 MVT 지물을 확인합니다.

같은 `group`에서는 `priority`가 높은 레이어부터 자리를 확보합니다. 기본값은 0이고 동점이면 위쪽 레이어가 우선합니다. `preferredId`로 선택한 기호를 우선하고, 생략하면 원래 순서로 돌아갑니다. `null`을 전달하면 겹침을 허용합니다.

```ts
map.setSymbolLayout('cities', { group: 'names', priority: 10 });
map.setSymbolLayout('towns', { group: 'names', preferredId: townId });
map.setSymbolLayout('towns', { group: 'names' });
map.setSymbolLayout('towns', null);
```
