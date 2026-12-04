// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { summarizeMvtPhases } from './manual/mvt-phases.ts';

it('distinguishes waiting for a frame from time spent rendering and counts concurrent suspended canvases', () => {
  expect(
    summarizeMvtPhases([
      { name: 'camera', ms: 20 },
      { name: 'select', ms: 21 },
      { name: 'scene', ms: 25 },
      { name: 'layout', ms: 27 },
      { name: 'scene', ms: 44 },
      { name: 'end', ms: 45 },
      { name: 'pause', ms: 47 },
      { name: 'pause', ms: 48 },
      { name: 'camera', ms: 60 },
      { name: 'end', ms: 62 },
      { name: 'resume', ms: 64 },
      { name: 'resume', ms: 65 },
    ])
  ).toEqual({
    frames: [
      { start: 20, camera: 1, select: 4, scene: 3, layout: 17 },
      { start: 60, camera: 2 },
    ],
    pauses: 2,
    peakCanvases: 2,
    suspendedMs: 34,
  });
});
