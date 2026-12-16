# टाइमलाइन का इस्तेमाल (प्रायोगिक सुविधा)

> यह सुविधा अभी भी प्रयोगात्मक है। API को बिना पूर्व सूचना के बदला जा सकता है।

टाइमलाइन में किसी भी बिंदु की नवीनतम स्थिति का अनुसरण किया जा सकता है या पुराने समय को चुनकर गति को फिर से चलाया जा सकता है। इतिहास की खोज, प्रदर्शन और परिवर्तन सूचना देने का काम प्रोवाइडर का है। इतिहास के संग्रह स्थान को बदलने पर भी, ऐप से फिर से चलाने की क्रिया समान ही रहती है।

## इतिहास के संग्रह स्थान का चयन करें

भौगोलिक डेटा को प्रबंधित करने वाले `GlobeData` को साझा किया जा सकता है, लेकिन बिंदुओं के प्रदर्शन को प्रबंधित करने वाला `PointView` प्रत्येक नक्शे के लिए स्वतंत्र होता है। दो नक्शों में एक ही इतिहास खोलें, तो एक में नवीनतम स्थिति का अनुसरण करें और दूसरे में पुरानी अवलोकनों की जांच करें।

```text
प्रत्येक नक्शे के लिए प्रदर्शन PointTimelineDisplay
└─ प्रदाताओं के लिए सामान्य संचालन PointTimelineProvider
   ├─ एकीकृत ऑन-मेमोरी कार्यान्वयन
   ├─ मानक एडाप्टर
   │  └─ TypeScript के माध्यम से बाहरी रिकॉर्डिंग को पास करना PointTimelineSource
   └─ प्रदर्शन प्रक्रियाओं को स्वयं कार्यान्वित करने वाले बाह्य प्रदाता
```

| निरीक्षण को रिकॉर्ड करने की जगह और विधि | चयनित कार्यान्वयन |
| --- | --- |
| एप्लिकेशन द्वारा स्थानीय निरीक्षणों को एक साथ दर्ज करना | पुष्टि की गई ऑन-मेमोरी इतिहास `PointHistory` |
| एप्लिकेशन द्वारा निरीक्षण प्राप्त करते हुए रिकॉर्ड करना | प्राप्ति के दौरान ऑन-मेमोरी इतिहास `PointLiveHistory` |
| सर्वर स्वयं रिकॉर्ड करता है और ऐप केवल प्रदर्शन के लिए आवश्यक हिस्से प्राप्त करता है | `PointTimelineSource` और मानक एडाप्टर |
| वितरण प्रारूप के अनुसार स्वयं डिकोडिंग या इंटरपोलेशन करता है | बाह्य प्रोवाइडर `PointTimelineProvider` को सीधे लागू करता है |

एम्बेडेड रीइम्प्लीमेंटेशन WebAssembly (WASM) की मेमोरी पर इतिहास का मूल्यांकन करता है। यदि बाह्य डेटा को TypeScript के मानों के रूप में पास किया जा सकता है, तो मानक एडाप्टर WASM में ट्रांसफर या रिलीज को संभाल सकता है। ऐप को यह जानने की आवश्यकता नहीं है कि बाह्य वितरण स्रोत कब अवलोकन रिकॉर्ड करता है।

[Timeline Demo](../../examples/timeline/) को चालू करने के लिए रिपॉजिटरी के रूट में `npm run dev --workspace=examples/timeline` को चलाएं। बाईं ओर की मानचित्र नवीनतम स्थिति दिखाती है और दाईं ओर की मानचित्र प्लेबैक स्थिति दिखाती है। बाहरी ब्रॉडकास्टिंग स्रोत ब्राउज़र के भीतर Web Worker में चलने वाला एक सिमुलेटेड सर्वर है।

## निर्दिष्ट समय के स्थान को प्रदर्शित करें

[Marker को बिंदु पर रखें](./points-and-icons.md#बिंदु-पर-मार्कर-लगाएँ) से बनाई गई मानचित्र और `points` स्रोत का उपयोग किया जाता है। तारीख और समय को UTC (समय के लिए समन्वय) के यूनिक्स समय को मिलीसेकंड में निर्दिष्ट करें। सबसे पहले, दोपहर के समय पश्चिम 16 डिग्री और 10 सेकंड बाद पूर्व 16 डिग्री पर स्थित बिंदु का इतिहास बनाएं।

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
slider.setAttribute('aria-label', 'शुरुआत से बीता हुआ समय (मिलीसेकंड)');
slider.oninput = () => showTime(startUtc + Number(slider.value));
canvas.after(slider);
showTime(startUtc + Number(slider.value));
```

पहला प्रदर्शन 12:00:05 पर है। तीर अक्षांश 0 डिग्री पर दिखाई देगा और स्लाइडर को हिलाने पर यह बाईं और दाईं ओर स्थानांतरित होगा। `maxGapMs` वह अवलोकन अंतराल की अधिकतम सीमा है जिसके लिए ऐप इंटरपोलेशन की अनुमति देता है। इस उदाहरण में, दो अवलोकनों को जोड़ा गया है जो उसी खंड `'trip'` से संबंधित हैं। यदि सामान्य नमूनों में इंटरपोलेशन को छोड़ दिया जाता है, तो पिछले अवलोकन मान प्रदर्शित किया जाएगा।

फ़ाइलों को विभाजित करके पढ़ने के लिए, `data.beginPointHistory()` के साथ शुरुआत करें और प्रत्येक भाग को `append()` में पास करें। `finish()` निश्चित इतिहास को लौटाता है।

## एक ही स्लाइडर का उपयोग करके बाहरी इतिहास में स्विच करें

यह उदाहरण पिछले दो स्रोतों की जगह एक असिंक्रोनस रूप से वापस करता है। समय खोज और पढ़ने को लागू करें, और `data.createPointTimelineProvider()` को मानक एडाप्टर को पास करें। नवीनतम स्थिति के लिए एक मूल्यांकित बिंदु सूची का उपयोग करें, और पिछले प्रदर्शन के लिए निरीक्षण रिकॉर्ड का उपयोग करें जो प्ले स्थिति के आस-पास शामिल हैं।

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

स्लाइडर एक ही समय को संदर्भित करता है, और एक बार प्राप्त होने के बाद तीर एक ही स्थिति में दिखाई देता है। बदलाव प्रदर्शन के लिए इस्तेमाल किया जाने वाला इतिहास है। रिकॉर्ड को कॉपी करने की प्रक्रिया को शामिल नहीं किया गया है। `display.followLatest()` को कॉल करने पर इतिहास के नवीनतम मान का अनुसरण किया जाता है। स्लाइडर को हिलाने पर निर्दिष्ट समय के प्रदर्शन पर वापस लौटा जाता है।

`seek()` स्थिति को उसी जगह पर वापस करता है। ऑन-मेमोरी इतिहास और प्राप्त किए गए अंतराल में मूल्यांकन भी उसी जगह पर पूरा हो जाता है। यदि बाहरी स्रोत से प्राप्ति की आवश्यकता है, तो `subscribe()` द्वारा पूर्णता को प्राप्त करें। वापसी मान फ़ंक्शन को बुलाने पर सूचना बंद हो जाती है।

| स्थिति | स्क्रीन और ऐप के संचालन |
| --- | --- |
| `ready` | प्रदर्शन निश्चित हो गया है। `count` भौगोलिक फ़ीचरों की संख्या है, `expiredCount` समाप्त अवधि वाले फ़ीचरों की संख्या है। `getSelected(id)` से निर्देशांक, ऊंचाई, मूल अवलोकन समय और इंटरपोलेशन के लिए उपयोग किए गए दोनों सिरों के समय की जांच की जा सकती है। |
| `pending` | लेखन के दौरान पिछली प्रदर्शन को बनाए रखा जाता है। `requestedTime` वह समय है जो अनुरोध किया गया है और नवीनतम अनुसरण के दौरान यह `null` है। `displayedTime` वह समय है जो वर्तमान में प्रदर्शित किया जा रहा है। |
| `empty` | निर्दिष्ट शर्तों के अनुरूप कोई भी बिंदु उपलब्ध नहीं है। |
| `gap` | रिकॉर्ड में कमी है। कमी को पार करके इंटरपोलेशन नहीं किया जाता है। |
| `out-of-range` | निर्दिष्ट समय रिकॉर्ड की सीमा के बाहर है। |
| `error` | लेखन या इनपुट की जाँच में विफल होने के कारण पिछली प्रदर्शन को बनाए रखा जाता है। `error` की जाँच करें और `refresh()` के साथ पुनः प्रयास करें। |

## प्ले बटन और समय अक्ष के निशान

`createTimelineCalculation()` का उपयोग करके प्लेबैक स्थिति की गणना की जाती है। बटन दबाए जाने पर वर्तमान स्थिति से दो गुनी गति से अंतिम अवलोकन तक प्लेबैक शुरू होता है, और फिर से दबाए जाने पर शुरुआत से प्लेबैक शुरू होता है। फ़्रेम की मांग और स्लाइडर का अद्यतन ऐप की जिम्मेदारी है। इस उदाहरण में, अगली सीक को प्राप्त करने के दौरान नहीं ओवरलेप किया जाता है, और जब प्राप्त करना समाप्त हो जाता है, तो स्थिति समय के अनुसार आगे बढ़ जाती है।

```ts
import { createTimelineCalculation, createTimelineMarksCalculation } from 'globe-map';

const playback = createTimelineCalculation(data.heightGrids);
const play = document.createElement('button');
play.textContent = '2× गति से चलाएँ';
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
], 'चुना गया');
console.table(marks.layout(startUtc + 5000));
marks.release();
```

स्केल के उदाहरण में, 360 CSS पिकसेल चौड़ाई वाले समय अक्ष पर दोनों सिरों और चयनित समय के लेबल रखे जाते हैं। `layout()` का वापसी मान प्रत्येक लेबल का समय, चौड़ाई और व्यवस्था है। लेबल की स्ट्रिंग और ड्राइंग ऐप द्वारा निर्धारित की जाती है।

## पहले और बाद के रिकॉर्ड समय को खोजें

यदि आप शुरुआत से 5 सेकंड के स्थान पर अगले रिकॉर्ड की खोज करते हैं, तो स्लाइडर 10 सेकंड तक आगे बढ़ जाएगा जहाँ दूसरी अवलोकन है। चूंकि बाहरी खोज में समय लग सकता है, इसलिए हम परिणाम को `await` के साथ प्राप्त करते हैं।

```ts
const nextTime = await display.getAdjacentRecordTime(startUtc + 5000, 'next');
if (nextTime !== null) {
  slider.value = String(nextTime - startUtc);
  showTime(nextTime);
}
```

खोज की दिशा `'previous'` या `'next'` में से चुनी जा सकती है। उसी समय के रिकॉर्ड को छोड़ दिया जाता है, और यदि उम्मीदवार समाप्त हो जाते हैं तो `null` लौटाया जाता है। `getRange()` से पता चलता है कि पूरे इतिहास का सीमा क्या है, जबकि `getLatestTime()` से पता चलता है कि सबसे नवीन अवलोकन समय क्या है। यदि अवलोकन की समाधि अंतिम रिकॉर्ड से आगे है, तो दोनों के अंत भिन्न होंगे।

`combinePointTimelines([left, right])` में कई सेव करने के स्थानों को एक साथ खोजने के लिए, प्रत्येक मानचित्र की प्रदर्शित जानकारी को पास करें। प्रत्येक इतिहास के उम्मीदवारों से सबसे नवीन समय, आगे-पीछे के रिकॉर्ड समय और कुल को ढकने वाले क्षेत्र को प्राप्त किया जा सकता है। केवल क्षेत्र के दोनों छोरों से ही रिकॉर्ड की कमी या सभी इतिहासों में सामान्य अंतराल का पता नहीं चलता।

जब ऑन-मेमरी इतिहास और वितरण शेड्यूल को एक साथ खोजने की आवश्यकता होती है, तो `data.createRecordTimeQuery()` का उपयोग किया जा सकता है। `data.createRecordTimeSchedule()` में तारीख और समय की सूची या शुरुआत/समाप्ति/अंतराल को पास करें और परिणाम को `{ kind: 'schedule', schedule }` के रूप में इतिहास के साथ खोजें। `range` रिकॉर्डिंग रेंज है, `latestTime` नवीनतम समय है, `resolveRange` चुने गए समय को शामिल करके प्रदर्शन रेंज है, और `coverageBins` निर्दिष्ट चौड़ाई से विभाजित रिकॉर्डिंग वितरण की जांच करने का एक ऑपरेशन है। उपयोग समाप्त होने पर खोज और वितरण शेड्यूल दोनों के लिए `release()` को कॉल करें। [रिकॉर्डिंग समय की खोज](../../globe-map/src/record-time-types.ts)

## देर से मिले अवलोकन देखें

`receivedUtcTimeMs` डेटा मिलने का समय है और `eventUtcTimeMs` अवलोकन का समय। `clock: 'event'` चुनने पर आप देर से मिले अवलोकन को भी उसके मूल समय पर देख सकते हैं। इस उदाहरण में 5 सेकंड पर किया गया अवलोकन 11 सेकंड पर मिलता है। टाइमलाइन का नया डिस्प्ले बनाते ही उसी व्यू का पिछला डिस्प्ले अपने आप बंद हो जाता है।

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

2.5 सेकंड के समय की रेखाइं 8 पश्चिम देशांतर से 9.5 पश्चिम देशांतर में बदल जाती है, और अगले रिकॉर्ड 10 सेकंड से 5 सेकंड में बदल जाता है। नवीनतम अवलोकन 10 सेकंड का ही रहता है। रिकॉर्ड के जोड़ने या सुधार की सूचना मिलने पर, निर्दिष्ट समय का प्रदर्शन उसी समय पर पुनः मूल्यांकन किया जाएगा। नवीनतम अनुसरण के दौरान नवीनतम मान को फिर से पढ़ा जाता है।

`display.pin()` को प्राप्त करने के पूर्ण होने के बाद बुलाकर वर्तमान में प्रदर्शित अवलोकन परिणामों को स्थिर किया जा सकता है। स्थिरता के दौरान यदि परिवर्तन सूचना प्राप्त होती है, तो `display.getState().stale` `true` हो जाता है। परिवर्तनों को प्रतिबिंबित करने के लिए कृपया `display.unpin()` द्वारा स्थिरता को हटा दें।

`accept()` उस समय के सभी बिंदुओं को स्वीकार करता है। यदि केवल अंतर (अपडेट, नवीनीकरण, हटाया गया) प्राप्त होता है, तो `acceptBatch()` का उपयोग करें। रोकने की अवधि या मेमोरी की अधिकतम सीमा को अनुप्रयोग द्वारा चुना जा सकता है। यदि प्राप्त समय के आधार पर खोज करने की आवश्यकता है, तो `clock: 'arrival'` को निर्दिष्ट करें। रिकॉर्डिंग रोकने के दौरान भी नवीनतम मान बदल सकता है।

### रिप्ले को समाप्त करना

`pointView.followSource()` इतिहास के प्रदर्शन को बंद कर देता है और मानचित्र को मूल `points` सोर्स पर वापस ले जाता है। केवल प्रदर्शन को बंद करने के लिए `display.release()` का उपयोग करें। दोनों ही उस प्रदर्शन की सदस्यता को समाप्त करते हैं और अधूरे प्राप्तियाँ समाप्त करते हैं। साझा किए गए इतिहास को तब तक न छोड़ें जब तक कि अंतिम उपयोगकर्ता इसे समाप्त न कर दे।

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

## TypeScript में बाह्य प्रदाता बनाना

### वितरण स्रोत से कनेक्ट करना

यह एक स्वतंत्र उदाहरण है जो [Demo Communication Client](../../examples/timeline/providers/server-client.ts) का उपयोग करता है। `examples/timeline/providers/source.ts` में निम्नलिखित फ़ंक्शन रखें। यदि आप अपने स्वयं के सोर्स का उपयोग कर रहे हैं, तो प्रत्येक विधि के लिए कनेक्शन को बदलें। डेटा प्राप्त करना बंद करने के लिए, नेटवर्किंग प्रोसेसिंग में `signal` को पास करें।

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

एक ऐप से इस प्रकार कनेक्ट करें जिसमें मैप और बिंदु सोर्स तैयार हैं। डेमो में देर से आने वाले डेटा के परीक्षण का अंतराल 0 मिलीसेकंड से शुरू होता है। मैप को उस क्षेत्र पर केंद्रित करें जो डेमो खोलते ही दिखाई देता है। इससे आप 2.5 सेकंड पर बिंदुओं की स्थिति देख सकते हैं।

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

### पढ़ने के परिणामों के फ़ॉर्मेट का चयन करें

`read()` एक अनुरोध के लिए निम्नलिखित में से एक को वापस करता है: यदि `request.time` `null` है तो यह नवीनतम अनुसरण है। `request.interest` लक्षित क्षेत्र और समय अवधि है, और `request.options` इंटरपोलेशन या वैधता अवधि जैसे प्रदर्शन शर्तों को दर्शाता है।

| प्रारूप | वितरक द्वारा वापस की गई चीजें | डेमो में विकल्प |
| --- | --- | --- |
| `PointTimelineSnapshot` | निर्दिष्ट समय और लक्षित क्षेत्र के लिए मूल्यांकन पूर्ण सभी बिंदु और अवलोकन जानकारी। प्रत्येक ID को केवल एक बार शामिल किया जाता है। | External / Snapshot |
| `PointTimelineWindow` | निर्दिष्ट समय को शामिल करने वाले निरंतर अंतराल को पुनर्स्थापित करने वाली अवलोकन रिकॉर्ड। मानक एडाप्टर WASM में इंटरपोलेशन करता है। | External / Window |

जब बिंदुओं की सूची लौटाई जाती है, तो इंटरपोलेशन और समय सीमा समाप्ति को वितरण स्रोत में निर्धारित किया जाता है। बिंदुओं के बिना परिणामों के लिए भी `empty`, `gap`, और `out-of-range` के बीच अंतर करें। यदि संचार में विफलता होती है, तो एक अपवाद फेंका जाता है।

लगातार पुनः प्रसारण के लिए अंतराल-दर-अंतराल प्राप्ति उपयुक्त है। `windowMs` एक समय अंतराल है जो पुनः प्रसारण स्थिति के केंद्र से पहले देखने के लिए है। लौटाया गया अंतराल अनुरोध सीमा के भीतर समाहित होना चाहिए और रिकॉर्ड की कमी या समय के मानक (`clock`) के साथ-साथ रिकॉर्ड को फिर से शुरू करने की पीढ़ी (`generation`) के बदलाव के बिंदुओं द्वारा विभाजित किया जाता है। नवीनतम अनुसरण के लिए बिंदुओं की सूची लौटाएं।

अंतराल की शुरुआत में मौजूद बिंदुओं के लिए ठीक पहले का अवलोकन शामिल करें। बिना टाइमस्टैम्प वाले बिंदु भी शामिल करें। अंतराल के अंदर हुए विलोपन, एक ही समय के अवलोकनों का क्रम और अंत में इंटरपोलेशन के लिए ज़रूरी ठीक बाद का अवलोकन बनाए रखें। अगर किसी बिंदु को हटाकर फिर से रजिस्टर किया गया है, तो `lifetimes` में बताएँ कि भेजा गया पहला अवलोकन किस क्रम के रजिस्ट्रेशन से जुड़ा है। इसे छोड़ने पर गिनती 1 से शुरू होती है। गति की निरंतरता दिखाने वाला `segment`, अवलोकन की वैधता, जारी करने का समय और इंटरपोलेशन की विधि मूल रिकॉर्ड के अनुसार रखें।

मानक एडाप्टर प्रत्येक प्रदर्शन के लिए केवल एक अंतराल को ही बनाए रखता है। यदि इतिहास `maxBytes` की सीमा को पार कर जाता है, तो प्रदर्शन के बाद उस अंतराल को मुक्त कर दिया जाता है। `past.getCacheStats()` के माध्यम से पुनरावृत्ति की संख्या, पुन: उपयोग की संख्या, संग्रहीत मात्रा और WASM की कुल मेमोरी क्षमता की जांच की जा सकती है।

### अपडेट नोटिफिकेशन जोड़ें

कनेक्शन उदाहरण के `reader` को बनाने के बाद, निम्नलिखित कोड को जोड़ें और `createPointTimelineProvider()` के पहले तर्क में `updating` को पास करें। [डेमो की कार्यान्वयन](../../examples/timeline/providers/demo-source.ts) भी इसी विधि से नोटिफिकेशन प्राप्त करता है।

```ts
import type { PointTimelineSource } from 'globe-map';

const updating: PointTimelineSource = {
  ...reader,
  subscribe: (interest, listener) => client.subscribe(interest, listener),
  subscribeIndex: listener => client.subscribeIndex(listener),
};
```

`subscribe()` को पढ़ने से पहले ही सब्सक्राइब करना शुरू करें। डेटा स्रोत को बदलाव के बाद रिकॉर्ड पढ़ने में सक्षम होने के बाद ही `listener()` को कॉल करें। `setInterest()` से सब्सक्राइब शर्तों को बदलें और `release()` से सब्सक्राइब को रिलीज करने की सुविधा दें। पुनः कनेक्ट होने पर भी सूचना दी जाए तो कनेक्ट न होने के दौरान हुए बदलावों को शामिल किया जा सकता है। सूचना के बिना डेटा स्रोत के लिए, ऐप से `past.refresh()` को कॉल किया जा सकता है।

यदि बाहरी मानचित्र में केवल नवीनतम समय या रिकॉर्ड रेंज बदलता है, तो आप किसी भी `subscribeIndex()` के माध्यम से खोज परिणामों में परिवर्तन को सूचित कर सकते हैं। ऐप केवल इस सूचना को `past.subscribeIndex?.(listener)` के माध्यम से सब्सक्राइब कर सकता है।

### मानचित्र से संबंधित अपडेटों का चयन करें

अक्षांश और देशांतर की रेखाओं से घिरे पृथ्वी की सतह के आयताकार हिस्से को टाइल कहते हैं। `getTimelineTiles()` दृश्य के झुकाव और घुमाव को ध्यान में रखकर ऐसी टाइलें चुनता है जो दिखाई दे रही सतह और उसके चारों ओर का थोड़ा अतिरिक्त क्षेत्र ढक लें। कनेक्शन के उदाहरण में `past` बनाने के बाद यह कोड जोड़ें।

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

`trackedIds` में ID निर्दिष्ट करके उस एयरक्राफ्ट का पता लगाया जाता है जो पृथ्वी की दूसरी ओर भी दिखाई देता है। यदि क्षेत्र को सुरक्षित रूप से सीमित नहीं किया जा सकता, तो आप पूरी दुनिया की प्रारंभिक सेटिंग को सब्सक्राइब कर सकते हैं। क्षेत्र बदलने पर एक नई सूची प्राप्त होती है, इसलिए स्थिर बिंदु भी प्रदर्शित किए जाते हैं।

सर्वर उन परिवर्तनों को सूचित करता है जो सब्सक्राइब किए गए टाइल और समय अवधि को प्रभावित करते हैं। यदि कोई बिंदु क्षेत्र से बाहर जाता है या यदि दोनों सिरा क्षेत्र के बाहर हैं लेकिन मार्ग क्षेत्र को पार करता है, तो यह सूचित करने योग्य है। सुधार या हटाने पर, मार्ग को परिवर्तन से पहले और बाद में जांचा जाता है। [डिस्ट्रीब्यूशन टार्गेट चुनने का उदाहरण](../../examples/timeline/server/subscriptions.ts)

जब समाप्त हो, तो `offView()` और `offIdle()` से नक्शे की निगरानी रोकें और `past.release()` से प्रदर्शन बंद करें। यदि संचार ग्राहक का उपयोग करने वाला प्रदर्शन समाप्त हो जाता है, तो `client.release()` को कॉल करें।

### प्रदर्शन प्रक्रिया को स्वयं लागू करें

[External / Custom implementation](../../examples/timeline/providers/demo-provider.ts) `PointTimelineProvider` को सीधे लागू करता है। `createDisplay(target)` से प्रत्येक नक्शे के लिए `PointTimelineRenderer` बनाएं और समय खोज, प्राप्ति, सदस्यता लेने, आवश्यक सत्यापन और कैश प्रबंधन की जिम्मेदारी लेते हैं।

`render(request, signal)` में प्राप्त अनुरोध को सीधे उपयोग करके `target` में परिणाम को एक बार ही पास किया जाता है। मूल्यांकित सूची के लिए `target.snapshot()` और पुष्टि किए गए इतिहास के लिए `target.history()` का उपयोग करें। यदि प्राप्त इतिहास से चुने गए परिणाम को पास करना है, तो नवीनतम मान के लिए `target.latest()` और निर्दिष्ट समय के मूल्यांकन के लिए `target.evaluation()` का उपयोग करें। [Open Interface](../../globe-map/src/point-timeline-types.ts) · [Displaying Received History](../../globe-map/src/point-live-projection-types.ts)

रेंडरिंग का लक्ष्य व्यू द्वारा स्वामित्व में होता है। WASM पर इतिहास या चयनित परिणाम केवल उसी `GlobeData` द्वारा बनाए गए वस्तुओं तक सीमित हैं। रेंडरिंग का लक्ष्य परिणामों को केवल सिंक कॉल के दौरान ही उधार लेता है। स्वयं द्वारा बनाए गए अस्थायी इतिहास या चयनित परिणामों को `finally` में मुक्त करें, और प्रदर्शन को बंद करते समय रेंडरर के `release()` द्वारा सदस्यता लेने और संचार को समाप्त करें।
