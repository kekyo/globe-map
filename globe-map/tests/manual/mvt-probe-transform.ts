// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Plugin } from 'vite';

// Apply identical observation points to both checkouts, before Vite compiles TS.
// An outdated or ambiguous site must fail the run instead of silently losing data.
const probe = 'window.__mvtProbe?.';
const at = (kind: string, tile: string) =>
  probe + 'tile("' + kind + '", ' + tile + ');';
const before = (site: string, code: string) => [site, code + '\n' + site];
const after = (site: string, code: string) => [site, site + '\n' + code];
const phase = (name: string) =>
  'globalThis.__mvtTransition?.phase?.("' + name + '");';
const phaseSites: Record<string, string[][]> = {
  'globe.ts': [
    after('frame = requestAnimationFrame((timestamp) => {', phase('camera')),
    before('if (selectionDirty) {', phase('select')),
    before('const renderedView = viewState.getView();', phase('prepare')),
    before('target.begin();', phase('scene')),
    before('target.present();', phase('present')),
    after('target.present();', phase('end')),
  ],
  'mvt-label-display.ts': [
    before('const placed =', phase('layout')),
    before('generation++;', phase('glyphs')),
    before('const near = previous[22];', phase('labels')),
    before('    },\n    lose: () => {', phase('scene')),
  ],
};
const transitionSites: Record<string, string[][]> = {
  'mvt-transfer.ts': [
    before(
      'return { bytes, url: response.url || url };',
      'window.__mvtTransition?.received(bytes.byteLength);'
    ),
  ],
  'mvt-basemap.ts': [
    before(
      'const info = metadata!;',
      'window.__mvtTransition?.begin(tile,signal);'
    ),
    before(
      'const layers = new Map<string, MvtTileData>();',
      'let decodeStart = performance.now();'
    ),
    before(
      'const painted = await controller.paint(',
      'window.__mvtTransition?.work("decode", decodeStart, tile);'
    ),
    after(
      'const { image, captions } = painted;',
      'window.__mvtTransition?.images.set(image, parent); window.__mvtTransition?.ready(tile, parent);'
    ),
  ],
  'mvt-cartography.ts': [
    before(
      "const canvas = document.createElement('canvas');",
      'let paintStart = performance.now();'
    ),
    before(
      'const image = await createImageBitmap(canvas);',
      'window.__mvtTransition?.work("paint", paintStart, view);'
    ),
  ],
  'raster-textures.ts': [
    before('gl.texImage2D(', 'const uploadedAt = performance.now();'),
    before(
      "meter?.upload('texture',",
      'window.__mvtTransition?.work("upload",uploadedAt,window.__mvtTransition.images.get(bitmap));'
    ),
  ],
  'raster-display.ts': [
    after(
      'gl.bindVertexArray(null);',
      'window.__mvtTransition?.draw(desired, fade, frameTime);'
    ),
  ],
};
const sites: Record<string, string[][]> = {
  'globe.ts': [
    before(
      'frame = requestAnimationFrame((timestamp) => {',
      'const measuredFrame = ' + probe + 'request();'
    ),
    after(
      'frame = requestAnimationFrame((timestamp) => {',
      probe + 'begin(measuredFrame);'
    ),
    after('target.present();', probe + 'end(measuredFrame);'),
  ],
  'mvt-basemap.ts': [
    before(
      'const layers = new Map<string, MvtTileData>();',
      at('decodeStart', 'tile')
    ),
    before('const painted = await controller.paint(', at('decodeEnd', 'tile')),
    after(
      'const { image, captions } = painted;',
      probe + 'images.set(image, tile);' + at('ready', 'tile')
    ),
    before(
      'const scales = new Map<VectorId, number>();',
      'if (window.__mvtProbe) window.__mvtProbe.center = (u,v) => window.__mvtProbe.images.get(presentedImage(u,v));'
    ),
  ],
  'mvt-cartography.ts': [
    before(
      "const canvas = document.createElement('canvas');",
      at('paintStart', 'view')
    ),
    before(
      'const image = await createImageBitmap(canvas);',
      at('paintEnd', 'view')
    ),
  ],
  'image-store.ts': [
    before(
      'resource.pending = undefined;',
      'if (pending === "image" && status !== 2) ' +
        at(
          'admitted',
          'resource.image && window.__mvtProbe?.images.get(resource.image)'
        )
    ),
  ],
  'raster-textures.ts': [
    before(
      'gl.texImage2D(',
      at('uploadStart', 'window.__mvtProbe?.images.get(bitmap)')
    ),
    before(
      "meter?.upload('texture',",
      at('uploadEnd', 'window.__mvtProbe?.images.get(bitmap)')
    ),
  ],
  'mvt-label-display.ts': [
    before(
      's.canvas.width = Math.max(',
      'const glyphStart = performance.now();'
    ),
    after(
      'paintMvtLabel(s.ctx, label, halo);',
      probe + 'glyph("paint", glyphStart);'
    ),
    before('gl.texImage2D(', 'const glyphUpload = performance.now();'),
    after('s.canvas\n            );', probe + 'glyph("upload", glyphUpload);'),
  ],
  'mvt-geometry.ts': [
    after(
      'core.doubles(pointer, length).set(coordinates);',
      probe + 'geometry(metaOffset + metaLength, decode ? metaLength : 0);'
    ),
    before(
      'if (pointer) core.api.free(pointer);',
      'if (pointer) ' +
        probe +
        'geometry(-(metaOffset + metaLength), decode ? -metaLength : 0);'
    ),
    ['const attributes = () => {', 'const attributes = (field) => {'],
    ...['features', 'paths', 'points', 'originalIds'].map((field) => [
      'attributes().' + field,
      'attributes("' + field + '").' + field,
    ]),
    before(
      'const saved = bytes(metaOffset, metaLength);',
      'const readStart = performance.now();'
    ),
    before(
      'cached = new WeakRef(value);',
      probe + 'recovery(space, group, field, !!decode, readStart);'
    ),
  ],
};

const displaySites: Record<string, string[][]> = {
  'request-selection.ts': [
    before(
      '    },\n    /** @param id DEM slot.',
      probe + 'demand(camera,core,active());'
    ),
  ],
  'vector-collection.ts': [
    after(
      'store = acquirePart(core, part);',
      probe + 'attachBlock(store,part,store.state().featureCount);'
    ),
  ],
  'extrusion-display.ts': [
    [
      "return core.meter ? core.meter.stage('extrusion.build', read) : read();",
      'const started = performance.now(); const mesh = core.meter ? core.meter.stage("extrusion.build", read) : read(); const journal = terrain.geometryJournal(); ' +
        probe +
        'build(store,journal.generation,journal.revision,!!range,mesh.data.byteLength,performance.now()-started); return mesh;',
    ],
  ],
  'globe.ts': [
    before('const light = engine.prepareShadows(', probe + 'gpuStart();'),
    after('target.present();', probe + 'gpuEnd();'),
  ],
  'image-store.ts': [
    before('await load(entry);', at('start', 'entry.tile')),
    before(
      'if (operation === 2) resource.controller?.abort();',
      'if (operation === 2) ' + at('cancel', 'resource.tile')
    ),
    before(
      'resource.pending = undefined;',
      'if (pending === "image" && status !== 2) ' +
        probe +
        'admit(resource.id, resource.image);'
    ),
    before(
      'if (operation === 2) resource.controller?.abort();',
      'if (operation === 3) ' + probe + 'release(id, "planner");'
    ),
    [
      '() => closeImage(resource),',
      '() => { if (resource.image) ' +
        probe +
        'release(resource.id, "dispose"); closeImage(resource); },',
    ],
  ],
  'raster-display.ts': [
    before(
      'gl.uniform1i(fadeMode, region.from ? 2 : 1);',
      'if (frameTime > region.start) ' +
        probe +
        'drawImage(region.to.id); if (region.from && frameTime < region.start + fadeDuration) ' +
        probe +
        'drawImage(region.from.id);'
    ),
    before('gl.uniform1i(fadeMode, 0);', probe + 'drawImage(imageId);'),
  ],
  'raster-fade.ts': [
    before(
      'if (!region) return leaf.image;',
      probe +
        'fade(leaf.image, region?.from, region?.to ?? leaf.image, region?.start, time);'
    ),
  ],
  'mvt-basemap.ts': [
    before('const reader =', 'window.__mvtProbe?.tile?.("readStart",tile);'),
    before(
      'solids.prepare(camera, ground);',
      'const preparedAt = performance.now();'
    ),
    after(
      'solids.prepare(camera, ground);',
      probe + 'elapsed("buildings", preparedAt);'
    ),
    before('solids.render(...args);', 'const drawnAt = performance.now();'),
    after('solids.render(...args);', probe + 'elapsed("buildings", drawnAt);'),
    before(
      'if (view)\n            labels?.render(',
      'const labelsAt = performance.now();'
    ),
    before(
      '        },\n        dispose: () => {\n          labels?.lose();',
      probe + 'elapsed("labels", labelsAt);'
    ),
  ],
};

/** Adds tile and frame timings only to a diagnostic replay.
 * @param detailed Records image lifetime, fade state, layer timing and GPU intervals.
 * @param mode Selects load diagnostics, rotation timings or contributing transition tiles.
 * @param longPan Records settled idle mesh bytes while traversing fresh street tiles.
 * @returns A pre-transform for the checkout served by the manual driver. */
export const mvtProbeTransform = (
  detailed: boolean,
  mode: 'load' | 'rotation' | 'transition',
  longPan: boolean
): Plugin => ({
  name: 'mvt-replay-observation',
  enforce: 'pre',
  transform(source, id) {
    const file = /\/src\/([^/?]+\.ts)(?:\?worker_file.*)?$/.exec(id)?.[1];
    if (!file) return;
    const workers = process.env.MVT_WORKERS;
    if (
      file === 'mvt-source.ts' &&
      source.includes('options.workerCount') &&
      (workers || mode !== 'transition')
    ) {
      const count = workers === 'decode' ? 1 : Number(workers ?? 0);
      if (![0, 1, 2, 3, 4].includes(count))
        throw new Error('Invalid MVT_WORKERS.');
      return {
        code: source.replace(/options\.workerCount(?: \?\? 2)?/, String(count)),
        map: null,
      };
    }
    if (file === 'mvt-worker.ts' && mode === 'transition') {
      source = source
        .replace(
          'const host =',
          'const booted = performance.timeOrigin+performance.now(); const host ='
        )
        .replace(
          'const { id, wire, names, address, style } = data;',
          'const received = performance.timeOrigin+performance.now(); const { id, wire, names, address, style } = data;'
        )
        .replace(
          'result.sent =',
          'result.received=received; result.booted=booted; result.sent ='
        );
      return { code: source, map: null };
    }
    let observations =
      mode === 'transition'
        ? (transitionSites[file] ?? [])
        : mode === 'rotation'
          ? file === 'mvt-basemap.ts'
            ? displaySites[file]
            : []
          : [
              ...(sites[file] ?? []),
              ...(detailed ? (displaySites[file] ?? []) : []),
              ...(longPan &&
              file === 'extrusion-mesh.ts' &&
              source.includes('createExtrusionMeshCache')
                ? [
                    after(
                      'idle.delete(discard);',
                      probe + 'cacheBytes(used,false);'
                    ),
                    after(
                      'while (used > limit) idle.keys().next().value!();',
                      probe + 'cacheBytes(used,true);'
                    ),
                  ]
                : []),
            ];
    if (file === 'mvt-pool.ts' && mode === 'transition')
      observations = [
        before(
          'const worker = create();',
          'const launched = performance.timeOrigin+performance.now();'
        ),
        before('waiting.add(job);', 'job.queued=performance.now();'),
        before(
          'const wire = job!.input.wire.slice();',
          'job.issued=performance.timeOrigin+performance.now(); job.queueMs=performance.now()-job.queued;'
        ),
        before(
          'finish(job, data.result);',
          `
        const r=data.result;
        if(r && !job.signal.aborted) {
          const now=performance.timeOrigin+performance.now();
          const row={id:job.id, tile:job.input.style?.view ?? job.input.address, queueMs:job.queueMs, decodeMs:r.decodeMs,paintMs:r.paintMs??0,
            startMs:Math.max(0,r.booted-launched), transferMs:now-r.sent + r.received-Math.max(job.issued,r.booted),
            bytes:job.input.wire.byteLength, columns:[...r.layers.values()].reduce((n,l)=>n+l.tilePoints.byteLength+l.part.data.coordinates.byteLength,0),
            image:!!r.image, heap:performance.memory.usedJSHeapSize};
          (window.__mvtWorkerStats??=[]).push(row);
        }`
        ),
      ];
    if (file === 'mvt-basemap.ts' && source.includes('handedOff'))
      observations = observations.filter(
        ([site]) =>
          !site.startsWith('const layers =') &&
          !site.startsWith('const painted =')
      );
    if (
      file === 'mvt-painted-tile.ts' &&
      source.includes('await dispatch(') &&
      mode !== 'rotation'
    ) {
      if (workers === 'decode')
        source = source.replace('style: {', 'style: undefined, ignored: {');
      observations = [
        before(
          'const layers = new Map<string, MvtTileData>();',
          mode === 'transition'
            ? 'let decodeStart = performance.now();'
            : at('decodeStart', 'tile')
        ),
        before(
          'let image: ImageBitmap,',
          mode === 'transition'
            ? 'window.__mvtTransition?.work("decode", decodeStart, tile);'
            : at('decodeEnd', 'tile')
        ),
      ];
    }
    if (file === 'mvt-cartography.ts' && source.includes('const offscreen =')) {
      observations = observations.map(([site, replacement]) => {
        const target = site.startsWith('const canvas =')
          ? "const offscreen = typeof document === 'undefined';"
          : site;
        return [
          target,
          replacement
            .replace(site, target)
            .replaceAll('window.__', 'globalThis.__'),
        ];
      });
    }
    if (mode === 'transition' && detailed)
      observations = [...observations, ...(phaseSites[file] ?? [])];
    if (!observations.length) return;
    const points =
      file === 'mvt-geometry.ts' && source.includes('pointLookup')
        ? [
            [
              'pointLookup ??= indexPoints(block, space);',
              'if (!pointLookup) { const began = performance.now(); pointLookup = indexPoints(block, space); window.__mvtProbe?.recovery(space, group, "pointIndex", true, began); }',
            ],
            [
              'return pointLookup(block, index);',
              'const began = performance.now(); const result = pointLookup(block, index); window.__mvtProbe?.point(space, group, began); return result;',
            ],
          ]
        : [];
    if (
      file === 'mvt-basemap.ts' &&
      (mode === 'rotation' || (mode === 'load' && detailed))
    ) {
      // The earlier renderer acquired every resident block inside raster preparation.
      points.push(
        source.includes('blocksByPart.set(part, block);')
          ? after(
              'blocksByPart.set(part, block);',
              'window.__mvtProbe?.blockKeys?.set(part,block.key);'
            )
          : after(
              'for (const { key, part } of tile.buildings) next.set(key, part);',
              'for (const [k,part] of next) window.__mvtProbe?.blockKeys?.set(part,k);'
            )
      );
    }
    for (const [search, replacement] of [...observations, ...points]) {
      if (source.split(search).length !== 2)
        throw new Error(
          'Cannot locate unique MVT observation in ' + file + ': ' + search
        );
      source = source.replace(search, () => replacement);
    }
    if (
      mode === 'transition' &&
      (file === 'mvt-cartography.ts' ||
        file === 'mvt-basemap.ts' ||
        file === 'mvt-painted-tile.ts')
    ) {
      // Charge only the active parts of a slice, excluding the wait for a frame.
      const [stage, key] =
        file === 'mvt-cartography.ts' ? ['paint', 'view'] : ['decode', 'tile'];
      const count = stage === 'paint' && detailed;
      source = source.replace(
        /await (pause|wait);/g,
        (_whole, what) =>
          '{globalThis.__mvtTransition?.work("' +
          stage +
          '",' +
          stage +
          'Start,' +
          key +
          '); ' +
          (count ? phase('pause') + 'try {' : '') +
          'await ' +
          what +
          '; ' +
          (count ? '} finally { ' + phase('resume') + '}' : '') +
          stage +
          'Start=performance.now();}'
      );
    }
    return { code: source, map: null };
  },
});
