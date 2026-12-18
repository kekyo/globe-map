# सार्वजनिक API का परिचय

अगर आप पहली बार नक्शा बना रहे हैं, तो ट्यूटोरियल में ग्लोब दिखाने से लेकर नक्शे पर पिन और रेखाएँ जोड़ने तक के चरण आज़मा सकते हैं। अगर आपके पास पहले से नक्शा है, तो नीचे की तालिका में अपना काम चुनें। [ट्यूटोरियल](./tutorial.md)

## डेटा और प्रदर्शन के बीच संबंध

`createGlobeData()` द्वारा वापस लौटाई गई `GlobeData` में, नक्शे के टाइलों के वितरण स्रोतों और बिंदुओं के निर्देशांक को "सोर्स" के रूप में दर्ज करें। `data.createGlobeMap(canvas, options)` द्वारा वापस लौटाई गई `GlobeMap`, एक कैनवास के अनुरूप "व्यू" है। यदि किसी व्यू में "लेयर" जोड़ते हैं, तो यह तय होता है कि किस सोर्स को कैसे रेंडर किया जाए। एक ही सोर्स को, एक व्यू में रेखाओं के रूप में और दूसरे व्यू में भरने के रूप में भी चित्रित किया जा सकता है।

| क्या करना है | कॉल करने वाले API | उपयोग करना |
| --- | --- | --- |
| मानचित्र खोलने से पहले परतें देखें | `readMvtMetadata` | [वेक्टर टाइलें](./sources-and-layers.md) |
| मौजूदा दृश्य के लिए ऊँचाई की टाइलें लोड करें | `map.createTerrainProvider` | [भूभाग](./terrain-and-heights.md) |
| GeoJSON फ़ीचर आयात करें | `convertGeoJson`, `source.replaceGeometry` | [वेक्टर](./vector-layers.md) |
| फ़ीचर छाँटें और रेखाएँ जोड़ें | `setFeatureFilter`, `getDisplayedFeatureIds`, `getJoinedLines` | [वेक्टर टाइलें](./sources-and-layers.md) |
| आइकन और लेबल चुनें | `map.setSymbolLayout`, `map.pickSymbol` | [बिंदु और आइकन](./points-and-icons.md) |
| इमारतों की ऊँचाई और रंग बदलें | `setBuildingMode`, `getBuildingScale`, `setBuildingHighlight` | [वेक्टर टाइलें](./sources-and-layers.md) |
| ड्रॉ कॉल और GPU समय मापें | `view.startGpuMeasurement`, `view.resources` | [रेंडरिंग](./rendering.md) |
| नक्शे के टाइलों को ओवरले करके श्रेय प्रदर्शित करना | `data.addSource`, `map.addLayer`, `map.getAttributions` | [सोर्स और लेयर](./sources-and-layers.md) |
| बिंदु के निर्देशांक या गुणों को अपडेट करें और आइकन बदलें | बिंदु सोर्स के `updateMany`, `observePoint`, और आइकन लेयर के `setFeatureStyles` | [बिंदु और आइकन](./points-and-icons.md) |
| सड़कों या इमारतों को रेंडर करें और क्लिक करके गुण पढ़ें | वेक्टर सोर्स का `replaceFeatures`, लेयर का `pickExtrusion` और टाइल वाले नक्शे का `pickBuilding` | [अपने द्वारा तैयार किए गए भौगोलिक फ़ीचर](./vector-layers.md) · [वितरित टाइल के भीतर के भौगोलिक फ़ीचर](./sources-and-layers.md#लोड-किए-गए-फ़ीचर-के-गुण-देखें) |
| दृष्टिकोण को हिलाएं और स्क्रीन पर स्थिति और भूमितीय निर्देशांक को मेल खाएं | `map.setView`, `map.project`, `map.unproject`, `map.pickSurface` | [दृष्टिकोण और संचालन](./view-and-controls.md) |
| स्थिति या रूप को धीरे-धीरे बदलना | अपडेट किए गए मान में `interpolation` और पॉइंट सोर्स का `getPointState` | [इंटरपोलेशन](./interpolation.md) |
| ऊंचाई पढ़ें और पृथ्वी की सतह या बिंदुओं को ऊंचाई दें | `heightGridSamplesFromRows`, `data.heightGrids`, `data.registerTerrain`, `map.setHeightScene` | [भू-आकृति और ऊंचाई](./terrain-and-heights.md) |
| निरीक्षण रिकॉर्ड करें और निर्दिष्ट समय के अवस्था को दिखाएं | `data.createPointHistory`, `data.createPointLiveHistory`, `map.getPointView`, `data.createRecordTimeQuery` | [इतिहास और टाइमलाइन](./timeline.md) |
| प्रकाश स्रोत, तारामंडल और चित्रण गुणवत्ता चुनें | `map.setLighting`, `map.setStars`, `map.setQuality`, `map.getRenderingInfo` | [रेंडरिंग सेटिंग्स और मापन](./rendering.md) |

पंजीकृत स्रोतों को `data.getSources()` के साथ सूचीबद्ध किया जा सकता है और यदि ID ज्ञात है तो `data.getSource(id)` के साथ प्राप्त किया जा सकता है। `map.getLayers()` उस दृश्य की लेयरों को नीचे से ऊपर के क्रम में वापस करता है और `map.getLayer(id)` एक लेयर को वापस करता है। नक्शे को बंद करते समय `map.release()` को कॉल करें और साझा किए गए सभी दृश्यों का उपयोग समाप्त होने पर `data.release()` के साथ डेटा को भी मुक्त करें।

## व्यू में बदलाव की सूचना पाएँ

इवेंट की सूचना पाने के लिए `map.on(eventName, listener)` का इस्तेमाल करें। व्यू के साथ UI बदलने के लिए `viewchange`, हर फ़्रेम पर काम करने के लिए `render` और दिखाई दे रहे क्षेत्र के अनुरोध पूरे होने पर काम करने के लिए `idle` चुनें। टाइल लोड न होने जैसी त्रुटियों पर `error` मिलता है। WebGL कॉन्टेक्स्ट खोने पर `contextlost` और उसके बहाल होने पर `contextrestored` मिलता है।

लेयर सूची में परिवर्तन `layerschange` में प्राप्त किया जा सकता है। श्रेय स्तंभ में `map.getAttributions()` का वर्तमान मान प्रदर्शित करें, और जब `attributionschange` प्राप्त हो तो इसे फिर से पढ़ें। यह सूचना तब प्राप्त होती है जब लेयर स्विचिंग या टाइल वितरण सेटिंग (TileJSON) के लोडिंग के कारण प्रदर्शित श्रेय बदलते हैं। साझा डेटा के सोर्स में परिवर्तन `data.on('sourceschange', ...)` में प्राप्त किया जाता है। `on` द्वारा वापस की गई फ़ंक्शन को कॉल करने से सब्सक्रिप्शन को रद्द किया जा सकता है।

`observeLayers()` और `observeAttributions()` वर्तमान मान पढ़ने वाले `getSnapshot()` और परिवर्तनों को सब्सक्राइब करने वाले `subscribe()` को वापस करते हैं। अगला उदाहरण लेयर सूची को सबसे पहले एक बार प्रदर्शित करता है और केवल क्रम या संरचना बदलने पर ही अपडेट करता है।

```ts
const layers = map.observeLayers();
const showLayers = () => console.log(layers.getSnapshot().map(layer => layer.id));
showLayers();
const stop = layers.subscribe(showLayers);
// सूची को बंद करते समय stop() को कॉल करें।
```

## इम्पोर्ट पथ

| मॉड्यूल | मुख्य सार्वजनिक API |
| --- | --- |
| `globe-map` | भौगोलिक डेटा बनाने वाला `createGlobeData`, ऊंचाई के ग्रिड और पुनर्जनन समय को संभालने वाले फ़ंक्शन, `GlobeMap` और `PointInput` जैसे TypeScript प्रकार। [सार्वजनिक परिभाषाएं](../../globe-map/src/index.ts) |
| `globe-map/controls` | `attachPointerControls` ड्रैग, माउस व्हील और टच जेस्चर चालू करता है। पेज स्क्रॉल, घुमाव शुरू होने का कोण और टैप की सूचनाएं तय करने के लिए `PointerControlsOptions` में `touch` का इस्तेमाल करें। [पॉइंटर ऑपरेशन](./view-and-controls.md#पॉइंटर-से-नियंत्रण) |
| `globe-map/react` | `GlobeDataProvider`, `GlobeView` और हुक का उपयोग करके डेटा को साझा करें और React के घटकों से मानचित्र को संचालित करें। [React में मानचित्र प्रदर्शित करना](./react.md) |
| `globe-map/benchmark` | `createBenchmark` का उपयोग करके समान रेंडरिंग स्थितियों को पुनर्निर्माण किया जा सकता है। अपने ऐप के मानचित्र को मापने के लिए `createObservedGlobeData` का उपयोग करें। [रेंडरिंग को मापना](./rendering.md#एक-जैसी-परिस्थितियों-में-रेंडरिंग-का-प्रदर्शन-मापें) |
