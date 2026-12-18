# 래스터 타일과 벡터 타일 사용하기

지도를 일정 범위로 나누어 배포하는 단위를 '타일'이라고 합니다. globe-map에서 사용할 수 있는 타일은 다음 두 종류가 있습니다.

![tiling](../../images/tiling.png)

- 래스터 타일은 렌더링이 완료된 지도 이미지입니다. 이미지를 지표면에 붙여넣기만 하면 배포원과 동일한 지도를 표시할 수 있습니다. 색상 구성을 바꾸려면 다른 이미지가 필요합니다.
- 벡터 타일에는 지형지물의 모양과 속성이 포함되어 있습니다. 브라우저에서 렌더링할 때 도로의 선 두께와 색상, 지명 텍스트 크기 등을 선택할 수 있습니다.

좌표를 특정하는 `XYZ` 형식은 서쪽에서 동쪽으로 증가하는 열 번호 `x`, 북쪽에서 남쪽으로 증가하는 행 번호 `y`, 줌 레벨을 나타내는 `z`로 각 타일을 지정합니다.

> 타일의 `z`는 줌 레벨이고, 카메라의 `view.z`는 미터 단위의 높이입니다.

## 래스터 타일 표시하기

튜토리얼에서 적도 위에 사각형을 그린 단계부터 시작합니다. 먼저 사각형 아래에 네 가지 색으로 된 래스터 타일 한 장을 놓습니다. 예제 PNG를 Vite 앱의 `public/tiles/0/0/0.png`에 저장하세요. 브라우저에서는 `/tiles/0/0/0.png`로 불러올 수 있습니다. [지구본에 사각형 그리기](./tutorial.md#지구본에-사각형-그리기) · [네 가지 색으로 된 타일](../../globe-map/tests/fixtures/public/tiles/0/0/0.png)

`main.ts` 파일의 끝에 다음 코드를 추가합니다. `raster-xyz` 소스는 래스터 타일의 위치와 투영 방식을, `raster` 레이어는 표시할 소스를 지정합니다. `addLayer`의 두 번째 인수에 기존 레이어 ID를 전달하면 해당 레이어 바로 아래에 추가할 수 있습니다.

```ts
const imagery = data.addSource({
  id: 'imagery',
  type: 'raster-xyz',
  tilingScheme: 'web-mercator',
  urlTemplate: '/tiles/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
  attributions: [{ text: 'globe-map 샘플 이미지' }],
});
const tiles = map.addLayer(
  { id: 'base-tiles', type: 'raster', source: imagery },
  'square-fill',
);
```

드래그하면 네 가지 색으로 된 타일이 지구본과 함께 회전하고 사각형은 그 위에 보입니다. 실제 지도를 쓸 때는 `urlTemplate`, 이미지 한 변의 픽셀 수, 줌 범위와 출처를 제공자에 맞게 설정합니다. `web-mercator`는 줌 레벨 0에서 1열 1행이며 양극을 포함하지 않습니다. 경도와 위도를 등간격으로 배치하는 `equirectangular`는 줌 레벨 0에서 2열 1행이며 양극까지 포함합니다.

래스터 타일의 이미지가 처음 도착한 범위에서는 아래쪽 지표면에서 이미지가 나타나며, 상세 타일이 도착하면 동일한 지표면 위치에서 거친 이미지에서 상세 이미지로 전환됩니다. 페이드 시간은 `raster` 및 `mvt` 레이어별로 지정할 수 있습니다. 기본값은 300밀리초입니다. 예를 들어 `addLayer({ id: 'base-tiles', type: 'raster', source: imagery, tileFadeDurationMs: 0 })`는 이미지가 도착한 프레임에서 전환합니다.

구름 이미지를 상공에 겹칠 경우, 해당 이미지를 그리는 래스터의 레이어에 `setPlacement({ mode: 'constant', heightMeters: 2000 })`와 같이 기준면으로부터의 높이를 미터 단위로 지정합니다. `setPlacement({ mode: 'terrain' })`를 사용하여 지표를 따라 표시되도록 다시 변경할 수 있습니다. 설정 파일에서 배치를 읽을 때는, `globe-map`의 `validateRasterPlacement(value)`에 전달하여 레이어에 적용하기 전에 모드와 높이를 검사할 수 있습니다.

## 표시 전환 및 출처

“출처”의 명시란 지도 정보를 제공하는 단체나 조직을 밝히는 것을 의미합니다.
지도 정보의 관리 및 유지보수에는 많은 사람들이 관여할 수 있으며, 이러한 출처 정보를 게시하는 것이 의무화되는 경우가 많습니다.
globe-map 에서는 이러한 정보를 소스별로 관리할 수 있습니다.

표시 상태와 불투명도는 레이어별로 변경할 수 있습니다. 출처 란의 대상은 표시 중이며 불투명도가 0 보다 큰 레이어입니다. `map.getAttributions()`는 해당 출처들을 반환하며, 동일한 문구와 링크를 가진 항목들을 하나로 통합합니다.

`index.html`의 `canvas` 바로 뒤에 출처 란을 배치합니다.

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

다음 코드를 `main.ts`에 추가합니다. 버튼으로 타일을 숨기면 파란색 지구가 나타나고, 샘플 이미지의 출처도 사라집니다.

```ts
tiles.setState({ opacity: 0.8 });
const toggle = document.createElement('button');
toggle.textContent = '타일을 전환합니다';
toggle.onclick = () => tiles.setState({ visible: !tiles.getState().visible });

const credit = document.querySelector<HTMLElement>('#attribution')!;
const showCredits = () => {
  credit.replaceChildren();
  for (const { text, url } of map.getAttributions()) {
    if (credit.firstChild) credit.append(' ');
    if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.textContent = text;
      credit.append(link);
    } else credit.append(text);
  }
  credit.hidden = !credit.firstChild;
};
showCredits();
const stopCredits = map.on('attributionschange', showCredits);
canvas.after(toggle);
```

각 출처에는 표시할 문구를 `text`로 지정합니다. `url`에 HTTP 또는 HTTPS URL을 지정하면이 예시에서는 문구가 링크가 됩니다. 출처 란을 제거하려면 `stopCredits()`로 구독을 해제할 수 있습니다.

레이어를 나중에 다시 정렬하려면 `map.moveLayer('base-tiles', 'square-fill')`을 사용합니다. 여러 레이어가 동일한 소스를 사용할 수 있습니다. 소스를 삭제할 때는 해당 소스를 참조하는 레이어를 각 뷰의 `map.removeLayer(...)`로 제거한 후 `data.removeSource(...)`를 호출합니다.

## 다른 시간대의 이미지로 전환합니다

비구름 지도처럼 시각에 따라 이미지가 바뀌는 지도에서는 `raster-xyz` 소스의 `setContext`를 사용해 기존 레이어를 유지하면서 이미지를 바꿀 수 있습니다. 다음 예에서는 서버가 `/rain/time/{z}/{x}/{y}.png` 형식으로 이미지를 제공합니다. 여기서 `time`은 이미지에 해당하는 시각입니다.

```ts
const showRain = (stamp: string) => imagery.setContext({
  urlTemplate: `/rain/${encodeURIComponent(stamp)}/{z}/{x}/{y}.png`,
  cacheKey: stamp,
});
showRain('1200');
```

URL과 `cacheKey` 조합으로 재사용 가능한 이미지를 식별합니다. 이미지가 없는 시점에 `setContext(null)`을 전달하면 표시와 요청이 중지됩니다. 투영 방식이나 줌 범위, 출처를 포함하여 배포원을 변경할 경우, `getConfiguration()`로 현재 설정을 읽은 후 변경된 설정 전체를 `setConfiguration(...)`에 전달합니다. 변경 사항은 동일한 소스를 참조하는 모든 뷰에 반영됩니다.

| 로딩 목적 | 래스터 소스 조작 |
| --- | --- |
| 통신 오류에서 복귀 | `retry()`로 표시에 필요한 실패한 타일을 다시 가져옵니다. |
| 현재 시각의 이미지를 소스에서 다시 로드합니다. | `reload()`를 사용하여 현재 이미지를 삭제하고 HTTP 캐시도 갱신합니다. |
| 로드된 이미지의 캐시를 비웁니다. | `clearCache('all')`을 사용하여 모든 시각의 이미지를 삭제합니다. 인수를 생략하면 현재 시각이 대상이 됩니다. |

## 벡터 타일을 로드합니다

Mapbox Vector Tile(MVT) 은 도로나 건물 등의 형상과 속성을 레이어로 나누어 수록하는 형식입니다. globe-map을 설치하면 Web Mercator의 XYZ 형식으로 배포되는 MVT v2를 로드할 수 있습니다.

앞서 추가한 네 가지 색 타일에 이어 `data.addSource(...)`로 벡터 타일 공급자를 등록하고 `map.addLayer(...)`로 지도에 레이어를 겹칩니다. 이 예제는 OpenStreetMap 재단의 배포 설정(TileJSON)에서 타일 URL, 줌 범위, 레이어 이름과 출처를 읽습니다. [튜토리얼의 벡터 타일 예제](./tutorial.md#벡터-타일로-지도-표시하기) · [공식 TileJSON](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)

```ts
const osm = data.addSource({
  id: 'osm', type: 'mvt-xyz',
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});
const basemap = map.addLayer({ id: 'osm-map', type: 'mvt', source: osm, fallbackHeightMeters: 5 });
```

타일을 그리기 위해 브라우저의 입력 처리와 병렬로 Web Worker를 사용합니다. 브라우저가 보고하는 논리 프로세서 수가 8 이상이면, 기본값으로 각 소스당 최대 4개의 Worker를 사용합니다. 8 미만이거나 수가 알 수 없는 경우의 상한선은 2개입니다.

`data.addSource(...)` 메서드에서 0에서 4 까지의 정수를 `workerCount`에 지정하면 소스별로 상한선을 설정할 수 있습니다. 여러 지도를 열 때 등 메모리 사용량을 줄이고 싶다면 `workerCount: 1` 또는 `workerCount: 2`를 시도해 보세요. `workerCount: 0`을 지정하거나 Worker를 시작할 수 없는 경우, 메인 스레드에서 타일 처리를 작은 단위로 나누어 진행합니다.

첫 번째 지도를 표시한 후, 이동이나 줌으로 새로 화면에 들어오는 범위에 대해 손에 있는 이미지를 즉시 표시합니다. 상세한 이미지가 도착하면, 같은 위치의 거친 이미지에서 페이드로 전환됩니다.

`type: 'mvt'`의 렌더링 대상은 배포원의 모든 레이어입니다. 레이어 목록이 없으면, 타일에 포함된 이름과 모양을 사용하여 면을 채우고, 선을 그리고, 점을 기호로 표시합니다. 지구본을 회전시키면, 지명은 화면의 가로 방향을 유지하고, 도로명은 도로를 따라 방향이 바뀝니다. 혼잡한 곳에서는 라벨의 중첩을 피합니다.

이동 중 우선적으로 표시하는 것은 주요 지명과 역명 및 이미 보였던 이름입니다. 시점이 정지되면, 표시 범위 내의 모든 후보에서 라벨을 다시 선택합니다. 새로 표시할 이름이 많을 경우, 여러 프레임에 걸쳐 표시합니다.

도로 이름의 기본 위치는 표시 타일 내 도로 길이를 따라가면 중점입니다. `labelLayout`을 통해 위치와 방향을 개별적으로 선택할 수 있습니다. 예를 들어 `basemap.setLabelLayout({ placement: 'visible', rotation: 'viewport' })`는 화면에서 가장 길게 연속되어 보이는 도로 구간 중점에 도로 이름을 수평으로 표시합니다. `placement: 'fixed'`는 타일 내 중점에 고정하며, 해당 점이 숨겨지면 도로 이름을 숨깁니다. `rotation: 'map'`은 도로 이름을 도로 방향에, 지점 이름을 해당 지점의 동서 방향에 맞춥니다. `setLabelLayout({})`로 기본 배치로 되돌립니다.

OpenStreetMap 재단의 `shortbread_v1`가 제공하는 것은 26개의 레이어입니다. 지형지물은 위치와 줌 레벨에 따라 달라지며, 바다는 줌 레벨 0에서, 도로는 5에서, 건물과 주소는 14에 포함됩니다. 더 확대하면 로드된 형상에서 해당 축척에 따라 도로와 문자를 다시 렌더링합니다. [Shortbread의 레이어 사양](https://shortbread-tiles.org/schema/1.0/) · [공식 TileJSON](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)

OpenStreetMap의 공식 타일을 사용할 때는 지도 위에 저작권 표시 링크를 배치해야 합니다. TileJSON의 `attribution`에 본문과 링크를 포함할 수 있습니다. globe-map이 배포원의 출처를 읽으면, 이전의 출처 열에 반영됩니다. 취득 전이거나, 표시 가능한 문구가 배포 설정에 없는 경우, 소스에 지정한 `attributions`가 사용됩니다. [TileJSON의 attribution](https://github.com/mapbox/tilejson-spec/blob/master/3.0.0/README.md#34-attribution) · [OSM 재단의 벡터 타일 이용 정책](https://operations.osmfoundation.org/policies/vector/)

타일 URL을 직접 사용할 경우, `tileJsonUrl`을 `urlTemplate: 'https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt'`로 대체해 주세요. 이 경우 줌 범위와 출처도 소스에 지정합니다. 이 서버에서는 `minZoom: 0`, `maxZoom: 14`로 설정하고, `attributions`에 OpenStreetMap의 문구와 링크를 등록합니다.

### 건물 높이 지정하기

`building` 및 `buildings` 레이어에서는 지붕 높이에 `render_height` 또는 `height`를 사용합니다. 바닥면 높이는 `render_min_height` 또는 `min_height`이며, 생략할 경우 0 m 입니다. 둘 다 지표면으로부터의 높이를 나타냅니다. 예를 들어 지붕이 95 m, 바닥면이 15 m 라면, 측면은 지표면으로부터 15 m 위치에서 95 m 위치까지 이어집니다. [OpenMapTiles의 건물 속성](https://openmaptiles.org/schema/#building)

![나고야역 앞을 사선에서 본 지도. 높이를 5 m로 설정한 건물의 지붕과 측면이 보입니다](../../images/openstreetmap-vector-buildings.png)

[지도 데이터 © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

건물의 기본 표시 모드는 `"extruded"`입니다. 건물 그룹마다 카메라로부터의 거리와 건물 높이에 따라 입체 표시 여부를 결정합니다. 그림자를 켜면 그림자 길이도 고려합니다. 높이가 같을 때는 카메라가 바로 아래를 향하면 화면 중앙에 가까운 건물부터, 비스듬히 보면 앞쪽 건물부터 입체로 표시합니다. 지도를 이동하면 새 위치에서 다시 판단합니다.

화면에서 높이와 그림자도 작아지는 먼 곳의 건물이나, 입체 표시에 사용할 수 있는 메모리에 들어가지 않는 건물은 지표면에 외형만 그립니다. 어느 표시든 `pickBuilding`으로 선택할 수 있습니다.

모든 건물을 평면으로 표시하려면 레이어 생성 시 `buildingMode: "flat"`을 지정하거나 `basemap.setBuildingMode("flat")`를 호출합니다. 둘 다 마당을 제외하고 건물의 외형을 지표면에 렌더링합니다. `basemap.setBuildingMode("extruded")`를 호출하여 입체 표시로 되돌릴 수 있습니다.

`fallbackHeightMeters` 속성을 사용하여 높이가 기록되지 않은 건물에 임시 높이를 지정할 수 있습니다. 생략할 경우 0 m이 되며, 건물의 형태를 지표면에 칠합니다. 높이 속성이 있으면 해당 값을 사용합니다. 위의 예시는 고정 높이를 사용하므로, 높이가 기록되지 않은 Shortbread 건물의 높이는 모두 5 m가 됩니다. [Shortbread 건물 레이어](https://shortbread-tiles.org/schema/1.0/#layer-buildings)

OSM 데모와 동일한 추정 표시를 하려면 양의 기준 고도와 `fallbackHeightMode: 'density'`를 지정합니다. 원본 타일에서 건물이 차지하는 면적에 따라 기준을 최대 2배로 늘리고, 각 동 (건물) 의 높이를 그 0.5~1.5배로 설정합니다. 색상 또한 동마다 약간씩 달라집니다. 원본 타일의 가장자리에 걸친 건물은 인접한 타일과 표시를 맞추기 위해 지정된 기준 고도와 기본 색상으로 렌더링합니다. 어느 모드든 외곽선과 내부 마당에 테두리가 추가됩니다.

높이를 추정된 건물에서는 3 차원 표시의 범위를 결정할 때 `fallbackHeightMeters`로 지정한 공통 기준 고도를 사용합니다. 지붕과 측면, 그림자는 각 동 (건물) 당 추정된 높이로 렌더링합니다.

`pickBuilding`가 반환하는 `height`는 해당 건물의 지붕 높이 `roofMeters`와 기저 높이 `baseMeters`를 미터 단위로 포함합니다. 보간된 지붕 높이를 가진 건물에서는 `estimated`가 `true` 입니다. 평면 표시에서도 설정된 높이를 가져올 수 있습니다. 3 차원으로서 유효한 높이가 없는 경우, `height`는 생략됩니다.

### 테마와 표시할 레이어를 선택합니다

기본 테마는 `'light'` 입니다. `basemap.setTheme('dark')`를 사용하여 어두운 테마로 전환할 수 있습니다. 색상과 선 두께를 지정하려면 테마를 객체로 전달하세요. 다음 예시는 어두운 테마를 기반으로 도로를 주황색으로 변경하고, 지명 라벨에 사용할 속성을 영어명, 현지명 순으로 지정합니다. 이 테마는 JSON 형식으로 저장할 수도 있습니다.

```ts
basemap.setTheme({
  base: 'dark',
  layers: {
    streets: { lineColor: '#eea85b', lineWidth: 3 },
    place_labels: { textColor: '#ffefd4', labelFields: ['name_en', 'name'] },
  },
});
```

`layers` 키에는 배포원 레이어 이름을 지정합니다. 면에는 `fillColor`, 선에는 `lineColor`와 `lineWidth`, 점에는 `pointColor`와 `pointRadius`, 문자에는 `textColor`와 `textSize`를 사용할 수 있습니다. 전체 테마의 배경색을 변경하려면 `background`를 지정합니다. 색상은 `#rrggbb` 형식이며, 너비, 반지름, 문자 크기는 픽셀 단위입니다.

`filter`을 사용하여 표시를 제한합니다. `include`를 생략하면 모든 레이어가 대상이 되며, `exclude`에 나열된 레이어는 제외됩니다. 이름은 배포원 레이어명과 완전히 일치시켜야 합니다. 지도를 만들 때는 `addLayer()`에 `theme`와 `filter`를 지정할 수 있으며, 표시 중에도 동일한 레이어에 변경사항을 적용할 수 있습니다.

```ts
basemap.setFilter({ exclude: ['addresses', 'pois'] }); // 주소와 시설 제외
basemap.setFilter({ include: ['ocean', 'water_polygons', 'water_lines'] }); // 수역만
basemap.setFilter(null); // 모든 레이어로 복원
```

### 일부 지형지물을 개별적으로 렌더링

도로를 지도에서 독립적으로 분리하려면 동일한 소스를 참조하는 표시 레이어를 추가합니다. `sourceLayer`는 배포원 레이어 이름, `id`는 앱이 부여하는 표시 레이어 이름입니다. 다음 예시는 기본 지도에서 도로 선만 제거하고 그 위에 빨간색 선을 겹칩니다. 도로명은 `street_labels`에 포함되어 있으므로 기본 지도에는 그대로 남습니다.

```ts
basemap.setFilter({ exclude: ['streets'] });
const roads = map.addLayer({
  id: 'highlighted-roads', type: 'line', source: osm, sourceLayer: 'streets',
  paint: { lines: 'lines', color: '#bb3838', width: 3 },
});
```

`roads.setState({ visible: false })`로 도로만 숨깁니다. 면을 개별적으로 칠할 때는 `fill`, 점에 고유한 이미지를 배치할 때는 `icons`를 지정합니다. 기본 지도와 개별 레이어는 동일한 소스의 타일 획득을 공유합니다.

### 불러온 지형지물의 속성 확인하기

`getFeatureIds(sourceLayer, offset, limit)`는 지정된 레이어에서 로딩된 지형지물의 ID를 반환합니다. `offset`은 처음부터 건너뛰어야 할 개수, `limit`은 한 번에 가져올 개수 (최대 1,000개) 입니다. 다음 예제에서는 지도의 로딩과 렌더링이 완료되었을 때 도로 중 하나를 선택하여 그 속성을 콘솔에 표시합니다.

```ts
const visible = map.getMvtFeatures(osm);
map.on('idle', () => {
  const [id] = visible.getFeatureIds('streets', 0, 1);
  if (id === undefined) return;
  const road = visible.getFeature('streets', id);
  if (road) console.log(road.originalId, road.properties);
});
```

`map.getMvtFeatures(osm)`로 확인할 수 있는 것은 해당 뷰가 표시에 사용하는 타일입니다. 모든 뷰의 타일을 공유하려면 소스의 `osm.getFeatureIds()`와 `osm.getFeature()`를 사용합니다. 타일을 가로지르는 도로에는 각 타일마다 다른 ID가 할당됩니다. 배포자가 MVT에 기록한 원래 ID는 `originalId`로 얻을 수 있습니다. 원래 ID가 생략된 지형지물의 경우 `undefined` 입니다.

문자 이미지를 개별적으로 제어할 경우, `getFeature()`가 반환하는 `properties.name`에서 문자 이미지를 생성하고 `data.addIcon()`로 등록합니다. 그 이미지를 지형지물의 `pointIds`에 있는 각 점에 할당하는 것이 `icons` 레이어의 `setFeatureStyles()` 입니다. 도로명을 선을 따라 표시할 경우, `data.createLineLabelPath()`로 경로를 등록하고 문자 이미지와 함께 `setLineLabels()`에 전달합니다. MVT 경로를 사용할 경우, 지형지물의 `space`에 따라 타일 좌표를 위경도로 변환해 주세요. [아이콘과 문자 이미지의 배치](./points-and-icons.md)

`osm.getState()`를 사용하면 로딩 중인지 `loading`, 실패 내용은 `error`로 확인할 수 있습니다. 통신이 복구되면 `osm.retry()`를 호출하면, 표시에 필요한 타일 및 배포 설정 중 획득에 실패한 항목을 다시 로드합니다.

`basemap.pickBuilding({ x, y })`는 캔버스상의 CSS 픽셀 좌표에서 건물을 선택합니다. 반환값인 `footprintId`는 타일에 포함된 건물의 외형을 하나씩 식별합니다. 동일한 외형이라면 지붕, 측면, 평면 표시 중 어디를 선택해도 동일한 ID입니다. 중정이나 건물이 없는 곳에서는 `undefined`가 반환됩니다.

일부 타일의 경우 여러 건물의 외곽선이 하나의 지형지물로 통합되어 있습니다. 이 경우 외곽선마다 `footprintId`가 다르며, 원래 지형지물의 `id`와 속성은 공통됩니다. 원래 속성을 확인하려면 `getFeature()`에 `sourceLayer`와 `id`를 전달합니다. 인접한 배포 타일로 분할된 건물에는 타일마다 별도의 외곽선 ID가 부여됩니다.

```ts
const hit = basemap.pickBuilding(point);
if (hit) {
  const feature = map.getMvtFeatures(osm).getFeature(hit.sourceLayer, hit.id);
  console.log(hit.footprintId, feature?.properties, feature?.originalId);
}
```

## 벡터 타일 확인 및 필터링

`readMvtMetadata`는 지도 타일을 가져오지 않고 TileJSON만 읽습니다. 서비스를 변경할 때는 `controller.abort()`로 이전 요청을 취소합니다. `metadata.layers`가 없으면 서비스에서 목록을 생략한 것입니다. 목록이 비어 있으면 사용 가능한 레이어가 없습니다. 각 확대 범위는 서비스와 레이어가 공통으로 지원하는 범위입니다. `metadata`를 소스에 전달하면 설정을 재사용할 수 있습니다.

```ts
import { readMvtMetadata } from 'globe-map';

const controller = new AbortController();
const metadata = await readMvtMetadata(tileJsonUrl, controller.signal);
for (const [name, range] of metadata.layers ?? []) {
  console.log(name, range.minZoom, range.maxZoom);
}
const source = data.addSource({ id: 'streets', type: 'mvt-xyz', metadata });
```

철도만 따로 그리려면 기본 지도에서 같은 지물을 제외합니다. 예제의 선 너비는 확대 수준 10에서 2픽셀, 14에서 6픽셀이며 그 사이에서 선형으로 변합니다. 범위 밖에서는 끝값을 유지합니다. 다리는 도로 위에, 터널은 도로 아래에 그립니다. 확대 수준 14부터 터널은 파선으로 표시됩니다.

```ts
const rail = ['in', ['get', 'class'], ['literal', ['rail', 'transit']]];
basemap.setTheme({ layers: { transportation: {
  filter: ['!', rail],
  lineWidth: ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 6],
  bridgeFilter: ['==', ['get', 'brunnel'], 'bridge'],
  tunnelFilter: ['==', ['get', 'brunnel'], 'tunnel'],
} } });
const trains = map.addLayer({
  id: 'railways', type: 'line', source: osm, sourceLayer: 'transportation',
  filter: rail, joinBy: ['name', 'class'],
  paint: { lines: 'lines', color: '#606060', width: 2, dash: [4, 2] },
});
```

`line`, `fill`, `icons` 레이어에서 `setFeatureFilter`를 호출하면 이미 불러온 지물을 다시 선택합니다. `null`을 전달하면 필터가 해제됩니다. 잘못된 식은 이전 선택을 유지합니다. `getDisplayedFeatureIds()`는 조건과 도형 종류에 맞는 ID를 반환합니다. 원래 지물은 `getMvtFeatures`로 확인합니다.

`get`은 속성이 없으면 `null`을 반환합니다. `coalesce`는 처음으로 `null`이 아닌 값을 선택합니다. `geometry-type`은 `point`, `line`, `polygon` 중 하나를, `zoom`은 표시 중인 확대 수준을 반환합니다. 비교할 때 자료형은 변환하지 않습니다. `in`과 `literal` 배열로 포함 여부를 확인합니다. 모든 조건에는 `all`, 하나 이상의 조건에는 `any`, 부정에는 `!`를 사용합니다. (`==`, `!=`, `>`, `>=`, `<`, `<=`)

`joinBy`는 지정한 속성이 같고 연결할 끝점이 하나뿐인 선을 이어 파선의 간격을 유지합니다. `getJoinedLines()`의 각 경로에는 순서대로 나열한 `featureIds`와 지리 좌표 `vertices`가 있습니다. 좌표를 `data.createLineLabelPath`에 전달하고 `setLineLabels`를 호출한 다음 경로 참조를 해제합니다. 레이어는 자체 참조를 유지합니다. [MVT](../../globe-map/tests/mvt-inspector.html)

## 건물 높이와 강조 표시

전환 도중 방향을 바꾸면 화면에 보이는 높이부터 시작합니다. `getBuildingScale()`은 평면에서 0, 원래 높이에서 1입니다. `pickBuilding`의 `footprintId`를 `setBuildingHighlight`에 전달하면 현재 뷰의 해당 윤곽만 강조됩니다. `null`로 해제합니다.

```ts
basemap.setBuildingMode('flat', { mode: 'feedback', durationMs: 500 });
const building = basemap.pickBuilding(point);
if (building) basemap.setBuildingHighlight(building.footprintId, '#ff9900');
```
