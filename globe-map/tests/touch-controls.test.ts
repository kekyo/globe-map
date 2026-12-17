// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attachPointerControls,
  type PointerControlsOptions,
} from '../src/controls.ts';
import { createCore } from '../src/core.ts';
import { bindPointerInput } from '../src/pointer-bindings.ts';
import type { CameraMotionOptions, GlobeMap, GlobeView } from '../src/types.ts';
import { createViewState } from '../src/view-state.ts';

const initial = { lng: 137, lat: 35, z: 5000, bearing: 0, pitch: 35 };

const mount = async (
  wasm: 'scalar' | 'simd',
  options: PointerControlsOptions,
  motion: false | CameraMotionOptions,
  start: GlobeView
) => {
  const core = await createCore(wasm);
  const clock = core.api.gm_clock_create();
  const view = createViewState(
    core,
    clock,
    start,
    { minAltitude: 100, maxAltitude: 50_000_000 },
    800,
    600,
    45,
    motion
  );
  const map = {} as GlobeMap;
  const unbind = bindPointerInput(map, () => view.createPointerInput());
  const captured = new Set<number>();
  const frames = new Map<number, FrameRequestCallback>();
  let handle = 0;
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => {
    frames.set(++handle, f);
    return handle;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  // A non-uniform transform, a border and padding expose viewport/content mixups.
  vi.stubGlobal('getComputedStyle', () => ({
    width: '800px',
    height: '600px',
    boxSizing: 'content-box',
    borderLeftWidth: '2px',
    borderRightWidth: '2px',
    borderTopWidth: '2px',
    borderBottomWidth: '2px',
    paddingLeft: '8px',
    paddingRight: '8px',
    paddingTop: '3px',
    paddingBottom: '3px',
  }));
  const canvas = Object.assign(new EventTarget(), {
    style: { touchAction: '', cursor: '' },
    tabIndex: -1,
    focus: vi.fn(),
    clientWidth: 816,
    clientHeight: 606,
    getBoundingClientRect: () => ({
      left: 20,
      top: 30,
      width: 1640,
      height: 915,
    }),
    setPointerCapture: (id: number) => captured.add(id),
    hasPointerCapture: (id: number) => captured.has(id),
    releasePointerCapture: (id: number) => captured.delete(id),
  }) as unknown as HTMLCanvasElement;
  const controls = attachPointerControls(map, canvas, options);
  return {
    controls,
    canvas,
    captured,
    view,
    send: (
      type: string,
      pointerId: number,
      x: number,
      y: number,
      stamp: number
    ) => {
      const event = Object.assign(new Event(type), {
        pointerId,
        isPrimary: pointerId === 1,
        pointerType: 'touch',
        button: 0,
        clientX: 20 + (x + 10) * 2,
        clientY: 30 + (y + 5) * 1.5,
      });
      Object.defineProperty(event, 'timeStamp', { value: stamp });
      canvas.dispatchEvent(event);
    },
    frame: () => {
      for (const [id, callback] of [...frames]) {
        frames.delete(id);
        callback(performance.now());
      }
    },
    dispose: () => {
      controls.release();
      unbind();
      view.dispose();
      core.api.gm_clock_destroy(clock);
      expect(captured.size).toBe(0);
      expect(frames.size).toBe(0);
    },
  };
};

afterEach(() => vi.unstubAllGlobals());

describe.each(['scalar', 'simd'] as const)('%s touch controls', (wasm) => {
  it('opens and closes around an off-centre point in canvas coordinates', async () => {
    const f = await mount(wasm, {}, false, initial);
    try {
      const point = { x: 520, y: 390 };
      const anchor = f.view.camera.unproject(point)!;
      f.send('pointerdown', 1, 470, 390, 0);
      f.send('pointerdown', 2, 570, 390, 10);
      expect(f.captured.size).toBe(2);
      for (const span of [200, 100]) {
        f.send('pointermove', 2, 520 + span / 2, 390, 20);
        f.send('pointermove', 1, 520 - span / 2, 390, 20);
        f.frame();
        expect(f.view.getView().z).toBeCloseTo((5000 * 100) / span, 5);
        const p = f.view.camera.project(anchor)!;
        expect(p.x).toBeCloseTo(point.x, 2);
        expect(p.y).toBeCloseTo(point.y, 2);
      }
    } finally {
      f.dispose();
    }
  });

  it.each([1, 2])(
    'flushes the pinch and continues the pan when finger %s lifts first',
    async (lift) => {
      const f = await mount(wasm, {}, {}, initial);
      try {
        f.send('pointerdown', 1, 250, 300, 0);
        f.send('pointermove', 1, 300, 300, 15);
        f.send('pointermove', 1, 350, 300, 30);
        const before = f.view.getView();
        expect(before.lng).not.toBe(initial.lng);
        f.send('pointerdown', 2, 450, 300, 31);
        expect(f.view.getView()).toEqual(before);
        f.send('pointermove', 1, 300, 300, 32);
        f.send('pointermove', 2, 500, 300, 32);
        f.send('pointerup', lift, lift === 1 ? 300 : 500, 300, 33);
        const after = f.view.getView();
        expect(after.z).toBeCloseTo(2500, 5);
        const other = 3 - lift,
          x = other === 1 ? 300 : 500;
        expect([...f.captured]).toEqual([other]);
        f.send('lostpointercapture', lift, 0, 0, 33);
        f.frame();
        expect(f.view.getView()).toEqual(after);
        const anchor = f.view.camera.unproject({ x, y: 300 })!;
        f.send('pointermove', other, x + 10, 300, 36);
        expect(f.view.camera.project(anchor)!.x).toBeCloseTo(x + 10, 2);
        f.send('pointerup', other, x + 10, 300, 37);
        expect(f.view.moving()).toBe(false);
      } finally {
        f.dispose();
      }
    }
  );
});
