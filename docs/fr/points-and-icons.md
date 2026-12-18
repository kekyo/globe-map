# Afficher des icônes et des étiquettes aux emplacements des points

Enregistrez l'ID et les coordonnées du point dans la source `points` et dessinez les images dans la couche `icons`. En superposant plusieurs couches sur la même source, vous pouvez afficher des images de tailles et d'orientations différentes sur le même point.

## Placer un marqueur sur un point

L'ajout de l'exemple suivant à la fin de `main.ts` du tutoriel, qui dessine un carré sur l'équateur, fera apparaître une flèche jaune sur le côté gauche du carré. Cet exemple dessine la flèche dans le navigateur. Si vous avez une image locale, vous pouvez passer son URL dans `image` de `addIcon`. [Dessiner un carré sur le globe terrestre](./tutorial.md#dessiner-un-carré-sur-le-globe)

```ts
const symbol = document.createElement('canvas');
symbol.width = symbol.height = 24;
const pen = symbol.getContext('2d')!;
pen.fillStyle = '#ffeb74';
pen.beginPath();
pen.moveTo(12, 1);
pen.lineTo(22, 22);
pen.lineTo(12, 17);
pen.lineTo(2, 22);
pen.closePath();
pen.fill();
const arrow = await data.addIcon({ id: 'arrow', image: pen.getImageData(0, 0, 24, 24) });

const points = data.addSource({ id: 'vehicles', type: 'points' });
points.add([{ id: 'vehicle', lng: -16, lat: 4, z: 0 }]);
const icons = map.addLayer({
  id: 'markers', type: 'icons', source: points,
  style: { image: arrow, width: 24, height: 24, mode: 'billboard' },
});
```

Les `billboard` par défaut font face à l'écran, tandis que les `surface` suivent la surface du globe terrestre. Les unités de `width` et `height` sont par défaut en pixels CSS. Pour dessiner à taille réelle, spécifiez `sizeUnit: 'meters'`. La position dans l'image superposée aux coordonnées de la carte peut être définie avec `anchor`, où `[0.5, 0.5]` correspond au centre et `[0.5, 1]` au centre du bord inférieur.

## Déplacer un point

En spécifiant le même ID pour mettre à jour la position, la flèche se déplace vers la droite du carré. L'orientation de la flèche peut être modifiée au niveau de la couche. La `rotation` de chaque point est un angle en sens horaire.

Pour faire pivoter les flèches selon l'azimut géographique, spécifiez un angle horaire avec le nord à 0 degrés dans `rotation`. Par exemple, une flèche pointant vers l'est a `rotation: 90`. L'orientation du billboard peut être choisie via `rotationAlignment`.

- `icons.setStyle({ mode: 'billboard', rotationAlignment: 'bearing' })` soustrait l'azimut de la caméra de l'azimut de l'azimut. Si l'est est en haut de l'écran, une flèche pointant vers l'est regarde vers le haut et conserve son angle même si l'inclinaison de la carte change.
- `icons.setStyle({ mode: 'billboard-perspective', rotationAlignment: 'map' })` projette la direction de chaque point géographique sur l'écran. Même lorsque la carte est inclinée, la pointe de la flèche fait face à la direction de déplacement sur l'écran.

La valeur par défaut `rotationAlignment: 'image'` effectue la rotation en se référant à la direction vers le haut de l'image.

```ts
points.update({ id: 'vehicle', lng: 16, lat: 4 });
icons.setFeatureStyles([{ id: 'vehicle', rotation: 90 }]);
```

Pour supprimer un point, utilisez `points.remove(['vehicle'])`. Pour masquer les icônes tout en conservant les points, spécifiez `icons.setState({ visible: false })`.

## Afficher une liste des noms de points

Les informations associées aux entités géographiques, comme le nom, peuvent être stockées dans les `attributes` du point. L'exemple suivant définit un nom et s'abonne aux modifications pour les rendre utilisables dans la liste située sur le côté de la carte.

```ts
points.update({ id: 'vehicle', attributes: { name: 'Véhicule de patrouille' } });
const point = points.observePoint('vehicle', ['attributes']);
const showName = () => console.log(point.getSnapshot()?.attributes?.name);
showName();
const stopName = point.subscribe(showName);
// Appeler stopName() lors de la fermeture de la liste.
```

L'ajout de `current` aux éléments à lire permet également de recevoir les modifications des coordonnées de visualisation. Pour une lecture unique, utilisez `getPointState(id)` ; pour lire plusieurs ID ensemble, utilisez `getPointStates(ids)`. Si vous lisez depuis une carte en lecture de l'historique, effectuez la même opération sur `map.getPointView(points)`. [Timeline](./timeline.md)

Les noms de lieux et les coordonnées sont partagés entre les vues. Les couleurs et les orientations sont configurées par couche. `icons.setStyle(...)` modifie les valeurs par défaut de la couche, tandis que `setFeatureStyles(...)` ajoute des configurations uniquement pour les entités géographiques spécifiées. Les valeurs en cours d'application peuvent être lues avec `getFeatureStyle(id)`, et les entités peuvent être ramenées à leur affichage par défaut avec `clearFeatureStyles([id])`.

## Mettre à jour plusieurs coordonnées simultanément

Lorsqu'il faut appliquer des modifications distinctes à plusieurs points, passez à `points.updateMany(...)` une liste d'identifiants et d'éléments à modifier pour chaque point. L'exemple suivant met à jour simultanément la latitude et la longitude d'un véhicule de tournée ainsi que l'altitude de son garage.

```ts
points.add([{ id: 'depot', lng: 12, lat: 4, z: 0 }]);
points.updateMany([
  { id: 'vehicle', lng: 16, lat: 4 },
  { id: 'depot', z: 12 },
]);
```

Si les coordonnées d'un même groupe de points arrivent de manière répétée sous forme de colonnes de longitude et de latitude, il est préférable de définir d'abord l'ordre d'enregistrement via `createCoordinateBatch(ids)` afin d'éviter de devoir transmettre l'ID à chaque mise à jour.

```ts
const batch = points.createCoordinateBatch(['vehicle']);
batch.update({ lng: Float64Array.of(16), lat: Float64Array.of(4) });
batch.release();
```

En ne transmettant que la longitude, la latitude et l'altitude sont conservées. Si un point est supprimé et recréé avec le même ID, les mises à jour basées sur l'enregistrement précédent retournent `false`. Pour mettre à jour ce point, veuillez créer un nouvel enregistrement.

## Suivre un point en mouvement avec la caméra

Vous pouvez afficher ce point au centre de la carte en mettant à jour ses coordonnées géographiques et son orientation. Dans l'exemple suivant, l'orientation de la caméra change également avec la flèche pendant une seconde où la flèche se déplace et tourne de 90 degrés.

```ts
const t = performance.now();
const smooth = { mode: 'feedback', durationMs: 1000 } as const;
map.setCameraTracking({ source: points, id: 'vehicle', headingLayer: icons });
points.update({
  id: 'vehicle',
  lng: { value: 18, interpolation: smooth },
  lat: { value: 5, interpolation: smooth },
}, t);
icons.setFeatureStyles([{
  id: 'vehicle', rotation: { value: 180, interpolation: smooth },
}], t);
```

Pour suivre uniquement la position, omettez `headingLayer`. La carte utilise des valeurs interpolées à chaque image, ce qui permet de suivre le même point entre les entrées. La référence de suivi est la latitude et la longitude sur la sphère de référence de la Terre. L'altitude et l'inclinaison peuvent être ajustées du côté de la caméra. Si plusieurs cartes sont ouvertes, vous pouvez choisir une cible de suivi par vue. Vous pouvez désactiver le suivi avec `map.setCameraTracking(null)`. Si vous supprimez le point en cours de suivi, le suivi ne reprendra pas même si vous utilisez le même ID plus tard.

## Ajouter une image et un trait de rappel à la flèche

La position fixe dans l'image par rapport à la carte s'appelle un ancre. Dans l'exemple suivant, une petite flèche est placée à 36 pixels à droite du centre de chaque flèche, et les deux sont reliées par une ligne. Comme l'ancre est fixée au bas de l'image principale, le point de départ de la ligne se déplace lorsque l'image principale tourne. La méthode de spécification est la même que si l'on utilise la même image deux fois ou si l'on enregistre des images distinctes.

```ts
icons.setStyle({ anchor: [0.5, 1] });
icons.setLinkedImages([{
  id: 'pointer', image: arrow, width: 12, height: 12,
  mode: 'billboard', origin: { at: 'center' },
  distance: 36, bearing: 90, order: 1,
  leaderLine: { width: 2, color: [1, 1, 1, 1] },
}]);
const smoothOrbit = { mode: 'feedback', durationMs: 1200 } as const;
icons.updateLinkedImage('pointer', {
  bearing: { value: 180, interpolation: smoothOrbit },
  rotation: { value: 90, interpolation: smoothOrbit },
});
```

Le `bearing` indique l'orientation du fils par rapport au parent, tandis que le `rotation` représente l'angle de rotation du fils autour de son propre ancrage. Si le fils est de type `billboard` ou `billboard-perspective`, l'orientation est spécifiée en degrés dans le sens horaire, avec 0° en haut de l'écran. Même en inclinant la carte, faire tourner le fils sur une même distance dessine un cercle sur l'écran. Si le fils est de type `surface`, il tourne sur le plan de l'image parente, en inclinant la carte, la trajectoire suivant la surface du globe terrestre apparaît raccourcie dans la direction de la profondeur.

Vous pouvez également spécifier des interpolations distinctes pour la distance (`distance`) et l'opacité (`opacity`). Pour utiliser l'ancrage du parent comme origine, passez `origin: { at: 'anchor' }`, et pour utiliser une sous-image différente comme parent, passez `origin: { image: 'pointer', at: 'center' }`. La distance et la largeur de ligne sont dans la même unité que `sizeUnit` de la couche.

Pour modifier la taille de l'image enfant, utilisez `icons.updateLinkedImage('pointer', { width: 18, height: 18 })`. Pour les images avec un trait de rappel, l'épaisseur de la ligne peut également être modifiée via `leaderLineWidth`. Même en modifiant la taille de l'image et l'épaisseur de la ligne, la distance entre l'image parente et l'enfant ainsi que la rotation en cours sont conservées.

Les images sont dessinées par ordre croissant de `order`. L’image principale a la valeur 0. Les traits passent derrière les images à leurs deux extrémités. Vous pouvez choisir séparément le mode d’affichage des images parentes et enfants. Le mode `surface` plaque l’image sur le sol. Les modes `billboard` et `billboard-perspective` la dessinent parallèlement à l’écran. Le second tient compte de la direction de la caméra vue depuis chaque point pour orienter l’image. Pour placer des caractères ou des symboles différents à chaque point, utilisez `featureImages: [{ id: 'vehicle', image: arrow }]` sur l’image secondaire. Appelez `icons.setLinkedImages([])` pour retirer toutes les images secondaires et leurs traits.

Pour afficher du texte au-dessus d'une image en rotation, spécifiez `mode: 'parent-image'` pour l'image du texte. Dans ce mode, la direction vers le haut de l'image parente sert de référence pour `bearing` et `rotation`. Par exemple, avec `bearing: 90`, un texte placé à droite restera affiché à droite de l'image même pendant que le parent tourne.

Les étiquettes dont les fonds et les textes sont superposés de cette manière sont regroupées par point et rendues dans l'ordre des étiquettes situées en arrière-plan. Lorsque deux étiquettes se chevauchent, le fond de l'avant recouvre les caractères de l'arrière. Si le fond est semi-transparent, les caractères de l'arrière deviennent transparents dans la même proportion. L'`order` du texte détermine l'ordre au sein d'une seule étiquette, tandis que l'`order` du fond détermine l'ordre de superposition de l'ensemble de l'étiquette avec d'autres images.

## Réduire l’opacité des icônes en fonction de la distance à la caméra

Spécifiez dans `icons.setDistanceFade` la distance à partir de laquelle l'icône commence à s'estomper (`startMeters`) et la distance à laquelle elle disparaît complètement (`endMeters`), en mètres. La distance de début doit être supérieure ou égale à 0, et la distance de fin doit être une valeur finie supérieure à la distance de début.

```ts
icons.setDistanceFade({
  startMeters: 8500,
  endMeters: 10000,
  features: [{ id: 'vehicle', startMeters: 4250, endMeters: 5000 }],
});
```

Jusqu’à 8 500 m de la caméra, les points conservent leur opacité initiale. À 9 250 m, elle est réduite de moitié. À partir de 10 000 m, les points sont entièrement transparents. Seul le point `vehicle` commence à s’estomper dès 4 250 m et disparaît à 5 000 m.

La distance inclut également la différence d'altitude entre la caméra et le point. Lorsque la caméra ou le point se déplace, l'opacité varie en fonction de la position de rendu dans chaque vue. Les sous-images et les traits de rappel appartenant au même point sont également multipliées par le même coefficient d'opacité. Vous pouvez désactiver le défilement basé sur la distance avec `icons.setDistanceFade(null)`.

## Afficher du texte le long d'une ligne

Pour afficher du texte le long d’une route ou d’une voie maritime, créez une image du texte horizontal et enregistrez-la avec `addIcon`. L’exemple affiche « Route » au sud du carré. Les dimensions `width` et `height` s’expriment en pixels CSS à l’écran. Le trajet doit être assez long pour accueillir toute la largeur de l’étiquette.

```ts
const labelCanvas = document.createElement('canvas');
labelCanvas.width = 64;
labelCanvas.height = 24;
const ink = labelCanvas.getContext('2d')!;
ink.font = '20px sans-serif';
ink.fillStyle = 'white';
ink.textAlign = 'center';
ink.textBaseline = 'middle';
ink.fillText('Route', 32, 12);
const caption = await data.addIcon({
  id: 'route-label', image: ink.getImageData(0, 0, 64, 24),
});
icons.setLineLabels([{
  image: caption, width: 64, height: 24,
  path: data.createLineLabelPath([
    { lng: -22, lat: -12 }, { lng: 0, lat: -15 }, { lng: 22, lat: -12 },
  ]),
}]);
```

Les étiquettes de tracé apparaissent au point milieu du segment qui semble le plus long sur l'écran et s'orientent en suivant les courbures du tracé. En spécifiant `placement: 'fixed'` pour chaque étiquette, vous pouvez fixer leur position au point milieu de l'ensemble du tracé transmis. Si le centre se trouve hors de l'écran ou dans l'ombre du relief, cette étiquette n'est pas affichée. En spécifiant `rotation: 'viewport'`, les caractères restent horizontaux quelle que soit la disposition.

Le chemin retourné par `data.createLineLabelPath` peut être affiché dans d'autres vues utilisant les mêmes données. `setLineLabels` remplace collectivement les étiquettes de cette couche. Elles peuvent être supprimées avec `icons.setLineLabels([])`.

![Flèche jaune pointant vers la droite et mot japonais signifiant « route » le long du tracé.](../../images/marker-and-label.png)

## Sélectionner des icônes et des libellés

`map.pickSymbol({ x, y })` accepte des pixels CSS depuis le coin supérieur gauche du canevas. Le résultat est le symbole au premier plan de la dernière image ou `undefined`. `layerId` désigne la couche. Pour `icon`, `id` identifie le point. Pour `line-label`, il identifie le libellé ou, par défaut, l’image. `sourceLayer` et `featureId` permettent de retrouver l’objet MVT d’origine.

Dans un même `group`, les couches réservent leur place par `priority` décroissante. La valeur par défaut est 0. En cas d’égalité, la couche supérieure l’emporte. Donnez la priorité à un symbole avec `preferredId`, omettez-le pour revenir à l’ordre normal ou passez `null` pour autoriser les superpositions.

```ts
map.setSymbolLayout('cities', { group: 'names', priority: 10 });
map.setSymbolLayout('towns', { group: 'names', preferredId: townId });
map.setSymbolLayout('towns', { group: 'names' });
map.setSymbolLayout('towns', null);
```
