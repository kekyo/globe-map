// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Finds the first frame matching at least 90% of the final patch's distinct edges.
 * @param frames Bottom-up RGBA patches at one fixed camera, ending with settled cartography.
 * @param width Patch width in pixels. @returns Milliseconds after layer addition, or undefined for a flat reference. */
export const firstMvtDetail = (
  frames: readonly { ms: number; pixels: Uint8Array }[],
  width: number
) => {
  const reference = frames.at(-1)?.pixels;
  if (!reference) return undefined;
  const difference = (a: Uint8Array, i: number, b: Uint8Array, j: number) =>
    Math.max(
      Math.abs(a[i] - b[j]),
      Math.abs(a[i + 1] - b[j + 1]),
      Math.abs(a[i + 2] - b[j + 2])
    );
  const pairs: [number, number][] = [];
  for (let i = 0; i < reference.length; i += 4) {
    if ((i / 4) % width && difference(reference, i, reference, i - 4) >= 24)
      pairs.push([i, i - 4]);
    if (
      i >= 4 * width &&
      difference(reference, i, reference, i - 4 * width) >= 24
    )
      pairs.push([i, i - 4 * width]);
  }
  if (!pairs.length) return undefined;
  return frames.find(({ pixels }) => {
    let matching = 0;
    for (const [i, j] of pairs)
      if (
        difference(pixels, i, reference, i) <= 8 &&
        difference(pixels, j, reference, j) <= 8
      )
        matching++;
    return matching >= 0.9 * pairs.length;
  })?.ms;
};
