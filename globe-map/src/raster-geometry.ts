// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { vectorFragment } from './vector-fragment.ts';
import type { Camera } from './camera.ts';
import { retainTileMesh } from './mesh.ts';
import type { TileMesh } from './mesh.ts';
import type { GlobeQuality } from './types.ts';
import { RASTER_PLANES } from './layout.ts';
import { createProgram } from './renderer.ts';
import type { Terrain } from './terrain.ts';
import type { DrawFrame } from './draw-frame.ts';
import {
  createLightingUniforms,
  createShadowUniforms,
  shadowSampling,
  surfaceLighting,
} from './lighting-shader.ts';
import type { CoordinateCore } from './core.ts';
import { completeDisposal } from './disposal.ts';

/** Shared vertex transform for the ground depth pass and every image on it. */
const surfaceVertex = `precision highp float;
layout(location=3) in float s;
layout(location=4) in float t;
layout(location=5) in float nx;
layout(location=6) in float ny;
layout(location=7) in float nz;
layout(location=8) in float hx;
layout(location=9) in float hy;
layout(location=10) in float hz;
layout(location=11) in float lx;
layout(location=12) in float ly;
layout(location=13) in float lz;
layout(location=14) in float coverageS;
layout(location=15) in float coverageT;
uniform vec3 eyeHigh;
uniform vec3 eyeLow;
uniform mat3 rotation;
uniform vec2 tangent;
uniform vec2 depth;
uniform float nearPlane;
// Coverage clipping must sample inside the primitive on multisampled edges.
centroid out vec2 uv;
#ifdef GM_VECTOR_SURFACE
GM_SURFACE_DEPTH_INTERPOLATION out vec2 vectorUV;
#endif
centroid out vec2 coverage;
// MSAA depth must be evaluated at the tested sample, not at separate
// ground/shell centroids. A single-sample target keeps center interpolation.
// OES_shader_multisample_interpolation, Overview and GLSL ES 4.3.9 amendments:
// https://registry.khronos.org/OpenGL/extensions/OES/OES_shader_multisample_interpolation.txt
// Keep numerator and denominator together so their common perspective factor
// cancels in the fragment ratio, including on implementations whose sample
// interpolants use a pixel-center perspective correction.
GM_SURFACE_DEPTH_INTERPOLATION out highp vec2 surfaceDepth;
out vec3 normal;
out vec3 relativePosition;
invariant gl_Position;
invariant surfaceDepth;
void main() {
  // Canonical world coordinates give shared vertices identical GPU inputs.
  // Subtract the common eye before rotation to retain local-position precision.
  vec3 relative = (vec3(hx, hy, hz) - eyeHigh) + (vec3(lx, ly, lz) - eyeLow);
  relativePosition = relative;
  vec3 eye = rotation * relative;
  gl_Position = vec4(eye.xy / tangent, depth.x * eye.z + depth.y, -eye.z);
  surfaceDepth = vec2(nearPlane, -eye.z);
  uv = vec2(s, t);
#ifdef GM_VECTOR_SURFACE
  vectorUV = uv;
#endif
  coverage = vec2(coverageS, coverageT);
  normal = vec3(nx, ny, nz);
}`;

const surfaceFragment = `precision highp float;
#ifdef GM_VECTOR_SURFACE
precision highp int;
#endif
uniform int surfacePass;
uniform vec3 groundColor;
uniform sampler2D raster;
uniform vec3 uvTransform;
uniform sampler2D oldRaster;
uniform vec3 oldTransform;
uniform float fadeWeight;
uniform int fadeMode;
uniform vec4 fadeBounds;
uniform float opacity;
uniform vec3 imageProjection;
uniform bvec2 closedEdge;
uniform bvec4 clipEdges;
uniform vec4 coverageBounds;
centroid in vec2 uv;
#ifdef GM_VECTOR_SURFACE
GM_SURFACE_DEPTH_INTERPOLATION in vec2 vectorUV;
#endif
centroid in vec2 coverage;
GM_SURFACE_DEPTH_INTERPOLATION in highp vec2 surfaceDepth;
in vec3 normal;
in vec3 relativePosition;
out vec4 color;
${surfaceLighting}
${shadowSampling}
#ifdef GM_VECTOR_SURFACE
${vectorFragment}
#endif
float mercatorV(float value) {
  float delta = value * imageProjection.y;
  // The asinh difference is evaluated through sinh(a-b), with the sine
  // difference factored. Subtracting global Mercator values loses whole tile
  // fractions at zoom 22; this expression stays local even for tiny spans.
  // Trigonometric implementations need not retain relative accuracy near zero.
  // At zoom 22, sin(delta/2) can erase a tile fraction; use its local series.
  float halfDelta = delta * 0.5;
  float sine = abs(delta) < 0.001
    ? halfDelta * (1.0 - halfDelta * halfDelta / 6.0)
    : sin(halfDelta);
  float difference = 2.0 * cos(imageProjection.x - halfDelta) * sine
    / (cos(imageProjection.x) * cos(imageProjection.x - delta));
  // log(x + sqrt(1+x*x)) rounds to zero for very small x on some GPUs.
  float projected = abs(difference) < 0.01
    ? difference * (1.0 - difference * difference / 6.0)
    : log(difference + sqrt(1.0 + difference * difference));
  return projected * imageProjection.z;
}
void main() {
  // Keep the active interface and depth calculation identical across programs.
  // Only color work varies, so separate passes agree at the same covered sample.
  gl_FragDepth = surfaceDepth.x / surfaceDepth.y;
  if (surfacePass == 0) { color = vec4(0.0); return; }
  float visibility = shadowVisibility(relativePosition, normal);
#ifdef GM_VECTOR_SURFACE
  if (surfacePass == 3) { drawVector(); color.rgb = attenuate(color.rgb, visibility); return; }
#endif
  if (surfacePass == 1) {
    color = vec4(illuminate(groundColor, normal, visibility), 1.0);
    return;
  }
  // Each selected leaf owns one half-open image region. Fallback ancestors only
  // change sampling, so translucent parent images cannot be blended twice.
  // Image boundaries inside a geometry patch are half-open. At the patch edge
  // rasterization already owns the sample, so discarding it would leave a seam.
  // The outer image-world boundary is closed when no neighboring image exists.
  // Every leaf uses the same patch coordinates for ownership. Interpolating
  // separately normalized image UVs can round past both sides of a shared edge.
  if ((clipEdges.x && coverage.x < coverageBounds.x)
    || (clipEdges.y && coverage.y < coverageBounds.y)
    || (clipEdges.z && (coverage.x > coverageBounds.z || (coverage.x == coverageBounds.z && !closedEdge.x)))
    || (clipEdges.w && (coverage.y > coverageBounds.w || (coverage.y == coverageBounds.w && !closedEdge.y)))) discard;
  vec2 sampleUV = vec2(uv.x, imageProjection.z > 0.0 ? mercatorV(uv.y) : uv.y);
  color = texture(raster, sampleUV * uvTransform.x + uvTransform.yz);
  if (fadeMode != 0) {
    if (any(lessThan(sampleUV, fadeBounds.xy)) || any(greaterThanEqual(sampleUV, fadeBounds.zw))) discard;
    vec4 old = fadeMode == 2 ? texture(oldRaster, sampleUV * oldTransform.x + oldTransform.yz) : vec4(0.0);
    vec4 blended = mix(vec4(old.rgb * old.a, old.a), vec4(color.rgb * color.a, color.a), fadeWeight);
    color = vec4(blended.rgb / max(blended.a, 1e-8), blended.a);
  }
  color.rgb = illuminate(color.rgb, normal, visibility);
  color.a *= opacity;
}`;

/** Requires sample interpolation only for an actually multisampled scene target.
 * @param gl This map's valid context in the current generation.
 * @param samples Selected attachment count or the bound drawing framebuffer's SAMPLES.
 * @throws Error before shader allocation when the required extension is unavailable.
 * @remarks Re-query after restoration; no context-global or cross-map cache is retained. */
export const requireSurfaceSampling = (
  gl: WebGL2RenderingContext,
  samples: number
): void => {
  if (samples > 0 && !gl.getExtension('OES_shader_multisample_interpolation'))
    throw new Error(
      'Multisampled surface depth requires OES_shader_multisample_interpolation.'
    );
};

/** Links a surface program for the currently bound drawing framebuffer.
 * @param gl This map's WebGL2 context with the scene or scratch target bound.
 * @param pass Chooses depth-only, base color, imagery or vector coverage through a uniform in the
 * same fragment source, preserving its interpolation interface across programs.
 * @param vectorSurface Whether this frame includes a visible vector display.
 * @returns An owned program, released by the geometry or image display.
 * @throws Error before shader/program allocation when an MSAA target lacks sample interpolation.
 * @remarks Main and scratch targets use one sample count for this context generation.
 * Do not cache capability across contexts or restoration: callers discard programs on lose.
 * Single-sample targets do not require or enable the extension. */
export const createSurfaceProgram = (
  gl: WebGL2RenderingContext,
  pass: 'depth' | 'base' | 'image' | 'vector',
  vectorSurface: boolean
): WebGLProgram => {
  const samples = gl.getParameter(gl.SAMPLES) as number;
  requireSurfaceSampling(gl, samples);
  const multisampled = samples > 0;
  const header =
    '#version 300 es\n' +
    (vectorSurface ? '#define GM_VECTOR_SURFACE 1\n' : '') +
    (multisampled
      ? '#extension GL_OES_shader_multisample_interpolation : require\n#define GM_MULTISAMPLED 1\n'
      : '') +
    '#define GM_SURFACE_DEPTH_INTERPOLATION ' +
    (multisampled ? 'sample' : 'centroid') +
    '\n';
  const program = createProgram(
    gl,
    header + surfaceVertex,
    header + surfaceFragment
  );
  gl.useProgram(program);
  gl.uniform1i(
    gl.getUniformLocation(program, 'surfacePass'),
    pass === 'depth' ? 0 : pass === 'base' ? 1 : pass === 'image' ? 2 : 3
  );
  return program;
};

/** Binds the common projection and split world-space camera position.
 * @param gl Context. @param program Linked surface program. @returns Per-frame uniform setter. */
export const createSurfaceUniforms = (
  gl: WebGL2RenderingContext,
  program: WebGLProgram
) => {
  const shadows = createShadowUniforms(gl, program);
  const locations = Object.fromEntries(
    ['rotation', 'tangent', 'depth', 'nearPlane', 'eyeHigh', 'eyeLow'].map(
      (name) => [name, gl.getUniformLocation(program, name)]
    )
  );
  return {
    frame: (frame: DrawFrame): void => {
      shadows(frame);
      gl.uniform2fv(locations.tangent, frame.values(18, 2));
      gl.uniform2fv(locations.depth, frame.values(20, 2));
      gl.uniform1f(locations.nearPlane, frame.values(22, 1)[0]);
      gl.uniformMatrix3fv(locations.rotation, false, frame.values(0, 9));
      gl.uniform3fv(locations.eyeHigh, frame.values(35, 3));
      gl.uniform3fv(locations.eyeLow, frame.values(38, 3));
    },
  };
};

/** One common geographic patch with owned native and GPU geometry. */
export interface RasterPatch {
  /** Stable native patch identity within its geometry owner. */
  readonly key: number;
  /** Native geometry, retained until the owning surface changes. */
  readonly mesh: TileMesh;
  /** Allocates GPU data on first use and returns borrowed buffers. */
  readonly buffers: () => {
    readonly vertices: WebGLBuffer;
    readonly indices: WebGLBuffer;
    readonly vao: WebGLVertexArrayObject;
  };
  /** Retains the mesh wrapper and GPU buffers independently of geometry membership.
   * @returns An idempotent release for this use. */
  readonly retain: () => () => void;
  /** Releases the geometry owner's use of this patch once. */
  readonly dispose: () => void;
}

/** Shares only immutable constant-shell payloads within one map and GL generation.
 * @param gl This map's context. @param core This map's coordinate heap/facade.
 * @returns Scoped native interning and live GPU-backing leases.
 * @remarks Independent geometry owners retain selection/hysteresis and local keys.
 * Entries have no extra cache reference; the last patch/packet lease retires backing. */
export const createRasterGeometrySharing = (
  gl: WebGL2RenderingContext,
  core: CoordinateCore
) => {
  const backings = new Map<number, { patch: RasterPatch; lose: () => void }>();
  let pool = 0,
    epoch = 0,
    members = 0,
    disposed = false;
  const active = (): void => {
    if (disposed) throw new Error('Raster shape sharing has been disposed.');
  };
  const lose = (): void => {
    const entries = [...backings.values()],
      previous = pool;
    backings.clear();
    pool = 0;
    members = 0;
    ++epoch;
    completeDisposal([
      ...entries.map((entry) => entry.lose),
      () => {
        if (previous) core.api.gm_geometry_pool_destroy(previous);
      },
    ]);
  };
  return {
    core,
    gl,
    epoch: (): number => epoch,
    native: (height: number): number => {
      active();
      const created = !pool;
      if (!pool) pool = core.api.gm_geometry_pool_create();
      if (!pool) return 0;
      const owner = core.api.gm_geometry_create_shared(height, pool);
      if (!owner && created) {
        core.api.gm_geometry_pool_destroy(pool);
        pool = 0;
      }
      if (owner) ++members;
      return owner;
    },
    /** Releases one native member; the last current-generation member drops the pool root. */
    destroy: (pointer: number, ownerEpoch: number): void => {
      core.api.gm_geometry_destroy(pointer);
      if (ownerEpoch === epoch && !--members) {
        const previous = pool;
        pool = 0;
        core.api.gm_geometry_pool_destroy(previous);
      }
    },
    find: (pointer: number): RasterPatch | undefined => {
      active();
      return backings.get(pointer)?.patch;
    },
    remember: (
      pointer: number,
      patch: RasterPatch,
      invalidate: () => void
    ): void => {
      active();
      backings.set(pointer, { patch, lose: invalidate });
    },
    forget: (pointer: number, patch: RasterPatch): void => {
      if (backings.get(pointer)?.patch === patch) backings.delete(pointer);
    },
    lose,
    dispose: (): void => {
      if (!disposed) {
        disposed = true;
        lose();
      }
    },
  };
};

/** Map-owned shape sharing; never shared between maps or coordinate heaps. */
export type RasterGeometrySharing = ReturnType<
  typeof createRasterGeometrySharing
>;

/** Owns a canonical ground or sphere mesh independently of image resolution and projection.
 * @param gl Context. @param heightMeters Constant reference height.
 * @param terrain Borrowed terrain for conservative occlusion bounds, or undefined.
 * @param followsTerrain Whether this geometry is the shared displaced ground.
 * @param sharing Same-map constant-shape sharing, or undefined for an independent owner.
 * @returns Selection, preparation, depth drawing and resource ownership. */
export const createRasterGeometry = (
  gl: WebGL2RenderingContext,
  heightMeters: number,
  terrain: Terrain | undefined,
  followsTerrain: boolean,
  sharing: RasterGeometrySharing | undefined
) => {
  if (sharing && followsTerrain)
    throw new Error('Ground geometry cannot share constant shapes.');
  if (sharing && sharing.gl !== gl)
    throw new Error('Geometry belongs to another rendering context.');
  let owner:
    { core: CoordinateCore; pointer: number; epoch: number } | undefined;
  let patches: readonly RasterPatch[] = [];
  // A regular grid has identical triangle fans on every geographic tile.
  // Keep its element buffer alive only while a patch from this context uses it.
  type SharedIndices = { buffer: WebGLBuffer; references: number };
  const regularIndices = new Map<number, SharedIndices>();
  let synchronize = false;
  let program: WebGLProgram | undefined;
  let uniforms: ReturnType<typeof createSurfaceUniforms> | undefined;
  let baseProgram: WebGLProgram | undefined;
  const defaultGroundColor = Float32Array.of(0.055, 0.18, 0.24);
  let baseColor: WebGLUniformLocation | null = null;
  let baseUniforms: ReturnType<typeof createSurfaceUniforms> | undefined;
  let baseLighting: ReturnType<typeof createLightingUniforms> | undefined;
  let vectorSurface = false;
  const selectSurfacePrograms = (frame: DrawFrame): void => {
    const next = !!frame.vectorSurface;
    if (vectorSurface === next) return;
    vectorSurface = next;
    if (program) gl.deleteProgram(program);
    if (baseProgram) gl.deleteProgram(baseProgram);
    program = uniforms = undefined;
    baseProgram = baseUniforms = baseLighting = undefined;
  };
  const native = (camera: Camera) => {
    if (
      (owner && owner.core !== camera.core) ||
      (sharing && sharing.core !== camera.core)
    )
      throw new Error('Geometry belongs to another coordinate heap.');
    if (owner && sharing && owner.epoch !== sharing.epoch())
      throw new Error('Geometry belongs to a lost rendering generation.');
    if (!owner) {
      const pointer = sharing
        ? sharing.native(heightMeters)
        : camera.core.api.gm_geometry_create(
            heightMeters,
            Number(followsTerrain)
          );
      if (!pointer)
        throw new Error(
          'Geometry height is invalid or ownership could not be allocated.'
        );
      owner = { core: camera.core, pointer, epoch: sharing?.epoch() ?? 0 };
    }
    return owner;
  };
  const lose = (): void => {
    const previous = patches,
      previousOwner = owner;
    const oldProgram = program,
      oldBaseProgram = baseProgram;
    patches = [];
    regularIndices.clear();
    synchronize = true;
    baseProgram = baseUniforms = baseLighting = undefined;
    program = uniforms = undefined;
    completeDisposal([
      ...previous.map((patch) => patch.dispose),
      () => {
        if (previousOwner)
          previousOwner.core.api.gm_geometry_lose(previousOwner.pointer);
      },
      () => {
        if (oldProgram) gl.deleteProgram(oldProgram);
      },
      () => {
        if (oldBaseProgram) gl.deleteProgram(oldBaseProgram);
      },
    ]);
  };
  return {
    select: (camera: Camera, dpr: number, quality: GlobeQuality): void => {
      const { core, pointer } = native(camera);
      if (
        core.api.gm_geometry_select(
          pointer,
          camera.pointer,
          dpr,
          quality.geometryErrorPixels,
          quality.tileResolutionScale,
          terrain?.native() ?? 0
        ) < 0
      )
        throw new Error('Geometry selection failed.');
    },
    prepare: (camera: Camera): void => {
      const { core, pointer } = native(camera);
      const result = core.api.gm_geometry_prepare(
        pointer,
        terrain?.native() ?? 0
      );
      if (result < 0)
        throw new Error(
          'Geometry preparation exceeds its limits or could not be allocated.'
        );
      if (result === 0 && !synchronize) return;
      // Native selection, edge comparison and surface registration have already
      // committed. JavaScript only reconciles resources for changed descriptors.
      synchronize = true;
      const count = core.doubles(core.api.gm_geometry_info(pointer), 8)[0];
      const descriptor = core.api.gm_geometry_patches(pointer);
      const old = new Map(patches.map((patch) => [patch.key, patch]));
      const next: RasterPatch[] = [],
        created: RasterPatch[] = [];
      try {
        for (let index = 0; index < count; index++) {
          // geometry.h fixes the WASM32 descriptor stride to 96 bytes.
          const data = core.integers(descriptor + index * 96, 2),
            identity = data[0],
            meshPointer = data[1],
            cached = old.get(identity);
          if (cached) {
            old.delete(identity);
            next.push(cached);
            continue;
          }
          const backing = sharing?.find(meshPointer);
          if (backing) {
            const release = backing.retain();
            try {
              let owned = true;
              const patch: RasterPatch = {
                key: identity,
                mesh: backing.mesh,
                buffers: backing.buffers,
                retain: backing.retain,
                dispose: () => {
                  if (owned) {
                    owned = false;
                    release();
                  }
                },
              };
              created.push(patch);
              next.push(patch);
            } catch (error) {
              // The new lease may have been inserted before registration threw.
              // Its release is idempotent; an accepted backing keeps its leases.
              release();
              throw error;
            }
            continue;
          }
          const mesh = retainTileMesh(core, meshPointer);
          let discard = mesh.dispose;
          try {
            let gpu: ReturnType<RasterPatch['buffers']> | undefined;
            const indexCount = mesh.indices.length;
            const segments = Math.sqrt(indexCount / 12);
            const regular =
              followsTerrain &&
              Number.isInteger(segments) &&
              mesh.vertices.length / RASTER_PLANES ===
                (segments + 1) ** 2 + segments ** 2;
            let sharedIndices: SharedIndices | undefined;
            const releaseIndices = (buffer: WebGLBuffer): void => {
              if (sharedIndices) {
                const entry = sharedIndices;
                sharedIndices = undefined;
                if (--entry.references) return;
                if (regularIndices.get(indexCount) === entry)
                  regularIndices.delete(indexCount);
              }
              gl.deleteBuffer(buffer);
            };
            let references = 1,
              owned = true,
              lost = false;
            const active = (): void => {
              if (!references)
                throw new Error('Raster patch has been disposed.');
            };
            const release = (): void => {
              if (--references) return;
              sharing?.forget(meshPointer, patch);
              const previous = gpu;
              gpu = undefined;
              completeDisposal([
                () => {
                  if (previous) gl.deleteVertexArray(previous.vao);
                },
                () => {
                  if (previous) gl.deleteBuffer(previous.vertices);
                },
                () => {
                  if (previous) releaseIndices(previous.indices);
                },
                mesh.dispose,
              ]);
            };
            const patch: RasterPatch = {
              // Image UV packets must retain identity exactly as long as this mesh.
              key: identity,
              mesh,
              buffers: () => {
                active();
                if (lost)
                  throw new Error(
                    'Raster backing belongs to a lost rendering generation.'
                  );
                if (gpu) return gpu;
                let vertices: WebGLBuffer | null = null,
                  indices: WebGLBuffer | null = null,
                  vao: WebGLVertexArrayObject | null = null;
                const count = mesh.vertices.length / RASTER_PLANES,
                  vertexBytes = (RASTER_PLANES - 3) * count * 4;
                try {
                  vertices = gl.createBuffer();
                  if (!vertices)
                    throw new Error('Raster vertex buffer allocation failed.');
                  const retained = regular
                    ? regularIndices.get(indexCount)
                    : undefined;
                  indices = retained?.buffer ?? gl.createBuffer();
                  if (!indices)
                    throw new Error('Raster index buffer allocation failed.');
                  if (retained) {
                    ++retained.references;
                    sharedIndices = retained;
                  }
                  vao = gl.createVertexArray();
                  if (!vao)
                    throw new Error('Raster vertex array allocation failed.');
                  gl.bindVertexArray(vao);
                  gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
                  // Relative xyz remains native-only for surface queries. Refresh
                  // the view after GL calls and keep byte accounting across growth.
                  gl.bufferData(
                    gl.ARRAY_BUFFER,
                    mesh.vertices.subarray(3 * count),
                    gl.STATIC_DRAW
                  );
                  camera.core.meter?.upload('full', vertexBytes);
                  for (let i = 3; i < RASTER_PLANES; i++) {
                    gl.enableVertexAttribArray(i);
                    gl.vertexAttribPointer(
                      i,
                      1,
                      gl.FLOAT,
                      false,
                      0,
                      (i - 3) * count * 4
                    );
                  }
                  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
                  if (!retained) {
                    gl.bufferData(
                      gl.ELEMENT_ARRAY_BUFFER,
                      mesh.indices,
                      gl.STATIC_DRAW
                    );
                    camera.core.meter?.upload('full', mesh.indices.byteLength);
                    if (regular) {
                      sharedIndices = { buffer: indices, references: 1 };
                      regularIndices.set(indexCount, sharedIndices);
                    }
                  }
                  if (lost)
                    throw new Error('Raster backing was lost during upload.');
                  gpu = { vertices, indices, vao };
                  return gpu;
                } catch (error) {
                  completeDisposal([
                    () => {
                      if (vao) gl.deleteVertexArray(vao);
                    },
                    () => {
                      if (vertices) gl.deleteBuffer(vertices);
                    },
                    () => {
                      if (indices) releaseIndices(indices);
                    },
                  ]);
                  throw error;
                }
              },
              retain: () => {
                active();
                if (references === Number.MAX_SAFE_INTEGER)
                  throw new Error('Raster patch reference capacity exhausted.');
                let released = false;
                const retained = (): void => {
                  if (released) return;
                  released = true;
                  release();
                };
                ++references;
                return retained;
              },
              dispose: () => {
                if (!owned) return;
                owned = false;
                release();
              },
            };
            // Establish local cleanup before any fallible registry insertion.
            // Both before-insert and after-insert failures release this owner once.
            discard = patch.dispose;
            created.push(patch);
            sharing?.remember(meshPointer, patch, () => {
              lost = true;
              const previous = gpu;
              gpu = undefined;
              completeDisposal([
                () => {
                  if (previous) gl.deleteVertexArray(previous.vao);
                },
                () => {
                  if (previous) gl.deleteBuffer(previous.vertices);
                },
                () => {
                  if (previous) releaseIndices(previous.indices);
                },
              ]);
            });
            next.push(patch);
          } catch (error) {
            discard();
            throw error;
          }
        }
      } catch (error) {
        for (const patch of created) patch.dispose();
        throw error;
      }
      for (const patch of old.values()) patch.dispose();
      patches = next;
      synchronize = false;
      core.meter?.work('geometryDescriptorRows', count);
      core.meter?.work('geometryDescriptorBytes', count * 8);
    },
    /** @returns Call-borrowed native geometry owner after selection/preparation. */
    native: (): number => {
      if (!owner) throw new Error('Raster geometry has not been prepared.');
      return owner.pointer;
    },
    patches: (): readonly RasterPatch[] => patches,
    /** Borrowed exact-ground query handle; constant-height images never enter it. */
    surface: (): number =>
      owner ? owner.core.api.gm_geometry_surface(owner.pointer) : 0,
    /** Removes old height-scene triangles before a camera or point can query the replacement. */
    invalidateSurface: (): void => {
      if (owner) owner.core.api.gm_geometry_invalidate_surface(owner.pointer);
    },
    /** Acceleration bytes, separate from the shared triangles. */
    surfaceBytes: (): number =>
      owner
        ? owner.core.doubles(
            owner.core.api.gm_geometry_info(owner.pointer),
            8
          )[7]
        : 0,
    renderBase: (
      frame: DrawFrame,
      color: Float32Array<ArrayBuffer> | undefined = undefined
    ): void => {
      selectSurfacePrograms(frame);
      if (!baseProgram) {
        baseProgram = createSurfaceProgram(gl, 'base', vectorSurface);
        baseColor = gl.getUniformLocation(baseProgram, 'groundColor');
        baseUniforms = createSurfaceUniforms(gl, baseProgram);
        baseLighting = createLightingUniforms(gl, baseProgram);
      }
      gl.useProgram(baseProgram);
      gl.uniform3fv(baseColor, color ?? defaultGroundColor);
      baseUniforms!.frame(frame);
      baseLighting!(frame);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.GEQUAL);
      gl.depthMask(false);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      for (const patch of patches) {
        gl.bindVertexArray(patch.buffers().vao);
        gl.drawElements(
          gl.TRIANGLES,
          patch.mesh.indices.length,
          gl.UNSIGNED_INT,
          0
        );
      }
      gl.bindVertexArray(null);
    },
    renderDepth: (frame: DrawFrame): void => {
      selectSurfacePrograms(frame);
      if (!program) {
        program = createSurfaceProgram(gl, 'depth', vectorSurface);
        uniforms = createSurfaceUniforms(gl, program);
      }
      gl.useProgram(program);
      uniforms!.frame(frame);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.GEQUAL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.colorMask(false, false, false, false);
      for (const patch of patches) {
        gl.bindVertexArray(patch.buffers().vao);
        gl.drawElements(
          gl.TRIANGLES,
          patch.mesh.indices.length,
          gl.UNSIGNED_INT,
          0
        );
      }
      gl.colorMask(true, true, true, true);
      gl.bindVertexArray(null);
    },
    isLimited: (): boolean =>
      owner
        ? !!owner.core.doubles(
            owner.core.api.gm_geometry_info(owner.pointer),
            8
          )[5]
        : false,
    resetSplits: (): void => {
      if (owner) owner.core.api.gm_geometry_reset_splits(owner.pointer);
    },
    lose,
    dispose: (): void => {
      const previous = owner;
      owner = undefined;
      completeDisposal([
        lose,
        () => {
          if (previous) {
            if (sharing) sharing.destroy(previous.pointer, previous.epoch);
            else previous.core.api.gm_geometry_destroy(previous.pointer);
          }
        },
      ]);
    },
  };
};

/** Canonical surface owner. */
export type RasterGeometry = ReturnType<typeof createRasterGeometry>;
