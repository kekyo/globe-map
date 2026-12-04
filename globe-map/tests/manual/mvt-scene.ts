// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { observeMvtLoad } from './mvt-load-probe.ts';
import type { GlobeMap } from '../../src/types.ts';
import type { FrameMeasurement } from '../../src/measurement.ts';
import type { firstMvtDetail } from './mvt-detail.ts';
import type { createTerrainSummaryGpuTimer } from '../terrain-summary-gpu-timer.ts';
import type { MvtTerrainCondition } from './mvt-terrain.ts';
import type { measureMvtTransition } from './mvt-transition.ts';

/** Runs inside the measured checkout's browser page. The MCP driver sends the
 * function by value, so runtime imports refer to that checkout's Vite root.
 * @param capture Allows uncached XYZ responses while recording the workload.
 * @param scene Nagoya or Tokyo Station at street level, or Nagoya's flat city map.
 * @param diagnose Enables pixel sampling, layout counters and end-to-end decoder timing.
 * @param detail Evaluates central detail against the final frame at the same camera.
 * @param timeline Tags individual frames in Chromium's trace and queries GPU elapsed time.
 * @param terrainCondition Height input and time of application in a station scene.
 * @param inspectMotion Checks the station pixels and building picks in a separate video trial.
 * @param fixture Repeats Tokyo Bay geometry across a flat city scene and measures uninstrumented camera sweeps.
 * @param transition Measures one move from the settled city into a fresh set of tiles.
 * @returns Frame, load and wire decode measurements for one newly created map. */
export const measureMvtScene = async (
  capture: boolean,
  scene: 'station' | 'tokyo' | 'city',
  diagnose: boolean,
  detail: typeof firstMvtDetail,
  timeline: boolean,
  probe?: {
    observe: typeof observeMvtLoad;
    mode: 'load' | 'edges' | 'pan' | 'continuous' | 'pan-detail' | 'long-pan';
    round: number;
    fade: number;
    createTimer: typeof createTerrainSummaryGpuTimer | undefined;
  },
  terrainCondition: MvtTerrainCondition = 'sphere',
  inspectMotion = false,
  fixture = false,
  transition?: {
    run: typeof measureMvtTransition;
    motion: 'zoomOut' | 'pan' | 'rotate';
    gestures: boolean;
    follow: boolean;
    prefix: string;
    cameraMs: number;
    fade: number;
    live: string | undefined;
  }
) => {
  const originalFetch = window.fetch;
  const get = originalFetch.bind(window);
  const prefix = '/mvt-replay/';
  const names: string[] =
    fixture || transition ? [] : await (await get(prefix + 'files')).json();
  const bodies = new Map<string, ArrayBuffer>();
  for (const name of names) {
    const path = prefix + name.replaceAll('-', '/');
    bodies.set(path, await (await get(path)).arrayBuffer());
  }
  const requested = new Set<string>();
  const requests: string[] = [];
  const benchmarkModule = '/src/benchmark.ts',
    decoderModule = '/src/mvt-decoding.ts';
  const { createObservedGlobeData } = (await import(
    benchmarkModule
  )) as typeof import('../../src/benchmark.ts');
  const { indexMvtTile, decodeMvtLayer, indexMvtPointFeatures } = (await import(
    decoderModule
  )) as typeof import('../../src/mvt-decoding.ts');
  const repeated = fixture
    ? await (await get('/tests/fixtures/mvt/tokyo-bay.mvt')).arrayBuffer()
    : undefined;
  if (repeated) {
    const layers = indexMvtTile(new Uint8Array(repeated));
    bodies.set(
      prefix + 'catalog',
      new TextEncoder().encode(
        JSON.stringify({
          tilejson: '3.0.0',
          tiles: [prefix + '{z}/{x}/{y}'],
          minzoom: 0,
          maxzoom: 14,
          vector_layers: Array.from(layers.keys(), (id) => ({ id })),
        })
      ).buffer
    );
  }
  for (const path of ['/src/mvt-cartography.ts', '/src/mvt-label-display.ts'])
    await import(path);
  const heightModule = '/tests/manual/mvt-terrain.ts';
  const heights =
    terrainCondition === 'sphere'
      ? undefined
      : ((await import(heightModule)) as typeof import('./mvt-terrain.ts'));
  const heightInput = heights
    ? new Uint8Array(await (await get(prefix + 'height')).arrayBuffer())
    : undefined;
  const station = scene === 'tokyo' ? 'tokyo' : 'station';
  const altitudes = heights?.stationAltitudes(terrainCondition, station);
  const longitude = scene === 'tokyo' ? 139.7671 : 136.8815;
  const terrainTiming = {
    decodeMs: 0,
    registerMs: 0,
    applyMs: 0,
    firstRenderMs: 0,
    appliedFromLayerMs: 0,
    firstRenderFromLayerMs: 0,
    pickedMeters: 0,
  };
  const data = await createObservedGlobeData();
  const canvas = document.createElement('canvas');
  document.querySelector('canvas')!.replaceWith(canvas);
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false })!;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(
    gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
  );
  const timer = timeline
    ? gl.getExtension('EXT_disjoint_timer_query_webgl2')
    : null;
  const queries: (WebGLQuery | null)[] = [];
  const canvasUploads: number[] = [];
  const rotationWork: {
    buildings: number;
    labels: number;
    layout: number;
    meshBuild: number;
  }[] = [];
  let serial = -1,
    liveQuery: WebGLQuery | null = null;
  if (diagnose && timeline)
    Object.assign(window, {
      __mvtProbe: {
        elapsed(stage: 'buildings' | 'labels', began: number) {
          if (serial >= 0)
            rotationWork[serial][stage] += performance.now() - began;
        },
      },
    });
  const upload = gl.texImage2D;
  if (timeline)
    gl.texImage2D = new Proxy(upload, {
      apply(target, receiver, args) {
        if (serial >= 0 && args.at(-1) instanceof HTMLCanvasElement)
          canvasUploads[serial]++;
        return Reflect.apply(target, receiver, args);
      },
    });
  let map: GlobeMap | undefined;
  let frameError: string | undefined;
  const onError = (event: ErrorEvent) => {
    frameError ??= event.message;
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    frameError ??= String(event.reason);
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  try {
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const live = transition?.live;
      if (live && (url === live || url.startsWith(live + '/'))) {
        if (url !== live) requests.push(url.slice(live.length + 1));
        return await get(input, { ...init, cache: 'no-store' });
      }
      const path = new URL(url, location.href).pathname;
      if (transition?.gestures && path.startsWith(prefix + 'gesture/'))
        return await get(input, init);
      if (!path.startsWith(prefix)) return await get(input, init);
      if (transition && path !== prefix + 'catalog')
        requests.push(path.slice(prefix.length));
      requested.add(path);
      let bytes = bodies.get(path) ?? repeated;
      if (!bytes) {
        if (!capture) throw new Error('Missing recorded response: ' + path);
        const response = await get(path, init);
        if (!response.ok) throw new Error(path + ' HTTP ' + response.status);
        bytes = await response.arrayBuffer();
        bodies.set(path, bytes);
      }
      return new Response(bytes);
    };
    const cpu: number[] = [],
      frames: number[] = [];
    const rotationTime = new Map<string, number>();
    const labels: {
      candidates: number;
      comparisons: number;
      draws: number;
      anchorBatches: number;
      singleProjections: number;
      ms: number;
    }[] = [];
    let lastMeasurement: FrameMeasurement | undefined;
    let submitted = 0,
      start = 0,
      rotating = false;
    const view = data.createObservedView(
      canvas,
      {
        cameraMotion: transition ? { durationMs: transition.cameraMs } : false,
        antialias: false,
        view: {
          lng: longitude,
          lat: scene === 'tokyo' ? 35.677 : 35.167,
          z: scene === 'city' ? 4200 : 420,
          bearing: 0,
          pitch: scene === 'city' ? 25 : 48,
        },
        lighting: {
          mode: 'fixed',
          directionToLight: [-0.6, 0.6, 1],
          ambient: 0.25,
          softness: 0.2,
          extrusionShading: true,
          shadowStrength: 0,
        },
      },
      (frame) => {
        if (fixture) submitted = performance.now();
        if (probe?.createTimer) lastMeasurement = frame;
        if (rotating) {
          const now = performance.now();
          if (timeline) {
            if (diagnose && frame) {
              rotationWork[serial].layout =
                frame.stages.mvtLabelLayout?.ms ?? 0;
              rotationWork[serial].meshBuild =
                frame.stages['extrusion.build']?.ms ?? 0;
            }
            if (liveQuery) gl.endQuery(timer.TIME_ELAPSED_EXT);
            liveQuery = null;
            performance.mark('mvt.end.' + serial);
            serial = -1;
          }
          cpu.push(now - start);
          frames.push(now);
          if (frame && diagnose) {
            for (const [name, timing] of Object.entries({
              ...frame.stages,
              ...frame.operations,
            }))
              rotationTime.set(name, (rotationTime.get(name) ?? 0) + timing.ms);
          }
          if (frame)
            labels.push({
              candidates: frame.work.mvtLabelCandidates ?? 0,
              comparisons: frame.work.mvtLabelComparisons ?? 0,
              draws: frame.work.mvtLabelDraws ?? 0,
              anchorBatches:
                frame.operations.gm_camera_project_anchors?.calls ?? 0,
              singleProjections:
                frame.operations.gm_camera_project_line?.calls ?? 0,
              ms: frame.stages.mvtLabelLayout?.ms ?? 0,
            });
        }
      },
      () => {
        if (timeline && rotating) {
          performance.mark('mvt.begin.' + serial);
          canvasUploads[serial] = 0;
          if (diagnose)
            rotationWork[serial] = {
              buildings: 0,
              labels: 0,
              layout: 0,
              meshBuild: 0,
            };
          liveQuery = timer ? gl.createQuery() : null;
          queries.push(liveQuery);
          if (liveQuery) gl.beginQuery(timer.TIME_ELAPSED_EXT, liveQuery);
        }
        start = performance.now();
      }
    );
    const globe = (map = view.map);
    const wait = (event: 'render' | 'idle', action: () => void) =>
      new Promise<void>((resolve, reject) => {
        const ready = globe.on(event, () => {
          ready();
          failed();
          resolve();
        });
        const failed = globe.on('error', (error) => {
          ready();
          failed();
          reject(error);
        });
        try {
          action();
        } catch (error) {
          ready();
          failed();
          reject(error);
        }
      });
    let added = 0;
    const applyTerrain = async () => {
      if (
        !heights ||
        !heightInput ||
        !altitudes ||
        terrainCondition === 'sphere'
      )
        return;
      const start = performance.now();
      const grid = await heights.decodeRecordedTerrain(
        terrainCondition,
        data.heightGrids,
        heightInput,
        station
      );
      const decoded = performance.now();
      // An accepted map retains its own selection, like an application releasing its input.
      let selected;
      try {
        selected = data.registerTerrain(grid);
      } finally {
        grid.data.release();
      }
      const registered = performance.now();
      terrainTiming.decodeMs = decoded - start;
      terrainTiming.registerMs = registered - decoded;
      const firstHeight = globe.on('render', () => {
        firstHeight();
        const now = performance.now();
        terrainTiming.firstRenderMs = now - registered;
        terrainTiming.firstRenderFromLayerMs = now;
        const pick = globe.pickSurface({
          x: canvas.clientWidth / 2,
          y: canvas.clientHeight / 2,
        });
        terrainTiming.pickedMeters = pick?.z ?? NaN;
      });
      try {
        await wait('idle', () => {
          globe.setTerrain(selected);
          globe.setView({ z: altitudes[0] });
          terrainTiming.applyMs = performance.now() - registered;
          terrainTiming.appliedFromLayerMs = registered;
        });
        if (!Number.isFinite(terrainTiming.pickedMeters))
          throw new Error('No ground after applying recorded terrain.');
      } finally {
        firstHeight();
        selected.release();
      }
    };
    if (heights && terrainCondition !== 'geoid-arrival') await applyTerrain();

    // Measure first visible cartography independently of feature publication.
    // Read the center pixel only until it differs from the empty globe.
    const color = new Uint8Array(4);
    const center = () =>
      gl.readPixels(
        canvas.width >> 1,
        canvas.height >> 1,
        1,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        color
      );
    const initial = probe ? undefined : globe.on('render', center);
    await wait('idle', () => globe.setGroundColor('#ff00ff'));
    initial?.();
    const empty = color.slice();
    const source = data.addSource({
      id: 'osm',
      type: 'mvt-xyz',
      tileJsonUrl: transition?.live ?? prefix + 'catalog',
    });
    let first = 0;
    const painted = probe
      ? undefined
      : globe.on('render', () => {
          center();
          if (color.some((v, i) => i < 3 && Math.abs(v - empty[i]) > 8)) {
            first = performance.now();
            painted?.();
          }
        });
    const observed = probe?.observe(
      globe,
      gl,
      scene,
      longitude,
      probe.mode,
      probe.round,
      detail,
      wait,
      view.resources,
      () => {
        globe.release();
        map = undefined;
        data.removeSource('osm');
      },
      probe.createTimer,
      altitudes,
      () => lastMeasurement
    );
    added = performance.now();
    const patches: { ms: number; pixels: Uint8Array }[] = [];
    const patchSize = 64;
    const stopSampling = diagnose
      ? globe.on('render', () => {
          const pixels = new Uint8Array(patchSize * patchSize * 4);
          gl.readPixels(
            (canvas.width - patchSize) >> 1,
            (canvas.height - patchSize) >> 1,
            patchSize,
            patchSize,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            pixels
          );
          patches.push({ ms: performance.now() - added, pixels });
        })
      : undefined;
    const load = transition ?? probe;
    await wait(terrainCondition === 'geoid-arrival' ? 'render' : 'idle', () =>
      globe.addLayer({
        id: 'base',
        type: 'mvt',
        source,
        ...(load && { tileFadeDurationMs: load.fade }),
        buildingMode: scene === 'city' ? 'flat' : 'extruded',
        fallbackHeightMeters: 5,
        fallbackHeightMode: 'density',
      })
    );
    if (terrainCondition === 'geoid-arrival') await applyTerrain();
    if (heights) {
      terrainTiming.appliedFromLayerMs -= added;
      terrainTiming.firstRenderFromLayerMs -= added;
    }
    const idleMs = performance.now() - added;
    stopSampling?.();
    if (transition) {
      // Give the 12 fps video several samples of each endpoint, without
      // extending the timed transition or the non-recorded measurements.
      if (inspectMotion) await new Promise((done) => setTimeout(done, 500));
      const result = await transition.run(
        globe,
        source,
        requests,
        transition.motion,
        transition.follow,
        transition.prefix,
        wait,
        transition.gestures
      );
      if (inspectMotion) await new Promise((done) => setTimeout(done, 500));
      const response = await get(prefix + 'observations', {
        method: 'POST',
        body: JSON.stringify(result),
      });
      if (!response.ok) throw new Error('Could not save MVT transition');
      return {
        scene,
        renderer,
        browser: navigator.userAgent,
        motion: result.motion,
        initialTiles: result.initial.length,
        initialIdleMs: idleMs,
        receivedBytes: result.work.bytes,
        decodeMs: result.work.decode,
        paintMs: result.work.paint,
      };
    }
    if (observed) {
      // The MCP result size is limited. Keep full event lists on the local replay server.
      if (probe?.mode === 'continuous' && probe.createTimer)
        view.setRecording(true);
      const result = await observed();
      const response = await get(prefix + 'observations', {
        method: 'POST',
        body: JSON.stringify(result),
      });
      if (!response.ok) throw new Error('Could not save MVT observations');
      return {
        scene,
        renderer,
        idleMs: result.idleMs,
        detailMs: result.detailMs,
        ...(heights && { terrainTiming }),
      };
    }
    const detailMs = diagnose ? detail(patches, patchSize) : undefined;
    if (diagnose && detailMs === undefined)
      throw new Error('No central edges in settled cartography.');
    if (!first || !source.getState().dataCount)
      throw new Error('No cartography reached the viewport.');
    const initialRequests = requested.size - 1;
    if (diagnose) view.setRecording(true);
    if (timer) gl.getParameter(timer.GPU_DISJOINT_EXT);
    for (let i = 0; i < (timeline ? 244 : 64); i++) {
      rotating = i >= 4;
      if (timeline && rotating) {
        serial = i - 4;
        performance.mark('mvt.request.' + serial);
      }
      await wait('render', () =>
        globe.setView({ bearing: 0.1 * ((i % 16) + 1) })
      );
    }
    rotating = false;
    if (diagnose) view.setRecording(false);
    if (diagnose && timeline) {
      const response = await get(prefix + 'observations', {
        method: 'POST',
        body: JSON.stringify({ rotationWork }),
      });
      if (!response.ok) throw new Error('Failed to save rotation work.');
    }
    const intervals = frames.slice(1).map((t, i) => t - frames[i]);
    const percentile = (values: number[], q: number) =>
      [...values].sort((a, b) => a - b)[Math.ceil(q * values.length) - 1];
    // Let any tiles requested by the rotation settle before capturing the
    // comparison image and timing the decoder in isolation.
    await wait('idle', () => globe.resize());
    const snapshot = new Promise<Blob>((resolve, reject) => {
      const off = globe.on('render', () => {
        off();
        canvas.toBlob((blob) =>
          blob ? resolve(blob) : reject(new Error('Empty frame capture.'))
        );
      });
    });
    await wait('render', () => globe.resize());
    const saved = await get(prefix + 'frame', {
      method: 'POST',
      body: await snapshot,
    });
    if (!saved.ok) throw new Error('Could not save the comparison frame.');
    const motion = inspectMotion
      ? await (
          (await import(heightModule)) as typeof import('./mvt-terrain.ts')
        ).inspectRecordedMotion(
          globe,
          gl,
          altitudes ?? [420, 420, 420, 420, 420],
          wait
        )
      : undefined;
    const gpuMs = queries.map((query) =>
      query && gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)
        ? Number(gl.getQueryParameter(query, gl.QUERY_RESULT)) / 1e6
        : null
    );
    if (timer && gl.getParameter(timer.GPU_DISJOINT_EXT)) gpuMs.fill(null);
    const catalog = JSON.parse(
      new TextDecoder().decode(bodies.get(prefix + 'catalog'))
    ) as {
      minzoom: number;
      maxzoom: number;
      vector_layers: { id: string; minzoom?: number; maxzoom?: number }[];
    };
    const tiles = [...requested]
      .filter((path) => path !== prefix + 'catalog')
      .map((path) => {
        const [z, x, y] = path.slice(prefix.length).split('/').map(Number);
        return {
          address: { z, x, y },
          bytes: new Uint8Array((bodies.get(path) ?? repeated)!),
        };
      });
    // Time the same physical layers as the basemap, separately from painting,
    // heap storage and rendering. Discard the first decoder-only invocation.
    const decodeMs: number[] = [];
    const residentMs: number[] = [];
    const corePath = '/src/core.ts',
      geometryPath = '/src/mvt-geometry.ts';
    const storage = diagnose
      ? {
          core: await (
            (await import(corePath)) as typeof import('../../src/core.ts')
          ).createCore('auto'),
          store: (
            (await import(
              geometryPath
            )) as typeof import('../../src/mvt-geometry.ts')
          ).storeMvtTileGeometry,
        }
      : undefined;
    for (let run = 0; run < 4; run++) {
      const began = performance.now();
      let storedMs = 0;
      for (const { address, bytes } of tiles) {
        const blocks = indexMvtTile(bytes);
        for (const layer of catalog.vector_layers)
          if (
            blocks.has(layer.id) &&
            address.z >= (layer.minzoom ?? catalog.minzoom) &&
            address.z <= (layer.maxzoom ?? catalog.maxzoom)
          ) {
            const block = blocks.get(layer.id)!;
            const decoded = decodeMvtLayer(block, address, layer.id);
            if (storage) {
              const beginStore = performance.now();
              const tile = storage.store(storage.core, decoded, {
                block,
                decode: decodeMvtLayer,
                indexPoints: indexMvtPointFeatures,
              });
              // Painting reads both feature and path descriptors from the resident layer.
              void tile.data.part.data.features;
              void tile.data.part.data.paths;
              tile.dispose();
              storedMs += performance.now() - beginStore;
            }
          }
      }
      if (run) {
        const elapsed = performance.now() - began;
        decodeMs.push(elapsed - storedMs);
        if (storage) residentMs.push(elapsed);
      }
    }
    // A sweep has one warmup cycle, then three measured cycles. Each update
    // waits for its own render. No meter, pixel readback or idle wait in the loop.
    const motionSamples = [];
    if (fixture) {
      for (const motion of ['zoom', 'pan', 'rotate']) {
        const times: number[] = [],
          latency: number[] = [];
        await wait('idle', () => {
          globe.setView({ lng: longitude, z: 4200, bearing: 0 });
          globe.resize();
        });
        for (let i = 1; i <= 64; i++) {
          const t = Math.sin(((i % 16) * Math.PI) / 8);
          const pose =
            motion === 'zoom'
              ? { z: 4200 * (1 + 0.1 * t) }
              : motion === 'pan'
                ? { lng: longitude + 0.002 * t }
                : { bearing: 12 * t };
          const input = performance.now();
          await wait('render', () => globe.setView(pose));
          if (i > 16) {
            times.push(submitted - start);
            latency.push(submitted - input);
          }
        }
        motionSamples.push({
          motion,
          frames: times.length,
          cpuP50Ms: percentile(times, 0.5),
          cpuP95Ms: percentile(times, 0.95),
          inputToSubmitP50Ms: percentile(latency, 0.5),
          inputToSubmitP95Ms: percentile(latency, 0.95),
        });
      }
    }
    return {
      scene,
      renderer,
      browser: navigator.userAgent,
      ...(fixture && { motionSamples }),
      firstCenterMs: first - added,
      idleMs,
      initialTiles: initialRequests,
      tiles: tiles.map((t) => t.address),
      bytes: tiles.reduce((n, t) => n + t.bytes.length, 0),
      decodeMs,
      ...(timeline && { gpuTimer: !!timer, gpuMs, canvasUploads }),
      ...(diagnose && {
        detailMs,
        residentMs,
        meanRotationMs: Object.fromEntries(
          [...rotationTime]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 15)
            .map(([name, total]) => [name, total / frames.length])
        ),
        labels: {
          candidates: percentile(
            labels.map((v) => v.candidates),
            0.5
          ),
          comparisons: percentile(
            labels.map((v) => v.comparisons),
            0.5
          ),
          draws: percentile(
            labels.map((v) => v.draws),
            0.5
          ),
          anchorBatches: percentile(
            labels.map((v) => v.anchorBatches),
            0.5
          ),
          singleProjections: percentile(
            labels.map((v) => v.singleProjections),
            0.5
          ),
          layoutMs: percentile(
            labels.map((v) => v.ms),
            0.5
          ),
        },
      }),
      fps: (1000 * intervals.length) / (frames.at(-1)! - frames[0]),
      frameIntervalP95Ms: percentile(intervals, 0.95),
      over40: intervals.filter((ms) => ms > 40).length,
      frameIntervals: intervals.length,
      ...(motion && { motion }),
      ...(heights && { terrainTiming }),
      frameCpuP50Ms: percentile(cpu, 0.5),
      frameCpuP95Ms: percentile(cpu, 0.95),
    };
  } finally {
    if (diagnose && timeline) Reflect.deleteProperty(window, '__mvtProbe');
    if (timeline) gl.texImage2D = upload;
    if (liveQuery) gl.endQuery(timer.TIME_ELAPSED_EXT);
    for (const query of queries) gl.deleteQuery(query);
    window.fetch = originalFetch;
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    map?.release();
    data.release();
    if (frameError)
      throw new Error('Uncaught error during MVT measurement: ' + frameError);
  }
};
