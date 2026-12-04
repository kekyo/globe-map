// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Split submitted frames by CPU phase and integrate suspended paint time.
 * @param marks Ordered phase changes relative to the command, in milliseconds.
 * @returns One record per complete frame and the number and cost of canvas suspensions. */
export const summarizeMvtPhases = (
  marks: readonly { name: string; ms: number }[]
) => {
  const frames: Record<string, number>[] = [];
  let frame: Record<string, number> | undefined;
  let stage = '',
    began = 0,
    pauses = 0,
    pending = 0,
    peakCanvases = 0,
    suspendedMs = 0,
    last = 0;
  for (const { name, ms } of marks) {
    suspendedMs += (ms - last) * pending;
    last = ms;
    if (name === 'pause') {
      pauses++;
      peakCanvases = Math.max(peakCanvases, ++pending);
      continue;
    }
    if (name === 'resume') {
      pending--;
      continue;
    }
    // A new camera can supersede a frame before its render callback.
    if (name === 'camera') frame = { start: ms };
    else if (frame) {
      frame[stage] = (frame[stage] ?? 0) + ms - began;
      if (name === 'end') {
        frames.push(frame);
        frame = undefined;
      }
    }
    stage = name;
    began = ms;
  }
  return { frames, pauses, peakCanvases, suspendedMs };
};
