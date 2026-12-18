# 도로와 건물을 렌더링합니다

선과 면을 렌더링하려면 지형지물의 ID와 속성, 꼭짓점, 꼭짓점을 연결하는 순서를 `vector` 소스에 전달합니다. 동일한 소스를 `line` 레이어에서 참조하면 도로를, `fill` 레이어에서 참조하면 건물의 부지나 외벽을 렌더링할 수 있습니다.

## 도로와 건물을 겹칩니다

튜토리얼의 적도 위에 사각형을 렌더링한 `main.ts` 파일의 끝에 다음 예제를 추가합니다. 사각형을 숨기고 도로와 건물을 대각선 위쪽에서 봅니다. [지구본에 사각형을 렌더링하기](./tutorial.md#지구본에-사각형-그리기)

```ts
import type { VectorFeatureInput } from 'globe-map';

map.getLayer('square-fill')?.setState({ visible: false });
map.setView({ lng: 0, lat: -0.010, z: 1600, bearing: 0, pitch: 35 });
const district = data.addSource({ id: 'district', type: 'vector' });
const features: VectorFeatureInput[] = [
  {
    id: 'tower', properties: { height: 220 },
    geometry: {
      type: 'polygon',
      outer: [
        { lng: -0.001, lat: -0.001 }, { lng:  0.001, lat: -0.001 },
        { lng:  0.001, lat:  0.001 }, { lng: -0.001, lat:  0.001 },
      ],
    },
  },
  {
    id: 'street',
    geometry: {
      type: 'line',
      vertices: [{ lng: -0.008, lat: -0.002 }, { lng: 0.008, lat: -0.002 }],
    },
  },
];
district.replaceFeatures(features);
const buildings = map.addLayer({
  id: 'buildings', type: 'fill', source: district,
  extrusion: { heightProperty: 'height' },
  paint: { color: '#ff9858' },
});
map.addLayer({
  id: 'streets', type: 'line', source: district,
  paint: { lines: 'lines', width: 4, color: '#fff1a3', dash: [3, 2] },
});
```

`replaceFeatures()` 메서드에 도로나 건물을 하나씩 나열하면, 소스의 모든 지형지물을 해당 목록으로 대체합니다. 각 지형지물에는 고유한 `id`를 부여합니다. `properties`는 생략할 수 있습니다. 꼭짓점에는 경도 `lng`와 위도 `lat`을 도 (degree) 로 지정하고, 높이가 알려진 경우 `z`를 미터 (meter) 로 지정합니다.

![노란색 건물에 노란색 점선으로 가로질러 있는 화면입니다.](../../images/road-and-building.png)

건물의 외곽선은 `outer`에 한 바퀴의 꼭짓점을 순서대로 나열합니다. 외곽선은 자동으로 닫힙니다. 마당을 뚫기 위해서는 동일한 다각형의 `holes`에 마당별 꼭짓점 배열을 전달합니다. 하나의 지형지물에 여러 선이나 면이 있는 경우 `geometry`에 해당 배열을 지정할 수 있습니다.

`paint.lines`에 `'lines'`를 지정하면 도로만 선으로 렌더링됩니다. 건물의 `heightProperty`에 높이 (미터) 를 가진 속성 이름을 전달합니다. `extrusion`을 생략하면 평면 채색이 됩니다.

## 선택한 건물을 확인합니다

`pickExtrusion`에 캔버스상의 위치를 CSS 픽셀로 전달하면, 그 위치에 보이는 건물의 ID를 얻을 수 있습니다. 해당 건물이 없는 위치에서는 `undefined`가 반환됩니다. 다음 예시에서는 건물을 클릭하면 콘솔에 높이가 표시됩니다.

```ts
canvas.addEventListener('click', (event) => {
  const rect = canvas.getBoundingClientRect();
  const id = buildings.pickExtrusion({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  if (id !== undefined) console.log(id, district.getFeatureProperties(id)?.height);
});
```

## 건물의 색상이나 높이를 변경합니다

위의 예시에서 만든 `buildings`에 다음 두 줄을 추가하면 건물의 색상이 파란색으로 바뀌고, `tower`의 지붕이 220 m에서 330 m로 올라갑니다.

```ts
buildings.setPaint({ color: '#629ed1' });
buildings.setFeatureExtrusionScale('tower', 1.5);
```

높이 배율은 `setExtrusionScale`을 사용하여 전체 레이어에 대해, `setFeatureExtrusionScale`을 사용하여 개별 건물에 대해 지정할 수 있습니다. 두 방법을 모두 사용하면 배율이 곱해집니다. `clearFeatureExtrusionScale('tower')`를 사용하여 개별 배율을 해제할 수 있습니다. 지물의 `height` 속성에는 원래 값이 남아있으므로 클릭하면 계속 220 m로 표시됩니다.

## 지물의 모양과 속성을 읽어냅니다

`district.getFeatureIds(offset, limit)`은 등록 순서에 따라 ID를 반환합니다. 속성만 읽을 때는 `getFeatureProperties(id)`, 꼭짓점과 경로도 필요할 때는 `getFeature(id)`를 사용하며, 모양을 읽지 않고 항목 수나 업데이트 상태만 확인하려면 `getGeometryState()`를 사용할 수 있습니다.

모든 지형지물을 제거하려면 `district.replaceFeatures([])`를 호출합니다. 아이콘을 위한 지점도 동시에 교체하려면 두 번째 인자에 지점 목록을 전달합니다. 각 지형지물의 `pointIds`에는 대응하는 지점의 ID를 나열합니다. 두 번째 인자를 생략하면 현재 지점이 계승됩니다. 지형지물의 ID가 중복되거나 입력에 오류가 있으면 업데이트 전의 지형지물과 지점이 남아있습니다.

## GeoJSON의 점과 선, 면을 함께 그리기

GeoJSON은 좌표와 속성을 JSON으로 표현하는 형식입니다. 이미 읽어 둔 도형, 지물 `Feature` 또는 지물 목록 `FeatureCollection`을 `convertGeoJson`에 전달하면 지도를 만들기 전에도 변환 결과를 확인할 수 있습니다. 다음 예제는 `district`에 도로와 정류장을 추가합니다. 정류장은 같은 소스를 참조하는 [아이콘 레이어](./points-and-icons.md)로 표시합니다.

```ts
import { convertGeoJson } from 'globe-map';

const controller = new AbortController();
const result = await convertGeoJson({
  type: 'Feature',
  id: 'main',
  properties: { name: 'Main Street' },
  geometry: {
    type: 'GeometryCollection',
    geometries: [
      { type: 'LineString', coordinates: [[-0.008, -0.002], [0.008, -0.002]] },
      { type: 'Point', coordinates: [0, -0.002] },
    ],
  },
}, controller.signal);
district.replaceGeometry(result.data, result.points);
```

경도와 위도를 차례로 도 단위로 지정합니다. 높이가 있으면 세 번째 값으로 미터 단위로 지정합니다. 높이가 없는 지점은 지표면을 따릅니다. 다각형의 첫 번째 고리는 외곽선이고 나머지는 안뜰 같은 구멍입니다. 각 고리의 마지막에는 첫 좌표를 한 번 더 넣으세요.

숫자 `7`과 문자열 `'7'`은 서로 다른 ID입니다. ID가 없으면 다른 값과 겹치지 않는 ID가 생성됩니다. `district.getFeature('main')`으로 원래 속성, 선과 면의 경로, 소속 지점의 ID를 확인할 수 있습니다. 문자열, 숫자, 불리언, `null` 속성은 지점에도 복사됩니다.

`GeometryCollection`이나 여러 부분으로 구성된 도형에서 `component`는 바깥쪽부터 안쪽까지 0부터 센 인덱스를 나열합니다. 선과 고리는 `result.data.paths`에서, 지점은 `result.points`와 같은 순서인 `result.pointComponents`에서 확인합니다. 예제에서 정류장의 `component`는 `[1]`입니다. `result.ignored`에는 비어 있거나 `null`인 도형의 수가 들어갑니다.

대용량 데이터의 변환은 `controller.abort()`로 취소할 수 있습니다. 변환 중에는 입력을 수정하지 마세요. 변환을 취소하거나 잘못된 좌표나 중복 ID가 있으면 기존 도형과 지점이 그대로 유지됩니다.

## 지역이나 좌표 목록을 한꺼번에 업데이트합니다

지역별로 데이터를 준비하는 경우, 그룹명과 지형지물 목록을 쌍으로 등록할 수 있습니다. 위의 예에서 준비한 `features`를 중심가로 등록하려면 다음과 같이 작성합니다.

```ts
const center = { group: 'center', features };
district.replaceGeometryParts([center]);
```

업데이트 시 표시할 모든 지역을 전달합니다. 변경되지 않은 지역에는 이전과 동일한 객체를 전달하여 등록된 형상을 재사용할 수 있습니다. 지형지물이 변경된 지역에는 새로운 객체를 전달하세요. 색상 및 선 두께는 `setGroupPaints()`를 사용하여 그룹명별로 지정할 수 있습니다.

이미 좌표 배열이 있는 경우 `replaceGeometry({ features, paths, coordinates })`에 직접 전달할 수 있습니다. `coordinates`는 경도, 위도, 고도를 순서대로 나열한 `Float64Array` 이며, 고도의 생략은 `NaN`으로 나타냅니다. `paths`의 각 항목에는 지형지물의 첨자 `feature`, 선/외곽/구멍의 구분 `kind`, 정점 단위의 시작 위치 `start`와 개수 `count`를 지정합니다. 외곽과 구멍은 첫 번째 정점을 마지막에도 포함하여 닫습니다. 투영된 타일 좌표를 전달할 때도이 형식을 사용합니다. [좌표 배열과 타일 좌표의 공개형](../../globe-map/src/vector-types.ts)

저장된 렌더링 설정을 로드할 때는 `globe-map`의 `validateVectorPaint`를 사용하여 값을 검사할 수 있습니다.
