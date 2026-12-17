# Alteração da perspectiva e coordenadas da superfície

A posição da câmera é especificada por longitude `lng`, latitude `lat` e altitude `z`. A longitude e latitude são em graus, e a altitude em metros. No exemplo a seguir, usamos o `map` e o `canvas` do `main.ts` que desenha um quadrado no tutorial. [Desenhar um quadrado no globo terrestre](./tutorial.md#desenhar-um-quadrado-no-globo)

## Mover a câmera

Basta passar a `setView` as propriedades que você quer alterar. O exemplo abaixa a câmera e a gira 25° no sentido horário a partir do norte. O ângulo `pitch` indica a inclinação em direção ao horizonte. A 0°, a câmera aponta diretamente para baixo. O intervalo permitido depende da altitude.

```ts
map.setView({ z: 8_000_000, bearing: 25, pitch: 8 });
console.log(map.getView());
```

O ponto de vista inicial é exibido na posição especificada a partir do primeiro quadro. `setView`, `rotateBy`, `tiltBy` e `scaleAltitude` chegam ao objetivo por padrão em 180 milissegundos. Se o mesmo item for especificado durante o trajeto, a exibição se moverá do valor atual para o novo objetivo. `getView()` retorna o valor de exibição atual, por exemplo, `getViewInterpolationState().bearing.target` retorna a direção do objetivo.

Para alterar o tempo, especifique `cameraMotion: { durationMs: 250 }` ao criar o mapa. Ao especificar `cameraMotion: false`, as operações que não definem interpolação são refletidas imediatamente. Também é possível escolher o comportamento imediato para cada item usando `map.setView({ bearing: { value: 90, interpolation: null } })`.

Para ampliar ou reduzir em torno de um ponto específico da superfície, passe a taxa de ampliação e a posição na tela, como em `map.zoomBy(0.5, { x, y })`. Com uma taxa de ampliação de 0.5, a altitude é reduzida à metade. Se a altitude calculada ficar abaixo da altitude mínima do mapa, o processo para na altitude mínima. Para alterar a altitude mantendo as coordenadas geográficas, use `map.scaleAltitude(0.5)`.

Ao definir limites superior e inferior, especifique ambos em metros durante a criação do mapa, como `limits: { minAltitude: 200, maxAltitude: 8_000_000 }`. Para navegar para altitudes conhecidas a partir de botões como "Ampliar até o quarteirão", use `map.zoomTo(1200)`, e para alterar a orientação em ângulos constantes, utilize `map.rotateBy(15)` ou `map.tiltBy(5)`.

`panBy` e `orientBy` movem o ponto da superfície terrestre capturado para uma posição especificada na tela. `zoomTo` e `zoomBy` mantêm o ponto da superfície terrestre diretamente abaixo do ponteiro em cada quadro. No zoom, a altitude é interpolada logaritmicamente. Girar a roda continuamente multiplica a próxima ampliação pela altitude alvo até então. Quando não é mais possível acompanhar uma posição especificada pelo horizonte ou limite de latitude, o movimento ocorre dentro do alcance rastreável.

## Controles do ponteiro

O seguinte controle de operação torna-se válido com `attachPointerControls(map, canvas)` do tutorial.

| Operação | Movimento do mapa |
| --- | --- |
| Arrastar a superfície terrestre | O ponto capturado segue o ponteiro |
| Rodinha | Aumentar ou diminuir focando na posição do ponteiro |
| Arrastar a superfície terrestre enquanto segura Shift | Alterar a orientação focando no ponto visível no centro da tela |
| Arrastar para cima e para baixo enquanto segura Ctrl | Arraste para cima para inclinar a câmera em direção ao horizonte ou para baixo para voltar a olhar diretamente para o solo |
| Rodinha enquanto segura Ctrl | Alterar a altitude mantendo a latitude e longitude do ponto de vista |

Ao arrastar e girar com Shift, mover rapidamente e soltar faz com que deslize por uma curta distância e pare. Ao inclinar e girar o mapa, o ponto da superfície que estava no centro quando o arraste começou permanece no centro devido à inércia enquanto a rotação ocorre. A velocidade é calculada a partir do tempo e da posição registrados nos eventos do mouse. Quando há menos entradas recentes, durante ajustes finos ou após parar o ponteiro antes de soltá-lo, ele para naquele local. A distância do deslizamento é limitada com base na distância efetivamente percorrida imediatamente antes de soltar. O deslizamento termina com o próximo arraste ou mudança de foco. Para usar a interpolação da câmera enquanto apenas a inércia é interrompida, especifique `cameraMotion: { inertia: false }` ao criar o mapa.

As teclas atribuídas ao arrastar e ao rolagem podem ser alteradas por vista. Chaves separadas são especificadas para rotação e inclinação. Se ambas forem pressionadas e arrastadas, a operação da tecla pressionada primeiro continuará até que o ponteiro seja solto. Quando a ordem de pressão não é conhecida, a inclinação tem prioridade. As teclas disponíveis são `Shift`, `Control`, `Alt` e `Super`. Para a tecla Command ou a tecla Windows, especifique `Super`.

```ts
const controls = attachPointerControls(map, canvas, {
  modifiers: { rotateDrag: "Alt", pitchDrag: "Super", altitudeWheel: "Control" },
});
```

No `GlobeView` do React, a mesma configuração pode ser passada para a propriedade `controls`.

Para interromper temporariamente as interações, chame `controls.release()` retornado por `attachPointerControls`. Chamadas de `setView` ou `zoomTo` de outros componentes continuam funcionando. Para reiniciar as operações de ponteiro, chame novamente `attachPointerControls` no mesmo canvas.

### Gestos de toque

O modo padrão de `attachPointerControls(map, canvas)` é `direct`. Arraste com um dedo para mover o mapa. Se tirar o dedo durante um movimento rápido, o mapa continua se movendo por um instante. Com dois dedos, você segura o ponto da superfície que fica entre eles.

- Afaste os dedos para aproximar a imagem e junte-os para afastá-la. Mova o ponto médio para deslocar o mapa enquanto altera o zoom ou gira.
- Para inclinar a câmera, comece deslizando os dois dedos juntos para cima, em direção ao horizonte, ou para baixo, para voltar à vista vertical. Levante os dedos antes de passar da inclinação para outro gesto.
- O mapa gira apenas o que exceder 15°. Um giro de 20° move o mapa em 5°. A partir daí, é possível fazer pequenos ajustes no sentido contrário. A rotação é suspensa quando a distância entre os dedos fica abaixo de 48 pixels CSS e para ao soltar.

Defina `touch.rotationThreshold` como um ângulo em graus maior ou igual a zero. Defina `touch.rotate`, `touch.zoom` ou `touch.pitch` como `false` para desativar separadamente a rotação, o zoom com dois dedos ou a inclinação.

### Rolagem da página

Em uma página longa, você pode escolher `cooperative` para cada mapa. Deslize um dedo na vertical para rolar a página. Para mover o mapa, encoste os dois dedos antes que a página comece a rolar. [Se o navegador já iniciou a rolagem](https://www.w3.org/TR/pointerevents3/#determining-supported-direct-manipulation-behavior), levante os dedos e toque de novo. A inclinação fica desativada por padrão nesse modo para permitir o movimento vertical do mapa. Use `pitch: true` para ativá-la.

Este exemplo consulta a superfície no local do toque. `onTap` recebe as coordenadas em pixels CSS a partir do canto superior esquerdo da área de conteúdo do canvas.

```ts
const controls = attachPointerControls(map, canvas, {
  touch: {
    mode: 'cooperative',
    onTap: point => console.log(map.pickSurface(point)),
  },
});
```

Dois toques com intervalo de até 300 ms e distância de até 24 pixels CSS reduzem a altitude pela metade em torno do segundo toque. A altitude mínima e a interpolação da câmera seguem as configurações de `zoomBy`.

O dedo pode se mover até 4 pixels CSS durante um toque sem mover o mapa. Um toque simples chama `onTap` uma vez após o prazo para o toque duplo. Toques duplos, arrastos e gestos com dois dedos não acionam a função. Use `doubleTapZoom: false` para desativar o zoom por toque duplo e receber a notificação de cada toque ao levantar o dedo.

## Consultar um ponto ao clicar

`pickSurface` retorna a longitude, latitude e altitude da superfície renderizada a partir de uma posição na tela. Retorna `null` se apontar para o espaço ou fora do canvas. O próximo exemplo pode ser usado em um canvas sem bordas, margens internas ou transformações CSS.

```ts
canvas.addEventListener('click', (event) => {
  if (event.pointerType === 'touch') return; // Trate a seleção por toque em onTap.
  const rect = canvas.getBoundingClientRect();
  const ground = map.pickSurface({
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  });
  if (ground) console.log(ground.lng, ground.lat, ground.z);
});
```

As coordenadas de tela têm como origem o canto superior esquerdo da área de renderização do canvas, com unidades em pixels CSS. Para obter apenas latitude e longitude, use `unproject`; para obter a posição na tela a partir de latitude e longitude, use `project`. O `project` também retorna `null` se o ponto não for visível.

Para vincular outra interface de usuário às mudanças de perspectiva, você pode receber a perspectiva após a alteração usando `map.on('viewchange', listener)`. Chamar a função de valor de retorno cancela a assinatura.

Para interfaces de usuário que desejam mostrar simultaneamente o objetivo e a posição atual do movimento, pode-se usar `map.observeViewInterpolation()`. Leia `z.current` e `z.target` com `getSnapshot()` e assine as mudanças com `subscribe`. Se quiser atualizar as coordenadas da tela para o próximo quadro de renderização imediatamente após alterar o tamanho de exibição do canvas, chame `map.resize()`.
