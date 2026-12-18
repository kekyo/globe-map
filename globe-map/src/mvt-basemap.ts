// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { geometryLimit, type CoordinateCore } from './core.ts';
import { createValueStore } from './value-store.ts';
import type { InterpolationOptions } from './interpolation-types.ts';
import { pickShell } from './camera-ray.ts';
import type { ScreenPoint } from './types.ts';
import type { MvtAddress } from './mvt-decoding.ts';
import {
  buildingReservationChanged,
  mvtBuildingMode,
  type MvtBuildingBlock,
} from './mvt-buildings.ts';
import {
  createMvtBuildingBudget,
  createMvtBuildingProjection,
  fitMvtBuildingBlocks,
  rankMvtBuildingBlocks,
} from './mvt-building-detail.ts';
import type { LightingFrame } from './lighting.ts';
import type {
  MvtBuildingHit,
  MvtBuildingMode,
  MvtLayerOptions,
  MvtLayerFilter,
  MvtTheme,
} from './mvt-types.ts';
import type { MvtResidentTile } from './mvt-resident.ts';
import type { MvtMetadata } from './mvt-metadata.ts';
import type { MvtViewController } from './mvt-source.ts';
import { createMvtDetailQueue } from './mvt-queue.ts';
import type { MvtTileData } from './mvt-decoding.ts';
import { mvtBuildingHighlight, mvtLayerFilter, mvtTheme } from './mvt-theme.ts';
import { resolveLabelLayout } from './label-layout.ts';
import type { LabelLayout } from './icon-types.ts';
import { tileKey } from './mesh.ts';
import { createRasterSourceState } from './raster-source.ts';
import {
  createVectorCollection,
  sharedVectorPart,
} from './vector-collection.ts';
import { selectedMvtFootprint } from './mvt-footprint-selection.ts';
import { createVectorDisplay } from './vector-display.ts';
import { createExtrusionDisplay } from './extrusion-display.ts';
import { vectorPaint } from './vector-paint.ts';
import type { RasterPlacement } from './height.ts';
import type { Terrain } from './terrain.ts';
import type { RasterGeometrySharing } from './raster-geometry.ts';
import type { VectorGeometryPart, VectorId } from './vector-types.ts';
import type { createMvtLabelDisplay } from './mvt-label-display.ts';
import type { MvtCaption } from './mvt-cartography.ts';
import type { Camera } from './camera.ts';

/** Bridges decoded cartography to the existing image selection, terrain and context-restoration machinery.
 * @param options Visible basemap settings. @param controller Shared metadata and wire cache.
 * @param core Map heap. @param gl Map context. @param changed Frame scheduler. @param failed Source error reporter.
 * @param lastPointerInput Time of the most recent pointer interaction in this view.
 * @returns A private surface source, owner lifecycle and restyling commands for one public display. */
export const createMvtBasemap = (
  options: MvtLayerOptions,
  controller: MvtViewController,
  core: CoordinateCore,
  gl: WebGL2RenderingContext,
  changed: (selection: boolean) => void,
  failed: (error: Error) => void,
  lastPointerInput: () => number,
  clock: number
) => {
  let theme = mvtTheme(options.theme ?? 'light'),
    accepts = mvtLayerFilter(options.filter ?? null);
  let highlight = theme.buildingHighlight;
  let layout = resolveLabelLayout(options.labelLayout ?? {}, 'fixed');
  let buildingMode = mvtBuildingMode(options.buildingMode ?? 'extruded');
  let targetMode = buildingMode;
  let scale = buildingMode === 'flat' ? 0 : 1;
  let transition: ReturnType<typeof createValueStore> | undefined;
  let queuedRise:
    { time: number; interpolation: InterpolationOptions } | undefined;
  const fallback = options.fallbackHeightMeters ?? 0;
  const heightMode = options.fallbackHeightMode ?? 'fixed';
  if (heightMode !== 'fixed' && heightMode !== 'density')
    throw new RangeError('Unknown fallback building height mode.');
  if (!Number.isFinite(fallback) || fallback < 0)
    throw new RangeError(
      'Expected a nonnegative fallback building height in metres.'
    );
  const buildings = createVectorCollection(core);
  const footprint = createVectorCollection(core);
  type Blocks = Awaited<ReturnType<MvtViewController['paint']>>['buildings'];
  type SurfaceTile = MvtResidentTile & {
    buildings: Blocks;
    footprints: ReadonlyMap<string, Uint32Array>;
    captions: readonly MvtCaption[];
    users: number;
    release: () => void;
  };
  let labels: ReturnType<typeof createMvtLabelDisplay> | undefined;
  let pick: ((point: ScreenPoint) => MvtBuildingHit | undefined) | undefined;
  const blocksByPart = new WeakMap<VectorGeometryPart, MvtBuildingBlock>();
  let activeBlocks = new Map<string, MvtBuildingBlock>();
  let candidates = new Map<string, MvtBuildingBlock>();
  const budget = createMvtBuildingBudget(core.memory);
  const commitBuildings = (blocks: readonly MvtBuildingBlock[]) => {
    const parts = blocks.map((block) => {
      const part = block.part;
      blocksByPart.set(part, block);
      return part;
    });
    buildings.replace(parts, () => {});
    activeBlocks = new Map(blocks.map((b) => [b.key, b]));
    budget.reserve(blocks.reduce((sum, b) => sum + b.bytes, 0));
  };
  const updateBuildings = (blocks: readonly MvtBuildingBlock[]) => {
    if (
      activeBlocks.size === blocks.length &&
      blocks.every((b) => activeBlocks.get(b.key) === b)
    )
      return;
    const keep = blocks.filter((b) => activeBlocks.get(b.key) === b);
    // Release departing spatial indices before acquiring their replacements on a pan.
    if (keep.length < activeBlocks.size && keep.length < blocks.length)
      commitBuildings(keep);
    commitBuildings(blocks);
  };
  let metadata: MvtMetadata | undefined;
  const tiles = new WeakMap<ImageBitmap, SurfaceTile>();
  // A crossfade can outlive the decoded tile. Picking only needs the original
  // contours and their geographic address, independent of the tile reader.
  const footprints = new WeakMap<
    ImageBitmap,
    {
      address: MvtAddress;
      pick: Awaited<ReturnType<MvtViewController['paint']>>['pick'];
    }
  >();
  let resident: readonly SurfaceTile[] = [];
  const setResident = (next: readonly SurfaceTile[]) => {
    const previous = resident;
    resident = next;
    candidates = new Map();
    for (const tile of next)
      for (const block of tile.buildings) candidates.set(block.key, block);
    if (!next.some((tile) => tile.captions.length)) labels?.clear();
    for (const old of previous)
      if (!old.users && !next.includes(old)) old.release();
  };
  let selected = false,
    presented = false;
  let cover: ((u: number, v: number) => ImageBitmap | undefined) | undefined;
  const deferDetail = createMvtDetailQueue(
    () => performance.now(),
    lastPointerInput,
    (resume, delay) => setTimeout(resume, delay)
  );
  const size = 512;
  const raster = createRasterSourceState(
    {
      id: options.source.id,
      type: 'raster-xyz',
      tilingScheme: 'web-mercator',
      tileSize: size,
      urlTemplate: '/{z}/{x}/{y}',
      minZoom: 0,
      maxZoom: 0,
    },
    core,
    gl,
    changed,
    failed,
    () => {},
    () => {},
    {
      retainedTiles: 48,
      deferParents: true,
      release: (image) => {
        const tile = tiles.get(image);
        if (!tile || --tile.users) return;
        tiles.delete(image);
        if (!resident.includes(tile)) tile.release();
      },
      load: async (tile, signal, priority) => {
        const info = metadata!;
        const z = Math.min(tile.z, info.maxZoom),
          factor = 2 ** (tile.z - z);
        const parent = {
          z,
          x: Math.floor(tile.x / factor),
          y: Math.floor(tile.y / factor),
        };
        const available = (name: string) => {
          if (!accepts(name)) return false;
          if (!info.layers) return true;
          const range = info.layers.get(name);
          return !!range && z >= range.minZoom && z <= range.maxZoom;
        };
        const reader =
          !info.layers || [...info.layers.keys()].some(available)
            ? await controller.readTile(parent, signal)
            : undefined;
        let handedOff = false;
        try {
          // Limit only this display. Another view can still paint the same
          // source bytes immediately and share the result when we resume.
          const detail = deferDetail(signal, priority, () => {
            const n = 2 ** tile.z;
            return !!cover?.((tile.x + 0.5) / n, (tile.y + 0.5) / n);
          });
          if (detail) await detail;
          await controller.admit(signal, priority);
          signal.throwIfAborted();
          const input = reader
            ? { reader, names: [...reader.names].filter(available) }
            : new Map<string, MvtTileData>();
          // The shared paint holds one reader until the final view lets go.
          handedOff = true;
          const painted = await controller.paint(
            input,
            theme,
            tile,
            size,
            fallback,
            buildingMode,
            heightMode,
            signal,
            priority
          );
          const { image, captions } = painted;
          try {
            if (captions.length && !signal.aborted)
              labels ??= painted.createLabels(gl);
            signal.throwIfAborted();
            const existing = tiles.get(image);
            if (existing) {
              existing.users++;
              painted.dispose();
            } else {
              footprints.set(image, {
                address: tile,
                pick: painted.pick,
              });
              tiles.set(image, {
                users: 1,
                release: painted.dispose,
                captions,
                buildings: painted.buildings,
                footprints: painted.footprints,
                key: tileKey(parent),
                counts: new Map(
                  [...painted.layers].map(([name, data]) => [
                    name,
                    data.featureCount,
                  ])
                ),
                decode: (name) => painted.layers.get(name)!,
              });
            }
            return image;
          } catch (error) {
            painted.dispose();
            throw error;
          }
        } finally {
          if (!handedOff) reader?.dispose();
        }
      },
      use: (images) => {
        const next = images.flatMap((image) => {
          const tile = tiles.get(image);
          return tile ? [tile] : [];
        });
        const ready = selected && !raster.source.getState().loading;
        if (
          ready === presented &&
          next.length === resident.length &&
          next.every((v, i) => v === resident[i])
        )
          return;
        setResident(next);
        if (!next.length) updateBuildings([]);
        presented = ready;
        // These images are already in the frame being prepared. Source listeners
        // can still invalidate that frame by changing the camera or the layer.
        controller.publishResident();
      },
    }
  );
  raster.source.setContext(null);
  const unsubscribe = raster.source.observeState().subscribe(() => {
    presented = false;
    // Selection can start loading neighbors while the current view is drawable.
    // The raster already schedules image changes. Publish status here so only
    // actual edits by listeners invalidate the frame in progress.
    controller.publishResident();
  });
  const repaintBuildings = () => {
    if (!resident.length) {
      invalidate();
      return;
    }
    presented = false;
    raster.repaint();
    controller.refresh();
  };
  const invalidate = () => {
    selected = presented = false;
    setResident([]);
    updateBuildings([]);
    raster.source.reload();
    controller.refresh();
    changed(true);
  };
  return {
    hasBuildings: () =>
      activeBlocks.size !== 0 || footprint.state().featureCount > 0,
    pendingLabels: () =>
      !!queuedRise || !!transition?.moving() || !!labels?.pending(),
    advance: (time: number) => {
      if (!transition) return;
      if (queuedRise) {
        if (raster.repainting()) return;
        // The height clock starts at the first frame with the new roof geometry.
        transition.apply(
          [{ value: 1, interpolation: queuedRise.interpolation }],
          Math.max(time, queuedRise.time),
          undefined
        );
        queuedRise = undefined;
        return;
      }
      transition.advance(time);
      scale = transition.current()[0];
      if (
        !transition.moving() &&
        targetMode === 'flat' &&
        buildingMode !== 'flat'
      ) {
        buildingMode = 'flat';
        repaintBuildings();
      }
    },
    detailDisplay: (
      placement: () => RasterPlacement,
      terrain: Terrain,
      sharing: RasterGeometrySharing,
      presentedImage: (u: number, v: number) => ImageBitmap | undefined
    ) => {
      cover = presentedImage;
      const scales = new Map<VectorId, number>();
      const solids = createExtrusionDisplay(
        core,
        gl,
        buildings,
        { heightProperty: 'top', baseProperty: 'base', tintProperty: 'tint' },
        () => scale,
        (group) =>
          vectorPaint('fill', { color: theme.style(group, {}).fillColor }),
        placement,
        terrain,
        sharing,
        () => scales,
        {
          palette: (group) => theme.buildingPalette(group).rgb,
          highlight: () => highlight,
        }
      );
      const overlay = createVectorDisplay(
        core,
        gl,
        footprint,
        'fill',
        () => vectorPaint('fill', { color: highlight!.color }),
        placement,
        terrain,
        sharing
      );
      let lastSelection: Parameters<typeof overlay.select> | undefined;
      let flatId: string | undefined, flatTile: SurfaceTile | undefined;
      let checkedTiles: typeof resident | undefined;
      const updateFootprint = (id: string | undefined) => {
        if (id === flatId && (!id || checkedTiles === resident)) return;
        checkedTiles = id ? resident : undefined;
        // Loading a neighbor leaves the current fill and its GPU packets valid.
        if (id === flatId && flatTile && resident.includes(flatTile)) return;
        if (flatTile) footprint.replace([], () => {});
        flatTile = undefined;
        flatId = id;
        if (!id) return;
        for (const tile of resident) {
          const part = selectedMvtFootprint(tile, id);
          if (!part) continue;
          try {
            footprint.replace([part], () => {});
          } catch (error) {
            if (!(error instanceof Error && error.cause === geometryLimit))
              throw error;
            // As with optional roofs, keep the underlying map drawable and
            // retry when the camera or the set of resident tiles changes.
            return;
          }
          flatTile = tile;
          // A selection-only frame skips tile selection. A newly created
          // constant-height surface still needs the current camera settings.
          if (lastSelection) overlay.select(...lastSelection);
          return;
        }
      };
      const project = createMvtBuildingProjection();
      let previousFrame: Float32Array | undefined;
      let previousCandidates: typeof candidates | undefined;
      let previousRevision = -1,
        previousHeight: number | undefined;
      let previousShadows = false,
        previousBudget = -1;
      let ranked: readonly MvtBuildingBlock[] = [];
      let chosen: readonly MvtBuildingBlock[] = [];
      let view: Camera | undefined;
      let hitContext: CanvasRenderingContext2D | null = null;
      let drawn:
        | {
            frame: Float32Array;
            tiles: readonly SurfaceTile[];
            placement: RasterPlacement;
          }
        | undefined;
      pick = (point) => {
        if (!view || !drawn || drawn.tiles !== resident) return;
        const solid = solids.pickExtrusion(point);
        if (solid !== undefined) {
          const owner = buildings.owner(solid);
          const part = owner && sharedVectorPart(owner);
          if (part) return blocksByPart.get(part)?.sources.get(solid);
        }
        const { frame, placement } = drawn;
        if (!(
          point.x >= 0 &&
          point.y >= 0 &&
          point.x < frame[27] &&
          point.y < frame[28]
        ))
          return;
        const ground = view.pickSurface(point);
        const at =
          placement.mode === 'constant'
            ? pickShell(frame, point, placement.heightMeters, ground)
            : ground;
        if (!at) return;
        const u = ((((at.lng + 180) / 360) % 1) + 1) % 1;
        const v =
          (1 - Math.asinh(Math.tan((at.lat * Math.PI) / 180)) / Math.PI) / 2;
        const bitmap = presentedImage(u, v);
        const tile = bitmap && footprints.get(bitmap);
        if (!tile) return;
        const n = 2 ** tile.address.z;
        const x = (u * n - tile.address.x) * size,
          y = (v * n - tile.address.y) * size;
        hitContext ??= document.createElement('canvas').getContext('2d');
        if (hitContext) return tile.pick(hitContext, x, y);
      };
      return {
        ...solids,
        select: (...args: Parameters<typeof solids.select>) => {
          lastSelection = args;
          if (!flatTile) checkedTiles = undefined;
          solids.select(...args);
          overlay.select(...args);
        },
        labelPlacements: () => labels?.placements() ?? [],
        prepare: (
          camera: Camera,
          ground: Parameters<typeof solids.prepare>[1],
          lighting: LightingFrame | undefined
        ) => {
          if (candidates.size && lighting) {
            const reference = placement();
            const elevation =
              reference.mode === 'terrain' && terrain.state.getSnapshot().active
                ? terrain
                : undefined;
            const height =
              reference.mode === 'constant' ? reference.heightMeters : 0;
            const revision = elevation?.state.getSnapshot().revision ?? -1;
            const frame = lighting.values(0, 41);
            const shadows = (lighting.shadowStrength ?? 0) > 0;
            const available = budget.available();
            if (
              previousCandidates !== candidates ||
              previousHeight !== height ||
              previousRevision !== revision ||
              previousShadows !== shadows ||
              previousBudget !== available ||
              !previousFrame ||
              !frame.every((v, i) => v === previousFrame![i])
            ) {
              // Terrain sampling and mesh construction may grow the native heap.
              const snapshot = frame.slice();
              try {
                ranked = rankMvtBuildingBlocks(
                  candidates.values(),
                  project(snapshot, shadows, height, elevation)
                );
              } catch (error) {
                if (!(error instanceof Error && error.cause === geometryLimit))
                  throw error;
                ranked = [];
              }
              chosen = fitMvtBuildingBlocks(ranked, available);
              previousFrame = snapshot;
              previousCandidates = candidates;
              previousHeight = height;
              previousRevision = revision;
              previousShadows = shadows;
              previousBudget = available;
            }
          } else {
            ranked = chosen = [];
            previousCandidates = undefined;
          }
          for (;;) {
            try {
              updateBuildings(chosen);
              solids.prepare(camera, ground);
              break;
            } catch (error) {
              if (
                error instanceof Error &&
                error.cause === buildingReservationChanged
              ) {
                // A measured block cost only grows. Refit the existing ranking without
                // repeating terrain projection or discarding other height groups.
                chosen = fitMvtBuildingBlocks(ranked, budget.available());
                budget.reserve(chosen.reduce((sum, b) => sum + b.bytes, 0));
                continue;
              }
              if (
                !(error instanceof Error && error.cause === geometryLimit) ||
                !chosen.length
              )
                throw error;
              // Complex clipping or other owners can consume more than the reservation.
              // Keep the most visible groups; even an empty selection has a pickable basemap.
              ranked = chosen = chosen.slice(0, Math.floor(chosen.length / 2));
            }
          }
          // A flat building, or one below the detail budget, has no mesh to
          // tint. Drape only its painted ring on the same surface as the map.
          const id = highlight?.footprintId;
          updateFootprint(
            id && !buildings.owner(id)?.hasFeature(id) ? id : undefined
          );
          overlay.prepare(camera, ground);
          view = camera;
        },
        render: (...args: Parameters<typeof solids.render>) => {
          overlay.render(...args);
          solids.render(...args);
          drawn = {
            frame: args[0].values(0, 41).slice(),
            tiles: resident,
            placement: placement(),
          };
        },
        hasLabels: () => resident.some((tile) => tile.captions.length > 0),
        renderLabels: (
          frame: Parameters<typeof solids.render>[0],
          opacity: number,
          prepareDepth:
            ((drawOwn: (() => void) | undefined) => boolean) | undefined,
          bindScene: () => void,
          moving: boolean
        ) => {
          if (view)
            return labels?.render(
              view,
              frame,
              resident,
              theme.halo,
              layout,
              opacity,
              placement(),
              terrain.state.getSnapshot().revision,
              prepareDepth
                ? (owners) =>
                    prepareDepth(
                      owners.length
                        ? solids.prepareOwnedLabelDepth(
                            frame,
                            owners,
                            bindScene
                          )
                        : undefined
                    )
                : false,
              moving || raster.source.getState().loading,
              true
            );
        },
        dispose: () => {
          labels?.lose();
          cover = undefined;
          solids.dispose();
          overlay.dispose();
          updateFootprint(undefined);
          lastSelection = undefined;
          updateBuildings([]);
          previousCandidates = undefined;
          ranked = chosen = [];
          view = undefined;
          drawn = undefined;
        },
      };
    },
    raster: {
      ...raster,
      select: (...args: Parameters<typeof raster.select>) => {
        raster.select(...args);
        selected = true;
      },
      suspend: () => {
        selected = presented = false;
        raster.suspend();
      },
    },
    controls: {
      pickBuilding: (point: ScreenPoint) => pick?.(point),
      getBuildingScale: () => scale,
      setBuildingMode: (
        value: MvtBuildingMode,
        interpolation: InterpolationOptions | undefined,
        time: number
      ) => {
        const next = mvtBuildingMode(value);
        if (next === targetMode && !queuedRise && !transition?.moving()) return;
        // A slow frame can leave a gap between the displayed pose and the
        // command timestamp. Reverse from that pose, not an unseen future sample.
        const replacement = createValueStore(
          core,
          clock,
          [scale],
          [[0, 1]],
          [0],
          [0]
        );
        let rise: typeof queuedRise;
        try {
          replacement.apply(
            [
              {
                value: next === 'extruded' ? 1 : 0,
                interpolation: interpolation ?? null,
              },
            ],
            time,
            undefined
          );
          if (
            next === 'extruded' &&
            replacement.moving() &&
            (buildingMode === 'flat' || queuedRise) &&
            resident.length
          ) {
            // Preserve the validated options, independent of subsequent caller edits.
            rise = {
              time,
              interpolation: replacement.read(undefined)[0].configuration!,
            };
            replacement.apply(
              [{ value: 0, interpolation: null }],
              time,
              undefined
            );
          }
        } catch (error) {
          replacement.dispose();
          throw error;
        }
        transition?.dispose();
        transition = replacement;
        queuedRise = rise;
        scale = transition.current()[0];
        targetMode = next;
        // Keep the extrusions alive throughout the descent, including a reversal.
        const mode = transition.moving() ? 'extruded' : next;
        if (buildingMode !== mode) {
          buildingMode = mode;
          repaintBuildings();
        } else changed(false);
      },
      setBuildingHighlight: (footprintId: string | null, color = '#ffb020') => {
        const next =
          footprintId === null
            ? undefined
            : mvtBuildingHighlight(footprintId, color);
        if (
          next?.footprintId === highlight?.footprintId &&
          next?.color === highlight?.color
        )
          return;
        highlight = next;
        changed(false);
      },
      setLabelLayout: (value: LabelLayout) => {
        layout = resolveLabelLayout(value, 'fixed');
        changed(false);
      },
      setTheme: (value: MvtTheme) => {
        const next = mvtTheme(value);
        highlight = next.buildingHighlight;
        if (theme.key === next.key) {
          changed(false);
          return;
        }
        theme = next;
        invalidate();
      },
      setFilter: (value: MvtLayerFilter | null) => {
        accepts = mvtLayerFilter(value);
        invalidate();
      },
    },
    attach: (visible: () => boolean) =>
      controller.attachBasemap({
        visible,
        state: () => {
          const snapshot = raster.source.getState();
          // A decoded image may be ready one frame before its features become inspectable.
          return metadata && !presented && !snapshot.error && !snapshot.loading
            ? { ...snapshot, loading: true }
            : snapshot;
        },
        retry: raster.source.retry,
        resident: () => resident,
        configure: (info) => {
          if (metadata === info) return;
          raster.source.setConfiguration({
            ...raster.source.getConfiguration(),
            urlTemplate: info.urlTemplate,
            minZoom: info.minZoom,
            // Keep text and strokes sharp beyond the service ceiling by painting a child from its parent geometry.
            maxZoom: 22,
          });
          metadata = info;
          raster.source.setContext({
            urlTemplate: info.urlTemplate,
            cacheKey: '',
          });
        },
      }),
    dispose: () => {
      transition?.dispose();
      unsubscribe();
      setResident([]);
      pick = undefined;
      activeBlocks.clear();
      budget.reserve(0);
      raster.dispose();
      buildings.dispose();
      footprint.dispose();
    },
  };
};
