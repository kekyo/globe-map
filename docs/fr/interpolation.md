# Interpoler les déplacements des points

Si l'intervalle de mise à jour de la position est trop long, l'icône saute vers la prochaine coordonnée. En spécifiant un temps d'interpolation, on calcule les positions affichées durant cette période pour animer l'icône de manière fluide. On peut choisir entre `feedback`, qui déplace jusqu'à la coordonnée spécifiée, et `feedforward`, qui prédit la position suivante en utilisant la quantité de déplacement depuis la dernière étape.

## Déplacer les deux flèches

On utilise les `points` et `icons` jusqu'à « Placer un marqueur sur un point ». En ajoutant l'exemple suivant, les flèches du haut et du bas se déplacent simultanément depuis la même longitude. On peut relancer l'animation autant de fois souhaité via le bouton. [Préparation des marqueurs](./points-and-icons.md#placer-un-marqueur-sur-un-point)

```ts
const moveMarkers = () => {
  points.replace([
    { id: 'arrival', lng: -16, lat: 6, z: 0 },
    { id: 'prediction', lng: -16, lat: -6, z: 0 },
  ]);
  const startMs = performance.now();
  points.updateMany([
    { id: 'arrival', lng: { value: 0, interpolation: { mode: 'feedback', durationMs: 1600 } } },
    { id: 'prediction', lng: { value: 0, interpolation: { mode: 'feedforward', durationMs: 1600 } } },
  ], startMs);
};

const replay = document.createElement('button');
replay.textContent = 'Relancer le déplacement';
replay.onclick = moveMarkers;
canvas.after(replay);
moveMarkers();
```

L'entrée précédente était à 16° ouest, l'entrée actuelle est à 0° de longitude, ce qui correspond à un déplacement de 16° vers l'est. La flèche du haut s'arrête à l'entrée actuelle, tandis que la flèche du bas s'arrête à 16° est après avoir ajouté une fois encore la même quantité de déplacement. Les deux sont des interpolations linéaires de 1 600 millisecondes.

![Deux flèches se déplaçant de 16° ouest vers l'est. La flèche du haut s'arrête à 0° de longitude, la flèche du bas avance jusqu'à 16° est.](../../images/interpolation.webp)

| Flèche | Au démarrage | Après 800 millisecondes | Après 1 600 millisecondes |
| --- | --- | --- | --- |
| Haut (`feedback`) | 16° ouest | 8° ouest | 0° |
| Bas (`feedforward`) | 16° ouest | 0° | 16° est |

## Configuration de l'heure de mise à jour et de l'interpolation

Le deuxième argument de `updateMany` est mesuré en millisecondes avec la même horloge que `performance.now()`. S'il est omis, l'heure actuelle est utilisée. Si les nouvelles coordonnées sont passées au milieu, l'affichage se déplacera de la position actuelle vers le nouveau point final.

Si vous ne passez que des valeurs numériques pour le même élément au même point, les paramètres d'interpolation précédents sont conservés. Dans l'exemple suivant, l'interpolation de la flèche du haut est désactivée et le déplacement immédiat vers 8° Ouest est effectué. Les coordonnées affichées peuvent être vérifiées via `current` dans `getPointState`.

```ts
points.update({ id: 'arrival', lng: { value: -8, interpolation: null } });
console.log(points.getPointState('arrival')?.current.lng);
```

Vous pouvez utiliser le même format pour la hauteur de la caméra ou l'opacité des couches. Par exemple, `icons.setState({ opacity: { value: 0.5, interpolation: { mode: 'feedback', durationMs: 500 } } })` rend les flèches semi-transparentes en un demi-seconde. La méthode pour afficher des positions passées en spécifiant la date et l'heure d'observation est traitée dans le guide de l'historique. [Manipuler la timeline](./timeline.md)

## Choisir un itinéraire sur la surface du globe terrestre

Pour les déplacements sur de longues distances, vous pouvez choisir d'interpoler la longitude et la latitude séparément ou de se déplacer le long d'un grand cercle passant par deux points. Un grand cercle est le cercle obtenu en coupant la sphère avec un plan passant par le centre de la Terre. Voici un exemple où la longitude et la latitude de `arrival` sont regroupées avec `horizontal` pour se déplacer le long de l'arc du grand cercle le plus court.

```ts
points.update({
  id: 'arrival',
  horizontal: {
    path: 'great-circle', value: { lng: 25, lat: 35 },
    interpolation: { mode: 'feedback', durationMs: 2400, easing: { type: 'sine', mode: 'in-out' } },
  },
});
```

`easing` spécifie la variation de la vitesse pendant le déplacement. Ici, le mouvement est lent près du point de départ et du point d'arrivée. Lors de la mise à jour avec `horizontal`, les coordonnées `lng` et `lat` de la même mise à jour sont omises. La hauteur `z` peut être mise à jour indépendamment. Si vous souhaitez ajouter de la hauteur au milieu du trajet, spécifiez la hauteur à ajouter au milieu de la trajectoire en mètres dans les paramètres d'interpolation de `z`, comme `path: { type: 'arc', height: 1000 }`.
