# 조명, 별자리, 렌더링 품질

카메라에 대한 빛의 방향을 고정하거나, 날짜와 시간을 지정하여 태양의 방향에서 지표를 비추는 것도 가능합니다. 아래의 예시는 튜토리얼의 적도 위에 사각형을 그은 `main.ts`에 추가합니다. [지구본에 사각형 그리기](./tutorial.md#지구본에-사각형-그리기)

## 낮과 밤 전환

적도 위 경도 0도 부근을 정면으로 향하게 하여, 3월 20일 정오와 그 12시간 후의 지표면을 비교합니다. `utcTimeMs`는 협정 세계시 (UTC) 의 Unix 시간 (밀리초 단위) 을 지정합니다.

```ts
const noon = Date.UTC(2026, 2, 20, 12);
const midnight = noon + 12 * 60 * 60 * 1000;
map.setLighting({ mode: 'sunlight', utcTimeMs: noon, ambient: 0.12, softness: 0.2 });
map.setStars({ ...map.getStars(), brightness: 0.6 });

const changeTime = document.createElement('button');
changeTime.textContent = '낮과 밤 전환';
let isDay = true;
changeTime.onclick = () => {
  isDay = !isDay;
  map.setSunlightTime(isDay ? noon : midnight);
};
canvas.after(changeTime);
```

![동일한 위도와 고도에서 본 지구본. 왼쪽은 정오로 푸른 지표면이 밝고, 오른쪽은 12시간 후로 지표면이 어둡습니다.](../../images/sunlight.png)

`ambient`은 빛이 직접 닿지 않는 곳의 밝기를, `softness`는 명암 경계의 완만함을 나타냅니다. 시계는 앱이 `setSunlightTime`을 호출하면 변경됩니다. 시점을 움직여도 지정된 시계에 대한 태양의 방향은 유지됩니다. 튜토리얼에서 사용한 `fixed`는 카메라에서 본 방향에 빛을 고정합니다. 타일의 원래 색상을 그대로 렌더링하려면 `map.setLighting({ mode: 'none' })`을 사용합니다.

별은 지표면 조명과 별도로 설정할 수 있습니다. `setStars`는 전체 설정을 전달하므로 일부만 변경하려면 `getStars()`로 현재 값을 가져옵니다.

화면에 조명 설정을 표시하려면 `getLighting()`을 사용하여 현재 값을 읽습니다. 설정 패널을 지도와 연동하려면 `observeLighting()`과 `observeStars()`를 구독할 수 있습니다. 둘 다 설정이 변경될 때 통지를 보내므로 카메라가 움직일 때마다 설정 패널을 다시 작성할 필요가 없습니다.

## 건물의 음영과 건물이 드리우는 그림자

조명을 `fixed` 또는 `sunlight`로 설정하면 빛을 향해 있는 벽이나 지붕이 밝아집니다. 빛을 등진 벽에도 면의 방향에 따라 밝기의 차이가 발생합니다. MVT 건물을 사용하고 높이를 지정한 `fill` 레이어에서 사용할 수 있습니다.

건물이 지면이나 인접한 건물에 떨어뜨리는 그림자까지 렌더링하려면 `shadowStrength`를 지정합니다. 같은 건물이라도 중원의 벽처럼 빛이 가려지는 면에도 그림자가 떨어집니다.

```ts
map.setLighting({
  mode: 'fixed',
  directionToLight: [-0.6, 0.6, 1],
  ambient: 0.25,
  softness: 0.2,
  extrusionShading: true,
  shadowStrength: 0.75,
});
```

`shadowStrength`는 0에서 1 사이의 값으로 그림자의 농도를 지정합니다. 기본값은 0으로, 이 경우 그림자를 렌더링하는 처리를 생략합니다. 1이 되면 빛이 완전히 가려진 면에는 `ambient`로 지정한 밝기만 남습니다.

`map.setQuality({ shadowQuality: 'high' })`를 사용하여 그림자 윤곽을 세밀하게 렌더링합니다. 그림자용 이미지는 표준인 1024×1024 픽셀에서 2048×2048 픽셀로 증가하여 GPU 메모리 사용량과 렌더링 부하가 커집니다. 표시 중에는 `map.setQuality({ shadowQuality: 'standard' })`로 표준으로 되돌릴 수 있습니다. OSM 샘플에서는 `Cast building shadows`로 그림자를 표시하고, `High-quality shadows`로 화질을 전환합니다.

벽과 지붕을 각각 일정한 색상으로 칠하고 싶을 때는 `extrusionShading`을 `false`로 설정합니다. 벽은 지붕보다 어두운 색상이 되며, 건물이 드리우는 그림자의 농도는 여전히 `shadowStrength`로 조정할 수 있습니다.

## 화질과 실제 렌더링 크기

`setQuality`에 변경하려는 항목을 전달합니다. 다음 예시에서는 렌더링에 사용되는 픽셀 비율의 상한을 1로 설정합니다. 고밀도 화면에서도 지구본의 표시 크기는 CSS로 지정된 크기와 같습니다.

```ts
const stopInfo = map.on('render', () => {
  const info = map.getRenderingInfo();
  console.log(info.width, info.height, info.wasm, info.antialias);
  stopInfo();
});
map.setQuality({ maxPixelRatio: 1, textureFiltering: 'trilinear' });
```

`width`와 `height`는 렌더링 버퍼의 실제 픽셀 수입니다. `tileResolutionScale`은 화면에 대해 얼마나 세밀한 이미지 타일을 선택할지 결정하는 배율입니다. `geometryErrorPixels`는 곡면을 삼각형으로 근사할 때 허용하는 화면상의 오차를 지정합니다. 값을 작게 할수록 더 세밀한 형상이 필요합니다.

`createGlobeData({ wasm: 'auto' })`는 브라우저가 SIMD와 같은 여러 값을 한 명령으로 처리할 수 있으면 `'simd'`, 그렇지 않으면 `'scalar'`를 선택합니다. `'auto'`는 기본값입니다. 이 데이터를 사용하는 각 뷰에서는 `map.getRenderingInfo().wasm`으로 선택된 방식을 확인할 수 있습니다.

가장자리의 계단 현상을 줄이는 `antialias`는 `data.createGlobeMap(canvas, options)`의 `options`에 지정합니다. 캔버스가 처음 WebGL2 컨텍스트를 가져올 때 적용됩니다. globe-map에서 멀티샘플 렌더링을 사용하려면 `OES_shader_multisample_interpolation` 확장이 필요합니다. 튜토리얼에서는 `antialias: false`로 설정합니다. [WebGL 확장 사양](https://registry.khronos.org/webgl/extensions/OES_shader_multisample_interpolation/) · [지구본 초기화 옵션](../../globe-map/src/types.ts)

## 같은 조건에서 렌더링 성능 측정하기

`globe-map/benchmark`의 `createBenchmark` 함수를 사용하여 지점 수, 업데이트 건수, 카메라 움직임 등을 지정하여 여러 프레임을 측정할 수 있습니다. “래스터 타일 표시”에서 사용한 PNG를 `public/tiles/0/0/0.png`에 준비하고, 다음 예제를 추가하세요. 측정용 캔버스에서도 처음에 `getContext`를 사용하여 안티앨리어싱을 비활성화합니다. [샘플 타일 준비](./sources-and-layers.md#래스터-타일-표시하기)

```ts
import { createBenchmark } from 'globe-map/benchmark';

const benchCanvas = document.createElement('canvas');
benchCanvas.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(benchCanvas);
benchCanvas.getContext('webgl2', { alpha: false, antialias: false });

const session = await createBenchmark(benchCanvas, {
  wasm: 'scalar', pointCount: 200, updatedPointCount: 100,
  seed: 1, warmupFrames: 5, frames: 30, cameraMotion: true,
  reference: 'local-example',
  source: {
    tilingScheme: 'web-mercator', urlTemplate: '/tiles/{z}/{x}/{y}.png',
    tileSize: 256, minZoom: 0, maxZoom: 0,
  },
  onState: (state) => {
    if (state === 'completed' || state === 'aborted') {
      const report = session.getResult();
      console.log(report?.valid, report?.frames.length, report?.reason);
    }
  },
});
session.start();
window.addEventListener('pagehide', () => session.release(), { once: true });
```

처음 5 프레임을 제외한 30 프레임을 기록합니다. 완주하면 콘솔의 선두에 `true`와 `30`이 출력됩니다. 탭을 숨기거나 측량 중 캔버스 크기를 변경하면 기록이 중단되고, 그 이유가 결과에 포함됩니다. 비교할 때는 동일한 타일, 지점 수, 화면 크기, 난수 시드를 사용하며, `reference`에 환경과 빌드를 식별할 수 있는 이름을 붙여주세요.

앱에서 실제로 사용할 소스나 카메라 조작을 측정하려면 동일한 `globe-map/benchmark`의 `createObservedGlobeData`를 사용합니다. 데이터를 등록하고 `createObservedView`로 뷰를 생성한 후, 반환값의 `setRecording(true)`로 기록을 시작하면 프레임별 측정값을 콜백으로 받을 수 있습니다. `resources()`를 사용하면 해당 시점의 메모리 및 렌더링 리소스를 확인할 수 있습니다. 재생 시간 또는 눈금 계산만 측정하려면 `createObservedTimelineCalculation`과 `createObservedTimelineMarksCalculation`이 사용됩니다. [측정 API의 인자와 반환값](../../globe-map/src/benchmark.ts)

## 그리기 명령과 GPU 처리 시간 측정하기

`createObservedView`로 만든 뷰에서 `startGpuMeasurement()`를 호출합니다. 다음 예제는 새 캔버스에서 첫 렌더링이 끝날 때까지 측정합니다. `setRecording`과 별개로 뷰마다 측정할 수 있습니다.

```ts
import { createObservedGlobeData } from 'globe-map/benchmark';

const surface = document.createElement('canvas');
surface.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(surface);
const dataset = await createObservedGlobeData();
const view = dataset.createObservedView(surface, {
  view: { lng: 0, lat: 0, z: 12000000, bearing: 0 },
}, () => {}, () => {});
try {
  const interval = view.startGpuMeasurement();
  await new Promise<void>((resolve) => {
    const off = view.map.on('idle', () => {
      off();
      resolve();
    });
  });
  const result = await interval.stop();
  console.log(result.drawArrays, result.drawElements, result.submitMs);
  console.log(result.peakTextureBytes, result.samples, result.status);
} finally {
  view.map.release();
  dataset.release();
}
```

`stop()`을 호출하면 집계가 즉시 멈춥니다. 결과를 받은 뒤 다음 측정을 시작하세요. 기본 대기 시간은 최대 5초입니다. `startGpuMeasurement(1000)`으로 1초로 줄일 수 있습니다.

| 측정 항목 | 결과 읽는 법 |
| --- | --- |
| 그리기 명령 횟수 | `drawArrays`와 `drawElements`는 일반 명령, `drawArraysInstanced`와 `drawElementsInstanced`는 여러 인스턴스를 한 번에 그리는 명령의 횟수입니다. |
| CPU 처리 시간 | `submitMs`는 네 종류의 명령을 제출하는 데 쓴 시간의 합계입니다. 단위는 밀리초입니다. |
| 프로그램 수 | `programCreations`는 측정 중에 생성된 수, `programs`는 종료 시점에 남은 수입니다. |
| 텍스처 용량 | `textureBytesAtStart`, `textureBytes`, `peakTextureBytes`는 각각 시작 시점, 종료 시점, 측정 중 최대 용량을 바이트로 나타냅니다. |

논리 용량은 RGBA8, RGBA32F, R32F, R32UI 형식의 2차원 텍스처 크기와 형식으로 계산합니다. 축소 이미지와 장면의 색상 이미지를 포함하고 깊이 데이터와 렌더 버퍼는 제외합니다. GPU 물리 메모리와 WebAssembly 메모리는 별도로 측정합니다. 측정 중이 아닐 때도 `view.resources().gpu`로 현재 용량과 프로그램 수를 확인할 수 있습니다.

`samples`에는 프레임 순서대로 결과가 들어갑니다. `status`가 `ready`이면 `ms`는 명령을 기다린 시간을 포함해 GPU에서 경과한 밀리초입니다. 측정할 수 없으면 `ms`가 `null`이고 `status`에 이유가 표시됩니다. 예를 들어 [WebGL 타이머 확장](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/)을 지원하지 않으면 `unsupported`, 시계가 불연속적이면 `disjoint`, 대기 시간을 초과하면 `timeout`입니다. 같은 WebGL 컨텍스트에서 다른 경과 시간 측정을 동시에 실행하지 마세요.

전체 구간의 `result.status`는 보통 `complete`입니다. 컨텍스트를 잃으면 `context-lost`, 뷰를 닫으면 `released`가 되며 미완료 측정은 취소됩니다. 컨텍스트를 복원한 뒤에는 새 구간을 측정할 수 있습니다.

## 건물과 라벨의 앞뒤 관계

기본적으로 앞에 건물이 있으면, 지명이나 도로명 중 건물과 겹치는 부분이 숨겨집니다. 글자의 크기는 화면에서 일정합니다. MVT의 지명·도로명과 POI의 기호는, 배치한 지점의 깊이에 따라 카메라에 정면으로 맞습니다. `setLineLabels()`로 경로를 따라 배치한 이미지는, 경로상의 깊이에 따릅니다. 래스터 이미지에 포함된 글자는, 그 이미지와 함께 지표면에 렌더링됩니다.

시설이나 주소가 표시된 점이 동일한 MVT 베이스맵에 그려진 건물 1 채의 내부에 있으면, 그 건물의 지붕이나 벽과 겹쳐도 문자와 기호를 볼 수 있습니다. 앞에 다른 건물이 있으면 겹친 부분은 숨겨집니다. 중정이나 건물의 경계에 있는 점, 여러 건물을 포함하는 점에는 일반적인 앞뒤 관계를 사용합니다.

건물 앞에도 지형이나 지평선에서 보이는 라벨을 표시하려면 지도 제작 시 `labelDepthMode: "overlay"`를 지정합니다. 표시 중인 지도에서는 `map.setLabelDepthMode("overlay")`로 전환하고, `"scene"`으로 원상태로 되돌릴 수 있습니다. OSM 샘플에서는 벡터 표시의 `Always show labels in front`로 전환할 수 있습니다.
