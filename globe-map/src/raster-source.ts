// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Camera } from './camera';
import { createRasterTextures } from './raster-textures.ts';
import type { RasterTextures } from './raster-textures.ts';
import type { RasterPlacement } from './height.ts';
import type { Meter } from './measurement.ts';
import { copyRasterContext, loadTile, validateSource } from './tile-store';
import { createImageStore, type ImageLoader } from './image-store.ts';
import { createRequestSelection } from './request-selection.ts';
import type { RequestDisplay } from './request-selection.ts';
import type { CoordinateCore } from './core.ts';
import { createState, copyAttributions } from './state';
import { releaseMethods, completeDisposal } from './disposal.ts';
import type {
  GlobeQuality,
  RasterRequestContext,
  RasterSource,
  RasterSourceConfiguration,
  RasterSourceOptions,
  SourceState,
} from './types';

const limitsFor = (
  configuration: RasterSourceConfiguration,
  retainedTiles: number | undefined
) => {
  const maxCachedTiles = configuration.maxCachedTiles ?? 192;
  return {
    maxConcurrentRequests: configuration.maxConcurrentRequests ?? 6,
    maxCachedTiles,
    retainedTiles: Math.min(retainedTiles ?? maxCachedTiles, maxCachedTiles),
  };
};

const copyConfiguration = (
  input: RasterSourceConfiguration
): RasterSourceConfiguration => {
  const configuration = {
    tilingScheme: input.tilingScheme,
    urlTemplate: input.urlTemplate,
    tileSize: input.tileSize,
    minZoom: input.minZoom,
    maxZoom: input.maxZoom,
    attributions: copyAttributions(input.attributions),
    ...(input.maxConcurrentRequests === undefined
      ? {}
      : { maxConcurrentRequests: input.maxConcurrentRequests }),
    ...(input.maxCachedTiles === undefined
      ? {}
      : { maxCachedTiles: input.maxCachedTiles }),
  };
  validateSource(configuration);
  const limits = limitsFor(configuration, undefined);
  if (
    !Object.values(limits).every(
      (value) => Number.isInteger(value) && value > 0
    )
  )
    throw new RangeError('Tile limits must be positive integers.');
  return Object.freeze(configuration);
};

interface DisplayState {
  readonly id: number;
  readonly visible: () => boolean;
  readonly placement: () => RasterPlacement;
}

/** Stable borrowed owners for native packet composition and lazy browser uploads. */
export interface RasterPacketSource {
  /** Native image owner in the shared coordinate heap. */
  readonly images: number;
  /** Native source-wide request owner. */
  readonly requests: number;
  /** Registered native display ID. */
  readonly display: number;
  /** Source-owned texture cache, invalidated by context changes. */
  readonly textures: RasterTextures;
  /** @param id Native image ID. @returns Borrowed bitmap for a new upload. */
  readonly image: (id: number) => ImageBitmap;
  /** @returns Whether every borrowed owner and this registration are still current. Never throws. */
  readonly current: () => boolean;
}

interface RasterImageProvider {
  /** Synthesize optional images only to fill gaps. */
  readonly deferParents?: boolean;
  /** Cache budget for small views. Visible tiles may use the full source limit. */
  readonly retainedTiles: number;
  readonly load: ImageLoader;
  readonly use: (images: readonly ImageBitmap[]) => void;
  /** Returns a loaded image to its owner, which closes it after the final use. */
  readonly release?: (image: ImageBitmap) => void;
}

/** @param options Source settings. @param core Shared request heap. @param gl Context. @param changed Requests a frame and, when true, tile selection.
 * @param failed Reports loading failures. @param removed Removes this instance.
 * @returns Owned raster resources, retained across context loss. */
export const createRasterSourceData = (
  options: RasterSourceOptions,
  core: CoordinateCore,
  changed: (selection: boolean) => void,
  failed: (error: Error) => void,
  removed: () => void,
  updated: () => void = () => {},
  provider?: RasterImageProvider
) => {
  let configuration = copyConfiguration(options);
  const state = createState<SourceState>(
    Object.freeze({
      loading: false,
      dataCount: 0,
      error: undefined,
      disposed: false,
    })
  );
  const resourceErrors = new Map<ReadonlyMap<string, DisplayState>, Error>();
  const publish = (): void => {
    const value = store.state(),
      previous = state.observer.getSnapshot();
    const failure = resourceErrors.values().next().value ?? value.error;
    const error = failure
      ? Object.freeze({ sourceId: options.id, message: failure.message })
      : undefined;
    if (
      value.loading !== previous.loading ||
      value.dataCount !== previous.dataCount ||
      error?.message !== previous.error?.message
    )
      state.set(Object.freeze({ ...value, error, disposed: false }));
  };
  const requests = createRequestSelection(core);
  let store: ReturnType<typeof createImageStore>;
  // A basemap repaint uses the same request selection. Keep borrowing the
  // displayed images and their picking data until a complete replacement is ready.
  let previousPaint: typeof store | undefined;
  const displayedStore = () => previousPaint ?? store;
  const createStore = (settings: RasterSourceConfiguration) =>
    createImageStore(
      core,
      settings,
      {
        ...limitsFor(settings, provider?.retainedTiles),
        deferParents: provider?.deferParents ?? false,
      },
      () => {
        publish();
        changed(false);
      },
      (error) =>
        failed(
          Object.assign(new Error(error.message), { sourceId: options.id })
        ),
      provider?.load ?? loadTile(settings),
      provider?.release
    );
  try {
    store = createStore(configuration);
  } catch (error) {
    requests.dispose();
    throw error;
  }
  const allDisplays = new Set<DisplayState>();
  const views = new Set<ReturnType<typeof attach>>();
  let disposed = false;
  let requestSyncPending = false;
  const releaseAllTextures = (): void => {
    for (const view of views) view.lose();
    const old = previousPaint;
    previousPaint = undefined;
    old?.dispose();
  };
  const clearSelections = (): void => {
    requests.clear();
    requestSyncPending = true;
  };
  const filterDisplays = (): void => {
    requests.filter(
      Array.from(allDisplays, (display) => ({
        id: display.id,
        visible: display.visible(),
      }))
    );
  };
  const synchronizeRequests = (): void => {
    if (!requestSyncPending || disposed) return;
    const current = store;
    // Consume before notifying: a reentrant update may leave new work pending.
    requestSyncPending = false;
    // The tile store owns one request set. Updating it per display would cancel
    // requests still needed by another display at a different height.
    try {
      current.update(requests.pointer);
    } catch (error) {
      if (!disposed && current === store) requestSyncPending = true;
      throw error;
    }
  };
  const updateRequests = (): void => {
    requestSyncPending = true;
    filterDisplays();
    synchronizeRequests();
  };
  const requireActive = (): void => {
    if (disposed) throw new Error('Raster source has been disposed.');
  };
  const source: RasterSource = Object.freeze({
    id: options.id,
    type: 'raster-xyz',
    get tilingScheme() {
      return configuration.tilingScheme;
    },
    get attributions() {
      return configuration.attributions ?? [];
    },
    getState: state.observer.getSnapshot,
    observeState: () => state.observer,
    getConfiguration: () => configuration,
    setConfiguration: (value: RasterSourceConfiguration) => {
      requireActive();
      const next = copyConfiguration(value);
      if (JSON.stringify(next) === JSON.stringify(configuration)) return;
      for (const view of views) view.checkTileSize(next.tileSize);
      const previousContext = store.getContext();
      const currentWasBase =
        previousContext?.cacheKey === '' &&
        previousContext.urlTemplate === configuration.urlTemplate;
      const nextContext =
        previousContext === null
          ? null
          : currentWasBase
            ? Object.freeze({ urlTemplate: next.urlTemplate, cacheKey: '' })
            : previousContext;
      const nextStore = createStore(next);
      try {
        if (nextContext === null) nextStore.setContext(null, null);
        else if (
          nextContext.urlTemplate !== next.urlTemplate ||
          nextContext.cacheKey !== ''
        )
          nextStore.setContext(
            nextContext,
            provider?.load ??
              loadTile({ ...next, urlTemplate: nextContext.urlTemplate })
          );
      } catch (error) {
        nextStore.dispose();
        throw error;
      }
      releaseAllTextures();
      store.dispose();
      configuration = next;
      store = nextStore;
      clearSelections();
      resourceErrors.clear();
      publish();
      updated();
      changed(true);
    },
    getContext: () => store.getContext(),
    setContext: (value: RasterRequestContext | null) => {
      requireActive();
      const next = copyRasterContext(value, configuration);
      const previous = store.getContext();
      if (
        previous?.urlTemplate === next?.urlTemplate &&
        previous?.cacheKey === next?.cacheKey
      )
        return;
      releaseAllTextures();
      resourceErrors.clear();
      store.setContext(
        next,
        next === null
          ? null
          : (provider?.load ??
              loadTile({ ...configuration, urlTemplate: next.urlTemplate }))
      );
      // An unavailable source may never have selected visible tiles, or its
      // camera may have moved while unavailable. Select against the current view.
      changed(true);
    },
    retry: () => {
      requireActive();
      const current = store;
      if (requestSyncPending) {
        filterDisplays();
        synchronizeRequests();
      }
      if (!disposed && current === store) current.retry();
    },
    reload: () => {
      requireActive();
      const context = store.getContext();
      if (context === null) return;
      releaseAllTextures();
      store.reload(
        provider?.load ??
          loadTile(
            { ...configuration, urlTemplate: context.urlTemplate },
            'reload'
          )
      );
    },
    clearCache: (scope = 'current') => {
      requireActive();
      if (scope !== 'current' && scope !== 'all')
        throw new TypeError('Invalid raster cache scope.');
      releaseAllTextures();
      store.clearCache(scope);
    },
    ...releaseMethods(() => {
      if (!disposed) removed();
    }),
  });
  const attach = (gl: WebGL2RenderingContext, viewError = failed) => {
    requireActive();
    const displays = new Map<string, DisplayState>();
    let attached = true;
    let selecting = true;
    let textures: RasterTextures | undefined;
    let meter: Meter | undefined;
    const releaseTextures = (): void => {
      textures?.dispose();
      textures = undefined;
    };
    const imageTextures = (): RasterTextures =>
      (textures ??= createRasterTextures(gl, meter));
    const view = {
      source,
      /** Stage new imagery for the private MVT renderer without clearing the current frame.
       * Superseded paints are cancelled immediately, including their pending workers. */
      repaint: (): void => {
        requireActive();
        if (!provider || !store.getContext()) return;
        const replacement = createStore(configuration);
        if (previousPaint) store.dispose();
        else previousPaint = store;
        store = replacement;
        requestSyncPending = true;
        changed(true);
      },
      repainting: () => !!previousPaint,
      checkTileSize: (size: number): void => {
        const maximum = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number | null;
        if (maximum && size > maximum)
          throw new RangeError(
            `Tile size ${size} exceeds MAX_TEXTURE_SIZE ${maximum}.`
          );
      },
      /** Registers independent display placement while keeping image ownership on the source.
       * @param id Stable display identity. @param visible Current visibility including opacity.
       * @param placement Current display placement. @returns Borrowed image data and explicit registration disposal. */
      registerDisplay: (
        id: string,
        visible: () => boolean,
        placement: () => RasterPlacement
      ) => {
        requireActive();
        if (!attached) throw new Error('Raster view has been disposed.');
        if (displays.has(id))
          throw new Error('Raster display is already registered.');
        const display: DisplayState = {
          id: requests.add(),
          visible: () => selecting && visible(),
          placement,
        };
        displays.set(id, display);
        allDisplays.add(display);
        const active = (): void => {
          requireActive();
          if (displays.get(id) !== display)
            throw new Error('Raster display has been disposed.');
        };
        changed(true);
        let binding: RasterPacketSource | undefined;
        return {
          /** @returns Stable current binding; throws after source or registration disposal. */
          packetSource: (): RasterPacketSource => {
            active();
            if (binding?.current()) return binding;
            const currentStore = displayedStore(),
              currentTextures = imageTextures();
            binding = {
              images: currentStore.pointer,
              requests: requests.pointer,
              display: display.id,
              textures: currentTextures,
              image: currentStore.image,
              current: () =>
                !disposed &&
                displays.get(id) === display &&
                displayedStore() === currentStore &&
                textures === currentTextures,
            };
            return binding;
          },
          dispose: (): void => {
            if (disposed || displays.get(id) !== display) return;
            requests.remove(display.id);
            displays.delete(id);
            allDisplays.delete(display);
            completeDisposal([
              updateRequests,
              publish,
              () => {
                if (!displays.size) releaseTextures();
              },
              () => changed(true),
            ]);
          },
        };
      },
      select: (
        camera: Camera,
        dpr: number,
        quality: GlobeQuality,
        terrain = 0
      ): void => {
        if (disposed || !attached) return;
        selecting = true;
        if (store.getContext() === null) {
          clearSelections();
          synchronizeRequests();
          return;
        }
        const maximum = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
        if (configuration.tileSize > maximum) {
          const message = `Tile size ${configuration.tileSize} exceeds MAX_TEXTURE_SIZE ${maximum}.`;
          const changedError =
            resourceErrors.get(displays)?.message !== message;
          const resourceError = new Error(message);
          resourceErrors.set(displays, resourceError);
          selecting = false;
          updateRequests();
          publish();
          if (changedError)
            viewError(Object.assign(resourceError, { sourceId: options.id }));
          return;
        }
        resourceErrors.delete(displays);
        const inputs = Array.from(
          displays.values(),
          (display): RequestDisplay => {
            const visible = display.visible();
            const placement = visible
              ? display.placement()
              : { mode: 'terrain' as const };
            const onTerrain = placement.mode === 'terrain';
            // A DEM boundary can consume the ground mesh's subdivision budget.
            // Select map imagery there by projected texel size, as for vector tiles.
            const cartographyMode = onTerrain ? 3 : 4;
            return {
              id: display.id,
              visible,
              mode:
                provider || (onTerrain && terrain !== 0) ? cartographyMode : 0,
              heightMeters:
                placement.mode === 'constant' ? placement.heightMeters : 0,
            };
          }
        );
        requests.select(
          camera,
          configuration,
          dpr,
          quality,
          terrain,
          inputs,
          displays.size !== allDisplays.size
        );
        updateRequests();
        publish();
      },
      advance: (): void => {},
      capture: (): void => {},
      notify: (): void => {},
      moving: (): boolean => false,
      suspend: (): void => {
        selecting = false;
        provider?.use([]);
        if (previousPaint) releaseAllTextures();
        if (displays.size === allDisplays.size) clearSelections();
        updateRequests();
        releaseTextures();
        publish();
      },
      resetSplits: (): void => {
        if (displays.size === allDisplays.size) requests.resetSplits();
        else
          for (const display of displays.values())
            requests.resetDisplaySplits(display.id);
      },
      prepare: (camera: Camera): void => {
        if (
          disposed ||
          resourceErrors.has(displays) ||
          store.getContext() === null
        )
          return;
        meter = camera.core.meter;
        filterDisplays();
        const requested = store;
        synchronizeRequests();
        if (disposed || requested !== store) return;
        if (previousPaint && !store.pending()) releaseAllTextures();
        const current = displayedStore();
        const used =
          displays.size === allDisplays.size
            ? current.used(requests.pointer)
            : [
                ...new Set(
                  Array.from(displays.values()).flatMap((display) =>
                    current.used(requests.pointer, display.id)
                  )
                ),
              ];
        if (disposed || current !== displayedStore()) return;
        if (used.length || textures) imageTextures().prepare(used);
        provider?.use(used.map(current.image));
      },
      isLimited: (): boolean =>
        [...displays.values()].some(
          (display) => display.visible() && requests.isLimited(display.id)
        ),
      pending: () =>
        displays.size === allDisplays.size
          ? store.pending()
          : [...displays.values()].some((display) =>
              store.displayPending(requests.pointer, display.id)
            ),
      lose: (): void => {
        releaseTextures();
      },
      dispose: (): void => {
        if (!attached) return;
        attached = false;
        resourceErrors.delete(displays);
        views.delete(view);
        for (const display of displays.values()) {
          allDisplays.delete(display);
          if (!disposed) requests.remove(display.id);
        }
        displays.clear();
        completeDisposal([
          releaseTextures,
          () => {
            if (!disposed) updateRequests();
          },
        ]);
      },
    };
    views.add(view);
    return view;
  };
  return {
    source,
    attach,
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      completeDisposal([
        store.dispose,
        () => previousPaint?.dispose(),
        ...Array.from(views, (view) => view.dispose),
        requests.dispose,
        () => allDisplays.clear(),
        () =>
          state.set(
            Object.freeze({
              loading: false,
              dataCount: 0,
              error: undefined,
              disposed: true,
            })
          ),
        state.dispose,
      ]);
    },
  };
};

/** Creates raster data and a rendering binding owned by one context.
 * @param options Source settings. @param core Coordinate heap. @param gl Rendering context.
 * @param changed Invalidates a frame. @param failed Reports errors. @param removed Requests removal.
 * @param updated Reports configuration changes. @param provider Optional image source. @returns Source and binding. */
export const createRasterSourceState = (
  options: RasterSourceOptions,
  core: CoordinateCore,
  gl: WebGL2RenderingContext,
  changed: (selection: boolean) => void,
  failed: (error: Error) => void,
  removed: () => void,
  updated: () => void = () => {},
  provider?: RasterImageProvider
) => {
  const data = createRasterSourceData(
    options,
    core,
    changed,
    failed,
    removed,
    updated,
    provider
  );
  return { ...data.attach(gl), dispose: data.dispose };
};

/** One source registration, borrowed by an independently placed raster display. */
export type RasterDisplaySource = ReturnType<
  ReturnType<typeof createRasterSourceState>['registerDisplay']
>;
