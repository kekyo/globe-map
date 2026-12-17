# Рельеф местности и высота точек

Регистрируйте сетку высот с помощью `data.registerTerrain(...)`, передавая её возвращаемое значение в `map.setTerrain(...)`, чтобы тайлы отрисовывались вдоль рельефа местности. Иконки точек можно разместить на высоте, измеренной от базовой плоскости, над поверхностью земли или на указанном расстоянии от поверхности земли.

## Создание холма с помощью сетки высот

Добавьте это в `main.ts`, где был выполнен «Размещение маркера в точке». В этом примере задаются высоты для пяти точек на север-юг и пять точек на запад-восток, создавая холм высотой 2 400 м в центре. Камера размещается к югу от холма для обзора поверхности земли под углом сверху-вбок. [Подготовка маркеров](./points-and-icons.md#как-установить-маркер-в-точке)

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

При отображении одного и того же холма в нескольких видах передайте одинаковую регистрацию в каждый `setTerrain(hill)`. После выбора последнего вида регистрацию можно освободить с помощью `hill.release()`. Выбранные виды продолжают ссылаться на высоту.

В `heightGridSamplesFromRows()` высоты располагаются построчно с севера на юг, а в каждой строке — с запада на восток. Если длины строк одинаковы, размер сетки определяется количеством строк и столбцов. Высота 0 м записывается как `0`, пропущенные значения — как `null`. При `sampleLocation: 'nodes'` внешние узлы сетки попадают на границы указанного диапазона.

`verticalReference` — это имя опорной поверхности для измерения высоты. Например, `'sphere'` относится к опорной сфере глобуса и является значением по умолчанию при создании карты. Перед передачей сетки приведите значения высоты к метрам в той же системе отсчета, что и карта.

## Размещение значков на поверхности рельефа

Белая линия, пересекающая холм, нарисована на поверхности земли, а нижний конец стрелки совмещен с высотой данной точки. Левая стрелка отображается на 3 300 м выше опорной поверхности, центральная — на поверхности земли вершины горы, правая — на 900 м выше поверхности земли данной точки.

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

![Белая линия следует по склону холма. Центральная стрелка касается линии вершины, а левая и правая стрелки находятся выше этой линии.](../../images/terrain-heights.png)

Первое значение в консоли — введенные 900 м, следующее значение — высота отображаемой позиции с добавлением высоты поверхности земли. `clamp-to-terrain` размещает объект на поверхности земли в процессе отрисовки независимо от введенного `z`. Можно проверить высоту поверхности земли в указанной точке с помощью `map.pickSurface`. Чтобы вернуть к исходной сфере, вызовите `map.setTerrain(null)`. [Проверить указанную точку](./view-and-controls.md#сведения-о-точке-по-щелчку)

## Загрузка высоты из тайла

Передайте в `map.createTerrainProvider(...)` границы покрытия и функцию загрузки тайлов. Когда камера перемещается, карта заново выбирает нужные тайлы и обновляет рельеф. В [примере OSM](../../examples/osm/mountain-terrain.ts) в первую очередь загружаются окрестности выбранной вершины. Каждый пиксель PNG в формате Terrarium хранит высоту. См. [описание данных высот на японском языке](../../examples/osm/data/README_ja.md).

В этом примере тайлы загружаются из `/terrain/` на том же сервере. `z` задаёт уровень масштаба, `x` — номер столбца с запада, `y` — номер строки с севера. В `minimumMeters` и `maximumMeters` укажите границы высот до внесения поправок с учётом ещё не загруженных участков.

```ts
const terrain = map.createTerrainProvider({
  sourceId: 'mountains',
  tilingScheme: 'web-mercator',
  tileSize: 256,
  sampleLocation: 'cell-centers',
  minZoom: 0,
  maxZoom: 8,
  bounds: { west: -180, east: 180, north: 85.05, south: -85.05 },
  minimumMeters: -12000,
  maximumMeters: 10000,
  verticalReference: 'sphere',
  encoding: 'terrarium',
  load: async ({ z, x, y }, signal) => {
    const response = await fetch(`/terrain/${z}/${x}/${y}.png`, { signal });
    if (response.status === 204 || response.status === 404) return null;
    if (!response.ok) throw new Error(`Elevation HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  },
});
const stop = terrain.observeState().subscribe(() => {
  const { loading, ready, noData, failed, error } = terrain.getState();
  console.log({ loading, ready, noData, failed, error });
});
```

Передайте в `fetch` параметр `signal`, полученный функцией `load`, чтобы карта могла отменить ненужные запросы. Если данных нет, верните `null`. При сбое запроса вызовите исключение. В `noData` входят и тайлы без единого пикселя с известной высотой.

После сетевой ошибки вызовите `terrain.retry()` для повторной загрузки текущей области. До её завершения карта использует имеющиеся высоты. Если сбой произошёл при передаче результата карте, повторная попытка использует тот же результат. Значение `terrain.getState().limited` равно `true`, если ограничения памяти или числа тайлов влияют на охват или разрешение.

Для `encoding` также допустимы `terrain-rgb`, `gsi-png` и `gsi-txt`. Если исходная система отсчёта высот `verticalReference` отличается от системы карты, укажите описанную ниже модель поправок, например `correction: { model, toReference: 'sphere' }`. В `toReference` задайте систему карты. Карта вносит поправки до заполнения краёв соседних тайлов.

Вызовите `stop()` для отключения уведомлений и `terrain.release()` для удаления рельефа. Выбор другого рельефа или закрытие карты тоже останавливает загрузку. Для ручного выбора тайлов используйте `map.getSurfaceTileRequests(...)`, а для учёта диапазона высот зарегистрированного рельефа — `map.getTerrainTileRequests(...)`.

В `data.heightGrids` доступны `createPng` для загрузки полученных PNG, `createTxt` и `createJson` для чтения текстовых или JSON-файлов с высотами. После приведения сеток к единому базису и сглаживания границ между соседними тайлами их можно передать в `registerTerrain` для отображения на карте. Для управления состоянием загрузки и повторных попыток на уровне каждого тайла используйте `createAcquisition` для хранения статуса загрузки и `map.updateTerrainAcquisition` для обновления необходимых тайлов. Обработка сетевых коммуникаций осуществляется приложением. [Открытая сетка](../../globe-map/src/height-grid-factory-types.ts)

Чтобы подготовить сетку перед созданием холста, передайте фабрику, созданную с помощью `createHeightGridFactory()`, в `createGlobeData({ heightGridFactory: factory })`. Если вы хотите освободить сетку для каждого блока работы в том же пространстве памяти, используйте `createHeightGridScope(factory)`.

## Наложение данных с разными высотными базисами

Если высота, которую представляет точка, отличается от опорной плоскости, на которой отрисовывается поверхность в виде, необходимо зарегистрировать коррекцию с помощью `data.registerHeightCorrection(...)`. Укажите опорную плоскость и идентификатор коррекции в `placement.reference` и `placement.correctionId` точки соответственно, а затем примените коррекцию к этому виду с помощью `map.setHeightCorrections([...])`. При использовании сетки для коррекции к разнице, зависящей от широты и долготы точки, добавляются значения в метрах.

Для коррекции также можно использовать `heightGridSamplesFromRows()`. При создании модели коррекции через `data.heightGrids.createModel(geometry)` передайте значения коррекции в той же форме в `writeRows(rows)` возвращаемого конструктора. Для моделей, имеющих точки сетки и в окружающей области, подготовьте каждую строку, включая указанную область вокруг (`halo`).

Для одновременного переключения опорной плоскости, рельефа и коррекций используйте `map.setHeightScene({ verticalReference, terrain, corrections })`. При проверке высоты отображения считывайте `position` только после того, как `status` в `map.getPointView(points).getPointHeight(id)` станет `'resolved'`. Для проверки значений и единиц исходных данных, а также опорной плоскости перед передачей их в карту используйте `validatePointHeight`, а для проверки совместимости единиц и возможности отображения — `evaluatePointHeight`. [Публикация высоты и расположения](../../globe-map/src/height.ts)
