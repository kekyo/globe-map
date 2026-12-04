// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createCore, createCoreFacade } from '../src/core.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createViewState } from '../src/view-state.ts';
import { attachPointerControls } from '../src/controls.ts';
import { bindPointerInput } from '../src/pointer-bindings.ts';
import type { GlobeMap } from '../src/types.ts';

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
afterAll(() => vi.unstubAllGlobals());

const surface = () => {
  const window = new EventTarget(),
    style = { touchAction: 'pan-y', cursor: 'crosshair' };
  let captured: number | undefined;
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: window },
    tabIndex: -1,
    focus: vi.fn(),
    clientWidth: 800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    setPointerCapture: (id: number) => {
      captured = id;
    },
    hasPointerCapture: (id: number) => captured === id,
    releasePointerCapture: (id: number) => {
      captured = undefined;
      // Browsers may synchronously report capture loss while disposal is in progress.
      canvas.dispatchEvent(
        Object.assign(new Event('lostpointercapture'), { pointerId: id })
      );
    },
  }) as unknown as HTMLCanvasElement;
  const readStyle = vi.fn(() => style);
  Object.defineProperty(canvas, 'style', { get: readStyle });
  return { canvas, window, style, readStyle, captured: () => captured };
};
const fixture = async (variant: 'scalar' | 'simd') => {
  const native = await createCore(variant);
  // Keep the registered facade identity while isolating fault-injection API replacements.
  const core = Object.assign(createCoreFacade(native, undefined), {
    api: native.api,
  });
  const engine = createLayerEngine(
    core,
    {} as WebGL2RenderingContext,
    () => {},
    () => {},
    () => {}
  );
  const view = createViewState(
    core,
    engine.clock,
    { lng: 0, lat: 0, z: 1_000_000, bearing: 0, pitch: 20 },
    { minAltitude: 100, maxAltitude: 50_000_000 },
    800,
    600,
    45
  );
  engine.attachView(view);
  const map = {} as GlobeMap,
    unbind = bindPointerInput(map, () => view.createPointerInput());
  return {
    core,
    engine,
    view,
    map,
    dispose: () => {
      unbind();
      engine.dispose();
    },
  };
};
const pointer = (
  canvas: HTMLCanvasElement,
  type: string,
  x: number,
  y: number
) =>
  canvas.dispatchEvent(
    Object.assign(new Event(type), {
      pointerId: 1,
      button: 0,
      isPrimary: true,
      clientX: x,
      clientY: y,
    })
  );

it('rejects an unknown map before reading or changing DOM settings', () => {
  const dom = surface();
  expect(() => attachPointerControls({} as GlobeMap, dom.canvas)).toThrow(
    /active globe/
  );
  expect(dom.readStyle).not.toHaveBeenCalled();
  expect(dom.style).toEqual({ touchAction: 'pan-y', cursor: 'crosshair' });
  expect(dom.canvas.tabIndex).toBe(-1);
  pointer(dom.canvas, 'pointerdown', 400, 300);
  expect(dom.canvas.focus).not.toHaveBeenCalled();
  expect(dom.captured()).toBeUndefined();
});

it('keeps the arrow for picking and restores it as soon as a drag ends', async () => {
  const f = await fixture('scalar');
  const dom = surface();
  const controls = attachPointerControls(f.map, dom.canvas);
  try {
    expect(dom.style.cursor).toBe('default');
    for (const end of [
      'pointerup',
      'pointercancel',
      'lostpointercapture',
      'blur',
    ]) {
      pointer(dom.canvas, 'pointerdown', 400, 300);
      expect(dom.style.cursor).toBe('default');
      pointer(dom.canvas, 'pointermove', 404, 300);
      expect(dom.style.cursor).toBe('default');
      pointer(dom.canvas, 'pointermove', 404, 301);
      expect(dom.style.cursor).toBe('grabbing');
      pointer(dom.canvas, 'pointermove', 400, 300);
      expect(dom.style.cursor).toBe('grabbing');
      if (end === 'blur') dom.window.dispatchEvent(new Event(end));
      else pointer(dom.canvas, end, 400, 300);
      expect(dom.style.cursor).toBe('default');
    }
  } finally {
    controls.release();
    f.dispose();
  }
  expect(dom.style.cursor).toBe('crosshair');
});

it.each(['scalar', 'simd'] as const)(
  'preserves DOM settings when the %s native input factory rejects creation',
  async (variant) => {
    const f = await fixture(variant),
      dom = surface(),
      raw = f.core.api;
    try {
      f.core.api = { ...raw, gm_controls_create: () => 0 };
      expect(() => attachPointerControls(f.map, dom.canvas)).toThrow(
        /allocation/
      );
      expect(dom.readStyle).not.toHaveBeenCalled();
      expect(dom.style).toEqual({ touchAction: 'pan-y', cursor: 'crosshair' });
      expect(dom.canvas.tabIndex).toBe(-1);
      pointer(dom.canvas, 'pointerdown', 400, 300);
      expect(dom.canvas.focus).not.toHaveBeenCalled();
      expect(dom.captured()).toBeUndefined();
      expect([...f.core.doubles(raw.gm_controls_memory(), 2)]).toEqual([0, 0]);
      f.core.api = raw;
      const controls = attachPointerControls(f.map, dom.canvas);
      controls.release();
      expect([...f.core.doubles(raw.gm_controls_memory(), 2)]).toEqual([0, 0]);
    } finally {
      f.core.api = raw;
      f.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'aborts partially registered %s listeners, restores the DOM and permits retry',
  async (variant) => {
    const f = await fixture(variant),
      dom = surface(),
      raw = f.core.api;
    const before = f.view.getView(),
      failure = new Error('pointer listener registration failed');
    const add = dom.canvas.addEventListener.bind(dom.canvas),
      signals: AbortSignal[] = [];
    const registration = vi
      .spyOn(dom.canvas, 'addEventListener')
      .mockImplementation((type, listener, options) => {
        add(type, listener, options);
        if (typeof options === 'object' && options.signal)
          signals.push(options.signal);
        if (type === 'pointermove') throw failure;
      });
    try {
      expect(() => attachPointerControls(f.map, dom.canvas)).toThrow(failure);
      registration.mockRestore();
      expect(signals.length).toBeGreaterThan(0);
      expect(signals.every((signal) => signal.aborted)).toBe(true);
      expect(dom.style).toEqual({ touchAction: 'pan-y', cursor: 'crosshair' });
      expect(dom.canvas.tabIndex).toBe(-1);
      expect([...f.core.doubles(raw.gm_controls_memory(), 2)]).toEqual([0, 0]);
      // Earlier canvas and window listeners must be inert, including the one
      // installed immediately before the registration call threw.
      dom.window.dispatchEvent(
        Object.assign(new Event('keydown'), { key: 'Control', ctrlKey: true })
      );
      dom.window.dispatchEvent(new Event('blur'));
      pointer(dom.canvas, 'pointerdown', 400, 300);
      pointer(dom.canvas, 'pointermove', 420, 300);
      const wheel = Object.assign(new Event('wheel', { cancelable: true }), {
        deltaY: 1,
        deltaMode: 0,
        ctrlKey: true,
      });
      dom.canvas.dispatchEvent(wheel);
      expect(wheel.defaultPrevented).toBe(false);
      expect(dom.canvas.focus).not.toHaveBeenCalled();
      expect(dom.captured()).toBeUndefined();
      expect(dom.style).toEqual({ touchAction: 'pan-y', cursor: 'crosshair' });
      expect(f.view.getView()).toEqual(before);
      const controls = attachPointerControls(f.map, dom.canvas);
      try {
        pointer(dom.canvas, 'pointerdown', 400, 300);
        pointer(dom.canvas, 'pointermove', 420, 300);
        expect(f.view.getView().lng).not.toBe(before.lng);
        expect(dom.captured()).toBe(1);
      } finally {
        controls.release();
      }
      expect([...f.core.doubles(raw.gm_controls_memory(), 2)]).toEqual([0, 0]);
      expect(dom.captured()).toBeUndefined();
      expect(dom.style).toEqual({ touchAction: 'pan-y', cursor: 'crosshair' });
    } finally {
      registration.mockRestore();
      f.dispose();
    }
  }
);

it.each([
  ['scalar', 'view'],
  ['simd', 'view'],
  ['scalar', 'engine'],
  ['simd', 'engine'],
] as const)(
  'detaches captured %s input after its %s has already released the borrowed values',
  async (variant, first) => {
    const f = await fixture(variant),
      dom = surface(),
      raw = f.core.api;
    const cancelled = vi.fn(raw.gm_controls_cancel),
      destroyed = vi.fn(raw.gm_controls_destroy);
    f.core.api = {
      ...raw,
      gm_controls_cancel: cancelled,
      gm_controls_destroy: destroyed,
    };
    const controls = attachPointerControls(f.map, dom.canvas);
    try {
      pointer(dom.canvas, 'pointerdown', 400, 300);
      expect(dom.captured()).toBe(1);
      pointer(dom.canvas, 'pointermove', 405, 300);
      expect(dom.style.cursor).toBe('grabbing');
      if (first === 'view') f.view.dispose();
      else f.engine.dispose();
      expect([...f.core.doubles(raw.gm_controls_memory(), 2)]).toEqual([0, 0]);
      expect(destroyed).toHaveBeenCalledTimes(1);
      const cancelCount = cancelled.mock.calls.length;
      expect(() => controls.release()).not.toThrow();
      expect(() => controls.release()).not.toThrow();
      expect(cancelled).toHaveBeenCalledTimes(cancelCount);
      expect(destroyed).toHaveBeenCalledTimes(1);
      expect(dom.captured()).toBeUndefined();
      expect(dom.style).toEqual({ touchAction: 'pan-y', cursor: 'crosshair' });
      expect(dom.canvas.tabIndex).toBe(-1);
      dom.canvas.focus = vi.fn();
      pointer(dom.canvas, 'pointerdown', 400, 300);
      pointer(dom.canvas, 'pointermove', 420, 300);
      expect(dom.canvas.focus).not.toHaveBeenCalled();
      expect(destroyed).toHaveBeenCalledTimes(1);
    } finally {
      controls.release();
      f.core.api = raw;
      f.dispose();
    }
  }
);

it.each(['Meta', 'Super'])(
  'maps %s to the configured Super gesture and preserves the first held key',
  async (key) => {
    const f = await fixture('scalar');
    const { canvas, window } = surface();
    try {
      expect(() =>
        attachPointerControls(f.map, canvas, {
          modifiers: { rotateDrag: 'Alt', pitchDrag: 'Alt' },
        })
      ).toThrow(RangeError);
      using controls = attachPointerControls(f.map, canvas, {
        modifiers: {
          rotateDrag: 'Alt',
          pitchDrag: 'Super',
          altitudeWheel: 'Shift',
        },
      });
      expect(controls.release).toBe(controls[Symbol.dispose]);
      window.dispatchEvent(
        Object.assign(new Event('keydown'), { key, metaKey: key === 'Meta' })
      );
      window.dispatchEvent(
        Object.assign(new Event('keydown'), {
          key: 'Alt',
          metaKey: key === 'Meta',
          altKey: true,
        })
      );
      canvas.dispatchEvent(
        Object.assign(new Event('pointerdown'), {
          button: 0,
          isPrimary: true,
          pointerId: 1,
          clientX: 500,
          clientY: 300,
          metaKey: key === 'Meta',
          altKey: true,
        })
      );
      pointer(canvas, 'pointermove', 400, 260);
      expect(f.view.getView().pitch).toBe(30);
      expect(f.view.getView().bearing).toBe(0);
      pointer(canvas, 'pointerup', 400, 260);
      const before = f.view.getView();
      canvas.dispatchEvent(
        Object.assign(new Event('wheel'), {
          deltaY: -20,
          deltaMode: 0,
          clientX: 480,
          clientY: 200,
          shiftKey: true,
        })
      );
      expect(f.view.getView().z).toBeLessThan(before.z);
      expect(f.view.getView().lng).toBe(before.lng);
    } finally {
      f.dispose();
    }
  }
);
