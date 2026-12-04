// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Reads the requested CSS-pixel positions from one WebGL frame, in input order.
 * @param canvas Rendered canvas with its existing WebGL2 context.
 * @param points Positions relative to the canvas's top-left corner.
 * @returns RGBA samples, with transparent black outside the drawing buffer. */
export const sampleCanvasPixels = (
  canvas: HTMLCanvasElement,
  points: readonly (readonly [number, number])[]
): number[][] => {
  const { width, height, clientWidth, clientHeight } = canvas;
  let left = width,
    right = -1,
    bottom = height,
    top = -1;
  const coordinates = points.map(([x, y]) => {
    const column = Math.round((x * width) / clientWidth);
    const row = Math.round(((clientHeight - y - 1) * height) / clientHeight);
    if (column >= 0 && column < width && row >= 0 && row < height) {
      left = Math.min(left, column);
      right = Math.max(right, column);
      bottom = Math.min(bottom, row);
      top = Math.max(top, row);
    }
    return [column, row] as const;
  });
  if (right < left) return points.map(() => [0, 0, 0, 0]);

  // Each readPixels can synchronize with the GPU. Read the sample rectangle once.
  const columns = right - left + 1,
    rows = top - bottom + 1;
  const pixels = new Uint8Array(columns * rows * 4);
  const gl = canvas.getContext('webgl2')!;
  gl.readPixels(left, bottom, columns, rows, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return coordinates.map(([column, row]) => {
    if (!(column >= left && column <= right && row >= bottom && row <= top))
      return [0, 0, 0, 0];
    const offset = ((row - bottom) * columns + column - left) * 4;
    return Array.from(pixels.subarray(offset, offset + 4));
  });
};
