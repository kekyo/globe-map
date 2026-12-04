// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from './disposal.ts';
import type { CoordinateCore } from './core.ts';
import type { PointHeightContext } from './height-context.ts';
import type {
  PointLiveEvaluation,
  PointLiveEvaluationState,
} from './point-live-evaluation-types.ts';
import { readPointLiveRows } from './point-live-output.ts';
import { registerPointLiveHandle } from './point-live-handle.ts';

const statuses = ['ready', 'empty', 'gap', 'out-of-range'] as const;
const clocks = ['arrival', 'event'] as const;

/** Own an already completed native evaluation without reading point values.
 * @param core Owning runtime. @param context Height reference names for explicit readback.
 * @param native Owned evaluation pointer.
 * @param identity Opaque identity shared by acquisitions of one pin; otherwise a fresh token.
 * @returns Independently disposed evaluation facade. */
export const createPointLiveEvaluation = (
  core: CoordinateCore,
  context: PointHeightContext,
  native: number,
  identity: object = Object.freeze({})
): PointLiveEvaluation => {
  if (!native) throw new Error('Live evaluation allocation failed.');
  let pointer = native;
  const active = (): void => {
    if (!pointer) throw new Error('Live evaluation has been disposed.');
  };
  const info = core.doubles(core.api.gm_live_evaluation_info(pointer), 15);
  const state: PointLiveEvaluationState = Object.freeze({
    utcTimeMs: info[1] ? info[0] : null,
    complete: Boolean(info[13]),
    status: statuses[info[2]],
    count: info[3],
    expiredCount: info[4],
    clock: clocks[info[5]],
    generation: info[6],
    revision: info[7],
    receivedUtcTimeMs: info[9] ? info[8] : null,
    eventUtcTimeMs: info[11] ? info[10] : null,
    receiptUncertain: Boolean(info[12]),
    onlyPinned: Boolean(info[14]),
    managedBytes: Number(core.api.gm_live_evaluation_bytes(pointer)),
  });
  return registerPointLiveHandle<PointLiveEvaluation>(
    {
      identity,
      getState: () => {
        active();
        return state;
      },
      read: (first = 0, count = state.count - first) => {
        active();
        if (
          !Number.isSafeInteger(first) ||
          !Number.isSafeInteger(count) ||
          first < 0 ||
          count < 0 ||
          first > state.count ||
          count > state.count - first
        )
          throw new RangeError('Invalid live evaluation slice.');
        const output = core.api.gm_live_evaluation_read(pointer, first, count);
        if (!output) {
          if (core.api.gm_live_evaluation_error(pointer) === 2)
            throw new RangeError('Live evaluation output size exhausted.');
          throw new Error('Live evaluation query allocation failed.');
        }
        return readPointLiveRows(core, context, output, 'evaluation');
      },
      ...releaseMethods(() => {
        if (pointer) {
          core.api.gm_live_evaluation_destroy(pointer);
          pointer = 0;
        }
      }),
    },
    {
      core,
      context,
      kind: 'evaluation',
      full: true,
      pointer: () => {
        active();
        return pointer;
      },
    }
  );
};
