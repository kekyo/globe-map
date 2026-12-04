// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Attribution, StateObserver } from './types';

/** Small snapshot store for display metadata, never feature coordinates.
 * @typeParam T Immutable state. @param initial Initial value. @returns Observable state and lifecycle. */
export const createState = <T>(initial: T) => {
  let snapshot = initial;
  let disposed = false;
  let pending = new Set<() => void>();
  const listeners = new Set<() => void>();
  const observer: StateObserver<T> = Object.freeze({
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      if (!disposed) listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  const stage = (next: T): void => {
    if (disposed || Object.is(next, snapshot)) return;
    snapshot = next;
    pending = new Set(listeners);
  };
  const notify = (current: () => boolean): void => {
    const notices = pending;
    for (const listener of [...notices]) {
      if (disposed || !current() || pending !== notices) return;
      notices.delete(listener);
      if (listeners.has(listener)) listener();
    }
  };
  return {
    observer,
    observed: () => listeners.size > 0,
    stage,
    notify,
    set: (next: T): void => {
      stage(next);
      notify(() => true);
    },
    dispose: (): void => {
      disposed = true;
      listeners.clear();
      pending.clear();
    },
  };
};

/** Copies and validates display credits.
 * @param values Optional plain-text credits. @returns Immutable credit definitions. */
export const copyAttributions = (
  values: readonly Attribution[] | undefined
): readonly Attribution[] =>
  Object.freeze(
    (values ?? []).map((value) => {
      if (
        typeof value.text !== 'string' ||
        !value.text.trim() ||
        (value.url !== undefined && !/^https?:\/\//i.test(value.url))
      )
        throw new RangeError(
          'Attributions require text and an optional HTTP(S) URL.'
        );
      if (value.url !== undefined) new URL(value.url);
      return Object.freeze({ ...value });
    })
  );
