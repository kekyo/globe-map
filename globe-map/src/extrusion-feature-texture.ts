// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Meter } from './measurement.ts';
import type { VectorId } from './vector-types.ts';

/** Packs a solid's dense index for height scaling and label depth tests.
 * @param gl WebGL2 context supplying the attribute type.
 * @param faces Source feature indices in triangle order.
 * @param featureId Original identity of each source feature.
 * @param slots Dense index for each solid in the part.
 * @returns Three equal indices per triangle and their unsigned WebGL type. */
export const createExtrusionFeatureIndices = (
  gl: WebGL2RenderingContext,
  faces: ArrayLike<number>,
  featureId: (index: number) => VectorId,
  slots: ReadonlyMap<VectorId, number>
) => {
  const indices =
    slots.size <= 256
      ? new Uint8Array(faces.length * 3)
      : slots.size <= 65536
        ? new Uint16Array(faces.length * 3)
        : new Uint32Array(faces.length * 3);
  // Adjacent triangles often share one footprint. Resolve its ID once per run.
  for (let first = 0; first < faces.length;) {
    const feature = faces[first];
    let end = first + 1;
    while (end < faces.length && faces[end] === feature) end++;
    indices.fill(slots.get(featureId(feature))!, 3 * first, 3 * end);
    first = end;
  }
  const type =
    indices.BYTES_PER_ELEMENT === 1
      ? gl.UNSIGNED_BYTE
      : indices.BYTES_PER_ELEMENT === 2
        ? gl.UNSIGNED_SHORT
        : gl.UNSIGNED_INT;
  return { indices, type };
};

/** Allocates per-feature scales only for a part containing the requested solid.
 * @param gl WebGL2 context. @param faces Source feature indices in triangle order.
 * @param featureId Looks up an original identity by its source index.
 * @param slots Dense GPU index for each solid feature in source order.
 * @param bindPositions Attaches the part's existing position buffer to the bound VAO.
 * @param meter Optional map measurement.
 * @returns Editable scale table and its VAO. */
export const createExtrusionFeatureTexture = (
  gl: WebGL2RenderingContext,
  faces: ArrayLike<number>,
  featureId: (index: number) => VectorId,
  slots: ReadonlyMap<VectorId, number>,
  bindPositions: () => void,
  meter: Meter | undefined
) => {
  // Each immutable triangle keeps its slot through elevation updates. The changing
  // table contains one four-byte scalar per feature.
  const { indices: attribute, type } = createExtrusionFeatureIndices(
    gl,
    faces,
    featureId,
    slots
  );
  const width = Math.min(
    slots.size,
    gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
  );
  const height = Math.ceil(slots.size / width);
  const values = new Float32Array(width * height).fill(1);
  const assigned = new Set<number>();
  const dirty = new Uint8Array(slots.size).fill(1);
  const texture = gl.createTexture(),
    vao = gl.createVertexArray(),
    indices = gl.createBuffer();
  const dispose = () => {
    gl.deleteVertexArray(vao);
    gl.deleteBuffer(indices);
    gl.deleteTexture(texture);
  };
  try {
    if (!texture || !vao || !indices)
      throw new Error('Feature height buffer allocation failed.');
    gl.bindVertexArray(vao);
    bindPositions();
    gl.bindBuffer(gl.ARRAY_BUFFER, indices);
    gl.bufferData(gl.ARRAY_BUFFER, attribute, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribIPointer(4, 1, type, 0, 0);
    meter?.upload('full', attribute.byteLength);
    meter?.work('extrusion.featureIndexBytes', attribute.byteLength);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, width, height);
  } catch (error) {
    dispose();
    throw error;
  } finally {
    gl.bindVertexArray(null);
  }
  let low = 0,
    high = slots.size - 1;
  return {
    vao,
    texture,
    width,
    dispose,
    active: () => assigned.size > 0,
    set: (id: VectorId, value: number | undefined) => {
      const slot = slots.get(id);
      if (slot === undefined) return;
      if (value === undefined) assigned.delete(slot);
      else assigned.add(slot);
      const next = Math.fround(value ?? 1);
      if (values[slot] === next) return;
      values[slot] = next;
      dirty[slot] = 1;
      low = Math.min(low, slot);
      high = Math.max(high, slot);
    },
    flush: () => {
      if (low > high) return;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      let start = low;
      while (start <= high) {
        if (!dirty[start]) {
          start++;
          continue;
        }
        const x = start % width,
          limit = Math.min(start + width - x, high + 1);
        let end = start + 1;
        while (end < limit && dirty[end]) end++;
        const length = end - start;
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          x,
          Math.floor(start / width),
          length,
          1,
          gl.RED,
          gl.FLOAT,
          values.subarray(start, start + length)
        );
        meter?.upload('texture', length * 4);
        meter?.work('extrusion.featureScaleBytes', length * 4);
        dirty.fill(0, start, end);
        start = end;
      }
      low = slots.size;
      high = -1;
    },
  };
};
