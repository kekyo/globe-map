// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Plugin } from 'vite';

/** Time individual operations in the main-thread painter on a diagnostic run.
 * @returns Test-only instrumentation, excluded from all comparisons of elapsed time. */
export const mvtTileProfile = (): Plugin => ({
  name: 'mvt-tile-profile',
  enforce: 'pre',
  transform(source, id) {
    if (id.endsWith('/src/mvt-footprint-paint.ts')) {
      return {
        code: source
          .replace(
            'if (count === 2048) flush();',
            "if (count === 2048) window.__measureBatch('building','split',flush);"
          )
          .replace(
            'append(group.fill, shape);',
            "window.__measureBatch('building','append',()=>append(group.fill,shape));"
          )
          .replace(
            'append(group.outline, shape);',
            "window.__measureBatch('building','outline',()=>append(group.outline,shape));"
          ),
        map: null,
      };
    }
    if (!id.endsWith('/src/mvt-cartography.ts')) return;
    const site = (from: string, to: string) => {
      if (source.split(from).length !== 2)
        throw new Error('Missing tile profile site ' + from);
      source = source.replace(from, () => to);
    };
    for (const [name, stage] of [
      ['shapes', 'bounds'],
      ['shapePath', 'path'],
      ['clippedLine', 'labels'],
      ['lineAnchor', 'anchor'],
      ['drawMarker', 'markers'],
    ]) {
      site(
        'const ' + name + ' = (',
        'const ' +
          name +
          ' = (...args) => measure(' +
          (name === 'shapes' ? 'args[0].part.group' : 'active') +
          ', "' +
          stage +
          '", () => raw' +
          name +
          '(...args));\nconst raw' +
          name +
          ' = ('
      );
    }
    const layer = source.includes('const { space } = tile.part.data;')
      ? 'const { space } = tile.part.data;'
      : 'const { space, coordinates } = tile.part.data;';
    site(layer, 'active = name; ' + layer);
    site(
      "ctx.fill(path, 'evenodd');",
      "measure(active,'fill',()=>ctx.fill(path,'evenodd'));"
    );
    site('ctx.stroke(path);', "measure(active,'stroke',()=>ctx.stroke(path));");
    site(
      'mvtBuildingFootprints(tile, fallback, heightMode)',
      "measure(active,'height',()=>mvtBuildingFootprints(tile,fallback,heightMode))"
    );
    site(
      'const image = await createImageBitmap(canvas);',
      "const task = measure('tile','conversion',()=>createImageBitmap(canvas)); const began=performance.now(); const image=await task; observe('tile','wait',performance.now()-began);"
    );
    site(
      'batch?.flush();',
      "if(batch) measure(active,'flush',()=>batch.flush());"
    );
    source = source.replace(
      /batch\.add\(([^;]+)\);/g,
      "measure(active,'batch',()=>batch.add($1));"
    );
    return {
      code:
        `
      let active;
      const observe = (name,stage,ms) => {
        const stats = window.__tileStats;
        if (!stats) return;
        const row = stats[name+'/'+stage] ??= {n:0,ms:0};
        row.n++; row.ms+=ms;
      };
      const measure = window.__measureBatch = (name,stage,action) => {
        const start = performance.now();
        const result = action();
        observe(name,stage,performance.now()-start);
        return result;
      };
    ` + source,
      map: null,
    };
  },
});

/** Replay the same six physical tiles without network or view selection in the timed region.
 * @param repetitions Number of batches including the cold run. @returns One diagnostic row per batch.
 * @remarks Sent to Playwright by value. The page loads the renderer from the selected checkout. */
export const sampleMvtTiles = async (
  repetitions: number,
  workers: string | undefined
) => {
  const files = [
    '14/14424/6478',
    '14/14424/6479',
    '14/14425/6478',
    '14/14425/6479',
    '14/14426/6478',
    '14/14426/6479',
  ];
  const tiles = await Promise.all(
    files.map(async (key) => {
      const [z, x, y] = key.split('/').map(Number);
      const response = await fetch('/mvt-replay/' + key);
      if (!response.ok) throw new Error('No recording at ' + key);
      return {
        address: { z, x, y },
        bytes: new Uint8Array(await response.arrayBuffer()),
      };
    })
  );
  const load = async (name: string) => await import('/src/' + name + '.ts');
  const { indexMvtTile, decodeMvtLayer } = (await load(
    'mvt-decoding'
  )) as typeof import('../../src/mvt-decoding.ts');
  const { drawMvtTile } = (await load(
    'mvt-cartography'
  )) as typeof import('../../src/mvt-cartography.ts');
  const { mvtTheme } = (await load(
    'mvt-theme'
  )) as typeof import('../../src/mvt-theme.ts');
  const theme = mvtTheme('light');
  const page = window as Window & {
    __tileStats?: Record<string, { n: number; ms: number }>;
    gc?: () => void;
  };
  const heap = () =>
    (performance as Performance & { memory: { usedJSHeapSize: number } }).memory
      .usedJSHeapSize;
  const rows = [];
  if (workers !== undefined) {
    const { createCore } = (await load(
      'core'
    )) as typeof import('../../src/core.ts');
    const { createMvtSourceState } = (await load(
      'mvt-source'
    )) as typeof import('../../src/mvt-source.ts');
    const core = await createCore('auto');
    const noop = () => {};
    const source = createMvtSourceState(
      { type: 'mvt-xyz', id: 'sample', urlTemplate: '/mvt-replay/{z}/{x}/{y}' },
      core,
      noop,
      noop,
      noop,
      noop
    );
    const controller = source.attach(noop, noop);
    const signal = new AbortController().signal;
    const measured = page as Window & {
      __mvtTransition?: { work: (stage: string, began: number) => void };
    };
    try {
      for (const { address } of tiles)
        (await controller.readTile(address, signal)).dispose();
      for (let i = 0; i < repetitions; i++) {
        page.gc?.();
        const initial = heap();
        let peak = initial,
          restoreMs = 0,
          localPaint = 0;
        measured.__mvtTransition = {
          work: (stage, began) => {
            if (stage === 'decode') restoreMs += performance.now() - began;
            else localPaint += performance.now() - began;
            peak = Math.max(peak, heap());
          },
        };
        window.__mvtWorkerStats = [];
        const inputs = await Promise.all(
          tiles.map(({ address }) => controller.readTile(address, signal))
        );
        const start = performance.now();
        const results = await Promise.all(
          inputs.map(async (reader, index) => {
            const result = await controller.paint(
              { reader, names: [...reader.names] },
              theme,
              reader.address,
              512,
              5,
              'flat',
              'density',
              signal,
              () => index
            );
            peak = Math.max(peak, heap());
            return result;
          })
        );
        const ms = performance.now() - start;
        const jobs = window.__mvtWorkerStats;
        if (
          jobs.length !== (workers === '0' ? 0 : tiles.length) ||
          jobs.some(
            (job) =>
              job.image !== (workers !== 'decode') ||
              !Number.isFinite(job.transferMs)
          )
        )
          throw new Error(
            'Unexpected worker fallback or missing timing ' +
              JSON.stringify(jobs[0])
          );
        const decodeMs = jobs.reduce((n, w) => n + w.decodeMs, 0);
        const paintMs = jobs.reduce((n, w) => n + w.paintMs, 0);
        rows.push({
          ms,
          decodeMs,
          paintMs,
          restoreMs,
          mainMs: restoreMs + localPaint,
          workerMs: decodeMs + paintMs,
          transferMs: jobs.reduce((n, w) => n + w.transferMs, 0),
          queueMs: jobs.reduce((n, w) => n + w.queueMs, 0),
          startupMs: i === 0 ? Math.max(0, ...jobs.map((w) => w.startMs)) : 0,
          bytes: jobs.reduce((n, w) => n + w.bytes, 0),
          columns: jobs.reduce((n, w) => n + w.columns, 0),
          peak,
          heapGrowth: peak - initial,
          wasm: core.memory.buffer.byteLength,
          features: results.reduce(
            (n, tile) =>
              n +
              [...tile.layers.values()].reduce((m, l) => m + l.featureCount, 0),
            0
          ),
          labels: results.reduce((n, tile) => n + tile.captions.length, 0),
        });
        for (const result of results) result.dispose();
      }
    } finally {
      delete measured.__mvtTransition;
      controller.dispose();
      source.dispose();
    }
    return rows;
  }
  for (let i = 0; i < repetitions; i++) {
    page.gc?.();
    const profile = (page.__tileStats = {});
    const initial = heap();
    let peak = initial,
      decodeMs = 0,
      paintMs = 0,
      bitmapMs = 0,
      features = 0,
      labels = 0,
      paths = 0;
    const start = performance.now();
    for (const { address, bytes } of tiles) {
      const began = performance.now();
      const layers = new Map(
        [...indexMvtTile(bytes)].map(([name, block]) => [
          name,
          decodeMvtLayer(block, address, name),
        ])
      );
      const decoded = performance.now();
      const painting = drawMvtTile(
        layers,
        theme,
        address,
        512,
        5,
        'flat',
        'density'
      );
      const painted = performance.now();
      const result = await painting;
      bitmapMs += performance.now() - painted;
      decodeMs += decoded - began;
      paintMs += painted - decoded;
      for (const layer of layers.values()) features += layer.featureCount;
      labels += result.captions.length;
      paths += result.painted.length;
      result.image.close();
      peak = Math.max(peak, heap());
    }
    rows.push({
      ms: performance.now() - start,
      decodeMs,
      paintMs,
      bitmapMs,
      features,
      labels,
      paths,
      heapGrowth: peak - initial,
      profile,
    });
  }
  return rows;
};
