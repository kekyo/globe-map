# भूतल की उतार-चढ़ाव और बिंदु की ऊँचाई

ऊँचाई के ग्रिड को `data.registerTerrain(...)` में पंजीकृत करें और उस वापसी मान को `map.setTerrain(...)` में पास करें, ताकि टाइल भूतल की उतार-चढ़ाव के अनुदिश रेंडर होंगे। बिंदु के आइकन को आधार सतह से मापी गई ऊँचाई, भूतल के ऊपर, या भूतल से निर्दिष्ट दूरी पर भी रखा जा सकता है।

## ऊँचाई के ग्रिड में पहाड़ी बनाना

‘बिंदु पर मार्कर लगाएँ’ तक के चरण पूरे करने के बाद यह कोड `main.ts` में जोड़ें। इस उदाहरण में उत्तर-दक्षिण और पूर्व-पश्चिम, दोनों दिशाओं में 5-5 बिंदुओं की ऊँचाई दी गई है। इससे बीच में 2,400 m ऊँची पहाड़ी बनती है। सतह को ऊपर से एक कोण पर देखने के लिए कैमरा पहाड़ी के दक्षिण में रखा जाता है। [मार्कर की तैयारी](./points-and-icons.md#बिंदु-पर-मार्कर-लगाएँ)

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

जब एक ही पहाड़ को कई व्यू (views) में प्रदर्शित करना है, तो प्रत्येक `setTerrain(hill)` में समान रजिस्ट्रेशन (registration) को पास करें। अंतिम व्यू में चयन के बाद, रजिस्ट्रेशन को `hill.release()` द्वारा मुक्त किया जा सकता है। चुने गए व्यू उच्चता (elevation) को अभी भी संदर्भित कर सकते हैं।

`heightGridSamplesFromRows()` में उत्तर से दक्षिण की ओर प्रत्येक पंक्ति में, और प्रत्येक पंक्ति में पश्चिम से पूर्व की ओर उच्चता को व्यवस्थित करें। यदि प्रत्येक पंक्ति की लंबाई समान है, तो पंक्ति और स्तंभों की संख्या से ग्रिड का आकार निर्धारित होता है। उच्चता 0 m को `0` और अनुपस्थिति (missing) को `null` के रूप में लिखा जाता है। `sampleLocation: 'nodes'` में, निर्दिष्ट सीमा की चारों ओर बाहरी ग्रिड बिंदु (grid points) स्थित होते हैं।

`verticalReference` नामक उच्चता मापने के लिए आधार सतह का नाम है। उदाहरण के लिए, `'sphere'` ग्लोब की आधार गोलक सतह है, जो मानचित्र बनाने के लिए डिफ़ॉल्ट मान है। ग्रिड को पास करने से पहले ऊँचाई को मानचित्र के समान आधार के मीटर मानों में समायोजित करें।

## आइकन को सतह के अनुरूप रखें

पहाड़ को पार करने वाली सफ़ेद रेखा को भू-पृष्ठ पर खींचें और तीर के निचले सिरे को बिंदु की ऊँचाई के साथ मिलाएं। बाईं ओर का तीर आधार सतह से 3,300 m ऊपर है, मध्य का पहाड़ की चोटी के भू-पृष्ठ पर है, और दाईं ओर का उस बिंदु के भू-पृष्ठ से 900 m ऊपर दिखाई देगा।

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

![सफ़ेद रेखा पहाड़ की ढलान के साथ चल रही है। मध्य का तीर पहाड़ की चोटी की रेखा को स्पर्श करता है, और दोनों ओर के तीर रेखा से ऊपर स्थित हैं।](../../images/terrain-heights.png)

कंसोल का पहला मान 900 m जो इनपुट किया गया था, और अगला मान सतह की ऊंचाई जोड़ी हुई प्रदर्शन स्थिति की ऊंचाई है। `clamp-to-terrain` इनपुट के `z` को चाहे कुछ भी हो, रेंडरिंग के दौरान सतह पर रखता है। `map.pickSurface` द्वारा इंगित किए गए बिंदु की सतह की ऊंचाई जाँच की जा सकती है। मूल गोलाकार स्थिति वापस लाने के लिए `map.setTerrain(null)` को कॉल करें। [इंगित किए गए बिंदु की जाँच करें](./view-and-controls.md#क्लिक-करके-किसी-बिंदु-की-जानकारी-पाएँ)

## ऊंचाई को टाइल से पढ़ें

`map.createTerrainProvider(...)` को बताएं कि डेटा किस क्षेत्र के लिए उपलब्ध है और टाइल कैसे लोड करनी हैं। कैमरा हिलने पर नक्शा ज़रूरी टाइल फिर से चुनता है और भू-आकृति को अपडेट करता है। [OSM का उदाहरण](../../examples/osm/mountain-terrain.ts) पहले चुनी हुई चोटी के आसपास का इलाका लोड करता है। Terrarium फ़ॉर्मैट की PNG के हर पिक्सेल में ऊँचाई दर्ज होती है। [इस्तेमाल किया गया ऊँचाई का डेटा देखें (जापानी में)](../../examples/osm/data/README_ja.md)।

इस उदाहरण में टाइल उसी सर्वर के `/terrain/` से आती हैं। `z` ज़ूम का स्तर है, `x` पश्चिम से गिने गए कॉलम का नंबर और `y` उत्तर से गिनी गई पंक्ति का नंबर है। `minimumMeters` और `maximumMeters` में सुधार से पहले की ऊँचाई की निचली और ऊपरी सीमा दें। इनमें वे इलाके भी शामिल करें जो अभी तक लोड नहीं हुए हैं।

```ts
const terrain = map.createTerrainProvider({
  sourceId: 'mountains',
  tilingScheme: 'web-mercator',
  tileSize: 256,
  sampleLocation: 'cell-centers',
  minZoom: 0,
  maxZoom: 8,
  bounds: { west: -180, east: 180, north: 85.05, south: -85.05 },
  minimumMeters: -12000,
  maximumMeters: 10000,
  verticalReference: 'sphere',
  encoding: 'terrarium',
  load: async ({ z, x, y }, signal) => {
    const response = await fetch(`/terrain/${z}/${x}/${y}.png`, { signal });
    if (response.status === 204 || response.status === 404) return null;
    if (!response.ok) throw new Error(`Elevation HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  },
});
const stop = terrain.observeState().subscribe(() => {
  const { loading, ready, noData, failed, error } = terrain.getState();
  console.log({ loading, ready, noData, failed, error });
});
```

`load` को मिला `signal`, `fetch` को दें ताकि नक्शा ग़ैरज़रूरी अनुरोध रद्द कर सके। डेटा उपलब्ध न हो तो `null` लौटाएं और कनेक्शन विफल हो तो अपवाद उठाएं। `noData` में वे टाइल भी गिनी जाती हैं जिनके किसी भी पिक्सेल में मान्य डेटा नहीं है।

कनेक्शन विफल होने पर मौजूदा क्षेत्र को दोबारा लोड करने के लिए `terrain.retry()` कॉल करें। इस दौरान नक्शा पहले से लोड की गई ऊँचाइयों का इस्तेमाल करता रहता है। अगर नतीजा नक्शे तक नहीं पहुँच पाया था, तो दोबारा कोशिश करने पर वही नतीजा फिर भेजा जाता है। टाइल की संख्या या मेमोरी की सीमा के कारण क्षेत्र या रिज़ॉल्यूशन बदलने पर `terrain.getState().limited` का मान `true` होता है।

`encoding` के लिए `terrain-rgb`, `gsi-png` और `gsi-txt` भी चुन सकते हैं। अगर इनपुट की ऊँचाई का आधार `verticalReference` नक्शे के आधार से अलग है, तो नीचे बताया गया सुधार मॉडल दें, जैसे `correction: { model, toReference: 'sphere' }`। `toReference` में नक्शे का आधार दें। नक्शा पहले ऊँचाइयाँ ठीक करता है और फिर पड़ोस की टाइल से किनारे भरता है।

सूचनाएँ रोकने के लिए `stop()` और भू-आकृति हटाने के लिए `terrain.release()` कॉल करें। दूसरी भू-आकृति चुनने या नक्शा बंद करने पर भी लोड होना रुक जाता है। खुद टाइल चुनने के लिए `map.getSurfaceTileRequests(...)` का इस्तेमाल करें। दर्ज भू-आकृति की ऊँचाई की सीमाओं का भी ध्यान रखने के लिए `map.getTerrainTileRequests(...)` का इस्तेमाल करें।

`data.heightGrids` में `createPng` (प्राप्त की गई PNG को लोड करने के लिए), `createTxt` (ऊंचाई के टेक्स्ट या JSON को पढ़ने के लिए), और `createJson` उपलब्ध हैं। ग्रिड को एक ही संदर्भ में संरेखित करने या पड़ोसी टाइल की सीमाओं को इंटरपोलेट करने के बाद, आप उन्हें `registerTerrain` के माध्यम से मानचित्र को दे सकते हैं। डाउनलोड अनुरोधों और पुनः प्रयासों को टाइल स्तर पर प्रबंधित करने के लिए, `createAcquisition` में प्राप्ति स्थिति को बनाए रखें और `map.updateTerrainAcquisition` के जरिए आवश्यक टाइल को अपडेट करें। नेटवर्क संचार को एप्लिकेशन संभालता है। [ग्रिड का सार्वजनिक रूप](../../globe-map/src/height-grid-factory-types.ts)

कैनवास बनाने से पहले ग्रिड तैयार करने के लिए, `createHeightGridFactory()` द्वारा बनाई गई फैक्ट्री को `createGlobeData({ heightGridFactory: factory })` में पास करें। यदि आप एक ही मेमोरी पर कार्य के इकाइयों के अनुसार ग्रिड को मुक्त करना चाहते हैं, तो `createHeightGridScope(factory)` का उपयोग करें।

## अलग-अलग ऊंचाई के आधार वाले डेटा को ओवरले करना

यदि बिंदु द्वारा दर्शाई गई ऊँचाई और व्यू द्वारा पृथ्वी की सतह को चित्रित करने वाला संदर्भ सतह भिन्न हैं, तो `data.registerHeightCorrection(...)` के माध्यम से सुधार को रजिस्टर करें। बिंदु के `placement.reference` और `placement.correctionId` में संदर्भ सतह और सुधार के ID को निर्दिष्ट करें, और `map.setHeightCorrections([...])` के माध्यम से उस व्यू पर सुधार को लागू करें। सुधार के लिए ग्रिड का उपयोग करने पर, बिंदु की अक्षांश-देशांतर के अनुसार अंतर मीटर की इकाई में जोड़ा जाता है।

आप `heightGridSamplesFromRows()` को भी सही करने के लिए ग्रिड में उपयोग कर सकते हैं। यदि आप `data.heightGrids.createModel(geometry)` के साथ सही करने वाला मॉडल बनाते हैं, तो वापस मिले निर्माता के `writeRows(rows)` में उसी प्रारूप में सही करने वाले मानों को पास करें। यदि मॉडल के आसपास ग्रिड पॉइंट्स हैं, तो प्रत्येक पंक्ति को निर्दिष्ट हॉल (`halo`) को शामिल करते हुए तैयार करें।

`map.setHeightScene({ verticalReference, terrain, corrections })` का उपयोग करें ताकि आधार सतह, भू-रूप और सुधारों को एक साथ स्विच किया जा सके। प्रदर्शन के समय ऊंचाई की जाँच करने के लिए, `map.getPointView(points).getPointHeight(id)` के `status` `'resolved'` बनने तक `position` को पढ़ें। मूल डेटा के मान या इकाइयाँ और आधार सतह को मानचित्र को देने से पहले जाँचने के लिए `validatePointHeight`, और इकाइयाँ समायोजित करके प्रदर्शनीय होने की पुष्टि करने के लिए `evaluatePointHeight` का उपयोग किया जा सकता है। [ऊंचाई और व्यवस्था का सार्वजनिक रूप से उपलब्ध](../../globe-map/src/height.ts)
