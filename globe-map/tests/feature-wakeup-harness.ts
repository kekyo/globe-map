// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createTestGlobe } from './globe-fixture.ts';
import { createMeter } from '../src/measurement.ts';

// Advance browser frames and delayed callbacks explicitly. The globe, native clock,
// geometry source and idle events still follow their ordinary production entry points.
const drive = async (manual: boolean) => {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:96px;height:96px;display:block;';
  document.body.append(canvas);
  const start = performance.now() + 100;
  let now = start,
    logical = 50,
    token = 0,
    continuing = true;
  const raf = window.requestAnimationFrame,
    cancel = window.cancelAnimationFrame;
  const timeout = window.setTimeout,
    clear = window.clearTimeout;
  const frames = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, { due: number; callback: () => void }>();
  window.requestAnimationFrame = (callback) => {
    frames.set(++token, callback);
    return token;
  };
  window.cancelAnimationFrame = (id) => {
    frames.delete(id);
  };
  window.setTimeout = ((callback: () => void, delay: number) => {
    timers.set(++token, { due: now + delay, callback });
    return token;
  }) as typeof window.setTimeout;
  window.clearTimeout = (id) => {
    if (typeof id === 'number') timers.delete(id);
  };
  const originalNow = Object.getOwnPropertyDescriptor(performance, 'now');
  Object.defineProperty(performance, 'now', {
    configurable: true,
    value: () => now,
  });
  let dispose: (() => void) | undefined;
  const tick = (time: number) => {
    now = start + time;
    for (const [id, timer] of [...timers])
      if (timer.due <= now) {
        timers.delete(id);
        timer.callback();
      }
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback(now));
  };
  try {
    const { map } = await createTestGlobe(
      canvas,
      {
        stars: { enabled: false },
        antialias: false,
        view: { lng: 0, lat: 0, z: 100_000, bearing: 0, pitch: 0 },
      },
      manual
        ? {
            meter: createMeter(() => now),
            beforeFrame: () => logical,
            afterFrame: () => continuing,
          }
        : undefined
    );
    dispose = map.release;
    const source = map.data.addSource({ type: 'vector', id: 'source' });
    source.replaceGeometry({
      features: [
        { id: 1, properties: { top: 10 } },
        { id: 2, properties: { top: 15 } },
      ],
      paths: [],
      coordinates: new Float64Array(),
    });
    const layer = map.addLayer({
      id: 'blocks',
      source,
      type: 'fill',
      extrusion: { heightProperty: 'top' },
    });
    let renders = 0,
      idles = 0;
    map.on('render', () => {
      renders++;
    });
    map.on('idle', () => {
      idles++;
    });
    tick(0);
    renders = 0;
    idles = 0;
    const current = () => ({
      frames: frames.size,
      due: [...timers.values()].map((t) => t.due - start),
      renders,
      idles,
    });
    if (manual) {
      layer.setFeatureExtrusionScale(1, 7, 50_050);
      tick(100);
      const scheduled = current();
      continuing = false;
      tick(101);
      const paused = current();
      return { scheduled, paused };
    }
    layer.setFeatureExtrusionScale(1, 2, start + 5000);
    layer.setFeatureExtrusionScale(2, 3, start + 9000);
    tick(1);
    const waiting = current();
    tick(4999);
    const before = current();
    tick(5000);
    const first = {
      ...current(),
      scale: layer.getFeatureExtrusionInterpolationState(1)?.current,
    };
    tick(9000);
    const last = {
      ...current(),
      scale: layer.getFeatureExtrusionInterpolationState(2)?.current,
    };
    layer.setFeatureExtrusionScale(1, 4, start + 30_000);
    tick(9001);
    const armed = current();
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    const lost = current();
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    tick(9002);
    const restored = current();
    map.release();
    return {
      waiting,
      before,
      first,
      last,
      armed,
      lost,
      restored,
      disposed: current(),
    };
  } finally {
    dispose?.();
    window.requestAnimationFrame = raf;
    window.cancelAnimationFrame = cancel;
    window.setTimeout = timeout;
    window.clearTimeout = clear;
    if (originalNow) Object.defineProperty(performance, 'now', originalNow);
    else Reflect.deleteProperty(performance, 'now');
    canvas.remove();
  }
};
/** @returns Real map render/idle events and scheduled callbacks at controlled wall and benchmark times. */
export const observeHeightWakeups = async () => ({
  browser: await drive(false),
  manual: await drive(true),
});
