# Latence des interactions lors du chargement de nouvelles tuiles vectorielles

Après que la carte se soit arrêtée, un panoramique vers l'est a nécessité 78,6 ms pour que l'écran commence à bouger et 1 319,3 ms pour que la carte de destination se stabilise. Un second panoramique pendant le chargement des tuiles a nécessité 228,8 ms supplémentaires pour que les actions supplémentaires soient reflétées sur l'écran. Toutes ces valeurs sont des médianes obtenues lors de l'acquisition de tuiles vectorielles (MVT) depuis un serveur sur le réseau local (LAN).

Dans [la mesure précédente](rendering-performance.md), nous avons mesuré chaque action en déplaçant légèrement le point de vue et en enregistrant 48 frames par action. En suivant la même procédure, nous avons vérifié le nombre de requêtes de tuiles deux fois : avant la mesure, le zoom a demandé 2 tuiles et la rotation 3 tuiles pendant la phase de préparation, pendant la mesure, aucune requête de tuile n'a été générée pour l'ensemble des actions.

## Déplacement depuis le point de départ jusqu'à la destination

Une nouvelle carte a été générée pour chaque opération, 28 tuiles ont été demandées au point de départ. Après la fin du chargement et du rendu, et après avoir reçu l'événement `idle` indiquant que la carte est immobile, l'une des opérations suivantes a été effectuée.

- Pour effectuer un zoom arrière, nous avons augmenté l’altitude de 4 200 à 16 800 mètres.
- Le déplacement panoramique a modifié la longitude de 0,08 degrés vers l'est.
- La rotation a changé l'azimut de 0 degré à 90 degrés.

Nous avons mesuré le temps écoulé depuis l'appel de `setView` pour changer la vue jusqu'au moment où Chromium a signalé l'affichage de chaque image. Ce temps n'inclut pas le délai avant que les entrées souris ou tactile soient reçues par l'application. Le temps de déplacement de la vue (interpolation) est réglé à 180 ms et le temps de transition progressive des tuiles (fade) à 300 ms.

Les deux tableaux suivants présentent la médiane de 9 mesures effectuées pour chaque action. L'unité de temps est le milliseconde (ms) pour toutes les valeurs ci-dessous.

| Opération | Début du mouvement | Arrivée à destination | Toutes les tuiles | Affichage terminé | Intervalle maximal entre deux images |
| --- | ---: | ---: | ---: | ---: | ---: |
| Zoom arrière | 78.5 | 298.4 | 559.0 | 818.5 | 80 |
| Panoramique | 78.6 | 458.5 | 1,098.8 | 1,319.3 | 200 |
| Rotation | 78.9 | 398.8 | 999.2 | 1,158.9 | 220 |

« Toutes les tuiles » indique l’instant où le rendu à destination utilise toutes les tuiles de l’image finale. En cours de transition, une tuile compte dès que son opacité dépasse 0. Nous n’avons pas mesuré la couverture par pixel. « Affichage terminé » correspond à l’instant de présentation de l’image pour laquelle la carte émet `idle`, une fois les fondus et le chargement des zones voisines terminés. L’intervalle maximal est le plus grand écart entre les instants d’affichage de deux images consécutives au cours d’un essai.

## Affichage de nouvelles tuiles

Le nombre de nouvelles requêtes correspond au nombre de tuiles non requises au point de départ. Les tuiles nécessaires uniquement pendant le déplacement, excluant les doublons aux mêmes coordonnées, sont également comptées. Les essais où aucune nouvelle tuile n'est utilisée à la destination sont considérés comme des erreurs.

Pour les nouvelles tuiles utilisées lors du déplacement, nous avons mesuré le temps écoulé depuis le début de l'opération jusqu'à l'affichage de la première tuile, ainsi que jusqu'à la génération de l'image de la dernière tuile. Après la génération de l'image, il faut encore du temps pour qu'elle soit reflétée sur la carte et affichée à l'écran.

| Opération | Nombre de nouvelles requêtes | Nouvelles tuiles utilisées à destination | Affichage de la première tuile | Dernière image prête |
| --- | ---: | ---: | ---: | ---: |
| Zoom arrière | 44 | 19 | 218.7 | 435.8 |
| Panoramique | 20 | 14 | 458.5 | 1,020.9 |
| Rotation | 14 | 10 | 398.8 | 886.4 |

## Action supplémentaire pendant le chargement

L'interpolation de la vue a été désactivée et 90 % du temps de déplacement ont été attribués à la première étape. À la première image où la vue a bougé et où le chargement des tuiles a commencé, il a été vérifié que le chargement était en cours, puis les 10 % restants ont été attribués. Le tableau indique le temps écoulé entre la deuxième exécution de `setView` et l'affichage de la vue de destination. Chaque opération a été mesurée 6 fois.

| Opération | Minimum | Médiane | Maximum |
| --- | ---: | ---: | ---: |
| Zoom arrière | 39.7 | 57.4 | 177.4 |
| Panoramique | 208.3 | 228.8 | 264.8 |
| Rotation | 39.6 | 50.0 | 97.1 |

Le panoramique a dépassé 200 ms dans les 6 cas. Dans 3 d'entre eux, le décodage des tuiles et le rendu des images ont pris entre 128,1 et 178,2 ms pour envoyer les commandes de rendu de la vue suivante après l'opération supplémentaire.

## Détail des intervalles où le rendu a été interrompu

Sur les 9 mesures effectuées lors d'une opération normale, nous avons examiné l'intervalle le plus long entre la fin de l'envoi d'une commande de rendu et la fin de l'envoi de la commande de rendu suivante. Nous distinguons cela de l'intervalle d'affichage à l'écran, car le navigateur peut parfois retourner le même instant d'affichage pour plusieurs cadres.

Le décodage inclut le traitement consistant à lire chaque couche MVT et à stocker des coordonnées, etc. Le rendu des tuiles inclut le traitement consistant à dessiner la carte sur un Canvas et à préparer les candidats pour les étiquettes. Il s'agit du temps traité de manière synchrone sur le fil principal. Les temps d'attente pour la communication ou pour la conversion d'images via `createImageBitmap` ne sont pas inclus.

| Opération | Intervalle d'envoi le plus long | Décodage | Rendu des tuiles | Proportion occupée par les deux traitements |
| --- | ---: | ---: | ---: | ---: |
| Zoom arrière | 96.1 | 37.7 | 34.8 | 73.9% |
| Panoramique | 179.5 | 21.2 | 129.9 | 93.1% |
| Rotation | 199.3 | 48.1 | 124.4 | 89.5% |

Pour chaque essai, nous avons calculé les durées et la proportion, puis pris la médiane de chaque colonne. La somme des temps de décodage et de rendu du tableau divisée par l’intervalle donne donc un résultat différent du pourcentage indiqué. Du début du panoramique à la fin de l’affichage, la médiane sur 9 essais était de 635,4 ms pour le rendu des tuiles et de 239,9 ms pour le décodage.

## Impact de la source de distribution des tuiles et des paramètres d'affichage

Nous avons comparé les temps d'affichage en changeant la source de distribution et les paramètres pour le même point géographique. La première ligne représente la médiane de 9 essais, les autres lignes la médiane de 3 essais. Pour la distribution locale, nous avons préchargé 100 tuiles dans la mémoire locale à partir d'un serveur LAN et les avons retournées via HTTP. À titre de comparaison, nous avons également mesuré le cas où l'on réutilise constamment le petit fichier `tokyo-bay.mvt` pour toutes les coordonnées, comme dans l'essai précédent.

| Conditions | Zoom arrière | Panoramique | Rotation |
| --- | ---: | ---: | ---: |
| Obtention de tuiles réelles sur le LAN | 818.5 | 1,319.3 | 1,158.9 |
| Diffusion locale de tuiles réelles | 846.2 | 1,359.2 | 1,159.3 |
| Utilisation répétée de petites tuiles | 819.1 | 858.9 | 759.1 |
| Désactivation du seul effet de fondu sur le LAN | 569.1 | 1,178.8 | 1,058.5 |
| Désactivation de l'interpolation uniquement sur le LAN | 678.6 | 1,439.3 | 1,198.6 |
| Désactivation de l'interpolation et du fondu sur le LAN | 388.3 | 1,242.8 | 1,058.5 |
| Obtention depuis le LAN avec le code précédent (`61455c9`) | 898.5 | 1,445.6 | 1,171.8 |

Même avec diffusion locale de tuiles réelles, les intervalles de rendu les plus longs étaient de 200 ms pour le déplacement panoramique et de 220 ms pour la rotation. Même en désactivant à la fois l'interpolation et le fondu, ces mêmes intervalles subsistaient. Je n'ai pas effectué de mesures isolant uniquement le temps de réponse du serveur. La fin du rendu du déplacement panoramique présentait une large variabilité entre 1,177.0 et 1,619.2 ms avec les paramètres par défaut, ce qui rend impossible de juger l'efficacité des améliorations uniquement sur la différence de médiane par rapport à la version précédente.

Ce que nous souhaitons prioritairement valider avec le panoramique et la rotation est la capacité de refléter le point de vue suivant pendant le rendu des tuiles qui arrivent en continu. Par exemple, il est possible de limiter le nombre de tuiles à traiter par image ou d'éviter le rendu des tuiles devenues inutiles lorsque le point de vue change. Même si la réflexion des opérations supplémentaires devient plus rapide, la carte pourrait prendre plus de temps à se terminer, il est donc nécessaire de comparer les deux durées.

## Procédure de reproduction

Mesures effectuées sur Linux, Node.js 24.15.0, Chrome 154, Core i9-9980XE, GeForce GTX 1660 Ti. L'écran affiche 800×600 pixels, le point de départ est à 136.8815°E, 35.167°N, avec une inclinaison de 25°. Les bâtiments sont rendus en plan, le relief et l'antialiasing sont désactivés. Le cache HTTP du navigateur n'est pas utilisé, tandis que le cache interne de la carte est activé.

Le code de la carte mesurée est `feature/render-performance-3` (`3d763f9`). Nous avons étendu le [programme de mesure](../../globe-map/tests/manual/measure-mvt.ts) dans `feature/mvt-tile-transitions`. Préparez un Chromium capable d'afficher les dépendances et l'interface, puis exécutez-le depuis le répertoire racine de l'arbre de travail.

`MVT_SERVER_URL` doit contenir l'URL d'un TileJSON indiquant la destination de distribution des tuiles vectorielles. Si cette indication est omise, une petite tuile locale est utilisée.

```sh
export MVT_SERVER_URL=http://baseserver2.kekyo.work:8081/osm
MVT_TRIALS=3 MVT_RUN=normal node globe-map/tests/manual/measure-mvt.ts transition city globe-map 300 180
MVT_TRIALS=3 MVT_RUN=follow MVT_FOLLOWUP=1 node globe-map/tests/manual/measure-mvt.ts transition city globe-map 300 0
```

Les arguments finaux sont, dans l'ordre, le temps de fondu et l'interpolation de la perspective. `MVT_TRIALS` est le nombre d'essais par opération, et l'ordre d'exécution des 3 opérations change à chaque fois. `MVT_RUN` est le nom utilisé pour séparer et conserver les résultats. L'ajout de `MVT_VIDEO=1` permet l'enregistrement vidéo. Les essais enregistrés ont été exclus des statistiques de cette fois.

Le dossier `artifacts/mvt-perf/` contient les durées de chaque essai dans `trials.json`, les coordonnées demandées et le contenu de chaque image dans `observations-*.json`, ainsi que les horodatages de présentation de Chromium dans `timeline.json`. Un horodatage manquant est représenté par `null`. Lors de ces 99 essais, les 2 179 images ont toutes reçu un horodatage.
