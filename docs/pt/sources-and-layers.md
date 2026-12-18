# Usar blocos de mapa raster e vetoriais

A unidade para distribuir o mapa dividido em áreas fixas é chamada de "bloco de mapa". Existem dois tipos de blocos de mapa disponíveis no globe-map.

![tiling](../../images/tiling.png)

- Os blocos raster são imagens de mapas já renderizadas. Basta colar a imagem sobre a superfície terrestre para exibir o mesmo mapa do fornecedor. Para alterar a paleta de cores, é necessária outra imagem.
- Os blocos vetoriais contêm a forma e os atributos das feições. Durante a renderização no navegador, é possível escolher a largura e a cor das linhas das estradas, o tamanho da fonte dos nomes de lugares e outros detalhes.

O formato `XYZ` para identificar coordenadas especifica cada bloco de mapa usando o número da coluna `x` que aumenta de oeste para leste, o número da linha `y` que aumenta de norte para sul, e o nível de zoom `z`.

> O `z` do bloco de mapa é o nível de zoom, e o `view.z` da câmera é a altitude em metros.

## Exibir blocos raster

Retome o exemplo do tutorial em que você desenhou um quadrado sobre o equador. Coloque um bloco raster de quatro cores sob o quadrado. Salve o PNG de exemplo em `public/tiles/0/0/0.png` no aplicativo Vite. O navegador pode acessá-lo em `/tiles/0/0/0.png`. [Desenhar um quadrado no globo](./tutorial.md#desenhar-um-quadrado-no-globo) · [Bloco de quatro cores](../../globe-map/tests/fixtures/public/tiles/0/0/0.png)

Adicione o seguinte código ao final de `main.ts`. O `raster-xyz` especifica a localização e o sistema de projeção dos blocos raster, enquanto o `raster` especifica a fonte a ser exibida. Se você passar um ID de camada existente como o segundo argumento de `addLayer`, ela será adicionada imediatamente abaixo dessa camada.

```ts
const imagery = data.addSource({
  id: 'imagery',
  type: 'raster-xyz',
  tilingScheme: 'web-mercator',
  urlTemplate: '/tiles/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
  attributions: [{ text: 'globe-map Imagem de exemplo' }],
});
const tiles = map.addLayer(
  { id: 'base-tiles', type: 'raster', source: imagery },
  'square-fill',
);
```

Ao arrastar o globo, o bloco de quatro cores gira com ele e o quadrado continua por cima. Para usar um mapa real, ajuste `urlTemplate`, o tamanho do lado da imagem em pixels, o intervalo de zoom e a atribuição de acordo com o provedor. No nível de zoom 0, `web-mercator` usa uma coluna e uma linha e exclui os polos. A projeção `equirectangular` usa intervalos iguais de longitude e latitude e cobre os dois polos com duas colunas e uma linha no nível 0.

A imagem dos blocos raster aparece inicialmente a partir da superfície inferior no intervalo onde chegam pela primeira vez, e ao chegarem blocos detalhados, a mesma posição da superfície alterna da imagem grosseira para a imagem detalhada. O tempo de transição pode ser especificado para cada camada `raster` e `mvt`. O padrão é 300 milissegundos. Por exemplo, `addLayer({ id: 'base-tiles', type: 'raster', source: imagery, tileFadeDurationMs: 0 })` alterna na quadra em que a imagem chega.

Ao sobrepor imagens de nuvens acima, especifique a altura em metros a partir da superfície de referência com `setPlacement({ mode: 'constant', heightMeters: 2000 })` na camada do raster que desenha a imagem. Você pode retornar à exibição seguindo a superfície com `setPlacement({ mode: 'terrain' })`. Ao ler a configuração de posicionamento de um arquivo de configuração, passe-a para `validateRasterPlacement(value)` de `globe-map` para verificar o modo e a altura antes de aplicá-los à camada.

## Alternância de exibição e atribuição

A indicação explícita da "atribuição" consiste em revelar o grupo ou organização que fornece as informações do mapa.
A gestão e manutenção das informações do mapa podem envolver muitas pessoas, sendo comum que a exibição dessas informações de atribuição seja obrigatória.
No globe-map, essas informações podem ser geridas por fonte.

O estado de exibição e a opacidade podem ser alterados por camada. O alvo da coluna de atribuição são as camadas em exibição com opacidade maior que 0. `map.getAttributions()` retorna essas atribuições, agrupando itens com o mesmo texto e destino de link.

Coloque a coluna de atribuição imediatamente após o `canvas` em `index.html`.

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

Adicione o código a seguir a `main.ts`. Ao ocultar os blocos de mapa com um botão, a superfície azul aparecerá e a atribuição da imagem de exemplo desaparecerá.

```ts
tiles.setState({ opacity: 0.8 });
const toggle = document.createElement('button');
toggle.textContent = 'Alternar blocos de mapa';
toggle.onclick = () => tiles.setState({ visible: !tiles.getState().visible });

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
canvas.after(toggle);
```

Para cada fonte, especifique o texto a ser exibido com `text`. Ao especificar uma URL HTTP ou HTTPS em `url`, neste exemplo o texto torna-se um link. Ao remover a coluna de atribuição, você pode cancelar a assinatura com `stopCredits()`.

Para reordenar camadas posteriormente, use `map.moveLayer('base-tiles', 'square-fill')`. Múltiplas camadas podem utilizar a mesma fonte. Ao remover também a fonte, remova primeiro as camadas que a referenciam em cada vista com `map.removeLayer(...)` e, em seguida, chame `data.removeSource(...)`.

## Alternar para imagens com horários diferentes

Em mapas com imagens que mudam ao longo do tempo, como os de chuva, use `setContext` na fonte `raster-xyz` para trocar as imagens mantendo a camada existente. Neste exemplo, o provedor disponibiliza as imagens em `/rain/time/{z}/{x}/{y}.png`, em que `time` representa o horário da imagem.

```ts
const showRain = (stamp: string) => imagery.setContext({
  urlTemplate: `/rain/${encodeURIComponent(stamp)}/{z}/{x}/{y}.png`,
  cacheKey: stamp,
});
showRain('1200');
```

A combinação de URL e `cacheKey` identifica imagens reutilizáveis. Se não houver imagem, passe `setContext(null)` para interromper a exibição e as requisições. Ao alterar o sistema de projeção, o intervalo de zoom ou a atribuição, alterando assim o provedor de distribuição, leia as configurações atuais com `getConfiguration()` e passe o conjunto completo de configurações modificadas para `setConfiguration(...)`. As alterações são refletidas em todas as vistas que referenciam a mesma fonte.

| Objetivo da carga | Manipulação de fontes raster |
| --- | --- |
| Recuperar-se de erros de comunicação | Recuperar os blocos de mapa falhos necessários para a exibição com `retry()` |
| Recarregar a imagem do momento atual a partir da fonte | Descarta a imagem atual com `reload()` e atualiza o cache HTTP |
| Esvazia o cache das imagens carregadas | Descarta todas as imagens de todos os momentos com `clearCache('all')`. Se o argumento for omitido, o momento atual será o alvo |

## Carregar blocos vetoriais

Mapbox Vector Tile (MVT) é um formato que registra formas e atributos de elementos como estradas e edifícios, divididos por camadas. Ao instalar o globe-map, é possível carregar MVT v2 distribuído no formato XYZ Web Mercator.

Depois de adicionar o bloco de quatro cores, registre o provedor dos blocos vetoriais com `data.addSource(...)` e sobreponha a camada ao mapa com `map.addLayer(...)`. O exemplo lê a URL dos blocos, o intervalo de zoom, os nomes das camadas e a atribuição na configuração TileJSON da Fundação OpenStreetMap. [Exemplo do tutorial](./tutorial.md#exibir-um-mapa-com-blocos-vetoriais) · [TileJSON oficial](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)

```ts
const osm = data.addSource({
  id: 'osm', type: 'mvt-xyz',
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});
const basemap = map.addLayer({ id: 'osm-map', type: 'mvt', source: osm, fallbackHeightMeters: 5 });
```

Usamos Web Workers para desenhar blocos de mapa em paralelo com o processamento de entrada do navegador. Se o número de processadores lógicos reportados pelo navegador for 8 ou mais, usamos até 4 Workers por fonte por padrão. Caso contrário, ou se o número for desconhecido, o limite é de 2.

Ao especificar um inteiro entre 0 e 4 para `workerCount` em `data.addSource(...)`, é possível definir um limite por fonte. Ao abrir múltiplos mapas, tente `workerCount: 1` ou `workerCount: 2` para reduzir o uso de memória. Se `workerCount: 0` for especificado ou se os Workers não puderem ser iniciados, o processamento dos blocos de mapa será dividido e executado no thread principal.

Após exibir o primeiro globo terrestre, ao entrar em uma nova área da tela através de deslocamento ou alteração do nível de zoom, as imagens disponíveis localmente são exibidas imediatamente. Quando imagens detalhadas chegarem, a transição ocorre com um efeito de desvanecimento a partir da imagem de baixa resolução na mesma localização.

O alvo de renderização para `type: 'mvt'` são todas as camadas da fonte de distribuição. Se não houver uma lista de camadas, preenche-se as áreas usando os nomes e formas incluídos no bloco de mapa, desenha-se linhas e representam-se pontos com símbolos. Ao girar o globo terrestre, os nomes de locais mantêm-se horizontais na tela, enquanto os nomes de estradas mudam de direção seguindo a estrada. Em áreas congestionadas, evita-se a sobreposição de rótulos.

Durante o deslocamento, prioriza-se a exibição de nomes de locais principais, nomes de estações e nomes já visíveis. Quando a vista para, re-selecionam-se os rótulos a partir de todos os candidatos na área de exibição. Quando há muitos novos nomes para exibir, a exibição é dividida em vários quadros.

A posição padrão do nome da estrada é o ponto médio ao longo do comprimento da estrada dentro do bloco de mapa exibido. Com `labelLayout`, é possível selecionar a posição e a orientação individualmente. Por exemplo, `basemap.setLabelLayout({ placement: 'visible', rotation: 'viewport' })` exibe o nome da estrada horizontalmente no ponto médio do trecho da estrada que aparece mais longo na tela. `placement: 'fixed'` fixa o nome da estrada no ponto médio dentro do bloco de mapa e o oculta quando esse ponto fica coberto. `rotation: 'map'` alinha o nome da estrada com a direção da estrada e o nome do ponto com a direção leste-oeste desse ponto. `setLabelLayout({})` restaura a configuração de posicionamento padrão.

A `shortbread_v1` distribuída pela Fundação OpenStreetMap possui 26 camadas. As feições variam conforme a localização e o nível de zoom: o mar é incluído a partir do zoom 0, as estradas a partir do zoom 5, e os edifícios e endereços a partir do zoom 14. Ao ampliar ainda mais, as estradas e os textos são redesenhados com base nas formas carregadas, ajustadas à escala correspondente. [Especificações das camadas do Shortbread](https://shortbread-tiles.org/schema/1.0/) · [TileJSON oficial](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)

Ao utilizar os blocos de mapa oficiais do OpenStreetMap, inclua um link para a indicação de direitos autorais no mapa. O campo `attribution` do TileJSON pode conter o texto e o link. Quando o globe-map carrega a atribuição da fonte, ela será refletida na coluna de atribuição mencionada anteriormente. Antes da obtenção ou quando o texto exibível não estiver definido nas configurações de distribuição, serão utilizadas as `attributions` especificadas na fonte. [Atribuição do TileJSON](https://github.com/mapbox/tilejson-spec/blob/master/3.0.0/README.md#34-attribution) · [Política de uso de blocos vetoriais da Fundação OSM](https://operations.osmfoundation.org/policies/vector/)

Ao usar diretamente a URL do bloco de mapa, substitua `tileJsonUrl` por `urlTemplate: 'https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt'`. Neste caso, especifique também o intervalo de zoom e a atribuição na fonte. Neste servidor, defina `minZoom: 0`, `maxZoom: 14` e registre o texto e o link de destino de OpenStreetMap em `attributions`.

### Definir a altura dos edifícios

Nas camadas `building` e `buildings`, use `render_height` ou `height` para a altura do telhado. A altura da base é definida por `render_min_height` ou `min_height`, sendo 0 m quando omitido. Ambos representam a altura em relação ao terreno. Por exemplo, se o telhado está a 95 m e a base a 15 m, a lateral estende-se da posição 15 m até à posição 95 m em relação ao terreno. [Atributos de edifício do OpenMapTiles](https://openmaptiles.org/schema/#building)

![Mapa com vista oblíqua da frente da estação de Nagoya, mostrando os telhados e laterais dos edifícios com altura definida para 5 m](../../images/openstreetmap-vector-buildings.png)

[Dados cartográficos © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

O modo padrão dos edifícios é `"extruded"`. Para cada grupo, a distância até a câmera e a altura dos edifícios determinam se eles aparecem em 3D. Se as sombras estiverem ativas, o cálculo também considera o comprimento delas. Entre edifícios de mesma altura, aparecem primeiro em 3D os mais próximos do centro da tela na vista vertical e os do primeiro plano na vista inclinada. Ao deslocar o mapa, o cálculo é refeito.

Edifícios distantes que aparecem pequenos em altura e sombra na tela, ou edifícios que não cabem na memória disponível para exibição tridimensional, terão apenas seu contorno desenhado no terreno. A seleção é possível em ambas as visualizações usando `pickBuilding`.

Para exibir todos os edifícios em plano, especifique `buildingMode: "flat"` ao criar a camada ou chame `basemap.setBuildingMode("flat")`. Ambos desenham a silhueta do edifício na superfície do terreno, deixando as praças internas intactas. Você pode retornar à exibição tridimensional usando `basemap.setBuildingMode("extruded")`.

É possível especificar uma altura fictícia para edifícios sem altura registrada usando `fallbackHeightMeters`. Se omitido, o valor padrão é 0 m, e a forma do edifício é pintada sobre a superfície do terreno. Se houver um atributo de altura, esse valor é utilizado. No exemplo acima, como é usada uma altura fixa, os edifícios do Shortbread sem altura registrada terão uniformemente 5 m. [Camada de edifícios do Shortbread](https://shortbread-tiles.org/schema/1.0/#layer-buildings)

Para obter uma visualização estimada idêntica à do demo OSM, especifique uma altitude de referência positiva e `fallbackHeightMode: 'density'`. A referência é aumentada até o dobro conforme a área ocupada pelos edifícios no bloco de mapa original, e a altura de cada edifício é ajustada para entre 0.5 e 1.5 vezes esse valor. As cores também variam ligeiramente por edifício. Os edifícios que se estendem até as bordas do bloco de mapa original são renderizados com a altitude de referência e a cor básica especificadas, para que se alinhem com o bloco de mapa adjacente. Em ambos os modos, bordas são adicionadas às bordas externas e aos pátios internos.

Nos edifícios com altura estimada, uma altitude de referência comum especificada por `fallbackHeightMeters` é utilizada ao determinar o escopo da visualização em 3D. O telhado, as faces laterais e as sombras são renderizados com a altura estimada de cada edifício.

O `height` retornado por `pickBuilding` contém a altura do telhado `roofMeters` e a altura da base `baseMeters` em metros. Para edifícios com altura estimada, `estimated` é `true`. A altura configurada pode ser obtida mesmo em visualização plana. Se não houver altura válida como objeto tridimensional, `height` é omitido.

### Escolher o tema e as camadas a exibir

O tema padrão é `'light'`. Você pode alternar para o modo escuro usando `basemap.setTheme('dark')`. Para especificar cores e largura de linha, passe o tema como um objeto. O exemplo a seguir altera as estradas para laranja com base no tema escuro e especifica as propriedades a serem usadas para nomes de locais na ordem do nome em inglês, seguido pelo nome local. Este tema também pode ser salvo como JSON.

```ts
basemap.setTheme({
  base: 'dark',
  layers: {
    streets: { lineColor: '#eea85b', lineWidth: 3 },
    place_labels: { textColor: '#ffefd4', labelFields: ['name_en', 'name'] },
  },
});
```

As chaves de `layers` devem especificar o nome da camada da fonte de distribuição. Para polígonos, use `fillColor`; para linhas, use `lineColor` e `lineWidth`; para pontos, use `pointColor` e `pointRadius`; e para texto, use `textColor` e `textSize`. Para alterar a cor de fundo de todo o tema, especifique `background`. As cores devem estar no formato `#rrggbb`, enquanto largura, raio e tamanho de fonte são em unidades de pixels.

Para restringir a visualização, use `filter`. Se `include` for omitido, todas as camadas serão alvo, e as camadas listadas em `exclude` serão removidas dessa seleção. Certifique-se de que os nomes correspondam exatamente aos nomes das camadas do provedor de dados. Ao criar um mapa, é possível especificar `theme` e `filter` em `addLayer()`, e durante a exibição, é possível aplicar alterações à mesma camada.

```ts
basemap.setFilter({ exclude: ['addresses', 'pois'] }); // Excluir endereços e instalações
basemap.setFilter({ include: ['ocean', 'water_polygons', 'water_lines'] }); // Apenas áreas aquáticas
basemap.setFilter(null); // Retornar a todas as camadas
```

### Desenhar feições individuais separadamente

Para separar as ruas do mapa, adicione uma camada de visualização que referencia a mesma fonte. `sourceLayer` é o nome da camada de origem e `id` é o nome da camada de visualização atribuído pelo aplicativo. O próximo exemplo remove apenas as linhas das ruas do mapa básico e sobrepõe uma linha vermelha. Como os nomes das ruas estão contidos em `street_labels`, eles permanecem no mapa básico.

```ts
basemap.setFilter({ exclude: ['streets'] });
const roads = map.addLayer({
  id: 'highlighted-roads', type: 'line', source: osm, sourceLayer: 'streets',
  paint: { lines: 'lines', color: '#bb3838', width: 3 },
});
```

`roads.setState({ visible: false })` oculta apenas as ruas. Ao pintar polígonos individualmente, especifique `fill`; ao colocar imagens personalizadas em pontos, especifique `icons`. O mapa básico e as camadas individuais compartilham a obtenção de blocos da mesma fonte.

### Consultar os atributos das feições carregadas

`getFeatureIds(sourceLayer, offset, limit)` retorna os IDs das feições carregadas da camada especificada. `offset` é o número de itens a pular desde o início e `limit` é o número de itens a obter de uma vez (máximo 1.000 itens). No próximo exemplo, quando o carregamento e a renderização do mapa estiverem concluídos, seleciona-se uma estrada e exibe-se suas propriedades no console.

```ts
const visible = map.getMvtFeatures(osm);
map.on('idle', () => {
  const [id] = visible.getFeatureIds('streets', 0, 1);
  if (id === undefined) return;
  const road = visible.getFeature('streets', id);
  if (road) console.log(road.originalId, road.properties);
});
```

Com `map.getMvtFeatures(osm)` é possível verificar os blocos de mapa utilizados pela exibição da vista atual. Para verificar os blocos de mapa de todas as vistas que compartilham dados, utilize `osm.getFeatureIds()` e `osm.getFeature()` da fonte. Estradas que atravessam blocos de mapa recebem IDs diferentes para cada bloco. O ID original registrado pelo provedor de distribuição no MVT pode ser obtido via `originalId`. Para feições com ID original omitido, o valor é `undefined`.

Para controlar individualmente a forma de renderização dos caracteres, crie imagens de texto a partir de `properties.name` retornado por `getFeature()` e registre-as com `data.addIcon()`. Atribuir essa imagem a cada ponto nos `pointIds` da feição é feito pelo `setFeatureStyles()` da camada `icons`. Para exibir nomes de estradas ao longo de linhas, registre o caminho com `data.createLineLabelPath()` e passe-o junto com as imagens de texto para `setLineLabels()`. Ao usar caminhos MVT, converta as coordenadas do bloco de mapa em latitude e longitude seguindo o `space` da feição. [Posicionamento de ícones e imagens de texto](./points-and-icons.md)

Com `osm.getState()` é possível verificar se o carregamento está em andamento com `loading` e o conteúdo do erro com `error`. Quando a comunicação for restaurada, chamar `osm.retry()` fará com que os blocos de mapa e as configurações de distribuição que falharam na obtenção sejam carregados novamente.

`basemap.pickBuilding({ x, y })` seleciona um edifício a partir das coordenadas de pixel CSS no canvas. O `footprintId` do valor de retorno identifica individualmente a silhueta de cada edifício incluída no bloco de mapa. Se a silhueta for a mesma, o mesmo ID é retornado, independentemente de qual parte (telhado, lateral ou vista plana) for selecionada. Em pátios internos ou locais sem edifícios, `undefined` é retornado.

Em alguns blocos de mapa, as formas externas de vários edifícios são agrupadas em uma única feição. Nesse caso, cada forma externa possui um `footprintId` diferente, enquanto o `id` e as propriedades da feição original são comuns. Ao consultar as propriedades originais, passe `sourceLayer` e `id` para `getFeature()`. Edifícios divididos em blocos de mapa distribuídos adjacentes recebem um ID de forma externa diferente para cada bloco de mapa.

```ts
const hit = basemap.pickBuilding(point);
if (hit) {
  const feature = map.getMvtFeatures(osm).getFeature(hit.sourceLayer, hit.id);
  console.log(hit.footprintId, feature?.properties, feature?.originalId);
}
```

## Consultar e filtrar blocos vetoriais

`readMvtMetadata` lê o TileJSON sem transferir blocos do mapa. Ao trocar de serviço, cancele o pedido anterior com `controller.abort()`. A ausência de `metadata.layers` indica que o serviço omitiu a lista. Uma lista vazia indica que não há camadas disponíveis. Cada intervalo de zoom é a interseção dos intervalos da camada e do serviço. Passe `metadata` à fonte para reutilizar a configuração.

```ts
import { readMvtMetadata } from 'globe-map';

const controller = new AbortController();
const metadata = await readMvtMetadata(tileJsonUrl, controller.signal);
for (const [name, range] of metadata.layers ?? []) {
  console.log(name, range.minZoom, range.maxZoom);
}
const source = data.addSource({ id: 'streets', type: 'mvt-xyz', metadata });
```

Para desenhar as ferrovias separadamente, exclua as mesmas feições do mapa base. A largura varia linearmente de 2 pixels no zoom 10 a 6 no zoom 14 e mantém os valores extremos fora do intervalo. As pontes passam acima das vias e os túneis por baixo, com tracejado a partir do zoom 14.

```ts
const rail = ['in', ['get', 'class'], ['literal', ['rail', 'transit']]];
basemap.setTheme({ layers: { transportation: {
  filter: ['!', rail],
  lineWidth: ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 6],
  bridgeFilter: ['==', ['get', 'brunnel'], 'bridge'],
  tunnelFilter: ['==', ['get', 'brunnel'], 'tunnel'],
} } });
const trains = map.addLayer({
  id: 'railways', type: 'line', source: osm, sourceLayer: 'transportation',
  filter: rail, joinBy: ['name', 'class'],
  paint: { lines: 'lines', color: '#606060', width: 2, dash: [4, 2] },
});
```

Use `setFeatureFilter` numa camada `line`, `fill` ou `icons` para mudar a seleção sem recarregar os blocos. Passe `null` para limpar o filtro. Uma expressão inválida mantém a seleção anterior. `getDisplayedFeatureIds()` retorna os IDs selecionados para esse tipo de geometria. Consulte as feições originais com `getMvtFeatures`.

`get` retorna `null` se o atributo estiver ausente. `coalesce` escolhe o primeiro valor não nulo. `geometry-type` retorna `point`, `line` ou `polygon`. `zoom` indica o nível exibido. As comparações preservam os tipos. Use `in` com uma lista `literal`, `all` para exigir todas as condições, `any` para aceitar qualquer uma e `!` para negar. (`==`, `!=`, `>`, `>=`, `<`, `<=`)

`joinBy` liga extremidades sem ambiguidade quando os atributos coincidem, mantendo o tracejado contínuo. Cada trajeto de `getJoinedLines()` contém `featureIds` em ordem e `vertices` geográficos. Passe os vértices a `data.createLineLabelPath`, chame `setLineLabels` e libere a sua referência. A camada mantém a dela. [MVT](../../globe-map/tests/mvt-inspector.html)

## Altura e seleção dos edifícios

A inversão da transição começa na altura exibida. `getBuildingScale()` varia de 0 em planta a 1 na altura total. Passe o `footprintId` de `pickBuilding` a `setBuildingHighlight` para colorir apenas esse contorno nesta vista. Passe `null` para remover o destaque.

```ts
basemap.setBuildingMode('flat', { mode: 'feedback', durationMs: 500 });
const building = basemap.pickBuilding(point);
if (building) basemap.setBuildingHighlight(building.footprintId, '#ff9900');
```
