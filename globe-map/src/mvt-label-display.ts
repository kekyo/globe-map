// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RADIUS, type Camera } from './camera.ts';
import { createMvtAnchorProjection } from './mvt-label-projection.ts';
import type { DrawFrame } from './draw-frame.ts';
import { globePosition } from './extrusion-mesh.ts';
import type { RasterPlacement } from './height.ts';
import {
  layoutMvtCaptions,
  orderedMvtCaptions,
  paintMvtLabel,
  type MvtCaption,
  type MvtLabelPlacement,
} from './mvt-cartography.ts';
import { createProgram } from './renderer.ts';
import { labelOwnerBatches, type LabelOwnerRect } from './label-owner-mask.ts';
import type { LabelLayout } from './icon-types.ts';
import type { LngLat } from './types.ts';

const vertex = `#version 300 es
uniform vec2 corners[4];
uniform vec2 viewport;
out vec2 uv;
void main() {
  uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p = corners[gl_VertexID] / viewport;
  gl_Position = vec4(2.*p.x-1., 1.-2.*p.y, 0., 1.);
}`;
const fragment = `#version 300 es
precision highp float;
uniform sampler2D glyph;
uniform float opacity;
uniform float depth;
in vec2 uv;
out vec4 color;
void main() {
  color = texture(glyph, uv) * opacity;
  gl_FragDepth = depth;
}`;

// Project a label on a constant-height shell. Ground labels use the camera's
// terrain-aware projection directly, including its horizon and occlusion tests.
const shellProjection = (camera: Camera, frame: DrawFrame, height: number) => {
  const high = frame.values(35, 3),
    low = frame.values(38, 3);
  const eye = Array.from(high, (v, i) => v + low[i]);
  const { width, height: viewportHeight } = camera.viewport();
  const focal = viewportHeight / (2 * frame.values(19, 1)[0]);
  return (at: LngLat) => {
    const [x, y, z] = globePosition(at.lng, at.lat, height);
    const radius = RADIUS + height;
    if (
      Math.hypot(...eye) > radius &&
      x * eye[0] + y * eye[1] + z * eye[2] < radius * radius
    )
      return null;
    const { core } = camera;
    const local = core.doubles(
      core.api.gm_camera_local(camera.pointer, x, y, z),
      3
    );
    if (local[2] >= 0) return null;
    const position = {
      inverseDepth: -1 / local[2],
      x: width / 2 - (local[0] * focal) / local[2],
      y: viewportHeight / 2 + (local[1] * focal) / local[2],
    };
    const ground = camera.pickSurface(position);
    if (ground) {
      const [gx, gy, gz] = globePosition(ground.lng, ground.lat, ground.z);
      if (
        Math.hypot(gx - eye[0], gy - eye[1], gz - eye[2]) + 0.01 <
        Math.hypot(x - eye[0], y - eye[1], z - eye[2])
      )
        return null;
    }
    return position;
  };
};

/** Places and draws one view's selected glyphs and POI markers as screen-facing quads. */
export const createMvtLabelDisplay = (gl: WebGL2RenderingContext) => {
  type Tiles = readonly { captions: readonly MvtCaption[] }[];
  const createSurface = () => {
    const canvas = document.createElement('canvas');
    // WebGL reads the glyph immediately after it is painted. A readback-oriented
    // canvas avoids waiting on queued map draws before uploading small labels.
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('MVT labels require a 2D canvas.');
    const program = createProgram(gl, vertex, fragment);
    return {
      canvas,
      ctx,
      program,
      limit: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
      corners: gl.getUniformLocation(program, 'corners[0]'),
      viewport: gl.getUniformLocation(program, 'viewport'),
      opacity: gl.getUniformLocation(program, 'opacity'),
      depth: gl.getUniformLocation(program, 'depth'),
    };
  };
  let surface: ReturnType<typeof createSurface> | undefined;
  let anchors: ReturnType<typeof createMvtAnchorProjection> | undefined;
  type Glyph = { texture: WebGLTexture; bytes: number; generation: number };
  const glyphs = new Map<string, Glyph>();
  let generation = 0,
    textureBytes = 0;
  let sprites: {
    label: MvtLabelPlacement;
    texture: WebGLTexture;
    corners: Float32Array<ArrayBuffer>;
  }[] = [];
  let placements: MvtLabelPlacement[] = [];
  let retained = new WeakSet<MvtCaption['source']>();
  let motionTiles = new WeakMap<Tiles[number]['captions'], Tiles[number]>();
  const duringMotion = ({ captions }: Tiles[number]) => {
    let tile = motionTiles.get(captions);
    if (!tile) {
      // Keep major place and station names available even on a long
      // pan that no longer shares any captions with the starting view.
      tile = {
        captions: captions.filter(
          (item) => item.priority <= 0 || retained.has(item.source)
        ),
      };
      motionTiles.set(captions, tile);
    }
    return tile;
  };
  let deferred = false;
  let refinement: MvtLabelPlacement[] | undefined;
  let batches: ReturnType<typeof labelOwnerBatches> | undefined;
  let previous: Float32Array | undefined,
    oldTiles: Tiles | undefined,
    oldLayout: LabelLayout | undefined;
  let oldHeight: number | undefined,
    oldRevision = -1,
    oldHalo = '',
    oldDensity = 0;
  const clear = () => {
    anchors?.dispose();
    anchors = undefined;
    for (const { texture } of glyphs.values()) gl.deleteTexture(texture);
    glyphs.clear();
    textureBytes = 0;
    sprites = [];
    placements = [];
    retained = new WeakSet();
    motionTiles = new WeakMap();
    deferred = false;
    refinement = undefined;
    batches = undefined;
    oldTiles = undefined;
    previous = undefined;
  };
  return {
    clear,
    pending: () => deferred || refinement !== undefined,
    placements: () => placements.slice(),
    render: (
      camera: Camera,
      frame: DrawFrame,
      tiles: Tiles,
      halo: string,
      layout: Required<LabelLayout>,
      opacity: number,
      placement: RasterPlacement,
      revision: number,
      depthTest: boolean | ((owners: readonly LabelOwnerRect[]) => boolean),
      moving: boolean,
      prepareOnly = false
    ) => {
      if (!tiles.some((tile) => tile.captions.length)) {
        if (oldTiles) clear();
        return;
      }
      const s = (surface ??= createSurface());
      const size = camera.viewport();
      const density = Math.max(
        gl.drawingBufferWidth / size.width,
        gl.drawingBufferHeight / size.height
      );
      const height =
        placement.mode === 'constant' ? placement.heightMeters : undefined;
      const snapshot = frame.values(0, 41);
      const meter = camera.core.meter;
      gl.activeTexture(gl.TEXTURE0);
      const moved = previous && snapshot.some((v, i) => v !== previous![i]);
      const resuming = deferred || refinement !== undefined;
      let requested = refinement;
      if (
        tiles !== oldTiles ||
        layout !== oldLayout ||
        height !== oldHeight ||
        revision !== oldRevision ||
        halo !== oldHalo ||
        density !== oldDensity ||
        !previous ||
        moved ||
        deferred
      ) {
        // Reproject the last accepted names against the current surface. Never
        // borrow screen positions or captions from tiles that have left the map.
        deferred = !!(
          moving &&
          moved &&
          oldLayout === layout &&
          oldHalo === halo
        );
        const visible = deferred ? tiles.map(duringMotion) : tiles;
        const work = meter?.enabled
          ? { candidates: 0, comparisons: 0 }
          : undefined;
        if (height === undefined && layout.placement === 'fixed')
          anchors ??= createMvtAnchorProjection(camera.core);
        else {
          anchors?.dispose();
          anchors = undefined;
        }
        const place = () =>
          layoutMvtCaptions(
            s.ctx,
            visible,
            height === undefined
              ? camera.projectLine
              : shellProjection(camera, frame, height),
            size.width,
            size.height,
            layout,
            camera.unproject({ x: size.width / 2, y: size.height / 2 }),
            work,
            anchors?.project(camera, orderedMvtCaptions(visible).groups)
          );
        const placed =
          work && meter ? meter.stage('mvtLabelLayout', place) : place();
        requested = placed;
        if (work && meter) {
          meter.work('mvtLabelCandidates', work.candidates);
          meter.work('mvtLabelComparisons', work.comparisons);
        }
        // Preparing more anchors can grow memory and detach the earlier frame view.
        previous = frame.values(0, 41).slice();
        oldTiles = tiles;
        oldLayout = layout;
        oldHeight = height;
        oldRevision = revision;
        oldHalo = halo;
        oldDensity = density;
      }
      if (requested) {
        // Refine a stopped camera in batches without rerunning placement.
        // Reuse every available glyph, even those later in collision order.
        // A new view or tile selection replaces the entire pending layout.
        let remaining = resuming && !deferred ? 32 : Infinity;
        refinement = undefined;
        batches = undefined;
        generation++;
        let visibleGlyphs = 0,
          visibleBytes = 0;
        sprites = [];
        for (const label of requested) {
          const { style } = label;
          const key = JSON.stringify(
            label.kind === 'marker'
              ? ['marker', style.pointRadius, style.pointColor, density]
              : [
                  'text',
                  label.text,
                  style.textSize,
                  style.textColor,
                  halo,
                  density,
                ]
          );
          let glyph = glyphs.get(key);
          if (!glyph) {
            if (!remaining) {
              refinement = requested;
              continue;
            }
            remaining--;
            // Each texture covers only the glyph or symbol. Camera motion reuses these pixels.
            const scale = Math.min(
              density,
              s.limit / label.width,
              s.limit / label.height
            );
            s.canvas.width = Math.max(1, Math.ceil(label.width * scale));
            s.canvas.height = Math.max(1, Math.ceil(label.height * scale));
            s.ctx.setTransform(
              s.canvas.width / label.width,
              0,
              0,
              s.canvas.height / label.height,
              s.canvas.width / 2,
              s.canvas.height / 2
            );
            paintMvtLabel(s.ctx, label, halo);
            const texture = gl.createTexture();
            if (!texture)
              throw new Error('Could not allocate MVT glyph texture.');
            glyph = {
              texture,
              bytes: s.canvas.width * s.canvas.height * 4,
              generation: -1,
            };
            textureBytes += glyph.bytes;
            glyphs.set(key, glyph);
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(
              gl.TEXTURE_2D,
              gl.TEXTURE_WRAP_S,
              gl.CLAMP_TO_EDGE
            );
            gl.texParameteri(
              gl.TEXTURE_2D,
              gl.TEXTURE_WRAP_T,
              gl.CLAMP_TO_EDGE
            );
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
            gl.texImage2D(
              gl.TEXTURE_2D,
              0,
              gl.RGBA,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              s.canvas
            );
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          }
          if (glyph.generation !== generation) {
            glyph.generation = generation;
            visibleGlyphs++;
            visibleBytes += glyph.bytes;
            // Current glyphs follow all hidden glyphs in recent-use order.
            glyphs.delete(key);
            glyphs.set(key, glyph);
          }
          sprites.push({
            label,
            texture: glyph.texture,
            corners: Float32Array.from(
              label.corners.flatMap((p) => [p.x, p.y])
            ),
          });
        }
        // Depth masks and hit testing must match only sprites drawn this frame.
        placements = refinement ? sprites.map((s) => s.label) : requested;
        if (!deferred) {
          retained = new WeakSet(placements.map((label) => label.source));
          motionTiles = new WeakMap();
          // Prepare the stationary selection ahead of the first movement.
          // Reordering or dropping tiles then never scans their hidden names.
          if (!refinement && !moving) tiles.forEach(duringMotion);
        }
        // Re-entering the viewport should not repaint text or resubmit canvas pixels.
        // Bound the reserve independently of the glyphs required for the current frame.
        for (const [key, glyph] of glyphs) {
          if (
            glyphs.size - visibleGlyphs <= 128 &&
            textureBytes - visibleBytes <= 2 * 1024 * 1024
          )
            break;
          gl.deleteTexture(glyph.texture);
          textureBytes -= glyph.bytes;
          glyphs.delete(key);
        }
      }
      const near = previous[22];
      const draw = (hidden: ReadonlySet<object> | undefined) => {
        if (meter?.enabled) meter.work('mvtLabelDraws', sprites.length);
        const whole = [{ end: sprites.length, owners: [] }];
        const groups =
          typeof depthTest === 'function'
            ? (batches ??= placements.some((p) => p.footprintId !== undefined)
                ? labelOwnerBatches(
                    placements,
                    gl.drawingBufferWidth,
                    gl.drawingBufferHeight,
                    gl.drawingBufferWidth / size.width,
                    gl.drawingBufferHeight / size.height
                  )
                : whole)
            : whole;
        let i = 0;
        for (const group of groups) {
          const test =
            typeof depthTest === 'function'
              ? depthTest(group.owners)
              : depthTest;
          gl.useProgram(s.program);
          gl.bindVertexArray(null);
          gl.activeTexture(gl.TEXTURE0);
          gl.uniform2f(s.viewport, size.width, size.height);
          gl.uniform1f(s.opacity, opacity);
          if (test) {
            gl.enable(gl.DEPTH_TEST);
            gl.depthFunc(gl.GEQUAL);
          } else gl.disable(gl.DEPTH_TEST);
          gl.depthMask(false);
          gl.disable(gl.CULL_FACE);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          for (; i < group.end; i++) {
            const sprite = sprites[i];
            if (hidden?.has(sprite.label)) continue;
            gl.uniform2fv(s.corners, sprite.corners);
            gl.uniform1f(s.depth, near * sprite.label.inverseDepth);
            gl.bindTexture(gl.TEXTURE_2D, sprite.texture);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          }
        }
      };
      if (prepareOnly) return draw;
      draw(undefined);
    },
    lose: () => {
      clear();
      if (surface) gl.deleteProgram(surface.program);
      surface = undefined;
    },
  };
};
