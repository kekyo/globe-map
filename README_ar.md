# globe-map

مكتبة JavaScript لعرض كرة أرضية ثلاثية الأبعاد في المتصفح

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/globe-map.svg)](https://www.npmjs.com/package/globe-map)

---

[English](./README.md) · العربية · [Español](./README_es.md) · [Français](./README_fr.md) · [हिन्दी](./README_hi.md) · [日本語](./README_ja.md) · [한국어](./README_ko.md) · [Português](./README_pt.md) · [Русский](./README_ru.md) · [简体中文](./README_zh-CN.md)

> تُرجم هذا الدليل آليًا من اليابانية وقد يحتوي على أخطاء. نرحّب بتصحيحاتكم عبر طلبات السحب.

## ما هي مكتبة globe-map؟

تعرض مكتبة globe-map كرة أرضية تفاعلية ثلاثية الأبعاد في المتصفح. وتستخدم إسقاطًا منظوريًا رأسيًا (vertical near-sided perspective) تكون فيه الكاميرا على مسافة من سطح الأرض. يمكنك النظر إلى السطح من أعلى مباشرةً أو إمالة الكاميرا نحو الأفق كما في Google Earth.

يمكنك إضافة الكرة الأرضية إلى تطبيقك بقليل من شيفرة HTML وJavaScript. استخدم الفأرة لتغيير خط الطول ودائرة العرض في مركز المشهد، أو للتكبير والتصغير والتدوير. ويمكنك عرض بلاطات الصور والطرق والمباني وأيقونات المواقع على سطح الأرض.

يمكنك أيضًا عرض خريطة OpenStreetMap مباشرةً.

![كرة أرضية تتوسطها منطقة شرق آسيا، ويظهر فيها أرخبيل اليابان وجزر جنوب شرق آسيا.](./images/openstreetmap-globe.png)

[بيانات الخريطة © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

![خطوط السكك الحديدية والشوارع المحيطة بمحطة ناغويا، باستخدام بلاطات نقطية على اليسار وبلاطات متجهية على اليمين.](./images/openstreetmap-raster-vector.png)

[بيانات الخريطة © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

تسهّل المكتبة تنفيذ المهام الشائعة في نظم المعلومات الجغرافية (GIS)، مثل وضع الأيقونات في مواقع المعالم ورسم الطرق والمباني. ويمكنك تسجيل حركة النقاط على خط زمني واستعادة شكل الخريطة في لحظة سابقة.

[جرّب العروض التوضيحية في المتصفح](https://kekyo.github.io/globe-map/)

تعتمد مكتبات خرائط كثيرة واجهات برمجة تستخدم كائنات غير قابلة للتغيير. وتستخدم globe-map واجهة برمجة أمرية تتيح تعديل كل عنصر مرسوم بسرعة. يسهل بذلك تغيير الإحداثيات وخصائص العرض مثل اللون، وحساب القيم الوسيطة لتحريك العناصر بتكلفة حسابية منخفضة.

### المزايا

- تعمل المكتبة في المتصفحات الحديثة مثل Chromium وFirefox باستخدام JavaScript وWebGL2 وWebAssembly.
- تتضمن حزمة npm تعريفات الأنواع الخاصة بلغة TypeScript. ويمكنك دمج عارض خرائط في تطبيق الويب ببضعة أسطر من الشيفرة.
- ارسم سطح الأرض والطرق والمباني في طبقات منفصلة واضبط ترتيبها ودرجة عتامتها.
- اعرض التضاريس باستخدام بيانات الارتفاع، وجسّم المباني وفق ارتفاعاتها، واحصل على معرّف أي مبنى بالنقر عليه.
- اجعل أيقونات النقاط تواجه الشاشة أو تتبع سطح الأرض. ويمكنك وضع النصوص على امتداد الطرق والمسارات البحرية.
- غطِّ سطح الأرض ببلاطات خرائط نقطية أو ارسم الخريطة مباشرةً من البلاطات المتجهية.
- حرّك الكاميرا بالسحب أو بعجلة الفأرة، واقرأ خط الطول ودائرة العرض والارتفاع عند الموضع الذي يشير إليه المؤشر على السطح.
- سجّل حركة النقاط على خط زمني واعرض مواقعها في الوقت الذي تختاره (ميزة تجريبية).
- أضف خريطة إلى صفحة React باستخدام المكوّن الاختياري.

### متطلبات التشغيل

- متصفح يدعم WebGL2 وWebAssembly. تتوفر هذه الإمكانات في معظم المتصفحات الحديثة.
- استخدام React اختياري. يدعم المكوّن React 18 والإصدارات الأحدث.

---

## التثبيت

ثبّت [حزمة globe-map من npm](https://www.npmjs.com/package/globe-map) في مجلد تطبيق الويب.

```sh
npm install globe-map
```

## البدء السريع

يعرض هذا المثال خريطة OpenStreetMap. أضف إلى HTML عنصر canvas للخريطة وعنصرًا فارغًا لعرض بيانات الإسناد. حدّد أبعاد مساحة الرسم في CSS، وأدخل نص الإسناد ورابطه عند تسجيل مصدر البلاطات.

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
    <!-- تظهر الكرة الأرضية هنا. -->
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

// أنشئ كائن GlobeData لإدارة البيانات المشتركة.
const data = await createGlobeData();

// أضف مصدرًا للبلاطات النقطية من OpenStreetMap.
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// أنشئ كائن GlobeMap واربطه بمساحة الرسم هذه.
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  view: { lng: 136.88515351281148, lat: 35.170400346340735, z: 12_000_000, bearing: 0 },
  antialias: false,
});
map.addLayer({
  id: 'osm-map', type: 'raster', source: osm,
});
const controls = attachPointerControls(map, canvas);

// حدّث بيانات الإسناد بحسب الطبقات الظاهرة.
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

// احتفظ بالخريطة إذا حفظ المتصفح الصفحة في ذاكرة التخزين المؤقت للتنقل للخلف والأمام.
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    stopCredits();
    controls.release();
    map.release();
    data.release();
  }
});
```

للحصول على إرشادات مفصّلة، راجع [الدرس التعليمي](./docs/ar/tutorial.md).

## تجربة العروض التوضيحية

افتح [قائمة العروض](https://kekyo.github.io/globe-map/) لتجربة العروض الثلاثة في متصفحك. يعرض عنوان كل منها إصدار globe-map المستخدم.

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) يتيح لك التنقل في الخريطة واختيار جبل لاستكشاف تضاريسه.
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) يتيح تحريك ما بين سهم واحد و100,000 سهم. يمكنك تبديل خريطة الأساس وطريقة تحديث الإحداثيات وإظهار خطوط الربط وجعل الكاميرا تتبع سهمًا متحركًا. [أدوات التحكم والقياسات باللغة الإنجليزية](./examples/many-icons/README.md)
- [Timeline](https://kekyo.github.io/globe-map/timeline/) يتيح متابعة أحدث مواقع النقاط على الخريطة اليسرى وإعادة عرض تحركاتها السابقة على الخريطة اليمنى في الوقت نفسه.

للتجربة على جهازك، نفّذ `npm ci` ثم `npm run build` في المجلد الجذر للمستودع، ثم شغّل العرض الذي تريده.

| العرض | أمر التشغيل |
| --- | --- |
| OpenStreetMap | `npm run dev` |
| Many icons | `npm run dev --workspace=examples/many-icons` |
| Timeline | `npm run dev --workspace=examples/timeline` |

---

## الوثائق

- [الدرس التعليمي](./docs/ar/tutorial.md)
- [نظرة عامة على واجهة البرمجة العامة](./docs/ar/api.md)
- [تحريك الكاميرا والحصول على الإحداثيات الجغرافية من موضع على الشاشة](./docs/ar/view-and-controls.md)
- [استخدام البلاطات النقطية والمتجهية](./docs/ar/sources-and-layers.md)
- [عرض الأيقونات والتسميات عند النقاط](./docs/ar/points-and-icons.md)
- [رسم الطرق والمباني ومعرفة تفاصيل المبنى تحت المؤشر](./docs/ar/vector-layers.md)
- [إظهار التضاريس ووضع الأيقونات على سطح الأرض](./docs/ar/terrain-and-heights.md)
- [استيفاء المواضع أثناء حركة النقاط](./docs/ar/interpolation.md)
- [استخدام الخط الزمني (ميزة تجريبية)](./docs/ar/timeline.md)
- [ضبط الإضاءة والنجوم وفحص جودة الصورة وقياس أداء التصيير](./docs/ar/rendering.md)
- [عرض خريطة في React وتلقّي تحديثات النقاط](./docs/ar/react.md)

### نتائج قياس أداء التصيير

- [قياس أداء تصيير البلاطات المتجهية وتحريك الكاميرا](./docs/ar/rendering-performance.md)
- [تأخر الاستجابة للتفاعل عند تحميل بلاطات متجهية جديدة](./docs/ar/mvt-tile-transitions.md)
- [زمن الاستجابة ومدة العرض أثناء تحميل بلاطات متجهية جديدة](./docs/ar/mvt-rendering-performance.md)
- [انتظام عرض الإطارات والاستجابة للتفاعل أثناء تحميل البلاطات المتجهية](./docs/ar/mvt-frame-pacing.md)

---

## عن المشروع

تستفيد مكتبة globe-map من العمل المنجز في مشروعي [maplibre-gl-layers](https://github.com/kekyo/maplibre-gl-layers/) و[massive-sprites](https://github.com/kekyo/massive-sprites/). إذا استخدمت أحدهما من قبل فستبدو لك واجهة برمجة globe-map مألوفة.

## الترخيص

[ترخيص MIT](./LICENSE)
