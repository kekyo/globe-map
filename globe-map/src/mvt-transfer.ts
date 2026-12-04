// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

type Reader = (url: string, signal: AbortSignal) => Promise<Uint8Array>;

/** Shares transfers between consumers and limits both concurrent reads and resident bytes.
 * @param fetchBytes Byte loader. @param concurrency Maximum active reads. @param entries Maximum cached tiles.
 * @param byteLimit Maximum retained bytes. @returns Abortable per-consumer byte reads. */
export const createMvtCache = (
  fetchBytes: Reader,
  concurrency: number,
  entries: number,
  byteLimit: number
) => {
  type Consumer = {
    resolve: (b: Uint8Array) => void;
    reject: (error: unknown) => void;
    detach: () => void;
  };
  type Job = {
    url: string;
    controller: AbortController;
    consumers: Set<Consumer>;
  };
  const cached = new Map<string, Uint8Array>(),
    jobs = new Map<string, Job>(),
    waiting = new Set<Job>();
  let size = 0,
    running = 0;
  const pump = () => {
    while (running < concurrency && waiting.size) {
      const job = waiting.values().next().value!;
      waiting.delete(job);
      running++;
      void run(job);
    }
  };
  const run = async (job: Job) => {
    try {
      const bytes = await fetchBytes(job.url, job.controller.signal);
      job.controller.signal.throwIfAborted();
      if (bytes.byteLength <= byteLimit) {
        cached.set(job.url, bytes);
        size += bytes.byteLength;
        while (cached.size > entries || size > byteLimit) {
          const [url, data] = cached.entries().next().value!;
          cached.delete(url);
          size -= data.byteLength;
        }
      }
      for (const c of job.consumers) c.resolve(bytes);
    } catch (error) {
      for (const c of job.consumers) c.reject(error);
    } finally {
      for (const c of job.consumers) c.detach();
      if (jobs.get(job.url) === job) jobs.delete(job.url);
      running--;
      pump();
    }
  };
  return {
    clear: (): void => {
      cached.clear();
      size = 0;
    },
    read: async (url: string, signal: AbortSignal): Promise<Uint8Array> => {
      signal.throwIfAborted();
      const hit = cached.get(url);
      if (hit) {
        cached.delete(url);
        cached.set(url, hit);
        return hit;
      }
      let job = jobs.get(url);
      if (!job) {
        job = { url, controller: new AbortController(), consumers: new Set() };
        jobs.set(url, job);
        waiting.add(job);
      }
      const owner = job;
      return await new Promise((resolve, reject) => {
        const cancel = () => {
          owner.consumers.delete(consumer);
          reject(signal.reason);
          if (!owner.consumers.size) {
            jobs.delete(url);
            waiting.delete(owner);
            owner.controller.abort();
          }
        };
        const consumer = {
          resolve,
          reject,
          detach: () => signal.removeEventListener('abort', cancel),
        };
        owner.consumers.add(consumer);
        signal.addEventListener('abort', cancel, { once: true });
        pump();
      });
    },
  };
};

/** Reads a binary HTTP body with a bound on the decompressed bytes.
 * @param response Successful response. @param signal Request lifetime.
 * @param limit Maximum byte count. @param kind Input name used in diagnostics.
 * @returns Complete bytes, after checking the declared and streamed sizes. */
export const readHttpBytes = async (
  response: Response,
  signal: AbortSignal,
  limit: number,
  kind: string
): Promise<Uint8Array> => {
  const declared = response.headers.get('content-length');
  if (declared !== null && Number(declared) > limit) {
    await response.body?.cancel();
    throw new RangeError(`${kind} HTTP input exceeds ${limit / 1048576} MiB.`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new RangeError(`Empty ${kind.toLowerCase()} response.`);
  const cancel = async (): Promise<void> => {
    try {
      await reader.cancel();
    } catch {
      /* Abort must also release a stalled host stream. */
    }
  };
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let length = 0,
    complete = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await reader.read();
      signal.throwIfAborted();
      if (next.done) {
        complete = true;
        break;
      }
      length += next.value.byteLength;
      if (length > limit)
        throw new RangeError(
          `${kind} HTTP input exceeds ${limit / 1048576} MiB.`
        );
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    signal.removeEventListener('abort', cancel);
    try {
      if (!complete) await reader.cancel();
    } catch {
      /* Preserve the decoding/transport error. */
    }
    reader.releaseLock();
  }
};

/** Fetches one bounded response using the browser HTTP cache.
 * @param url Resolved request address. @param signal Consumer lifetime. @param kind Response representation.
 * @returns Bytes after browser content decoding; HTTP 204 is an empty MVT. */
export const fetchMvtBytes = async (
  url: string,
  signal: AbortSignal,
  kind: 'MVT' | 'TileJSON'
) => {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(kind + ' HTTP ' + response.status);
  }
  const bytes =
    response.status === 204 && kind === 'MVT'
      ? new Uint8Array()
      : await readHttpBytes(
          response,
          signal,
          (kind === 'MVT' ? 8 : 2) * 1024 * 1024,
          kind
        );
  return { bytes, url: response.url || url };
};
