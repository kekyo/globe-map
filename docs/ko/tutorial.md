# 튜토리얼

TypeScript와 Vite를 사용하여 지구본을 표시하고 OpenStreetMap 지도 위에 지형지물 마커를 겹칩니다.
빈 디렉토리에서 프로젝트를 준비하세요.

1. `npm init -y`를 실행하여 프로젝트 템플릿을 생성합니다.
2. `npm install -D vite typescript`로 개발 환경을 준비합니다 [(Vite 사용법)](https://vite.dev/guide/).
3. `npm install globe-map`로 프로젝트에 globe-map를 추가합니다.

## 지구본에 사각형 그리기

`index.html`과 `main.ts`를 같은 디렉토리에 생성합니다. 다음 CSS는 캔버스를 창과 동일한 크기로 설정하여 페이지 전체에 지구본을 표시합니다.

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>The globe</title>
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
    </style>
  </head>
  <body>
    <canvas id="globe" aria-label="The globe"></canvas>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

`main.ts`에서 지구본을 생성하고 중앙에 사각형 하나를 렌더링합니다.

globe-map의 '소스'는 위치나 모양 등의 데이터를 유지하는 객체입니다.
소스는 캔버스와 독립적인 `GlobeData`에 등록합니다.
다음 예시에서는 벡터 소스 `region`에 사각형의 좌표를 등록한 후, 그 데이터를 표시하는 뷰를 생성합니다.
그 후, 해당 소스를 참조하여 선이나 채우기 등의 렌더링 방법을 지정하는“레이어”를 추가합니다.

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// 데이터를 일원화 관리하는 GlobeData를 생성합니다.
const data = await createGlobeData();
// 좌표군을 공급하는 벡터 소스를 생성합니다.
const region = data.addSource({ id: 'region', type: 'vector' });
// 사각형 좌표 점군을 정의합니다.
region.replaceFeatures([{
  id: 'square',
  geometry: {
    type: 'polygon',
    outer: [
      { lng: -8, lat: -8 }, { lng: 8, lat: -8 },
      { lng:  8, lat:  8 }, { lng: -8, lat: 8 },
    ],
  },
}]);

// GlobeMap 객체를 표시 위치와 관련지어 생성합니다.
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  // 카메라의 초기 위치 등입니다.
  view: { lng: 0, lat: 0, z: 12_000_000, bearing: 0 },
  antialias: false,
  // 라이트 정의 (없어도 문제없으나 정의하면 자연스러운 조명 분포가 됩니다).
  lighting: {
    mode: 'fixed',
    directionToLight: [-0.6, 0.6, 1],
    ambient: 0.25,
    softness: 0.2,
  },
});
// 지표의 색상을 지정합니다.
map.setGroundColor('#397ea1');
// 사각형을 채우는 레이어를이 지도에 추가합니다.
map.addLayer({
  id: 'square-fill',
  type: 'fill',
  source: region,
  paint: { color: '#ff9858' },
});

// 마우스 포인터에 의한 상호작용을 가능하게 합니다.
const controls = attachPointerControls(map, canvas);

// 페이지를 떠날 때, 뒤로 가기/앞으로 가기 캐시에 저장될 경우 지도를 유지합니다.
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    controls.release();
    map.release();
    data.release();
  }
});
```

같은 `data`를 사용하여 다른 캔버스에도 표시하려면 `createGlobeMap`을 다시 호출합니다.
각 뷰에 동일한 `region`을 전달하여 레이어를 추가하면, 사각형의 좌표를 한 번만 업데이트하면 양쪽 모두에 반영됩니다.

> 이 예제에서는 React를 사용하지 않았지만, 지구본을 표시한 후의 기본 조작 방법은 동일합니다.
> React에 대해서는 [React 장](./react.md) 을 참조하십시오.

`view`의 `lng`과 `lat`은 경도와 위도 (도) 이며, `z`는 카메라의 높이 (미터) 이고, `bearing`은 북쪽을 0도로 하는 방위각입니다.
`outer`에 경도 `lng`와 위도 `lat`의 쌍을 한 바퀴만큼 배열하여 사각형의 외곽선을 정의합니다. 마지막 꼭짓점에서 첫 번째 꼭짓점까지는 자동으로 연결됩니다. 이 예시에서는 꼭짓점의 높이 `z`를 생략하여 지구본 표면에 사각형을 렌더링합니다.

`npx vite`를 실행하여 표시된 URL을 열면, 지구본 중앙에 지구본 표면에 붙은 주황색 사각형을 볼 수 있습니다.

![별이 빛나는 밤하늘을 배경으로 한 파란 지구본. 중앙에 주황색 사각형이 보입니다.](../../images/first-globe.png)

지표면을 드래그하면 사각형을 유지한 채 지구본이 회전합니다. 휠을 돌리면 포인터 아래의 지점을 중심으로 확대 및 축소합니다.
다른 지형지물 등이 없기 때문에 이해하기 어렵지만, 지구본을 회전시키거나 카메라를 가까이하거나 멀리하는 작업을 수행합니다.

## OpenStreetMap의 세계 지도를 표시합니다

globe-map이 지구본에 사각형을 렌더링할 수 있음이 확인되었습니다.
다른 렌더링을 위한 API 도 여러 종류가 존재하지만, 여기서는 OpenStreetMap의 지도를 표시해 보겠습니다.
줌 레벨별로 지도를 격자 형태로 나누어 각 구역을 이미지로 배포하는 '래스터 타일'을 사용합니다.

> 주의: OpenStreetMap의 공식 타일을 사용할 때는 지도 위에 출처를 표시해야 합니다 [(타일 이용 정책)](https://operations.osmfoundation.org/policies/tiles/).
> 래스터 타일 형식에서는 출처 정보가 자동으로 제공되지 않으므로, 아래의 `attributions`와 같이 수동으로 제공해야 합니다.
> 또한 이를 자동으로 페이지에 게시하는 방법은 후술된 섹션에서 설명합니다.

`main.ts`에서 사각형용 `const region = data.addSource(...)` 및 `region.replaceFeatures(...)`를 제거합니다.
다음으로 `map.setGroundColor(...)`에서 사각형의 `map.addLayer(...)` 까지의 코드를 다음 코드에 대체합니다.
지표의 색상은 타일의 바다 색상과 일치합니다.

```typescript
// OpenStreetMap의 래스터 타일 소스를 생성합니다.
const rasterSource = data.addSource({
  id: 'osm',
  // 래스터 타일을 사용합니다.
  type: 'raster-xyz',
  // 래스터 타일의 배치를 web-mercator로 설정합니다.
  tilingScheme: 'web-mercator',
  // 이 URL 형식으로 래스터 타일에 접근합니다.
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  // 타일 이미지의 한 변의 픽셀 수입니다.
  tileSize: 256,
  // 최소 및 최대 줌 레벨입니다.
  minZoom: 0,
  maxZoom: 19,
  // 출처 정보입니다.
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// 레이어로 추가합니다.
map.addLayer({
  id: 'osm-map',
  type: 'raster',
  source: rasterSource,
});

// 카메라의 초기 표시 좌표를 지정합니다.
map.setView({ lng: 136.88515351281148, lat: 35.170400346340735 });
// 지표의 색상을 지정합니다.
map.setGroundColor('#aad3df');
```

휠을 사용하여 확대하면 표시 범위에 맞춰 지도 이미지가 자동으로 로드됩니다.
Ctrl 키를 누른 채 드래그해 카메라를 기울이면 평면 래스터 타일에서도 원근감을 표현할 수 있습니다.
아무리 확대해도 수직 원근 투영법으로 그리기 때문에 평면처럼 보이는 곳에서도 지구의 곡률을 느낄 수 있습니다.

![일본 나고야역 근처를 확대한 뒤 카메라를 기울여 주변을 내려다본 모습](../../images/openstreetmap-detail.png)

[지도 데이터 © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

`minZoom`과 `maxZoom`은 배포자가 준비한 타일의 줌 범위입니다.
직접 타일을 준비하는 경우, 해당 범위와 `urlTemplate`을 배포처와 일치시킵니다.

## 벡터 타일로 지도 표시하기

래스터 타일에서는 도로의 색상과 지명의 글자도 배포처의 이미지에 렌더링되어 있습니다.
따라서 제공되는 지도 이미지를 변경하지 않는 한, 지평면·바다·도로 등의 색상을 변경하거나 커스터마이징하는 것은 불가능합니다.

반면, '벡터 타일'에는 도로나 건물 등의 지형을 나타내는 점·선·면의 좌표와 해당 지형의 속성이 포함되어 있습니다.
브라우저에서 렌더링하므로, 동일한 타일을 사용하여 도로의 색상이나 너비를 변경하거나, 건물에 높이를 부여할 수 있습니다.

globe-map은 내부적으로 점, 선, 면의 렌더링도 지원하며, 일부 벡터 타일 형식을 그대로 레이어로 로드할 수 있습니다.
여기서는 OpenStreetMap이 공개하는 서버에서 벡터 타일 데이터 (MVT 형식) 를 가져오도록 변경하여 지구본을 표시합니다.

이미지 타일의 예시인 `const rasterSource = data.addSource(...)`와 `map.addLayer(...)`를 다음 코드로 대체합니다.
시점과 지표면 색상의 설정은 계속 사용합니다.

> OpenStreetMap에서 제공하는 벡터 타일 (TileJSON) 은 출처 정보도 함께 제공하므로 `attributions`를 수동으로 지정할 필요가 없습니다.

```ts
// OpenStreetMap 벡터 타일 소스 생성
const vectorSource = data.addSource({
  id: 'osm',
  // MVT 벡터 타일 사용
  type: 'mvt-xyz',
  // 타일 URL, 줌 레벨 범위, 출처를 포함한 배포 설정
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});

// 레이어로 추가합니다.
map.addLayer({
  id: 'osm-map',
  type: 'mvt',
  source: vectorSource,
  fallbackHeightMeters: 5
});
```

이 배포원은 TileJSON 형식으로 배포 설정을 공개하고 있습니다.
`tileJsonUrl`에 해당 URL을 지정하면 globe-map은 타일 URL, 줌 레벨 범위 및 출처를 읽어들이게 됩니다.
타일에는 바다, 도로, 하천 등을 나타내는 여러 레이어가 포함되어 있습니다
[(OpenStreetMap의 TileJSON)](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)입니다.

`type: 'mvt'`는 배포원의 모든 레이어를 대상으로 도로, 건물, 지명 등을 밝은 색 지도에 렌더링합니다.
어두운 색으로 만들려면 `addLayer()`에 `theme: 'dark'`를 추가합니다.

MVT 데이터 내 건물의 높이 속성이 존재하지 않는 경우, `fallbackHeightMeters`로 지정한 높이 (미터) 로 렌더링됩니다.
도시의 한 블록이 보일 정도로 확대하고 카메라를 기울이면 건물의 옆면이 보입니다. [건물 높이 지정하기](./sources-and-layers.md#건물-높이-지정하기)

다음은 같은 지점의 주변을 표시한 예시로, 왼쪽은 이미지 타일, 오른쪽은 밝은 색상의 벡터 타일입니다.

![나고야역의 선로와 주변 도로를 왼쪽에 래스터 타일, 오른쪽에 벡터 타일로 표시한 비교](../../images/openstreetmap-raster-vector.png)

[지도 데이터 © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## 좌표 점에 마커를 배치합니다

래스터, 벡터 어느 지도에도 동일한 절차로 마커를 겹칠 수 있습니다.
Vite 앱에 `public` 디렉토리를 생성하고, 핀 이미지를 `public/pin.svg`로 저장하세요. [샘플 핀 이미지](../../globe-map/assets/drop-pin.svg)

`main.ts`의 끝에 다음 코드를 추가합니다.
`points` 소스에 지점을 등록하고, `icons` 레이어에 각 지점에서 사용할 이미지와 표시 크기를 지정합니다.
시점을 두 지점의 중간에 배치하면, 왼쪽 아래와 오른쪽 위에 빨간 핀이 보입니다.

```ts
// 랜드마크의 위치
const landmarks = [
  { id: 'station', lng: 136.8815, lat: 35.1709, z: 10, attributes: { name: 'Nagoya station' } },
  { id: 'castle', lng: 136.8997, lat: 35.1848, z: 10, attributes: { name: 'Nagoya castle' } },
];

// 랜드마크 위치를 GlobeData에 등록
const places = data.addSource({ id: 'places', type: 'points' });
places.add(landmarks);

// 핀 아이콘을 GlobeData에 등록
const pin = await data.addIcon({ id: 'pin', image: './pin.svg' });

// 핀 아이콘의 위치, 색상, 배치를 지정하여 하나의 레이어로 등록
map.addLayer({
  id: 'landmark-pins', type: 'icons', source: places,
  style: { image: pin, width: 24, height: 32, anchor: [0.5, 1], color: [0.85, 0.1, 0.12, 1] },
});

// 카메라 위치의 지정
map.setView({ lng: 136.8906, lat: 35.1778, z: 6500, bearing: 0, pitch: 0 });
```

`anchor: [0.5, 1]`은 이미지의 하단 중앙을 지점에 맞추는 지정입니다.
이 예제에서는 건물 위로도 핀이 보이도록 높이 `z`를 기준 구면에서 10 m로 설정합니다.
지형의 기복에 맞추는 방법은 높이 가이드에서 설명하고 있습니다 [(아이콘을 지표면에 맞춤)](./terrain-and-heights.md#아이콘을-지표면에-맞추기).

## 두 지점을 선으로 연결합니다

나고야역과 나고야성을 선으로 연결합니다. 핀의 경도와 위도를 `vertices`에 순서대로 전달하면 지표면을 따라 선을 그을 수 있습니다.

```ts
// 벡터 데이터를 GlobeData에 등록합니다.
const connection = data.addSource({ id: 'connection', type: 'vector' });

// 벡터 데이터에 직선의 두 점 좌표를 등록합니다.
connection.replaceFeatures([{
  id: 'station-to-castle',
  geometry: { type: 'line', vertices: landmarks.map(({ lng, lat }) => ({ lng, lat })) },
}]);

// 벡터 데이터를 레이어 중 하나로 등록합니다.
map.addLayer({
  id: 'connection-line', type: 'line', source: connection,
  paint: { lines: 'lines', width: 4, color: '#4632bc' },  // 두께나 색상을 지정합니다.
}, 'landmark-pins');
```

`addLayer`의 두 번째 인수에 핀 레이어 ID를 전달하면, 보라색 선이 지도와 핀 사이에 삽입됩니다. 도로를 따라 구부릴 때는 중간 지점의 꼭짓점도 경로 순서대로 배치하세요. [선과 면의 렌더링 방법](./vector-layers.md)

![나고야역과 나고야성에 빨간 핀을 꽂고 두 지점을 보라색 선으로 연결한 지도](../../images/openstreetmap-markers-and-line.png)

[지도 데이터 © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## 데이터 출처 정보를 표시합니다

OpenStreetMap 만이 아니라 많은 지도 데이터에서는 그 출처 정보를 명시하는 의무가 부과될 수 있습니다.
globe-map 에서는 출처 정보는 데이터를 제공하는 시점에 공급되며, 메타데이터의 한 종류로 취급합니다.
이렇게 하면 출처 정보를 페이지에 자동으로 반영할 수 있습니다.

먼저, `index.html`의 `canvas` 바로 뒤에 지도의 오른쪽 하단에 표시할 출처 란을 배치합니다.

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

그리고 다음 코드를 추가합니다. `map.getAttributions()`는 현재 표시 중인 레이어의 출처를 반환합니다.
처음 한 번 표시한 후, 이후에는 `attributionschange` 이벤트가 발생할 때마다 링크와 본문 내용을 업데이트합니다.

```ts
// div의 표시 위치를 가져옵니다.
const credit = document.querySelector<HTMLElement>('#attribution')!;

// 출처 정보를 표시합니다.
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

// 출처 정보가 업데이트될 때 반영합니다.
const stopCredits = map.on('attributionschange', showCredits);
```

`pagehide`에서 지도를 해제할 때는 구독을 해제하기 위해 `controls.release()` 호출 전에 `stopCredits()`를 호출합니다.

---

## 저장소의 OSM 샘플 실행

globe-map 저장소에는 OpenStreetMap을 표시하는 완전한 코드 예제가 있습니다.
저장소를 클론한 후 다음 명령을 저장소의 루트에서 실행합니다.
`npm ci`는 처음에만 필요합니다.

```sh
npm ci
npm run dev
```

`Map type`으로 이미지 타일과 밝은색/어두운색 벡터 타일을 전환할 수 있습니다. [데모 소스 코드](../../examples/osm/main.ts)

지점 이동, 지형 로딩, 여러 뷰에서의 데이터 공유로 진행할 때는 목적별로 API를 찾을 수 있습니다. [공개 API 개요](./api.md)
