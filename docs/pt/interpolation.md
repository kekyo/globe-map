# Interpolar o movimento dos pontos

Se o intervalo para atualizar a posição for longo, o ícone pulará para a próxima coordenada. Ao especificar o tempo de interpolação, calcula-se a posição a ser exibida nesse intervalo, permitindo mover o ícone de forma suave. Pode-se escolher entre `feedback`, que move até a coordenada especificada, e `feedforward`, que prevê a próxima posição com base na quantidade de deslocamento desde a última atualização.

## Mover duas setas

Utiliza-se `points` e `icons` até "Colocar marcador no ponto". Ao adicionar o próximo exemplo, as setas superior e inferior moverão simultaneamente da mesma longitude. Pode-se reproduzir quantas vezes desejar com o botão. [Preparação do marcador](./points-and-icons.md#colocar-um-marcador-em-um-ponto)

```ts
const moveMarkers = () => {
  points.replace([
    { id: 'arrival', lng: -16, lat: 6, z: 0 },
    { id: 'prediction', lng: -16, lat: -6, z: 0 },
  ]);
  const startMs = performance.now();
  points.updateMany([
    { id: 'arrival', lng: { value: 0, interpolation: { mode: 'feedback', durationMs: 1600 } } },
    { id: 'prediction', lng: { value: 0, interpolation: { mode: 'feedforward', durationMs: 1600 } } },
  ], startMs);
};

const replay = document.createElement('button');
replay.textContent = 'Mover novamente';
replay.onclick = moveMarkers;
canvas.after(replay);
moveMarkers();
```

A longitude passou de 16° oeste na entrada anterior para 0° na entrada atual, um deslocamento de 16° para leste. A seta de cima para na posição recebida. A de baixo avança mais 16° e para a 16° leste. Ambas usam interpolação linear por 1.600 milissegundos.

![Duas setas movendo-se para leste de 16° Oeste. A seta superior para em 0° de longitude, enquanto a seta inferior avança até 16° de longitude.](../../images/interpolation.webp)

| Seta | No início | Após 800 milissegundos | Após 1 600 milissegundos |
| --- | --- | --- | --- |
| Superior (`feedback`) | 16° Oeste | 8° Oeste | 0° |
| Inferior (`feedforward`) | 16° Oeste | 0° | 16° leste |

## Configuração de hora de atualização e interpolação

O segundo argumento de `updateMany` é medido em milissegundos usando o mesmo relógio de `performance.now()`. Se omitido, usa-se a hora atual. Se passar as próximas coordenadas no meio do caminho, a visualização se moverá da posição atual até o novo ponto final.

Ao passar apenas valores numéricos para o mesmo item no mesmo ponto, a configuração de interpolação anterior é herdada. No próximo exemplo, a interpolação da seta superior é desativada e o deslocamento imediato ocorre para 8° de longitude oeste. As coordenadas em exibição podem ser verificadas no `current` de `getPointState`.

```ts
points.update({ id: 'arrival', lng: { value: -8, interpolation: null } });
console.log(points.getPointState('arrival')?.current.lng);
```

O mesmo formato pode ser usado para a altura da câmera e para a opacidade das camadas. Por exemplo, com `icons.setState({ opacity: { value: 0.5, interpolation: { mode: 'feedback', durationMs: 500 } } })`, a seta torna-se semitransparente ao longo de meio segundo. Como especificar a data e hora de observação para exibir posições passadas é tratado no guia de histórico. [Operar a linha do tempo](./timeline.md)

## Selecionar um trajeto na superfície esférica

Para deslocamentos de longa distância, é possível escolher entre interpolar a longitude e a latitude separadamente ou mover-se ao longo de um arco de grande círculo que passa por dois pontos. Um grande círculo é o círculo resultante da interseção de um plano que passa pelo centro da Terra com a superfície esférica. Abaixo está um exemplo em que a longitude e a latitude de `arrival` são agrupadas em `horizontal` e o movimento ocorre ao longo do arco de grande círculo mais curto.

```ts
points.update({
  id: 'arrival',
  horizontal: {
    path: 'great-circle', value: { lng: 25, lat: 35 },
    interpolation: { mode: 'feedback', durationMs: 2400, easing: { type: 'sine', mode: 'in-out' } },
  },
});
```

O `easing` especifica a variação da velocidade durante o movimento. Aqui, o movimento é mais lento perto do ponto inicial e do final. Ao atualizar com `horizontal`, os valores de `lng` e `lat` da mesma atualização são omitidos. A altura `z` pode ser atualizada independentemente. Se desejar adicionar altura durante o trajeto, especifique a altura a ser adicionada no meio da trajetura em metros na configuração de interpolação de `z`, como `path: { type: 'arc', height: 1000 }`.
