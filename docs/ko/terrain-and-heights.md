# 지형의 기복과 지점의 높이

고도의 격자를 `data.registerTerrain(...)`로 등록하고, 그 반환값을 `map.setTerrain(...)`에 전달하면 타일이 지형의 기복을 따라 렌더링됩니다. 지점의 아이콘은 기준면에서 측정한 높이, 지표면 위, 또는 지표면에서 지정된 거리 중 어디에나 배치할 수 있습니다.

## 고도의 격자로 언덕 만들기

`main.ts` 에“지점에 마커 배치”까지를 실행한 코드를 추가하세요. 이 예에서는 남북·동서로 각각 5 점씩 고도를 주어 중앙에 높이 2,400 m의 언덕을 만듭니다. 지표면을 사선상에서 보기 위해 카메라를 언덕의 남쪽에 배치합니다. [마커 준비](./points-and-icons.md#지점에-마커-놓기)

```ts
import { heightGridSamplesFromRows } from 'globe-map';

map.getLayer('square-fill')?.setState({ visible: false });
map.setGroundColor('#88a873');
map.setView({ lng: 0, lat: -0.123, z: 7600, bearing: 0, pitch: 60 });
map.setLighting({ mode: 'fixed', directionToLight: [-1, 0.45, 0.38], ambient: 0.16, softness: 0.12 });
const hill = data.registerTerrain({
  sourceId: 'example', id: 'hill', revision: '1',
  verticalReference: 'sphere', unit: 'meters', tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  bounds: { west: -0.08, north: 0.08, east: 0.08, south: -0.08 },
  ...heightGridSamplesFromRows([
    [0,    0,    0,    0, 0],
    [0,  400,  850,  400, 0],
    [0, 1000, 2400, 1000, 0],
    [0,  400,  850,  400, 0],
    [0,    0,    0,    0, 0],
  ]),
});
map.setTerrain(hill);
```

같은 언덕을 여러 뷰에 표시하려면 각 `setTerrain(hill)`에 동일한 등록을 전달합니다. 마지막 뷰에서 선택한 후에는 `hill.release()`로 등록을 해제할 수 있습니다. 선택된 뷰는 계속 고도를 참조할 수 있습니다.

`heightGridSamplesFromRows()`에는 북에서 남으로 한 줄씩, 각 줄에서는 서에서 동으로 고도를 나열합니다. 각 줄의 길이를 맞추면 줄과 열의 수에서 격자의 크기가 결정됩니다. 고도 0 m는 `0`, 결측치는 `null`로 씁니다. `sampleLocation: 'nodes'`에서는 지정된 범위의 네 변에 외부 격자 점이 위치합니다.

`verticalReference`는 높이를 측정하는 기준면의 이름입니다. 예시인 `'sphere'`는 지구본의 기준 구면을 의미하며, 지도를 작성할 때의 기본값입니다. 격자를 전달하기 전에 고도를 지도와 동일한 기준의 미터 값으로 맞추세요.

## 아이콘을 지표면에 맞추기

언덕을 가로지르는 흰색 선을 지표면에 그려 화살표의 하단을 지점의 높이에 맞춥니다. 왼쪽 화살표는 기준면으로부터 3,300 m, 중앙은 산꼭대기의 지표면, 오른쪽은 해당 지점의 지표면으로부터 900 m 상단에 표시됩니다.

```ts
const transect = data.addSource({ id: 'transect', type: 'vector' });
transect.replaceFeatures([{
  id: 'crossing',
  geometry: { type: 'line', vertices: [-0.08, -0.04, 0, 0.04, 0.08].map(lng => ({ lng, lat: 0 })) },
}]);
map.addLayer({ id: 'profile', type: 'line', source: transect, paint: { color: '#f7e9bc', width: 2 } }, 'markers');
icons.setStyle({ anchor: [0.5, 1] });
points.replace([
  { id: 'absolute', lng: -0.025, lat: 0, z: 3300, placement: { mode: 'absolute' } },
  { id: 'ground',   lng:  0,     lat: 0, z: 0,    placement: { mode: 'clamp-to-terrain' } },
  { id: 'above',    lng:  0.025, lat: 0, z: 900,  placement: { mode: 'relative-to-terrain' } },
]);

const stopHeight = map.on('render', () => {
  const height = map.getPointView(points).getPointHeight('above');
  if (height?.status === 'resolved') {
    console.log(height.inputMeters, height.position?.z);
    stopHeight();
  }
});
```

![흰색 선은 언덕의 경사면을 따라 있습니다. 중앙의 화살표는 산꼭대기의 선에 접해 있고, 좌우의 화살표는 선보다 높은 위치에 있습니다.](../../images/terrain-heights.png)

콘솔의 첫 번째 값은 입력된 900 m 이며, 다음 값은 지표면의 높이를 더한 표시 위치의 높이입니다. `clamp-to-terrain`은 입력의 `z`와 관계없이 렌더링 중인 지표면에 배치합니다. `map.pickSurface`를 통해 지정한 지점의 지표면 높이를 확인할 수 있습니다. 원래 구면으로 되돌리려면 `map.setTerrain(null)`을 호출합니다. [클릭한 지점을 조사하기](./view-and-controls.md#클릭한-지점-확인하기)

## 고도를 타일에서 읽습니다

넓은 범위의 고도를 처리할 경우, 시점으로부터 필요한 타일을 조회하여 앱에서 가져옵니다. OSM 샘플은 `map.getSurfaceTileRequests(...)`를 사용하여 화면을 덮는 타일을 선택하고, 산꼭대기 부근을 우선적으로 로드합니다. 각 타일은 Terrarium 형식의 PNG 이며, 픽셀의 RGB에 고도가 기록되어 있습니다. 이미 등록된 지형의 높이 범위를 고려하여 고도 타일을 선택하려면 `map.getTerrainTileRequests(...)`를 사용할 수 있습니다. [OSM 샘플의 지형 표시](../../examples/osm/mountain-terrain.ts) · [사용 중인 고도 데이터(일본어)](../../examples/osm/data/README_ja.md)

`data.heightGrids` 에는 가져온 PNG를 읽는 `createPng`, 고도의 텍스트 또는 JSON을 읽는 `createTxt`, `createJson`이 있습니다. 격자를 동일한 기준에 정렬하거나 인접한 타일의 경계를 보간한 후 `registerTerrain`을 통해 지도에 전달할 수 있습니다. 다운로드 요청 및 재시도도 타일 단위로 관리하려면 `createAcquisition`으로 획득 상태를 유지하고, `map.updateTerrainAcquisition`으로 필요한 타일을 업데이트합니다. 네트워크 통신은 앱이 담당합니다. [격자의 공개형](../../globe-map/src/height-grid-factory-types.ts)

캔버스를 만들기 전에 격자를 준비하려면 `createHeightGridFactory()`로 만든 팩토리를 `createGlobeData({ heightGridFactory: factory })`에 전달합니다. 동일한 메모리에서 작업 단위별로 격자를 해제하고 싶을 때는 `createHeightGridScope(factory)`를 사용할 수 있습니다.

## 높이 기준이 다른 데이터를 겹칩니다

지점이 나타내는 높이와 뷰가 지표를 그리는 기준면이 다른 경우, `data.registerHeightCorrection(...)`를 사용하여 보정을 등록합니다. 지점의 `placement.reference`와 `placement.correctionId`에 입력 기준면과 보정의 ID를 지정하고, `map.setHeightCorrections([...])`를 사용하여 해당 뷰에 보정을 적용합니다. 보정을 위한 격자를 사용하면 지점의 위도에 따른 차이가 미터 단위로 추가됩니다.

`heightGridSamplesFromRows()`을 보정용 격자에도 사용할 수 있습니다. `data.heightGrids.createModel(geometry)`로 보정 모델을 만들 경우, 반환된 빌더의 `writeRows(rows)`에 동일한 형식으로 보정 값을 전달합니다. 주변에도 격자점을 가진 모델의 경우, 지정된 여백 (`halo`) 을 포함하여 각 행을 준비해 주세요.

기준면, 지형, 보정을 한 번에 전환하려면 `map.setHeightScene({ verticalReference, terrain, corrections })`를 사용합니다. 표시 시의 높이를 확인하려면, `map.getPointView(points).getPointHeight(id)`의 `status`가 `'resolved'`가 된 후 `position`을 읽습니다. 원본 데이터의 값이나 단위, 기준면을 지도에 전달하기 전에 확인하려면 `validatePointHeight`, 단위를 맞추어 표시 가능한지 판단하려면 `evaluatePointHeight`를 사용할 수 있습니다. [높이와 배치의 공개형](../../globe-map/src/height.ts)
