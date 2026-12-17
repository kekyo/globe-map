// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  HeightGridFactory,
  HeightGridSamples,
  HeightGridPngEncoding,
} from './height-grid-factory-types.ts';

/** Reads the input heights of a square elevation tile before datum correction.
 * @param factory Height heap of the consuming dataset. @param bytes Original encoded tile.
 * @param size Interior tile edge. @param encoding Source format.
 * @param signal Cancels decompression when the view no longer needs the tile.
 * @returns A sample lease owned by the caller. */
export const decodeTerrainTile = async (
  factory: HeightGridFactory,
  bytes: Uint8Array,
  size: number,
  encoding: HeightGridPngEncoding | 'gsi-txt',
  signal: AbortSignal
): Promise<HeightGridSamples> => {
  signal.throwIfAborted();
  let began = performance.now();
  const pause = async () => {
    await new Promise<void>((done) => setTimeout(done, 0));
    signal.throwIfAborted();
    began = performance.now();
  };
  if (encoding === 'gsi-txt') {
    using job = factory.createTxt(size, size, bytes.length);
    job.write(bytes);
    while (!job.step(65536, 16384))
      if (performance.now() - began >= 5) await pause();
    return job.take();
  }
  using job = factory.createPng(size, size, bytes.length, encoding);
  job.write(bytes);
  while (!job.parse(65536)) if (performance.now() - began >= 5) await pause();
  const compressed = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      const chunk = job.readCompressed();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
  });
  const reader = compressed
    .pipeThrough(new DecompressionStream('deflate'), { signal })
    .getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      signal.throwIfAborted();
      job.beginChunk(value.length);
      for (let offset = 0; offset < value.length;) {
        offset += job.filter(value.subarray(offset), 65536, 16384);
        if (performance.now() - began >= 5) await pause();
      }
    }
    signal.throwIfAborted();
    job.finish();
    return job.take();
  } catch (error) {
    await reader.cancel(error);
    throw error;
  } finally {
    reader.releaseLock();
  }
};
