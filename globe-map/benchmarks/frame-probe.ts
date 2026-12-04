// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Callback submitted by the globe to its animation-frame scheduler. */
type DrawFrame = (timestamp: number) => void;

/**
 * Controls one globe's frames without changing its rendering implementation.
 * @param now Monotonic clock, injectable for interval tests.
 * @returns Scheduler adapters and methods for preparation and measured replay.
 * @remarks Install request/cancel only in the isolated benchmark page. The cached
 * callback permits fixed-camera redraws without forcing camera or tile selection.
 */
export const createFrameProbe = (now: () => number) => {
  const pending = new Map<number, DrawFrame>();
  let nextId = 1;
  let previous: DrawFrame | undefined;
  const take = (): DrawFrame | undefined => {
    if (pending.size > 1) throw new Error('Multiple globe frames are pending.');
    const entry = pending.entries().next().value;
    if (!entry) return undefined;
    pending.delete(entry[0]);
    previous = entry[1];
    return previous;
  };
  return {
    /** @param callback Frame to schedule. @returns Cancellable identifier. */
    request: (callback: DrawFrame): number => {
      const id = nextId++;
      pending.set(id, callback);
      return id;
    },
    /** @param id Scheduled callback to remove. */
    cancel: (id: number): void => {
      pending.delete(id);
    },
    /** @param timestamp Browser frame time. @returns Whether a pending frame ran. */
    flush: (timestamp: number): boolean => {
      const callback = take();
      if (!callback) return false;
      callback(timestamp);
      return true;
    },
    /** @param timestamp Browser frame time. @param update Camera update to include.
     * @returns CPU milliseconds through completion of the globe callback. */
    measure: (timestamp: number, update: () => void): number => {
      const started = now();
      update();
      const callback = take() ?? previous;
      if (!callback) throw new Error('No globe frame has been prepared.');
      callback(timestamp);
      return now() - started;
    },
  };
};
