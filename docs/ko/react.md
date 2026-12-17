# React에서 지도를 표시하는 방법

React 앱에서는 `globe-map/react`에서 두 개의 컴포넌트를 가져옵니다. `GlobeDataProvider`는 지리 데이터를 자식으로 전달하고, `GlobeView`는 그 데이터를 렌더링할 캔버스 하나를 생성합니다. 이 장의 예시는 `npm install globe-map` 명령으로 라이브러리를 추가한 React 및 React DOM 앱을 사용할 수 있습니다.

## 지도 페이지에 배치하기

이 페이지에 다음 구성 요소를 배치하면 일본 주변을 중심으로 한 지구본이 나타납니다. `GlobeDataProvider`가 데이터를 준비하고 `controls`가 드래그, 휠, 터치 조작을 활성화합니다. 높이는 CSS로 지정합니다.

```tsx
import { GlobeDataProvider, GlobeView } from 'globe-map/react';

export const MapPanel = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{ view: { lng: 137, lat: 35, z: 12_000_000, bearing: 0 }, antialias: false }}
      style={{ width: '100%', height: 320 }}
      aria-label="일본 주변 지구본"
      controls
    />
  </GlobeDataProvider>
);
```

`controls`를 생략하거나 `false`로 지정하면 지도는 표시 전용입니다. `controls={true}`에서는 한 손가락으로 지도를 움직입니다. 지도 위에서 한 손가락으로 페이지를 세로로 스크롤하려면 위 예제의 `controls`를 다음과 같이 바꾸세요.

```tsx
controls={{ touch: { mode: 'cooperative', rotate: false } }}
```

이 설정에서는 두 손가락으로 지도를 이동하거나 확대·축소할 수 있습니다. 회전과 기울기 조절은 꺼집니다. 탭으로 장소를 선택하려면 `touch.onTap`에 함수를 전달하세요. `GlobeView`는 [`attachPointerControls`와 동일한 설정](./view-and-controls.md#터치-제스처)을 받습니다.

## 데이터를 준비하여 지도 위에 겹치기

도로와 지명 등을 표시하려면 지도 데이터 배포원을 '소스'로 등록하고, 렌더링 방법을 '레이어'로 뷰에 지정합니다. 다음은 OpenStreetMap의 래스터 타일을 사용하는 한 화면의 예입니다. 앱의 HTML에 `<div id="root"></div>`를 배치하고, 브라우저에서 실행하는 `main.tsx`에 다음 코드를 작성합니다.

`GlobeView`의 자식에서 `useGlobeSession()`을 호출하면 해당 뷰의 지도를 얻을 수 있습니다. 이 예시의 `CreditLinks`는 `map.observeAttributions()`를 구독하여 표시 중인 레이어의 출처에 맞춰 링크와 본문이 업데이트됩니다. [React의 useSyncExternalStore](https://react.dev/reference/react/useSyncExternalStore)

```tsx
import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { createGlobeData, type GlobeMap } from 'globe-map';
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const data = await createGlobeData();
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

const CreditLinks = ({ map }: { map: GlobeMap }) => {
  const { subscribe, getSnapshot } = map.observeAttributions();
  const credits = useSyncExternalStore(subscribe, getSnapshot);
  if (!credits.length) return null;
  return (
    <div style={{ position: 'absolute', right: 0, bottom: 0, background: 'white' }}>
      {credits.map(({ text, url }) => (
        <span key={JSON.stringify([text, url])}>
          {url ? <a href={url}>{text}</a> : text}{' '}
        </span>
      ))}
    </div>
  );
};

const MapCredits = () => {
  const { map } = useGlobeSession();
  return map ? <CreditLinks map={map} /> : null;
};

const root = createRoot(document.getElementById('root')!);
root.render(
  <GlobeDataProvider value={data}>
    <div style={{ position: 'relative' }}>
      <GlobeView
        initialOptions={{ view: { lng: 136.8815, lat: 35.1709, z: 3000, bearing: 0 }, antialias: false }}
        style={{ display: 'block', width: '100%', height: 320 }}
        aria-label="기차역 주변 지도"
        controls
        onMapChange={(map) => {
          if (map) map.addLayer({ id: 'basemap', type: 'raster', source: osm });
        }}
      >
        <MapCredits />
      </GlobeView>
    </div>
  </GlobeDataProvider>
);

window.addEventListener('pagehide', (event) => {
  if (event.persisted) return;
  root.unmount();
  data.release();
});
```

`value={data}`로 소스를 등록한 데이터를 Provider에 전달합니다. `onMapChange`에 준비된 지도가 전달되면 레이어를 추가하세요. 뷰의 표시 범위에 따라 타일을 불러오기 시작합니다. 앱이 만든 `data`는 해당 데이터를 사용하는 화면을 모두 닫은 뒤 앱에서 해제합니다. 첫 번째 예제처럼 `value`를 생략하면 Provider가 해제합니다. [타일과 출처 설정](./sources-and-layers.md) · [React의 createRoot](https://react.dev/reference/react-dom/client/createRoot)

## 같은 페이지에 두 개의 지도를 배치합니다

한 Provider 아래에 두 개의 뷰를 배치하면 소스를 공유한 채로 각 뷰의 시점과 레이어를 선택할 수 있습니다. 위의 예에서 동일한 타일을 모두 표시하려면 각 뷰의 `onMapChange`에서 동일한 `osm`을 참조하는 레이어를 추가합니다. 지리 데이터도 분리하고 싶다면 각 뷰마다 별도의 Provider로 감쌉니다.

다음 예에서는 도쿄 주변의 지구본과 전체도를 나란히 배치합니다.

`GlobeView`는 `globe-map/react`에 정의되어 있으므로 이를 가져와서 참조합니다.
도쿄 주변 지도에는 `controls`를 지정했으므로 드래그, 휠, 터치 조작으로 시점을 바꿀 수 있습니다.
전체 지도 위에서 휠을 돌리면 페이지가 스크롤됩니다. `controls`은 표시 중에도 전환할 수 있습니다.

```tsx
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const Status = () => {
  const session = useGlobeSession();
  if (session.status === 'error') return <p>{String(session.error)}</p>;
  if (session.status === 'loading') return <p>지도를 준비하고 있습니다.</p>;
  return null;
};

export const Maps = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{
        antialias: false,
        view: { lng: 139.7, lat: 35.7, z: 200_000, bearing: 0 },
      }}
      style={{ width: '100%', height: 320 }}
      aria-label="도쿄 주변"
      controls
    >
      <Status />
    </GlobeView>
    <GlobeView
      initialOptions={{
        antialias: false,
        view: { lng: 0, lat: 0, z: 20_000_000, bearing: 0 },
      }}
      style={{ width: '100%', height: 180 }}
      aria-label="전체 지도"
    />
  </GlobeDataProvider>
);
```

크기는 CSS로 지정합니다. `className`, `id`, `aria-label`, `onClick` 등은 각 캔버스에 전달됩니다.

`GlobeView`의 자식으로 작성된 부품 (예: `Status`) 은 해당 지도를 참조할 수 있습니다.
HTML 상에서는 캔버스의 바로 뒤에 나열됩니다. 지도와 범례를 한곳에 배치하고 싶다면, 둘을 모두 포함하는 `GlobeView`를 `section` 등으로 감싸세요.

## 지도를 조작합니다

`useGlobeSession()`은 가장 가까운 부모 `GlobeView`의 상태를 반환합니다.
`loading`은 초기화 중, `ready`는 `session.map`에서 지도를 조작할 수 있는 상태, `error`는 초기화 실패, `closed`는 해제된 상태입니다.
타일 로딩 완료 대기 시에는 지도의 `idle` 이벤트를 구독합니다.

`initialOptions`은 지도 생성 시의 설정입니다.
시점을 변경하려면 `map.setView(...)`를, 화질을 변경하려면 `map.setQuality(...)`를 사용합니다.
안티앨리어싱 등의 초기 설정을 변경하여 지도를 다시 만들 경우, `GlobeView`에 다른 `key`를 지정합니다.

지도 밖의 툴바 등에서 조작하려면 `onMapChange`를 사용합니다.
인수는 지도가 준비되었을 때는 `GlobeMap`, 해제할 때는 `null` 입니다.
지도의 폐기는 `GlobeView`가 수행합니다.

## 지점의 업데이트를 받습니다

`usePointState`는 해당 `GlobeView`에 표시된 지점 중 지정된 항목의 변경 사항을 구독합니다. 두 화면에서 다른 시점을 재생하는 경우, 각 시점의 위치와 속성을 반환합니다.
`height`를 지정하면 해당 뷰에서 선택된 지형과 보간을 반영한 높이도 함께 가져올 수 있습니다.
다음 구성 요소를 `GlobeView`의 자식으로 배치하면, 해당 지도의 `vehicles` 소스에서 `bus` 이름이 표시됩니다.
위치만 변경되어도 이름 표시는 다시 렌더링되지 않습니다. 소스의 ID는 Provider가 전달하는 데이터 내에서 고유합니다.

```tsx
import { usePointState } from 'globe-map/react';

const BusName = () => {
  const point = usePointState('vehicles', 'bus', ['attributes']);
  if (point.status === 'error') return <p>{String(point.error)}</p>;
  if (point.status === 'unprepared') return <p>소스를 기다리고 있습니다.</p>;
  if (!point.snapshot) return <p>차량은 등록되지 않았습니다.</p>;
  return (
    <output>{String(point.snapshot.attributes?.name ?? '이름이 설정되지 않았습니다.')}</output>
  );
};
```

`useGlobeData()`는 준비가 완료되면 가장 가까운 Provider의 `GlobeData`를 반환합니다. 해당 `addSource`를 통해 `points` 또는 `vector` 소스를 추가하면 구독이 시작됩니다.
대상 소스가 존재하는 동안 `status`는 `ready`가 되며, 지점이 등록되지 않은 경우 `snapshot`은 `undefined` 입니다 [(지점을 등록합니다)](./points-and-icons.md).

등록된 차량에 외부에서 전달된 업데이트를 반영하려면 `usePointSourceEffect`를 사용합니다.
Provider 직하부에 수신 구성 요소를 하나 배치하면 여러 뷰에 한 번의 입력이 도달합니다. 다음 예시의 `subscribe`는 앱이 제공하는 수신 함수입니다.
구독을 시작할 때 해제 함수를 반환하며, 구독 중 업데이트를 하나씩 받으면 매번 `receive`를 호출합니다.

```tsx
import type { PointUpdate } from 'globe-map';
import { usePointSourceEffect } from 'globe-map/react';

type Subscribe = (receive: (update: PointUpdate) => void) => () => void;

const VehicleFeed = ({ subscribe }: { subscribe: Subscribe }) => {
  usePointSourceEffect(
    'vehicles',
    (commands) =>
      subscribe((update) => {
        commands.updateMany([update]);
      }),
    [subscribe]
  );
  return null;
};
```

마지막 인수는 변경되었을 때 다시 수신하고 싶은 값을 나열합니다.
의존 값의 변경, 소스의 삭제, 언마운트 중 어느 경우든 수신은 해제됩니다.
해제 후 오래된 `commands`로 업데이트를 시도했을 때의 반환값은 `false` 입니다.
같은 ID의 소스를 다시 생성하면 새로운 소스로부터 구독이 시작됩니다.

## 서버에서 렌더링합니다

서버에서 생성된 HTML 에는 캔버스와 `loading` 상태의 자식 컴포넌트가 포함됩니다.
WebGL와 Wasm의 초기화는 브라우저가이 HTML을 로드한 이후에 수행됩니다.
브라우저의 뒤로가기/앞으로가기 캐시에 페이지가 저장된 경우, 복원 후에도 동일한 지도를 사용할 수 있습니다 [React의 hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot).
