// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createSymbolFrame } from './symbols.ts';
import { createExtrusionDisplay } from './extrusion-display.ts';
import { createExtrusionShadows, type ShadowCaster } from './shadow-map.ts';
import { createExtrusionFeatureScales } from './extrusion-feature-scales.ts';
import type {
  VectorId,
  VectorSource,
  VectorLayerOptions,
} from './vector-types.ts';
import { compileMvtFilter } from './mvt-filter.ts';
import type { MvtSource, MvtLayer } from './mvt-types.ts';
import { createMvtBasemap } from './mvt-basemap.ts';
import type { MvtViewController } from './mvt-source.ts';
import { createVectorDisplay } from './vector-display.ts';
import type { VectorPaint } from './vector-types.ts';
import type { createVectorCollection } from './vector-collection.ts';
import { vectorPaint } from './vector-paint.ts';
import type { VectorGroupPaint } from './vector-types.ts';
import {
  createGlobeDataState,
  type GlobeDataState,
  type DataSourceEntry,
} from './globe-data-state.ts';
import { createIconAppearance } from './icon-appearance';
import { createIconDisplay } from './icon-display';
import type {
  LinkedIconImage,
  LinkedIconUpdate,
  LineLabel,
  SymbolLayout,
} from './icon-types.ts';
import type { createViewState } from './view-state';
import { createLayerAppearance } from './layer-appearance';
import { createState } from './state';
import { createLayerIds } from './layer-ids';
import { createComposition } from './composition.ts';
import { createPointView } from './point-view.ts';
import { timelineView } from './point-timeline.ts';
import { trackingPosition } from './camera-tracking.ts';
import type { CameraTrackingTarget, PointSource, PointView } from './types.ts';
import { createPointSourceState } from './point-source';
import { createRasterSourceState } from './raster-source';
import { createRasterDisplay } from './raster-display.ts';
import {
  createRasterGeometry,
  createRasterGeometrySharing,
} from './raster-geometry.ts';
import {
  createTerrain,
  validateVerticalReference,
  prepareTerrainInput,
  type PreparedTerrainInput,
} from './terrain.ts';
import {
  snapshotCorrectionSelection,
  type CorrectionSelection,
  snapshotReinterpretReferences,
} from './height-context.ts';
import type { HeightScene } from './height-context-types.ts';
import type {
  TerrainInput,
  TerrainTileSelectionOptions,
} from './terrain-types.ts';
import { createTerrainRequests } from './terrain-requests.ts';
import { withFactoryHeightGridAcquisition } from './height-grid-factory.ts';
import type { HeightGridAcquisition } from './height-grid-factory-types.ts';
import type { createSceneTarget } from './scene-target.ts';
import { RASTER_PLANES } from './layout.ts';
import type { Camera } from './camera';
import type { LightingFrame } from './lighting';
import type { CoordinateCore } from './core';
import type { RasterPlacementOptions } from './height.ts';
import type { createPointStore } from './points';
import type { RecordTimeScheduleInput } from './record-time-types.ts';
import { releaseMethods, completeDisposal } from './disposal.ts';
import type {
  Attribution,
  IconLayerState,
  IconStyleUpdate,
  IconFeatureUpdate,
  IconDistanceFade,
  PointId,
  StateObserver,
  LayerUpdate,
  LayerState,
  RasterLayerState,
  AddLayer,
  GlobeLayer,
  GlobeSource,
  GlobeQuality,
  LayerOptions,
  IconLayerOptions,
  RasterLayerOptions,
} from './types';

interface SourceRuntime {
  /** Public owner of an MVT display's private raster or vector data. */
  readonly tileset?: MvtSource;
  readonly basemap?: ReturnType<typeof createMvtBasemap>;
  readonly geometry?: ReturnType<typeof createVectorCollection>;
  readonly generation: number;
  readonly source: Exclude<GlobeSource, MvtSource>;
  readonly registerDisplay:
    ReturnType<typeof createRasterSourceState>['registerDisplay'] | undefined;
  readonly advance: (timestamp: number) => void;
  readonly capture: () => void;
  readonly notify: () => void;
  readonly select: (
    camera: Camera,
    dpr: number,
    quality: GlobeQuality,
    terrain: number
  ) => void;
  readonly prepare: (camera: Camera) => void;
  readonly suspend: () => void;
  readonly pending: () => boolean;
  readonly moving: () => boolean;
  readonly resetSplits: () => void;
  readonly isLimited: () => boolean;
  readonly statistics: () => {
    pointCount: number;
    transformedPoints: number;
  };
  readonly getPointStore: () => ReturnType<typeof createPointStore>;
  readonly lose: () => void;
  readonly dispose: () => void;
}

const rasterRuntime = (
  generation: number,
  raster: ReturnType<typeof createRasterSourceState>
): SourceRuntime => ({
  ...raster,
  generation,
  getPointStore: () => {
    throw new RangeError('Source does not contain points.');
  },
  statistics: () => ({ pointCount: 0, transformedPoints: 0 }),
});

interface LayerRuntime {
  readonly featureScales:
    ReturnType<typeof createExtrusionFeatureScales> | undefined;
  readonly vector:
    | ReturnType<typeof createVectorDisplay | typeof createExtrusionDisplay>
    | ReturnType<ReturnType<typeof createMvtBasemap>['detailDisplay']>
    | undefined;
  readonly generation: number;
  displayedBeforeTick: boolean;
  readonly appearance:
    | ReturnType<typeof createLayerAppearance>
    | ReturnType<typeof createIconAppearance>;
  readonly icon: ReturnType<typeof createIconDisplay> | undefined;
  readonly raster: ReturnType<typeof createRasterDisplay> | undefined;
  readonly layer: GlobeLayer;
  readonly source: SourceRuntime;
  readonly state: {
    readonly observer: StateObserver<LayerState | IconLayerState>;
  };
}

/** Owns independent sources and the ordered display stack.
 * @param core Coordinate heap. @param gl Shared context. @param changed Invalidates selection and drawing.
 * @param notify Publishes structural changes. @param failed Reports asynchronous source errors.
 * @param verticalReference Resolved height datum; defaults to the drawing sphere.
 * @returns Public registrations and frame operations; frame work runs once per referenced source.
 */
export const createLayerEngine = (
  core: CoordinateCore,
  gl: WebGL2RenderingContext,
  changed: (selection: boolean) => void,
  notify: (
    event: 'layerschange' | 'sourceschange' | 'attributionschange'
  ) => void,
  failed: (error: Error) => void,
  verticalReference = 'sphere',
  sharedData?: GlobeDataState
) => {
  validateVerticalReference(verticalReference);
  let evaluatedTime = 0;
  const data = sharedData ?? createGlobeDataState(core, verticalReference);
  const timeline = sharedData?.createTimeline(verticalReference);
  const releaseData = (): void => {
    if (timeline) timeline.dispose();
    else data.dispose();
  };
  const { clock, publication, heights } = timeline ?? data;
  const { histories, liveHistories, recordTimes } = data;
  const images = data.images.attach(gl, core.meter);
  const terrain = createTerrain(core, verticalReference);
  let surfaceRequests: ReturnType<typeof createTerrainRequests> | undefined;
  let terrainRequests: ReturnType<typeof createTerrainRequests>;
  try {
    terrainRequests = createTerrainRequests(core);
  } catch (error) {
    // Preserve the admission failure while releasing every already-created owner.
    completeDisposal([
      () => {
        throw error;
      },
      images.dispose,
      terrain.dispose,
      releaseData,
    ]);
    throw error;
  }
  const ground = createRasterGeometry(gl, 0, terrain, true, undefined);
  const shadows = createExtrusionShadows(gl);
  const shellShapes = createRasterGeometrySharing(gl, core);
  const invalidate = (selection: boolean, structural: boolean): void => {
    publication.invalidate(structural);
    changed(selection);
  };
  const sourceIds = createLayerIds(core);
  const layerIds = createLayerIds(core);
  let composition: ReturnType<typeof createComposition>;
  try {
    composition = createComposition(core);
  } catch (error) {
    completeDisposal([
      () => {
        throw error;
      },
      images.dispose,
      ground.dispose,
      shellShapes.dispose,
      terrainRequests.dispose,
      terrain.dispose,
      sourceIds.dispose,
      layerIds.dispose,
      releaseData,
    ]);
    throw error;
  }
  const sources = new Map<number, SourceRuntime>();
  const pointViews = new Map<PointSource, PointView>();
  const publicSources = new Map<number, GlobeSource>();
  const tilesets = new Map<
    MvtSource,
    {
      controller: MvtViewController;
      channels: Map<string, SourceRuntime>;
    }
  >();
  const layers: LayerRuntime[] = [];
  const layouts = new WeakMap<LayerRuntime, SymbolLayout>();
  let lastSymbols: ReturnType<typeof createSymbolFrame> | undefined;
  let vectorSurface = false;
  let groundColor: Float32Array<ArrayBuffer> | undefined;
  const layerResources = new Map<number, LayerRuntime>();
  const stack = createState<readonly GlobeLayer[]>(Object.freeze([]));
  const credits = createState<readonly Attribution[]>(Object.freeze([]));
  let disposed = false;
  let disposing = false;
  let tracking: (CameraTrackingTarget & { generation: number }) | undefined;
  let view: ReturnType<typeof createViewState> | undefined;
  const active = (): void => {
    if (disposed) throw new Error('This globe has been disposed.');
  };
  const findSource = (id: string): SourceRuntime | undefined =>
    sources.get(sourceIds.get(id));
  const findLayer = (id: string): LayerRuntime | undefined =>
    layers.find((item) => item.layer.id === id);
  const displayed = (item: LayerRuntime): boolean =>
    composition.displayed(item.generation);
  const visitSources = (
    points: boolean,
    visit: (source: SourceRuntime) => boolean
  ): void => {
    if (disposed) return;
    const revision = publication.revision();
    const current = (): boolean =>
      !disposed && revision === publication.revision();
    const consume = (id: number): boolean => {
      const source = sources.get(id);
      return source ? visit(source) : false;
    };
    if (points) composition.pointSources(consume, current);
    else composition.referenced(consume, current);
  };
  const applyClip = (camera: Camera): void => {
    // A camera can cross a constant-height surface. Keep that surface inside
    // the same clip interval used by selection, ground and icon projection.
    composition.clip(camera, terrain.native());
  };
  let preparedGround: Camera | undefined;
  const prepareGround = (camera: Camera): boolean => {
    ground.prepare(camera);
    if (
      view?.bindSurface(
        ground.surface(),
        terrain.native(),
        terrain.state.getSnapshot().revision
      )
    ) {
      // A new triangle approximation may raise the camera. Select again at
      // that height before presenting, retaining the last complete frame.
      invalidate(true, false);
      return false;
    }
    applyClip(camera);
    return true;
  };
  const publishCredits = (): void => {
    const entries = new Map<string, Attribution>();
    visitSources(false, (source) => {
      const owner = source.tileset ?? source.source;
      for (const value of owner.attributions)
        entries.set(JSON.stringify([value.text, value.url]), value);
      return true;
    });
    const values = [...entries.values()];
    const previous = credits.observer.getSnapshot();
    if (
      values.length === previous.length &&
      values.every(
        (value, index) =>
          value.text === previous[index].text &&
          value.url === previous[index].url
      )
    )
      return;
    credits.set(Object.freeze(values));
    notify('attributionschange');
  };
  const publishStack = (): void => {
    const previous = stack.observer.getSnapshot(),
      values = layers.map((item) => item.layer);
    if (
      values.length === previous.length &&
      values.every((value, index) => value === previous[index])
    )
      return;
    stack.set(Object.freeze(values));
    publishCredits();
    notify('layerschange');
  };
  const suspendUnused = (source: SourceRuntime): void => {
    let used = false;
    visitSources(false, (item) => {
      used = item === source;
      return !used;
    });
    if (!used && !disposed) source.suspend();
  };
  const releaseMvtDisplay = (parent: MvtSource, name: string): void => {
    const tileset = tilesets.get(parent);
    const channel = tileset?.channels.get(name);
    if (!tileset || !channel) return;
    if (layers.some((layer) => layer.source === channel)) {
      tileset.controller.limitVisibility();
      return;
    }
    tileset.channels.delete(name);
    sources.delete(channel.generation);
    composition.removeSource(channel.generation);
    completeDisposal([channel.dispose, () => tileset.controller.unbind(name)]);
  };
  const removeLayer = (state: LayerRuntime): void => {
    if (disposed) return;
    const index = layers.indexOf(state);
    if (index < 0) return;
    publication.invalidate(true);
    lastSymbols = undefined;
    layerIds.remove(state.layer.id);
    composition.removeLayer(state.generation);
    layers.splice(index, 1);
    layerResources.delete(state.generation);
    // Unregistering the last raster display can notify source observers. Its
    // appearance must already have released its membership of the map clock.
    completeDisposal([
      () => state.featureScales?.dispose(),
      () => state.icon?.release(),
      state.appearance.release,
      () => state.icon?.dispose(),
      state.appearance.dispose,
      () => state.raster?.dispose(),
      () => state.vector?.dispose(),
      () => {
        if (disposed) return;
        if ('sourceLayer' in state.layer)
          releaseMvtDisplay(state.layer.source, state.layer.id);
        else if (state.layer.type === 'mvt') {
          sources.delete(state.source.generation);
          composition.removeSource(state.source.generation);
          state.source.dispose();
        } else suspendUnused(state.source);
      },
      () => {
        if (!disposed) publishStack();
      },
      () => {
        if (!disposed) changed(true);
      },
    ]);
  };
  const mvtChannelRuntime = (
    generation: number,
    tileset: MvtSource
  ): SourceRuntime => {
    const points = createPointSourceState(
      { id: tileset.id, type: 'vector' },
      core,
      (structural) => invalidate(false, structural),
      () => {},
      heights
    );
    try {
      points.store.bindClock(clock, publication);
    } catch (error) {
      points.dispose();
      throw error;
    }
    return {
      ...points,
      tileset,
      generation,
      registerDisplay: undefined,
      getPointStore: () => points.store,
    };
  };
  const attachSource = (entry: DataSourceEntry): void => {
    const parent = entry.state.source;
    const token = sourceIds.add(parent.id);
    let binding: SourceRuntime | undefined;
    let registered = false;
    try {
      if (entry.kind === 'mvt') {
        tilesets.set(entry.state.source, {
          controller: entry.state.attach(changed, failed),
          channels: new Map(),
        });
      } else {
        if (entry.kind === 'points') {
          const points = entry.state;
          const presentation = timeline
            ? createPointView(
                core,
                points,
                heights,
                clock,
                publication,
                (structural) => invalidate(false, structural),
                () => {
                  for (const layer of layers)
                    if (layer.layer.source === parent) {
                      layer.icon?.features.rebind();
                      layer.icon?.linked.rebind();
                    }
                }
              )
            : undefined;
          const playback = timelineView(
            core,
            heights,
            recordTimes,
            presentation?.view ?? {
              ...points.source,
              ...points.display,
              observePoint: points.store.observe,
              followSource: () => {},
            }
          );
          pointViews.set(points.source, playback.view);
          binding = {
            ...points,
            ...presentation,
            generation: token,
            registerDisplay: undefined,
            getPointStore: () => presentation?.store ?? points.store,
            dispose: () => {
              pointViews.delete(points.source);
              completeDisposal([
                playback.dispose,
                () => presentation?.dispose(),
              ]);
            },
          };
        } else {
          binding = rasterRuntime(token, entry.state.attach(gl, failed));
        }
        composition.addSource(
          token,
          binding.source.type === 'raster-xyz'
            ? undefined
            : binding.getPointStore().nativePoints(),
          binding.source.type === 'vector'
        );
        registered = true;
        sources.set(token, binding);
      }
      publicSources.set(token, parent);
    } catch (error) {
      if (registered) composition.removeSource(token);
      sources.delete(token);
      if (parent.type === 'mvt-xyz') {
        tilesets.get(parent)?.controller.dispose();
        tilesets.delete(parent);
      }
      binding?.dispose();
      sourceIds.remove(parent.id);
      throw error;
    }
  };
  const detachSource = (source: GlobeSource): void => {
    const token = sourceIds.get(source.id);
    if (publicSources.get(token) !== source) return;
    const binding = sources.get(token);
    publicSources.delete(token);
    sourceIds.remove(source.id);
    if (source.type === 'mvt-xyz') {
      tilesets.get(source)?.controller.dispose();
      tilesets.delete(source);
    }
    if (binding) {
      sources.delete(token);
      composition.removeSource(token);
      binding.dispose();
    }
  };
  type DisplayOptions =
    VectorLayerOptions | IconLayerOptions | RasterLayerOptions;
  const addDisplay = (
    options: DisplayOptions,
    beforeId: string | undefined,
    source: SourceRuntime,
    binding:
      | { source: MvtSource; sourceLayer: string }
      | Pick<
          MvtLayer,
          | 'type'
          | 'source'
          | 'setTheme'
          | 'setFilter'
          | 'setLabelLayout'
          | 'setBuildingMode'
          | 'getBuildingScale'
          | 'setBuildingHighlight'
          | 'pickBuilding'
        >
      | undefined
  ): GlobeLayer => {
    active();
    if (
      options.type !== 'icons' &&
      options.type !== 'raster' &&
      options.type !== 'line' &&
      options.type !== 'fill'
    )
      throw new RangeError('Unknown layer type.');
    if (
      options.type === 'icons'
        ? source.source.type === 'raster-xyz'
        : options.type === 'raster'
          ? source.source.type !== 'raster-xyz'
          : source.source.type !== 'vector'
    )
      throw new RangeError(
        'Layer requires a matching live source owned by this globe.'
      );
    if (beforeId !== undefined && !findLayer(beforeId))
      throw new RangeError('Unknown layer ID.');
    const vectorOptions =
      options.type === 'line' || options.type === 'fill' ? options : undefined;
    const iconAppearance =
      options.type === 'icons'
        ? createIconAppearance(core, clock, options, images)
        : undefined;
    const baseAppearance =
      options.type === 'icons'
        ? undefined
        : createLayerAppearance(core, clock, options);
    const appearance = iconAppearance ?? baseAppearance!;
    const featureScales =
      vectorOptions?.extrusion && vectorOptions.type === 'fill'
        ? createExtrusionFeatureScales(
            core,
            source.geometry!,
            () => evaluatedTime
          )
        : undefined;
    const requireScales = () => {
      if (!featureScales)
        throw new RangeError(
          'Feature height scale requires an extruded polygon layer.'
        );
      return featureScales;
    };
    let icon: ReturnType<typeof createIconDisplay> | undefined;
    let raster: ReturnType<typeof createRasterDisplay> | undefined;
    let vector: LayerRuntime['vector'];
    let groupPaints = new Map<string, VectorGroupPaint>();
    let generation: number;
    try {
      generation = layerIds.add(options.id);
    } catch (error) {
      appearance.dispose();
      throw error;
    }
    try {
      if (iconAppearance)
        icon = createIconDisplay(
          core,
          source.getPointStore(),
          iconAppearance,
          gl,
          images,
          data.paths,
          clock
        );
      else if (vectorOptions) {
        const paint = (group: string) => {
          const base = baseAppearance!.state.observer.getSnapshot().paint!;
          const override = groupPaints.get(group);
          return override ? { ...base, ...override } : base;
        };
        const placement = () =>
          baseAppearance!.state.observer.getSnapshot().placement;
        if (vectorOptions.extrusion && vectorOptions.type !== 'fill')
          throw new TypeError('Extrusion requires a fill layer.');
        vector = vectorOptions.extrusion
          ? createExtrusionDisplay(
              core,
              gl,
              source.geometry!,
              vectorOptions.extrusion,
              () =>
                baseAppearance!.state.observer.getSnapshot().extrusionScale!,
              paint,
              placement,
              terrain,
              shellShapes,
              featureScales!.snapshot
            )
          : createVectorDisplay(
              core,
              gl,
              source.geometry!,
              vectorOptions.type,
              paint,
              placement,
              terrain,
              shellShapes
            );
      } else {
        const registration = source.registerDisplay!(
          options.id,
          () => {
            const state = appearance.state.observer.getSnapshot();
            return state.visible && state.opacity > 0;
          },
          () => baseAppearance!.state.observer.getSnapshot().placement
        );
        try {
          raster = createRasterDisplay(
            gl,
            registration,
            () => baseAppearance!.state.observer.getSnapshot().placement,
            terrain,
            shellShapes,
            (options as RasterLayerOptions).tileFadeDurationMs ?? 300,
            !!source.basemap
          );
          if (source.basemap)
            vector = source.basemap.detailDisplay(
              () => baseAppearance!.state.observer.getSnapshot().placement,
              terrain,
              shellShapes,
              raster.presentedImage
            );
        } catch (error) {
          if (raster) raster.dispose();
          else registration.dispose();
          throw error;
        }
      }
    } catch (error) {
      layerIds.remove(options.id);
      appearance.dispose();
      throw error;
    }
    const snapshot = appearance.state;
    const assertLayer = (): void => {
      if (snapshot.observer.getSnapshot().disposed)
        throw new Error('This layer has been disposed.');
    };
    const layer = Object.freeze({
      id: options.id,
      type: options.type,
      source: options.source,
      ...binding,
      getState: snapshot.observer.getSnapshot,
      observeState: () => snapshot.observer,
      getInterpolationState: (time?: number) => {
        assertLayer();
        return appearance.read(time);
      },
      observeInterpolation: appearance.observe,
      setState: (patch: LayerUpdate, timestampMs = performance.now()): void => {
        assertLayer();
        const previous = snapshot.observer.getSnapshot();
        appearance.setState(patch, timestampMs);
        publication.invalidate(
          snapshot.observer.getSnapshot().visible !== previous.visible
        );
        composition.updateLayer(
          generation,
          snapshot.observer.getSnapshot() as RasterLayerState | IconLayerState
        );
        publication.publish(() => appearance.notify(publication.current));
        if (disposed || snapshot.observer.getSnapshot().disposed) return;
        const next = snapshot.observer.getSnapshot();
        if (!next.visible || next.opacity <= 0) raster?.lose();
        suspendUnused(source);
        if (binding) tilesets.get(binding.source)?.controller.limitVisibility();
        publishCredits();
        invalidate(
          next.visible !== previous.visible ||
            next.opacity > 0 !== previous.opacity > 0,
          false
        );
      },
      ...(options.type === 'icons'
        ? {
            setStyle: (
              patch: IconStyleUpdate,
              timestampMs = performance.now()
            ): void => {
              assertLayer();
              iconAppearance!.setStyle(patch, timestampMs);
              icon!.features.setDefault(
                iconAppearance!.state.observer.getSnapshot().style.image
              );
              publication.invalidate(false);
              composition.updateLayer(
                generation,
                iconAppearance!.state.observer.getSnapshot()
              );
              icon!.features.capture();
              publication.publish(() => {
                appearance.notify(publication.current);
                icon!.features.notify(publication.current);
              });
              invalidate(false, false);
            },
            setMaskHalo: (color: IconLayerState['style']['color'] | null) => {
              assertLayer();
              icon!.setMaskHalo(color);
              invalidate(false, false);
            },
            setLinkedImages: (definitions: readonly LinkedIconImage[]) => {
              assertLayer();
              icon!.linked.set(definitions);
              invalidate(false, false);
            },
            updateLinkedImage: (
              id: string,
              patch: LinkedIconUpdate,
              timestampMs = performance.now()
            ) => {
              assertLayer();
              icon!.linked.update(id, patch, timestampMs);
              invalidate(false, false);
            },
            setLineLabels: (labels: readonly LineLabel[]) => {
              assertLayer();
              icon!.setLineLabels(labels);
              invalidate(false, false);
            },
            setDistanceFade: (fade: IconDistanceFade | null): void => {
              assertLayer();
              icon!.features.setDistanceFade(fade);
              invalidate(false, false);
            },
            setFeatureStyles: (
              patches: readonly IconFeatureUpdate[],
              timestampMs = performance.now()
            ): void => {
              assertLayer();
              icon!.features.set(patches, timestampMs);
              publication.publish(() =>
                icon!.features.notify(publication.current)
              );
              invalidate(false, false);
            },
            clearFeatureStyles: (ids: readonly PointId[]): void => {
              assertLayer();
              icon!.features.clear(ids);
              publication.invalidate(true);
              publication.publish(() =>
                icon!.features.notify(publication.current)
              );
              invalidate(false, false);
            },
            getFeatureStyle: (id: PointId, time?: number) => {
              assertLayer();
              return icon!.features.get(id, time);
            },
            getFeatureStyles: (ids: readonly PointId[], time?: number) => {
              assertLayer();
              return icon!.features.getMany(ids, time);
            },
            observeFeatureStyle: (id: PointId) => {
              assertLayer();
              return icon!.features.observe(id);
            },
          }
        : {
            setPlacement: (placement: RasterPlacementOptions): void => {
              assertLayer();
              const previous = snapshot.observer.getSnapshot();
              baseAppearance!.setPlacement(placement);
              if (snapshot.observer.getSnapshot() === previous) return;
              publication.invalidate(true);
              composition.updateLayer(
                generation,
                baseAppearance!.state.observer.getSnapshot()
              );
              publication.publish(() => appearance.notify(publication.current));
              if (!disposed && !snapshot.observer.getSnapshot().disposed)
                changed(true);
            },
          }),
      ...(vectorOptions
        ? {
            pickExtrusion: (point: import('./types.ts').ScreenPoint) => {
              assertLayer();
              const state = appearance.state.observer.getSnapshot();
              if (
                state.visible &&
                state.opacity > 0 &&
                vector &&
                'pickExtrusion' in vector
              )
                return vector.pickExtrusion(point);
            },
            getPaint: () => baseAppearance!.state.observer.getSnapshot().paint!,
            setExtrusionScale: (
              scale: import('./interpolation-types.ts').ValueUpdate<number>,
              timestampMs = performance.now()
            ) => {
              assertLayer();
              baseAppearance!.setExtrusionScale(scale, timestampMs);
              publication.invalidate(false);
              publication.publish(() => appearance.notify(publication.current));
              if (!disposed && !snapshot.observer.getSnapshot().disposed)
                changed(false);
            },
            setFeatureExtrusionScale: (
              id: VectorId,
              scale: import('./interpolation-types.ts').ValueUpdate<number>,
              timestampMs = performance.now()
            ) => {
              assertLayer();
              requireScales().set(id, scale, timestampMs);
              invalidate(false, false);
            },
            getFeatureExtrusionInterpolationState: (
              id: VectorId,
              timestampMs?: number
            ) => {
              assertLayer();
              return featureScales?.get(id, timestampMs);
            },
            clearFeatureExtrusionScale: (id: VectorId) => {
              assertLayer();
              if (featureScales?.clear(id)) invalidate(false, false);
            },
            setGroupPaints: (
              paints: Readonly<Record<string, VectorGroupPaint>>
            ) => {
              assertLayer();
              const next = new Map<string, VectorGroupPaint>();
              for (const [name, override] of Object.entries(paints)) {
                const validated = vectorPaint(
                  vectorOptions.type,
                  override,
                  baseAppearance!.state.observer.getSnapshot().paint!
                );
                next.set(name, {
                  ...override,
                  ...('dash' in override && { dash: validated.dash }),
                });
              }
              groupPaints = next;
              changed(true);
            },
            setPaint: (update: Partial<VectorPaint>) => {
              assertLayer();
              if (!baseAppearance!.setPaint(update)) return;
              publication.invalidate(false);
              publication.publish(() => appearance.notify(publication.current));
              if (!disposed && !snapshot.observer.getSnapshot().disposed)
                changed(false);
            },
          }
        : {}),
      ...releaseMethods(() => removeLayer(state)),
    }) as GlobeLayer;
    const state: LayerRuntime = {
      generation,
      displayedBeforeTick: false,
      featureScales,
      layer,
      source,
      state: snapshot,
      appearance,
      vector,
      icon,
      raster,
    };
    const index =
      beforeId === undefined
        ? layers.length
        : layers.indexOf(findLayer(beforeId)!);
    publication.invalidate(true);
    let registered = false;
    try {
      composition.addLayer(
        generation,
        source.generation,
        beforeId === undefined ? 0 : findLayer(beforeId)!.generation,
        appearance.nativeOwner(),
        icon?.features.nativeOwner(),
        snapshot.observer.getSnapshot() as RasterLayerState | IconLayerState
      );
      registered = true;
      layerResources.set(generation, state);
      layers.splice(index, 0, state);
    } catch (error) {
      completeDisposal([
        () => {
          throw error;
        },
        () => {
          if (registered) composition.removeLayer(generation);
        },
        () => {
          layerResources.delete(generation);
        },
        () => {
          layerIds.remove(options.id);
        },
        () => icon?.dispose(),
        appearance.dispose,
        () => raster?.dispose(),
        () => vector?.dispose(),
      ]);
      throw error;
    }
    publishStack();
    changed(true);
    return layer;
  };
  const addLayer = ((options: LayerOptions, beforeId?: string): GlobeLayer => {
    active();
    const parent = options.source;
    if (publicSources.get(sourceIds.get(parent.id)) !== parent)
      throw new RangeError(
        'Layer requires a matching live source owned by this globe.'
      );
    if (options.type === 'mvt') {
      const tileset = tilesets.get(options.source);
      if (!tileset)
        throw new RangeError('A basemap requires a live MVT source.');
      const generation = sourceIds.anonymous();
      const base = createMvtBasemap(
        options,
        tileset.controller,
        core,
        gl,
        changed,
        failed,
        () => view?.lastPointerInput() ?? -Infinity,
        clock
      );
      const runtime = rasterRuntime(generation, base.raster);
      let detach: (() => void) | undefined;
      const owner = {
        ...runtime,
        tileset: options.source,
        basemap: base,
        dispose: () => {
          detach?.();
          base.dispose();
        },
      };
      let registered = false;
      try {
        composition.addSource(generation, undefined, false);
        registered = true;
        sources.set(generation, owner);
        detach = base.attach(() =>
          layers.some((l) => l.source === owner && displayed(l))
        );
        const assertActive = () => {
          if (disposed || sources.get(generation) !== owner)
            throw new Error('This layer has been disposed.');
        };
        return addDisplay(
          { ...options, type: 'raster', source: base.raster.source },
          beforeId,
          owner,
          {
            type: 'mvt',
            source: options.source,
            pickBuilding: (point) => {
              assertActive();
              const layer = findLayer(options.id);
              if (layer && displayed(layer))
                return base.controls.pickBuilding(point);
            },
            getBuildingScale: () => {
              assertActive();
              return base.controls.getBuildingScale();
            },
            setBuildingHighlight: (id, color) => {
              assertActive();
              base.controls.setBuildingHighlight(id, color);
            },
            setBuildingMode: (
              mode,
              interpolation,
              time = performance.now()
            ) => {
              assertActive();
              base.controls.setBuildingMode(mode, interpolation, time);
            },
            setLabelLayout: (value) => {
              assertActive();
              base.controls.setLabelLayout(value);
            },
            setTheme: (value) => {
              assertActive();
              base.controls.setTheme(value);
            },
            setFilter: (value) => {
              assertActive();
              base.controls.setFilter(value);
            },
          }
        );
      } catch (error) {
        sources.delete(generation);
        if (registered) composition.removeSource(generation);
        owner.dispose();
        throw error;
      }
    }
    if ('sourceLayer' in options) {
      const name = options.sourceLayer;
      if (
        parent.type !== 'mvt-xyz' ||
        typeof name !== 'string' ||
        !name.length ||
        !['line', 'fill', 'icons'].includes(options.type)
      )
        throw new RangeError('Expected a named MVT display layer.');
      const tileset = tilesets.get(parent)!;
      const id = options.id;
      if (tileset.channels.has(id))
        throw new RangeError('Duplicate MVT display ID.');
      const filter =
        options.filter === undefined
          ? undefined
          : compileMvtFilter(options.filter);
      const by = 'joinBy' in options ? options.joinBy : undefined;
      if (
        by !== undefined &&
        (options.type !== 'line' ||
          !Array.isArray(by) ||
          by.some((v) => typeof v !== 'string' || !v))
      )
        throw new TypeError('Expected line join attribute names.');
      let channel: SourceRuntime;
      let selection: ReturnType<MvtViewController['bind']>;
      {
        const generation = sourceIds.anonymous();
        const runtime = mvtChannelRuntime(generation, parent);
        try {
          composition.addSource(
            generation,
            runtime.getPointStore().nativePoints(),
            true
          );
        } catch (error) {
          runtime.dispose();
          throw error;
        }
        sources.set(generation, runtime);
        tileset.channels.set(id, runtime);
        selection = tileset.controller.bind(
          id,
          name,
          options.type,
          by && [...by],
          filter,
          runtime.source as VectorSource,
          () =>
            layers.some((layer) => layer.source === runtime && displayed(layer))
        );
        channel = runtime;
      }
      try {
        return addDisplay(
          { ...options, source: channel.source as VectorSource },
          beforeId,
          channel,
          { source: parent, sourceLayer: name, ...selection }
        );
      } catch (error) {
        releaseMvtDisplay(parent, id);
        throw error;
      }
    }
    if (parent.type === 'mvt-xyz')
      throw new RangeError('MVT displays require a sourceLayer.');
    return addDisplay(options, beforeId, findSource(parent.id)!, undefined);
  }) as AddLayer;
  const dispose = (): void => {
    if (disposed || disposing) return;
    disposing = true;
    try {
      // Native live closes can fail without committing. Keep the engine and its
      // height context usable until every live owner has closed successfully.
      if (!sharedData) liveHistories.dispose();
      disposed = true;
      completeDisposal([
        detachData,
        unsubscribeSources,
        shadows.release,
        composition.clear,
        () => view?.dispose(),
        ...layers.flatMap((layer) => [
          () => layer.featureScales?.dispose(),
          () => layer.icon?.release(),
          layer.appearance.release,
          () => layer.icon?.dispose(),
          () => layer.raster?.dispose(),
          () => layer.vector?.dispose(),
          layer.appearance.dispose,
        ]),
        () => {
          layers.length = 0;
          layerResources.clear();
        },
        () => stack.set(Object.freeze([])),
        stack.dispose,
        () => credits.set(Object.freeze([])),
        credits.dispose,
        ...Array.from(
          tilesets.values(),
          ({ controller }) => controller.dispose
        ),
        () => tilesets.clear(),
        () => publicSources.clear(),
        ...Array.from(sources.values(), (source) => source.dispose),
        () => sources.clear(),
        images.dispose,
        ground.dispose,
        shellShapes.dispose,
        terrainRequests.dispose,
        () => surfaceRequests?.dispose(),
        terrain.dispose,
        sourceIds.dispose,
        layerIds.dispose,
        releaseData,
        composition.dispose,
      ]);
    } finally {
      disposing = false;
    }
  };
  let detachData = (): void => {};
  let unsubscribeSources = (): void => {};
  try {
    detachData = data.attach({
      add: attachSource,
      remove: detachSource,
      uses: (source) => layers.some((item) => item.layer.source === source),
      changed: (selection, structural) => {
        if (timeline) publication.invalidate(structural);
        changed(selection);
      },
      credits: publishCredits,
      failed,
    });
    unsubscribeSources = data.subscribe(() => notify('sourceschange'));
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    isDisposed: (): boolean => disposed,
    setCameraTracking: (target: CameraTrackingTarget | null): void => {
      active();
      if (target) {
        const point = pointViews.get(target.source)?.getPointState(target.id);
        if (
          !point ||
          (target.headingLayer &&
            (target.headingLayer.source !== target.source ||
              findLayer(target.headingLayer.id)?.layer !== target.headingLayer))
        ) {
          throw new RangeError(
            'Tracking requires a point and heading layer from this view.'
          );
        }
        tracking = { ...target, generation: point.generation };
      } else tracking = undefined;
      invalidate(true, false);
    },
    getPointView: (source: PointSource): PointView => {
      active();
      const presentation = pointViews.get(source);
      if (!presentation)
        throw new RangeError('Unknown point source for this view.');
      return presentation;
    },
    createRecordTimeSchedule: (input: RecordTimeScheduleInput) => {
      active();
      return recordTimes!.createRecordTimeSchedule(input);
    },
    createRecordTimeQuery: () => {
      active();
      return recordTimes!.createRecordTimeQuery();
    },
    createPointHistory: histories.createPointHistory,
    beginPointHistory: histories.beginPointHistory,
    createPointLiveHistory: liveHistories.createPointLiveHistory,
    createPointLiveHistoryBudget: liveHistories.createPointLiveHistoryBudget,
    setHeightScene: (
      scene: Omit<HeightScene, 'terrain' | 'corrections'> & {
        terrain: TerrainInput | PreparedTerrainInput;
        corrections: CorrectionSelection;
      }
    ): void => {
      active();
      if (
        !scene ||
        typeof scene !== 'object' ||
        Array.isArray(scene) ||
        Object.keys(scene).some(
          (key) =>
            ![
              'verticalReference',
              'terrain',
              'corrections',
              'reinterpretReferences',
            ].includes(key)
        )
      )
        throw new RangeError('Expected a complete height scene.');
      // Retain resource identities for this public transaction's later notifications.
      const owners: SourceRuntime[] = [];
      const reference = scene.verticalReference;
      // Copy both array families before shared descriptor cloning or another
      // native owner can grow the heap. All descriptor borrows finish here.
      const prepared = prepareTerrainInput(
        core,
        scene.terrain,
        reference,
        () => ({
          corrections: snapshotCorrectionSelection(
            core,
            scene.corrections,
            reference
          ),
          reinterpretReferences: snapshotReinterpretReferences(
            scene.reinterpretReferences
          ),
        })
      );
      let nextTerrain: ReturnType<typeof terrain.prepareScene> | undefined,
        nextHeights: ReturnType<typeof heights.prepareScene> | undefined;
      try {
        active();
        if (
          view &&
          prepared.terrain.maximumMeters !== null &&
          prepared.terrain.maximumMeters > view.maximumTerrainHeight()
        )
          throw new RangeError(
            'Terrain height and camera clearance exceed the maximum camera altitude.'
          );
        nextTerrain = terrain.prepareScene(reference, prepared.terrain);
        visitSources(true, (source) => {
          owners.push(source);
          return true;
        });
        nextHeights = heights.prepareScene(
          reference,
          prepared.related.corrections,
          prepared.related.reinterpretReferences
        );
        for (const source of owners)
          source.getPointStore().prepareHeightCapture();
        active();
      } catch (error) {
        nextHeights?.dispose();
        nextTerrain?.dispose();
        throw error;
      } finally {
        prepared.terrain.dispose();
      }
      const releaseTerrain = nextTerrain.commit(),
        releaseHeights = nextHeights.commit();
      // No native allocation remains after this point. Detach every borrower before
      // releasing old owners; all point stores see the distinct new context pointer
      // while the old pointer is still allocated, including hidden sources.
      ground.invalidateSurface();
      view?.bindSurface(
        0,
        terrain.native(),
        terrain.state.getSnapshot().revision
      );
      for (const source of owners)
        source.getPointStore().resolveHeights(0, terrain.native());
      for (const source of owners) source.capture();
      releaseHeights();
      releaseTerrain();
      invalidate(true, true);
      publication.publish(() => {
        terrain.notify(publication.current);
        for (const source of owners) {
          if (!publication.current()) return;
          if (sources.get(source.generation) === source) source.notify();
        }
        if (publication.current()) view?.notify(publication.current);
      });
    },
    setHeightCorrections: (corrections: CorrectionSelection): void => {
      active();
      heights.setCorrections(corrections);
      invalidate(false, true);
    },
    setTerrain: (grid: TerrainInput | PreparedTerrainInput): void => {
      active();
      const previous = terrain.state.getSnapshot();
      const prepared = prepareTerrainInput(
        core,
        grid,
        previous.verticalReference,
        () => undefined
      ).terrain;
      try {
        active();
        if (
          view &&
          prepared.maximumMeters !== null &&
          prepared.maximumMeters > view.maximumTerrainHeight()
        )
          throw new RangeError(
            'Terrain height and camera clearance exceed the maximum camera altitude.'
          );
        terrain.setPrepared(prepared);
      } finally {
        prepared.dispose();
      }
      if (terrain.state.getSnapshot() === previous) return;
      view?.bindSurface(
        ground.surface(),
        terrain.native(),
        terrain.state.getSnapshot().revision
      );
      publication.invalidate(true);
      changed(true);
      publication.publish(() => terrain.notify(publication.current));
    },
    getTerrainState: () => {
      active();
      return terrain.state.getSnapshot();
    },
    observeTerrain: () => terrain.state,
    setGroundColor: (color: string | null) => {
      if (color !== null && !/^#[0-9a-f]{6}$/i.test(color))
        throw new RangeError('Invalid ground color.');
      const rgb =
        color === null ? undefined : Number.parseInt(color.slice(1), 16);
      groundColor =
        rgb === undefined
          ? undefined
          : Float32Array.of(
              (rgb >> 16) / 255,
              ((rgb >> 8) & 255) / 255,
              (rgb & 255) / 255
            );
      changed(false);
    },
    getSurfaceTileRequests: (
      camera: Camera,
      options: Omit<TerrainTileSelectionOptions, 'bounds'>,
      dpr: number,
      quality: GlobeQuality
    ) => {
      active();
      applyClip(camera);
      surfaceRequests ??= createTerrainRequests(core, 'surface');
      return surfaceRequests.select(
        camera,
        terrain.native(),
        options,
        dpr,
        quality
      );
    },
    getTerrainTileRequests: (
      camera: Camera,
      options: TerrainTileSelectionOptions,
      dpr: number,
      quality: GlobeQuality
    ) => {
      active();
      applyClip(camera);
      return terrainRequests.select(
        camera,
        terrain.native(),
        options,
        dpr,
        quality
      );
    },
    updateTerrainAcquisition: (
      camera: Camera,
      acquisition: HeightGridAcquisition,
      dpr: number,
      quality: GlobeQuality
    ) => {
      active();
      return withFactoryHeightGridAcquisition(
        core,
        acquisition,
        (native, settings, checkOwner) => {
          const check = (): void => {
            active();
            checkOwner();
          };
          applyClip(camera);
          check();
          return terrainRequests.update(
            camera,
            terrain.native(),
            settings,
            dpr,
            quality,
            native,
            check
          );
        }
      );
    },
    terrainActive: () => terrain.state.getSnapshot().active,
    addIcon: images.add,
    addSource: data.addSource,
    getSources: data.getSources,
    getSource: data.getSource,
    removeSource: data.removeSource,
    addLayer,
    getLayers: (): readonly GlobeLayer[] => {
      active();
      return stack.observer.getSnapshot();
    },
    observeLayers: () => stack.observer,
    getAttributions: credits.observer.getSnapshot,
    observeAttributions: () => credits.observer,
    pickSymbol: (point: import('./types.ts').ScreenPoint) => {
      active();
      return lastSymbols?.pick(point);
    },
    setSymbolLayout: (id: string, layout: SymbolLayout | null) => {
      active();
      const layer = findLayer(id);
      if (!layer || !(layer.icon || layer.layer.type === 'mvt'))
        throw new RangeError('Expected an icon or MVT layer.');
      if (layout === null) layouts.delete(layer);
      else {
        if (
          !layout ||
          typeof layout.group !== 'string' ||
          !layout.group ||
          !Number.isFinite(layout.priority ?? 0)
        )
          throw new TypeError('Invalid symbol placement.');
        layouts.set(layer, { ...layout });
      }
      changed(false);
    },
    getMvtFeatures: (source: MvtSource) => {
      active();
      const tileset = tilesets.get(source);
      if (!tileset) throw new RangeError('Unknown MVT source in this view.');
      return tileset.controller.features;
    },
    getLayer: (id: string): GlobeLayer | undefined => {
      active();
      return findLayer(id)?.layer;
    },
    moveLayer: (id: string, beforeId?: string): void => {
      active();
      const state = findLayer(id);
      if (!state || (beforeId !== undefined && !findLayer(beforeId)))
        throw new RangeError('Unknown layer ID.');
      if (id === beforeId) return;
      publication.invalidate(true);
      composition.moveLayer(
        state.generation,
        beforeId === undefined ? 0 : findLayer(beforeId)!.generation
      );
      layers.splice(layers.indexOf(state), 1);
      layers.splice(
        beforeId === undefined
          ? layers.length
          : layers.indexOf(findLayer(beforeId)!),
        0,
        state
      );
      publishStack();
      changed(true);
    },
    removeLayer: (id: string): boolean => {
      active();
      const state = findLayer(id);
      if (!state) return false;
      removeLayer(state);
      return true;
    },
    clock,
    publication,
    attachView: (state: ReturnType<typeof createViewState>): void => {
      active();
      if (view) throw new Error('A camera is already attached.');
      if (
        terrain.state.getSnapshot().maximumBoundMeters >
        state.maximumTerrainHeight()
      )
        throw new RangeError('Terrain exceeds the camera altitude limit.');
      view = state;
      view.bindSurface(
        ground.surface(),
        terrain.native(),
        terrain.state.getSnapshot().revision
      );
    },
    advance: (timestamp: number): boolean => {
      active();
      for (const { controller } of tilesets.values()) controller.flush();
      if (disposed) return false;
      const displays = [...layers];
      // Native clocks evaluate opacity before appearance snapshots are captured.
      // Keep the previous visibility decision for selection/notification control.
      for (const state of displays)
        state.displayedBeforeTick = displayed(state);
      if (timeline) data.tick(timestamp);
      timestamp = core.api.gm_scene_tick(clock, timestamp);
      if (timestamp === -2) {
        dispose();
        throw new Error('Scene allocation failed; map owners disposed.');
      }
      if (timestamp < 0) throw new RangeError('Invalid frame time.');
      evaluatedTime = timestamp;
      view?.advance(timestamp);
      const owners = [...sources.values()];
      let selectionChanged = false;
      for (const state of displays) {
        const before = state.displayedBeforeTick;
        state.appearance.advance(timestamp);
        state.source.basemap?.advance(timestamp);
        state.icon?.linked.advance(timestamp);
        state.featureScales?.advance(timestamp);
        const after = displayed(state);
        selectionChanged ||= before !== after;
        if (before && !after) state.raster?.lose();
      }
      for (const state of owners) {
        if (disposed) return false;
        if (sources.get(state.generation) === state) state.advance(timestamp);
      }
      for (const state of owners) {
        if (disposed) return false;
        if (sources.get(state.generation) === state) state.capture();
      }
      for (const state of displays) state.icon?.features.capture();
      // Resolve tracking before selection, including targets outside the previous frustum.
      if (tracking && view) {
        const point = pointViews
          .get(tracking.source)
          ?.getPointState(tracking.id, timestamp);
        const layer = tracking.headingLayer;
        if (
          point?.generation !== tracking.generation ||
          (layer && findLayer(layer.id)?.layer !== layer)
        ) {
          tracking = undefined;
        } else {
          const camera = view.getView();
          const heading = layer?.getFeatureStyle(
            tracking.id,
            timestamp
          )?.rotation;
          view.follow(
            trackingPosition(point.current, camera, heading ?? camera.bearing),
            heading,
            timestamp
          );
        }
      }
      const revision = publication.revision();
      publication.publish(() => {
        // Reentrant terrain changes invalidate the current publication. Resume
        // their pending notices here, just like source and display snapshots.
        terrain.notify(publication.current);
        for (const state of owners) {
          if (!publication.current()) return;
          if (sources.get(state.generation) === state) state.notify();
        }
        for (const state of displays) {
          if (!publication.current()) return;
          if (findLayer(state.layer.id) === state) {
            state.appearance.notify(publication.current);
            state.icon?.features.notify(publication.current);
          }
        }
        if (publication.current()) view?.notify(publication.current);
      });
      if (selectionChanged && !disposed) {
        for (const source of owners) suspendUnused(source);
        for (const { controller } of tilesets.values())
          controller.limitVisibility();
        publishCredits();
        changed(true);
      }
      return !disposed && revision === publication.revision();
    },
    select: (
      camera: Camera,
      dpr: number,
      quality: GlobeQuality,
      current: () => boolean
    ): void => {
      if (disposed || !current()) return;
      applyClip(camera);
      preparedGround = undefined;
      ground.select(camera, dpr, quality);
      // A pan can put the centre ray entirely outside the preceding surface.
      // Rank street tiles against the same ground that this frame will draw.
      if (view && terrain.state.getSnapshot().active) {
        if (!prepareGround(camera) || !current()) return;
        preparedGround = camera;
      }
      publication.publish(() => {
        for (const { controller } of tilesets.values()) {
          if (disposed || !current()) return;
          controller.select(camera, dpr, quality, terrain.native());
        }
        visitSources(false, (source) => {
          if (!current()) return false;
          source.select(camera, dpr, quality, terrain.native());
          return current();
        });
        for (const layer of layers) {
          if (disposed || !current()) return;
          if (displayed(layer)) {
            layer.raster?.select(camera, dpr, quality);
            layer.vector?.select(camera, dpr, quality);
          }
        }
      });
    },
    prepare: (
      camera: Camera,
      lighting?: (camera: Camera) => LightingFrame
    ): LightingFrame | undefined => {
      // Camera evaluation resets native clip values even when the visible
      // tiles did not change; restore the scene interval before icon caching.
      applyClip(camera);
      if (preparedGround !== camera && !prepareGround(camera)) return;
      preparedGround = undefined;
      // Resolve against the completed ground generation before any display borrows
      // coordinate buffers. Height-only changes do not alter observation history.
      visitSources(true, (source) => {
        source
          .getPointStore()
          .resolveHeights(
            terrain.state.getSnapshot().active ? ground.surface() : 0,
            terrain.native()
          );
        return true;
      });
      visitSources(true, (source) => {
        source.capture();
        return true;
      });
      const revision = publication.revision();
      publication.publish(() => {
        visitSources(true, (source) => {
          if (!publication.current()) return false;
          source.notify();
          return publication.current();
        });
      });
      if (disposed || revision !== publication.revision()) return;
      applyClip(camera);
      for (const layer of layerResources.values()) layer.icon?.reset();
      visitSources(false, (source) => {
        source.prepare(camera);
        return true;
      });
      const current = (): boolean =>
        !disposed && revision === publication.revision();
      if (!current()) return;
      const frame = lighting?.(camera);
      vectorSurface = false;
      for (const layer of layers) {
        if (!current()) return;
        if (displayed(layer)) {
          layer.raster?.prepare(camera, ground, evaluatedTime);
          if (layer.vector) {
            layer.vector.prepare(camera, ground, frame);
            vectorSurface ||= layer.source.basemap?.hasBuildings() ?? true;
          }
        } else {
          layer.raster?.lose();
          layer.vector?.dispose();
        }
      }
      if (!current()) return;
      // Creation order keeps the output owner stable when only draw order changes.
      // Color and layer opacity are uniforms. All remaining geometry and image inputs
      // must match at the current scene time before native output can be shared.
      composition.iconGroups((id, leader, visible) => {
        if (visible)
          layerResources
            .get(id)!
            .icon!.prepare(
              camera,
              leader === id
                ? undefined
                : layerResources.get(leader)!.icon!.preparedOutput(),
              terrain.state.getSnapshot().active
            );
        return true;
      }, current);
      return frame;
    },
    prepareShadows: (
      lighting: LightingFrame,
      quality: GlobeQuality['shadowQuality']
    ): LightingFrame => {
      const strength = lighting.shadowStrength ?? 0;
      if (!strength) {
        shadows.release();
        return lighting;
      }
      const casters: ShadowCaster[] = [];
      for (const layer of layers)
        if (displayed(layer) && layer.vector && 'renderShadow' in layer.vector)
          casters.push(layer.vector);
      return shadows.render(
        lighting,
        strength,
        casters,
        terrain.state.getSnapshot().minimumBoundMeters,
        quality === 'high' ? 2048 : 1024
      );
    },
    render: (
      lighting: LightingFrame,
      quality: GlobeQuality,
      target: ReturnType<typeof createSceneTarget>,
      labelDepthMode: import('./types.ts').LabelDepthMode
    ): void => {
      // Ordinary imagery uses its original shader. When a vector display is present,
      // every depth and color pass on both ground and shells uses the same interface.
      const surfaceFrame = vectorSurface
        ? { ...lighting, vectorSurface }
        : lighting;
      ground.renderDepth(surfaceFrame);
      if (groundColor || terrain.state.getSnapshot().active)
        ground.renderBase(surfaceFrame, groundColor);
      const terrainActive = terrain.state.getSnapshot().active;
      const occluders =
        labelDepthMode === 'scene'
          ? layers.flatMap((layer) => {
              const solid = layer.vector;
              return displayed(layer) &&
                solid &&
                'hasOccluders' in solid &&
                solid.hasOccluders()
                ? [solid]
                : [];
            })
          : [];
      let groundInDepth = true,
        solidsInDepth = false,
        maskedDepth = false;
      const prepareLabelDepth = (
        includeGround: boolean,
        owner: (typeof occluders)[number] | undefined,
        drawOwn: (() => void) | undefined
      ) => {
        if (!occluders.length) return false;
        if (
          (groundInDepth && !includeGround) ||
          (solidsInDepth && (maskedDepth || drawOwn))
        ) {
          // A screen-facing ground label has already passed its terrain visibility test.
          // The sloping screen depth of its own ground must not cut the glyph in half.
          gl.depthMask(true);
          gl.clearDepth(0);
          gl.clear(gl.DEPTH_BUFFER_BIT);
          solidsInDepth = false;
          groundInDepth = false;
        }
        if (!groundInDepth && includeGround) {
          // Path labels and raised shells can still lie behind intervening terrain.
          ground.renderDepth(surfaceFrame);
        }
        groundInDepth = includeGround;
        if (!solidsInDepth) {
          gl.depthMask(true);
          gl.colorMask(false, false, false, false);
          gl.enable(gl.DEPTH_TEST);
          gl.depthFunc(gl.GEQUAL);
          gl.disable(gl.CULL_FACE);
          for (const solid of occluders) {
            if (solid === owner && drawOwn) drawOwn();
            else solid.renderLabelDepth(surfaceFrame);
          }
          gl.colorMask(true, true, true, true);
          gl.depthMask(false);
          solidsInDepth = true;
          maskedDepth = !!drawOwn;
        }
        return true;
      };

      const drawLabels = new Map<
        LayerRuntime,
        (hidden: ReadonlySet<object>) => void
      >();
      // Layout can grow the Wasm heap. Finish every projection before borrowing icon frames.
      for (const layer of layers) {
        if (!displayed(layer)) continue;
        const opacity = layer.state.observer.getSnapshot().opacity;
        if (
          layer.vector &&
          'renderLabels' in layer.vector &&
          layer.vector.hasLabels()
        ) {
          const keepGround =
            terrainActive &&
            layer.layer.type === 'mvt' &&
            layer.layer.getState().placement.mode === 'constant';
          const vector = layer.vector;
          const draw = vector.renderLabels(
            surfaceFrame,
            opacity,
            occluders.length
              ? (drawOwn) => prepareLabelDepth(keepGround, vector, drawOwn)
              : undefined,
            target.bind,
            !!view?.moving()
          );
          if (draw) drawLabels.set(layer, draw);
        }
      }

      const symbols = createSymbolFrame(
        lighting,
        terrainActive ? view?.camera : undefined
      );
      for (const layer of layers) {
        if (
          !displayed(layer) ||
          layer.state.observer.getSnapshot().opacity <= 0
        )
          continue;
        const layout = layouts.get(layer);
        const layerId = layer.layer.id;
        if (layer.icon && layer.layer.type === 'icons') {
          const style = layer.layer.getState().style;
          symbols.icons(
            layerId,
            'sourceLayer' in layer.layer ? layer.layer.sourceLayer : undefined,
            layer.icon.symbolFrame,
            layer.source.getPointStore(),
            layout,
            style.color[3]
          );
          if (style.color[3] > 0)
            for (const label of layer.icon.labelPlacements()) {
              const corners = [];
              for (let i = 0; i < label.strip.length; i += 5)
                corners.push({ x: label.strip[i], y: label.strip[i + 1] });
              symbols.label(
                label,
                { layerId, id: label.id, kind: 'line-label' },
                corners,
                layout,
                (p) => occluders.some((s) => s.pickExtrusion(p) !== undefined)
              );
            }
        }
        if (
          drawLabels.has(layer) &&
          layer.vector &&
          'labelPlacements' in layer.vector
        ) {
          for (const label of layer.vector.labelPlacements()) {
            const { id, sourceLayer } = label.source;
            symbols.label(
              label,
              { layerId, id, kind: 'mvt', sourceLayer, featureId: id },
              label.corners,
              layout,
              (p) =>
                occluders.some((s) => {
                  const hit = s.pickExtrusion(p);
                  return (
                    hit !== undefined &&
                    (s !== layer.vector || hit !== label.footprintId)
                  );
                })
            );
          }
        }
      }
      symbols.finish();
      for (const layer of layers) {
        if (!displayed(layer)) continue;
        const state = layer.state.observer.getSnapshot();
        // Every display tests against the same ground. Color passes preserve
        // this depth so stack order remains independent of image placement.
        if (layer.icon)
          layer.icon.render(
            lighting,
            terrainActive,
            symbols.blocked.get(layer.layer.id)
          );
        if (layer.raster)
          layer.raster.render(
            surfaceFrame,
            quality,
            state.opacity,
            ground,
            target
          );
        layer.vector?.render(surfaceFrame, state.opacity, ground, target);
      }

      for (const layer of layers) {
        if (!displayed(layer)) continue;
        if (layer.icon?.labelPlacements().length) {
          const sceneDepth = prepareLabelDepth(
            terrainActive,
            undefined,
            undefined
          );
          layer.icon.renderLabels(
            lighting,
            terrainActive || sceneDepth,
            symbols.hidden
          );
        }

        drawLabels.get(layer)?.(symbols.hidden);
      }
      lastSymbols = symbols;
    },
    pending: (): boolean => {
      for (const { controller } of tilesets.values())
        if (controller.pending()) return true;
      let pending = false;
      visitSources(false, (source) => {
        pending = source.pending();
        return !pending;
      });
      return pending;
    },
    nextMotionStart: (): number | undefined => {
      let earliest = Infinity;
      for (const layer of layers)
        earliest = Math.min(
          earliest,
          layer.featureScales?.nextStart() ?? Infinity
        );
      return earliest === Infinity ? undefined : earliest;
    },
    moving: (): boolean =>
      !!view?.moving() ||
      [...sources.values()].some((source) => source.moving()) ||
      layers.some(
        (layer) =>
          (displayed(layer) &&
            (!!layer.raster?.moving() ||
              !!layer.source.basemap?.pendingLabels())) ||
          layer.appearance.moving() ||
          layer.icon?.features.moving() ||
          layer.icon?.linked.moving() ||
          layer.featureScales?.moving()
      ),
    lose: (): void => {
      lastSymbols = undefined;
      // Retire this generation's shared handles even if one display release fails.
      // Late leases cannot delete restored-generation buffers.
      completeDisposal([
        shadows.release,
        ...layers.flatMap((layer) => [
          () => layer.icon?.lose(),
          () => layer.raster?.lose(),
          () => layer.vector?.dispose(),
        ]),
        shellShapes.lose,
        ground.lose,
        images.lose,
        ...Array.from(sources.values(), (source) => source.lose),
      ]);
    },
    resetSplits: (): void => {
      ground.resetSplits();
      for (const layer of layers) layer.raster?.resetSplits();
      for (const source of sources.values()) source.resetSplits();
    },
    // Submitted patch/vertex references remain per display. Unique mesh payload
    // and GL backing ownership are measured separately, not added to this total.
    geometryInfo: () =>
      layers.filter(displayed).reduce(
        (total, layer) => {
          const info = layer.raster?.getGeometryInfo() ?? {
            tileCount: 0,
            vertexCount: 0,
          };
          return {
            tileCount: total.tileCount + info.tileCount,
            vertexCount: total.vertexCount + info.vertexCount,
          };
        },
        {
          tileCount: ground.patches().length,
          vertexCount: ground
            .patches()
            .reduce(
              (total, patch) =>
                total + patch.mesh.vertices.length / RASTER_PLANES,
              0
            ),
        }
      ),
    isLimited: (): boolean => {
      if (
        ground.isLimited() ||
        layers.some((layer) => displayed(layer) && layer.raster?.isLimited())
      )
        return true;
      let limited = false;
      visitSources(false, (source) => {
        limited = source.isLimited();
        return !limited;
      });
      return limited;
    },
    statistics: () =>
      [...sources.values()].reduce(
        (total, source) => {
          const stats = source.statistics();
          return {
            pointCount: total.pointCount + stats.pointCount,
            transformedPoints:
              total.transformedPoints + stats.transformedPoints,
          };
        },
        { pointCount: 0, transformedPoints: 0 }
      ),
    getPointStore: (id: string): ReturnType<typeof createPointStore> => {
      active();
      const source = findSource(id);
      if (!source) throw new RangeError('Unknown point source.');
      return source.getPointStore();
    },
    dispose,
  };
};
