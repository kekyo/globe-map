// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RADIUS } from './camera.ts';
import type { DrawFrame } from './draw-frame.ts';

/** Sampled directional depth map for the current frame. */
export interface ExtrusionShadowMap {
  /** Camera-relative world metres to normalized light-space coordinates. */
  readonly matrix: Float32Array<ArrayBuffer>;
  /** Depth of the nearest extrusion seen from the light. */
  readonly texture: WebGLTexture;
  /** World-space diagonal of a filtered texel on the light's projection plane, in metres. */
  readonly texelDiagonal: number;
  /** Fraction of occluded direct light to remove. */
  readonly strength: number;
}

/** Bounds of one mesh at its original height, with per-axis travel for a unit scale change.
 * @param data Interleaved split positions and relative heights.
 * @returns World-space centre, half extents and maximum displacement on each axis. */
export const extrusionShadowBounds = (data: Float32Array) => {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  const travel = [0, 0, 0];
  for (let i = 0; i < data.length; i += 8) {
    for (let j = 0; j < 3; j++) {
      const p = data[i + j] + data[i + j + 3];
      min[j] = Math.min(min[j], p);
      max[j] = Math.max(max[j], p);
      travel[j] = Math.max(travel[j], Math.abs(data[i + j] * data[i + 7]));
    }
  }
  return {
    center: min.map((v, i) => (v + max[i]) / 2),
    half: min.map((v, i) => (max[i] - v) / 2),
    travel,
  };
};

/** Prepared geometry that can occlude light, including its current height multipliers. */
export interface ShadowCaster {
  /** Visits one conservative world-space box per resident mesh.
   * @param visit Receives the mesh bounds and largest absolute change from unit scale. */
  readonly visitShadowBounds: (
    visit: (
      box: ReturnType<typeof extrusionShadowBounds>,
      scaleDelta: number
    ) => void
  ) => void;
  /** Draws the same roof and wall triangles used for display.
   * @param frame Prepared camera. @param matrix Camera-relative shadow projection. */
  readonly renderShadow: (
    frame: DrawFrame,
    matrix: Float32Array<ArrayBuffer>
  ) => void;
}

const dot = (a: readonly number[], b: ArrayLike<number>, start = 0) =>
  a[0] * b[start] + a[1] * b[start + 1] + a[2] * b[start + 2];

const shadowProjection = (
  frame: DrawFrame,
  casters: readonly ShadowCaster[],
  minimumHeight: number,
  size: number
) => {
  const [x, y, z] = frame.values(29, 3);
  const horizontal = Math.hypot(x, y);
  const right =
    horizontal > 0 ? [-y / horizontal, x / horizontal, 0] : [1, 0, 0];
  const axes = [
    right,
    [-z * right[1], z * right[0], x * right[1] - y * right[0]],
    [-x, -y, -z],
  ];
  const eyeLow = frame.values(38, 3);
  const eye = Array.from(frame.values(35, 3), (v, i) => v + eyeLow[i]);
  const basis = frame.values(9, 9),
    [tx, ty] = frame.values(18, 2);
  const altitude = frame.values(23, 1)[0];
  // Fit the visible receiver footprint as well as the casters. A distant part
  // of a world-wide source must not consume the resolution of a street view.
  const center = frame.values(24, 3);
  // The lowest possible terrain can be well below the reference sphere.
  // Use its radius when intersecting the farthest viewport ray.
  const c =
    (altitude - minimumHeight) * (2 * RADIUS + altitude + minimumHeight);
  const b = -center[2] + ty * center[1];
  const disc = b * b - c * (1 + tx * tx + ty * ty);
  const far = disc > 0 && b > 0 ? c / (b + Math.sqrt(disc)) : Math.sqrt(c);
  const view = axes.map((axis) => {
    const middle = -far * dot(axis, basis, 6);
    const radius =
      far *
      (tx * Math.abs(dot(axis, basis, 0)) + ty * Math.abs(dot(axis, basis, 3)));
    return [Math.min(0, middle - radius), Math.max(0, middle + radius)];
  });
  const low = [Infinity, Infinity, Infinity],
    high = [-Infinity, -Infinity, -Infinity];
  for (const caster of casters)
    caster.visitShadowBounds((box, delta) => {
      const relative = box.center.map((v, i) => v - eye[i]);
      const half = box.half.map((v, i) => v + box.travel[i] * delta);
      const spans = axes.map((axis, i) => {
        const mid = dot(axis, relative);
        const width =
          Math.abs(axis[0]) * half[0] +
          Math.abs(axis[1]) * half[1] +
          Math.abs(axis[2]) * half[2];
        return i === 2
          ? [mid - width, mid + width]
          : [
              Math.max(mid - width, view[i][0]),
              Math.min(mid + width, view[i][1]),
            ];
      });
      if (spans.some(([min, max]) => min > max)) return;
      for (let i = 0; i < 3; i++) {
        low[i] = Math.min(low[i], spans[i][0]);
        high[i] = Math.max(high[i], spans[i][1]);
      }
    });
  if (low[0] === Infinity) return;
  const matrix = new Float32Array(16);
  let diagonalSquared = 0;
  for (let i = 0; i < 3; i++) {
    // Leave clear texels for filtering at the boundary. A collapsed mesh
    // still needs a finite depth interval.
    const pad = (Math.max(1, high[i] - low[i]) * 2) / size;
    const span = high[i] - low[i] + 2 * pad;
    if (i < 2) diagonalSquared += span * span;
    for (let j = 0; j < 3; j++) matrix[4 * j + i] = axes[i][j] / span;
    matrix[12 + i] = (pad - low[i]) / span;
  }
  matrix[15] = 1;
  return { matrix, texelDiagonal: Math.sqrt(diagonalSquared) / size };
};

/** Owns one depth-only pass shared by all visible extrusion layers.
 * @param gl Map context. @returns Per-frame evaluation and context-generation cleanup. */
export const createExtrusionShadows = (gl: WebGL2RenderingContext) => {
  let framebuffer: WebGLFramebuffer | null = null,
    texture: WebGLTexture | null = null;
  let allocatedSize = 0;
  const release = () => {
    if (framebuffer) gl.deleteFramebuffer(framebuffer);
    if (texture) gl.deleteTexture(texture);
    framebuffer = texture = null;
    allocatedSize = 0;
  };
  return {
    release,
    render: (
      frame: DrawFrame,
      strength: number,
      casters: readonly ShadowCaster[],
      minimumHeight: number,
      size: number
    ): DrawFrame => {
      const projection = casters.length
        ? shadowProjection(frame, casters, minimumHeight, size)
        : undefined;
      if (!projection) {
        release();
        return frame;
      }
      try {
        if (framebuffer && size !== allocatedSize) release();
        if (!framebuffer) {
          framebuffer = gl.createFramebuffer();
          texture = gl.createTexture();
          if (!framebuffer || !texture)
            throw new Error('Shadow map allocation failed.');
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texParameteri(
            gl.TEXTURE_2D,
            gl.TEXTURE_COMPARE_MODE,
            gl.COMPARE_REF_TO_TEXTURE
          );
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
          gl.bindTexture(gl.TEXTURE_2D, null);
          gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
          gl.framebufferTexture2D(
            gl.FRAMEBUFFER,
            gl.DEPTH_ATTACHMENT,
            gl.TEXTURE_2D,
            texture,
            0
          );
          gl.drawBuffers([gl.NONE]);
          gl.readBuffer(gl.NONE);
          if (
            gl.checkFramebufferStatus(gl.FRAMEBUFFER) !==
            gl.FRAMEBUFFER_COMPLETE
          )
            throw new Error('Incomplete extrusion shadow framebuffer.');
          allocatedSize = size;
        } else gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.viewport(0, 0, size, size);
        gl.disable(gl.SCISSOR_TEST);
        gl.disable(gl.CULL_FACE);
        gl.disable(gl.BLEND);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        gl.depthMask(true);
        gl.clearDepth(1);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(1.5, 4);
        for (const caster of casters)
          caster.renderShadow(frame, projection.matrix);
        return {
          ...frame,
          shadows: { ...projection, texture: texture!, strength },
        };
      } catch (error) {
        release();
        throw error;
      } finally {
        gl.disable(gl.POLYGON_OFFSET_FILL);
        gl.bindVertexArray(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
    },
  };
};
