// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import type { TileId } from './mesh.ts';
import type { RasterRequestContext, TileSource } from './types.ts';
import { copyRasterContext } from './tile-store.ts';
import type { CacheLimits } from './tile-store.ts';
import { completeDisposal } from './disposal.ts';

/** Browser image decoding operation. The caller owns every returned bitmap. */
export type ImageLoader = (
  tile: TileId,
  signal: AbortSignal,
  priority: () => number
) => Promise<ImageBitmap>;
interface Resource {
  readonly id: number;
  controller: AbortController | undefined;
  loader: ImageLoader | undefined;
  tile: TileId | undefined;
  image: ImageBitmap | undefined;
  error: Error | undefined;
  pending: 'image' | 'error' | undefined;
  failureTime: number;
  random: number;
  started: boolean;
  settled: boolean;
  reporting: boolean;
  waiting: boolean;
  waitingPrevious: Resource | undefined;
  waitingNext: Resource | undefined;
}

/** Owns browser resources for a native image planner.
 * @param core Shared coordinate heap. @param source Fixed image settings.
 * @param limits Source-wide request and image limits. @param changed Requests a frame.
 * @param failed Reports an accepted loading failure. @param loader Initial image loader.
 * @returns Explicit native demand synchronization and browser resource lifetime.
 * @remarks Tile identities, fallback, budgets, retries and LRU remain native-owned.
 * The resource map and deferred completions contain only browser-side lifetime state. */
export const createImageStore = (
  core: CoordinateCore,
  source: TileSource,
  limits: CacheLimits & {
    readonly retainedTiles: number;
    readonly deferParents?: boolean;
  },
  changed: () => void,
  failed: (error: Error) => void,
  loader: ImageLoader,
  releaseImage: ((image: ImageBitmap) => void) | undefined = undefined
) => {
  if (
    limits.maxCachedTiles < (source.tilingScheme === 'equirectangular' ? 2 : 1)
  )
    throw new RangeError('Tile cache cannot retain the scheme root tiles.');
  let context: RasterRequestContext | null = Object.freeze({
    urlTemplate: source.urlTemplate,
    cacheKey: '',
  });
  const encoder = new TextEncoder();
  const identity = (value: RasterRequestContext): Uint8Array =>
    encoder.encode(JSON.stringify([value.urlTemplate, value.cacheKey]));
  const initial = identity(context);
  const input = core.allocate(initial.length);
  let pointer: number;
  try {
    new Uint8Array(core.memory.buffer, input, initial.length).set(initial);
    pointer = core.api.gm_images_create(
      source.tilingScheme === 'equirectangular' ? 1 : 0,
      source.minZoom,
      source.maxZoom,
      limits.maxConcurrentRequests,
      limits.maxCachedTiles,
      limits.retainedTiles,
      input,
      initial.length
    );
  } finally {
    core.api.free(input);
  }
  if (!pointer) throw new Error('Image planner allocation failed.');
  if (limits.deferParents) core.api.gm_images_defer_parents(pointer);
  let baseLoader: ImageLoader | null = loader;
  let activeLoader: ImageLoader | null = loader;
  let disposed = false;
  let pumping = false;
  let draining = false;
  let resuming = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const resources = new Map<number, Resource>();
  let waitingFirst: Resource | undefined;
  let waitingLast: Resource | undefined;
  // Prepare links with START registration: an admission OOM must not require
  // another allocation merely to make its decoded resource retryable.
  const defer = (resource: Resource): void => {
    if (resource.waiting) return;
    resource.waiting = true;
    resource.waitingPrevious = waitingLast;
    if (waitingLast) waitingLast.waitingNext = resource;
    else waitingFirst = resource;
    waitingLast = resource;
  };
  const undefer = (resource: Resource): void => {
    if (!resource.waiting) return;
    if (resource.waitingPrevious)
      resource.waitingPrevious.waitingNext = resource.waitingNext;
    else waitingFirst = resource.waitingNext;
    if (resource.waitingNext)
      resource.waitingNext.waitingPrevious = resource.waitingPrevious;
    else waitingLast = resource.waitingPrevious;
    resource.waiting = false;
    resource.waitingPrevious = resource.waitingNext = undefined;
  };
  const active = (): number => {
    if (disposed) throw new Error('Image store has been disposed.');
    return pointer;
  };
  const accepted = (status: number): void => {
    if (status < 0) throw new Error(`Image planning failed (${status}).`);
  };
  const info = (): Float64Array =>
    core.doubles(core.api.gm_images_info(active()), 12);
  const forget = (resource: Resource): void => {
    if (resource.settled && !resource.image && !resource.error)
      resources.delete(resource.id);
  };
  const closeBitmap = (image: ImageBitmap | undefined): void => {
    if (!image) return;
    if (releaseImage) releaseImage(image);
    else image.close();
  };
  const closeImage = (resource: Resource): void => {
    const image = resource.image;
    resource.image = undefined;
    closeBitmap(image);
  };
  const retire = (resource: Resource): void => {
    if (!disposed) accepted(core.api.gm_images_settle(pointer, resource.id));
    resource.settled = true;
    resource.controller = undefined;
    resource.loader = undefined;
    resource.tile = undefined;
    undefer(resource);
    forget(resource);
  };
  const scheduleRetry = (): void => {
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    retryTimer = undefined;
    if (disposed) return;
    const due = info()[10];
    if (!Number.isFinite(due)) return;
    retryTimer = setTimeout(
      () => {
        retryTimer = undefined;
        if (disposed) return;
        accepted(core.api.gm_images_tick(pointer, Date.now()));
        synchronize();
        changed();
        scheduleRetry();
      },
      Math.max(0, due - Date.now())
    );
  };
  const report = (resource: Resource): boolean => {
    if (disposed || resource.reporting || !resource.pending) return true;
    resource.reporting = true;
    let decided = false;
    try {
      const pending = resource.pending;
      const status =
        pending === 'image'
          ? core.api.gm_images_success(pointer, resource.id)
          : core.api.gm_images_failure(
              pointer,
              resource.id,
              resource.failureTime,
              resource.random
            );
      if (status < 0) {
        defer(resource);
        return false;
      }
      decided = true;
      resource.pending = undefined;
      undefer(resource);
      if (status === 2) {
        closeImage(resource);
        resource.error = undefined;
      } else if (pending === 'error' && status === 0) {
        const reason = resource.error!;
        scheduleRetry();
        failed(reason);
      }
      return true;
    } finally {
      resource.reporting = false;
      if (decided) {
        // A failed() observer may retry, change context, dispose, or throw.
        // Its request slot must remain occupied until that observer returns.
        retire(resource);
        if (!disposed) {
          drain();
          pump();
          changed();
        }
      }
    }
  };
  const resume = (): void => {
    if (disposed || resuming) return;
    resuming = true;
    try {
      let resource = waitingFirst;
      while (resource && !disposed) {
        const next = resource.waitingNext;
        report(resource);
        resource = next;
      }
    } finally {
      resuming = false;
    }
  };
  const load = async (resource: Resource): Promise<void> => {
    if (disposed) return;
    if (resource.controller!.signal.aborted) {
      retire(resource);
      pump();
      changed();
      return;
    }
    let image: ImageBitmap | undefined;
    let reason: unknown;
    let rejected = false;
    try {
      image = await resource.loader!(
        resource.tile!,
        resource.controller!.signal,
        () =>
          disposed
            ? Infinity
            : core.api.gm_images_priority(pointer, resource.id)
      );
    } catch (error) {
      rejected = true;
      reason = error;
    }
    if (disposed) {
      closeBitmap(image);
      return;
    }
    if (rejected) {
      try {
        resource.error =
          reason instanceof Error ? reason : new Error(String(reason));
      } catch (error) {
        try {
          retire(resource);
          if (!disposed) {
            pump();
            changed();
          }
        } finally {
          // Keep the original conversion failure after completing slot cleanup.
          throw error;
        }
      }
      resource.pending = 'error';
      resource.failureTime = Date.now();
      resource.random = Math.random();
    } else {
      resource.image = image;
      resource.pending = 'image';
    }
    // Resource admission failure is not a network failure. A later external
    // synchronization retries it; never enqueue a self-sustaining microtask loop.
    if (!report(resource) && !disposed) changed();
  };
  const drain = (): void => {
    if (disposed || draining) return;
    draining = true;
    try {
      while (!disposed) {
        const count = core.api.gm_images_command_count(pointer);
        if (!count) return;
        const address = core.api.gm_images_commands(pointer);
        const commandBytes = new Uint8Array(
          core.memory.buffer,
          address,
          count * 32
        ).slice();
        const commands = new DataView(
          commandBytes.buffer,
          commandBytes.byteOffset,
          commandBytes.byteLength
        );
        core.meter?.work('imageCommandOutputBytes', count * 32 + 4);
        let blocked = false;
        for (let i = 0; i < count && !disposed; i++) {
          const offset = i * 32;
          const operation = commands.getUint32(offset, true);
          const id = commands.getUint32(offset + 4, true);
          if (operation === 1) {
            const current = info();
            if (
              current[0] !== commands.getUint32(offset + 8, true) ||
              current[1] !== commands.getFloat64(offset + 24, true)
            ) {
              accepted(core.api.gm_images_start(pointer, id));
              continue;
            }
            let resource = resources.get(id);
            try {
              if (!resource) {
                resource = {
                  id,
                  controller: new AbortController(),
                  loader: activeLoader!,
                  tile: {
                    z: commands.getUint32(offset + 12, true),
                    x: commands.getUint32(offset + 16, true),
                    y: commands.getUint32(offset + 20, true),
                  },
                  image: undefined,
                  error: undefined,
                  pending: undefined,
                  failureTime: 0,
                  random: 0,
                  started: false,
                  settled: false,
                  reporting: false,
                  waiting: false,
                  waitingPrevious: undefined,
                  waitingNext: undefined,
                };
                resources.set(id, resource);
              }
            } catch {
              // No native acknowledgement until the JS entry is fully registered.
              blocked = true;
              continue;
            }
            const status = core.api.gm_images_start(pointer, id);
            accepted(status);
            if (status === 2) {
              resources.delete(id);
              continue;
            }
            if (status === 0 && !resource.started) {
              resource.started = true;
              const entry = resource;
              try {
                queueMicrotask(async () => {
                  await load(entry);
                });
              } catch (error) {
                // START was acknowledged, but no IO owns its slot yet.
                // Leave demand retryable by the next external synchronization.
                retire(entry);
                throw error;
              }
            }
          } else {
            const resource = resources.get(id);
            accepted(core.api.gm_images_ack(pointer, operation, id));
            if (!resource) continue;
            if (operation === 2) resource.controller?.abort();
            else if (operation === 3) closeImage(resource);
            else if (operation === 4) resource.error = undefined;
            forget(resource);
          }
        }
        if (blocked) return;
      }
    } finally {
      draining = false;
    }
  };
  const pump = (): void => {
    if (disposed || pumping) return;
    pumping = true;
    try {
      queueMicrotask(() => {
        pumping = false;
        if (disposed) return;
        const status = core.api.gm_images_pump(pointer);
        if (status < 0) return;
        drain();
      });
    } catch (error) {
      pumping = false;
      throw error;
    }
  };
  const synchronize = (): void => {
    if (disposed) return;
    drain();
    resume();
    scheduleRetry();
    pump();
  };
  const invalidate = (
    scope: 'current' | 'all',
    nextLoader: ImageLoader | null
  ): void => {
    if (scope !== 'current' && scope !== 'all')
      throw new TypeError('Invalid raster cache scope.');
    accepted(core.api.gm_images_invalidate(active(), Number(scope === 'all')));
    activeLoader = nextLoader;
    synchronize();
    changed();
  };
  return {
    /** @returns Call-borrowed native handle; fixtures and native packet composition share this owner. */
    get pointer(): number {
      return active();
    },
    /** @param requests Call-borrowed request owner in this heap. */
    update: (requests: number): void => {
      if (disposed) return;
      accepted(core.api.gm_images_update_requests(pointer, requests));
      synchronize();
    },
    /** Accept pending browser effects after an external native composition operation. */
    synchronize,
    /** @returns Frozen current request context, or null. */
    getContext: (): RasterRequestContext | null => context,
    /** @param value New request identity. @param nextLoader Loader for that identity, or null.
     * @returns Whether the context changed; native failure preserves the previous loader/context. */
    setContext: (
      value: RasterRequestContext | null,
      nextLoader: ImageLoader | null
    ): boolean => {
      const next = copyRasterContext(value, source);
      if (next !== null && nextLoader === null)
        throw new TypeError('An available raster context requires a loader.');
      const bytes = next ? identity(next) : undefined;
      let address = 0;
      if (bytes) {
        address = core.api.gm_images_reserve(active(), bytes.length);
        if (!address) throw new Error('Image context allocation failed.');
        new Uint8Array(core.memory.buffer, address, bytes.length).set(bytes);
        core.meter?.work('imageContextInputBytes', bytes.length);
      }
      const status = core.api.gm_images_set_context(
        active(),
        address,
        bytes?.length ?? 0
      );
      accepted(status);
      if (status === 1) return false;
      context = next;
      baseLoader = activeLoader = nextLoader;
      synchronize();
      changed();
      return true;
    },
    /** @param scope Cached contexts to clear; restores the ordinary loader. */
    clearCache: (scope: 'current' | 'all'): void =>
      invalidate(scope, baseLoader),
    /** @param nextLoader Cache-reloading loader retained until clearCache/context change. */
    reload: (nextLoader: ImageLoader): void => {
      if (context !== null) invalidate('current', nextLoader);
    },
    /** @param id Source-local native image ID. @returns Borrowed decoded bitmap for a new upload. */
    image: (id: number): ImageBitmap => {
      active();
      const image = resources.get(id)?.image;
      if (!image) throw new Error('Resolved image resource is unavailable.');
      return image;
    },
    /** @param requests Call-borrowed selections. @returns Native-selected image IDs for GPU retention. */
    used: (requests: number, display = 0): readonly number[] => {
      active();
      synchronize();
      if (disposed) return [];
      accepted(
        display
          ? core.api.gm_images_prepare_display_usage(
              active(),
              requests,
              display
            )
          : core.api.gm_images_prepare_usage(active(), requests)
      );
      const count = core.api.gm_images_used_count(pointer);
      const ids = Array.from(
        core.integers(core.api.gm_images_used(pointer), count)
      );
      core.meter?.work('imageResourceOutputBytes', count * 4 + 4);
      return ids;
    },
    /** @returns Whether any wanted image is neither cached nor failed. */
    pending: (): boolean => !disposed && !!info()[9],
    displayPending: (requests: number, display: number): boolean =>
      !disposed &&
      !!core.api.gm_images_display_pending(pointer, requests, display),
    /** @returns Public source state using the native error identity and current-context count. */
    state: () => {
      if (disposed) return { loading: false, dataCount: 0, error: undefined };
      const value = info();
      return {
        loading: !!value[9],
        dataCount: value[8],
        error: resources.get(value[11])?.error,
      };
    },
    /** Clear native failures/attempts and resume deferred resource acceptance. */
    retry: (): void => {
      resume();
      if (disposed) return;
      accepted(core.api.gm_images_retry(pointer));
      synchronize();
      changed();
    },
    /** Release all browser and native resources once, including deferred decoded images. */
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      retryTimer = undefined;
      waitingFirst = waitingLast = undefined;
      completeDisposal([
        ...Array.from(
          resources.values(),
          (resource) => () =>
            completeDisposal([
              () => resource.controller?.abort(),
              () => closeImage(resource),
              () => {
                resource.error = undefined;
                resource.waiting = false;
                resource.waitingPrevious = resource.waitingNext = undefined;
              },
            ])
        ),
        () => resources.clear(),
        () => core.api.gm_images_destroy(pointer),
      ]);
    },
  };
};
