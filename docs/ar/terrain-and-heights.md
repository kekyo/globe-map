# تضاريس الأرض وارتفاع النقاط

سجل شبكة الارتفاع باستخدام `data.registerTerrain(...)`، ثم عبّر عن قيمة الإرجاع إلى `map.setTerrain(...)`، وسيتم تصيير البلاطات على طول تضاريس الأرض. يمكن وضع أيقونات النقاط في أي من: الارتفاع المقاس من المستوى المرجعي، فوق سطح الأرض، أو على مسافة محددة فوق سطح الأرض.

## إنشاء تلال باستخدام شبكة الارتفاع

أضف هذا إلى `main.ts` الذي تم فيه تنفيذ "وضع علامة على النقطة". في هذا المثال، يتم إعطاء ارتفاع لنقاط في كل من الاتجاهات الشمالية والجنوبية والشرقية والغربية عددها 5 نقاط، لإنشاء تل بارتفاع 2,400 م في المنتصف. نظرًا لأننا نرى سطح الأرض من الأعلى بشكل مائل، يتم وضع الكاميرا جنوب التل. [إعداد العلامات](./points-and-icons.md#وضع-علامة-عند-نقطة)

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

عند عرض نفس التل في عدة عروض، يتم تمرير نفس التسجيل إلى كل من `setTerrain(hill)`. بعد اختيار آخر عرض، يمكن تحرير التسجيل باستخدام `hill.release()`. تستمر العروض المختارة في الرجوع إلى الارتفاع.

ترتب دالة `heightGridSamplesFromRows()` الارتفاعات من الشمال إلى الجنوب، ومن الغرب إلى الشرق في كل سطر. عند توحيد طول كل سطر، يتم تحديد حجم الشبكة من خلال عدد الصفوف والأعمدة. يُكتب الارتفاع 0 م كـ `0`، والبيانات المفقودة كـ `null`. في `sampleLocation: 'nodes'`، تقع النقاط الخارجية للشبكة على حواف المنطقة المحددة.

`verticalReference` هو اسم السطح المرجعي لقياس الارتفاع. `'sphere'` في المثال هو السطح المرجعي للكرة الأرضية، وهو القيمة الافتراضية عند إنشاء الخريطة. يرجى توحيد قيم المتر للارتفاع مع نفس المرجع المستخدم في الخريطة قبل تمرير الشبكة.

## محاذاة الأيقونات مع سطح الأرض

رسم خط أبيض يعبر التل على سطح الأرض، مع ضبط طرف السهم السفلي على ارتفاع النقطة. يُعرض السهم الأيسر على ارتفاع 3,300 م من السطح المرجعي، والسهم الأوسط على سطح الأرض عند قمة الجبل، بينما يُعرض السهم الأيمن على ارتفاع 900 م فوق سطح الأرض عند تلك النقطة.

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

![يتبع الخط الأبيض منحدر التل. السهم الأوسط يلامس خط قمة الجبل، بينما السهمان الأيسر والأيمن في موقع أعلى من الخط.](../../images/terrain-heights.png)

القيمة الأولى في وحدة التحكم هي 900 م المدخلة، والقيمة التالية هي موقع العرض بعد إضافة ارتفاع سطح الأرض. يضع `clamp-to-terrain` على سطح الأرض في التصيير بغض النظر عن `z` المدخلة. يمكن التحقق من ارتفاع سطح الأرض عند النقطة المحددة بواسطة `map.pickSurface`. لاستعادة الكرة الأصلية، قم باستدعاء `map.setTerrain(null)`. [التحقق من النقطة التي تم النقر عليها](./view-and-controls.md#فحص-نقطة-بالنقر-عليها)

## استيراد الارتفاع من البلاطة النقطية

حدّد نطاق التغطية وطريقة تحميل البلاطات عند استدعاء `map.createTerrainProvider(...)`. كلما تحركت الكاميرا، تختار الخريطة البلاطات اللازمة وتحدّث التضاريس. يحمّل [مثال OSM](../../examples/osm/mountain-terrain.ts) المنطقة المحيطة بالقمة المختارة أولًا. يخزّن كل بكسل في صورة PNG بتنسيق Terrarium قيمة ارتفاع. راجع [بيانات الارتفاع المستخدمة (باليابانية)](../../examples/osm/data/README_ja.md).

يجلب هذا المثال البلاطات من `/terrain/` على الخادم نفسه. يشير `z` إلى مستوى التكبير، و`x` إلى رقم العمود بدءًا من الغرب، و`y` إلى رقم الصف بدءًا من الشمال. ضع في `minimumMeters` و`maximumMeters` الحدين الأدنى والأعلى للارتفاعات قبل التصحيح، بما في ذلك المناطق التي لم تُحمّل بعد.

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

مرّر `signal` الذي تتلقاه `load` إلى `fetch` كي تتمكن الخريطة من إلغاء الطلبات التي لم تعد بحاجة إليها. أعد `null` إذا لم تتوفر بيانات، واطرح استثناءً إذا فشل الاتصال. يشمل عدد البلاطات في `noData` تلك التي تفتقر إلى أي بكسل صالح.

إذا فشل الاتصال، استدعِ `terrain.retry()` لإعادة تحميل المنطقة الحالية. تواصل الخريطة استخدام الارتفاعات المحمّلة. وإذا تعذّر تسليم النتيجة إلى الخريطة، تُرسل النتيجة نفسها مجددًا عند إعادة المحاولة. تصبح قيمة `terrain.getState().limited` هي `true` عند تعديل التغطية أو الدقة بسبب حدود عدد البلاطات أو الذاكرة.

يقبل `encoding` أيضًا القيم `terrain-rgb` و`gsi-png` و`gsi-txt`. إذا اختلف مرجع الارتفاع `verticalReference` للبيانات عن مرجع الخريطة، فاستخدم نموذج التصحيح الموضّح أدناه، مثل `correction: { model, toReference: 'sphere' }`. حدّد مرجع الخريطة في `toReference`. تصحّح الخريطة الارتفاعات قبل استكمال الحواف من البلاطات المجاورة.

استدعِ `stop()` لإيقاف الإشعارات و`terrain.release()` لإزالة التضاريس. يتوقف التحميل أيضًا عند اختيار تضاريس أخرى أو إغلاق الخريطة. لاختيار البلاطات بنفسك، استخدم `map.getSurfaceTileRequests(...)` أو استخدم `map.getTerrainTileRequests(...)` لمراعاة نطاق ارتفاعات التضاريس المسجّلة.

تحتوي `data.heightGrids` على `createPng` لقراءة PNGs المستلمة، و`createTxt` و`createJson` لقراءة النصوص أو ملفات JSON الخاصة بالارتفاعات. يمكن توحيد الشبكة على نفس المرجع أو استيفاء حدود البلاطات المتجاورة قبل تمريرها إلى الخريطة عبر `registerTerrain`. لإدارة طلبات التحميل وإعادة المحاولة على مستوى كل بلاطة، احتفظ بحالة الاستحواذ عبر `createAcquisition`، ثم قم بتحديث البلاطات المطلوبة عبر `map.updateTerrainAcquisition`. تتولى التطبيق إدارة اتصالات الشبكة. [النوع المفتوح للشبكة](../../globe-map/src/height-grid-factory-types.ts)

قبل إنشاء القماش، لإعداد الشبكة، يتم تمرير المصنع الذي تم إنشاؤه بواسطة `createHeightGridFactory()` إلى `createGlobeData({ heightGridFactory: factory })`. إذا كنت ترغب في تحرير الشبكة لكل وحدة عمل على نفس مساحة الذاكرة، يمكنك استخدام `createHeightGridScope(factory)`.

## تراكب بيانات ذات معايير ارتفاع مختلفة

إذا اختلف مرجع ارتفاع النقطة عن مرجع رسم سطح الأرض في العرض، فسجّل تصحيحًا باستخدام `data.registerHeightCorrection(...)`. حدّد مرجع الإدخال في `placement.reference` ومعرّف التصحيح في `placement.correctionId` للنقطة، ثم طبّق التصحيح على هذا العرض باستخدام `map.setHeightCorrections([...])`. عند استخدام شبكة تصحيح، تُضاف قيمة بالأمتار تعتمد على خط طول النقطة ودائرة عرضها.

يمكن أيضًا استخدام `heightGridSamplesFromRows()` للشبكات التصحيحية. عند إنشاء نموذج تصحيح باستخدام `data.heightGrids.createModel(geometry)`، قم بتزويد قيم التصحيح بنفس التنسيق إلى `writeRows(rows)` للمُنشئ المُرجع. بالنسبة للنماذج التي تحتوي على نقاط شبكية في المحيط، قم بإعداد كل سطر بما في ذلك الهالة المحددة (`halo`).

للتبديل بين المستوى المرجعي والتضاريس والتصحيحات مجتمعة، استخدم `map.setHeightScene({ verticalReference, terrain, corrections })`. عند التحقق من الارتفاع أثناء العرض، اقرأ `position` بعد أن يصبح `status` في `map.getPointView(points).getPointHeight(id)` يساوي `'resolved'`. للتأكد من القيم والوحدات والمستوى المرجعي للبيانات الأصلية قبل تمريرها إلى الخريطة، استخدم `validatePointHeight`. ولتحديد ما إذا كان يمكن عرض الوحدات بعد توحيد القياس، استخدم `evaluatePointHeight`. [الارتفاع والتوزيع المفتوح](../../globe-map/src/height.ts)
