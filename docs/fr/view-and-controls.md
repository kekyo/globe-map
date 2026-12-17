# Changement de perspective et coordonnées de la surface

La position de la caméra est spécifiée par la longitude `lng`, la latitude `lat` et l'altitude `z`. La longitude et la latitude sont en degrés, l'altitude en mètres. Dans l'exemple suivant, nous utilisons la `map` et le `canvas` de `main.ts` qui dessine un carré dans le tutoriel. [Dessiner un carré sur le globe terrestre](./tutorial.md#dessiner-un-carré-sur-le-globe)

## Déplacer la caméra

Il suffit de transmettre à `setView` les paramètres à modifier. L’exemple abaisse la caméra et la fait pivoter de 25° dans le sens horaire à partir du nord. L’angle `pitch` indique l’inclinaison vers l’horizon. À 0°, la caméra pointe à la verticale vers le bas. La plage autorisée dépend de l’altitude.

```ts
map.setView({ z: 8_000_000, bearing: 25, pitch: 8 });
console.log(map.getView());
```

Le point de vue initial est affiché à l'emplacement spécifié à partir du premier cadre. `setView`, `rotateBy`, `tiltBy`, `scaleAltitude` atteignent leur cible par défaut en 180 millisecondes. Si la même propriété est spécifiée au cours du trajet, la vue se dirige vers la nouvelle cible à partir de la valeur d'affichage actuelle. `getView()` retourne la valeur d'affichage actuelle, par exemple, `getViewInterpolationState().bearing.target` retourne l'azimut cible.

Pour modifier l'heure, spécifiez `cameraMotion: { durationMs: 250 }` lors de la création de la carte. En spécifiant `cameraMotion: false`, les opérations sans interpolation explicite sont appliquées immédiatement. Vous pouvez également choisir un comportement immédiat pour chaque élément via `map.setView({ bearing: { value: 90, interpolation: null } })`.

Pour zoomer sur un point unique de la surface, passez le facteur d'échelle et la position sur l'écran comme suit : `map.zoomBy(0.5, { x, y })`. Avec un facteur d'échelle de 0.5, l'altitude est divisée par deux. Si l'altitude calculée est inférieure à l'altitude minimale de la carte, celle-ci s'arrête à l'altitude minimale. Pour modifier l'altitude tout en conservant les coordonnées géographiques, utilisez `map.scaleAltitude(0.5)`.

Lorsqu'une limite supérieure et inférieure sont définies, les deux doivent être spécifiées en mètres lors de la création de la carte, comme suit : `limits: { minAltitude: 200, maxAltitude: 8_000_000 }`. Pour passer à une altitude connue depuis des boutons tels que « Zoomer jusqu'au pâté de maisons », utilisez `map.zoomTo(1200)`, et pour tourner par des angles constants, utilisez `map.rotateBy(15)` ou `map.tiltBy(5)`.

`panBy` et `orientBy` déplacent le point de la surface terrestre saisi vers une position spécifiée sur l'écran. `zoomTo` et `zoomBy` maintiennent le point de la surface terrestre juste sous le pointeur à chaque image. Le zoom interpole l'altitude de manière logarithmique. En tournant la molette de manière successive, on multiplie la prochaine mise à l'échelle par l'altitude cible précédente. Lorsque la trajectoire ne peut plus suivre la position spécifiée en raison de l'horizon ou de la limite de latitude, le déplacement se fait dans la plage de suivi disponible.

## Commandes du pointeur

L'appel de `attachPointerControls(map, canvas)` dans le tutoriel active les opérations suivantes.

| Opération | Mouvement de la carte |
| --- | --- |
| Glisser la surface terrestre | Le point saisi suit le pointeur |
| Molette | Zoomer et dézoomer autour de la position du pointeur |
| Glisser sur la surface terrestre en maintenant Shift enfoncé | Changer l'azimut autour du point de la surface terrestre visible au centre de l'écran |
| Glisser vers le haut et vers le bas en maintenant Ctrl enfoncé | Vers le haut, la caméra s’incline vers l’horizon. Vers le bas, elle revient à la verticale |
| Molette en maintenant Ctrl enfoncé | Changer l'altitude en maintenant la latitude et la longitude du point de vue |

Lors du panoramique et de la rotation avec Shift + glisser, un mouvement rapide suivi d'un relâchement entraîne un glissement court avant l'arrêt. Même en inclinant la carte pour la faire tourner, le point de la surface terrestre visible au centre au moment où le glissement commence reste au centre pendant la rotation due à l'inertie. La vitesse est calculée à partir des timestamps et positions enregistrées lors des événements de la souris. Lorsque les entrées récentes sont rares, lors des ajustements fins, ou après avoir arrêté le pointeur avant de le relâcher, l'arrêt se produit à cette position. La distance de glissement est limitée en fonction de la distance réellement parcourue juste avant le relâchement. Le glissement s'arrête lors du prochain glissement ou du déplacement du focus. Pour utiliser l'interpolation de la caméra tout en arrêtant uniquement l'inertie, spécifiez `cameraMotion: { inertia: false }` lors de la création de la carte.

Les clés assignées au déplacement et au défilement peuvent être modifiées par vue. Des clés distinctes peuvent être spécifiées pour la rotation et l'inclinaison. Si les deux sont pressées et que l'on déplace, l'opération associée à la clé pressée en premier se poursuit tant que le pointeur est maintenu. Si l'ordre de pression est incertain, l'inclinaison prend le dessus. Les clés disponibles sont `Shift`, `Control`, `Alt` et `Super`. Pour la touche Commande ou la touche Windows, spécifiez `Super`.

```ts
const controls = attachPointerControls(map, canvas, {
  modifiers: { rotateDrag: "Alt", pitchDrag: "Super", altitudeWheel: "Control" },
});
```

Dans `GlobeView` de React, vous pouvez passer les mêmes paramètres à la propriété `controls`.

Pour arrêter temporairement les interactions, appelez `controls.release()` retourné par `attachPointerControls`. Les appels à `setView` ou `zoomTo` depuis d'autres composants restent possibles. Pour reprendre les opérations de pointeur, appelez à nouveau `attachPointerControls` sur le même canvas.

### Gestes tactiles

`attachPointerControls(map, canvas)` utilise le mode `direct` par défaut. Faites glisser un doigt pour déplacer la carte. Après un balayage rapide, la carte continue brièvement sur sa lancée. Avec deux doigts, vous saisissez le point du sol situé à mi-chemin entre eux.

- Écartez les doigts pour zoomer et rapprochez-les pour dézoomer. Déplacez leur point médian pour faire glisser la carte pendant le zoom ou la rotation.
- Pour incliner la vue, commencez par déplacer les deux doigts ensemble vers le haut pour viser l’horizon ou vers le bas pour revenir à la verticale. Levez les doigts avant de passer de l’inclinaison à un autre geste.
- La carte tourne de l’angle qui dépasse 15°. Un geste de 20° la fait tourner de 5°. Vous pouvez ensuite ajuster la rotation par de petits mouvements en sens inverse. La rotation se suspend si les doigts sont à moins de 48 pixels CSS l’un de l’autre et s’arrête au relâchement.

Indiquez dans `touch.rotationThreshold` un angle en degrés supérieur ou égal à zéro. Réglez séparément `touch.rotate`, `touch.zoom` ou `touch.pitch` sur `false` pour désactiver la rotation, le zoom à deux doigts ou l’inclinaison.

### Défilement de la page

Dans une longue page, vous pouvez choisir `cooperative` pour chaque carte. Faites défiler la page verticalement avec un doigt. Pour déplacer la carte, posez les deux doigts avant que la page défile. [Si le navigateur a déjà commencé le défilement](https://www.w3.org/TR/pointerevents3/#determining-supported-direct-manipulation-behavior), levez les doigts et reposez-les. Dans ce mode, l’inclinaison est désactivée par défaut pour permettre de déplacer la carte verticalement. Activez-la avec `pitch: true`.

Cet exemple interroge la surface à l’endroit touché. `onTap` reçoit les coordonnées en pixels CSS à partir du coin supérieur gauche de la zone de contenu du canevas.

```ts
const controls = attachPointerControls(map, canvas, {
  touch: {
    mode: 'cooperative',
    onTap: point => console.log(map.pickSurface(point)),
  },
});
```

Deux appuis espacés de 300 ms et de 24 pixels CSS au maximum divisent l’altitude par deux autour du second point. L’altitude minimale et l’interpolation de la caméra sont celles de `zoomBy`.

Le doigt peut se déplacer de 4 pixels CSS au maximum sans faire bouger la carte. Un appui simple déclenche `onTap` une seule fois après le délai du double appui. Les doubles appuis, les glissements et les gestes à deux doigts ne déclenchent pas `onTap`. Avec `doubleTapZoom: false`, le double appui ne zoome plus et chaque appui simple est signalé dès que vous levez le doigt.

## Examiner un point au clic

`pickSurface` retourne la longitude, la latitude et l'altitude de la surface terrestre rendue à partir d'une position sur l'écran. Il retourne `null` si la cible est l'espace ou en dehors du canvas. L'exemple suivant peut être utilisé avec un canvas sans bordure, sans marge interne et sans transformation CSS.

```ts
canvas.addEventListener('click', (event) => {
  if (event.pointerType === 'touch') return; // Traitez les sélections tactiles dans onTap.
  const rect = canvas.getBoundingClientRect();
  const ground = map.pickSurface({
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  });
  if (ground) console.log(ground.lng, ground.lat, ground.z);
});
```

Les coordonnées d'écran ont pour origine le coin supérieur gauche de la zone de rendu du canvas, et l'unité est le pixel CSS. Pour obtenir uniquement les coordonnées géographiques, utilisez `unproject` ; pour obtenir la position à l'écran à partir des coordonnées géographiques, utilisez `project`. `project` retourne également `null` si le point n'est pas visible.

Pour associer une autre interface utilisateur aux changements de perspective, vous pouvez recevoir la perspective modifiée via `map.on('viewchange', listener)`. L'appel de la fonction de valeur de retour permet de désabonner la notification.

Pour les interfaces utilisateur souhaitant afficher simultanément la cible et la position actuelle du déplacement, `map.observeViewInterpolation()` peut être utilisé. Lisez `z.current` et `z.target` avec `getSnapshot()` et abonnez-vous à leurs changements avec `subscribe`. Si vous souhaitez mettre à jour les coordonnées d'écran en vue du prochain rendu immédiatement après avoir modifié la taille d'affichage du canvas, appelez `map.resize()`.
