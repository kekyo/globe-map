# Relief du terrain et altitude des points

Enregistrer une grille d'altitude avec `data.registerTerrain(...)` et transmettre sa valeur de retour à `map.setTerrain(...)` permet de rendre les tuiles en suivant le relief. Les icônes des points peuvent être placées soit à la hauteur mesurée depuis le plan de référence, soit au-dessus de la surface, soit à une distance spécifiée depuis la surface.

## Créer une colline avec une grille d'altitude

Ajoutez ceci à `main.ts` après avoir exécuté « Placer un marqueur sur un point ». Dans cet exemple, on attribue une altitude à 5 points du nord au sud et de l'est à l'ouest, créant une colline de 2 400 m au centre. Pour observer la surface en diagonale depuis le haut, la caméra est placée au sud de la colline. [Préparation des marqueurs](./points-and-icons.md#placer-un-marqueur-sur-un-point)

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

Pour afficher la même colline sur plusieurs vues, passez la même inscription à chaque `setTerrain(hill)`. Après avoir sélectionné la dernière vue, vous pouvez libérer l'inscription avec `hill.release()`. Les vues sélectionnées peuvent continuer à faire référence à l'altitude.

`heightGridSamplesFromRows()` organise les altitudes ligne par ligne du nord au sud, et dans chaque ligne, de l'ouest à l'est. Si vous uniformisez la longueur de chaque ligne, la taille de la grille est déterminée par le nombre de lignes et de colonnes. L'altitude 0 m s'écrit `0`, et les valeurs manquantes s'écrit `null`. Avec `sampleLocation: 'nodes'`, les points de grille externes se situent sur les quatre côtés de la zone spécifiée.

`verticalReference` est le nom de la surface de référence utilisée pour mesurer la hauteur. Par exemple, `'sphere'` correspond à la sphère de référence du globe terrestre et constitue la valeur par défaut lors de la création de cartes. Avant de passer la grille, assurez-vous d'aligner les valeurs d'altitude sur la même référence en mètres que celle de la carte.

## Aligner les icônes sur le terrain

Tracez une ligne blanche traversant la colline sur la surface du sol et alignez la base de la flèche avec la hauteur du point. La flèche de gauche s'affiche à 3 300 m au-dessus de la surface de référence, celle du centre au niveau de la surface du sol au sommet de la montagne, et celle de droite à 900 m au-dessus de la surface du sol à ce point.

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

![La ligne blanche suit la pente de la colline. La flèche centrale touche la ligne du sommet, tandis que les flèches de gauche et de droite se situent à une hauteur supérieure à la ligne.](../../images/terrain-heights.png)

La première valeur dans la console est l'entrée de 900 m, la suivante est la hauteur d'affichage avec l'altitude du terrain ajoutée. `clamp-to-terrain` place l'élément sur le terrain en cours de rendu, indépendamment de la valeur `z` d'entrée. Vous pouvez vérifier l'altitude du terrain au point désigné par `map.pickSurface`. Pour revenir à la sphère originale, appelez `map.setTerrain(null)`. [Vérifier le point cliqué](./view-and-controls.md#examiner-un-point-au-clic)

## Charger l'altitude depuis les tuiles raster

Indiquez la zone couverte et la fonction de téléchargement dans `map.createTerrainProvider(...)`. À chaque déplacement de la caméra, la carte sélectionne les tuiles nécessaires et actualise le relief. L’[exemple OSM](../../examples/osm/mountain-terrain.ts) charge en priorité les environs du sommet choisi. Chaque pixel d’un PNG Terrarium contient une altitude. Voir les [données d’altitude en japonais](../../examples/osm/data/README_ja.md).

Cet exemple charge les tuiles depuis `/terrain/` sur le même serveur. `z` désigne le niveau de zoom, `x` la colonne à partir de l’ouest et `y` la ligne à partir du nord. Donnez à `minimumMeters` et `maximumMeters` les limites des altitudes avant correction, y compris dans les zones encore à charger.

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

Transmettez à `fetch` le `signal` reçu par `load` pour permettre l’annulation des requêtes devenues inutiles. Renvoyez `null` en l’absence de données et levez une exception en cas d’échec de la requête. `noData` inclut les tuiles dont aucun pixel n’est valide.

Après une erreur réseau, `terrain.retry()` recharge la zone courante. La carte continue à utiliser les altitudes disponibles. Si la transmission d’un résultat a échoué, la carte reçoit à nouveau ce résultat. `terrain.getState().limited` vaut `true` lorsque les limites de mémoire ou du nombre de tuiles réduisent la couverture ou la résolution.

`encoding` accepte aussi `terrain-rgb`, `gsi-png` et `gsi-txt`. Si la référence d’entrée `verticalReference` diffère de celle de la carte, indiquez le modèle de correction décrit plus bas, par exemple `correction: { model, toReference: 'sphere' }`. `toReference` désigne la référence de la carte. La carte corrige les altitudes avant de compléter les bords à partir des tuiles voisines.

Appelez `stop()` pour arrêter les notifications et `terrain.release()` pour retirer le relief. Changer de relief ou fermer la carte arrête aussi les téléchargements. Pour choisir les tuiles vous-même, utilisez `map.getSurfaceTileRequests(...)` ou `map.getTerrainTileRequests(...)` pour tenir compte des altitudes du relief enregistré.

`data.heightGrids` contient les fonctions `createPng` pour charger les PNG récupérés, `createTxt` et `createJson` pour lire les textes ou JSON d'altitude. Vous pouvez aligner les grilles sur une même référence ou interpoler les bordures entre les tuiles adjacentes avant de les transmettre à la carte via `registerTerrain`. Pour gérer les requêtes de téléchargement et les réessais au niveau de chaque tuile, conservez l'état d'acquisition avec `createAcquisition` et mettez à jour les tuiles nécessaires avec `map.updateTerrainAcquisition`. La communication réseau est gérée par l'application. [Grille publique](../../globe-map/src/height-grid-factory-types.ts)

Pour préparer la grille avant de créer le canvas, passez le factory créé avec `createHeightGridFactory()` à `createGlobeData({ heightGridFactory: factory })`. Si vous souhaitez libérer les grilles par unité de travail sur le même espace mémoire, utilisez `createHeightGridScope(factory)`.

## Superposer des données ayant des références d'altitude différentes

Si l'altitude représentée par le point et la surface de référence sur laquelle la vue dessine le sol diffèrent, enregistrez la correction avec `data.registerHeightCorrection(...)`. Spécifiez la surface de référence et l'ID de la correction dans `placement.reference` et `placement.correctionId` du point, puis appliquez la correction à cette vue avec `map.setHeightCorrections([...])`. En utilisant une grille de correction, une différence en mètres est ajoutée en fonction de la latitude et longitude du point.

Vous pouvez également utiliser `heightGridSamplesFromRows()` pour les grilles de correction. Lorsque vous créez un modèle de correction avec `data.heightGrids.createModel(geometry)`, passez les valeurs de correction dans le même format à `writeRows(rows)` du constructeur retourné. Pour les modèles possédant également des points de grille dans les zones périphériques, préparez chaque ligne en incluant la marge spécifiée (`halo`).

Pour basculer ensemble la surface de référence, le relief et les corrections, utilisez `map.setHeightScene({ verticalReference, terrain, corrections })`. Pour vérifier la hauteur lors de l'affichage, lisez le `position` uniquement après que le `status` de `map.getPointView(points).getPointHeight(id)` soit devenu `'resolved'`. Pour vérifier les valeurs, les unités et la surface de référence des données brutes avant de les transmettre à la carte, utilisez `validatePointHeight`. Pour évaluer si les unités sont harmonisées et si l'affichage est possible, utilisez `evaluatePointHeight`. [Publication de la hauteur et de la disposition](../../globe-map/src/height.ts)
