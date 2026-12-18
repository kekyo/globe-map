# Обзор публичного API

Если вы создаёте свою первую карту, в руководстве вы научитесь выводить глобус и добавлять на карту метки и линии. Если карта у вас уже есть, найдите нужное действие в таблице. [Пошаговое руководство](./tutorial.md)

## Связь между данными и отображением

В `GlobeData`, возвращаемый функцией `createGlobeData()`, регистрируются источники распространения тайлов карты и координаты точек как «источники». `GlobeMap`, возвращаемый функцией `data.createGlobeMap(canvas, options)`, представляет собой «вид», соответствующий одному холсту. Добавление «слоев» к виду определяет, как и какие источники будут отображаться. Один и тот же источник можно отображать как линии в одном виде и как закрашенные области в другом.

| Что нужно сделать | API для вызова | Как использовать |
| --- | --- | --- |
| Узнать состав слоёв до открытия карты | `readMvtMetadata` | [Векторные тайлы](./sources-and-layers.md) |
| Загрузить высоты для текущей области | `map.createTerrainProvider` | [Рельеф](./terrain-and-heights.md) |
| Импортировать объекты GeoJSON | `convertGeoJson`, `source.replaceGeometry` | [Векторы](./vector-layers.md) |
| Отфильтровать объекты и соединить линии | `setFeatureFilter`, `getDisplayedFeatureIds`, `getJoinedLines` | [Векторные тайлы](./sources-and-layers.md) |
| Выбрать значки и подписи | `map.setSymbolLayout`, `map.pickSymbol` | [Точки и значки](./points-and-icons.md) |
| Изменить высоту и цвет зданий | `setBuildingMode`, `getBuildingScale`, `setBuildingHighlight` | [Векторные тайлы](./sources-and-layers.md) |
| Измерить число вызовов отрисовки и время GPU | `view.startGpuMeasurement`, `view.resources` | [Отрисовка](./rendering.md) |
| Отображение источников наложения тайлов карты | `data.addSource`, `map.addLayer`, `map.getAttributions` | [Источники и слои](./sources-and-layers.md) |
| Обновление координат и атрибутов точки, а также изменение её иконки | Методы `updateMany`, `observePoint` источника точек и `setFeatureStyles` слоя иконок | [Точки и иконки](./points-and-icons.md) |
| Отрисовка дорог и зданий, чтение атрибутов при клике | Методы `replaceFeatures` векторного источника, `pickExtrusion` слоя и `pickBuilding` тайловой карты | [Свои географические объекты](./vector-layers.md) · [Географические объекты в распространённых тайлах](./sources-and-layers.md#просмотр-атрибутов-загруженных-объектов) |
| Перемещение точки обзора и привязка её к координатам на экране | `map.setView`, `map.project`, `map.unproject`, `map.pickSurface` | [Точка обзора и управление](./view-and-controls.md) |
| Плавное изменение положения или внешнего вида | Параметр `interpolation` в обновляемом значении и метод `getPointState` источника точек | [Интерполяция](./interpolation.md) |
| Чтение высоты для придания поверхности и точкам высоты | `heightGridSamplesFromRows`, `data.heightGrids`, `data.registerTerrain`, `map.setHeightScene` | [Рельеф и высота](./terrain-and-heights.md) |
| Запись наблюдений для отображения состояния в заданный момент времени | `data.createPointHistory`, `data.createPointLiveHistory`, `map.getPointView`, `data.createRecordTimeQuery` | [История и временная шкала](./timeline.md) |
| Выбор источника света, звездного неба и качества изображения | `map.setLighting`, `map.setStars`, `map.setQuality`, `map.getRenderingInfo` | [Настройки отрисовки и измерений](./rendering.md) |

Зарегистрированные источники можно перечислить с помощью `data.getSources()`, а если известен ID, то получить их можно через `data.getSource(id)`. Метод `map.getLayers()` возвращает слои этого вида снизу вверх, а `map.getLayer(id)` возвращает один слой. При закрытии карты вызывайте `map.release()`, а когда все общие виды будут использованы, освобождайте данные с помощью `data.release()`.

## Получать изменения экрана

Подпишитесь на события с помощью `map.on(eventName, listener)`. Используйте `viewchange` для синхронизации интерфейса с видом, `render` для обработки каждого кадра и `idle` для выполнения действий после завершения запросов для видимой области. Событие `error` сообщает об ошибках, например при загрузке тайлов. События `contextlost` и `contextrestored` сообщают о потере и восстановлении контекста WebGL.

Изменение списка слоев можно получить через `layerschange`. В поле авторства отображается текущее значение `map.getAttributions()`, и при получении события `attributionschange` значение перезагружается. Это событие срабатывает, когда меняется авторство отображаемых данных, например, при переключении слоев или загрузке конфигурации тайлов (TileJSON). Изменение источника общих данных принимается через `data.on('sourceschange', ...)`. Вызов возвращенной функцией `on` отменяет подписку.

`observeLayers()` и `observeAttributions()` возвращают `getSnapshot()` для чтения текущего значения и `subscribe()` для подписки на изменения. Следующий пример сначала отображает список слоев один раз и обновляет его только при изменении порядка или структуры.

```ts
const layers = map.observeLayers();
const showLayers = () => console.log(layers.getSnapshot().map(layer => layer.id));
showLayers();
const stop = layers.subscribe(showLayers);
// Вызывайте stop() при закрытии списка.
```

## Целевой импорт

| Целевой импорт | Основные публичные API |
| --- | --- |
| `globe-map` | Функции для создания географических данных `createGlobeData`, работающие с высотными сетками и временем воспроизведения, а также TypeScript-типы, такие как `GlobeMap` и `PointInput`. [Публичные определения](../../globe-map/src/index.ts) |
| `globe-map/controls` | `attachPointerControls` включает перетаскивание, управление колёсиком и сенсорные жесты. Поле `touch` в `PointerControlsOptions` задаёт прокрутку страницы, порог поворота и обработчик касаний. [Управление указателем](./view-and-controls.md#управление-с-помощью-указателя) |
| `globe-map/react` | Используя `GlobeDataProvider`, `GlobeView` и хуки, можно разделять данные и управлять картой из компонентов React. [Отображение карты в React](./react.md) |
| `globe-map/benchmark` | С помощью `createBenchmark` можно воспроизвести одинаковые условия отрисовки. Для измерения собственной карты приложения используйте `createObservedGlobeData`. [Измерение отрисовки](./rendering.md#измерение-производительности-отрисовки-в-одинаковых-условиях) |
