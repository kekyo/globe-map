// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { summarizeMvtTransition } from './manual/mvt-transition.ts';

const previous = '12/4/7';
const fresh = '12/5/7';
const input = {
  initial: [previous],
  followMs: null,
  requests: [previous, fresh, fresh, '11/2/3'],
  ready: [
    { tile: fresh, ms: 102 },
    { tile: '11/2/3', ms: 250 },
  ],
  frames: [
    {
      ms: 5,
      moved: false,
      target: false,
      tiles: [previous],
      decode: 0,
      paint: 0,
    },
    {
      ms: 20,
      moved: true,
      target: false,
      tiles: [previous],
      decode: 0,
      paint: 0,
    },
    {
      ms: 60,
      moved: true,
      target: true,
      tiles: [previous],
      decode: 4,
      paint: 6,
    },
    {
      ms: 120,
      moved: true,
      target: true,
      tiles: [previous, fresh],
      decode: 8,
      paint: 16,
    },
    {
      ms: 420,
      moved: true,
      target: true,
      tiles: [fresh],
      decode: 35,
      paint: 104,
    },
  ],
  idleMs: 421,
};

it('separates camera response, fresh tile contributions and settled presentation', () => {
  const result = summarizeMvtTransition(input, [
    { frame: 0, presentedMs: 12 },
    { frame: 1, presentedMs: null },
    { frame: 2, presentedMs: 80 },
    { frame: 3, presentedMs: 142 },
    { frame: 4, presentedMs: 450 },
  ]);
  expect(result).toMatchObject({
    newRequests: 2,
    newVisible: 1,
    firstMoveMs: 20,
    firstMovePresentedMs: 80,
    followPresentedMs: null,
    targetMs: 60,
    firstNewTileMs: 120,
    firstNewTilePresentedMs: 142,
    lastNewTileReadyMs: 102,
    allTilesPresentedMs: 142,
    maxFrameGapMs: 300,
    maxPresentedGapMs: null,
    maxPresentedGapSubmissionMs: null,
    maxPresentedGapDelayChangeMs: null,
    idleMs: 421,
    settledPresentedMs: 450,
  });
});

it('compares submission and display timing for the same pair even when frames share a presentation', () => {
  const result = summarizeMvtTransition(
    input,
    [12, 80, 80, 420, 470].map((presentedMs, frame) => ({ frame, presentedMs }))
  );
  expect(result).toMatchObject({
    maxFrameGapMs: 300,
    maxPresentedGapMs: 340,
    maxPresentedGapSubmissionMs: 60,
    maxPresentedGapDelayChangeMs: 280,
  });
});

it('separates the largest presentation gap from tile work during the longest submission gap', () => {
  const result = summarizeMvtTransition(
    input,
    [12, 40, 90, 150, 470].map((presentedMs, frame) => ({ frame, presentedMs }))
  );
  expect(result).toMatchObject({
    maxPresentedGapMs: 320,
    maxFrameGapMs: 300,
    maxFrameGapDecodeMs: 27,
    maxFrameGapPaintMs: 88,
  });
});

it('times an additional command during loading from its own dispatch to the displayed destination', () => {
  const result = summarizeMvtTransition({ ...input, followMs: 21 }, [
    { frame: 1, presentedMs: 44 },
    { frame: 2, presentedMs: 80 },
  ]);
  expect(result.followPresentedMs).toBe(59);
});

it('requires every settled tile to contribute, including a late edge tile', () => {
  const frames = [
    ...input.frames,
    { ...input.frames[4], ms: 500, tiles: [fresh, '11/2/3'] },
  ];
  const result = summarizeMvtTransition({ ...input, frames, idleMs: 501 }, [
    { frame: 3, presentedMs: 142 },
    { frame: 5, presentedMs: 528 },
  ]);
  expect(result.lastNewTileReadyMs).toBe(250);
  expect(result.allTilesPresentedMs).toBe(528);
});

it('does not invent an interval for a single submission', () => {
  const frames = input.frames.slice(-1);
  expect(summarizeMvtTransition({ ...input, frames }, [])).toMatchObject({
    maxPresentedGapMs: null,
    maxPresentedGapSubmissionMs: null,
    maxPresentedGapDelayChangeMs: null,
    maxFrameGapMs: null,
    maxFrameGapDecodeMs: null,
    maxFrameGapPaintMs: null,
  });
});

it('does not substitute a submission for absent presentation feedback', () => {
  expect(summarizeMvtTransition(input, [])).toMatchObject({
    firstMovePresentedMs: null,
    firstNewTilePresentedMs: null,
    settledPresentedMs: null,
    maxPresentedGapMs: null,
  });
});

it('rejects a warm replay and requests that never contribute to the destination', () => {
  for (const requests of [[], [previous], ['11/2/3']])
    expect(() => summarizeMvtTransition({ ...input, requests }, [])).toThrow(
      /new tile/
    );
});

it('rejects an idle event at an intermediate view', () => {
  const frames = input.frames.slice(0, 2);
  expect(() => summarizeMvtTransition({ ...input, frames }, [])).toThrow(
    /destination/
  );
});

it('counts only CPU work that ran after cancellation and identifies unused parents', async () => {
  const { summarizeTileWork } = await import('./manual/mvt-transition.ts');
  expect(
    summarizeTileWork(input, [
      { tile: fresh, stage: 'start', ms: 4, duration: 0 },
      { tile: fresh, stage: 'decode', ms: 6, duration: 2 },
      { tile: '11/2/3', stage: 'paint', ms: 10, duration: 20 },
      { tile: '11/2/3', stage: 'cancel', ms: 25, duration: 0 },
      { tile: '11/2/3', stage: 'start', ms: 40, duration: 0 },
      { tile: '11/2/3', stage: 'paint', ms: 50, duration: 30 },
    ])
  ).toMatchObject({
    unused: ['11/2/3'],
    unusedMs: 50,
    cancelled: 1,
    obsoleteMs: 5,
  });
});

it('distinguishes a merged gesture from missing presentation feedback and a cached return', async () => {
  const { summarizeMvtInputs } = await import('./manual/mvt-transition.ts');
  const report = summarizeMvtInputs(
    {
      issued: [1, 2, 3, 4],
      inputs: [
        { stamp: 1, received: 3 },
        { stamp: 3, received: 5 },
        { stamp: 4, received: 9 },
      ],
      returnMs: 21,
      returnFrame: 3,
      warmMs: 40,
      warmFrame: 4,
      warmRequests: 0,
    },
    [
      { ms: 6, inputCount: 0 },
      { ms: 7, inputCount: 2 },
      { ms: 14, inputCount: 3 },
      { ms: 33, inputCount: 3 },
      { ms: 44, inputCount: 3 },
    ],
    [
      { frame: 0, presentedMs: 9 },
      { frame: 1, presentedMs: 12 },
      { frame: 2, presentedMs: null },
      { frame: 3, presentedMs: 38 },
      { frame: 4, presentedMs: 54 },
    ]
  );
  expect(report).toMatchObject({
    issued: 4,
    received: 3,
    merged: 1,
    missing: 1,
    returnPresentedMs: 17,
    warmPresentedMs: 14,
    warmRequests: 0,
    inputToHandler: [2, 2, 5],
    inputToSubmission: [6, 4, 10],
    inputToPresentation: [11, 9],
  });
});
