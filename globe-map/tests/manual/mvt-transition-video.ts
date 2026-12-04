// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { decodeVideoFrames } from '../interpolation-ui-video.ts';

/** Mean absolute channel difference between two equally sized RGB samples.
 * @param a One sampled image. @param b Comparison image. @returns Mean on the 0 to 255 scale. */
export const mvtFrameDifference = (a: Buffer, b: Buffer) =>
  a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;

const ground = (frame: Buffer) => {
  let exposed = 0;
  for (let i = 0; i < frame.length; i += 3)
    if (frame[i] > 190 && frame[i + 1] < 95 && frame[i + 2] > 180) exposed++;
  return (exposed * 3) / frame.length;
};

/** Check one uninterrupted live city move. The initial and final maps are held
 * for several samples. Magenta ground is allowed only before the first settles.
 * @param frames RGB samples in recording order. @returns The endpoints and motion statistics. */
export const inspectMvtFrames = (frames: readonly Buffer[]) => {
  const diff = mvtFrameDifference;
  const final = frames.at(-1);
  if (!final || !frames.slice(-3).every((f) => diff(f, final) < 2))
    throw new Error('Missing stable destination');
  let start = -1;
  for (let j = frames.length - 2; j >= 3; --j) {
    const f = frames[j];
    if (
      !ground(f) &&
      diff(f, final) > 9 &&
      diff(f, frames[j + 1]) > 8 &&
      // A WebM key frame can shift the sampled colour by several levels.
      frames.slice(j - 3, j).every((prev) => diff(prev, f) < 4)
    ) {
      start = j;
      break;
    }
  }
  if (start < 0) throw new Error('Missing stable starting map');
  const initial = frames[start];
  let intermediate = 0;
  for (const frame of frames.slice(start + 1)) {
    if (ground(frame) > 0) throw new Error('Exposed ground while moving');
    if (diff(initial, frame) < 2)
      throw new Error('Viewport returned to the start');
    if (diff(frame, final) > 3) intermediate++;
  }
  if (!intermediate) throw new Error('Missing intermediate motion');
  return { initial, final, intermediate, start, frames: frames.length };
};

/** Read a separate MCP video run. Resampling removes small encoding noise.
 * @param file WebM recording of one city transition. @returns Checked endpoints and motion statistics. */
export const inspectMvtVideo = async (file: string) => {
  const frames: Buffer[] = [];
  await decodeVideoFrames(file, 'scale=80:60:flags=area', 80 * 60 * 3, (f) =>
    frames.push(Buffer.from(f))
  );
  return inspectMvtFrames(frames);
};
