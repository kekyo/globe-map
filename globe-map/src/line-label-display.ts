// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Camera } from './camera.ts';
import type { DrawFrame } from './draw-frame.ts';
import type { IconImages } from './icon-images.ts';
import type { LineLabel, IconStyle } from './icon-types.ts';
import type { createLineLabelPaths } from './line-label-path.ts';
import { resolveLabelLayout } from './label-layout.ts';
import { layoutLineLabel } from './line-label-layout.ts';
import type { Meter } from './measurement.ts';
import { createProgram } from './renderer.ts';

const vertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
layout(location=1) in vec2 imagePixel;
uniform vec2 viewport;
out vec2 pixel;
out float inverseDepth;
void main() {
  gl_Position = vec4(position.xy / viewport * vec2(2.,-2.) + vec2(-1.,1.),0.,1.);
  inverseDepth=position.z;
  pixel=imagePixel;
}`;
const fragment = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform vec2 texelSize;
uniform float nearPlane;
uniform vec4 tint;
uniform vec4 halo;
uniform float opacity;
in vec2 pixel;
in float inverseDepth;
out vec4 color;
void main() {
  vec4 rgba=texture(picture,pixel*texelSize);
  if (halo.a >= 0.) {
    float body=rgba.r*tint.a, outline=(rgba.a-rgba.r)*halo.a;
    color=vec4(tint.rgb*body+halo.rgb*outline,body+outline)*opacity;
  } else color=rgba*vec4(tint.rgb*tint.a,tint.a)*opacity;
  gl_FragDepth=nearPlane*inverseDepth*(1.+2./8388608.);
}`;

const createGpu = (gl: WebGL2RenderingContext, meter: Meter | undefined) => {
  const program = createProgram(gl, vertex, fragment);
  const vao = gl.createVertexArray(),
    buffer = gl.createBuffer();
  if (!vao || !buffer) {
    gl.deleteVertexArray(vao);
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    throw new Error('Line label GPU allocation failed.');
  }
  meter?.resource(3);
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
  gl.bindVertexArray(null);
  const location = (name: string) => gl.getUniformLocation(program, name);
  return {
    program,
    vao,
    buffer,
    viewport: location('viewport'),
    near: location('nearPlane'),
    tint: location('tint'),
    halo: location('halo'),
    opacity: location('opacity'),
    texel: location('texelSize'),
    dispose: () => {
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      meter?.resource(-3);
    },
  };
};

/** Retains registered paths and atlas references for one icon layer's ground labels.
 * @param gl Layer's map context. @param images Map atlas. @param paths Dataset paths. @param meter Optional recorder.
 * @returns Atomic replacement, per-frame placement, drawing and lifetime operations. */
export const createLineLabelDisplay = (
  gl: WebGL2RenderingContext,
  images: IconImages,
  paths: ReturnType<typeof createLineLabelPaths>,
  meter: Meter | undefined
) => {
  type Retained = LineLabel & { sourcePath: LineLabel['path'] };
  let labels: Retained[] = [];
  let placements: {
    path: LineLabel['path'];
    image: LineLabel['image'];
    id: string | number;
    start: number;
    page: number;
    strip: ReturnType<typeof layoutLineLabel>;
  }[] = [];
  let gpu: ReturnType<typeof createGpu> | undefined;
  let vertices = new Float32Array(0);
  const batches: { page: number; start: number; count: number }[] = [];
  const lose = () => {
    gpu?.dispose();
    gpu = undefined;
  };
  return {
    placements: () => placements,
    set: (input: readonly LineLabel[]) => {
      if (!Array.isArray(input)) throw new TypeError('Expected line labels.');
      const next = input.map((item: LineLabel) => {
        if (
          !item ||
          ![item.width, item.height].every((n) => Number.isFinite(n) && n > 0)
        )
          throw new RangeError('Invalid line label dimensions or path.');
        images.validate(item.image);
        return {
          ...resolveLabelLayout(item, 'visible'),
          id: item.id ?? item.image.id,
          path: item.path,
          image: item.image,
          width: item.width,
          height: item.height,
        };
      });
      const retained: Retained[] = [];
      try {
        for (const label of next) {
          const path = paths.retain(label.path);
          try {
            images.retain(label.image);
          } catch (error) {
            path.release();
            throw error;
          }
          retained.push({ ...label, path, sourcePath: label.path });
        }
      } catch (error) {
        for (const label of retained) {
          label.path.release();
          images.release(label.image);
        }
        throw error;
      }
      for (const label of labels) {
        label.path.release();
        images.release(label.image);
      }
      labels = retained;
      placements = [];
      if (!labels.length) {
        vertices = new Float32Array(0);
        batches.length = 0;
        lose();
      }
    },
    prepare: (camera: Camera) => {
      placements = [];
      batches.length = 0;
      if (!labels.length) return;
      const { width, height } = camera.viewport();
      const focus = camera.unproject({ x: width / 2, y: height / 2 });
      const values: number[] = [];
      for (const label of labels) {
        const strip = layoutLineLabel(camera, label, focus);
        if (!strip.length) continue;

        const [page, x, y, width, height] = images.placement(label.image);
        placements.push({
          id: label.id!,
          start: values.length / 5,
          page,
          path: label.sourcePath,
          image: label.image,
          strip,
        });
        let batch = batches.at(-1);
        if (!batch || batch.page !== page) {
          batch = { page, start: values.length / 5, count: 0 };
          batches.push(batch);
        }
        // Two triangles share the mitered edge at each bend. Adjacent strips
        // can share a draw call while retaining original label order.
        for (let i = 0; i < strip.length / 5 - 2; i += 2) {
          for (const corner of [i, i + 1, i + 2, i + 2, i + 1, i + 3]) {
            const j = corner * 5;
            values.push(
              strip[j],
              strip[j + 1],
              strip[j + 2],
              x + 0.5 + strip[j + 3] * (width - 1),
              y + 0.5 + strip[j + 4] * (height - 1)
            );
          }
          batch.count += 6;
        }
      }
      vertices = Float32Array.from(values);
    },
    render: (
      draw: DrawFrame,
      tint: IconStyle['color'],
      opacity: number,
      halo: IconStyle['color'] | null,
      terrain: boolean,
      hidden: ReadonlySet<object> | undefined
    ) => {
      if (!batches.length) return;
      gpu ??= createGpu(gl, meter);
      gl.useProgram(gpu.program);
      gl.bindVertexArray(gpu.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
      meter?.upload('full', vertices.byteLength);
      gl.uniform2fv(gpu.viewport, draw.values(27, 2));
      gl.uniform1f(gpu.near, draw.values(22, 1)[0]);
      gl.uniform4f(gpu.tint, ...tint);
      gl.uniform4f(gpu.halo, ...(halo ?? ([0, 0, 0, -1] as const)));
      gl.uniform1f(gpu.opacity, opacity);
      if (terrain) {
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.GEQUAL);
      } else gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (hidden?.size) {
        for (const item of placements)
          if (!hidden.has(item)) {
            images.bindPage(item.page, gpu.texel);
            gl.drawArrays(
              gl.TRIANGLES,
              item.start,
              (item.strip.length / 10 - 1) * 6
            );
            meter?.iconDraw();
          }
      } else
        for (const batch of batches) {
          images.bindPage(batch.page, gpu.texel);
          gl.drawArrays(gl.TRIANGLES, batch.start, batch.count);
          meter?.iconDraw();
        }
      gl.bindVertexArray(null);
    },
    lose,
    dispose: () => {
      lose();
      for (const label of labels) {
        label.path.release();
        images.release(label.image);
      }
      labels = [];
      placements = [];
      batches.length = 0;
      vertices = new Float32Array(0);
    },
  };
};
