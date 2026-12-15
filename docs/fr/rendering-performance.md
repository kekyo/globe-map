# Mesurer le rendu des tuiles vectorielles et les déplacements de la caméra

Dans une carte utilisant 28 tuiles vectorielles (MVT), nous avons comparé avant et après 3 modifications. La rotation a montré la plus grande différence. La médiane du temps CPU nécessaire pour le rendu d'un seul frame est passée de 7,3 ms à 4,3 ms. La médiane du temps entre la demande de modification de la vue et l'envoi de la commande de rendu est d'environ 20 ms pour toutes les opérations. Le zoom et le panoramique ont entraîné des temps d'attente plus longs sur certains frames.

## Zoom, panoramique, rotation

Chaque opération a été mesurée par tranches de 48 images. La valeur à gauche du tableau est la médiane (P50), celle à droite est le 95e percentile (P95). En regardant le P95, on comprend combien de temps attendre lors des images qui prennent du temps. Chaque étape a été mesurée 5 fois, et nous indiquons la médiane pour chaque P50 et P95. Toutes les unités sont en millisecondes.

Par CPU time, on entend ici le temps écoulé depuis le début du rendu jusqu'à l'envoi de la commande de rendu au navigateur.

| Étape | Zoom P50 / P95 | Panoramique P50 / P95 | Rotation P50 / P95 |
| --- | ---: | ---: | ---: |
| Avant modification | 5.1 / 8.0 | 4.6 / 7.4 | 7.3 / 8.4 |
| 1ère fois | 4.2 / 7.7 | 4.0 / 7.1 | 7.2 / 7.7 |
| 2ème fois | 4.2 / 7.8 | 4.0 / 7.1 | 7.2 / 8.0 |
| 3ème fois | 4.0 / 6.7 | 4.0 / 4.4 | 4.3 / 5.1 |

Le tableau suivant indique le temps écoulé depuis l'appel de `setView` par l'application jusqu'à l'envoi complet des commandes de rendu pour le même cadre. Il inclut le temps d'attente avant que le navigateur ne commence le rendu, mais exclut le traitement des entrées souris et tactile ainsi que le temps nécessaire à la GPU pour terminer le rendu et afficher l'image à l'écran.

| Étape | Zoom P50 / P95 | Panoramique P50 / P95 | Rotation P50 / P95 |
| --- | ---: | ---: | ---: |
| Avant modification | 20.0 / 23.8 | 19.9 / 25.5 | 19.9 / 27.6 |
| 1ère fois | 19.9 / 28.6 | 20.0 / 41.5 | 19.8 / 26.8 |
| 2ème fois | 20.1 / 28.0 | 19.8 / 27.6 | 19.9 / 39.4 |
| 3ème fois | 20.2 / 35.7 | 20.2 / 39.9 | 20.1 / 25.2 |

## Affichage initial des tuiles

Nous avons mesuré le temps écoulé depuis l'ajout d'une couche sur la carte jusqu'à trois moments ultérieurs.

- La couleur du pixel central change de la couleur de la surface terrestre.
- Dans une zone de 64×64 pixels au centre, plus de 90 % du contour de l'image finale coïncide.
- Le rendu se stabilise et l'événement `idle` est déclenché.

Tous incluent la médiane de 5 essais et le temps de lecture des pixels. L'extrémité droite est le temps de décodage de 28 tuiles dans le navigateur, séparément du rendu de la carte. Pour chaque essai, nous avons pris la médiane des 3 essais en excluant le premier, puis calculé la médiane sur 5 essais.

| Étape | Pixel central | Contour central | `idle` | Décodage uniquement |
| --- | ---: | ---: | ---: | ---: |
| Avant modification | 259.2 | 511.7 | 787.6 | 96.0 |
| 1ère fois | 249.3 | 511.7 | 822.7 | 82.8 |
| 2ème fois | 274.2 | 488.1 | 773.6 | 84.4 |
| 3ème fois | 291.3 | 482.1 | 774.6 | 77.0 |

Le temps jusqu'à ce que le contour central soit complet a diminué de 29,6 ms, tandis que le temps jusqu'à ce que le pixel central change a augmenté de 32,1 ms. Les résultats varient selon le moment choisi pour mesurer l'affichage initial.

## Résultats lors de l'inversion de l'ordre de mesure

En prélevant A pour la première exécution et B pour la troisième, nous avons lancé le navigateur dans l'ordre A·B·B·A·B·A·A·B, en mesurant trois fois à chaque lancement. Le tableau présente les médianes de 12 mesures pour chaque état (avant modification et troisième exécution). Les exécutions ont été regroupées par paires d'adjacence, en comparant les essais d'ordre identique après le lancement.

| Opération | Temps CPU P50 (avant modification → troisième exécution) | Temps CPU P95 | P50 incluant le temps d'attente | P95 incluant le temps d'attente |
| --- | ---: | ---: | ---: | ---: |
| Zoom | 5.0 → 4.2 | 8.20 → 6.75 | 20.10 → 20.00 | 34.85 → 36.05 |
| Panoramique | 4.7 → 4.0 | 7.45 → 4.45 | 20.05 → 19.90 | 37.35 → 40.45 |
| Rotation | 7.5 → 4.3 | 8.40 → 4.90 | 19.90 → 19.95 | 41.10 → 40.75 |

Pour toutes les opérations, les valeurs P50 et P95 du temps CPU ont diminué pour l'ensemble des 12 configurations. La P95 incluant le temps d'attente montre des écarts importants d'une tentative à l'autre, pour le déplacement panoramique, le temps d'attente a diminué dans 4 des 12 configurations. La réduction du temps CPU ne se traduit pas nécessairement par une réduction du temps d'attente de l'opération.

Le pixel central est passé de 258,35 ms à 254,15 ms, le contour central de 513,3 ms à 506,9 ms, et `idle` de 789,7 ms à 785,5 ms. Pour le pixel central et le contour, la réduction s'observe dans 6 des 12 ensembles. L'amélioration de l'affichage initial n'est pas stable. La décodage seul est passé de 103,55 ms à 91,75 ms.

## Ce qui a été examiné à chaque fois et les modifications apportées

### Première étape — calculer ensemble la position et l’orientation des noms de rues

En faisant varier l’azimut à plusieurs reprises entre 0,1° et 1,6°, nous avons mesuré le temps consacré à chaque tâche. Le placement des étiquettes a pris 5,2 ms par image. Pour orienter les noms des rues, le nombre médian d’appels individuels à WebAssembly depuis JavaScript a été de 1 957. La sélection des formes à afficher a pris 0,39 ms en moyenne et celle des tuiles à demander 0,24 ms.

Nous avons également envisagé de revoir le choix des formes et des tuiles, et avons d'abord calculé l'orientation des noms de routes en même temps que la position des étiquettes. Le nombre d'appels individuels est passé à 0, et le rendu des étiquettes a été réduit à 1,6 milliseconde. Les mesures par traitement incluent le temps nécessaire pour enregistrer les appels. Dans les tableaux par opération, cet enregistrement est arrêté.

### Deuxième étape — réduire les allocations de mémoire à la lecture des tuiles

L'analyse du traitement CPU pendant le décodage dans Node.js montre que la création du `BinaryReader` pour la lecture représente 17,93 % de l'échantillon, l'extraction des tableaux de bytes 7,17 % et l'énumération des champs 6,18 %. Par conséquent, nous lisons une seule couche avec un seul `BinaryReader` et supprimons le traitement d'extraction des tableaux de bytes pour chaque entité géographique ou liste de coordonnées. Lors de la lecture de chaque champ, nous vérifions la fin des données et, en cas de coupure prématurée, nous générons une erreur comme auparavant.

En Node.js, 45 exécutions sur 28 tuiles ont réduit la médiane de 70.35 ms à 52.60 ms. Le décodage dans le navigateur est passé de 82.8 ms à la première exécution à 84.4 ms à la deuxième, ce qui ne permet pas de conclure que le navigateur est devenu plus rapide avec cette modification seule.

### Troisième étape — limiter le tri des étiquettes et le traitement des coordonnées des routes

Lorsqu'on élargit la plage de rotation, environ 7 586 étiquettes sont triées en moyenne par frame. Le temps de tri est d'environ 1,43 ms, et le copiage des positions et orientations est d'environ 0,5 ms. Les étiquettes sont classées par priorité pour chaque tuile, et les coordonnées ainsi que les vecteurs indiquant la direction perpendiculaire à la surface du globe terrestre sont réutilisés même lorsque l'ordre des tuiles change. Les étiquettes de même priorité conservent leur ordre traditionnel. L'utilisation de mémoire est nécessaire pour stocker les données réutilisées.

À ce stade, la médiane du temps CPU de rotation est passée de 7,2 ms à 4,4 ms. Une autre charge subsistait lors de l'affichage initial, car 9 996 coordonnées de forme de route étaient préparées pour placer les noms de route à une position fixe. Nous avons configuré le placement des noms en fonction des routes à l'écran (avec `placement: 'visible'`) pour être créé uniquement lors du premier usage. Lors du premier rendu avec ce réglage, le temps nécessaire pour créer les coordonnées de forme est consommé.

## Conditions de mesure et méthode de reproduction

L'environnement de mesure est Linux, Chrome 154, Core i9-9980XE, GeForce GTX 1660 Ti. L'écran est de 800×600 pixels, les bâtiments sont rendus en plan, et le relief et l'antialiasing sont désactivés. Pour éviter l'influence du réseau, les mêmes données d'enregistrement `tokyo-bay.mvt` ont été utilisées pour toutes les tuiles. La distribution réelle des routes et des noms de lieux diffère de celle de la ville réelle.

La hauteur initiale est de 4 200 mètres et l'inclinaison de 25 degrés. Le zoom a modifié l'altitude de ±10 %, le panoramique la longitude de ±0,002 degrés et la rotation l'azimut de ±12 degrés. L'interpolation de la vue est désactivée et le rendu attend chaque image. Pour chaque manipulation, les 16 premiers frames sont exclus et les 48 frames suivants sont agrégés.

Une comparaison a été effectuée sur 49 essais, y compris les 5 essais mesurés en cours de 3ème tentative. Les images lorsque la carte est immobile sont toutes identiques. La médiane du nombre de candidats d'étiquettes lors d'une petite rotation est de 2 132, celle du nombre de rendus est de 58, et ces valeurs sont identiques pour tous les essais.

Nous avons utilisé Node.js 24.15.0 et un Chromium capable d'afficher des interfaces. Exécutez la commande suivante à la racine du répertoire de travail où les packages dépendants ont été installés.

```sh
MVT_TRIALS=5 MVT_RUN=sample node globe-map/tests/manual/measure-mvt.ts fixture city globe-map
```

Le [programme de mesure](../../globe-map/tests/manual/measure-mvt.ts) manipule le navigateur via Playwright MCP et enregistre `trials.json` ainsi que des captures d'image statiques pour chaque essai dans `artifacts/mvt-perf/<commit-id>-city-fixture-sample/`. En spécifiant le répertoire `globe-map` du répertoire de travail à comparer en dernier argument, vous pouvez mesurer un autre commit avec le même programme.

| Étape | Branche | Code à mesurer |
| --- | --- | --- |
| Avant modification | `main` | `61455c9` |
| 1ère fois | `feature/render-performance-1` | `6f3e1df` |
| 2ème fois | `feature/render-performance-2` | `4ad6515` |
| 3ème fois | `feature/render-performance-3` | `f667c52` |
