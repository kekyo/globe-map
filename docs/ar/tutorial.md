# الدرس التعليمي

عرض الكرة الأرضية باستخدام TypeScript و Vite، مع تراكب مؤشرات المعالم على خريطة OpenStreetMap.
قم بإعداد المشروع في مجلد فارغ.

1. قم بتنفيذ الأمر `npm init -y` لإنشاء نموذج المشروع.
2. قم بإعداد بيئة التطوير باستخدام الأمر `npm install -D vite typescript` [(كيفية استخدام Vite)](https://vite.dev/guide/).
3. قم بإضافة globe-map إلى المشروع باستخدام الأمر `npm install globe-map`.

## رسم مربع على الكرة الأرضية

أنشئ ملفي `index.html` و `main.ts` في نفس المجلد. ستقوم الـ CSS التالية بجعل مساحة الرسم (Canvas) بنفس حجم النافذة، وعرض الكرة الأرضية (Globe) في كامل الصفحة.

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

قم بإنشاء الكرة الأرضية (Globe) في `main.ts`، وقم بتصيير (Rendering) مربع واحد في المنتصف.

في globe-map، يُقصد بـ «المصدر» (Source) كائنًا يحافظ على البيانات مثل الموقع والشكل.
يتم تسجيل المصادر في `GlobeData` المستقلة عن مساحة الرسم (Canvas).
في المثال التالي، يتم تسجيل إحداثيات المربع في المصدر المتجهي (Vector Source) `region`، ثم يتم إنشاء عرض (View) لعرض هذه البيانات.
بعد ذلك، أضف «طبقة» تشير إلى هذا المصدر، وحدد طريقة الرسم مثل الخطوط أو الملء.

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// أنشئ GlobeData لإدارة البيانات بشكل مركزي
const data = await createGlobeData();
// أنشئ مصدرًا متجهيًا يزود بمجموعة من الإحداثيات
const region = data.addSource({ id: 'region', type: 'vector' });
// عرّف مجموعة نقاط الإحداثيات المربعة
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

// أنشئ كائن GlobeMap مرتبط بالموقع الظاهري
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  // مثل الموقع الأولي للكاميرا
  view: { lng: 0, lat: 0, z: 12_000_000, bearing: 0 },
  antialias: false,
  // تحديد الإضاءة (لا ضرورته، لكن تحديدها يؤدي إلى توزيع إضاءة طبيعي)
  lighting: {
    mode: 'fixed',
    directionToLight: [-0.6, 0.6, 1],
    ambient: 0.25,
    softness: 0.2,
  },
});
// تحديد لون سطح الأرض
map.setGroundColor('#397ea1');
// أضف طبقة تملأ المربعات إلى هذه الخريطة
map.addLayer({
  id: 'square-fill',
  type: 'fill',
  source: region,
  paint: { color: '#ff9858' },
});

// تمكين التفاعل باستخدام مؤشر الماوس
const controls = attachPointerControls(map, canvas);

// عند مغادرة الصفحة، إذا تم حفظها في ذاكرة التخزين المؤقت للعودة أو التقدم، احتفظ بالخريطة
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    controls.release();
    map.release();
    data.release();
  }
});
```

لإظهار نفس البيانات على قماش آخر، قم باستدعاء `createGlobeMap` مرة أخرى من نفس `data`.
إذا قمت بإضافة طبقة لكل عرض مع تمرير نفس `region`، فإن تحديث إحداثيات المربع مرة واحدة سينعكس على كلا العرضين.

> في هذا المثال، لم يتم استخدام React، لكن طريقة التعامل الأساسية بعد عرض الكرة الأرضية هي نفسها.
> حول React، يرجى الرجوع إلى [فصل React](./react.md).

يمثل `lng` و `lat` في `view` الطول والجسم (بالدرجات)، بينما يمثل `z` ارتفاع الكاميرا (بالمتر)، ويمثل `bearing` الاتجاه مع اعتبار الشمال 0 درجة.
يُرتب خط المحيط الخارجي للشكل الرباعي أزواجًا من الطول الجغرافي `lng` والخط العرضي `lat` حول المحيط بالكامل في `outer`. يتم ربط آخر قمة بأول قمة تلقائيًا. في هذا المثال، يتم تجاهل ارتفاع القمة `z`، ويتم تصيير الشكل الرباعي على سطح الأرض.

عند تنفيذ `npx vite` وفتح الرابط الظاهر، يمكن رؤية شكل رباعي برتقالي ملتصق بسطح الأرض في مركز الكرة الأرضية الزرقاء.

![كرة أرضية زرقاء بخلفية سماء النجوم. يمكن رؤية شكل رباعي برتقالي في المركز.](../../images/first-globe.png)

عند سحب سطح الأرض، تدور الكرة الأرضية مع الاحتفاظ بالشكل الرباعي فوقه. تدوير العجلة يؤدي إلى تكبير وتصغير حول النقطة الموجودة أسفل المؤشر.
لا توجد معالم أخرى، لذا قد يكون الأمر غير واضح، لكننا نقوم بتدوير الكرة الأرضية أو تقريب الكاميرا أو إبعادها.

## عرض خريطة العالم من OpenStreetMap

تبيّن أن globe-map قادر على تصيير مستطيلات على الكرة الأرضية.
رغم وجود أنواع مختلفة من واجهات برمجة التطبيقات (API) للتصيير، إلا أننا هنا سنقوم بعرض خريطة من OpenStreetMap.
سنستخدم «بلاطات نقطية» (Raster Tiles) تقوم بتقسيم الخريطة إلى شبكة حسب كل مستوى تكبير، وتوزيع كل قسم كصورة.

> تنبيه: عند استخدام بلاطات OpenStreetMap الرسمية، يجب عرض الإسناد على الخريطة [(سياسة استخدام البلاطة)](https://operations.osmfoundation.org/policies/tiles/).
> في صيغة بلاطة نقطية، لا يتم توفير معلومات الإسناد تلقائيًا، لذا يجب توفيرها يدويًا كما في `attributions` أدناه.
> كما سيتم شرح كيفية عرض هذا تلقائيًا على الصفحة في القسم التالي.

نقوم بحذف `const region = data.addSource(...)` و `region.replaceFeatures(...)` المخصصين للمربعات من `main.ts`.
الآن، يتم استبدال الكود من `map.setGroundColor(...)` حتى `map.addLayer(...)` للمربع بالكود التالي.
لون سطح الأرض مطابق للون البحر في البلاطة.

```typescript
// إنشاء مصدر بلاطات نقطية من OpenStreetMap
const rasterSource = data.addSource({
  id: 'osm',
  // استخدام بلاطات نقطية
  type: 'raster-xyz',
  // جعل ترتيب بلاطات نقطية web-mercator
  tilingScheme: 'web-mercator',
  // الوصول إلى بلاطات نقطية بهذا التنسيق URL
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  // عدد البكسلات في جانب واحد من صورة البلاطة
  tileSize: 256,
  // أدنى وأعلى مستوى تكبير
  minZoom: 0,
  maxZoom: 19,
  // معلومات الإسناد
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// إضافتها كطبقة
map.addLayer({
  id: 'osm-map',
  type: 'raster',
  source: rasterSource,
});

// تحديد إحداثيات العرض الأولية للكاميرا
map.setView({ lng: 136.88515351281148, lat: 35.170400346340735 });
// تحديد لون سطح الأرض
map.setGroundColor('#aad3df');
```

عند التكبير باستخدام العجلة، يتم تحميل صورة الخريطة تلقائيًا لتناسب نطاق العرض.
اضغط باستمرار على Ctrl واسحب لإمالة الكاميرا. يمنح هذا المشهد إحساسًا بالعمق حتى مع البلاطات النقطية المسطحة.
يظل الإسقاط المنظوري الرأسي مستخدمًا مهما زاد التكبير، لذلك قد تلاحظ انحناء الأرض حتى عندما يبدو السطح مستويًا.

![منظر واسع للمنطقة المحيطة بمحطة ناغويا في اليابان بعد التكبير وإمالة الكاميرا.](../../images/openstreetmap-detail.png)

[بيانات الخريطة © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

تُعرّف `minZoom` و `maxZoom` على نطاق التكبير المتاح للبلاطات التي يوفرها المصدر.
عند تجهيز البلاطات بنفسك، يجب أن تتطابق نطاقها و `urlTemplate` مع المصدر الموزع.

## عرض خريطة باستخدام بلاطات متجهية

في بلاطات نقطية، يتم تصيير ألوان الطرق وأحرف أسماء الأماكن على صورة المصدر الموزعة.
وبالتالي، لا يمكن تغيير أو تخصيص تلوين السطح الأرضي أو البحر أو الطرق وغيرها ما لم يتم تغيير صور الخريطة الموردة.

في المقابل، تحتوي «البلاطات المتجهية» على إحداثيات النقاط والخطوط والأسطح التي تمثل المعالم الجغرافية مثل الطرق والمباني، بالإضافة إلى خصائص تلك المعالم.
وبما أن التصيير يتم في المتصفح، يمكن تغيير لون الطرق وعرضها باستخدام نفس البلاطة، أو إضافة ارتفاع للمباني.

يدعم globe-map رسم النقاط والخطوط والأسطح داخليًا، كما يمكنه تحميل بعض صيغ بلاطات المتجهات مباشرةً كطبقات.
هنا، سيتم تغيير الكود لجلب بيانات بلاطات المتجهات (بتنسيق MVT) من خادم تديره OpenStreetMap لعرض الكرة الأرضية.

استبدل مثال بلاطات الصور `const rasterSource = data.addSource(...)` و `map.addLayer(...)` بالكود التالي.
سيظل إعداد المنظور ولون سطح الأرض كما هو.

> في بلاطات المتجهات (TileJSON) التي يوفرها OpenStreetMap، يتم توفير معلومات الإسناد أيضًا، لذا لا حاجة لتوفير `attributions` يدويًا.

```ts
// إنشاء مصدر بلاطات المتجهات لـ OpenStreetMap
const vectorSource = data.addSource({
  id: 'osm',
  // استخدام بلاطات المتجهات MVT
  type: 'mvt-xyz',
  // إعدادات التوزيع التي تتضمن عنوان URL البلاطة ونطاق التكبير ومعلومات الإسناد
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});

// إضافتها كطبقة
map.addLayer({
  id: 'osm-map',
  type: 'mvt',
  source: vectorSource,
  fallbackHeightMeters: 5
});
```

يعلن هذا المصدر إعدادات التوزيع بتنسيق TileJSON.
عند تحديد عنوان URL في `tileJsonUrl`، يقوم globe-map بقراءة عنوان URL البلاطة ونطاق التكبير ومعلومات الإسناد.
تحتوي البلاطة على عدة طبقات تمثل البحر والطرق والأنهار وما إلى ذلك
[(TileJSON لـ OpenStreetMap)](https://vector.openstreetmap.org/shortbread_v1/tilejson.json).

`type: 'mvt'` يقوم بتصيير جميع طبقات مصدر التوزيع على خريطة ذات خلفية فاتحة، مع إظهار الطرق والمباني وأسماء الأماكن.
لجعل الخلفية داكنة، أضف `theme: 'dark'` إلى `addLayer()`.

في حال عدم وجود خاصية الارتفاع للمباني داخل بيانات MVT، سيتم تصييرها بالارتفاع المحدد عبر `fallbackHeightMeters` (بالمتر).
عند التكبير حتى مستوى الشوارع المزدحمة وإمالة نقطة العرض، ستظهر جوانب المباني [(تحديد ارتفاع المباني)](./sources-and-layers.md#تحديد-ارتفاعات-المباني).

فيما يلي مثال يعرض المنطقة المحيطة بنفس النقطة، حيث يمثل الجانب الأيسر بلاطة نقطية والجانب الأيمن بلاطة متجهية بلون فاتح.

![مقارنة لعرض خطوط سكة حديد محطة ناغويا والشوارع المحيطة بها باستخدام بلاطة نقطية على اليسار وبلاطة متجهية على اليمين](../../images/openstreetmap-raster-vector.png)

[بيانات الخريطة © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## وضع علامة على نقطة الإحداثيات

يمكن تراكُم العلامات بنفس الخطوات على كل من الخرائط النقطية والمتجهية.
قم بإنشاء مجلد `public` في تطبيق Vite، واحفظ صورة المسمار في `public/pin.svg`. [صورة مسمار نموذجية](../../globe-map/assets/drop-pin.svg)

أضف الكود التالي في نهاية ملف `main.ts`.
سجل النقاط في مصدر `points`، وحدد في طبقة `icons` الصور المستخدمة لكل نقطة وحجم عرضها.
عند وضع نقطة النظر في منتصف المسافة بين نقطتين، تظهر دبوسان أحمران في الزاوية اليسرى السفلى والزاوية اليمنى العليا.

```ts
// موقع العلامة المرجعية
const landmarks = [
  { id: 'station', lng: 136.8815, lat: 35.1709, z: 10, attributes: { name: 'Nagoya station' } },
  { id: 'castle', lng: 136.8997, lat: 35.1848, z: 10, attributes: { name: 'Nagoya castle' } },
];

// سجل موقع العلامة المرجعية في GlobeData
const places = data.addSource({ id: 'places', type: 'points' });
places.add(landmarks);

// سجل أيقونة الدبوس في GlobeData
const pin = await data.addIcon({ id: 'pin', image: './pin.svg' });

// حدد موقع وألوان وترتيب أيقونة الدبوس، وسجلها كطبقة واحدة
map.addLayer({
  id: 'landmark-pins', type: 'icons', source: places,
  style: { image: pin, width: 24, height: 32, anchor: [0.5, 1], color: [0.85, 0.1, 0.12, 1] },
});

// تحديد موقع الكاميرا
map.setView({ lng: 136.8906, lat: 35.1778, z: 6500, bearing: 0, pitch: 0 });
```

`anchor: [0.5, 1]` هو تحديد لمحاذاة منتصف الحافة السفلى للصورة بالنقطة.
هنا، لضمان ظهور الدبابيس فوق المباني، تم ضبط الارتفاع `z` ليكون 10 م من الكرة الأرضية المرجعية.
يُشرح كيفية مطابقة تضاريس الأرض في دليل الارتفاعات [(مطابقة الأيقونة مع سطح الأرض)](./terrain-and-heights.md#محاذاة-الأيقونات-مع-سطح-الأرض).

## ربط نقطتين بخط مستقيم

يتم ربط محطة ناغويا مع قلعة ناغويا بخط مستقيم. عند تمرير خط الطول وخط العرض للدبوس إلى `vertices` بالتسلسل، يمكن رسم الخط على طول سطح الأرض.

```ts
// تسجيل البيانات المتجهة في GlobeData
const connection = data.addSource({ id: 'connection', type: 'vector' });

// تسجيل إحداثيات نقطتين تشكلان خطاً مستقيماً في البيانات المتجهة
connection.replaceFeatures([{
  id: 'station-to-castle',
  geometry: { type: 'line', vertices: landmarks.map(({ lng, lat }) => ({ lng, lat })) },
}]);

// تسجيل البيانات المتجهة كطبقة واحدة
map.addLayer({
  id: 'connection-line', type: 'line', source: connection,
  paint: { lines: 'lines', width: 4, color: '#4632bc' },  // تحديد السمك واللون
}, 'landmark-pins');
```

عند تمرير معرف طبقة المسمار كالحجة الثانية لـ `addLayer`، يتم إدخال خط بنفسجي بين الخريطة والمسمار. عند الانحناء مع الطريق، يرجى ترتيب الرؤوس المتوسطة أيضًا وفقًا لترتيب الطريق. [طريقة رسم الخطوط والأسطح](./vector-layers.md)

![خريطة تُظهر تثبيت مسمارين أحمرين عند محطة ناغويا وقصر ناغويا، مع ربط النقطتين بخط بنفسجي](../../images/openstreetmap-markers-and-line.png)

[بيانات الخريطة © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## إظهار معلومات مصدر البيانات

في العديد من بيانات الخرائط، لا يقتصر الأمر على OpenStreetMap فحسب، بل يُفرض في كثير من الأحيان واجب توضيح معلومات مصدر البيانات.
في globe-map، يتم تزويد معلومات المصدر عند تقديم البيانات، حيث تُعامل كنوع من أنواع البيانات الوصفية.
بهذه الطريقة، يمكن عكس معلومات الإسناد على الصفحة تلقائيًا، كما هو موضح أدناه.

أولاً، ضع قائمة الإسناد التي ستُعرض في أسفل يمين الخريطة مباشرة بعد عنصر `canvas` في ملف `index.html`.

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

ثم، أضف الكود التالي. ترجع الدالة `map.getAttributions()` مصادر الطبقات المعروضة حاليًا.
عرض المعلومات أول مرة، ثم قم بتحديث الرابط والنص كل مرة تصل فيها إشارة `attributionschange`.

```ts
// احصل على موقع عرض عنصر div
const credit = document.querySelector<HTMLElement>('#attribution')!;

// عرض معلومات الإسناد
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

// عند تحديث معلومات الإسناد، قم بعكس التحديثات
const stopCredits = map.on('attributionschange', showCredits);
```

عند تحرير الخريطة باستخدام `pagehide`، قم باستدعاء `stopCredits()` قبل `controls.release()` لإلغاء الاشتراك.

---

## تشغيل نموذج OSM من المستودع

يحتوي مستودع globe-map على مثال كود كامل لعرض OpenStreetMap.
قم بنسخ المستودع ثم قم بتنفيذ الأوامر التالية في جذر المستودع.
يُعد أمر `npm ci` ضروريًا فقط في المرة الأولى.

```sh
npm ci
npm run dev
```

يمكن التبديل بين بلاطات الصور وبلاطات المتجهات الفاتحة والداكنة عبر `Map type`. [مصدر كود العرض](../../examples/osm/main.ts)

عند الانتقال إلى تحريك النقاط الجغرافية، تحميل التضاريس، أو مشاركة البيانات عبر عروض متعددة، يمكنك البحث عن الـ API حسب الغرض. [نظرة عامة على الـ API](./api.md)
