// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Preserve pending initialization across updates of the owning React module.
const pending: WeakMap<object, Promise<void>> = import.meta.hot?.data.pending ??
new WeakMap();
if (import.meta.hot) import.meta.hot.data.pending = pending;

/** Serialize asynchronous creation and disposal on one canvas.
 * @typeParam T Resource owned by this lease.
 * @param canvas Identity of the drawing surface.
 * @param create Asynchronous resource factory.
 * @param attach Connect a live resource and return its cleanup.
 * @param fail Report initialization failures to the current owner.
 * @returns Cancellation and promises for initialization and full release.
 * @remarks Other canvases initialize independently. A cancelled creation may
 * finish, but its result is disposed before the next lease starts. */
export const leaseCanvas = <T extends { release: () => void }>(
  canvas: object,
  create: () => Promise<T>,
  attach: (resource: T) => () => void,
  fail: (error: unknown) => void
) => {
  const previous = pending.get(canvas);
  let active = true;
  let close!: () => void, initialized!: () => void;
  const closed = new Promise<void>((resolve) => {
    close = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    initialized = resolve;
  });
  let detach: (() => void) | undefined, resource: T | undefined;
  const releaseResource = (): void => {
    const owned = resource;
    resource = undefined;
    owned?.release();
  };
  const disconnect = (): void => {
    const cleanup = detach;
    detach = undefined;
    cleanup?.();
  };
  const done = (async () => {
    try {
      await previous;
      if (!active) return;
      resource = await create();
      if (!active) return;
      detach = attach(resource);
      initialized();
      await closed;
    } catch (error) {
      if (active) fail(error);
    } finally {
      initialized();
      try {
        disconnect();
      } finally {
        releaseResource();
      }
    }
  })();
  pending.set(canvas, done);
  return {
    ready,
    done,
    dispose: (): void => {
      if (!active) return;
      active = false;
      try {
        if (detach) {
          try {
            disconnect();
          } finally {
            releaseResource();
          }
        }
      } finally {
        close();
      }
    },
  };
};
