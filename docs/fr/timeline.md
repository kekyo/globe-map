# Utiliser la chronologie (fonction expérimentale)

> Cette fonctionnalité est encore expérimentale. L'API peut être modifiée sans préavis.

La timeline permet de suivre la position la plus récente d'un point ou de rejouer des déplacements en sélectionnant des moments passés. Le fournisseur gère la recherche, l'affichage et les notifications de modification de l'historique. Même si l'emplacement de stockage de l'historique est changé, les opérations de lecture depuis l'application restent identiques.

## Choisir l'emplacement de stockage de l'historique

Même si le `GlobeData` pour la gestion des données géographiques est partagé, le `PointView` pour la gestion de l'affichage des points est indépendant pour chaque carte. En ouvrant le même historique sur deux cartes, l'une peut suivre la position la plus récente tandis que l'autre peut examiner des observations passées.

```text
Affichage par carte PointTimelineDisplay
└─ Opérations communes aux fournisseurs PointTimelineProvider
   ├─ Implémentation en mémoire intégrée
   ├─ Adaptateur standard
   │  └─ Passer des enregistrements externes avec TypeScript PointTimelineSource
   └─ Fournisseur externe qui implémente également le traitement d'affichage
```

| Lieu et méthode pour enregistrer les observations | Implémentation choisie |
| --- | --- |
| L'application enregistre collectivement les observations locales | Historique en mémoire `PointHistory` déjà validé |
| L'application enregistre les observations tout en les recevant | Historique en mémoire `PointLiveHistory` en cours de réception |
| Le serveur enregistre les données de manière autonome, et l'application n'en récupère que la quantité nécessaire à l'affichage | `PointTimelineSource` et adaptateur standard |
| Décode et interpolation effectués de manière autonome selon le format de diffusion | Fournisseurs externes implémentant directement `PointTimelineProvider` |

L'implémentation intégrée évalue l'historique sur la mémoire WebAssembly (WASM). Si les données externes peuvent être passées sous forme de valeurs TypeScript, la gestion du transfert et de la libération vers WASM peut être déléguée à l'adaptateur standard. L'application n'a pas besoin de savoir quand le fournisseur externe enregistre les observations.

[Démo de la timeline](../../examples/timeline/) est lancée en exécutant `npm run dev --workspace=examples/timeline` au niveau racine du dépôt. La carte de gauche affiche la position la plus récente, tandis que la carte de droite affiche la position de lecture. Les sources externes fonctionnent via un serveur simulé exécuté dans un Web Worker du navigateur.

## Afficher la position à un moment donné

Utilise la carte créée avec [Placer un marqueur sur un point](./points-and-icons.md#placer-un-marqueur-sur-un-point) et la source `points`. Veuillez spécifier la date et l'heure en temps Unix UTC (Temps universel coordonné) en millisecondes. Tout d'abord, nous créons l'historique d'un point qui était à 16° ouest à midi, puis à 16° est 10 secondes plus tard.

```ts
const startUtc = Date.UTC(2026, 0, 1, 12);
const endUtc = startUtc + 10_000;
const observations = [-16, 16].map((lng, index) => ({
  kind: 'sample' as const, id: 'vehicle', utcTimeMs: startUtc + index * 10_000,
  endUtcTimeMs: null, segment: 'trip',
  point: { id: 'vehicle', lng, lat: 0, z: 0, attributes: {} },
}));
const track = data.createPointHistory(observations);
const pointView = map.getPointView(points);
const options = { interpolation: { maxGapMs: 10_000 } };
let display = pointView.createTimelineDisplay(track, options);
const showTime = (utcTimeMs: number) => display.seek(utcTimeMs);

const slider = document.createElement('input');
slider.type = 'range';
slider.min = '0';
slider.max = '10000';
slider.step = '1';
slider.value = '5000';
slider.setAttribute('aria-label', 'Temps écoulé depuis le début (en millisecondes)');
slider.oninput = () => showTime(startUtc + Number(slider.value));
canvas.after(slider);
showTime(startUtc + Number(slider.value));
```

La première visualisation est à 12h00m05s. La flèche apparaît à la longitude 0° et se déplace vers la gauche ou la droite en faisant glisser le curseur. `maxGapMs` est la limite supérieure de l'intervalle d'observation que l'application autorise pour l'interpolation. Dans cet exemple, cela relie deux observations appartenant à la même section `'trip'`. Dans un échantillon normal, l'omission de l'interpolation affiche la valeur de l'observation précédente.

Lors de la lecture de fichiers divisés, commencez l'importation avec `data.beginPointHistory()` et passez chaque partie à `append()`. `finish()` retourne l'historique finalisé.

## Basculer vers un historique externe avec le même curseur

Exemple retournant asynchronément les deux entrées précédentes à la place du fournisseur de diffusion. Implémentation de la recherche horaire et de la lecture, passées à l'adaptateur standard via `data.createPointTimelineProvider()`. La position la plus récente utilise une liste d'emplacements évaluées, tandis que l'affichage du passé utilise les enregistrements d'observation incluant les positions avant et après la position de lecture.

```ts
import type { PointTimelineSource } from 'globe-map';

const source: PointTimelineSource = {
  getRange: async () => ({ startUtcTimeMs: startUtc, endUtcTimeMs: endUtc }),
  getLatestTime: async () => endUtc,
  getAdjacentRecordTime: async (time, direction) => {
    const times = [startUtc, endUtc];
    return direction === 'next'
      ? times.find(t => t > time) ?? null
      : times.reverse().find(t => t < time) ?? null;
  },
  read: async ({ time, interest }, signal) => {
    signal.throwIfAborted();
    if (time === null) {
      return {
        kind: 'snapshot', utcTimeMs: endUtc, status: 'ready',
        rows: [{
          point: observations[1].point,
          record: { id: 'vehicle', lifetime: 1,
            observedUtcTimeMs: endUtc, interpolation: null },
        }],
      };
    }
    if (time < startUtc || time > endUtc || interest.time.kind !== 'range') {
      return { kind: 'snapshot', utcTimeMs: time, status: 'out-of-range', rows: [] };
    }
    return {
      kind: 'window', clock: 'event', generation: 1, records: observations,
      range: {
        startUtcTimeMs: Math.max(startUtc, interest.time.startUtcTimeMs),
        endUtcTimeMs: Math.min(endUtc, interest.time.endUtcTimeMs),
      },
    };
  },
};
const remote = data.createPointTimelineProvider(source, { windowMs: 10_000 });
display.release();
display = pointView.createTimelineDisplay(remote, options);
display.subscribe(state => {
  console.log(state.status, state.requestedTime, state.displayedTime);
  if (state.status === 'error') console.error(state.error);
});
showTime(startUtc + Number(slider.value));
```

Le curseur désigne la même heure et les flèches apparaissent à la même position une fois l'acquisition terminée. Ce qui change est l'historique utilisé pour l'affichage. Le processus de copie des enregistrements entre les destinations de stockage n'est pas inclus. L'appel de `display.followLatest()` suit la valeur la plus récente de l'historique. Déplacer le curseur revient à l'affichage de l'heure spécifiée.

`seek()` retourne l'état en place. L'évaluation est également terminée en place pour l'historique en mémoire et les intervalles déjà récupérés. Pour recevoir la terminaison lorsque la récupération nécessite une action externe, veuillez utiliser `subscribe()`. L'appel de la fonction de valeur de retour arrête les notifications.

| État | Manipulation de l'écran et de l'application |
| --- | --- |
| `ready` | L'affichage est confirmé. `count` est le nombre d'entités géographiques, `expiredCount` est le nombre d'éléments expirés. Vous pouvez vérifier les coordonnées, l'altitude, l'heure d'observation originale et les heures des deux extrémités utilisées pour l'interpolation via `getSelected(id)`. |
| `pending` | Pendant la récupération, l'affichage précédent est conservé. `requestedTime` correspond à l'heure demandée et est `null` en mode suivi le plus récent. `displayedTime` est l'heure actuellement affichée. |
| `empty` | Aucun point ne correspond aux critères spécifiés. |
| `gap` | Des données manquent dans l'enregistrement. L'interpolation ne traverse pas les lacunes. |
| `out-of-range` | L'heure spécifiée se situe en dehors de la plage d'enregistrement. |
| `error` | L'affichage précédent est conservé en raison d'une échec de récupération ou de validation. Vous pouvez vérifier `error` et réessayer avec `refresh()`. |

## Bouton de lecture et graduations de l'axe temporel

`createTimelineCalculation()` calcule la position de lecture. En appuyant sur le bouton, la lecture se lance à deux fois la vitesse depuis la position actuelle jusqu'à l'observation finale, en appuyant à nouveau, la lecture repart depuis le début. La demande de frames et la mise à jour du curseur sont du ressort de l'application. Dans cet exemple, lors de la récupération, les sauts suivants ne sont pas superposés, et une fois la récupération terminée, la position avance vers la position correspondant au temps écoulé.

```ts
import { createTimelineCalculation, createTimelineMarksCalculation } from 'globe-map';

const playback = createTimelineCalculation(data.heightGrids);
const play = document.createElement('button');
play.textContent = 'Lire à vitesse double';
slider.after(play);
let frame = 0;
play.onclick = () => {
  cancelAnimationFrame(frame);
  const anchor = playback.start(startUtc, endUtc, startUtc + Number(slider.value));
  let clock: number | undefined;
  const tick = (now: number) => {
    clock ??= now;
    const { status } = display.getState();
    if (status === 'error') return;
    if (status !== 'pending') {
      const next = playback.advance(anchor.utcTimeMs, clock, now, 2, endUtc);
      slider.value = String(next.utcTimeMs - startUtc);
      showTime(next.utcTimeMs);
      if (!next.playing) return;
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
};
slider.addEventListener('input', () => cancelAnimationFrame(frame));
window.addEventListener('pagehide', () => cancelAnimationFrame(frame));

const marks = createTimelineMarksCalculation(data.heightGrids);
marks.prepare(startUtc, endUtc, 360, [
  { value: startUtc, label: '12:00:00' },
  { value: endUtc, label: '12:00:10' },
], 'Sélection');
console.table(marks.layout(startUtc + 5000));
marks.release();
```

Dans l'exemple des graduations, des étiquettes sont placées aux deux extrémités et à l'instant de sélection sur une axe temporel de 360 pixels CSS de largeur. La valeur de retour de `layout()` est l'instant, la largeur et la disposition de chaque étiquette. Le texte des étiquettes et leur rendu sont déterminés par l'application.

## Recherche des instants d'enregistrement précédents et suivants

Si vous recherchez la position à partir de 5 secondes, le curseur avance jusqu'à 10 secondes pour la deuxième observation. Comme la recherche externe peut prendre du temps, nous recevons le résultat avec `await`.

```ts
const nextTime = await display.getAdjacentRecordTime(startUtc + 5000, 'next');
if (nextTime !== null) {
  slider.value = String(nextTime - startUtc);
  showTime(nextTime);
}
```

La direction de recherche peut être choisie entre `'previous'` et `'next'`. Les enregistrements correspondant à l'heure spécifiée sont ignorés, et `null` est retourné lorsque les candidats s'épuisent. `getRange()` indique la plage globale de l'historique conservé, tandis que `getLatestTime()` indique l'heure d'observation la plus récente. Si la durée de validité de l'observation est postérieure au dernier enregistrement, les extrémités des deux diffèrent.

Pour rechercher plusieurs destinations de stockage ensemble, passez les vues de chaque carte à `combinePointTimelines([left, right])`. Il est possible de déterminer l'heure la plus récente, les heures d'enregistrement avant et après, ainsi que la plage couvrant l'ensemble, à partir des candidats de chaque historique. Seules les extrémités de la plage ne permettent pas de détecter les lacunes dans l'enregistrement ou les intervalles communs à tous les historiques.

Pour consulter à la fois l'historique en mémoire et les prévisions de diffusion, utilisez `data.createRecordTimeQuery()`. Passez à `data.createRecordTimeSchedule()` une liste de dates et heures ou des valeurs de début, fin et intervalle, puis recherchez conjointement avec l'historique en retournant `{ kind: 'schedule', schedule }`. `range` désigne la plage d'enregistrement, `latestTime` l'heure la plus récente, `resolveRange` la plage d'affichage incluant l'heure sélectionnée, et `coverageBins` l'opération consistant à examiner la distribution des enregistrements découpés par intervalle défini. Une fois terminé, appelez `release()` pour la recherche et les prévisions de diffusion. [Recherche de l'heure d'enregistrement](../../globe-map/src/record-time-types.ts)

## Examiner les observations reçues ultérieurement

`receivedUtcTimeMs` indique l’heure de réception et `eventUtcTimeMs` l’heure de l’observation. Avec `clock: 'event'`, vous pouvez consulter les observations à l’heure où elles ont été effectuées, même si elles arrivent en retard. Dans l’exemple, l’observation faite à 5 secondes arrive à 11 secondes. Créer un nouvel affichage de la chronologie ferme automatiquement l’affichage précédent de la même vue.

```ts
cancelAnimationFrame(frame);
const budget = data.createPointLiveHistoryBudget(1024 * 1024);
const live = data.createPointLiveHistory({ clock: 'event', retentionMs: 60_000 }, budget);
const receive = (eventMs: number, receiptMs: number, lng: number) => {
  live.accept({
    eventUtcTimeMs: startUtc + eventMs, receivedUtcTimeMs: startUtc + receiptMs,
    points: [{ id: 'vehicle', lng, lat: 0, z: 0, attributes: {},
      observedUtcTimeMs: startUtc + eventMs }],
  });
};
receive(0, 0, -16);
receive(10_000, 10_000, 16);
display = pointView.createTimelineDisplay(live, options);
display.seek(startUtc + 2500);
console.log(display.getSelected('vehicle')?.point.lng);
receive(5000, 11_000, -3);
console.log(display.getSelected('vehicle')?.point.lng);
console.log(await display.getAdjacentRecordTime(startUtc + 2500, 'next'));
display.followLatest();
```

À 2,5 secondes, la longitude passe de 8° Ouest à 9,5° Ouest, et la prochaine enregistrement change de 10 secondes à 5 secondes. La dernière observation reste à 10 secondes. Lorsqu'une notification d'ajout ou de correction d'enregistrement est reçue, l'affichage à l'heure spécifiée est réévalué à la même heure. Pendant le suivi du dernier état, la dernière valeur est relue.

Pour figurer les résultats d'observation affichés, appelez `display.pin()` après la fin de l'acquisition. Si une notification de modification arrive pendant la fixation, `display.getState().stale` devient `true`. Pour refléter les modifications, débloquez la fixation avec `display.unpin()`.

`accept()` accepte tous les points à l'instant donné. Si seules les différences d'ajout, de mise à jour et de suppression arrivent, utilisez `acceptBatch()`. Vous pouvez choisir la durée de conservation et la limite de mémoire dans l'application. Si vous recherchez par heure de réception, spécifiez `clock: 'arrival'`. Même lorsque l'enregistrement est arrêté, les valeurs les plus récentes peuvent changer.

### Terminer la lecture

`pointView.followSource()` ferme l'affichage de l'historique et retourne la carte à la source `points` originale. Pour fermer uniquement l'affichage, utilisez `display.release()`. Les deux méthodes terminent l'abonnement à cet affichage et l'obtention des données en cours. Libérez les historiques partagés uniquement après que le dernier utilisateur ait terminé son utilisation.

```ts
cancelAnimationFrame(frame);
play.remove();
slider.remove();
pointView.followSource();
playback.release();
track.release();
live.release();
budget.release();
```

## Créer un fournisseur externe en TypeScript

### Se connecter au diffuseur

À partir de maintenant, voici un exemple indépendant utilisant le [client de communication du démo](../../examples/timeline/providers/server-client.ts). Placez la fonction suivante dans `examples/timeline/providers/source.ts`. Si vous utilisez votre propre source, remplacez les cibles de connexion de chaque méthode. Passez un `signal` au traitement de communication pour pouvoir annuler l'acquisition lorsqu'elle n'est plus nécessaire.

```ts
import type { PointTimelineSource } from 'globe-map';
import type { DemoServerClient } from './server-client.ts';

export const createSource = (client: DemoServerClient): PointTimelineSource => ({
  getRange: async signal => await client.getRange(signal),
  getLatestTime: async signal => await client.getLatestTime(signal),
  getAdjacentRecordTime: async (time, direction, signal) =>
    await client.getAdjacentRecordTime(time, direction, signal),
  read: async (request, signal) => await client.read(request, signal),
});
```

Connectez-vous ainsi depuis une application disposant d'une carte et d'une source de points. Le début de l'intervalle pour tester le retard dans le démo est de 0 milliseconde. En alignant la vue sur les environs de la gare de Nagoya, vous pouvez vérifier la position au moment 2,5 secondes.

```ts
import { createClient } from './providers/server-client.ts';
import { createSource } from './providers/source.ts';

const client = createClient();
const reader = createSource(client);
const provider = data.createPointTimelineProvider(reader, {
  windowMs: 10_000, maxBytes: 1024 * 1024,
});
const past = map.getPointView(points).createTimelineDisplay(provider, {
  interpolation: { maxGapMs: 10_000 },
});
past.seek(2500);
```

### Choisir le format des résultats de lecture

`read()` retourne l'une des valeurs suivantes pour une seule requête. Si `request.time` est `null`, il s'agit du suivi le plus récent. `request.interest` concerne la zone et la plage horaires, tandis que `request.options` définit les conditions d'affichage telles que l'interpolation et la durée de validité.

| Format | Ce que le fournisseur de données retourne | Options dans la démo |
| --- | --- | --- |
| `PointTimelineSnapshot` | Tous les points et informations d'observation évalués pour l'heure spécifiée et la zone cible. Chaque ID est inclus une seule fois. | External / Snapshot |
| `PointTimelineWindow` | Enregistrements d'observation permettant de reconstruire un intervalle continu incluant l'heure spécifiée. L'adaptateur standard effectue l'interpolation via WASM. | External / Window |

Lors du retour de la liste des points, l'interpolation et l'expiration sont déterminées par le fournisseur de données. Même pour des résultats sans points, distinguez `empty`, `gap` et `out-of-range`. En cas d'échec de communication, lancez une exception.

La lecture en continu convient mieux à l'acquisition par intervalles. `windowMs` est la plage temporelle de prélecture centrée sur la position de lecture. Les intervalles retournés doivent rester dans la plage demandée et être délimités aux changements de génération de reprise d'enregistrement (`generation`) ou de référence horaire (`clock`), ainsi qu'aux lacunes dans l'enregistrement. Pour le suivi en temps réel, retournez la liste des points.

Pour les points présents au début de l’intervalle, incluez l’observation immédiatement antérieure ainsi que les points sans horodatage. Conservez les suppressions dans l’intervalle, l’ordre des observations simultanées et la première observation après l’intervalle nécessaire à l’interpolation finale. Si un point a été supprimé puis réinscrit, indiquez dans `lifetimes` le numéro de l’inscription à laquelle correspond la première observation transmise. Par défaut, la numérotation commence à 1. Conservez le `segment` qui marque la continuité du déplacement, la date d’expiration, l’heure d’émission et la méthode d’interpolation d’origine.

L'adaptateur standard conserve une seule tranche par vue. Si l'historique dépasse la limite `maxBytes`, cette tranche est libérée après l'affichage. Vous pouvez vérifier le nombre de requêtes, le nombre de réutilisations, la quantité conservée et la capacité totale de la mémoire WASM via `past.getCacheStats()`.

### Ajouter une notification de mise à jour

Après avoir créé le `reader` de l'exemple de connexion, ajoutez le code suivant et passez `updating` en premier argument à `createPointTimelineProvider()`. La [mise en œuvre du démo](../../examples/timeline/providers/demo-source.ts) suit également cette méthode pour recevoir les notifications.

```ts
import type { PointTimelineSource } from 'globe-map';

const updating: PointTimelineSource = {
  ...reader,
  subscribe: (interest, listener) => client.subscribe(interest, listener),
  subscribeIndex: listener => client.subscribeIndex(listener),
};
```

`subscribe()` commence l'abonnement avant la première lecture. Le diffuseur doit appeler `listener()` après que les enregistrements modifiés soient disponibles. Vous pouvez modifier les conditions d'abonnement via la valeur de retour `setInterest()` et désabonner avec `release()`. Même lors de la réconnexion, les notifications permettent de capturer les modifications survenues pendant la déconnexion. Pour les diffuseurs sans notifications, l'application peut appeler `past.refresh()`.

Si seule l'heure la plus récente ou la plage d'enregistrement change hors de la carte, vous pouvez notifier les modifications des résultats de recherche via n'importe quel `subscribeIndex()`. L'application peut souscrire uniquement à cette notification via `past.subscribeIndex?.(listener)`.

### Sélectionner les mises à jour qui concernent la carte

Une tuile est une portion rectangulaire de la surface terrestre délimitée par des parallèles et des méridiens. `getTimelineTiles()` tient compte de l’inclinaison et de la rotation de la vue pour sélectionner les tuiles qui couvrent la surface visible avec une marge. Ajoutez le code suivant après avoir créé `past` dans l’exemple de connexion.

```ts
import { getTimelineTiles } from 'globe-map';

import { flightId } from './server/simulator.ts';

const updateArea = () => {
  const tiles = getTimelineTiles(map, { maxTiles: 64 });
  past.setInterest({ tiles, trackedIds: [flightId] });
};
updateArea();
const offView = map.on('viewchange', updateArea);
const offIdle = map.on('idle', updateArea);
```

Les aéronefs visibles au-delà de l'horizon sont suivis en spécifiant leurs ID dans `trackedIds`. Si vous ne pouvez pas restreindre la zone de manière sûre, vous pouvez souscrire à la couverture mondiale par défaut. Lorsqu'une zone est modifiée, une nouvelle liste est récupérée, ce qui fait apparaître également les points immobiles.

Le serveur envoie des notifications pour les modifications affectant les tuiles et les intervalles de temps en cours de souscription. Les notifications concernent également les cas où un point quitte la zone ou où une trajectoire traverse la zone même si ses extrémités sont en dehors. Pour les corrections ou suppressions, la trajectoire est vérifiée avant et après la modification. [Exemple de choix de destinataire](../../examples/timeline/server/subscriptions.ts)

Pour arrêter la surveillance de la carte, utilisez `offView()` et `offIdle()` à la fin, puis fermez l'affichage avec `past.release()`. Lorsque l'affichage utilisant un client de communication n'est plus nécessaire, appelez `client.release()`.

### Implémenter le rendu dans le fournisseur

L'[implémentation External / Custom](../../examples/timeline/providers/demo-provider.ts) consiste à implémenter directement `PointTimelineProvider`. Utilisez `createDisplay(target)` pour créer un `PointTimelineRenderer` pour chaque carte, et prenez en charge la recherche horaire, la récupération, l'abonnement, ainsi que la gestion des vérifications et du cache nécessaires.

La méthode `render(request, signal)` transmet une seule fois le résultat à la cible de rendu `target` en utilisant directement la requête reçue. Pour les listes évaluées, utilisez `target.snapshot()`, et pour l'historique validé, utilisez `target.history()`. Pour transmettre un résultat sélectionné depuis l'historique en cours de réception, utilisez `target.latest()` pour la valeur la plus récente et `target.evaluation()` pour une évaluation à un moment donné. [Interface publique](../../globe-map/src/point-timeline-types.ts) · [Affichage de l'historique en cours de réception](../../globe-map/src/point-live-projection-types.ts)

La cible de rendu est possédée par la vue. L'historique et les résultats de sélection sur WASM sont limités à ceux créés avec le même `GlobeData`. La cible de rendu emprunte les résultats uniquement pendant les appels synchrones. Libérez vous-même l'historique et les résultats de sélection temporaires dans `finally`, et terminez les abonnements et les communications en utilisant `release()` du rendu lorsque vous fermez l'affichage.
