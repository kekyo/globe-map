# Exibir um mapa com React

Em aplicativos React, importamos dois componentes de `globe-map/react`. O `GlobeDataProvider` passa dados geográficos para os filhos, e o `GlobeView` cria um único canvas para desenhar esses dados. O exemplo deste capítulo pode ser testado adicionando a biblioteca com `npm install globe-map` em um aplicativo que usa React e React DOM.

## Posicionar o mapa na página

Este componente exibe um globo centrado no Japão. `GlobeDataProvider` prepara os dados e `controls` ativa o arrasto, a roda do mouse e os gestos de toque. A altura é definida em CSS.

```tsx
import { GlobeDataProvider, GlobeView } from 'globe-map/react';

export const MapPanel = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{ view: { lng: 137, lat: 35, z: 12_000_000, bearing: 0 }, antialias: false }}
      style={{ width: '100%', height: 320 }}
      aria-label="Globo terrestre nas proximidades do Japão"
      controls
    />
  </GlobeDataProvider>
);
```

Omita `controls` ou passe `false` para apenas exibir o mapa. Com `controls={true}`, um dedo move o mapa. Para rolar a página na vertical com um dedo sobre o mapa, substitua `controls` no exemplo acima por esta propriedade.

```tsx
controls={{ touch: { mode: 'cooperative', rotate: false } }}
```

Assim, dois dedos permitem mover o mapa e alterar o zoom. A rotação e a inclinação ficam desativadas. Passe uma função a `touch.onTap` para selecionar um local. `GlobeView` aceita [as mesmas opções de `attachPointerControls`](./view-and-controls.md#gestos-de-toque).

## Preparar os dados e sobrepor ao mapa

Para exibir estradas e nomes de lugares, registre o provedor de dados do mapa como uma "fonte" e especifique o método de renderização como uma "camada" na vista. A seguir, um exemplo de tela inteira usando blocos raster do OpenStreetMap. Coloque `<div id="root"></div>` no HTML do aplicativo e escreva o código a seguir em `main.tsx` para executar no navegador.

Chamando `useGlobeSession()` como filho de `GlobeView`, você pode obter o mapa dessa vista. Os `CreditLinks` deste exemplo assinam `map.observeAttributions()` e atualizam os links e o texto conforme as atribuições das camadas em exibição. [useSyncExternalStore do React](https://react.dev/reference/react/useSyncExternalStore)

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
        aria-label="Mapa dos arredores da estação de trem"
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

Use `value={data}` para passar ao Provider os dados com as fontes registradas. Quando `onMapChange` receber o mapa pronto, adicione as camadas para iniciar o carregamento dos blocos na área visível. Se o aplicativo criou `data`, ele deve liberar os dados depois que todas as vistas que os utilizam forem fechadas. Se você omitir `value`, como no primeiro exemplo, o Provider fará a liberação. [Blocos e atribuição](./sources-and-layers.md) · [createRoot do React](https://react.dev/reference/react-dom/client/createRoot)

## Colocar dois mapas na mesma página

Ao colocar duas vistas sob um único Provider, é possível compartilhar a fonte enquanto seleciona perspectivas e camadas distintas. No exemplo acima, para exibir o mesmo bloco de mapa em ambas as vistas, adicione uma camada que referencia o mesmo `osm` no `onMapChange` de cada vista. Se também deseja separar os dados geográficos, envolva cada vista com um Provider diferente.

No próximo exemplo, o globo terrestre e o mapa geral ao redor de Tóquio são exibidos lado a lado.

Como o `GlobeView` está definido em `globe-map/react`, importe-o e faça referência a ele.
No mapa de Tóquio, `controls` permite mover a câmera com o arrasto, a roda do mouse e os gestos de toque.
Girar a roda sobre o mapa geral faz com que a página role. Os `controls` podem ser alternados mesmo quando estão visíveis.

```tsx
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const Status = () => {
  const session = useGlobeSession();
  if (session.status === 'error') return <p>{String(session.error)}</p>;
  if (session.status === 'loading') return <p>Preparando o mapa.</p>;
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
      aria-label="Ao redor de Tóquio"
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
      aria-label="Mapa geral"
    />
  </GlobeDataProvider>
);
```

O tamanho é especificado via CSS. `className`, `id`, `aria-label`, `onClick` e outros são passados para cada canvas.

Componentes escritos como filhos de `GlobeView`, como `Status`, podem fazer referência a esse mapa.
No HTML, os canvases aparecem um após o outro. Se quiser agrupar o mapa e a legenda, envolva ambos em um `GlobeView` contendo-os, usando `section` ou similar.

## Operar o mapa

`useGlobeSession()` retorna o estado do `GlobeView` mais próximo do pai.
`loading` indica inicialização em andamento, `ready` significa que o mapa em `session.map` está pronto para operação, `error` indica falha na inicialização e `closed` indica que foi liberado.
Para aguardar a conclusão do carregamento dos blocos de mapa, inscreva-se no evento `idle` do mapa.

`initialOptions` são as configurações ao criar o mapa.
Para alterar a perspectiva durante a exibição, use `map.setView(...)`, e para alterar a qualidade, use `map.setQuality(...)`.
Ao alterar configurações iniciais como antialiasing e redesenhar o mapa, especifique outro `key` em `GlobeView`.

Para operar a partir de ferramentas fora do mapa, utilize `onMapChange`.
O argumento é `GlobeMap` quando o mapa está pronto e `null` quando deve ser liberado.
A destruição do mapa é realizada por `GlobeView`.

## Receber atualizações dos pontos

`usePointState` subscreve alterações em itens especificados entre os pontos exibidos naquele `GlobeView`. Quando reproduzindo momentos diferentes em duas telas, retorna a posição e os atributos de cada momento.
Ao especificar `height`, é possível obter também a altura refletindo o relevo e as correções selecionados para essa vista.
Ao colocar os componentes a seguir como filhos de `GlobeView`, é possível exibir o nome `bus` a partir da fonte `vehicles` desse mapa.
Mesmo que apenas a posição mude, a exibição do nome não é redesenhada. O ID da fonte é único nos dados passados pelo Provider.

```tsx
import { usePointState } from 'globe-map/react';

const BusName = () => {
  const point = usePointState('vehicles', 'bus', ['attributes']);
  if (point.status === 'error') return <p>{String(point.error)}</p>;
  if (point.status === 'unprepared') return <p>Aguardando a fonte.</p>;
  if (!point.snapshot) return <p>Veículo não registrado.</p>;
  return (
    <output>{String(point.snapshot.attributes?.name ?? 'Nome não configurado')}</output>
  );
};
```

`useGlobeData()` retorna o `GlobeData` do Provider mais próximo assim que estiver pronto. Ao adicionar fontes `points` ou `vector` com seu `addSource`, a assinatura é iniciada.
Enquanto a fonte alvo existir, o `status` será `ready` e, se o ponto não estiver registrado, o `snapshot` será `undefined` [(para registrar um ponto)](./points-and-icons.md).

Para refletir atualizações recebidas externamente em veículos registrados, use `usePointSourceEffect`.
Ao colocar um único componente de recebimento diretamente abaixo do Provider, uma única entrada será entregue a múltiplas vistas. A função de recebimento `subscribe` no próximo exemplo é fornecida pela aplicação.
Ao iniciar uma assinatura, retorne uma função para cancelar a assinatura e chame `receive` sempre que uma atualização for recebida durante a assinatura.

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

Na última argumentação, liste os valores que deseja receber novamente quando mudarem.
O recebimento será cancelado independentemente de mudanças nos valores dependentes, remoção da fonte ou desmontagem.
O valor de retorno ao tentar atualizar com os antigos `commands` após o cancelamento é `false`.
Ao recriar uma fonte com o mesmo ID, a assinatura começará com a nova fonte.

## Renderizar no servidor

O HTML gerado no servidor inclui um canvas e um componente filho no estado `loading`.
A inicialização de WebGL e Wasm ocorre após o navegador assumir este HTML.
Se a página for armazenada no cache de navegação para trás e para frente do navegador, o mesmo mapa pode ser usado após a restauração [React hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot).
