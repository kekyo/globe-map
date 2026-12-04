// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { mvtFrameTimeline } from './manual/mvt-timeline.ts';

it('matches compositor stages to the presented sequence and retains missing measurements', async () => {
  const { mvtCompositorStages } = await import('./manual/mvt-timeline.ts');
  const event = (name: string, ts: number, ph: string, local = '1') => ({
    name,
    ts: ts * 1000,
    ph,
    pid: 4,
    tid: 5,
    id2: { local },
  });
  const reporter = (sequence: number) => ({
    ...event('PipelineReporter', 10, 'b', String(sequence)),
    args: {
      frame_reporter: {
        frame_source: 8,
        frame_sequence: sequence,
        state: 'STATE_PRESENTED_ALL',
      },
    },
  });
  const presentation = (id: string, sequence: number) => ({
    ...event('AnimationFrame::Presentation', 38, 'n'),
    args: { id, begin_frame_id: { source_id: 8, sequence_number: sequence } },
  });
  const stages = mvtCompositorStages(
    [
      reporter(1),
      reporter(2),
      presentation('shown', 1),
      presentation('missing', 3),
      event('StartDrawToSwapStart', 13, 'b'),
      event('StartDrawToSwapStart', 31, 'e'),
      event('Swap', 31, 'b'),
      event('Swap', 35, 'e'),
      event('SwapEndToPresentationCompositorFrame', 35, 'b'),
      event('SwapEndToPresentationCompositorFrame', 38, 'e'),
      event('PipelineReporter', 38, 'e'),
      event('PipelineReporter', 38, 'e', '2'),
    ],
    4
  );
  expect(stages.get('shown')).toEqual({
    drawToSwapMs: 18,
    swapMs: 4,
    swapToPresentMs: 3,
  });
  expect(stages.has('missing')).toBe(false);
});

it('pairs displayed frames by Chromium ID and clips main-thread tasks to the wait for each requested frame', () => {
  const event = (name: string, ts: number, ph = 'I', dur = 0, id = '') => ({
    name,
    ts: ts * 1000,
    ph,
    dur: dur * 1000,
    pid: 1,
    tid: 2,
    args: { id },
  });
  const events = [
    event('mvt.request.0', 10),
    event('mvt.begin.0', 13),
    event('mvt.end.0', 17),
    event('mvt.request.1', 18),
    event('mvt.begin.1', 58),
    event('mvt.end.1', 63),
    event('AnimationFrame', 11, 'b', 0, 'a'),
    event('AnimationFrame', 17.5, 'e'),
    event('AnimationFrame', 55, 'b', 0, 'b'),
    event('AnimationFrame', 64, 'e'),
    event('AnimationFrame::Presentation', 80, 'n', 0, 'b'),
    event('AnimationFrame::Presentation', 40, 'n', 0, 'a'),
    event('ThreadControllerImpl::RunTask', 16, 'X', 5),
    event('MinorGC', 19, 'X', 1),
    { ...event('MajorGC', 20, 'X', 4), tid: 3 },
  ];
  const rows = mvtFrameTimeline(events.reverse(), [2, null]);
  expect(rows.map((row) => row.presentedMs)).toEqual([30, 70]);
  expect(rows[1]).toMatchObject({
    intervalMs: 46,
    waitMs: 40,
    cpuMs: 5,
    waitBusyMs: 3,
    waitGcMs: 1,
    gpuMs: null,
  });
});

it('matches load and pan submissions to feedback on the measured renderer, keeping missing frames', async () => {
  const { mvtPresentations } = await import('./manual/mvt-timeline.ts');
  const event = (name: string, ts: number, ph = 'I', id = '', tid = 2) => ({
    name,
    ts: ts * 1000,
    ph,
    pid: 1,
    tid,
    args: { id },
  });
  const events = [
    event('mvt.load.1', 10),
    event('AnimationFrame', 13, 'b', 'a'),
    event('mvt.load.1.0', 14),
    event('AnimationFrame', 18, 'e', 'a'),
    event('AnimationFrame', 23, 'b', 'b'),
    event('mvt.load.1.1', 24),
    event('AnimationFrame', 28, 'e', 'b'),
    event('AnimationFrame::Presentation', 31, 'n', 'a', 6),
    event('AnimationFrame::Presentation', 36, 'n', 'b'),
  ];
  expect(mvtPresentations(events.reverse(), 'mvt.load.1')).toEqual([
    { frame: 0, id: 'a', presentedMs: null },
    { frame: 1, id: 'b', presentedMs: 26 },
  ]);
});

it('attributes an input to the first submitted frame for that camera and preserves missing display feedback', async () => {
  const { mvtInputPresentation } = await import('./manual/mvt-timeline.ts');
  const frames = [
    { index: 0, begin: 6, end: null },
    { index: 1, begin: 8, end: 9 },
    { index: 2, begin: 11, end: 12 },
    { index: 3, begin: 18, end: 20 },
  ];
  const inputs = [{ start: 5 }, { start: 10 }, { start: 15 }, { start: 16 }];
  const feedback = [
    { frame: 0, presentedMs: 14 },
    { frame: 1, presentedMs: 17 },
    { frame: 2, presentedMs: null },
    { frame: 3, presentedMs: 24 },
  ];
  expect(
    mvtInputPresentation(inputs, frames, feedback).map((i) => [
      i.frame,
      i.latencyMs,
    ])
  ).toEqual([
    [1, 12],
    [2, null],
    [null, null],
    [3, 8],
  ]);
});
