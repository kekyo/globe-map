// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Camera } from './camera';
import type { CoordinateCore } from './core';
import type { IconMode, IconSizeUnit, IconStyle } from './types';
import { iconRotationAlignments } from './icon-types.ts';
import * as L from './layout';

/** Borrowed homogeneous corners and stable-slot draw order; valid until any allocating ABI call. */
export interface IconFrame {
  /** Successive preparation, including frames consumed only by a grouped renderer. */
  readonly preparation: number;
  /** Output allocation generation, independent of pointer reuse. */
  readonly generation: number;
  /** Number of feature slots reserved in both buffers. */
  readonly capacity: number;
  /** Exclusive end of corner slots ever written, including removed slots whose values may be reused. */
  readonly cornerExtent: number;
  /** Active slots whose evaluated opacity suppresses their draw and attribute uploads. */
  readonly transparentCount: number;
  /** Four homogeneous vec4 corners per stable slot. */
  readonly corners: Float32Array<ArrayBuffer>;
  /** Ten floats per vertex: image placement, sphere flag, color overrides and feature opacity. */
  readonly paint: Float32Array<ArrayBuffer>;
  /** Ordered page, first-index and index-count triples. */
  readonly batches: Uint32Array<ArrayBuffer>;
  /** Number of used batch triples. */
  readonly batchCount: number;
  /** Far-to-near triangles; only indexCount elements are used. */
  readonly indices: Uint32Array<ArrayBuffer>;
  /** Used indices. */
  readonly indexCount: number;
  /** Whether the draw sequence differs from the previous preparation. */
  readonly orderChanged: boolean;
  /** First/count pairs of modified quads in drawing order. */
  readonly orderRanges: Uint32Array<ArrayBuffer>;
  /** Number of used order range pairs. */
  readonly orderRangeCount: number;
  /** Stable-slot first/count pairs for changed homogeneous corners. */
  readonly cornerRanges: Uint32Array<ArrayBuffer>;
  /** Number of used corner range pairs. */
  readonly cornerRangeCount: number;
  /** Stable-slot first/count pairs for changed image/color/opacity attributes. */
  readonly paintRanges: Uint32Array<ArrayBuffer>;
  /** Number of used paint range pairs. */
  readonly paintRangeCount: number;
  /** Quads projected during this preparation; unchanged geometry contributes zero. */
  readonly computedQuads: number;
  /** Source position slots inspected during this preparation. */
  readonly scannedSlots: number;
  /** Whether visible depth order required sorting. */
  readonly sorted: boolean;
}

/** @param core Shared heap. @param points Borrowed native positions. @param values Borrowed display.
 * @param styles Native feature appearance, or zero for geometry-only checks.
 * @returns Layer output. Prepare every layer before asking any layer for its frame. */
export const createIconGeometry = (
  core: CoordinateCore,
  points: number,
  values: number,
  styles: number
) => {
  let owner = core.api.gm_icons_create(points, values, styles);
  if (!owner) throw new Error('Icon output allocation failed.');
  let descriptor = 0,
    preparation = 0;
  let header: Uint32Array<ArrayBuffer> | undefined;
  let memory: ArrayBuffer | undefined;
  let corners: Float32Array<ArrayBuffer>, indices: Uint32Array<ArrayBuffer>;
  let paint: Float32Array<ArrayBuffer>, batches: Uint32Array<ArrayBuffer>;
  let cornerRanges: Uint32Array<ArrayBuffer>,
    paintRanges: Uint32Array<ArrayBuffer>,
    orderRanges: Uint32Array<ArrayBuffer>;
  let previousCorners = -1,
    previousIndices = -1,
    previousCapacity = -1;
  return {
    nativeOwner: (): number => owner,
    link: (
      parent: { nativeOwner: () => number },
      center: boolean,
      distance: number,
      bearing: number,
      width: number,
      opacity: number
    ): void => {
      core.api.gm_icons_link(
        owner,
        parent.nativeOwner(),
        Number(center),
        distance,
        bearing,
        width,
        opacity
      );
    },
    /** Projects corners; terrain mode leaves all surface occlusion to the shared GPU depth. */
    prepare: (
      camera: Camera,
      mode: IconMode | 'parent-image',
      unit: IconSizeUnit,
      anchor: readonly [number, number],
      terrain = false,
      rotationAlignment: IconStyle['rotationAlignment'] = 'image'
    ): void => {
      if (!owner) throw new Error('Icon geometry has been disposed.');
      descriptor = core.api.gm_icons_prepare(
        owner,
        camera.pointer,
        mode === 'billboard'
          ? 0
          : mode === 'surface'
            ? 1
            : mode === 'parent-image'
              ? 3
              : 2,
        unit === 'meters' ? 1 : 0,
        anchor[0],
        anchor[1],
        terrain ? 1 : 0,
        iconRotationAlignments.indexOf(rotationAlignment)
      );
      if (!descriptor) throw new Error('Icon geometry preparation failed.');
      preparation++;
    },
    frame: (): IconFrame => {
      if (!owner || !descriptor)
        throw new Error('Icon output has not been prepared.');
      let views = 0;
      if (
        header?.buffer !== core.memory.buffer ||
        header.byteOffset !== descriptor
      ) {
        header = new Uint32Array(
          core.memory.buffer,
          descriptor,
          L.ICON_FRAME_SIZE
        );
        views++;
      }
      const data = header;
      const capacity = data[L.ICON_CAPACITY],
        cornerPointer = data[L.ICON_CORNERS],
        indexPointer = data[L.ICON_INDICES];
      if (
        memory !== core.memory.buffer ||
        previousCapacity !== capacity ||
        previousCorners !== cornerPointer ||
        previousIndices !== indexPointer
      ) {
        memory = core.memory.buffer;
        corners = new Float32Array(memory, cornerPointer, capacity * 16);
        indices = new Uint32Array(memory, indexPointer, capacity * 6);
        paint = new Float32Array(memory, data[L.ICON_PAINT], capacity * 40);
        batches = new Uint32Array(memory, data[L.ICON_BATCHES], capacity * 3);
        cornerRanges = new Uint32Array(
          memory,
          data[L.ICON_CORNER_RANGES],
          capacity * 2
        );
        paintRanges = new Uint32Array(
          memory,
          data[L.ICON_PAINT_RANGES],
          capacity * 2
        );
        orderRanges = new Uint32Array(
          memory,
          data[L.ICON_ORDER_RANGES],
          capacity * 2
        );
        previousCapacity = capacity;
        previousCorners = cornerPointer;
        previousIndices = indexPointer;
        views += 7;
      }
      core.meter?.iconWork(
        data[L.ICON_COMPUTED_QUADS],
        Number(!!data[L.ICON_SORTED]),
        views
      );
      return {
        preparation,
        generation: data[L.ICON_GENERATION],
        capacity,
        cornerExtent: data[L.ICON_CORNER_EXTENT],
        transparentCount: data[L.ICON_TRANSPARENT_COUNT],
        corners,
        paint,
        indices,
        batches,
        batchCount: data[L.ICON_BATCH_COUNT],
        indexCount: data[L.ICON_INDEX_COUNT],
        orderChanged: !!data[L.ICON_ORDER_CHANGED],
        orderRangeCount: data[L.ICON_ORDER_RANGE_COUNT],
        orderRanges,
        cornerRanges,
        cornerRangeCount: data[L.ICON_CORNER_RANGE_COUNT],
        paintRanges,
        paintRangeCount: data[L.ICON_PAINT_RANGE_COUNT],
        scannedSlots: data[L.ICON_SCANNED_SLOTS],
        computedQuads: data[L.ICON_COMPUTED_QUADS],
        sorted: !!data[L.ICON_SORTED],
      };
    },
    dispose: (): void => {
      if (owner) core.api.gm_icons_destroy(owner);
      owner = 0;
    },
  };
};
