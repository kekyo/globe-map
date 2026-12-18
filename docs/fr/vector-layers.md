# Rendre les routes et les bâtiments

Pour dessiner des lignes et des surfaces, vous passez l'ID et les attributs des entités géographiques, ainsi que les sommets et l'ordre de connexion des sommets, à une source `vector`. En référence à la même source dans une couche `line`, vous pouvez dessiner des routes, et dans une couche `fill`, des terrains de bâtiments ou des façades extérieures.

## Superposer les routes et les bâtiments

Ajoutez l'exemple suivant à la fin de `main.ts` du tutoriel qui dessine un carré sur l'équateur. Cachez le carré et regardez les routes et les bâtiments sous un angle oblique. [Dessiner un carré sur le globe terrestre](./tutorial.md#dessiner-un-carré-sur-le-globe)

```ts
import type { VectorFeatureInput } from 'globe-map';

map.getLayer('square-fill')?.setState({ visible: false });
map.setView({ lng: 0, lat: -0.010, z: 1600, bearing: 0, pitch: 35 });
const district = data.addSource({ id: 'district', type: 'vector' });
const features: VectorFeatureInput[] = [
  {
    id: 'tower', properties: { height: 220 },
    geometry: {
      type: 'polygon',
      outer: [
        { lng: -0.001, lat: -0.001 }, { lng:  0.001, lat: -0.001 },
        { lng:  0.001, lat:  0.001 }, { lng: -0.001, lat:  0.001 },
      ],
    },
  },
  {
    id: 'street',
    geometry: {
      type: 'line',
      vertices: [{ lng: -0.008, lat: -0.002 }, { lng: 0.008, lat: -0.002 }],
    },
  },
];
district.replaceFeatures(features);
const buildings = map.addLayer({
  id: 'buildings', type: 'fill', source: district,
  extrusion: { heightProperty: 'height' },
  paint: { color: '#ff9858' },
});
map.addLayer({
  id: 'streets', type: 'line', source: district,
  paint: { lines: 'lines', width: 4, color: '#fff1a3', dash: [3, 2] },
});
```

L'appel de `replaceFeatures()` avec des routes ou des bâtiments un par un remplace l'ensemble des entités géographiques de la source par cette liste. Chaque entité géographique doit avoir un `id` unique. Les `properties` sont optionnels. Les sommets sont spécifiés en degrés avec la longitude `lng` et la latitude `lat`, et la hauteur `z` en mètres si elle est connue.

![Vue en perspective d'un bâtiment orange. Un trait pointillé jaune traverse le devant du bâtiment.](../../images/road-and-building.png)

Le périmètre extérieur d'un bâtiment doit être défini en listant les sommets d'un tour complet dans `outer`. Le périmètre se ferme automatiquement. Pour découper une cour intérieure, passez les listes de sommets pour chaque cour dans `holes` du même polygone. Si un objet géographique contient plusieurs lignes ou surfaces, vous pouvez spécifier leurs tableaux dans `geometry`.

En spécifiant `'lines'` dans `paint.lines`, seules les routes sont rendues sous forme de lignes. Pour la propriété `heightProperty` d'un bâtiment, passez le nom d'une propriété possédant une hauteur (en mètres). Si `extrusion` est omis, le résultat est une remplissage plan.

## Examiner le bâtiment sélectionné

En passant la position sur le canevas en pixels CSS à `pickExtrusion`, vous obtenez l'ID du bâtiment visible à cet endroit. Si aucun bâtiment ne correspond, `undefined` est retourné. Dans l'exemple suivant, cliquer sur un bâtiment affiche sa hauteur dans la console.

```ts
canvas.addEventListener('click', (event) => {
  const rect = canvas.getBoundingClientRect();
  const id = buildings.pickExtrusion({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  if (id !== undefined) console.log(id, district.getFeatureProperties(id)?.height);
});
```

## Changer la couleur et la hauteur des bâtiments

En ajoutant les deux lignes suivantes aux `buildings` créés dans l'exemple ci-dessus, la couleur des bâtiments devient bleue et le toit de `tower` monte de 220 m à 330 m.

```ts
buildings.setPaint({ color: '#629ed1' });
buildings.setFeatureExtrusionScale('tower', 1.5);
```

Le facteur d'échelle de la hauteur peut être spécifié pour l'ensemble des couches via `setExtrusionScale` ou pour des bâtiments individuels via `setFeatureExtrusionScale`. Si les deux sont utilisés, les facteurs d'échelle sont multipliés. Le facteur d'échelle individuel peut être désactivé avec `clearFeatureExtrusionScale('tower')`. L'attribut `height` des entités géographiques conserve sa valeur originale, de sorte qu'un clic affiche toujours 220 m.

## Lire la forme et les attributs des entités géographiques

`district.getFeatureIds(offset, limit)` renvoie les ID dans l'ordre d'enregistrement. Pour lire uniquement les attributs, utilisez `getFeatureProperties(id)`, et si vous avez besoin des sommets et des chemins, utilisez `getFeature(id)`. Pour vérifier uniquement le nombre d'éléments et l'état de mise à jour sans lire la géométrie, vous pouvez utiliser `getGeometryState()`.

Pour supprimer toutes les entités géographiques, appelez `district.replaceFeatures([])`. Si vous souhaitez remplacer simultanément les points destinés aux icônes, passez une liste de points en tant que deuxième argument. Les `pointIds` de chaque entité géographique doivent contenir les IDs des points correspondants. Si le deuxième argument est omis, les points actuels sont conservés. En cas d'erreurs dans l'entrée, comme des IDs d'entités géographiques en double, les entités géographiques et les points précédant la mise à jour seront conservés.

## Dessiner ensemble les points, lignes et polygones GeoJSON

GeoJSON décrit des coordonnées et des propriétés en JSON. Passez à `convertGeoJson` une géométrie, une entité `Feature` ou une collection `FeatureCollection` déjà lue. Vous pouvez examiner le résultat avant de créer la carte. Cet exemple ajoute une route et un arrêt à `district`. Pour afficher l’arrêt, utilisez une [couche d’icônes](./points-and-icons.md) associée à la même source.

```ts
import { convertGeoJson } from 'globe-map';

const controller = new AbortController();
const result = await convertGeoJson({
  type: 'Feature',
  id: 'main',
  properties: { name: 'Main Street' },
  geometry: {
    type: 'GeometryCollection',
    geometries: [
      { type: 'LineString', coordinates: [[-0.008, -0.002], [0.008, -0.002]] },
      { type: 'Point', coordinates: [0, -0.002] },
    ],
  },
}, controller.signal);
district.replaceGeometry(result.data, result.points);
```

Indiquez la longitude et la latitude en degrés, puis éventuellement la hauteur en mètres. Les points sans hauteur suivent le relief. Le premier anneau du polygone délimite son contour extérieur. Les suivants délimitent des trous, par exemple une cour. Répétez la première position à la fin de chaque anneau.

Le nombre `7` et la chaîne `'7'` sont des identifiants distincts. La conversion attribue un identifiant unique aux entités qui en sont dépourvues. `district.getFeature('main')` renvoie les propriétés d’origine, les tracés et les identifiants des points. Les points reçoivent aussi les propriétés de type chaîne, nombre, booléen ou `null`.

Dans une `GeometryCollection` ou une géométrie en plusieurs parties, `component` énumère les indices à partir de zéro, de l’extérieur vers l’intérieur. Consultez `result.data.paths` pour les lignes et les anneaux et `result.pointComponents` pour les points, dans l’ordre de `result.points`. Dans l’exemple, `component` vaut `[1]` pour l’arrêt. `result.ignored` compte les géométries vides ou de valeur `null`.

Vous pouvez interrompre une conversion longue avec `controller.abort()`. Ne modifiez pas les données pendant la conversion. Une annulation, des coordonnées invalides ou des identifiants en double laissent les géométries et les points précédents en place.

## Mettre à jour plusieurs districts ou listes de coordonnées

Si vous préparez des données par district, vous pouvez les enregistrer en associant le nom du groupe et la liste des entités géographiques. Pour enregistrer les `features` préparées dans l'exemple ci-dessus sous le nom de centre-ville, écrivez-le comme suit.

```ts
const center = { group: 'center', features };
district.replaceGeometryParts([center]);
```

Lors de la mise à jour, fournissez toutes les régions à afficher. Pour les régions sans modification, fournissez le même objet qu'à la dernière fois pour réutiliser les formes enregistrées. Pour les régions dont les entités géographiques ont été modifiées, fournissez un nouvel objet. Les couleurs et les largeurs de ligne peuvent être spécifiées par nom de groupe via `setGroupPaints()`.

Si vous avez déjà une liste de coordonnées à portée de main, vous pouvez la passer directement à `replaceGeometry({ features, paths, coordinates })`. Les `coordinates` sont un `Float64Array` où la longitude, la latitude et l'altitude sont listées dans l'ordre, l'omission de l'altitude est représentée par `NaN`. Pour chaque élément de `paths`, vous spécifiez l'index de l'entité géographique `feature`, le type de ligne/bordure/trou `kind`, la position de début par sommet `start` et le nombre `count`. Les bordures et les trous sont fermés en incluant le premier sommet à la fin. Cette même forme est utilisée même lorsque vous passez des coordonnées de tuile projetées. [Types publics de listes de coordonnées et de coordonnées de tuile](../../globe-map/src/vector-types.ts)

Lors de la lecture des paramètres de rendu sauvegardés, vous pouvez vérifier les valeurs avec `globe-map` via `validateVectorPaint`.
