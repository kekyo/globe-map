// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createTestGlobe } from './globe-fixture.ts';
import { createMeter } from '../src/measurement';
import type { FrameMeasurement } from '../src/measurement';
import { createCore } from '../src/core';
import { createCamera } from '../src/camera';
import type { Camera } from '../src/camera.ts';
import { createRequestSelection } from '../src/request-selection.ts';
import { RASTER_PLANES, TILING_EQUIRECTANGULAR } from '../src/layout.ts';
import { createLighting } from '../src/lighting';
import { createProgram } from '../src/renderer';
import { createRasterDisplay } from '../src/raster-display.ts';
import { createRasterGeometry } from '../src/raster-geometry.ts';
import { createRasterTextures } from '../src/raster-textures.ts';
import { createSceneTarget } from '../src/scene-target.ts';
import {
  createLightingUniforms,
  surfaceLighting,
} from '../src/lighting-shader';
import { defaultQuality } from '../src/quality';
import { sampleCanvasPixels } from './canvas-pixels.ts';
import type { GlobeMap, GlobeOptions, WasmVariant } from '../src/types';

const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
let map: GlobeMap | undefined;
const frames: FrameMeasurement[] = [];
const urls: string[] = [];
let cameraClock: { next: number; step: number } | undefined;
let currentMeter: ReturnType<typeof createMeter> | undefined;
let redraw: () => void = () => {};
const mount = async (options: GlobeOptions) => {
  map?.release();
  for (const url of urls) URL.revokeObjectURL(url);
  urls.length = 0;
  frames.length = 0;
  cameraClock = undefined;
  const meter = (currentMeter = createMeter(() => performance.now()));
  meter.enabled = true;
  // The lighting probes sample the next rendered pose. Motion sequences supply their own curves.
  options = { cameraMotion: false, ...options };
  const globe = await createTestGlobe(canvas, options, {
    meter,
    beforeFrame: () => {
      if (!cameraClock) return;
      const time = cameraClock.next;
      cameraClock.next += cameraClock.step;
      return time;
    },
    afterFrame: (sample) => {
      if (sample) frames.push(sample);
    },
  });
  globe.core.setGeometryObservation(true);
  globe.core.setPacketObservation(true);
  globe.core.setDrawObservation(true);
  map = globe.map;
  redraw = globe.schedule;
  return map;
};
const solid = async (color: readonly [number, number, number]) => {
  const image = new OffscreenCanvas(256, 256),
    ctx = image.getContext('2d')!;
  ctx.fillStyle = `rgb(${color.join(',')})`;
  ctx.fillRect(0, 0, 256, 256);
  const url = URL.createObjectURL(await image.convertToBlob());
  urls.push(url);
  const source = map!.data.addSource({
    id: 'surface',
    type: 'raster-xyz',
    tilingScheme: 'web-mercator',
    urlTemplate: url + '#{z}/{x}/{y}',
    tileSize: 256,
    minZoom: 1,
    maxZoom: 1,
  });
  return map!.addLayer({ id: 'surface', type: 'raster', source });
};
const sample = (points: readonly (readonly [number, number])[]) =>
  sampleCanvasPixels(canvas, points);
document.querySelector('#sunlight-apply')!.addEventListener('click', () => {
  const error = document.querySelector('#sunlight-error')!;
  try {
    if (!map) throw new Error('Mount a map first.');
    const utcTimeMs = Date.parse(
      document.querySelector<HTMLInputElement>('#sunlight-utc')!.value
    );
    if (map.getLighting().mode === 'sunlight') map.setSunlightTime(utcTimeMs);
    else
      map.setLighting({
        mode: 'sunlight',
        utcTimeMs,
        ambient: 0.12,
        softness: 0.2,
      });
    error.textContent = '';
  } catch (reason) {
    error.textContent =
      reason instanceof Error ? reason.message : String(reason);
  }
});
const formulaSamples = async () => {
  const core = await createCore('scalar');
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2', {
    antialias: false,
  })!;
  const program = createProgram(
    gl,
    `#version 300 es
  void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`,
    `#version 300 es
  precision highp float;
  ${surfaceLighting}
  uniform vec3 inputNormal;
  uniform vec4 inputColor;
  out vec4 color;
  void main(){color=vec4(illuminate(inputColor.rgb,inputNormal),inputColor.a);}`
  );
  const light = createLightingUniforms(gl, program);
  const normal = gl.getUniformLocation(program, 'inputNormal');
  gl.useProgram(program);
  gl.uniform4f(
    gl.getUniformLocation(program, 'inputColor'),
    0.02,
    0.4,
    0.8,
    0.37
  );
  const values = [];
  let camera: Camera | undefined,
    setting: ReturnType<typeof createLighting> | undefined;
  try {
    camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      1,
      1,
      45
    );
    setting = createLighting(core, { mode: 'none' });
    for (const enabled of [false, true])
      for (const ambient of [0, 0.12, 1])
        for (const softness of [0, 0.2, 1])
          for (const mu of [-1, -0.25, -0.05, 0, 0.05, 0.25, 1]) {
            // This camera's forward-facing fixed light is the world-space +X direction.
            setting.set(
              enabled
                ? {
                    mode: 'fixed',
                    directionToLight: [0, 0, 1],
                    ambient,
                    softness,
                  }
                : { mode: 'none' }
            );
            light(setting.evaluate(camera));
            gl.uniform3f(normal, 7 * mu, 7 * Math.sqrt(1 - mu * mu), 0);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            const pixel = new Uint8Array(4);
            gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
            values.push({ enabled, ambient, softness, mu, pixel: [...pixel] });
          }
    if (gl.getError() !== gl.NO_ERROR)
      throw new Error('Lighting diagnostic produced a WebGL error');
    return values;
  } finally {
    setting?.dispose();
    camera?.dispose();
    gl.deleteProgram(program);
  }
};

// The image is borrowed by this synchronous fixture; the outer test closes it once.
// Real native demand and accepted resources feed the production packet owner without IO.
const normalImages = (
  camera: Camera,
  gl: WebGL2RenderingContext,
  bitmap: ImageBitmap
) => {
  const core = camera.core;
  const textures = createRasterTextures(gl, undefined);
  const requests = createRequestSelection(core);
  let images = 0,
    disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    core.api.gm_images_destroy(images);
    requests.dispose();
    textures.dispose();
  };
  const accepted = (status: number): void => {
    if (status !== 0)
      throw new Error(`Lighting image fixture failed (${status}).`);
  };
  try {
    const display = requests.add();
    requests.select(
      camera,
      {
        tilingScheme: 'equirectangular',
        tileSize: 256,
        minZoom: 0,
        maxZoom: 0,
      },
      1,
      defaultQuality,
      0,
      [{ id: display, visible: true, mode: 1, heightMeters: 0 }]
    );
    const context = core.allocate(2);
    try {
      new Uint8Array(core.memory.buffer, context, 2).set([91, 93]);
      images = core.api.gm_images_create(
        TILING_EQUIRECTANGULAR,
        0,
        0,
        2,
        2,
        2,
        context,
        2
      );
    } finally {
      core.api.free(context);
    }
    if (!images) throw new Error('Lighting image fixture allocation failed.');
    accepted(core.api.gm_images_update_requests(images, requests.pointer));
    accepted(core.api.gm_images_pump(images));
    const count = core.api.gm_images_command_count(images);
    const commands = core
      .integers(core.api.gm_images_commands(images), count * 8)
      .slice();
    const ids = new Set<number>();
    for (let i = 0; i < count; i++) {
      if (commands[i * 8] !== 1)
        throw new Error('Unexpected lighting image command.');
      const id = commands[i * 8 + 1];
      accepted(core.api.gm_images_start(images, id));
      accepted(core.api.gm_images_success(images, id));
      accepted(core.api.gm_images_settle(images, id));
      ids.add(id);
    }
    if (ids.size !== 2)
      throw new Error('Lighting fixture did not adopt both world roots.');
    const binding = {
      images,
      requests: requests.pointer,
      display,
      textures,
      current: () => !disposed,
      image: (id: number): ImageBitmap => {
        if (disposed || !ids.has(id))
          throw new Error('Lighting image is unavailable.');
        return bitmap;
      },
    };
    return {
      packetSource: () => {
        if (disposed)
          throw new Error('Lighting image source has been disposed.');
        return binding;
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
};

// Replace only the supplied mesh normals, retaining production positions, UVs,
// indices, shader programs and draw submission. This catches radial-normal shaders.
const normalSurface = async (variant: WasmVariant) => {
  const core = await createCore(variant);
  const camera = createCamera(
    core,
    { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 0 },
    128,
    128,
    45
  );
  const light = createLighting(core, {
    mode: 'fixed',
    directionToLight: [0, 0, 1],
    ambient: 0.12,
    softness: 0,
  });
  const gl = new OffscreenCanvas(128, 128).getContext('webgl2', {
    antialias: false,
  })!;
  const bytes = new Uint8ClampedArray(256 * 256 * 4);
  for (let i = 0; i < bytes.length; i += 4) bytes.set([160, 120, 80, 255], i);
  const bitmap = await createImageBitmap(new ImageData(bytes, 256, 256));
  const result = [];
  try {
    for (const normal of [undefined, [1, 0, 0], [0, 1, 0], [-1, 0, 0]])
      for (const opacity of [1, 0.5]) {
        const ground = createRasterGeometry(gl, 0, undefined, false, undefined),
          target = createSceneTarget(gl);
        const images = normalImages(camera, gl, bitmap);
        const renderer = createRasterDisplay(
          gl,
          images,
          () => ({ mode: 'terrain' }),
          undefined,
          undefined
        );
        try {
          ground.select(camera, 1, defaultQuality);
          ground.prepare(camera);
          if (normal)
            for (const patch of ground.patches()) {
              const data = patch.mesh.vertices,
                count = data.length / RASTER_PLANES;
              for (let axis = 0; axis < 3; axis++)
                data.fill(normal[axis], (5 + axis) * count, (6 + axis) * count);
            }
          renderer.prepare(camera, ground);
          const frame = light.evaluate(camera);
          target.begin();
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
          ground.renderDepth(frame);
          renderer.render(frame, defaultQuality, opacity, ground, target);
          target.present();
          const pixel = new Uint8Array(4);
          gl.readPixels(64, 64, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          if (gl.getError() !== gl.NO_ERROR)
            throw new Error(
              'Production raster normal test produced a WebGL error'
            );
          result.push({ normal, opacity, pixel: [...pixel] });
        } finally {
          renderer.dispose();
          ground.dispose();
          images.dispose();
          target.dispose();
        }
      }
    return result;
  } finally {
    bitmap.close();
    light.dispose();
    camera.dispose();
  }
};

Object.assign(window, {
  lightingHarness: {
    mount,
    solid,
    sample,
    formulaSamples,
    normalSurface,
    frames,
    canvas,
    resources: () => currentMeter!.resources(),
    redraw: () => redraw(),
    // Advance the native animation once per painted driver frame, independent of GPU throughput.
    beginCameraSequence: (step: number) => {
      cameraClock = { next: performance.now(), step };
    },
    cameraTime: () => cameraClock!.next,
    get map() {
      return map;
    },
  },
});
