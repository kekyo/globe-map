// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Camera } from './camera.ts';
import type { CoordinateCore } from './core.ts';
import type { LngLat } from './types.ts';

/** Reuses geographic anchors and spherical normals between this view's camera frames.
 * @param core View's coordinate heap. @returns Projection buffer owned until disposal. */
export const createMvtAnchorProjection = (core: CoordinateCore) => {
  type Captions = readonly { at: LngLat; along?: LngLat }[];
  interface Batch {
    readonly coordinates: Float64Array;
    readonly tangents: Float64Array | undefined;
    normals: Float64Array | undefined;
  }
  const batches = new WeakMap<Captions, Batch>();
  const pack = (captions: Captions): Batch => {
    const cached = batches.get(captions);
    if (cached) return cached;
    const coordinates = new Float64Array(captions.length * 2);
    const tangents = captions.some((caption) => caption.along)
      ? new Float64Array(coordinates.length)
      : undefined;
    let cursor = 0;
    for (const { at, along } of captions) {
      if (tangents) {
        tangents[cursor] = along?.lng ?? NaN;
        tangents[cursor + 1] = along?.lat ?? NaN;
      }
      coordinates[cursor++] = at.lng;
      coordinates[cursor++] = at.lat;
    }
    const batch = { coordinates, tangents, normals: undefined };
    batches.set(captions, batch);
    return batch;
  };
  let previous: readonly Captions[] | undefined;
  let pointer = 0,
    count = 0,
    directions = 0,
    capacity = 0;
  return {
    /** @param camera Ground camera in this heap. @param groups Immutable tile groups in placement order.
     * @returns Borrowed index, x, y, inverse-depth rows and optional screen x/y pairs for their tangents. */
    project: (camera: Camera, groups: readonly Captions[]) => {
      let refresh: Batch[] | undefined;
      if (groups !== previous) {
        // An allocation failure must invalidate the old layout as well.
        previous = undefined;
        const inputs = groups.map(pack);
        const lines = inputs.some((batch) => batch.tangents);
        count = inputs.reduce(
          (sum, batch) => sum + batch.coordinates.length / 2,
          0
        );
        const needed = count * (lines ? 13 : 9);
        if (needed > capacity) {
          const replacement = core.allocate(needed * 8);
          if (pointer) core.api.free(pointer);
          pointer = replacement;
          capacity = needed;
        }
        directions = lines ? pointer + count * 9 * 8 : 0;
        const coordinates = core.doubles(pointer, count * 2);
        const tangents = lines
          ? core.doubles(directions, count * 2)
          : undefined;
        // Reordering retained tiles only moves packed columns. When new
        // groups arrive the native projection also computes their normals.
        if (inputs.some((batch) => !batch.normals)) refresh = inputs;
        const normals = refresh
          ? undefined
          : core.doubles(pointer + count * 2 * 8, count * 3);
        let start = 0;
        for (const batch of inputs) {
          const end = start + batch.coordinates.length / 2;
          coordinates.set(batch.coordinates, start * 2);
          if (batch.tangents) tangents!.set(batch.tangents, start * 2);
          else tangents?.fill(NaN, start * 2, end * 2);
          normals?.set(batch.normals!, start * 3);
          start = end;
        }
      }
      const visible = core.api.gm_camera_project_anchors(
        camera.pointer,
        pointer,
        count,
        Number(refresh !== undefined),
        directions
      );
      if (refresh) {
        // Own a copy for each group so heap growth and tile eviction cannot
        // detach a cached column or keep unrelated tiles alive.
        const normals = core.doubles(pointer + count * 2 * 8, count * 3);
        let start = 0;
        for (const batch of refresh) {
          const end = start + (batch.coordinates.length / 2) * 3;
          batch.normals ??= normals.slice(start, end);
          start = end;
        }
      }
      previous = groups;
      return {
        points: core.doubles(pointer + count * 5 * 8, visible * 4),
        directions: directions
          ? core.doubles(directions + count * 2 * 8, visible * 2)
          : undefined,
      };
    },
    /** Releases this view's anchor, normal and projection storage. */
    dispose: () => {
      if (pointer) core.api.free(pointer);
      pointer = count = directions = capacity = 0;
      previous = undefined;
    },
  };
};
