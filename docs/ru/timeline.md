# Работа с временной шкалой (экспериментальная функция)

> Эта функция пока находится в стадии экспериментов. API может быть изменён без предварительного уведомления.

Временная шкала позволяет отслеживать последнюю позицию географических объектов или воспроизводить перемещения, выбирая прошлые моменты времени. Загрузку, отображение и уведомление об изменениях истории осуществляет провайдер. Даже при переключении места хранения истории, операции воспроизведения из приложения остаются одинаковыми.

## Выбор места хранения истории

Даже если разделять `GlobeData` для управления географическими данными, `PointView` для управления отображением географических объектов остаётся независимым для каждой карты. Открывая одну и ту же историю на двух картах, на одной можно отслеживать последнюю позицию, а на другой — исследовать прошлые наблюдения.

```text
Отображение по карте PointTimelineDisplay
└─ Общие операции для провайдеров PointTimelineProvider
   ├─ Встроенная реализация в памяти
   ├─ Стандартный адаптер
   │  └─ Передача внешних записей на TypeScript PointTimelineSource
   └─ Внешний провайдер, реализующий обработку отображения самостоятельно
```

| Место и способ записи наблюдений | Выбранная реализация |
| --- | --- |
| Приложение регистрирует наблюдения локально в одном пакете | Подтверждённая история в памяти `PointHistory` |
| Приложение записывает наблюдения, принимая их в реальном времени | История в памяти в режиме реального времени `PointLiveHistory` |
| Сервер самостоятельно записывает данные, а приложение запрашивает только необходимые для отображения | `PointTimelineSource` и стандартный адаптер |
| Самостоятельно выполняет декодирование и интерполяцию в соответствии с форматом распространения | Внешние провайдеры, напрямую реализующие `PointTimelineProvider` |

Встроенная реализация оценивает историю в памяти WebAssembly (WASM). Если внешние данные можно передать как значения TypeScript, стандартный адаптер может делегировать передачу и освобождение памяти в WASM. Приложению не нужно знать, когда внешний источник записывает наблюдения.

[Демо-таймлайн](../../examples/timeline/) запускается путем выполнения `npm run dev --workspace=examples/timeline` в корне репозитория. Карта слева отображает последнюю позицию, карта справа — позицию воспроизведения. Внешние источники данных работают в качестве эмуляционного сервера внутри Web Worker браузера.

## Отображение позиции в указанный момент времени

Используется карта, созданная с помощью [размещения маркера в точке](./points-and-icons.md#как-установить-маркер-в-точке), и источник `points`. Указывайте дату и время в формате Unix-времени UTC (всемирное координированное время) в миллисекундах. Сначала создадим историю перемещения точки, которая находилась на 16° западной долготы в полдень, а через 10 секунд — на 16° восточной долготы.

```ts
const startUtc = Date.UTC(2026, 0, 1, 12);
const endUtc = startUtc + 10_000;
const observations = [-16, 16].map((lng, index) => ({
  kind: 'sample' as const, id: 'vehicle', utcTimeMs: startUtc + index * 10_000,
  endUtcTimeMs: null, segment: 'trip',
  point: { id: 'vehicle', lng, lat: 0, z: 0, attributes: {} },
}));
const track = data.createPointHistory(observations);
const pointView = map.getPointView(points);
const options = { interpolation: { maxGapMs: 10_000 } };
let display = pointView.createTimelineDisplay(track, options);
const showTime = (utcTimeMs: number) => display.seek(utcTimeMs);

const slider = document.createElement('input');
slider.type = 'range';
slider.min = '0';
slider.max = '10000';
slider.step = '1';
slider.value = '5000';
slider.setAttribute('aria-label', 'Время, прошедшее с начала (в миллисекундах)');
slider.oninput = () => showTime(startUtc + Number(slider.value));
canvas.after(slider);
showTime(startUtc + Number(slider.value));
```

Первоначальное отображение начинается в 12:00:05. Стрелка появляется при долготе 0° и перемещается влево-вправо при движении ползунка. `maxGapMs` — это максимальный интервал наблюдений, который приложение допускает для интерполяции. В этом примере связываются два наблюдения, принадлежащие одному и тому же сегменту `'trip'`. В обычных примерах при отсутствии интерполяции отображается значение предыдущего наблюдения.

При загрузке разбитых файлов начните импорт с помощью `data.beginPointHistory()` и передавайте каждую часть в `append()`. Метод `finish()` возвращает подтверждённую историю.

## Переключение на внешнюю историю с помощью того же ползунка

Пример возврата предыдущих двух записей асинхронно вместо источника данных. Реализованы поиск по времени и чтение, которые передаются стандартному адаптеру через `data.createPointTimelineProvider()`. Для текущей позиции используется список оцененных точек, а для отображения прошлого — записи наблюдений, включающие позиции до и после позиции воспроизведения.

```ts
import type { PointTimelineSource } from 'globe-map';

const source: PointTimelineSource = {
  getRange: async () => ({ startUtcTimeMs: startUtc, endUtcTimeMs: endUtc }),
  getLatestTime: async () => endUtc,
  getAdjacentRecordTime: async (time, direction) => {
    const times = [startUtc, endUtc];
    return direction === 'next'
      ? times.find(t => t > time) ?? null
      : times.reverse().find(t => t < time) ?? null;
  },
  read: async ({ time, interest }, signal) => {
    signal.throwIfAborted();
    if (time === null) {
      return {
        kind: 'snapshot', utcTimeMs: endUtc, status: 'ready',
        rows: [{
          point: observations[1].point,
          record: { id: 'vehicle', lifetime: 1,
            observedUtcTimeMs: endUtc, interpolation: null },
        }],
      };
    }
    if (time < startUtc || time > endUtc || interest.time.kind !== 'range') {
      return { kind: 'snapshot', utcTimeMs: time, status: 'out-of-range', rows: [] };
    }
    return {
      kind: 'window', clock: 'event', generation: 1, records: observations,
      range: {
        startUtcTimeMs: Math.max(startUtc, interest.time.startUtcTimeMs),
        endUtcTimeMs: Math.min(endUtc, interest.time.endUtcTimeMs),
      },
    };
  },
};
const remote = data.createPointTimelineProvider(source, { windowMs: 10_000 });
display.release();
display = pointView.createTimelineDisplay(remote, options);
display.subscribe(state => {
  console.log(state.status, state.requestedTime, state.displayedTime);
  if (state.status === 'error') console.error(state.error);
});
showTime(startUtc + Number(slider.value));
```

Слайдер указывает на одно и то же время, и после завершения получения в том же месте появляется стрелка. Переключение происходит за счет истории, используемой для отображения. Процесс копирования записей между местами сохранения не включен. Вызов `display.followLatest()` следует за последним значением истории. Движение слайдера возвращает отображение к указанному времени.

`seek()` возвращает состояние на месте. Для истории в памяти и уже полученных интервалов оценка также завершается на месте. Если требуется получение извне, используйте `subscribe()` для получения уведомления. Вызов возвращаемой функции останавливает уведомления.

| Состояние | Операции экрана и приложения |
| --- | --- |
| `ready` | Отображение подтверждено. `count` — количество точек, `expiredCount` — количество истёкших. С помощью `getSelected(id)` можно проверить координаты, высоту, исходное время наблюдения и времена обоих концов, использованные для интерполяции. |
| `pending` | Во время загрузки сохраняется предыдущее отображение. `requestedTime` — это запрошенное время, которое равно `null` при последовательном обновлении. `displayedTime` — это текущее отображаемое время. |
| `empty` | Не найдено точек, соответствующих указанным условиям. |
| `gap` | В записи есть пропуски. Интерполяция не выполняется через пропуски. |
| `out-of-range` | Указанное время находится за пределами диапазона записи. |
| `error` | Из-за неудачи при получении или проверке ввода сохраняется предыдущее отображение. Проверьте `error` и попробуйте снова с помощью `refresh()`. |

## Кнопка воспроизведения и деления шкалы времени

Метод `createTimelineCalculation()` вычисляет позицию воспроизведения. При нажатии кнопки воспроизведение начинается с текущей позиции с ускорением в 2 раза до последнего наблюдения, повторное нажатие запускает воспроизведение с начала. Запрос кадров и обновление ползунка — это задача приложения. В этом примере при получении данных не накладывается следующий скролл, а после завершения получения позиция перемещается в соответствии с прошедшим временем.

```ts
import { createTimelineCalculation, createTimelineMarksCalculation } from 'globe-map';

const playback = createTimelineCalculation(data.heightGrids);
const play = document.createElement('button');
play.textContent = 'Воспроизвести на скорости 2×';
slider.after(play);
let frame = 0;
play.onclick = () => {
  cancelAnimationFrame(frame);
  const anchor = playback.start(startUtc, endUtc, startUtc + Number(slider.value));
  let clock: number | undefined;
  const tick = (now: number) => {
    clock ??= now;
    const { status } = display.getState();
    if (status === 'error') return;
    if (status !== 'pending') {
      const next = playback.advance(anchor.utcTimeMs, clock, now, 2, endUtc);
      slider.value = String(next.utcTimeMs - startUtc);
      showTime(next.utcTimeMs);
      if (!next.playing) return;
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
};
slider.addEventListener('input', () => cancelAnimationFrame(frame));
window.addEventListener('pagehide', () => cancelAnimationFrame(frame));

const marks = createTimelineMarksCalculation(data.heightGrids);
marks.prepare(startUtc, endUtc, 360, [
  { value: startUtc, label: '12:00:00' },
  { value: endUtc, label: '12:00:10' },
], 'Выбрано');
console.table(marks.layout(startUtc + 5000));
marks.release();
```

В примере шкалы на временной оси шириной 360 CSS пикселей размещаются подписи для обоих концов и выбранного момента времени. Возвращаемое значение `layout()` содержит время, ширину и расположение каждой подписи. Текст подписей и способ их отрисовки определяются приложением.

## Поиск времени записи до и после

Если искать следующую запись с позиции через 5 секунд после начала, слайдер продвинется до 10 секунд, где находится вторая запись наблюдения. Поскольку внешний поиск может занимать время, результат принимаем с помощью `await`.

```ts
const nextTime = await display.getAdjacentRecordTime(startUtc + 5000, 'next');
if (nextTime !== null) {
  slider.value = String(nextTime - startUtc);
  showTime(nextTime);
}
```

Направление поиска можно выбрать из `'previous'` и `'next'`. Записи, совпадающие с указанным временем, пропускаются, а когда кандидатов больше нет, возвращается `null`. `getRange()` показывает диапазон всего сохраняемого истории, а `getLatestTime()` — время последнего наблюдения. Если срок действия наблюдения истекает позже последней записи, границы обоих будут различаться.

Для одновременного поиска по нескольким местам сохранения передайте в `combinePointTimelines([left, right])` отображение каждой карты. Из каждого набора истории можно определить самый свежий момент времени, моменты времени до и после, а также охватывающий диапазон. Одних только границ диапазона недостаточно, чтобы выявить пропуски в записи или общие для всей истории интервалы.

Для одновременного поиска истории и запланированных данных используйте `data.createRecordTimeQuery()`. Передайте в `data.createRecordTimeSchedule()` список дат и времени или начальные/конечные значения и интервал, а затем выполните поиск вместе с историей, вернув значение `{ kind: 'schedule', schedule }`. `range` — это диапазон записи, `latestTime` — последнее время, `resolveRange` — диапазон отображения, включающий выбранное время, а `coverageBins` — операция для исследования распределения записей, разделённых на интервалы заданной ширины. После завершения вызовите `release()` как для поиска, так и для запланированных данных. [Поиск времени записи](../../globe-map/src/record-time-types.ts)

## Проверка поступивших позже наблюдений

`receivedUtcTimeMs` задаёт время получения, а `eventUtcTimeMs` — время наблюдения. Режим `clock: 'event'` позволяет обращаться к опоздавшим наблюдениям по их исходному времени. В примере наблюдение, сделанное на отметке 5 секунд, поступает на отметке 11 секунд. При создании нового отображения временной шкалы предыдущее отображение для того же вида закрывается автоматически.

```ts
cancelAnimationFrame(frame);
const budget = data.createPointLiveHistoryBudget(1024 * 1024);
const live = data.createPointLiveHistory({ clock: 'event', retentionMs: 60_000 }, budget);
const receive = (eventMs: number, receiptMs: number, lng: number) => {
  live.accept({
    eventUtcTimeMs: startUtc + eventMs, receivedUtcTimeMs: startUtc + receiptMs,
    points: [{ id: 'vehicle', lng, lat: 0, z: 0, attributes: {},
      observedUtcTimeMs: startUtc + eventMs }],
  });
};
receive(0, 0, -16);
receive(10_000, 10_000, 16);
display = pointView.createTimelineDisplay(live, options);
display.seek(startUtc + 2500);
console.log(display.getSelected('vehicle')?.point.lng);
receive(5000, 11_000, -3);
console.log(display.getSelected('vehicle')?.point.lng);
console.log(await display.getAdjacentRecordTime(startUtc + 2500, 'next'));
display.followLatest();
```

Долгота в момент 2.5 секунды меняется с 8° западной долготы на 9.5° западной долготы, а следующая запись меняется с 10 секунд на 5 секунд. Последнее наблюдение остаётся на 10 секундах. При получении уведомлений о добавлении или исправлении записи отображение для указанного момента времени переоценивается в том же моменте. Во время следования за последним значением последнее значение перечитывается.

Чтобы зафиксировать наблюдаемые результаты, отображаемые в данный момент, вызовите `display.pin()` после завершения получения. Во время фиксации, если придет уведомление об изменении, `display.getState().stale` станет `true`. Чтобы отразить изменения, снимите фиксацию с помощью `display.unpin()`.

`accept()` принимает все точки за данный момент. Если приходят только различия (добавления, обновления, удаления), используйте `acceptBatch()`. Период хранения и верхний предел памяти можно выбрать в приложении. Если вы хотите искать по времени получения, укажите `clock: 'arrival'`. Даже во время остановки записи новые значения могут изменяться.

### Завершить воспроизведение

`pointView.followSource()` закрывает отображение истории и возвращает карту к исходному источнику `points`. Для закрытия только отображения используйте `display.release()`. Оба метода завершают подписку на это отображение и получение незавершенных данных. Общие истории следует освобождать после того, как последний пользователь завершит их использование.

```ts
cancelAnimationFrame(frame);
play.remove();
slider.remove();
pointView.followSource();
playback.release();
track.release();
live.release();
budget.release();
```

## Создание внешнего провайдера на TypeScript

### Подключение к поставщику данных

Начиная с этого момента, мы используем независимый пример с [клиентом демонстрации](../../examples/timeline/providers/server-client.ts). Поместите следующую функцию в `examples/timeline/providers/source.ts`. Если вы используете свой источник данных, замените адрес назначения для каждого метода. Передайте `signal` в процесс сетевых запросов, чтобы можно было прервать их при необходимости.

```ts
import type { PointTimelineSource } from 'globe-map';
import type { DemoServerClient } from './server-client.ts';

export const createSource = (client: DemoServerClient): PointTimelineSource => ({
  getRange: async signal => await client.getRange(signal),
  getLatestTime: async signal => await client.getLatestTime(signal),
  getAdjacentRecordTime: async (time, direction, signal) =>
    await client.getAdjacentRecordTime(time, direction, signal),
  read: async (request, signal) => await client.read(request, signal),
});
```

Подключите это следующим образом из приложения, где уже подготовлены карта и источник географических объектов. Начало интервала для проверки задержки в демонстрации — 0 миллисекунд. Чтобы увидеть положение точек на отметке 2,5 секунды, переместите карту к участку, который виден при запуске демонстрации.

```ts
import { createClient } from './providers/server-client.ts';
import { createSource } from './providers/source.ts';

const client = createClient();
const reader = createSource(client);
const provider = data.createPointTimelineProvider(reader, {
  windowMs: 10_000, maxBytes: 1024 * 1024,
});
const past = map.getPointView(points).createTimelineDisplay(provider, {
  interpolation: { maxGapMs: 10_000 },
});
past.seek(2500);
```

### Выберите формат для результатов чтения

`read()` возвращает одно из следующего для одного запроса. Если `request.time` равен `null`, то это последняя доступная версия. `request.interest` указывает область и временной интервал, а `request.options` определяет условия отображения, такие как интерполяция и срок действия.

| Формат | Что возвращает поставщик данных | Варианты в демо |
| --- | --- | --- |
| `PointTimelineSnapshot` | Все точки и данные наблюдений, оцененные для указанного времени и области. Каждый ID включается только один раз. | External / Snapshot |
| `PointTimelineWindow` | Записи наблюдений, которые можно восстановить для непрерывного интервала, содержащего указанное время. Стандартный адаптер использует WASM для интерполяции. | External / Window |

При возврате списка точек решение о применении интерполяции или истечении срока действия принимается на стороне источника данных. Даже если результат не содержит точек, различайте `empty`, `gap` и `out-of-range`. В случае неудачи соединения выбрасывается исключение.

Для непрерывного воспроизведения лучше подходит получение данных по интервалам. `windowMs` — это временной диапазон, который предзагружается вокруг позиции воспроизведения. Возвращаемый интервал должен укладываться в запрашиваемый диапазон и разбиваться на границы отсутствия записей или смены эталона времени (`clock`) и поколения записи (`generation`). Для отслеживания последней позиции возвращайте список точек.

Для точек, существовавших в начале интервала, включите предшествующее наблюдение, а также точки без отметки времени. Сохраните удаления внутри интервала, порядок наблюдений с одинаковым временем и ближайшее наблюдение после интервала, необходимое для интерполяции на его конце. Если точку удалили и зарегистрировали повторно, укажите в `lifetimes`, к какой по счёту регистрации относится первое передаваемое наблюдение. По умолчанию отсчёт начинается с 1. Сохраните исходные значения `segment`, обозначающего непрерывность движения, срока действия наблюдения, времени публикации и способа интерполяции.

Стандартный адаптер хранит только один интервал для каждого вида. Если история превышает лимит `maxBytes`, интервал освобождается после отрисовки. С помощью `past.getCacheStats()` можно проверить количество запросов, количество повторных использований, объем хранимых данных и общий объем памяти WASM.

### Добавить уведомление об обновлении

После создания `reader` в примере подключения добавьте следующий код и передайте `updating` в качестве первого аргумента в `createPointTimelineProvider()`. Реализация [демо](../../examples/timeline/providers/demo-source.ts) также принимает уведомления таким же образом.

```ts
import type { PointTimelineSource } from 'globe-map';

const updating: PointTimelineSource = {
  ...reader,
  subscribe: (interest, listener) => client.subscribe(interest, listener),
  subscribeIndex: listener => client.subscribeIndex(listener),
};
```

Метод `subscribe()` должен вызываться до первого чтения. Источник данных должен вызывать `listener()` только после того, как записи станут доступными для чтения после изменений. Возвращаемое значение `setInterest()` позволяет изменить условия подписки, а `release()` — отменить подписку. Это также позволяет получать уведомления при повторном подключении и захватывать изменения, произошедшие во время разрыва соединения. Для источников данных, не отправляющих уведомления, можно вызвать `past.refresh()` из приложения.

Если изменились только текущее время или диапазон записи за пределами карты, вы можете сообщить об изменении результатов поиска с помощью любого `subscribeIndex()`. Приложение может подписаться только на это уведомление через `past.subscribeIndex?.(listener)`.

### Выберите обновления, связанные с картой

Тайл — это прямоугольный участок земной поверхности, ограниченный параллелями и меридианами. Функция `getTimelineTiles()` учитывает наклон и поворот камеры и выбирает тайлы, которые с запасом покрывают видимую часть поверхности. Добавьте следующий код после создания `past` в примере подключения.

```ts
import { getTimelineTiles } from 'globe-map';

import { flightId } from './server/simulator.ts';

const updateArea = () => {
  const tiles = getTimelineTiles(map, { maxTiles: 64 });
  past.setInterest({ tiles, trackedIds: [flightId] });
};
updateArea();
const offView = map.on('viewchange', updateArea);
const offIdle = map.on('idle', updateArea);
```

Самолеты, видимые за горизонтом, отслеживаются путем указания их ID в `trackedIds`. Если невозможно безопасно ограничить область, можно подписаться на все данные по умолчанию. При изменении области запрашивается новый список, поэтому отображаются и неподвижные точки.

Сервер уведомляет об изменениях, влияющих на подписанные тайлы и временные интервалы. Уведомление отправляется, если точка выходит за пределы области или если путь пересекает область, даже если оба конца находятся вне её. При исправлении или удалении проверяется путь до и после изменений. [Пример выбора получателя](../../examples/timeline/server/subscriptions.ts)

При завершении работы остановите наблюдение за картой с помощью `offView()` и `offIdle()`, а для закрытия отображения вызовите `past.release()`. Если отображение, использующее клиент связи, больше не требуется, вызовите `client.release()`.

### Обработку отображения также необходимо реализовать самостоятельно

[Реализация External / Custom](../../examples/timeline/providers/demo-provider.ts) напрямую реализует `PointTimelineProvider`. С помощью `createDisplay(target)` для каждой карты создаётся `PointTimelineRenderer`, который берёт на себя управление поиском по времени, получением данных, подпиской, а также необходимым валидированием и кэшированием.

Метод `render(request, signal)` передаёт результат в целевой элемент `target` один раз, используя полученный запрос как есть. Для уже оцененного списка используйте `target.snapshot()`, а для подтверждённой истории — `target.history()`. Если нужно передать выбранный результат из истории в процессе получения, используйте `target.latest()` для последнего значения и `target.evaluation()` для оценки в указанное время. [Публичный интерфейс](../../globe-map/src/point-timeline-types.ts) · [Отображение истории в процессе получения](../../globe-map/src/point-live-projection-types.ts)

Целевой элемент для отрисовки принадлежит виду. История и результаты выбора, созданные на WASM, ограничены только теми, которые были созданы с помощью того же `GlobeData`. Целевой элемент может временно использовать результаты только во время синхронных вызовов. Самостоятельно созданные временные история и результаты выбора следует освобождать с помощью `finally`, а при закрытии отображения завершайте подписку и коммуникацию через `release()` рендерера.
