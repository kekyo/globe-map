# Exibir ícones e rótulos nos pontos

Registre o ID e as coordenadas do ponto na fonte `points` e renderize imagens na camada `icons`. Ao sobrepor múltiplas camadas na mesma fonte, é possível exibir imagens de tamanhos e orientações diferentes no mesmo ponto.

## Colocar um marcador em um ponto

Adicionar o exemplo a seguir ao final do `main.ts` do tutorial, que desenha um quadrado no equador, fará com que uma seta amarela apareça à esquerda do quadrado. Este exemplo desenha a seta no navegador, caso você tenha uma imagem em mãos, pode passar o URL dela para `image` em `addIcon`. [Desenhar um quadrado no globo terrestre](./tutorial.md#desenhar-um-quadrado-no-globo)

```ts
const symbol = document.createElement('canvas');
symbol.width = symbol.height = 24;
const pen = symbol.getContext('2d')!;
pen.fillStyle = '#ffeb74';
pen.beginPath();
pen.moveTo(12, 1);
pen.lineTo(22, 22);
pen.lineTo(12, 17);
pen.lineTo(2, 22);
pen.closePath();
pen.fill();
const arrow = await data.addIcon({ id: 'arrow', image: pen.getImageData(0, 0, 24, 24) });

const points = data.addSource({ id: 'vehicles', type: 'points' });
points.add([{ id: 'vehicle', lng: -16, lat: 4, z: 0 }]);
const icons = map.addLayer({
  id: 'markers', type: 'icons', source: points,
  style: { image: arrow, width: 24, height: 24, mode: 'billboard' },
});
```

O `billboard` padrão está voltado para a tela, enquanto o `surface` segue a superfície do globo terrestre. As unidades de `width` e `height` são, por padrão, pixels CSS. Para desenhar em tamanho real, especifique `sizeUnit: 'meters'`. A posição dentro da imagem sobreposta às coordenadas do mapa pode ser especificada com `anchor`, onde `[0.5, 0.5]` é o centro e `[0.5, 1]` é o centro da borda inferior.

## Mover um ponto

Ao especificar o mesmo ID e atualizar a posição, a seta se move para a direita do quadrado. A orientação da seta pode ser alterada na camada. A `rotation` de cada ponto é um ângulo no sentido horário.

Ao girar uma seta com uma direção geográfica, especifique um ângulo horário com o norte como 0 graus na propriedade `rotation`. Por exemplo, uma seta apontando para o leste tem `rotation: 90`. A orientação do billboard pode ser escolhida com `rotationAlignment`.

- `icons.setStyle({ mode: 'billboard', rotationAlignment: 'bearing' })` subtrai o azimute da câmera da direção de movimento. Se o leste estiver no topo da tela, uma seta apontando para o leste ficará voltada para cima e manterá seu ângulo mesmo com mudanças apenas na inclinação do mapa.
- `icons.setStyle({ mode: 'billboard-perspective', rotationAlignment: 'map' })` projeta a direção de cada ponto na tela. Mesmo quando a vista é inclinada, a ponta da seta aponta para a direção de movimento na tela.

O padrão `rotationAlignment: 'image'` gira com base na direção superior da imagem.

```ts
points.update({ id: 'vehicle', lng: 16, lat: 4 });
icons.setFeatureStyles([{ id: 'vehicle', rotation: 90 }]);
```

Para remover pontos, use `points.remove(['vehicle'])`. Para ocultar os ícones mantendo os pontos, especifique `icons.setState({ visible: false })`.

## Listar os nomes dos pontos

Informações associadas a feições, como nomes, podem ser armazenadas nos `attributes` do ponto. O próximo exemplo define um nome e assina as alterações para que possam ser usadas na lista ao lado do mapa.

```ts
points.update({ id: 'vehicle', attributes: { name: 'Veículo de patrulha' } });
const point = points.observePoint('vehicle', ['attributes']);
const showName = () => console.log(point.getSnapshot()?.attributes?.name);
showName();
const stopName = point.subscribe(showName);
// Chamar stopName() ao fechar a lista.
```

Adicionar `current` aos itens de assinatura também envia alterações nas coordenadas de exibição. Para ler uma vez, use `getPointState(id)`; para ler vários IDs juntos, use `getPointStates(ids)`. Se estiver reproduzindo um histórico em um mapa, realize a mesma operação em relação a `map.getPointView(points)`. [Timeline](./timeline.md)

Os nomes dos pontos e suas coordenadas são compartilhados entre as vistas. As cores e orientações são configuradas por camada. `icons.setStyle(...)` altera os valores padrão da camada, enquanto `setFeatureStyles(...)` adiciona configurações apenas aos pontos especificados. Use `getFeatureStyle(id)` para ler os valores em uso e `clearFeatureStyles([id])` para restaurar os pontos ao seu estado de exibição padrão.

## Atualizar as coordenadas em conjunto

Ao aplicar alterações distintas a múltiplos pontos, passe uma lista com o ID e os itens desejados para cada ponto para `points.updateMany(...)`. O próximo exemplo atualiza simultaneamente a latitude e longitude de um veículo de ronda e a altura do seu depósito.

```ts
points.add([{ id: 'depot', lng: 12, lat: 4, z: 0 }]);
points.updateMany([
  { id: 'vehicle', lng: 16, lat: 4 },
  { id: 'depot', z: 12 },
]);
```

Quando as coordenadas de um mesmo grupo de pontos cheiam repetidamente em colunas de longitude e latitude, registre a ordem previamente com `createCoordinateBatch(ids)` para evitar a necessidade de passar o ID a cada atualização.

```ts
const batch = points.createCoordinateBatch(['vehicle']);
batch.update({ lng: Float64Array.of(16), lat: Float64Array.of(4) });
batch.release();
```

Ao passar apenas a longitude, a latitude e a altura são mantidas. Se o ponto for removido e recriado com o mesmo ID, as atualizações baseadas no registro anterior retornarão `false`. Para atualizar esse ponto, crie um novo registro.

## Seguir um ponto em movimento com a câmera

É possível manter um ponto no centro do mapa, atualizando simultaneamente sua latitude, longitude e orientação. No próximo exemplo, durante um segundo em que uma seta se move enquanto gira 90 graus, a orientação da câmera também muda junto com a seta.

```ts
const t = performance.now();
const smooth = { mode: 'feedback', durationMs: 1000 } as const;
map.setCameraTracking({ source: points, id: 'vehicle', headingLayer: icons });
points.update({
  id: 'vehicle',
  lng: { value: 18, interpolation: smooth },
  lat: { value: 5, interpolation: smooth },
}, t);
icons.setFeatureStyles([{
  id: 'vehicle', rotation: { value: 180, interpolation: smooth },
}], t);
```

Ao seguir apenas a posição, omita o `headingLayer`. Como o mapa utiliza valores interpolados em cada quadro, é possível seguir o mesmo ponto entre entradas de entrada. A referência para o seguimento é a latitude e longitude na esfera de referência da Terra. A altitude e a inclinação podem ser ajustadas do lado da câmera. Se houver múltiplos mapas abertos, é possível selecionar um alvo de seguimento para cada vista. O seguimento pode ser desativado com `map.setCameraTracking(null)`. Ao remover o ponto que está sendo seguido, o seguimento não será retomado mesmo que o mesmo ID seja usado posteriormente.

## Adicionar outra imagem e uma linha de chamada à seta

A posição fixa no mapa dentro da imagem é chamada de âncora. No próximo exemplo, uma pequena seta é posicionada a 36 pixels à direita do centro de cada seta, e ambas são conectadas por uma linha. Como a borda inferior da imagem principal é a âncora, o ponto de início da linha também se move quando a imagem principal é girada. O método de especificação é o mesmo tanto quando a mesma imagem é usada duas vezes quanto quando imagens diferentes são registradas.

```ts
icons.setStyle({ anchor: [0.5, 1] });
icons.setLinkedImages([{
  id: 'pointer', image: arrow, width: 12, height: 12,
  mode: 'billboard', origin: { at: 'center' },
  distance: 36, bearing: 90, order: 1,
  leaderLine: { width: 2, color: [1, 1, 1, 1] },
}]);
const smoothOrbit = { mode: 'feedback', durationMs: 1200 } as const;
icons.updateLinkedImage('pointer', {
  bearing: { value: 180, interpolation: smoothOrbit },
  rotation: { value: 90, interpolation: smoothOrbit },
});
```

O `bearing` é a direção em que o filho é posicionado em relação ao pai, e o `rotation` é o ângulo de rotação em torno do próprio âncora do filho. Se o filho for `billboard` ou `billboard-perspective`, especifique a direção com 0 graus para cima da tela e no sentido horário. Mesmo inclinando o mapa, fazer o filho dar uma volta completa na mesma distância desenha um círculo na tela. Se o filho for `surface`, ele gira no plano da imagem pai, então ao inclinar o mapa, a órbita ao longo da superfície parece encolher na direção da profundidade.

É possível especificar interpolações distintas para a distância (`distance`) e a opacidade (`opacity`). Para usar o âncora do pai como origem, passe `origin: { at: 'anchor' }`; para usar uma imagem secundária como pai, passe `origin: { image: 'pointer', at: 'center' }`. A distância e a largura da linha estão na mesma unidade que o `sizeUnit` da camada.

Para alterar o tamanho da imagem filha, use `icons.updateLinkedImage('pointer', { width: 18, height: 18 })`. Em imagens com linha de chamada, a espessura da linha também pode ser alterada com `leaderLineWidth`. Ao alterar o tamanho da imagem e a espessura da linha, a distância entre pai e filho e a rotação em andamento são mantidas.

A renderização começa pelas imagens com `order` menor. A imagem principal tem ordem 0, enquanto as linhas ficam atrás das imagens nas extremidades. Os modos de exibição do pai e do filho podem ser selecionados individualmente. `surface` desenha as imagens seguindo a superfície do terreno. Tanto `billboard` quanto `billboard-perspective` desenham as imagens paralelas à tela, sendo que o último reflete a direção da imagem conforme a orientação vista pela câmera de cada ponto. Ao colocar caracteres ou símbolos diferentes para cada ponto, especifique as imagens nas imagens secundárias na forma `featureImages: [{ id: 'vehicle', image: arrow }]`. Use `icons.setLinkedImages([])` para remover simultaneamente as imagens secundárias e as linhas.

Para colocar texto sobre uma imagem giratória, especifique `mode: 'parent-image'` na imagem do texto. Neste modo, a direção superior da imagem pai serve como referência para `bearing` e `rotation`. Por exemplo, com `bearing: 90`, o texto posicionado à direita permanecerá exibido no lado direito da imagem, mesmo enquanto o pai gira.

Os rótulos sobrepostos com fundo e texto desta forma são agrupados por ponto e renderizados na ordem do rótulo mais distante para o mais próximo. Quando dois rótulos se sobrepõem, o fundo da frente cobre o texto de trás. Se o fundo for semitransparente, o texto de trás ficará translúcido na mesma proporção. A `order` do texto determina a sequência dentro de um único rótulo, enquanto a `order` do fundo define a ordem de sobreposição do rótulo inteiro com outras imagens.

## Reduzir a opacidade dos ícones com a distância até a câmera

Especifique a distância em que o ícone começa a ficar mais transparente (`startMeters`) e a distância em que desaparece completamente (`endMeters`) em metros para `icons.setDistanceFade`. A distância de início deve ser maior ou igual a zero e a distância de fim deve ser um valor finito maior que a distância de início.

```ts
icons.setDistanceFade({
  startMeters: 8500,
  endMeters: 10000,
  features: [{ id: 'vehicle', startMeters: 4250, endMeters: 5000 }],
});
```

Neste exemplo, os pontos dentro de 8 500 m da câmera são exibidos com a opacidade original, ficam com metade da opacidade a 9 250 m e tornam-se transparentes a partir de 10 000 m. Apenas o `vehicle` começa a ficar mais transparente a partir de 4 250 m e desaparece completamente a 5 000 m.

A distância inclui a diferença de altitude entre a câmera e o ponto. Quando a câmera ou o ponto se movem, a opacidade varia conforme a posição durante a renderização em cada vista. Imagens secundárias e linhas de chamada pertencentes ao mesmo ponto também têm o mesmo coeficiente de opacidade aplicado. A desativação do fade baseado em distância pode ser feita com `icons.setDistanceFade(null)`.

## Escrever texto ao longo de uma linha

Para exibir texto ao longo de uma estrada ou rota marítima, crie uma imagem com o texto na horizontal e registre-a com `addIcon`. O exemplo mostra “Rota” ao sul do quadrado. `width` e `height` são medidas em pixels CSS na tela. O trajeto precisa ser longo o suficiente para acomodar toda a largura do rótulo.

```ts
const labelCanvas = document.createElement('canvas');
labelCanvas.width = 64;
labelCanvas.height = 24;
const ink = labelCanvas.getContext('2d')!;
ink.font = '20px sans-serif';
ink.fillStyle = 'white';
ink.textAlign = 'center';
ink.textBaseline = 'middle';
ink.fillText('Rota', 32, 12);
const caption = await data.addIcon({
  id: 'route-label', image: ink.getImageData(0, 0, 64, 24),
});
icons.setLineLabels([{
  image: caption, width: 64, height: 24,
  path: data.createLineLabelPath([
    { lng: -22, lat: -12 }, { lng: 0, lat: -15 }, { lng: 22, lat: -12 },
  ]),
}]);
```

Os rótulos de rota aparecem no ponto médio do trecho que parece mais longo continuamente na tela e se orientam seguindo as curvas da rota. Ao especificar `placement: 'fixed'` para cada rótulo, é possível fixar sua posição no ponto médio de toda a rota fornecida. Se o centro estiver fora da tela ou oculto pelo relevo, esse rótulo não será exibido. Ao especificar `rotation: 'viewport'`, o texto é mantido horizontal em qualquer configuração.

O caminho retornado por `data.createLineLabelPath` pode ser exibido em outras vistas que utilizam os mesmos dados. O `setLineLabels` substitui todos os rótulos dessa camada de uma vez. Pode ser removido usando `icons.setLineLabels([])`.

![Seta amarela apontando para a direita e a palavra japonesa para “rota” ao longo do caminho.](../../images/marker-and-label.png)

## Selecionar ícones e rótulos

`map.pickSymbol({ x, y })` recebe pixels CSS a partir do canto superior esquerdo da tela de desenho. Retorna o símbolo em primeiro plano no último quadro ou `undefined`. `layerId` identifica a camada. Para `icon`, `id` identifica o ponto. Para `line-label`, identifica o rótulo ou, por padrão, a imagem. Consulte a feição MVT original com `sourceLayer` e `featureId`.

As camadas do mesmo `group` reservam espaço por `priority` decrescente. O valor padrão é 0. Em caso de empate, vence a camada superior. Use `preferredId` para priorizar um símbolo, omita-o para restaurar a ordem ou passe `null` para permitir sobreposições.

```ts
map.setSymbolLayout('cities', { group: 'names', priority: 10 });
map.setSymbolLayout('towns', { group: 'names', preferredId: townId });
map.setSymbolLayout('towns', { group: 'names' });
map.setSymbolLayout('towns', null);
```
