// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

interface Waiting {
  readonly priority: () => number;
  readonly resume: () => void;
}

/** Order received tiles using the current camera when processing starts.
 * @returns A source-wide admission point between transport and decoding. */
export const createMvtQueue = (
  schedule: (action: () => void) => void = (action) => setTimeout(action, 0)
) => {
  const pending = new Set<Waiting>();
  const flush = () => {
    const ready = [...pending].sort((a, b) => a.priority() - b.priority());
    pending.clear();
    for (const job of ready) job.resume();
  };
  return async (signal: AbortSignal, priority: () => number) => {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        pending.delete(job);
        reject(signal.reason);
      };
      const job = {
        priority,
        resume: () => {
          signal.removeEventListener('abort', cancel);
          resolve();
        },
      };
      // Yield to pending input before committing a group of network responses.
      if (!pending.size) schedule(flush);
      pending.add(job);
      signal.addEventListener('abort', cancel, { once: true });
    });
    signal.throwIfAborted();
  };
};

/** Let the current view respond to pointer input before refining covered areas.
 * @param now Monotonic time in milliseconds.
 * @param lastInput Time of the last accepted pointer command for this view.
 * @param schedule Arranges a wake-up after the given number of milliseconds.
 * @returns A cancellable wait for covered detail, or undefined for immediate work. */
export const createMvtDetailQueue = (
  now: () => number,
  lastInput: () => number,
  schedule: (resume: () => void, delay: number) => void
) => {
  const quiet = () => lastInput() + 80;
  const wait = createMvtQueue((flush) => {
    // One timer per batch. Continuous input must not starve the tiles that
    // stayed visible throughout a long drag.
    const limit = now() + 300;
    const remaining = () => Math.min(quiet(), limit) - now();
    const wake = () => {
      const delay = remaining();
      if (delay > 0) schedule(wake, delay);
      else flush();
    };
    schedule(wake, Math.max(0, remaining()));
  });
  return (
    signal: AbortSignal,
    priority: () => number,
    covered: () => boolean
  ) => (now() < quiet() && covered() ? wait(signal, priority) : undefined);
};

/** Share a frame's tile allowance across the source, including all attached views.
 * @param now Monotonic clock in milliseconds. @param next Schedule after the next view update.
 * @returns A selection notification and a checkpoint that allocates a promise only when yielding. */
export const createMvtBudget = (
  now: () => number,
  next: (resume: () => void) => void
) => {
  let movingUntil = -Infinity;
  let deadline: number | undefined;
  let wake: (() => void) | undefined;
  const wait = createMvtQueue((flush) => {
    wake = flush;
  });
  const available = () => {
    const time = now();
    if (deadline === undefined) {
      deadline = time + (time < movingUntil ? 5 : 12);
      next(() => {
        deadline = undefined;
        const action = wake;
        wake = undefined;
        action?.();
      });
    }
    return time < deadline;
  };
  const resume = async (signal: AbortSignal, priority: () => number) => {
    do {
      await wait(signal, priority);
      // Higher-priority continuations can have spent this frame already.
    } while (!available());
  };
  return {
    moved: () => {
      movingUntil = now() + 80;
    },
    checkpoint: (signal: AbortSignal, priority: () => number) => {
      signal.throwIfAborted();
      return available() ? undefined : resume(signal, priority);
    },
  };
};
