# 공개 API 개요

처음 지도를 만든다면 튜토리얼을 따라 지구본을 표시하고 지도에 핀과 선을 추가해 보세요. 이미 지도가 있다면 아래 표에서 원하는 작업을 선택하세요. [튜토리얼](./tutorial.md)

## 데이터와 표시의 관계

`createGlobeData()`가 반환하는 `GlobeData`에 지도 타일의 배포원이나 지점의 좌표를 "소스"로 등록합니다. `data.createGlobeMap(canvas, options)`가 반환하는 `GlobeMap`은 하나의 캔버스에 대응하는 "뷰"입니다. 뷰에 "레이어"를 추가하면 어떤 소스를 어떻게 렌더링할지가 결정됩니다. 같은 소스를 어떤 뷰에서는 선으로, 다른 뷰에서는 채우기로 렌더링할 수도 있습니다.

| 원하는 것 | 호출할 API | 사용 방법 |
| --- | --- | --- |
| 지도를 열기 전에 배포 레이어 확인하기 | `readMvtMetadata` | [벡터 타일](./sources-and-layers.md) |
| 현재 화면에 필요한 표고 타일 불러오기 | `map.createTerrainProvider` | [지형](./terrain-and-heights.md) |
| GeoJSON 지물 가져오기 | `convertGeoJson`, `source.replaceGeometry` | [벡터](./vector-layers.md) |
| 지물 필터링과 선 연결 | `setFeatureFilter`, `getDisplayedFeatureIds`, `getJoinedLines` | [벡터 타일](./sources-and-layers.md) |
| 아이콘과 지명 선택하기 | `map.setSymbolLayout`, `map.pickSymbol` | [지점과 아이콘](./points-and-icons.md) |
| 건물 높이와 강조색 바꾸기 | `setBuildingMode`, `getBuildingScale`, `setBuildingHighlight` | [벡터 타일](./sources-and-layers.md) |
| 그리기 호출 횟수와 GPU 시간 측정하기 | `view.startGpuMeasurement`, `view.resources` | [렌더링](./rendering.md) |
| 지도 타일을 겹쳐 출처를 표시합니다 | `data.addSource`, `map.addLayer`, `map.getAttributions` | [소스와 레이어](./sources-and-layers.md) |
| 지점의 좌표나 속성을 업데이트하고 아이콘을 변경합니다 | 지점 소스의 `updateMany`, `observePoint`, 아이콘 레이어의 `setFeatureStyles` | [지점과 아이콘](./points-and-icons.md) |
| 도로나 건물을 렌더링하고 클릭하여 속성을 읽습니다 | 벡터 소스의 `replaceFeatures`, 레이어의 `pickExtrusion`, 타일 지도의 `pickBuilding` | [자신이 준비한 지형지물](./vector-layers.md) · [배포 타일 내의 지형지물](./sources-and-layers.md#불러온-지형지물의-속성-확인하기) |
| 시점을 이동시키고 화면상의 위치와 위도를 대응시킵니다 | `map.setView`, `map.project`, `map.unproject`, `map.pickSurface` | [시점과 조작](./view-and-controls.md) |
| 위치나 표시 상태를 서서히 변경하기 | 갱신할 값의 `interpolation`, 지점 소스의 `getPointState` | [보간](./interpolation.md) |
| 고도를 읽어서 지표면이나 지점에 높이를 부여합니다. | `heightGridSamplesFromRows`, `data.heightGrids`, `data.registerTerrain`, `map.setHeightScene` | [지형과 높이](./terrain-and-heights.md) |
| 관측을 기록하여 지정된 시점의 상태를 표시합니다. | `data.createPointHistory`, `data.createPointLiveHistory`, `map.getPointView`, `data.createRecordTimeQuery` | [기록과 타임라인](./timeline.md) |
| 조명, 별자리, 화질을 선택합니다. | `map.setLighting`, `map.setStars`, `map.setQuality`, `map.getRenderingInfo` | [렌더링 설정 및 측정](./rendering.md) |

등록된 소스는 `data.getSources()`로 열거하고, ID가 알려져 있다면 `data.getSource(id)`로 가져올 수 있습니다. `map.getLayers()`는 해당 뷰의 레이어를 아래에서 위로 순서로 반환하며, `map.getLayer(id)`는 하나의 레이어를 반환합니다. 지도를 닫을 때는 `map.release()`를 호출하고, 공유한 모든 뷰를 사용이 끝나면 `data.release()`로 데이터도 해제합니다.

## 화면의 변화를 받습니다

`map.on(eventName, listener)`으로 이벤트를 구독합니다. 시점에 맞춰 UI를 갱신할 때는 `viewchange`, 매 프레임 실행할 작업에는 `render`, 표시 범위의 요청 처리가 끝난 뒤 실행할 작업에는 `idle`을 사용합니다. 타일을 불러오지 못하는 등의 오류는 `error`로, WebGL 컨텍스트의 손실과 복구는 각각 `contextlost`와 `contextrestored`로 알 수 있습니다.

레이어 목록의 변경은 `layerschange`를 통해 수신할 수 있습니다. 출처 열에는 `map.getAttributions()`의 현재 값을 표시하고, `attributionschange`가 도달하면 다시 읽습니다. 이 알림은 레이어 전환 또는 타일 배포 설정 (TileJSON) 로딩 중 표시 중인 출처가 변경될 때 도달합니다. 공유 데이터 소스의 변경은 `data.on('sourceschange', ...)`로 수신합니다. `on`이 반환한 함수를 호출하면 구독을 해제할 수 있습니다.

`observeLayers()` 및 `observeAttributions()`은 현재 값을 읽는 `getSnapshot()`과 변경 사항을 구독하는 `subscribe()`를 반환합니다. 다음 예제는 레이어 목록을 처음 한 번 표시하고, 순서나 구성이 변경될 때만 업데이트합니다.

```ts
const layers = map.observeLayers();
const showLayers = () => console.log(layers.getSnapshot().map(layer => layer.id));
showLayers();
const stop = layers.subscribe(showLayers);
// 목록을 닫을 때 stop() 을 호출합니다.
```

## 수입 대상

| 수입 대상 | 주요 공개 API |
| --- | --- |
| `globe-map` | 지리 데이터를 생성하는 `createGlobeData`, 높이 격자나 재생 시간을 다루는 함수, `GlobeMap` 및 `PointInput` 등의 TypeScript 타입. [공개 정의](../../globe-map/src/index.ts) |
| `globe-map/controls` | `attachPointerControls`로 드래그, 휠, 터치 조작을 활성화합니다. `PointerControlsOptions`의 `touch`로 페이지 스크롤, 회전 시작 각도, 탭 알림을 설정합니다. [포인터 조작](./view-and-controls.md#포인터로-조작하기) |
| `globe-map/react` | `GlobeDataProvider`, `GlobeView`와 후크를 사용하여 데이터를 공유하고, React 컴포넌트에서 지도를 조작할 수 있습니다. [React에서 지도 표시하기](./react.md) |
| `globe-map/benchmark` | `createBenchmark`를 사용하여 동일한 렌더링 조건을 재현할 수 있습니다. 앱 자체의 지도를 측정하는 경우 `createObservedGlobeData`를 사용합니다. [렌더링 측정하기](./rendering.md#같은-조건에서-렌더링-성능-측정하기) |
