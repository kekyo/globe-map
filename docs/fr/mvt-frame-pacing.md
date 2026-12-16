# Cadence d’affichage des images et réactivité pendant le chargement des tuiles vectorielles

Sur la carte d’une zone urbaine, le délai maximal entre deux mises à jour de l’écran pendant un panoramique a été réduit de 80 ms à 40 ms en valeur médiane sur 9 essais. Pour le zoom arrière, la réduction est de 80 ms à 40 ms, et pour la rotation, de 120 ms à 40 ms. Le temps nécessaire pour que toutes les tuiles soient chargées après une rotation a également diminué d'environ 100 ms.

En revanche, le moment où les nouvelles tuiles deviennent visibles en premier a été retardé d'environ 20 ms pour toutes les manipulations. Aucune amélioration cohérente n'a été observée concernant la réactivité lors d'une seconde manipulation de panoramique pendant le chargement.

## Cartes et manipulations comparées

[Améliorations des 3 itérations précédentes](mvt-rendering-performance.md) ont corrigé le problème de variation du niveau de détail des bâtiments sur les côtés gauche et droit d'une carte inclinée. Cette fois, nous avons comparé la version corrigée `dab4c17` avec `531a00c` de `feature/mvt-frame-pacing`. Le traitement d'alignement du niveau de détail sur les deux côtés est présent dans les deux versions.

Dans un environnement Linux, Chrome 154, Core i9-9980XE, GeForce GTX 1660 Ti, 800×600 pixels, avec le relief et l'antialiasing désactivés et les bâtiments affichés en plan, le cache HTTP du navigateur a été désactivé et les vrais tuiles vectorielles (MVT) ont été récupérées via HTTP depuis un serveur au sein du LAN.

Pour chaque essai, nous ouvrons une nouvelle carte et attendons l’événement `idle`, qui indique la fin du chargement et du rendu au point de départ. La vue initiale se situe à 136,8815° E et 35,167° N, à 4 200 m d’altitude, avec une inclinaison de 25° et un azimut de 0°. Le zoom arrière porte l’altitude à 16 800 m, le panoramique déplace la vue de 0,08° de longitude vers l’est et la rotation règle l’azimut sur 90°.

- Les opérations normales utilisent une interpolation de la vue de 180 ms et un fondu des tuiles de 300 ms, mesurées sur 9 tentatives chacune.
- Les opérations supplémentaires désactivent l'interpolation et commandent d'abord 90 % du déplacement. Dès que la vue change et que le premier rendu confirme le chargement de nouvelles tuiles, le reste des 10 % est commandé. Ces mesures concernent 6 tentatives chacune.
- Le nombre de nouvelles tuiles réellement affichées à la destination du déplacement était de 30 tuiles lors du zoom arrière, de 14 tuiles lors du déplacement panoramique et de 10 tuiles lors de la rotation, tant avant qu'après la modification. Dans les opérations normales, les temps d'affichage de chaque image ont pu être mesurés sur l'ensemble des 54 essais.

## Jusqu'à ce que la carte de la destination devienne visible

L'unité du tableau est le milliseconde. L'affichage initial est mesuré jusqu'à l'état `idle` du point de départ, et les opérations supplémentaires sont mesurées depuis la deuxième instruction jusqu'à l'apparition de la perspective cible. Le démarrage du mouvement, l'arrivée de la perspective et la première nouvelle tuile correspondent aux temps écoulés depuis une instruction normale jusqu'à ce que les changements respectifs deviennent visibles à l'écran.

« Toutes les tuiles » mesure le temps nécessaire pour que toutes les images de la vue finale apparaissent à destination. Pendant un fondu, les images comptent dès que leur opacité dépasse 0. « Affichage terminé » mesure le délai jusqu’à l’apparition de l’image qui déclenche `idle`, une fois les fondus terminés et les étiquettes prêtes. L’intervalle maximal est le plus grand écart entre les instants de présentation de deux images consécutives pour chaque essai.

### Médiane

| Opération | Conditions | Affichage initial | Début du mouvement | Arrivée à destination | Première nouvelle tuile | Toutes les tuiles | Affichage terminé | Intervalle maximal | Action supplémentaire |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Zoom arrière | Avant modification | 1534.0 | 58.8 | 299.3 | 178.8 | 618.8 | 859.1 | 80.0 | 34.0 |
| Zoom arrière | Après modification | 1270.2 | 58.7 | 238.7 | 198.8 | 618.6 | 898.6 | 40.0 | 41.5 |
| Panoramique | Avant modification | 1467.6 | 39.1 | 278.7 | 199.0 | 518.7 | 778.7 | 80.0 | 30.5 |
| Panoramique | Après modification | 1278.2 | 38.9 | 238.8 | 219.0 | 498.7 | 778.7 | 40.0 | 50.6 |
| Rotation | Avant modification | 1433.3 | 39.0 | 299.0 | 198.7 | 598.7 | 819.0 | 120.0 | 34.3 |
| Rotation | Après modification | 1261.7 | 38.7 | 238.5 | 219.2 | 498.5 | 778.6 | 40.0 | 36.2 |

Les objectifs provisoires pour le panoramique ont été atteints : le démarrage du mouvement et l'intervalle maximal sont restés en dessous de 50 millisecondes, tous les tuiles en dessous de 700 millisecondes et l'affichage complet en dessous de 1 000 millisecondes. L'opération supplémentaire a dépassé l'objectif de 50 millisecondes de 0,6 milliseconde. Par rapport au moment où les améliorations de la [dernière fois](mvt-rendering-performance.md) ont commencé, l'intervalle maximal du panoramique est passé de 200 millisecondes à 40 millisecondes et l'affichage complet de 1 399,4 millisecondes à 778,7 millisecondes.

### Résultats des essais lents

Il s'agit du 95e percentile (P95) pour chaque indicateur. Les valeurs sont triées par ordre croissant et la position correspondante à 95 % du nombre d'essais, arrondie à l'entier supérieur, est utilisée. Cette fois, les opérations normales ont été effectuées 9 fois chacune et les opérations supplémentaires 6 fois chacune, donc les deux sont égales à la valeur maximale.

| Opération | Conditions | Début du mouvement | Arrivée à destination | Première nouvelle tuile | Toutes les tuiles | Affichage terminé | Intervalle maximal | Action supplémentaire |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Zoom arrière | Avant modification | 59.3 | 339.2 | 218.5 | 638.8 | 898.5 | 80.0 | 38.2 |
| Zoom arrière | Après modification | 59.2 | 259.2 | 238.7 | 738.7 | 1018.7 | 40.0 | 43.5 |
| Panoramique | Avant modification | 59.0 | 318.6 | 218.6 | 578.8 | 819.1 | 80.0 | 41.1 |
| Panoramique | Après modification | 58.7 | 278.7 | 258.7 | 619.0 | 899.0 | 40.0 | 53.0 |
| Rotation | Avant modification | 59.0 | 399.0 | 279.0 | 639.0 | 859.0 | 160.0 | 64.4 |
| Rotation | Après modification | 39.2 | 239.2 | 278.8 | 539.2 | 819.2 | 40.0 | 56.4 |

Bien que la médiane du temps nécessaire pour charger tous les tuiles lors du zoom arrière soit presque identique, le temps d'affichage complet a augmenté de 39,5 ms en médiane et de 120,2 ms au maximum. Le déplacement panoramique a également vu son temps d'affichage complet augmenter de 79,9 ms au maximum.

Ensuite, après les mesures modifiées, nous avons effectué 3 essais normaux avec la même référence `18f2482` que la carte elle-même avant modification. Les intervalles les plus longs étaient de 80 ms pour le zoom arrière, 60 ms pour le déplacement panoramique et 120 ms pour la rotation. Il s'agit tous de médianes.

## Gestion lors de l'interruption de la mise à jour de l'écran

### Rendu des tuiles et mise à jour de l'écran

[Programme de mesure](../../globe-map/tests/manual/mvt-transition.ts) permet désormais de mesurer l'intervalle d'envoi des commandes de rendu pour les 2 frames ayant l'intervalle d'affichage le plus long. En soustrayant l'intervalle d'envoi à l'intervalle d'affichage, on peut déterminer de combien l'attente avant l'apparition à l'écran après l'envoi a augmenté par rapport à la frame précédente. Les tentatives avec des heures d'affichage manquantes ne sont pas incluses dans ce total.

Lorsqu'on a enregistré séparément une opération de panoramique avant modification, il s'est avéré qu'avec un intervalle d'envoi de 26.8 ms, la mise à jour de l'écran était retardée de 80 ms. Pendant cette période, le traitement provenant du Web Worker pour le rendu des tuiles a occupé environ 43 ms du thread GPU du navigateur. Pour la rotation, le délai maximal était d'environ 63 ms. Dans un environnement de diagnostic, en retirant les contours des bâtiments, le temps total utilisé par le thread GPU pour le traitement du Worker est passé de 351 ms à 175 ms pendant la rotation. Les cartes normales conservent les contours des bâtiments.

Par conséquent, lorsque la limite des [Worker](sources-and-layers.md) est de 3 ou plus, nous avons spécifié des paramètres de lecture en mémoire pour le Canvas sur lequel les tuiles sont rendues. [willReadFrequently](https://html.spec.whatwg.org/multipage/canvas.html), conforme aux normes HTML, est une indication optimisant le navigateur, c'est au navigateur de choisir la méthode de rendu effective. Après modification, nous avons enregistré chaque opération deux fois de manière détaillée, dans cet environnement, les processus de rendu des Worker n'apparaissaient pas sur le même thread GPU.

Dans les prototypes utilisant cette configuration tout en maintenant le nombre de Worker fixé à 2, la durée maximale du déplacement panoramique atteint une médiane de 40 millisecondes, tandis que le chargement complet de toutes les tuiles prend 718,7 millisecondes. Par conséquent, si le nombre de processeurs logiques signalés par le navigateur est de 8 ou plus, le nombre maximal est fixé à 4, sinon à 2. Le seuil de 8 a été choisi afin de laisser une marge pour l'entrée et la mise à jour de l'écran même lors du rendu simultané de 4 images. La validité des seuils n'a pas été vérifiée sur différents CPU.

La médiane de la durée cumulée des appels de transfert des images vers WebGL est passée de 0,4 à 46,0 ms pour le zoom arrière, de 0,4 à 18,1 ms pour le panoramique et de 0,1 à 10,9 ms pour la rotation. Le coût du transfert et le délai de réception de la première nouvelle image restent à améliorer.

La médiane du volume reçu depuis le serveur est de 4,31 Mo pour le déplacement panoramique et de 4,47 Mo pour la rotation, inchangée avant et après les modifications. Le zoom arrière est passé de 4,12 Mo à 3,97 Mo, et le nombre médian d'opérations interrompues est passé de 3 à 2. Le nombre médian de tuiles parentes jamais utilisées après l'achèvement est de 0 pour toutes les opérations.

### Temps et mémoire nécessaires pour dessiner les mêmes 6 tuiles

Nous avons demandé simultanément les 6 mêmes tuiles urbaines et mesuré 10 fois le délai avant de disposer des images et des données nécessaires à la sélection des entités. Le tableau indique la première mesure et la médiane des 9 suivantes. Sous Linux, nous avons consulté `/proc` toutes les 80 ms pour retenir le processus de rendu dont le pic de mémoire anonyme résidente (RssAnon) était le plus élevé. 1 MiB vaut 1 048 576 octets.

| Limite des Worker | Première mesure (millisecondes) | Après démarrage (millisecondes) | Mémoire résidente maximale (MiB) | Mémoire anonyme maximale (MiB) |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 370.9 | 173.8 | 582.2 | 432.8 |
| 3 | 379.2 | 190.9 | 760.7 | 640.7 |
| 4 | 394.5 | 189.9 | 728.6 | 620.2 |

Sur 6 tuiles seules, 2 Workers ont été plus rapides. Avec 4 Workers, le pic de mémoire résidente a augmenté de 146,4 MiB. Nous avons mesuré un processus par configuration, en incluant le travail du navigateur et en excluant la mémoire GPU d’un autre processus. Sur la carte réelle, 4 Workers ont facilité le rafraîchissement pendant le rendu des nouvelles tuiles.

### Disposition des étiquettes et images de caractères

Lors du déplacement, les candidats de noms de lieux et de gares filtrés par tuile sont réutilisés, une fois la vue arrêtée, tous les candidats sont évalués. Si l'orientation après rotation et la hauteur du texte, ainsi que les marges, permettent de détecter une superposition avec un autre nom, la mesure de la largeur du caractère est omise. Dans un exemple détaillant la rotation, parmi 15,016 candidats à l'écran, 605 ont été affichés, réduisant le nombre de mesures de largeur de caractère de 2,697 à 1,489.

Lorsqu'un grand nombre d'images de caractères est nécessaire après le déplacement, les images disponibles localement sont utilisées immédiatement, et de nouvelles images sont créées par lots de 32 au maximum par frame. Lorsque la vue ou la tuile change, les tâches restantes à l'ancienne position sont abandonnées. Le signal `idle` n'est pas émis tant que la dernière image n'est pas prête.

Une autre option consistait à attendre uniquement le premier cadre statique pendant le chargement. Cette approche n'a pas été retenue car la médiane du déplacement panoramique supplémentaire est passée à 58,6 millisecondes et le glissement continu à 71,4 millisecondes.

## Entrées continues et remesurage

Des entrées ont été envoyées à Chrome ouvert via Playwright MCP, à un intervalle de 12 millisecondes, pour un total de 40 entrées. Le zoom est effectué avec la molette, le déplacement panoramique avec le glissement, et la rotation en maintenant la touche Shift enfoncée tout en glissant. Après 28 étapes vers l'avant, 12 étapes ont été effectuées dans le sens inverse.

Le champ d'entrée du tableau indique le temps écoulé entre la réception de chaque événement lors de 3 essais et l'affichage. Le navigateur regroupe plusieurs entrées, donc le nombre d'événements reçus varie selon les essais. Le retour et la petite rotation correspondent respectivement à la médiane de l'opération de retour au point d'origine et de la modification de l'azimut de 0,05° à partir de celui-ci. Aucune nouvelle requête n'a été générée lors de la petite rotation. L'unité est la milliseconde.

| Opération | Conditions | Médiane des entrées | P95 des entrées | Valeur maximale des entrées | Retour | Petite rotation |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Zoom | Avant modification | 75.3 | 113.2 | 143.2 | 117.5 | 90.4 |
| Zoom | Après modification | 74.3 | 114.3 | 132.2 | 127.7 | 89.1 |
| Panoramique | Avant modification | 48.3 | 76.2 | 93.3 | 106.9 | 88.9 |
| Panoramique | Après modification | 52.3 | 88.2 | 100.2 | 87.3 | 67.1 |
| Rotation | Avant modification | 84.3 | 137.2 | 149.2 | 98.7 | 69.9 |
| Rotation | Après modification | 48.2 | 71.2 | 96.2 | 76.7 | 57.9 |

Avant modification, après modification, après modification, avant modification : pour chaque condition, nous avons mesuré 6 essais d'opérations supplémentaires et 4 essais d'entrées continues. Le tableau suivant présente uniquement la médiane des remesures.

| Opération | Action supplémentaire, avant | Action supplémentaire, après | Avant modification de l'entrée continue | Après modification de l'entrée continue |
| --- | ---: | ---: | ---: | ---: |
| Zoom | 36.4 | 41.1 | 97.8 | 74.2 |
| Panoramique | 34.0 | 36.7 | 67.2 | 66.3 |
| Rotation | 30.0 | 37.5 | 87.3 | 67.3 |

La rotation a été reflétée plus rapidement dans les deux comparaisons. Les déplacements supplémentaires ont été mesurés à nouveau et sont inférieurs à 50 millisecondes, mais on ne peut pas dire qu'ils sont plus rapides qu'avant. La différence dans le glissement continu s'est inversée selon la comparaison.

## Vérification de la vidéo et de la sélection d'entités géographiques

J'ai enregistré 3 opérations séparées de la mesure du temps. Les images intermédiaires sont 9 zoom arrière, 9 panoramiques et 8 rotations. Je n'ai pas détecté la révélation de la surface ou la réapparition de l'écran d'accueil. Lors d'un grand déplacement panoramique, la zone utilisant la carte la plus grossière en main apparaît temporairement presque monochrome jusqu'à ce que de nouvelles images arrivent.

Après zoom arrière, nous avons vérifié les bâtiments sur les côtés inférieur gauche (ville de Kiyosu) et inférieur droit (Yada et Kachigawa). L'enregistrement vidéo après affichage a été réduit à 80×60 pixels, la moyenne des différences absolues de chaque composante RGB par rapport à l'état avant modification est de 0,85, 1,33 et 1,25 respectivement dans la plage 0–255. L'enregistrement vidéo est également affecté par la compression. Dans un autre test de navigateur, nous avons également vérifié les résultats de sélection des images de route, des noms de route et des bâtiments, en utilisant ou non un Worker et en utilisant deux ou quatre Workers.

## Méthode de reproduction

Exécutez [programme de mesure](../../globe-map/tests/manual/measure-mvt.ts) à la racine de l'arbre de travail compilé. Le répertoire de destination est `artifacts/mvt-perf/`. Séparez la mesure normale et l'enregistrement détaillé.

```sh
export MVT_SERVER_URL=http://baseserver2.kekyo.work:8081/osm
driver=globe-map/tests/manual/measure-mvt.ts
MVT_TRIALS=9 MVT_RUN=move node "$driver" transition city globe-map 300 180
MVT_TRIALS=6 MVT_FOLLOWUP=1 MVT_RUN=follow node "$driver" transition city globe-map 300 0
MVT_TRIALS=3 MVT_GESTURES=1 MVT_RUN=inputs node "$driver" transition city globe-map 300 0
MVT_TRIALS=1 MVT_VIDEO=1 MVT_RUN=video node "$driver" transition city globe-map 300 180
MVT_TRIALS=1 MVT_DISPLAY_TRACE=1 MVT_RUN=trace node "$driver" transition city globe-map 300 180
MVT_TRIALS=10 MVT_RECORD=1 MVT_RUN=tiles node "$driver" tile city globe-map
for count in 2 3 4
do
  MVT_TRIALS=10 MVT_WORKERS=$count MVT_RUN=tile-$count node "$driver" tile city globe-map
done
```
