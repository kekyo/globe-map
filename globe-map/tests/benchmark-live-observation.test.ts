// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from '../src/disposal.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import type { GlobeDataState } from '../src/globe-data-state.ts';
import type { CoordinateCore } from '../src/core.ts';
import { expect, it, vi } from 'vitest';
import { createObservedTestView } from './globe-fixture.ts';
import type { GlobeData } from '../src/types.ts';

// Keep the native factories and source publications real; browser tests cover
// WebGL construction and the rendering cost of the observed entry.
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

const snapshot = (time: number) => ({
  receivedUtcTimeMs: time,
  eventUtcTimeMs: time,
  issuedUtcTimeMs: time,
  points: [
    {
      id: 'a',
      lng: time,
      lat: 0,
      z: 100,
      attributes: { label: '観測値', value: time },
      observedUtcTimeMs: time,
      endUtcTimeMs: 100,
      metadata: {
        kind: 'sample' as const,
        interpolation: 'linear' as const,
        timeBasis: 'source' as const,
        endInclusive: false,
        issuedUtcTimeMs: null,
      },
    },
  ],
});
const groups = [
  'store',
  'log',
  'history',
  'snapshot',
  'times',
  'coverage',
  'evaluation',
  'projection',
] as const;

it.each(['scalar', 'simd'] as const)(
  'observes %s live and finite work only while enabled without changing accepted values or recording policy',
  async (variant) => {
    const observed = await createObservedTestView(
      {} as HTMLCanvasElement,
      {
        wasm: variant,
        view: { lng: 0, lat: 0, z: 12000000, bearing: 0 },
      },
      () => {},
      () => {}
    );
    const budget = observed.map.data.createPointLiveHistoryBudget(1000000);
    const history = observed.map.data.createPointLiveHistory(
      { clock: 'event', timeDomain: 'valid-time', maxBytes: 1000000 },
      budget
    );
    const source = observed.map.data.addSource({ id: 'live', type: 'points' });
    const projection = observed.map.getPointView(source).createLiveProjection();
    const finite = observed.map.data.createPointHistory(
      [0, 10].map((utcTimeMs) => ({
        kind: 'sample' as const,
        id: 'finite',
        utcTimeMs,
        endUtcTimeMs: null,
        segment: null,
        point: { id: 'finite', lng: utcTimeMs, lat: 0, z: 0, attributes: {} },
      }))
    );
    const finiteSource = observed.map.data.addSource({
      id: 'finite',
      type: 'points',
    });
    const display = observed.map
      .getPointView(finiteSource)
      .createHistoryDisplay();
    const drawLatest = (): void => {
      const selection = history.selectLatest(null, false, false);
      try {
        const prepared = projection.prepareSelection(selection, {
          interpolation: {},
          snapshot: true,
          timestampMs: 0,
        });
        try {
          prepared.apply('replace');
          prepared.commitSelected();
        } finally {
          prepared.release();
        }
      } finally {
        selection.release();
      }
    };
    const drawEvaluation = (): void => {
      const evaluation = history.selectAt(5, null, undefined, {
        maxGapMs: 20,
      });
      try {
        const prepared = projection.prepareEvaluation(evaluation, {
          interpolation: {},
          snapshot: true,
          timestampMs: 0,
        });
        try {
          prepared.apply('replace');
          prepared.commitSelected();
        } finally {
          prepared.release();
        }
      } finally {
        evaluation.release();
      }
    };
    try {
      const initial = observed.liveStatistics();
      expect(Object.keys(initial).sort()).toEqual([...groups].sort());
      const finiteInitial = observed.historyStatistics();
      expect(
        observed.measureInput(() => {
          history.accept(snapshot(0));
          drawLatest();
          display.seek(finite, 0);
        }).measurement
      ).toBeUndefined();
      expect(observed.map.getPointView(source).getPoint('a')?.lng).toBe(0);
      expect(observed.liveStatistics()).toEqual(initial);
      expect(observed.historyStatistics()).toEqual(finiteInitial);
      expect(observed.resources().live.store.observations).toBeGreaterThan(0);

      const recording = history.getState().recording;
      observed.setRecording(true);
      expect(history.getState().recording).toBe(recording);
      const measured = observed.measureInput(() => {
        history.accept(snapshot(10));
        drawLatest();
        drawEvaluation();
        const pinned = history.pin(5, null, undefined, { maxGapMs: 20 });
        expect(pinned).not.toBeNull();
        pinned!.release();
        display.seek(finite, 5, { interpolation: { maxGapMs: 20 } });
      });
      expect(measured.measurement).toBeDefined();
      const enabled = observed.liveStatistics();
      for (const group of groups)
        expect(
          Object.values(enabled[group]).some(
            (value, index) => value > Object.values(initial[group])[index]
          ),
          `${group} performed native work`
        ).toBe(true);
      expect(enabled.store.inputRows).toBeGreaterThan(initial.store.inputRows);
      expect(enabled.history.evaluationCalls).toBeGreaterThan(0);
      expect(enabled.evaluation.inputRows).toBeGreaterThan(0);
      expect(enabled.store.outputRows).toBe(0);
      expect(enabled.evaluation.outputRows).toBe(0);
      expect(enabled.projection.selectionInputRows).toBeGreaterThan(0);
      expect(enabled.projection.evaluationInputRows).toBeGreaterThan(0);
      expect(enabled.projection.queryRows).toBe(0);
      expect(observed.resources().attributes.owners).toBeGreaterThan(0);
      expect(observed.resources().attributes.exclusiveBytes).toBeGreaterThan(0);
      expect(observed.historyStatistics().interpolatedIds).toBeGreaterThan(
        finiteInitial.interpolatedIds
      );
      const expectedLive = observed.map.getPointView(source).getPoint('a');
      const expectedFinite = observed.map
        .getPointView(finiteSource)
        .getPoint('finite');

      observed.setRecording(false);
      const disabled = observed.liveStatistics();
      const finiteDisabled = observed.historyStatistics();
      expect(
        observed.measureInput(() => {
          drawLatest();
          drawEvaluation();
          display.seek(finite, 0);
          display.seek(finite, 5, { interpolation: { maxGapMs: 20 } });
        }).measurement
      ).toBeUndefined();
      expect(observed.map.getPointView(source).getPoint('a')).toEqual(
        expectedLive
      );
      expect(
        observed.map.getPointView(finiteSource).getPoint('finite')
      ).toEqual(expectedFinite);
      expect(observed.liveStatistics()).toEqual(disabled);
      expect(observed.historyStatistics()).toEqual(finiteDisabled);
      history.setRecording(false);
      observed.setRecording(true);
      observed.setRecording(false);
      expect(history.getState().recording).toBe(false);
    } finally {
      observed.map.release();
    }
    for (const values of Object.values(observed.resources().live))
      expect(Object.values(values).every((value) => value === 0)).toBe(true);
    expect(observed.resources().attributes).toEqual({
      owners: 0,
      exclusiveBytes: 0,
    });
  }
);

it.each(['scalar', 'simd'] as const)(
  'reads %s statistics without metering itself and tracks independently owned results until their release',
  async (variant) => {
    const observed = await createObservedTestView(
      {} as HTMLCanvasElement,
      {
        wasm: variant,
        view: { lng: 0, lat: 0, z: 12000000, bearing: 0 },
      },
      () => {},
      () => {}
    );
    const budget = observed.map.data.createPointLiveHistoryBudget(1000000);
    const history = observed.map.data.createPointLiveHistory({}, budget);
    try {
      observed.setRecording(true);
      history.accept(snapshot(0));
      const selection = history.selectLatest(null, false, false);
      const evaluation = history.selectAt(0, null);
      try {
        const before = observed.liveStatistics();
        const measured = observed.measureInput(() => ({
          work: observed.liveStatistics(),
          resources: observed.resources(),
          finite: observed.historyStatistics(),
        }));
        expect(measured.value.work).toEqual(before);
        expect(measured.measurement).toMatchObject({
          wasmCalls: 0,
          operations: {},
          work: {},
        });
        expect(observed.liveStatistics()).toEqual(before);
        expect(measured.value.resources.live.store.selections).toBe(1);
        expect(measured.value.resources.live.evaluation.evaluations).toBe(1);
        history.release();
        budget.release();
        const retained = observed.resources().live;
        expect(retained.history.histories).toBe(0);
        expect(retained.log.logs).toBe(0);
        expect(retained.store.observations).toBeGreaterThan(0);
        expect(retained.store.selectionExclusiveBytes).toBeGreaterThan(0);
        expect(retained.evaluation.exclusiveBytes).toBeGreaterThan(0);
        expect(selection.read()[0].point?.lng).toBe(0);
        expect(evaluation.read()[0].point.lng).toBe(0);
      } finally {
        selection.release();
        evaluation.release();
      }
      for (const values of Object.values(observed.resources().live))
        expect(Object.values(values).every((value) => value === 0)).toBe(true);
    } finally {
      observed.map.release();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'tracks %s allocation peaks across transient preparation, shared eviction and disabled observation',
  async (variant) => {
    const observed = await createObservedTestView(
      {} as HTMLCanvasElement,
      {
        wasm: variant,
        view: { lng: 0, lat: 0, z: 12000000, bearing: 0 },
      },
      () => {},
      () => {}
    );
    const budget = observed.map.data.createPointLiveHistoryBudget(1000);
    const histories = [0, 1].map(() =>
      observed.map.data.createPointLiveHistory({ maxBytes: 1000 }, budget)
    );
    const source = observed.map.data.addSource({ id: 'peaks', type: 'points' });
    const projection = observed.map.getPointView(source).createLiveProjection();
    try {
      const disabled = observed.resources().allocations;
      expect(disabled.currentBytes).toBeGreaterThan(0);
      expect(disabled.peakBytes).toBe(0);
      observed.setRecording(true);
      const initial = observed.resources().allocations;
      expect(initial.peakBytes).toBe(initial.currentBytes);
      for (const module of Object.values(initial.modules))
        expect(module.peakBytes).toBe(module.currentBytes);
      for (let index = 0; index < 12; ++index) {
        const history = histories[index % 2];
        history.accept(snapshot(index));
        const selection = history.selectLatest(null, false, false);
        const prepared = projection.prepareSelection(selection, {
          interpolation: {},
          snapshot: true,
          timestampMs: 0,
        });
        selection.release();
        try {
          prepared.apply('replace');
          prepared.commitSelected();
        } finally {
          prepared.release();
        }
      }
      expect(observed.map.getPointView(source).getPoint('a')?.lng).toBe(11);
      expect(observed.liveStatistics().history.evictions).toBeGreaterThan(0);
      const allocated = observed.resources().allocations;
      expect(allocated.peakBytes).toBeGreaterThan(allocated.currentBytes);
      expect(allocated.modules.projection.peakBytes).toBeGreaterThan(
        allocated.modules.projection.currentBytes
      );
      expect(allocated.modules.attributes.currentBytes).toBe(
        observed.resources().attributes.exclusiveBytes
      );
      expect(allocated.currentBytes).toBe(
        Object.values(allocated.modules).reduce(
          (sum, module) => sum + module.currentBytes,
          0
        )
      );
      observed.setRecording(true);
      expect(observed.resources().allocations).toEqual(allocated);
      const work = observed.liveStatistics();
      const reset = observed.measureInput(() =>
        observed.resetAllocationPeaks()
      );
      expect(reset.measurement).toMatchObject({
        wasmCalls: 0,
        operations: {},
        work: {},
      });
      expect(observed.liveStatistics()).toEqual(work);
      const restarted = observed.resources().allocations;
      expect(restarted.peakBytes).toBe(restarted.currentBytes);
      observed.setRecording(false);
      histories[0].accept(snapshot(20));
      expect(observed.resources().allocations.peakBytes).toBe(
        restarted.peakBytes
      );
      observed.setRecording(true);
      const resumed = observed.resources().allocations;
      expect(resumed.peakBytes).toBe(resumed.currentBytes);
    } finally {
      observed.map.release();
    }
    const released = observed.resources().allocations;
    expect(released.currentBytes).toBe(0);
    expect(released.peakBytes).toBeGreaterThan(0);
    for (const module of Object.values(released.modules))
      expect(module.currentBytes).toBe(0);
    observed.resetAllocationPeaks();
    expect(observed.resources().allocations.peakBytes).toBe(0);
  }
);
