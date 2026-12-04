// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from './disposal.ts';
import type { CoordinateCore } from './core.ts';
import type { LineLabelPath } from './icon-types.ts';
import type { LngLat } from './types.ts';

/** Stores geographic label coordinates in a dataset's heap.
 * @param core Dataset heap. @returns Registration, display retention and cleanup. */
export const createLineLabelPaths = (core: CoordinateCore) => {
  const entries = new Map<LineLabelPath, () => LineLabelPath>();
  let disposed = false;
  return {
    create: (vertices: readonly LngLat[]): LineLabelPath => {
      if (disposed) throw new Error('Globe data has been disposed.');
      if (!Array.isArray(vertices) || vertices.length < 2)
        throw new RangeError('A label path requires at least two vertices.');
      const length = vertices.length;
      const coordinates = new Float64Array(2 * length);
      for (let i = 0; i < length; i++) {
        const { lng, lat } = vertices[i];
        if (
          !Number.isFinite(lng) ||
          !Number.isFinite(lat) ||
          Math.abs(lat) > 90
        )
          throw new RangeError('Invalid line label coordinate.');
        coordinates[i * 2] = (((lng % 360) + 540) % 360) - 180;
        coordinates[i * 2 + 1] = lat;
      }
      if (disposed) throw new Error('Globe data has been disposed.');
      const pointer = core.allocate(coordinates.byteLength);
      core.doubles(pointer, length * 2).set(coordinates);
      let references = 0;
      const retain = (): LineLabelPath => {
        references++;
        let live = true;
        const path: LineLabelPath = Object.freeze({
          length,
          at: (index: number) => {
            if (!live) throw new Error('Line label path has been disposed.');
            const i = index < 0 ? length + index : index;
            if (!Number.isInteger(i) || i < 0 || i >= length) return;
            const xy = core.doubles(pointer + i * 16, 2);
            return { lng: xy[0], lat: xy[1] };
          },
          ...releaseMethods(() => {
            if (!live) return;
            live = false;
            entries.delete(path);
            if (--references === 0) core.api.free(pointer);
          }),
        });
        return path;
      };
      const path = retain();
      entries.set(path, retain);
      return path;
    },
    retain: (path: LineLabelPath): LineLabelPath => {
      const keep = entries.get(path);
      if (!keep)
        throw new RangeError('Unknown or closed geographic label path.');
      return keep();
    },
    dispose: () => {
      disposed = true;
      for (const path of entries.keys()) path.release();
    },
  };
};
