// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { resizeTestWindow } from './window-viewport.ts';
import { expect, it } from 'vitest';
import { createServer } from 'vite';
import { fixtureDependencies } from './vite-fixture.ts';
import type { ViteDevServer } from 'vite';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import type { PointState } from '../src/types.ts';
import type { PointHeightState } from '../src/point-placement-types.ts';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import type { SummaryDisplayScenario } from './terrain-summary-display-harness.ts';
import type { SummaryPerformanceResult } from './terrain-summary-performance-harness.ts';

interface NumericReference {
  readonly variant: 'scalar' | 'simd';
  readonly terrain: SummaryDisplayScenario;
  readonly heightsSha256: string;
  readonly maskSha256: string;
  readonly vertices: number;
  readonly triangles: number;
  readonly tiles: number;
  readonly geometryLimited: boolean;
  readonly camera: { lng: number; lat: number; z: number };
}
interface NumericEvidence {
  readonly runs: Record<
    string,
    {
      wasm: { file: string; sha256: string }[];
      measurements: NumericReference[];
    }
  >;
}

type PerformanceScenario = SummaryDisplayScenario | 'height-rough-33';
interface QueryPerformanceConfiguration {
  readonly output: string;
  readonly order: 'before-first' | 'after-first';
  readonly scenario: 'local-tent' | 'height-rough-33';
  readonly pointCount?: 10000 | 100000;
  readonly geometryEvidence?: true;
  readonly localEdit?: true;
  readonly sequence?: 'preflight' | 'timing';
  readonly sampling?: {
    readonly schedule: 'fresh-page' | 'same-page';
    readonly campaignIndex: number;
    readonly warmupPairs: number;
    readonly measurementPairs: number;
  };
  readonly pair: {
    readonly file: string;
    readonly bytes: number;
    readonly sha256: string;
  };
}
const queryFile = process.env.STEP19_QUERY_APP_PERFORMANCE_CONFIG;
const queryConfig = queryFile
  ? (JSON.parse(
      await readFile(queryFile, 'utf8')
    ) as QueryPerformanceConfiguration)
  : undefined;
let queryPair:
  | {
      roots: Record<string, string>;
      comparison?: string;
      counterCounts?: { before: number; after: number };
      observationMapping?: {
        index: number;
        name: string;
        before: string;
        after: string;
      }[];
      copies: {
        side: string;
        copied: { file: string; bytes: number; sha256: string };
      }[];
    }
  | undefined;
if (queryConfig) {
  expect(queryConfig.output.startsWith('/')).toBe(true);
  expect(['before-first', 'after-first']).toContain(queryConfig.order);
  expect(['local-tent', 'height-rough-33']).toContain(queryConfig.scenario);
  if (queryConfig.scenario === 'height-rough-33')
    expect([10000, 100000]).toContain(queryConfig.pointCount);
  else expect(queryConfig.pointCount).toBeUndefined();
  if (queryConfig.geometryEvidence !== undefined)
    expect(queryConfig.geometryEvidence).toBe(true);
  if (queryConfig.localEdit !== undefined) {
    expect(queryConfig.localEdit).toBe(true);
    expect(queryConfig.scenario).toBe('local-tent');
    if (queryConfig.sequence !== 'timing')
      expect(queryConfig.geometryEvidence).toBe(true);
  }
  if (queryConfig.sequence !== undefined) {
    expect(['preflight', 'timing']).toContain(queryConfig.sequence);
    if (queryConfig.scenario === 'local-tent')
      expect(queryConfig.localEdit).toBe(true);
    if (queryConfig.sequence === 'preflight')
      expect(queryConfig.geometryEvidence).toBe(true);
    else expect(queryConfig.geometryEvidence).toBeUndefined();
  }
  if (queryConfig.sampling) {
    const sampling = queryConfig.sampling;
    expect(queryConfig.sequence).toBe('timing');
    expect(queryConfig.geometryEvidence).toBeUndefined();
    expect(['fresh-page', 'same-page']).toContain(sampling.schedule);
    expect(Number.isInteger(sampling.campaignIndex)).toBe(true);
    expect(sampling.campaignIndex).toBeGreaterThanOrEqual(0);
    expect(sampling.campaignIndex).toBeLessThan(3);
    expect(Number.isInteger(sampling.warmupPairs)).toBe(true);
    expect(sampling.warmupPairs).toBeGreaterThanOrEqual(0);
    expect(sampling.warmupPairs).toBeLessThanOrEqual(64);
    expect(Number.isInteger(sampling.measurementPairs)).toBe(true);
    expect(sampling.measurementPairs).toBeGreaterThan(0);
    expect(sampling.measurementPairs).toBeLessThanOrEqual(9);
    if (sampling.schedule === 'fresh-page')
      expect(sampling.warmupPairs).toBe(0);
  }
  expect(process.env.STEP19_TERRAIN_PERFORMANCE_BASELINE).toBeUndefined();
  const bytes = await readFile(queryConfig.pair.file);
  expect(bytes.length).toBe(queryConfig.pair.bytes);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(
    queryConfig.pair.sha256
  );
  queryPair = JSON.parse(bytes.toString());
  if (
    queryPair?.comparison !== undefined ||
    queryPair?.counterCounts !== undefined
  ) {
    expect(queryPair?.comparison).toBe('whole-W4-16-to-26');
    expect(queryPair?.counterCounts).toEqual({ before: 16, after: 26 });
    // Full-content preflight is separate from the bounded timing sequence.
    expect(['preflight', 'timing']).toContain(queryConfig.sequence);
    if (queryConfig.sequence === 'preflight')
      expect(queryConfig.geometryEvidence).toBe(true);
    const mapping = queryPair!.observationMapping;
    expect(mapping).toHaveLength(26);
    expect(new Set(mapping!.map((field) => field.name)).size).toBe(26);
    for (const [index, field] of mapping!.entries()) {
      expect(field.index).toBe(index);
      expect(field.name).toMatch(/^[A-Za-z][A-Za-z0-9]*$/);
      expect(field.before).toBe(index < 16 ? 'available' : 'unavailable');
      expect(field.after).toBe('available');
    }
  }
}
const wholeW4 = queryPair?.comparison === 'whole-W4-16-to-26';
const pairCounterCount = (side: string) =>
  wholeW4
    ? queryPair!.counterCounts![side === 'before' ? 'before' : 'after']
    : side === 'before'
      ? 25
      : 26;
const counterContractFor = (side: string) =>
  wholeW4
    ? {
        comparison: 'whole-W4-16-to-26' as const,
        count: pairCounterCount(side),
        names: queryPair!
          .observationMapping!.filter(
            (field) =>
              field[side === 'before' ? 'before' : 'after'] === 'available'
          )
          .map((field) => field.name),
      }
    : undefined;
const checkPairCounterContract = (result: SummaryPerformanceResult) => {
  if (!wholeW4) return;
  const expected = counterContractFor(result.options.querySide!)!;
  const observed = (result.queryApp as unknown as { counterContract?: unknown })
    .counterContract;
  // The executable predecessor finishes its real map operations, then fails
  // this missing contract observation. No native counter is read out of bounds.
  expect(
    observed,
    'whole-W4 sequence must confirm the loaded facade contract'
  ).toBeDefined();
  expect(observed).toEqual({
    ...expected,
    observedCount: expected.count,
    observedNames: expected.names,
  });
  for (const action of [result.preparation.startup, ...result.actions]) {
    expect(Object.keys(action.beforeWork.surface!)).toEqual(expected.names);
    expect(Object.keys(action.afterWork.surface!)).toEqual(expected.names);
    for (const field of queryPair!.observationMapping!)
      if (!expected.names.includes(field.name)) {
        expect(action.beforeWork.surface![field.name]).toBeUndefined();
        expect(action.afterWork.surface![field.name]).toBeUndefined();
      }
  }
};
interface SamplingTrial {
  readonly schedule: 'fresh-page' | 'same-page';
  readonly campaignIndex: number;
  readonly phase: 'warmup' | 'measurement';
  readonly sampleIndex: number;
  readonly ordinal: number;
  readonly order: 'before-first' | 'after-first';
}
interface SampleExecution {
  readonly pageExecutionIndex: number;
  readonly pageUrl: string;
  readonly resourceWindow: {
    readonly beganAtMs: number;
    readonly endedAtMs: number;
    readonly entries: readonly {
      readonly name: string;
      readonly startTime: number;
    }[];
  };
}
const checkSampleExecution = (
  result: SummaryPerformanceResult,
  sample: SamplingTrial,
  pageUrl: string,
  previous: SampleExecution | undefined
): SampleExecution => {
  const actual = (result as unknown as { sampleExecution?: SampleExecution })
    .sampleExecution;
  expect(
    actual,
    'each execute must observe its own page ordinal and resource window'
  ).toBeDefined();
  expect(actual!.pageUrl).toBe(pageUrl);
  expect(actual!.pageExecutionIndex).toBe(
    sample.schedule === 'fresh-page' ? 0 : sample.ordinal
  );
  const window = actual!.resourceWindow;
  expect(Number.isFinite(window.beganAtMs)).toBe(true);
  expect(Number.isFinite(window.endedAtMs)).toBe(true);
  expect(window.endedAtMs).toBeGreaterThanOrEqual(window.beganAtMs);
  if (sample.schedule === 'same-page' && previous) {
    expect(actual!.pageUrl).toBe(previous.pageUrl);
    expect(window.beganAtMs).toBeGreaterThanOrEqual(
      previous.resourceWindow.endedAtMs
    );
  }
  for (const entry of window.entries) {
    expect(Number.isFinite(entry.startTime)).toBe(true);
    expect(entry.startTime).toBeGreaterThanOrEqual(window.beganAtMs);
    expect(entry.startTime).toBeLessThanOrEqual(window.endedAtMs);
  }
  expect(window.entries.map((entry) => entry.name)).toEqual(
    result.loadedResources
  );
  expect(
    window.entries.filter((entry) => entry.name.endsWith('.wasm'))
  ).toHaveLength(1);
  return actual!;
};
interface QueryActionObservation {
  readonly pointCount: number;
  readonly raw: readonly PointState[];
  readonly heights: readonly PointHeightState[];
  readonly getterSurfaceDelta: Readonly<Record<string, number>>;
}
type QueryAction = SummaryPerformanceResult['actions'][number] & {
  readonly queryApp: QueryActionObservation;
  readonly beforeWork: { readonly surface: Readonly<Record<string, number>> };
  readonly afterWork: { readonly surface: Readonly<Record<string, number>> };
};
const queryAction = (
  action: SummaryPerformanceResult['actions'][number]
): QueryAction => {
  const result = action as QueryAction;
  // Base RED uses the old executable harness; missing observation is the failure.
  expect(
    result.queryApp,
    'ordinary map actions must record completed points and surface work'
  ).toBeDefined();
  expect(result.beforeWork.surface).toBeDefined();
  expect(result.afterWork.surface).toBeDefined();
  return result;
};
const workDelta = (action: QueryAction, name: string) =>
  action.afterWork.surface[name] - action.beforeWork.surface[name];
interface SequenceObservation {
  readonly format: string;
  readonly mode: 'preflight' | 'timing';
  readonly actionNames: readonly string[];
  readonly wall: {
    beganAtMs: number;
    endedAtMs: number;
    elapsedMs: number;
    includes: string;
  };
  readonly cpu: {
    inputMs: number;
    mapRafCpuMs: number;
    inputAndMapRafCpuMs: number;
  };
  readonly gpu: {
    complete: boolean;
    elapsedMs: number | null;
    samples: number;
    drainBeganAtMs: number;
    drainEndedAtMs: number;
    drainPolicy: string;
    rawSamples: SummaryPerformanceResult['actions'][number]['gpu'];
    associationErrors: readonly string[];
  };
  readonly frameRanges: readonly {
    action: string;
    startInclusive: number;
    endExclusive: number;
    firstAt: number | null;
    nextAt: number | null;
  }[];
  readonly memory: {
    peakScope: string;
    before: SummaryPerformanceResult['actions'][number]['beforeMemory'];
    after: SummaryPerformanceResult['actions'][number]['afterMemory'];
  };
  readonly final: QueryActionObservation & {
    beganAtMs: number;
    endedAtMs: number;
    sampledIds: readonly number[];
    coverage: string;
  };
  readonly acceptanceClaimed: false;
}
const sequenceEvidence = (
  result: SummaryPerformanceResult
): SequenceObservation => {
  const evidence = (result as unknown as { sequence?: SequenceObservation })
    .sequence;
  // Base accepts this opt-in configuration and renders successfully; it lacks
  // the ordered-column observation rather than a file, import or native export.
  expect(
    evidence,
    'completed map must record the explicit action sequence'
  ).toBeDefined();
  return evidence!;
};
const checkSequenceResult = (
  result: SummaryPerformanceResult,
  side: string,
  observed: boolean
) => {
  const s = sequenceEvidence(result),
    local = queryConfig!.localEdit === true;
  const names = local
    ? ['first-build', 'local-edit', 'all-horizontal', 'z-only', 'idle']
    : ['first-build', 'all-horizontal', 'z-only', 'idle'];
  expect(s.format).toBe('ordinary-app-action-sequence-v1');
  expect(s.mode).toBe(queryConfig!.sequence);
  expect(s.actionNames).toEqual(names);
  expect(result.actions.map((action) => action.name)).toEqual(names);
  expect(
    result.actions.map(
      (action) => (action as unknown as { clockMs: number }).clockMs
    )
  ).toEqual(local ? [1000, 1000, 1100, 1200, 1200] : [1000, 1100, 1200, 1200]);
  expect(s.acceptanceClaimed).toBe(false);
  for (const time of [
    s.wall.beganAtMs,
    s.wall.endedAtMs,
    s.wall.elapsedMs,
    s.cpu.inputMs,
    s.cpu.mapRafCpuMs,
    s.cpu.inputAndMapRafCpuMs,
  ]) {
    expect(Number.isFinite(time)).toBe(true);
    expect(time).toBeGreaterThanOrEqual(0);
  }
  expect(s.wall.elapsedMs).toBe(s.wall.endedAtMs - s.wall.beganAtMs);
  expect(s.cpu.inputMs).toBe(
    result.actions.reduce((sum, action) => sum + action.inputMs, 0)
  );
  const frames = result.actions.flatMap((action) => action.frames);
  expect(s.cpu.mapRafCpuMs).toBe(
    frames.reduce((sum, frame) => sum + frame.cpuMs, 0)
  );
  expect(s.cpu.inputAndMapRafCpuMs).toBe(s.cpu.inputMs + s.cpu.mapRafCpuMs);
  expect(new Set(frames.map((frame) => frame.at)).size).toBe(frames.length);
  for (let index = 1; index < frames.length; index++)
    expect(frames[index].at).toBeGreaterThan(frames[index - 1].at);
  expect(s.frameRanges).toHaveLength(names.length);
  let cursor = 0;
  const assigned = new Set<number>();
  for (const [index, action] of result.actions.entries()) {
    const startInclusive = cursor;
    cursor += action.frames.length;
    const range = s.frameRanges[index];
    expect(range).toEqual({
      action: action.name,
      startInclusive,
      endExclusive: cursor,
      firstAt: action.frames[0]?.at ?? null,
      nextAt: frames[cursor]?.at ?? null,
    });
    if (result.options.pass === 'gpu') {
      expect(action.gpu.map((sample) => sample.at)).toEqual(
        action.frames.map((frame) => frame.at)
      );
      for (const sample of action.gpu) {
        const ordinal = frames.findIndex((frame) => frame.at === sample.at);
        expect(ordinal).toBeGreaterThanOrEqual(startInclusive);
        expect(ordinal).toBeLessThan(cursor);
        expect(assigned.has(ordinal)).toBe(false);
        expect(sample.at).toBeGreaterThanOrEqual(range.firstAt!);
        if (range.nextAt !== null) expect(sample.at).toBeLessThan(range.nextAt);
        assigned.add(ordinal);
      }
    }
    if (s.mode === 'timing') {
      expect(action.queryApp).toBeUndefined();
      expect(
        (action as unknown as { residentGeometry?: unknown }).residentGeometry
      ).toBeUndefined();
    }
    const a = action as QueryAction;
    expect(Object.keys(a.afterWork.surface)).toHaveLength(
      pairCounterCount(side)
    );
    if (!observed)
      expect(
        Object.values(a.afterWork.surface).every((value) => value === 0)
      ).toBe(true);
    else {
      if (side === 'after') {
        expect(workDelta(a, 'triangleInvariantEvaluations')).toBe(0);
        if (index === 0)
          expect(workDelta(a, 'triangleInvariantBuildEvaluations')).toBe(
            a.geometryMetadata.triangles
          );
        else if (action.name !== 'local-edit')
          expect(workDelta(a, 'triangleInvariantBuildEvaluations')).toBe(0);
      } else
        expect(
          a.afterWork.surface.triangleInvariantBuildEvaluations
        ).toBeUndefined();
      if (action.name === 'first-build' || action.name === 'local-edit')
        expect(workDelta(a, 'patchBuilds')).toBeGreaterThan(0);
      else {
        expect(workDelta(a, 'patchBuilds')).toBe(0);
        expect(
          a.afterWork.geometry.surfaceReplaceCalls -
            a.beforeWork.geometry.surfaceReplaceCalls
        ).toBe(0);
      }
      if (action.name === 'local-edit')
        expect(workDelta(a, 'patchReuses')).toBeGreaterThan(0);
      if (action.name === 'all-horizontal')
        expect(workDelta(a, 'triangleTests')).toBeGreaterThan(0);
      if (action.name === 'z-only') {
        expect(workDelta(a, 'triangleTests')).toBe(0);
        expect(workDelta(a, 'stationaryReuses')).toBeGreaterThanOrEqual(
          queryConfig!.pointCount ?? 3
        );
      }
    }
    if (index >= (local ? 2 : 1)) {
      const stable = result.actions[local ? 1 : 0];
      expect(action.geometryMetadata).toEqual(stable.geometryMetadata);
      expect(action.view).toEqual(stable.view);
      expect(action.terrain).toEqual(stable.terrain);
    }
  }
  const samples = result.actions.flatMap((action) => action.gpu);
  expect(s.gpu.samples).toBe(samples.length);
  expect(s.gpu.associationErrors).toEqual([]);
  expect(s.gpu.rawSamples).toEqual(samples);
  expect(new Set(s.gpu.rawSamples.map((sample) => sample.at)).size).toBe(
    samples.length
  );
  if (result.options.pass === 'gpu') {
    expect(assigned.size).toBe(frames.length);
    const available =
      frames.every((frame) => frame.submitted) &&
      samples.every(
        (sample) =>
          sample.status === 'ready' &&
          sample.error === null &&
          sample.ms !== null &&
          Number.isFinite(sample.ms) &&
          sample.ms >= 0
      );
    expect(s.gpu.complete).toBe(available);
    expect(s.gpu.elapsedMs).toBe(
      available ? samples.reduce((sum, sample) => sum + sample.ms!, 0) : null
    );
  } else {
    expect(s.gpu.complete).toBe(false);
    expect(s.gpu.elapsedMs).toBeNull();
  }
  expect(s.gpu.drainPolicy).toBe(
    s.mode === 'timing' ? 'after-whole-column' : 'after-each-action'
  );
  expect(s.gpu.drainBeganAtMs).toBeGreaterThanOrEqual(s.wall.endedAtMs);
  expect(s.gpu.drainEndedAtMs).toBeGreaterThanOrEqual(s.gpu.drainBeganAtMs);
  expect(s.final.beganAtMs).toBeGreaterThanOrEqual(s.gpu.drainEndedAtMs);
  expect(s.final.endedAtMs).toBeGreaterThanOrEqual(s.final.beganAtMs);
  expect(s.memory.peakScope).toBe(
    result.options.pass !== 'memory'
      ? 'not-reset-in-this-pass'
      : s.mode === 'timing'
        ? 'whole-column'
        : 'each-action'
  );
  expect(s.memory.before).toEqual(result.actions[0].beforeMemory);
  expect(s.memory.after).toEqual(result.actions.at(-1)!.afterMemory);
  // These three IDs are a bounded final sanity check, never all-ID equivalence.
  const count = queryConfig!.pointCount ?? 3;
  const ids = local ? [0, 1, 2] : [0, Math.floor(count / 2), count - 1];
  expect(s.final.pointCount).toBe(count);
  expect(s.final.sampledIds).toEqual(ids);
  expect(s.final.raw.map((point) => point.id)).toEqual(ids);
  expect(s.final.heights).toHaveLength(3);
  expect(
    Object.values(s.final.getterSurfaceDelta).every((value) => value === 0)
  ).toBe(true);
  for (const [index, id] of ids.entries()) {
    const raw = s.final.raw[index],
      height = s.final.heights[index];
    const lng = local
      ? 0.125 + [-0.02, 0, 0.02][id]
      : ((id % 317) - 158) / 16000;
    const lat = local
      ? 0.875 + [0.01, 0, -0.01][id]
      : (Math.floor(id / 317) - 158) / 16000;
    expect(raw.current).toEqual({ lng: lng + 0.0001, lat, z: 110 });
    expect(raw.target).toEqual(raw.current);
    expect(raw.timestampMs).toBe(1200);
    expect(raw.attributes).toEqual({});
    expect(height.inputMeters).toBe(110);
    expect(height.placement.mode).toBe('relative-to-terrain');
    expect(height.status).toBe('resolved');
    expect(height.position).not.toBeNull();
    expect(Object.values(height.position!).every(Number.isFinite)).toBe(true);
  }
};
const compareTimingSequencePair = (
  before: SummaryPerformanceResult,
  after: SummaryPerformanceResult
) => {
  const a = sequenceEvidence(before),
    b = sequenceEvidence(after);
  expect(after.inputs).toEqual(before.inputs);
  expect(b.final.sampledIds).toEqual(a.final.sampledIds);
  expect(b.final.raw).toEqual(a.final.raw);
  expect(b.final.heights).toEqual(a.final.heights);
  expect(
    (after as SummaryPerformanceResult & LargeResult).largeFixture
  ).toEqual((before as SummaryPerformanceResult & LargeResult).largeFixture);
  for (const [index, previous] of before.actions.entries()) {
    const current = after.actions[index];
    for (const key of [
      'name',
      'geometryMetadata',
      'quality',
      'view',
      'terrain',
      'rendering',
    ] as const)
      expect(current[key], key).toEqual(previous[key]);
    if (wholeW4)
      for (const name of [
        'originValidationValues',
        'vertexValidationValues',
        'indexValidationValues',
      ]) {
        const currentWork = workDelta(current as QueryAction, name);
        const previousWork = workDelta(previous as QueryAction, name);
        expect(currentWork).toBeLessThanOrEqual(previousWork);
        if (before.options.observation && previous.name === 'local-edit')
          expect(currentWork).toBeLessThan(previousWork);
      }
    for (const key of [
      'searches',
      'candidatePatches',
      'nodeVisits',
      'triangleTests',
      'stationaryReuses',
      'movingTriangleReuses',
      'competitorQueries',
      'patchBuilds',
      'patchReuses',
      'builtNodes',
      'upperNodeVisits',
      'upperBuilds',
      'radialRayBuilds',
    ])
      expect(workDelta(current as QueryAction, key)).toBe(
        workDelta(previous as QueryAction, key)
      );
  }
};
const checkQueryResult = (
  result: SummaryPerformanceResult,
  side: string,
  observed: boolean
) => {
  const initial = queryAction(result.actions[0]);
  expect(result.actions.map((item) => item.name)).toEqual([
    'first-build',
    'all-horizontal',
    'z-only',
    'idle',
  ]);
  const [first, moved, vertical, idle] = result.actions.map(queryAction);
  for (const [index, action] of [first, moved, vertical, idle].entries()) {
    const q = action.queryApp;
    expect(q.pointCount).toBe(3);
    expect(q.raw.map((point) => point.id)).toEqual([0, 1, 2]);
    expect(q.heights).toHaveLength(3);
    expect(
      Object.values(q.getterSurfaceDelta).every((value) => value === 0)
    ).toBe(true);
    expect(Object.keys(action.afterWork.surface)).toHaveLength(
      pairCounterCount(side)
    );
    expect(action.view).toEqual(initial.view);
    expect(action.geometryMetadata).toEqual(initial.geometryMetadata);
    for (const [id, point] of q.raw.entries()) {
      const expectedLng =
        [0.125 - 0.02, 0.125, 0.125 + 0.02][id] + (index ? 0.0001 : 0);
      const expectedLat = [0.875 + 0.01, 0.875, 0.875 - 0.01][id];
      const expectedZ = index >= 2 ? 110 : 100;
      expect(point.current).toEqual({
        lng: expectedLng,
        lat: expectedLat,
        z: expectedZ,
      });
      expect(point.target).toEqual(point.current);
      expect(point.generation).toBe(initial.queryApp.raw[id].generation);
      expect(point.attributes).toEqual({});
      expect(Number.isFinite(point.timestampMs)).toBe(true);
      expect(q.heights[id].inputMeters).toBe(expectedZ);
      expect(q.heights[id].placement.mode).toBe('relative-to-terrain');
      expect(q.heights[id].status).toBe('resolved');
      expect(q.heights[id].surfaceStatus).not.toBeNull();
      expect(q.heights[id].position).not.toBeNull();
      expect(
        Object.values(q.heights[id].position!).every(Number.isFinite)
      ).toBe(true);
    }
    if (!observed) {
      expect(
        Object.values(action.afterWork.surface).every((value) => value === 0)
      ).toBe(true);
    } else {
      if (side === 'after') {
        expect(workDelta(action, 'triangleInvariantEvaluations')).toBe(0);
        expect(workDelta(action, 'triangleInvariantBuildEvaluations')).toBe(
          index === 0 ? initial.geometryMetadata.triangles : 0
        );
      } else {
        expect(
          action.afterWork.surface.triangleInvariantBuildEvaluations
        ).toBeUndefined();
        if (index < 2 && !wholeW4)
          expect(
            workDelta(action, 'triangleInvariantEvaluations')
          ).toBeGreaterThan(0);
      }
      if (index > 0) {
        expect(workDelta(action, 'patchBuilds')).toBe(0);
        expect(
          action.afterWork.geometry.createdMeshes -
            action.beforeWork.geometry.createdMeshes
        ).toBe(0);
        expect(
          action.afterWork.geometry.surfaceReplaceCalls -
            action.beforeWork.geometry.surfaceReplaceCalls
        ).toBe(0);
      }
    }
  }
  if (observed) {
    expect(workDelta(first, 'patchBuilds')).toBeGreaterThan(0);
    expect(workDelta(moved, 'triangleTests')).toBeGreaterThan(0);
    expect(workDelta(vertical, 'triangleTests')).toBe(0);
    expect(workDelta(vertical, 'stationaryReuses')).toBeGreaterThanOrEqual(3);
    expect(
      vertical.afterWork.height.normalBuilds -
        vertical.beforeWork.height.normalBuilds
    ).toBe(0);
  }
  for (let id = 0; id < 3; id++)
    expect(vertical.queryApp.heights[id].position!.z).toBeGreaterThan(
      moved.queryApp.heights[id].position!.z
    );
  expect(idle.queryApp.raw).toEqual(vertical.queryApp.raw);
  expect(idle.queryApp.heights).toEqual(vertical.queryApp.heights);
};
const checkLocalEditResult = (
  result: SummaryPerformanceResult,
  side: string,
  observed: boolean
) => {
  // The predecessor executes ordinary point actions, then fails this behavioral
  // assertion rather than an unavailable import or native export.
  expect(
    result.actions.map((item) => item.name),
    'actual child payload edit must execute'
  ).toEqual(
    queryConfig?.sequence
      ? ['first-build', 'local-edit', 'all-horizontal', 'z-only', 'idle']
      : ['first-build', 'local-edit', 'idle']
  );
  const actionList = result.actions.map(queryAction);
  const first = actionList[0],
    edited = actionList[1],
    idle = actionList.at(-1)!;
  const hasMotion = Boolean(queryConfig?.sequence);
  const fixture = (
    result.queryApp as unknown as {
      localEdit?: {
        name: string;
        parentSamples: number;
        childSamples: number;
        bounds: { west: number; north: number; east: number; south: number };
        changes: {
          index: number;
          parentX: number;
          parentY: number;
          before: number;
          after: number;
        }[];
        actionClock: number;
      };
    }
  ).localEdit;
  expect(fixture).toBeDefined();
  expect(fixture!.name).toBe('local-child-edit');
  expect([
    fixture!.parentSamples,
    fixture!.childSamples,
    fixture!.actionClock,
  ]).toEqual([513 * 513, 81, 1000]);
  const bounds = {
    west: 60 / 512,
    north: 1 - 60 / 512,
    east: 68 / 512,
    south: 1 - 68 / 512,
  };
  expect(fixture!.bounds).toEqual(bounds);
  const parentValues = Float32Array.from(
    { length: 513 * 513 },
    (_, at) =>
      24 *
      Math.max(0, 1 - Math.abs((at % 513) - 64) / 16) *
      Math.max(0, 1 - Math.abs(Math.floor(at / 513) - 64) / 16)
  );
  const childValues = Float32Array.from(
    { length: 81 },
    (_, at) => parentValues[(60 + Math.floor(at / 9)) * 513 + 60 + (at % 9)]
  );
  const changedValues = new Float32Array(childValues),
    changes = [];
  for (let y = 3; y <= 5; y++)
    for (let x = 3; x <= 5; x++) {
      const index = y * 9 + x;
      changedValues[index] += 10;
      changes.push({
        index,
        parentX: 60 + x,
        parentY: 60 + y,
        before: childValues[index],
        after: changedValues[index],
      });
    }
  expect(fixture!.changes).toEqual(changes);
  expect(result.inputs.initial).toHaveLength(1);
  expect(result.inputs.replacement).toHaveLength(1);
  const original = result.inputs.initial[0],
    replacement = result.inputs.replacement[0];
  expect(original.revision).toBe('local-child-0');
  expect(replacement.revision).toBe('local-child-1');
  expect(original.grids).toHaveLength(2);
  expect(replacement.grids).toHaveLength(2);
  expect(replacement.grids[0]).toEqual(original.grids[0]);
  expect(original.grids[0]).toMatchObject({
    id: 'grid',
    parentId: null,
    level: 0,
    bounds: { west: 0, north: 1, east: 1, south: 0 },
    grid: {
      revision: '1',
      width: 513,
      height: 513,
      heightsSha256: hashBytes(new Uint8Array(parentValues.buffer)),
    },
  });
  for (const [phase, input] of [original, replacement].entries()) {
    const child = input.grids[1];
    expect(child).toMatchObject({
      id: 'local-child',
      parentId: 'grid',
      level: 1,
      bounds,
      grid: {
        revision: phase ? 'child-1' : 'child-0',
        width: 9,
        height: 9,
        sampleLocation: 'nodes',
        halo: 0,
        bounds,
        heightsSha256: hashBytes(
          new Uint8Array((phase ? changedValues : childValues).buffer)
        ),
        maskSha256: hashBytes(new Uint8Array(81).fill(1)),
      },
    });
    expect(
      (child.grid!.bounds.east - child.grid!.bounds.west) /
        (child.grid!.width - 1)
    ).toBe(1 / 512);
    expect(
      (child.grid!.bounds.north - child.grid!.bounds.south) /
        (child.grid!.height - 1)
    ).toBe(1 / 512);
  }
  for (let y = 0; y < 9; y++)
    for (let x = 0; x < 9; x++)
      if (x === 0 || y === 0 || x === 8 || y === 8)
        expect(changedValues[y * 9 + x]).toBe(
          parentValues[(60 + y) * 513 + 60 + x]
        );
  for (const [index, action] of actionList.entries()) {
    const q = action.queryApp;
    expect(q.pointCount).toBe(3);
    expect(q.raw.map((point) => point.id)).toEqual([0, 1, 2]);
    if (!hasMotion || index < 2) expect(q.raw).toEqual(first.queryApp.raw);
    expect(q.heights).toHaveLength(3);
    expect(action.view).toEqual(first.view);
    expect(action.quality).toEqual(first.quality);
    expect(
      Object.values(q.getterSurfaceDelta).every((value) => value === 0)
    ).toBe(true);
    expect(Object.keys(action.afterWork.surface)).toHaveLength(
      pairCounterCount(side)
    );
    for (const [id, point] of q.raw.entries()) {
      expect(point.current).toEqual({
        lng:
          0.125 + [-0.02, 0, 0.02][id] + (hasMotion && index >= 2 ? 0.0001 : 0),
        lat: 0.875 + [0.01, 0, -0.01][id],
        z: hasMotion && index >= 3 ? 110 : 100,
      });
      expect(point.target).toEqual(point.current);
      // Terrain changes re-evaluate drawing heights, not static raw positions.
      // Before motion, a latest-snapshot query retains startup evaluation.
      // Opt-in sequence motion advances only the explicit point command clock.
      expect(point.timestampMs).toBe(
        hasMotion && index >= 2 ? (index === 2 ? 1100 : 1200) : 0
      );
      const inside =
        point.current.lng > bounds.west &&
        point.current.lng < bounds.east &&
        point.current.lat > bounds.south &&
        point.current.lat < bounds.north;
      expect(inside).toBe(id === 1);
      expect(q.heights[id].inputMeters).toBe(
        hasMotion && index >= 3 ? 110 : 100
      );
      expect(q.heights[id].placement).toEqual(
        first.queryApp.heights[id].placement
      );
      expect(q.heights[id].placement.mode).toBe('relative-to-terrain');
      expect(q.heights[id].status).toBe('resolved');
      expect(q.heights[id].position).not.toBeNull();
      expect(
        Object.values(q.heights[id].position!).every(Number.isFinite)
      ).toBe(true);
    }
    if (!observed)
      expect(
        Object.values(action.afterWork.surface).every((value) => value === 0)
      ).toBe(true);
    else {
      if (side === 'after') {
        expect(workDelta(action, 'triangleInvariantEvaluations')).toBe(0);
        if (index === 0)
          expect(workDelta(action, 'triangleInvariantBuildEvaluations')).toBe(
            action.geometryMetadata.triangles
          );
        if (index >= 2)
          expect(workDelta(action, 'triangleInvariantBuildEvaluations')).toBe(
            0
          );
      } else
        expect(
          action.afterWork.surface.triangleInvariantBuildEvaluations
        ).toBeUndefined();
      if (index < 2)
        expect(workDelta(action, 'patchBuilds')).toBeGreaterThan(0);
    }
  }
  expect(edited.queryApp.heights[1].position!.z).toBeGreaterThan(
    first.queryApp.heights[1].position!.z
  );
  const stable = hasMotion ? actionList[3] : edited;
  expect(idle.queryApp.raw).toEqual(stable.queryApp.raw);
  expect(idle.queryApp.heights).toEqual(stable.queryApp.heights);
  if (hasMotion)
    for (let id = 0; id < 3; id++) {
      expect(actionList[2].queryApp.raw[id].current.lng).not.toBe(
        edited.queryApp.raw[id].current.lng
      );
      expect(actionList[3].queryApp.heights[id].position!.z).toBeGreaterThan(
        actionList[2].queryApp.heights[id].position!.z
      );
      expect(actionList[3].queryApp.raw[id].generation).toBe(
        first.queryApp.raw[id].generation
      );
      for (const axis of ['lng', 'lat', 'z'] as const)
        for (const action of actionList)
          expect(
            action.queryApp.raw[id].interpolation[axis].configuration
          ).toEqual(first.queryApp.raw[id].interpolation[axis].configuration);
    }
  expect(idle.terrain).toEqual(edited.terrain);
  expect(edited.terrain.revision).toBeGreaterThan(first.terrain.revision);
  const old = geometryEvidence(first),
    current = geometryEvidence(edited);
  const identities = new Set(old.patches.map((patch) => patch.identity));
  const retained = current.patches.filter((patch) =>
      identities.has(patch.identity)
    ),
    created = current.patches.filter(
      (patch) => !identities.has(patch.identity)
    );
  expect(retained.length, 'actual retained mesh identities').toBeGreaterThan(0);
  expect(created.length, 'actual new mesh identities').toBeGreaterThan(0);
  const triangles = created.reduce(
    (sum, patch) => sum + patch.indexCount / 3,
    0
  );
  if (observed) {
    expect(workDelta(edited, 'patchBuilds')).toBe(created.length);
    expect(workDelta(edited, 'patchReuses')).toBe(retained.length);
    expect(
      edited.afterWork.geometry.createdMeshes -
        edited.beforeWork.geometry.createdMeshes
    ).toBe(created.length);
    expect(
      edited.afterWork.geometry.reusedMeshes -
        edited.beforeWork.geometry.reusedMeshes
    ).toBeGreaterThanOrEqual(retained.length);
    if (side === 'after')
      expect(workDelta(edited, 'triangleInvariantBuildEvaluations')).toBe(
        triangles
      );
  }
};

const compareQueryPair = (
  before: SummaryPerformanceResult,
  after: SummaryPerformanceResult
) => {
  expect(after.inputs).toEqual(before.inputs);
  for (const [index, previous] of before.actions.entries()) {
    const a = queryAction(previous),
      b = queryAction(after.actions[index]);
    for (const key of [
      'name',
      'geometryMetadata',
      'quality',
      'view',
      'terrain',
      'rendering',
    ] as const)
      expect(b[key], key).toEqual(a[key]);
    expect(b.queryApp.raw).toEqual(a.queryApp.raw);
    expect(b.queryApp.heights).toEqual(a.queryApp.heights);
    if (wholeW4)
      for (const name of [
        'originValidationValues',
        'vertexValidationValues',
        'indexValidationValues',
      ]) {
        if (before.options.observation && a.name === 'local-edit')
          expect(workDelta(b, name)).toBeLessThan(workDelta(a, name));
        else expect(workDelta(b, name)).toBeLessThanOrEqual(workDelta(a, name));
      }
    for (const name of [
      'searches',
      'candidatePatches',
      'nodeVisits',
      'triangleTests',
      'stationaryReuses',
      'movingTriangleReuses',
      'competitorQueries',
      'patchBuilds',
      'patchReuses',
      'builtNodes',
      'upperNodeVisits',
      'upperBuilds',
      'radialRayBuilds',
    ])
      expect(workDelta(b, name), a.name + '.' + name).toBe(workDelta(a, name));
  }
};

interface PointChunk {
  readonly index: number;
  readonly startId: number;
  readonly rows: number;
  readonly bytes: number;
  readonly sha256: string;
  readonly file: string;
}
interface PointRow {
  readonly id: number;
  readonly raw: PointState;
  readonly height: PointHeightState;
}
interface LargeResult {
  readonly largeFixture?: {
    readonly name: string;
    readonly pointCount: number;
    readonly chunkSize: number;
    readonly terrainInputKind: string;
    readonly metadataKind: string;
    readonly inputChunks: readonly Omit<PointChunk, 'file'>[];
    readonly pointInput: string;
    readonly viewport: { width: number; height: number };
    readonly icon: unknown;
    readonly imagery: unknown;
    readonly cloud: null;
    readonly lighting: unknown;
    readonly stars: unknown;
  };
}
const largeAction = (action: SummaryPerformanceResult['actions'][number]) =>
  queryAction(action) as QueryAction & {
    readonly queryApp: QueryActionObservation & {
      readonly chunks: readonly PointChunk[];
    };
  };
const hashBytes = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex');
const checkLargeResult = (
  result: SummaryPerformanceResult,
  side: string,
  observed: boolean,
  count: number
) => {
  const fixture = (result as SummaryPerformanceResult & LargeResult)
    .largeFixture;
  // RED remains an executable predecessor run, not a missing export/file failure.
  expect(
    fixture,
    'the separate height fixture must preserve its inputs and emit all-ID chunks'
  ).toBeDefined();
  expect(fixture!.name).toBe('height-rough-33');
  expect(fixture!.pointCount).toBe(count);
  expect(fixture!.chunkSize).toBe(1000);
  expect(fixture!.terrainInputKind).toBe('HeightGrid');
  expect(fixture!.metadataKind).toBe('normalized-grid-description');
  expect(fixture!.pointInput).toBe('records-replace-then-updateMany');
  expect(fixture!.viewport).toEqual({ width: 800, height: 600 });
  expect(fixture!.icon).toEqual({
    rgba: [255, 0, 0, 255],
    width: 1,
    height: 1,
    displayedPixels: [2, 2],
    anchor: [0.5, 0.5],
  });
  expect(fixture!.imagery).toEqual({
    rgba: [40, 75, 90, 255],
    width: 256,
    height: 256,
    tilingScheme: 'web-mercator',
    minZoom: 1,
    maxZoom: 1,
  });
  expect(fixture!.cloud).toBeNull();
  expect(fixture!.lighting).toEqual({ mode: 'none' });
  expect(fixture!.stars).toEqual({
    enabled: true,
    brightness: 1,
    seed: 1,
    count: 1000,
    maxDiameter: 3.5,
  });
  expect(fixture!.inputChunks).toHaveLength(count / 1000);
  for (let index = 0; index < count / 1000; index++) {
    const startId = index * 1000;
    const body =
      Array.from({ length: 1000 }, (_, offset) => {
        const id = startId + offset,
          lng = ((id % 317) - 158) / 16000,
          lat = (Math.floor(id / 317) - 158) / 16000;
        return JSON.stringify({
          id,
          input: {
            id,
            lng,
            lat,
            z: 100,
            placement: { mode: 'relative-to-terrain' },
          },
          horizontal: { id, lng: lng + 0.0001 },
          vertical: { id, z: 110 },
        });
      }).join('\n') + '\n';
    expect(fixture!.inputChunks[index]).toEqual({
      index,
      startId,
      rows: 1000,
      bytes: Buffer.byteLength(body),
      sha256: hashBytes(body),
    });
  }
  const values = Float32Array.from(
    { length: 33 * 33 },
    (_, at) =>
      300 *
      Math.sin(((at % 33) * Math.PI) / 16) *
      Math.cos((Math.floor(at / 33) * Math.PI) / 16)
  );
  expect(result.inputs.initial).toHaveLength(1);
  expect(result.inputs.replacement).toEqual(result.inputs.initial);
  expect(result.inputs.initial[0]).toMatchObject({
    sourceId: 'benchmark',
    revision: 'rough',
    minimumMeters: -300,
    maximumMeters: 300,
    retainPrevious: false,
  });
  expect(result.inputs.initial[0].grids).toHaveLength(1);
  expect(result.inputs.initial[0].grids[0].grid).toEqual({
    sourceId: 'benchmark',
    id: 'surface',
    revision: 'rough',
    verticalReference: 'sphere',
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 33,
    height: 33,
    halo: 0,
    sampleLocation: 'nodes',
    bounds: { west: -0.064, east: 0.064, north: 0.064, south: -0.064 },
    heightsSha256: hashBytes(new Uint8Array(values.buffer)),
    maskSha256: hashBytes(new Uint8Array(33 * 33).fill(1)),
  });
  expect(result.actions.map((item) => item.name)).toEqual([
    'first-build',
    'all-horizontal',
    'z-only',
    'idle',
  ]);
  const [first, moved, vertical, idle] = result.actions.map(largeAction);
  for (const [index, action] of [first, moved, vertical, idle].entries()) {
    expect(action.queryApp.pointCount).toBe(count);
    expect(action.queryApp.raw).toEqual([]);
    expect(action.queryApp.heights).toEqual([]);
    expect(action.queryApp.chunks).toHaveLength(count / 1000);
    expect(
      Object.values(action.queryApp.getterSurfaceDelta).every(
        (value) => value === 0
      )
    ).toBe(true);
    expect(Object.keys(action.afterWork.surface)).toHaveLength(
      pairCounterCount(side)
    );
    expect(action.view).toEqual(first.view);
    expect(action.view).toMatchObject({
      lng: 0,
      lat: 0,
      z: 10000,
      bearing: 0,
      pitch: 0,
    });
    expect(action.geometryMetadata).toEqual(first.geometryMetadata);
    expect(action.terrain).toMatchObject({
      active: true,
      sourceId: 'benchmark',
      gridId: 'surface',
      dataRevision: 'rough',
      validSamples: 1089,
      gridCount: 1,
      previousGridCount: 0,
      minimumMeters: -300,
      maximumMeters: 300,
    });
    // Compare the terrain benchmark settings shared by both checkouts.
    expect(action.quality).toMatchObject({
      renderScale: 1,
      maxPixelRatio: 1,
      textureFiltering: 'trilinear',
      anisotropy: 16,
      geometryErrorPixels: 0.075,
      tileResolutionScale: 1,
    });
    if (!observed)
      expect(
        Object.values(action.afterWork.surface).every((value) => value === 0)
      ).toBe(true);
    else {
      if (side === 'after') {
        expect(workDelta(action, 'triangleInvariantEvaluations')).toBe(0);
        expect(workDelta(action, 'triangleInvariantBuildEvaluations')).toBe(
          index === 0 ? first.geometryMetadata.triangles : 0
        );
      } else {
        expect(
          action.afterWork.surface.triangleInvariantBuildEvaluations
        ).toBeUndefined();
        if (index < 2 && !wholeW4)
          expect(
            workDelta(action, 'triangleInvariantEvaluations')
          ).toBeGreaterThan(0);
      }
      if (index > 0) {
        expect(workDelta(action, 'patchBuilds')).toBe(0);
        expect(
          action.afterWork.geometry.createdMeshes -
            action.beforeWork.geometry.createdMeshes
        ).toBe(0);
        expect(
          action.afterWork.geometry.surfaceReplaceCalls -
            action.beforeWork.geometry.surfaceReplaceCalls
        ).toBe(0);
      }
    }
  }
  if (observed) {
    expect(workDelta(first, 'patchBuilds')).toBeGreaterThan(0);
    expect(workDelta(moved, 'triangleTests')).toBeGreaterThan(0);
    expect(workDelta(vertical, 'triangleTests')).toBe(0);
    expect(workDelta(vertical, 'stationaryReuses')).toBeGreaterThanOrEqual(
      count
    );
    expect(
      vertical.afterWork.height.normalBuilds -
        vertical.beforeWork.height.normalBuilds
    ).toBe(0);
  }
};
const readPointChunk = async (
  directory: string,
  key: string,
  action: ReturnType<typeof largeAction>,
  index: number
) => {
  const descriptor = action.queryApp.chunks[index];
  const file = key + '-' + action.name + '-' + index + '.points.jsonl';
  expect(descriptor).toMatchObject({
    index,
    startId: index * 1000,
    rows: 1000,
    file,
  });
  const bytes = await readFile(resolve(directory, file));
  expect(bytes.length).toBe(descriptor.bytes);
  expect(bytes.length).toBeLessThanOrEqual(4 * 1024 * 1024);
  expect(hashBytes(bytes)).toBe(descriptor.sha256);
  const lines = bytes.toString('utf8').split('\n');
  expect(lines.pop()).toBe('');
  expect(lines).toHaveLength(1000);
  const rows = lines.map((line) => JSON.parse(line) as PointRow);
  for (const [offset, row] of rows.entries()) {
    expect(row.id).toBe(index * 1000 + offset);
    expect(row.raw.id).toBe(row.id);
    expect(row.height).toBeDefined();
  }
  return rows;
};
const compareLargePair = async (
  before: SummaryPerformanceResult,
  after: SummaryPerformanceResult,
  directory: string,
  count: number
) => {
  // This common comparison checks all action geometry/work; the large mode's
  // in-result raw/height arrays are deliberately empty and checked below in full.
  compareQueryPair(before, after);
  expect(
    (after as SummaryPerformanceResult & LargeResult).largeFixture
  ).toEqual((before as SummaryPerformanceResult & LargeResult).largeFixture);
  let comparedRows = 0;
  for (let index = 0; index < count / 1000; index++) {
    let initial: readonly PointRow[] | undefined,
      previous: readonly PointRow[] | undefined;
    for (const [stage, beforeAction] of before.actions.entries()) {
      const a = largeAction(beforeAction),
        b = largeAction(after.actions[stage]);
      const rows = await readPointChunk(
        directory,
        before.options.key,
        a,
        index
      );
      const next = await readPointChunk(directory, after.options.key, b, index);
      expect(next).toEqual(rows); // Complete values, including interpolation and timestamp, no epsilon.
      for (const [offset, row] of rows.entries()) {
        const lng = ((row.id % 317) - 158) / 16000 + (stage > 0 ? 0.0001 : 0);
        const lat = (Math.floor(row.id / 317) - 158) / 16000,
          z = stage >= 2 ? 110 : 100;
        expect(row.raw.current).toEqual({ lng, lat, z });
        expect(row.raw.target).toEqual(row.raw.current);
        expect(row.raw.attributes).toEqual({});
        expect(Number.isFinite(row.raw.timestampMs)).toBe(true);
        if (initial) {
          expect(row.raw.generation).toBe(initial[offset].raw.generation);
          for (const axis of ['lng', 'lat', 'z'] as const) {
            expect(row.raw.interpolation[axis].configuration).toEqual(
              initial[offset].raw.interpolation[axis].configuration
            );
            expect(row.raw.interpolation[axis].interpolation).toBeUndefined();
          }
        }
        expect(row.height.inputMeters).toBe(z);
        expect(row.height.placement.mode).toBe('relative-to-terrain');
        expect(row.height.status).toBe('resolved');
        expect(row.height.surfaceStatus).not.toBeNull();
        expect(row.height.position).not.toBeNull();
        expect(Object.values(row.height.position!).every(Number.isFinite)).toBe(
          true
        );
        if (stage === 2)
          expect(row.height.position!.z).toBeGreaterThan(
            previous![offset].height.position!.z
          );
        if (stage === 3) expect(row).toEqual(previous![offset]);
      }
      if (stage === 0) initial = rows;
      previous = rows;
      comparedRows += rows.length;
    }
  }
  expect(comparedRows).toBe(4 * count);
  await writeFile(
    resolve(directory, 'point-comparison.json'),
    JSON.stringify(
      {
        status: 'ALL_ORDERED_POINT_ROWS_EQUAL',
        pointCount: count,
        actions: 4,
        chunkSize: 1000,
        chunksPerSide: (4 * count) / 1000,
        rowsPerSide: 4 * count,
        comparedRows,
        exactRawAndHeight: true,
        timingAccepted: false,
      },
      null,
      2
    ) + '\n',
    { flag: 'wx' }
  );
};

interface GeometryEvidence {
  readonly format: string;
  readonly metadata: SummaryPerformanceResult['actions'][number]['geometryMetadata'];
  readonly byteLength: number;
  readonly chunkBytes: number;
  readonly patches: readonly {
    index: number;
    identity: number;
    tuple: readonly number[];
    vertexCount: number;
    indexCount: number;
  }[];
  readonly ranges: readonly {
    patch: number;
    kind: string;
    offset: number;
    bytes: number;
  }[];
  readonly chunks: readonly {
    index: number;
    offset: number;
    bytes: number;
    sha256: string;
    file: string;
  }[];
  readonly surfaceWorkDelta: Readonly<Record<string, number>>;
}
const geometryEvidence = (
  action: SummaryPerformanceResult['actions'][number]
): GeometryEvidence => {
  const evidence = (
    action as unknown as { residentGeometry?: GeometryEvidence }
  ).residentGeometry;
  // First integration RED is an explicit missing-observation failure after the
  // predecessor has completed the ordinary action; no chunk file is read yet.
  expect(
    evidence,
    'query geometry preflight must retain every resident byte'
  ).toBeDefined();
  if (!evidence) throw new Error('Missing resident geometry evidence.');
  return evidence;
};
const geometryContent = (evidence: GeometryEvidence) => ({
  format: evidence.format,
  metadata: evidence.metadata,
  byteLength: evidence.byteLength,
  chunkBytes: evidence.chunkBytes,
  patches: evidence.patches,
  ranges: evidence.ranges,
});
const checkGeometryEvidence = (result: SummaryPerformanceResult) => {
  for (const action of result.actions) {
    const evidence = geometryEvidence(action),
      metadata = action.geometryMetadata;
    expect(evidence.format).toBe('resident-geometry-wasm32-v1');
    expect(evidence.metadata).toEqual(metadata);
    expect(evidence.chunkBytes).toBe(1048576);
    expect(Number.isInteger(evidence.byteLength)).toBe(true);
    expect(evidence.byteLength).toBeGreaterThan(0);
    expect(evidence.byteLength).toBeLessThanOrEqual(27284480);
    expect(Object.keys(evidence.surfaceWorkDelta)).toEqual(
      Object.keys(queryAction(action).afterWork.surface)
    );
    expect(
      Object.values(evidence.surfaceWorkDelta).every((value) => value === 0)
    ).toBe(true);
    // Resident patch count bounds descriptors; selected is separately preserved
    // in metadata and never substitutes for resident count or vertex count.
    expect(evidence.patches).toHaveLength(metadata.patches);
    expect(new Set(evidence.patches.map((patch) => patch.identity)).size).toBe(
      metadata.patches
    );
    const expectedRanges: {
      patch: number;
      kind: string;
      offset: number;
      bytes: number;
    }[] = [];
    let offset = 0,
      vertices = 0,
      indices = 0;
    for (const [index, patch] of evidence.patches.entries()) {
      expect(patch.index).toBe(index);
      expect(Number.isInteger(patch.identity)).toBe(true);
      expect(patch.identity).toBeGreaterThan(0);
      expect(patch.identity).toBeLessThanOrEqual(0xffffffff);
      expect(patch.tuple).toHaveLength(4);
      expect(
        patch.tuple.every(
          (value) =>
            Number.isInteger(value) && value >= 0 && value <= 0xffffffff
        )
      ).toBe(true);
      expect(Number.isInteger(patch.vertexCount)).toBe(true);
      expect(Number.isInteger(patch.indexCount)).toBe(true);
      expect(patch.vertexCount).toBeGreaterThan(0);
      expect(patch.indexCount).toBeGreaterThan(0);
      expect(patch.indexCount % 3).toBe(0);
      for (const [kind, bytes] of [
        ['descriptor', 84],
        ['vertices', patch.vertexCount * 14 * 4],
        ['indices', patch.indexCount * 4],
      ] as const) {
        expectedRanges.push({ patch: index, kind, offset, bytes });
        offset += bytes;
      }
      vertices += patch.vertexCount;
      indices += patch.indexCount;
    }
    expect(vertices).toBe(metadata.vertices);
    expect(indices).toBe(metadata.indices);
    expect(indices / 3).toBe(metadata.triangles);
    expect(evidence.ranges).toEqual(expectedRanges);
    expect(evidence.byteLength).toBe(offset);
    expect(evidence.chunks).toHaveLength(Math.ceil(offset / 1048576));
    for (const [index, chunk] of evidence.chunks.entries()) {
      expect(chunk.index).toBe(index);
      expect(chunk.offset).toBe(index * 1048576);
      expect(chunk.bytes).toBe(Math.min(1048576, offset - chunk.offset));
      expect(chunk.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(chunk.file).toBe(
        result.options.key + '-' + action.name + '-geometry-' + index + '.bin'
      );
    }
  }
};
const readGeometryChunk = async (
  directory: string,
  evidence: GeometryEvidence,
  index: number
) => {
  const chunk = evidence.chunks[index];
  const body = await readFile(resolve(directory, chunk.file));
  expect(body.length, chunk.file).toBe(chunk.bytes);
  expect(hashBytes(body), chunk.file).toBe(chunk.sha256);
  return body;
};
const compareLocalEditGeometryPair = async (
  before: SummaryPerformanceResult,
  after: SummaryPerformanceResult,
  directory: string,
  postedFiles: ReadonlySet<string>
) => {
  const baseline = before.actions.map(geometryEvidence),
    candidate = after.actions.map(geometryEvidence);
  const allFiles = [...baseline, ...candidate].flatMap((evidence) =>
      evidence.chunks.map((chunk) => chunk.file)
    ),
    expectedFiles = new Set(allFiles);
  expect(expectedFiles.size).toBe(allFiles.length);
  expect([...postedFiles].sort()).toEqual([...expectedFiles].sort());
  expect(before.actions.map((action) => action.name)).toEqual(
    queryConfig?.sequence
      ? ['first-build', 'local-edit', 'all-horizontal', 'z-only', 'idle']
      : ['first-build', 'local-edit', 'idle']
  );
  expect(after.actions.map((action) => action.name)).toEqual(
    before.actions.map((action) => action.name)
  );
  let verifiedFiles = 0,
    verifiedBytes = 0;
  const fingerprints: Map<
    number,
    {
      tuple: readonly number[];
      vertexCount: number;
      indexCount: number;
      parts: string[];
    }
  >[] = [];
  for (let phase = 0; phase < baseline.length; phase++) {
    const a = baseline[phase],
      b = candidate[phase];
    expect(geometryContent(b)).toEqual(geometryContent(a));
    if (phase >= 2)
      expect(geometryContent(a)).toEqual(geometryContent(baseline[1]));
    const hashes = a.ranges.map(() => createHash('sha256'));
    const headers = a.patches.map(() => new Uint8Array(84)),
      headerBytes = a.patches.map(() => 0);
    for (let index = 0; index < a.chunks.length; index++) {
      const [left, right] = await Promise.all([
        readGeometryChunk(directory, a, index),
        readGeometryChunk(directory, b, index),
      ]);
      expect(
        right.equals(left),
        'paired phase ' + phase + ' chunk ' + index
      ).toBe(true);
      verifiedFiles += 2;
      verifiedBytes += left.length + right.length;
      if (phase >= 2) {
        const edited = await readGeometryChunk(directory, baseline[1], index);
        expect(
          left.equals(edited),
          'post-edit action retains edited bytes ' + index
        ).toBe(true);
      }
      const start = a.chunks[index].offset,
        end = start + left.length;
      for (const [part, range] of a.ranges.entries()) {
        const lo = Math.max(start, range.offset),
          hi = Math.min(end, range.offset + range.bytes);
        if (lo >= hi) continue;
        const bytes = left.subarray(lo - start, hi - start);
        hashes[part].update(bytes);
        if (range.kind === 'descriptor') {
          headers[range.patch].set(bytes, lo - range.offset);
          headerBytes[range.patch] += hi - lo;
        }
      }
    }
    const digests = hashes.map((hash) => hash.digest('hex'));
    const identities = new Map<
      number,
      {
        tuple: readonly number[];
        vertexCount: number;
        indexCount: number;
        parts: string[];
      }
    >();
    for (const [index, patch] of a.patches.entries()) {
      const header = headers[index];
      expect(headerBytes[index]).toBe(84);
      const words = Array.from({ length: 7 }, (_, word) => {
        const at = word * 4;
        return (
          header[at] +
          header[at + 1] * 256 +
          header[at + 2] * 65536 +
          header[at + 3] * 16777216
        );
      });
      expect(words).toEqual([
        patch.identity,
        ...patch.tuple,
        patch.vertexCount,
        patch.indexCount,
      ]);
      identities.set(patch.identity, {
        tuple: patch.tuple,
        vertexCount: patch.vertexCount,
        indexCount: patch.indexCount,
        parts: digests.slice(index * 3, index * 3 + 3),
      });
    }
    fingerprints.push(identities);
  }
  const retained: number[] = [],
    created: number[] = [];
  for (const [identity, current] of fingerprints[1]) {
    const old = fingerprints[0].get(identity);
    if (old) {
      expect(current).toEqual(old);
      retained.push(identity);
    } else created.push(identity);
  }
  expect(retained.length).toBeGreaterThan(0);
  expect(created.length).toBeGreaterThan(0);
  for (const fingerprint of fingerprints.slice(2))
    expect(fingerprint).toEqual(fingerprints[1]);
  expect(verifiedFiles).toBe(expectedFiles.size);
  expect(verifiedBytes).toBe(
    2 * baseline.reduce((sum, evidence) => sum + evidence.byteLength, 0)
  );
  await writeFile(
    resolve(directory, 'geometry-comparison.json'),
    JSON.stringify(
      {
        status: 'LOCAL_EDIT_RESIDENT_GEOMETRY_VERIFIED',
        keys: [before.options.key, after.options.key],
        actions: before.actions.map((action) => action.name),
        verifiedFiles,
        verifiedBytes,
        stages: baseline.map((evidence) => ({
          metadata: evidence.metadata,
          byteLength: evidence.byteLength,
        })),
        retainedIdentities: retained,
        newIdentities: created,
        newTriangles: baseline[1].patches
          .filter((patch) => created.includes(patch.identity))
          .reduce((sum, patch) => sum + patch.indexCount / 3, 0),
        comparison: wholeW4
          ? 'Every phase16/26 is compared byte-for-byte; all post-edit actions are compared directly with the edited phase. Retained original identities match normalized descriptor, vertex and index SHA-256 digests across initial/edit phases.'
          : 'Every phase25/26 is compared byte-for-byte; all post-edit actions are compared directly with the edited phase. Retained original identities match normalized descriptor, vertex and index SHA-256 digests across initial/edit phases.',
        timingAccepted: false,
        W4Complete: false,
      },
      null,
      2
    ) + '\n',
    { flag: 'wx' }
  );
};

const compareGeometryPair = async (
  before: SummaryPerformanceResult,
  after: SummaryPerformanceResult,
  directory: string,
  postedFiles: ReadonlySet<string>
) => {
  if (queryConfig?.localEdit) {
    await compareLocalEditGeometryPair(before, after, directory, postedFiles);
    return;
  }
  expect(before.actions.map((action) => action.name)).toEqual([
    'first-build',
    'all-horizontal',
    'z-only',
    'idle',
  ]);
  expect(after.actions.map((action) => action.name)).toEqual(
    before.actions.map((action) => action.name)
  );
  const baseline = before.actions.map(geometryEvidence),
    candidate = after.actions.map(geometryEvidence);
  const expectedFiles = new Set<string>();
  for (const evidence of [...baseline, ...candidate]) {
    expect(geometryContent(evidence)).toEqual(geometryContent(baseline[0]));
    for (const chunk of evidence.chunks) {
      expect(expectedFiles.has(chunk.file)).toBe(false);
      expectedFiles.add(chunk.file);
    }
  }
  expect([...postedFiles].sort()).toEqual([...expectedFiles].sort());
  const headerRanges = baseline[0].ranges.filter(
    (range) => range.kind === 'descriptor'
  );
  const headers = headerRanges.map(() => new Uint8Array(84)),
    headerBytes = headerRanges.map(() => 0);
  let verifiedBytes = 0,
    verifiedFiles = 0;
  for (let index = 0; index < baseline[0].chunks.length; index++) {
    const [firstBefore, firstAfter] = await Promise.all([
      readGeometryChunk(directory, baseline[0], index),
      readGeometryChunk(directory, candidate[0], index),
    ]);
    expect(
      firstAfter.equals(firstBefore),
      'first-build byte chunk ' + index
    ).toBe(true);
    verifiedBytes += firstBefore.length + firstAfter.length;
    verifiedFiles += 2;
    const start = baseline[0].chunks[index].offset,
      end = start + firstBefore.length;
    for (const [patch, range] of headerRanges.entries()) {
      const lo = Math.max(start, range.offset),
        hi = Math.min(end, range.offset + range.bytes);
      if (lo < hi) {
        headers[patch].set(
          firstBefore.subarray(lo - start, hi - start),
          lo - range.offset
        );
        headerBytes[patch] += hi - lo;
      }
    }
    for (let stage = 1; stage < 4; stage++) {
      const [a, b] = await Promise.all([
        readGeometryChunk(directory, baseline[stage], index),
        readGeometryChunk(directory, candidate[stage], index),
      ]);
      expect(
        a.equals(firstBefore),
        'before action ' + stage + ' byte chunk ' + index
      ).toBe(true);
      expect(
        b.equals(firstAfter),
        'after action ' + stage + ' byte chunk ' + index
      ).toBe(true);
      expect(
        b.equals(a),
        'paired action ' + stage + ' byte chunk ' + index
      ).toBe(true);
      verifiedBytes += a.length + b.length;
      verifiedFiles += 2;
    }
  }
  // Verify the actual normalized header's integer fields against its metadata.
  // Decode only these little-endian words; all Float64/Float32 bytes above were
  // compared directly, so signed zero and finite precision were not normalized.
  for (const [index, header] of headers.entries()) {
    expect(headerBytes[index]).toBe(84);
    const words = Array.from({ length: 7 }, (_, word) => {
      const at = word * 4;
      return (
        header[at] +
        header[at + 1] * 256 +
        header[at + 2] * 65536 +
        header[at + 3] * 16777216
      );
    });
    const patch = baseline[0].patches[index];
    expect(words).toEqual([
      patch.identity,
      ...patch.tuple,
      patch.vertexCount,
      patch.indexCount,
    ]);
  }
  expect(verifiedBytes).toBe(baseline[0].byteLength * 8);
  expect(verifiedFiles).toBe(expectedFiles.size);
  await writeFile(
    resolve(directory, 'geometry-comparison.json'),
    JSON.stringify(
      {
        status: 'ALL_RESIDENT_GEOMETRY_BYTES_EQUAL',
        keys: [before.options.key, after.options.key],
        actions: before.actions.map((action) => action.name),
        metadata: baseline[0].metadata,
        bytesPerAction: baseline[0].byteLength,
        verifiedBytes,
        verifiedFiles,
        comparison: wholeW4
          ? 'All saved bytes compared between16/26 and against first-build within each version.'
          : 'All saved bytes compared between25/26 and against first-build within each version.',
        scope:
          'Pointer-free descriptors, all14 Float32 vertex planes and allUint32 indices; not GPU/image/quality evidence.',
        timingAccepted: false,
        W4Complete: false,
      },
      null,
      2
    ) + '\n',
    { flag: 'wx' }
  );
};

const scenarios: readonly PerformanceScenario[] = queryConfig
  ? [queryConfig.scenario]
  : [
      'flat',
      'remote-spike',
      'remote-missing',
      'local-tent',
      'local-ridge',
      'local-missing',
      'parent',
      'previous',
    ];
const host = 'browser';
const variant = process.env.STEP19_TERRAIN_PERFORMANCE_VARIANT ?? 'scalar';
const mode = process.env.STEP19_TERRAIN_PERFORMANCE_OBSERVATION ?? 'on';
const pass = process.env.STEP19_TERRAIN_PERFORMANCE_PASS ?? 'cpu';
const order =
  queryConfig?.order ??
  process.env.STEP19_TERRAIN_PERFORMANCE_ORDER ??
  'current-first';
const round = process.env.STEP19_TERRAIN_PERFORMANCE_ROUND ?? '0';
const label = process.env.STEP19_TERRAIN_PERFORMANCE_LABEL ?? 'pilot';
const baselineRoot = resolve(
  process.env.STEP19_TERRAIN_PERFORMANCE_BASELINE ?? '.'
);
const safetyCommit = 'a7dcdfbd66224599c4b679c287312b9098689391';

// This paired hardware benchmark needs the independently built safety checkout
// and archived numeric evidence. The separate opt-in query mode uses explicitly pinned product roots.
// Normal regression runs do not require either campaign.
it.runIf(
  Boolean(process.env.STEP19_TERRAIN_PERFORMANCE_BASELINE) ||
    Boolean(queryConfig)
)(
  `compares terrain performance in ${host} ${variant} ${mode} ${pass} round ${round}`,
  async () => {
    expect(['scalar', 'simd']).toContain(variant);
    expect(['on', 'off']).toContain(mode);
    expect(['cpu', 'gpu', 'memory']).toContain(pass);
    expect(
      queryConfig
        ? ['before-first', 'after-first']
        : ['current-first', 'safety-first']
    ).toContain(order);
    expect(round).toMatch(/^\d+$/);
    expect(label).toMatch(/^[a-z0-9-]+$/);
    if (pass === 'memory') expect(mode).toBe('on');

    const observation = mode === 'on';
    const versions = queryConfig
      ? order === 'before-first'
        ? ['before', 'after']
        : ['after', 'before']
      : order === 'current-first'
        ? (['current', 'safety'] as const)
        : (['safety', 'current'] as const);
    const directory = queryConfig
      ? resolve(
          queryConfig.output,
          `${host}-${variant}-${mode}-${pass}`,
          `round-${round}`
        )
      : resolve(
          `artifacts/step19-terrain-local-bounds/display-performance-work/runs/${label}/${host}-${variant}-${mode}-${pass}/round-${round}`
        );
    if (queryConfig) {
      await mkdir(resolve(directory, '..'), { recursive: true });
      await mkdir(directory);
    } else await mkdir(directory, { recursive: true });
    const sampling = queryConfig?.sampling;
    const trials: readonly (SamplingTrial | undefined)[] = sampling
      ? Array.from(
          { length: sampling.warmupPairs + sampling.measurementPairs },
          (_, ordinal) => ({
            schedule: sampling.schedule,
            campaignIndex: sampling.campaignIndex,
            phase:
              ordinal < sampling.warmupPairs
                ? ('warmup' as const)
                : ('measurement' as const),
            sampleIndex:
              ordinal < sampling.warmupPairs
                ? ordinal
                : ordinal - sampling.warmupPairs,
            ordinal,
            order: (ordinal % 2 === 0
              ? order
              : order === 'before-first'
                ? 'after-first'
                : 'before-first') as 'before-first' | 'after-first',
          })
        )
      : [undefined];
    const keyFor = (
      scenario: PerformanceScenario,
      version: string,
      sample: SamplingTrial | undefined
    ) =>
      `r${round}-${host}-${variant}-${mode}-${pass}-${scenario}${queryConfig?.pointCount ? '-n' + queryConfig.pointCount : ''}${sample ? '-c' + sample.campaignIndex + '-' + sample.schedule + '-' + sample.phase + '-' + sample.sampleIndex : ''}-${version}`;
    const allowedKeys = new Set(
      scenarios.flatMap((scenario) =>
        trials.flatMap((sample) =>
          versions.map((version) => keyFor(scenario, version, sample))
        )
      )
    );
    expect(allowedKeys.size).toBe(scenarios.length * trials.length * 2);
    const servers = new Map<string, ViteDevServer>();
    const pendingPages = new Map<string, () => void>();
    const postErrors: string[] = [];
    const pointPosts = new Set<string>();
    const geometryPosts = new Set<string>();
    const cleanupErrors: string[] = [];
    const results: {
      key: string;
      scenario: PerformanceScenario;
      version: string;
      sample?: SamplingTrial;
    }[] = [];
    const tools: { name: string; response: string }[] = [];
    let connection: Awaited<ReturnType<typeof createConnection>> | undefined;
    let client: Client | undefined;
    let failure: unknown;
    const numeric = queryConfig
      ? undefined
      : (JSON.parse(
          await readFile(
            'artifacts/step19-terrain-local-bounds/display-quality/evidence/display-work/numerical/summary-topology.json',
            'utf8'
          )
        ) as NumericEvidence);
    const identities: unknown[] = [];
    try {
      for (const version of queryConfig ? versions : ['current', 'safety']) {
        const sourceRoot = queryConfig
          ? queryPair!.roots[version]
          : version === 'current'
            ? process.cwd()
            : resolve(baselineRoot, 'globe-map'); // The pinned safety commit used the workspace layout.
        if (queryConfig) {
          expect(sourceRoot.startsWith(process.cwd() + '/')).toBe(true);
          for (const relative of [
            'src/core.ts',
            'wasm/assets.mjs',
            `wasm/core-${variant}.wasm`,
          ]) {
            const file = resolve(sourceRoot, relative);
            const pin = queryPair!.copies.find(
              (entry) => entry.side === version && entry.copied.file === file
            )?.copied;
            expect(pin, file).toBeDefined();
            const bytes = await readFile(file);
            expect(bytes.length).toBe(pin!.bytes);
            expect(createHash('sha256').update(bytes).digest('hex')).toBe(
              pin!.sha256
            );
          }
        }
        const { stdout } = queryConfig
          ? { stdout: '' }
          : await promisify(execFile)('git', [
              '-C',
              sourceRoot,
              'rev-parse',
              'HEAD',
            ]);
        if (version === 'safety') expect(stdout.trim()).toBe(safetyCommit);
        const wasm = await readFile(`${sourceRoot}/wasm/core-${variant}.wasm`);
        const wasmSha256 = createHash('sha256').update(wasm).digest('hex');
        const reference = queryConfig
          ? undefined
          : numeric!.runs[
              version === 'current' ? 'current-topology' : 'safety-topology'
            ];
        if (!queryConfig)
          expect(wasmSha256).toBe(
            reference!.wasm.find(
              (entry) => entry.file === `core-${variant}.wasm`
            )!.sha256
          );
        identities.push({
          version,
          sourceRoot,
          commit: queryConfig ? null : stdout.trim(),
          wasmSha256,
        });
        const vite = await createServer({
          configFile: false,
          root: process.cwd(),
          resolve: {
            alias:
              queryConfig || version === 'safety'
                ? [
                    {
                      find: /^\.\.\/src\//,
                      replacement: `${sourceRoot}/src/`,
                    },
                  ]
                : [],
          },
          plugins: [
            {
              name: 'terrain-performance-result',
              configureServer(server) {
                server.middlewares.use(
                  '/__terrain_performance_ready',
                  (request, response) => {
                    const page = `${version}:${decodeURIComponent((request.url ?? '').slice(1))}`;
                    const ready = pendingPages.get(page);
                    if (request.method !== 'POST' || !ready) {
                      postErrors.push(`Unexpected ready page: ${page}`);
                      response.statusCode = 400;
                      response.end();
                      return;
                    }
                    pendingPages.delete(page);
                    response.statusCode = 204;
                    response.end();
                    ready();
                  }
                );
                server.middlewares.use('/favicon.ico', (_request, response) => {
                  response.statusCode = 204;
                  response.end();
                });
                server.middlewares.use(
                  '/__terrain_performance_geometry',
                  async (request, response) => {
                    const match =
                      /^\/([a-z0-9-]+)\/(first-build|all-horizontal|z-only|local-edit|idle)\/(0|[1-9][0-9]*)$/.exec(
                        request.url ?? ''
                      );
                    const key = match?.[1],
                      action = match?.[2],
                      index = Number(match?.[3]);
                    if (
                      request.method !== 'POST' ||
                      queryConfig?.geometryEvidence !== true ||
                      (action === 'local-edit' &&
                        queryConfig?.localEdit !== true) ||
                      !key ||
                      !allowedKeys.has(key) ||
                      !key.endsWith('-' + version) ||
                      !Number.isInteger(index) ||
                      index < 0 ||
                      index >= 27
                    ) {
                      response.statusCode = 400;
                      response.end('Unexpected geometry evidence.');
                      return;
                    }
                    const file =
                      key + '-' + action + '-geometry-' + index + '.bin';
                    try {
                      const parts: Buffer[] = [];
                      let bytes = 0;
                      for await (const part of request) {
                        const value = Buffer.isBuffer(part)
                          ? part
                          : Buffer.from(part);
                        bytes += value.length;
                        if (bytes <= 1048576) parts.push(value);
                      }
                      if (bytes < 1 || bytes > 1048576)
                        throw new Error('Geometry chunk size is invalid.');
                      await writeFile(
                        resolve(directory, file),
                        Buffer.concat(parts),
                        { flag: 'wx' }
                      );
                      geometryPosts.add(file);
                      response.statusCode = 200;
                      response.end('saved');
                    } catch (error) {
                      postErrors.push(file + ': ' + String(error));
                      response.statusCode = 500;
                      response.end('Geometry evidence could not be saved.');
                    }
                  }
                );
                server.middlewares.use(
                  '/__terrain_performance_points',
                  async (request, response) => {
                    const match =
                      /^\/([a-z0-9-]+)\/(first-build|all-horizontal|z-only|idle)\/(0|[1-9][0-9]*)$/.exec(
                        request.url ?? ''
                      );
                    const key = match?.[1],
                      action = match?.[2],
                      index = Number(match?.[3]);
                    if (
                      request.method !== 'POST' ||
                      queryConfig?.scenario !== 'height-rough-33' ||
                      !key ||
                      !allowedKeys.has(key) ||
                      !key.endsWith('-' + version) ||
                      !Number.isInteger(index) ||
                      index >= queryConfig.pointCount! / 1000
                    ) {
                      response.statusCode = 400;
                      response.end('Unexpected point evidence.');
                      return;
                    }
                    const file =
                      key + '-' + action + '-' + index + '.points.jsonl';
                    try {
                      const parts: Buffer[] = [];
                      let bytes = 0;
                      for await (const part of request) {
                        const value = Buffer.isBuffer(part)
                          ? part
                          : Buffer.from(part);
                        bytes += value.length;
                        if (bytes <= 4 * 1024 * 1024) parts.push(value);
                      }
                      if (bytes > 4 * 1024 * 1024)
                        throw new Error('Point chunk exceeded 4 MiB.');
                      const body = Buffer.concat(parts),
                        lines = body.toString('utf8').split('\n');
                      if (lines.pop() !== '' || lines.length !== 1000)
                        throw new Error('Invalid point chunk row count.');
                      for (const [offset, line] of lines.entries()) {
                        const row = JSON.parse(line);
                        if (
                          row.id !== index * 1000 + offset ||
                          row.raw?.id !== row.id ||
                          !row.height
                        )
                          throw new Error(
                            'Point chunk lost ordered ID coverage.'
                          );
                      }
                      await writeFile(resolve(directory, file), body, {
                        flag: 'wx',
                      });
                      pointPosts.add(file);
                      response.statusCode = 200;
                      response.end('saved');
                    } catch (error) {
                      postErrors.push(file + ': ' + String(error));
                      response.statusCode = 500;
                      response.end('Point evidence could not be saved.');
                    }
                  }
                );
                server.middlewares.use(
                  '/__terrain_performance_result',
                  async (request, response) => {
                    const key = /^\/([a-z0-9-]+)$/.exec(request.url ?? '')?.[1];
                    if (
                      request.method !== 'POST' ||
                      !key ||
                      !allowedKeys.has(key) ||
                      !key.endsWith(`-${version}`)
                    ) {
                      response.statusCode = 400;
                      response.end('Unexpected result request.');
                      return;
                    }
                    try {
                      const maximum = 16 * 1024 * 1024;
                      const chunks: Buffer[] = [];
                      let bytes = 0;
                      for await (const chunk of request) {
                        const data = Buffer.isBuffer(chunk)
                          ? chunk
                          : Buffer.from(chunk);
                        bytes += data.length;
                        if (bytes <= maximum) chunks.push(data);
                      }
                      if (bytes > maximum) {
                        postErrors.push(`${key}: result exceeded 16 MiB`);
                        response.statusCode = 413;
                        response.end('Result exceeded 16 MiB.');
                        return;
                      }
                      const body = Buffer.concat(chunks);
                      JSON.parse(body.toString('utf8'));
                      // Never replace a failed or earlier measurement with a later attempt.
                      await writeFile(`${directory}/${key}.json`, body, {
                        flag: 'wx',
                      });
                      response.statusCode = 200;
                      response.end('saved');
                    } catch (error) {
                      postErrors.push(`${key}: ${String(error)}`);
                      response.statusCode = 500;
                      response.end('Result could not be saved.');
                    }
                  }
                );
              },
            },
          ],
          ...fixtureDependencies('tests/terrain-summary-performance.html'),
          server: {
            host: '127.0.0.1',
            port: 0,
            hmr: false,
            watch: null,
            fs: {
              allow: [
                process.cwd(),
                baselineRoot,
                ...(queryConfig ? Object.values(queryPair!.roots) : []),
              ],
            },
          },
        });
        servers.set(version, vite);
        await vite.listen();
      }
      await writeFile(
        `${directory}/identity.json`,
        JSON.stringify(identities, null, 2) + '\n'
      );

      connection = await createConnection({
        capabilities: ['core', 'devtools'],
        browser: {
          browserName: 'chromium',
          isolated: true,
          initPage: [resolve('tests/window-viewport.ts')],
          launchOptions: {
            headless: false,
            args: ['--force-device-scale-factor=1'],
          },
          contextOptions: { viewport: null },
        },
        outputDir: directory,
      });
      client = new Client({
        name: 'terrain-summary-performance',
        version: '1.0.0',
      });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await connection.connect(b);
      await client.connect(a);
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client!.callTool(
          { name, arguments: args },
          undefined,
          { timeout: 300000 }
        );
        const response =
          (result.content as { type: string; text?: string }[]).find(
            (part) => part.type === 'text'
          )?.text ?? '';
        tools.push({ name, response });
        expect(result.isError, JSON.stringify(result)).not.toBe(true);
        return response;
      };
      const queryResults = new Map<string, SummaryPerformanceResult>();
      const selectPage = async (pageUrl: string) => {
        let matching: Set<number>;
        await expect
          .poll(
            async () => {
              const tabs = await call('browser_tabs', { action: 'list' });
              // MCP may repeat the tab list in its result and snapshot.
              matching = new Set(
                tabs
                  .split('\n')
                  .filter(
                    (line) =>
                      /^- \d+:/.test(line) && line.includes('(' + pageUrl + ')')
                  )
                  .map((line) => Number(/^- (\d+):/.exec(line)![1]))
              );
              return matching.size;
            },
            { timeout: 30000 }
          )
          .toBe(1);
        await call('browser_tabs', {
          action: 'select',
          index: [...matching!][0],
        });
      };
      const retainedPages = new Set<string>();
      const previousSample = new Map<string, SampleExecution>();
      // Keep one harmless tab so closing a fresh sample does not close the host.
      if (sampling) await call('browser_navigate', { url: 'about:blank' });
      for (const scenario of scenarios)
        for (const sample of trials) {
          queryResults.clear();
          const sampleVersions = sample
            ? sample.order === 'before-first'
              ? ['before', 'after']
              : ['after', 'before']
            : versions;
          for (const version of sampleVersions) {
            const key = keyFor(scenario, version, sample);
            const baseUrl = `${servers.get(version)!.resolvedUrls!.local[0]}tests/terrain-summary-performance.html`;
            const pageUrl = sample
              ? baseUrl +
                '?step19-page=' +
                (sample.schedule === 'fresh-page'
                  ? key
                  : 'c' + sample.campaignIndex + '-' + version)
              : baseUrl;
            let newPage = false;
            const size =
              scenario === 'height-rough-33'
                ? { width: 800, height: 600 }
                : { width: 1000, height: 800 };
            if (sample) {
              if (
                sample.schedule === 'fresh-page' ||
                !retainedPages.has(version)
              ) {
                const pageIdentity = `${version}:${pageUrl}`;
                let readyTimeout: ReturnType<typeof setTimeout> | undefined;
                const pageReady = new Promise<void>((done, reject) => {
                  readyTimeout = setTimeout(
                    () =>
                      reject(
                        new Error(`Page did not become ready: ${pageUrl}`)
                      ),
                    300000
                  );
                  pendingPages.set(pageIdentity, done);
                });
                try {
                  await Promise.all([
                    pageReady,
                    call('browser_tabs', { action: 'new', url: pageUrl }),
                  ]);
                } finally {
                  clearTimeout(readyTimeout);
                  pendingPages.delete(pageIdentity);
                }
                retainedPages.add(version);
                newPage = true;
              }
              if (!newPage) await selectPage(pageUrl);
            } else {
              await call('browser_navigate', { url: pageUrl });
            }
            if (!sample || newPage) await resizeTestWindow(call, size);
            const options = {
              key,
              variant,
              observation,
              pass,
              scenario,
              ...(queryConfig ? { querySide: version } : {}),
              ...(sample ? { querySample: sample } : {}),
              ...(wholeW4
                ? { queryCounterContract: counterContractFor(version) }
                : {}),
              ...(queryConfig?.geometryEvidence ? { queryGeometry: true } : {}),
              ...(queryConfig?.localEdit ? { queryLocalEdit: true } : {}),
              ...(queryConfig?.sequence
                ? { querySequence: queryConfig.sequence }
                : {}),
              ...(queryConfig?.pointCount
                ? { queryPointCount: queryConfig.pointCount }
                : {}),
            };
            const response = await call('browser_evaluate', {
              function: `async()=>await terrainSummaryPerformance.execute(${JSON.stringify(options)})`,
            });
            const acknowledgement = JSON.parse(
              response.split('### Result\n')[1].split('\n###')[0]
            );
            expect(acknowledgement).toEqual({ key, scenario, pass });
            const result = JSON.parse(
              await readFile(`${directory}/${key}.json`, 'utf8')
            ) as SummaryPerformanceResult;
            results.push({
              key,
              scenario,
              version,
              ...(sample ? { sample } : {}),
            });
            expect(result.options).toEqual(options);
            if (sample)
              previousSample.set(
                version,
                checkSampleExecution(
                  result,
                  sample,
                  pageUrl,
                  previousSample.get(version)
                )
              );
            expect(result.variant).toBe(variant);
            expect(result.errors).toEqual([]);
            expect(result.glError).toBe(0);
            expect(result.forbiddenReadbacks).toBe(0);
            expect(result.forbiddenFinishes).toBe(0);
            expect(result.device.renderer).toMatch(/NVIDIA/);
            expect(result.device.renderer).not.toMatch(/SwiftShader|llvmpipe/);
            expect(result.device.hidden).toBe(false);
            expect(result.device.dpr).toBe(1);
            if (pass === 'gpu') expect(result.device.timerQuery).toBe(true);
            const binaries = result.loadedResources.filter((name) =>
              name.endsWith('.wasm')
            );
            expect(binaries).toHaveLength(1);
            expect(binaries[0]).toContain(`/core-${variant}.wasm`);
            if (queryConfig) {
              const relative =
                queryPair!.roots[version].slice(process.cwd().length + 1) +
                `/wasm/core-${variant}.wasm`;
              expect(binaries[0]).toBe(
                new URL(relative, servers.get(version)!.resolvedUrls!.local[0])
                  .href
              );
              checkPairCounterContract(result);
              if (queryConfig.sequence)
                checkSequenceResult(result, version, observation);
              if (queryConfig.sequence === 'timing') {
                // Final bounded values and work are checked above; no full point/geometry POSTs.
              } else if (scenario === 'height-rough-33')
                checkLargeResult(
                  result,
                  version,
                  observation,
                  queryConfig.pointCount!
                );
              else if (queryConfig.localEdit)
                checkLocalEditResult(result, version, observation);
              else checkQueryResult(result, version, observation);
              if (queryConfig.geometryEvidence) checkGeometryEvidence(result);
              queryResults.set(version, result);
            } else {
              if (version === 'safety')
                expect(binaries[0]).toContain(baselineRoot);
              else expect(binaries[0]).not.toContain('/@fs/');
              const reference = numeric!.runs[
                version === 'current' ? 'current-topology' : 'safety-topology'
              ].measurements.find(
                (item) => item.variant === variant && item.terrain === scenario
              )!;
              expect(reference).toBeDefined();
              for (const metadata of [
                result.inputs.initial,
                result.inputs.replacement,
              ]) {
                expect(metadata).toHaveLength(
                  scenario === 'parent' || scenario === 'previous' ? 2 : 1
                );
                expect(metadata[0].grids[0].grid).not.toBeNull();
                for (const input of metadata) {
                  expect(input.minimumMeters).toBe(
                    scenario === 'local-ridge' ? -200 : 0
                  );
                  expect(input.maximumMeters).toBe(
                    scenario === 'local-ridge' || scenario === 'remote-missing'
                      ? 3000
                      : 1000
                  );
                  expect(input.verticalReference).toBe('sphere');
                  for (const { grid } of input.grids)
                    if (grid) {
                      expect(grid.heightsSha256).toBe(reference.heightsSha256);
                      expect(grid.maskSha256).toBe(reference.maskSha256);
                      expect(grid.width).toBe(513);
                      expect(grid.height).toBe(513);
                      expect(grid.sampleLocation).toBe('nodes');
                      expect(grid.halo).toBe(0);
                      expect(grid.unit).toBe('meters');
                      expect(grid.tilingScheme).toBe('equirectangular');
                      expect(grid.bounds).toEqual({
                        west: 0,
                        north: 1,
                        east: 1,
                        south: 0,
                      });
                    }
                }
                if (scenario === 'parent') {
                  expect(metadata[1].grids).toHaveLength(2);
                  expect(metadata[1].grids[1]).toMatchObject({
                    id: 'child',
                    parentId: 'grid',
                    grid: null,
                  });
                }
                if (scenario === 'previous') {
                  expect(metadata[1].retainPrevious).toBe(true);
                  expect(metadata[1].grids).toHaveLength(1);
                  expect(metadata[1].grids[0].grid).toBeNull();
                }
              }
              expect(result.actions.map((action) => action.name)).toEqual([
                'initial',
                'unchanged-input',
                'resident-render',
                'move-away',
                'move-back',
                'replacement',
                'idle',
              ]);
              const initial = result.actions[0];
              expect(initial.rendering.vertexCount).toBe(reference.vertices);
              expect(initial.rendering.tileCount).toBe(reference.tiles);
              expect(initial.rendering.geometryLimited).toBe(
                reference.geometryLimited
              );
              expect(initial.geometryMetadata.triangles).toBe(
                reference.triangles
              );
              expect(initial.view).toMatchObject({
                lng: reference.camera.lng,
                lat: reference.camera.lat,
                z: reference.camera.z,
                bearing: 0,
                pitch: 0,
              });
            }
            const allActions = [result.preparation.startup, ...result.actions];
            for (const action of allActions) {
              expect(action.hidden, action.name).toBe(false);
              expect(action.quality).toMatchObject({
                geometryErrorPixels: 0.075,
                maxPixelRatio: 1,
                tileResolutionScale: 1,
              });
              expect(action.rendering).toMatchObject({
                width: scenario === 'height-rough-33' ? 800 : 1000,
                height: scenario === 'height-rough-33' ? 600 : 800,
                wasm: variant,
                contextLost: false,
              });
              expect(action.rendering.vertexCount).toBeGreaterThan(0);
              expect(action.rendering.vertexCount).toBeLessThanOrEqual(262144);
              expect(action.rendering.tileCount).toBeGreaterThan(0);
              expect(action.rendering.tileCount).toBeLessThanOrEqual(256);
              expect(typeof action.rendering.geometryLimited).toBe('boolean');
              expect(action.geometryMetadata.patches).toBe(
                action.rendering.tileCount
              );
              expect(action.geometryMetadata.vertices).toBe(
                action.rendering.vertexCount
              );
              expect(action.geometryMetadata.limited).toBe(
                action.rendering.geometryLimited
              );
              expect(action.geometryMetadata.indices % 3).toBe(0);
              expect(action.geometryMetadata.triangles).toBeGreaterThan(0);
              expect(action.geometryMetadata.triangles).toBeLessThanOrEqual(
                1048576
              );
              expect(action.geometryMetadata.selected).toBeGreaterThan(0);
              expect(action.geometryMetadata.selected).toBeLessThanOrEqual(256);
              for (const time of [action.inputMs, action.settledMs]) {
                expect(Number.isFinite(time)).toBe(true);
                expect(time).toBeGreaterThanOrEqual(0);
              }
              if (observation) expect(action.input).not.toBeNull();
              else expect(action.input).toBeNull();
              for (const memory of [action.beforeMemory, action.afterMemory]) {
                expect(memory.wasmBytes).toBeGreaterThan(0);
                if (version === 'safety') expect(memory.summary).toBeNull();
                else expect(memory.summary).not.toBeNull();
                if (pass === 'memory') {
                  expect(memory.gpu).not.toBeNull();
                  const current = Object.values(memory.gpu!.live).reduce(
                    (sum, item) => sum + item.bytes,
                    0
                  );
                  expect(memory.gpu!.peak.bytes).toBeGreaterThanOrEqual(
                    current
                  );
                  expect(memory.allocation.peakBytes).toBeGreaterThanOrEqual(
                    memory.allocation.currentBytes
                  );
                  if (memory.summary)
                    expect(memory.summary.peakBytes).toBeGreaterThanOrEqual(
                      memory.summary.currentBytes
                    );
                } else expect(memory.gpu).toBeNull();
              }
              if (action.name !== 'idle')
                expect(
                  action.frames.some((frame) => frame.submitted),
                  action.name
                ).toBe(true);
            }
            for (const interval of [result.preparation.setup, ...allActions]) {
              for (const frame of interval.frames) {
                expect(Number.isFinite(frame.at)).toBe(true);
                expect(Number.isFinite(frame.cpuMs)).toBe(true);
                expect(frame.cpuMs).toBeGreaterThanOrEqual(0);
                if (observation && frame.submitted)
                  expect(frame.measurement).not.toBeNull();
                else expect(frame.measurement).toBeNull();
              }
              if (pass === 'gpu') {
                expect(
                  interval.gpu.filter((sample) => sample.status === 'ready')
                ).toHaveLength(
                  interval.frames.filter((frame) => frame.submitted).length
                );
                expect(
                  interval.gpu.filter((sample) => sample.status === 'cancelled')
                ).toHaveLength(
                  interval.frames.filter((frame) => !frame.submitted).length
                );
                expect(interval.gpu).toHaveLength(interval.frames.length);
                for (const sample of interval.gpu) {
                  expect(sample.error).toBeNull();
                  if (sample.status === 'ready') {
                    expect(Number.isFinite(sample.ms)).toBe(true);
                    expect(sample.ms).toBeGreaterThanOrEqual(0);
                  } else {
                    expect(sample.status).toBe('cancelled');
                    expect(sample.ms).toBeNull();
                  }
                }
              } else expect(interval.gpu).toEqual([]);
            }
            for (const time of [
              result.preparation.createMapMs,
              result.preparation.initialGenerationMs,
              result.preparation.replacementGenerationMs,
              result.disposal.cpuMs,
            ]) {
              expect(Number.isFinite(time)).toBe(true);
              expect(time).toBeGreaterThanOrEqual(0);
            }
            const idle = result.actions.find((item) => item.name === 'idle')!;
            expect(idle.frames, 'idle').toEqual([]);
            expect(idle.gpu, 'idle').toEqual([]);
            expect(idle.afterWork).toEqual(idle.beforeWork);
            expect(result.disposal.gpu).toEqual([]);
            for (const [name, memory] of Object.entries(
              result.disposal.after.native
            ))
              for (const [field, value] of Object.entries(memory))
                if (field !== 'peakBytes')
                  expect(value, `${name}.${field}`).toBe(0);
            expect(result.disposal.after.allocation.currentBytes).toBe(0);
            if (result.disposal.after.summary) {
              expect(result.disposal.after.summary.currentBytes).toBe(0);
              expect(result.disposal.after.summary.summaryReferences).toBe(0);
            }
            if (pass === 'memory') {
              expect(result.disposal.after.gpu).not.toBeNull();
              for (const resource of Object.values(
                result.disposal.after.gpu!.live
              ))
                expect(resource).toEqual({
                  count: 0,
                  bytes: 0,
                  unknownStorage: 0,
                });
            }
            const consoleMessages = await call('browser_console_messages', {
              level: 'error',
            });
            await writeFile(`${directory}/${key}-console.txt`, consoleMessages);
            expect(consoleMessages).toContain('Errors: 0');
            if (sample?.schedule === 'fresh-page')
              await call('browser_tabs', { action: 'close' });
          }
          expect(postErrors).toEqual([]);
          if (queryConfig?.sequence === 'timing') {
            compareTimingSequencePair(
              queryResults.get('before')!,
              queryResults.get('after')!
            );
            expect(pointPosts.size).toBe(0);
            expect(geometryPosts.size).toBe(0);
          } else if (queryConfig?.scenario === 'height-rough-33') {
            await compareLargePair(
              queryResults.get('before')!,
              queryResults.get('after')!,
              directory,
              queryConfig.pointCount!
            );
            expect(pointPosts.size).toBe(
              (2 * 4 * queryConfig.pointCount!) / 1000
            );
          } else if (queryConfig)
            compareQueryPair(
              queryResults.get('before')!,
              queryResults.get('after')!
            );
          if (queryConfig?.geometryEvidence)
            await compareGeometryPair(
              queryResults.get('before')!,
              queryResults.get('after')!,
              directory,
              geometryPosts
            );
        }
      expect(results).toHaveLength((queryConfig ? 2 : 16) * trials.length);
      expect(new Set(results.map((result) => result.key)).size).toBe(
        results.length
      );
      if (sampling) {
        expect(
          results.filter((result) => result.sample!.phase === 'warmup')
        ).toHaveLength(sampling.warmupPairs * 2);
        expect(
          results.filter((result) => result.sample!.phase === 'measurement')
        ).toHaveLength(sampling.measurementPairs * 2);
      }
    } catch (error) {
      failure = error;
    } finally {
      for (const cleanup of [
        async () => {
          if (client) {
            const result = await client.callTool(
              { name: 'browser_close', arguments: {} },
              undefined,
              { timeout: 30000 }
            );
            if (result.isError) throw new Error(JSON.stringify(result));
          }
        },
        async () => {
          await client?.close();
        },
        async () => {
          await connection?.close();
        },
        ...[...servers.values()].map((vite) => async () => {
          await vite.close();
        }),
      ]) {
        try {
          await cleanup();
        } catch (error) {
          cleanupErrors.push(String(error));
        }
      }
      await writeFile(
        `${directory}/tools.json`,
        JSON.stringify(tools, null, 2) + '\n'
      );
      await writeFile(
        `${directory}/run.json`,
        JSON.stringify(
          {
            host,
            variant,
            observation,
            pass,
            round: Number(round),
            order,
            baselineRoot: queryConfig ? null : baselineRoot,
            queryApp: queryConfig
              ? {
                  pair: queryConfig.pair,
                  scenario: queryConfig.scenario,
                  ...(sampling ? { sampling } : {}),
                  ...(wholeW4
                    ? {
                        comparison: queryPair!.comparison,
                        counterCounts: queryPair!.counterCounts,
                      }
                    : {}),
                  ...(queryConfig.sequence
                    ? { acceptanceClaimed: false }
                    : { formalMeasurement: false }),
                  ...(queryConfig.geometryEvidence
                    ? { geometryEvidence: true }
                    : {}),
                  ...(queryConfig.localEdit ? { localEdit: true } : {}),
                  ...(queryConfig.sequence
                    ? { sequence: queryConfig.sequence }
                    : {}),
                }
              : null,
            results,
            identities,
            failure: failure ? String(failure) : null,
            cleanupErrors,
            postErrors,
            qualification: sampling
              ? 'Serial saved warmup/measurement pairs. Each execution creates a fresh map. The page schedule selects fresh or retained browser tabs.'
              : 'One paired round without readback, recording, screenshots or retries.',
          },
          null,
          2
        ) + '\n'
      );
    }
    if (failure) throw failure;
    expect(cleanupErrors).toEqual([]);
  },
  1800000
);
