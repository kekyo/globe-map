// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { DrawFrame } from './draw-frame.ts';
import type { GlobeQuality } from './types';
import type { LightingFrame } from './lighting';
import {
  surfaceLighting,
  shadowSampling,
  createLightingUniforms,
  createShadowUniforms,
} from './lighting-shader.ts';
import type { createStars } from './stars';
import type { Meter } from './measurement';
import { completeDisposal } from './disposal.ts';

const vertex = `#version 300 es
precision highp float;
out vec2 screen;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  screen = p * 2.0 - 1.0;
  gl_Position = vec4(screen, 0.0, 1.0);
}`;

const fragment = `#version 300 es
precision highp float;
in vec2 screen;
out vec4 color;
uniform vec2 tangent;
uniform float altitude;
uniform vec3 sphereCenter;
uniform mat3 basis;
const float R = 6378137.0;
const float PI = 3.141592653589793;
${surfaceLighting}
${shadowSampling}
void main() {
  vec3 ray = normalize(vec3(screen * tangent, -1.0));
  float b = dot(sphereCenter, ray);
  float c = altitude * (2.0 * R + altitude);
  float disc = b * b - c;
  if (b <= 0.0 || disc < 0.0) {
    discard;
  }
  float t = c / (b + sqrt(disc));
  vec3 local = (ray * t - sphereCenter) / R;
  vec3 n = normalize(basis * local);
  float lat = asin(clamp(n.z, -1.0, 1.0));
  float lng = atan(n.y, n.x);
  vec2 grid = vec2(lng, lat) / (PI / 12.0);
  vec2 width = max(fwidth(grid), vec2(0.00001));
  vec2 distanceToLine = abs(fract(grid + 0.5) - 0.5) / width;
  float line = 1.0 - smoothstep(0.3, 1.3, min(distanceToLine.x, distanceToLine.y));
  vec3 ocean = vec3(0.055, 0.18, 0.24);
  vec3 ground = abs(lat) > 1.48442223 ? vec3(0.82, 0.88, 0.86) : ocean;
  color = vec4(abs(lat) > 1.48442223 ? ground : mix(ground, vec3(0.22, 0.43, 0.47), line * 0.6), 1.0);
  color.rgb = illuminate(color.rgb, n, shadowVisibility(basis * (ray * t), n));
}`;

export const createProgram = (
  gl: WebGL2RenderingContext,
  vs: string,
  fs: string
): WebGLProgram => {
  const compile = (type: number, source: string): WebGLShader => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message =
        gl.getShaderInfoLog(shader) ?? 'Shader compilation failed';
      gl.deleteShader(shader);
      throw new Error(message);
    }
    return shader;
  };
  const v = compile(gl.VERTEX_SHADER, vs);
  let f: WebGLShader;
  try {
    f = compile(gl.FRAGMENT_SHADER, fs);
  } catch (error) {
    gl.deleteShader(v);
    throw error;
  }
  const program = gl.createProgram()!;
  gl.attachShader(program, v);
  gl.attachShader(program, f);
  gl.linkProgram(program);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program) ?? 'Program linking failed';
    gl.deleteProgram(program);
    throw new Error(message);
  }
  return program;
};

type Stars = ReturnType<typeof createStars>;
type StarData = ReturnType<Stars['data']>;

const createStarRenderer = (
  gl: WebGL2RenderingContext,
  stars: Stars,
  meter: Meter | undefined
) => {
  let resources:
    | {
        program: WebGLProgram;
        vao: WebGLVertexArrayObject;
        buffer: WebGLBuffer;
        rotation: WebGLUniformLocation | null;
        tangent: WebGLUniformLocation | null;
        viewport: WebGLUniformLocation | null;
        brightness: WebGLUniformLocation | null;
        maxDiameter: WebGLUniformLocation | null;
      }
    | undefined;
  let version = -1;
  return {
    render: (frame: DrawFrame, data: StarData): void => {
      if (!data) return;
      if (!resources) {
        const program = createProgram(
          gl,
          `#version 300 es
precision highp float;
layout(location=0) in vec3 direction;
layout(location=1) in float intensity;
layout(location=2) in float diameter;
uniform mat3 rotation;
uniform vec2 tangent;
uniform vec2 viewport;
uniform float maxDiameter;
out vec2 spot;
out float strength;
void main(){
  vec3 eye=rotation*direction;
  spot=vec2(float(gl_VertexID & 1),float(gl_VertexID >> 1))*2.0-1.0;
  strength=intensity;
  if(eye.z>=-0.00001){gl_Position=vec4(2.0,2.0,2.0,1.0);return;}
  // Scale the stable random fraction in CSS pixels; the drawing-buffer scale cancels.
  gl_Position=vec4(eye.xy/(-eye.z*tangent)+spot*diameter*maxDiameter/viewport,0.0,1.0);
}`,
          `#version 300 es
precision highp float;
in vec2 spot;
in float strength;
uniform float brightness;
out vec4 color;
void main(){color=vec4(vec3(1.0),(1.0-smoothstep(0.1,1.0,length(spot)))*strength*brightness);}`
        );
        const vao = gl.createVertexArray()!,
          buffer = gl.createBuffer()!;
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        for (const [index, size, offset] of [
          [0, 3, 0],
          [1, 1, 12],
          [2, 1, 16],
        ]) {
          gl.enableVertexAttribArray(index);
          gl.vertexAttribPointer(index, size, gl.FLOAT, false, 20, offset);
          gl.vertexAttribDivisor(index, 1);
        }
        resources = {
          program,
          vao,
          buffer,
          rotation: gl.getUniformLocation(program, 'rotation'),
          tangent: gl.getUniformLocation(program, 'tangent'),
          viewport: gl.getUniformLocation(program, 'viewport'),
          brightness: gl.getUniformLocation(program, 'brightness'),
          maxDiameter: gl.getUniformLocation(program, 'maxDiameter'),
        };
        meter?.resource(3);
      }
      const r = resources;
      gl.bindVertexArray(r.vao);
      if (version !== data.version) {
        gl.bindBuffer(gl.ARRAY_BUFFER, r.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, data.values, gl.STATIC_DRAW);
        meter?.upload('full', data.values.byteLength);
        version = data.version;
      }
      gl.useProgram(r.program);
      gl.uniformMatrix3fv(r.rotation, false, frame.values(0, 9));
      gl.uniform2fv(r.tangent, frame.values(18, 2));
      gl.uniform2fv(r.viewport, frame.values(27, 2));
      gl.uniform1f(r.brightness, stars.observer.getSnapshot().brightness);
      gl.uniform1f(r.maxDiameter, stars.observer.getSnapshot().maxDiameter);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, data.values.length / 5);
      gl.disable(gl.BLEND);
    },
    dispose: (): void => {
      if (!resources) return;
      gl.deleteProgram(resources.program);
      gl.deleteVertexArray(resources.vao);
      gl.deleteBuffer(resources.buffer);
      resources = undefined;
      version = -1;
      meter?.resource(-3);
    },
  };
};

/** @param gl Owned rendering context. @param stars Persistent native star owner.
 * @param meter Optional frame recorder. @returns Background pass and disposal. */
export const createBackgroundRenderer = (
  gl: WebGL2RenderingContext,
  stars: Stars,
  meter: Meter | undefined
) => {
  const program = createProgram(gl, vertex, fragment);
  const lighting = createLightingUniforms(gl, program);
  const shadows = createShadowUniforms(gl, program);
  const tangent = gl.getUniformLocation(program, 'tangent');
  const altitude = gl.getUniformLocation(program, 'altitude');
  const sphereCenter = gl.getUniformLocation(program, 'sphereCenter');
  const basis = gl.getUniformLocation(program, 'basis');
  const starRenderer = createStarRenderer(gl, stars, meter);
  const anisotropyExtension = gl.getExtension('EXT_texture_filter_anisotropic');
  const maximumAnisotropy = anisotropyExtension
    ? (gl.getParameter(
        anisotropyExtension.MAX_TEXTURE_MAX_ANISOTROPY_EXT
      ) as number)
    : 1;
  let disposed = false;

  return {
    render: (
      light: LightingFrame,
      starData: StarData,
      drawSphere: boolean
    ): void => {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.disable(gl.CULL_FACE);
      gl.clearColor(0.0235, 0.0471, 0.0706, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      starRenderer.render(light, starData);
      if (!drawSphere) return;
      gl.useProgram(program);
      lighting(light);
      shadows(light);
      gl.bindVertexArray(null);
      gl.uniform2fv(tangent, light.values(18, 2));
      gl.uniform1f(altitude, light.values(23, 1)[0]);
      gl.uniform3fv(sphereCenter, light.values(24, 3));
      gl.uniformMatrix3fv(basis, false, light.values(9, 9));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    getAnisotropy: (quality: GlobeQuality): number =>
      Math.min(quality.anisotropy, maximumAnisotropy),
    dispose: (): void => {
      // A failed restore can leave this retired renderer as the map's last generation.
      // Never delete its old handles again after the context has been restored.
      if (disposed) return;
      disposed = true;
      completeDisposal([starRenderer.dispose, () => gl.deleteProgram(program)]);
    },
  };
};
