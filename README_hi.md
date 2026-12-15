# globe-map

ब्राउज़र में 3D ग्लोब दिखाने के लिए JavaScript लाइब्रेरी

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/globe-map.svg)](https://www.npmjs.com/package/globe-map)

---

[English](./README.md) · [العربية](./README_ar.md) · [Español](./README_es.md) · [Français](./README_fr.md) · हिन्दी · [日本語](./README_ja.md) · [한국어](./README_ko.md) · [Português](./README_pt.md) · [Русский](./README_ru.md) · [简体中文](./README_zh-CN.md)

> इस पेज का जापानी से स्वचालित अनुवाद किया गया है। इसमें त्रुटियाँ हो सकती हैं। सुधार के लिए आप पुल रिक्वेस्ट भेज सकते हैं।

## globe-map क्या है?

globe-map ब्राउज़र में एक ऐसा 3D ग्लोब दिखाता है जिसे आप माउस से घुमा सकते हैं। इसमें कैमरे को पृथ्वी की सतह से कुछ दूरी पर रखकर दृश्य बनाया जाता है। इस प्रक्षेपण को vertical near-sided perspective कहते हैं। Google Earth की तरह आप सतह को सीधे ऊपर से या किसी कोण से देख सकते हैं।

थोड़े से HTML और JavaScript से आप अपने ऐप में ग्लोब जोड़ सकते हैं। माउस से दृश्य के केंद्र का अक्षांश और देशांतर बदलें, ज़ूम करें या ग्लोब घुमाएँ। सतह पर आप इमेज टाइलें, सड़कें, इमारतें और स्थानों के आइकन भी दिखा सकते हैं।

आप सीधे OpenStreetMap का नक्शा भी दिखा सकते हैं।

![ग्लोब के केंद्र में पूर्वी एशिया है। जापान का द्वीपसमूह और दक्षिण-पूर्व एशिया के द्वीप दिखाई दे रहे हैं।](./images/openstreetmap-globe.png)

[नक्शे का डेटा © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

![नागोया स्टेशन की रेल पटरियाँ और आसपास की सड़कें। बाईं ओर रास्टर टाइलें हैं और दाईं ओर वेक्टर टाइलें।](./images/openstreetmap-raster-vector.png)

[नक्शे का डेटा © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

globe-map से भौगोलिक सूचना प्रणाली (GIS) के आम काम आसानी से किए जा सकते हैं, जैसे नक्शे पर किसी भौगोलिक फ़ीचर की जगह आइकन लगाना और सड़कें या इमारतें बनाना। आप टाइमलाइन पर बिंदुओं की गति रिकॉर्ड करके यह भी देख सकते हैं कि नक्शा पहले किसी समय कैसा दिखता था।

[ब्राउज़र में डेमो आज़माएँ](https://kekyo.github.io/globe-map/)

नक्शे बनाने वाली कई लाइब्रेरी ऐसे API का इस्तेमाल करती हैं जिनमें ऑब्जेक्ट अपरिवर्तनीय होते हैं। globe-map का API आदेशात्मक है, जिससे आप नक्शे के हर तत्व को तेज़ी से बदल सकते हैं। निर्देशांक और रंग जैसे गुण बदलने या ऐनिमेशन के लिए बीच के मान निकालने में कम कोड और कम गणना लगती है।

### मुख्य सुविधाएँ

- JavaScript, WebGL2 और WebAssembly की मदद से Chromium और Firefox जैसे आधुनिक ब्राउज़र में काम करता है।
- npm पैकेज में TypeScript के टाइप की परिभाषाएँ शामिल हैं। कोड की कुछ ही पंक्तियों से आप अपने वेब ऐप में नक्शा देखने की सुविधा जोड़ सकते हैं।
- ज़मीन, सड़कें और इमारतें अलग-अलग लेयर पर बनाएँ। लेयर का क्रम और उनकी अपारदर्शिता बदलें।
- ऊँचाई के डेटा से ज़मीन के उतार-चढ़ाव दिखाएँ और इमारतों को उनकी ऊँचाई के अनुसार 3D में दिखाएँ। किसी इमारत पर क्लिक करके उसका ID पाएँ।
- आइकन को स्क्रीन की ओर रखें या सतह के अनुरूप बिछाएँ। सड़कों और समुद्री मार्गों के साथ टेक्स्ट भी दिखा सकते हैं।
- ग्लोब पर रास्टर टाइलों की छवियाँ लगाएँ या वेक्टर टाइलों से सीधे नक्शा बनाएँ।
- माउस से खींचकर या उसके पहिए को घुमाकर कैमरा चलाएँ। पॉइंटर के नीचे सतह के बिंदु का देशांतर, अक्षांश और ऊँचाई पता करें।
- टाइमलाइन पर बिंदुओं की गति रिकॉर्ड करें और चुने हुए समय पर उनकी स्थिति देखें (प्रायोगिक सुविधा)।
- वैकल्पिक React कंपोनेंट से React पेज में नक्शा जोड़ें।

### ज़रूरी सॉफ़्टवेयर

- WebGL2 और WebAssembly का समर्थन करने वाला ब्राउज़र। अधिकांश आधुनिक ब्राउज़र इन दोनों का समर्थन करते हैं।
- React का इस्तेमाल वैकल्पिक है। कंपोनेंट React 18 और उसके बाद के संस्करणों के साथ काम करता है।

---

## इंस्टॉल करना

अपने वेब ऐप की डायरेक्टरी में [globe-map का npm पैकेज](https://www.npmjs.com/package/globe-map) इंस्टॉल करें।

```sh
npm install globe-map
```

## शुरुआत करें

यह उदाहरण OpenStreetMap का नक्शा दिखाता है। HTML में नक्शे के लिए एक कैनवस और डेटा स्रोत को श्रेय देने के लिए एक खाली एलिमेंट जोड़ें। CSS में कैनवस का आकार तय करें। टाइल सोर्स रजिस्टर करते समय श्रेय का टेक्स्ट और लिंक दें।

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
    <!-- ग्लोब यहाँ दिखाई देगा। -->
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

// साझा डेटा को एक जगह सँभालने के लिए GlobeData बनाएँ।
const data = await createGlobeData();

// OpenStreetMap की रास्टर टाइलों का सोर्स जोड़ें।
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// इस कैनवस से जुड़ा GlobeMap बनाएँ।
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  view: { lng: 136.88515351281148, lat: 35.170400346340735, z: 12_000_000, bearing: 0 },
  antialias: false,
});
map.addLayer({
  id: 'osm-map', type: 'raster', source: osm,
});
const controls = attachPointerControls(map, canvas);

// दिखाई दे रही लेयर के अनुसार श्रेय का विवरण अपडेट करें।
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

// अगर ब्राउज़र पेज को बैक/फ़ॉरवर्ड कैश में रखता है तो नक्शा बनाए रखें।
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    stopCredits();
    controls.release();
    map.release();
    data.release();
  }
});
```

विस्तृत निर्देशों के लिए [ट्यूटोरियल](./docs/hi/tutorial.md) देखें।

## डेमो आज़माएँ

[डेमो की सूची](https://kekyo.github.io/globe-map/) से आप ब्राउज़र में तीनों उदाहरण आज़मा सकते हैं। हर डेमो के शीर्ष पर globe-map का संस्करण दिखता है।

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) में आप नक्शे पर घूम सकते हैं और कोई पहाड़ चुनकर वहाँ की ज़मीन के उतार-चढ़ाव देख सकते हैं।
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) में आप 1 से 100,000 तक तीर चला सकते हैं। बेसमैप और निर्देशांक अपडेट करने का तरीका बदलें, जोड़ने वाली रेखाएँ दिखाएँ या कैमरे को किसी तीर के साथ चलाएँ। [नियंत्रण और माप की जानकारी अंग्रेज़ी में](./examples/many-icons/README.md)
- [Timeline](https://kekyo.github.io/globe-map/timeline/) में आप बाएँ नक्शे पर बिंदुओं की ताज़ा स्थिति देखते हुए दाएँ नक्शे पर उनकी पिछली गतिविधि फिर से चला सकते हैं।

अपने कंप्यूटर पर डेमो चलाने के लिए रिपॉज़िटरी की रूट डायरेक्टरी में पहले `npm ci` और फिर `npm run build` चलाएँ। इसके बाद मनचाहा डेमो शुरू करें।

| डेमो | शुरू करने का कमांड |
| --- | --- |
| OpenStreetMap | `npm run dev` |
| Many icons | `npm run dev --workspace=examples/many-icons` |
| Timeline | `npm run dev --workspace=examples/timeline` |

---

## दस्तावेज़

- [ट्यूटोरियल](./docs/hi/tutorial.md)
- [सार्वजनिक API का परिचय](./docs/hi/api.md)
- [कैमरा चलाना और स्क्रीन पर किसी स्थान का अक्षांश और देशांतर पता करना](./docs/hi/view-and-controls.md)
- [रास्टर और वेक्टर टाइलों का इस्तेमाल](./docs/hi/sources-and-layers.md)
- [बिंदुओं पर आइकन और लेबल दिखाना](./docs/hi/points-and-icons.md)
- [सड़कें और इमारतें बनाना और पॉइंटर के नीचे की इमारत की जानकारी पाना](./docs/hi/vector-layers.md)
- [ज़मीन के उतार-चढ़ाव दिखाना और सतह पर आइकन रखना](./docs/hi/terrain-and-heights.md)
- [बिंदुओं की गति का इंटरपोलेशन](./docs/hi/interpolation.md)
- [टाइमलाइन का इस्तेमाल (प्रायोगिक सुविधा)](./docs/hi/timeline.md)
- [रोशनी और तारों भरे आकाश की सेटिंग, छवि की गुणवत्ता की जाँच और रेंडरिंग के प्रदर्शन का मापन](./docs/hi/rendering.md)
- [React में नक्शा दिखाना और बिंदुओं के अपडेट पाना](./docs/hi/react.md)

### रेंडरिंग के प्रदर्शन के माप

- [वेक्टर टाइलों की रेंडरिंग और कैमरे की गति का मापन](./docs/hi/rendering-performance.md)
- [नई वेक्टर टाइलें लोड करते समय प्रतिक्रिया में देरी](./docs/hi/mvt-tile-transitions.md)
- [नई वेक्टर टाइलें लोड करते समय प्रतिक्रिया और नक्शा दिखाने में लगने वाला समय](./docs/hi/mvt-rendering-performance.md)
- [वेक्टर टाइलें लोड करते समय फ़्रेम के बीच का अंतराल और नियंत्रणों की प्रतिक्रिया](./docs/hi/mvt-frame-pacing.md)

---

## इस प्रोजेक्ट के बारे में

globe-map का विकास [maplibre-gl-layers](https://github.com/kekyo/maplibre-gl-layers/) और [massive-sprites](https://github.com/kekyo/massive-sprites/) के काम पर आधारित है। अगर आपने इनमें से कोई प्रोजेक्ट इस्तेमाल किया है, तो globe-map का API आपको जाना-पहचाना लगेगा।

## लाइसेंस

[MIT लाइसेंस](./LICENSE)
