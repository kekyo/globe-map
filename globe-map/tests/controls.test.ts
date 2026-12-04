// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { bindPointerInput } from '../src/pointer-bindings.ts';
import { createCore } from '../src/core';
const core = await createCore('auto');
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { attachPointerControls } from '../src/controls';
import { createLayerEngine } from '../src/layer-engine';
import { createViewState } from '../src/view-state';
import type { GlobeMap, GlobeView, CameraMotionOptions } from '../src/types';
import type { CoordinateCore } from '../src/core';

const limits = { minAltitude: 100, maxAltitude: 50_000_000 };
const initialView = { lng: 0, lat: 0, z: 1_000_000, bearing: 0, pitch: 20 };
// The map object is only the bridge identity; all numeric state belongs to the real engine.
const fixture = (
  native: CoordinateCore,
  initial: GlobeView,
  motion: false | CameraMotionOptions = false
) => {
  const engine = createLayerEngine(
    native,
    {} as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const view = createViewState(
    native,
    engine.clock,
    initial,
    limits,
    800,
    600,
    45,
    motion
  );
  engine.attachView(view);
  const map = {} as GlobeMap;
  const unbind = bindPointerInput(map, () => view.createPointerInput());
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  return {
    map,
    view,
    time: (time: number) => now.mockReturnValue(time),
    advance: (time: number) => {
      now.mockReturnValue(time);
      engine.advance(time);
    },
    dispose: () => {
      try {
        unbind();
        engine.dispose();
      } finally {
        now.mockRestore();
      }
      expect([...native.doubles(native.api.gm_controls_memory(), 2)]).toEqual([
        0, 0,
      ]);
    },
  };
};

beforeAll(() => {
  vi.stubGlobal('getComputedStyle', (canvas: HTMLCanvasElement) => ({
    width: `${canvas.clientWidth}px`,
    height: `${canvas.clientHeight}px`,
    boxSizing: 'content-box',
    borderLeftWidth: '0px',
    borderRightWidth: '0px',
    borderTopWidth: '0px',
    borderBottomWidth: '0px',
    paddingLeft: '0px',
    paddingRight: '0px',
    paddingTop: '0px',
    paddingBottom: '0px',
  }));
});
afterAll(() => {
  vi.unstubAllGlobals();
});

it.each([0, 1, 2])(
  'routes Ctrl+wheel to altitude independently of pointer position in delta mode %s',
  (deltaMode) => {
    const f = fixture(core, { ...initialView, z: 2000, bearing: 37 }),
      { map, view } = f;
    const surface = Object.assign(
      new EventTarget(),
      { focus: () => {}, tabIndex: -1 },
      {
        style: { touchAction: '', cursor: '' },
        clientWidth: 800,
        clientHeight: 600,
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          width: 800,
          height: 600,
        }),
        hasPointerCapture: () => false,
      }
    ) as unknown as HTMLCanvasElement;
    const controls = attachPointerControls(map, surface);
    try {
      const factor = Math.exp([1, 16, 600][deltaMode] * 0.0015);
      for (const [clientX, clientY] of [
        [400, 300],
        [500, 350],
        [0, 0],
      ]) {
        const before = view.getView();
        const event = Object.assign(new Event('wheel', { cancelable: true }), {
          ctrlKey: true,
          deltaY: 1,
          deltaMode,
          clientX,
          clientY,
        });
        surface.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(view.getView().z).toBeCloseTo(before.z * factor, 8);
        expect(view.getView()).toMatchObject({
          lng: before.lng,
          lat: before.lat,
          bearing: before.bearing,
          pitch: before.pitch,
        });
      }
      const anchor = view.camera.unproject({ x: 500, y: 350 })!,
        before = view.getView();
      surface.dispatchEvent(
        Object.assign(new Event('wheel', { cancelable: true }), {
          ctrlKey: false,
          deltaY: 1,
          deltaMode,
          clientX: 500,
          clientY: 350,
        })
      );
      expect(view.getView().z).toBeCloseTo(before.z * factor, 8);
      const projected = view.camera.project(anchor)!;
      expect(Math.hypot(projected.x - 500, projected.y - 350)).toBeLessThan(
        0.00001
      );
      const stopped = view.getView();
      controls.release();
      surface.dispatchEvent(
        Object.assign(new Event('wheel'), {
          ctrlKey: true,
          deltaY: 1,
          deltaMode,
        })
      );
      expect(view.getView()).toEqual(stopped);
    } finally {
      controls.release();
      f.dispose();
    }
  }
);

it('applies wheel and pitch deltas to the gesture-time view while the last published view is older', () => {
  const f = fixture(core, { ...initialView, z: 1000 }),
    { map, view } = f;
  const interpolation = { mode: 'feedback' as const, durationMs: 100 };
  view.setView(
    {
      pitch: { value: 60, interpolation },
      z: { value: 3000, interpolation },
      bearing: { value: 180, interpolation },
    },
    0
  );
  f.time(50);
  expect(view.getView()).toMatchObject({ pitch: 20, z: 1000, bearing: 0 });
  expect(view.read(50)).toMatchObject({
    pitch: { current: 40 },
    z: { current: 2000 },
    bearing: { current: 90 },
  });
  const surface = Object.assign(
    new EventTarget(),
    { focus: () => {}, tabIndex: -1 },
    {
      style: { touchAction: '', cursor: '' },
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
      }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
    }
  ) as unknown as HTMLCanvasElement;
  const controls = attachPointerControls(map, surface);
  try {
    surface.dispatchEvent(
      Object.assign(new Event('pointerdown'), {
        pointerId: 1,
        button: 0,
        isPrimary: true,
        ctrlKey: true,
        clientX: 400,
        clientY: 200,
      })
    );
    surface.dispatchEvent(
      Object.assign(new Event('pointermove'), {
        pointerId: 1,
        button: 0,
        isPrimary: true,
        ctrlKey: true,
        clientX: 500,
        clientY: 100,
      })
    );
    expect(view.getView().pitch).toBe(45);
    expect(view.getView().bearing).toBe(90);
    surface.dispatchEvent(
      Object.assign(new Event('wheel', { cancelable: true }), {
        deltaY: Math.log(0.5) / 0.0015,
        deltaMode: 0,
        clientX: 400,
        clientY: 300,
      })
    );
    expect(view.getView().z).toBeCloseTo(1000, 10);
  } finally {
    controls.release();
    f.dispose();
  }
});

it.each([
  ['scalar', 1],
  ['scalar', 1.5],
  ['simd', 1],
  ['simd', 1.5],
] as const)(
  'ignores horizontal Ctrl-drags and maps vertical distance from the start to pitch in %s at scale %s',
  async (variant, scale) => {
    const native = await createCore(variant);
    const initial = {
      lng: 139.7,
      lat: 35.7,
      z: 1_000_000,
      bearing: 350,
      pitch: 20,
    };
    const f = fixture(native, initial),
      { view, map } = f;
    let time = 0;
    const surface = Object.assign(new EventTarget(), {
      focus: () => {},
      tabIndex: -1,
      style: { touchAction: '', cursor: '' },
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({
        left: 25,
        top: 75,
        width: 800 * scale,
        height: 600 * scale,
      }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
    }) as unknown as HTMLCanvasElement;
    const controls = attachPointerControls(map, surface);
    const pointer = (type: string, x: number, y: number) =>
      surface.dispatchEvent(
        Object.assign(new Event(type), {
          pointerId: 1,
          button: 0,
          isPrimary: true,
          ctrlKey: true,
          clientX: 25 + x * scale,
          clientY: 75 + y * scale,
        })
      );
    try {
      pointer('pointerdown', 400, 300);
      pointer('pointermove', 500, 300);
      expect(view.getView()).toEqual(initial);
      pointer('pointermove', 600, 300);
      expect(view.getView()).toEqual(initial);
      pointer('pointermove', 600, 200);
      expect(view.getView()).toMatchObject({
        z: initial.z,
        bearing: 350,
        pitch: 45,
      });
      // Repeated events and elapsed time at the same Y must not add more tilt.
      for (let i = 0; i < 5; i++) pointer('pointermove', 600, 200);
      time = 1000;
      f.advance(time);
      expect(view.getView().pitch).toBe(45);
      pointer('pointermove', 600, 260);
      expect(view.getView().pitch).toBe(30);
      pointer('pointermove', 600, 300);
      expect(view.getView().pitch).toBe(20);
      // Clipping must not lose the original drag baseline, at either limit.
      pointer('pointermove', 600, -1000);
      expect(view.getView().pitch).toBeCloseTo(
        (Math.asin(6378137 / (6378137 + initial.z)) * 180) / Math.PI - 0.1,
        10
      );
      pointer('pointermove', 600, 300);
      expect(view.getView().pitch).toBe(20);
      pointer('pointermove', 600, 1000);
      expect(view.getView().pitch).toBe(0);
      pointer('pointermove', 600, 300);
      expect(view.getView()).toMatchObject({
        z: initial.z,
        bearing: 350,
        pitch: initial.pitch,
      });
      pointer('pointerup', 600, 300);
      pointer('pointerdown', 400, 300);
      pointer('pointermove', 440, 280);
      expect(view.getView()).toMatchObject({
        z: initial.z,
        bearing: 350,
        pitch: 25,
      });
    } finally {
      controls.release();
      f.dispose();
    }
  }
);

it.each([1, 1.5])(
  'locks the initial drag mode despite Ctrl changes and releases captured input at scale %s',
  (scale) => {
    const f = fixture(core, { ...initialView, bearing: 90 }),
      { map, view } = f;
    const surface = Object.assign(new EventTarget(), {
      focus: () => {},
      tabIndex: -1,
      style: { touchAction: '', cursor: '' },
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({
        left: 25,
        top: 75,
        width: 800 * scale,
        height: 600 * scale,
      }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
    }) as unknown as HTMLCanvasElement;
    const controls = attachPointerControls(map, surface);
    const pointer = (
      type: string,
      x: number,
      y: number,
      ctrlKey: boolean,
      id: number
    ) =>
      surface.dispatchEvent(
        Object.assign(new Event(type), {
          pointerId: id,
          button: 0,
          isPrimary: true,
          ctrlKey,
          clientX: 25 + x * scale,
          clientY: 75 + y * scale,
        })
      );
    const anchor = view.camera.unproject({ x: 400, y: 300 })!;
    const at = (x: number, y: number) => {
      const p = view.camera.project(anchor)!;
      expect(Math.hypot(p.x - x, p.y - y)).toBeLessThan(0.00001);
    };
    try {
      pointer('pointerdown', 400, 300, false, 1);
      pointer('pointermove', 410, 310, false, 1);
      at(410, 310);
      const beforeOther = view.getView();
      pointer('pointermove', 600, 100, true, 2);
      expect(view.getView()).toEqual(beforeOther);
      pointer('pointermove', 450, 270, true, 1);
      expect(view.getView()).toMatchObject({ pitch: 20, bearing: 90 });
      at(450, 270);
      pointer('pointermove', 455, 275, false, 1);
      at(455, 275);
      pointer('pointerup', 455, 275, false, 1);
      pointer('pointerdown', 455, 275, true, 1);
      pointer('pointermove', 475, 255, false, 1);
      expect(view.getView()).toMatchObject({ pitch: 25, bearing: 90 });
      pointer('pointercancel', 475, 255, true, 1);
      const cancelled = view.getView();
      pointer('pointermove', 500, 400, true, 1);
      expect(view.getView()).toEqual(cancelled);
      controls.release();
      pointer('pointerdown', 400, 300, true, 1);
      pointer('pointermove', 600, 100, true, 1);
      expect(view.getView()).toEqual(cancelled);
    } finally {
      controls.release();
      f.dispose();
    }
  }
);

it.each([
  ['scalar', 1],
  ['scalar', 1.5],
  ['simd', 1],
  ['simd', 1.5],
] as const)(
  'keeps the grabbed surface point on its starting vertical line during Ctrl-drags in %s at scale %s',
  async (variant, scale) => {
    const native = await createCore(variant);
    const initial = {
      lng: 899.7,
      lat: 35.7,
      z: 1_000_000,
      bearing: 37,
      pitch: 20,
    };
    const f = fixture(native, initial),
      { view, map } = f;
    let time = 0;
    const surface = Object.assign(new EventTarget(), {
      focus: () => {},
      tabIndex: -1,
      style: { touchAction: '', cursor: '' },
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({
        left: 25,
        top: 75,
        width: 800 * scale,
        height: 600 * scale,
      }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
    }) as unknown as HTMLCanvasElement;
    const controls = attachPointerControls(map, surface);
    const origin = { x: 450, y: 350 },
      anchor = view.camera.unproject(origin)!;
    const pointer = (type: string, x: number, y: number) =>
      surface.dispatchEvent(
        Object.assign(new Event(type), {
          pointerId: 1,
          button: 0,
          isPrimary: true,
          ctrlKey: true,
          clientX: 25 + x * scale,
          clientY: 75 + y * scale,
        })
      );
    try {
      expect(anchor).not.toBeNull();
      pointer('pointerdown', origin.x, origin.y);
      for (const [x, y] of [
        [450, 340],
        [450, 320],
        [450, 310],
        [450, 320],
        [450, 340],
        [450, 350],
        [450, 370],
        [450, 350],
        [610, 350],
        [440, 340],
        [430, 330],
        [450, 350],
        [460, 370],
        [450, 350],
      ]) {
        pointer('pointermove', x, y);
        const actual = view.camera.project(anchor)!;
        expect(actual).not.toBeNull();
        expect(Math.hypot(actual.x - origin.x, actual.y - y)).toBeLessThan(
          0.00001
        );
        expect(view.getView()).toMatchObject({
          z: initial.z,
          bearing: initial.bearing,
          pitch: initial.pitch + (origin.y - y) * 0.25,
        });
        const stopped = view.getView();
        for (let i = 0; i < 3; i++) pointer('pointermove', x, y);
        time += 100;
        f.advance(time);
        expect(view.getView()).toEqual(stopped);
      }
      expect(view.getView().lng).toBeCloseTo(initial.lng, 9);
      expect(view.getView().lat).toBeCloseTo(initial.lat, 9);
      pointer('pointerup', origin.x, origin.y);
    } finally {
      controls.release();
      f.dispose();
    }
  }
);

it('drags through multiple revolutions, clamps the poles, handles wheel units and detaches', () => {
  const f = fixture(core, {
      pitch: 0,
      lng: 179,
      lat: 0,
      z: 12_000_000,
      bearing: 0,
    }),
    { map, view } = f;
  let captured: number | undefined;
  const surface = Object.assign(
    new EventTarget(),
    { focus: () => {}, tabIndex: -1 },
    {
      style: { touchAction: 'auto', cursor: 'crosshair' },
      clientHeight: 600,
      clientWidth: 800,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
      }),
      setPointerCapture: (id: number) => {
        captured = id;
      },
      hasPointerCapture: (id: number) => captured === id,
      releasePointerCapture: () => {
        captured = undefined;
      },
    }
  ) as unknown as HTMLCanvasElement;
  const controls = attachPointerControls(map, surface);
  const pointer = (type: string, x: number, y: number, id: number): void => {
    surface.dispatchEvent(
      Object.assign(new Event(type), {
        pointerId: id,
        button: 0,
        isPrimary: true,
        clientX: x,
        clientY: y,
      })
    );
  };
  try {
    pointer('pointerdown', 0, 0, 1);
    pointer('pointerdown', 100, 100, 2);
    pointer('pointermove', -5000, 0, 1);
    expect(view.getView().lng).toBeGreaterThan(899);
    pointer('pointermove', -5000, 10000, 1);
    expect(view.getView().lat).toBeCloseTo(85.0511287798066, 12);
    pointer('pointercancel', -5000, 10000, 1);
    const cancelled = view.getView();
    pointer('pointermove', 0, 0, 1);
    expect(view.getView()).toEqual(cancelled);
    for (let i = 0; i < 10; i++)
      surface.dispatchEvent(
        Object.assign(new Event('wheel', { cancelable: true }), {
          deltaY: -1000,
          deltaMode: 1,
          clientX: 0,
          clientY: 0,
        })
      );
    expect(view.getView().z).toBe(100);
    for (let i = 0; i < 10; i++)
      surface.dispatchEvent(
        Object.assign(new Event('wheel', { cancelable: true }), {
          deltaY: 10,
          deltaMode: 2,
          clientX: 0,
          clientY: 0,
        })
      );
    expect(view.getView().z).toBe(50_000_000);
    controls.release();
    controls.release();
    const disposed = view.getView();
    pointer('pointerdown', 0, 0, 1);
    pointer('pointermove', 100, 100, 1);
    surface.dispatchEvent(
      Object.assign(new Event('wheel'), { deltaY: -100, deltaMode: 0 })
    );
    expect(view.getView()).toEqual(disposed);
    expect(surface.style.touchAction).toBe('auto');
    expect(surface.style.cursor).toBe('crosshair');
  } finally {
    controls.release();
    f.dispose();
  }
});

it.each([
  [1, 0],
  [1, 1],
  [1, 2],
  [1.5, 0],
  [1.5, 1],
  [1.5, 2],
])(
  'zooms toward the wheel position on a canvas scaled by %s with delta mode %s',
  (scale, deltaMode) => {
    const initial = {
      pitch: 0,
      lng: 899.9,
      lat: 35.7,
      z: 12_000_000,
      bearing: 37,
    };
    const f = fixture(core, initial),
      { map, view } = f;
    const surface = Object.assign(
      new EventTarget(),
      { focus: () => {}, tabIndex: -1 },
      {
        style: { touchAction: '', cursor: '' },
        clientWidth: 800,
        clientHeight: 600,
        getBoundingClientRect: () => ({
          left: 125,
          top: 75,
          width: 800 * scale,
          height: 600 * scale,
        }),
        hasPointerCapture: () => false,
      }
    ) as unknown as HTMLCanvasElement;
    const controls = attachPointerControls(map, surface);
    try {
      // Wheel events carry their own position; no preceding pointer move is needed.
      for (const point of [
        { x: 450, y: 330 },
        { x: 430, y: 345 },
      ]) {
        const anchor = view.camera.unproject(point)!;
        for (const pixels of [-160, -80, 80, 160]) {
          const before = view.getView().z;
          const event = Object.assign(
            new Event('wheel', { cancelable: true }),
            {
              deltaMode,
              deltaY:
                pixels / (deltaMode === 1 ? 16 : deltaMode === 2 ? 600 : 1),
              clientX: 125 + point.x * scale,
              clientY: 75 + point.y * scale,
            }
          );
          surface.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(true);
          expect(view.getView().z).toBeCloseTo(
            before * Math.exp(pixels * 0.0015),
            6
          );
          expect(view.getView().bearing).toBe(initial.bearing);
          const actual = view.camera.project(anchor)!;
          expect(
            Math.hypot(actual.x - point.x, actual.y - point.y)
          ).toBeLessThan(0.00001);
        }
      }
    } finally {
      controls.release();
      f.dispose();
    }
  }
);

it.each([-80, 80])(
  'keeps a grabbed point attached throughout a drag at latitude %s on an offset, scaled canvas',
  (lat) => {
    const f = fixture(core, {
        pitch: 0,
        lng: 899.9,
        lat,
        z: 12_000_000,
        bearing: 37,
      }),
      { map, view } = f;
    const camera = view.camera;
    const origin = { x: 435, y: lat > 0 ? 340 : 260 };
    const anchor = camera.unproject(origin)!;
    const surface = Object.assign(
      new EventTarget(),
      { focus: () => {}, tabIndex: -1 },
      {
        style: { touchAction: 'auto', cursor: 'crosshair' },
        clientWidth: 800,
        clientHeight: 600,
        getBoundingClientRect: () => ({
          left: 125,
          top: 75,
          width: 1200,
          height: 900,
        }),
        setPointerCapture: () => {},
        hasPointerCapture: () => false,
      }
    ) as unknown as HTMLCanvasElement;
    const controls = attachPointerControls(map, surface);
    const pointer = (type: string, point: { x: number; y: number }): void => {
      surface.dispatchEvent(
        Object.assign(new Event(type), {
          pointerId: 1,
          button: 0,
          isPrimary: true,
          clientX: 125 + point.x * 1.5,
          clientY: 75 + point.y * 1.5,
        })
      );
    };
    try {
      pointer('pointerdown', origin);
      for (let step = 1; step <= 30; step++) {
        const destination = {
          x: origin.x + step,
          y: origin.y - (Math.sign(lat) * step) / 2,
        };
        pointer('pointermove', destination);
        const actual = camera.project(anchor)!;
        expect(actual).not.toBeNull();
        expect(
          Math.hypot(actual.x - destination.x, actual.y - destination.y)
        ).toBeLessThan(0.00001);
      }
      pointer('pointerup', origin);
    } finally {
      controls.release();
      f.dispose();
    }
  }
);

it('focuses the map on primary dragging and restores its focus settings on disposal', () => {
  const f = fixture(core, initialView);
  const surface = Object.assign(new EventTarget(), {
    tabIndex: -1,
    focus: vi.fn(),
    style: { touchAction: '', cursor: '' },
    clientWidth: 800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
  }) as unknown as HTMLCanvasElement;
  const controls = attachPointerControls(f.map, surface);
  try {
    expect(surface.tabIndex).toBe(0);
    surface.dispatchEvent(
      Object.assign(new Event('pointerdown'), {
        button: 0,
        isPrimary: true,
        pointerId: 1,
        clientX: 400,
        clientY: 300,
      })
    );
    expect(surface.focus).toHaveBeenCalledWith({ preventScroll: true });
    controls.release();
    expect(surface.tabIndex).toBe(-1);
  } finally {
    controls.release();
    f.dispose();
  }
});

it.each([
  ['scalar', 1, 0],
  ['scalar', 1.5, 0],
  ['simd', 1, 0],
  ['simd', 1.5, 0],
  ['scalar', 1, 20],
  ['scalar', 1.5, 20],
  ['simd', 1, 20],
  ['simd', 1.5, 20],
] as const)(
  'keeps the picked viewport centre fixed across revolutions in %s at scale %s and pitch %s',
  async (variant, scale, pitch) => {
    const native = await createCore(variant);
    const initial = {
      lng: 899.7,
      lat: 35.7,
      z: 1_000_000,
      bearing: 350,
      pitch,
    };
    const f = fixture(native, initial),
      { view, map } = f;
    let time = 0;
    const surface = Object.assign(new EventTarget(), {
      focus: () => {},
      tabIndex: -1,
      style: { touchAction: '', cursor: '' },
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({
        left: 25,
        top: 75,
        width: 800 * scale,
        height: 600 * scale,
      }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
    }) as unknown as HTMLCanvasElement;
    const controls = attachPointerControls(map, surface);
    const pointer = (type: string, x: number, y: number) =>
      surface.dispatchEvent(
        Object.assign(new Event(type), {
          pointerId: 1,
          button: 0,
          isPrimary: true,
          shiftKey: true,
          clientX: 25 + x * scale,
          clientY: 75 + y * scale,
        })
      );
    const radius = 80,
      origin = { x: 400, y: 300 - radius },
      anchor = view.camera.unproject({ x: 400, y: 300 })!;
    try {
      pointer('pointerdown', origin.x, origin.y);
      for (let step = 1; step <= 48; step++) {
        const angle = ((-90 + step * 15) * Math.PI) / 180;
        const actualRadius = [80, 120, 60][step % 3];
        pointer(
          'pointermove',
          400 + actualRadius * Math.cos(angle),
          300 + actualRadius * Math.sin(angle)
        );
        const actual = view.camera.project(anchor)!;
        expect(Math.hypot(actual.x - 400, actual.y - 300)).toBeLessThan(
          0.00001
        );
        expect(view.getView().bearing).toBeCloseTo(
          initial.bearing - step * 15,
          9
        );
        expect(view.getView()).toMatchObject({ pitch, z: initial.z });
        const stopped = view.getView();
        // Changing only the radius, and then waiting, must leave the camera still.
        pointer(
          'pointermove',
          400 + 160 * Math.cos(angle),
          300 + 160 * Math.sin(angle)
        );
        time += 100;
        f.advance(time);
        expect(view.getView()).toEqual(stopped);
      }
      expect(view.getView().lng).toBeCloseTo(initial.lng, 9);
      expect(view.getView().lat).toBeCloseTo(initial.lat, 9);
    } finally {
      controls.release();
      f.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'pauses rotation at and across the center and rebases without moving the anchor in %s',
  async (variant) => {
    const native = await createCore(variant);
    const initial = {
      lng: 139.7,
      lat: 35.7,
      z: 1_000_000,
      bearing: 0,
      pitch: 20,
    };
    const f = fixture(native, initial),
      { view, map } = f;
    const surface = Object.assign(new EventTarget(), {
      focus: () => {},
      tabIndex: -1,
      style: { touchAction: '', cursor: '' },
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
      }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
    }) as unknown as HTMLCanvasElement;
    const controls = attachPointerControls(map, surface);
    const pointer = (type: string, x: number, y: number) =>
      surface.dispatchEvent(
        Object.assign(new Event(type), {
          pointerId: 1,
          button: 0,
          isPrimary: true,
          shiftKey: true,
          clientX: x,
          clientY: y,
        })
      );
    try {
      for (const x of [400, 407.9]) {
        pointer('pointerdown', x, 300);
        pointer('pointermove', 500, 300);
        pointer('pointermove', 400, 400);
        expect(view.getView()).toEqual(initial);
        pointer('pointerup', 400, 400);
      }
      pointer('pointerdown', 500, 300);
      const anchor = view.camera.unproject({ x: 400, y: 300 })!;
      pointer('pointermove', 400, 400);
      expect(view.getView().bearing).toBeCloseTo(-90, 9);
      const stopped = view.getView();
      for (const [x, y] of [
        [407.9, 300],
        [400, 300],
        [300, 300],
      ]) {
        pointer('pointermove', x, y);
        expect(view.getView()).toEqual(stopped);
      }
      pointer('pointermove', 400, 200);
      expect(view.getView().bearing).toBeCloseTo(-180, 9);
      const projected = view.camera.project(anchor)!;
      expect(projected.x).toBeCloseTo(400, 7);
      expect(projected.y).toBeCloseTo(300, 7);
      const beforeCrossing = view.getView();
      // A fast move may cross the dead zone without delivering an event inside it.
      pointer('pointermove', 400, 400);
      expect(view.getView()).toEqual(beforeCrossing);
      pointer('pointermove', 500, 300);
      expect(view.getView().bearing).toBeCloseTo(-90, 9);
      pointer('pointerup', 500, 300);
      // The edge of the 8 CSS-pixel dead zone is usable.
      pointer('pointerdown', 408, 300);
      pointer('pointermove', 416, 300);
      pointer('pointermove', 400, 316);
      expect(view.getView().bearing).toBeCloseTo(-180, 9);
    } finally {
      controls.release();
      f.dispose();
    }
  }
);

it.each(['Control', 'Shift'])(
  'selects the first held modifier (%s) and keeps it until release',
  (first) => {
    const f = fixture(core, { ...initialView, bearing: 10 }),
      { map, view } = f;
    const window = new EventTarget(),
      held = new Set<string>();
    const surface = Object.assign(new EventTarget(), {
      ownerDocument: { defaultView: window },
      focus: () => {},
      tabIndex: -1,
      style: { touchAction: '', cursor: '' },
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
      }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
    }) as unknown as HTMLCanvasElement;
    const controls = attachPointerControls(map, surface);
    const key = (type: string, key: string, repeat: boolean) => {
      if (type === 'keydown') held.add(key);
      else held.delete(key);
      window.dispatchEvent(
        Object.assign(new Event(type), {
          key,
          repeat,
          ctrlKey: held.has('Control'),
          shiftKey: held.has('Shift'),
        })
      );
    };
    const pointer = (type: string, x: number, y: number) =>
      surface.dispatchEvent(
        Object.assign(new Event(type), {
          pointerId: 1,
          button: 0,
          isPrimary: true,
          ctrlKey: held.has('Control'),
          shiftKey: held.has('Shift'),
          clientX: x,
          clientY: y,
        })
      );
    const second = first === 'Control' ? 'Shift' : 'Control';
    try {
      key('keydown', first, false);
      key('keydown', second, false);
      key('keydown', first, true);
      const anchor = view.camera.unproject({
        x: first === 'Control' ? 500 : 400,
        y: 300,
      })!;
      pointer('pointerdown', 500, 300);
      pointer('pointermove', 400, 260);
      const projected = view.camera.project(anchor)!;
      expect(
        Math.hypot(
          projected.x - (first === 'Control' ? 500 : 400),
          projected.y - (first === 'Control' ? 260 : 300)
        )
      ).toBeLessThan(0.00001);
      expect(view.getView().pitch).toBe(first === 'Control' ? 30 : 20);
      expect(view.getView().bearing).toBeCloseTo(
        first === 'Shift' ? 100 : 10,
        9
      );
      key('keyup', first, false);
      pointer('pointermove', 400, 200);
      expect(view.getView().pitch).toBe(first === 'Control' ? 45 : 20);
      expect(view.getView().bearing).toBeCloseTo(
        first === 'Shift' ? 100 : 10,
        9
      );
      pointer('pointerup', 400, 200);
      const previous = view.getView();
      pointer('pointerdown', 500, 300);
      pointer('pointermove', 400, 260);
      pointer('pointerup', 400, 260);
      expect(view.getView().pitch).toBe(
        previous.pitch + (second === 'Control' ? 10 : 0)
      );
      expect(view.getView().bearing).toBeCloseTo(
        previous.bearing + (second === 'Shift' ? 90 : 0),
        9
      );
    } finally {
      controls.release();
      f.dispose();
    }
  }
);

it('clears held modifiers and captured input on window blur and detaches keyboard listeners', () => {
  let captured = false;
  const f = fixture(core, initialView),
    { map, view } = f;
  const window = new EventTarget();
  const surface = Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: window },
    focus: () => {},
    tabIndex: -1,
    style: { touchAction: '', cursor: '' },
    clientWidth: 800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    setPointerCapture: () => {
      captured = true;
    },
    hasPointerCapture: () => captured,
    releasePointerCapture: () => {
      captured = false;
    },
  }) as unknown as HTMLCanvasElement;
  const controls = attachPointerControls(map, surface);
  const key = (key: string) =>
    window.dispatchEvent(
      Object.assign(new Event('keydown'), {
        key,
        ctrlKey: key === 'Control',
        shiftKey: key === 'Shift',
      })
    );
  const pointer = (type: string, x: number, y: number) =>
    surface.dispatchEvent(
      Object.assign(new Event(type), {
        pointerId: 1,
        button: 0,
        isPrimary: true,
        ctrlKey: true,
        shiftKey: true,
        clientX: x,
        clientY: y,
      })
    );
  try {
    key('Shift');
    key('Control');
    pointer('pointerdown', 500, 300);
    window.dispatchEvent(new Event('blur'));
    expect(captured).toBe(false);
    pointer('pointermove', 400, 260);
    expect(view.getView()).toMatchObject({ pitch: 20, bearing: 0 });
    key('Control');
    key('Shift');
    pointer('pointerdown', 500, 300);
    pointer('pointermove', 400, 260);
    expect(view.getView().pitch).toBe(30);
    expect(view.getView().bearing).toBe(0);
    controls.release();
    expect(captured).toBe(false);
    key('Shift');
    pointer('pointerdown', 500, 300);
    pointer('pointermove', 400, 260);
    expect(view.getView()).toMatchObject({ pitch: 30, bearing: 0 });
  } finally {
    controls.release();
    f.dispose();
  }
});

it.each(['Control', 'Shift'])(
  'keeps %s priority while its other physical key is still held',
  (first) => {
    const window = new EventTarget();
    const f = fixture(core, initialView),
      { map, view } = f;
    const surface = Object.assign(new EventTarget(), {
      ownerDocument: { defaultView: window },
      focus: () => {},
      tabIndex: -1,
      style: { touchAction: '', cursor: '' },
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
      }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
    }) as unknown as HTMLCanvasElement;
    const controls = attachPointerControls(map, surface);
    try {
      window.dispatchEvent(Object.assign(new Event('keydown'), { key: first }));
      window.dispatchEvent(
        Object.assign(new Event('keydown'), {
          key: first === 'Control' ? 'Shift' : 'Control',
        })
      );
      window.dispatchEvent(Object.assign(new Event('keydown'), { key: first }));
      window.dispatchEvent(
        Object.assign(new Event('keyup'), {
          key: first,
          ctrlKey: true,
          shiftKey: true,
        })
      );
      for (const [type, x, y] of [
        ['pointerdown', 500, 300],
        ['pointermove', 400, 260],
      ] as const)
        surface.dispatchEvent(
          Object.assign(new Event(type), {
            pointerId: 1,
            button: 0,
            isPrimary: true,
            ctrlKey: true,
            shiftKey: true,
            clientX: x,
            clientY: y,
          })
        );
      expect(view.getView().pitch).toBe(first === 'Control' ? 30 : 20);
      expect(view.getView().bearing).toBeCloseTo(first === 'Shift' ? 90 : 0, 9);
    } finally {
      controls.release();
      f.dispose();
    }
  }
);

it.each(['Control', 'Shift'])(
  'recognizes %s held before the first observed keydown as the earlier modifier',
  (first) => {
    const window = new EventTarget();
    const f = fixture(core, initialView),
      { map, view } = f;
    const surface = Object.assign(new EventTarget(), {
      ownerDocument: { defaultView: window },
      focus: () => {},
      tabIndex: -1,
      style: { touchAction: '', cursor: '' },
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
      }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
    }) as unknown as HTMLCanvasElement;
    const controls = attachPointerControls(map, surface);
    try {
      window.dispatchEvent(
        Object.assign(new Event('keydown'), {
          key: first === 'Control' ? 'Shift' : 'Control',
          ctrlKey: true,
          shiftKey: true,
        })
      );
      for (const [type, x, y] of [
        ['pointerdown', 500, 300],
        ['pointermove', 400, 260],
      ] as const)
        surface.dispatchEvent(
          Object.assign(new Event(type), {
            pointerId: 1,
            button: 0,
            isPrimary: true,
            ctrlKey: true,
            shiftKey: true,
            clientX: x,
            clientY: y,
          })
        );
      expect(view.getView().pitch).toBe(first === 'Control' ? 30 : 20);
      expect(view.getView().bearing).toBeCloseTo(first === 'Shift' ? 90 : 0, 9);
    } finally {
      controls.release();
      f.dispose();
    }
  }
);

it('uses recent input timestamps for release motion at 15 and 60 FPS, including coalesced delivery', () => {
  const run = (
    fps: number,
    batch: boolean,
    distance: number,
    releaseLag: number,
    interval: number,
    inertia = true,
    missingDistance = 0
  ) => {
    const f = fixture(core, initialView, { durationMs: 0, inertia });
    const canvas = Object.assign(new EventTarget(), {
      focus: () => {},
      tabIndex: -1,
      style: {},
      clientWidth: 800,
      clientHeight: 600,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
      }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
    }) as unknown as HTMLCanvasElement;
    const controls = attachPointerControls(f.map, canvas);
    const make = (type: string, x: number, time: number) => {
      const e = Object.assign(new Event(type), {
        clientX: x,
        clientY: 300,
        pointerId: 1,
        isPrimary: true,
        button: 0,
      });
      Object.defineProperty(e, 'timeStamp', { value: time });
      return e;
    };
    try {
      canvas.dispatchEvent(make('pointerdown', 400, 0));
      const moves = [1, 2, 3, 4].map((i) =>
        make('pointermove', 400 + (distance * i) / 4, interval * i)
      );
      // Handler execution may bunch up even though the underlying device samples did not.
      f.time(200);
      if (batch) {
        const e = make('pointermove', 400 + distance, interval * 4);
        Object.assign(e, { getCoalescedEvents: () => moves });
        canvas.dispatchEvent(e);
      } else for (const e of moves) canvas.dispatchEvent(e);
      const ground = f.view.camera.unproject({ x: 400 + distance, y: 300 })!;
      const atRelease = f.view.getView();
      f.time(201);
      canvas.dispatchEvent(
        make(
          'pointerup',
          400 + distance + missingDistance,
          interval * 4 + releaseLag
        )
      );
      canvas.dispatchEvent(
        make('lostpointercapture', 400 + distance, interval * 4 + releaseLag)
      );
      for (let t = 201; t < 1000; t += 1000 / fps) f.advance(t);
      f.advance(1000);
      return {
        travel: f.view.camera.project(ground)!.x - (400 + distance),
        view: f.view.getView(),
        atRelease,
      };
    } finally {
      controls.release();
      f.dispose();
    }
  };
  const slow = run(15, false, 40, 2, 12),
    fast = run(60, true, 40, 2, 12);
  expect(slow.travel).toBeGreaterThan(3);
  expect(slow.travel).toBeLessThanOrEqual(50.001);
  expect(slow.view).toEqual(fast.view);
  for (const r of [
    run(60, false, 2, 1, 12),
    run(60, false, 40, 100, 12),
    run(15, false, 40, 2, 80),
    run(15, false, 40, 1, 12, false),
    run(60, true, 40, 1, 12, true, -100),
  ])
    expect(r.view).toEqual(r.atRelease);
});
