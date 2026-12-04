// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';

type Geometry = { nativeOwner: () => number };

/** Creates a shared painter order for a fixed number of linked image parts.
 * @param core Coordinate heap shared by the geometries.
 * @param memberCount Number of geometries in each point's local paint sequence.
 * @returns An owner of combined indices and consecutive atlas page runs. */
export const createIconGroupOrder = (
  core: CoordinateCore,
  memberCount: number
) => {
  if (
    !Number.isSafeInteger(memberCount) ||
    memberCount < 1 ||
    memberCount > 0x3fffffff
  )
    throw new RangeError('Invalid icon group size.');
  const members = core.allocate(memberCount * 4);
  let owner = core.api.gm_icon_group_create(memberCount);
  if (!owner) {
    core.api.free(members);
    throw new Error('Icon group allocation failed.');
  }
  const previous: Geometry[] = [];
  let previousAnchor: Geometry | undefined,
    descriptor = 0;
  return {
    /** Prepares draw order after all referenced geometries have been projected.
     * @param anchor Geometry whose depth orders points.
     * @param pieces Geometries to draw, in order within each point. */
    prepare: (anchor: Geometry, pieces: readonly Geometry[]): void => {
      if (!owner) throw new Error('Icon group has been disposed.');
      if (pieces.length !== memberCount)
        throw new RangeError('Invalid icon group members.');
      let replaced = anchor !== previousAnchor;
      const pointers = core.integers(members, memberCount);
      for (let i = 0; i < pieces.length; i++) {
        replaced ||= pieces[i] !== previous[i];
        pointers[i] = pieces[i].nativeOwner();
      }
      descriptor = core.api.gm_icon_group_prepare(
        owner,
        anchor.nativeOwner(),
        members,
        Number(replaced)
      );
      if (!descriptor) throw new Error('Icon group preparation failed.');
      previousAnchor = anchor;
      if (replaced)
        for (let i = 0; i < pieces.length; i++) previous[i] = pieces[i];
    },
    /** @returns Native index and batch views, borrowed after all frame preparations. */
    frame: () => {
      if (!owner || !descriptor)
        throw new Error('Icon group has not been prepared.');
      const [indexPointer, indexCount, batchPointer, batchCount, revision] =
        core.integers(descriptor, 5);
      return {
        indices: core.integers(indexPointer, indexCount),
        indexCount,
        batches: core.integers(batchPointer, batchCount * 3),
        batchCount,
        revision,
      };
    },
    /** Releases index storage and forgets borrowed geometries. */
    dispose: (): void => {
      if (!owner) return;
      core.api.gm_icon_group_destroy(owner);
      core.api.free(members);
      previous.length = 0;
      previousAnchor = undefined;
      owner = 0;
    },
  };
};
