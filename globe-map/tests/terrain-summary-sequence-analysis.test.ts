// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import {
  summarizeNine,
  classifyThree,
  pairedRatio,
  memoryRange,
  extractTimes,
} from './terrain-summary-sequence-analysis.ts';

// These small values test statistical behavior, not measurement assets or production geometry.
const nine = (value: number) => Array.from({ length: 9 }, () => value);
const campaigns = (before: number[], after: number[]) =>
  [0, 1, 2].map((campaignIndex) => ({
    campaignIndex,
    before: summarizeNine(before),
    after: summarizeNine(after),
  }));
const raw = (ready: boolean) => {
  const query = {
    at: 10,
    status: ready ? 'ready' : 'disjoint',
    ms: ready ? 4 : null,
    error: null,
  };
  return {
    options: { pass: 'gpu' },
    actions: [
      {
        name: 'first-build',
        inputMs: 1,
        settledMs: 8,
        frames: [{ at: 10, cpuMs: 2, submitted: true }],
        gpu: [query],
      },
      { name: 'idle', inputMs: 0, settledMs: 7, frames: [], gpu: [] },
    ],
    sequence: {
      mode: 'timing',
      cpu: { inputMs: 1, mapRafCpuMs: 2, inputAndMapRafCpuMs: 3 },
      wall: { beganAtMs: 5, endedAtMs: 20, elapsedMs: 15 },
      frameRanges: [
        {
          action: 'first-build',
          startInclusive: 0,
          endExclusive: 1,
          firstAt: 10,
          nextAt: null as number | null,
        },
        {
          action: 'idle',
          startInclusive: 1,
          endExclusive: 1,
          firstAt: null,
          nextAt: null as number | null,
        },
      ],
      gpu: {
        complete: ready,
        elapsedMs: ready ? 4 : null,
        samples: 1,
        rawSamples: [query],
        associationErrors: [],
      },
    },
  };
};

it('keeps sample order while computing median5 and nearest-rank p959 from nine values', () => {
  const values = [9, 1, 8, 2, 7, 3, 6, 4, 5];
  expect(summarizeNine(values)).toEqual({
    status: 'complete',
    values,
    median: 5,
    p95: 9,
  });
  expect(values).toEqual([9, 1, 8, 2, 7, 3, 6, 4, 5]);
});

it('does not drop missing or invalid samples to manufacture a complete distribution', () => {
  for (const values of [
    nine(1).slice(1),
    [...nine(1).slice(1), null],
    [...nine(1).slice(1), -1],
  ])
    expect(summarizeNine(values)).toMatchObject({
      status: 'incomplete',
      median: null,
      p95: null,
    });
});

it('requires both statistics to have the same direction in every campaign', () => {
  expect(classifyThree(campaigns(nine(2), nine(1)))).toBe('lower');
  expect(classifyThree(campaigns(nine(1), nine(2)))).toBe('higher');
  expect(classifyThree(campaigns(nine(1), nine(1)))).toBe('equal');
  expect(classifyThree(campaigns(nine(2), [1, 1, 1, 1, 1, 1, 1, 1, 20]))).toBe(
    'mixed'
  );
  const rows = campaigns(nine(2), nine(1));
  rows[2].after = summarizeNine(nine(3));
  expect(classifyThree(rows)).toBe('mixed');
});

it('marks a missing or duplicate campaign incomplete', () => {
  const rows = campaigns(nine(2), nine(1));
  expect(classifyThree(rows.slice(1))).toBe('incomplete');
  rows[2].campaignIndex = 1;
  expect(classifyThree(rows)).toBe('incomplete');
});

it('recomputes raw CPU1+2=3 separately from wall15 and GPU4', () => {
  const input = raw(true),
    result = extractTimes(input);
  expect(result.issues).toEqual([]);
  expect(result.metrics).toMatchObject({
    'column.cpu.inputMs': 1,
    'column.cpu.mapRafMs': 2,
    'column.cpu.inputAndMapRafMs': 3,
    'column.wallMs': 15,
    'column.gpuMs': 4,
    'action.first-build.cpu.inputAndMapRafMs': 3,
    'action.idle.gpuMs': 0,
  });
  input.sequence.cpu.inputAndMapRafCpuMs = 99;
  expect(extractTimes(input).metrics['column.cpu.inputAndMapRafMs']).toBeNull();
});

it('keeps a nonready or incorrectly assigned GPU query unavailable without changing CPU', () => {
  const missing = extractTimes(raw(false));
  expect(missing.metrics['column.gpuMs']).toBeNull();
  expect(missing.metrics['column.cpu.inputAndMapRafMs']).toBe(3);
  const input = raw(true);
  input.actions[0].gpu[0].at = 11;
  expect(extractTimes(input).metrics['column.gpuMs']).toBeNull();
});

it('keeps both zero/zero and positive/zero ratios undefined', () => {
  expect(pairedRatio(0, 0)).toEqual({ value: null, reason: 'zero-baseline' });
  expect(pairedRatio(0, 1)).toEqual({ value: null, reason: 'zero-baseline' });
  expect(pairedRatio(2, 1)).toEqual({ value: 0.5, reason: null });
  expect(pairedRatio(null, 1)).toEqual({ value: null, reason: 'unavailable' });
});

it('reports three capacity values and their range without percentile fields', () => {
  expect(memoryRange([10, 12, 11])).toEqual({
    status: 'complete',
    values: [10, 12, 11],
    minimum: 10,
    maximum: 12,
  });
  expect(memoryRange([10, null, 11])).toEqual({
    status: 'incomplete',
    values: [10, null, 11],
    minimum: null,
    maximum: null,
  });
});

for (const pass of ['cpu', 'gpu']) {
  it(`rejects a frame counted twice across actions in the ${pass} pass`, () => {
    const input = raw(true);
    input.options.pass = pass;
    input.actions[1].frames.push({ ...input.actions[0].frames[0] });
    input.actions[1].gpu.push({ ...input.actions[0].gpu[0] });
    input.sequence.cpu.mapRafCpuMs = 4;
    input.sequence.cpu.inputAndMapRafCpuMs = 5;
    input.sequence.frameRanges[0].nextAt = 10;
    input.sequence.frameRanges[1].endExclusive = 2;
    input.sequence.frameRanges[1].firstAt = 10;
    input.sequence.gpu.rawSamples.push({ ...input.actions[0].gpu[0] });
    input.sequence.gpu.samples = 2;
    input.sequence.gpu.elapsedMs = 8;

    const result = extractTimes(input);
    expect(result.metrics['column.cpu.mapRafMs']).toBeNull();
    expect(result.metrics['column.cpu.inputAndMapRafMs']).toBeNull();
    expect(
      result.metrics['action.first-build.cpu.inputAndMapRafMs']
    ).toBeNull();
    expect(result.issues).toContain('Frames: nonunique/unordered frame tags');
  });

  it(`rejects an action frame range that omits its recorded frame in the ${pass} pass`, () => {
    const input = raw(true);
    input.options.pass = pass;
    input.sequence.frameRanges[0].endExclusive = 0;

    const result = extractTimes(input);
    expect(result.metrics['column.cpu.inputAndMapRafMs']).toBeNull();
    expect(result.issues).toContain('Frames: frame ordinal ranges differ');
  });
}
