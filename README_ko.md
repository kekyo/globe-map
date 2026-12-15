# globe-map

브라우저에 3D 지구본을 표시하는 JavaScript 라이브러리

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/globe-map.svg)](https://www.npmjs.com/package/globe-map)

---

[English](./README.md) · [العربية](./README_ar.md) · [Español](./README_es.md) · [Français](./README_fr.md) · [हिन्दी](./README_hi.md) · [日本語](./README_ja.md) · 한국어 · [Português](./README_pt.md) · [Русский](./README_ru.md) · [简体中文](./README_zh-CN.md)

> 일본어 원문을 기계 번역한 문서로, 일부 내용이 정확하지 않을 수 있습니다. 잘못된 부분은 풀 리퀘스트로 알려 주세요.

## globe-map이란?

globe-map은 브라우저에 대화형 3D 지구본을 표시합니다. 지구에서 떨어진 곳에 카메라를 두는 수직 원근 투영법(vertical near-sided perspective)을 사용합니다. Google Earth처럼 지표면을 바로 위에서 내려다보거나 비스듬히 볼 수 있습니다.

HTML과 JavaScript로 앱 화면에 지구본을 쉽게 추가할 수 있습니다. 마우스로 화면 중심의 경도와 위도를 바꾸고 지구본을 확대하거나 축소하고 회전할 수 있습니다. 지표면에 이미지 타일, 도로, 건물, 지점 아이콘을 겹쳐 표시할 수도 있습니다.

OpenStreetMap 지도도 그대로 표시할 수 있습니다.

![동아시아를 중심으로 본 지구본. 일본 열도와 동남아시아의 섬들이 보입니다.](./images/openstreetmap-globe.png)

[지도 데이터 © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

![나고야역의 철로와 주변 도로를 왼쪽은 래스터 타일로, 오른쪽은 벡터 타일로 표시한 모습](./images/openstreetmap-raster-vector.png)

[지도 데이터 © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

지형지물의 위치에 아이콘을 놓거나 도로와 건물을 그리는 등 지리 정보 시스템(GIS)에서 흔히 쓰는 기능을 쉽게 구현할 수 있습니다. 지점의 이동을 타임라인에 기록해 과거 특정 시점의 지도를 다시 볼 수도 있습니다.

[브라우저에서 데모 체험하기](https://kekyo.github.io/globe-map/)

많은 지도 라이브러리가 불변 객체를 사용하는 API를 제공합니다. globe-map은 지도에 그린 요소를 빠르게 바꿀 수 있도록 명령형 API를 채택했습니다. 좌표나 색상 같은 표시 속성을 변경하고 애니메이션을 위해 값을 보간하는 작업을 적은 연산 비용으로 간단히 구현할 수 있습니다.

### 주요 기능

- JavaScript, WebGL2, WebAssembly를 사용하며 Chromium과 Firefox 등 최신 브라우저에서 동작합니다.
- npm 패키지에 TypeScript 타입 선언이 포함되어 있습니다. 몇 줄의 코드로 웹 앱에 지도 뷰어를 추가할 수 있습니다.
- 지면, 도로, 건물을 각각 별도의 레이어에 그리고 레이어의 순서와 불투명도를 조절할 수 있습니다.
- 표고 데이터로 지형의 기복을 표현하고 높이에 따라 건물을 입체적으로 표시할 수 있습니다. 건물을 클릭하면 해당 건물의 ID를 얻을 수 있습니다.
- 지점 아이콘이 화면을 정면으로 바라보게 하거나 지표면을 따라 놓을 수 있습니다. 도로나 항로를 따라 글자를 배치할 수도 있습니다.
- 지표면에 래스터 타일 이미지를 입히거나 벡터 타일로 지도를 직접 그릴 수 있습니다.
- 드래그와 마우스 휠로 카메라를 움직이고 포인터가 가리키는 지표면의 경도, 위도, 높이를 확인할 수 있습니다.
- 지점의 이동을 타임라인에 기록하고 지정한 시점의 위치를 재현할 수 있습니다(실험적 기능).
- 선택 사항인 React 컴포넌트를 사용하면 React 페이지에 지도를 쉽게 넣을 수 있습니다.

### 실행 환경

- WebGL2와 WebAssembly를 지원하는 브라우저가 필요합니다. 대부분의 최신 브라우저에서 사용할 수 있습니다.
- React는 선택 사항입니다. React 18 이상을 지원합니다.

---

## 설치

웹 앱 디렉터리에서 [globe-map npm 패키지](https://www.npmjs.com/package/globe-map)를 설치합니다.

```sh
npm install globe-map
```

## 빠른 시작

OpenStreetMap 지도를 표시하는 예제입니다. HTML에 지도용 캔버스와 출처를 표시할 빈 요소를 추가하고 CSS로 캔버스의 표시 크기를 지정합니다. 출처 문구와 링크는 타일 소스를 등록할 때 지정합니다.

### index.html

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
      #attribution { position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px; }
    </style>
  </head>
  <body>
    <!-- 이 위치에 지구본을 표시합니다. -->
    <canvas id="globe"></canvas>
    <div id="attribution" hidden></div>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

### main.ts

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// 공유 데이터를 관리할 GlobeData를 만듭니다.
const data = await createGlobeData();

// OpenStreetMap 래스터 타일 소스를 추가합니다.
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// 캔버스에 연결된 GlobeMap을 만듭니다.
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  view: { lng: 136.88515351281148, lat: 35.170400346340735, z: 12_000_000, bearing: 0 },
  antialias: false,
});
map.addLayer({
  id: 'osm-map', type: 'raster', source: osm,
});
const controls = attachPointerControls(map, canvas);

// 현재 표시된 레이어에 맞춰 출처를 갱신합니다.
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

// 브라우저가 페이지를 뒤로 가기 및 앞으로 가기 캐시에 저장하면 지도를 유지합니다.
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    stopCredits();
    controls.release();
    map.release();
    data.release();
  }
});
```

자세한 절차는 [튜토리얼](./docs/ko/tutorial.md)을 참고하세요.

## 데모 체험하기

[데모 목록](https://kekyo.github.io/globe-map/)에서 세 가지 데모를 브라우저로 체험할 수 있습니다. 각 데모 상단에 사용 중인 globe-map 버전이 표시됩니다.

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) 데모에서는 지도를 움직이거나 산을 선택해 지형의 기복을 살펴볼 수 있습니다.
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) 데모에서는 화살표를 1개부터 100,000개까지 움직일 수 있습니다. 배경 지도, 좌표 갱신 방식, 지시선 표시 여부, 카메라 추적 방식을 바꿀 수 있습니다. [데모 조작과 측정 방법(영어)](./examples/many-icons/README.md)
- [Timeline](https://kekyo.github.io/globe-map/timeline/) 데모에서는 왼쪽 지도에서 지점의 최신 위치를 추적하면서 오른쪽 지도에서 과거의 이동을 재생할 수 있습니다.

로컬에서 실행하려면 저장소 루트에서 `npm ci`와 `npm run build`를 차례로 실행한 다음 원하는 데모를 시작합니다.

| 데모 | 실행 명령 |
| --- | --- |
| OpenStreetMap | `npm run dev` |
| Many icons | `npm run dev --workspace=examples/many-icons` |
| Timeline | `npm run dev --workspace=examples/timeline` |

---

## 문서

- [튜토리얼](./docs/ko/tutorial.md)
- [공개 API 개요](./docs/ko/api.md)
- [카메라 이동 및 화면 위치로 경도와 위도 확인하기](./docs/ko/view-and-controls.md)
- [래스터 타일과 벡터 타일 사용하기](./docs/ko/sources-and-layers.md)
- [지점에 아이콘과 라벨 표시하기](./docs/ko/points-and-icons.md)
- [도로와 건물을 그리고 포인터가 가리키는 건물 정보 확인하기](./docs/ko/vector-layers.md)
- [지형의 기복을 표현하고 지면에 아이콘 놓기](./docs/ko/terrain-and-heights.md)
- [지점의 이동 보간하기](./docs/ko/interpolation.md)
- [타임라인 사용하기(실험적 기능)](./docs/ko/timeline.md)
- [조명과 밤하늘 설정, 화질 확인 및 렌더링 성능 측정하기](./docs/ko/rendering.md)
- [React에서 지도 표시 및 지점 갱신 알림 받기](./docs/ko/react.md)

### 렌더링 성능 측정 결과

- [벡터 타일 표시와 카메라 조작 성능 측정](./docs/ko/rendering-performance.md)
- [새 벡터 타일을 불러올 때의 조작 지연](./docs/ko/mvt-tile-transitions.md)
- [새 벡터 타일을 불러오는 동안의 조작 응답과 표시 시간](./docs/ko/mvt-rendering-performance.md)
- [벡터 타일을 불러오는 동안의 화면 갱신 간격과 조작 응답](./docs/ko/mvt-frame-pacing.md)

---

## 프로젝트 소개

globe-map은 [maplibre-gl-layers](https://github.com/kekyo/maplibre-gl-layers/)와 [massive-sprites](https://github.com/kekyo/massive-sprites/)의 성과를 바탕으로 개발했습니다. 둘 중 하나를 사용해 보셨다면 globe-map의 API가 익숙하게 느껴질 것입니다.

## 라이선스

[MIT 라이선스](./LICENSE)
