# Afficher une carte avec React

Dans une application React, nous importons deux composants depuis `globe-map/react`. `GlobeDataProvider` transmet les données géographiques aux enfants, tandis que `GlobeView` crée un seul canvas pour dessiner ces données. L'exemple de ce chapitre peut être testé en ajoutant la bibliothèque à une application utilisant React et React DOM via `npm install globe-map`.

## Placer la carte sur la page

Ce composant affiche un globe centré sur le Japon. `GlobeDataProvider` fournit les données et `controls` active le déplacement par glissement, la molette et les gestes tactiles. La hauteur se règle en CSS.

```tsx
import { GlobeDataProvider, GlobeView } from 'globe-map/react';

export const MapPanel = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{ view: { lng: 137, lat: 35, z: 12_000_000, bearing: 0 }, antialias: false }}
      style={{ width: '100%', height: 320 }}
      aria-label="Globe terrestre centré sur le Japon"
      controls
    />
  </GlobeDataProvider>
);
```

Omettez `controls` ou passez `false` pour une carte en lecture seule. Avec `controls={true}`, un doigt déplace la carte. Pour faire défiler la page verticalement avec un doigt sur la carte, remplacez `controls` dans l’exemple précédent par cette propriété.

```tsx
controls={{ touch: { mode: 'cooperative', rotate: false } }}
```

Vous pouvez alors déplacer la carte et zoomer à deux doigts. La rotation et l’inclinaison sont désactivées. Passez une fonction à `touch.onTap` pour sélectionner un lieu. `GlobeView` accepte [les mêmes réglages que `attachPointerControls`](./view-and-controls.md#gestes-tactiles).

## Préparer les données et les superposer à la carte

Pour afficher des routes et des noms de lieux, enregistrez le fournisseur de données de carte en tant que « source » et spécifiez la méthode de rendu en tant que « couche » dans la vue. Voici un exemple d'une seule page utilisant des tuiles raster OpenStreetMap. Placez `<div id="root"></div>` dans le HTML de votre application et écrivez le code suivant dans `main.tsx` pour l'exécuter dans le navigateur.

En appelant `useGlobeSession()` en tant que descendant de `GlobeView`, vous pouvez obtenir la carte de cette vue. Les `CreditLinks` de cet exemple souscrivent à `map.observeAttributions()` et mettent à jour les liens et le texte en fonction des attributions des couches affichées. [useSyncExternalStore de React](https://react.dev/reference/react/useSyncExternalStore)

```tsx
import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { createGlobeData, type GlobeMap } from 'globe-map';
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const data = await createGlobeData();
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

const CreditLinks = ({ map }: { map: GlobeMap }) => {
  const { subscribe, getSnapshot } = map.observeAttributions();
  const credits = useSyncExternalStore(subscribe, getSnapshot);
  if (!credits.length) return null;
  return (
    <div style={{ position: 'absolute', right: 0, bottom: 0, background: 'white' }}>
      {credits.map(({ text, url }) => (
        <span key={JSON.stringify([text, url])}>
          {url ? <a href={url}>{text}</a> : text}{' '}
        </span>
      ))}
    </div>
  );
};

const MapCredits = () => {
  const { map } = useGlobeSession();
  return map ? <CreditLinks map={map} /> : null;
};

const root = createRoot(document.getElementById('root')!);
root.render(
  <GlobeDataProvider value={data}>
    <div style={{ position: 'relative' }}>
      <GlobeView
        initialOptions={{ view: { lng: 136.8815, lat: 35.1709, z: 3000, bearing: 0 }, antialias: false }}
        style={{ display: 'block', width: '100%', height: 320 }}
        aria-label="Carte des environs de la gare"
        controls
        onMapChange={(map) => {
          if (map) map.addLayer({ id: 'basemap', type: 'raster', source: osm });
        }}
      >
        <MapCredits />
      </GlobeView>
    </div>
  </GlobeDataProvider>
);

window.addEventListener('pagehide', (event) => {
  if (event.persisted) return;
  root.unmount();
  data.release();
});
```

Avec `value={data}`, transmettez au Provider les données qui contiennent les sources enregistrées. Ajoutez les couches dès que `onMapChange` reçoit la carte prête à l’emploi. Le chargement des tuiles commence alors pour la zone visible. Si l’application a créé `data`, c’est à elle de le libérer après la fermeture de toutes les vues qui l’utilisent. Si vous omettez `value` comme dans le premier exemple, le Provider s’en charge. [Tuiles et attribution](./sources-and-layers.md) · [createRoot de React](https://react.dev/reference/react-dom/client/createRoot)

## Placer deux cartes sur la même page

Si vous placez deux vues sous un seul Provider, vous pouvez partager la source tout en sélectionnant des perspectives et des couches distinctes. Dans l'exemple ci-dessus, si vous souhaitez afficher la même tuile dans les deux vues, ajoutez une couche référençant le même `osm` dans `onMapChange` de chaque vue. Si vous souhaitez également séparer les données géographiques, enveloppez chaque vue dans un Provider différent.

Dans l'exemple suivant, un globe terrestre et une vue d'ensemble des environs de Tokyo sont affichés côte à côte.

`GlobeView` est défini dans `globe-map/react`, donc importez-le et référez-vous-y.
Sur la carte de Tokyo, `controls` permet de déplacer la caméra par glissement, avec la molette ou par des gestes tactiles.
Faire défiler la page en faisant défiler la molette sur la vue d'ensemble. Les `controls` peuvent être activés ou désactivés même lorsqu'ils sont affichés.

```tsx
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const Status = () => {
  const session = useGlobeSession();
  if (session.status === 'error') return <p>{String(session.error)}</p>;
  if (session.status === 'loading') return <p>Préparation de la carte.</p>;
  return null;
};

export const Maps = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{
        antialias: false,
        view: { lng: 139.7, lat: 35.7, z: 200_000, bearing: 0 },
      }}
      style={{ width: '100%', height: 320 }}
      aria-label="Autour de Tokyo"
      controls
    >
      <Status />
    </GlobeView>
    <GlobeView
      initialOptions={{
        antialias: false,
        view: { lng: 0, lat: 0, z: 20_000_000, bearing: 0 },
      }}
      style={{ width: '100%', height: 180 }}
      aria-label="Vue d'ensemble"
    />
  </GlobeDataProvider>
);
```

La taille est spécifiée via CSS. `className`, `id`, `aria-label`, `onClick` et autres sont transmis à chaque canvas.

Les composants écrits comme enfants de `GlobeView`, tels que `Status`, peuvent faire référence à cette carte.
Sur le HTML, ils apparaissent immédiatement après le canvas. Si vous souhaitez regrouper la carte et la légende, enveloppez-les tous deux dans un `GlobeView` entouré par un `section` ou autre.

## Manipuler la carte

`useGlobeSession()` retourne l'état du `GlobeView` parent le plus proche.
`loading` indique l'initialisation, `ready` signifie que la carte dans `session.map` est prête à être manipulée, `error` signale une initialisation échouée et `closed` indique qu'elle est libérée.
Pour attendre la fin du chargement des tuiles, abonnez-vous à l'événement `idle` de la carte.

`initialOptions` sont les paramètres lors de la création de la carte.
Pour changer le point de vue pendant l'affichage, utilisez `map.setView(...)`, et pour modifier la qualité, utilisez `map.setQuality(...)`.
Pour recréer la carte en modifiant des paramètres initiaux tels que l'antialiasing, spécifiez un autre `key` dans `GlobeView`.

Pour interagir depuis des outils situés en dehors de la carte, utilisez `onMapChange`.
L'argument est `GlobeMap` lorsque la carte est prête et `null` lors de la libération.
La destruction de la carte est effectuée par `GlobeView`.

## Recevoir les mises à jour des points

`usePointState` s'abonne aux modifications des éléments spécifiés parmi les points affichés dans ce `GlobeView`. Lorsque deux écrans rejouent des moments différents, il retourne la position et les attributs pour chaque instant.
En spécifiant `height`, vous pouvez également récupérer l'altitude tenant compte du relief et des corrections sélectionnés pour cette vue.
En plaçant les composants suivants comme enfants de `GlobeView`, vous pouvez afficher le nom `bus` provenant de la source `vehicles` de cette carte.
Même si seule la position change, l'affichage du nom ne sera pas redessiné. L'ID de la source est unique au sein des données fournies par le Provider.

```tsx
import { usePointState } from 'globe-map/react';

const BusName = () => {
  const point = usePointState('vehicles', 'bus', ['attributes']);
  if (point.status === 'error') return <p>{String(point.error)}</p>;
  if (point.status === 'unprepared') return <p>En attente de la source.</p>;
  if (!point.snapshot) return <p>Le véhicule n'est pas enregistré.</p>;
  return (
    <output>{String(point.snapshot.attributes?.name ?? 'Nom non défini')}</output>
  );
};
```

`useGlobeData()` retourne le `GlobeData` du Provider le plus proche une fois prêt. L'ajout d'une source `points` ou `vector` via son `addSource` déclenche l'abonnement.
Tant que la source cible existe, `status` est `ready` et `snapshot` est `undefined` si aucun point n'est enregistré [(enregistrer un point)](./points-and-icons.md).

Pour refléter les mises à jour reçues de l'extérieur pour des véhicules enregistrés, utilisez `usePointSourceEffect`.
Placer un composant de réception immédiatement sous Provider permet de recevoir une seule entrée pour plusieurs vues. La `subscribe` de l'exemple suivant est la fonction de réception fournie par l'application.
Lors du démarrage de l'abonnement, une fonction de désabonnement est retournée, à chaque réception d'une mise à jour pendant l'abonnement, `receive` est appelé.

```tsx
import type { PointUpdate } from 'globe-map';
import { usePointSourceEffect } from 'globe-map/react';

type Subscribe = (receive: (update: PointUpdate) => void) => () => void;

const VehicleFeed = ({ subscribe }: { subscribe: Subscribe }) => {
  usePointSourceEffect(
    'vehicles',
    (commands) =>
      subscribe((update) => {
        commands.updateMany([update]);
      }),
    [subscribe]
  );
  return null;
};
```

Le dernier argument liste les valeurs pour lesquelles vous souhaitez réinitialiser la réception lors d'un changement.
La réception est désabonnée, que ce soit par modification d'une valeur dépendante, suppression d'une source ou désattachement.
Si vous tentez de mettre à jour avec les anciennes `commands` après le désabonnement, la valeur de retour est `false`.
La création d'une nouvelle source avec le même ID entraîne le démarrage de la réception avec la nouvelle source.

## Rendu côté serveur

Le HTML produit par le serveur contient le canvas et les composants enfants dans l’état `loading`.
L'initialisation de WebGL et de Wasm intervient après que le navigateur ait pris en charge cet HTML.
Si la page est stockée dans le cache du navigateur pour la navigation avant/arrière, la même carte peut être réutilisée après restauration [React hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot).
