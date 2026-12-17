# Отображение карты с помощью React

В React-приложениях загружаются два компонента из `globe-map/react`. `GlobeDataProvider` передаёт географические данные дочерним элементам, а `GlobeView` создаёт один холст для отрисовки этих данных. Примеры в этой главе можно протестировать, добавив библиотеку в приложение, использующее React и React DOM, с помощью команды `npm install globe-map`.

## Размещение карты на странице

Этот компонент выводит на страницу глобус с центром в районе Японии. `GlobeDataProvider` подготавливает данные, а `controls` включает перетаскивание, управление колёсиком и сенсорные жесты. Высоту задаёт CSS.

```tsx
import { GlobeDataProvider, GlobeView } from 'globe-map/react';

export const MapPanel = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{ view: { lng: 137, lat: 35, z: 12_000_000, bearing: 0 }, antialias: false }}
      style={{ width: '100%', height: 320 }}
      aria-label="Глобус в районе Японии"
      controls
    />
  </GlobeDataProvider>
);
```

Если убрать `controls` или указать `false`, карту можно только просматривать. С `controls={true}` один палец перемещает карту. Чтобы прокручивать страницу по вертикали одним пальцем над картой, замените `controls` в примере выше следующим свойством.

```tsx
controls={{ touch: { mode: 'cooperative', rotate: false } }}
```

Теперь двумя пальцами можно перемещать карту и менять масштаб. Поворот и наклон отключены. Для выбора точки касанием передайте функцию в `touch.onTap`. Компонент `GlobeView` принимает [те же параметры, что и `attachPointerControls`](./view-and-controls.md#сенсорные-жесты).

## Подготовка данных и наложение на карту

Для отображения дорог и названий мест необходимо зарегистрировать источник распространения данных карты как «источник» и указать метод отрисовки как «слой» в виде. Ниже приведен пример одного экрана, использующего растровые тайлы OpenStreetMap. В HTML приложения размещите `<div id="root"></div>`, а в `main.tsx`, выполняемом в браузере, напишите следующий код.

Вызов `useGlobeSession()` в качестве дочернего компонента `GlobeView` позволяет получить карту этого вида. В данном примере `CreditLinks` подписывается на `map.observeAttributions()` и обновляет ссылки и текст в соответствии с источниками отображаемых слоёв. [useSyncExternalStore React](https://react.dev/reference/react/useSyncExternalStore)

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
        aria-label="Карта окрестностей вокзала"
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

Передайте компоненту Provider данные с зарегистрированными источниками через `value={data}`. Когда `onMapChange` получит готовую карту, добавьте слои, чтобы началась загрузка тайлов для видимой области. Если приложение создало `data`, оно должно освободить данные после закрытия всех использующих их представлений. Если опустить `value`, как в первом примере, это сделает Provider. [Тайлы и указание авторства](./sources-and-layers.md) · [createRoot в React](https://react.dev/reference/react-dom/client/createRoot)

## Разместить две карты на одной странице

При размещении двух видов под одним Provider можно выбрать разные перспективы и слои, сохраняя общий источник данных. В приведённом выше примере, если отображать один и тот же тайл в обоих видах, добавьте слой, ссылающийся на тот же `osm`, в `onMapChange` каждого вида. Если нужно разделить и географические данные, оберните каждый вид в отдельный Provider.

В следующем примере рядом расположены глобус с видом на Токио и общий план.

`GlobeView` определён в `globe-map/react`, поэтому импортируйте и используйте его.
Для карты Токио задано свойство `controls`, поэтому камерой можно управлять перетаскиванием, колёсиком и сенсорными жестами.
Поворот колесика мыши над общей картой вызывает прокрутку страницы. `controls` можно переключать даже во время отображения.

```tsx
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const Status = () => {
  const session = useGlobeSession();
  if (session.status === 'error') return <p>{String(session.error)}</p>;
  if (session.status === 'loading') return <p>Подготовка карты.</p>;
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
      aria-label="Окрестности Токио"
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
      aria-label="Общая карта"
    />
  </GlobeDataProvider>
);
```

Размер указывается через CSS. `className`, `id`, `aria-label`, `onClick` и другие атрибуты передаются каждому холсту.

Компоненты, написанные как дочерние элементы `GlobeView`, например `Status`, могут ссылаться на эту карту.
На HTML-странице холсты располагаются последовательно друг за другом. Если нужно объединить отображение карты и легенды, оберните содержащий их `GlobeView` в `section` или другой подходящий контейнер.

## Управление картой

`useGlobeSession()` возвращает состояние ближайшего родительского `GlobeView`.
`loading` означает процесс инициализации, `ready` — состояние, когда с помощью `session.map` можно управлять картой, `error` — неудача инициализации, `closed` — освобождение.
Для ожидания завершения загрузки тайлов подписывайтесь на событие `idle` карты.

`initialOptions` — это настройки при создании карты.
Для изменения точки обзора во время отображения используйте `map.setView(...)`, для изменения качества изображения — `map.setQuality(...)`.
При изменении начальных настроек, таких как сглаживание, и пересоздании карты, укажите другой `key` в `GlobeView`.

Для управления через инструменты вне карты используйте `onMapChange`.
Аргумент равен `GlobeMap`, когда карта готова, и `null`, когда она освобождается.
Удаление карты выполняется `GlobeView`.

## Получение обновлений местоположений

`usePointState` подписывается на изменения указанных пунктов среди отображаемых в данном `GlobeView`. При воспроизведении разных моментов времени на двух экранах возвращаются координаты и атрибуты для каждого момента времени.
При указании `height` можно получить высоту, отражающую выбранный рельеф и коррекцию для данного вида.
При размещении следующих компонентов в качестве дочерних элементов `GlobeView` можно отображать названия `bus` из источника `vehicles` этой карты.
Даже если меняется только положение, отображение имени не перерисовывается. ID источника уникален среди данных, передаваемых Provider.

```tsx
import { usePointState } from 'globe-map/react';

const BusName = () => {
  const point = usePointState('vehicles', 'bus', ['attributes']);
  if (point.status === 'error') return <p>{String(point.error)}</p>;
  if (point.status === 'unprepared') return <p>Ожидание источника.</p>;
  if (!point.snapshot) return <p>Транспортное средство не зарегистрировано.</p>;
  return (
    <output>{String(point.snapshot.attributes?.name ?? 'Имя не установлено')}</output>
  );
};
```

`useGlobeData()` возвращает `GlobeData` ближайшего Provider, как только он готов. Подписка начинается при добавлении источника `points` или `vector` через его `addSource`.
Пока существует целевой источник, `status` будет равен `ready`, а если точка не зарегистрирована, `snapshot` будет `undefined` [(для регистрации точки)](./points-and-icons.md).

Для отражения обновлений, полученных извне для зарегистрированных транспортных средств, используйте `usePointSourceEffect`.
Если разместить один компонент-провайдер непосредственно под Provider, ввод будет доставлен нескольким видам одновременно. В следующем примере `subscribe` — это функция-приемник, которую предоставляет приложение.
При начале подписки возвращается функция для отписки, а при каждом получении обновления во время подписки вызывается `receive`.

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

В последнем аргументе перечисляются значения, для которых требуется повторить прием при изменении.
Прием отменяется при изменении зависимых значений, удалении источника или демонтаже.
Если попытаться обновить после отписки с использованием старых `commands`, возвращаемое значение будет `false`.
При повторном создании источника с тем же ID прием начнется с новым источником.

## Отрисовка на сервере

HTML, генерируемый на сервере, содержит канвас и дочерние компоненты в состоянии `loading`.
Инициализация WebGL и Wasm происходит после того, как браузер подхватит этот HTML.
Если страница сохранена в кэше истории браузера (вперёд/назад), то после восстановления можно использовать ту же карту [React hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot).
