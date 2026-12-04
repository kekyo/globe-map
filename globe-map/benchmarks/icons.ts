// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createGlobeDataRuntime } from '../src/globe-data.ts';
import { createMeter } from '../src/measurement';
import type { FrameMeasurement } from '../src/measurement';
import type { GlobePoint, IconImage } from '../src/types';

interface Scenario {
  readonly count: number;
  readonly distribution: 'dense' | 'dispersed';
  readonly workload:
    'static' | 'camera' | 'partial' | 'moving' | 'color' | 'shared';
  readonly wasm: 'scalar' | 'simd';
  readonly warmup: number;
  readonly frames: number;
  readonly imageSet: 'single' | 'mixed' | 'pages' | 'overflow';
}

// The same seeded input, CSS viewport and simulation path are used before and
// after the renderer migration. Dispersed groups occupy 1,600 distant cells.
const run = async (scenario: Scenario) => {
  const canvas = document.querySelector('canvas')!;
  const meter = createMeter(() => performance.now());
  let frame = 0,
    origin = 0,
    calls = 0;
  let advance: (index: number, time: number) => void = () => {};
  const samples: (FrameMeasurement & { drawCalls: number })[] = [];
  let done: () => void = () => {};
  const completed = new Promise<void>((resolve) => {
    done = resolve;
  });
  const view = {
    lng: 139.7,
    lat: 35.7,
    z: scenario.distribution === 'dense' ? 10000 : 5000000,
    bearing: 0,
  };
  const runtime = await createGlobeDataRuntime({ wasm: scenario.wasm }, meter);
  const { data } = runtime;
  const globe = runtime.open(
    canvas,
    {
      view,
      // The simulation supplies the complete camera pose for each measured frame.
      cameraMotion: false,
      antialias: false,
      quality: { renderScale: 1, maxPixelRatio: 1 },
    },
    {
      meter,
      beforeFrame: () => {
        if (!meter.enabled) return;
        calls = 0;
        const time = origin + (frame * 1000) / 60;
        advance(frame, time);
        return time;
      },
      afterFrame: (sample) => {
        if (!sample) return;
        if (frame++ >= scenario.warmup)
          samples.push({ ...sample, drawCalls: calls });
        if (samples.length === scenario.frames) {
          done();
          return false;
        }
        globe.schedule();
      },
    }
  );
  const { map } = globe;
  const gl = canvas.getContext('webgl2')!;
  const arrays = gl.drawArraysInstanced.bind(gl),
    elements = gl.drawElements.bind(gl);
  gl.drawArraysInstanced = (...args) => {
    calls++;
    arrays(...args);
  };
  gl.drawElements = (...args) => {
    calls++;
    elements(...args);
  };
  try {
    const initialStart = performance.now();
    let seed = 42;
    const random = (): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 4294967296;
    };
    const points: GlobePoint[] = Array.from(
      { length: scenario.count },
      (_, id) => ({
        id,
        lng:
          view.lng +
          (scenario.distribution === 'dense'
            ? (random() - 0.5) * 0.003
            : ((id % 40) - 19.5) * 0.5 + random() * 0.000001),
        lat:
          view.lat +
          (scenario.distribution === 'dense'
            ? (random() - 0.5) * 0.003
            : ((Math.floor(id / 40) % 40) - 19.5) * 0.5 + random() * 0.000001),
        z: 10 + random() * 0.01,
      })
    );
    const source = data.addSource({ id: 'measurement', type: 'points' });
    const images: IconImage[] = [];
    const imageStart = performance.now();
    for (
      let i = 0;
      i <
      (['pages', 'overflow'].includes(scenario.imageSet)
        ? 130
        : scenario.imageSet === 'mixed'
          ? 12
          : 1);
      i++
    ) {
      const [width, height] =
        scenario.imageSet === 'mixed'
          ? [
              [24, 32],
              [32, 24],
              [48, 48],
              [96, 64],
            ][i % 4]
          : scenario.imageSet === 'overflow'
            ? [96, 96]
            : [24, 32];
      const image = new ImageData(width, height);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const u = (x + 0.5) / width - 0.5,
            v = (y + 0.5) / height;
          if (
            v < 0.6
              ? u * u + ((v - 0.3) * 1.5) ** 2 < 0.45 ** 2
              : Math.abs(u) < (1 - v) * 0.65
          )
            image.data.set([255, 255, 255, 255], (y * width + x) * 4);
        }
      images.push(await data.addIcon({ id: 'image' + i, image }));
    }
    const imageRegistrationMs = performance.now() - imageStart;
    // Keep a four-CSS-pixel bounding square for the before/after submission
    // comparison. The application separately exercises its 24 x 32 pixel pins.
    const layer = map.addLayer({
      id: 'measurement',
      type: 'icons',
      source,
      style: { image: images[0], width: 4, height: 4, color: [1, 0.3, 0.1, 1] },
    });
    if (scenario.workload === 'shared')
      map.addLayer({
        id: 'shared',
        type: 'icons',
        source,
        style: { image: images[0], width: 4, height: 4 },
      });
    source.add(points);
    if (images.length > 1)
      layer.setFeatureStyles(
        points.map((point) => ({
          id: point.id,
          image: images[Number(point.id) % images.length],
        })),
        0
      );
    const movingCount =
      scenario.workload === 'moving'
        ? points.length
        : ['partial', 'shared'].includes(scenario.workload)
          ? points.length / 100
          : 0;
    const targets = points.slice(0, movingCount).map((point) => ({
      id: point.id,
      lng: {
        value: point.lng + 0.0001,
        interpolation: { mode: 'feedback' as const, durationMs: 100000 },
      },
    }));
    await new Promise<void>((resolve) => {
      const off = map.on('idle', () => {
        off();
        resolve();
      });
    });
    const initialMs = performance.now() - initialStart;
    const extension = gl.getExtension('WEBGL_debug_renderer_info');
    const environment = {
      userAgent: navigator.userAgent,
      renderer: extension
        ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER),
      dpr: devicePixelRatio,
      buffer: [canvas.width, canvas.height],
      hidden: document.hidden,
    };
    origin = performance.now();
    if (targets.length) source.updateMany(targets, origin);
    if (scenario.workload === 'color')
      layer.setStyle(
        {
          color: {
            value: [0.2, 0.8, 1, 1],
            interpolation: { mode: 'feedback', durationMs: 100000 },
          },
        },
        origin
      );
    advance = (index, time) => {
      if (scenario.workload === 'camera')
        map.setView(
          {
            bearing: Math.sin((index * Math.PI) / 120) * 25,
            lng:
              view.lng +
              Math.sin((index * Math.PI) / 120) *
                (scenario.distribution === 'dense' ? 0.001 : 0.3),
          },
          time
        );
    };
    meter.enabled = true;
    globe.schedule();
    await completed;
    const error = gl.getError();
    map.release();
    data.release();
    return {
      scenario,
      initialMs,
      imageRegistrationMs,
      environment,
      samples,
      resources: meter.resources(),
      error,
    };
  } finally {
    map.release();
    data.release();
    gl.drawArraysInstanced = arrays;
    gl.drawElements = elements;
  }
};

Object.assign(window, { iconMeasurement: { run } });
