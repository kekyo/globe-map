// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core';

/** Coordinates immutable notification phases and generation invalidation.
 * @param core Shared heap. @param clock Map timeline. @returns Notification scope and revision checks. */
export const createPublication = (core: CoordinateCore, clock: number) => {
  let depth = 0,
    revision = 0,
    structure = 0,
    epoch = 0,
    disposed = false;
  return {
    revision: () => revision,
    invalidate: (structural: boolean): void => {
      revision++;
      if (structural) structure++;
    },
    current: () => !disposed && (!depth || epoch === structure),
    publish: (operation: () => void): void => {
      if (disposed) return;
      if (!depth) {
        epoch = structure;
        core.api.gm_clock_publish(clock, 1);
      }
      depth++;
      try {
        operation();
      } finally {
        depth--;
        if (!depth && !disposed) core.api.gm_clock_publish(clock, 0);
      }
    },
    dispose: (): void => {
      disposed = true;
    },
  };
};

/** Map-wide publication controller; its lifetime bounds the borrowed native clock. */
export type Publication = ReturnType<typeof createPublication>;
