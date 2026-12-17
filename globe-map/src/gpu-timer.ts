// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Injected browser scheduling for deterministic, nonblocking timer tests. */
export interface GpuTiming {
  /** Monotonic milliseconds. */
  readonly now: () => number;
  /** Yields to a later animation callback without scheduling map rendering. */
  readonly nextFrame: () => Promise<void>;
  /** Schedules a deadline independently of RAF and returns its cancellation. */
  readonly scheduleTimeout: (callback: () => void, ms: number) => () => void;
}

/** Completed query outcome; failed or unavailable measurements never become zero. */
export interface GpuSample {
  /** Caller-supplied frame start, in page-clock milliseconds. */
  readonly at: number;
  /** Full GL interval milliseconds, present only for a valid result. */
  readonly ms: number | null;
  /** Explicit completion or failure classification. */
  readonly status:
    | 'ready'
    | 'disjoint'
    | 'timeout'
    | 'allocation-failed'
    | 'cancelled'
    | 'error'
    | 'unsupported';
  /** Failure detail, or null when no exception occurred. */
  readonly error: string | null;
}

/** Creates an opt-in timer for a dedicated GPU measurement pass.
 * @param gl Application WebGL2 context with no other active elapsed query.
 * @param timing Page clock, RAF yield and independently scheduled timeout.
 * @param timeoutMs Positive finite timeout for each drain.
 * @returns Frame query ownership and asynchronous result collection.
 * @remarks Elapsed queries cover the full interval between GL command completion,
 * including possible CPU submission gaps; this is not shader busy time or presentation.
 * Query collection never calls finish/readPixels or requests map rendering.
 * https://registry.khronos.org/OpenGL/extensions/EXT/EXT_disjoint_timer_query.txt
 */
export const createGpuTimer = (
  gl: WebGL2RenderingContext,
  timing: GpuTiming,
  timeoutMs: number
) => {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new RangeError('GPU timer timeout must be positive and finite.');
  const extension = gl.getExtension('EXT_disjoint_timer_query_webgl2') as {
    TIME_ELAPSED_EXT: number;
    GPU_DISJOINT_EXT: number;
  } | null;
  interface Pending {
    readonly at: number;
    query: WebGLQuery | null;
    sample: GpuSample | null;
  }
  const pending: Pending[] = [];
  // A deletion exception must not lose a handle when its error sample is consumed.
  const owned = new Set<Pending>();
  let active: Pending | undefined;
  let disposed = false,
    draining = false;
  let interrupt: (() => void) | undefined;
  const detail = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);
  const finish = (
    item: Pending,
    status: GpuSample['status'],
    ms: number | null,
    error: string | null
  ): void => {
    // Retain the handle until deletion succeeds, so exception cleanup retries it.
    if (item.query) {
      gl.deleteQuery(item.query);
      item.query = null;
      owned.delete(item);
    }
    item.sample = { at: item.at, ms, status, error };
  };
  const abort = (error: unknown): void => {
    const message = detail(error);
    if (active) {
      active = undefined;
      try {
        gl.endQuery(extension!.TIME_ELAPSED_EXT);
      } catch {
        /* Continue releasing all handles. */
      }
    }
    for (const item of pending) {
      if (item.sample) continue;
      try {
        finish(item, 'error', null, message);
      } catch (releaseError) {
        // WebGL deletion is normally nonthrowing; still attempt every other handle.
        item.sample = {
          at: item.at,
          ms: null,
          status: 'error',
          error: `${message}; ${detail(releaseError)}`,
        };
      }
    }
  };
  const end = (): void => {
    if (!active) return;
    try {
      gl.endQuery(extension!.TIME_ELAPSED_EXT);
      active = undefined;
    } catch (error) {
      abort(error);
    }
  };
  const cancel = (status: 'cancelled' | 'timeout'): void => {
    end();
    try {
      for (const item of pending)
        if (!item.sample) finish(item, status, null, null);
    } catch (error) {
      abort(error);
    }
  };
  const collect = (): void => {
    const outstanding = [...owned].filter((item) => !item.sample);
    if (!outstanding.length) return;
    const disjoint = Boolean(gl.getParameter(extension!.GPU_DISJOINT_EXT));
    for (const item of outstanding) {
      if (disjoint) finish(item, 'disjoint', null, null);
      else if (gl.getQueryParameter(item.query!, gl.QUERY_RESULT_AVAILABLE)) {
        const ns: unknown = gl.getQueryParameter(item.query!, gl.QUERY_RESULT);
        if (typeof ns !== 'number' || !Number.isFinite(ns) || ns < 0)
          throw new Error('Invalid GPU query duration.');
        finish(item, 'ready', ns / 1_000_000, null);
      }
    }
  };
  return {
    /** Whether the WebGL timer extension is available on this context. */
    supported: extension !== null,
    /** Begins a frame interval; a preceding unfinished frame becomes cancelled.
     * @param at Caller-supplied page-clock frame start.
     * @remarks Throws after disposal or during a drain; GL failures become error samples.
     */
    begin: (at: number): void => {
      if (disposed) throw new Error('GPU timer is disposed.');
      if (draining) throw new Error('GPU timer is draining.');
      try {
        if (active) {
          const previous = active;
          end();
          if (!previous.sample) finish(previous, 'cancelled', null, null);
        }
        const item: Pending = { at, query: null, sample: null };
        pending.push(item);
        if (!extension) {
          finish(item, 'unsupported', null, null);
          return;
        }
        item.query = gl.createQuery();
        if (!item.query) {
          finish(item, 'allocation-failed', null, null);
          return;
        }
        owned.add(item);
        active = item;
        gl.beginQuery(extension.TIME_ELAPSED_EXT, item.query);
      } catch (error) {
        abort(error);
      }
    },
    /** Releases completed queries between frames without blocking submission. */
    poll: (): void => {
      if (active || disposed || draining || !owned.size) return;
      try {
        collect();
      } catch (error) {
        abort(error);
      }
    },
    /** Ends the active frame interval without waiting for its result. */
    end,
    /** Ends any active frame and asynchronously consumes results since the previous drain.
     * @returns Detached samples in frame-start order; successive empty drains return [].
     * @remarks RAF yields do not request map rendering. A separate deadline also wakes
     * a suspended RAF. Disposal wakes this operation with cancelled samples. Concurrent
     * drains reject; no new frames may begin until this drain returns.
     */
    drain: async (): Promise<readonly GpuSample[]> => {
      if (draining) throw new Error('GPU timer is already draining.');
      draining = true;
      let unschedule: (() => void) | undefined;
      try {
        end();
        if (pending.some((item) => !item.sample)) {
          const deadline = timing.now() + timeoutMs;
          let expired = false;
          const wake = new Promise<void>((resolve) => {
            interrupt = resolve;
          });
          unschedule = timing.scheduleTimeout(() => {
            expired = true;
            interrupt?.();
          }, timeoutMs);
          while (pending.some((item) => !item.sample)) {
            if (disposed) {
              cancel('cancelled');
              break;
            }
            if (expired || timing.now() >= deadline) {
              cancel('timeout');
              break;
            }
            collect();
            if (pending.some((item) => !item.sample))
              await Promise.race([timing.nextFrame(), wake]);
          }
        }
      } catch (error) {
        abort(error);
      } finally {
        try {
          unschedule?.();
        } catch (error) {
          abort(error);
        }
        interrupt = undefined;
        draining = false;
      }
      return pending.splice(0).map((item) => ({ ...item.sample! }));
    },
    /** Cancels all owned queries and wakes a drain; later drains can consume cancellation.
     * @remarks Repeated disposal is harmless. If GL deletion itself throws, the error
     * sample records failure and the handle remains owned for a later disposal retry.
     * It does not dispose the GL context.
     */
    dispose: (): void => {
      disposed = true;
      cancel('cancelled');
      for (const item of owned) {
        try {
          finish(
            item,
            item.sample?.status ?? 'cancelled',
            null,
            item.sample?.error ?? null
          );
        } catch (error) {
          item.sample = {
            at: item.at,
            ms: null,
            status: 'error',
            error: detail(error),
          };
        }
      }
      interrupt?.();
    },
  };
};
