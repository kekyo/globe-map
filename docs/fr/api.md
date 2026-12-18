# Présentation de l’API publique

Pour créer votre première carte, suivez le tutoriel. Vous y apprendrez à afficher un globe et à ajouter des épingles et des lignes à la carte. Si vous disposez déjà d’une carte, choisissez une tâche dans le tableau. [Tutoriel](./tutorial.md)

## Relation entre les données et l'affichage

Enregistrez les fournisseurs de tuiles de carte et les coordonnées des points en tant que « source » dans le `GlobeData` retourné par `createGlobeData()`. Le `GlobeMap` retourné par `data.createGlobeMap(canvas, options)` est une « vue » correspondant à une seule toile. L'ajout de « couches » à une vue détermine comment chaque source sera rendue. Il est également possible de dessiner la même source sous forme de ligne dans une vue et sous forme de remplissage dans une autre vue.

| Ce que vous souhaitez faire | API à appeler | Utilisation |
| --- | --- | --- |
| Consulter les couches avant d’ouvrir la carte | `readMvtMetadata` | [Tuiles vectorielles](./sources-and-layers.md) |
| Charger les tuiles d’altitude de la vue | `map.createTerrainProvider` | [Terrain](./terrain-and-heights.md) |
| Importer des objets GeoJSON | `convertGeoJson`, `source.replaceGeometry` | [Vecteurs](./vector-layers.md) |
| Filtrer les objets et raccorder les lignes | `setFeatureFilter`, `getDisplayedFeatureIds`, `getJoinedLines` | [Tuiles vectorielles](./sources-and-layers.md) |
| Sélectionner les icônes et les libellés | `map.setSymbolLayout`, `map.pickSymbol` | [Points et icônes](./points-and-icons.md) |
| Animer et surligner les bâtiments | `setBuildingMode`, `getBuildingScale`, `setBuildingHighlight` | [Tuiles vectorielles](./sources-and-layers.md) |
| Mesurer les appels de dessin et le temps GPU | `view.startGpuMeasurement`, `view.resources` | [Rendu](./rendering.md) |
| Afficher l'attribution en superposant des tuiles de carte | `data.addSource`, `map.addLayer`, `map.getAttributions` | [Sources et couches](./sources-and-layers.md) |
| Mettre à jour les coordonnées et les attributs d'un point et changer son icône | `updateMany` de la source de points, `observePoint`, et `setFeatureStyles` de la couche d'icônes | [Points et icônes](./points-and-icons.md) |
| Afficher des routes et des bâtiments, et lire leurs attributs au clic | `replaceFeatures` de la source vectorielle, `pickExtrusion` de la couche et `pickBuilding` de la carte en tuiles | [Entités géographiques fournies par vous-même](./vector-layers.md) · [Entités géographiques dans les tuiles distribuées](./sources-and-layers.md#consulter-les-attributs-des-entités-chargées) |
| Déplacer la vue et associer les positions à l'écran avec les coordonnées géographiques | `map.setView`, `map.project`, `map.unproject`, `map.pickSurface` | [Vue et manipulation](./view-and-controls.md) |
| Animer les changements de position ou d’apparence | `interpolation` dans la valeur fournie à la mise à jour et `getPointState` de la source de points | [Interpolation](./interpolation.md) |
| Lire l'altitude pour attribuer une hauteur au relief et aux points | `heightGridSamplesFromRows`, `data.heightGrids`, `data.registerTerrain`, `map.setHeightScene` | [Relief et altitude](./terrain-and-heights.md) |
| Enregistrer les observations pour afficher l'état à un moment donné | `data.createPointHistory`, `data.createPointLiveHistory`, `map.getPointView`, `data.createRecordTimeQuery` | [Historique et timeline](./timeline.md) |
| Choisir la source lumineuse, la voûte céleste et la qualité d'image | `map.setLighting`, `map.setStars`, `map.setQuality`, `map.getRenderingInfo` | [Paramètres de rendu et mesures](./rendering.md) |

Les sources enregistrées peuvent être énumérées avec `data.getSources()` et récupérées par leur ID via `data.getSource(id)`. `map.getLayers()` retourne les couches de cette vue du bas vers le haut, tandis que `map.getLayer(id)` retourne une seule couche. Pour fermer la carte, appelez `map.release()`, et une fois toutes les vues partagées terminées, libérez également les données avec `data.release()`.

## Recevoir les changements d'écran

Abonnez-vous aux événements avec `map.on(eventName, listener)`. Utilisez `viewchange` pour synchroniser l’interface avec la vue, `render` pour effectuer une opération à chaque image et `idle` pour attendre la fin des requêtes concernant la zone visible. L’événement `error` signale notamment les échecs de chargement des tuiles. Les événements `contextlost` et `contextrestored` signalent la perte et le rétablissement du contexte WebGL.

Les modifications de la liste des couches sont reçues via `layerschange`. Affichez la valeur actuelle de `map.getAttributions()` dans la colonne d'attribution, et relisez-la lorsque `attributionschange` est déclenché. Cette notification est envoyée lorsque l'attribution affichée change, lors du basculement des couches ou du chargement des paramètres de distribution de tuiles (TileJSON). Les modifications de la source des données partagées sont reçues via `data.on('sourceschange', ...)`. L'appel de la fonction retournée par `on` permet de se désabonner.

`observeLayers()` et `observeAttributions()` retournent des fonctions pour lire la valeur actuelle avec `getSnapshot()` et souscrire aux modifications avec `subscribe()`. L'exemple suivant affiche la liste des couches une seule fois au début et la met à jour uniquement lorsque l'ordre ou la configuration change.

```ts
const layers = map.observeLayers();
const showLayers = () => console.log(layers.getSnapshot().map(layer => layer.id));
showLayers();
const stop = layers.subscribe(showLayers);
// Appelez stop() lorsque vous fermez la liste.
```

## Modules à importer

| Destination d'importation | API publique principal |
| --- | --- |
| `globe-map` | Fonctions pour créer des données géographiques avec `createGlobeData`, manipuler les grilles d'altitude et les moments de lecture, ainsi que les types TypeScript comme `GlobeMap` et `PointInput`. [Définitions publiques](../../globe-map/src/index.ts) |
| `globe-map/controls` | `attachPointerControls` active le déplacement par glissement, la molette et les gestes tactiles. Utilisez `touch` dans `PointerControlsOptions` pour régler le défilement de la page, le seuil de rotation et les notifications d’appui. [Gestes de pointeur](./view-and-controls.md#commandes-du-pointeur) |
| `globe-map/react` | Vous pouvez partager des données en utilisant `GlobeDataProvider`, `GlobeView` et des hooks, et manipuler la carte depuis des composants React. [Afficher une carte avec React](./react.md) |
| `globe-map/benchmark` | Vous pouvez reproduire les mêmes conditions de rendu avec `createBenchmark`. Pour mesurer la carte de votre propre application, utilisez `createObservedGlobeData`. [Mesurer le rendu](./rendering.md#mesurer-le-rendu-dans-les-mêmes-conditions) |
