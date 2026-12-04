// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import {
  createPointLiveHistory,
  createPointLiveHistoryBudget,
} from '../src/point-live-history.ts';
import {
  createLiveHistory,
  createLiveHistoryBudget,
} from './reference/live-history.ts';

it.each(['scalar', 'simd'] as const)(
  'owns %s retained receipts, clock indexes and exact logical charges',
  async (variant) => {
    const core = await createCore(variant),
      context = createPointHeightContext(core, 'sphere');
    const budget = createPointLiveHistoryBudget(core, 4096),
      referenceBudget = createLiveHistoryBudget(4096);
    const options = { retentionMs: 100, maxBytes: 2048, checkpointInterval: 3 };
    const history = createPointLiveHistory(core, context, options, budget),
      reference = createLiveHistory(options, referenceBudget);
    try {
      const snapshots = [
        {
          receivedUtcTimeMs: 100,
          eventUtcTimeMs: 10,
          points: [
            {
              id: 1,
              lng: 1,
              lat: 2,
              z: 3,
              observedUtcTimeMs: null,
              attributes: { name: 'number' },
            },
            {
              id: '1',
              lng: 4,
              lat: 5,
              z: 6,
              observedUtcTimeMs: null,
              attributes: { name: 'text' },
            },
          ],
        },
        {
          receivedUtcTimeMs: 110,
          eventUtcTimeMs: 20,
          points: [
            {
              id: '1',
              lng: 7,
              lat: 8,
              z: 9,
              observedUtcTimeMs: null,
              attributes: { name: 'changed' },
            },
          ],
        },
        { receivedUtcTimeMs: 120, eventUtcTimeMs: 20, points: [] },
        { receivedUtcTimeMs: 230, eventUtcTimeMs: 30, points: [] },
      ];
      for (const snapshot of snapshots) {
        history.accept(snapshot);
        reference.accept(snapshot);
        expect(history.getState()).toEqual(reference.getState());
        expect(budget.getState()).toEqual(referenceBudget.getState());
        for (const clock of ['arrival', 'event'] as const) {
          history.configureClock(clock);
          reference.configureClock(clock);
          expect(history.recordTimes()).toEqual(reference.recordTimes());
          expect(history.getState()).toEqual(reference.getState());
          for (const id of [1, '1', 'absent'])
            expect(history.hasRetainedId(id)).toBe(reference.hasRetainedId(id));
        }
      }
    } finally {
      history.release();
      reference.release();
      budget.release();
      context.dispose();
    }
  }
);

it('enforces shared history limits before notifying either source', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const budget = createPointLiveHistoryBudget(core, 450),
    referenceBudget = createLiveHistoryBudget(450);
  const options = { maxBytes: 400, checkpointInterval: 2 };
  const histories = [
    createPointLiveHistory(core, context, options, budget),
    createPointLiveHistory(core, context, options, budget),
  ];
  const references = [
    createLiveHistory(options, referenceBudget),
    createLiveHistory(options, referenceBudget),
  ];
  const notices: unknown[] = [],
    expected: unknown[] = [];
  const off = histories.map((history, source) =>
    history.subscribe(() =>
      notices.push({
        source,
        budget: budget.getState(),
        states: histories.map((value) => value.getState()),
      })
    )
  );
  const offReference = references.map((history, source) =>
    history.subscribe(() =>
      expected.push({
        source,
        budget: referenceBudget.getState(),
        states: references.map((value) => value.getState()),
      })
    )
  );
  try {
    for (let index = 0; index < 8; index++) {
      const source = index % 2;
      const snapshot = {
        receivedUtcTimeMs: index * 10,
        eventUtcTimeMs: index * 10,
        points: [
          {
            id: 'a',
            lng: index,
            lat: 0,
            z: 0,
            observedUtcTimeMs: null,
            attributes: { value: index },
          },
        ],
      };
      histories[source].accept(snapshot);
      references[source].accept(snapshot);
      expect(notices).toEqual(expected);
      expect(budget.getState()).toEqual(referenceBudget.getState());
      notices.length = expected.length = 0;
    }
  } finally {
    for (const unsubscribe of [...off, ...offReference]) unsubscribe();
    for (const history of [...histories, ...references]) history.release();
    budget.release();
    context.dispose();
  }
});

it('rejects foreign budgets before registering a history owner', async () => {
  const first = await createCore('scalar'),
    second = await createCore('scalar');
  const context = createPointHeightContext(second, 'sphere');
  const budget = createPointLiveHistoryBudget(first, 1024);
  try {
    expect(() => createPointLiveHistory(second, context, {}, budget)).toThrow(
      /runtime|core/i
    );
    expect(budget.getState()).toEqual({
      maxBytes: 1024,
      managedBytes: 0,
      sourceCount: 0,
    });
  } finally {
    budget.release();
    context.dispose();
  }
});

it('captures notification owners before a callback disposes, replaces and reenters the shared budget', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const budget = createPointLiveHistoryBudget(core, 450);
  const old = createPointLiveHistory(core, context, { maxBytes: 400 }, budget);
  const active = createPointLiveHistory(
    core,
    context,
    { maxBytes: 400 },
    budget
  );
  let replacement: ReturnType<typeof createPointLiveHistory> | undefined;
  const snapshot = (time: number) => ({
    receivedUtcTimeMs: time,
    eventUtcTimeMs: time,
    points: [
      {
        id: 'a',
        lng: time,
        lat: 0,
        z: 0,
        observedUtcTimeMs: null,
        attributes: {},
      },
    ],
  });
  const notices: string[] = [];
  let reenter = true;
  try {
    old.accept(snapshot(0));
    active.accept(snapshot(10));
    active.accept(snapshot(20));
    old.subscribe(() => notices.push('disposed'));
    active.subscribe(() => {
      notices.push('active');
      if (!reenter) return;
      reenter = false;
      expect(old.getState().recordCount).toBe(0);
      old.release();
      replacement = createPointLiveHistory(
        core,
        context,
        { maxBytes: 400 },
        budget
      );
      replacement.subscribe(() => notices.push('replacement'));
      active.accept(snapshot(40));
    });
    active.accept(snapshot(30));
    expect(notices).toEqual(['active', 'active']);
    expect(budget.getState().sourceCount).toBe(2);
    expect(active.getState().recordCount).toBe(3);
    expect(replacement!.getState().recordCount).toBe(0);
  } finally {
    old.release();
    active.release();
    replacement?.release();
    budget.release();
    context.dispose();
  }
});

it('keeps committed evictions when a listener throws and clears the pending notification batch', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const budget = createPointLiveHistoryBudget(core, 450);
  const first = createPointLiveHistory(
    core,
    context,
    { maxBytes: 400 },
    budget
  );
  const second = createPointLiveHistory(
    core,
    context,
    { maxBytes: 400 },
    budget
  );
  const snapshot = (time: number) => ({
    receivedUtcTimeMs: time,
    eventUtcTimeMs: time,
    points: [
      {
        id: 'a',
        lng: time,
        lat: 0,
        z: 0,
        observedUtcTimeMs: null,
        attributes: {},
      },
    ],
  });
  const failure = new Error('listener failed');
  let oldNotices = 0;
  try {
    first.accept(snapshot(0));
    second.accept(snapshot(10));
    second.accept(snapshot(20));
    first.subscribe(() => oldNotices++);
    const off = second.subscribe(() => {
      throw failure;
    });
    expect(() => second.accept(snapshot(30))).toThrow(failure);
    expect(first.getState().recordCount).toBe(0);
    expect(second.getState().recordCount).toBe(3);
    expect(oldNotices).toBe(0);
    off();
    second.accept(snapshot(40));
    expect(oldNotices).toBe(0);
    expect(budget.getState().managedBytes).toBeLessThanOrEqual(450);
  } finally {
    first.release();
    second.release();
    budget.release();
    context.dispose();
  }
});

it.each(['empty collection', 'dispose'] as const)(
  'enforces source limits again on %s after global eviction creates a base',
  async (action) => {
    const core = await createCore('scalar'),
      context = createPointHeightContext(core, 'sphere');
    const budget = createPointLiveHistoryBudget(core, 1400),
      referenceBudget = createLiveHistoryBudget(1400);
    const a = createPointLiveHistory(
      core,
      context,
      { maxBytes: 450, checkpointInterval: 1000 },
      budget
    );
    const b = createPointLiveHistory(
      core,
      context,
      { maxBytes: 1400, checkpointInterval: 1000 },
      budget
    );
    const expectedA = createLiveHistory(
      { maxBytes: 450, checkpointInterval: 1000 },
      referenceBudget
    );
    const expectedB = createLiveHistory(
      { maxBytes: 1400, checkpointInterval: 1000 },
      referenceBudget
    );
    const points = Array.from({ length: 3 }, (_, id) => ({
      id,
      lng: 0,
      lat: 0,
      z: 0,
      observedUtcTimeMs: null,
      endUtcTimeMs: 10_000,
      attributes: {},
    }));
    try {
      for (const [time, target, reference, values] of [
        [0, a, expectedA, points],
        [
          1,
          b,
          expectedB,
          [
            {
              id: 0,
              lng: 0,
              lat: 0,
              z: 0,
              observedUtcTimeMs: null,
              attributes: { text: 'x'.repeat(900) },
            },
          ],
        ],
        [2, a, expectedA, points],
        [3, b, expectedB, []],
      ] as const) {
        const snapshot = {
          receivedUtcTimeMs: time,
          eventUtcTimeMs: time,
          points: values,
        };
        target.accept(snapshot);
        reference.accept(snapshot);
        expect(a.getState()).toEqual(expectedA.getState());
        expect(b.getState()).toEqual(expectedB.getState());
        expect(budget.getState()).toEqual(referenceBudget.getState());
      }
      expect(a.getState()).toMatchObject({
        managedBytes: 938,
        maxBytes: 450,
        recordCount: 1,
      });
      if (action === 'empty collection') {
        b.acceptSnapshots([]);
        expectedB.acceptSnapshots([]);
      } else {
        b.release();
        expectedB.release();
      }
      expect(a.getState()).toEqual(expectedA.getState());
      expect(a.getState()).toMatchObject({ managedBytes: 0, recordCount: 0 });
      expect(b.getState()).toEqual(expectedB.getState());
      expect(budget.getState()).toEqual(referenceBudget.getState());
    } finally {
      a.release();
      b.release();
      expectedA.release();
      expectedB.release();
      budget.release();
      context.dispose();
    }
  }
);

it('preserves history controls, clock rollback, gaps and new-generation event adoption', async () => {
  const core = await createCore('simd'),
    context = createPointHeightContext(core, 'sphere');
  const budget = createPointLiveHistoryBudget(core, 8192),
    referenceBudget = createLiveHistoryBudget(8192);
  const history = createPointLiveHistory(
    core,
    context,
    { retentionMs: 100 },
    budget
  );
  const reference = createLiveHistory({ retentionMs: 100 }, referenceBudget);
  const point = {
    id: 'a',
    lng: 1,
    lat: 2,
    z: 3,
    observedUtcTimeMs: null,
    attributes: {},
  };
  const operations = [
    (value: typeof reference | typeof history) =>
      value.accept({
        receivedUtcTimeMs: 100,
        eventUtcTimeMs: 90,
        points: [point],
      }),
    (value: typeof reference | typeof history) =>
      value.markGap('\ufeffnetwork\u0000\n再接続', 101),
    (value: typeof reference | typeof history) =>
      value.accept({
        receivedUtcTimeMs: 110,
        eventUtcTimeMs: 100,
        points: [point],
      }),
    (value: typeof reference | typeof history) => value.setRecording(false),
    (value: typeof reference | typeof history) =>
      value.accept({ receivedUtcTimeMs: 120, eventUtcTimeMs: 110, points: [] }),
    (value: typeof reference | typeof history) => value.setRecording(true),
    (value: typeof reference | typeof history) =>
      value.accept({
        receivedUtcTimeMs: 130,
        eventUtcTimeMs: 120,
        points: [point],
      }),
    (value: typeof reference | typeof history) =>
      value.accept({ receivedUtcTimeMs: 125, eventUtcTimeMs: 130, points: [] }),
    (value: typeof reference | typeof history) => value.configureClock('event'),
    (value: typeof reference | typeof history) => value.resume(),
    (value: typeof reference | typeof history) =>
      value.accept({
        receivedUtcTimeMs: 10,
        eventUtcTimeMs: 5,
        points: [{ ...point, lng: 5 }],
      }),
    (value: typeof reference | typeof history) =>
      value.configureLimits({
        retentionMs: 10,
        maxBytes: 2048,
        timeDomain: 'valid-time',
      }),
    (value: typeof reference | typeof history) =>
      value.accept({
        receivedUtcTimeMs: 20,
        eventUtcTimeMs: 1_000_000,
        points: [],
      }),
    (value: typeof reference | typeof history) =>
      value.configureClock('arrival'),
    (value: typeof reference | typeof history) => value.setRecording(false),
    (value: typeof reference | typeof history) => value.reset(),
    (value: typeof reference | typeof history) =>
      value.accept({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: 0,
        points: [point],
      }),
    (value: typeof reference | typeof history) => value.resume(),
    (value: typeof reference | typeof history) =>
      value.accept({
        receivedUtcTimeMs: 1,
        eventUtcTimeMs: 1,
        points: [point],
      }),
  ];
  let notices = 0,
    expectedNotices = 0;
  const off = history.subscribe(() => notices++),
    offReference = reference.subscribe(() => expectedNotices++);
  try {
    for (const operation of operations) {
      operation(history);
      operation(reference);
      expect(history.getState()).toEqual(reference.getState());
      expect(budget.getState()).toEqual(referenceBudget.getState());
      expect(notices).toBe(expectedNotices);
      for (const generation of [1, 2, 3, 4]) {
        expect(history.recordTimes(generation)).toEqual(
          reference.recordTimes(generation)
        );
        expect(history.hasRetainedId('a', generation)).toBe(
          reference.hasRetainedId('a', generation)
        );
      }
      const selected = history.selectLatest(null, false, false);
      try {
        expect(selected.read().map((value) => value.point)).toEqual(
          reference.latest(null).points
        );
        expect(selected.getState().complete).toBe(
          reference.latest(null).complete
        );
      } finally {
        selected.release();
      }
    }
  } finally {
    off();
    offReference();
    history.release();
    reference.release();
    budget.release();
    context.dispose();
  }
});

it('rejects invalid receipt groups before changing either owner or notifying subscribers', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const budget = createPointLiveHistoryBudget(core, 450);
  const a = createPointLiveHistory(core, context, { maxBytes: 400 }, budget);
  const b = createPointLiveHistory(core, context, { maxBytes: 400 }, budget);
  const snapshot = {
    receivedUtcTimeMs: 0,
    eventUtcTimeMs: 0,
    points: [
      {
        id: 'a',
        lng: 0,
        lat: 0,
        z: 0,
        observedUtcTimeMs: null,
        attributes: {},
      },
    ],
  };
  try {
    a.accept(snapshot);
    b.accept(snapshot);
    const before = [a.getState(), b.getState(), budget.getState()];
    let notices = 0;
    a.subscribe(() => notices++);
    b.subscribe(() => notices++);
    expect(() =>
      b.acceptSnapshots([
        { ...snapshot, receivedUtcTimeMs: 10 },
        {
          ...snapshot,
          receivedUtcTimeMs: 20,
          points: [{ ...snapshot.points[0], lat: 91 }],
        },
      ])
    ).toThrow();
    expect([a.getState(), b.getState(), budget.getState()]).toEqual(before);
    expect(notices).toBe(0);
    for (const reason of ['', ' \n', '\ud800']) {
      expect(() => a.markGap(reason, 1)).toThrow();
      expect([a.getState(), b.getState(), budget.getState()]).toEqual(before);
    }
    b.acceptSnapshots([
      { ...snapshot, receivedUtcTimeMs: 10 },
      { ...snapshot, receivedUtcTimeMs: 20 },
    ]);
    expect(notices).toBeGreaterThan(0);
    expect(b.getState().recordCount).toBeGreaterThan(0);
  } finally {
    a.release();
    b.release();
    budget.release();
    context.dispose();
  }
});

it('keeps attached histories and independent selections alive after their budget reference is released', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const budget = createPointLiveHistoryBudget(core, 1024);
  const history = createPointLiveHistory(core, context, {}, budget);
  let notices = 0;
  history.subscribe(() => notices++);
  budget.release();
  try {
    expect(() => budget.getState()).toThrow(/disposed/);
    expect(() => createPointLiveHistory(core, context, {}, budget)).toThrow(
      /disposed/
    );
    history.accept({
      receivedUtcTimeMs: 1,
      eventUtcTimeMs: 1,
      points: [
        {
          id: '\ufeffa',
          lng: 1,
          lat: 2,
          z: 3,
          observedUtcTimeMs: null,
          attributes: {},
        },
      ],
    });
    expect(notices).toBe(1);
    const selected = history.selectLatest(null, false, false);
    try {
      history.release();
      expect(
        Array.from(core.doubles(core.api.gm_live_history_memory(), 5))
      ).toEqual([0, 0, 0, 0, 0]);
      expect(selected.read().map((value) => value.point)).toEqual([
        { id: '\ufeffa', lng: 1, lat: 2, z: 3, attributes: {} },
      ]);
    } finally {
      selected.release();
    }
    expect(
      Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
    ).toEqual(Array(10).fill(0));
  } finally {
    history.release();
    budget.release();
    context.dispose();
  }
});

it('finishes a captured listener list when its first callback disposes the notifying owner', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const budget = createPointLiveHistoryBudget(core, 1024);
  const history = createPointLiveHistory(core, context, {}, budget);
  const calls: number[] = [];
  history.subscribe(() => {
    calls.push(1);
    history.release();
  });
  history.subscribe(() => calls.push(2));
  try {
    history.accept({ receivedUtcTimeMs: 1, eventUtcTimeMs: 1, points: [] });
    expect(calls).toEqual([1, 2]);
    expect(budget.getState().sourceCount).toBe(0);
    expect(history.getState()).toMatchObject({
      complete: false,
      latestUtcTimeMs: null,
      managedBytes: 0,
      recordCount: 0,
    });
    expect(() => history.resume()).toThrow(/disposed/);
  } finally {
    history.release();
    budget.release();
    context.dispose();
  }
});

it('releases a closed owner even when its final enforcement listener throws', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const budget = createPointLiveHistoryBudget(core, 1400);
  const a = createPointLiveHistory(
    core,
    context,
    { maxBytes: 450, checkpointInterval: 1000 },
    budget
  );
  const b = createPointLiveHistory(
    core,
    context,
    { maxBytes: 1400, checkpointInterval: 1000 },
    budget
  );
  const points = Array.from({ length: 3 }, (_, id) => ({
    id,
    lng: 0,
    lat: 0,
    z: 0,
    observedUtcTimeMs: null,
    endUtcTimeMs: 10_000,
    attributes: {},
  }));
  const failure = new Error('close listener failed');
  let off = () => {};
  try {
    a.accept({ receivedUtcTimeMs: 0, eventUtcTimeMs: 0, points });
    b.accept({
      receivedUtcTimeMs: 1,
      eventUtcTimeMs: 1,
      points: [
        {
          id: 0,
          lng: 0,
          lat: 0,
          z: 0,
          observedUtcTimeMs: null,
          attributes: { text: 'x'.repeat(900) },
        },
      ],
    });
    a.accept({ receivedUtcTimeMs: 2, eventUtcTimeMs: 2, points });
    b.accept({ receivedUtcTimeMs: 3, eventUtcTimeMs: 3, points: [] });
    expect(a.getState().managedBytes).toBeGreaterThan(450);
    off = a.subscribe(() => {
      throw failure;
    });
    expect(() => b.release()).toThrow(failure);
    expect(budget.getState()).toMatchObject({
      sourceCount: 1,
      managedBytes: 0,
    });
    expect(core.doubles(core.api.gm_live_history_memory(), 5)[2]).toBe(1);
    expect(b.getState()).toMatchObject({
      managedBytes: 0,
      recordCount: 0,
      latestBytes: 0,
    });
    b.release();
  } finally {
    off();
    a.release();
    b.release();
    budget.release();
    context.dispose();
  }
});

it('uses the shared budget for recording admission while still accepting oversized latest values', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const budget = createPointLiveHistoryBudget(core, 160),
    referenceBudget = createLiveHistoryBudget(160);
  const history = createPointLiveHistory(
    core,
    context,
    { maxBytes: 10_000 },
    budget
  );
  const reference = createLiveHistory({ maxBytes: 10_000 }, referenceBudget);
  const points = Array.from({ length: 3 }, (_, index) => ({
    id: index + 1,
    lng: index + 10,
    lat: 0,
    z: 0,
    observedUtcTimeMs: null,
    attributes: {},
  }));
  try {
    for (const [time, count] of [
      [0, 2],
      [10, 3],
    ] as const) {
      const snapshot = {
        receivedUtcTimeMs: time,
        eventUtcTimeMs: time,
        points: points.slice(0, count),
      };
      history.accept(snapshot);
      reference.accept(snapshot);
      expect(history.getState()).toEqual(reference.getState());
      expect(budget.getState()).toEqual(referenceBudget.getState());
    }
    expect(history.getState().recordingStatus).toBe('budget-exceeded');
    const selected = history.selectLatest(null, false, false);
    try {
      expect(selected.read().map((value) => value.id)).toEqual([1, 2, 3]);
    } finally {
      selected.release();
    }
  } finally {
    history.release();
    reference.release();
    budget.release();
    context.dispose();
  }
});

it('does not open an eviction gap from an event receipt below the selected retention floor', async () => {
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const budget = createPointLiveHistoryBudget(core, 280),
    referenceBudget = createLiveHistoryBudget(280);
  const options = { clock: 'event' as const, maxBytes: 280, retentionMs: 50 };
  const history = createPointLiveHistory(core, context, options, budget),
    reference = createLiveHistory(options, referenceBudget);
  try {
    for (const value of [history, reference]) {
      value.accept({ receivedUtcTimeMs: 0, eventUtcTimeMs: 100, points: [] });
      value.accept({ receivedUtcTimeMs: 1, eventUtcTimeMs: 10, points: [] });
      value.acceptBatch({
        receivedUtcTimeMs: 2,
        eventUtcTimeMs: 200,
        operations: [],
      });
    }
    expect(reference.getState().gaps).toEqual([]);
    expect(history.getState()).toEqual(reference.getState());
    expect(history.recordTimes()).toEqual([200]);
  } finally {
    history.release();
    reference.release();
    budget.release();
    context.dispose();
  }
});
