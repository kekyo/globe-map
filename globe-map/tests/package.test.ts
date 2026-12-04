// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { verifyPackedGlobe } from './packed-globe-browser.ts';
import { expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';

it('loads globe-map and both Wasm binaries through its packed ESM and CJS public entry points outside the workspace', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'globe-map-package-'));
  const run = promisify(execFile);
  try {
    await run('npm', ['run', 'pack', '--', '--pack-destination', directory]);
    const archive = (await readdir(directory)).find((name) =>
      name.endsWith('.tgz')
    )!;
    await writeFile(
      join(directory, 'package.json'),
      '{"private":true,"type":"module"}'
    );
    await run(
      'npm',
      ['install', '--offline', '--no-audit', '--no-fund', './' + archive],
      { cwd: directory }
    );
    const packagedFiles = await readdir(
      join(directory, 'node_modules/globe-map'),
      {
        recursive: true,
      }
    );
    expect(packagedFiles).not.toContain('examples');
    expect(packagedFiles).not.toContain(join('dist', 'index.html'));
    const consumer = join(directory, 'consumer.mts');
    await writeFile(
      consumer,
      `
      import type { GlobeMap, GlobeDataEvents, GlobeEvents, PointHistory, PointLiveHistory, PointLiveHistorySummary, RecordTimeQuery, RecordTimeSchedule, RecordTimeSource, RecordTimeLatestSource, RecordTimeRange, ResolvedRecordTimeRange, RecordTimeCoverageRun } from 'globe-map';
      import { createHeightGridScope, createTimelineCalculation, type HeightGridFactory, type TimelineCalculation, type TimelineCalculationResult, type TimelineCalculationResources } from 'globe-map';
      import type { HeightGridAcquisition, HeightGridModel, HeightGridSamples } from 'globe-map';
      import { createObservedTimelineCalculation } from 'globe-map/benchmark';
      import { createGlobeData } from 'globe-map';
      import { attachPointerControls, type PointerControls } from 'globe-map/controls';
      declare const canvas: HTMLCanvasElement;
      using data = await createGlobeData();
      const disposable: Disposable = data;
      disposable[Symbol.dispose];
      const initialized: Promise<GlobeMap> = data.createGlobeMap(canvas, {view:{lng:0,lat:0,z:100,bearing:0,pitch:0}});
      const attach = (map: GlobeMap): PointerControls => attachPointerControls(map, canvas);
      // @ts-expect-error Controls require an HTML canvas.
      attachPointerControls(await initialized, 'canvas');
      declare const heightFactory: HeightGridFactory;
      declare const samples: HeightGridSamples, model: HeightGridModel, acquisition: HeightGridAcquisition;
      const copy = samples.read();
      copy.values[0] = 42;
      // @ts-expect-error Readback retains the original sample array.
      copy.values = new Float32Array();
      // @ts-expect-error The model's readback retains its validity mask.
      model.read().validity = new Uint8Array();
      // @ts-expect-error A tile snapshot retains its acquisition generation.
      acquisition.createTiles(null).generation = 0;
      const playbackScope: HeightGridFactory = createHeightGridScope(heightFactory);
      const calculation: TimelineCalculation = createTimelineCalculation(playbackScope);
      const started: TimelineCalculationResult = calculation.start(0, 100, null);
      calculation.advance(0, 0, 1.5, 0.5, 100);
      // @ts-expect-error Latest must be explicit null.
      calculation.start(0, 100);
      // @ts-expect-error Numeric inputs do not accept strings.
      calculation.advance(0, 0, 1, '2', 100);
      // @ts-expect-error Calculation results are immutable.
      started.utcTimeMs = 1;
      const observedCalculation = createObservedTimelineCalculation(playbackScope);
      const calculationResources: TimelineCalculationResources = observedCalculation.resources();
      observedCalculation.setRecording(true);
      observedCalculation.measureInput(() => calculation.start(0, 100, 0));
      calculation.release();
      playbackScope.release();
      declare const finite: PointHistory;
      declare const live: PointLiveHistory;
      declare const map: GlobeMap;
      declare const dataEvents: GlobeDataEvents, viewEvents: GlobeEvents;
      // @ts-expect-error Consumers cannot replace dataset operations.
      data.addSource = map.data.addSource;
      // @ts-expect-error Consumers can call setView but cannot replace it.
      map.setView = () => {};
      // @ts-expect-error The controller owns its release operation.
      attach(map).release = () => {};
      // @ts-expect-error Dataset event entries are read-only.
      dataEvents.sourceschange = undefined;
      // @ts-expect-error View event entries are read-only.
      viewEvents.viewchange = map.getView();
      const summary: PointLiveHistorySummary = live.getSummary();
      const generationRange: { readonly startUtcTimeMs: number; readonly endUtcTimeMs: number } | null = live.generationRange(1);
      live.generationRange();
      // @ts-expect-error Summary results do not enumerate retained ranges.
      summary.ranges;
      // @ts-expect-error Generation is numeric when supplied.
      live.generationRange('1');
      const schedule: RecordTimeSchedule = map.data.createRecordTimeSchedule({ kind: 'list', utcTimesMs: new Float64Array([0, 10]) });
      const regular: RecordTimeSchedule = map.data.createRecordTimeSchedule({ kind: 'range', startUtcTimeMs: 0, endUtcTimeMs: 20, stepMs: 10 });
      const query: RecordTimeQuery = map.data.createRecordTimeQuery();
      const sources: readonly RecordTimeSource[] = [{ kind: 'schedule', schedule }, { kind: 'schedule', schedule: regular }, { kind: 'history', history: finite }, { kind: 'live-history', history: live, generation: 1 }];
      const mixed: number | null = query.adjacentRecordTime(sources, 0.5, 'next');
      const latestSources: readonly RecordTimeLatestSource[] = [{ kind: 'schedule', schedule }, { kind: 'history', history: finite }, { kind: 'live-history', history: live }, { kind: 'live-history', history: live, generation: undefined }];
      const latest: number | null = query.latestTime(latestSources);
      // @ts-expect-error Latest receipts do not accept a selected generation.
      query.latestTime([{ kind: 'live-history', history: live, generation: 1 }]);
      const selectedGeneration = { kind: 'live-history' as const, history: live, generation: 1 };
      // @ts-expect-error Numeric generations are rejected structurally, not only as excess properties.
      query.latestTime([selectedGeneration]);
      const extent: RecordTimeRange | null = query.range(sources, 'union');
      const common: RecordTimeRange | null = query.range(sources, 'intersection');
      const resolved: ResolvedRecordTimeRange = query.resolveRange(sources, null, 20, 0.5);
      const coverage: readonly RecordTimeCoverageRun[] = query.coverageBins(sources, { startUtcTimeMs: 0, endUtcTimeMs: 20 }, 4096);
      // @ts-expect-error Public coverage results are immutable.
      coverage.push({ start: 0, end: 1, leftPercent: 0, widthPercent: 1 });
      // @ts-expect-error Public ranges are immutable.
      if (extent) extent.startUtcTimeMs = 0;
      // @ts-expect-error The mode names are a closed union.
      query.range(sources, 'common');
      // @ts-expect-error Fixed ranges use explicit null, not undefined.
      query.resolveRange(sources, undefined, 0, null);
      // @ts-expect-error Schedule declarations have a closed discriminator.
      map.data.createRecordTimeSchedule({ kind: 'unknown', utcTimesMs: [] });
      // @ts-expect-error Generations belong only to live inputs.
      query.adjacentRecordTime([{ kind: 'history', history: finite, generation: 1 }], 0, 'next');
      // @ts-expect-error A declaration is not an owned schedule.
      query.adjacentRecordTime([{ kind: 'schedule', schedule: { kind: 'list', utcTimesMs: [0] } }], 0, 'next');
      const previous: number | null = finite.adjacentRecordTime(0.5, 'previous');
      const current: number | null = live.adjacentRecordTime(-0.5, 'next');
      const older: number | null = live.adjacentRecordTime(0, 'next', 1);
      // @ts-expect-error Direction is a closed union.
      finite.adjacentRecordTime(0, 'nearest');
      // @ts-expect-error Generation is numeric when supplied.
      live.adjacentRecordTime(0, 'next', '1');
    `
    );
    const commonjs = join(directory, 'consumer.cts');
    await writeFile(
      commonjs,
      `
      import globe = require('globe-map');
      import controls = require('globe-map/controls');
      import benchmark = require('globe-map/benchmark');
      declare const canvas: HTMLCanvasElement, map: globe.GlobeMap;
      declare const dataset: globe.GlobeData;
      const init: Promise<globe.GlobeMap> = dataset.createGlobeMap(canvas, {view:{lng:0,lat:0,z:100,bearing:0,pitch:0}});
      const controller: controls.PointerControls = controls.attachPointerControls(map, canvas);
      const observed: typeof benchmark.createObservedGlobeData = benchmark.createObservedGlobeData;
      // @ts-expect-error Controls require an HTML canvas.
      controls.attachPointerControls(map, 1);
    `
    );
    const compiler = createRequire(import.meta.url).resolve(
      'typescript/bin/tsc'
    );
    const strict = [
      '--ignoreConfig',
      '--noEmit',
      '--strict',
      '--target',
      'ES2022',
    ];
    await run(process.execPath, [
      compiler,
      ...strict,
      '--module',
      'NodeNext',
      consumer,
      commonjs,
    ]);
    await run(process.execPath, [
      compiler,
      ...strict,
      '--module',
      'ESNext',
      '--moduleResolution',
      'Bundler',
      consumer,
    ]);
    for (const format of ['mjs', 'cjs']) {
      const { stdout } = await run(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        import { createRequire } from 'node:module';
        import { inflateSync } from 'node:zlib';
        const library = ${format === 'mjs' ? "await import('globe-map')" : "createRequire(import.meta.url)('globe-map')"};
        const original = WebAssembly.instantiate;
        const outputs = [];
        WebAssembly.instantiate = async (...args) => {
          const result = await original(...args);
          const e = result.instance.exports;
          e._initialize();
          const camera = e.gm_camera_create(180.01,89.9,100,0,0,800,600,45);
          const point = e.gm_camera_project(camera,180.01,89.9);
          outputs.push(Array.from(new Float64Array(e.memory.buffer,point,2)));
          e.gm_camera_destroy(camera);
          return result;
        };
        for (const wasm of ['scalar','simd']) {
          try {
            const data = await library.createGlobeData({wasm});
            try { await data.createGlobeMap({getContext:()=>null}, {view:{ pitch: 0, lng:0,lat:0,z:100,bearing:0}}); } finally { data.release(); }
          } catch (error) { if (!error.message.includes('WebGL2 is required')) throw error; }
        }
        const controlsEntry = ${format === 'mjs' ? "await import('globe-map/controls')" : "createRequire(import.meta.url)('globe-map/controls')"};
        const benchmarkEntry = ${format === 'mjs' ? "await import('globe-map/benchmark')" : "createRequire(import.meta.url)('globe-map/benchmark')"};
        const loaded = [];
        WebAssembly.instantiate = async (...args) => {
          const result = await original(...args);
          loaded.push(result.instance.exports);
          return result;
        };
        // Support initialization/disposal only. RAF callbacks stay queued;
        // package binding is tested without substituting a software renderer.
        const programs = new Set(), shaders = new Set(), frames = new Map();
        let frameId = 0, resizeObservers = 0;
        const gl = {
          RENDERBUFFER: 0x8d41, RGBA8: 0x8058,
          DEPTH_COMPONENT32F: 0x8cac, SAMPLES: 0x80a9,
          getContextAttributes: () => ({ antialias: false }),
          getInternalformatParameter: () => new Int32Array([4, 2]),
          VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30,
          COMPILE_STATUS: 0x8b81, LINK_STATUS: 0x8b82,
          createShader: () => { const value = {}; shaders.add(value); return value; },
          shaderSource: () => {}, compileShader: () => {},
          getShaderParameter: () => true,
          deleteShader: (value) => shaders.delete(value),
          createProgram: () => { const value = {}; programs.add(value); return value; },
          attachShader: () => {}, linkProgram: () => {},
          getProgramParameter: () => true,
          deleteProgram: (value) => programs.delete(value),
          getUniformLocation: () => null, getExtension: () => null,
          isContextLost: () => false,
        };
        globalThis.window = Object.assign(new EventTarget(), {
          devicePixelRatio: 1, matchMedia: () => new EventTarget(),
        });
        globalThis.requestAnimationFrame = (callback) => { frames.set(++frameId, callback); return frameId; };
        globalThis.cancelAnimationFrame = (id) => frames.delete(id);
        globalThis.ResizeObserver = function () {
          ++resizeObservers;
          let active = true;
          return { observe: () => {}, disconnect: () => { if (active) --resizeObservers; active = false; } };
        };
        globalThis.getComputedStyle = () => ({
          width: '800px', height: '600px', boxSizing: 'content-box',
          borderLeftWidth: '0px', borderRightWidth: '0px', borderTopWidth: '0px', borderBottomWidth: '0px',
          paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px',
        });
        const controlsResults = [];
        for (const wasm of ['scalar', 'simd']) {
          const canvas = Object.assign(new EventTarget(), {
            ownerDocument: { defaultView: window },
            style: { touchAction: 'pan-y', cursor: 'crosshair' }, tabIndex: -1,
            clientWidth: 800, clientHeight: 600,
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
            getContext: () => gl, hasPointerCapture: () => false,
          });
          const data = await library.createGlobeData({ wasm });
          if (data.release !== data[Symbol.dispose]) throw new Error("Inconsistent dataset finalizer");
          const map = await data.createGlobeMap(canvas, {
            // The Node consumer records scheduled frames and checks synchronous wheel publication.
            cameraMotion: false, stars: { enabled: false },
            view: { lng: 10, lat: 20, z: 2000, bearing: 30, pitch: 10 },
          });
          const native = loaded.at(-1), notifications = [];
          map.on('viewchange', (value) => notifications.push(value));
          let controls, result, finite, history, timeQuery;
          try {
            finite = map.data.createPointHistory([-10, -0, 10].map((utcTimeMs, id) => ({ kind: 'delete', id, utcTimeMs })));
            const budget = map.data.createPointLiveHistoryBudget(100000);
            history = map.data.createPointLiveHistory({ clock: 'event', retentionMs: 1000 }, budget);
            for (const time of [-10, 0, 10]) history.accept({
              receivedUtcTimeMs: time, eventUtcTimeMs: time,
              points: [{ id: 'a', lng: 0, lat: 0, z: 0, observedUtcTimeMs: null, attributes: {} }],
            });
            const adjacent = {
              finite: [finite.adjacentRecordTime(0, 'previous'), finite.adjacentRecordTime(0, 'next'), finite.adjacentRecordTime(10, 'next')],
              fractional: finite.adjacentRecordTime(0.5, 'previous'),
              signedZero: Object.is(finite.adjacentRecordTime(-0.5, 'next'), finite.recordTimes[1]),
              live: [history.adjacentRecordTime(0, 'previous'), history.adjacentRecordTime(0, 'next')],
            };
            history.resume();
            history.accept({ receivedUtcTimeMs: 20, eventUtcTimeMs: 20,
              points: [{ id: 'a', lng: 0, lat: 0, z: 0, observedUtcTimeMs: null, attributes: {} }] });
            adjacent.current = [history.adjacentRecordTime(20, 'previous'), history.adjacentRecordTime(19.5, 'next')];
            adjacent.older = [history.adjacentRecordTime(0, 'previous', 1), history.adjacentRecordTime(0, 'next', 1)];
            const summary = history.getSummary();
            const liveSummary = {
              rangeCount: summary.rangeCount, clockGenerationCount: summary.clockGenerationCount,
              recordCount: summary.recordCount, range: summary.range,
              detached: Object.isFrozen(summary) && Object.isFrozen(summary.range),
              bounded: !('ranges' in summary) && !('gaps' in summary),
              current: history.generationRange(), older: history.generationRange(1),
              absent: history.generationRange(Number.MAX_SAFE_INTEGER),
            };
            timeQuery = map.data.createRecordTimeQuery();
            const declaration = map.data.createRecordTimeSchedule({ kind: 'list', utcTimesMs: new Float64Array([-5, 5]) });
            const regular = map.data.createRecordTimeSchedule({ kind: 'range', startUtcTimeMs: -20, endUtcTimeMs: 20, stepMs: 4 });
            const timeSources = [{ kind: 'schedule', schedule: declaration }, { kind: 'schedule', schedule: regular }, { kind: 'history', history: finite }, { kind: 'live-history', history, generation: 1 }, { kind: 'live-history', history }];
            adjacent.mixed = [timeQuery.adjacentRecordTime(timeSources, 0, 'previous'), timeQuery.adjacentRecordTime(timeSources, 0, 'next'), timeQuery.adjacentRecordTime(timeSources, 15, 'next'), timeQuery.adjacentRecordTime(timeSources, 20, 'next'), timeQuery.adjacentRecordTime([], 0, 'next')];
            const extent = timeQuery.range(timeSources, 'union');
            const intersection = timeQuery.range(timeSources, 'intersection');
            const selectedIntersection = timeQuery.range(timeSources.slice(0, 4), 'intersection');
            const resolved = timeQuery.resolveRange(timeSources, null, 30, -30);
            const runs = timeQuery.coverageBins(timeSources, { startUtcTimeMs: -20, endUtcTimeMs: 20 }, 41);
            const timeCoverage = { extent, intersection, selectedIntersection, resolved, runs,
              frozen: [extent, selectedIntersection, resolved, resolved.available, resolved.display, runs, ...runs].every(Object.isFrozen) };
            const nonAligned = map.data.createRecordTimeSchedule({ kind: 'range', startUtcTimeMs: 0, endUtcTimeMs: 17, stepMs: 10 });
            const latestSources = [{ kind: 'schedule', schedule: declaration }, { kind: 'schedule', schedule: nonAligned }, { kind: 'history', history: finite }, { kind: 'live-history', history }];
            const latest = {
              individual: latestSources.map(source => timeQuery.latestTime([source])),
              mixed: timeQuery.latestTime(latestSources), empty: timeQuery.latestTime([]),
              ignoresGeneration: timeQuery.latestTime([{ kind: 'live-history', history, get generation() { throw new Error('Latest must not read a generation'); } }]),
            };
            controls = controlsEntry.attachPointerControls(map, canvas);
            const live = Array.from(new Float64Array(native.memory.buffer, native.gm_controls_memory(), 2));
            const wheel = Object.assign(new Event('wheel', { cancelable: true }), {
              ctrlKey: true, deltaY: Math.log(2) / 0.0015, deltaMode: 0,
            });
            canvas.dispatchEvent(wheel);
            result = { wasm, live, adjacent, liveSummary, timeCoverage, latest, view: map.getView(), notifications, prevented: wheel.defaultPrevented };
          } finally {
            controls?.release();
            map.release(); data.release();
          }
          let rejected = false;
          try { controlsEntry.attachPointerControls(map, canvas).release(); } catch { rejected = true; }
          const historyRejected = [finite, history].map(value => {
            try { value.adjacentRecordTime(0, 'next'); return false; } catch (error) { return /disposed/.test(error.message); }
          });
          let timeQueryRejected = false;
          try { timeQuery.adjacentRecordTime([], 0, 'next'); } catch (error) { timeQueryRejected = /disposed/.test(error.message); }
          let latestRejected = false;
          try { timeQuery.latestTime([]); } catch (error) { latestRejected = /disposed/.test(error.message); }
          let generationRangeRejected = false;
          try { history.generationRange(); } catch (error) { generationRangeRejected = /disposed/.test(error.message); }
          const closedSummary = history.getSummary();
          const timeCoverageRejected = [
            () => timeQuery.range([], 'union'),
            () => timeQuery.resolveRange([], null, 0, null),
            () => timeQuery.coverageBins([], { startUtcTimeMs: 0, endUtcTimeMs: 0 }, 1),
          ].map(operation => { try { operation(); return false; } catch (error) { return /disposed/.test(error.message); } });
          controlsResults.push({ ...result, rejected,
            historyRejected, timeQueryRejected, latestRejected, generationRangeRejected, closedSummary, timeCoverageRejected,
            timeCoverageReleased: Array.from(new Float64Array(native.memory.buffer, native.gm_time_coverage_memory(), 10)),
            timeQueryReleased: Array.from(new Float64Array(native.memory.buffer, native.gm_time_query_memory(), 8)),
            timeScheduleReleased: Array.from(new Float64Array(native.memory.buffer, native.gm_time_schedule_memory(), 4)),
            finiteReleased: Array.from(new Float64Array(native.memory.buffer, native.gm_history_memory(), 6)),
            liveReleased: Array.from(new Float64Array(native.memory.buffer, native.gm_live_history_memory(), 6)),
            released: Array.from(new Float64Array(native.memory.buffer, native.gm_controls_memory(), 2)),
            style: canvas.style, tabIndex: canvas.tabIndex,
            pendingFrames: frames.size, programs: programs.size, shaders: shaders.size, resizeObservers,
          });
        }
        const heights = [];
        for (const wasm of ['scalar', 'simd']) {
          const factory = await library.createHeightGridFactory({ wasm });
          const native = loaded.at(-1), instances = loaded.length;
          const playbackScope = library.createHeightGridScope(factory);
          const rootCalculation = library.createTimelineCalculation(factory);
          const observedCalculation = benchmarkEntry.createObservedTimelineCalculation(playbackScope);
          observedCalculation.setRecording(true);
          const playback = {
            variant: rootCalculation.variant,
            start: rootCalculation.start(-10, 10, null),
            advance: observedCalculation.measureInput(() => observedCalculation.calculation.advance(-1, 0, 3, 1 / 3, 1)),
            before: observedCalculation.resources(),
          };
          const jsonInput = new TextEncoder().encode(JSON.stringify({
            format: 'chronical-elevation-grid', version: 1,
            verticalReference: String.fromCharCode(100, 97, 116, 117, 109, 45, 0xd800, 45, 0xd83d, 0xde00),
            unit: 'meters', tilingScheme: 'equirectangular',
            width: 1, height: 1, sampleLocation: 'cell-centers', halo: 0,
            bounds: { west: 0, north: 1, east: 1, south: 0 }, values: [42],
          }));
          const jsonJob = factory.createJson(jsonInput.length);
          let jsonSamples, jsonResult, digestJob;
          try {
            jsonJob.write(jsonInput);
            while (!jsonJob.step(7, 1)) {}
            const info = jsonJob.info(), chunks = [];
            for (let offset = 0; offset < info.referenceUnits; offset += 3)
              chunks.push(jsonJob.readReference(offset, 3));
            jsonSamples = jsonJob.take();
            jsonJob.release();
            native.memory.grow(1);
            const read = jsonSamples.read();
            jsonResult = { info, independent: chunks.every(part => part.buffer !== native.memory.buffer),
              reference: chunks.flatMap(part => Array.from(part)),
              values: Array.from(read.values), validity: Array.from(read.validity), samples: jsonSamples.info() };
            digestJob = factory.createDigest(jsonSamples, 2);
            digestJob.write(new Uint8Array([123, 125]));
            jsonSamples.release();
            while (!digestJob.step(3)) {}
            const digest = digestJob.read(), again = digestJob.read(), progress = digestJob.info();
            digestJob.release(); native.memory.grow(1);
            jsonResult.digest = { hex: Buffer.from(digest).toString('hex'),
              again: Buffer.from(again).toString('hex'), independent: digest.buffer !== again.buffer && digest.buffer !== native.memory.buffer,
              progress };
          } finally {
            digestJob?.release(); jsonSamples?.release(); jsonJob.release();
          }
          jsonResult.released = Array.from(new Float64Array(native.memory.buffer, native.gm_elevation_memory(), 7));
          // One RGB pixel encodes 4,200 centimetres in GSI PNG.
          const pngInput = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgEMgAAACMAHmf+4f6AAAAAElFTkSuQmCC', 'base64'));
          const pngJob = factory.createPng(1, 1, pngInput.length, 'gsi-png');
          let pngSamples, pngResult;
          try {
            pngJob.write(pngInput);
            while (!pngJob.parse(7)) {}
            const compressed = [];
            let part;
            while ((part = pngJob.readCompressed()) !== null) compressed.push(part);
            const independent = compressed.every(bytes => bytes.buffer !== native.memory.buffer);
            native.memory.grow(1);
            // https://nodejs.org/api/zlib.html#zlibinflatesyncbuffer-options
            const expanded = inflateSync(Buffer.concat(compressed));
            pngJob.beginChunk(expanded.length);
            for (let offset = 0; offset < expanded.length;)
              offset += pngJob.filter(expanded.subarray(offset), 3, 1);
            pngJob.finish();
            pngSamples = pngJob.take();
            pngJob.release();
            const read = pngSamples.read();
            pngResult = { independent, values: Array.from(read.values), validity: Array.from(read.validity), info: pngSamples.info() };
          } finally {
            pngSamples?.release();
            pngJob.release();
          }
          pngResult.released = Array.from(new Float64Array(native.memory.buffer, native.gm_elevation_memory(), 7));
          const job = factory.createTxt(1, 1, 2);
          job.write(new TextEncoder().encode('42')); job.step(4, 1);
          const samples = job.take(); job.release();
          const canvas = Object.assign(new EventTarget(), {
            width: 800, height: 600,
            clientWidth: 800, clientHeight: 600, getContext: () => gl,
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
          });
          const data = await library.createGlobeData({ heightGridFactory: factory });
          const map = await data.createGlobeMap(canvas, {
            stars: { enabled: false },
            view: { lng: 0, lat: 0, z: 2000, bearing: 0 },
          });
          const local = map.data.heightGrids.createTxt(1, 1, 1);
          local.write(new Uint8Array([48])); local.step(2, 1);
          local.take();
          const geometry = { width: 1, height: 1, tilingScheme: 'equirectangular',
            sampleLocation: 'cell-centers', halo: 0,
            bounds: { west: -1, north: 1, east: 1, south: -1 } };
          const builder = factory.createModel(geometry);
          builder.write(new Float32Array([8]), new Uint8Array([1])); builder.step(1);
          const model = builder.take(); builder.release();
          const offsetJob = factory.createTxt(1, 1, 1);
          offsetJob.write(new Uint8Array([56])); while (!offsetJob.step(1, 1)) {}
          const offsets = offsetJob.take(); offsetJob.release();
          const sharedModel = map.data.heightGrids.createModelFromSamples(offsets, geometry);
          const sharedTwin = factory.createModelFromSamples(offsets, geometry);
          const sharedComparison = factory.compareModels(sharedModel, sharedTwin);
          const copiedComparison = factory.compareModels(model, sharedTwin);
          offsets.release();
          const sharedConversion = map.data.heightGrids.createGridNormalize(samples, geometry, 42, 42, sharedModel);
          sharedModel.release(); sharedTwin.release();
          while (!sharedConversion.step(1)) {}
          const sharedResult = sharedConversion.take();
          copiedComparison.step(1);
          const sharedModelResult = {
            value: sharedResult.read().values[0], same: sharedComparison.info(), copied: copiedComparison.info(),
          };
          sharedResult.release(); sharedConversion.release(); sharedComparison.release(); copiedComparison.release();
          const bounds = map.data.heightGrids.normalizationBounds(42, 42, model);
          const corrected = map.data.heightGrids.createGridNormalize(samples, geometry, 42, 42, model);
          while (!corrected.step(1)) {}
          const correctedSamples = corrected.take();
          const correctedValue = correctedSamples.read().values[0];
          const direct = factory.createNormalize(samples, 42, 42);
          while (!direct.step(1)) {}
          const directShared = direct.info().shared;
          const directValue = direct.take().read().values[0];
          const retained = model.retain();
          const comparison = map.data.heightGrids.compareModels(model, retained);
          comparison.step(1);
          const comparisonStatus = comparison.info().status;
          const haloInput = factory.createTxt(2, 2, 7);
          haloInput.write(new TextEncoder().encode('1,2\\n3,4'));
          while (!haloInput.step(3, 1)) {}
          const haloRaw = haloInput.take(); haloInput.release();
          const haloNormalize = factory.createNormalize(haloRaw, 1, 4);
          while (!haloNormalize.step(1)) {}
          const interior = haloNormalize.take(); haloNormalize.release(); haloRaw.release();
          const halo = map.data.heightGrids.createHalo([
            interior, interior, interior, interior, interior, interior, interior, interior, interior,
          ]);
          while (!halo.step(5)) {}
          const haloSamples = halo.take(), haloInfo = halo.info(), haloRead = haloSamples.read();
          const haloValues = Array.from(haloRead.values), haloValidity = Array.from(haloRead.validity);
          halo.release();
          const descriptor = factory.createGrid(samples, geometry);
          const descriptorLease = descriptor.retain(); descriptor.release();
          const selectTerrain = input => {
            const terrain = map.data.registerTerrain(input);
            try { map.setTerrain(terrain); } finally { terrain.release(); }
          };
          const descriptorInfo = descriptorLease.info();
          const haloDescriptor = map.data.heightGrids.createGrid(haloSamples, {
            ...geometry, width: 2, height: 2, halo: 2,
          });
          const haloDescriptorInfo = haloDescriptor.info();
          selectTerrain({ sourceId: 'package', id: 'shared', revision: '1',
            verticalReference: 'sphere', unit: 'meters', data: descriptorLease });
          const sharedTerrain = map.getTerrainState();
          const correctionDescriptor = factory.createGrid(samples, geometry);
          const correctionPoints = map.data.addSource({ id: 'corrected', type: 'points' });
          correctionPoints.add([{ id: 'a', lng: 0, lat: 0, z: 100,
            placement: { mode: 'absolute', reference: 'input', correctionId: 'offset' } }]);
          map.setHeightScene({ verticalReference: 'next', corrections: [map.data.registerHeightCorrection({
            id: 'offset', revision: '1', fromReference: 'input', toReference: 'next',
            mode: 'grid', grid: { unit: 'meters', data: correctionDescriptor },
          })], terrain: map.data.registerTerrain({
            sourceId: 'package', id: 'halo', revision: '2',
            verticalReference: 'next', unit: 'meters', data: haloDescriptor,
          }) });
          correctionDescriptor.release();
          const sharedPoint = map.getPointView(correctionPoints).getPointHeight('a');
          const originalPoint = correctionPoints.getPointState('a').current;
          const sharedScene = map.getTerrainState();
          const tileGeometry = { width: 2, height: 2,
            tilingScheme: 'equirectangular', sampleLocation: 'cell-centers' };
          const tileRows = [{ z: 0, x: 0, y: 0, samples: interior,
            bounds: { west: -180, north: 90, east: 0, south: -90 } }];
          const previousTiles = factory.createTiles(tileGeometry, tileRows, null);
          while (!previousTiles.step(5)) {}
          const tiles = map.data.heightGrids.createTiles(tileGeometry, tileRows, previousTiles);
          previousTiles.release();
          while (!tiles.step(1)) {}
          const tileInfo = tiles.info(), tileEntries = tiles.entries(), tileGrid = tiles.getGrid(0);
          const tileGridInfo = tileGrid.info();
          selectTerrain({ sourceId: 'package', revision: 'opaque',
            verticalReference: 'next', minimumMeters: 1, maximumMeters: 4,
            retainPrevious: true, tiles, bounds: tileRows[0].bounds });
          const directTileTerrain = map.getTerrainState();
          selectTerrain({ sourceId: 'package', revision: 'missing',
            verticalReference: 'next', minimumMeters: 1, maximumMeters: 4,
            retainPrevious: true, grids: [{ id: '0/0/0', level: 0, parentId: null,
              bounds: tileRows[0].bounds, grid: null }] });
          const retainedTileTerrain = map.getTerrainState();
          tiles.release();
          selectTerrain({ sourceId: 'package', id: 'tiles', revision: '3',
            verticalReference: 'next', unit: 'meters', data: tileGrid });
          const tileTerrain = map.getTerrainState();
          const acquisitionBounds = { west: 0, north: 90, east: 90, south: 0 };
          const acquisition = map.data.heightGrids.createAcquisition({
            tilingScheme: 'equirectangular', sampleLocation: 'nodes',
            tileSize: 2, minZoom: 1, maxZoom: 1, bounds: acquisitionBounds,
          });
          map.setView({ lng: 45, lat: 45, z: 1000000, bearing: 0, pitch: 0 });
          selectTerrain({ sourceId: 'acquisition', revision: 'coverage',
            verticalReference: 'next', minimumMeters: 0, maximumMeters: 100,
            retainPrevious: false, grids: [{ id: 'coverage', level: 0, parentId: null,
              bounds: acquisitionBounds, grid: null }] });
          const acquisitionStatus = map.updateTerrainAcquisition(acquisition);
          acquisition.pump();
          const acquisitionCommand = acquisition.command();
          if (acquisitionCommand?.operation !== 'start') throw new Error('Missing acquisition START.');
          acquisition.start(acquisitionCommand.id);
          const acquisitionBytes = new TextEncoder().encode('42,42\\n42,42');
          const acquisitionDecode = map.data.heightGrids.createTxt(2, 2, acquisitionBytes.length);
          acquisitionDecode.write(acquisitionBytes);
          while (!acquisitionDecode.step(64, 4)) {}
          const acquisitionSamples = acquisitionDecode.take();
          acquisition.success(acquisitionCommand.id, acquisitionSamples);
          acquisition.settle(acquisitionCommand.id);
          const acquisitionCandidate = acquisition.createTiles(null);
          acquisitionSamples.release(); acquisitionDecode.release(); acquisition.release();
          while (!acquisitionCandidate.tiles.step(16)) {}
          selectTerrain({ sourceId: 'acquisition', revision: 'ready',
            verticalReference: 'next', minimumMeters: 0, maximumMeters: 100,
            retainPrevious: true, tiles: acquisitionCandidate.tiles, bounds: acquisitionBounds });
          acquisitionCandidate.tiles.release();
          const acquisitionResult = { status: acquisitionStatus, command: acquisitionCommand,
            generation: acquisitionCandidate.generation, terrain: map.getTerrainState() };
          map.release(); data.release();
          let correctedClosed = false;
          try { correctedSamples.read(); } catch { correctedClosed = true; }
          let haloClosed = false;
          try { haloSamples.read(); } catch { haloClosed = true; }
          let descriptorClosed = false;
          try { haloDescriptor.info(); } catch { descriptorClosed = true; }
          const externalDescriptorMinimum = descriptorLease.info().minimum;
          const interiorValue = interior.read().values[3];
          const externalValue = samples.read().values[0];
          const externalOffset = model.read().values[0];
          factory.release();
          let calculationClosed = false;
          try { rootCalculation.start(0, 10, null); } catch { calculationClosed = true; }
          playback.rootClosed = calculationClosed;
          playback.childAfterRoot = observedCalculation.calculation.advance(0, 0, 1, 1, 10);
          playbackScope.release();
          playback.after = observedCalculation.resources();
          heights.push({ wasm, variant: factory.variant, shared: instances === loaded.length, externalValue, pngResult, jsonResult,
            playback,
            bounds, correctedValue, correctedClosed, directShared, directValue, comparisonStatus, externalOffset, sharedModelResult,
            haloInfo, haloValues, haloValidity, haloClosed, interiorValue,
            descriptorInfo, haloDescriptorInfo, descriptorClosed, externalDescriptorMinimum,
            sharedTerrain, sharedScene, sharedPoint, originalPoint, tileInfo, tileEntries, tileGridInfo, tileTerrain,
            directTileTerrain, retainedTileTerrain, acquisitionResult,
            gridCurrent: Array.from(new Float64Array(native.memory.buffer, native.gm_height_grid_memory(), 4)),
            current: Array.from(new Float64Array(native.memory.buffer, native.gm_elevation_memory(), 7)),
            modelCurrent: Array.from(new Float64Array(native.memory.buffer, native.gm_elevation_model_memory(), 6)),
            pendingFrames: frames.size, programs: programs.size, shaders: shaders.size, resizeObservers });
        }
        console.log(JSON.stringify({ outputs, controlsResults, heights }));
      `,
        ],
        { cwd: directory }
      );
      const { outputs, controlsResults, heights } = JSON.parse(stdout);
      expect(outputs).toHaveLength(2);
      for (const point of outputs) {
        expect(point[0]).toBeCloseTo(400, 6);
        expect(point[1]).toBeCloseTo(300, 6);
      }
      expect(
        controlsResults.map((result: { wasm: string }) => result.wasm)
      ).toEqual(['scalar', 'simd']);
      for (const result of controlsResults) {
        expect(result.live[0]).toBe(1);
        expect(result.live[1]).toBeGreaterThan(0);
        expect(result.view).toEqual({
          lng: 10,
          lat: 20,
          z: 4000,
          bearing: 30,
          pitch: 10,
        });
        expect(result.notifications).toEqual([result.view]);
        expect(result.prevented).toBe(true);
        expect(result.rejected).toBe(true);
        expect(result.adjacent).toEqual({
          finite: [-10, 10, null],
          fractional: 0,
          signedZero: true,
          live: [-10, 10],
          current: [null, 20],
          older: [-10, 10],
          mixed: [-4, 4, 16, null, null],
        });
        expect(result.historyRejected).toEqual([true, true]);
        expect(result.latest).toEqual({
          individual: [5, 17, 10, 20],
          mixed: 20,
          empty: null,
          ignoresGeneration: 20,
        });
        expect(result.latestRejected).toBe(true);
        expect(result.timeCoverage).toEqual({
          extent: { startUtcTimeMs: -20, endUtcTimeMs: 20 },
          intersection: null,
          selectedIntersection: { startUtcTimeMs: -5, endUtcTimeMs: 5 },
          resolved: {
            available: { startUtcTimeMs: -20, endUtcTimeMs: 30 },
            display: { startUtcTimeMs: -30, endUtcTimeMs: 30 },
            outOfRange: true,
          },
          runs: [{ start: 0, end: 41, leftPercent: 0, widthPercent: 100 }],
          frozen: true,
        });
        expect(result.timeCoverageRejected).toEqual([true, true, true]);
        expect(result.timeCoverageReleased).toEqual(Array(10).fill(0));
        expect(result.liveSummary).toEqual({
          rangeCount: 4,
          clockGenerationCount: 2,
          recordCount: 4,
          range: { startUtcTimeMs: 20, endUtcTimeMs: 20 },
          detached: true,
          bounded: true,
          current: { startUtcTimeMs: 20, endUtcTimeMs: 20 },
          older: { startUtcTimeMs: -10, endUtcTimeMs: 10 },
          absent: null,
        });
        expect(result.generationRangeRejected).toBe(true);
        expect(result.closedSummary).toMatchObject({
          rangeCount: 0,
          gapCount: 0,
          clockGenerationCount: 0,
          range: null,
          recordCount: 0,
        });
        expect(result.closedSummary).not.toHaveProperty('ranges');
        expect(result.closedSummary).not.toHaveProperty('gaps');
        expect(result.timeQueryRejected).toBe(true);
        expect(result.timeQueryReleased).toEqual(Array(8).fill(0));
        expect(result.timeScheduleReleased).toEqual(Array(4).fill(0));
        expect(result.finiteReleased).toEqual(Array(6).fill(0));
        expect(result.liveReleased).toEqual(Array(6).fill(0));
        expect(result.released).toEqual([0, 0]);
        expect(result.style).toEqual({
          touchAction: 'pan-y',
          cursor: 'crosshair',
        });
        expect(result.tabIndex).toBe(-1);
        expect([
          result.pendingFrames,
          result.programs,
          result.shaders,
          result.resizeObservers,
        ]).toEqual([0, 0, 0, 0]);
      }
      expect(heights.map((result: { wasm: string }) => result.wasm)).toEqual([
        'scalar',
        'simd',
      ]);
      for (const result of heights) {
        expect(result.playback.variant).toBe(result.wasm);
        expect(result.playback.start).toEqual({
          utcTimeMs: -10,
          playing: true,
        });
        expect(result.playback.advance.value).toEqual({
          utcTimeMs: 0,
          playing: true,
        });
        expect(
          result.playback.advance.measurement.operations
            .gm_time_playback_advance.calls
        ).toBe(1);
        expect(result.playback.advance.measurement.work).toEqual({
          'timelinePlayback.outputBytes': 16,
        });
        expect(result.playback.before).toMatchObject({
          currentBytes: 16,
          peakBytes: 16,
        });
        expect(result.playback.rootClosed).toBe(true);
        expect(result.playback.childAfterRoot).toEqual({
          utcTimeMs: 1,
          playing: true,
        });
        expect(result.playback.after.currentBytes).toBe(0);
        expect(result.variant).toBe(result.wasm);
        expect(result.shared).toBe(true);
        expect(result.externalValue).toBe(42);
        expect(result.sharedPoint).toMatchObject({
          status: 'resolved',
          position: { z: 142 },
        });
        expect(result.originalPoint).toEqual({ lng: 0, lat: 0, z: 100 });
        expect(result.sharedModelResult).toEqual({
          value: 50,
          same: { count: 1, comparedSamples: 0, status: 1 },
          copied: { count: 1, comparedSamples: 1, status: 1 },
        });
        expect(result.jsonResult).toMatchObject({
          independent: true,
          reference: [100, 97, 116, 117, 109, 45, 0xd800, 45, 0xd83d, 0xde00],
          values: [42],
          validity: [1],
          info: {
            width: 1,
            height: 1,
            count: 1,
            status: 1,
            referenceUnits: 10,
          },
          samples: { minimum: 42, maximum: 42, validCount: 1, references: 1 },
          digest: {
            hex: '068bd6b936d658780066522a9514159e654cb44ac0872b23488f6d7d07012301',
            again:
              '068bd6b936d658780066522a9514159e654cb44ac0872b23488f6d7d07012301',
            independent: true,
            progress: {
              metadataLength: 2,
              sampleCount: 1,
              totalBytes: 11,
              processedBytes: 11,
              metadataBytes: 2,
              valueBytes: 4,
              maskBytes: 1,
              status: 1,
            },
          },
          released: [0, 0, 0, 0, 0, 0, 0],
        });
        expect(result.pngResult).toMatchObject({
          independent: true,
          values: [42],
          validity: [1],
          info: {
            width: 1,
            height: 1,
            count: 1,
            validCount: 1,
            minimum: 42,
            maximum: 42,
            payloadBytes: 5,
            references: 1,
          },
          released: [0, 0, 0, 0, 0, 0, 0],
        });
        expect(result.bounds).toEqual({ minimumMeters: 50, maximumMeters: 50 });
        expect(result.correctedValue).toBe(50);
        expect(result.correctedClosed).toBe(true);
        expect(result.directShared).toBe(true);
        expect(result.directValue).toBe(42);
        expect(result.comparisonStatus).toBe(1);
        expect(result.externalOffset).toBe(8);
        expect(result.haloInfo).toEqual({
          width: 2,
          height: 2,
          stride: 6,
          rows: 6,
          count: 36,
          copiedInterior: 4,
          copiedBoundary: 32,
          status: 1,
          taken: true,
        });
        expect(result.haloValues).toEqual([
          1, 2, 1, 2, 1, 2, 3, 4, 3, 4, 3, 4, 1, 2, 1, 2, 1, 2, 3, 4, 3, 4, 3,
          4, 1, 2, 1, 2, 1, 2, 3, 4, 3, 4, 3, 4,
        ]);
        expect(result.haloValidity).toEqual(Array(36).fill(1));
        expect(result.haloClosed).toBe(true);
        expect(result.interiorValue).toBe(4);
        expect(result.descriptorInfo).toMatchObject({
          width: 1,
          height: 1,
          halo: 0,
          count: 1,
          validCount: 1,
          minimum: 42,
          maximum: 42,
          payloadBytes: 5,
        });
        expect(result.haloDescriptorInfo).toMatchObject({
          width: 2,
          height: 2,
          halo: 2,
          stride: 6,
          rows: 6,
          count: 36,
          minimum: 1,
          maximum: 4,
          payloadBytes: 180,
        });
        expect(result.descriptorClosed).toBe(true);
        expect(result.externalDescriptorMinimum).toBe(42);
        expect(result.sharedTerrain).toMatchObject({
          active: true,
          verticalReference: 'sphere',
          gridId: 'shared',
          minimumMeters: 42,
          maximumMeters: 42,
          validSamples: 1,
        });
        expect(result.sharedScene).toMatchObject({
          active: true,
          verticalReference: 'next',
          gridId: 'halo',
          minimumMeters: 1,
          maximumMeters: 4,
          validSamples: 36,
        });
        expect(result.tileInfo).toMatchObject({
          tileCount: 1,
          status: 1,
          reusedGrids: 1,
          descriptorValidations: 0,
          copiedInterior: 0,
          copiedBoundary: 0,
        });
        expect(result.tileEntries).toHaveLength(1);
        expect(result.tileEntries[0]).toMatchObject({
          parentIndex: -1,
          reused: true,
          count: 36,
        });
        expect(result.tileGridInfo).toMatchObject({
          halo: 2,
          count: 36,
          minimum: 1,
          maximum: 4,
        });
        expect(result.tileTerrain).toMatchObject({
          gridId: 'tiles',
          validSamples: 36,
        });
        expect(result.acquisitionResult).toMatchObject({
          status: 0,
          command: { operation: 'start', id: 1, tile: { z: 1, x: 2, y: 0 } },
          generation: 2,
          terrain: {
            dataRevision: 'ready',
            gridCount: 1,
            validSamples: 4,
            minimumMeters: 42,
            maximumMeters: 42,
          },
        });
        expect(result.directTileTerrain).toMatchObject({
          gridId: null,
          dataRevision: 'opaque',
          gridCount: 1,
          validSamples: 36,
          minimumMeters: 1,
          maximumMeters: 4,
          previousGridCount: 0,
        });
        expect(result.retainedTileTerrain).toMatchObject({
          gridId: null,
          dataRevision: 'missing',
          gridCount: 1,
          validSamples: 36,
          minimumMeters: 1,
          maximumMeters: 4,
          previousGridCount: 1,
        });
        expect(result.gridCurrent).toEqual([0, 0, 0, 0]);
        expect(result.current).toEqual([0, 0, 0, 0, 0, 0, 0]);
        expect(result.modelCurrent).toEqual([0, 0, 0, 0, 0, 0]);
        expect([
          result.pendingFrames,
          result.programs,
          result.shaders,
          result.resizeObservers,
        ]).toEqual([0, 0, 0, 0]);
      }
    }
    await verifyPackedGlobe(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
