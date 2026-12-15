# Tutorial

Exiba um globo terrestre usando TypeScript e Vite e sobreponha marcadores de feições a um mapa do OpenStreetMap.
Prepare o projeto em um diretório vazio.

1. Execute `npm init -y` para gerar o esqueleto do projeto.
2. Prepare o ambiente de desenvolvimento com `npm install -D vite typescript` [(Como usar o Vite)](https://vite.dev/guide/).
3. Adicione o globe-map ao projeto com `npm install globe-map`.

## Desenhar um quadrado no globo

Crie `index.html` e `main.ts` no mesmo diretório. O CSS a seguir ajusta o tamanho do canvas para o mesmo da janela, exibindo o globo terrestre em toda a página.

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>The globe</title>
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
    </style>
  </head>
  <body>
    <canvas id="globe" aria-label="The globe"></canvas>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

Crie o globo terrestre em `main.ts` e renderize um único quadrado no centro.

No globe-map, um "fonte" é um objeto que mantém dados como posição e forma.
Registre a fonte em um `GlobeData` independente do canvas.
No exemplo a seguir, registra-se as coordenadas do quadrado na fonte vetorial `region` e, em seguida, cria-se uma vista para exibir esses dados.
Em seguida, adicione uma "camada" que referencia essa fonte, especificando como desenhar linhas, preenchimentos e outros elementos.

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// Crie um GlobeData para gerenciar os dados centralmente
const data = await createGlobeData();
// Crie uma fonte vetorial que fornece um conjunto de pontos de coordenadas
const region = data.addSource({ id: 'region', type: 'vector' });
// Defina um conjunto de pontos de coordenadas retangulares
region.replaceFeatures([{
  id: 'square',
  geometry: {
    type: 'polygon',
    outer: [
      { lng: -8, lat: -8 }, { lng: 8, lat: -8 },
      { lng:  8, lat:  8 }, { lng: -8, lat: 8 },
    ],
  },
}]);

// Crie um objeto GlobeMap associado à posição de exibição
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  // Posição inicial da câmera e outros parâmetros
  view: { lng: 0, lat: 0, z: 12_000_000, bearing: 0 },
  antialias: false,
  // Definição de luz (opcional, mas resulta em iluminação mais natural quando definida)
  lighting: {
    mode: 'fixed',
    directionToLight: [-0.6, 0.6, 1],
    ambient: 0.25,
    softness: 0.2,
  },
});
// Especifique a cor da superfície terrestre
map.setGroundColor('#397ea1');
// Adicione uma camada que preenche quadrados a este mapa
map.addLayer({
  id: 'square-fill',
  type: 'fill',
  source: region,
  paint: { color: '#ff9858' },
});

// Habilite interações com o ponteiro do mouse
const controls = attachPointerControls(map, canvas);

// Se a página for deixada e o mapa for mantido no cache de navegação (atrás/adiante), mantenha o mapa
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    controls.release();
    map.release();
    data.release();
  }
});
```

Para exibir os mesmos dados em outro canvas, chame `createGlobeMap` novamente a partir do mesmo `data`.
Ao passar o mesmo `region` para cada vista e adicionar uma camada, ambas serão atualizadas ao atualizar as coordenadas do quadrado apenas uma vez.

> Este exemplo não utiliza React, mas as operações básicas após exibir o globo terrestre são as mesmas.
> Para saber mais sobre React, consulte o [Capítulo de React](./react.md).

O `lng` e o `lat` de `view` são longitude e latitude (graus), `z` é a altitude da câmera (metros) e `bearing` é a direção com o norte como 0 graus.
A borda externa do quadrado é preenchida com uma sequência completa de pares de longitude `lng` e latitude `lat` em `outer`. O último vértice é automaticamente conectado ao primeiro. Neste exemplo, a altura do vértice `z` é omitida, desenhando o quadrado na superfície do globo terrestre.

Ao executar `npx vite` e abrir a URL exibida, é possível ver um quadrado laranja aderido à superfície, no centro de um globo terrestre azul.

![Um globo terrestre azul com fundo de céu estrelado. Um quadrado laranja é visível no centro.](../../images/first-globe.png)

Ao arrastar a superfície, o globo terrestre gira mantendo o quadrado em seu lugar. Girar a roda de rolagem realiza o zoom (ampliação/redução) centrado no ponto abaixo do ponteiro.
Além disso, como não há feições, pode ser difícil de entender, mas estamos girando o globo terrestre ou aproximando e afastando a câmera.

## Exibir o mapa-múndi do OpenStreetMap

Ficou claro que o globe-map consegue renderizar quadrados em um globo terrestre.
Existem vários tipos de APIs para renderização, mas aqui vamos tentar exibir um mapa do OpenStreetMap.
Usaremos "blocos raster", que dividem o mapa em uma grade para cada nível de zoom e distribuem cada seção como uma imagem.

> Nota: ao usar os blocos de mapa oficiais do OpenStreetMap, é necessário exibir a atribuição no mapa [(Política de uso de blocos)](https://operations.osmfoundation.org/policies/tiles/).
> No formato de blocos raster, as informações de atribuição não são fornecidas automaticamente, portanto devem ser fornecidas manualmente, como no seguinte `attributions`.
> Além disso, explicaremos como exibir isso automaticamente na página em uma seção posterior.

Removemos o `const region = data.addSource(...)` e o `region.replaceFeatures(...)` para quadrados em `main.ts`.
Em seguida, substitua o código de `map.setGroundColor(...)` até `map.addLayer(...)` do quadrado pelo seguinte código.
A cor do terreno é ajustada para combinar com a cor do mar dos blocos de mapa.

```typescript
// Gerar a fonte de blocos raster do OpenStreetMap
const rasterSource = data.addSource({
  id: 'osm',
  // Usar blocos raster
  type: 'raster-xyz',
  // Definir a projeção dos blocos raster como web-mercator
  tilingScheme: 'web-mercator',
  // Acessar os blocos raster neste formato de URL
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  // Número de pixels em um lado da imagem do bloco
  tileSize: 256,
  // Níveis de zoom mínimo e máximo
  minZoom: 0,
  maxZoom: 19,
  // Informações de atribuição
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// Adicionar como camada
map.addLayer({
  id: 'osm-map',
  type: 'raster',
  source: rasterSource,
});

// Especificar as coordenadas iniciais de visualização da vista
map.setView({ lng: 136.88515351281148, lat: 35.170400346340735 });
// Especifique a cor da superfície terrestre
map.setGroundColor('#aad3df');
```

Ao girar a roda para ampliar, a imagem do mapa correspondente ao campo de visão é carregada automaticamente.
Alterando a elevação com Ctrl+arrasto, é possível representar profundidade mesmo em blocos raster planos.
A projeção em perspectiva vertical é mantida em todos os níveis de zoom. Mesmo que a superfície pareça plana, talvez você perceba a curvatura da Terra.

![Ampliando a região próxima à Estação Nagoya no Japão e alterando a elevação para obter uma visão geral em perspectiva.](../../images/openstreetmap-detail.png)

[Dados cartográficos © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

`minZoom` e `maxZoom` indicam o intervalo de níveis de zoom dos blocos de mapa fornecidos pela fonte.
Ao preparar seus próprios blocos de mapa, alinhe o intervalo e o `urlTemplate` com o provedor.

## Exibir um mapa com blocos vetoriais

Nos blocos raster, tanto a cor das estradas quanto os caracteres dos nomes de lugares são renderizados na imagem do provedor.
Portanto, sem alterar as imagens do mapa fornecidas, não é possível modificar ou personalizar a paleta de cores de elementos como o plano do terreno, o mar ou as estradas.

Em contraste, os "blocos vetoriais" contêm as coordenadas de pontos, linhas e polígonos que representam feições como estradas e edifícios, bem como os atributos dessas feições.
Como a renderização ocorre no navegador, é possível alterar a cor e a largura das estradas ou adicionar altura aos edifícios usando o mesmo bloco.

O globe-map também suporta a renderização de pontos, linhas e polígonos internamente, e pode carregar diretamente alguns formatos de bloco vetorial como camadas.
Aqui, alteramos para obter dados de blocos vetoriais (formato MVT) a partir de um servidor público do OpenStreetMap, exibindo assim o globo terrestre.

Substitua o exemplo de blocos de imagem `const rasterSource = data.addSource(...)` e `map.addLayer(...)` pelo código a seguir.
As configurações de perspectiva e cor da superfície continuam sendo utilizadas.

> Os blocos vetoriais (TileJSON) fornecidos pelo OpenStreetMap também incluem informações de atribuição, portanto não é necessário fornecer `attributions` manualmente.

```ts
// Gerar a fonte de blocos vetoriais do OpenStreetMap
const vectorSource = data.addSource({
  id: 'osm',
  // Usar blocos vetoriais MVT
  type: 'mvt-xyz',
  // Configurações de distribuição incluindo URL do bloco, intervalo de zoom e atribuição
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});

// Adicionar como camada
map.addLayer({
  id: 'osm-map',
  type: 'mvt',
  source: vectorSource,
  fallbackHeightMeters: 5
});
```

Esta fonte de dados disponibiliza as configurações de distribuição no formato TileJSON.
Ao especificar a URL em `tileJsonUrl`, o globe-map carrega a URL do bloco, o intervalo de zoom e as atribuições.
Existem múltiplas camadas dentro de um bloco de mapa que representam o mar, estradas, rios, entre outros.
[(TileJSON do OpenStreetMap)](https://vector.openstreetmap.org/shortbread_v1/tilejson.json).

`type: 'mvt'` renderiza todas as camadas da fonte de distribuição em um mapa de cores claras, mostrando estradas, edifícios e nomes de lugares.
Para tornar o mapa escuro, adicione `theme: 'dark'` ao `addLayer()`.

Se a propriedade de altura não existir nos edifícios nos dados MVT, eles serão renderizados com a altura (metros) especificada em `fallbackHeightMeters`.
Ao ampliar até o nível de quarteirões e inclinar a vista, as laterais dos edifícios tornam-se visíveis [(Especificação da altura do edifício)](./sources-and-layers.md#definir-a-altura-dos-edifícios).

Abaixo está um exemplo mostrando o entorno do mesmo ponto, onde à esquerda está o bloco de mapa de imagem e à direita está o bloco vetorial de cor clara.

![Comparação mostrando os trilhos da estação de Nagoya e as ruas do entorno, representados à esquerda com bloco raster e à direita com bloco vetorial](../../images/openstreetmap-raster-vector.png)

[Dados cartográficos © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## Colocar um marcador em um ponto de coordenada

Marcadores podem ser sobrepostos em ambos os tipos de mapa, raster e vetorial, seguindo o mesmo procedimento.
Crie um diretório `public` na aplicação Vite e salve a imagem do pino como `public/pin.svg`. [Imagem de pino de exemplo](../../globe-map/assets/drop-pin.svg)

Adicione o código a seguir ao final de `main.ts`.
Registre pontos na fonte `points` e especifique a imagem e o tamanho de exibição a ser usado em cada ponto na camada `icons`.
Ao posicionar a vista no ponto médio entre dois pontos, pinos vermelhos aparecem no canto inferior esquerdo e no canto superior direito.

```ts
// Posição do marco
const landmarks = [
  { id: 'station', lng: 136.8815, lat: 35.1709, z: 10, attributes: { name: 'Nagoya station' } },
  { id: 'castle', lng: 136.8997, lat: 35.1848, z: 10, attributes: { name: 'Nagoya castle' } },
];

// Registre a posição do marco no GlobeData
const places = data.addSource({ id: 'places', type: 'points' });
places.add(landmarks);

// Registre o ícone do pino no GlobeData
const pin = await data.addIcon({ id: 'pin', image: './pin.svg' });

// Especifique a posição, cor e alinhamento do ícone do pino e registre-o como uma camada
map.addLayer({
  id: 'landmark-pins', type: 'icons', source: places,
  style: { image: pin, width: 24, height: 32, anchor: [0.5, 1], color: [0.85, 0.1, 0.12, 1] },
});

// Especificação da posição da câmera
map.setView({ lng: 136.8906, lat: 35.1778, z: 6500, bearing: 0, pitch: 0 });
```

`anchor: [0.5, 1]` é a especificação para alinhar o centro da parte inferior da imagem ao ponto.
Aqui, o pin é visível acima dos edifícios, com a altura `z` definida como 10 m a partir da esfera de referência.
O método para ajustar-se ao relevo do terreno é explicado no guia de altura [(Alinhar ícones ao solo)](./terrain-and-heights.md#alinhar-ícones-ao-terreno).

## Conectar dois pontos com uma linha

Conectamos a Estação de Nagoya e o Castelo de Nagoya com uma linha. Ao passar as coordenadas de longitude e latitude dos pins sequencialmente para `vertices`, é possível desenhar uma linha seguindo a superfície do terreno.

```ts
// Registrar dados vetoriais no GlobeData
const connection = data.addSource({ id: 'connection', type: 'vector' });

// Registrar as coordenadas de dois pontos de uma linha reta nos dados vetoriais
connection.replaceFeatures([{
  id: 'station-to-castle',
  geometry: { type: 'line', vertices: landmarks.map(({ lng, lat }) => ({ lng, lat })) },
}]);

// Registrar os dados vetoriais como uma das camadas
map.addLayer({
  id: 'connection-line', type: 'line', source: connection,
  paint: { lines: 'lines', width: 4, color: '#4632bc' },  // Especificar espessura e cor
}, 'landmark-pins');
```

Ao passar o ID da camada do pino como segundo argumento para `addLayer`, uma linha roxa é inserida entre o mapa e o pino. Ao curvar ao longo de uma estrada, certifique-se de ordenar os vértices intermediários conforme a sequência da estrada. [Como desenhar linhas e superfícies](./vector-layers.md)

![Mapa com pinos vermelhos em Estação de Nagoya e Castelo de Nagoya, conectando os dois pontos com uma linha roxa](../../images/openstreetmap-markers-and-line.png)

[Dados cartográficos © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## Exibir informações de atribuição dos dados

Além do OpenStreetMap, muitas fontes de dados de mapas têm a obrigação de indicar explicitamente suas informações de atribuição.
No globe-map, as informações de atribuição são fornecidas ao fornecer os dados e são tratadas como um tipo de metadados.
Dessa forma, é possível refletir automaticamente as informações de atribuição na página da seguinte maneira.

Primeiro, coloque a área de atribuição a ser exibida no canto inferior direito do mapa, imediatamente após o `canvas` em `index.html`.

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

Em seguida, adicione o código a seguir. `map.getAttributions()` retorna as atribuições das camadas atualmente exibidas.
Exiba uma vez inicialmente e, em seguida, atualize o link e o texto sempre que um evento `attributionschange` for recebido.

```ts
// Obter a posição de exibição do div
const credit = document.querySelector<HTMLElement>('#attribution')!;

// Exibir as informações de atribuição
const showCredits = () => {
  credit.replaceChildren();
  for (const { text, url } of map.getAttributions()) {
    if (credit.firstChild) credit.append(' ');
    if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.textContent = text;
      credit.append(link);
    } else credit.append(text);
  }
  credit.hidden = !credit.firstChild;
};
showCredits();

// Refletir quando as informações de atribuição forem atualizadas
const stopCredits = map.on('attributionschange', showCredits);
```

Ao liberar o mapa com `pagehide`, chame `stopCredits()` antes de `controls.release()` para cancelar as assinaturas.

---

## Executar o exemplo de OSM do repositório

O repositório do globe-map contém um exemplo de código completo para exibir o OpenStreetMap.
Clone o repositório e execute o seguinte comando na raiz do repositório.
`npm ci` é necessário apenas na primeira vez.

```sh
npm ci
npm run dev
```

Com `Map type`, você pode alternar entre blocos raster e blocos vetoriais claros e escuros. [Código fonte do demo](../../examples/osm/main.ts)

Ao mover pontos, carregar o relevo e compartilhar dados em múltiplas vistas, você pode buscar as APIs por finalidade. [Visão geral das APIs públicas](./api.md)
