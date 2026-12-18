# الإضاءة والنجوم وجودة التصيير

يمكنك تثبيت اتجاه الضوء بالنسبة للكاميرا، أو تحديد التاريخ والوقت لإضاءة السطح من اتجاه الشمس. المثال التالي يضيف إلى `main.ts` الذي يرسم مستطيلًا على خط الاستواء في الدليل التعليمي [رسم مستطيل على الكرة الأرضية](./tutorial.md#رسم-مربع-على-الكرة-الأرضية).

## التبديل بين النهار والليل

وجّه الكاميرا نحو خط الطول 0 درجة عند خط الاستواء، وقارن مظهر سطح الأرض ظهر يوم 20 مارس بمظهره بعد 12 ساعة. حدّد وقت يونكس بالتوقيت العالمي المنسق (UTC) بالمللي ثانية باستخدام `utcTimeMs`.

```ts
const noon = Date.UTC(2026, 2, 20, 12);
const midnight = noon + 12 * 60 * 60 * 1000;
map.setLighting({ mode: 'sunlight', utcTimeMs: noon, ambient: 0.12, softness: 0.2 });
map.setStars({ ...map.getStars(), brightness: 0.6 });

const changeTime = document.createElement('button');
changeTime.textContent = 'التبديل بين النهار والليل';
let isDay = true;
changeTime.onclick = () => {
  isDay = !isDay;
  map.setSunlightTime(isDay ? noon : midnight);
};
canvas.after(changeTime);
```

![الكرة الأرضية من نفس خط العرض والارتفاع. على اليسار، السطح أزرق ومضاء في الظهيرة، وعلى اليمين، السطح مظلم بعد 12 ساعة.](../../images/sunlight.png)

`ambient` هو سطوع الأماكن التي لا يسقط عليها الضوء مباشرةً، بينما `softness` هو نعومة حدود التباين بين الضوء والظلام. يتغير الوقت والتاريخ عند استدعاء `setSunlightTime` في التطبيق. حتى عند تحريك نقطة النظر، تظل اتجاه الشمس بالنسبة للوقت المحدد ثابتة. بينما يثبت `fixed` المستخدم في الدليل التعليمي اتجاه الضوء بالنسبة لاتجاه الكاميرا، فإن استخدام `map.setLighting({ mode: 'none' })` يرسم الألوان الأصلية للبلاطات كما هي.

يمكن إعداد النجوم بشكل منفصل عن إضاءة سطح الأرض. بما أن `setStars` يتلقى إعدادات كاملة، فيجب استخدام `getStars()` لانتزاع القيم الحالية عند الرغبة في تعديل جزء فقط من الإعدادات.

لإظهار إعدادات الإضاءة على الشاشة، قم بقراءة القيمة الحالية باستخدام `getLighting()`. إذا كنت ترغب في ربط لوحة الإعدادات بالخرائط، يمكنك الاشتراك في `observeLighting()` و `observeStars()`. كلاهما يُبلغ عند تغيير الإعدادات، مما يلغي الحاجة لإعادة كتابة لوحة الإعدادات مع كل حركة للكاميرا.

## ظلال المباني والظلال التي تلقيها المباني

عند ضبط الإضاءة على `fixed` أو `sunlight`، تزداد سطوع الجدران والأسطح المواجهة للضوء. حتى الجدران المواجهة للخلف تظهر اختلافات في السطوع بناءً على اتجاه السطح. يمكن استخدامها مع مباني MVT وطبقة `fill` التي تحدد الارتفاع.

لرسم الظلال التي تلقيها المباني على الأرض أو المباني المجاورة، قم بتعيين `shadowStrength`. حتى في نفس المبنى، ستسقط الظلال على الأسطح التي يحجبها الضوء، مثل جدران الأفنية الداخلية.

```ts
map.setLighting({
  mode: 'fixed',
  directionToLight: [-0.6, 0.6, 1],
  ambient: 0.25,
  softness: 0.2,
  extrusionShading: true,
  shadowStrength: 0.75,
});
```

يحدد `shadowStrength` كثافة الظلال في نطاق من 0 إلى 1. القيمة الافتراضية هي 0، وفي هذه الحالة يتم تخطي عملية رسم الظلال. عند تعيين القيمة إلى 1، يبقى فقط السطوع المحدد بواسطة `ambient` على الأسطح التي يحجبها الضوء بالكامل.

لرسم حدود الظل بدقة عالية، استخدم `map.setQuality({ shadowQuality: 'high' })`. تصبح الصور المخصصة للظلال من 1024×1024 بكسل إلى 2048×2048 بكسل، مما يزيد من استخدام ذاكرة وحدة معالجة الرسومات (GPU) والحمل الرسومي. يمكن إعادة ضبط الجودة إلى المستوى القياسي أثناء العرض باستخدام `map.setQuality({ shadowQuality: 'standard' })`. في نموذج OSM، يتم عرض الظل عبر `Cast building shadows`، ويتم تبديل جودة الصورة عبر `High-quality shadows`.

عند الرغبة في تلوين الجدران والأسقف بألوان ثابتة، قم بتعيين `extrusionShading` إلى `false`. ستصبح الجدران أغمق من الأسقف، ويمكن تعديل كثافة الظلال التي تلقيها المباني باستخدام `shadowStrength`.

## جودة العرض والحجم الفعلي للتصيير

يُمرر `setQuality` العناصر المراد تعديلها. في المثال التالي، يتم تحديد النسبة العليا للبكسلات المستخدمة في التصيير إلى 1. حتى على الشاشات عالية الكثافة، يبقى حجم عرض الكرة الأرضية كما هو محدد عبر CSS.

```ts
const stopInfo = map.on('render', () => {
  const info = map.getRenderingInfo();
  console.log(info.width, info.height, info.wasm, info.antialias);
  stopInfo();
});
map.setQuality({ maxPixelRatio: 1, textureFiltering: 'trilinear' });
```

`width` و `height` هما عدد البكسل الفعلي في منطقة التخزين المؤقت للتصيير. `tileResolutionScale` هو عامل التكبير الذي يحدد مدى دقة بلاطات الصور المختارة بالنسبة للشاشة. يُحدد `geometryErrorPixels` الخطأ المسموح به على الشاشة عند تقريب السطح المنحني باستخدام مثلثات؛ فكلما قلّ القيمة، زادت الحاجة إلى أشكال أكثر تفصيلاً.

تقوم `createGlobeData({ wasm: 'auto' })` باختيار `'simd'` إذا كان المتصفح يدعم معالجة القيم المتعددة في أمر واحد عبر SIMD، أو `'scalar'` في الحالات الأخرى. `'auto'` هي القيمة الافتراضية. يمكن التحقق من الطريقة المختارة في كل عرض باستخدام `map.getRenderingInfo().wasm`.

لتنعيم الحواف اضبط `antialias` ضمن `options` عند استدعاء `data.createGlobeMap(canvas, options)`. يسري الإعداد عندما تحصل مساحة الرسم على سياق WebGL2 لأول مرة. يتطلب التصيير متعدد العينات في globe-map الإضافة `OES_shader_multisample_interpolation`. يستخدم الدرس التعليمي `antialias: false`. [مواصفات إضافة WebGL](https://registry.khronos.org/webgl/extensions/OES_shader_multisample_interpolation/) · [خيارات تهيئة الكرة الأرضية](../../globe-map/src/types.ts)

## قياس أداء التصيير في ظروف متطابقة

يمكن استخدام `createBenchmark` في `globe-map/benchmark` لتحديد عدد النقاط، عدد التحديثات، وحركة الكاميرا لقياس عدة إطارات. قم بإعداد PNG المستخدم في "عرض بلاطة نقطية" في `public/tiles/0/0/0.png`، وأضف المثال التالي. يتم تعطيل التصفير في البداية حتى في قماش القياس باستخدام `getContext`. [إعداد بلاطة العينة](./sources-and-layers.md#عرض-البلاطات-النقطية)

```ts
import { createBenchmark } from 'globe-map/benchmark';

const benchCanvas = document.createElement('canvas');
benchCanvas.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(benchCanvas);
benchCanvas.getContext('webgl2', { alpha: false, antialias: false });

const session = await createBenchmark(benchCanvas, {
  wasm: 'scalar', pointCount: 200, updatedPointCount: 100,
  seed: 1, warmupFrames: 5, frames: 30, cameraMotion: true,
  reference: 'local-example',
  source: {
    tilingScheme: 'web-mercator', urlTemplate: '/tiles/{z}/{x}/{y}.png',
    tileSize: 256, minZoom: 0, maxZoom: 0,
  },
  onState: (state) => {
    if (state === 'completed' || state === 'aborted') {
      const report = session.getResult();
      console.log(report?.valid, report?.frames.length, report?.reason);
    }
  },
});
session.start();
window.addEventListener('pagehide', () => session.release(), { once: true });
```

يُسجّل 30 إطارًا باستثناء أول 5 إطارات. عند الاكتمال، تظهر `true` و `30` في بداية وحدة التحكم. إذا تم إخفاء التبويب أو تغيير أبعاد الكانفاس أثناء القياس، يتم إيقاف التسجيل، ويتم إدراج السبب في النتيجة. عند المقارنة، استخدم نفس البلاطة، عدد المَعلم الجغرافي، حجم الشاشة، وبذرة العشوائية، وقم بتسمية `reference` باسم يمكنه تمييز البيئة أو عملية البناء.

عند الرغبة في قياس المصادر الفعلية المستخدمة في التطبيق أو عمليات الكاميرا، يُستخدم `createObservedGlobeData` الموجود في `globe-map/benchmark` نفسه. بعد تسجيل البيانات وإنشاء العرض باستخدام `createObservedView`، يبدأ التسجيل عند استدعاء `setRecording(true)` من القيمة العائدة، مما يتيح استقبال قيم القياس لكل إطار عبر دالة الاستدعاء. يمكن التحقق من موارد الذاكرة وموارد التصيير في تلك اللحظة عبر `resources()`. أما عند الرغبة في قياس حساب وقت التشغيل وحساب القياسات فقط، فيُستخدم `createObservedTimelineCalculation` و `createObservedTimelineMarksCalculation`. [معلمات وقيم إرجاع واجهة القياس](../../globe-map/src/benchmark.ts)

## قياس عدد أوامر الرسم ووقت المعالجة على وحدة الرسوميات

استدعِ `startGpuMeasurement()` في عرض أنشأته باستخدام `createObservedView` لبدء قياس أداء WebGL. يقيس المثال التصيير الأول على لوحة رسم جديدة. يمكنك قياس كل عرض على حدة بمعزل عن `setRecording`.

```ts
import { createObservedGlobeData } from 'globe-map/benchmark';

const surface = document.createElement('canvas');
surface.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(surface);
const dataset = await createObservedGlobeData();
const view = dataset.createObservedView(surface, {
  view: { lng: 0, lat: 0, z: 12000000, bearing: 0 },
}, () => {}, () => {});
try {
  const interval = view.startGpuMeasurement();
  await new Promise<void>((resolve) => {
    const off = view.map.on('idle', () => {
      off();
      resolve();
    });
  });
  const result = await interval.stop();
  console.log(result.drawArrays, result.drawElements, result.submitMs);
  console.log(result.peakTextureBytes, result.samples, result.status);
} finally {
  view.map.release();
  dataset.release();
}
```

يتوقف العدّ فور استدعاء `stop()`. انتظر النتيجة قبل بدء قياس آخر. مهلة الانتظار الافتراضية خمس ثوانٍ. استخدم `startGpuMeasurement(1000)` لتحديدها بثانية واحدة.

| المقياس | قراءة النتيجة |
| --- | --- |
| أوامر الرسم | يحصي `drawArrays` و`drawElements` أوامر الرسم العادية، ويحصي `drawArraysInstanced` و`drawElementsInstanced` أوامر رسم نسخ متعددة من الشكل دفعة واحدة. |
| وقت المعالج المركزي | يجمع `submitMs` وقت استدعاء أنواع أوامر الرسم الأربعة بالمللي ثانية. |
| البرامج | يحصي `programCreations` البرامج المُنشأة خلال القياس، ويحصي `programs` البرامج المتبقية عند انتهائه. |
| حجم الأنسجة | يبيّن `textureBytesAtStart` و`textureBytes` و`peakTextureBytes` الحجم بالبايت عند البداية والنهاية وفي الذروة على الترتيب. |

يُحسب حجم الأنسجة من أبعادها وتنسيقاتها. يشمل ذلك الأنسجة ثنائية الأبعاد بتنسيقات RGBA8 وRGBA32F وR32F وR32UI، بما فيها الصور المصغّرة وصورة ألوان المشهد. تُستبعد مخازن العمق والتصيير. تختلف هذه القيمة عن استهلاك الذاكرة الفعلية لوحدة الرسوميات أو ذاكرة WebAssembly. يعرض `view.resources().gpu` الحجم الحالي وعدد البرامج حتى خارج فترة القياس.

يسرد `samples` النتائج بترتيب الإطارات. عندما تكون قيمة `status` هي `ready`، يبيّن `ms` الوقت المنقضي على وحدة الرسوميات بالمللي ثانية، بما فيه وقت انتظار الأوامر. وإلا تكون قيمة `ms` هي `null` ويبيّن `status` السبب. تعني `unsupported` غياب [امتداد التوقيت في WebGL](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/)، و`disjoint` انقطاع استمرارية الساعة، و`timeout` انتهاء المهلة. تجنّب إجراء قياسين متزامنين للوقت المنقضي في سياق WebGL نفسه.

تكون قيمة `result.status` لفترة القياس عادةً `complete`. تتغيّر إلى `context-lost` عند فقدان السياق وإلى `released` عند إغلاق العرض. تُلغى الاستعلامات المعلّقة في الحالتين. يمكنك بدء قياس جديد بعد استعادة السياق.

## علاقة الترتيب بين المباني والتسميات

بحال افتراضي، إذا كان هناك مباني في المقدمة، فإن الأجزاء المتداخلة من أسماء الأماكن وأسماء الطرق التي تتداخل مع المباني تُخفى. حجم النص ثابت على الشاشة. تسميات الأماكن والطرق بصيغة MVT ورموز نقاط الاهتمام (POI) تتجه نحو الكاميرا بناءً على عمق النقطة التي تم وضعها. الصور التي تم ضبطها باستخدام `setLineLabels()` تتبع عمق المسار على طول المسار. تُصوّر النصوص الموجودة في الصور النقطية (Raster) على السطح الأرضي مع الصورة نفسها.

عندما تقع النقاط التي تشير إلى المرافق أو العناوين داخل مبنى واحد مرسوم على نفس الخريطة الأساسية MVT، فإن النص والرموز ستظهر حتى لو تراكمت على السقف أو الجدران. إذا كان هناك مبنى آخر في المقدمة، فإن المناطق المتراكمة ستختفي. بالنسبة للنقاط الموجودة في الأفنية الداخلية أو على حدود المباني، أو النقاط التي تنتمي إلى عدة مباني، يتم استخدام العلاقات الأمامية والخلفية العادية.

عند الرغبة في عرض التسميات أمام المباني حتى لو كانت مخفية خلف التضاريس أو الأفق، قم بتعيين `labelDepthMode: "overlay"` أثناء إنشاء الخريطة. للتبديل في الخريطة المعروضة، استخدم `map.setLabelDepthMode("overlay")`، ويمكنك العودة إلى الوضع الأصلي باستخدام `"scene"`. في نموذج OSM، يمكن التبديل عبر خيار `Always show labels in front` في العرض المتجهي.
