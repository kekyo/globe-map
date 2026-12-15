# globe-map

Bibliothèque JavaScript pour afficher un globe terrestre en 3D dans un navigateur

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/globe-map.svg)](https://www.npmjs.com/package/globe-map)

---

[English](./README.md) · [العربية](./README_ar.md) · [Español](./README_es.md) · Français · [हिन्दी](./README_hi.md) · [日本語](./README_ja.md) · [한국어](./README_ko.md) · [Português](./README_pt.md) · [Русский](./README_ru.md) · [简体中文](./README_zh-CN.md)

> Cette version a été traduite automatiquement à partir de l’original japonais et peut contenir des erreurs. Les corrections par pull request sont les bienvenues.

## Qu’est-ce que globe-map ?

globe-map affiche un globe terrestre interactif en 3D dans le navigateur. La projection en perspective verticale (vertical near-sided perspective) place la caméra au-dessus de la Terre. Comme dans Google Earth, vous pouvez observer la surface à la verticale ou incliner la caméra vers l’horizon.

Quelques lignes de HTML et de JavaScript suffisent pour intégrer le globe à votre application. Utilisez la souris pour changer de longitude et de latitude, zoomer ou faire pivoter le globe. Vous pouvez superposer des tuiles, des routes, des bâtiments et des icônes à la surface.

Vous pouvez également afficher directement le fond de carte OpenStreetMap.

![Globe centré sur l’Asie de l’Est, avec l’archipel japonais et les îles d’Asie du Sud-Est.](./images/openstreetmap-globe.png)

[Données cartographiques © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

![Voies ferrées et rues autour de la gare de Nagoya, en tuiles raster à gauche et vectorielles à droite.](./images/openstreetmap-raster-vector.png)

[Données cartographiques © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

globe-map facilite les tâches courantes des systèmes d’information géographique (SIG), comme le placement d’icônes à l’emplacement d’entités géographiques ou le tracé des routes et des bâtiments. Vous pouvez aussi enregistrer les déplacements des points sur une chronologie et retrouver la carte telle qu’elle était à un instant donné.

[Essayer les démos dans le navigateur](https://kekyo.github.io/globe-map/)

De nombreuses bibliothèques cartographiques utilisent une API immuable. L’API impérative de globe-map permet de modifier rapidement chaque élément affiché. Vous pouvez changer les coordonnées, ajuster des propriétés comme la couleur et interpoler les valeurs pour créer des animations avec un faible coût de calcul.

### Fonctionnalités

- Fonctionne dans les navigateurs modernes tels que Chromium et Firefox grâce à JavaScript, WebGL2 et WebAssembly.
- Le paquet npm inclut les déclarations de types TypeScript. Quelques lignes de code suffisent pour intégrer une visionneuse de cartes dans votre application web.
- Dessinez le sol, les routes et les bâtiments sur des couches distinctes et réglez leur ordre et leur opacité.
- Représentez le relief à partir de données d’altitude, affichez les bâtiments en 3D selon leur hauteur et obtenez l’identifiant d’un bâtiment en cliquant dessus.
- Orientez les icônes face à l’écran ou plaquez-les sur le sol. Disposez du texte le long des routes et des voies maritimes.
- Recouvrez le globe de tuiles raster ou dessinez la carte directement à partir de tuiles vectorielles.
- Déplacez la caméra par glissement ou avec la molette. Lisez la longitude, la latitude et la hauteur du point de la surface sous le pointeur.
- Enregistrez les déplacements des points sur une chronologie et affichez leurs positions à l’instant de votre choix (fonction expérimentale).
- Intégrez une carte à une page React grâce au composant facultatif.

### Prérequis

- Un navigateur compatible avec WebGL2 et WebAssembly. La plupart des navigateurs récents conviennent.
- React est facultatif. Le composant prend en charge React 18 et les versions ultérieures.

---

## Installation

Installez le [paquet npm globe-map](https://www.npmjs.com/package/globe-map) dans le répertoire de votre application web.

```sh
npm install globe-map
```

## Démarrage rapide

Cet exemple affiche un fond de carte OpenStreetMap. Ajoutez au HTML un élément canvas pour la carte et un élément vide pour les mentions d’attribution. Définissez les dimensions du canvas en CSS. Indiquez le texte et le lien d’attribution lors de l’enregistrement de la source de tuiles.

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
    <!-- Le globe s’affiche ici. -->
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

// Créer une instance de GlobeData pour gérer les données partagées.
const data = await createGlobeData();

// Ajouter une source de tuiles raster OpenStreetMap.
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// Créer un GlobeMap associé à ce canvas.
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  view: { lng: 136.88515351281148, lat: 35.170400346340735, z: 12_000_000, bearing: 0 },
  antialias: false,
});
map.addLayer({
  id: 'osm-map', type: 'raster', source: osm,
});
const controls = attachPointerControls(map, canvas);

// Actualiser les mentions d’attribution en fonction des couches visibles.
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

// Conserver la carte si le navigateur met la page en cache pour la navigation dans l’historique.
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    stopCredits();
    controls.release();
    map.release();
    data.release();
  }
});
```

Pour suivre la procédure pas à pas, consultez le [tutoriel](./docs/fr/tutorial.md).

## Essayer les démos

La [galerie](https://kekyo.github.io/globe-map/) propose trois démos à essayer dans votre navigateur. L’en-tête de chacune indique la version de globe-map utilisée.

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) permet de parcourir la carte et de choisir une montagne pour en explorer le relief.
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) permet d’animer de 1 à 100 000 flèches. Changez le fond de carte et le mode de mise à jour des coordonnées, affichez les traits de rappel ou suivez une flèche avec la caméra. [Commandes et mesures en anglais](./examples/many-icons/README.md)
- [Timeline](https://kekyo.github.io/globe-map/timeline/) permet de suivre les dernières positions sur la carte de gauche tout en rejouant les déplacements passés sur celle de droite.

Pour essayer les démos en local, exécutez `npm ci` puis `npm run build` à la racine du dépôt. Lancez ensuite la démo de votre choix.

| Démo | Commande de lancement |
| --- | --- |
| OpenStreetMap | `npm run dev` |
| Many icons | `npm run dev --workspace=examples/many-icons` |
| Timeline | `npm run dev --workspace=examples/timeline` |

---

## Documentation

- [Tutoriel](./docs/fr/tutorial.md)
- [Présentation de l’API publique](./docs/fr/api.md)
- [Déplacer la caméra et obtenir les coordonnées géographiques d’un point à l’écran](./docs/fr/view-and-controls.md)
- [Utiliser des tuiles raster et vectorielles](./docs/fr/sources-and-layers.md)
- [Afficher des icônes et des étiquettes aux emplacements des points](./docs/fr/points-and-icons.md)
- [Tracer des routes et des bâtiments et identifier le bâtiment sous le pointeur](./docs/fr/vector-layers.md)
- [Représenter le relief et placer des icônes au sol](./docs/fr/terrain-and-heights.md)
- [Interpoler les déplacements des points](./docs/fr/interpolation.md)
- [Utiliser la chronologie (fonction expérimentale)](./docs/fr/timeline.md)
- [Régler l’éclairage et le ciel étoilé, vérifier la qualité d’image et mesurer les performances du rendu](./docs/fr/rendering.md)
- [Afficher une carte dans React et recevoir les mises à jour des points](./docs/fr/react.md)

### Mesures des performances du rendu

- [Mesurer le rendu des tuiles vectorielles et les déplacements de la caméra](./docs/fr/rendering-performance.md)
- [Latence des interactions lors du chargement de nouvelles tuiles vectorielles](./docs/fr/mvt-tile-transitions.md)
- [Réactivité et temps d’affichage pendant le chargement de nouvelles tuiles vectorielles](./docs/fr/mvt-rendering-performance.md)
- [Cadence d’affichage des images et réactivité pendant le chargement des tuiles vectorielles](./docs/fr/mvt-frame-pacing.md)

---

## À propos du projet

globe-map s’appuie sur les travaux de [maplibre-gl-layers](https://github.com/kekyo/maplibre-gl-layers/) et de [massive-sprites](https://github.com/kekyo/massive-sprites/). Si vous avez déjà utilisé l’un de ces projets, l’API de globe-map vous semblera familière.

## Licence

[Licence MIT](./LICENSE)
