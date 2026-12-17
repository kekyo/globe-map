# عرض الخريطة باستخدام React

في تطبيقات React، يتم استيراد مكونين من `globe-map/react`. يقوم `GlobeDataProvider` بنقل البيانات الجغرافية إلى الأبناء، بينما يقوم `GlobeView` بإنشاء قماش واحد لرسم هذه البيانات. يمكن تجربة مثال هذا الفصل عن طريق إضافة المكتبة إلى التطبيق الذي يستخدم React و React DOM باستخدام `npm install globe-map`.

## تضمين الخريطة في الصفحة

عند إضافة هذا المكوّن إلى الصفحة تظهر كرة أرضية تتمركز حول اليابان. يُعِدّ `GlobeDataProvider` البيانات ويفعّل `controls` السحب وعجلة الفأرة وإيماءات اللمس. حدّد الارتفاع باستخدام CSS.

```tsx
import { GlobeDataProvider, GlobeView } from 'globe-map/react';

export const MapPanel = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{ view: { lng: 137, lat: 35, z: 12_000_000, bearing: 0 }, antialias: false }}
      style={{ width: '100%', height: 320 }}
      aria-label="الكرة الأرضية حول منطقة اليابان"
      controls
    />
  </GlobeDataProvider>
);
```

احذف `controls` أو مرّر `false` لتكون الخريطة للعرض فقط. يسمح `controls={true}` بتحريك الخريطة بإصبع واحد. لتمرير الصفحة عموديًا بإصبع واحد فوق الخريطة، استبدل `controls` في المثال السابق بالخاصية التالية.

```tsx
controls={{ touch: { mode: 'cooperative', rotate: false } }}
```

يتيح هذا الإعداد تحريك الخريطة وتكبيرها وتصغيرها بإصبعين مع تعطيل التدوير والإمالة. مرّر دالة إلى `touch.onTap` لتحديد موقع بالنقر. يقبل `GlobeView` [إعدادات `attachPointerControls` نفسها](./view-and-controls.md#إيماءات-اللمس).

## إعداد البيانات وتغطيتها على الخريطة

لعرض الطرق وأسماء الأماكن، سجّل الجهة التي توفّر بيانات الخريطة بوصفها «مصدرًا»، ثم أضف إلى العرض «طبقة» تحدّد كيفية رسم البيانات. يستخدم المثال التالي بلاطات نقطية من OpenStreetMap لعرض الخريطة في شاشة واحدة. ضع `<div id="root"></div>` في ملف HTML للتطبيق، واكتب الشيفرة التالية في ملف `main.tsx` الذي سيعمل في المتصفح.

يمكن الحصول على خريطة العرض باستخدام `useGlobeSession()` عند استدعاؤها كـ `GlobeView`، حيث تقوم `CreditLinks` في هذا المثال بـ `map.observeAttributions()` لتحديث الروابط والنصوص بناءً على مصادر الطبقات المعروضة. [استخدام useSyncExternalStore في React](https://react.dev/reference/react/useSyncExternalStore)

```tsx
import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { createGlobeData, type GlobeMap } from 'globe-map';
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const data = await createGlobeData();
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

const CreditLinks = ({ map }: { map: GlobeMap }) => {
  const { subscribe, getSnapshot } = map.observeAttributions();
  const credits = useSyncExternalStore(subscribe, getSnapshot);
  if (!credits.length) return null;
  return (
    <div style={{ position: 'absolute', right: 0, bottom: 0, background: 'white' }}>
      {credits.map(({ text, url }) => (
        <span key={JSON.stringify([text, url])}>
          {url ? <a href={url}>{text}</a> : text}{' '}
        </span>
      ))}
    </div>
  );
};

const MapCredits = () => {
  const { map } = useGlobeSession();
  return map ? <CreditLinks map={map} /> : null;
};

const root = createRoot(document.getElementById('root')!);
root.render(
  <GlobeDataProvider value={data}>
    <div style={{ position: 'relative' }}>
      <GlobeView
        initialOptions={{ view: { lng: 136.8815, lat: 35.1709, z: 3000, bearing: 0 }, antialias: false }}
        style={{ display: 'block', width: '100%', height: 320 }}
        aria-label="خريطة المنطقة المحيطة بمحطة القطار"
        controls
        onMapChange={(map) => {
          if (map) map.addLayer({ id: 'basemap', type: 'raster', source: osm });
        }}
      >
        <MapCredits />
      </GlobeView>
    </div>
  </GlobeDataProvider>
);

window.addEventListener('pagehide', (event) => {
  if (event.persisted) return;
  root.unmount();
  data.release();
});
```

مرّر البيانات التي سُجّلت فيها المصادر إلى Provider باستخدام `value={data}`. عندما تتلقى `onMapChange` الخريطة الجاهزة، أضف الطبقات ليبدأ تحميل بلاطات المنطقة الظاهرة. إذا أنشأ التطبيق الكائن `data` فعليه تحريره بعد إغلاق جميع الشاشات التي تستخدمه. إذا حذفت `value` كما في المثال الأول، يتولى Provider تحرير البيانات. [إعداد البلاطات والإسناد](./sources-and-layers.md) · [دالة createRoot في React](https://react.dev/reference/react-dom/client/createRoot)

## وضع خريطتين على نفس الصفحة

ضع عرضين تحت مكوّن Provider واحد لمشاركة المصادر مع اختيار طبقات وموضع كاميرا مستقلّين لكل عرض. لعرض البلاطات نفسها في المثال السابق، أضف في `onMapChange` لكل عرض طبقة تشير إلى المصدر `osm` نفسه. إذا أردت فصل البيانات الجغرافية أيضًا، فضع كل عرض داخل مكوّن Provider مستقل.

في المثال التالي، يتم عرض الكرة الأرضية للمنطقة المحيطة بتوكيو جنبًا إلى جنب مع الخريطة الكاملة.

نظرًا لأن `GlobeView` مُعرَّف في `globe-map/react`، قم باستيراده واستخدامه.
تستخدم خريطة طوكيو `controls` بحيث يمكنك تحريك الكاميرا بالسحب وعجلة الفأرة وإيماءات اللمس.
عند تدوير العجلة فوق الخريطة الكاملة، يتم تمرير الصفحة. يمكن التبديل بين `controls` حتى أثناء العرض.

```tsx
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const Status = () => {
  const session = useGlobeSession();
  if (session.status === 'error') return <p>{String(session.error)}</p>;
  if (session.status === 'loading') return <p>جاري إعداد الخريطة.</p>;
  return null;
};

export const Maps = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{
        antialias: false,
        view: { lng: 139.7, lat: 35.7, z: 200_000, bearing: 0 },
      }}
      style={{ width: '100%', height: 320 }}
      aria-label="منطقة طوكيو"
      controls
    >
      <Status />
    </GlobeView>
    <GlobeView
      initialOptions={{
        antialias: false,
        view: { lng: 0, lat: 0, z: 20_000_000, bearing: 0 },
      }}
      style={{ width: '100%', height: 180 }}
      aria-label="الخريطة الكاملة"
    />
  </GlobeDataProvider>
);
```

يتم تحديد الحجم باستخدام CSS. يتم تمرير `className`، `id`، `aria-label`، `onClick` وغيرها إلى كل قماش.

يمكن للقطع المكتوبة كـ `GlobeView`، مثل `Status`، أن تشير إلى تلك الخريطة.
تظهر القماش مباشرة بعد القماش في HTML. إذا كنت ترغب في تجميع الخريطة والتفسير، يرجى وضع كل منهما داخل `GlobeView` المحاط بـ `section` أو ما شابه.

## تحريك الخريطة

يعيد `useGlobeSession()` حالة أقرب `GlobeView` للأبوة.
`loading` أثناء التهيئة، `ready` في حالة القدرة على تحريك الخريطة عبر `session.map`، `error` في حالة فشل التهيئة، و`closed` في حالة الإفراج.
عند الانتظار حتى اكتمال تحميل البلاطة، اشترك في حدث `idle` للخريطة.

`initialOptions` هي الإعدادات عند إنشاء الخريطة.
لتغيير المنظور أثناء العرض استخدم `map.setView(...)`، ولتغيير جودة الصورة استخدم `map.setQuality(...)`.
عند إعادة رسم الخريطة بتغيير الإعدادات الأولية مثل التظليل المضاد للحواف، يتم تحديد `key` مختلف في `GlobeView`.

للتحكم من شريط الأدوات خارج الخريطة، يتم استخدام `onMapChange`.
المتغير هو `GlobeMap` عند جاهزية الخريطة، و `null` عند تحريرها.
تقوم `GlobeView` بتدمير الخريطة.

## استقبال تحديثات المواقع

`usePointState` يقوم بمتابعة التغييرات في العناصر المحددة من المواقع المعروضة في `GlobeView`. عند إعادة تشغيل أوقات مختلفة على شاشتين، فإنه يعيد موقع وخصائص كل وقت.
عند تحديد `height`، يمكن أيضًا الحصول على الارتفاع الذي يعكس التضاريس والتصحيحات المختارة في ذلك العرض.
عند وضع المكونات التالية كـ أطفال لـ `GlobeView`، يمكن عرض اسم `bus` من مصدر `vehicles` في تلك الخريطة.
حتى لو تغيرت المواقع فقط، لن يتم إعادة التصيير لعرض الاسم. معرف المصدر فريد ضمن البيانات التي يمررها Provider.

```tsx
import { usePointState } from 'globe-map/react';

const BusName = () => {
  const point = usePointState('vehicles', 'bus', ['attributes']);
  if (point.status === 'error') return <p>{String(point.error)}</p>;
  if (point.status === 'unprepared') return <p>في انتظار المصدر.</p>;
  if (!point.snapshot) return <p>لم تُسجّل المركبة بعد.</p>;
  return (
    <output>{String(point.snapshot.attributes?.name ?? 'لم يحدّد الاسم')}</output>
  );
};
```

بعد اكتمال التهيئة يعيد `useGlobeData()` كائن `GlobeData` الخاص بأقرب مكوّن Provider. يبدأ الاشتراك عند استخدام `addSource` لإضافة مصدر من نوع `points` أو `vector`.
بينما يوجد المصدر المستهدف، يصبح `status` مساويًا لـ `ready`، وإذا لم يتم تسجيل المَعْلم الجغرافي، فإن `snapshot` يكون `undefined` [(للتسجيل)](./points-and-icons.md).

للتحديثات التي تصل من الخارج إلى المركبات المسجلة مسبقًا، استخدم `usePointSourceEffect`.
إذا وضعنا مكونًا واحدًا مباشرةً تحت Provider، فإن الإدخال الواحد يصل إلى عدة عروض. دالة `subscribe` في المثال التالي هي دالة الاستقبال التي يوفرها التطبيق.
عند بدء الاشتراك، يتم إرجاع دالة للإلغاء، ويتم استدعاء `receive` في كل مرة يتم فيها استقبال تحديث واحد أثناء الاشتراك.

```tsx
import type { PointUpdate } from 'globe-map';
import { usePointSourceEffect } from 'globe-map/react';

type Subscribe = (receive: (update: PointUpdate) => void) => () => void;

const VehicleFeed = ({ subscribe }: { subscribe: Subscribe }) => {
  usePointSourceEffect(
    'vehicles',
    (commands) =>
      subscribe((update) => {
        commands.updateMany([update]);
      }),
    [subscribe]
  );
  return null;
};
```

يتم ترتيب القيم التي نرغب في إعادة الاستقبال عند تغييرها في الحجة الأخيرة.
يتم إلغاء الاشتراك سواء تغيرت قيمة المعتمدة، أو تم حذف المصدر، أو تم إلغاء التثبيت.
عند محاولة التحديث باستخدام `commands` القديمة بعد الإلغاء، فإن القيمة العائدة هي `false`.
عند إعادة إنشاء مصدر بنفس المعرف، يبدأ الاشتراك مع المصدر الجديد.

## الرسم على الخادم

يتضمن HTML الذي ينشئه الخادم مساحة الرسم والمكوّنات الفرعية في الحالة `loading`.
يتم تهيئة WebGL و Wasm بعد أن يتبنى المتصفح هذا HTML.
في حال حفظ الصفحة في ذاكرة التخزين المؤقت للعودة للأمام والخلف في المتصفح، يمكن استخدام نفس الخريطة بعد الاستعادة [React hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot).
