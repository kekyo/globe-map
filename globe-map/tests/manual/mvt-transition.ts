// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobeMap } from '../../src/types.ts';
import type { MvtSource } from '../../src/mvt-types.ts';
import type { RasterFade, TileImage } from '../../src/raster-fade.ts';

declare global {
  interface Window {
    /** Diagnostic measurements injected by the manual replay server. */
    __mvtWorkerStats?: {
      decodeMs: number;
      paintMs: number;
      queueMs: number;
      startMs: number;
      transferMs: number;
      bytes: number;
      columns: number;
      image: boolean;
      heap: number;
    }[];
  }
}

interface TransitionFrame {
  readonly inputCount?: number;
  readonly ms: number;
  readonly moved: boolean;
  readonly target: boolean;
  readonly tiles: string[];
  // Cumulative synchronous tile work at the time of submission, in milliseconds.
  readonly decode: number;
  readonly paint: number;
}

interface GestureRun {
  readonly issued: number[];
  readonly inputs: { stamp: number; received: number }[];
  readonly returnMs: number;
  readonly returnFrame: number;
  readonly warmMs: number;
  readonly warmFrame: number;
  readonly warmRequests: number;
}

/** Associate inputs with the first changed camera frame submitted after delivery.
 * @param run Browser event timestamps and the return to the starting view.
 * @param frames Camera submissions. @param feedback Chromium presentation feedback.
 * @returns Per-event latency samples and counts of merged and unobserved updates. */
export const summarizeMvtInputs = (
  run: GestureRun,
  frames: readonly Pick<TransitionFrame, 'ms' | 'inputCount'>[],
  feedback: readonly { frame: number; presentedMs: number | null }[]
) => {
  const times = new Map(feedback.map((f) => [f.frame, f.presentedMs]));
  const elapsed = (frame: number, start: number) => {
    const t = times.get(frame);
    return t == null ? null : t - start;
  };
  const used = new Set<number>();
  const inputToSubmission: number[] = [],
    inputToPresentation: number[] = [];
  for (const [i, sample] of run.inputs.entries()) {
    const frame = frames.findIndex(
      (row, n) => n < run.returnFrame && (row.inputCount ?? 0) > i
    );
    if (frame < 0) continue;
    used.add(frame);
    inputToSubmission.push(frames[frame].ms - sample.stamp);
    const shown = elapsed(frame, sample.stamp);
    if (shown !== null) inputToPresentation.push(shown);
  }
  return {
    issued: run.issued.length,
    received: run.inputs.length,
    merged: inputToSubmission.length - used.size,
    missing: run.inputs.length - inputToPresentation.length,
    inputToHandler: run.inputs.map((v) => v.received - v.stamp),
    inputToSubmission,
    inputToPresentation,
    returnPresentedMs: elapsed(run.returnFrame, run.returnMs),
    warmPresentedMs: elapsed(run.warmFrame, run.warmMs),
    warmRequests: run.warmRequests,
  };
};

interface TileEvent {
  readonly tile: string;
  readonly stage: 'start' | 'cancel' | 'decode' | 'paint' | 'upload';
  readonly ms: number;
  readonly duration: number;
}

/** Distinguish completed but unused images from work performed after cancellation.
 * @param input Addresses captured in this transition. @param events Timed phases.
 * @returns New unused addresses, their CPU cost and cancellation statistics. */
export const summarizeTileWork = (
  input: Pick<
    Awaited<ReturnType<typeof measureMvtTransition>>,
    'initial' | 'requests' | 'frames' | 'ready'
  >,
  events: readonly TileEvent[]
) => {
  const drawn = new Set(input.frames.flatMap((frame) => frame.tiles));
  const fresh = new Set(
    input.requests.filter((key) => !input.initial.includes(key))
  );
  const unused = [
    ...new Set(
      input.ready
        .map((row) => row.tile)
        .filter((key) => fresh.has(key) && !drawn.has(key))
    ),
  ];
  const isParent = (key: string) => {
    const [z, x, y] = key.split('/').map(Number);
    return input.frames.at(-1)!.tiles.some((child) => {
      const [level, u, v] = child.split('/').map(Number);
      return level === z + 1 && u >> 1 === x && v >> 1 === y;
    });
  };
  let unusedMs = 0,
    obsoleteMs = 0,
    uploadMs = 0;
  const cancellations = events.filter((row) => row.stage === 'cancel');
  for (const row of events) {
    if (row.stage === 'upload') uploadMs += row.duration;
    if (!row.duration) continue;
    if (unused.includes(row.tile)) unusedMs += row.duration;
    for (const stop of cancellations) {
      if (stop.tile !== row.tile || row.ms + row.duration <= stop.ms) continue;
      const next = events.find(
        (e) => e.tile === row.tile && e.stage === 'start' && e.ms > stop.ms
      );
      obsoleteMs += Math.max(
        0,
        Math.min(next?.ms ?? Infinity, row.ms + row.duration) -
          Math.max(row.ms, stop.ms)
      );
    }
  }
  return {
    unused,
    unusedParents: unused.filter(isParent).length,
    unusedMs,
    cancelled: cancellations.length,
    obsoleteMs,
    uploadMs,
  };
};

/** Moves into new tiles after the starting viewport has settled.
 * @param globe Fresh city map at the starting position.
 * @param source Its only tile source.
 * @param requests Physical XYZ requests, including the initial load.
 * @param motion Camera axis to change.
 * @param follow Issues the last tenth of the movement while earlier requests are still pending.
 * @param prefix Unique origin for Chromium presentation feedback.
 * @param wait Installs error and completion handlers before issuing the command.
 * @param gestures Send continuous browser input through the real map controls.
 * @returns Submissions, contributing tile addresses and the time of the final idle event.
 * @remarks Sent by value to the browser. Keep runtime dependencies inside this function. */
export const measureMvtTransition = async (
  globe: GlobeMap,
  source: MvtSource,
  requests: string[],
  motion: 'zoomOut' | 'pan' | 'rotate',
  follow: boolean,
  prefix: string,
  wait: (event: 'idle', action: () => void) => Promise<void>,
  gestures: boolean
) => {
  const check = () => {
    const state = source.getState();
    if (state.loading || state.error || !state.dataCount)
      throw new Error('Expected a settled MVT viewport.');
  };
  const drain = async () => {
    for (let i = 0; i < 3; i++)
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
  };
  // Let the compositor process the settled frame before changing the camera.
  await drain();
  check();
  const from = globe.getView();
  const axis =
    motion === 'zoomOut' ? 'z' : motion === 'pan' ? 'lng' : 'bearing';
  const destination =
    axis === 'z' ? from.z * 4 : axis === 'lng' ? from.lng + 0.08 : 90;
  const initial = requests.slice();
  const startup = window.__mvtWorkerStats?.splice(0) ?? [];
  const firstTarget = follow
    ? from[axis] + (destination - from[axis]) * 0.9
    : destination;
  const command: { followMs: number | null } = { followMs: null };
  const frames: TransitionFrame[] = [];
  const inputs: GestureRun['inputs'] = [];
  let previous = from[axis],
    applied = 0;
  const work = { decode: 0, paint: 0, bytes: 0 };
  const ready: { tile: string; ms: number }[] = [];
  const events: TileEvent[] = [];
  const phases: { name: string; ms: number }[] = [];
  const images = new WeakMap<ImageBitmap, Address>();
  type Address = Pick<TileImage, 'z' | 'x' | 'y'>;
  const address = ({ z, x, y }: Address) => [z, x, y].join('/');
  const parents = new Map<string, string>();
  const drawn = new Set<string>();
  const draw = (tile: Address) => {
    const key = address(tile);
    drawn.add(parents.get(key) ?? key);
  };
  const observer = {
    images,
    phase: (name: string) =>
      phases.push({ name, ms: performance.now() - start }),
    begin: (tile: Address, signal: AbortSignal) => {
      const key = address(tile);
      events.push({
        tile: key,
        stage: 'start',
        ms: performance.now() - start,
        duration: 0,
      });
      signal.addEventListener(
        'abort',
        () => {
          events.push({
            tile: key,
            stage: 'cancel',
            ms: performance.now() - start,
            duration: 0,
          });
        },
        { once: true }
      );
    },
    received: (bytes: number) => {
      work.bytes += bytes;
    },
    // Only include synchronous work. Bitmap creation can overlap other tiles.
    work: (
      stage: 'decode' | 'paint' | 'upload',
      began: number,
      tile: Address | undefined
    ) => {
      const duration = performance.now() - began;
      if (stage !== 'upload') work[stage] += duration;
      if (tile)
        events.push({
          tile: address(tile),
          stage,
          ms: began - start,
          duration,
        });
    },
    ready: (tile: Address, parent: Address) => {
      // An overzoomed display tile can use a coarser physical source tile.
      parents.set(address(tile), address(parent));
      ready.push({ tile: address(parent), ms: performance.now() - start });
    },
    draw: (
      desired: ReadonlyMap<string, { image: TileImage }>,
      fade: RasterFade | undefined,
      time: number
    ) => {
      if (fade) {
        for (const region of fade.cells.values()) {
          // A scheduled destination with zero opacity is not yet visible.
          if (time > region.start) draw(region.to);
          if (region.from) draw(region.from);
        }
      } else {
        for (const leaf of desired.values()) draw(leaf.image);
      }
    },
  };
  const browser = window as Window & { __mvtTransition?: typeof observer };
  browser.__mvtTransition = observer;
  const stop = globe.on('render', (pose) => {
    const ms = performance.mark(prefix + '.' + frames.length).startTime - start;
    if (pose[axis] !== previous) applied = inputs.length;
    previous = pose[axis];
    frames.push({
      ...(gestures && { inputCount: applied }),
      ms,
      moved: pose[axis] !== from[axis],
      target: Math.abs(pose[axis] - destination) < 1e-8,
      tiles: [...drawn],
      decode: work.decode,
      paint: work.paint,
    });
    drawn.clear();
    // Dispatch at a known frame boundary, before the next batch of tile work.
    if (
      follow &&
      command.followMs === null &&
      pose[axis] !== from[axis] &&
      requests.length > initial.length &&
      source.getState().loading
    ) {
      command.followMs = performance.now() - start;
      globe.setView({ [axis]: destination });
    }
  });
  const start = performance.mark(prefix).startTime;
  try {
    let gesture: GestureRun | undefined;
    if (gestures) {
      const module = '/src/controls.ts';
      const { attachPointerControls } = (await import(
        module
      )) as typeof import('../../src/controls.ts');
      const canvas = document.querySelector('canvas')!;
      const receive = (e: Event) => {
        if (e.type === 'pointermove' && !(e as PointerEvent).buttons) return;
        inputs.push({
          stamp: e.timeStamp - start,
          received: performance.now() - start,
        });
      };
      canvas.addEventListener('pointermove', receive, true);
      canvas.addEventListener('wheel', receive, true);
      const controls = attachPointerControls(globe, canvas);
      let issued: number[];
      try {
        const response = await fetch('/mvt-replay/gesture/' + motion);
        if (!response.ok) throw new Error('Input dispatch failed');
        issued = ((await response.json()) as number[]).map(
          (time) => time - performance.timeOrigin - start
        );
        await wait('idle', () => globe.resize());
      } finally {
        controls.release();
        canvas.removeEventListener('pointermove', receive, true);
        canvas.removeEventListener('wheel', receive, true);
      }
      if (!inputs.length || !applied || requests.length === initial.length)
        throw new Error('Gesture did not move into new tiles.');
      const returnFrame = frames.length,
        returnMs = performance.now() - start;
      await wait('idle', () => globe.setView(from));
      check();
      if (Math.abs(globe.getView()[axis] - from[axis]) > 1e-7)
        throw new Error('Camera did not return.');
      const before = requests.length,
        warmFrame = frames.length,
        warmMs = performance.now() - start;
      await wait('idle', () => globe.setView({ bearing: from.bearing + 0.05 }));
      gesture = {
        issued,
        inputs,
        returnMs,
        returnFrame,
        warmMs,
        warmFrame,
        warmRequests: requests.length - before,
      };
    } else await wait('idle', () => globe.setView({ [axis]: firstTarget }));
    const idleMs = performance.now() - start;
    check();
    if (follow && command.followMs === null)
      throw new Error(
        'No opportunity for another command during tile loading.'
      );
    return {
      motion,
      gesture,
      from,
      to: globe.getView(),
      initial,
      followMs: command.followMs,
      work,
      events,
      phases,
      workers: window.__mvtWorkerStats?.splice(0) ?? [],
      startup,
      requests: requests.slice(initial.length),
      ready,
      frames,
      idleMs,
    };
  } finally {
    stop();
    delete browser.__mvtTransition;
    await drain();
  }
};

/** Separates first camera response, newly drawn imagery and completion.
 * @param input Observations relative to one camera command.
 * @param feedback Chromium presentation timestamps on the same clock.
 * @returns Times in milliseconds. Missing compositor feedback remains null.
 * @throws If the motion failed to reach its destination or only used cached imagery. */
export const summarizeMvtTransition = (
  input: Pick<
    Awaited<ReturnType<typeof measureMvtTransition>>,
    'initial' | 'requests' | 'frames' | 'idleMs' | 'ready' | 'followMs'
  >,
  feedback: readonly { frame: number; presentedMs: number | null }[]
) => {
  const { frames, idleMs } = input;
  const final = frames.at(-1);
  if (!final?.target || !final.moved)
    throw new Error('MVT transition did not reach its destination.');
  const initial = new Set(input.initial);
  const fresh = new Set(input.requests.filter((tile) => !initial.has(tile)));
  const visible = new Set(final.tiles.filter((tile) => fresh.has(tile)));
  if (!visible.size)
    throw new Error('No new tile contributed to the settled viewport.');
  const completed = new Map(
    input.ready
      .filter(({ tile }) => visible.has(tile))
      .map(({ tile, ms }) => [tile, ms])
  );
  if (completed.size !== visible.size)
    throw new Error('Missing paint for a new tile.');
  const first = (test: (frame: TransitionFrame) => boolean) =>
    frames.find(test)!.ms;
  const presented = (test: (frame: TransitionFrame) => boolean) =>
    feedback.find(
      (row) =>
        row.presentedMs !== null && frames[row.frame] && test(frames[row.frame])
    )?.presentedMs ?? null;
  const moved = (frame: TransitionFrame) => frame.moved;
  const arrived = (frame: TransitionFrame) => frame.target;
  const contributes = (frame: TransitionFrame) =>
    frame.tiles.some((tile) => visible.has(tile));
  const all = (frame: TransitionFrame) =>
    frame.target && final.tiles.every((tile) => frame.tiles.includes(tile));
  const targetPresentedMs = presented(arrived);
  // Compare the same pair of submissions for both stages. The compositor
  // can present multiple submitted frames at one timestamp.
  let longest: { ms: number; decode: number; paint: number } | undefined;
  for (let i = 1; i < frames.length; i++) {
    const before = frames[i - 1],
      after = frames[i];
    const ms = after.ms - before.ms;
    if (!longest || ms > longest.ms)
      longest = {
        ms,
        decode: after.decode - before.decode,
        paint: after.paint - before.paint,
      };
  }
  // The longest display stall can be between two quick submissions. Measure
  // the change in submission-to-display delay for that exact pair. Do not
  // bridge a missing timestamp or substitute the longest submission gap.
  let stall: { ms: number; submission: number } | undefined;
  if (feedback.length === frames.length) {
    let previous: number | undefined;
    for (const [i, { frame, presentedMs }] of feedback.entries()) {
      if (frame !== i || presentedMs === null) {
        stall = undefined;
        break;
      }
      if (previous !== undefined) {
        const ms = presentedMs - previous;
        if (!stall || ms > stall.ms)
          stall = { ms, submission: frames[i].ms - frames[i - 1].ms };
      }
      previous = presentedMs;
    }
  }
  return {
    newRequests: fresh.size,
    newVisible: visible.size,
    firstMoveMs: first(moved),
    firstMovePresentedMs: presented(moved),
    targetMs: first(arrived),
    targetPresentedMs,
    followPresentedMs:
      input.followMs === null || targetPresentedMs === null
        ? null
        : targetPresentedMs - input.followMs,
    firstNewTileMs: first(contributes),
    firstNewTilePresentedMs: presented(contributes),
    lastNewTileReadyMs: Math.max(...completed.values()),
    allTilesPresentedMs: presented(all),
    maxFrameGapMs: longest?.ms ?? null,
    maxFrameGapDecodeMs: longest?.decode ?? null,
    maxFrameGapPaintMs: longest?.paint ?? null,
    maxPresentedGapMs: stall?.ms ?? null,
    maxPresentedGapSubmissionMs: stall?.submission ?? null,
    maxPresentedGapDelayChangeMs: stall ? stall.ms - stall.submission : null,
    idleMs,
    settledPresentedMs: presented((frame) => frame === final),
  };
};
