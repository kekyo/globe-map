// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import type { PointHeightContext } from './height-context.ts';

/** Authoritative owner resolved internally, never from user-visible properties. */
export interface RecordTimeOwner {
  /** Owning runtime facade; legitimate aliases share its memory identity. */
  readonly core: CoordinateCore;
  /** Owning map's height context identity. */
  readonly context: PointHeightContext;
  /** Native address, valid only while its borrow remains active. */
  readonly pointer: number;
  /** Shared exclusion and lifetime guard. */
  readonly borrow: RecordTimeBorrow;
  /** Stricter latest/coverage query lifetime check; live inputs reject an in-progress close.
   * Legacy adjacent queries keep their existing borrow.active contract. */
  readonly queryActive: () => void;
}

/** Shared synchronous time-query exclusion and deferred physical destruction. */
export interface RecordTimeBorrow {
  /** Reject a logically closed owner or closed factory. */
  readonly active: () => void;
  /** Acquire this owner once for a single or mixed query; rejects reentry. */
  readonly acquire: () => void;
  /** Release an acquired owner, completing any deferred destruction. */
  readonly release: () => void;
  /** Retire storage after the caller has committed logical disposal. */
  readonly retire: () => void;
}

/** Share a time-query borrow across all registered aliases of one native owner.
 * @param active Logical lifetime check, without native calls or user callbacks.
 * @param destroy Final physical release; called once after retirement.
 * @returns Synchronous borrow guard. The caller commits closure before retiring. */
export const createRecordTimeBorrow = (
  active: () => void,
  destroy: () => void
): RecordTimeBorrow => {
  let busy = false,
    retired = false;
  return {
    active,
    acquire: () => {
      active();
      if (busy) throw new Error('Reentrant record time query.');
      busy = true;
    },
    release: () => {
      busy = false;
      if (retired) {
        retired = false;
        destroy();
      }
    },
    retire: () => {
      if (busy) retired = true;
      else destroy();
    },
  };
};

/** Finish a committed release even when instrumentation throws before entering it.
 * @param core Instrumentation facade. @param name Native operation name.
 * @param operation Raw, non-instrumented release; never retried after entry.
 * @returns Nothing; preserves the meter exception while ensuring the release runs. */
export const cleanupRecordTime = (
  core: CoordinateCore,
  name: string,
  operation: () => void
): void => {
  let entered = false;
  try {
    if (core.meter)
      core.meter.call(name, () => {
        entered = true;
        operation();
      });
    else {
      entered = true;
      operation();
    }
  } finally {
    if (!entered) operation();
  }
};
