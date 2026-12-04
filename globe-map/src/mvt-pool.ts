// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { MvtAddress, MvtTileData } from './mvt-decoding.ts';
import type {
  MvtBuildingMode,
  MvtFallbackHeightMode,
  MvtTheme,
} from './mvt-types.ts';
import type { MvtCaption } from './mvt-cartography.ts';
import type { VectorTileSpace } from './vector-types.ts';

/** Source bytes and admitted physical layers for one display tile. */
export interface MvtRequest {
  /** Borrowed from the wire cache. Only a private copy is transferred. */
  readonly wire: Uint8Array;
  /** Physical tile address, before overzoom. */
  readonly address: MvtAddress;
  /** Names matching both metadata and display filtering. */
  readonly names: readonly string[];
  /** Omitted for the decode-only comparison. */
  readonly style?: {
    readonly view: MvtAddress;
    readonly theme: MvtTheme;
    readonly size: number;
    readonly fallback: number;
    readonly mode: MvtBuildingMode;
    readonly heightMode: MvtFallbackHeightMode;
  };
}

/** Physical columns for a painted layer. Metadata can be reopened from its retained wire block. */
export interface MvtColumns {
  /** Packed geographic vertex column and physical tile transform. */
  readonly part: {
    readonly group: string;
    readonly data: {
      readonly coordinates: Float64Array;
      readonly space: VectorTileSpace;
      readonly clipToTile: true;
      readonly edgeFlags?: undefined;
    };
  };
  /** Point membership in tile coordinates. */
  readonly tilePoints: Float64Array;
  /** Feature count, independent of metadata materialization. */
  readonly featureCount: number;
}

/** Transferable work product of the tile thread. */
export interface MvtResult {
  /** Decoded source layers in wire order. */
  readonly layers: Map<string, MvtTileData | MvtColumns>;
  /** Active decode time in milliseconds. */
  readonly decodeMs: number;
  /** Painted background when painting was requested. */
  readonly image?: ImageBitmap;
  /** Label candidates without callable paths. */
  readonly captions?: readonly MvtCaption[];
  /** Exterior ring indices in paint order for each pickable building layer. */
  readonly footprints?: Map<string, Uint32Array>;
  /** Active offscreen rendering duration in milliseconds. */
  readonly paintMs?: number;
  /** Worker clock at dispatch, relative to the common time origin. */
  readonly sent?: number;
}

interface Task {
  readonly id: number;
  readonly input: MvtRequest;
  readonly priority: () => number;
  readonly resolve: (result: MvtResult | undefined) => void;
  readonly cancel: () => void;
  readonly signal: AbortSignal;
}
interface Slot {
  readonly worker: Worker;
  current: Task | undefined;
}

/** Choose the per-source concurrency cap, leaving headroom for input and rendering.
 * @param requested Explicit limit, including zero for main-thread painting.
 * @param processors Logical processors available to the browser, if reported.
 * @returns The maximum number of workers to open on demand.
 * @throws RangeError if the limit is not an integer from zero to four. */
export const resolveMvtWorkerCount = (
  requested: number | undefined,
  processors: number | undefined
) => {
  const count = requested ?? ((processors ?? 0) >= 8 ? 4 : 2);
  if (![0, 1, 2, 3, 4].includes(count))
    throw new RangeError('Expected an integer from zero to four MVT workers.');
  return count;
};

/** A source owns at most one active tile per worker. Dispatch only when a slot
 * is free so obsolete queued tiles never copy wire bytes or enter the worker.
 * @param limit Maximum number of tile workers. @param create Creates an isolated tile worker.
 * @returns Request scheduling and shutdown. Undefined results select the main-thread fallback. */
export const createMvtPool = (limit: number, create: () => Worker) => {
  const slots: Slot[] = [];
  const waiting = new Set<Task>();
  let serial = 0,
    disabled = limit === 0;
  const finish = (job: Task, result: MvtResult | undefined) => {
    job.signal.removeEventListener('abort', job.cancel);
    if (job.signal.aborted) result?.image?.close();
    else job.resolve(result);
  };
  const dispose = () => {
    disabled = true;
    for (const slot of slots) {
      slot.worker.terminate();
      if (slot.current) finish(slot.current, undefined);
      slot.current = undefined;
    }
    slots.length = 0;
    for (const job of waiting) finish(job, undefined);
    waiting.clear();
  };
  const open = () => {
    const worker = create();
    const slot: Slot = { worker, current: undefined };
    slots.push(slot);
    worker.onerror = (event) => {
      event.preventDefault();
      dispose();
    };
    worker.onmessageerror = dispose;
    worker.onmessage = ({
      data,
    }: {
      data: { id: number; result?: MvtResult };
    }) => {
      const job = slot.current;
      if (!job || data.id !== job.id) {
        data.result?.image?.close();
        return;
      }
      slot.current = undefined;
      finish(job, data.result);
      pump();
    };
    return slot;
  };
  const pump = () => {
    try {
      while (waiting.size && !disabled) {
        const slot =
          slots.find((item) => !item.current) ??
          (slots.length < limit ? open() : undefined);
        if (!slot) return;
        let job: Task | undefined;
        for (const candidate of waiting)
          if (!job || candidate.priority() < job.priority()) job = candidate;
        waiting.delete(job!);
        slot.current = job!;
        const wire = job!.input.wire.slice();
        // For larger pools, prefer parallel rasterization over scheduling
        // several dense Canvas command buffers on the compositor's GPU queue.
        slot.worker.postMessage(
          { ...job!.input, wire, id: job!.id, preferReadback: limit > 2 },
          [wire.buffer]
        );
      }
    } catch {
      // A failed constructor or postMessage must free all pending native slots.
      dispose();
    }
  };
  const run = async (
    input: MvtRequest,
    signal: AbortSignal,
    priority: () => number
  ): Promise<MvtResult | undefined> => {
    signal.throwIfAborted();
    if (disabled) return;
    return await new Promise((resolve, reject) => {
      const cancel = () => {
        reject(signal.reason);
        if (waiting.delete(job)) return;
        const slot = slots.find((item) => item.current === job);
        try {
          slot?.worker.postMessage({ cancel: job.id });
        } catch {
          dispose();
        }
      };
      const job: Task = {
        id: ++serial,
        input,
        signal,
        priority,
        resolve,
        cancel,
      };
      signal.addEventListener('abort', cancel, { once: true });
      waiting.add(job);
      pump();
    });
  };
  return { run, dispose };
};
