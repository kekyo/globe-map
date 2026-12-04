// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { MvtLabelPlacement } from './mvt-cartography.ts';

/** Drawing-buffer pixels covered by one MVT sprite, in WebGL coordinates. */
export interface LabelOwnerRect {
  readonly x: number;
  readonly y: number;
  readonly right: number;
  readonly top: number;
  readonly footprintId: string | undefined;
}

/** Groups placements whose covered pixels can share one building-exclusion mask.
 * @param labels Accepted glyphs in blend order. @param width Drawing-buffer width.
 * @param height Drawing-buffer height. @param sx Horizontal CSS-to-buffer ratio.
 * @param sy Vertical CSS-to-buffer ratio. @returns Exclusive ends and owned rectangles. */
export const labelOwnerBatches = (
  labels: readonly MvtLabelPlacement[],
  width: number,
  height: number,
  sx: number,
  sy: number
) => {
  const batches: { end: number; owners: LabelOwnerRect[] }[] = [];
  let owners: LabelOwnerRect[] = [];
  const cells = new Map<number, LabelOwnerRect[]>();
  const columns = Math.ceil(width / 64);
  for (const [index, label] of labels.entries()) {
    const xs = label.corners.map((p) => p.x * sx),
      ys = label.corners.map((p) => height - p.y * sy);
    const rect = {
      x: Math.max(0, Math.floor(Math.min(...xs))),
      right: Math.min(width, Math.ceil(Math.max(...xs))),
      y: Math.max(0, Math.floor(Math.min(...ys))),
      top: Math.min(height, Math.ceil(Math.max(...ys))),
      footprintId: label.footprintId,
    };
    if (rect.x >= rect.right || rect.y >= rect.top) continue;
    const keys: number[] = [];
    let overlap = false;
    // Collision layout usually separates these rectangles. Outward rounding for
    // multisampling, or a large marker, can give two sprites a common pixel.
    for (let y = rect.y >> 6; y <= (rect.top - 1) >> 6; y++)
      for (let x = rect.x >> 6; x <= (rect.right - 1) >> 6; x++) {
        const key = y * columns + x;
        keys.push(key);
        overlap ||=
          cells
            .get(key)
            ?.some(
              (other) =>
                other.footprintId !== rect.footprintId &&
                other.x < rect.right &&
                other.right > rect.x &&
                other.y < rect.top &&
                other.top > rect.y
            ) ?? false;
      }
    if (overlap) {
      batches.push({ end: index, owners });
      cells.clear();
      owners = [];
    }
    if (rect.footprintId !== undefined) owners.push(rect);
    for (const key of keys) {
      const bucket = cells.get(key);
      if (bucket) bucket.push(rect);
      else cells.set(key, [rect]);
    }
  }
  batches.push({ end: labels.length, owners });
  return batches;
};

/** Maintains a screen-space integer texture. Zero keeps all solids at that pixel.
 * @param gl View context. @returns Mask writer and context-generation cleanup. */
export const createLabelOwnerMask = (gl: WebGL2RenderingContext) => {
  let texture: WebGLTexture | null = null,
    framebuffer: WebGLFramebuffer | null = null;
  let width = 0,
    height = 0;
  const value = new Uint32Array(4);
  const dispose = () => {
    gl.deleteTexture(texture);
    gl.deleteFramebuffer(framebuffer);
    texture = framebuffer = null;
  };
  return {
    dispose,
    write: (
      rects: readonly (LabelOwnerRect & { code: number })[],
      bindScene: () => void
    ) => {
      try {
        if (
          !texture ||
          width !== gl.drawingBufferWidth ||
          height !== gl.drawingBufferHeight
        ) {
          dispose();
          width = gl.drawingBufferWidth;
          height = gl.drawingBufferHeight;
          texture = gl.createTexture();
          framebuffer = gl.createFramebuffer();
          if (!texture || !framebuffer)
            throw new Error('Label owner mask allocation failed.');
          gl.activeTexture(gl.TEXTURE3);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32UI, width, height);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
          gl.framebufferTexture2D(
            gl.FRAMEBUFFER,
            gl.COLOR_ATTACHMENT0,
            gl.TEXTURE_2D,
            texture,
            0
          );
          if (
            gl.checkFramebufferStatus(gl.FRAMEBUFFER) !==
            gl.FRAMEBUFFER_COMPLETE
          )
            throw new Error('Incomplete label owner framebuffer.');
        } else gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.colorMask(true, true, true, true);
        gl.disable(gl.SCISSOR_TEST);
        value[0] = 0;
        gl.clearBufferuiv(gl.COLOR, 0, value);
        gl.enable(gl.SCISSOR_TEST);
        for (const r of rects) {
          gl.scissor(r.x, r.y, r.right - r.x, r.top - r.y);
          value[0] = r.code;
          gl.clearBufferuiv(gl.COLOR, 0, value);
        }
        return texture;
      } catch (error) {
        dispose();
        throw error;
      } finally {
        gl.disable(gl.SCISSOR_TEST);
        gl.activeTexture(gl.TEXTURE0);
        bindScene();
      }
    },
  };
};
