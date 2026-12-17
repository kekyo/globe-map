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
import type {
  CameraMotionOptions,
  GlobeMap,
  GlobeView,
  ScreenPoint,
} from '../src/types.ts';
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
  const zoomBy = vi.fn((factor: number, point: ScreenPoint) =>
    view.zoomBy(factor, point, performance.now())
  );
  const map = { zoomBy } as unknown as GlobeMap;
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
    zoomBy,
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

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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

  it.each([1, -1])(
    'waits for deliberate twist, then follows reversals across the angle seam (%s)',
    async (sign) => {
      const f = await mount(wasm, {}, {}, initial);
      try {
        const turn = (type: string, angle: number, span: number) => {
          const rad = ((175 + sign * angle) * Math.PI) / 180;
          const x = (span * Math.cos(rad)) / 2,
            y = (span * Math.sin(rad)) / 2;
          f.send(type, 1, 400 - x, 300 - y, 0);
          f.send(type, 2, 400 + x, 300 + y, 0);
          f.frame();
        };
        turn('pointerdown', 0, 120);
        for (const [angle, rotation] of [
          [5, 0],
          [-5, 0],
          [10, 0],
          [15, 0],
          [20, 5],
          [30, 15],
          [28, 13],
        ]) {
          turn('pointermove', angle, 120);
          expect(f.view.getView().bearing).toBeCloseTo(-sign * rotation, 7);
        }
        turn('pointermove', 80, 35);
        expect(f.view.getView().z).toBeCloseTo((5000 * 120) / 35, 5);
        turn('pointermove', 130, 100);
        expect(f.view.getView().bearing).toBeCloseTo(-sign * 13, 7);
        turn('pointermove', 131, 100);
        expect(f.view.getView().bearing).toBeCloseTo(-sign * 14, 7);
        f.send('pointerup', 1, 400, 300, 45);
        f.send('pointerup', 2, 400, 300, 46);
        expect(f.view.moving()).toBe(false);
      } finally {
        f.dispose();
      }
    }
  );

  it.each([1, 2])(
    'groups parallel events in either order without unlocking rotation (finger %s first)',
    async (id) => {
      const f = await mount(wasm, {}, false, initial);
      try {
        f.send('pointerdown', 1, 340, 300, 0);
        f.send('pointerdown', 2, 460, 300, 0);
        for (const contact of [id, 3 - id])
          f.send('pointermove', contact, contact === 1 ? 340 : 460, 260, 10);
        expect(f.view.getView()).toEqual(initial);
        f.frame();
        f.send('pointermove', 2, 460, 265, 20);
        f.frame();
        expect(f.view.getView().bearing).toBe(0);
      } finally {
        f.dispose();
      }
    }
  );

  it.each([false, {}] as const)(
    'moves a single anchor with scale and rotation, even if one finger is stationary (motion %j)',
    async (motion) => {
      const f = await mount(wasm, {}, motion, initial);
      try {
        const anchor = f.view.camera.unproject({ x: 450, y: 360 })!;
        f.send('pointerdown', 1, 400, 360, 0);
        f.send('pointerdown', 2, 500, 360, 0);
        f.send('pointermove', 2, 560, 480, 20);
        f.frame();
        const v = f.view.getView(),
          point = f.view.camera.project(anchor)!;
        expect(v.z).toBeCloseTo(2500, 5);
        expect(v.bearing).toBeCloseTo(
          15 - (Math.atan2(120, 160) * 180) / Math.PI,
          6
        );
        expect(point.x).toBeCloseTo(480, 2);
        expect(point.y).toBeCloseTo(420, 2);
        expect(f.view.moving()).toBe(false);
        f.view.zoomBy(0.5, { x: 480, y: 420 }, performance.now());
        expect(f.view.moving()).toBe(motion !== false);
      } finally {
        f.dispose();
      }
    }
  );

  it('keeps the rotation guard through a rounded 15 degree round trip', async () => {
    const f = await mount(wasm, {}, false, initial);
    try {
      f.send('pointerdown', 1, 130, 310, 0);
      f.send('pointerdown', 2, 270, 310, 0);
      // Chrome on Pixel 6 reported these coordinates for a 140 px span at 15 degrees.
      f.send('pointermove', 2, 267.61480712890625, 328.11737060546875, 10);
      f.send('pointermove', 1, 132.38519287109375, 291.8826599121094, 10);
      f.frame();
      f.send('pointermove', 1, 130, 310, 20);
      f.send('pointermove', 2, 270, 310, 20);
      f.frame();
      expect(f.view.getView().bearing).toBe(0);
      // Once rotation does start, small corrections must remain possible.
      for (const angle of [15.01, 15.0095]) {
        const rad = (angle * Math.PI) / 180;
        f.send(
          'pointermove',
          1,
          200 - 70 * Math.cos(rad),
          310 - 70 * Math.sin(rad),
          30
        );
        f.send(
          'pointermove',
          2,
          200 + 70 * Math.cos(rad),
          310 + 70 * Math.sin(rad),
          30
        );
        f.frame();
        expect(f.view.getView().bearing).toBeCloseTo(15 - angle, 7);
      }
    } finally {
      f.dispose();
    }
  });

  it('rebases coincident contacts without a jump', async () => {
    const f = await mount(wasm, {}, false, initial);
    try {
      f.send('pointerdown', 1, 340, 300, 0);
      f.send('pointerdown', 2, 460, 300, 0);
      for (const x of [400, 460]) {
        f.send('pointermove', 1, x, 300, 10);
        f.send('pointermove', 2, 800 - x, 300, 10);
        f.frame();
        expect(f.view.getView()).toEqual(initial);
      }
    } finally {
      f.dispose();
    }
  });

  // Sampled displacements from two-finger tilts on a Pixel 6.
  it.each([
    {
      span: 240,
      steps: [
        [0, -2, 0, 0],
        [-2, -8, 0, 0],
        [-5, -25, 0, 0],
        [-6, -30, -1, -3],
        [-6, -32, -2, -5],
      ],
    },
    {
      span: 204,
      steps: [
        [0, 0, -2, 0],
        [0, -1, -4, -4],
        [0, -4, -5, -6],
        // Fractional CSS box dimensions can make 5 CSS pixels slightly larger.
        [-1, -7, -5.000005, -8],
        [-4, -14, -6, -18],
      ],
    },
    {
      span: 266,
      steps: [
        [1, 5, 0, 0],
        [1, 9, -1, 1],
        [3, 14, -1, 4],
        [4, 27, -2, 14],
      ],
    },
  ])(
    'tilts despite staggered starts or sideways jitter at $span px',
    async ({ span, steps }) => {
      const f = await mount(wasm, {}, false, initial);
      try {
        const left = 400 - span / 2,
          right = 400 + span / 2;
        f.send('pointerdown', 1, left, 300, 0);
        f.send('pointerdown', 2, right, 300, 0);
        for (const [x1, y1, x2, y2] of steps) {
          f.send('pointermove', 1, left + x1, 300 + y1, 10);
          f.send('pointermove', 2, right + x2, 300 + y2, 10);
          f.frame();
          expect(f.view.getView().z).toBe(5000);
          expect(f.view.getView().bearing).toBe(0);
          if (y1 === 0 || y2 === 0) expect(f.view.getView()).toEqual(initial);
        }
        const [, y1, , y2] = steps.at(-1)!;
        expect(f.view.getView().pitch).toBeCloseTo(
          initial.pitch - (y1 + y2) / 8,
          6
        );
      } finally {
        f.dispose();
      }
    }
  );

  it('zooms promptly when one finger opens a vertical pinch', async () => {
    const f = await mount(wasm, {}, false, initial);
    try {
      f.send('pointerdown', 1, 400, 240, 0);
      f.send('pointerdown', 2, 400, 360, 0);
      f.send('pointermove', 2, 400, 372, 10);
      f.frame();
      expect(f.view.getView().z).toBeCloseTo((5000 * 120) / 132, 5);
      f.send('pointermove', 1, 400, 270, 20);
      f.send('pointermove', 2, 400, 402, 20);
      f.frame();
      expect(f.view.getView().pitch).toBe(initial.pitch);
    } finally {
      f.dispose();
    }
  });

  it('honours a low rotation threshold when only one finger starts moving', async () => {
    const f = await mount(
      wasm,
      { touch: { rotationThreshold: 2 } },
      false,
      initial
    );
    try {
      f.send('pointerdown', 1, 300, 300, 0);
      f.send('pointerdown', 2, 500, 300, 0);
      f.send('pointermove', 2, 500, 310, 10);
      f.frame();
      expect(f.view.getView().bearing).toBeCloseTo(
        2 - (Math.atan2(10, 200) * 180) / Math.PI,
        5
      );
      expect(f.view.getView().pitch).toBe(initial.pitch);
    } finally {
      f.dispose();
    }
  });

  it('locks pitch to the initial vertical motion and restores the starting angle after clamping', async () => {
    const f = await mount(wasm, {}, {}, initial);
    try {
      f.send('pointerdown', 1, 340, 300, 0);
      f.send('pointerdown', 2, 460, 300, 0);
      for (const [x, y, pitch] of [
        [0, 297, 35],
        [0, 260, 45],
        [12, 30, 87],
        [0, 300, 35],
        [0, 480, 0],
      ]) {
        f.send('pointermove', 1, 340 - x, y, 10);
        f.send('pointermove', 2, 460 + x, y, 10);
        f.frame();
        const v = f.view.getView();
        if (y === 30) {
          expect(v.pitch).toBeGreaterThan(80);
          expect(v.pitch).toBeLessThan(90);
        } else expect(v.pitch).toBeCloseTo(pitch, 6);
        expect(v.bearing).toBe(0);
        expect(v.z).toBe(5000);
      }
    } finally {
      f.dispose();
    }
  });

  it.each([
    [310, 300, 490, 300],
    [370, 270, 490, 270],
    [340, 320, 460, 280],
  ])(
    'keeps a pinch, diagonal pan or twist from turning into pitch (%s)',
    async (x1, y1, x2, y2) => {
      const f = await mount(wasm, {}, false, initial);
      try {
        f.send('pointerdown', 1, 340, 300, 0);
        f.send('pointerdown', 2, 460, 300, 0);
        for (const offset of [0, -40]) {
          f.send('pointermove', 1, x1, y1 + offset, 10);
          f.send('pointermove', 2, x2, y2 + offset, 10);
          f.frame();
          expect(f.view.getView().pitch).toBe(initial.pitch);
        }
        expect(f.view.getView().lat).not.toBe(initial.lat);
      } finally {
        f.dispose();
      }
    }
  );

  it('honours altitude limits over space and when pinching near the polar horizon', async () => {
    const start = { ...initial, lat: 85, z: 40_000_000, pitch: 0 };
    const f = await mount(wasm, {}, false, start);
    try {
      expect(f.view.camera.unproject({ x: 400, y: 40 })).toBeNull();
      f.send('pointerdown', 1, 300, 40, 0);
      f.send('pointerdown', 2, 500, 40, 0);
      f.send('pointermove', 1, 350, 40, 10);
      f.send('pointermove', 2, 450, 40, 10);
      f.frame();
      expect(f.view.getView()).toEqual({ ...start, z: 50_000_000 });
      f.send('pointermove', 1, 330, 40, 20);
      f.send('pointermove', 2, 430, 40, 20);
      f.frame();
      const polarLongitude = f.view.getView().lng;
      expect(polarLongitude).not.toBe(start.lng);
      f.send('pointercancel', 1, 330, 40, 30);
      f.send('pointerdown', 1, 340, 224, 40);
      f.send('pointerdown', 2, 460, 224, 40);
      for (const half of [72, 50, 60]) {
        f.send('pointermove', 1, 400 - half, 224, 50);
        f.send('pointermove', 2, 400 + half, 224, 50);
        f.frame();
        const v = f.view.getView();
        expect(v.lat).toBeLessThanOrEqual(85.052);
        expect(Math.abs(v.lng - polarLongitude)).toBeLessThan(30);
        expect(v.z).toBeLessThanOrEqual(50_000_000);
      }
    } finally {
      f.dispose();
    }
  });

  it.each([
    [300, 24, true],
    [301, 24, false],
    [300, 25, false],
  ] as const)(
    'distinguishes taps %i ms and %i px apart',
    async (delay, distance, double) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const onTap = vi.fn();
      const f = await mount(wasm, { touch: { onTap } }, false, initial);
      try {
        const point = { x: 440 + distance, y: 320 };
        const anchor = f.view.camera.unproject(point)!;
        f.send('pointerdown', 1, 440, 320, 0);
        f.send('pointerup', 1, 440, 320, 10);
        expect(onTap).not.toHaveBeenCalled();
        f.send('pointerdown', 1, point.x, point.y, delay);
        f.send('pointerup', 1, point.x, point.y, delay + 10);
        vi.advanceTimersByTime(500);
        if (double) {
          expect(f.zoomBy).toHaveBeenCalledExactlyOnceWith(0.5, point);
          expect(f.view.getView().z).toBe(2500);
          expect(f.view.camera.project(anchor)!.x).toBeCloseTo(point.x, 2);
          expect(onTap).not.toHaveBeenCalled();
        } else {
          expect(onTap.mock.calls).toEqual([[{ x: 440, y: 320 }], [point]]);
          expect(f.zoomBy).not.toHaveBeenCalled();
        }
      } finally {
        f.dispose();
      }
    }
  );

  it.each([true, false])(
    'reports a single tap once with slight movement, double tap enabled %s',
    async (doubleTapZoom) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const onTap = vi.fn();
      const f = await mount(
        wasm,
        { touch: { doubleTapZoom, onTap } },
        {},
        initial
      );
      try {
        f.send('pointerdown', 1, 410, 310, 0);
        f.send('pointermove', 1, 414, 310, 20);
        f.send('pointerup', 1, 413, 310, 30);
        expect(onTap).toHaveBeenCalledTimes(doubleTapZoom ? 0 : 1);
        vi.advanceTimersByTime(350);
        expect(onTap).toHaveBeenCalledExactlyOnceWith({ x: 413, y: 310 });
        expect(f.view.getView()).toEqual(initial);
        expect(f.view.moving()).toBe(false);
      } finally {
        f.dispose();
      }
    }
  );

  it.each([
    'pinch',
    'drag',
    'pointercancel',
    'lostpointercapture',
    'blur',
    'release',
  ])('discards tap candidates after %s', async (action) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onTap = vi.fn();
    const f = await mount(wasm, { touch: { onTap } }, {}, initial);
    try {
      f.send('pointerdown', 1, 400, 300, 0);
      f.send('pointerup', 1, 400, 300, 10);
      if (action === 'release') f.controls.release();
      else {
        f.send('pointerdown', 1, 400, 300, 20);
        if (action === 'pinch') {
          f.send('pointerdown', 2, 500, 300, 40);
          f.send('pointermove', 2, 600, 300, 50);
          f.send('pointerup', 2, 600, 300, 60);
        } else if (action === 'drag') {
          f.send('pointermove', 1, 410, 300, 40);
          f.send('pointermove', 1, 400, 300, 60);
        } else f.send(action, 1, 400, 300, 40);
        f.send('pointerup', 1, 400, 300, 70);
      }
      vi.advanceTimersByTime(500);
      expect(onTap).not.toHaveBeenCalled();
      expect(f.zoomBy).not.toHaveBeenCalled();
    } finally {
      f.dispose();
    }
  });

  it.each([true, false])(
    'uses the configured inertia only for a fast single-finger pan (%s)',
    async (inertia) => {
      const f = await mount(wasm, {}, { inertia }, initial);
      try {
        f.send('pointerdown', 1, 300, 300, 0);
        f.send('pointermove', 1, 316, 300, 16);
        f.send('pointermove', 1, 332, 300, 32);
        f.send('pointerup', 1, 332, 300, 36);
        expect(f.view.getView().lng).not.toBe(initial.lng);
        expect(f.view.moving()).toBe(inertia);
        f.send('pointerdown', 1, 332, 300, 40);
        expect(f.view.moving()).toBe(false);
      } finally {
        f.dispose();
      }
    }
  );

  it('honours the altitude floor and camera interpolation on double tap', async () => {
    const f = await mount(wasm, {}, {}, { ...initial, z: 150 });
    try {
      for (const t of [0, 100]) {
        f.send('pointerdown', 1, 400, 300, t);
        f.send('pointerup', 1, 400, 300, t + 10);
      }
      expect(f.view.moving()).toBe(true);
      expect(f.view.read(undefined).z.target).toBe(100);
    } finally {
      f.dispose();
    }
  });

  it('keeps the second contact eligible for a single tap when the first timer expires', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onTap = vi.fn();
    const f = await mount(wasm, { touch: { onTap } }, false, initial);
    try {
      f.send('pointerdown', 1, 400, 300, 0);
      f.send('pointerup', 1, 400, 300, 10);
      vi.advanceTimersByTime(280);
      f.send('pointerdown', 1, 400, 300, 290);
      vi.advanceTimersByTime(50);
      f.send('pointerup', 1, 400, 300, 340);
      vi.advanceTimersByTime(350);
      expect(onTap).toHaveBeenCalledTimes(2);
    } finally {
      f.dispose();
    }
  });

  it.each([undefined, true, false])(
    'reserves one finger for page scroll and respects cooperative pitch %s',
    async (pitch) => {
      const f = await mount(
        wasm,
        { touch: { mode: 'cooperative', pitch } },
        {},
        initial
      );
      try {
        expect(f.canvas.style.touchAction).toBe('pan-y');
        f.send('pointerdown', 1, 340, 360, 0);
        f.send('pointermove', 1, 340, 320, 10);
        f.send('pointermove', 1, 340, 300, 20);
        expect(f.canvas.focus).not.toHaveBeenCalled();
        expect(f.view.getView()).toEqual(initial);
        f.send('pointerdown', 2, 460, 300, 30);
        f.send('pointermove', 1, 340, 260, 40);
        f.send('pointermove', 2, 460, 260, 40);
        f.frame();
        const moved = f.view.getView();
        expect(moved.lat).not.toBe(initial.lat);
        expect(moved.pitch).toBe(pitch ? 45 : 35);
        f.send('pointerup', 1, 340, 260, 45);
        f.send('pointermove', 2, 460, 240, 55);
        f.send('pointermove', 2, 460, 220, 70);
        f.send('pointerup', 2, 460, 220, 72);
        expect(f.view.getView()).toEqual(moved);
        expect(f.view.moving()).toBe(false);
      } finally {
        f.dispose();
      }
    }
  );

  it.each([
    [false, true, 0, 5000, -45],
    [true, false, 0, 5000 / Math.SQRT2, 0],
    [true, true, 35, 5000 / Math.SQRT2, -10],
    [true, true, 45, 5000 / Math.SQRT2, 0],
  ] as const)(
    'configures zoom %s, rotation %s and threshold %i independently',
    async (zoom, rotate, rotationThreshold, z, bearing) => {
      const f = await mount(
        wasm,
        { touch: { zoom, rotate, rotationThreshold } },
        false,
        initial
      );
      try {
        const anchor = f.view.camera.unproject({ x: 400, y: 300 })!;
        f.send('pointerdown', 1, 350, 300, 0);
        f.send('pointerdown', 2, 450, 300, 0);
        f.send('pointermove', 1, 390, 250, 30);
        f.send('pointermove', 2, 490, 350, 30);
        f.frame();
        const v = f.view.getView();
        expect(v.z).toBeCloseTo(z, 5);
        expect(v.bearing).toBeCloseTo(bearing, 6);
        expect(f.view.camera.project(anchor)!.x).toBeCloseTo(440, 2);
      } finally {
        f.dispose();
      }
    }
  );

  it.each(['pointercancel', 'lostpointercapture', 'blur', 'release'])(
    'drops both captures and queued changes on %s',
    async (action) => {
      const f = await mount(
        wasm,
        { touch: { mode: 'cooperative' } },
        {},
        initial
      );
      try {
        f.send('pointerdown', 1, 350, 300, 0);
        f.send('pointerdown', 2, 450, 300, 0);
        f.send('pointermove', 2, 550, 320, 10);
        if (action === 'release') f.controls.release();
        else f.send(action, 2, 550, 320, 11);
        f.frame();
        expect(f.captured.size).toBe(0);
        expect(f.view.getView()).toEqual(initial);
        f.controls.release();
        expect(f.canvas.style.touchAction).toBe('');
        expect(f.canvas.tabIndex).toBe(-1);
        expect(f.canvas.style.cursor).toBe('');
      } finally {
        f.dispose();
      }
    }
  );
});

it.each([
  { mode: 'unknown' },
  { rotationThreshold: -1 },
  { rotationThreshold: Number.NaN },
  { rotationThreshold: Infinity },
])('rejects invalid touch settings before opening the map %j', (touch) => {
  expect(() =>
    attachPointerControls(
      {} as GlobeMap,
      {} as HTMLCanvasElement,
      { touch } as PointerControlsOptions
    )
  ).toThrow(RangeError);
});
