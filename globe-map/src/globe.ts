// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { createGpuObservation } from './gpu-observation.ts';
import { createLayerEngine } from './layer-engine';
import type { FrameMeasurement, Meter, NativeSample } from './measurement';
import type { CoordinateCore } from './core.ts';
import type { GlobeDataState } from './globe-data-state.ts';
import { getCanvasBox } from './canvas-box';
import { createViewState } from './view-state';
import { createBackgroundRenderer } from './renderer';
import { createSceneTarget, getSceneSampleCount } from './scene-target.ts';
import { requireSurfaceSampling } from './raster-geometry.ts';
import { defaultQuality, updateQuality } from './quality';
import { createLighting, validateLighting } from './lighting';
import { createStars, defaultStars, validateStars } from './stars';
import type { GlobeData, GlobeEvents, GlobeMap, GlobeOptions } from './types';
import { createTerrainController } from './terrain-provider.ts';
import { validateVerticalReference } from './terrain.ts';
import { releaseMethods, completeDisposal } from './disposal.ts';
import { bindPointerInput } from './pointer-bindings.ts';

const validateLabelDepthMode = (value: import('./types.ts').LabelDepthMode) => {
  if (value !== 'scene' && value !== 'overlay')
    throw new RangeError('Unknown label depth mode.');
  return value;
};

/** Frame hooks reserved for the benchmark driver. */
export interface GlobeHooks {
  /** Wrap this view’s context only for a dedicated observed view. */
  readonly observeGpu?: typeof createGpuObservation;
  /** Opt-in recorder. */
  readonly meter: Meter;
  /** Runs before evaluation; may supply a deterministic simulation time for a diagnostic workload. */
  readonly beforeFrame: () => number | void;
  /** Runs after submission, outside CPU timing; false suppresses automatic animation continuation. */
  readonly afterFrame: (sample: FrameMeasurement | undefined) => boolean | void;
}

/** @param canvas Owned surface. @param options Public options. @param hooks Benchmark hooks.
 * @returns Map and explicit internal access for the benchmark driver. */
export const createGlobeView = (
  canvas: HTMLCanvasElement,
  options: GlobeOptions,
  hooks: GlobeHooks | undefined,
  core: CoordinateCore,
  data: GlobeDataState,
  owner: GlobeData,
  releaseData: () => void
) => {
  let labelDepthMode = validateLabelDepthMode(
    options.labelDepthMode ?? 'scene'
  );
  const limits = options.limits ?? {
    minAltitude: 100,
    maxAltitude: 50_000_000,
  };
  const fov = options.fieldOfView ?? 45;
  if (
    ![limits.minAltitude, limits.maxAltitude, fov].every(Number.isFinite) ||
    limits.minAltitude <= 0 ||
    limits.maxAltitude < limits.minAltitude ||
    fov <= 1 ||
    fov >= 150
  ) {
    throw new RangeError('Invalid altitude limits or field of view.');
  }
  let quality = updateQuality(defaultQuality, options.quality ?? {});
  const initialLighting = validateLighting(
    options.lighting ?? { mode: 'none' }
  );
  const initialStars = validateStars({ ...defaultStars, ...options.stars });
  const antialias = options.antialias ?? true;
  if (typeof antialias !== 'boolean')
    throw new RangeError('Antialias must be a boolean.');
  const verticalReference = validateVerticalReference(
    options.verticalReference ?? 'sphere'
  );
  // Until the public map can dispose itself, every completed acquisition stays
  // in this rollback list. A shared heap must survive a rejected map creation.
  const initialization: (() => void)[] = [releaseData];
  let disposeInitializedMap: (() => void) | undefined;
  try {
    const context = canvas.getContext('webgl2', { alpha: false, antialias });
    if (!context) throw new Error('WebGL2 is required to display the globe.');
    const gpu = hooks?.observeGpu?.(context);
    if (gpu) initialization.push(gpu.dispose);
    const gl = gpu?.context ?? context;
    // Reject unsupported scene attachments before acquiring stars or GL programs.
    requireSurfaceSampling(gl, getSceneSampleCount(gl));
    const stars = createStars(core, initialStars);
    initialization.push(stars.dispose);
    let renderer = createBackgroundRenderer(gl, stars, hooks?.meter);
    initialization.push(() => renderer.dispose());
    let target: ReturnType<typeof createSceneTarget> | undefined;
    let disposed = false;
    let disposing = false;
    let contextLost = false;
    const events = new AbortController();
    let frame = 0;
    let wakeup: ReturnType<typeof setTimeout> | undefined;
    const cancelWakeup = () => {
      if (wakeup !== undefined) clearTimeout(wakeup);
      wakeup = undefined;
    };
    initialization.push(
      () => {
        disposed = true;
      },
      () => events.abort(),
      cancelWakeup,
      () => cancelAnimationFrame(frame),
      () => target?.dispose()
    );
    const box = getCanvasBox(canvas);
    let width = Math.max(1, box.width);
    let height = Math.max(1, box.height);
    const sample = (): NativeSample => ({
      heightWork: core.getHeightStatistics(),
      surface: core.getSurfaceStatistics(),
      geometry: core.getGeometryStatistics(),
      requests: core.getRequestStatistics(),
      images: core.getImageStatistics(),
      packets: core.getPacketStatistics(),
      draw: core.getDrawStatistics(),
      composition: core.getCompositionStatistics(),
      controls: core.getControlsStatistics(),
      atlas: core.getAtlasStatistics(),
      elevation: core.getElevationStatistics(),
      elevationModel: core.getElevationModelStatistics(),
      terrainSummary: core.getTerrainSummaryStatistics(),
      ...engine.statistics(),
      interpolationEvaluations: core.getInterpolationEvaluations(),
      memoryGrowths: core.getMemoryGrowths(),
      memoryBytes: core.memory.buffer.byteLength,
    });
    const terrainController = createTerrainController();
    let selectionDirty = true;
    let bufferDirty = true;
    const listeners = new Map<keyof GlobeEvents, Set<(value: never) => void>>();
    const emit = <K extends keyof GlobeEvents>(
      event: K,
      value: GlobeEvents[K]
    ): void => {
      for (const listener of listeners.get(event) ?? [])
        listener(value as never);
    };
    const assertActive = (): void => {
      if (disposed) throw new Error('This globe has been disposed.');
    };
    const engine = createLayerEngine(
      core,
      gl,
      (selection) => {
        selectionDirty ||= selection;
        schedule();
      },
      (event) => {
        if (event !== 'sourceschange') emit(event, undefined);
      },
      (error) => emit('error', error),
      verticalReference,
      data
    );
    initialization.push(engine.dispose);
    const lighting = createLighting(core, initialLighting);
    initialization.push(lighting.dispose);
    const viewState = createViewState(
      core,
      engine.clock,
      options.view,
      limits,
      width,
      height,
      fov,
      options.cameraMotion ?? {}
    );
    initialization.push(viewState.dispose);
    engine.attachView(viewState);
    const camera = viewState.camera;
    viewState.observeView().subscribe(() => {
      selectionDirty = true;
      emit('viewchange', viewState.getView());
    });
    const applyView = (operation: () => void | boolean): void => {
      assertActive();
      if (operation() === false) return;
      engine.publication.invalidate(false);
      selectionDirty = true;
      schedule();
      engine.publication.publish(() =>
        viewState.notify(engine.publication.current)
      );
    };
    const schedule = (): void => {
      if (disposed || contextLost || frame) return;
      cancelWakeup();
      frame = requestAnimationFrame((timestamp) => {
        frame = 0;
        if (hooks?.meter.enabled) hooks.meter.begin(timestamp, sample());
        const evaluationTime = hooks?.beforeFrame();
        // Publish point snapshots before borrowing render resources. A listener may
        // remove a layer or dispose the map during notification.
        if (
          !engine.advance(
            typeof evaluationTime === 'number' ? evaluationTime : timestamp
          )
        )
          return;
        // Loss is observable before its queued event, including from subscribers.
        if (disposed || contextLost || gl.isContextLost()) return;
        const revision = engine.publication.revision();
        if (bufferDirty) {
          // Resizing clears the drawing buffer. Do it in the frame that redraws
          // the globe so the compositor cannot present an intermediate blank.
          const maximum = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number;
          const viewport = gl.getParameter(
            gl.MAX_VIEWPORT_DIMS
          ) as Int32Array | null;
          if (!viewport) return;
          const scale = Math.min(
            (window.devicePixelRatio || 1) * quality.renderScale,
            quality.maxPixelRatio ?? Infinity,
            Math.min(maximum, viewport[0]) / width,
            Math.min(maximum, viewport[1]) / height
          );
          const bufferWidth = Math.max(1, Math.round(width * scale));
          const bufferHeight = Math.max(1, Math.round(height * scale));
          if (canvas.width !== bufferWidth || canvas.height !== bufferHeight) {
            canvas.width = bufferWidth;
            canvas.height = bufferHeight;
          }
          bufferDirty = false;
        }
        if (selectionDirty) {
          // Source observers can change the camera or stack synchronously during
          // selection. Keep their invalidation and finish on the scheduled frame.
          selectionDirty = false;
          terrainController.refresh();
          if (disposed || contextLost || selectionDirty) return;
          engine.select(
            camera,
            gl.drawingBufferHeight / height,
            quality,
            () =>
              !selectionDirty &&
              !disposed &&
              !contextLost &&
              revision === engine.publication.revision()
          );
        }
        if (
          disposed ||
          contextLost ||
          gl.isContextLost() ||
          selectionDirty ||
          revision !== engine.publication.revision()
        )
          return;
        const renderedView = viewState.getView();
        // Finish all coordinate allocations before any layer starts GPU transfers.
        stars.data();
        const frameLighting = engine.prepare(camera, lighting.evaluate);
        if (
          !frameLighting ||
          disposed ||
          contextLost ||
          revision !== engine.publication.revision()
        )
          return;
        gpu?.begin(timestamp);
        try {
          const light = engine.prepareShadows(
            frameLighting,
            quality.shadowQuality
          );
          target ??= createSceneTarget(gl);
          target.begin();
          renderer.render(light, stars.data(), !engine.terrainActive());
          engine.render(light, quality, target, labelDepthMode);
          target.present();
        } finally {
          gpu?.end();
        }
        const measurement = hooks?.meter.enabled
          ? hooks.meter.end(sample())
          : undefined;
        const continueAnimation = hooks?.afterFrame(measurement) !== false;
        emit('render', renderedView);
        if (!continueAnimation) {
          if (frame) cancelAnimationFrame(frame);
          frame = 0;
          return;
        }
        if (disposed || contextLost) return;
        const moving = engine.moving();
        const next = moving ? undefined : engine.nextMotionStart();
        if (
          moving ||
          (next !== undefined && typeof evaluationTime === 'number')
        ) {
          // The benchmark can supply a manual timeline unrelated to wall time.
          schedule();
        } else if (!frame && next !== undefined) {
          // A distant command keeps the map busy without submitting unchanged frames.
          const delay = Math.min(
            2_147_483_647,
            Math.max(0, next - performance.now())
          );
          wakeup = setTimeout(() => {
            wakeup = undefined;
            schedule();
          }, delay);
        }
        if (
          !disposed &&
          !contextLost &&
          !frame &&
          wakeup === undefined &&
          !selectionDirty &&
          !terrainController.pending() &&
          !engine.pending()
        )
          emit('idle', renderedView);
      });
    };
    const resize = (): void => {
      assertActive();
      engine.publication.invalidate(false);
      const box = getCanvasBox(canvas);
      width = Math.max(1, box.width);
      height = Math.max(1, box.height);
      bufferDirty = true;
      viewState.resize(width, height);
      selectionDirty = true;
      schedule();
    };
    const observeResize = (): void => {
      if (!disposed) resize();
    };
    const observer = new ResizeObserver(observeResize);
    initialization.push(() => observer.disconnect());
    observer.observe(canvas);
    window.addEventListener('resize', observeResize, { signal: events.signal });
    let pixelRatio: MediaQueryList;
    const watchPixelRatio = (): void => {
      pixelRatio?.removeEventListener('change', onPixelRatio);
      pixelRatio = window.matchMedia(
        `(resolution: ${window.devicePixelRatio}dppx)`
      );
      pixelRatio.addEventListener('change', onPixelRatio);
    };
    const onPixelRatio = (): void => {
      if (!disposed) {
        watchPixelRatio();
        resize();
      }
    };
    initialization.push(() =>
      pixelRatio?.removeEventListener('change', onPixelRatio)
    );
    watchPixelRatio();
    canvas.addEventListener(
      'webglcontextlost',
      (event) => {
        event.preventDefault();
        contextLost = true;
        gpu?.lose();
        cancelWakeup();
        cancelAnimationFrame(frame);
        frame = 0;
        // Release owned Wasm meshes while invalid GL handles are still ignored.
        // Deleting those handles after restoration would raise INVALID_OPERATION.
        renderer.dispose();
        target?.dispose();
        target = undefined;
        engine.lose();
        emit('contextlost', undefined);
      },
      { signal: events.signal }
    );
    canvas.addEventListener(
      'webglcontextrestored',
      () => {
        try {
          // Restored contexts must re-enable extensions before acquiring new programs.
          requireSurfaceSampling(gl, getSceneSampleCount(gl));
          // Old handles were invalidated by the browser. CPU images remain cached;
          // the new renderer uploads only images needed by the current view.
          renderer = createBackgroundRenderer(gl, stars, hooks?.meter);
          contextLost = false;
          gpu?.restore();
          resize();
          emit('contextrestored', undefined);
        } catch (error) {
          contextLost = true;
          emit(
            'error',
            error instanceof Error ? error : new Error(String(error))
          );
        }
      },
      { signal: events.signal }
    );
    let unbindPointerInput = (): void => {};
    const map: GlobeMap = {
      data: owner,
      getPointView: engine.getPointView,
      setCameraTracking: engine.setCameraTracking,
      addLayer: engine.addLayer,
      getMvtFeatures: engine.getMvtFeatures,
      pickSymbol: engine.pickSymbol,
      setSymbolLayout: engine.setSymbolLayout,
      getLayers: engine.getLayers,
      observeLayers: engine.observeLayers,
      getAttributions: engine.getAttributions,
      observeAttributions: engine.observeAttributions,
      getLayer: engine.getLayer,
      moveLayer: engine.moveLayer,
      removeLayer: engine.removeLayer,
      getView: viewState.getView,
      getViewInterpolationState: (time) => {
        assertActive();
        return viewState.read(time);
      },
      observeViewInterpolation: viewState.observeInterpolation,
      getLighting: () => {
        assertActive();
        return lighting.observer.getSnapshot();
      },
      observeLighting: () => lighting.observer,
      getStars: () => {
        assertActive();
        return stars.observer.getSnapshot();
      },
      observeStars: () => stars.observer,
      createTerrainProvider: (options) =>
        terrainController.create(map, options, schedule),
      setTerrain: (terrain) =>
        terrainController.replace(() =>
          engine.setTerrain(data.groundData.terrain(terrain))
        ),
      setHeightScene: (scene) =>
        terrainController.replace(() =>
          engine.setHeightScene({
            ...scene,
            terrain: data.groundData.terrain(scene.terrain),
            corrections: data.groundData.corrections(scene.corrections),
          })
        ),
      setHeightCorrections: (models) =>
        engine.setHeightCorrections(data.groundData.corrections(models)),
      getTerrainState: engine.getTerrainState,
      observeTerrain: engine.observeTerrain,
      setLabelDepthMode: (mode) => {
        assertActive();
        if (labelDepthMode === mode) return;
        labelDepthMode = validateLabelDepthMode(mode);
        engine.publication.invalidate(false);
        schedule();
      },
      setGroundColor: (color) => {
        assertActive();
        engine.setGroundColor(color);
      },
      getSurfaceTileRequests: (options) => {
        assertActive();
        return engine.getSurfaceTileRequests(
          camera,
          options,
          Math.max(1, canvas.height) / height,
          quality
        );
      },
      getTerrainTileRequests: (options) => {
        assertActive();
        return engine.getTerrainTileRequests(
          camera,
          options,
          Math.max(1, canvas.height) / height,
          quality
        );
      },
      updateTerrainAcquisition: (acquisition) => {
        assertActive();
        return engine.updateTerrainAcquisition(
          camera,
          acquisition,
          Math.max(1, canvas.height) / height,
          quality
        );
      },
      setStars: (next) => {
        assertActive();
        if (!stars.set(next)) return;
        engine.publication.invalidate(false);
        schedule();
        engine.publication.publish(() =>
          stars.notify(engine.publication.current)
        );
      },
      setLighting: (next) => {
        assertActive();
        if (!lighting.set(next)) return;
        engine.publication.invalidate(false);
        schedule();
        engine.publication.publish(() =>
          lighting.notify(engine.publication.current)
        );
      },
      setSunlightTime: (utcTimeMs) => {
        assertActive();
        if (!lighting.setSunlightTime(utcTimeMs)) return;
        engine.publication.invalidate(false);
        schedule();
        engine.publication.publish(() =>
          lighting.notify(engine.publication.current)
        );
      },
      getQuality: () => {
        assertActive();
        return { ...quality };
      },
      setQuality: (patch) => {
        assertActive();
        const next = updateQuality(quality, patch);
        if (
          next.renderScale === quality.renderScale &&
          next.maxPixelRatio === quality.maxPixelRatio &&
          next.textureFiltering === quality.textureFiltering &&
          next.shadowQuality === quality.shadowQuality &&
          next.anisotropy === quality.anisotropy &&
          next.geometryErrorPixels === quality.geometryErrorPixels &&
          next.tileResolutionScale === quality.tileResolutionScale
        )
          return;
        const resolutionChanged =
          next.renderScale !== quality.renderScale ||
          next.maxPixelRatio !== quality.maxPixelRatio;
        if (
          resolutionChanged ||
          next.geometryErrorPixels !== quality.geometryErrorPixels ||
          next.tileResolutionScale !== quality.tileResolutionScale
        ) {
          selectionDirty = true;
          // Hysteresis belongs to one quality target, not a previous preset.
          engine.resetSplits();
        }
        quality = next;
        engine.publication.invalidate(false);
        if (resolutionChanged) resize();
        else schedule();
      },
      getRenderingInfo: () => {
        assertActive();
        const lost = contextLost || gl.isContextLost();
        return {
          width: lost ? 0 : gl.drawingBufferWidth,
          height: lost ? 0 : gl.drawingBufferHeight,
          antialias: lost
            ? null
            : (gl.getContextAttributes()?.antialias ?? false),
          anisotropy: lost ? null : renderer.getAnisotropy(quality),
          contextLost: lost,
          wasm: core.variant,
          geometryLimited: engine.isLimited(),
          ...(lost ? { tileCount: 0, vertexCount: 0 } : engine.geometryInfo()),
        };
      },
      setView: (next, time = performance.now()) =>
        applyView(() => viewState.setView(next, time)),
      panBy: (dx, dy, origin, time = performance.now()) =>
        applyView(() =>
          viewState.pan(dx, dy, origin ?? { x: width / 2, y: height / 2 }, time)
        ),
      zoomTo: (altitude, anchor, time = performance.now()) =>
        applyView(() =>
          viewState.zoom(
            altitude,
            anchor ?? { x: width / 2, y: height / 2 },
            time
          )
        ),
      zoomBy: (factor, anchor, time = performance.now()) =>
        applyView(() =>
          viewState.zoomBy(
            factor,
            anchor ?? { x: width / 2, y: height / 2 },
            time
          )
        ),
      scaleAltitude: (factor, time = performance.now()) =>
        applyView(() => viewState.scaleAltitude(factor, time)),
      tiltBy: (degrees, time = performance.now()) =>
        applyView(() => viewState.tilt(degrees, time)),
      orientBy: (
        bearing,
        pitch,
        origin,
        destination,
        time = performance.now()
      ) =>
        applyView(() =>
          viewState.orient(bearing, pitch, origin, destination, time)
        ),
      rotateBy: (degrees, time = performance.now()) =>
        applyView(() => viewState.rotate(degrees, time)),
      project: (location) => {
        assertActive();
        return camera.project(location);
      },
      unproject: (point) => {
        assertActive();
        return camera.unproject(point);
      },
      pickSurface: (point) => {
        assertActive();
        return camera.pickSurface(point);
      },
      on: (event, listener) => {
        assertActive();
        const group = listeners.get(event) ?? new Set();
        listeners.set(event, group);
        group.add(listener as (value: never) => void);
        return () => {
          group.delete(listener as (value: never) => void);
        };
      },
      resize,
      ...releaseMethods(() => {
        if (disposed || disposing) return;
        disposing = true;
        try {
          completeDisposal([
            engine.dispose,
            () => {
              // A failed native close leaves the map retryable. Once engine
              // teardown commits, terminal observer failures must not keep RAF
              // callbacks, browser listeners or drawing resources alive.
              if (!engine.isDisposed()) return;
              disposed = true;
              completeDisposal([
                terrainController.dispose,
                unbindPointerInput,
                cancelWakeup,
                () => cancelAnimationFrame(frame),
                () => events.abort(),
                () => observer.disconnect(),
                () => pixelRatio.removeEventListener('change', onPixelRatio),
                () => listeners.clear(),
                lighting.dispose,
                stars.dispose,
                () => renderer.dispose(),
                () => target?.dispose(),
                () => gpu?.dispose(),
                releaseData,
              ]);
            },
          ]);
        } finally {
          disposing = false;
        }
      }),
    };
    disposeInitializedMap = map.release;
    initialization.length = 0;
    unbindPointerInput = bindPointerInput(map, () => {
      assertActive();
      if (engine.isDisposed()) throw new Error('This globe has been disposed.');
      const input = viewState.createPointerInput();
      try {
        return {
          ...input,
          end: (stamp, time) => {
            let accepted = false;
            applyView(() => (accepted = input.end(stamp, time)));
            return accepted;
          },
          stop: (time) => {
            if (disposed) return false;
            let accepted = false;
            applyView(() => (accepted = input.stop(time)));
            return accepted;
          },
          move: (time, stamp) => {
            let accepted = false;
            applyView(() => (accepted = input.move(time, stamp)));
            return accepted;
          },
          wheel: (delta, deltaMode, altitudeOnly, height, time) => {
            let accepted = false;
            applyView(
              () =>
                (accepted = input.wheel(
                  delta,
                  deltaMode,
                  altitudeOnly,
                  height,
                  time
                ))
            );
            return accepted;
          },
        };
      } catch (error) {
        input.dispose();
        throw error;
      }
    });
    resize();
    return {
      map,
      core,
      gpu,
      schedule,
      getPointStore: engine.getPointStore,
    };
  } catch (error) {
    if (disposeInitializedMap) disposeInitializedMap();
    else completeDisposal(initialization.reverse());
    throw error;
  }
};
