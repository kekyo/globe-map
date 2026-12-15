# globe-map

Библиотека JavaScript для отображения трёхмерного глобуса в браузере

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/globe-map.svg)](https://www.npmjs.com/package/globe-map)

---

[English](./README.md) · [العربية](./README_ar.md) · [Español](./README_es.md) · [Français](./README_fr.md) · [हिन्दी](./README_hi.md) · [日本語](./README_ja.md) · [한국어](./README_ko.md) · [Português](./README_pt.md) · Русский · [简体中文](./README_zh-CN.md)

> Этот текст переведён с японского с помощью машинного перевода и может содержать ошибки. Исправления можно присылать в виде pull request.

## Что такое globe-map?

globe-map отображает в браузере интерактивный трёхмерный глобус. В вертикальной перспективной проекции (vertical near-sided perspective) камера находится над Землёй. Как и в Google Earth, можно смотреть на поверхность прямо сверху или под углом.

Чтобы встроить глобус в приложение, достаточно немного HTML и JavaScript. Мышью можно менять долготу и широту центра карты, масштабировать и вращать глобус. На поверхность можно наложить тайлы с изображениями, дороги, здания и значки.

Можно также отобразить готовую карту OpenStreetMap.

![Глобус с центром в Восточной Азии. Видны Японский архипелаг и острова Юго-Восточной Азии.](./images/openstreetmap-globe.png)

[Картографические данные © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

![Железнодорожные пути и улицы у станции Нагоя. Слева показаны растровые тайлы, справа — векторные.](./images/openstreetmap-raster-vector.png)

[Картографические данные © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

Библиотека упрощает типичные задачи геоинформационных систем (ГИС), например размещение значков в точках расположения объектов и отрисовку дорог и зданий. Можно записать перемещения точек на временной шкале и посмотреть, как выглядела карта в прошлом.

[Открыть демонстрационные примеры в браузере](https://kekyo.github.io/globe-map/)

Многие картографические библиотеки используют API с неизменяемыми объектами. Императивный API globe-map позволяет быстро обновлять отдельные элементы карты. Изменение координат, настройка цвета и других свойств, а также интерполяция значений для анимации требуют мало кода и вычислительных ресурсов.

### Возможности

- Библиотека использует JavaScript, WebGL2 и WebAssembly и работает в современных браузерах, включая Chromium и Firefox.
- В пакет npm входят объявления типов TypeScript. Для встраивания карты в веб-приложение достаточно нескольких строк кода.
- Рисуйте поверхность земли, дороги и здания на отдельных слоях и меняйте порядок и непрозрачность слоёв.
- Создавайте рельеф по данным о высотах, отображайте объёмные здания с учётом их высоты и получайте идентификатор здания по щелчку.
- Разворачивайте значки к экрану или размещайте их вдоль поверхности. Размещайте подписи вдоль дорог и морских маршрутов.
- Накладывайте на глобус растровые тайлы или рисуйте карту непосредственно по векторным тайлам.
- Перемещайте камеру перетаскиванием и с помощью колеса мыши. Определяйте долготу, широту и высоту точки поверхности под указателем.
- Записывайте перемещения точек на временной шкале и просматривайте их положения на выбранный момент времени (экспериментальная функция).
- Встраивайте карту в страницу React с помощью дополнительного компонента.

### Требования

- Браузер с поддержкой WebGL2 и WebAssembly. Подходит большинство современных браузеров.
- React можно не использовать. Компонент поддерживает React 18 и более поздние версии.

---

## Установка

В каталоге веб-приложения установите [пакет globe-map из npm](https://www.npmjs.com/package/globe-map).

```sh
npm install globe-map
```

## Быстрый старт

В этом примере на глобусе отображается карта OpenStreetMap. Добавьте в HTML элемент canvas для карты и пустой элемент для указания авторства. Задайте размер холста в CSS, а текст и ссылку на источник данных укажите при регистрации источника тайлов.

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
    <!-- Здесь появится глобус. -->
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

// Создаём экземпляр GlobeData для управления общими данными.
const data = await createGlobeData();

// Добавляем источник растровых тайлов OpenStreetMap.
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// Создаём объект GlobeMap и связываем его с холстом.
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  view: { lng: 136.88515351281148, lat: 35.170400346340735, z: 12_000_000, bearing: 0 },
  antialias: false,
});
map.addLayer({
  id: 'osm-map', type: 'raster', source: osm,
});
const controls = attachPointerControls(map, canvas);

// Обновляем сведения об авторстве для видимых слоёв.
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

// Сохраняем карту, если браузер помещает страницу в кеш для переходов назад и вперёд.
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    stopCredits();
    controls.release();
    map.release();
    data.release();
  }
});
```

Подробные инструкции даны в [пошаговом руководстве](./docs/ru/tutorial.md).

## Демонстрационные примеры

В [галерее](https://kekyo.github.io/globe-map/) можно попробовать три примера прямо в браузере. В заголовке каждого примера указана версия globe-map.

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) позволяет перемещаться по карте и выбрать гору, чтобы рассмотреть её рельеф.
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) показывает от 1 до 100 000 движущихся стрелок. Можно менять фоновую карту и способ обновления координат, включать линии-выноски и следовать камерой за стрелкой. [Управление и результаты измерений на английском языке](./examples/many-icons/README.md)
- [Timeline](https://kekyo.github.io/globe-map/timeline/) позволяет следить за текущими положениями точек на карте слева и одновременно воспроизводить их прошлые перемещения на карте справа.

Для запуска примеров на своём компьютере выполните в корне репозитория `npm ci`, затем `npm run build`. Запустите нужный пример командой из таблицы.

| Пример | Команда запуска |
| --- | --- |
| OpenStreetMap | `npm run dev` |
| Many icons | `npm run dev --workspace=examples/many-icons` |
| Timeline | `npm run dev --workspace=examples/timeline` |

---

## Документация

- [Пошаговое руководство](./docs/ru/tutorial.md)
- [Обзор публичного API](./docs/ru/api.md)
- [Перемещение камеры и определение географических координат по положению на экране](./docs/ru/view-and-controls.md)
- [Работа с растровыми и векторными тайлами](./docs/ru/sources-and-layers.md)
- [Значки и подписи для точек](./docs/ru/points-and-icons.md)
- [Отрисовка дорог и зданий и получение сведений о здании под указателем](./docs/ru/vector-layers.md)
- [Отображение рельефа и размещение значков на поверхности](./docs/ru/terrain-and-heights.md)
- [Интерполяция движения точек](./docs/ru/interpolation.md)
- [Работа с временной шкалой (экспериментальная функция)](./docs/ru/timeline.md)
- [Настройка освещения и звёздного неба, проверка качества изображения и измерение производительности](./docs/ru/rendering.md)
- [Отображение карты в React и подписка на обновления точек](./docs/ru/react.md)

### Результаты измерений производительности отрисовки

- [Отрисовка векторных тайлов и перемещение камеры](./docs/ru/rendering-performance.md)
- [Задержка реакции на действия пользователя при загрузке новых векторных тайлов](./docs/ru/mvt-tile-transitions.md)
- [Время отклика и отображения карты при загрузке новых векторных тайлов](./docs/ru/mvt-rendering-performance.md)
- [Равномерность вывода кадров и время отклика при загрузке векторных тайлов](./docs/ru/mvt-frame-pacing.md)

---

## О проекте

В основе globe-map лежат разработки проектов [maplibre-gl-layers](https://github.com/kekyo/maplibre-gl-layers/) и [massive-sprites](https://github.com/kekyo/massive-sprites/). Если вы пользовались одним из них, API globe-map покажется вам знакомым.

## Лицензия

[Лицензия MIT](./LICENSE)
