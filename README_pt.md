# globe-map

Biblioteca JavaScript para exibir um globo terrestre em 3D no navegador

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/globe-map.svg)](https://www.npmjs.com/package/globe-map)

---

[English](./README.md) · [العربية](./README_ar.md) · [Español](./README_es.md) · [Français](./README_fr.md) · [हिन्दी](./README_hi.md) · [日本語](./README_ja.md) · [한국어](./README_ko.md) · Português · [Русский](./README_ru.md) · [简体中文](./README_zh-CN.md)

> Esta versão foi traduzida automaticamente do original em japonês e pode conter erros. Agradecemos as correções enviadas por pull request.

## O que é o globe-map?

O globe-map exibe um globo terrestre interativo em 3D no navegador. A projeção em perspectiva vertical (vertical near-sided perspective) posiciona a câmera acima da Terra. Como no Google Earth, você pode olhar diretamente para baixo ou inclinar a câmera em direção ao horizonte.

Com um pouco de HTML e JavaScript, você pode incorporar o globo ao seu aplicativo. Use o mouse para mudar a longitude e a latitude do centro da vista, ajustar o zoom e girar o globo. Sobreponha imagens do mapa, vias, edifícios e ícones à superfície.

Também é possível exibir diretamente o mapa do OpenStreetMap.

![Globo centrado no leste da Ásia, com o arquipélago japonês e as ilhas do sudeste asiático.](./images/openstreetmap-globe.png)

[Dados cartográficos © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

![Trilhos e ruas nos arredores da estação de Nagoya, com blocos raster à esquerda e vetoriais à direita.](./images/openstreetmap-raster-vector.png)

[Dados cartográficos © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

O globe-map facilita tarefas comuns em sistemas de informações geográficas (SIG), como posicionar ícones em feições do mapa e desenhar vias e edifícios. Você também pode registrar os movimentos dos pontos em uma linha do tempo e rever o mapa como ele estava em um instante anterior.

[Experimentar as demonstrações no navegador](https://kekyo.github.io/globe-map/)

Muitas bibliotecas de mapas usam uma API imutável. A API imperativa do globe-map permite modificar cada elemento do mapa rapidamente. É fácil alterar coordenadas, ajustar propriedades visuais como a cor e interpolar valores para criar animações com baixo custo de processamento.

### Recursos

- Funciona em navegadores modernos como Chromium e Firefox com JavaScript, WebGL2 e WebAssembly.
- O pacote npm inclui declarações de tipos do TypeScript. Bastam poucas linhas de código para integrar um visualizador de mapas ao seu aplicativo web.
- Desenhe o solo, as vias e os edifícios em camadas separadas e ajuste a ordem e a opacidade de cada uma.
- Use dados de elevação para representar o relevo, exiba edifícios em 3D de acordo com a altura e obtenha o ID de um edifício ao clicar nele.
- Oriente os ícones de frente para a tela ou alinhe-os à superfície. Posicione textos ao longo de vias e rotas marítimas.
- Cubra o globo com blocos de imagens raster ou desenhe o mapa diretamente a partir de blocos vetoriais.
- Arraste o mouse ou use a roda para mover a câmera. Consulte a longitude, a latitude e a altura da superfície sob o ponteiro.
- Registre os movimentos dos pontos em uma linha do tempo e consulte as posições em um instante específico (recurso experimental).
- Incorpore um mapa a uma página React usando o componente opcional.

### Requisitos

- Um navegador compatível com WebGL2 e WebAssembly. A maioria dos navegadores modernos atende a esses requisitos.
- O uso do React é opcional. O componente é compatível com o React 18 e versões posteriores.

---

## Instalação

Instale o [pacote npm globe-map](https://www.npmjs.com/package/globe-map) no diretório do seu aplicativo web.

```sh
npm install globe-map
```

## Início rápido

Este exemplo exibe o mapa do OpenStreetMap. No HTML, adicione um canvas para o mapa e um elemento vazio para os créditos. Defina as dimensões do canvas no CSS e informe o texto e o link dos créditos ao registrar a fonte dos blocos de mapa.

### index.html

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
      #attribution { position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px; }
    </style>
  </head>
  <body>
    <!-- O globo aparece aqui. -->
    <canvas id="globe"></canvas>
    <div id="attribution" hidden></div>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

### main.ts

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// Crie uma instância de GlobeData para gerenciar os dados compartilhados.
const data = await createGlobeData();

// Adicione uma fonte de blocos raster do OpenStreetMap.
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// Crie um GlobeMap associado a este canvas.
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  view: { lng: 136.88515351281148, lat: 35.170400346340735, z: 12_000_000, bearing: 0 },
  antialias: false,
});
map.addLayer({
  id: 'osm-map', type: 'raster', source: osm,
});
const controls = attachPointerControls(map, canvas);

// Atualize os créditos de acordo com as camadas visíveis.
const credit = document.querySelector<HTMLElement>('#attribution')!;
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
const stopCredits = map.on('attributionschange', showCredits);

// Mantenha o mapa se o navegador guardar a página no cache de navegação.
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    stopCredits();
    controls.release();
    map.release();
    data.release();
  }
});
```

Para ver as instruções passo a passo, consulte o [tutorial](./docs/pt/tutorial.md).

## Experimentar as demonstrações

Abra a [galeria](https://kekyo.github.io/globe-map/) para testar as três demonstrações no navegador. O cabeçalho de cada uma mostra a versão do globe-map em uso.

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) permite navegar pelo mapa e escolher uma montanha para explorar o relevo.
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) permite mover de 1 a 100.000 setas. Troque o mapa de fundo e o método de atualização das coordenadas, exiba linhas de chamada ou acompanhe uma seta com a câmera. [Controles e medições em inglês](./examples/many-icons/README.md)
- [Timeline](https://kekyo.github.io/globe-map/timeline/) permite acompanhar as posições mais recentes no mapa da esquerda e reproduzir os movimentos anteriores no mapa da direita.

Para testar localmente, execute `npm ci` e depois `npm run build` na raiz do repositório. Em seguida, inicie a demonstração desejada.

| Demonstração | Comando |
| --- | --- |
| OpenStreetMap | `npm run dev` |
| Many icons | `npm run dev --workspace=examples/many-icons` |
| Timeline | `npm run dev --workspace=examples/timeline` |

---

## Documentação

- [Tutorial](./docs/pt/tutorial.md)
- [Visão geral da API pública](./docs/pt/api.md)
- [Mover a câmera e obter coordenadas geográficas a partir de uma posição na tela](./docs/pt/view-and-controls.md)
- [Usar blocos de mapa raster e vetoriais](./docs/pt/sources-and-layers.md)
- [Exibir ícones e rótulos nos pontos](./docs/pt/points-and-icons.md)
- [Desenhar vias e edifícios e identificar o edifício sob o ponteiro](./docs/pt/vector-layers.md)
- [Representar o relevo e posicionar ícones no solo](./docs/pt/terrain-and-heights.md)
- [Interpolar o movimento dos pontos](./docs/pt/interpolation.md)
- [Usar a linha do tempo (recurso experimental)](./docs/pt/timeline.md)
- [Ajustar a iluminação e o céu estrelado, conferir a qualidade da imagem e medir o desempenho da renderização](./docs/pt/rendering.md)
- [Exibir um mapa no React e receber atualizações dos pontos](./docs/pt/react.md)

### Relatórios de desempenho da renderização

- [Medição da renderização de blocos vetoriais e do movimento da câmera](./docs/pt/rendering-performance.md)
- [Latência das interações durante o carregamento de novos blocos vetoriais](./docs/pt/mvt-tile-transitions.md)
- [Tempo de resposta e de exibição durante o carregamento de novos blocos vetoriais](./docs/pt/mvt-rendering-performance.md)
- [Regularidade dos intervalos entre quadros e resposta aos comandos durante o carregamento de blocos vetoriais](./docs/pt/mvt-frame-pacing.md)

---

## Sobre o projeto

O globe-map se baseia no trabalho dos projetos [maplibre-gl-layers](https://github.com/kekyo/maplibre-gl-layers/) e [massive-sprites](https://github.com/kekyo/massive-sprites/). Se você já usou um deles, a API do globe-map vai parecer familiar.

## Licença

[Licença MIT](./LICENSE)
