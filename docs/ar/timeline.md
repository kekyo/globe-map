# استخدام الخط الزمني (ميزة تجريبية)

> هذه الميزة لا تزال تجريبية. قد يتم تغيير الـ API دون إشعار مسبق.

في خط الزمن، يمكنك تتبع أحدث موقع للمعالم الجغرافية أو اختيار وقت سابق لإعادة تشغيل الحركة. يتولى المزود مهام البحث عن السجل وعرضه وإرسال إشعارات التغيير. حتى عند التبديل بين أماكن حفظ السجلات، تظل عمليات التشغيل من التطبيق نفسها.

## اختر مكان حفظ السجل

حتى عند مشاركة `GlobeData` لإدارة البيانات الجغرافية، فإن `PointView` المسؤول عن عرض المعالم الجغرافية يكون مستقلاً لكل خريطة. عند فتح نفس السجل في خريطتين، يمكن متابعة أحدث الموقع في إحداهما وفحص الملاحظات السابقة في الأخرى.

```text
العرض حسب الخريطة PointTimelineDisplay
└─ العمليات المشتركة بين المزودين PointTimelineProvider
   ├─ التنفيذ المدمج ذا الذاكرة المؤقتة
   ├─ المحول القياسي
   │  └─ تمرير السجلات الخارجية باستخدام TypeScript PointTimelineSource
   └─ مزود خارجي يقوم بتنفيذ معالجة العرض بنفسه
```

| المكان والطريقة لتسجيل الملاحظات | اختيار التنفيذ |
| --- | --- |
| تسجيل الملاحظات الموجودة في يد التطبيق دفعة واحدة | سجل الذاكرة المؤقتة المؤكد `PointHistory` |
| تسجيل الملاحظات أثناء استلامها | سجل الذاكرة المؤقتة النشط `PointLiveHistory` |
| يُسجّل الخادم البيانات بشكل مستقل، بينما يحصل التطبيق فقط على الجزء المطلوب للعرض | `PointTimelineSource` مع المُعدّل القياسي |
| يتم فك التشفير والاستيفاء بشكل مستقل بناءً على تنسيق التوزيع | مُزوّد خارجي يطبّق `PointTimelineProvider` مباشرةً |

تُقيّم النسخة المدمجة السجل على ذاكرة WebAssembly (WASM). إذا أمكن تمرير البيانات الخارجية كقيم TypeScript، فيُترك لمُعدّل القياسي مهمة نقل البيانات إلى WASM وإطلاقها. لا يحتاج التطبيق لمعرفة متى يسجّل المُزوّد الخارجي الملاحظات.

[عرض التوقيت الزمني](../../examples/timeline/) يُشغّل عن طريق تنفيذ `npm run dev --workspace=examples/timeline` في جذر المستودع. الخريطة اليسرى تُظهر الموقع الأحدث، بينما الخريطة اليمنى تُظهر موقع التشغيل. مصادر الإرسال الخارجية تعمل كخادم وهمي داخل Web Worker داخل المتصفح.

## إظهار الموقع عند التوقيت المحدد

نستخدم الخريطة المُنشأة بواسطة [وضع علامة على النقطة](./points-and-icons.md#وضع-علامة-عند-نقطة) ومصدر `points`. يرجى تحديد التاريخ والوقت بوقت Unix (التوقيت العالمي الموحد) بالمللي ثانية. أولاً، سننشئ سجلًا لموقع كان في خط الطول 16 غربًا عند الظهيرة، ثم انتقل إلى خط الطول 16 شرقًا بعد 10 ثوانٍ.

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
slider.setAttribute('aria-label', 'الوقت المنقضي منذ البداية (بالمللي ثانية)');
slider.oninput = () => showTime(startUtc + Number(slider.value));
canvas.after(slider);
showTime(startUtc + Number(slider.value));
```

العرض الأول هو الساعة 12:00:05. يظهر السهم عند خط الطول 0 درجة، وعند تحريك الشريط يتحرك يمينًا ويسارًا. `maxGapMs` هو الحد الأقصى لفترات المراقبة التي يسمح التطبيق بالاستيفاء بينها. في هذا المثال، يتم ربط ملاحظتين تنتميان لنفس القسم `'trip'`. عند تجاهل الاستيفاء في العينة العادية، يتم عرض قيمة الملاحظة السابقة مباشرة.

عند تقسيم الملفات وقراءتها، ابدأ بتحميلها باستخدام `data.beginPointHistory()`، وقدم كل جزء إلى `append()`. ترجع `finish()` السجل المحدد.

## التبديل إلى سجل خارجي باستخدام نفس الشريط

هذا مثال على إرجاع السجلين السابقين بشكل غير متزامن بدلاً من مصدر التوزيع. يتم تنفيذ البحث بالوقت والقراءة، ثم يتم تمريرها إلى المتكيف القياسي عبر `data.createPointTimelineProvider()`. بالنسبة للموقع الأحدث، يتم استخدام قائمة النقاط التي تم تقييمها، بينما بالنسبة للعرض السابق، يتم استخدام سجلات المراقبة التي تتضمن ما قبل وبعد موقع التشغيل.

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

يشير السلايدر إلى نفس الوقت، وعند اكتمال الاسترجاع، يظهر السهم في نفس الموقع. ما يتغير هو السجل المستخدم في العرض. لا يتضمن المعالجة نسخ السجلات بين وجهات التخزين المختلفة. عند استدعاء `display.followLatest()`، يتم تتبع القيمة الأحدث للسجل. عند تحريك السلايدر، يتم العودة إلى عرض الوقت المحدد.

تُعيد `seek()` الحالة في نفس المكان. في السجل المخزن في الذاكرة وفي الفترات التي تم الحصول عليها، يتم الانتهاء من التقييم أيضًا في نفس المكان. إذا كان من الضروري الحصول على بيانات من مصدر خارجي، يرجى استخدام `subscribe()` لاستلام إتمام العملية. عند استدعاء دالة القيمة العائدة، تتوقف الإشعارات.

| الحالة | تفاعل الشاشة والتطبيق |
| --- | --- |
| `ready` | تم تأكيد العرض. `count` هو عدد النقاط، و `expiredCount` هو عدد العناصر التي انتهت صلاحيته. يمكن التحقق من الإحداثيات والارتفاع والوقت الأصلي للمراقبة والوقتين اللذين تم استخدامهما في الاستيفاء باستخدام `getSelected(id)`. |
| `pending` | يُحافظ على العرض السابق أثناء الاسترجاع. `requestedTime` هو الوقت المطلوب، وهو `null` أثناء التتبع للأحدث. `displayedTime` هو الوقت المعروض حالياً. |
| `empty` | لا توجد نقاط تطابق الشروط المحددة. |
| `gap` | توجد ثغرات في السجل. لا يتم الاستيفاء عبر الثغرات. |
| `out-of-range` | الوقت المحدد خارج نطاق السجل. |
| `error` | يُحافظ على العرض السابق بسبب فشل التحقق من الاسترجاع أو الإدخال. يمكنك التحقق من `error` وإعادة المحاولة باستخدام `refresh()`. |

## زر التشغيل وعلامات مقياس الوقت

تُحسب موقع التشغيل باستخدام `createTimelineCalculation()`. عند الضغط على الزر، يتم تشغيل التسجيل من الموقع الحالي بسرعة مضاعفة حتى آخر ملاحظة، وعند الضغط مرة أخرى يتم التشغيل من البداية. من مسؤولية التطبيق طلب إطارات وتحديث الشريط المنزلق. في هذا المثال، يتم تراكب القفز التالي أثناء الاسترجاع، وعند اكتمال الاسترجاع، يتم الانتقال إلى الموقع الذي يتوافق مع الوقت المنقضي.

```ts
import { createTimelineCalculation, createTimelineMarksCalculation } from 'globe-map';

const playback = createTimelineCalculation(data.heightGrids);
const play = document.createElement('button');
play.textContent = 'تشغيل بسرعة مضاعفة';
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
], 'جاري التحديد');
console.table(marks.layout(startUtc + 5000));
marks.release();
```

في مثال القياسات، يتم وضع تسميات الطرفين ومoment التحديد على محور زمني بعرض 360 بكسل CSS. إرجاع `layout()` هو وقت كل تسمية وعرضها وترتيبها. يتم تحديد نص التسميات وطريقة رسمها بواسطة التطبيق.

## البحث عن أوقات التسجيل السابقة واللاحقة

عند البحث عن السجل التالي من الموقع عند 5 ثوانٍ من البداية، يتقدم السلايدر حتى 10 ثوانٍ حيث يوجد المراقبة الثانية. نظرًا لأن البحث الخارجي قد يستغرق وقتًا، فإننا نتلقى النتائج باستخدام `await`.

```ts
const nextTime = await display.getAdjacentRecordTime(startUtc + 5000, 'next');
if (nextTime !== null) {
  slider.value = String(nextTime - startUtc);
  showTime(nextTime);
}
```

يمكن اختيار اتجاه البحث من `'previous'` و `'next'`. يتم تخطي السجل الذي يتطابق مع الوقت المحدد، وعند نفاد المرشحين، يُرجع `null`. ما يمكن معرفته عبر `getRange()` هو نطاق السجل الكامل الذي يتم الاحتفاظ به، بينما يُعرف الوقت الأحدث للمراقبة عبر `getLatestTime()`. إذا كانت صلاحية المراقبة بعد آخر سجل، فإن نهايتيهما تختلفان.

لإجراء بحث شامل على وجهات حفظ متعددة، قم بتزويد `combinePointTimelines([left, right])` بعرض كل خريطة. يمكن تحديد أحدث وقت من بين مرشحات كل سجل، وأوقات التسجيل قبل وبعد، والنطاق الذي يغطي الكل. لا يمكن معرفة نقص التسجيلات أو الفترات المشتركة عبر جميع السجلات من خلال طرفي النطاق وحده.

عند البحث عن سجلات الذاكرة المؤقتة وجدول النشر معًا، يمكنك استخدام `data.createRecordTimeQuery()`. قم بإرسال قائمة بالمواعيد أو المواعيد الابتدائية والنهائية والفواصل إلى `data.createRecordTimeSchedule()`, ثم ابحث عن السجلات معًا باستخدام القيمة العائدة بصيغة `{ kind: 'schedule', schedule }`. يُعد `range` نطاق التسجيل، و`latestTime` أحدث وقت، و`resolveRange` نطاق العرض الذي يتضمن وقت الاختيار، بينما `coverageBins` هي عملية فحص توزيع التسجيلات مقسمة بعرض محدد. بعد الانتهاء من الاستخدام، قم باستدعاء `release()` لكل من البحث وجدول النشر. [بحث وقت التسجيل](../../globe-map/src/record-time-types.ts)

## تحقق من الملاحظات التي وصلت لاحقًا

يمثّل `receivedUtcTimeMs` وقت الاستلام ويمثّل `eventUtcTimeMs` وقت الرصد. عند اختيار `clock: 'event'` يمكنك الرجوع إلى الرصد بوقته الأصلي حتى إذا تأخّر وصوله. في المثال التالي تصل بيانات الرصد المسجّلة عند الثانية 5 في الثانية 11. عند إنشاء عرض جديد للخط الزمني، يُغلَق العرض السابق في المشهد نفسه تلقائيًا.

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

تتغير خط الطول عند 2.5 ثانية من 8 درجات غربًا إلى 9.5 درجة غربًا، وتتحول السجل التالي من 10 ثوانٍ إلى 5 ثوانٍ. تظل الملاحظة الأحدث عند 10 ثوانٍ. عند وصول إشعارات بإضافة أو تصحيح السجلات، يتم إعادة تقييم العرض عند الوقت المحدد بنفس الوقت. أثناء التتبع للأحدث، يتم إعادة قراءة القيم الأحدث.

لثبوت نتائج المراقبة المعروضة، قم باستدعاء `display.pin()` بعد اكتمال الاستلام. إذا وصل إشعار تغيير أثناء الثبات، فإن `display.getState().stale` سيصبح `true`. لعكس التغييرات، قم بإلغاء الثبات باستخدام `display.unpin()`.

يقوم `accept()` باستقبال جميع النقاط في تلك اللحظة. إذا كان الاستلام يحتوي فقط على الفروقات (الإضافة، التحديث، الحذف)، استخدم `acceptBatch()`. يمكنك اختيار فترة الاحتفاظ والحد الأقصى للذاكرة في التطبيق. إذا كنت تبحث بناءً على وقت الاستلام، يرجى تحديد `clock: 'arrival'`. قد تتغير القيم الأحدث حتى أثناء إيقاف التسجيل.

### إنهاء التشغيل

تقوم `pointView.followSource()` بإغلاق عرض السجل التاريخي وإعادة الخريطة إلى مصدرها الأصلي `points`. أما لإغلاق العرض فقط، فاستخدم `display.release()`. يقوم كل منهما بإنهاء اشتراكات العرض واستكمال عمليات الاسترجاع غير المكتملة. يُرجى تحرير السجلات التاريخية المشتركة بعد انتهاء آخر مستخدم من استخدامها.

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

## إنشاء مزود خارجي باستخدام TypeScript

### الاتصال بمصدر التوزيع

من هنا، نستخدم مثالاً مستقلاً يعتمد على [عميل الاتصال التجريبي](../../examples/timeline/providers/server-client.ts). ضع الدالة التالية في `examples/timeline/providers/source.ts`. إذا كنت تستخدم مصدر بث خاص بك، قم بتغيير وجهة الاتصال لكل طريقة. يتم تمرير `signal` إلى معالجة الاتصال للسماح بإيقاف العملية عند عدم الحاجة إلى البيانات.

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

قم بالاتصال من تطبيق جهز فيه الخريطة ومصدر النقاط. يبدأ الجزء الذي تحاول فيه التأخير في العرض التجريبي عند 0 مللي ثانية. لرؤية مواقع النقاط عند 2.5 ثانية، وسّط الخريطة على المنطقة التي تظهر عند فتح العرض التجريبي.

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

### اختر تنسيق نتائج القراءة

تُرجع `read()` أحد الخيارات التالية لكل طلب. إذا كانت `request.time` تساوي `null`، فهذا يعني أحدث تتبع. `request.interest` يشير إلى المنطقة الزمنية والمكانية، بينما `request.options` يحدد شروط العرض مثل الاستيفاء والصلاحية.

| الصيغة | ما يُرجعه المصدر | الخيارات في العرض التجريبي |
| --- | --- | --- |
| `PointTimelineSnapshot` | جميع النقاط ومعلومات المراقبة التي تم تقييمها عند الوقت المحدد والمنطقة المستهدفة. كل معرف يُدرج مرة واحدة فقط. | External / Snapshot |
| `PointTimelineWindow` | سجلات المراقبة التي يمكن استعادتها من فترات متصلة تحتوي على الوقت المحدد. يقوم المعيار المتكيف بالاستيفاء باستخدام WASM. | External / Window |

عند إرجاع قائمة النقاط، يتم تحديد الاستيفاء والتسرب من المصدر. حتى في النتائج التي لا تحتوي على نقاط، يجب التمييز بين `empty` و `gap` و `out-of-range`. في حالة فشل الاتصال، يتم رمي استثناء.

التشغيل المتواصل يناسب الحصول على البيانات على فترات. `windowMs` هو نطاق الوقت الذي يتم فيه التحميل المسبق حول موقع التشغيل. يجب أن يكون النطاق المردود ضمن نطاق الطلب، ويتم تقسيمه عند انقطاع التسجيل أو عند تغيير معايير الوقت (`clock`) أو عند تغيير الجيل عند إعادة بدء التسجيل (`generation`). للحصول على تتبع أحدث البيانات، يرجى إرجاع قائمة النقاط.

للنقاط الموجودة عند بداية الفترة، أدرج آخر رصد قبل البداية، وأدرج أيضًا النقاط التي لا تحمل طابعًا زمنيًا. احتفظ بعمليات الحذف داخل الفترة وترتيب الأرصاد المتزامنة وأول رصد بعدها إذا لزم للاستيفاء عند نهايتها. إذا حُذفت نقطة وسُجّلت مجددًا، حدّد في `lifetimes` رقم التسجيل الذي ينتمي إليه أول رصد ترسله. يبدأ العد من 1 افتراضيًا. حافظ على قيمة `segment` الدالة على استمرارية الحركة، ومدة صلاحية الرصد ووقت النشر وطريقة الاستيفاء كما في السجل الأصلي.

يحتفظ المعيار المتكيف بـ 1 فترة لكل عرض. إذا تجاوزت السجل الحد الأقصى لـ `maxBytes`، يتم تحرير تلك الفترة بعد العرض. يمكن التحقق من عدد مرات الاسترجاع، وعدد مرات إعادة الاستخدام، والكمية المحفوظة، وسعة الذاكرة الكلية لـ WASM باستخدام `past.getCacheStats()`.

### إضافة إشعارات التحديث

بعد إنشاء `reader` في مثال الاتصال، أضف الكود التالي، وقدم `updating` كالحجة الأولى لـ `createPointTimelineProvider()`. يتلقى [تطبيق النموذج](../../examples/timeline/providers/demo-source.ts) الإشعارات بنفس الطريقة.

```ts
import type { PointTimelineSource } from 'globe-map';

const updating: PointTimelineSource = {
  ...reader,
  subscribe: (interest, listener) => client.subscribe(interest, listener),
  subscribeIndex: listener => client.subscribeIndex(listener),
};
```

يبدأ `subscribe()` الاشتراك قبل أول قراءة. على المزوّد استدعاء `listener()` بعد أن تصبح السجلات المعدّلة متاحة للقراءة. يجب أن يتيح الكائن المُعاد تغيير شروط الاشتراك عبر `setInterest()` وإلغاء الاشتراك عبر `release()`. يتيح إرسال إشعار عند إعادة الاتصال جلب التغييرات التي حدثت أثناء الانقطاع. إذا كان المزوّد لا يرسل إشعارات، يمكن للتطبيق استدعاء `past.refresh()`.

عندما يتغير فقط الوقت الحالي أو نطاق التسجيل خارج الخريطة، يمكن إخبارك بتغيير نتائج البحث عبر أي `subscribeIndex()`. يمكن للتطبيق الاشتراك في هذه الإشعارات فقط عبر `past.subscribeIndex?.(listener)`.

### اختر التحديثات المتعلقة بالخريطة

يُطلق على المستطيلات التي تُقسّم سطح الأرض إلى خطوط عرض وخطوط طول اسم "البلاطات". تختار `getTimelineTiles()` البلاطات التي تغطي سطح الأرض المرئي مع هوامش، مع مراعاة ميلان ودوران المنظور. بعد إنشاء `past` في مثال الاتصال، أضف الكود التالي:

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

الطائرات التي يمكن رؤيتها حتى خلف سطح الأرض يتم تتبعها عن طريق تحديد معرفها في `trackedIds`. إذا لم يكن من الممكن تحديد المنطقة بأمان، فيمكن الاشتراك في النطاق العالمي الافتراضي. عند تغيير المنطقة، يتم الحصول على قائمة جديدة، لذا ستظهر أيضًا النقاط التي لم تتحرك.

يُبلغ الخادم عن التغييرات التي تؤثر على البلاطات والفترة الزمنية قيد الاشتراك. يشمل ذلك أيضًا الحالات التي تخرج فيها النقطة من المنطقة، أو عندما يعبر المسار المنطقة حتى لو كانت الطرفين خارجها. عند التصحيح أو الحذف، يتم فحص المسار قبل وبعد التغيير. [مثال لاختيار وجهة التوزيع](../../examples/timeline/server/subscriptions.ts)

عند الانتهاء، قم بإيقاف مراقبة الخريطة باستخدام `offView()` و `offIdle()`, وأغلق العرض باستخدام `past.release()`. إذا لم يعد هناك عرض يستخدم عميل الاتصال، قم باستدعاء `client.release()`.

### يجب عليك أيضًا تنفيذ معالجة العرض بنفسك

[تنفيذ External / Custom](../../examples/timeline/providers/demo-provider.ts) يتم من خلال تنفيذ `PointTimelineProvider` مباشرة. قم بإنشاء `PointTimelineRenderer` لكل خريطة باستخدام `createDisplay(target)`, وقم بتحمل مهام البحث عن الوقت، والحصول عليه، والاشتراك فيه، بالإضافة إلى إدارة التحقق والذاكرة المؤقتة المطلوبة.

تُستخدم الدالة `render(request, signal)` لتحويل الطلب المستلم مباشرةً إلى عرض واحد على الهدف `target`. يُستخدم `target.snapshot()` للحصول على قائمة النتائج المُقيّمة، و`target.history()` للحصول على سجل النتائج المُقرّرة. عند الرغبة في عرض نتيجة مختارة من سجل الطلبات الجارية، يُرجى استخدام `target.latest()` للحصول على أحدث قيمة، و`target.evaluation()` للحصول على التقييم عند وقت محدد. [واجهة النشر](../../globe-map/src/point-timeline-types.ts) · [عرض سجل الطلبات الجارية](../../globe-map/src/point-live-projection-types.ts)

الهدف من الرسم يملكه العرض. السجلات ونتائج التحديد على WASM محدودة فقط بتلك التي تم إنشاؤها باستخدام نفس `GlobeData`. الهدف من الرسم يستعير النتائج فقط أثناء المكالمات المتزامنة. يجب تحرير السجلات ونتائج التحديد المؤقتة التي تم إنشاؤها بنفسك باستخدام `finally`، وعند إغلاق العرض، قم بإنهاء الاشتراكات والاتصالات عبر `release()` في الريندر.
