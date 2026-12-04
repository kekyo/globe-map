// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { LightingFrame } from './lighting';

/** Shared surface shader; normals and the light direction are both in world space. */
export const surfaceLighting = `
uniform bool lightEnabled;
uniform vec3 lightDirection;
uniform float lightAmbient;
uniform float lightSoftness;
vec3 attenuate(vec3 srgb, float direct) {
  if (direct == 1.0) return srgb;
  vec3 linearColor = mix(pow((srgb + 0.055) / 1.055, vec3(2.4)), srgb / 12.92, lessThanEqual(srgb, vec3(0.04045)));
  linearColor *= lightAmbient + (1.0 - lightAmbient) * direct;
  return mix(1.055 * pow(linearColor, vec3(1.0 / 2.4)) - 0.055, 12.92 * linearColor, lessThanEqual(linearColor, vec3(0.0031308)));
}
float diffuseLight(float mu) {
  float w = 0.25 * lightSoftness;
  float diffuse;
  if (w == 0.0) diffuse = max(mu, 0.0);
  else if (mu <= -w) diffuse = 0.0;
  else if (mu >= w) diffuse = mu;
  else diffuse = (mu + w) * (mu + w) / (4.0 * w);
  return diffuse;
}
vec3 illuminate(vec3 srgb, vec3 normal, float visibility) {
  if (!lightEnabled) return srgb;
  float mu = clamp(dot(normalize(normal), lightDirection), -1.0, 1.0);
  return attenuate(srgb, diffuseLight(mu) * visibility);
}
vec3 illuminate(vec3 srgb, vec3 normal) {
  return illuminate(srgb, normal, 1.0);
}`;

/** Samples the filtered depth comparison in the world-space light direction. */
export const shadowSampling = `
uniform highp sampler2DShadow shadowDepth;
uniform mat4 shadowMatrix;
uniform float shadowStrength;
float shadowVisibility(vec3 relative, vec3 up) {
  if (shadowStrength == 0.0 || dot(up, lightDirection) <= 0.0) return 1.0;
  vec3 p = (shadowMatrix * vec4(relative, 1.0)).xyz;
  if (any(lessThan(p.xy, vec2(0.0))) || any(greaterThan(p.xy, vec2(1.0)))) return 1.0;
  // Receivers beyond the farthest caster can still lie in its shadow.
  p.z = clamp(p.z - 0.000001, 0.0, 1.0);
  return mix(1.0, texture(shadowDepth, p), shadowStrength);
}`;

/** Binds the shadow map separately from the current imagery, fade and feature textures.
 * @param gl Current context. @param program Receiver program.
 * @returns Uniform submission for the bound program. */
export const createShadowUniforms = (
  gl: WebGL2RenderingContext,
  program: WebGLProgram
) => {
  const depth = gl.getUniformLocation(program, 'shadowDepth');
  const matrix = gl.getUniformLocation(program, 'shadowMatrix');
  const strength = gl.getUniformLocation(program, 'shadowStrength');
  return (frame: LightingFrame) => {
    gl.uniform1i(depth, 2);
    gl.uniform1f(strength, frame.shadows?.strength ?? 0);
    if (frame.shadows) {
      gl.uniformMatrix4fv(matrix, false, frame.shadows.matrix);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, frame.shadows.texture);
      gl.activeTexture(gl.TEXTURE0);
    }
  };
};

/** @param gl Current context. @param program Surface program containing the shared shader.
 * @returns Uniform submission for the already bound program; alpha is never changed. */
export const createLightingUniforms = (
  gl: WebGL2RenderingContext,
  program: WebGLProgram
) => {
  const enabled = gl.getUniformLocation(program, 'lightEnabled');
  const direction = gl.getUniformLocation(program, 'lightDirection');
  const ambient = gl.getUniformLocation(program, 'lightAmbient');
  const softness = gl.getUniformLocation(program, 'lightSoftness');
  return (frame: LightingFrame): void => {
    gl.uniform1i(enabled, frame.values(34, 1)[0]);
    gl.uniform3fv(direction, frame.values(29, 3));
    gl.uniform1f(ambient, frame.values(32, 1)[0]);
    gl.uniform1f(softness, frame.values(33, 1)[0]);
  };
};
