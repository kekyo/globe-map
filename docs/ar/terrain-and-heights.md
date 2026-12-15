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

عند التعامل مع ارتفاعات نطاق واسع، يتم فحص البلاطات المطلوبة من منظور الكاميرا وجلبها عبر التطبيق. يستخدم نموذج OSM `map.getSurfaceTileRequests(...)` لاختيار البلاطات التي تغطي الشاشة، مع إعطاء الأولوية لقراءة المناطق القريبة من قمم الجبال. يتم تسجيل كل بلاطة بصيغة PNG بتنسيق Terrarium، حيث يتم تسجيل الارتفاع في قيم RGB للبكسل. ولتحديد بلاطات الارتفاع مع مراعاة نطاق الارتفاع المسجل مسبقًا للتضاريس، يمكن استخدام `map.getTerrainTileRequests(...)`. [عرض التضاريس في نموذج OSM](../../examples/osm/mountain-terrain.ts) · [بيانات الارتفاع المستخدمة (باليابانية)](../../examples/osm/data/README_ja.md)

تحتوي `data.heightGrids` على `createPng` لقراءة PNGs المستلمة، و`createTxt` و`createJson` لقراءة النصوص أو ملفات JSON الخاصة بالارتفاعات. يمكن توحيد الشبكة على نفس المرجع أو استيفاء حدود البلاطات المتجاورة قبل تمريرها إلى الخريطة عبر `registerTerrain`. لإدارة طلبات التحميل وإعادة المحاولة على مستوى كل بلاطة، احتفظ بحالة الاستحواذ عبر `createAcquisition`، ثم قم بتحديث البلاطات المطلوبة عبر `map.updateTerrainAcquisition`. تتولى التطبيق إدارة اتصالات الشبكة. [النوع المفتوح للشبكة](../../globe-map/src/height-grid-factory-types.ts)

قبل إنشاء القماش، لإعداد الشبكة، يتم تمرير المصنع الذي تم إنشاؤه بواسطة `createHeightGridFactory()` إلى `createGlobeData({ heightGridFactory: factory })`. إذا كنت ترغب في تحرير الشبكة لكل وحدة عمل على نفس مساحة الذاكرة، يمكنك استخدام `createHeightGridScope(factory)`.

## تراكب بيانات ذات معايير ارتفاع مختلفة

إذا اختلف مرجع ارتفاع النقطة عن مرجع رسم سطح الأرض في العرض، فسجّل تصحيحًا باستخدام `data.registerHeightCorrection(...)`. حدّد مرجع الإدخال في `placement.reference` ومعرّف التصحيح في `placement.correctionId` للنقطة، ثم طبّق التصحيح على هذا العرض باستخدام `map.setHeightCorrections([...])`. عند استخدام شبكة تصحيح، تُضاف قيمة بالأمتار تعتمد على خط طول النقطة ودائرة عرضها.

يمكن أيضًا استخدام `heightGridSamplesFromRows()` للشبكات التصحيحية. عند إنشاء نموذج تصحيح باستخدام `data.heightGrids.createModel(geometry)`، قم بتزويد قيم التصحيح بنفس التنسيق إلى `writeRows(rows)` للمُنشئ المُرجع. بالنسبة للنماذج التي تحتوي على نقاط شبكية في المحيط، قم بإعداد كل سطر بما في ذلك الهالة المحددة (`halo`).

للتبديل بين المستوى المرجعي والتضاريس والتصحيحات مجتمعة، استخدم `map.setHeightScene({ verticalReference, terrain, corrections })`. عند التحقق من الارتفاع أثناء العرض، اقرأ `position` بعد أن يصبح `status` في `map.getPointView(points).getPointHeight(id)` يساوي `'resolved'`. للتأكد من القيم والوحدات والمستوى المرجعي للبيانات الأصلية قبل تمريرها إلى الخريطة، استخدم `validatePointHeight`. ولتحديد ما إذا كان يمكن عرض الوحدات بعد توحيد القياس، استخدم `evaluatePointHeight`. [الارتفاع والتوزيع المفتوح](../../globe-map/src/height.ts)
