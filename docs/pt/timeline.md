# Usar a linha do tempo (recurso experimental)

> Esta funcionalidade ainda é experimental. A API pode ser alterada sem aviso prévio.

Na linha do tempo, é possível seguir a localização mais recente de um ponto ou selecionar um momento no passado para reproduzir o movimento. O provedor assume a responsabilidade pela pesquisa, exibição e notificações de alteração do histórico. Mesmo ao alternar o destino de armazenamento do histórico, a operação de reprodução a partir do aplicativo permanece a mesma.

## Selecionar o destino de armazenamento do histórico

Mesmo compartilhando o `GlobeData` para gerenciar dados geográficos, o `PointView` para gerenciar a exibição de pontos é independente para cada mapa. Ao abrir o mesmo histórico em dois mapas, é possível seguir a localização mais recente em um deles e investigar observações passadas no outro.

```text
Visualização por mapa PointTimelineDisplay
└─ Operações comuns aos provedores PointTimelineProvider
   ├─ Implementação integrada em memória
   ├─ Adaptador padrão
   │  └─ Passar registros externos com TypeScript PointTimelineSource
   └─ Provedor externo que implementa o processamento de visualização
```

| Local e método para registrar observações | Escolha da implementação |
| --- | --- |
| O aplicativo registra em lote as observações locais | Histórico em memória confirmado `PointHistory` |
| O aplicativo registra enquanto recebe observações | Histórico em memória em tempo real `PointLiveHistory` |
| O servidor registra de forma independente, e o aplicativo obtém apenas o necessário para exibição | `PointTimelineSource` e adaptador padrão |
| Decodificação e interpolação realizadas de forma independente de acordo com o formato de distribuição | Provedores externos que implementam diretamente `PointTimelineProvider` |

A implementação embutida avalia o histórico na memória do WebAssembly (WASM). Se os dados externos puderem ser passados como valores TypeScript, o adaptador padrão pode ser encarregado da transferência e liberação para o WASM. O aplicativo não precisa saber quando a fonte externa registra as observações.

[Demonstração da linha do tempo](../../examples/timeline/) é iniciada executando `npm run dev --workspace=examples/timeline` na raiz do repositório. O mapa à esquerda mostra a posição mais recente, enquanto o mapa à direita exibe a posição de reprodução. As fontes externas são simuladas por um servidor Web Worker que roda dentro do navegador.

## Exibir a posição em um momento específico

Utiliza-se o mapa criado com [Colocar marcadores em um ponto](./points-and-icons.md#colocar-um-marcador-em-um-ponto) e a fonte `points`. Especifique a data e hora como o tempo Unix em milissegundos UTC (Tempo Universal Coordenado). Primeiro, criamos o histórico de um ponto que estava a 16° oeste às 12h e a 16° leste 10 segundos depois.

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
slider.setAttribute('aria-label', 'Tempo decorrido desde o início (em milissegundos)');
slider.oninput = () => showTime(startUtc + Number(slider.value));
canvas.after(slider);
showTime(startUtc + Number(slider.value));
```

A primeira visualização é às 12:00:05. A seta aparece no meridiano 0 e se move para os lados ao mover o slider. `maxGapMs` é o limite superior do intervalo de observação que o aplicativo permite para interpolação. Neste exemplo, conecta duas observações pertencentes ao mesmo intervalo `'trip'`. Em uma amostra normal, omitir a interpolação exibirá o valor da observação imediatamente anterior.

Ao carregar arquivos divididos, inicie a importação com `data.beginPointHistory()` e passe cada parte para `append()`. `finish()` retorna o histórico confirmado.

## Alternar para um histórico externo com o mesmo slider

Este é um exemplo que retorna as duas linhas anteriores assincronamente em vez do provedor de origem. Implementa a pesquisa e a leitura de horários e passa ao adaptador padrão usando `data.createPointTimelineProvider()`. Para a posição mais recente, usa uma lista de pontos avaliados, para a exibição do passado, usa registros de observação que incluem antes e depois da posição de reprodução.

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

O slider aponta para o mesmo horário e, ao terminar a obtenção, as setas aparecem na mesma posição. O que muda é o histórico usado na exibição. O processo de copiar registros entre destinos de armazenamento não é incluído. Chamando `display.followLatest()`, segue-se o valor mais recente do histórico. Movendo o slider, retorna-se à exibição do horário especificado.

`seek()` retorna o estado no local. A avaliação também é concluída no local para histórico em memória e intervalos já obtidos. Se for necessária obtenção externa, utilize `subscribe()` para receber a conclusão. Chamar a função de retorno de valor interrompe as notificações.

| Estado | Operações da tela e do aplicativo |
| --- | --- |
| `ready` | A visualização foi confirmada. `count` é o número de feições e `expiredCount` é o número de itens com validade expirada. Você pode verificar coordenadas, altitude, hora de observação original e as horas dos extremos usados na interpolação usando `getSelected(id)`. |
| `pending` | Durante a obtenção, mantém-se a exibição anterior. `requestedTime` é o momento solicitado e é `null` durante o acompanhamento mais recente. `displayedTime` é o momento atualmente exibido. |
| `empty` | Não há pontos que correspondam às condições especificadas. |
| `gap` | Há lacunas no registro. Não interpola através das lacunas. |
| `out-of-range` | O momento especificado está fora do intervalo de registro. |
| `error` | Mantém-se a exibição anterior devido ao falha na obtenção ou na validação da entrada. Verifique `error` e tente novamente com `refresh()`. |

## Botão de reprodução e marcas da linha do tempo

`createTimelineCalculation()` calcula a posição de reprodução. Ao pressionar o botão, a reprodução ocorre do ponto atual até a última observação com o dobro da velocidade, ao pressionar novamente, a reprodução reinicia do início. A solicitação de quadros e a atualização do slider são responsabilidades da aplicação. Neste exemplo, não se sobrepõem os próximos saltos durante a obtenção e, ao final da obtenção, avança-se para a posição correspondente ao tempo decorrido.

```ts
import { createTimelineCalculation, createTimelineMarksCalculation } from 'globe-map';

const playback = createTimelineCalculation(data.heightGrids);
const play = document.createElement('button');
play.textContent = 'Reprodução com o dobro da velocidade';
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
], 'Selecionado');
console.table(marks.layout(startUtc + 5000));
marks.release();
```

No exemplo de marcações, posicionam-se rótulos nas extremidades e no momento de seleção em um eixo temporal com largura de 360 pixels CSS. O valor retornado por `layout()` contém o horário, a largura e a posição de cada rótulo. O texto e o estilo de desenho dos rótulos são definidos pela aplicação.

## Pesquisar os horários de registro anteriores e posteriores

Ao buscar a próxima gravação a partir da posição em 5 segundos, o slider avança até os 10 segundos, onde existe a segunda observação. Como buscas externas podem levar tempo, recebemos o resultado com `await`.

```ts
const nextTime = await display.getAdjacentRecordTime(startUtc + 5000, 'next');
if (nextTime !== null) {
  slider.value = String(nextTime - startUtc);
  showTime(nextTime);
}
```

A direção da busca pode ser escolhida entre `'previous'` e `'next'`. Gravações com o mesmo horário especificado são puladas, e quando não há mais candidatos, retorna-se `null`. O que `getRange()` revela é o intervalo total do histórico mantido, enquanto `getLatestTime()` indica o horário da última observação. Se o prazo de validade da observação for posterior à última gravação, os limites de ambos diferem.

Para pesquisar múltiplos destinos de armazenamento juntos, passe as visualizações de cada mapa para `combinePointTimelines([left, right])`. É possível obter a hora mais recente, as horas de registro anterior e posterior, e o intervalo que cobre tudo a partir das opções de cada histórico. Apenas com as extremidades do intervalo não é possível saber se há registros faltantes ou se há intervalos comuns a todo o histórico.

Ao consultar o histórico e a programação de distribuição em memória, utilize `data.createRecordTimeQuery()`. Passe uma lista de datas e horários, ou os valores de início, fim e intervalo para `data.createRecordTimeSchedule()`, e busque junto com o histórico retornando `{ kind: 'schedule', schedule }`. O `range` é o intervalo de registro, `latestTime` é o horário mais recente, `resolveRange` é o intervalo de exibição incluindo o horário selecionado e `coverageBins` é a operação para verificar a distribuição dos registros divididos por largura especificada. Ao terminar, chame `release()` tanto para a consulta quanto para a programação de distribuição. [Busca do horário de registro](../../globe-map/src/record-time-types.ts)

## Investigar observações recebidas posteriormente

`receivedUtcTimeMs` indica o instante de recebimento e `eventUtcTimeMs` o da observação. Com `clock: 'event'`, você pode consultar as observações pelo horário original, mesmo que cheguem atrasadas. No exemplo, a observação feita aos 5 segundos chega aos 11 segundos. Criar uma nova exibição da linha do tempo fecha automaticamente a anterior na mesma vista.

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

A longitude no instante 2,5 segundos muda de 8° Oeste para 9,5° Oeste, e o próximo registro muda de 10 segundos para 5 segundos. A observação mais recente permanece em 10 segundos. Ao receber notificações de adição ou correção de registros, as visualizações do instante especificado são reavaliadas no mesmo instante. Durante o acompanhamento mais recente, os valores mais recentes são relidos.

Para fixar os resultados de observação em exibição, chame `display.pin()` após a conclusão da obtenção. Se uma notificação de alteração chegar durante a fixação, `display.getState().stale` tornará-se `true`. Para refletir as alterações, desfaça a fixação usando `display.unpin()`.

`accept()` recebe todos os pontos naquele momento. Se apenas as diferenças de adição, atualização e remoção chegarem, use `acceptBatch()`. O período de retenção e o limite de memória podem ser escolhidos pela aplicação. Se pesquisar pelo horário de recebimento, especifique `clock: 'arrival'`. Mesmo durante o período em que o registro está parado, os valores mais recentes podem mudar.

### Parar a reprodução

`pointView.followSource()` fecha a visualização do histórico e retorna o mapa para a fonte original `points`. Para fechar apenas a visualização, use `display.release()`. Ambos encerram a assinatura e a obtenção pendente dessa visualização. Libere o histórico compartilhado apenas após o último usuário tê-lo finalizado.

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

## Criar provedores externos em TypeScript

### Conectar-se ao distribuidor

A partir daqui, usamos um exemplo independente com o [cliente de comunicação do demo](../../examples/timeline/providers/server-client.ts). Coloque a função a seguir em `examples/timeline/providers/source.ts`. Se você estiver usando sua própria fonte, substitua o destino de conexão de cada método. Passe um `signal` para o processamento de comunicação para que seja possível cancelar quando a obtenção não for mais necessária.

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

Conecte-se da seguinte maneira a partir de um aplicativo que tenha um globo terrestre e uma fonte de feições. O início do intervalo para testar o atraso no demo é 0 milissegundos. Ao alinhar a vista ao redor da Estação de Nagoya, é possível verificar a feição no momento de 2,5 segundos.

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

### Escolha o formato do resultado da leitura

`read()` retorna um dos seguintes para uma única solicitação. Se `request.time` for `null`, é o mais recente. `request.interest` é a região e o intervalo de tempo, e `request.options` são as condições de exibição como interpolação e validade.

| Formato | O que o fornecedor retorna | Opções no demo |
| --- | --- | --- |
| `PointTimelineSnapshot` | Todos os pontos e informações de observação avaliados para o momento especificado e a região de interesse. Cada ID é incluído apenas uma vez. | External / Snapshot |
| `PointTimelineWindow` | Registros de observação que podem ser restaurados em um intervalo contínuo contendo o momento especificado. O adaptador padrão interpola em WASM. | External / Window |

Ao retornar uma lista de pontos, a determinação da interpolação e da expiração é feita pelo provedor de dados. Mesmo para resultados sem pontos, distinga `empty`, `gap` e `out-of-range`. Em caso de falha na comunicação, lance uma exceção.

Para reprodução contínua, a obtenção por intervalo é mais adequada. `windowMs` é a largura de tempo para pré-carregamento centrada na posição de reprodução. O intervalo retornado deve estar dentro do escopo solicitado e ser delimitado por lacunas de registro, mudanças de referência de hora (`clock`) ou transições entre gerações ao reiniciar o registro (`generation`). Para acompanhamento em tempo real, retorne uma lista de pontos.

Para os pontos presentes no início do intervalo, inclua a observação imediatamente anterior e os pontos sem marca de tempo. Preserve as exclusões no intervalo, a ordem das observações simultâneas e a primeira observação posterior necessária para interpolar no fim do intervalo. Se um ponto foi excluído e cadastrado novamente, indique em `lifetimes` a qual cadastro do ponto pertence a primeira observação enviada. Por padrão, a contagem começa em 1. Preserve o `segment` que indica a continuidade do movimento, a validade, a hora de emissão e o método de interpolação originais.

O adaptador padrão mantém apenas um intervalo por visualização. Se o histórico exceder o limite de `maxBytes`, o intervalo é liberado após a visualização. É possível verificar o número de chamadas, o número de reutilizações, a quantidade armazenada e a capacidade total de memória do WASM usando `past.getCacheStats()`.

### Adicionar notificações de atualização

Após criar o `reader` do exemplo de conexão, adicione o código a seguir e passe `updating` como o primeiro argumento de `createPointTimelineProvider()`. A implementação do [demo](../../examples/timeline/providers/demo-source.ts) também recebe notificações da mesma maneira.

```ts
import type { PointTimelineSource } from 'globe-map';

const updating: PointTimelineSource = {
  ...reader,
  subscribe: (interest, listener) => client.subscribe(interest, listener),
  subscribeIndex: listener => client.subscribeIndex(listener),
};
```

O `subscribe()` inicia a subscrição antes da primeira leitura. O emissor deve chamar `listener()` apenas após se tornar capaz de ler registros modificados. O retorno do `setInterest()` permite alterar as condições de subscrição, e o `release()` permite cancelar a subscrição. Mesmo durante a reconexão, notificações permitem capturar alterações ocorridas durante a desconexão. Para emissores sem notificações, o aplicativo pode chamar `past.refresh()`.

Quando apenas o horário mais recente ou o intervalo de registro mudarem fora do mapa, qualquer `subscribeIndex()` pode notificar sobre as alterações nos resultados da pesquisa. O aplicativo pode assinar apenas essa notificação usando `past.subscribeIndex?.(listener)`.

### Selecione as atualizações relacionadas ao mapa

Um bloco de mapa é chamado de tile e consiste em um quadrado da superfície terrestre dividido por latitude e longitude. O `getTimelineTiles()` seleciona os blocos que cobrem a superfície terrestre visível com margens, considerando a inclinação e rotação da perspectiva. Após criar o `past` no exemplo de conexão, adicione o código a seguir.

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

As aeronaves visíveis do outro lado da superfície são rastreadas especificando o ID em `trackedIds`. Se não for possível restringir a área com segurança, é possível assinar o mundo inteiro definido nas configurações iniciais. Ao alterar a área, uma nova lista é obtida, portanto pontos imóveis também são exibidos.

O servidor notifica alterações que afetam os blocos de mapa e intervalos de tempo em assinatura. A notificação também se aplica quando um ponto sai da área ou quando a rota atravessa a área mesmo com as extremidades fora dela. Em correções ou exclusões, a rota é verificada antes e depois da alteração. [Exemplo de seleção de destino](../../examples/timeline/server/subscriptions.ts)

Ao final, pare a monitorização do mapa com `offView()` e `offIdle()`, e feche a visualização com `past.release()`. Quando não houver mais visualizações que utilizem o cliente de comunicação, chame `client.release()`.

### Implemente também o processamento de visualização

A [implementação de External / Custom](../../examples/timeline/providers/demo-provider.ts) implementa diretamente o `PointTimelineProvider`. Com `createDisplay(target)`, cria um `PointTimelineRenderer` para cada mapa, assumindo a responsabilidade pela pesquisa temporal, obtenção, subscrição e gestão da verificação e do cache necessários.

O método `render(request, signal)` usa a solicitação recebida diretamente para passar o resultado uma única vez para o destino de renderização `target`. Para listas avaliadas, use `target.snapshot()`, e para histórico confirmado, use `target.history()`. Se precisar passar resultados selecionados do histórico em andamento, use `target.latest()` para o valor mais recente e `target.evaluation()` para avaliações em momentos específicos. [Interface pública](../../globe-map/src/point-timeline-types.ts) · [Visualização do histórico em andamento](../../globe-map/src/point-live-projection-types.ts)

O destino da renderização é propriedade da vista. O histórico e os resultados de seleção no WASM são limitados aos criados com o mesmo `GlobeData`. O destino da renderização empresta os resultados apenas durante chamadas síncronas. Libere históricos e resultados de seleção temporários criados por você no `finally` e, ao fechar a visualização, encerre as assinaturas e comunicações com o `release()` do renderizador.
