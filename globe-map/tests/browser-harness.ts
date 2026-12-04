// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createTestGlobe } from './globe-fixture.ts';
import { createMeter } from '../src/measurement.ts';
import { attachPointerControls } from '../src/controls';
import type { PointerControls } from '../src/controls';
import type { GlobeMap, GlobeOptions, IconImage } from '../src/types';
import { sampleCanvasPixels } from './canvas-pixels.ts';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
let map: GlobeMap;
let controls: PointerControls | undefined;
let white: IconImage | undefined;
let previousFrame: number | undefined;
let motionTime = 0;
const startVideoMotion = () => {
  motionTime = performance.now();
  previousFrame = motionTime;
  return motionTime;
};
const videoFrameTime = () => {
  if (previousFrame === undefined) return;
  const now = performance.now();
  // A slow compositor must still draw intermediate positions in the video.
  motionTime += Math.min(now - previousFrame, 50);
  previousFrame = now;
  return motionTime;
};
const mount = async (
  options: GlobeOptions,
  clock: 'video' | undefined = undefined
): Promise<GlobeMap> => {
  controls?.release();
  map?.release();
  previousFrame = undefined;
  // Geometry and placement fixtures sample the frame immediately following a camera command.
  options = { cameraMotion: false, ...options };
  map =
    clock === 'video'
      ? (
          await createTestGlobe(canvas, options, {
            meter: createMeter(() => performance.now()),
            beforeFrame: videoFrameTime,
            afterFrame: () => {},
          })
        ).map
      : (await createTestGlobe(canvas, options, undefined)).map;
  white = undefined;
  return map;
};

// Read pixels synchronously from the render notification, before the browser
// discards the default framebuffer. No preserveDrawingBuffer production cost.
const sample = (points: readonly (readonly [number, number])[]) =>
  sampleCanvasPixels(canvas, points);

Object.assign(window, {
  harness: {
    mount,
    startVideoMotion,
    sample,
    whiteIcon: async () => {
      white ??= await map.data.addIcon({
        id: 'test-white',
        image: new ImageData(new Uint8ClampedArray(4).fill(255), 1, 1),
      });
      return white;
    },
    showPin: async () => {
      const image = await map.data.addIcon({
        id: 'driver-pin',
        image: '/assets/drop-pin.svg',
      });
      const source = map.data.addSource({ id: 'driver-pin', type: 'points' });
      source.add([
        { id: 'pin', lng: map.getView().lng, lat: map.getView().lat, z: 0 },
      ]);
      const layer = map.addLayer({
        id: 'driver-pin',
        type: 'icons',
        source,
        style: {
          image,
          width: 24,
          height: 32,
          anchor: [0.5, 1],
          color: [1, 0.3, 0.1, 1],
        },
      });
      return { image, source, layer };
    },
    get map() {
      return map;
    },
    canvas,
    connect: () => {
      controls?.release();
      controls = attachPointerControls(map, canvas);
      return controls;
    },
  },
});
