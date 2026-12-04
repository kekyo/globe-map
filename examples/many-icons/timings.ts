// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

const percentile = (values: number[], q: number) =>
  values.length
    ? values.sort((a, b) => a - b)[Math.ceil(q * values.length) - 1]
    : null;

export const createTimings = (start: number) => {
  let since = start,
    previousFrame: number | undefined,
    frames = 0;
  const intervals: number[] = [],
    prepare: number[] = [],
    api: number[] = [];
  const beginWindow = (time: number) => {
    intervals.length = 0;
    prepare.length = 0;
    api.length = 0;
    frames = 0;
    since = time;
  };
  return {
    reset: (time: number) => {
      previousFrame = undefined;
      beginWindow(time);
    },
    frame: (time: number) => {
      if (previousFrame !== undefined) intervals.push(time - previousFrame);
      previousFrame = time;
      frames++;
    },
    update: (prepareMs: number, apiMs: number) => {
      prepare.push(prepareMs);
      api.push(apiMs);
    },
    sample: (time: number) => {
      const elapsed = (time - since) / 1000;
      if (elapsed < 1) return undefined;
      const result = {
        elapsed,
        frames,
        updates: api.length,
        windowEndMs: time,
        prepareMedianMs: percentile(prepare, 0.5),
        apiMedianMs: percentile(api, 0.5),
        frameP95Ms: percentile(intervals, 0.95),
      };
      // A slow frame can start in one reporting window and finish in the next.
      beginWindow(time);
      return result;
    },
  };
};
