# Réactivité et temps d’affichage pendant le chargement de nouvelles tuiles vectorielles

Lors d’un panoramique vers l’est sur la carte d’une zone urbaine, le temps jusqu'à l'apparition du premier mouvement a été réduit de 79 ms à 39 ms, et le temps jusqu'à la finalisation de la carte de destination de 1 399 ms à 779 ms. Le temps de prise en compte du panoramique ajouté pendant le chargement a également été réduit de 190,4 ms à 30,5 ms. Toutes ces valeurs sont des médianes pour l'environnement actuel.

Les traitements des tuiles vectorielles (MVT) ont été améliorés en trois étapes. Le tableau suivant présente les résultats pour le panoramique. L'unité est la milliseconde, sauf indication contraire.

| Indicateur | Au démarrage | 1ère fois | 2ème fois | 3ème fois | Objectif provisoire | Résultat |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Temps jusqu'à l'apparition du premier mouvement | 78.9 | 78.8 | 59.0 | 39.1 | ≤ 50 | Atteint |
| Réponse à une action supplémentaire pendant le chargement | 190.4 | 175.3 | 93.9 | 30.5 | ≤ 50 | Atteint |
| Intervalle maximal entre deux images | 200 | 260 | 180 | 80 | ≤ 50 | Non atteint |
| Jusqu'à ce que toutes les tuiles soient prêtes | 1,179.4 | 1,059.2 | 738.4 | 518.7 | ≤ 700 | Atteint |
| Jusqu'à l'affichage complet | 1,399.4 | 1,279.4 | 998.8 | 778.7 | ≤ 1000 | Atteint |

L'intervalle d'affichage le plus long est calculé pour chaque tentative en mesurant le temps le plus long jusqu'à la prochaine mise à jour de l'écran. En comparant deux frames lors du troisième déplacement panoramique où cet intervalle est survenu, l'intervalle d'envoi des commandes de rendu était de 22,2 ms en médiane. Pendant ce temps, le décodage et le stockage des tuiles effectués par le thread principal ont pris 1,2 ms, et le rendu des tuiles 0 ms.

Par exemple, lors du quatrième essai, même avec un intervalle d'envoi d'environ 24 ms, le temps d'attente entre l'envoi et l'affichage est passé de 16 ms à 72 ms, et l'intervalle d'affichage est devenu de 80 ms. La répartition entre le traitement dans le navigateur et les temps d'attente de la GPU n'est pas vérifiée.

## Conditions de comparaison

Les mesures ont été refaites dans les mêmes conditions que [l'enquête précédente sur le chargement des tuiles](mvt-tile-transitions.md) avant la modification. L'environnement d'exécution est Linux, Chrome 154, Core i9-9980XE, GeForce GTX 1660 Ti, 800×600 pixels. Le relief et l'antialiasing sont désactivés, les bâtiments sont affichés en vue plane. Les tuiles réelles sont récupérées via HTTP depuis un serveur au sein du réseau local, le cache HTTP du navigateur n'est pas utilisé, et le cache de la carte est activé.

Pour chaque essai, nous ouvrons une nouvelle carte et attendons l’événement `idle`, qui indique la fin du chargement et du rendu au point de départ. La vue initiale se situe à 136,8815° E et 35,167° N, à 4 200 m d’altitude, avec une inclinaison de 25° et un azimut de 0°. Le zoom arrière porte l’altitude à 16 800 m, le panoramique déplace la vue de 0,08° de longitude vers l’est et la rotation règle l’azimut sur 90°.

- Normalement, l'interpolation de la vue est de 180 ms et le fondu des tuiles de 300 ms, et chaque opération a été mesurée sur 9 tentatives.
- L'opération d'ajout désactive l'interpolation et indique d'abord 90 % du déplacement. À la première image où la vue change, de nouvelles tuiles sont demandées et leur chargement est confirmé, l'indication des 10 % restants est donnée à cette image, et la mesure est répétée 6 fois jusqu'à l'affichage de la vue cible.
- Le point de départ est l'instant où `setView` est appelé. L'instant d'affichage rapporté par le navigateur est utilisé, si l'instant ne peut être obtenu, la valeur est considérée comme manquante. Les mesures basées sur les événements d'entrée réels sont présentées plus loin.

Les tuiles utilisées à la destination du déplacement sont appelées tuiles nouvelles, sans compter celles demandées au point de départ. Si toutes les images nécessaires à l'affichage final sont ajoutées au rendu du point de vue de la destination, on parle de « toutes les tuiles ». Si une image où `idle` a été notifié après le floutage et l'arrangement des étiquettes est affichée, on parle de « rendu terminé ». Pendant le floutage, on compte les images dont l'opacité dépasse 0.

| Étape | Branche | Commit testé | Réduction du temps d'affichage terminé lors du déplacement (par rapport à la valeur précédente / par rapport à la valeur initiale) |
| --- | --- | --- | ---: |
| Au démarrage | `feature/mvt-tile-transitions` | `70bb06d` | — |
| 1ère fois | `feature/mvt-demand` | `77f5b4f` | 120.0 / 120.0 |
| 2ème fois | `feature/mvt-canvas` | `3fc4ac6` | 280.6 / 400.6 |
| 3ème fois | `feature/mvt-workers` | `dab4c17` | 220.1 / 620.7 |

## Résultats par opération

Pour l'affichage initial, la mesure porte sur la période entre l'ouverture de la carte et le `idle` du point de départ. « Première nouvelle tuile » correspond au moment où la première nouvelle tuile est apparue à l'écran, et « image terminée » correspond au moment où la dernière nouvelle image a été créée. Chaque colonne affiche la médiane.

| Opération | Étape | Affichage initial | Début du mouvement | Arrivée à destination | Première nouvelle tuile | Image terminée | Toutes les tuiles | Affichage terminé | Intervalle maximal | Action supplémentaire |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Zoom arrière | Au démarrage | 2,081.4 | 79.2 | 318.5 | 199.5 | 445.1 | 559.2 | 859.5 | 80 | 87.6 |
| | 1ère fois | 1,904.7 | 79.0 | 339.0 | 319.2 | 650.6 | 739.2 | 999.2 | 100 | 48.4 |
| | 2ème fois | 1,873.6 | 79.1 | 319.0 | 299.1 | 588.3 | 698.5 | 939.1 | 120 | 43.5 |
| | 3ème fois | 1,534.0 | 58.8 | 299.3 | 178.8 | 477.1 | 618.8 | 859.1 | 80 | 34.0 |
| Panoramique | Au démarrage | 1,996.9 | 78.9 | 459.3 | 459.3 | 1,067.6 | 1,179.4 | 1,399.4 | 200 | 190.4 |
| | 1ère fois | 1,948.1 | 78.8 | 339.4 | 339.4 | 1,004.0 | 1,059.2 | 1,279.4 | 260 | 175.3 |
| | 2ème fois | 1,975.6 | 59.0 | 358.7 | 358.7 | 663.6 | 738.4 | 998.8 | 180 | 93.9 |
| | 3ème fois | 1,467.6 | 39.1 | 278.7 | 199.0 | 408.4 | 518.7 | 778.7 | 80 | 30.5 |
| Rotation | Au démarrage | 1,925.9 | 78.6 | 418.6 | 418.6 | 951.6 | 1,079.4 | 1,239.5 | 220 | 63.2 |
| | 1ère fois | 2,016.7 | 79.0 | 478.6 | 478.6 | 991.7 | 1,118.6 | 1,299.4 | 320 | 250.7 |
| | 2ème fois | 1,795.2 | 78.7 | 398.7 | 399.2 | 640.9 | 819.2 | 978.9 | 220 | 264.9 |
| | 3ème fois | 1,433.3 | 39.0 | 299.0 | 198.7 | 413.6 | 598.7 | 819.0 | 120 | 34.3 |

Le zoom arrière a accéléré le démarrage et la prise en compte des opérations d'ajout. Le moment où toutes les tuiles sont assemblées est 59,6 millisecondes plus tardif qu'au départ, tandis que l'affichage complet reste presque identique. L'impact de la variation de la zone de rendu à la destination et du niveau de détail des bâtiments sera expliqué plus loin.

Passons maintenant aux indicateurs lents. Les valeurs mesurées sont triées par ordre croissant, et le rang correspondant à 95 % des tentatives, arrondi à l'entier supérieur, est désigné P95. Pour 6 et 9 tentatives, P95 correspond à la valeur maximale.

| Opération | Étape | Début du mouvement | Action supplémentaire | Intervalle maximal | Toutes les tuiles | Affichage terminé |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Zoom arrière | Au démarrage | 98.9 | 197.7 | 6,140 | 599.5 | 6,959.2 |
| | 1ère fois | 139.0 | 84.9 | 140 | 839.0 | 1,099.0 |
| | 2ème fois | 118.4 | 64.3 | 200 | 798.8 | 1,038.8 |
| | 3ème fois | 59.3 | 38.2 | 80 | 638.8 | 898.5 |
| Panoramique | Au démarrage | 99.4 | 215.0 | 360 | 1,478.9 | 1,718.9 |
| | 1ère fois | 79.4 | 435.7 | 6,160 | 1,238.8 | 7,418.5 |
| | 2ème fois | 79.4 | 118.3 | 260 | 799.4 | 1,039.4 |
| | 3ème fois | 59.0 | 41.1 | 80 | 578.8 | 819.1 |
| Rotation | Au démarrage | 99.4 | 74.9 | 6,160 | 1,239.2 | 7,474.7 |
| | 1ère fois | 98.8 | 367.1 | 400 | 1,298.6 | 1,478.6 |
| | 2ème fois | 98.7 | 304.3 | 260 | 878.7 | 1,019.2 |
| | 3ème fois | 59.0 | 64.4 | 160 | 639.0 | 859.0 |

Dans certaines tentatives, l'heure d'affichage du dernier frame a été enregistrée environ 6.2 secondes après `idle`. Elle est incluse telle quelle dans le tableau ci-dessus. Une rotation a également été observée en cours de route lors du 3ème essai (`6fd2ed6`). La cause n'a pas pu être identifiée et il ne peut pas être jugé que cela a été résolu dans la version finale.

L'ordre d'exécution a été inversé pour la 3ème, 2ème, 1ème et au démarrage, les performances ont été mesurées deux fois pour les opérations normales et deux fois pour les opérations d'ajout. L'affichage complet du panoramique a pris respectivement 809.0, 908.9, 1,318.7 et 1,248.9 millisecondes, tandis que les opérations d'ajout ont pris 43.1, 53.8, 97.9 et 197.7 millisecondes. La réduction observée lors de la 3ème tentative a été reproduite. Lorsque seul le premier essai est considéré, l'affichage complet peut parfois être plus lent qu'au démarrage. À l'instant où la 3ème tentative a été mesurée dans l'ordre inverse, les différences latérales des bâtiments mentionnées plus tard subsistaient encore. Les opérations normales correspondent à `cabde22` et les opérations d'ajout à `2caf658`.

## Première étape — produire moins d’images qui ne seront pas affichées

Un tuile plus grossier englobant la zone d'un tuile est appelé parent, et le tuile qui rend cette partie avec plus de détails est appelé enfant. Le parent jamais utilisé à la destination bloquait le rendu de l'enfant et les opérations suivantes.

Par conséquent, nous n'avons plus demandé de parents supplémentaires tant que la zone affichée sur les images locales est préservée, et nous réévaluons si le parent est nécessaire dès que l'enfant arrive. La demande se poursuit pour les tuiles du niveau de zoom spécifié et les parents nécessaires pour combler les espaces vides. Après réception, nous prioritons les zones sans image de remplacement, et parmi celles-ci, nous traitons dans l'ordre de proximité au centre de l'écran. Si le point de vue change en cours de route, nous interrompons le traitement des vues devenues inutilisables.

| Opération | Nombre de nouvelles demandes | Nombre d'images inutilisées même après achèvement | Dont tuiles parentes | Temps passé sur les images inutilisées | Nombre d'interruptions |
| --- | ---: | ---: | ---: | ---: | ---: |
| Zoom arrière | 42.5 → 32 | 13 → 1 | 12 → 0 | 110.4 → 7.7 | 8.5 → 3 |
| Panoramique | 20 → 14 | 4 → 0 | 4 → 0 | 62.0 → 0.0 | 0 → 0 |
| Rotation | 14 → 10 | 3.5 → 0 | 3.5 → 0 | 84.8 → 0.0 | 0 → 0 |

Ce tableau ne regroupe que les tentatives enregistrant le traitement par tuile. La gauche de la flèche représente la médiane des 2 tentatives avant modification, la droite celle des 9 tentatives après modification. Le traitement des tuiles sur le thread principal après notification d'interruption a une médiane de 0 milliseconde avant et après, aucune réduction n'a été observée ici.

Les données reçues lors du déplacement panoramique sont passées de 5.15 Mo à 4.31 Mo. Les nouvelles tuiles ajoutées au rendu lors du zoom arrière sont passées de 19 avant modification à 27 après modification. L'opportunité de réutiliser les parents dessinés à l'avance au point de départ a diminué, rendant l'affichage de la fin du zoom arrière et de la rotation plus lent. Lors du déplacement panoramique, le dessin consécutif de plusieurs images a allongé l'intervalle d'affichage le plus long de 200 millisecondes à 260 millisecondes.

## Deuxième étape — réduire le coût du tracé des contours des bâtiments

Nous avons utilisé les mêmes 6 tuiles réelles de la zone urbaine pour chaque essai. Au niveau de zoom 14, X va de 14424 à 14426, Y va de 6478 à 6479, soit un total de 1,987,898 octets, 14,359 entités géographiques et 4,020 étiquettes candidates. Nous avons exclu la communication et le choix de tuile des mesures, et nous avons comparé la médiane sur les 9 passages suivants sur 10, en excluant le premier.

Si l'on mesure séparément les détails du rendu, le traitement de regroupement des contours des bâtiments a représenté 61 193 itérations en une seule mesure, soit 295,5 ms. En comparaison, le calcul des emplacements des bâtiments a pris 11,4 ms, le tracé des lignes (routes, etc.) 1 525 itérations pour 2,1 ms, et l'extraction des segments pour placer les noms de routes 268 itérations pour 0,6 ms. Les mesures détaillées incluent la charge de l'enregistrement, donc la comparaison suivante exclut l'enregistrement.

| Implémentation | Temps requis pour 6 images | dont le rendu | Augmentation du tas du thread principal (Mo) |
| --- | ---: | ---: | ---: |
| À la fin du premier passage | 481.6 | 382.8 | 48.3 |
| Créer des formes pour la sélection si nécessaire | 509.9 | 415.9 | 46.5 |
| Éviter le traitement des doublons des contours coupés aux bords des tuiles | 372.6 | 273.4 | 51.4 |
| Utiliser les deux méthodes ci-dessus | 371.2 | 273.1 | 46.7 |
| Les utiliser conjointement et regrouper par lots de 128 contours | 287.5 | 184.6 | 58.1 |
| Utilisé conjointement, regroupe par paquets de 32 contours | 226.1 | 142.3 | 46.5 |

L'augmentation de la taille de la mémoire tampon a été calculée à partir des mesures de l'utilisation de la mémoire. Il s'agit de la différence entre la valeur maximale observée pendant le traitement et la valeur au démarrage. 1 Mo est défini comme 1 000 000 octets.

Pour réduire la charge d'ajouter un contour à la fois sur de longs chemins de rendu, nous avons adopté une méthode consistant à créer par paquets de 32 contours avant de les combiner. L'ordre de dessin des remplissages par couleur et des bords extérieurs est maintenu. Pour la détection de clics, la forme du bâtiment correspondant est restaurée à partir de la liste de coordonnées commune. Dans un test de 400 bâtiments, le nombre d'appels pour spécifier le point de départ des contours est passé de 1 600 à 802. Le temps cumulé de rendu lors d'un déplacement panoramique réel est également passé de 615,5 ms à 278,7 ms.

Les trois autres options ont été arrêtées à l'étape de prototype. Le tableau ci-dessous présente deux séries de mesures avec l'ordre inversé. Le temps correspond à la somme des six images, et la mémoire correspond à la même augmentation de la pile que ci-dessus.

| Conditions | Temps requis (sens direct / sens inverse) | Augmentation (Mo, sens direct / sens inverse) | Raison du choix |
| --- | ---: | ---: | --- |
| Méthode de rendu adoptée | 239.1 / 249.4 | 47.5 / 47.0 | Critère de comparaison |
| Enregistrement de l'étendue des entités géographiques lors du décodage | 231.0 / 209.1 | 49.5 / 49.4 | Augmentation d'environ 2 Mo, et le temps consacré au calcul de l'étendue initiale est court |
| Regroupement des routes qui ne se chevauchent pas | 203.9 / 235.8 | 53.7 / 50.7 | Dans l'expérience limitée aux routes, le nombre de tracés de lignes est passé de 1 000 à 32, mais le temps requis est passé de 1,0 milliseconde à 1,1 milliseconde |
| Préparation de l'image de fond avant de préparer les noms de routes | 238.1 / 235.5 | 50.4 / 49.5 | Le temps d'extraction est court, mais l'avantage de l'affichage séparé du fond et des noms de routes n'a pas été vérifié |

## Troisième étape — traiter les entrées et dessiner les tuiles en parallèle

### Fractionner le temps de traitement des tuiles

Nous avons établi une limite supérieure pour le temps utilisé par le traitement des tuiles sur le fil principal, en combinant toutes les vues utilisant la même source. Immédiatement après la mise à jour de la vue, nous visons 5 ms, et après 80 ms, 12 ms. Nous vérifions le temps écoulé et la présence d'interruptions pour chaque coupure de couche et chaque groupe d'entités géographiques. Lors de la reprise, même si l'emplacement des coordonnées change en raison de l'extension de la mémoire, nous utilisons de nouvelles références et n'affichons pas les images en cours de rendu.

L'enregistrement détaillé d'un seul déplacement panoramique a entraîné 69 interruptions de rendu, tout en maintenant simultanément un maximum de 3 Canvas. Le temps d'attente total était de 1,124 millisecondes. Les temps d'attente simultanée pour plusieurs tuiles ont été inclus individuellement. La segmentation du traitement a permis de refléter plus rapidement les déplacements panoramiques supplémentaires, mais a retardé la finalisation de toutes les images.

### Nombre et répartition des Web Workers

Les Web Workers peuvent exécuter des traitements en parallèle du fil d'exécution principal qui met à jour l'écran. Les tableaux de bytes reçus sont conservés en cache et une copie est transmise au Worker. Le Worker utilise pour le rendu en arrière-plan le `OffscreenCanvas`, qui correspond à la zone de rendu hors écran. Le fil d'exécution principal reçoit les images et les tableaux de coordonnées, les candidats d'étiquettes et les numéros de contours de bâtiments, afin d'utiliser les entités géographiques et de positionner les étiquettes. Les attributs des entités géographiques sont lus au besoin.

Le résultat suivant montre la demande simultanée des mêmes 6 tuiles. Contrairement à la comparaison de la deuxième fois, nous mesurons le temps nécessaire pour que les données reçues soient complètes avec l'image et les informations de sélection en passant par la source réelle. Le temps de démarrage est la valeur maximale du temps de démarrage du Worker observée lors de la première demande. Pour le premier lancement et à l'exception du démarrage, les valeurs sont les médianes des 9 itérations suivantes.

| Répartition | Première tentative | Démarrage | Après le démarrage | Traitement dans le thread principal | Envoi et réception | Heap maximum (Mo) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Découpage dans le thread principal | 691.2 | — | 277.2 | 238.5 | 0.0 | 138.7 |
| 1 Worker, décodage seul | 803.5 | 53.6 | 311.1 | 137.2 | 163.2 | 149.8 |
| 1 Worker, rendu compris | 634.8 | 63.4 | 267.7 | 3.6 | 44.1 | 44.9 |
| 2 Workers, rendu compris | 632.5 | 65.7 | 187.0 | 3.7 | 46.0 | 44.9 |

Le traitement principal correspond au temps observé pour le décodage, le stockage des coordonnées et le rendu. L'échange de données inclut le temps d'attente d'exécution et couvre l'aller-retour depuis la préparation de l'envoi jusqu'à la réception. Ces mesures sont cumulatives par tuile, comme les opérations se déroulent en parallèle, la somme ne correspond pas au temps total requis. Les copies transmises au Worker étaient de 6 tuiles totalisant 1 987 898 octets, et les séries de coordonnées retournées ont fait 11,498,136 octets. En déplaçant uniquement le décodage, le transfert d'attributs et autres éléments devient lourd, en déplaçant jusqu'au rendu, cette charge diminue.

La valeur maximale du tas JavaScript observée depuis le thread principal. Afin d'évaluer la charge incluant les Worker, nous avons réexécuté les tests dans l'ordre inverse avec 4 configurations. Sur Linux, nous avons lu l'utilisation de la mémoire pour chaque processus de rendu de Chrome via `/proc` avec un intervalle de 80 millisecondes, en sélectionnant le processus ayant la plus grande quantité de mémoire anonyme résidente (RssAnon). Le tableau suivant présente la valeur maximale de la mémoire résidente totale de ce processus (VmHWM) et la valeur maximale de RssAnon observée. L'unité est 1 MiB, soit 1 048 576 octets.

| Répartition | Temps requis pour 6 images | Mémoire résidente maximale (MiB) | Mémoire anonyme maximale (MiB) |
| --- | ---: | ---: | ---: |
| Découpage dans le thread principal | 241.9 | 397.5 | 276.5 |
| 1 Worker, décodage seul | 306.5 | 511.3 | 391.1 |
| 1 Worker, rendu compris | 269.2 | 368.6 | 249.7 |
| 2 Workers, rendu compris | 157.4 | 470.4 | 337.6 |

L'utilisation de deux Workers au lieu d'un pour le rendu a réduit le temps nécessaire pour 6 images, mais la mémoire vive résidente maximale a augmenté d'environ 102 MiB. Le processus inclut les traitements côté navigateur, mais pas la mémoire GPU des processus séparés. Les valeurs mesurées correspondent à un processus par configuration, la consommation exclusive des Workers ne peut être isolée.

Nous avons ensuite testé le panoramique sur la carte avec les 4 mêmes configurations, avant la modification du placement des étiquettes. Pour chacune des 3 premières, nous avons fait 3 essais normaux et 3 avec une action supplémentaire. Avec 2 Workers de rendu, nous en avons fait 9 et 6 respectivement.

| Répartition | Affichage initial | Action supplémentaire | Toutes les tuiles | Affichage terminé | Intervalle maximal | Envoi et réception |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Découpage dans le thread principal | 2,323.9 | 64.6 | 979.2 | 1,279.2 | 60 | 0.0 |
| 1 Worker, décodage seul | 2,197.3 | 63.5 | 939.0 | 1,199.0 | 60 | 430.1 |
| 1 Worker, rendu compris | 1,882.5 | 50.3 | 738.7 | 1,018.7 | 60 | 100.4 |
| 2 Workers, rendu compris | 1,562.1 | 85.9 | 639.1 | 898.5 | 80 | 121.8 |

Définir par défaut deux Workers pour un assemblage rapide de la carte, les retards lors des opérations supplémentaires ayant été traités dans l'étape suivante. Vous pouvez spécifier `workerCount: 1` ou `workerCount: 0` dans [la configuration de la source MVT](sources-and-layers.md). Si la valeur est 0 ou si les Workers ne peuvent pas être démarrés, le traitement est divisé et exécuté sur le thread principal.

### Images et étiquettes utilisées pendant le déplacement

Même avec deux Workers, le premier frame nécessitait 1 à 2 millisecondes pour le choix des tuiles, 20 à 33 millisecondes pour la disposition des étiquettes et 5 à 37 millisecondes pour la préparation du texte. Pendant le déplacement, nous ne conservons que les noms déjà visibles et les noms de lieux principaux ou de gares, en recalculant leur position en fonction du point de vue actuel. Dans la version finale, après avoir enregistré deux essais détaillés, le premier placement est passé à 1 à 2 millisecondes et la préparation du texte à 1 à 6 millisecondes. Après l'arrêt du mouvement, nous évaluons tous les candidats avant de notifier `idle`. Ce traitement a par exemple nécessité 42 millisecondes pour le placement et 40 millisecondes pour la préparation du texte à la fin de la rotation, restant ainsi une cause majeure de longs interruptions.

De plus, lors de la mesure des entrées continues, la médiane entre l'entrée du panoramique et l'affichage était de 95,7 ms. Grâce à un prototype qui retardait le rendu détaillé des zones couvertes par des images existantes, nous avons réussi à réduire ce temps à 57,7 ms, par conséquent, si une image est présente au centre de la tuile reçue pendant la manipulation du pointeur, nous avons décidé d'attendre 80 ms depuis la dernière entrée. Pour permettre de reprendre le traitement même après un long déplacement panoramique, nous avons fixé une limite de 300 ms pour le délai d'attente unique. Les rendus nécessaires à d'autres vues et les zones sans image ne sont pas retardés.

### Bâtiments visibles d’un seul côté après un zoom arrière

Dans l'enregistrement après affichage, il y avait des bâtiments du côté de la ville de Kiyosu en bas à gauche, et des sections sans bâtiments du côté de Yada et Kachigawa en bas à droite. En projetant les coordonnées (130, 540) et (670, 540) sur la surface terrestre en prenant le coin supérieur gauche de 800×600 pixels comme origine, la distance depuis la caméra est d'environ 17,95 km pour les deux.

À partir du niveau de zoom 13, ce diffuseur enregistre les contours des bâtiments. Pour la coordonnée de gauche, `13/7209/3239` a été sélectionné, et pour celle de droite, `12/3606/1619`. Il y avait également 1 221 contours pour `13/7212/3239` du côté droit. Le nombre de contours inclut également les trous dans les bâtiments, ce qui le différencie du nombre de toits.

Lors de la détermination du niveau de zoom des tuiles, nous tenions compte de l'erreur latérale, y compris la distance entre la caméra et la tuile. Même si la profondeur dans la direction de la vue était identique, les conditions pour qu'un seul côté bascule vers une image plus grossière étaient remplies en fonction de la relation de position entre la bordure de la tuile et l'emplacement de la caméra.

Dans le [traitement de sélection des tuiles](../../globe-map/native/raster.c), la position de la tuile est projetée sur un plan vertical aligné avec l'inclinaison de la caméra pour calculer la distance, éliminant ainsi l'erreur latérale. La distance vers l'horizon est conservée, permettant ainsi d'utiliser des images plus grossières pour les paysages lointains. Des tests de régression [ont été réalisés](../../globe-map/tests/mvt-viewport.test.ts) dans 8 directions en variant l'orientation par pas de 45 degrés. Après le zoom arrière, les zones avant gauche, centrale et droite sont toutes passées au niveau 13, tandis que des tuiles plus grossières ont été sélectionnées pour les paysages lointains.

Le tableau compare les résultats avant (`2caf658`) et après (`dab4c17`) cette correction. Les chiffres de la troisième étape en début de rapport en tiennent déjà compte.

| Opération | Nouvelles tuiles vers la vue (nombre) | Volume reçu (Mo) | Toutes les tuiles | Affichage terminé | Intervalle maximal | Action supplémentaire |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Zoom arrière | 27 → 30 | 3.97 → 4.12 | 578.7 → 618.8 | 818.7 → 859.1 | 80 → 80 | 29.1 → 34.0 |
| Panoramique | 14 → 14 | 4.31 → 4.31 | 518.7 → 518.7 | 778.7 → 778.7 | 80 → 80 | 48.2 → 30.5 |
| Rotation | 10 → 10 | 4.47 → 4.47 | 578.7 → 598.7 | 798.5 → 819.0 | 100 → 120 | 28.6 → 34.3 |

Lors du dézoom, le nombre d'images vers la vue augmente de 3 et le temps d'affichage complet retarde de 40,4 ms. L'effet prioritaire est de maintenir les bâtiments des rues situés à la même distance dans la vue. Lors du déplacement panoramique et de la rotation, le nombre de tuiles vers la vue et le volume reçu ne changent pas, on ne peut donc pas attribuer toutes les différences entre les essais uniquement à cette correction.

## Opérations successives et retour au point d'origine

[Programme de mesure](../../globe-map/tests/manual/measure-mvt.ts) ouvert dans Chrome via Playwright MCP, nous envoyons 40 entrées toutes les 12 millisecondes. Sans attendre le rendu suivant, nous avançons de 28 étapes puis reculons de 12. Le zoom continu utilise la molette, le panoramique le glissement de souris et la rotation le glissement avec la touche Shift. L'interpolation de la vue est désactivée et chaque opération a été répétée 3 fois.

Les valeurs ci-dessous représentent le temps écoulé entre l'heure de l'événement d'entrée, la réception par l'application, l'envoi des commandes de rendu et l'affichage dans le navigateur. Chaque colonne indique la médiane / P95 / valeur maximale pour l'ensemble des événements reçus. Sur les 120 envois, le nombre réellement arrivé du navigateur est indiqué dans « reçu », et parmi ceux-ci, le nombre regroupé avec d'autres entrées ayant le même rendu est indiqué dans « nombre regroupé ». Aucune donnée manquante n'a été observée pour les heures d'affichage des entrées reçues.

| Opération | Conditions | Réception | Nombre regroupé | Jusqu'à la réception | Jusqu'à l'envoi | Jusqu'à l'affichage |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Zoom | Avant modification | 75 | 19 | 77.6 / 297.7 / 349.5 | 96.6 / 307.9 / 353.5 | 138.2 / 402.3 / 414.2 |
| Zoom | Après modification | 113 | 45 | 29.6 / 48.7 / 103.5 | 41.6 / 66.8 / 108.2 | 75.3 / 113.2 / 143.2 |
| Panoramique | Avant modification | 52 | 6 | 8.1 / 21.7 / 64.1 | 20.8 / 55.8 / 71.3 | 63.2 / 110.2 / 138.3 |
| Panoramique | Après modification | 87 | 18 | 8.3 / 14.1 / 14.5 | 15.3 / 32.9 / 47.7 | 48.3 / 76.2 / 93.3 |
| Rotation | Avant modification | 57 | 11 | 8.2 / 21.2 / 40.0 | 27.0 / 81.1 / 87.0 | 99.3 / 165.3 / 188.2 |
| Rotation | Après modification | 85 | 24 | 9.2 / 14.2 / 24.6 | 17.1 / 47.7 / 71.5 | 84.3 / 137.2 / 149.2 |

Lors de la manipulation de la roue, le nombre d'entrées regroupées par le navigateur diffère même pour la même séquence d'instructions. Juste avant le retour au point d'origine après une opération de zoom, le nombre de nouvelles tuiles était de 16 avant la modification et de 24 après. Les résultats lorsque la destination est fixée sont indiqués dans « Résultats par opération ».

Avant de corriger l'affichage des bâtiments à gauche et à droite, une nouvelle mesure de l'état avant modification a été effectuée : la médiane du temps d'affichage était de 196,2 ms pour le zoom, de 56,3 ms pour le panoramique et de 88,2 ms pour la rotation. Le P95 du panoramique était de 113,2 ms lors de la remesure et de 76,2 ms dans la version finale. Le nombre d'essais étant faible, des différences dues aux conditions d'exécution peuvent également influencer la médiane de la rotation, par exemple.

Après avoir retourné au point d'origine et modifié l'orientation de seulement 0.05 degrés, le nombre de requêtes de nouvelles tuiles pour cette petite rotation est de 0. Voici les médianes entre chaque instruction et l'affichage.

| Opération précédente | Retour au point d'origine (avant → après) | Petite rotation (avant → après) |
| --- | ---: | ---: |
| Zoom | 136.5 → 117.5 | 80.1 → 90.4 |
| Panoramique | 113.2 → 106.9 | 81.1 → 88.9 |
| Rotation | 97.1 → 98.7 | 73.4 → 69.9 |

Avec une petite rotation utilisant uniquement le cache, il y a un retard d'environ 8 à 10 millisecondes après le zoom et après le déplacement panoramique. Ces essais ne nécessitent pas le rendu de nouvelles tuiles, donc une réduction du temps de traitement par Worker n'est pas attendue.

## Vérification de la qualité d'image et du fonctionnement

En plus des mesures de temps, nous avons réalisé une vidéo des trois opérations courantes. Nous définissons une couleur visible sur la surface avant le chargement, détectons les frames où la surface est exposée pendant le déplacement, et les frames où le point de départ réapparaît sur l'écran entier. À l'origine, la surface devenait visible lors du zoom arrière et de la rotation. Après l'affichage de la première carte, nous recouvrons immédiatement la zone nouvellement entrée dans l'écran avec une image locale, et conservons un effet de fondu pour le passage vers des images détaillées.

Après la mise en œuvre, les états intermédiaires ont été vérifiés lors du zoom arrière (10), du panoramique (9) et de la rotation (7), sans détecter d'exposition de la surface terrestre ni de réapparition de l'écran d'accueil. Lors d'un grand panoramique, dans les sections où seule une image grossière est disponible, la carte semble temporairement presque monochrome, les détails tels que les routes et les noms apparaissant ensuite. La dernière image a été réduite à 80×60 pixels et comparée aux enregistrements précédents, la moyenne des différences absolues de chaque composante RGB, dans la plage 0–255, était respectivement de 3.00, 0.72 et 0.71. Lors du zoom arrière, la présence de bâtiments sur le côté droit a été confirmée par observation visuelle. Les enregistrements sont également affectés par les effets de la compression.

Avec Playwright MCP, nous avons manipulé `examples/osm` et `examples/many-icons` pour vérifier le changement de carte, le zoom, le déplacement et le suivi des icônes. Nous testons également les résultats de rendu selon la présence d'un Worker, la sélection des noms de routes et des bâtiments, l'interruption du traitement, l'inversion de l'ordre de fin d'exécution, les erreurs au démarrage et pendant l'exécution, ainsi que le partage et la libération dans plusieurs vues.

Nous avons exécuté `npm run check` ainsi que `npm test -- --reporter=verbose` incluant la construction et l'analyse statique C. Lors de l'exécution finale, 4,351 tests ont réussi, 5 ont été sautés et aucun n'a échoué. Les tests sautés concernent la lecture de vidéos externes, trois tests liés à la superposition de rasters et une comparaison de performances du relief. Lors du test d'installation du paquet distribué dans une autre application, l'exécution initiale n'a pas permis d'obtenir le résultat d'initialisation de la carte. Les exécutions isolées et l'exécution finale ont réussi, la cause de l'échec initial n'a pas pu être identifiée.

## Méthode de reproduction

Préparez un arbre de travail précompilé et exécutez-le à la racine du dépôt. Les mesures normales sont un fondu de 300 ms et une interpolation de la vue de 180 ms. En fonction de l'implémentation à comparer, remplacez le `globe-map` final par le répertoire de package cible et séparez les destinations de sortie avec `MVT_RUN`. Les résultats sont sauvegardés sous `artifacts/mvt-perf/`.

```sh
export MVT_SERVER_URL=http://baseserver2.kekyo.work:8081/osm
driver=globe-map/tests/manual/measure-mvt.ts

MVT_TRIALS=9 MVT_RUN=move node "$driver" transition city globe-map 300 180
MVT_TRIALS=6 MVT_FOLLOWUP=1 MVT_RUN=follow node "$driver" transition city globe-map 300 0
MVT_TRIALS=3 MVT_GESTURES=1 MVT_RUN=inputs node "$driver" transition city globe-map 300 0
MVT_TRIALS=1 MVT_VIDEO=1 MVT_RUN=video node "$driver" transition city globe-map 300 180

MVT_RECORD=1 MVT_TRIALS=10 MVT_RUN=tiles node "$driver" tile city globe-map
for count in 0 decode 1 2
do
  MVT_WORKERS=$count MVT_TRIALS=10 MVT_RUN=tile-$count node "$driver" tile city globe-map
  MVT_WORKERS=$count MVT_TRIALS=3 MVT_RUN=map-$count node "$driver" transition city globe-map 300 180
  MVT_WORKERS=$count MVT_TRIALS=3 MVT_FOLLOWUP=1 MVT_RUN=extra-$count node "$driver" transition city globe-map 300 0
done
```

`MVT_RECORD=1` récupère une fois les tuiles non disponibles localement. `MVT_WORKERS=decode` est dédié aux mesures. Pour enregistrer séparément les détails du traitement, ajoutez `MVT_DISPLAY_TRACE=1`. Lors d'un déplacement normal, les mesures sur 6 frames sans spécifier de Worker permettent d'analyser la répartition du temps par frame et le nombre d'appels par couche.
