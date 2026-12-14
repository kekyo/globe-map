// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from '../src/disposal.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import type { GlobeDataState } from '../src/globe-data-state.ts';
import type { CoordinateCore } from '../src/core.ts';
import type { GlobeData } from '../src/types.ts';
import { expect, it, vi } from 'vitest';
import { createObservedTestView } from './globe-fixture.ts';

// Exercise the benchmark entry with the real native source/history runtime;
// WebGL construction is covered by the browser measurement driver.
vi.mock('../src/globe.ts', () => ({
  createGlobeView: (
    _canvas: unknown,
    _options: unknown,
    _hooks: unknown,
    core: CoordinateCore,
    state: GlobeDataState,
    data: GlobeData,
    release: () => void
  ) => {
    const engine = createLayerEngine(
      core,
      { isContextLost: () => true } as WebGL2RenderingContext,
      () => {},
      () => {},
      () => {},
      'sphere',
      state
    );
    return {
      core,
      map: {
        data,
        getPointView: engine.getPointView,
        ...releaseMethods(() => {
          engine.dispose();
          release();
        }),
      },
    };
  },
}));

it('observes native history only while recording and keeps live owned bytes separate from capacity', async () => {
  const observed = await createObservedTestView(
    {} as HTMLCanvasElement,
    { view: { lng: 0, lat: 0, z: 12000000, bearing: 0 } },
    () => {},
    () => {}
  );
  const source = observed.map.data.addSource({ id: 'history', type: 'points' });
  const history = observed.map.data.createPointHistory(
    [0, 1000].map((utcTimeMs) => ({
      kind: 'sample' as const,
      id: 'a',
      utcTimeMs,
      endUtcTimeMs: null,
      segment: null,
      point: { id: 'a', lng: utcTimeMs / 100, lat: 0, z: 0, attributes: {} },
    }))
  );
  const display = observed.map.getPointView(source).createHistoryDisplay();
  try {
    const initial = observed.historyStatistics();
    expect(
      observed.measureInput(() => display.seek(history, 0)).measurement
    ).toBeUndefined();
    expect(observed.historyStatistics()).toEqual(initial);
    expect(observed.resources().history).toMatchObject({
      histories: 1,
      frames: 1,
    });
    expect(observed.resources().history.historyExclusiveBytes).toBeGreaterThan(
      0
    );
    expect(observed.resources().wasmCapacityBytes).toBeGreaterThan(
      observed.resources().history.historyExclusiveBytes
    );
    observed.setRecording(true);
    const measured = observed.measureInput(() =>
      display.seek(history, 500, { interpolation: { maxGapMs: 1000 } })
    );
    const delta = Object.fromEntries(
      Object.entries(observed.historyStatistics()).map(([key, value]) => [
        key,
        value - initial[key],
      ])
    );
    expect(delta).toMatchObject({
      evaluatedIds: 1,
      searchComparisons: 2,
      interpolatedIds: 1,
      frameCopies: 1,
    });
    expect(measured.measurement!.operations.gm_state_history.calls).toBe(1);
    expect(measured.measurement!.operations.gm_state_apply).toBeUndefined();
    expect(measured.measurement!.work.historyOutputPoints ?? 0).toBe(0);
    const expected = observed.map.getPointView(source).getPoint('a');
    observed.setRecording(false);
    const before = observed.historyStatistics();
    display.seek(history, 0);
    expect(
      observed.measureInput(() =>
        display.seek(history, 500, { interpolation: { maxGapMs: 1000 } })
      ).measurement
    ).toBeUndefined();
    expect(observed.map.getPointView(source).getPoint('a')).toEqual(expected);
    expect(observed.historyStatistics()).toEqual(before);
    display.release();
    observed.setRecording(true);
    const timeline = observed.map
      .getPointView(source)
      .createTimelineDisplay(history, {
        interpolation: { maxGapMs: 1000 },
      });
    const playback = observed.measureInput(() =>
      timeline.seek(500)
    ).measurement!;
    expect(playback.operations.gm_state_history.calls).toBe(1);
    expect(playback.work.historyOutputPoints ?? 0).toBe(0);
    expect(observed.map.getPointView(source).getPoint('a')).toEqual(expected);
    timeline.release();
    history.release();
    expect(observed.resources().history).toEqual({
      histories: 0,
      frames: 0,
      historyExclusiveBytes: 0,
      frameExclusiveBytes: 0,
      historyAttributeReferenceBytes: 0,
      frameAttributeReferenceBytes: 0,
    });
  } finally {
    observed.map.release();
  }
});
