// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { MvtAddress, MvtTileData } from './mvt-decoding.ts';

type TileJob = {
  readonly controller: AbortController;
  error?: Error;
  data?: MvtTileData;
};

/** Follows one physical layer's demand and admits newly decoded tiles in bounded frame batches.
 * @param read Shared cancellable tile reader. @param publish Atomically replaces the current visible geometry.
 * @param schedule Enqueues work on the next map frame. @param changed Publishes request state.
 * @param failed Reports a failure for a still-wanted tile. @returns Demand, retry and teardown controls. */
export const followMvtTiles = (
  read: (
    tile: MvtAddress,
    signal: AbortSignal
  ) => Promise<{ data: MvtTileData; dispose: () => void }>,
  publish: (tiles: ReadonlyMap<string, MvtTileData>) => void,
  schedule: (callback: () => void) => void,
  changed: () => void,
  failed: (error: Error) => void
) => {
  const jobs = new Map<string, TileJob>();
  const arrivals = new Map<string, TileJob>();
  const leases = new Map<string, () => void>();
  let resident = new Map<string, MvtTileData>(),
    closed = false;
  const releaseUnused = () => {
    for (const [key, dispose] of leases) {
      if (jobs.has(key) || resident.has(key)) continue;
      leases.delete(key);
      dispose();
    }
  };
  const fail = (key: string, job: TileJob, cause: unknown) => {
    if (closed || jobs.get(key) !== job) return;
    job.error = new Error(
      'MVT ' +
        key +
        ': ' +
        (cause instanceof Error ? cause.message : String(cause))
    );
    changed();
    if (!closed && jobs.get(key) === job) failed(job.error);
  };
  const flush = () => {
    if (closed) return;
    // Release obsolete native stores before allocating their replacements.
    const kept = new Map(resident);
    for (const key of kept.keys()) if (!jobs.has(key)) kept.delete(key);
    if (kept.size !== resident.size) {
      resident = kept;
      publish(kept);
      releaseUnused();
    }
    if (closed) return;
    const batch: [string, TileJob][] = [];
    let vertices = 0;
    for (const [key, job] of arrivals) {
      const data = job.data!;
      const count = data.part.data.coordinates.length / 3 + data.points.length;
      if (batch.length && vertices + count > 32_768) break;
      batch.push([key, job]);
      arrivals.delete(key);
      vertices += count;
    }
    if (arrivals.size) schedule(flush);
    const admit = (items: typeof batch): void => {
      if (closed || !items.length) return;
      const next = new Map(resident);
      for (const [key, job] of items)
        if (jobs.get(key) === job) next.set(key, job.data!);
      try {
        publish(next);
        if (!closed) resident = next;
      } catch (error) {
        // A malformed tile must not prevent an otherwise valid neighbour from drawing.
        if (items.length === 1) fail(items[0][0], items[0][1], error);
        else {
          const mid = Math.floor(items.length / 2);
          admit(items.slice(0, mid));
          admit(items.slice(mid));
        }
      }
    };
    admit(batch);
    if (!closed) changed();
  };
  const load = async (key: string, tile: MvtAddress, job: TileJob) => {
    try {
      const lease = await read(tile, job.controller.signal);
      if (jobs.get(key) !== job || closed) {
        lease.dispose();
        return;
      }
      leases.get(key)?.();
      leases.set(key, lease.dispose);
      job.data = lease.data;
      arrivals.set(key, job);
      schedule(flush);
    } catch (error) {
      fail(key, job, error);
    }
  };
  return {
    update: (tiles: readonly MvtAddress[]) => {
      if (closed) return;
      const wanted = new Map(
        tiles.map((tile) => [[tile.z, tile.x, tile.y].join('/'), tile] as const)
      );
      let dirty = false;
      for (const [key, job] of jobs) {
        if (wanted.has(key)) continue;
        jobs.delete(key);
        arrivals.delete(key);
        job.controller.abort();
        dirty = true;
      }
      for (const [key, tile] of wanted) {
        if (jobs.has(key)) continue;
        const job: TileJob = { controller: new AbortController() };
        jobs.set(key, job);
        if (!resident.has(key)) void load(key, tile, job);
        dirty = true;
      }
      if (dirty) {
        releaseUnused();
        if ([...resident.keys()].some((key) => !jobs.has(key))) schedule(flush);
        changed();
      }
    },
    pending: () => {
      for (const [key, job] of jobs)
        if (!job.error && !resident.has(key)) return true;
      return false;
    },
    error: () => {
      for (const job of jobs.values()) if (job.error) return job.error;
    },
    retry: () => {
      for (const [key, job] of jobs) if (job.error) jobs.delete(key);
      releaseUnused();
    },
    dispose: () => {
      closed = true;
      for (const job of jobs.values()) job.controller.abort();
      jobs.clear();
      arrivals.clear();
      resident.clear();
      releaseUnused();
    },
  };
};
