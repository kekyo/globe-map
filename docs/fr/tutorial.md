# Tutoriel

Affichez un globe terrestre avec TypeScript et Vite, et superposez des marqueurs d'entités géographiques sur une carte OpenStreetMap.
Préparez un projet dans un répertoire vide.

1. Exécutez `npm init -y` pour générer une structure de projet.
2. Préparez l'environnement de développement avec `npm install -D vite typescript` [(Comment utiliser Vite)](https://vite.dev/guide/).
3. Ajoutez globe-map au projet avec `npm install globe-map`.

## Dessiner un carré sur le globe

Créez `index.html` et `main.ts` dans le même répertoire. Le CSS suivant redimensionne le canvas à la taille de la fenêtre et affiche le globe terrestre sur toute la page.

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>The globe</title>
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
    </style>
  </head>
  <body>
    <canvas id="globe" aria-label="The globe"></canvas>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

Dans `main.ts`, créez le globe terrestre et dessinez un carré au centre.

Dans globe-map, une « source » est un objet qui contient des données telles que la position et la forme.
Enregistrez la source dans un `GlobeData` indépendant du canvas.
Dans l'exemple ci-dessous, enregistrez les coordonnées du carré dans la source vectorielle `region`, puis créez une vue pour afficher ces données.
Ensuite, ajoutez une « couche » qui fait référence à cette source et spécifiez la manière de dessiner les lignes, les remplissages, etc.

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// Créez un GlobeData pour gérer les données de manière centralisée
const data = await createGlobeData();
// Créez une source vectorielle qui fournit des ensembles de coordonnées
const region = data.addSource({ id: 'region', type: 'vector' });
// Définissez un ensemble de points de coordonnées rectangulaires
region.replaceFeatures([{
  id: 'square',
  geometry: {
    type: 'polygon',
    outer: [
      { lng: -8, lat: -8 }, { lng: 8, lat: -8 },
      { lng:  8, lat:  8 }, { lng: -8, lat: 8 },
    ],
  },
}]);

// Créez un objet GlobeMap associé à la position d'affichage
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  // Position initiale de la caméra, etc.
  view: { lng: 0, lat: 0, z: 12_000_000, bearing: 0 },
  antialias: false,
  // Définition de la lumière (optionnelle, mais permet un éclairage plus naturel)
  lighting: {
    mode: 'fixed',
    directionToLight: [-0.6, 0.6, 1],
    ambient: 0.25,
    softness: 0.2,
  },
});
// Spécifiez la couleur de la surface terrestre
map.setGroundColor('#397ea1');
// Ajoutez une couche qui remplit des carrés à cette carte
map.addLayer({
  id: 'square-fill',
  type: 'fill',
  source: region,
  paint: { color: '#ff9858' },
});

// Permettez les interactions par le pointeur de la souris
const controls = attachPointerControls(map, canvas);

// Si la carte est conservée dans le cache « retour/avance » lors du départ de la page
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    controls.release();
    map.release();
    data.release();
  }
});
```

Pour afficher les mêmes données sur un autre canvas, appelez à nouveau `createGlobeMap` depuis le même `data`.
En passant le même `region` à chaque vue pour ajouter une couche, la mise à jour des coordonnées du carré se reflète dans les deux avec une seule opération.

> Bien que cet exemple n'utilise pas React, les manipulations de base après avoir affiché le globe terrestre sont identiques.
> Pour ce qui est de React, consultez le [chapitre sur React](./react.md).

Les `lng` et `lat` de `view` représentent la longitude et la latitude (en degrés), `z` l'altitude de la caméra (en mètres), et `bearing` l'azimut avec le nord à 0 degré.
La périphérie du carré est constituée d'une série de paires de longitude `lng` et de latitude `lat` dans `outer`. Le dernier sommet est automatiquement relié au premier. Dans cet exemple, l'altitude `z` des sommets est omise, et le carré est dessiné sur la surface terrestre.

En exécutant `npx vite` et en ouvrant l'URL affichée, vous verrez un globe terrestre bleu avec un carré orange collé à la surface terrestre au centre.

![Globe terrestre bleu avec un fond d'étoiles. Un carré orange est visible au centre.](../../images/first-globe.png)

En faisant glisser la surface terrestre, le globe terrestre tourne tout en maintenant le carré en place. En faisant tourner la molette, vous zoomez et dézoomez autour du point situé sous le pointeur.
Comme il n'y a pas d'autres entités géographiques, cela peut être difficile à comprendre, mais il s'agit de faire pivoter le globe terrestre et d'approcher ou d'éloigner la caméra.

## Afficher la carte du monde d'OpenStreetMap

Il est désormais clair que globe-map peut rendre des carrés sur un globe terrestre.
Bien qu'il existe divers types d'API pour le rendu, nous allons ici afficher une carte d'OpenStreetMap.
Nous utiliserons des « tuiles raster », qui consistent à découper la carte en grille selon chaque niveau de zoom et à distribuer chaque case sous forme d'image.

> Attention : lorsque vous utilisez les tuiles officielles d'OpenStreetMap, vous devez afficher l'attribution sur la carte [(Politique d'utilisation des tuiles)](https://operations.osmfoundation.org/policies/tiles/).
> Dans le format de tuile raster, les informations d'attribution ne sont pas fournies automatiquement, il est donc nécessaire de les indiquer manuellement, comme suit : `attributions`.
> De plus, la méthode pour afficher automatiquement cela sur la page sera expliquée dans une section ultérieure.

Supprimez `const region = data.addSource(...)` et `region.replaceFeatures(...)` destinés aux carrés depuis `main.ts`.
Ensuite, nous remplaçons le code de `map.setGroundColor(...)` jusqu'à `map.addLayer(...)` du carré par le code suivant.
La couleur du sol est adaptée à la couleur de la mer des tuiles.

```typescript
// Générer une source de tuiles raster OpenStreetMap
const rasterSource = data.addSource({
  id: 'osm',
  // Utiliser des tuiles raster
  type: 'raster-xyz',
  // Définir la projection des tuiles raster sur web-mercator
  tilingScheme: 'web-mercator',
  // Accéder aux tuiles raster avec ce format d'URL
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  // Nombre de pixels sur un côté de l'image de tuile
  tileSize: 256,
  // Niveaux de zoom minimum et maximum
  minZoom: 0,
  maxZoom: 19,
  // Informations d'attribution
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// Ajouter en tant que couche
map.addLayer({
  id: 'osm-map',
  type: 'raster',
  source: rasterSource,
});

// Spécifier les coordonnées de visualisation initiales de la caméra
map.setView({ lng: 136.88515351281148, lat: 35.170400346340735 });
// Spécifiez la couleur de la surface terrestre
map.setGroundColor('#aad3df');
```

Lorsqu'on zoome avec la molette, les images de carte correspondant à la zone d'affichage sont automatiquement chargées.
Maintenez Ctrl enfoncé et faites glisser la souris pour incliner la caméra. Même avec des tuiles raster planes, la carte prend de la profondeur.
La projection en perspective verticale est conservée à tous les niveaux de zoom. Même sur une surface qui semble plane, vous pourrez peut-être distinguer la courbure de la Terre.

![Vue d’ensemble du quartier de la gare de Nagoya au Japon après un zoom et une inclinaison de la caméra.](../../images/openstreetmap-detail.png)

[Données cartographiques © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

`minZoom` et `maxZoom` correspondent à la plage de zoom des tuiles fournies par le diffuseur.
Si vous fournissez vous-même les tuiles, assurez-vous que leur étendue et leur `urlTemplate` correspondent à ceux du fournisseur.

## Afficher une carte avec des tuiles vectorielles

Avec les tuiles raster, la couleur des routes et les caractères des noms de lieux sont déjà rendus dans l'image fournie par le fournisseur.
Par conséquent, tant que l'image de carte fournie ne change pas, il est impossible de modifier ou de personnaliser les palettes de couleurs pour le plancher, la mer, les routes, etc.

En revanche, les « tuiles vectorielles » contiennent les coordonnées des points, lignes et surfaces représentant des entités géographiques telles que les routes et les bâtiments, ainsi que les attributs de ces entités.
Comme le rendu est effectué dans le navigateur, vous pouvez modifier la couleur et la largeur des routes en utilisant les mêmes tuiles, ou ajouter une hauteur aux bâtiments.

globe-map supporte également le rendu de points, de lignes et de surfaces à l'intérieur, et peut lire directement certaines formats de tuiles vectorielles en tant que couches.
Ici, nous modifions le code pour récupérer les données de tuiles vectorielles (format MVT) depuis un serveur hébergé par OpenStreetMap, afin d'afficher le globe terrestre.

Remplacez l'exemple de tuiles d'image `const rasterSource = data.addSource(...)` et `map.addLayer(...)` par le code suivant.
Les paramètres de vue et de couleur de la surface restent inchangés.

> Les tuiles vectorielles (TileJSON) fournies par OpenStreetMap incluent également les informations d'attribution, il n'est donc pas nécessaire de fournir manuellement les `attributions`.

```ts
// Générer une source de tuiles vectorielles OpenStreetMap
const vectorSource = data.addSource({
  id: 'osm',
  // Utiliser des tuiles vectorielles MVT
  type: 'mvt-xyz',
  // Configuration de distribution incluant l'URL des tuiles, la plage de zoom et l'attribution
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});

// Ajouter en tant que couche
map.addLayer({
  id: 'osm-map',
  type: 'mvt',
  source: vectorSource,
  fallbackHeightMeters: 5
});
```

Cette source diffuse sa configuration de distribution au format TileJSON.
En spécifiant l'URL dans `tileJsonUrl`, globe-map charge l'URL des tuiles, la plage de zoom et l'attribution.
Chaque tuile contient plusieurs couches représentant la mer, les routes, les rivières, etc.
[TileJSON d'OpenStreetMap](https://vector.openstreetmap.org/shortbread_v1/tilejson.json).

`type: 'mvt'` rend les couches de la source de diffusion sur une carte à fond clair, incluant les routes, les bâtiments et les noms de lieux.
Pour un rendu sombre, ajoutez `theme: 'dark'` à `addLayer()`.

Si l'attribut de hauteur n'existe pas pour les bâtiments dans les données MVT, ils seront rendus à la hauteur spécifiée (en mètres) via `fallbackHeightMeters`.
En zoomant jusqu'au niveau des pâtés de maisons et en inclinant la vue, les façades des bâtiments deviennent visibles [(Spécification de la hauteur des bâtiments)](./sources-and-layers.md#définir-la-hauteur-des-bâtiments).

Voici un exemple montrant les environs d'un même point, avec à gauche une tuile image et à droite une tuile vectorielle de couleur claire.

![Comparaison affichant les voies ferrées et les rues environnantes de la gare de Nagoya, avec une tuile raster à gauche et une tuile vectorielle à droite](../../images/openstreetmap-raster-vector.png)

[Données cartographiques © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## Placer un marqueur sur un point de coordonnées

Les marqueurs peuvent être superposés sur les deux types de cartes, raster et vectoriel, en suivant la même procédure.
Créez un dossier `public` dans votre application Vite et enregistrez l'image du pique dans `public/pin.svg`. [Image de pique d'exemple](../../globe-map/assets/drop-pin.svg)

Ajoutez le code suivant à la fin de `main.ts`.
Enregistrez des points dans la source `points` et spécifiez l'image à utiliser ainsi que sa taille d'affichage pour chaque point dans la couche `icons`.
Quand la vue est centrée entre les deux points, une épingle rouge apparaît en bas à gauche et l’autre en haut à droite.

```ts
// Position du repère
const landmarks = [
  { id: 'station', lng: 136.8815, lat: 35.1709, z: 10, attributes: { name: 'Nagoya station' } },
  { id: 'castle', lng: 136.8997, lat: 35.1848, z: 10, attributes: { name: 'Nagoya castle' } },
];

// Enregistrez la position du repère dans GlobeData
const places = data.addSource({ id: 'places', type: 'points' });
places.add(landmarks);

// Enregistrez l'icône de pin dans GlobeData
const pin = await data.addIcon({ id: 'pin', image: './pin.svg' });

// Spécifiez la position, la couleur et l'alignement de l'icône de pin et enregistrez-la comme une couche
map.addLayer({
  id: 'landmark-pins', type: 'icons', source: places,
  style: { image: pin, width: 24, height: 32, anchor: [0.5, 1], color: [0.85, 0.1, 0.12, 1] },
});

// Spécification de la position de la caméra
map.setView({ lng: 136.8906, lat: 35.1778, z: 6500, bearing: 0, pitch: 0 });
```

`anchor: [0.5, 1]` spécifie l'alignement du centre du bas de l'image sur le point.
La hauteur `z` est ici de 10 m au-dessus de la sphère de référence pour que les épingles restent visibles au-dessus des bâtiments.
La méthode pour s'adapter aux reliefs du terrain est expliquée dans le guide de la hauteur [(aligner les icônes avec le sol)](./terrain-and-heights.md#aligner-les-icônes-sur-le-terrain).

## Relier deux points par une ligne

Relier la gare de Nagoya et le château de Nagoya par une ligne. En passant les coordonnées de longitude et de latitude des pin dans `vertices` dans l'ordre, on peut dessiner une ligne suivant le relief du sol.

```ts
// Enregistrer les données vectorielles dans GlobeData
const connection = data.addSource({ id: 'connection', type: 'vector' });

// Enregistrer les coordonnées de deux points de ligne droite dans les données vectorielles
connection.replaceFeatures([{
  id: 'station-to-castle',
  geometry: { type: 'line', vertices: landmarks.map(({ lng, lat }) => ({ lng, lat })) },
}]);

// Enregistrer les données vectorielles comme l'une des couches
map.addLayer({
  id: 'connection-line', type: 'line', source: connection,
  paint: { lines: 'lines', width: 4, color: '#4632bc' },  // Spécifier l'épaisseur et la couleur
}, 'landmark-pins');
```

En passant l'ID de la couche de pin en tant que deuxième argument à `addLayer`, une ligne violette s'insère entre la carte et le pin. Lorsque vous courbez le long d'une route, veuillez également aligner les sommets intermédiaires selon l'ordre de la route. [Comment dessiner des lignes et des surfaces](./vector-layers.md)

![Deux épingles rouges marquent la gare et le château de Nagoya. Une ligne violette les relie.](../../images/openstreetmap-markers-and-line.png)

[Données cartographiques © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## Afficher les informations d'attribution des données

Hors d'OpenStreetMap, de nombreuses données de carte sont soumises à l'obligation de spécifier explicitement leurs informations d'attribution.
Dans globe-map, les informations d'attribution sont fournies lors de la fourniture des données et sont traitées comme une sorte de métadonnées.
De cette manière, vous pouvez automatiquement refléter les informations d'attribution sur la page comme suit.

Tout d'abord, placez la zone d'attribution à afficher en bas à droite de la carte immédiatement après le `canvas` de `index.html`.

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

Ensuite, ajoutez le code suivant. `map.getAttributions()` retourne les attributions des couches actuellement affichées.
Affichez-les une première fois, puis mettez à jour le lien et le texte à chaque fois qu'un événement `attributionschange` est déclenché.

```ts
// Obtenir la position d'affichage du div
const credit = document.querySelector<HTMLElement>('#attribution')!;

// Afficher les informations d'attribution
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

// Réfléchir lors de la mise à jour des informations d'attribution
const stopCredits = map.on('attributionschange', showCredits);
```

Pour libérer la carte lors de l'événement `pagehide`, appelez `stopCredits()` avant `controls.release()` pour annuler l'abonnement.

---

## Exécuter l'exemple OSM du dépôt

Le dépôt de globe-map contient un exemple de code complet pour afficher OpenStreetMap.
Clonez le dépôt et exécutez les commandes suivantes à la racine du dépôt.
`npm ci` est nécessaire uniquement la première fois.

```sh
npm ci
npm run dev
```

Avec `Map type`, vous pouvez basculer entre les tuiles raster et les tuiles vectorielles claires et sombres. [Source du code du démo](../../examples/osm/main.ts)

Pour déplacer des points, charger du relief et partager des données entre plusieurs vues, vous pouvez rechercher les API selon leur objectif. [Aperçu des API publiques](./api.md)
