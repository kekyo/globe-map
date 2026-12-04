// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import {
  createPointLiveStore,
  getPointLiveStoreMemory,
} from '../src/point-live-store.ts';
import type { PointLiveStorePoint } from '../src/point-live-store-types.ts';
import type { PointLiveStoreOperation } from '../src/point-live-store-types.ts';
import { createLiveHistory } from './reference/live-history.ts';

it.each(['scalar', 'simd'] as const)(
  'owns immutable %s live values and preserves typed identities and Unicode height names',
  async (variant) => {
    const core = await createCore(variant),
      context = createPointHeightContext(core, 'sphere');
    const store = createPointLiveStore(core, context, {
      retentionMs: 600_000,
      futureToleranceMs: 300_000,
      timeDomain: 'observation',
    });
    const points: PointLiveStorePoint[] = [
      {
        id: 1,
        lng: 1e-7,
        lat: 2,
        z: 3,
        observedUtcTimeMs: null,
        segment: 1,
        attributes: {
          number: 1e21,
          empty: null,
          flag: true,
          text: '日本語\n🙂',
        },
        height: {
          value: 1e-6,
          unit: 'feet' as const,
          reference: 'datum\ud800',
          placement: 'relative-to-terrain' as const,
        },
      },
      {
        id: '1',
        lng: 4,
        lat: 5,
        z: 6,
        observedUtcTimeMs: 900,
        segment: '1',
        attributes: {},
      },
    ];
    let selected: ReturnType<typeof store.select> | undefined;
    try {
      store.accept({ receivedUtcTimeMs: 1000, eventUtcTimeMs: 950, points });
      selected = store.select('arrival', null, false, false);
      expect(selected.getState()).toMatchObject({
        utcTimeMs: 1000,
        complete: true,
        count: 2,
        visibleCount: 2,
        expiredCount: 0,
      });
      const read = selected.read();
      expect(read.map((value) => value.id)).toEqual([1, '1']);
      expect(read[0]).toMatchObject({
        point: {
          lng: 1e-7,
          attributes: points[0].attributes,
          height: points[0].height,
        },
        record: {
          segment: 1,
          observedUtcTimeMs: null,
          ageBasisUtcTimeMs: 1000,
        },
      });
      expect(read[1]).toMatchObject({
        record: {
          segment: '1',
          observedUtcTimeMs: 900,
          ageBasisUtcTimeMs: 900,
        },
      });
      const mutable = points[0] as {
        lng: number;
        attributes: Record<string, number | string | boolean | null>;
      };
      mutable.lng = 99;
      mutable.attributes.text = 'changed';
      store.release();
      expect(selected.read()[0]).toMatchObject({
        point: {
          lng: 1e-7,
          attributes: { text: '日本語\n🙂' },
          height: { reference: 'datum\ud800' },
        },
      });
      selected.release();
      expect(getPointLiveStoreMemory(core)).toMatchObject({
        stores: 0,
        observations: 0,
        keys: 0,
        selections: 0,
        temporaryBytes: 0,
      });
    } finally {
      selected?.release();
      store.release();
      context.dispose();
    }
  }
);

it('matches arrival/event observations and logical latest charges through snapshots, updates, deletes and empty receipts', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const options = {
    retentionMs: 600_000,
    futureToleranceMs: 300_000,
    timeDomain: 'observation' as const,
  };
  const store = createPointLiveStore(core, context, options),
    previous = createLiveHistory(options);
  const point = (id: string | number, lng: number) => ({
    id,
    lng,
    lat: 0,
    z: 0,
    observedUtcTimeMs: null,
    attributes: { label: String(lng) },
  });
  try {
    const snapshot = {
      receivedUtcTimeMs: 1000,
      eventUtcTimeMs: 900,
      points: [point(1, 1), point('1', 2)],
    };
    store.accept(snapshot);
    previous.accept(snapshot);
    for (const batch of [
      {
        receivedUtcTimeMs: 1100,
        eventUtcTimeMs: 1000,
        operations: [{ kind: 'sample' as const, point: point(1, 3) }],
      },
      {
        receivedUtcTimeMs: 1200,
        eventUtcTimeMs: 1100,
        operations: [{ kind: 'delete' as const, id: '1' }],
      },
      { receivedUtcTimeMs: 1300, eventUtcTimeMs: 1200, operations: [] },
    ]) {
      store.acceptBatch(batch);
      previous.acceptBatch(batch);
      expect(store.getState().latestBytes).toBe(
        previous.getState().latestBytes
      );
      for (const clock of ['arrival', 'event'] as const) {
        previous.configureClock(clock);
        const expected = previous.latest(null),
          selected = store.select(clock, null, false, false);
        try {
          expect(selected.getState()).toMatchObject({
            utcTimeMs: expected.utcTimeMs,
            complete: expected.complete,
            expiredCount: expected.expiredCount,
          });
          expect(selected.read().map((value) => value.point)).toEqual(
            expected.points
          );
          expect(
            selected.read().map((value) => value.record?.ageBasisUtcTimeMs)
          ).toEqual(expected.records.map((value) => value.ageBasisUtcTimeMs));
        } finally {
          selected.release();
        }
      }
    }
  } finally {
    previous.release();
    store.release();
    context.dispose();
  }
});

it('keeps existing logical charges for temporal metadata, original height and escaped scalar attributes', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const options = {
    retentionMs: 600_000,
    futureToleranceMs: 300_000,
    timeDomain: 'observation' as const,
  };
  const store = createPointLiveStore(core, context, options),
    previous = createLiveHistory(options);
  const points: PointLiveStorePoint[] = [];
  for (const kind of ['sample', 'instant', 'interval'] as const)
    for (const interpolation of [
      'application',
      'linear',
      'step',
      'discrete',
    ] as const)
      for (const timeBasis of [
        'source',
        'constant',
        'arrival',
        'timeless',
      ] as const) {
        const id = `${kind}/${interpolation}/${timeBasis}`;
        points.push({
          id,
          lng: -0,
          lat: 90,
          z: 1e-7,
          observedUtcTimeMs: timeBasis === 'timeless' ? null : 1000,
          endUtcTimeMs: 1500,
          segment: '\0"\\🙂',
          attributes: Object.fromEntries([
            ['__proto__', 'value'],
            ['quote"', '\0\b\t\n\f\r'],
            ['max', Number.MAX_VALUE],
            ['min', Number.MIN_VALUE],
            ['false', false],
          ]),
          height: {
            value: points.length % 2 ? null : 1e21,
            unit: points.length % 2 ? 'feet' : 'meters',
            reference: 'datum"\\\0\ud800',
            placement: 'relative-to-terrain',
          },
          metadata: {
            kind,
            interpolation,
            timeBasis,
            endInclusive: true,
            issuedUtcTimeMs: points.length % 2 ? null : 900,
          },
        });
      }
  try {
    const snapshot = { receivedUtcTimeMs: 1000, eventUtcTimeMs: 1000, points };
    store.accept(snapshot);
    previous.accept(snapshot);
    expect(store.getState().latestBytes).toBe(previous.getState().latestBytes);
    const selection = store.select('arrival', null, false, false);
    try {
      const expected = previous.latest(null),
        actual = selection.read();
      expect(actual.map((value) => value.point)).toEqual(expected.points);
      expect(actual.map((value) => value.record?.metadata)).toEqual(
        expected.records.map((value) => value.metadata)
      );
    } finally {
      selection.release();
    }
    store.acceptBatch({
      receivedUtcTimeMs: 1100,
      eventUtcTimeMs: 1100,
      operations: [],
    });
    previous.acceptBatch({
      receivedUtcTimeMs: 1100,
      eventUtcTimeMs: 1100,
      operations: [],
    });
    expect(store.getState().latestBytes).toBe(previous.getState().latestBytes);
    const advanced = store.select('arrival', null, false, false);
    try {
      const expected = previous.latest(null);
      expect(advanced.getState()).toMatchObject({
        expiredCount: expected.expiredCount,
        visibleCount: expected.points.length,
      });
      expect(advanced.read().map((value) => value.point)).toEqual(
        expected.points
      );
    } finally {
      advanced.release();
    }
  } finally {
    previous.release();
    store.release();
    context.dispose();
  }
  expect(Object.values(getPointLiveStoreMemory(core))).toEqual(
    Array(10).fill(0)
  );
});

it('rejects an invalid tail before changing accepted values, clocks or ownership', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const store = createPointLiveStore(core, context, {
    retentionMs: 600_000,
    futureToleranceMs: 300_000,
    timeDomain: 'observation',
  });
  const point = {
    id: 'a',
    lng: 1,
    lat: 0,
    z: 0,
    attributes: {},
    observedUtcTimeMs: null,
  };
  try {
    store.accept({ receivedUtcTimeMs: 0, eventUtcTimeMs: 0, points: [point] });
    const before = store.getState();
    expect(() =>
      store.acceptSnapshots([
        {
          receivedUtcTimeMs: 10,
          eventUtcTimeMs: 10,
          points: [{ ...point, lng: 2 }],
        },
        {
          receivedUtcTimeMs: 20,
          eventUtcTimeMs: 20,
          points: [{ ...point, lat: 91 }],
        },
      ])
    ).toThrow(/row 1/);
    expect(store.getState()).toEqual(before);
    expect(() =>
      store.acceptBatch({
        receivedUtcTimeMs: 30,
        eventUtcTimeMs: 30,
        operations: [
          { kind: 'delete', id: 'a' },
          { kind: 'sample', point: { ...point, lng: NaN } },
        ],
      })
    ).toThrow(/row 1/);
    expect(store.getState()).toEqual(before);
    const selected = store.query('arrival', 'a', null);
    try {
      expect(selected.read()[0]).toMatchObject({ point: { lng: 1 } });
    } finally {
      selected.release();
    }
    store.acceptBatch({
      receivedUtcTimeMs: 40,
      eventUtcTimeMs: 40,
      operations: [{ kind: 'sample', point: { ...point, lng: 3 } }],
    });
    expect(store.getState().lastReceivedUtcTimeMs).toBe(40);
  } finally {
    store.release();
    context.dispose();
  }
  expect(getPointLiveStoreMemory(core)).toMatchObject({
    stores: 0,
    observations: 0,
    keys: 0,
    selections: 0,
    temporaryBytes: 0,
  });
});

it('projects changed identities and due expirations without repeating unchanged observations', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const store = createPointLiveStore(core, context, {
    retentionMs: 600_000,
    futureToleranceMs: 300_000,
    timeDomain: 'observation',
  });
  const point = (id: number, lng: number) => ({
    id,
    lng,
    lat: 0,
    z: 0,
    attributes: {},
    observedUtcTimeMs: null,
  });
  try {
    store.accept({
      receivedUtcTimeMs: 0,
      eventUtcTimeMs: 0,
      points: Array.from({ length: 1000 }, (_, id) => point(id, 0)),
    });
    const first = store.select('arrival', 1000, true, false);
    try {
      expect(first.getState()).toMatchObject({
        reset: true,
        inspectedCount: 1000,
        scheduledExpirations: 1000,
        count: 1000,
      });
    } finally {
      first.release();
    }
    for (let time = 1; time <= 20; time++) {
      store.acceptBatch({
        receivedUtcTimeMs: time,
        eventUtcTimeMs: time,
        operations: [{ kind: 'sample', point: point(7, time) }],
      });
      const change = store.select('arrival', 1000, true, false);
      try {
        expect(change.getState()).toMatchObject({
          reset: false,
          inspectedCount: 1,
          scheduledExpirations: 1000,
          count: 1,
          visibleCount: 1000,
        });
        expect(change.read()).toMatchObject([{ id: 7, point: { lng: time } }]);
      } finally {
        change.release();
      }
    }
    store.acceptBatch({
      receivedUtcTimeMs: 1001,
      eventUtcTimeMs: 1001,
      operations: [],
    });
    const expired = store.select('arrival', 1000, true, false);
    try {
      expect(expired.getState()).toMatchObject({
        count: 999,
        inspectedCount: 999,
        expiredCount: 999,
        visibleCount: 1,
        scheduledExpirations: 1,
      });
      expect(
        expired.read().every((value) => value.point === null && value.id !== 7)
      ).toBe(true);
    } finally {
      expired.release();
    }
    const restored = store.select('arrival', null, true, false);
    try {
      expect(restored.getState()).toMatchObject({
        reset: true,
        count: 1000,
        visibleCount: 1000,
        expiredCount: 0,
      });
    } finally {
      restored.release();
    }
  } finally {
    store.release();
    context.dispose();
  }
  expect(Object.values(getPointLiveStoreMemory(core))).toEqual(
    Array(10).fill(0)
  );
});

it('preserves latest values after failed native admission and returns only the requested identity', async () => {
  const runtime = await createCore('scalar'),
    core = { ...runtime, api: { ...runtime.api } },
    context = createPointHeightContext(core, 'sphere');
  const store = createPointLiveStore(core, context, {
    retentionMs: 600_000,
    futureToleranceMs: 300_000,
    timeDomain: 'observation',
  });
  const snapshot = {
    receivedUtcTimeMs: 0,
    eventUtcTimeMs: 0,
    points: Array.from({ length: 1000 }, (_, id) => ({
      id,
      lng: id,
      lat: 0,
      z: 0,
      attributes: {},
      observedUtcTimeMs: null,
    })),
  };
  try {
    store.accept(snapshot);
    const state = store.getState(),
      original = core.api.gm_live_store_accept;
    try {
      core.api.gm_live_store_accept = () => 1;
      expect(() =>
        store.accept({ ...snapshot, receivedUtcTimeMs: 1, points: [] })
      ).toThrow(/allocation|capacity/i);
    } finally {
      core.api.gm_live_store_accept = original;
    }
    expect(store.getState()).toEqual(state);
    const counter = core.api.gm_live_store_observe(1),
      before = Array.from(core.doubles(counter, 8));
    const selected = store.query('arrival', 777, null);
    try {
      expect(selected.read()).toMatchObject([{ id: 777, point: { lng: 777 } }]);
      const after = core.doubles(counter, 8);
      expect(after[6] - before[6]).toBe(1);
      expect(after[7] - before[7]).toBe(1);
      expect(after[5] - before[5]).toBe(0);
      expect(after[4] - before[4]).toBeLessThan(20);
    } finally {
      selected.release();
    }
    store.accept({ ...snapshot, receivedUtcTimeMs: 2, points: [] });
    expect(store.getState().arrivalCount).toBe(0);
  } finally {
    store.release();
    context.dispose();
  }
  expect(Object.values(getPointLiveStoreMemory(core))).toEqual(
    Array(10).fill(0)
  );
});

it('matches established latest semantics across deterministic mixed monotonic receipts', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const options = {
    retentionMs: 50,
    futureToleranceMs: 10,
    timeDomain: 'observation' as const,
  };
  const store = createPointLiveStore(core, context, options),
    previous = createLiveHistory(options);
  const lifetimes = new Map<number, number>();
  let seed = 0x8d13f2a7;
  const next = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  const point = (time: number): PointLiveStorePoint => {
    const number = next() % 10,
      id = next() % 2 ? number : String(number);
    return {
      id,
      lng: (next() % 36000) / 100,
      lat: (next() % 18000) / 100 - 90,
      z: (next() % 1000) / 10,
      attributes: {
        title: `value\n${next() % 3}`,
        value: (next() % 100) * 1e-7,
        enabled: Boolean(next() % 2),
      },
      observedUtcTimeMs: next() % 2 ? time - 3 : null,
      endUtcTimeMs: next() % 3 ? null : time + 15,
      segment: next() % 2 ? 'segment' : 7,
    };
  };
  try {
    for (let index = 0; index < 150; index++) {
      const time = index * 5;
      if (index % 11 === 0) {
        const unique = new Map<string | number, PointLiveStorePoint>();
        for (let count = 0; count < 8; count++) {
          const value = point(time);
          unique.set(value.id, value);
        }
        const snapshot = {
          receivedUtcTimeMs: time,
          eventUtcTimeMs: time,
          points: [...unique.values()],
        };
        store.accept(snapshot);
        previous.accept(snapshot);
      } else {
        const operations: PointLiveStoreOperation[] = [];
        for (let count = next() % 4; count > 0; count--) {
          const value = point(time);
          operations.push(
            next() % 3
              ? { kind: 'sample', point: value }
              : { kind: 'delete', id: value.id }
          );
        }
        const batch = {
          receivedUtcTimeMs: time,
          eventUtcTimeMs: time,
          operations,
        };
        store.acceptBatch(batch);
        previous.acceptBatch(batch);
      }
      expect(store.getState().latestBytes, `receipt ${index}`).toBe(
        previous.getState().latestBytes
      );
      for (const clock of ['arrival', 'event'] as const) {
        previous.configureClock(clock);
        for (const age of [null, 10]) {
          const expected = previous.latest(age),
            selected = store.select(clock, age, false, false);
          try {
            const actual = selected.read();
            expect(
              selected.getState(),
              `receipt ${index} ${clock}`
            ).toMatchObject({
              utcTimeMs: expected.utcTimeMs,
              complete: expected.complete,
              status: expected.status,
              expiredCount: expected.expiredCount,
              visibleCount: expected.points.length,
            });
            expect(
              actual.map((value) => value.point),
              `receipt ${index} ${clock}`
            ).toEqual(expected.points);
            for (let row = 0; row < actual.length; row++) {
              const source = expected.records[row],
                record = actual[row].record!;
              expect(record).toMatchObject({
                id: source.id,
                observedUtcTimeMs: source.observedUtcTimeMs,
                receivedUtcTimeMs: source.receivedUtcTimeMs,
                ageBasisUtcTimeMs: source.ageBasisUtcTimeMs,
                segment: source.segment,
              });
              if (!lifetimes.has(source.lifetime))
                lifetimes.set(source.lifetime, record.lifetime);
              expect(record.lifetime).toBe(lifetimes.get(source.lifetime));
            }
          } finally {
            selected.release();
          }
        }
      }
    }
  } finally {
    previous.release();
    store.release();
    context.dispose();
  }
  expect(Object.values(getPointLiveStoreMemory(core))).toEqual(
    Array(10).fill(0)
  );
});

it('updates one of 100000 native identities without full selection readback or full-view comparison', async () => {
  const core = await createCore('simd'),
    context = createPointHeightContext(core, 'sphere');
  const store = createPointLiveStore(core, context, {
    retentionMs: 600_000,
    futureToleranceMs: 300_000,
    timeDomain: 'observation',
  });
  const counter = core.api.gm_live_store_observe(1);
  try {
    store.accept({
      receivedUtcTimeMs: 0,
      eventUtcTimeMs: 0,
      points: Array.from({ length: 100_000 }, (_, id) => ({
        id,
        lng: id / 1000,
        lat: 0,
        z: 0,
        attributes: {},
        observedUtcTimeMs: null,
      })),
    });
    const initial = store.select('arrival', 1000, true, false);
    try {
      expect(initial.getState()).toMatchObject({
        count: 100_000,
        visibleCount: 100_000,
        scheduledExpirations: 100_000,
      });
    } finally {
      initial.release();
    }
    const before = Array.from(core.doubles(counter, 8));
    store.acceptBatch({
      receivedUtcTimeMs: 1,
      eventUtcTimeMs: 1,
      operations: [
        {
          kind: 'sample',
          point: {
            id: 70007,
            lng: 90,
            lat: 1,
            z: 2,
            attributes: {},
            observedUtcTimeMs: null,
          },
        },
      ],
    });
    const updated = store.select('arrival', 1000, true, false);
    try {
      expect(updated.getState()).toMatchObject({
        count: 1,
        inspectedCount: 1,
        visibleCount: 100_000,
        scheduledExpirations: 100_000,
      });
      const after = core.doubles(counter, 8);
      expect(after[0] - before[0]).toBe(1);
      expect(after[4] - before[4]).toBeLessThan(500);
      expect(after[6] - before[6]).toBe(1);
      expect(after[7] - before[7]).toBe(0);
    } finally {
      updated.release();
    }
    expect(getPointLiveStoreMemory(core)).toMatchObject({
      observations: 100_000,
      keys: 100_000,
      selections: 0,
      temporaryBytes: 0,
    });
  } finally {
    store.release();
    context.dispose();
  }
  expect(Object.values(getPointLiveStoreMemory(core))).toEqual(
    Array(10).fill(0)
  );
});

it.each(['scalar', 'simd'] as const)(
  'preserves U+FEFF and original negative zero in %s observations',
  async (variant) => {
    const core = await createCore(variant),
      context = createPointHeightContext(core, 'sphere');
    const options = {
      retentionMs: 600_000,
      futureToleranceMs: 300_000,
      timeDomain: 'observation' as const,
    };
    const store = createPointLiveStore(core, context, options),
      previous = createLiveHistory(options);
    const points: PointLiveStorePoint[] = [
      {
        id: '\ufeffid',
        lng: 1,
        lat: 2,
        z: 3,
        attributes: { ['\ufeffkey']: '\ufeffvalue' },
        segment: '\ufeffsegment',
        observedUtcTimeMs: 900,
      },
      {
        id: -0,
        lng: -0,
        lat: -0,
        z: -0,
        attributes: { negative: -0 },
        segment: -0,
        observedUtcTimeMs: 900,
      },
    ];
    try {
      const snapshot = { receivedUtcTimeMs: 1000, eventUtcTimeMs: 900, points };
      previous.accept(snapshot);
      store.accept(snapshot);
      expect(store.getState().latestBytes).toBe(
        previous.getState().latestBytes
      );
      for (const clock of ['arrival', 'event'] as const) {
        previous.configureClock(clock);
        const expected = previous.latest(null),
          selection = store.select(clock, null, false, false);
        try {
          expect(selection.read().map((value) => value.point)).toEqual(
            expected.points
          );
          expect(
            selection.read().map((value) => value.record?.segment)
          ).toEqual(expected.records.map((value) => value.segment));
        } finally {
          selection.release();
        }
        const query = store.query(clock, 0, null);
        try {
          expect(query.read()[0].point?.id).toBe(-0);
        } finally {
          query.release();
        }
      }
      store.acceptBatch({
        receivedUtcTimeMs: 1100,
        eventUtcTimeMs: 1000,
        operations: [
          { kind: 'delete', id: '\ufeffid' },
          { kind: 'delete', id: 0 },
        ],
      });
      expect(store.getState().arrivalCount).toBe(0);
    } finally {
      previous.release();
      store.release();
      context.dispose();
    }
  }
);
