# React में मानचित्र प्रदर्शित करना

React अनुप्रयोगों में `globe-map/react` से दो घटक (components) लोड किए जाते हैं। `GlobeDataProvider` भूगोलीय डेटा को बच्चों (children) को पास करता है, और `GlobeView` उस डेटा को चित्रित करने के लिए एक कैनवास (canvas) बनाता है। इस अध्याय के उदाहरण को आप `npm install globe-map` के साथ React और React DOM का उपयोग करने वाले अनुप्रयोग में लाइब्रेरी को जोड़कर परीक्षण कर सकते हैं।

## पृष्ठ पर मानचित्र को व्यवस्थित करना

इस घटक को पेज पर रखने से जापान पर केंद्रित ग्लोब दिखता है। `GlobeDataProvider` डेटा तैयार करता है और `controls` ड्रैग, माउस व्हील और टच जेस्चर चालू करता है। ऊंचाई CSS से तय करें।

```tsx
import { GlobeDataProvider, GlobeView } from 'globe-map/react';

export const MapPanel = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{ view: { lng: 137, lat: 35, z: 12_000_000, bearing: 0 }, antialias: false }}
      style={{ width: '100%', height: 320 }}
      aria-label="जापान के आसपास का ग्लोब"
      controls
    />
  </GlobeDataProvider>
);
```

सिर्फ़ मैप दिखाने के लिए `controls` हटा दें या उसका मान `false` रखें। `controls={true}` से एक उंगली मैप को खिसकाती है। मैप पर एक उंगली से पेज को ऊपर या नीचे स्क्रॉल करने के लिए पिछले उदाहरण में `controls` की जगह यह प्रॉपर्टी दें।

```tsx
controls={{ touch: { mode: 'cooperative', rotate: false } }}
```

इस सेटिंग से दो उंगलियों से मैप को खिसका सकते हैं और ज़ूम कर सकते हैं। घुमाव और झुकाव बंद रहते हैं। टैप करके जगह चुनने के लिए `touch.onTap` को एक फ़ंक्शन दें। `GlobeView` में [`attachPointerControls` की ही सेटिंग](./view-and-controls.md#टच-जेस्चर) इस्तेमाल कर सकते हैं।

## डेटा तैयार करें और उसे नक्शे पर ओवरले करें

डोमिन और स्थान नामों को प्रदर्शित करने के लिए, आप मानचित्र डेटा के वितरण स्रोत को 'सोर्स' के रूप में रजिस्टर करें और प्रदर्शन विधि को 'लेयर' के रूप में व्यू में निर्दिष्ट करते हैं। अगला एक स्क्रीन का उदाहरण है जो OpenStreetMap के रास्टर टाइल का उपयोग करता है। ऐप के HTML में `<div id="root"></div>` रखें और ब्राउज़र में चलाने के लिए `main.tsx` में निम्नलिखित कोड लिखें।

`GlobeView` के उप-घटक में `useGlobeSession()` को कॉल करने से, उस व्यू की मैप प्राप्त की जा सकती है। इस उदाहरण में `CreditLinks` `map.observeAttributions()` को सब्सक्राइब करता है और प्रदर्शित होने वाले लेयर के स्रोत के अनुसार लिंक और पाठ को अपडेट करता है। [React का useSyncExternalStore](https://react.dev/reference/react/useSyncExternalStore)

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
        aria-label="रेलवे स्टेशन के आसपास का मैप"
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

`value={data}` के ज़रिए Provider को वह डेटा दें जिसमें सोर्स रजिस्टर किए गए हैं। जब `onMapChange` को तैयार नक्शा मिले, तब लेयर जोड़ें। इससे व्यू में दिख रहे क्षेत्र के लिए टाइलें लोड होने लगती हैं। अगर ऐप ने `data` बनाया है, तो उसका इस्तेमाल करने वाली सभी स्क्रीन बंद होने के बाद ऐप ही उसे रिलीज़ करता है। पहले उदाहरण की तरह `value` छोड़ने पर Provider उसे रिलीज़ करता है। [टाइल और श्रेय की सेटिंग](./sources-and-layers.md) · [React का createRoot](https://react.dev/reference/react-dom/client/createRoot)

## एक ही पृष्ठ पर दो मानचित्र रखें

यदि एक Provider के नीचे दो व्यू रखे जाते हैं, तो सोर्स को साझा करते हुए, प्रत्येक दृष्टिकोण और लेयर का चयन किया जा सकता है। ऊपर दिए गए उदाहरण में यदि दोनों व्यू में एक ही टाइल को प्रदर्शित करना है, तो प्रत्येक व्यू के `onMapChange` में एक ही `osm` को संदर्भित करने वाला लेयर जोड़ें। यदि भू-डेटा को भी अलग करना है, तो प्रत्येक व्यू के लिए अलग Provider के साथ घेरें।

अगले उदाहरण में टोक्यो के आसपास के ग्लोब और समग्र नक्शे को साइड-बाय-साइड रखा गया है।

`GlobeView`, `globe-map/react` में परिभाषित है, इसलिए इसे इम्पोर्ट करके संदर्भित करें।
टोक्यो के मैप में `controls` चालू है, इसलिए ड्रैग, माउस व्हील और टच जेस्चर से कैमरा घुमा और खिसका सकते हैं।
ग्लोब के ऊपर व्हील को घुमाने से पेज स्क्रॉल होगा। `controls` को भी प्रदर्शन के दौरान स्विच किया जा सकता है।

```tsx
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const Status = () => {
  const session = useGlobeSession();
  if (session.status === 'error') return <p>{String(session.error)}</p>;
  if (session.status === 'loading') return <p>नक्शा तैयार कर रहे हैं।</p>;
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
      aria-label="टोक्यो के आसपास"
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
      aria-label="संपूर्ण नक्शा"
    />
  </GlobeDataProvider>
);
```

आकार को CSS द्वारा निर्दिष्ट किया जाता है। `className`, `id`, `aria-label`, `onClick` आदि को प्रत्येक कैनवास को पारित किया जाता है।

`GlobeView` के उप-घटक के रूप में लिखे गए घटक, जैसे `Status`, उस नक्शे का संदर्भ ले सकते हैं।
HTML पर, कैनवास सीधे बाद में व्यवस्थित होते हैं। यदि नक्शा और कुंजीपत्र को एक साथ व्यवस्थित करना है, तो दोनों को शामिल करने वाले `GlobeView` को `section` या अन्य के साथ घेरें।

## मैप को संचालित करना

`useGlobeSession()` सबसे निकटतम पैरेंट `GlobeView` की स्थिति को वापस करता है।
`loading` प्रारंभिकरण के दौरान है, `ready` `session.map` में मैप को संचालित करने योग्य स्थिति है, `error` प्रारंभिकरण विफलता है, और `closed` मुक्त किया गया है।
टाइल के लोड होने के पूरा होने का इंतज़ार करने के लिए, मैप के `idle` घटना को सदस्यता लें।

`initialOptions` मैप बनाने के समय की सेटिंग्स हैं।
दृश्य को बदलने के लिए `map.setView(...)` और गुणवत्ता को बदलने के लिए `map.setQuality(...)` का उपयोग करें।
यदि आप एंटी-एलियासिंग जैसे प्रारंभिक सेटिंग्स को बदलकर नई मानचित्र तैयार करना चाहते हैं, तो `GlobeView` में एक अलग `key` निर्दिष्ट करें।

मानचित्र के बाहर के टूलबार आदि से संचालन करने के लिए `onMapChange` का उपयोग करें।
पैरामीटर मानचित्र की तैयारी पूरी होने पर `GlobeMap` और मुक्त करने पर `null` होगा।
मानचित्र का नष्ट होना `GlobeView` द्वारा किया जाता है।

## बिंदु के अपडेट प्राप्त करें

`usePointState`, उस `GlobeView` में प्रदर्शित बिंदुओं में से निर्दिष्ट आइटम के परिवर्तनों को सब्सक्राइब करता है। जब दो स्क्रीन पर अलग-अलग समय को प्ले किया जा रहा हो, तो प्रत्येक समय की स्थिति और विशेषताओं को लौटाता है।
`height` को निर्दिष्ट करने पर, उस दृश्य में चुने गए भूगोल और सुधारों को दर्शाने वाली ऊंचाई भी प्राप्त की जा सकती है।
अगले घटकों को `GlobeView` के बच्चे के रूप में रखने पर, उस नक्शे के `vehicles` सोर्स से `bus` का नाम दिखाया जा सकता है।
अगर केवल स्थिति बदलती है तो नाम दोबारा रेंडर नहीं होता। Provider से मिले डेटा में हर सोर्स का ID अलग होता है।

```tsx
import { usePointState } from 'globe-map/react';

const BusName = () => {
  const point = usePointState('vehicles', 'bus', ['attributes']);
  if (point.status === 'error') return <p>{String(point.error)}</p>;
  if (point.status === 'unprepared') return <p>सोर्स का इंतजार है।</p>;
  if (!point.snapshot) return <p>वाहन अभी रजिस्टर नहीं हुआ है।</p>;
  return (
    <output>{String(point.snapshot.attributes?.name ?? 'नाम नहीं दिया गया')}</output>
  );
};
```

`useGlobeData()` तैयार होने पर सबसे निकटतम Provider का `GlobeData` वापस करता है। उस `addSource` में `points` या `vector` स्रोत जोड़ने से सब्सक्रिप्शन शुरू हो जाती है।
उद्देश्य के स्रोत उपलब्ध रहने तक `status` `ready` रहता है और यदि बिंदु रजिस्टर नहीं किए गए हैं तो `snapshot` `undefined` है [(बिंदु को रजिस्टर करें)](./points-and-icons.md)।

रजिस्टर की गई वाहनों पर बाहरी से प्राप्त अपडेट को प्रतिबिंबित करने के लिए `usePointSourceEffect` का उपयोग करें।
Provider के तुरंत नीचे एक ही रिसेIVING कॉम्पोनेंट रखने से, कई व्यू को एक ही इनपुट मिलेगा। अगले उदाहरण में `subscribe` वह रिसेIVING फ़ंक्शन है जो ऐप प्रदान करता है।
सब्सक्रिप्शन शुरू करते समय एक अनसब्सक्राइब फ़ंक्शन लौटाता है और सब्सक्रिप्शन के दौरान प्रत्येक अपडेट को प्राप्त करने पर `receive` को कॉल करता है।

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

अंतिम आर्गुमेंट में उन मानों को सूचीबद्ध करें जिन पर बदलाव होने पर रिसेIVING को पुनः शुरू करना है।
निर्भर मानों में बदलाव, सोर्स की हटाई गई, या अनमाउंट होने में से किसी भी स्थिति में रिसेIVING अनसब्सक्राइब हो जाती है।
अनसब्सक्राइब करने के बाद पुराने `commands` के साथ अपडेट करने की कोशिश करने पर लौटने वाला मान `false` है।
एक ही ID वाले सोर्स को पुनः बनाए जाने पर, नए सोर्स के साथ रिसेIVING शुरू हो जाती है।

## सर्वर पर रेंडर करना

सर्वर द्वारा उत्पन्न HTML में कैनवास और `loading` स्थिति वाले उप-घटक शामिल हैं।
WebGL और Wasm की पहचान तब होती है जब ब्राउज़र इस HTML को स्वीकार करता है।
यदि पृष्ठ ब्राउज़र के बैक/फॉरवर्ड कैश में संग्रहीत होता है, तो पुनर्स्थापना के बाद भी उसी नक्शे का उपयोग किया जा सकता है [React के hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot)।
