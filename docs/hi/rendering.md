# प्रकाश, तारों का आकाश और रेंडरिंग गुणवत्ता

आप कैमरे के सापेक्ष प्रकाश की दिशा को स्थिर भी रख सकते हैं या तारीख और समय निर्दिष्ट करके सूरज की दिशा से पृथ्वी की सतह को रोशनी भी दे सकते हैं। निम्नलिखित उदाहरण, ट्यूटोरियल में समुद्र तल के ऊपर एक आयत खींचने वाले `main.ts` में जोड़ा जाता है। [ग्लोब पर आयत खींचना](./tutorial.md#ग्लोब-पर-एक-वर्ग-बनाएँ)

## दिन और रात के बीच स्विच करना

समुद्र तल के ऊपर 0 डिग्री देशांतर के पास मुख करके, मार्च 20 की दोपहर और उसके 12 घंटे बाद की पृथ्वी की सतह की तुलना करें। `utcTimeMs` मिलीसेकंड में अंतर्राष्ट्रीय मानक समय (UTC) के यूनिक्स समय को निर्दिष्ट करता है।

```ts
const noon = Date.UTC(2026, 2, 20, 12);
const midnight = noon + 12 * 60 * 60 * 1000;
map.setLighting({ mode: 'sunlight', utcTimeMs: noon, ambient: 0.12, softness: 0.2 });
map.setStars({ ...map.getStars(), brightness: 0.6 });

const changeTime = document.createElement('button');
changeTime.textContent = 'दिन और रात बदलें';
let isDay = true;
changeTime.onclick = () => {
  isDay = !isDay;
  map.setSunlightTime(isDay ? noon : midnight);
};
canvas.after(changeTime);
```

![एक ही अक्षांश और ऊंचाई से देखा गया ग्लोब। बाईं ओर दोपहर है जहाँ नीली सतह चमकदार है, और दाईं ओर 12 घंटे बाद है जहाँ सतह अंधेरी है।](../../images/sunlight.png)

`ambient` वह रोशनी की चमक है जहाँ प्रकाश सीधे नहीं पड़ता, और `softness` चमक और अंधेरे की सीमा की नरमता है। समय और तारीख तब बदलती है जब ऐप `setSunlightTime` को कॉल करता है। दृष्टिकोण को हिलाने पर भी, निर्दिष्ट समय और तारीख के लिए सूरज की दिशा बनी रहती है। ट्यूटोरियल में उपयोग किया गया `fixed` कैमरे से देखी गई दिशा में रोशनी को स्थिर रखता है। टाइल की मूल रंग को सीधे रेंडर करने के लिए `map.setLighting({ mode: 'none' })` का उपयोग करें।

तारों का आकाश पृष्ठभूमि की रोशनी से अलग से सेट किया जा सकता है। `setStars` को पूरी सेटिंग्स का एक सेट पास किया जाता है, इसलिए यदि कुछ बदलना है तो `getStars()` से वर्तमान मान को अंशकारक करें।

`getLighting()` का उपयोग करके वर्तमान मान पढ़कर प्रकाश व्यवस्था की सेटिंग्स को स्क्रीन पर प्रदर्शित किया जा सकता है। यदि सेटिंग्स पैनल को मानचित्र के साथ जोड़ा जाना है, तो `observeLighting()` और `observeStars()` को सब्सक्राइब किया जा सकता है। दोनों ही सेटिंग्स में बदलाव होने पर सूचना देते हैं, इसलिए कैमरा हर बार हिलने पर सेटिंग्स पैनल को फिर से लिखने की आवश्यकता नहीं है।

## इमारतों पर रोशनी का असर और उनकी परछाइयाँ

प्रकाश व्यवस्था को `fixed` या `sunlight` पर सेट करने पर, प्रकाश की ओर मुड़ी दीवारें और छतें चमकदार हो जाती हैं। प्रकाश से पीठ मोड़ी दीवारों पर भी, सतह की दिशा के अनुसार चमक में अंतर आता है। यह MVT बिल्डिंग्स और उंचाई निर्दिष्ट `fill` लेयर के साथ उपयोग किया जा सकता है।

`shadowStrength` निर्दिष्ट करके इमारतों द्वारा जमीन या आस-पास की इमारतों पर डाली गई छायाओं को भी रेंडर किया जा सकता है। एक ही इमारत में भी, जैसे कि आंगन की दीवारों पर जहाँ प्रकाश रोका जाता है, वहाँ छाया गिरती है।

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

`shadowStrength` 0 से 1 के बीच की सीमा में छाया की गहराई निर्दिष्ट करता है। पूर्वनिर्धारित मान 0 है। इस स्थिति में, छाया बनाने के लिए प्रक्रिया को छोड़ दिया जाता है। 1 पर, प्रकाश पूरी तरह से रोके गए सतहों पर केवल `ambient` द्वारा निर्दिष्ट उज्ज्वलता ही बचती है।

`map.setQuality({ shadowQuality: 'high' })` का उपयोग करके छाया की सीमाओं को विस्तार से चित्रित किया जा सकता है। छाया के लिए छवियाँ मानक 1024×1024 पिक्सेल से बढ़कर 2048×2048 पिक्सेल हो जाती हैं, जिससे GPU की मेमोरी का उपयोग और रेंडरिंग लोड बढ़ जाता है। प्रदर्शन के दौरान `map.setQuality({ shadowQuality: 'standard' })` का उपयोग करके इसे मानक पर वापस लाया जा सकता है। OSM नमूने में `Cast building shadows` से छाया दिखाई जाती है और `High-quality shadows` से गुणवत्ता को स्विच किया जाता है।

जब आप दीवारों और छतों को क्रमशः निश्चित रंगों से भरना चाहते हैं, तो `extrusionShading` को `false` पर रखें। दीवारें छत की तुलना में अंधेरे रंग की होंगी, और इमारतों द्वारा गिराए गए छाया की तीव्रता को अभी भी `shadowStrength` के साथ समायोजित किया जा सकता है।

## गुणवत्ता और वास्तविक रेंडरिंग आकार

`setQuality` में वे आइटम पास किए जाते हैं जिन्हें बदला जाना है। अगले उदाहरण में रेंडरिंग के लिए उपयोग किए जाने वाले पिक्सेल अनुपात की अधिकतम सीमा को 1 पर रखा जाता है। उच्च घनत्व वाले स्क्रीन पर भी ग्लोब का प्रदर्शन आकार CSS द्वारा निर्दिष्ट आकार का ही रहता है।

```ts
const stopInfo = map.on('render', () => {
  const info = map.getRenderingInfo();
  console.log(info.width, info.height, info.wasm, info.antialias);
  stopInfo();
});
map.setQuality({ maxPixelRatio: 1, textureFiltering: 'trilinear' });
```

`width` और `height` प्रदर्शन बफ़र के वास्तविक पिक्सेल संख्या हैं। `tileResolutionScale` एक गुणक है जो स्क्रीन के सापेक्ष कितनी सटीक छवि टाइल चुननी है, यह निर्धारित करता है। `geometryErrorPixels` में त्रिकोणों द्वारा वक्र को अनुमानित करने पर स्क्रीन पर अनुमति देने वाली त्रुटि को निर्दिष्ट किया जाता है। मान को छोटा करने पर अधिक सटीक आकार की आवश्यकता होगी।

`createGlobeData({ wasm: 'auto' })` में अगर ब्राउज़र SIMD का समर्थन करता है, यानी एक निर्देश से कई मानों पर काम कर सकता है, तो `'simd'` चुना जाता है। अन्यथा `'scalar'` चुना जाता है। डिफ़ॉल्ट मान `'auto'` है। इस डेटा का इस्तेमाल करने वाले हर व्यू में चुना गया मोड `map.getRenderingInfo().wasm` से देख सकते हैं।

किनारों का दाँतेदारपन कम करने के लिए `data.createGlobeMap(canvas, options)` के `options` में `antialias` सेट करें। यह सेटिंग तब लागू होती है जब कैनवस पहली बार WebGL2 कॉन्टेक्स्ट प्राप्त करता है। globe-map में मल्टीसैंपल रेंडरिंग के लिए `OES_shader_multisample_interpolation` एक्सटेंशन की ज़रूरत होती है। ट्यूटोरियल में `antialias: false` इस्तेमाल किया गया है। [WebGL एक्सटेंशन का विनिर्देश](https://registry.khronos.org/webgl/extensions/OES_shader_multisample_interpolation/) · [ग्लोब शुरू करने के विकल्प](../../globe-map/src/types.ts)

## एक जैसी परिस्थितियों में रेंडरिंग का प्रदर्शन मापें

`globe-map/benchmark` में `createBenchmark` का उपयोग करके बिंदुओं की संख्या, अपडेट की संख्या, कैमरे की गति आदि को निर्दिष्ट करके कई फ्रेमों की माप की जा सकती है। "रास्टर टाइल को प्रदर्शित करें" में उपयोग किए गए PNG को `public/tiles/0/0/0.png` में तैयार करें और अगले उदाहरण को जोड़ें। माप के लिए उपयोग किए जाने वाले कैनवास में भी सबसे पहले `getContext` के माध्यम से एंटी-एलियासिंग को निष्क्रिय किया गया है। [नमूना टाइल की तैयारी](./sources-and-layers.md#रास्टर-टाइलें-दिखाएँ)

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

30 फ़्रेम रिकॉर्ड करता है, पहले 5 फ़्रेम को छोड़कर। पूरी दौड़ पर कंसोल के शीर्ष पर `true` और `30` आता है। टैब को छिपाया जाए या माप के दौरान कैनवास की आकार बदला जाए, तो रिकॉर्डिंग रुक जाती है और कारण परिणाम में शामिल होता है। तुलना करते समय एक ही टाइल, भौगोलिक फ़ीचर की संख्या, स्क्रीन आकार और रैंडम नंबर के बीज का उपयोग करें, और `reference` को वातावरण और बिल्ड को पहचानने योग्य नाम दें।

यदि आप ऐप में वास्तव में उपयोग किए जाने वाले सोर्स या कैमरा ऑपरेशन को मापना चाहते हैं, तो आप `globe-map/benchmark` के समान `createObservedGlobeData` का उपयोग करेंगे। डेटा को रजिस्टर करें और `createObservedView` के साथ एक व्यू बनाएं, फिर रिटर्न वैल्यू के `setRecording(true)` के साथ रिकॉर्डिंग शुरू करें, तो आप प्रत्येक फ़्रेम के मापन मानों को कॉलबैक द्वारा प्राप्त कर सकते हैं। `resources()` में उस समय की मेमोरी और रेंडरिंग रिसोर्सेज की जांच की जा सकती है। यदि केवल प्लेबैक समय या स्केल केवल गणना को मापना है, तो `createObservedTimelineCalculation` और `createObservedTimelineMarksCalculation` का उपयोग किया जा सकता है। [मापन API के आर्ग्यूमेंट्स और रिटर्न वैल्यू](../../globe-map/src/benchmark.ts)

## ड्रॉ कमांड की संख्या और GPU पर लगा समय मापें

`createObservedView` से बने व्यू में WebGL का मापन शुरू करने के लिए `startGpuMeasurement()` कॉल करें। यह उदाहरण नए कैनवस पर पहली रेंडरिंग को मापता है। हर व्यू में `setRecording` से स्वतंत्र रूप से मापन कर सकते हैं।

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

`stop()` कॉल करते ही गिनती रुक जाती है। अगला मापन शुरू करने से पहले नतीजे का इंतज़ार करें। इंतज़ार की डिफ़ॉल्ट सीमा पाँच सेकंड है। इसे एक सेकंड करने के लिए `startGpuMeasurement(1000)` का इस्तेमाल करें।

| माप | नतीजा कैसे पढ़ें |
| --- | --- |
| ड्रॉ कमांड की संख्या | `drawArrays` और `drawElements` सामान्य ड्रॉ कमांड गिनते हैं। `drawArraysInstanced` और `drawElementsInstanced` एक ही आकृति की कई प्रतियाँ एक साथ बनाने वाले कमांड गिनते हैं। |
| CPU पर लगा समय | `submitMs` इन चारों तरह के ड्रॉ कमांड कॉल करने में लगा कुल समय मिलीसेकंड में बताता है। |
| प्रोग्राम की संख्या | `programCreations` मापन के दौरान बने प्रोग्राम गिनता है और `programs` अंत तक बचे प्रोग्राम। |
| टेक्सचर का आकार | `textureBytesAtStart`, `textureBytes` और `peakTextureBytes` क्रम से शुरुआत का, अंत का और अधिकतम आकार बाइट में बताते हैं। |

टेक्सचर के आकार की गणना चित्र के आयामों और फ़ॉर्मैट से होती है। इसमें RGBA8, RGBA32F, R32F और R32UI के दो आयामी टेक्सचर, उनके छोटे संस्करण और दृश्य के रंग सहेजने वाला चित्र शामिल हैं। गहराई और रेंडरिंग के बफ़र छोड़ दिए जाते हैं। GPU की भौतिक मेमोरी और WebAssembly की मेमोरी का इस्तेमाल अलग-अलग मापा जाता है। मापन के बाहर भी `view.resources().gpu` से मौजूदा आकार और प्रोग्राम की संख्या देख सकते हैं।

`samples` में हर फ़्रेम के नतीजे क्रम से मिलते हैं। `status` का मान `ready` हो तो `ms` GPU पर बीता समय मिलीसेकंड में बताता है। इसमें कमांड के इंतज़ार का समय भी शामिल है। मापन न हो पाने पर `ms` का मान `null` होता है और `status` इसकी वजह बताता है। [WebGL का टाइमर एक्सटेंशन](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/) उपलब्ध न हो तो `unsupported`, घड़ी का क्रम टूटे तो `disjoint` और इंतज़ार की सीमा पार हो जाए तो `timeout` मिलता है। एक ही WebGL कॉन्टेक्स्ट में बीते समय के दो मापन एक साथ न चलाएं।

पूरी अवधि के लिए `result.status` का मान आम तौर पर `complete` होता है। कॉन्टेक्स्ट खोने पर `context-lost` और व्यू बंद करने पर `released` मिलता है। दोनों ही स्थितियों में लंबित क्वेरी रद्द हो जाती हैं। कॉन्टेक्स्ट बहाल होने पर नया मापन शुरू कर सकते हैं।

## इमारतों और लेबल का आगे-पीछे दिखना

सामान्य रूप से, जब सामने बिल्डिंग होती है, तो बिल्डिंग के साथ ओवरलैप करने वाले स्थानों और सड़क नामों का हिस्सा छिप जाता है। टेक्स्ट का आकार स्क्रीन पर स्थिर रहता है। MVT स्थानों और POI के प्रतीक, स्थापित बिंदु की गहराई के अनुसार कैमरे की ओर मुख करते हैं। `setLineLabels()` द्वारा पथ के अनुदिश रखी गई छवियाँ, पथ पर गहराई के अनुसार व्यवस्थित होती हैं। रास्टर छवियों में शामिल टेक्स्ट, उस छवि के साथ ही भू-पृष्ठ पर रेंडर किया जाता है।

यदि किसी सुविधा या पते को दर्शाने वाला बिंदु, एक ही MVT बेस मैप पर चित्रित एक भवन के भीतर स्थित है, तो भी उस भवन की छत या दीवारों के ऊपर आने पर भी अक्षर और प्रतीक दिखाई देंगे। यदि सामने कोई अन्य भवन है, तो ओवरलैप हुई भाग छिप जाएंगे। आंगन या भवन की सीमा पर स्थित बिंदुओं और कई भवनों में शामिल बिंदुओं के लिए सामान्य आगे-पीछे संबंध का उपयोग किया जाता है।

यदि आप इच्छा करते हैं कि भू-आकृतियों या क्षितिज से दिखाई देने वाले लेबलों को इमारतों के सामने भी प्रदर्शित किया जाए, तो मानचंडन के समय `labelDepthMode: "overlay"` निर्दिष्ट करें। प्रदर्शित होने वाले मानचित्र में `map.setLabelDepthMode("overlay")` के साथ स्विच करें और `"scene"` पर वापस लौट सकते हैं। OSM नमूने में, वेक्टर प्रदर्शन के `Always show labels in front` के साथ स्विच किया जा सकता है।
