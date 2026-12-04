// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Camera } from './camera.ts';
import { createLightingUniforms } from './lighting-shader.ts';
import type { CoordinateCore } from './core.ts';
import type { DrawFrame } from './draw-frame.ts';
import type { RasterPlacement } from './height.ts';
import {
  createRasterGeometry,
  createSurfaceProgram,
  createSurfaceUniforms,
} from './raster-geometry.ts';
import type {
  RasterGeometry,
  RasterGeometrySharing,
  RasterPatch,
} from './raster-geometry.ts';
import type {
  createSceneTarget,
  SceneTargetScratchLease,
} from './scene-target.ts';
import type { Terrain } from './terrain.ts';
import type { GlobeQuality } from './types.ts';
import type { createVectorCollection } from './vector-collection.ts';
import type { createVectorStore } from './vector-store.ts';
import type { VectorPaint } from './vector-types.ts';
import {
  lineCellRanges,
  lineCellThreshold,
  vectorPacketRowWidth,
} from './vector-fragment.ts';

interface TilePacket {
  readonly texture: WebGLTexture | null;
  readonly count: number;
  readonly cells?: Int32Array<ArrayBuffer>;
}

const createVectorProgram = (
  gl: WebGL2RenderingContext,
  type: 'line' | 'fill'
) => {
  const program = createSurfaceProgram(gl, 'vector', true);
  try {
    const loc = (name: string) => gl.getUniformLocation(program, name);
    const locations = {
      paint: loc('paint'),
      width: loc('width'),
      dash: loc('dash'),
      metersPerPixel: loc('metersPerPixel'),
      pixelRatio: loc('pixelRatio'),
      physical: loc('physical'),
      cap: loc('cap'),
      join: loc('joinStyle'),
      projected: loc('projected'),
      clipToTile: loc('clipToTile'),
      count: loc('count'),
      cells: loc('lineCells[0]'),
      tile: loc('tile'),
      clip: loc('clipBounds'),
    };
    gl.uniform1i(loc('fillPass'), Number(type === 'fill'));
    gl.uniform1i(loc('primitives'), 0);
    return {
      program,
      surface: createSurfaceUniforms(gl, program),
      lighting: createLightingUniforms(gl, program),
      locations,
    };
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  }
};

/** Draws native shape packets on either the actual shared ground or a constant shell.
 * @param core Owner heap. @param gl Map context. @param store Shared geometry.
 * @param type Display kind. @param paint Current paint. @param placement Evaluated height mode.
 * @param features Full store or a source-ordered mask of polygons to include.
 * @param terrain Map terrain. @param sharing Map shell cache. @param output This layer's native selection storage.
 * @param bind Binds this display's linked program.
 * @returns Frame and resource operations. */
const createVectorPartDisplay = (
  core: CoordinateCore,
  gl: WebGL2RenderingContext,
  store: ReturnType<typeof createVectorStore>,
  type: 'line' | 'fill',
  paint: () => VectorPaint,
  placement: () => RasterPlacement,
  features: true | Uint8Array,
  terrain: Terrain,
  sharing: RasterGeometrySharing,
  output: () => number,
  bind: (
    frame: DrawFrame
  ) => ReturnType<typeof createVectorProgram>['locations']
) => {
  const cache = new Map<string, TilePacket>();
  let key = '',
    owned: RasterGeometry | undefined,
    height = 0;
  let scratch: SceneTargetScratchLease | undefined;
  let featureMask = 0;
  let rows: {
    patch: RasterPatch;
    packet: TilePacket;
    west: number;
    north: number;
    span: number;
  }[] = [];
  let previousPatches: readonly RasterPatch[] | undefined;
  const clear = () => {
    for (const { texture } of cache.values())
      if (texture) gl.deleteTexture(texture);
    cache.clear();
    rows = [];
    previousPatches = undefined;
  };
  const upload = (count: number, pointer: number): TilePacket => {
    if (!count) return { count, texture: null };
    const texture = gl.createTexture();
    if (!texture) throw new Error('Vector texture allocation failed.');
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const texels = count * 4,
        width = Math.min(vectorPacketRowWidth, texels);
      const complete = Math.floor(texels / width),
        tail = texels % width;
      gl.texStorage2D(
        gl.TEXTURE_2D,
        1,
        gl.RGBA32F,
        width,
        complete + Number(tail > 0)
      );
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        width,
        complete,
        gl.RGBA,
        gl.FLOAT,
        core.floats(pointer, width * complete * 4)
      );
      if (tail)
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          complete,
          tail,
          1,
          gl.RGBA,
          gl.FLOAT,
          core.floats(pointer + 16 * width * complete, tail * 4)
        );
      core.meter?.upload('texture', count * 64);
      if (type === 'line' && count >= lineCellThreshold) {
        const cells = lineCellRanges(core.floats(pointer, count * 16));
        if (core.meter?.enabled) {
          let candidates = 0;
          for (let i = 0; i < cells.length; i += 2)
            candidates += cells[i + 1] - cells[i];
          core.meter.work('vectorLineCellCandidates', candidates);
          core.meter.work(
            'vectorLineFullCellCandidates',
            (count * cells.length) / 2
          );
        }
        return { count, texture, cells };
      }
      return { count, texture };
    } catch (error) {
      gl.deleteTexture(texture);
      throw error;
    }
  };
  const draw = (frame: DrawFrame, opacity: number) => {
    const locations = bind(frame);
    const style = paint(),
      rgb = Number.parseInt(style.color.slice(1), 16);
    gl.uniform4f(
      locations.paint,
      (rgb >> 16) / 255,
      ((rgb >> 8) & 255) / 255,
      (rgb & 255) / 255,
      opacity
    );
    gl.uniform1f(locations.width, style.width);
    gl.uniform2f(locations.dash, style.dash?.[0] ?? 0, style.dash?.[1] ?? 0);
    gl.uniform1i(locations.physical, Number(style.unit === 'meters'));
    gl.uniform1i(locations.cap, ['round', 'butt', 'square'].indexOf(style.cap));
    gl.uniform1i(
      locations.join,
      ['round', 'bevel', 'miter'].indexOf(style.join)
    );
    gl.uniform1i(locations.projected, Number(store.projected()));
    const bounds = store.tileBounds();
    gl.uniform1i(locations.clipToTile, Number(!!bounds));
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
    gl.activeTexture(gl.TEXTURE0);
    core.meter?.work('vectorPatchDraws', rows.length);
    for (const row of rows) {
      gl.uniform2f(locations.tile, row.north, row.span);
      if (bounds)
        gl.uniform4f(
          locations.clip,
          (bounds.west - row.west) / row.span,
          (row.north - bounds.north) / row.span,
          (bounds.east - row.west) / row.span,
          (row.north - bounds.south) / row.span
        );
      gl.uniform1i(locations.count, row.packet.count);
      if (row.packet.cells) gl.uniform2iv(locations.cells, row.packet.cells);
      gl.bindTexture(gl.TEXTURE_2D, row.packet.texture);
      gl.bindVertexArray(row.patch.buffers().vao);
      gl.drawElements(
        gl.TRIANGLES,
        row.patch.mesh.indices.length,
        gl.UNSIGNED_INT,
        0
      );
    }
    gl.bindVertexArray(null);
  };
  return {
    select: (camera: Camera, dpr: number, quality: GlobeQuality) => {
      const value = placement(),
        next = value.mode === 'constant' ? value.heightMeters : 0;
      const shell =
        value.mode === 'constant' &&
        (next !== 0 || terrain.state.getSnapshot().active);
      if (height !== next || shell !== !!owned) {
        owned?.dispose();
        owned = undefined;
        height = next;
        previousPatches = undefined;
        scratch?.release();
        scratch = undefined;
      }
      if (shell) {
        owned ??= createRasterGeometry(gl, height, terrain, false, sharing);
        owned.select(camera, dpr, quality);
      }
    },
    prepare: (camera: Camera, ground: RasterGeometry) => {
      owned?.prepare(camera);
      const surface = owned ?? ground,
        patches = surface.patches(),
        style = paint();
      const shape =
        type === 'fill'
          ? 3
          : style.lines === 'all'
            ? 2
            : style.lines === 'lines'
              ? 0
              : 1;
      const mode = shape + (style.dash ? 4 : 0);
      const padding =
        type === 'line' && style.unit === 'meters' ? style.width : 0;
      const nextKey = [store.state().revision, mode, padding].join('/');
      if (nextKey !== key) {
        clear();
        key = nextKey;
      }
      if (patches === previousPatches) return;
      const keep = new Set<string>(),
        nextRows: typeof rows = [];
      const descriptor = core.api.gm_geometry_patches(surface.native()),
        owner = store.pointer(),
        bounds = store.tileBounds();
      if (owner)
        for (const [index, patch] of patches.entries()) {
          const [z, x, y] = core.integers(descriptor + index * 96 + 8, 3);
          const span = 180 / 2 ** z,
            west = x * span - 180,
            north = 90 - span * y;
          // The fragment shader clips buffered tile geometry at the source
          // boundary. Keep touching patches for their edge samples and strokes.
          if (
            bounds &&
            (west > bounds.east ||
              west + span < bounds.west ||
              north < bounds.south ||
              north - span > bounds.north)
          )
            continue;
          const tileKey = [z, x, y].join('/');
          let packet = cache.get(tileKey);
          if (!packet) {
            if (features !== true && !featureMask) {
              featureMask = core.allocate(features.length);
              new Uint8Array(
                core.memory.buffer,
                featureMask,
                features.length
              ).set(features);
            }
            const polar = Math.min(
              90,
              Math.max(Math.abs(north), Math.abs(north - span)) +
                padding / 111319
            );
            const margin =
              mode === 3
                ? 0
                : Math.max(
                    span,
                    Math.min(
                      180,
                      padding /
                        (111319 *
                          Math.max(1e-8, Math.cos((polar * Math.PI) / 180)))
                    )
                  );
            const target = output();
            const count = featureMask
              ? core.api.gm_vector_select_fills(
                  owner,
                  target,
                  west,
                  north,
                  span,
                  featureMask
                )
              : core.api.gm_vector_select(
                  owner,
                  target,
                  west,
                  north,
                  span,
                  margin,
                  mode
                );
            if (count < 0)
              throw new Error('Vector selection allocation failed.');
            core.meter?.work(
              type === 'fill' ? 'vectorTriangles' : 'vectorSegments',
              count
            );
            packet = upload(count, core.api.gm_vector_packet(target));
            cache.set(tileKey, packet);
          }
          keep.add(tileKey);
          if (packet.count) nextRows.push({ patch, packet, west, north, span });
        }
      for (const [id, packet] of cache)
        if (!keep.has(id)) {
          if (packet.texture) gl.deleteTexture(packet.texture);
          cache.delete(id);
        }
      rows = nextRows;
      previousPatches = patches;
    },
    render: (
      frame: DrawFrame,
      opacity: number,
      ground: RasterGeometry,
      scene: ReturnType<typeof createSceneTarget>
    ) => {
      if (!rows.length) return;
      if (!owned) {
        draw(frame, opacity);
        return;
      }
      scratch ??= scene.retainScratch();
      const shell = owned;
      scratch.render((copied) => {
        if (!copied) ground.renderDepth(frame);
        shell.renderDepth(frame);
        draw(frame, opacity);
        return true;
      });
    },
    dispose: () => {
      clear();
      if (featureMask) core.api.free(featureMask);
      featureMask = 0;
      scratch?.release();
      scratch = undefined;
      owned?.dispose();
      owned = undefined;
    },
  };
};

/** Draws each part in its own tile coordinate system, retaining GPU resources for common parts.
 * @param core Map heap. @param gl Shared context. @param collection Geometry source.
 * @param type Display kind. @param paint Evaluated group paint. @param placement Surface placement.
 * @param terrain Map terrain. @param sharing Shell mesh cache.
 * @param include True for all features, false for none, or one inclusion byte per feature for a partial fill.
 * @returns Frame and lifecycle operations. */
export const createVectorDisplay = (
  core: CoordinateCore,
  gl: WebGL2RenderingContext,
  collection: ReturnType<typeof createVectorCollection>,
  type: 'line' | 'fill',
  paint: (group: string) => VectorPaint,
  placement: () => RasterPlacement,
  terrain: Terrain,
  sharing: RasterGeometrySharing,
  include: (
    store: ReturnType<typeof createVectorStore>
  ) => boolean | Uint8Array = () => true
) => {
  type Parts = ReturnType<typeof collection.entries>;
  type Store = ReturnType<typeof createVectorStore>;
  let previous: Parts | undefined;
  let displays = new Map<Store, ReturnType<typeof createVectorPartDisplay>>();
  let shader: ReturnType<typeof createVectorProgram> | undefined;
  let selection = 0;
  const output = (): number => {
    selection ||= core.api.gm_vector_output_create();
    if (!selection) throw new Error('Vector selection allocation failed.');
    return selection;
  };
  let frameUploaded = false;
  const bind = (frame: DrawFrame) => {
    shader ??= createVectorProgram(gl, type);
    // A constant-height part may run a depth pass between two vector draws.
    gl.useProgram(shader.program);
    if (!frameUploaded) {
      shader.surface.frame(frame);
      if (frame.shadows) shader.lighting(frame);
      gl.uniform1f(
        shader.locations.metersPerPixel,
        (2 * frame.values(23, 1)[0] * frame.values(19, 1)[0]) /
          frame.values(28, 1)[0]
      );
      gl.uniform1f(
        shader.locations.pixelRatio,
        gl.drawingBufferWidth / frame.values(27, 1)[0]
      );
      frameUploaded = true;
    }
    return shader.locations;
  };
  const releaseResources = () => {
    if (shader) gl.deleteProgram(shader.program);
    shader = undefined;
    core.api.gm_vector_output_destroy(selection);
    selection = 0;
  };
  const sync = () => {
    const parts = collection.entries();
    if (previous === parts) return;
    const next = new Map<Store, ReturnType<typeof createVectorPartDisplay>>();
    for (const [store, group] of parts) {
      const features = include(store);
      if (features === false) continue;
      next.set(
        store,
        displays.get(store) ??
          createVectorPartDisplay(
            core,
            gl,
            store,
            type,
            () => paint(group),
            placement,
            features,
            terrain,
            sharing,
            output,
            bind
          )
      );
    }
    for (const [store, display] of displays)
      if (!next.has(store)) display.dispose();
    displays = next;
    previous = parts;
    if (!next.size || !collection.state().vertexCount) releaseResources();
  };
  return {
    select: (camera: Camera, dpr: number, quality: GlobeQuality) => {
      sync();
      for (const display of displays.values())
        display.select(camera, dpr, quality);
    },
    prepare: (camera: Camera, ground: RasterGeometry) => {
      sync();
      for (const display of displays.values()) display.prepare(camera, ground);
    },
    render: (
      frame: DrawFrame,
      opacity: number,
      ground: RasterGeometry,
      scene: ReturnType<typeof createSceneTarget>
    ) => {
      frameUploaded = false;
      for (const display of displays.values())
        display.render(frame, opacity, ground, scene);
    },
    dispose: () => {
      for (const display of displays.values()) display.dispose();
      displays.clear();
      previous = undefined;
      releaseResources();
    },
  };
};
