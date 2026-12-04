// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from './camera-fixture.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { defaultQuality } from '../src/quality.ts';

const gl = {
  getParameter: () => 4096,
  isContextLost: () => true,
} as unknown as WebGL2RenderingContext;

it('resolves source heights before publishing completed drawing anchors and preserves original state on model changes', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    gl,
    () => {},
    () => {},
    () => {},
    'scene'
  );
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 50000, bearing: 0, pitch: 0 },
    800,
    600,
    45
  );
  try {
    const source = engine.addSource({ id: 'points', type: 'points' });
    source.add([
      {
        id: 'a',
        lng: 0,
        lat: 0,
        z: 100,
        placement: {
          mode: 'absolute',
          reference: 'unknown',
          correctionId: 'explicit',
        },
      },
    ]);
    const states: unknown[] = [];
    const observer = engine.getPointView(source).observePoint('a', ['height']);
    observer.subscribe(() => states.push(observer.getSnapshot()?.height));
    engine.advance(0);
    engine.select(camera, 1, defaultQuality, () => true);
    engine.prepare(camera);
    expect(engine.getPointView(source).getPointHeight('a')?.status).toBe(
      'correction-unavailable'
    );
    const original = source.getPointState('a');
    engine.setHeightCorrections([
      {
        id: 'explicit',
        revision: '1',
        fromReference: 'unknown',
        toReference: 'scene',
        mode: 'approximate',
      },
    ]);
    engine.prepare(camera);
    expect(engine.getPointView(source).getPointHeight('a')).toMatchObject({
      status: 'resolved',
      inputMeters: 100,
      position: { lng: 0, lat: 0, z: 100 },
    });
    expect(states.at(-1)).toEqual(
      engine.getPointView(source).getPointHeight('a')
    );
    expect(Object.isFrozen(observer.getSnapshot()?.height?.position)).toBe(
      true
    );
    expect(source.getPointState('a')).toEqual(original);
    const count = states.length;
    engine.prepare(camera);
    expect(states).toHaveLength(count);
    engine.setHeightCorrections([]);
    engine.prepare(camera);
    expect(engine.getPointView(source).getPointHeight('a')?.status).toBe(
      'correction-unavailable'
    );
    expect(source.getPointState('a')).toEqual(original);
    expect(
      engine.getPointView(source).getPointHeights(['a', 'absent'])[1]
    ).toBeUndefined();
  } finally {
    engine.dispose();
    camera.dispose();
  }
});

it('allows completed height observers to dispose a source or the scene before any display borrows its data', async () => {
  const core = await createCore('scalar');
  const engine = createLayerEngine(
    core,
    gl,
    () => {},
    () => {},
    () => {}
  );
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 50000, bearing: 0, pitch: 0 },
    800,
    600,
    45
  );
  try {
    const source = engine.addSource({ id: 'points', type: 'points' });
    source.add([
      {
        id: 'a',
        lng: 0,
        lat: 0,
        z: 100,
        placement: { mode: 'absolute', reference: 'sphere' },
      },
    ]);
    const observer = engine.getPointView(source).observePoint('a', ['height']);
    let resolved = false;
    observer.subscribe(() => {
      if (observer.getSnapshot()?.height?.status !== 'resolved') return;
      resolved = true;
      engine.dispose();
    });
    engine.advance(0);
    engine.select(camera, 1, defaultQuality, () => true);
    expect(() => engine.prepare(camera)).not.toThrow();
    expect(resolved).toBe(true);
    expect(source.getState().disposed).toBe(true);
  } finally {
    engine.dispose();
    camera.dispose();
  }
});

it('includes elevated visible point sources in the shared clip interval and returns to the zero-height interval after removal', async () => {
  vi.stubGlobal('ImageBitmap', { [Symbol.hasInstance]: () => false });
  vi.stubGlobal('ImageData', {
    [Symbol.hasInstance]: (value: unknown) =>
      !!value && typeof value === 'object' && 'data' in value,
  });
  const core = await createCore('scalar'),
    engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 20000, bearing: 0, pitch: 0 },
    800,
    600,
    45
  );
  try {
    const image = await engine.addIcon({
      id: 'dot',
      image: {
        width: 1,
        height: 1,
        data: new Uint8ClampedArray([255, 0, 0, 255]),
      } as ImageData,
    });
    const source = engine.addSource({ id: 'a', type: 'points' });
    engine.addLayer({
      id: 'a',
      type: 'icons',
      source,
      style: { image, width: 16, height: 16 },
    });
    source.add([{ id: 'ground', lng: 0, lat: 0, z: 0 }]);
    engine.advance(0);
    engine.select(camera, 1, defaultQuality, () => true);
    engine.prepare(camera);
    expect(camera.near).toBe(2000);
    source.add([{ id: 'near', lng: 0, lat: 0, z: 19900 }]);
    engine.prepare(camera);
    expect(camera.near).toBeLessThan(100);
    source.remove(['near']);
    engine.prepare(camera);
    expect(camera.near).toBe(2000);
  } finally {
    engine.dispose();
    camera.dispose();
    vi.unstubAllGlobals();
  }
});

it('holds reentrant placement changes until the next shared frame and preserves the published height snapshot', async () => {
  const core = await createCore('scalar'),
    engine = createLayerEngine(
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
  const camera = createCamera(
    core,
    { lng: 0, lat: 0, z: 20000, bearing: 0, pitch: 0 },
    800,
    600,
    45
  );
  try {
    const source = engine.addSource({ id: 'a', type: 'points' });
    source.add([
      {
        id: 'p',
        lng: 0,
        lat: 0,
        z: 100,
        placement: { mode: 'relative-to-terrain' },
      },
    ]);
    const observer = engine.getPointView(source).observePoint('p', ['height']);
    let changed = false;
    observer.subscribe(() => {
      if (changed || observer.getSnapshot()?.height?.status !== 'resolved')
        return;
      changed = true;
      const snapshot = observer.getSnapshot();
      source.update(
        { id: 'p', placement: { mode: 'absolute', heightPresent: false } },
        1
      );
      expect(observer.getSnapshot()).toBe(snapshot);
      expect(engine.getPointView(source).getPointHeight('p')?.status).toBe(
        'resolved'
      );
    });
    engine.advance(0);
    engine.select(camera, 1, defaultQuality, () => true);
    engine.prepare(camera);
    expect(changed).toBe(true);
    expect(engine.getPointView(source).getPointHeight('p')?.position?.z).toBe(
      100
    );
    engine.advance(1);
    engine.prepare(camera);
    expect(engine.getPointView(source).getPointHeight('p')).toMatchObject({
      status: 'missing',
      position: null,
      inputMeters: null,
    });
    expect(source.getPointState('p')?.current.z).toBe(100);
  } finally {
    engine.dispose();
    camera.dispose();
  }
});
