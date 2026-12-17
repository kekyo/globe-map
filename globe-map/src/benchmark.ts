// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createGpuObservation } from './gpu-observation.ts';
import { releaseMethods } from './disposal.ts';
import pinSvg from '../assets/drop-pin.svg?raw';
import { createGlobeDataRuntime } from './globe-data.ts';
import type { createGlobeView } from './globe.ts';
import { createMeter } from './measurement.ts';
import { createRecording, createWorkload } from './benchmark-workload.ts';
import type { RecordingState } from './benchmark-workload.ts';
import type {
  GlobeDataOptions,
  GlobeOptions,
  GlobeQuality,
  TileSource,
} from './types.ts';
import type { FrameMeasurement } from './measurement.ts';
import { createPublicInterpolationWorkload } from './interpolation-workload.ts';
import type { PublicInterpolationWorkload } from './interpolation-workload.ts';
import {
  createOwnedTimelineCalculation,
  createOwnedTimelineMarksCalculation,
} from './height-grid-factory.ts';
import type { HeightGridFactory } from './height-grid-factory-types.ts';

export type {
  GpuMeasurement,
  GpuMeasurementSession,
  GpuResources,
} from './gpu-observation.ts';
export type { GpuSample } from './gpu-timer.ts';
export type { FrameMeasurement, InputMeasurement } from './measurement.ts';
export type { AllocationStatistics, AllocationUsage } from './core.ts';
export type { RecordingState } from './benchmark-workload.ts';
export type { PublicInterpolationWorkload } from './interpolation-workload.ts';

/** Create ordinary playback arithmetic with independent opt-in input observation.
 * @param factory Exact active factory sharing the app/map heap.
 * @returns Calculation, local recording switch, input measurement and scratch/capacity readings.
 * @remarks Does not create another heap, schedule frames or change any shared native
 * observation switch. Scratch bytes exclude allocator metadata, JS and other owners.
 * Dispose the calculation or its creating factory when finished. */
export const createObservedTimelineCalculation = (
  factory: HeightGridFactory
) => {
  const meter = createMeter(() => performance.now());
  const owner = createOwnedTimelineCalculation(factory, meter);
  return {
    calculation: owner.calculation,
    measureInput: meter.measureInput,
    setRecording: (enabled: boolean): void => {
      meter.enabled = enabled;
    },
    resources: owner.resources,
  };
};

/** Create shared mark arithmetic with independent opt-in transfer observation.
 * @param factory Exact active factory sharing the application heap.
 * @returns Calculation, local recording switch, input measurement and workspace readings.
 * @remarks Input counters measure heap writes; output counters measure native-value reads,
 * including work before failure. Scalar ABI arguments and JS allocations are excluded.
 * Resources include both banks and growth overlap, excluding allocator overhead and other
 * owners. Shared heap observation switches are unchanged. Dispose through the calculation. */
export const createObservedTimelineMarksCalculation = (
  factory: HeightGridFactory
) => {
  const meter = createMeter(() => performance.now());
  const owner = createOwnedTimelineMarksCalculation(factory, meter);
  return {
    calculation: owner.calculation,
    measureInput: meter.measureInput,
    setRecording: (enabled: boolean): void => {
      meter.enabled = enabled;
    },
    resources: owner.resources,
  };
};

/** Creates an instrumented dataset. Register sources before creating observed views.
 * @param options Dataset heap and backend selection. @returns Dataset with an observed view factory.
 * @remarks Wasm capacity, native ownership and GPU accounting measure different resources. */
export const createObservedGlobeData = async (
  options: GlobeDataOptions = {}
) => {
  const meter = createMeter(() => performance.now());
  const runtime = await createGlobeDataRuntime(options, meter);
  return Object.assign(runtime.data, {
    /** Creates a view with opt-in frame measurements and ordinary scheduling.
     * @param canvas Application surface. @param options Initial view and quality settings.
     * @param onFrame Runs after submission. @param beforeFrame Runs before evaluation.
     * @returns View and diagnostic counters. */
    createObservedView: (
      canvas: HTMLCanvasElement,
      options: GlobeOptions,
      onFrame: (frame: FrameMeasurement | undefined) => void,
      beforeFrame: () => void
    ) =>
      observeView(
        runtime.open(canvas, options, {
          meter,
          observeGpu: createGpuObservation,
          beforeFrame,
          afterFrame: onFrame,
        }),
        meter
      ),
  });
};

const observeView = (
  globe: ReturnType<typeof createGlobeView>,
  meter: ReturnType<typeof createMeter>
) => {
  return {
    map: globe.map,
    /** Starts a view-local WebGL interval independently of setRecording.
     * @param timeoutMs Positive time limit in milliseconds for collecting results after stop (default 5000).
     * @returns A handle whose stop method asynchronously returns draw counts, storage and GPU samples.
     * @remarks Finish the preceding interval first. Do not run another elapsed-time query on this context. */
    startGpuMeasurement: (timeoutMs?: number) => {
      if (!globe.gpu) throw new Error('GPU observation requires a WebGL view.');
      return globe.gpu.start(timeoutMs);
    },
    /** @param resetPeak Restarts the peak at current ownership. @returns Resident vector bytes and cumulative geometry work. */
    vectorStatistics: (resetPeak = false) => {
      const [bytes, peakBytes, builds, queries, primitives] =
        globe.core.doubles(
          globe.core.api.gm_vector_observe(Number(resetPeak)),
          5
        );
      return { bytes, peakBytes, builds, queries, primitives };
    },
    measureInput: meter.measureInput,
    inputStage: meter.stage,
    inputWork: meter.work,
    setRecording: (enabled: boolean): void => {
      meter.enabled = enabled;
      globe.core.setSurfaceObservation(enabled);
      globe.core.setHeightObservation(enabled);
      globe.core.setHistoryObservation(enabled);
      globe.core.setLiveObservation(enabled);
      globe.core.setGeometryObservation(enabled);
      globe.core.setRequestObservation(enabled);
      globe.core.setImageObservation(enabled);
      globe.core.setPacketObservation(enabled);
      globe.core.setDrawObservation(enabled);
      globe.core.setCompositionObservation(enabled);
      globe.core.setControlsObservation(enabled);
      globe.core.setAtlasObservation(enabled);
      globe.core.setElevationObservation(enabled);
      globe.core.setElevationModelObservation(enabled);
      globe.core.setTerrainSummaryObservation(enabled);
    },
    /** @returns Cumulative native subject searches, interpolations and selected-frame copies.
     * @remarks Counters advance only while recording; subtract snapshots for one input interval. */
    historyStatistics: globe.core.getHistoryStatistics,
    /** @returns Cumulative native live store, log, history, snapshot, time-index,
     * coverage, evaluation and projection work. Subtract snapshots for one input interval.
     * @remarks Counters advance only while recording, including failed work.
     * Reading them does not enter the measured operation totals. */
    liveStatistics: globe.core.getLiveStatistics,
    /** @returns Native geometry work, including mesh factories called inside preparation.
     * @remarks Subtract cumulative snapshots for input intervals. Reads bypass the meter. */
    geometryStatistics: globe.core.getGeometryStatistics,
    /** @returns Cumulative native request selection/union work, excluding getter reads. */
    requestStatistics: globe.core.getRequestStatistics,
    /** @returns Native image planning and fallback work; disabled unless recording. */
    imageStatistics: globe.core.getImageStatistics,
    /** @returns Cumulative native packet comparisons, UV preparation and publication work.
     * @remarks Counters advance only while recording; reads bypass the operation meter. */
    packetStatistics: globe.core.getPacketStatistics,
    /** @returns Native frame preparation and origin calculations, including preflight work.
     * @remarks Counters advance only while recording; reads bypass the operation meter. */
    drawStatistics: globe.core.getDrawStatistics,
    /** @returns Cumulative native source/layer walks, shape comparisons and clip work.
     * @remarks Counters advance only while recording; reads bypass the operation meter. */
    compositionStatistics: globe.core.getCompositionStatistics,
    /** @returns Cumulative native pointer calls, coordinate conversions and gesture calls.
     * @remarks Subtract snapshots around input events, which usually precede frame measurement.
     * Counters advance only while recording; reads bypass the operation meter. */
    controlsStatistics: globe.core.getControlsStatistics,
    /** @returns Cumulative native atlas admission, pixel and placement work.
     * @remarks Subtract snapshots around image input/upload intervals separately
     * from frames. Counter reads bypass the operation meter. */
    atlasStatistics: globe.core.getAtlasStatistics,
    /** Starts a new atlas peak interval at current ownership, retaining work counters.
     * @remarks Independent of the live-history allocation groups and recording mode. */
    resetAtlasPeaks: globe.core.resetAtlasPeaks,
    /** @returns Cumulative native elevation input and decoding work, including failed work.
     * @remarks Counters advance while recording. Subtract snapshots around input
     * intervals; reads bypass the operation meter. */
    elevationStatistics: globe.core.getElevationStatistics,
    /** Reset elevation peak to current ownership, retaining work and recording mode. */
    resetElevationPeaks: globe.core.resetElevationPeaks,
    /** @returns Heap-wide cumulative correction-model validation, comparison and reference work.
     * @remarks Counters advance only while recording, including failed work.
     * Subtract snapshots around model input separately from frame deltas.
     * Reads bypass the operation meter. Normalization retains/releases are included,
     * but interpolated output cells are not model validation/comparison work. */
    elevationModelStatistics: globe.core.getElevationModelStatistics,
    /** Reset the model peak to current ownership without changing work or recording.
     * @remarks Independent of elevation samples and the live allocation groups. */
    resetElevationModelPeaks: globe.core.resetElevationModelPeaks,
    /** @returns Heap-wide cumulative terrain-summary construction and query work.
     * @remarks Counters advance only while recording, including failed work.
     * Subtract snapshots around grid input separately from frame deltas.
     * Reads bypass the operation meter. */
    terrainSummaryStatistics: globe.core.getTerrainSummaryStatistics,
    /** Reset the summary peak to current ownership without changing work or recording.
     * @remarks Independent of grid, elevation and correction-model ownership. */
    resetTerrainSummaryPeaks: globe.core.resetTerrainSummaryPeaks,
    /** Start a new allocation-peak interval at current ownership without resetting work counters.
     * @remarks Does not change recording mode or schedule a frame. */
    resetAllocationPeaks: globe.core.resetAllocationPeaks,
    /** @returns Wasm capacity, live history/projection ownership, all native attributes and tracked resource counts. */
    resources: () => ({
      gpu: globe.gpu?.resources() ?? { textureBytes: 0, programs: 0 },
      wasmCapacityBytes: globe.core.memory.buffer.byteLength,
      // Exclusive owner bytes and shared attribute-reference bytes are distinct
      // quantities. Neither is interchangeable with allocated Wasm capacity.
      history: globe.core.getHistoryMemory(),
      // Attribute and projection reference charges are not exclusive allocations.
      // Shared observations/keys occur only in store; these are current amounts,
      // not allocation peaks. Attributes are counted once in their separate group.
      live: globe.core.getLiveMemory(),
      attributes: globe.core.getAttributeMemory(),
      // The simultaneous peak covers these nine modules, including their
      // transient allocations. It excludes other native owners and Wasm capacity.
      allocations: globe.core.getAllocationStatistics(),
      // Geometry reference bytes overlap physical mesh memory; keep them separate.
      geometry: globe.core.getGeometryMemory(),
      meshes: globe.core.getMeshMemory(),
      requests: globe.core.getRequestMemory(),
      images: globe.core.getImageMemory(),
      // Packet metadata and unique UV bytes are separate physical allocations.
      // Mesh-reference bytes overlap meshes above and must not be added to them.
      packets: globe.core.getPacketMemory(),
      // Draw snapshots and offsets contain no retained mesh/input references.
      draw: globe.core.getDrawMemory(),
      // Composition owns settings/order/output capacity, borrowing data and appearance owners.
      composition: globe.core.getCompositionMemory(),
      // Pointer state owns its input scratch but borrows camera values.
      controls: globe.core.getControlsMemory(),
      // Native RGBA overlaps the logical imagePixelBytes charge, not JS/GPU storage.
      atlas: globe.core.getAtlasMemory(),
      // Sample payloads count once even when multiple leases retain them.
      elevation: globe.core.getElevationMemory(),
      // Physical correction payload/owner bytes are disjoint from elevation above.
      // References do not duplicate payload storage; current remains valid while off.
      elevationModel: globe.core.getElevationModelMemory(),
      // Unique summary allocations are disjoint from grid descriptors and samples.
      // referenceBytes is a per-descriptor charge, not additional physical storage.
      terrainSummary: globe.core.getTerrainSummaryMemory(),
      ...meter.resources(),
    }),
  };
};

/** Reproducible benchmark input. Creating a session only prepares a static preview. */
export interface BenchmarkOptions {
  /** Explicit backend; unsupported SIMD rejects preparation. */
  readonly wasm: 'scalar' | 'simd';
  /** Total points, from 0 through 100,000. */
  readonly pointCount: number;
  /** Updated prefix of the point set, from 0 through pointCount. */
  readonly updatedPointCount: number;
  /** Nonzero uint32 input seed. */
  readonly seed: number;
  /** Frames excluded before recording, from 0 through 10,000. */
  readonly warmupFrames: number;
  /** Frames to save, from 1 through 10,000. */
  readonly frames: number;
  /** Whether the camera follows the fixed 240-frame pan and bearing trajectory. */
  readonly cameraMotion: boolean;
  /** Exercises public per-item updates instead of the legacy native trajectory when supplied. */
  readonly interpolation?: PublicInterpolationWorkload;
  /** User-supplied revision/build and hardware identifier, included verbatim in the report. */
  readonly reference: string;
  /** Raster source; use identical locally served images for comparisons. */
  readonly source: TileSource;
  /** Rendering overrides; omitted fields use ordinary map defaults. */
  readonly quality?: Partial<GlobeQuality>;
  /** Lifecycle notification outside the measured CPU interval; no per-frame UI callback. */
  readonly onState?: (state: RecordingState) => void;
}

const initialView = { lng: 139.7, lat: 35.7, z: 10000, bearing: 0 };

/**
 * Prepares a dedicated globe and uploads both trajectory endpoints, without measuring.
 * @param canvas Existing canvas; dispose its previous map/session before reuse.
 * @param options Repeatable workload, backend, raster source and reporting settings.
 * @returns A single-run session. Call start explicitly; dispose when finished.
 * @remarks The default workload replays uploaded native trajectories. Supplying interpolation
 * exercises public source, layer and camera updates on a fixed 60 Hz simulation clock.
 * Preparation rejects on image loading errors, context loss, or invalid options.
 */
export const createBenchmark = async (
  canvas: HTMLCanvasElement,
  options: BenchmarkOptions
) => {
  if (
    !['scalar', 'simd'].includes(options.wasm) ||
    typeof options.cameraMotion !== 'boolean' ||
    typeof options.reference !== 'string' ||
    !options.reference.trim() ||
    (options.onState !== undefined && typeof options.onState !== 'function')
  )
    throw new RangeError(
      'Invalid benchmark backend, camera mode or reference.'
    );
  const { onState, ...input } = options;
  const configuration = {
    ...input,
    source: { ...input.source },
    quality: { ...input.quality },
    ...(input.interpolation
      ? {
          interpolation: {
            ...input.interpolation,
            easing: { ...input.interpolation.easing },
          },
        }
      : {}),
  };
  const workload = createWorkload(
    input.pointCount,
    input.updatedPointCount,
    input.seed
  );
  const recording = createRecording(input.warmupFrames, input.frames);
  const meter = createMeter(() => performance.now());
  let step: (frame: number, timestampMs: number) => void = () => {};
  let beforeFrame: () => number | void = () => {};
  let originTime = 0;
  let finish: () => void = () => {};
  let disposed = false;
  let startedAt: string | null = null;
  let finishedAt: string | null = null;
  const runtime = await createGlobeDataRuntime({ wasm: input.wasm }, meter);
  const { data } = runtime;
  let globe: ReturnType<typeof createGlobeView>;
  try {
    globe = runtime.open(
      canvas,
      {
        view: initialView,
        // Each replay frame already supplies its pose or an explicit interpolation.
        cameraMotion: false,
        quality: input.quality,
      },
      {
        meter,
        beforeFrame: () => beforeFrame(),
        afterFrame: (sample) => {
          if (
            recording.state() === 'completed' ||
            recording.state() === 'aborted'
          )
            return false;
          if (!sample || recording.state() !== 'running') return;
          if (gl.isContextLost()) {
            cancel('WebGL context lost during submission.');
            return;
          }
          recording.push(sample);
          if (recording.state() === 'completed') finish();
          else globe.schedule();
          return recording.state() === 'running';
        },
      }
    );
  } catch (error) {
    data.release();
    throw error;
  }
  const { map } = globe;
  try {
    map.addLayer({
      id: 'benchmark-raster',
      type: 'raster',
      source: data.addSource({
        id: 'benchmark-raster',
        type: 'raster-xyz',
        ...configuration.source,
      }),
    });
    const image =
      configuration.interpolation || input.pointCount
        ? await data.addIcon({
            id: 'benchmark-pin',
            image: 'data:image/svg+xml,' + encodeURIComponent(pinSvg),
          })
        : undefined;
    if (configuration.interpolation) {
      step = createPublicInterpolationWorkload(
        data,
        map,
        workload,
        configuration.interpolation,
        input.cameraMotion,
        image!
      ).step;
    } else if (input.pointCount) {
      const layer = data.addSource({ id: 'benchmark-points', type: 'points' });
      map.addLayer({
        id: 'benchmark-points',
        type: 'icons',
        source: layer,
        style: {
          image: image!,
          width: 24,
          height: 32,
          anchor: [0.5, 1],
          color: [1, 0.3, 0.1, 1],
        },
      });
      layer.add(workload.points);
      const motion = globe
        .getPointStore(layer.id)
        .createMotion(workload.targets, 240);
      step = motion.step;
    }
    // Preparation includes image loading and the initial GPU upload, without clock reads.
    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        idle();
        failed();
        lost();
      };
      const idle = map.on('idle', () => {
        cleanup();
        resolve();
      });
      const failed = map.on('error', (error) => {
        cleanup();
        reject(error);
      });
      const lost = map.on('contextlost', () => {
        cleanup();
        reject(new Error('Context lost during preparation.'));
      });
      globe.schedule();
    });
  } catch (error) {
    try {
      map.release();
    } finally {
      data.release();
    }
    throw error;
  }
  // The public input arrays are temporary; the native store and trajectory own replay data.
  workload.points.length = workload.targets.length = 0;
  const surface = {
    width: canvas.clientWidth,
    height: canvas.clientHeight,
    dpr: window.devicePixelRatio,
  };
  const gl = canvas.getContext('webgl2')!;
  const driver = gl.getExtension('WEBGL_debug_renderer_info');
  const environment = {
    userAgent: navigator.userAgent,
    ...surface,
    webgl: {
      vendor: String(gl.getParameter(gl.VENDOR)),
      renderer: String(gl.getParameter(gl.RENDERER)),
      version: String(gl.getParameter(gl.VERSION)),
      unmaskedVendor: driver
        ? String(gl.getParameter(driver.UNMASKED_VENDOR_WEBGL))
        : null,
      unmaskedRenderer: driver
        ? String(gl.getParameter(driver.UNMASKED_RENDERER_WEBGL))
        : null,
    },
    rendering: map.getRenderingInfo(),
    quality: map.getQuality(),
    initialView: { ...initialView },
  };
  const events = new AbortController();
  finish = (): void => {
    meter.enabled = false;
    globe.core.setSurfaceObservation(false);
    globe.core.setHeightObservation(false);
    globe.core.setGeometryObservation(false);
    globe.core.setRequestObservation(false);
    globe.core.setImageObservation(false);
    globe.core.setAtlasObservation(false);
    globe.core.setElevationObservation(false);
    globe.core.setElevationModelObservation(false);
    globe.core.setTerrainSummaryObservation(false);
    finishedAt = new Date().toISOString();
    onState?.(recording.state());
  };
  const cancel = (reason: string): void => {
    if (recording.state() !== 'ready' && recording.state() !== 'running')
      return;
    recording.cancel(reason);
    finish();
  };
  const changedSurface = (): boolean =>
    canvas.clientWidth !== surface.width ||
    canvas.clientHeight !== surface.height ||
    window.devicePixelRatio !== surface.dpr;
  const invalidate = (): void => {
    if (recording.state() === 'running' && changedSurface())
      cancel('Viewport or device pixel ratio changed.');
  };
  const observer = new ResizeObserver(invalidate);
  observer.observe(canvas);
  window.addEventListener('resize', invalidate, { signal: events.signal });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (recording.state() === 'running' && document.hidden)
        cancel('Document became hidden.');
    },
    { signal: events.signal }
  );
  map.on('contextlost', () => cancel('WebGL context lost.'));
  map.on('error', (error) => cancel(error.message));
  beforeFrame = (): number | void => {
    if (recording.state() !== 'running') return;
    if (document.hidden || changedSurface()) {
      cancel('Document visibility, viewport or device pixel ratio changed.');
      return;
    }
    try {
      const frame = recording.frame();
      const time = configuration.interpolation
        ? originTime + ((frame - 1) * 1000) / 60
        : 0;
      step(frame, time);
      if (input.cameraMotion && !configuration.interpolation) {
        const phase = (frame % 240) / 120;
        const offset = phase <= 1 ? phase : 2 - phase;
        map.setView({
          ...initialView,
          lng: initialView.lng + offset * 0.06,
          bearing: offset * 90,
        });
      }
      if (configuration.interpolation) return time;
    } catch (error) {
      // A failed native update retires its store; remove it before layer preparation.
      map.removeLayer('benchmark-points');
      cancel(error instanceof Error ? error.message : String(error));
    }
  };
  return {
    /** @returns Current lifecycle state; a disposed session cannot be started. */
    state: recording.state,
    /** Starts exactly one run. No measurement is performed before this call.
     * @remarks Throws if hidden, resized since preparation, disposed or already started. */
    start: (): void => {
      if (disposed) throw new Error('Benchmark has been disposed.');
      if (
        document.hidden ||
        changedSurface() ||
        map.getRenderingInfo().contextLost
      )
        throw new Error(
          'Prepare again on a visible, stable canvas before starting.'
        );
      recording.start();
      originTime = performance.now();
      startedAt = new Date().toISOString();
      meter.enabled = true;
      globe.core.setSurfaceObservation(true);
      globe.core.setHeightObservation(true);
      globe.core.setGeometryObservation(true);
      globe.core.setRequestObservation(true);
      globe.core.setImageObservation(true);
      globe.core.setAtlasObservation(true);
      globe.core.setElevationObservation(true);
      globe.core.setElevationModelObservation(true);
      globe.core.setTerrainSummaryObservation(true);
      globe.schedule();
      onState?.(recording.state());
    },
    /** @param reason Explanation saved with the invalid partial recording. */
    cancel,
    /** @returns JSON-serializable report after completion/cancellation, otherwise undefined. */
    getResult: () => {
      const result = recording.result();
      return result
        ? {
            schemaVersion: 1,
            workload: configuration.interpolation
              ? 'tokyo-public-interpolation-v1'
              : 'tokyo-xorshift32-linear-pingpong-v1',
            periodFrames: 240,
            configuration,
            environment,
            startedAt,
            finishedAt,
            ...result,
          }
        : undefined;
    },
    /** Releases native, WebGL and event resources; repeated calls have no effect. */
    ...releaseMethods((): void => {
      if (disposed) return;
      disposed = true;
      cancel('Session disposed.');
      events.abort();
      observer.disconnect();
      try {
        map.release();
      } finally {
        data.release();
      }
    }),
  };
};

/** Manually started diagnostic session. */
export type BenchmarkSession = Awaited<ReturnType<typeof createBenchmark>>;
