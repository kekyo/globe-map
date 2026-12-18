# Utiliser des tuiles raster et vectorielles

L'unité utilisée pour distribuer une carte en la divisant en zones de taille fixe s'appelle « tuile ». Il existe deux types de tuiles utilisables avec globe-map.

![tiling](../../images/tiling.png)

- Les tuiles raster sont des images de carte déjà rendues. Il suffit d'appliquer l'image sur la surface terrestre pour afficher la même carte que celle du fournisseur. Une autre image est nécessaire pour modifier la palette de couleurs.
- Les tuiles vectorielles contiennent la forme et les attributs des entités géographiques. Lors du rendu dans le navigateur, vous pouvez choisir l'épaisseur et la couleur des lignes des routes, la taille de la police des noms de lieux, etc.

La forme `XYZ` pour identifier les coordonnées spécifie chaque tuile à l'aide du numéro de colonne `x` qui augmente de l'ouest vers l'est, du numéro de ligne `y` qui augmente du nord vers le sud, et du niveau de zoom `z`.

> Le `z` du tuile est le niveau de zoom, et la `view.z` de la caméra est l'altitude en mètres.

## Afficher des tuiles raster

Reprenez l’exemple du tutoriel où vous avez dessiné un carré sur l’équateur. Placez une tuile raster à quatre couleurs sous le carré. Enregistrez l’image PNG fournie dans `public/tiles/0/0/0.png` dans l’application Vite. Le navigateur peut la charger depuis `/tiles/0/0/0.png`. [Dessiner un carré sur le globe](./tutorial.md#dessiner-un-carré-sur-le-globe) · [Tuile à quatre couleurs](../../globe-map/tests/fixtures/public/tiles/0/0/0.png)

Ajoutez le code suivant à la fin de `main.ts`. La source `raster-xyz` spécifie l'emplacement des tuiles raster et le système de projection, tandis que la couche `raster` indique la source à afficher. En passant un ID de couche existant comme deuxième argument à `addLayer`, vous pouvez l'ajouter juste en dessous de celui-ci.

```ts
const imagery = data.addSource({
  id: 'imagery',
  type: 'raster-xyz',
  tilingScheme: 'web-mercator',
  urlTemplate: '/tiles/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
  attributions: [{ text: 'globe-map Image d\'exemple' }],
});
const tiles = map.addLayer(
  { id: 'base-tiles', type: 'raster', source: imagery },
  'square-fill',
);
```

Quand vous faites glisser le globe, la tuile à quatre couleurs tourne avec lui et le carré reste au-dessus. Pour une carte réelle, adaptez `urlTemplate`, le nombre de pixels par côté, la plage de zoom et l’attribution au fournisseur. Au niveau de zoom 0, `web-mercator` utilise une colonne et une ligne et exclut les pôles. Avec `equirectangular`, les longitudes et les latitudes sont espacées régulièrement et les deux colonnes de l’unique ligne au niveau 0 couvrent les deux pôles.

Les images des tuiles raster apparaissent d'abord depuis la surface du sol dans la zone où elles arrivent pour la première fois, puis basculent de l'image grossière à l'image détaillée au même emplacement de surface lorsque les tuiles détaillées arrivent. La durée du fondu peut être spécifiée pour chaque couche `raster` et `mvt`. La valeur par défaut est de 300 millisecondes. Par exemple, `addLayer({ id: 'base-tiles', type: 'raster', source: imagery, tileFadeDurationMs: 0 })` effectue le basculement dès le frame où l'image arrive.

Pour superposer une image de nuages au-dessus de la surface, spécifiez la hauteur par rapport à la surface de référence en mètres dans la couche du raster qui dessine l'image, comme suit : `setPlacement({ mode: 'constant', heightMeters: 2000 })`. Vous pouvez revenir à l'affichage suivant la surface terrestre avec `setPlacement({ mode: 'terrain' })`. Lorsque vous lisez la configuration depuis un fichier, vous pouvez passer la valeur à `validateRasterPlacement(value)` de `globe-map` pour vérifier le mode et la hauteur avant de les appliquer à la couche.

## Changement d'affichage et attribution

La mention de l'« attribution » consiste à identifier les groupes ou organisations qui fournissent les informations de la carte.
La gestion et la maintenance des informations de carte peuvent impliquer de nombreuses personnes, et l'affichage de ces informations d'attribution est souvent obligatoire.
Dans globe-map, ces informations peuvent être gérées par source.

L'état d'affichage et l'opacité peuvent être modifiés par couche. Les attributs de la colonne d'attribution concernent les couches affichées dont l'opacité est supérieure à 0. `map.getAttributions()` renvoie ces attributions et regroupe ceux qui ont le même texte et la même cible de lien.

Placez la colonne d'attribution immédiatement après le `canvas` dans `index.html`.

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

Ajoutez le code suivant dans `main.ts`. En cliquant sur le bouton pour masquer les tuiles, la surface bleue apparaît et l'attribution de l'image d'exemple disparaît.

```ts
tiles.setState({ opacity: 0.8 });
const toggle = document.createElement('button');
toggle.textContent = 'Basculer les tuiles';
toggle.onclick = () => tiles.setState({ visible: !tiles.getState().visible });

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
canvas.after(toggle);
```

Pour chaque attribution, spécifiez le texte à afficher avec `text`. Si vous spécifiez une URL HTTP ou HTTPS dans `url`, le texte devient un lien dans cet exemple. Pour supprimer la colonne d'attribution, vous pouvez annuler l'abonnement avec `stopCredits()`.

Pour réorganiser les couches après leur ajout, utilisez `map.moveLayer('base-tiles', 'square-fill')`. Plusieurs couches peuvent utiliser la même source. Pour supprimer une source, retirez d'abord les couches qui la référencent via `map.removeLayer(...)` dans chaque vue, puis appelez `data.removeSource(...)`.

## Passer à des images de moments différents

Sur une carte dont les images varient selon l’heure, par exemple une carte des précipitations, utilisez `setContext` sur la source `raster-xyz` pour changer les images tout en conservant la couche existante. Ici, le fournisseur propose les images à l’adresse `/rain/time/{z}/{x}/{y}.png`, où `time` représente l’heure de l’image.

```ts
const showRain = (stamp: string) => imagery.setContext({
  urlTemplate: `/rain/${encodeURIComponent(stamp)}/{z}/{x}/{y}.png`,
  cacheKey: stamp,
});
showRain('1200');
```

La combinaison de l’URL et de `cacheKey` permet de retrouver les images réutilisables. Quand aucune image n’est disponible à l’heure choisie, appelez `setContext(null)` pour arrêter l’affichage et les requêtes. Pour changer de fournisseur, y compris la projection, la plage de zoom et l’attribution, lisez la configuration avec `getConfiguration()` et transmettez la nouvelle configuration complète à `setConfiguration(...)`. La modification s’applique à toutes les vues qui utilisent cette source.

| Objectif de chargement | Manipulation des sources raster |
| --- | --- |
| Revenir d'une erreur de communication | Ré-obtenir les tuiles raster échouées nécessaires à l'affichage via `retry()` |
| Recharger les images de l'instant actuel depuis la source | `reload()` supprime l'image actuelle et met à jour le cache HTTP |
| Vider le cache des images chargées | `clearCache('all')` supprime les images de tous les instants. Si l'argument est omis, l'instant actuel est ciblé |

## Charger les tuiles vectorielles

Mapbox Vector Tile (MVT) est un format qui enregistre les formes et attributs d'entités géographiques comme les routes et les bâtiments, divisés par couche. Une fois globe-map installé, vous pouvez charger le MVT v2 distribué sous forme XYZ Web Mercator.

Après avoir ajouté la tuile à quatre couleurs, enregistrez la source de tuiles vectorielles avec `data.addSource(...)` et superposez la couche à la carte avec `map.addLayer(...)`. L’exemple lit l’URL des tuiles, la plage de zoom, les noms des couches et l’attribution dans la configuration TileJSON de la Fondation OpenStreetMap. [Exemple du tutoriel](./tutorial.md#afficher-une-carte-avec-des-tuiles-vectorielles) · [TileJSON officiel](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)

```ts
const osm = data.addSource({
  id: 'osm', type: 'mvt-xyz',
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});
const basemap = map.addLayer({ id: 'osm-map', type: 'mvt', source: osm, fallbackHeightMeters: 5 });
```

Nous utilisons des Web Workers pour dessiner les tuiles en parallèle du traitement des entrées du navigateur. Si le nombre de processeurs logiques signalés par le navigateur est supérieur ou égal à 8, nous utilisons par défaut un maximum de 4 Workers par source. Sinon, ou si le nombre est inconnu, la limite est de 2 Workers.

En spécifiant un entier entre 0 et 4 pour `workerCount` dans `data.addSource(...)`, vous pouvez définir une limite par source. Lorsque vous ouvrez plusieurs cartes, essayez `workerCount: 1` ou `workerCount: 2` pour réduire la consommation de mémoire. Si `workerCount: 0` est spécifié ou si les Worker ne peuvent pas être lancés, le traitement des tuiles sera divisé et exécuté sur le fil principal.

Après l'affichage de la première carte, les zones nouvellement visibles via un déplacement panoramique ou un zoom sont immédiatement affichées avec les images disponibles localement. Lorsque des images détaillées arrivent, la transition se fait par fondu depuis l'image grossière située au même emplacement.

L'objet de rendu pour `type: 'mvt'` concerne toutes les couches du fournisseur. En l'absence d'une liste de couches, les surfaces sont colorées, les lignes tracées et les points représentés par des symboles en utilisant les noms et formes inclus dans les tuiles. Lors de la rotation du globe terrestre, les noms de lieux restent horizontaux par rapport à l'écran, tandis que les noms de routes s'orientent le long des routes. Dans les zones encombrées, les chevauchements d'étiquettes sont évités.

Pendant le déplacement, les noms de lieux principaux, les noms de gares et les noms déjà visibles sont prioritaires. Lorsque la vue s'arrête, les étiquettes sont sélectionnées à nouveau parmi tous les candidats dans la zone visible. Lorsque de nouveaux noms à afficher sont nombreux, ils sont affichés sur plusieurs frames.

La position par défaut du nom de la route est le point médian suivi de la longueur de la route à l'intérieur du tuile d'affichage. Vous pouvez sélectionner individuellement la position et l'orientation avec `labelLayout`. Par exemple, `basemap.setLabelLayout({ placement: 'visible', rotation: 'viewport' })` affiche horizontalement le nom de la route au point médian du tronçon de route qui apparaît le plus long sur l'écran. `placement: 'fixed'` fixe le nom de la route au point médian à l'intérieur de la tuile et le masque si ce point est caché. `rotation: 'map'` aligne le nom de la route avec l'orientation de la route et le nom du point avec l'axe est-ouest de ce point. `setLabelLayout({})` revient à la configuration par défaut.

La fondation OpenStreetMap distribue via `shortbread_v1` 26 couches. Les entités géographiques varient selon l'emplacement et le niveau de zoom : la mer est incluse dès le niveau 0, les routes à partir du niveau 5, et les bâtiments et adresses au niveau 14. Un zoom supplémentaire permet de redessiner les routes et les textes en fonction de la forme chargée et de l'échelle correspondante. [Spécifications des couches de Shortbread](https://shortbread-tiles.org/schema/1.0/) · [TileJSON officiel](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)

Lors de l'utilisation des tuiles officielles d'OpenStreetMap, veuillez inclure un lien vers la mention de droits d'auteur sur la carte. Le champ `attribution` du TileJSON peut contenir le texte et le lien. Lorsque globe-map charge l'attribution de la source, elle sera reflétée dans la section d'attribution précédente. Avant l'obtention ou si le texte affiché n'est pas défini dans les paramètres de distribution, les `attributions` spécifiées dans la source seront utilisées. [Attribution du TileJSON](https://github.com/mapbox/tilejson-spec/blob/master/3.0.0/README.md#34-attribution) · [Politique d'utilisation des tuiles vectorielles de la fondation OSM](https://operations.osmfoundation.org/policies/vector/)

Si vous utilisez directement l'URL des tuiles, remplacez `tileJsonUrl` par `urlTemplate: 'https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt'`. Dans ce cas, spécifiez également la plage de zoom et l'attribution dans la source. Ce serveur utilise `minZoom: 0`, `maxZoom: 14` et enregistre le texte et le lien d'OpenStreetMap dans `attributions`.

### Définir la hauteur des bâtiments

Les couches `building` et `buildings` utilisent `render_height` ou `height` pour la hauteur du toit. La hauteur du plancher est définie par `render_min_height` ou `min_height`, et par défaut elle est de 0 m. Les deux valeurs représentent la hauteur par rapport au sol. Par exemple, si le toit est à 95 m et le plancher à 15 m, la façade s'étend de 15 m à 95 m par rapport au sol. [Attribution des bâtiments OpenMapTiles](https://openmaptiles.org/schema/#building)

![Carte de la gare de Nagoya vue en perspective, montrant les toits et les façades des bâtiments avec une hauteur de 5 m](../../images/openstreetmap-vector-buildings.png)

[Données cartographiques © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

Le mode d’affichage par défaut des bâtiments est `"extruded"`. Pour chaque groupe, la distance à la caméra et la hauteur des bâtiments déterminent s’il faut les afficher en 3D. La longueur des ombres intervient aussi si elles sont activées. À hauteur égale, les premiers bâtiments affichés en 3D sont ceux qui se trouvent près du centre de l’écran en vue verticale et ceux du premier plan en vue oblique. Le calcul est refait après chaque déplacement de la carte.

Les bâtiments lointains dont la hauteur et les ombres apparaissent réduites sur l'écran, ainsi que les bâtiments qui ne peuvent pas être stockés dans la mémoire allouée pour le rendu 3D, ne sont dessinés que par leur contour sur la surface terrestre. Le choix de l'un ou l'autre de ces modes d'affichage permet de sélectionner un bâtiment via `pickBuilding`.

Pour afficher tous les bâtiments en plan, spécifiez `buildingMode: "flat"` lors de la création de la couche ou appelez `basemap.setBuildingMode("flat")`. Les deux options dessinent la silhouette des bâtiments sur le sol tout en conservant les cours intérieures. Vous pouvez revenir à l'affichage en 3D en utilisant `basemap.setBuildingMode("extruded")`.

Pour les bâtiments dont la hauteur n'est pas enregistrée, vous pouvez spécifier une hauteur fictive en utilisant `fallbackHeightMeters`. Si l'option est omise, la valeur par défaut est de 0 m, ce qui applique la forme du bâtiment directement sur le sol. Si une propriété de hauteur est disponible, sa valeur sera utilisée. Dans l'exemple ci-dessus, une hauteur fixe est employée, de sorte que les bâtiments Shortbread ne contenant pas de hauteur seront uniformément de 5 m. [Couche des bâtiments Shortbread](https://shortbread-tiles.org/schema/1.0/#layer-buildings)

Pour obtenir une représentation estimée similaire à la démo OSM, spécifiez une altitude de référence positive et `fallbackHeightMode: 'density'`. La référence est multipliée par au maximum 2 selon la surface occupée par les bâtiments dans les tuiles d'origine, et la hauteur de chaque bâtiment est ajustée entre 0,5 et 1,5 fois cette valeur. Les couleurs varient légèrement d'un bâtiment à l'autre. Les bâtiments situés sur les bords des tuiles d'origine sont rendus avec l'altitude de référence et la couleur de base spécifiées afin de correspondre à la représentation des tuiles adjacentes. Dans les deux modes, une bordure est ajoutée aux périmètres et aux cours intérieures.

Pour les bâtiments dont la hauteur est estimée, une altitude de référence commune spécifiée via `fallbackHeightMeters` est utilisée pour déterminer la plage de la représentation en trois dimensions. Le toit, les faces latérales et les ombres sont rendus en utilisant les hauteurs estimées spécifiques à chaque bâtiment.

La propriété `height` retournée par `pickBuilding` contient la hauteur du toit `roofMeters` et la hauteur de la base `baseMeters` en mètres. Pour les bâtiments dont la hauteur du toit a été interpolée, `estimated` est `true`. La hauteur configurée peut également être obtenue en vue plane. Si aucune hauteur valide n'est disponible en tant que volume, `height` est omis.

### Choisir le thème et les couches à afficher

Le thème par défaut est `'light'`. Vous pouvez passer au thème sombre avec `basemap.setTheme('dark')`. Pour spécifier des couleurs ou des largeurs de ligne, passez le thème sous forme d'objet. L'exemple suivant, basé sur le thème sombre, colore les routes en orange et spécifie les attributs à utiliser pour les noms de lieux dans l'ordre du nom anglais puis du nom local. Ce thème peut également être sauvegardé au format JSON.

```ts
basemap.setTheme({
  base: 'dark',
  layers: {
    streets: { lineColor: '#eea85b', lineWidth: 3 },
    place_labels: { textColor: '#ffefd4', labelFields: ['name_en', 'name'] },
  },
});
```

Spécifiez le nom de la couche du fournisseur dans la clé `layers`. Pour les polygones, utilisez `fillColor`; pour les lignes, `lineColor` et `lineWidth`; pour les points, `pointColor` et `pointRadius`; pour le texte, `textColor` et `textSize`. Pour modifier la couleur de fond de l'ensemble du thème, spécifiez `background`. Les couleurs sont au format `#rrggbb`; la largeur, le rayon et la taille du texte sont en pixels.

Pour restreindre l'affichage, utilisez `filter`. Si vous omettez `include`, toutes les couches sont ciblées, et les couches listées dans `exclude` sont exclues de ce groupe. Veuillez faire correspondre les noms exactement aux noms de couche du fournisseur. Lors de la création d'une carte, vous pouvez spécifier `theme` et `filter` dans `addLayer()`, et appliquer des modifications à la même couche pendant l'affichage.

```ts
basemap.setFilter({ exclude: ['addresses', 'pois'] }); // Exclure les adresses et les installations
basemap.setFilter({ include: ['ocean', 'water_polygons', 'water_lines'] }); // Uniquement les zones aquatiques
basemap.setFilter(null); // Retourner à toutes les couches
```

### Rendre individuellement certaines entités géographiques

Pour isoler les routes de la carte, ajoutez une couche de visualisation référençant la même source. `sourceLayer` est le nom de la couche de la source de diffusion, et `id` est le nom de la couche de visualisation attribué par l'application. L'exemple suivant retire uniquement les lignes des routes depuis la carte de base et superpose une ligne rouge par-dessus. Les noms de routes restent sur la carte de base car ils sont inclus dans `street_labels`.

```ts
basemap.setFilter({ exclude: ['streets'] });
const roads = map.addLayer({
  id: 'highlighted-roads', type: 'line', source: osm, sourceLayer: 'streets',
  paint: { lines: 'lines', color: '#bb3838', width: 3 },
});
```

`roads.setState({ visible: false })` masque uniquement les routes. Pour colorier individuellement les polygones, spécifiez `fill`, et pour placer des images personnalisées sur les points, spécifiez `icons`. La carte de base et les couches individuelles partagent l'acquisition de tuiles depuis la même source.

### Consulter les attributs des entités chargées

`getFeatureIds(sourceLayer, offset, limit)` renvoie les ID des entités géographiques déjà chargées depuis la couche spécifiée. `offset` est le nombre d'éléments à sauter depuis le début, et `limit` est le nombre d'éléments à récupérer à la fois (maximum 1 000). Dans l'exemple suivant, une fois le chargement et le rendu de la carte stabilisés, une route est sélectionnée et ses attributs sont affichés dans la console.

```ts
const visible = map.getMvtFeatures(osm);
map.on('idle', () => {
  const [id] = visible.getFeatureIds('streets', 0, 1);
  if (id === undefined) return;
  const road = visible.getFeature('streets', id);
  if (road) console.log(road.originalId, road.properties);
});
```

Ce que `map.getMvtFeatures(osm)` permet de vérifier sont les tuiles utilisées pour l'affichage de cette vue. Pour vérifier les tuiles de toutes les vues partageant des données, utilisez `osm.getFeatureIds()` et `osm.getFeature()` de la source. Les routes traversant plusieurs tuiles reçoivent un ID différent par tuile. L'ID original enregistré par le diffuseur dans MVT peut être récupéré via `originalId`. Pour les entités géographiques dont l'ID original est omis, la valeur est `undefined`.

Pour contrôler individuellement la manière dont les caractères sont dessinés, créez des images de caractères à partir de `properties.name` retourné par `getFeature()` et enregistrez-les avec `data.addIcon()`. L'assignation de ces images à chaque point présent dans `pointIds` de l'entité géographique est gérée par `setFeatureStyles()` de la couche `icons`. Pour afficher les noms de routes le long des lignes, enregistrez les chemins avec `data.createLineLabelPath()` et passez-les à `setLineLabels()` conjointement avec les images de caractères. Lorsque vous utilisez des chemins MVT, convertissez les coordonnées de tuile en coordonnées géographiques en suivant l'attribut `space` de l'entité géographique. [Positionnement des icônes et des images de caractères](./points-and-icons.md)

Avec `osm.getState()`, vous pouvez vérifier l'état de chargement via `loading` et le contenu de l'erreur via `error`. Une fois la communication rétablie, l'appel à `osm.retry()` relance le chargement des tuiles et des paramètres de diffusion nécessaires à l'affichage qui ont échoué lors de la récupération.

`basemap.pickBuilding({ x, y })` sélectionne un bâtiment à partir des coordonnées CSS pixels sur le canvas. Le `footprintId` retourné identifie individuellement chaque empreinte de bâtiment incluse dans la tuile. Pour une même empreinte, l'ID est identique quelle que soit la sélection effectuée (toit, façade ou vue en plan). Dans les cours intérieures ou les zones sans bâtiment, `undefined` est retourné.

Pour certains tuiles, les contours de plusieurs bâtiments sont regroupés en une seule entité géographique. Dans ce cas, chaque contour possède un `footprintId` différent, tandis que l'`id` et les attributs de l'entité originale sont communs. Pour consulter les attributs originaux, passez `sourceLayer` et `id` à `getFeature()`. Les bâtiments divisés entre des tuiles de diffusion adjacentes reçoivent un ID de contour différent pour chaque tuile.

```ts
const hit = basemap.pickBuilding(point);
if (hit) {
  const feature = map.getMvtFeatures(osm).getFeature(hit.sourceLayer, hit.id);
  console.log(hit.footprintId, feature?.properties, feature?.originalId);
}
```

## Consulter et filtrer les tuiles vectorielles

`readMvtMetadata` lit le document TileJSON sans télécharger les tuiles. Pour changer de service, annulez la demande précédente avec `controller.abort()`. Si `metadata.layers` est absent, le service n’a pas fourni de liste. Une liste vide indique qu’aucune couche n’est disponible. Les niveaux de zoom sont communs à la couche et au service. Transmettez `metadata` à la source pour réutiliser la configuration.

```ts
import { readMvtMetadata } from 'globe-map';

const controller = new AbortController();
const metadata = await readMvtMetadata(tileJsonUrl, controller.signal);
for (const [name, range] of metadata.layers ?? []) {
  console.log(name, range.minZoom, range.maxZoom);
}
const source = data.addSource({ id: 'streets', type: 'mvt-xyz', metadata });
```

Pour tracer les voies ferrées séparément, excluez-les du fond de carte. La largeur passe linéairement de 2 pixels au zoom 10 à 6 au zoom 14 et garde la valeur limite au-delà. Les ponts passent au-dessus des voies et les tunnels en dessous, en pointillés dès le zoom 14.

```ts
const rail = ['in', ['get', 'class'], ['literal', ['rail', 'transit']]];
basemap.setTheme({ layers: { transportation: {
  filter: ['!', rail],
  lineWidth: ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 6],
  bridgeFilter: ['==', ['get', 'brunnel'], 'bridge'],
  tunnelFilter: ['==', ['get', 'brunnel'], 'tunnel'],
} } });
const trains = map.addLayer({
  id: 'railways', type: 'line', source: osm, sourceLayer: 'transportation',
  filter: rail, joinBy: ['name', 'class'],
  paint: { lines: 'lines', color: '#606060', width: 2, dash: [4, 2] },
});
```

Sur une couche `line`, `fill` ou `icons`, `setFeatureFilter` modifie la sélection sans recharger les tuiles. Passez `null` pour effacer le filtre. Une expression incorrecte conserve la sélection précédente. `getDisplayedFeatureIds()` renvoie les identifiants retenus pour ce type de géométrie. Utilisez `getMvtFeatures` pour accéder aux originaux.

`get` renvoie `null` si l’attribut manque. `coalesce` retient la première valeur non nulle. `geometry-type` renvoie `point`, `line` ou `polygon`. `zoom` indique le niveau affiché. Les comparaisons préservent les types. Utilisez `in` avec un tableau `literal`, `all` pour toutes les conditions, `any` pour au moins une et `!` pour la négation. (`==`, `!=`, `>`, `>=`, `<`, `<=`)

`joinBy` raccorde les extrémités sans ambiguïté dont les attributs concordent et assure la continuité des tirets. Chaque tracé de `getJoinedLines()` contient les `featureIds` dans l’ordre et les `vertices` géographiques. Passez les sommets à `data.createLineLabelPath`, appelez `setLineLabels` puis libérez votre référence. La couche garde la sienne. [MVT](../../globe-map/tests/mvt-inspector.html)

## Hauteur et sélection des bâtiments

La transition s’inverse à partir de la hauteur affichée. `getBuildingScale()` va de 0 en plan à 1 à pleine hauteur. Passez le `footprintId` de `pickBuilding` à `setBuildingHighlight` pour colorer cette seule emprise dans cette vue. Passez `null` pour effacer la sélection.

```ts
basemap.setBuildingMode('flat', { mode: 'feedback', durationMs: 500 });
const building = basemap.pickBuilding(point);
if (building) basemap.setBuildingHighlight(building.footprintId, '#ff9900');
```
