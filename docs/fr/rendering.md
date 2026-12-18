# Éclairage, ciel étoilé et qualité de rendu

Vous pouvez soit fixer la direction de la lumière par rapport à la caméra, soit spécifier une date et une heure pour éclairer la surface depuis la direction du soleil. L'exemple ci-dessous est ajouté au fichier `main.ts` du tutoriel qui dessine un carré sur l'équateur. [Dessiner un carré sur le globe terrestre](./tutorial.md#dessiner-un-carré-sur-le-globe)

## Basculer entre le jour et la nuit

Orientez-vous vers le méridien 0° à l'équateur et comparez la surface à midi le 20 mars et 12 heures plus tard. `utcTimeMs` spécifie l'heure Unix en millisecondes de l'heure universelle coordonnée (UTC).

```ts
const noon = Date.UTC(2026, 2, 20, 12);
const midnight = noon + 12 * 60 * 60 * 1000;
map.setLighting({ mode: 'sunlight', utcTimeMs: noon, ambient: 0.12, softness: 0.2 });
map.setStars({ ...map.getStars(), brightness: 0.6 });

const changeTime = document.createElement('button');
changeTime.textContent = 'Basculer entre le jour et la nuit';
let isDay = true;
changeTime.onclick = () => {
  isDay = !isDay;
  map.setSunlightTime(isDay ? noon : midnight);
};
canvas.after(changeTime);
```

![Globe terrestre vu depuis la même latitude et altitude. À gauche, la surface est éclairée à midi et apparaît bleue, à droite, 12 heures plus tard, la surface est sombre.](../../images/sunlight.png)

`ambient` représente la luminosité des zones où la lumière ne frappe pas directement, tandis que `softness` indique la douceur des transitions entre les zones claires et sombres. L'heure et la date changent lorsque l'application appelle `setSunlightTime`. Même si vous déplacez la vue, la direction du soleil par rapport à l'heure et la date spécifiées reste inchangée. La valeur `fixed` utilisée dans le tutoriel fixe la direction de la lumière par rapport à l'orientation de la caméra. Pour afficher la couleur originale des tuiles sans modification, utilisez `map.setLighting({ mode: 'none' })`.

Le ciel étoilé peut être configuré indépendamment de l'éclairage de la surface terrestre. Puisque `setStars` prend en paramètre l'ensemble des paramètres de configuration, pour modifier uniquement certains aspects, récupérez les valeurs actuelles en utilisant `getStars()`.

Pour afficher les paramètres d'éclairage à l'écran, lisez la valeur actuelle avec `getLighting()`. Pour lier le panneau de configuration à la carte, vous pouvez souscrire à `observeLighting()` et `observeStars()`. Les deux notifient lors d'un changement de paramètres, ce qui élimine la nécessité de réécrire le panneau de configuration à chaque mouvement de la caméra.

## Ombres des bâtiments et ombres projetées par les bâtiments

En définissant l'éclairage sur `fixed` ou `sunlight`, les murs et toits orientés vers la lumière s'illuminent. Les murs orientés vers l'arrière de la lumière présentent également des différences de luminosité selon l'orientation de la face. Cela fonctionne avec les bâtiments MVT et les couches `fill` avec une hauteur spécifiée.

Pour dessiner l'ombre que les bâtiments projettent sur le sol ou sur les bâtiments voisins, spécifiez `shadowStrength`. Même pour un même bâtiment, les surfaces où la lumière est bloquée, comme les murs d'une cour intérieure, recevront une ombre.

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

`shadowStrength` spécifie l'intensité de l'ombre sur une plage de 0 à 1. La valeur par défaut est 0. Dans ce cas, le traitement pour dessiner l'ombre est omis. À 1, seules les surfaces où la lumière est complètement bloquée conservent la luminosité spécifiée par `ambient`.

Pour dessiner finement les contours des ombres, utilisez `map.setQuality({ shadowQuality: 'high' })`. L'image dédiée aux ombres passe de 1024×1024 pixels à 2048×2048 pixels, augmentant ainsi l'utilisation de la mémoire GPU et la charge de rendu. Vous pouvez revenir à la qualité standard en appelant `map.setQuality({ shadowQuality: 'standard' })` pendant l'affichage. Dans l'exemple OSM, `Cast building shadows` affiche les ombres et `High-quality shadows` permet de basculer la qualité d'image.

Si vous souhaitez appliquer une couleur uniforme aux murs et aux toitures, réglez `extrusionShading` sur `false`. Les murs apparaîtront plus sombres que les toitures, et l'intensité des ombres projetées par les bâtiments reste ajustable via `shadowStrength`.

## Qualité et taille de rendu réelle

`setQuality` prend en paramètre les éléments à modifier. Dans l'exemple suivant, la limite du rapport de pixels utilisé pour le rendu est fixée à 1. Même sur des écrans à haute densité, la taille affichée du globe terrestre correspond à celle spécifiée en CSS.

```ts
const stopInfo = map.on('render', () => {
  const info = map.getRenderingInfo();
  console.log(info.width, info.height, info.wasm, info.antialias);
  stopInfo();
});
map.setQuality({ maxPixelRatio: 1, textureFiltering: 'trilinear' });
```

Les propriétés `width` et `height` indiquent le nombre réel de pixels du tampon de rendu. Le facteur `tileResolutionScale` détermine le niveau de détail des tuiles raster sélectionnées par rapport à l'écran. La propriété `geometryErrorPixels` spécifie l'erreur autorisée sur l'écran lors de l'approximation des surfaces courbes par des triangles. Plus la valeur est petite, plus la forme doit être détaillée.

`createGlobeData({ wasm: 'auto' })` choisit `'simd'` si le navigateur prend en charge les SIMD pour traiter plusieurs valeurs en une seule instruction, sinon il choisit `'scalar'`. `'auto'` est la valeur par défaut. Dans chaque vue utilisant ces données, vous pouvez vérifier le mode sélectionné via `map.getRenderingInfo().wasm`.

Spécifiez `antialias` pour réduire les bords dentelés des contours dans les `options` de `data.createGlobeMap(canvas, options)`. Il est appliqué lorsque le canvas obtient pour la première fois un contexte WebGL2. L'interpolation de multi-échantillonnage du rendu de globe-map nécessite l'extension `OES_shader_multisample_interpolation`. Le tutoriel spécifie `antialias: false`. [Spécification des extensions WebGL](https://registry.khronos.org/webgl/extensions/OES_shader_multisample_interpolation/) · [Options d'initialisation du globe terrestre](../../globe-map/src/types.ts)

## Mesurer le rendu dans les mêmes conditions

Vous pouvez mesurer plusieurs cadres en spécifiant le nombre de points, le nombre de mises à jour et les mouvements de la caméra avec `createBenchmark` dans `globe-map/benchmark`. Préparez un PNG utilisé dans « Afficher des tuiles raster » à `public/tiles/0/0/0.png` et ajoutez l'exemple suivant. Le canvas utilisé pour les mesures désactive également l'antialiasing avec `getContext` au début. [Préparation des tuiles d'échantillon](./sources-and-layers.md#afficher-des-tuiles-raster)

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

Enregistre 30 frames en excluant les 5 premiers. Une fois terminé, `true` et `30` apparaissent au début de la console. Si l'onglet est caché ou si la taille du canvas est modifiée pendant la mesure, l'enregistrement est interrompu et la raison est incluse dans le résultat. Lors de la comparaison, utilisez les mêmes tuiles, nombre d'entités géographiques, taille d'écran et graine de nombres aléatoires, et nommez le fichier `reference` avec un nom permettant d'identifier l'environnement et la compilation.

Si vous souhaitez mesurer les sources ou les opérations de caméra utilisées dans une application, utilisez `createObservedGlobeData` du même `globe-map/benchmark`. En enregistrant les données et en créant une vue avec `createObservedView`, puis en lançant l'enregistrement avec `setRecording(true)` sur la valeur de retour, vous recevrez les valeurs de mesure pour chaque image via un appel de rappel. Avec `resources()`, vous pouvez vérifier la mémoire et les ressources de rendu à ce moment précis. Si vous ne souhaitez mesurer que le calcul du temps de lecture ou des graduations, utilisez `createObservedTimelineCalculation` et `createObservedTimelineMarksCalculation`. [Arguments et valeurs de retour de l'API de mesure](../../globe-map/src/benchmark.ts)

## Mesurer les commandes de dessin et le temps GPU

Appelez `startGpuMeasurement()` sur une vue créée avec `createObservedView`. Cet exemple mesure le premier rendu sur un nouveau canevas. Chaque vue dispose de sa propre mesure, indépendante de `setRecording`.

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

`stop()` arrête immédiatement le comptage. Attendez le résultat avant de lancer la mesure suivante. Le délai maximal par défaut est de cinq secondes. `startGpuMeasurement(1000)` le ramène à une seconde.

| Mesure | Interprétation |
| --- | --- |
| Commandes de dessin | `drawArrays` et `drawElements` comptent les commandes ordinaires. `drawArraysInstanced` et `drawElementsInstanced` comptent les commandes qui dessinent plusieurs instances. |
| Temps CPU | `submitMs` donne le temps total en millisecondes consacré à l’envoi de ces quatre types de commandes. |
| Programmes | `programCreations` compte les programmes créés pendant la mesure et `programs` ceux qui restent à la fin. |
| Capacité des textures | `textureBytesAtStart`, `textureBytes` et `peakTextureBytes` donnent les valeurs initiale, finale et maximale en octets. |

La capacité logique se calcule à partir des dimensions et du format des textures 2D RGBA8, RGBA32F, R32F et R32UI. Elle inclut les images de résolution réduite et l’image couleur de la scène. Elle exclut la profondeur et les tampons de rendu. La mémoire physique du GPU et la mémoire WebAssembly se mesurent séparément. `view.resources().gpu` donne la capacité et le nombre de programmes actuels même en dehors d’une mesure.

`samples` répertorie les images dans l’ordre. Si `status` vaut `ready`, `ms` indique le temps écoulé sur le GPU en millisecondes, attentes entre commandes comprises. Sinon, `ms` vaut `null` et `status` en indique la raison. Par exemple, `unsupported` signale que l’[extension de chronométrage WebGL](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/) est indisponible, `disjoint` une discontinuité de l’horloge et `timeout` un dépassement du délai. Évitez de lancer d’autres mesures de temps simultanées sur le même contexte WebGL.

`result.status` vaut normalement `complete`. Il passe à `context-lost` en cas de perte du contexte ou à `released` si vous fermez la vue. Les deux opérations annulent les requêtes en attente. Une fois le contexte rétabli, vous pouvez lancer une nouvelle mesure.

## Relations d'occlusion entre les bâtiments et les étiquettes

Par défaut, si un bâtiment se trouve en premier plan, la partie des noms de lieux et de routes qui chevauche le bâtiment est masquée. La taille du texte est constante sur l'écran. Les noms de lieux et de routes au format MVT ainsi que les symboles des POI sont orientés vers la caméra selon la profondeur du point où ils ont été placés. Les images alignées le long d'un tracé via `setLineLabels()` suivent la profondeur le long du tracé. Les textes contenus dans les images raster sont rendus directement sur la surface terrestre avec l'image.

Si un point indiquant une installation ou une adresse se trouve à l'intérieur d'un même bâtiment dessiné sur une base de données MVT, le texte et les symboles restent visibles même s'ils se superposent au toit ou aux murs du bâtiment. Si un autre bâtiment se trouve en avant-plan, la partie superposée sera masquée. Pour les points situés dans des cours intérieures ou sur les limites des bâtiments, ainsi que pour les points appartenant à plusieurs bâtiments, une relation d'avant-plan/arrière-plan normale est appliquée.

Pour afficher les étiquettes visibles au-dessus du relief et de l'horizon même devant les bâtiments, spécifiez `labelDepthMode: "overlay"` lors de la création de la carte. Pour basculer vers ce mode sur une carte en cours d'affichage, utilisez `map.setLabelDepthMode("overlay")`, et revenez au mode `"scene"` pour rétablir l'état initial. Dans l'exemple OSM, vous pouvez basculer cette option via l'affichage vectoriel `Always show labels in front`.
