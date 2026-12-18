// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { MvtBuildingMode, MvtFallbackHeightMode } from './mvt-types.ts';
import type { CoordinateCore } from './core.ts';
import type { MvtAddress, MvtTileData } from './mvt-decoding.ts';
import type { MvtCaption } from './mvt-cartography.ts';
import type { MvtBuildingHit } from './mvt-types.ts';
import type { mvtTheme } from './mvt-theme.ts';
import { indexMvtBuildings, isMvtBuilding } from './mvt-buildings.ts';
import { paintedMvtFootprints } from './mvt-footprint-selection.ts';
import { storeMvtTileGeometry } from './mvt-geometry.ts';
import { createLineLabelPaths } from './line-label-path.ts';
import { createExtrusionMeshCache } from './extrusion-mesh.ts';
import type { MvtTileReader } from './mvt-resident.ts';
import type { createMvtPool } from './mvt-pool.ts';

type Input =
  ReadonlyMap<string, MvtTileData> | { reader: MvtTileReader; names: string[] };

type Index = ReturnType<typeof indexMvtBuildings>;
interface PaintedTile {
  readonly layers: ReadonlyMap<string, MvtTileData>;
  readonly image: ImageBitmap;
  readonly createLabels: typeof import('./mvt-label-display.ts').createMvtLabelDisplay;
  readonly captions: readonly MvtCaption[];
  readonly pick: (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number
  ) => MvtBuildingHit | undefined;
  readonly footprints: ReadonlyMap<string, Uint32Array>;
  readonly buildings: ReturnType<Index>;
  readonly dispose: () => void;
}

/** Shares styled images and geographic label/building data while any display holds the tile.
 * @param core Dataset heap used for resident geographic coordinates.
 * @param checkpoint Source-wide frame budget, omitted for offscreen work.
 * @param dispatch Off-thread decoder and painter. Unavailable workers return no result.
 * @returns An asynchronous lease shared by equivalent paint requests on this source. */
export const createMvtPaintCache = (
  core: CoordinateCore,
  checkpoint:
    | ((
        signal: AbortSignal,
        priority: () => number
      ) => Promise<void> | undefined)
    | undefined = undefined,
  dispatch: ReturnType<typeof createMvtPool>['run'] | undefined = undefined
) => {
  const registerBuildingPart = createExtrusionMeshCache(24 * 1024 * 1024);
  const identities = new WeakMap<MvtTileData | Uint8Array, number>();
  let nextId = 0;
  const entries = new Map<
    string,
    {
      result: Promise<PaintedTile>;
      viewers: Set<() => number>;
      leases: number;
      controller: AbortController;
      reader: MvtTileReader | undefined;
    }
  >();
  const indices = new WeakMap<
    MvtTileData,
    Map<string, { index: Index; users: number; dispose: () => void }>
  >();
  const buildings = (
    data: MvtTileData,
    fallback: number,
    heightMode: MvtFallbackHeightMode,
    theme: ReturnType<typeof mvtTheme>,
    zoom: number
  ) => {
    const rule = theme.source.layers[data.part.group]?.filter;
    const key = JSON.stringify([heightMode, fallback, rule, rule ? zoom : 0]);
    let variants = indices.get(data);
    if (!variants) indices.set(data, (variants = new Map()));
    let entry = variants.get(key);
    if (!entry) {
      const releases: (() => void)[] = [];
      const dispose = () => {
        for (const release of releases) release();
      };
      try {
        const index = indexMvtBuildings(
          data,
          fallback,
          (part, reservation) => {
            const owner = storeMvtTileGeometry(
              core,
              {
                part,
                featureCount: part.data.features.length,
                points: [],
                tilePoints: new Float64Array(0),
                originalIds: new Map(),
              },
              undefined,
              reservation
            );
            releases.push(owner.dispose, registerBuildingPart(owner.data.part));
            return owner.data.part;
          },
          heightMode,
          (properties) =>
            theme.accepts(data.part.group, properties, 'polygon', zoom)
        );
        variants.set(key, (entry = { index, dispose, users: 0 }));
      } catch (error) {
        dispose();
        throw error;
      }
    }
    entry.users++;
    return {
      index: entry.index,
      dispose: () => {
        if (!--entry.users) {
          variants.delete(key);
          entry.dispose();
        }
      },
    };
  };
  // Keep the first paint lazy and let later child tiles start drawing in the
  // current turn once the painter has finished loading.
  let drawing: typeof import('./mvt-drawing.ts') | undefined;
  const paint = async (
    input: Input,
    theme: ReturnType<typeof mvtTheme>,
    tile: MvtAddress,
    size: number,
    fallback: number,
    mode: MvtBuildingMode,
    heightMode: MvtFallbackHeightMode,
    signal: AbortSignal,
    priority: () => number
  ): Promise<PaintedTile> => {
    const painter = (drawing ??= await import('./mvt-drawing.ts'));
    signal.throwIfAborted();
    const paths = createLineLabelPaths(core);
    const releases = [paths.dispose];
    const dispose = () => {
      for (const release of releases) release();
    };
    try {
      const worker =
        dispatch && 'reader' in input && input.names.length
          ? await dispatch(
              {
                wire: input.reader.wire,
                address: input.reader.address,
                names: input.names,
                style: {
                  view: tile,
                  size,
                  theme: theme.source,
                  fallback,
                  mode,
                  heightMode,
                },
              },
              signal,
              priority
            )
          : undefined;
      // Only the bitmap has the lifetime of the paint. Do not keep transferred
      // road and label coordinates alive after copying them to the shared heap.
      const bitmap = worker?.image;
      if (bitmap) releases.push(() => bitmap.close());
      signal.throwIfAborted();
      const layers = new Map<string, MvtTileData>();
      if ('reader' in input) {
        for (const name of input.names) {
          const wait = checkpoint?.(signal, priority);
          if (wait) await wait;
          signal.throwIfAborted();
          layers.set(name, input.reader.decode(name, worker?.layers.get(name)));
        }
      } else for (const [name, layer] of input) layers.set(name, layer);
      let image: ImageBitmap,
        captions: readonly MvtCaption[],
        footprints: PaintedTile['footprints'],
        pick: PaintedTile['pick'];
      if (worker?.image && 'reader' in input) {
        image = worker.image;
        captions = worker.captions!;
        footprints = worker.footprints!;
        painter.restoreMvtCaptions(captions, layers, tile, size, paths.create);
        pick = painter.createMvtWorkerPicker(
          worker,
          input.reader.blocks,
          tile,
          size,
          fallback,
          heightMode
        );
      } else {
        const local = await painter.drawMvtTile(
          layers,
          theme,
          tile,
          size,
          fallback,
          mode,
          heightMode,
          paths.create,
          checkpoint ? () => checkpoint(signal, priority) : undefined
        );
        image = local.image;
        captions = local.captions;
        const painted = local.painted;
        footprints = paintedMvtFootprints(painted);
        pick = (ctx, x, y) => painter.pickMvtFootprint(painted, ctx, x, y);
        releases.push(() => image.close());
      }
      signal.throwIfAborted();
      const blocks: ReturnType<Index> = [];
      for (const [name, data] of layers) {
        if (mode === 'flat' || !isMvtBuilding(name)) continue;
        const held = buildings(data, fallback, heightMode, theme, tile.z);
        releases.push(held.dispose);
        blocks.push(...held.index(tile));
      }
      return {
        image,
        captions,
        layers,
        pick,
        footprints,
        buildings: blocks,
        createLabels: painter.createMvtLabelDisplay,
        dispose,
      };
    } catch (error) {
      dispose();
      throw error;
    }
  };
  return async (
    input: Input,
    theme: ReturnType<typeof mvtTheme>,
    tile: MvtAddress,
    size: number,
    fallback: number,
    mode: MvtBuildingMode,
    heightMode: MvtFallbackHeightMode = 'fixed',
    signal: AbortSignal | undefined = undefined,
    priority: () => number = () => 0
  ) => {
    if (signal?.aborted && 'reader' in input) input.reader.dispose();
    signal?.throwIfAborted();
    const identity = (data: MvtTileData | Uint8Array) => {
      let id = identities.get(data);
      if (id === undefined) identities.set(data, (id = ++nextId));
      return id;
    };
    const ids =
      'reader' in input
        ? [identity(input.reader.wire), input.reader.address, input.names]
        : Array.from(input, ([name, data]) => [name, identity(data)]);
    const key = JSON.stringify([
      tile.z,
      tile.x,
      tile.y,
      size,
      fallback,
      mode,
      heightMode,
      theme.key,
      ids,
    ]);
    let entry = entries.get(key);
    // Wrap even identical callbacks so that each lease has its own lifetime.
    const viewer = () => priority();
    if (!entry) {
      const controller = new AbortController();
      const viewers = new Set([viewer]);
      entries.set(
        key,
        (entry = {
          controller,
          viewers,
          reader: 'reader' in input ? input.reader : undefined,
          leases: 0,
          result: paint(
            input,
            theme,
            tile,
            size,
            fallback,
            mode,
            heightMode,
            controller.signal,
            () => {
              let best = Infinity;
              for (const current of viewers) best = Math.min(best, current());
              return best;
            }
          ),
        })
      );
    } else {
      entry.viewers.add(viewer);
      if ('reader' in input) input.reader.dispose();
    }
    entry.leases++;
    let live = true;
    let result: PaintedTile | undefined;
    // Keep the reader alive until the shared job has stopped using its geometry.
    // A new request at the same address can start while an old job unwinds.
    const cancel = () => {
      if (!live) return;
      live = false;
      entry.viewers.delete(viewer);
      if (!entry.viewers.size) {
        entries.delete(key);
        if (!result) entry.controller.abort();
      }
    };
    let leased = true;
    const release = () => {
      if (!leased) return;
      leased = false;
      cancel();
      if (!--entry.leases) {
        try {
          result?.dispose();
        } finally {
          entry.reader?.dispose();
        }
      }
    };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      result = await entry.result;
      signal?.throwIfAborted();
      return { ...result, dispose: release };
    } catch (error) {
      release();
      throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  };
};
