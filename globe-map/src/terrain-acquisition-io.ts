// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  HeightGridAcquisition,
  HeightGridSamples,
} from './height-grid-factory-types.ts';
import type { TerrainTileRequest } from './terrain-types.ts';

/** One failed resource operation, distinct from a provider's captured Error text. */
export interface ElevationAcquisitionIOFault {
  /** Original thrown value, including undefined. */ readonly error: unknown;
}

/** Browser resources for one native acquisition owner, without a duplicate tile cache. */
export interface ElevationAcquisitionIO {
  /** Retries pending reports, drains commands and reserves available IO slots.
   * @throws The first resource/native failure, or Error after disposal or during reentry.
   * @remarks A failed pass does not retry itself. Calling sync explicitly clears
   * the fault barrier; asynchronous completions retain results while it is set. */
  readonly sync: () => void;
  /** @param id Native Error resource ID. @returns Captured text, including an empty
   * string, or null after acknowledgement releases the native Error reference. */
  readonly error: (id: number) => string | null;
  /** @returns The first failure since the latest explicit sync, or null. A boxed
   * error distinguishes a thrown undefined from the absence of a failure.
   * Notification errors do not replace an earlier resource/report failure. */
  readonly fault: () => ElevationAcquisitionIOFault | null;
  /** Closes native ownership, aborts IO and releases pending Samples, idempotently.
   * @remarks Late loader results are disposed without further native reporting. */
  readonly dispose: () => void;
}

type Pending =
  | { kind: 'success'; samples: HeightGridSamples }
  | { kind: 'missing' }
  | { kind: 'failure'; reason: unknown }
  | { kind: 'settle' };

interface Resource {
  readonly id: number;
  readonly controller: AbortController;
  flight: boolean;
  invoked: boolean;
  settled: boolean;
  pending: Pending | null;
  error: string | null;
  errorRetained: boolean;
}

/** Connects native acquisition commands to independently owned loader results.
 * @param owner Native acquisition whose ownership transfers when this function returns.
 * @param load Loader returning normalized Samples, or null for provider 404/204.
 * A nonnull result transfers its lease; all-NoData results must still be Samples.
 * @param changed Notification after an asynchronous completion; inspect owner and fault.
 * @returns IO resources owning the acquisition until disposal.
 * @remarks The caller may update demand, retry and prepare Tiles but must leave
 * command acknowledgements and result reporting to this adapter. sync does not
 * invoke changed. Callback failures are captured without a second notification. */
export const createElevationAcquisitionIO = (
  owner: HeightGridAcquisition,
  load: (
    tile: TerrainTileRequest,
    signal: AbortSignal
  ) => Promise<HeightGridSamples | null>,
  changed: () => void
): ElevationAcquisitionIO => {
  const resources = new Map<number, Resource>();
  let disposed = false,
    busy = false;
  let fault: ElevationAcquisitionIOFault | null = null;
  const active = () => {
    if (disposed) throw new Error('Elevation acquisition IO is disposed.');
  };
  const remember = (error: unknown) => {
    fault ??= { error };
  };
  const forget = (entry: Resource) => {
    if (
      entry.settled &&
      !entry.flight &&
      !entry.pending &&
      !entry.errorRetained
    )
      resources.delete(entry.id);
  };
  const releasePending = (entry: Resource) => {
    const pending = entry.pending;
    entry.pending = { kind: 'settle' };
    if (pending?.kind === 'success') pending.samples.release();
  };
  const flush = (entry: Resource) => {
    active();
    if (entry.controller.signal.aborted) releasePending(entry);
    const pending = entry.pending;
    if (!pending) return;
    // A rejected report remains a resource operation failure. It must never be
    // caught by the loader's provider-error handler or consume the input lease.
    if (pending.kind === 'success') {
      owner.success(entry.id, pending.samples);
      releasePending(entry);
    } else if (pending.kind === 'missing') {
      owner.missing(entry.id);
      entry.pending = { kind: 'settle' };
    } else if (pending.kind === 'failure') {
      if (entry.error === null)
        entry.error =
          pending.reason instanceof Error
            ? String(pending.reason.message)
            : String(pending.reason);
      const status = owner.failure(entry.id, entry.error.length > 0);
      entry.errorRetained = status !== 2;
      if (!entry.errorRetained) entry.error = null;
      entry.pending = { kind: 'settle' };
    }
    active();
    owner.settle(entry.id);
    entry.pending = null;
    entry.settled = true;
    forget(entry);
  };
  const notify = () => {
    if (disposed) return;
    try {
      changed();
    } catch (error) {
      remember(error);
    }
  };
  const run = async (entry: Resource, tile: TerrainTileRequest) => {
    if (disposed || entry.settled || !entry.flight) return;
    entry.invoked = true;
    // Only transport/decode errors become native failure responses.
    let pending: Pending = { kind: 'settle' };
    if (!entry.controller.signal.aborted) {
      try {
        const samples = await load(tile, entry.controller.signal);
        pending =
          samples === null ? { kind: 'missing' } : { kind: 'success', samples };
      } catch (reason) {
        pending = { kind: 'failure', reason };
      }
    }
    entry.flight = false;
    entry.pending = pending;
    try {
      if (disposed) releasePending(entry);
      else if (!fault) progress();
    } catch (error) {
      remember(error);
    }
    notify();
  };
  const start = (id: number, tile: TerrainTileRequest) => {
    if (resources.has(id))
      throw new Error('Duplicate elevation acquisition START resource.');
    const entry: Resource = {
      id,
      controller: new AbortController(),
      flight: false,
      invoked: false,
      settled: false,
      pending: null,
      error: null,
      errorRetained: false,
    };
    let status: 0 | 1 | 2;
    try {
      // Registration can fail before or after insertion; native START stays
      // unacknowledged until the complete JS resource is visible.
      resources.set(id, entry);
      active();
      status = owner.start(id);
    } catch (error) {
      resources.delete(id);
      entry.controller.abort();
      throw error;
    }
    if (status !== 0) {
      if (status === 1) {
        entry.pending = { kind: 'settle' };
        throw new Error(
          'Elevation acquisition START was already acknowledged.'
        );
      }
      resources.delete(id);
      entry.controller.abort();
      return;
    }
    entry.flight = true;
    try {
      active();
      queueMicrotask(async () => {
        await run(entry, tile);
      });
    } catch (error) {
      // If a host queue invoked the callback before throwing, its loader still
      // owns the slot until it finishes. Never issue a duplicate loader.
      try {
        entry.controller.abort();
        if (!entry.invoked) {
          entry.flight = false;
          entry.pending = { kind: 'settle' };
          if (!disposed) flush(entry);
        }
      } catch {
        /* Preserve the first failure and the retryable resource. */
      }
      throw error;
    }
  };
  const drain = () => {
    for (;;) {
      active();
      const command = owner.command();
      if (!command) return;
      if (command.operation === 'start') start(command.id, command.tile);
      else {
        const entry = resources.get(command.id);
        owner.ack(command.operation, command.id);
        active();
        if (entry) {
          if (command.operation === 'abort') entry.controller.abort();
          else {
            entry.error = null;
            entry.errorRetained = false;
            forget(entry);
          }
        }
      }
    }
  };
  const progress = () => {
    active();
    if (busy) throw new Error('Elevation acquisition IO is busy.');
    busy = true;
    try {
      // Apply cancellation before reporting retained results, then reserve only
      // once. A failed queue/report cannot cause a self-retrying pump loop.
      drain();
      for (const entry of resources.values())
        if (entry.pending && !entry.flight) flush(entry);
      active();
      owner.pump();
      drain();
    } finally {
      busy = false;
    }
  };
  return {
    sync: () => {
      active();
      if (busy) throw new Error('Elevation acquisition IO is busy.');
      fault = null;
      try {
        progress();
      } catch (error) {
        remember(error);
        throw error;
      }
    },
    error: (id) => resources.get(id)?.error ?? null,
    fault: () => fault,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      let failure: ElevationAcquisitionIOFault | null = null;
      try {
        owner.release();
      } catch (error) {
        failure = { error };
      }
      for (const entry of resources.values()) {
        try {
          entry.controller.abort();
        } catch (error) {
          failure ??= { error };
        }
        try {
          releasePending(entry);
        } catch (error) {
          failure ??= { error };
        }
        entry.error = null;
      }
      resources.clear();
      if (failure) {
        remember(failure.error);
        throw failure.error;
      }
    },
  };
};
