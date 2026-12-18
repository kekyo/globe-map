# Iluminação, céu estrelado e qualidade de renderização

É possível fixar a direção da luz em relação à câmera ou especificar uma data e hora para iluminar a superfície a partir da direção do sol. O exemplo a seguir é adicionado ao `main.ts` do tutorial, que desenha um quadrado na linha do equador. [Desenhar um quadrado no globo terrestre](./tutorial.md#desenhar-um-quadrado-no-globo)

## Alternar entre dia e noite

Posicione a câmera de frente para o equador, perto da longitude 0°. Compare a superfície ao meio-dia de 20 de março e 12 horas depois. Informe em `utcTimeMs` o horário Unix em milissegundos no tempo universal coordenado (UTC).

```ts
const noon = Date.UTC(2026, 2, 20, 12);
const midnight = noon + 12 * 60 * 60 * 1000;
map.setLighting({ mode: 'sunlight', utcTimeMs: noon, ambient: 0.12, softness: 0.2 });
map.setStars({ ...map.getStars(), brightness: 0.6 });

const changeTime = document.createElement('button');
changeTime.textContent = 'Alternar entre dia e noite';
let isDay = true;
changeTime.onclick = () => {
  isDay = !isDay;
  map.setSunlightTime(isDay ? noon : midnight);
};
canvas.after(changeTime);
```

![Globo terrestre visto da mesma latitude e altitude. À esquerda, à meia-dia, a superfície azul está clara, à direita, 12 horas depois, a superfície está escura.](../../images/sunlight.png)

`ambient` é a luminosidade de locais onde a luz não incide diretamente, e `softness` é a suavidade das transições entre luz e sombra. A data e hora mudam quando o aplicativo chama `setSunlightTime`. Ao mover a perspectiva, a direção do sol em relação à data e hora especificada é mantida. O `fixed` usado no tutorial fixa a luz na direção vista pela câmera. Para desenhar a cor original dos blocos de mapa como estão, use `map.setLighting({ mode: 'none' })`.

O céu estrelado pode ser configurado separadamente da iluminação da superfície. Como `setStars` recebe um conjunto completo de configurações, ao alterar apenas algumas partes, herde os valores atuais usando `getStars()`.

Para exibir as configurações de iluminação na tela, leia o valor atual usando `getLighting()`. Se quiser vincular o painel de configurações ao mapa, pode assinar `observeLighting()` e `observeStars()`. Ambos notificam quando as configurações mudam, então não é necessário reescrever o painel de configurações a cada movimento da câmera.

## Sombreamento dos edifícios e sombras projetadas por eles

Ao definir a iluminação como `fixed` ou `sunlight`, paredes e telhas voltadas para a luz ficam mais claras. Paredes voltadas para longe da luz também apresentam diferenças de brilho de acordo com a orientação da superfície. Funciona com edifícios MVT e com a camada `fill` com altura especificada.

Para renderizar as sombras que os edifícios projetam no chão ou em edifícios vizinhos, especifique `shadowStrength`. Mesmo para o mesmo edifício, superfícies onde a luz é bloqueada, como paredes de pátios internos, também receberão sombras.

```ts
map.setLighting({
  mode: 'fixed',
  directionToLight: [-0.6, 0.6, 1],
  ambient: 0.25,
  softness: 0.2,
  extrusionShading: true,
  shadowStrength: 0.75,
});
```

`shadowStrength` especifica a intensidade da sombra em um intervalo de 0 a 1. O valor padrão é 0, o que omite o processamento para desenhar sombras. Com 1, apenas a luminosidade especificada por `ambient` permanece em superfícies onde a luz é completamente bloqueada.

Para desenhar o contorno da sombra com mais detalhes, use `map.setQuality({ shadowQuality: 'high' })`. A imagem para sombras passa de 1024×1024 pixels para 2048×2048 pixels, aumentando o uso de memória da GPU e a carga de renderização. Durante a exibição, é possível retornar ao padrão com `map.setQuality({ shadowQuality: 'standard' })`. No exemplo OSM, `Cast building shadows` exibe as sombras e `High-quality shadows` alterna a qualidade da imagem.

Ao definir cores fixas para paredes e telhados, defina `extrusionShading` como `false`. As paredes ficarão mais escuras que os telhados, e a intensidade das sombras projetadas pelos edifícios continua sendo ajustada por `shadowStrength`.

## Qualidade e tamanho de renderização real

`setQuality` recebe o item que deseja alterar. No exemplo a seguir, o limite da razão de pixels usada na renderização é definido como 1. Mesmo em telas de alta densidade, o tamanho de exibição do globo terrestre é determinado pelo tamanho especificado via CSS.

```ts
const stopInfo = map.on('render', () => {
  const info = map.getRenderingInfo();
  console.log(info.width, info.height, info.wasm, info.antialias);
  stopInfo();
});
map.setQuality({ maxPixelRatio: 1, textureFiltering: 'trilinear' });
```

`width` e `height` são o número real de pixels do buffer de renderização. `tileResolutionScale` é o fator de escala que determina o nível de detalhe das imagens de bloco raster em relação à tela. `geometryErrorPixels` especifica o erro na tela permitido ao aproximar superfícies curvas com triângulos. Quanto menor o valor, mais detalhada a forma necessária.

`createGlobeData({ wasm: 'auto' })` escolhe `'simd'` se o navegador suportar SIMD para processar múltiplos valores em uma única instrução, caso contrário escolhe `'scalar'`. `'auto'` é o valor padrão. Em cada vista que usa esses dados, é possível verificar o método escolhido com `map.getRenderingInfo().wasm`.

Para suprimir a serrilhatura dos contornos, especifique `antialias` nas `options` de `data.createGlobeMap(canvas, options)`. A aplicação ocorre quando o canvas obtém pela primeira vez o contexto WebGL2. A renderização de múltiplas amostras do globe-map requer a extensão `OES_shader_multisample_interpolation`. O tutorial especifica `antialias: false`. [Especificações de extensões WebGL](https://registry.khronos.org/webgl/extensions/OES_shader_multisample_interpolation/) · [Opções de inicialização do globo terrestre](../../globe-map/src/types.ts)

## Medir a renderização nas mesmas condições

O `createBenchmark` em `globe-map/benchmark` permite medir múltiplos quadros especificando o número de pontos, o número de atualizações e o movimento da câmera. Prepare um PNG usado em "Exibir blocos raster" em `public/tiles/0/0/0.png` e adicione o próximo exemplo. O canvas de medição também desativa o antialiasing com `getContext` inicialmente. [Preparação dos blocos de amostra](./sources-and-layers.md#exibir-blocos-raster)

```ts
import { createBenchmark } from 'globe-map/benchmark';

const benchCanvas = document.createElement('canvas');
benchCanvas.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(benchCanvas);
benchCanvas.getContext('webgl2', { alpha: false, antialias: false });

const session = await createBenchmark(benchCanvas, {
  wasm: 'scalar', pointCount: 200, updatedPointCount: 100,
  seed: 1, warmupFrames: 5, frames: 30, cameraMotion: true,
  reference: 'local-example',
  source: {
    tilingScheme: 'web-mercator', urlTemplate: '/tiles/{z}/{x}/{y}.png',
    tileSize: 256, minZoom: 0, maxZoom: 0,
  },
  onState: (state) => {
    if (state === 'completed' || state === 'aborted') {
      const report = session.getResult();
      console.log(report?.valid, report?.frames.length, report?.reason);
    }
  },
});
session.start();
window.addEventListener('pagehide', () => session.release(), { once: true });
```

Registra 30 quadros, excluindo os primeiros 5 quadros. Ao completar a execução, `true` e `30` são exibidos no início do console. Se a aba for ocultada ou as dimensões do canvas forem alteradas durante a medição, o registro é interrompido e a razão é incluída nos resultados. Ao comparar, utilize o mesmo bloco de mapa, número de feições, tamanho da tela e semente de números aleatórios, e nomeie o `reference` com um nome que permita identificar o ambiente ou a compilação.

Se você deseja medir fontes ou operações de câmera usadas na prática no aplicativo, utilize o mesmo `globe-map/benchmark` com `createObservedGlobeData`. Registre os dados, crie uma vista com `createObservedView` e inicie o registro com `setRecording(true)` no valor de retorno, assim, você receberá os valores de medição para cada quadro via callback. Com `resources()`, é possível verificar a memória e os recursos de renderização naquele momento. Se você deseja medir apenas o cálculo do tempo de reprodução ou das marcas de escala, utilize `createObservedTimelineCalculation` e `createObservedTimelineMarksCalculation`. [Argumentos e valores de retorno da API de medição](../../globe-map/src/benchmark.ts)

## Medir comandos de desenho e tempo de GPU

Chame `startGpuMeasurement()` em uma vista criada com `createObservedView`. Este exemplo mede a primeira renderização em um novo canvas. É possível medir cada vista independentemente de `setRecording`.

```ts
import { createObservedGlobeData } from 'globe-map/benchmark';

const surface = document.createElement('canvas');
surface.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(surface);
const dataset = await createObservedGlobeData();
const view = dataset.createObservedView(surface, {
  view: { lng: 0, lat: 0, z: 12000000, bearing: 0 },
}, () => {}, () => {});
try {
  const interval = view.startGpuMeasurement();
  await new Promise<void>((resolve) => {
    const off = view.map.on('idle', () => {
      off();
      resolve();
    });
  });
  const result = await interval.stop();
  console.log(result.drawArrays, result.drawElements, result.submitMs);
  console.log(result.peakTextureBytes, result.samples, result.status);
} finally {
  view.map.release();
  dataset.release();
}
```

`stop()` interrompe a contagem imediatamente. Aguarde o resultado antes de começar outra medição. O limite de espera padrão é de cinco segundos. Use `startGpuMeasurement(1000)` para reduzi-lo a um segundo.

| Métrica | Interpretação |
| --- | --- |
| Comandos de desenho | `drawArrays` e `drawElements` contam os comandos comuns. `drawArraysInstanced` e `drawElementsInstanced` contam os comandos que desenham várias instâncias. |
| Tempo de CPU | `submitMs` soma os milissegundos gastos no envio desses quatro tipos de comando. |
| Programas | `programCreations` conta os programas criados durante a medição e `programs` os que restam ao final. |
| Capacidade das texturas | `textureBytesAtStart`, `textureBytes` e `peakTextureBytes` indicam os valores inicial, final e máximo em bytes. |

O cálculo da capacidade lógica usa as dimensões e os formatos das texturas 2D RGBA8, RGBA32F, R32F e R32UI. Inclui os níveis de resolução reduzida e a imagem de cores da cena. Exclui a profundidade e os buffers de renderização. A memória física da GPU e a memória do WebAssembly são medidas separadamente. `view.resources().gpu` informa a capacidade e o número de programas atuais mesmo fora de uma medição.

`samples` reúne os quadros em ordem. Quando `status` é `ready`, `ms` indica o tempo decorrido na GPU em milissegundos, incluindo a espera entre comandos. Nos demais casos, `ms` é `null` e `status` indica o motivo. Por exemplo, `unsupported` indica a ausência da [extensão de temporização do WebGL](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/), `disjoint` uma descontinuidade do relógio e `timeout` o fim do prazo. Evite outras consultas de tempo simultâneas no mesmo contexto WebGL.

O valor normal de `result.status` é `complete`. Se o contexto for perdido, o valor passa a `context-lost`. Se a vista for fechada, passa a `released`. Em ambos os casos, as consultas pendentes são canceladas. Após restaurar o contexto, você pode iniciar outra medição.

## Relação de sobreposição entre edifícios e rótulos

Por padrão, se houver um edifício à frente, as partes dos nomes de locais e de ruas que se sobrepõem ao edifício ficam ocultas. O tamanho do texto é constante na tela. Os nomes de locais e de ruas em formato MVT e os símbolos de POI estão orientados para a câmera de acordo com a profundidade do ponto onde foram posicionados. As imagens alinhadas ao longo de um trajeto definidas com `setLineLabels()` seguem a profundidade ao longo do trajeto. Os caracteres contidos em imagens raster são renderizados na superfície terrestre junto com a imagem.

Se um ponto que indica uma instalação ou endereço estiver dentro de um único edifício desenhado na mesma base de mapa MVT, o texto e os símbolos permanecem visíveis mesmo sobrepostos ao telhado ou às paredes do edifício. Se houver outro edifício à frente, a área sobreposta será ocultada. Para pontos em pátios internos ou nas fronteiras dos edifícios, bem como para pontos contidos em múltiplos edifícios, utiliza-se a relação de profundidade normal.

Para exibir rótulos visíveis a partir do terreno ou do horizonte também na frente dos edifícios, especifique `labelDepthMode: "overlay"` durante a criação do mapa. Para alternar em um mapa em exibição, use `map.setLabelDepthMode("overlay")` e retorne ao estado original com `"scene"`. No exemplo OSM, a alternância é feita em `Always show labels in front` da exibição vetorial.
