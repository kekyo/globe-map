// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Camera } from './camera.ts';
import type { RasterPlacement } from './height.ts';
import type { Terrain } from './terrain.ts';
import type { GlobeQuality } from './types.ts';
import type { LightingFrame } from './lighting.ts';
import type {
  RasterDisplaySource,
  RasterPacketSource,
} from './raster-source.ts';
import type { CoordinateCore } from './core.ts';
import { completeDisposal } from './disposal.ts';
import type {
  createSceneTarget,
  SceneTargetScratchLease,
} from './scene-target.ts';
import {
  createRasterGeometry,
  createSurfaceUniforms,
  createSurfaceProgram,
} from './raster-geometry.ts';
import type {
  RasterGeometry,
  RasterPatch,
  RasterGeometrySharing,
} from './raster-geometry.ts';
import { createLightingUniforms } from './lighting-shader.ts';
import { RASTER_PLANES } from './layout.ts';

import { tileKey, type TileId } from './mesh.ts';
import {
  planRasterFade,
  presentedRasterImage,
  type RasterFade,
  type TileImage,
} from './raster-fade.ts';

const packetStride = 112;
interface PacketResource {
  readonly bind: () => void;
  readonly dispose: () => void;
}

// Retire existing entries directly: recovery must not allocate replacement maps
// or a cleanup list after native rows have already expired.
const releasePacketResources = (
  packets: Map<number, PacketResource>,
  textures: Map<number, () => void>,
  keptPackets: ReadonlyMap<number, PacketResource> | undefined,
  keptTextures: ReadonlyMap<number, () => void> | undefined
): void => {
  let failed = false,
    failure: unknown;
  for (const [id, packet] of packets) {
    if (keptPackets?.get(id) === packet) continue;
    try {
      packet.dispose();
    } catch (error) {
      if (!failed) failure = error;
      failed = true;
    }
  }
  packets.clear();
  for (const [id, release] of textures) {
    if (keptTextures?.get(id) === release) continue;
    try {
      release();
    } catch (error) {
      if (!failed) failure = error;
      failed = true;
    }
  }
  textures.clear();
  if (failed) throw failure;
};

const createPacketResource = (
  gl: WebGL2RenderingContext,
  core: CoordinateCore,
  patch: RasterPatch,
  uv: number,
  count: number
): PacketResource => {
  let vao: WebGLVertexArrayObject | null = null,
    buffer: WebGLBuffer | null = null;
  let released = false;
  const release = patch.retain();
  try {
    return {
      bind: () => {
        if (released)
          throw new Error('Raster packet resource has been disposed.');
        if (vao) {
          gl.bindVertexArray(vao);
          return;
        }
        const geometry = patch.buffers();
        let nextArray: WebGLVertexArrayObject | null = null,
          nextBuffer: WebGLBuffer | null = null;
        try {
          nextArray = gl.createVertexArray();
          if (!nextArray)
            throw new Error('Raster packet vertex array allocation failed.');
          nextBuffer = gl.createBuffer();
          if (!nextBuffer)
            throw new Error('Raster packet UV buffer allocation failed.');
          gl.bindVertexArray(nextArray);
          gl.bindBuffer(gl.ARRAY_BUFFER, geometry.vertices);
          for (let axis = 3; axis < RASTER_PLANES; axis++) {
            gl.enableVertexAttribArray(axis);
            gl.vertexAttribPointer(
              axis,
              1,
              gl.FLOAT,
              false,
              0,
              (axis - 3) * count * 4
            );
          }
          // Reuse the canonical mesh's existing s/t planes. Their
          // interpolation is identical for every image on this patch;
          // image-local UVs below remain optimized for texture sampling.
          for (let axis = 0; axis < 2; axis++) {
            gl.enableVertexAttribArray(14 + axis);
            gl.vertexAttribPointer(
              14 + axis,
              1,
              gl.FLOAT,
              false,
              0,
              axis * count * 4
            );
          }
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, geometry.indices);
          gl.bindBuffer(gl.ARRAY_BUFFER, nextBuffer);
          gl.bufferData(
            gl.ARRAY_BUFFER,
            core.floats(uv, count * 2),
            gl.STATIC_DRAW
          );
          core.meter?.upload('full', count * 8);
          for (let axis = 0; axis < 2; axis++)
            gl.vertexAttribPointer(
              3 + axis,
              1,
              gl.FLOAT,
              false,
              0,
              axis * count * 4
            );
          vao = nextArray;
          buffer = nextBuffer;
        } catch (error) {
          completeDisposal([
            () => {
              if (nextArray) gl.deleteVertexArray(nextArray);
            },
            () => {
              if (nextBuffer) gl.deleteBuffer(nextBuffer);
            },
          ]);
          throw error;
        }
      },
      dispose: () => {
        if (released) return;
        released = true;
        completeDisposal([
          () => {
            if (vao) gl.deleteVertexArray(vao);
          },
          () => {
            if (buffer) gl.deleteBuffer(buffer);
          },
          release,
        ]);
      },
    };
  } catch (error) {
    release();
    throw error;
  }
};

/** Places one image display on shared ground or its own constant-height surface.
 * @param gl Context. @param images Borrowed source registration and GPU imagery.
 * @param placement Current display placement.
 * @param terrain Borrowed scene ground for selection bounds.
 * @param sharing Map-owned constant-shape pool, or undefined; image packets remain independent.
 * @param fadeDuration Transition length in milliseconds.
 * @param basemap Keep the drawn tile regions for source-feature inspection and cover newly visible ground.
 * @returns Independent geometry, image drawing and display lifetime. */
export const createRasterDisplay = (
  gl: WebGL2RenderingContext,
  images: RasterDisplaySource,
  placement: () => RasterPlacement,
  terrain: Terrain | undefined,
  sharing: RasterGeometrySharing | undefined,
  fadeDuration = 0,
  basemap = false
) => {
  if (!Number.isFinite(fadeDuration) || fadeDuration < 0)
    throw new RangeError('Invalid tile fade duration.');
  let frameTime = 0,
    fade: RasterFade | undefined;
  let coverNewGround = false;
  // Decoded images survive GPU loss and can reappear after a pan. Remember the
  // first presentation without extending their lifetime in the source cache.
  const firstPresentation = new WeakMap<ImageBitmap, number>();
  let bitmaps = new Map<number, ImageBitmap>();
  const setFade = (next: RasterFade | undefined): void => {
    fade = next;
    if (!next) return;
    if (basemap && next.cells.size && !Number.isFinite(next.nextEnd))
      coverNewGround = true;
    for (const [id, start] of next.revealed) {
      const bitmap = bitmaps.get(id);
      if (bitmap && start < (firstPresentation.get(bitmap) ?? Infinity))
        firstPresentation.set(bitmap, start);
    }
  };
  let desired = new Map<string, { tile: TileId; image: TileImage }>();
  let leafKeys: string[] = [];
  let fadeMode: WebGLUniformLocation | null = null,
    oldSampler: WebGLUniformLocation | null = null,
    oldTransform: WebGLUniformLocation | null = null,
    fadeBounds: WebGLUniformLocation | null = null,
    fadeWeight: WebGLUniformLocation | null = null;
  let owned: RasterGeometry | undefined;
  let height = 0;
  let target:
    | {
        readonly scene: ReturnType<typeof createSceneTarget>;
        readonly lease: SceneTargetScratchLease;
      }
    | undefined;
  const releaseTarget = (): void => {
    const previous = target;
    target = undefined;
    previous?.lease.release();
  };
  let program: WebGLProgram | undefined;
  let vectorSurface = false;
  let uniforms: ReturnType<typeof createSurfaceUniforms> | undefined;
  let lighting: ReturnType<typeof createLightingUniforms> | undefined;
  let opacityLocation: WebGLUniformLocation | null = null;
  let transform: WebGLUniformLocation | null = null;
  let sampler: WebGLUniformLocation | null = null;
  let projectionLocation: WebGLUniformLocation | null = null;
  let closedEdgeLocation: WebGLUniformLocation | null = null;
  let clippingLocation: WebGLUniformLocation | null = null;
  let coverageLocation: WebGLUniformLocation | null = null;
  let owner: { core: CoordinateCore; pointer: number } | undefined;
  let binding: RasterPacketSource | undefined;
  let packets = new Map<number, PacketResource>();
  let textureLeases = new Map<number, () => void>();
  let rows = 0,
    count = 0,
    generation = 0;
  let disposed = false,
    preparing = false;
  const clearPackets = (): void => {
    ++generation;
    rows = count = 0;
    fade = undefined;
    coverNewGround = false;
    bitmaps.clear();
    desired.clear();
    leafKeys = [];
    binding = undefined;
    if (owner) owner.core.api.gm_packets_clear(owner.pointer);
    releasePacketResources(packets, textureLeases, undefined, undefined);
  };
  const lose = (): void => {
    const surface = owned,
      previousTarget = target,
      previousProgram = program;
    owned = undefined;
    height = 0;
    target = undefined;
    program = undefined;
    uniforms = undefined;
    lighting = undefined;
    // Scratch has no packet/mesh ownership. Return its display reference even if
    // later packet cleanup fails; an active borrow defers physical reclamation.
    // Release all memberships even if one packet/resource cleanup throws.
    completeDisposal([
      () => previousTarget?.lease.release(),
      clearPackets,
      () => surface?.dispose(),
      () => {
        if (previousProgram) gl.deleteProgram(previousProgram);
      },
    ]);
  };
  const drawImages = (
    light: LightingFrame,
    quality: GlobeQuality,
    opacity: number
  ): void => {
    if (!count || !owner || !binding) return;
    if (!binding.current()) {
      clearPackets();
      return;
    }
    if (vectorSurface !== !!light.vectorSurface) {
      vectorSurface = !!light.vectorSurface;
      if (program) gl.deleteProgram(program);
      program = undefined;
    }
    if (!program) {
      program = createSurfaceProgram(gl, 'image', vectorSurface);
      uniforms = createSurfaceUniforms(gl, program);
      lighting = createLightingUniforms(gl, program);
      opacityLocation = gl.getUniformLocation(program, 'opacity');
      transform = gl.getUniformLocation(program, 'uvTransform');
      sampler = gl.getUniformLocation(program, 'raster');
      fadeMode = gl.getUniformLocation(program, 'fadeMode');
      oldSampler = gl.getUniformLocation(program, 'oldRaster');
      oldTransform = gl.getUniformLocation(program, 'oldTransform');
      fadeBounds = gl.getUniformLocation(program, 'fadeBounds');
      fadeWeight = gl.getUniformLocation(program, 'fadeWeight');
      projectionLocation = gl.getUniformLocation(program, 'imageProjection');
      closedEdgeLocation = gl.getUniformLocation(program, 'closedEdge');
      clippingLocation = gl.getUniformLocation(program, 'clipEdges');
      coverageLocation = gl.getUniformLocation(program, 'coverageBounds');
    }
    gl.useProgram(program);
    uniforms!.frame(light);
    lighting!(light);
    gl.uniform1f(opacityLocation, opacity);
    gl.uniform1i(sampler, 0);
    gl.uniform1i(oldSampler, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.GEQUAL);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(
      gl.SRC_ALPHA,
      gl.ONE_MINUS_SRC_ALPHA,
      gl.ONE,
      gl.ONE_MINUS_SRC_ALPHA
    );
    const { core } = owner,
      source = binding;
    for (let index = 0; index < count; index++) {
      // packets.h fixes the WASM32 stride to 112 bytes. Only byte offsets and
      // scalar IDs survive resource calls, which may grow the coordinate heap.
      const address = rows + index * packetStride,
        header = core.integers(address, 8),
        id = header[0],
        imageId = header[3],
        indexCount = header[7],
        packet = packets.get(id)!;
      packet.bind();
      gl.uniform3fv(projectionLocation, core.floats(address + 32, 3));
      gl.uniform3fv(transform, core.floats(address + 44, 3));
      const coefficients = core.floats(address + 56, 4),
        edges = core.integers(address + 72, 6);
      gl.uniform4f(
        coverageLocation,
        coefficients[0],
        coefficients[1],
        coefficients[2],
        coefficients[3]
      );
      gl.uniform2i(closedEdgeLocation, edges[0], edges[1]);
      gl.uniform4i(clippingLocation, edges[2], edges[3], edges[4], edges[5]);
      core.meter?.work('packetUniformBytes', 64);
      core.meter?.work('packetDrawHeaderBytes', 32);
      const key = leafKeys[index],
        regions = fade?.leaves.get(key);
      if (
        regions &&
        (regions.length > 1 || Number.isFinite(regions[0].start))
      ) {
        const leaf = desired.get(key)!.tile;
        const bindImage = (
          image: TileImage,
          unit: number,
          location: WebGLUniformLocation | null
        ) => {
          const scale = 2 ** (image.z - leaf.z);
          gl.uniform3fv(location, [
            scale,
            leaf.x * scale - image.x,
            leaf.y * scale - image.y,
          ]);
          source.textures.bind(image.id, source.image, quality, unit);
          return source.current();
        };
        for (const region of regions) {
          if (
            !bindImage(region.to, 0, transform) ||
            (region.from && !bindImage(region.from, 1, oldTransform))
          ) {
            clearPackets();
            return;
          }
          const scale = 2 ** (leaf.z - region.tile.z);
          const x = region.tile.x * scale - leaf.x,
            y = region.tile.y * scale - leaf.y;
          // Leave the outer boundary to canonical patch clipping above. Only internal
          // boundaries use a half-open interval in the leaf's projected coordinates.
          gl.uniform4f(
            fadeBounds,
            x === 0 ? -1e20 : x,
            y === 0 ? -1e20 : y,
            x + scale === 1 ? 1e20 : x + scale,
            y + scale === 1 ? 1e20 : y + scale
          );
          gl.uniform1i(fadeMode, region.from ? 2 : 1);
          gl.uniform1f(
            fadeWeight,
            Math.min(1, (frameTime - region.start) / fadeDuration)
          );
          gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);
        }
        gl.activeTexture(gl.TEXTURE0);
      } else {
        source.textures.bind(imageId, source.image, quality);
        if (!source.current()) {
          clearPackets();
          return;
        }
        gl.uniform1i(fadeMode, 0);
        gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);
      }
    }
    gl.bindVertexArray(null);
  };
  return {
    /** Returns the image actually drawn at normalized tile coordinates for this view. */
    presentedImage: (u: number, v: number): ImageBitmap | undefined => {
      if (!binding?.current()) return;
      const image = presentedRasterImage(desired, fade, u, v, frameTime);
      return image && bitmaps.get(image.id);
    },
    select: (camera: Camera, dpr: number, quality: GlobeQuality): void => {
      const value = placement(),
        next = value.mode === 'constant' ? value.heightMeters : 0;
      const privateSurface =
        value.mode === 'constant' &&
        (next !== 0 || !!terrain?.state.getSnapshot().active);
      if (height !== next || !!owned !== privateSurface) {
        clearPackets();
        owned?.dispose();
        owned = undefined;
        releaseTarget();
        height = next;
      }
      if (privateSurface) {
        owned ??= createRasterGeometry(gl, height, terrain, false, sharing);
        owned.select(camera, dpr, quality);
      }
    },
    moving: (): boolean => Number.isFinite(fade?.nextEnd),
    prepare: (camera: Camera, ground: RasterGeometry, time = 0): void => {
      frameTime = time;
      if (disposed) throw new Error('Raster display has been disposed.');
      if (preparing)
        throw new Error('Raster packet preparation is already active.');
      if (owner && owner.core !== camera.core)
        throw new Error('Raster packets belong to another coordinate heap.');
      preparing = true;
      try {
        owned?.prepare(camera);
        const surface = owned ?? ground,
          source = images.packetSource(),
          core = camera.core;
        if (binding !== source) {
          // A basemap may swap its bitmap cache while the first tiles
          // are still fading in. Never restart from transparent over
          // previously drawn ground, or the map and footprint hits disappear.
          const covered = basemap && desired.size > 0;
          clearPackets();
          coverNewGround = covered;
          binding = source;
        }
        if (!owner) {
          const pointer = core.api.gm_packets_create();
          if (!pointer)
            throw new Error('Raster packet owner allocation failed.');
          owner = { core, pointer };
        }
        const currentOwner = owner,
          epoch = generation,
          valid = () =>
            !disposed &&
            owner === currentOwner &&
            generation === epoch &&
            source.current();
        const status = core.api.gm_packets_prepare(
          owner.pointer,
          surface.native(),
          source.images,
          source.requests,
          source.display
        );
        if (status < 0)
          throw new Error(`Raster packet preparation failed (${status}).`);
        if (status === 0) {
          if (fade && time >= fade.nextEnd) {
            const settled = planRasterFade(fade, desired, time, fadeDuration);
            setFade(settled);
            for (const [id, release] of textureLeases)
              if (!settled.images.has(id)) {
                textureLeases.delete(id);
                bitmaps.delete(id);
                release();
              }
          }
          return;
        }
        const nextDesired = new Map<
            string,
            { tile: TileId; image: TileImage }
          >(),
          nextKeys: string[] = [],
          nextBitmaps = new Map<number, ImageBitmap>(),
          previouslyShown = new Map<number, number>();
        let nextFade: RasterFade | undefined;
        const token = core.api.gm_packets_token(owner.pointer),
          nextCount = core.api.gm_packets_count(owner.pointer, 1),
          nextRows = core.api.gm_packets_rows(owner.pointer, 1),
          next = new Map<number, PacketResource>(),
          nextTextures = new Map<number, () => void>();
        try {
          for (let index = 0; index < nextCount; index++) {
            // Consume only resource metadata, before any JS resource callback.
            const address = nextRows + index * packetStride;
            const data = core.integers(address, 8),
              id = data[0],
              patchIndex = data[1],
              patchId = data[2],
              imageId = data[3],
              uv = data[5],
              vertices = data[6];
            if (fadeDuration || basemap) {
              const [z, x, y, imageZ] = core.integers(address + 96, 4);
              const tile = { z, x, y },
                key = tileKey(tile);
              nextKeys.push(key);
              if (!nextDesired.has(key)) {
                const scale = 2 ** (imageZ - z);
                nextDesired.set(key, {
                  tile,
                  image: {
                    id: imageId,
                    z: imageZ,
                    x: Math.floor(x * scale),
                    y: Math.floor(y * scale),
                  },
                });
              }
            }
            let packet = packets.get(id);
            if (!packet) {
              const patch = surface.patches()[patchIndex];
              if (!patch || patch.key !== patchId)
                throw new Error(
                  'Raster packet geometry resource is unavailable.'
                );
              packet = createPacketResource(gl, core, patch, uv, vertices);
              try {
                next.set(id, packet);
              } catch (error) {
                packet.dispose();
                throw error;
              }
            } else next.set(id, packet);
            if (!valid())
              throw new Error('Raster packet binding was invalidated.');
            if (!nextTextures.has(imageId)) {
              if (fadeDuration || basemap) {
                const bitmap = bitmaps.get(imageId) ?? source.image(imageId);
                nextBitmaps.set(imageId, bitmap);
                if (fadeDuration) {
                  const start = firstPresentation.get(bitmap);
                  if (start !== undefined) previouslyShown.set(imageId, start);
                }
              }
              const previous = textureLeases.get(imageId),
                release = previous ?? source.textures.retain(imageId);
              try {
                nextTextures.set(imageId, release);
              } catch (error) {
                if (!previous) release();
                throw error;
              }
            }
            if (!valid())
              throw new Error('Raster packet binding was invalidated.');
          }
          if (!valid())
            throw new Error('Raster packet binding was invalidated.');
          if (fadeDuration) {
            nextFade = planRasterFade(
              fade,
              nextDesired,
              time,
              fadeDuration,
              previouslyShown,
              coverNewGround
            );
            for (const id of nextFade.images)
              if (!nextTextures.has(id)) {
                // The source may already have retired the CPU image. Keep its
                // identity for picking as long as the texture participates in a fade.
                nextTextures.set(id, textureLeases.get(id)!);
                nextBitmaps.set(id, bitmaps.get(id)!);
              }
          }
          if (core.api.gm_packets_commit(currentOwner.pointer, token) < 0)
            throw new Error('Raster packet candidate is no longer current.');
        } catch (error) {
          releasePacketResources(next, nextTextures, packets, textureLeases);
          if (!valid()) {
            clearPackets();
            return;
          }
          // Keep native candidate UVs for a later retry with the same inputs.
          throw error;
        }
        const previous = packets,
          previousTextures = textureLeases;
        bitmaps = nextBitmaps;
        setFade(nextFade);
        desired = nextDesired;
        leafKeys = nextKeys;
        packets = next;
        textureLeases = nextTextures;
        rows = nextRows;
        count = nextCount;
        core.meter?.work('packetResourceRows', nextCount);
        core.meter?.work('packetResourceOutputBytes', nextCount * 32);
        releasePacketResources(previous, previousTextures, next, nextTextures);
      } finally {
        preparing = false;
      }
    },
    render: (
      light: LightingFrame,
      quality: GlobeQuality,
      opacity: number,
      ground: RasterGeometry,
      scene: ReturnType<typeof createSceneTarget>
    ): void => {
      if (!count) return;
      if (!owned) {
        drawImages(light, quality, opacity);
        return;
      }
      // A private depth buffer chooses the nearest actual triangle on both sides
      // of the shell, including the narrow region between sphere and mesh chord.
      // Single-sample scratch starts from this frame's main ground depth.
      // Multisampled targets redraw ground to preserve per-sample coverage
      // without copying into an incompatible multisampled draw framebuffer.
      if (target?.scene !== scene) {
        releaseTarget();
        target = { scene, lease: scene.retainScratch() };
      }
      const surface = owned;
      target.lease.render((depthCopied) => {
        if (!depthCopied) ground.renderDepth(light);
        surface.renderDepth(light);
        drawImages(light, quality, opacity);
        // A source invalidated during drawing clears packets. Never composite
        // an incomplete pass, and let the next borrower start from clear state.
        return !disposed && count > 0;
      });
    },
    getGeometryInfo: () => ({
      tileCount: owned?.patches().length ?? 0,
      vertexCount: (owned?.patches() ?? []).reduce(
        (sum, patch) => sum + patch.mesh.vertices.length / RASTER_PLANES,
        0
      ),
    }),
    isLimited: (): boolean => owned?.isLimited() ?? false,
    resetSplits: (): void => {
      owned?.resetSplits();
    },
    lose,
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      completeDisposal([
        lose,
        () => {
          if (owner) owner.core.api.gm_packets_destroy(owner.pointer);
          owner = undefined;
        },
        images.dispose,
      ]);
    },
  };
};
