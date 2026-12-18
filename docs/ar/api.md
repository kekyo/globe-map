# نظرة عامة على واجهة البرمجة العامة

إذا كنت تنشئ خريطتك الأولى، فاتبع الدرس التعليمي لعرض الكرة الأرضية وإضافة الدبابيس والخطوط إلى الخريطة. إذا كانت لديك خريطة بالفعل، فاختر المهمة المطلوبة من الجدول. [الدرس التعليمي](./tutorial.md)

## علاقة البيانات بالعرض

يُسجّل مصدر توزيع بلاطات الخريطة أو إحداثيات النقاط كـ «مصدر» في `GlobeData` الذي تُرجعه `createGlobeData()`. `GlobeMap` الذي تُرجعه `data.createGlobeMap(canvas, options)` هو «عرض» يتوافق مع قماش واحد. عند إضافة «طبقات» إلى العرض، يتم تحديد كيفية رسم كل مصدر. يمكن رسم نفس المصدر كخط في عرض معين وكملء ملون في عرض آخر.

| ما تريد فعله | واجهة برمجة التطبيقات التي يتم استدعاؤها | طريقة الاستخدام |
| --- | --- | --- |
| معرفة الطبقات قبل فتح الخريطة | `readMvtMetadata` | [البلاطات المتجهة](./sources-and-layers.md) |
| تحميل بلاطات الارتفاع للعرض الحالي | `map.createTerrainProvider` | [التضاريس](./terrain-and-heights.md) |
| استيراد معالم GeoJSON | `convertGeoJson`, `source.replaceGeometry` | [المتجهات](./vector-layers.md) |
| تصفية المعالم ووصل الخطوط | `setFeatureFilter`, `getDisplayedFeatureIds`, `getJoinedLines` | [البلاطات المتجهة](./sources-and-layers.md) |
| اختيار الأيقونات والتسميات | `map.setSymbolLayout`, `map.pickSymbol` | [النقاط والأيقونات](./points-and-icons.md) |
| تغيير ارتفاع المباني وتمييزها | `setBuildingMode`, `getBuildingScale`, `setBuildingHighlight` | [البلاطات المتجهة](./sources-and-layers.md) |
| قياس عدد أوامر الرسم ووقت معالجة الرسومات | `view.startGpuMeasurement`, `view.resources` | [الرسم](./rendering.md) |
| إظهار الإسناد عن طريق تراكب بلاطات الخريطة | `data.addSource`, `map.addLayer`, `map.getAttributions` | [المصدر والطبقة](./sources-and-layers.md) |
| تحديث إحداثيات وخصائص النقطة وتغيير الأيقونة | استخدام `updateMany` و `observePoint` لمصدر النقاط، و `setFeatureStyles` لطبقة الأيقونات | [النقاط والأيقونات](./points-and-icons.md) |
| رسم الطرق والمباني وقراءة الخصائص عند النقر | `replaceFeatures` للمصدر المتجهي و`pickExtrusion` للطبقة و`pickBuilding` لخريطة البلاطات | [المعالم الجغرافية التي تم تجهيزها ذاتيًا](./vector-layers.md) · [المعالم الجغرافية داخل بلاطات التوزيع](./sources-and-layers.md#فحص-خصائص-المعالم-المحمّلة) |
| تحريك المنظور وربط الموضع على الشاشة بالإحداثيات الجغرافية | `map.setView`, `map.project`, `map.unproject`, `map.pickSurface` | [المنظور والتحكم](./view-and-controls.md) |
| تغيير الموقع أو المظهر تدريجيًا | `interpolation` في القيمة المحدّثة و`getPointState` لمصدر النقاط | [الاستيفاء](./interpolation.md) |
| قراءة الارتفاعات وإعطاء ارتفاعات للسطح الأرضي والنقاط | `heightGridSamplesFromRows`, `data.heightGrids`, `data.registerTerrain`, `map.setHeightScene` | [التضاريس والارتفاعات](./terrain-and-heights.md) |
| تسجيل الملاحظات وعرض الحالة في الوقت المحدد | `data.createPointHistory`, `data.createPointLiveHistory`, `map.getPointView`, `data.createRecordTimeQuery` | [السجل والخط الزمني](./timeline.md) |
| اختيار مصدر الإضاءة، النجوم، وجودة الصورة | `map.setLighting`, `map.setStars`, `map.setQuality`, `map.getRenderingInfo` | [إعدادات التصيير والقياسات](./rendering.md) |

يمكن سرد المصادر المسجلة باستخدام `data.getSources()`، ويمكن الحصول عليها باستخدام `data.getSource(id)` إذا كان معرفها معروفًا. ترجع `map.getLayers()` طبقات العرض من الأسفل إلى الأعلى، بينما ترجع `map.getLayer(id)` طبقة واحدة. عند إغلاق الخريطة، استدعِ `map.release()`، وعند الانتهاء من استخدام جميع العروض المشتركة، حرر البيانات أيضًا باستخدام `data.release()`.

## استقبال تغييرات الشاشة

اشترك في الأحداث باستخدام `map.on(eventName, listener)`. استخدم `viewchange` لمزامنة الواجهة مع العرض، و`render` لتنفيذ عملية مع كل إطار، و`idle` لتنفيذها بعد انتهاء طلبات المنطقة الظاهرة. يشير `error` إلى أخطاء مثل تعذّر جلب بلاطة. ويشير `contextlost` إلى فقدان سياق WebGL و`contextrestored` إلى استعادته.

يمكن استلام تغييرات قائمة الطبقات عبر `layerschange`. يُعرض القيمة الحالية لعمود الإسناد باستخدام `map.getAttributions()`، ويتم إعادة القراءة عند وصول إشارة `attributionschange`. تصل هذه الإشارة عند تغيير مصدر العرض أثناء التبديل بين الطبقات أو تحميل إعدادات توزيع البلاطات (TileJSON). يتم استلام تغييرات مصدر البيانات المشتركة عبر `data.on('sourceschange', ...)`. يمكن إلغاء الاشتراك في الإشارة عن طريق استدعاء الدالة التي أعادها `on`.

تُرجع دوال `observeLayers()` و `observeAttributions()` قارئًا للقيمة الحالية `getSnapshot()` و مشتركًا في التغييرات `subscribe()`. المثال التالي يعرض قائمة الطبقات مرة واحدة في البداية، ويقوم بتحديثها فقط عند تغيير الترتيب أو التكوين.

```ts
const layers = map.observeLayers();
const showLayers = () => console.log(layers.getSnapshot().map(layer => layer.id));
showLayers();
const stop = layers.subscribe(showLayers);
// قم باستدعاء stop() عند إغلاق القائمة.
```

## وجهة الاستيراد

| وجهة الاستيراد | واجهة API الرئيسية |
| --- | --- |
| `globe-map` | دوال لإنشاء بيانات الكرة الأرضية `createGlobeData`، ووظائف للتعامل مع شبكات الارتفاع وأوقات التشغيل، وأنواع TypeScript مثل `GlobeMap` و `PointInput`. [التعريفات المفتوحة](../../globe-map/src/index.ts) |
| `globe-map/controls` | يفعّل `attachPointerControls` السحب وعجلة الفأرة وإيماءات اللمس. استخدم `touch` في `PointerControlsOptions` لضبط تمرير الصفحة وزاوية بدء الدوران وإشعارات النقر. [التحكم بالإشارة](./view-and-controls.md#التحكم-بالمؤشر) |
| `globe-map/react` | يمكن مشاركة البيانات باستخدام `GlobeDataProvider` و `GlobeView` والوحدات المقترنة، والتحكم في الخريطة من مكونات React. [عرض الخريطة باستخدام React](./react.md) |
| `globe-map/benchmark` | يمكن إعادة إنتاج نفس ظروف التصيير باستخدام `createBenchmark`. عند قياس خريطة التطبيق نفسه، استخدم `createObservedGlobeData`. [قياس التصيير](./rendering.md#قياس-أداء-التصيير-في-ظروف-متطابقة) |
