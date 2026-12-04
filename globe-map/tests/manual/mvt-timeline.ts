// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

interface TraceEvent {
  readonly name: string;
  readonly ph: string;
  readonly ts: number;
  readonly dur?: number;
  readonly pid: number;
  readonly tid: number;
  readonly id2?: { local?: string };
  readonly args?: {
    id?: string;
    begin_frame_id?: { source_id: number; sequence_number: number };
    frame_reporter?: {
      frame_source: number;
      frame_sequence: number;
      state: string;
    };
  };
}

/** Matches Chromium compositor intervals to renderer feedback by frame source,
 * sequence and exact presentation timestamp. Ambiguous matches remain absent.
 * @param events Chromium trace events. @param renderer Measured renderer process.
 * @returns Recorded compositor stage durations in milliseconds per animation ID. */
export const mvtCompositorStages = (events: TraceEvent[], renderer: number) => {
  type Stage = 'drawToSwapMs' | 'swapMs' | 'swapToPresentMs';
  const stages = new Map<string, Stage>([
    ['StartDrawToSwapStart', 'drawToSwapMs'],
    ['Swap', 'swapMs'],
    ['SwapEndToPresentationCompositorFrame', 'swapToPresentMs'],
  ]);
  type Times = Partial<Record<Stage, number>>;
  type Report = {
    sequence: string;
    state: string;
    starts: Partial<Record<Stage, number>>;
    times: Times;
  };
  const tracks = new Map<string, Report>();
  const finished = new Map<string, Report[]>();
  const feedback = events.filter(
    (e) => e.pid === renderer && e.name === 'AnimationFrame::Presentation'
  );
  const records = events.filter(
    (e) =>
      e.pid === renderer &&
      (e.name === 'PipelineReporter' || stages.has(e.name))
  );
  for (const e of records.sort((a, b) => a.ts - b.ts)) {
    if (!e.id2?.local) continue;
    const track = e.tid + '/' + e.id2.local;
    const report = tracks.get(track);
    if (e.name === 'PipelineReporter') {
      if (e.ph === 'b') {
        const r = e.args?.frame_reporter;
        tracks.delete(track);
        if (r?.state.startsWith('STATE_PRESENTED_'))
          tracks.set(track, {
            sequence: r.frame_source + '/' + r.frame_sequence,
            state: r.state,
            starts: {},
            times: {},
          });
      } else if (e.ph === 'e' && report) {
        const key = report.sequence + '/' + e.ts;
        const matches = finished.get(key);
        if (matches) matches.push(report);
        else finished.set(key, [report]);
        tracks.delete(track);
      }
    } else if (report) {
      const stage = stages.get(e.name)!;
      if (e.ph === 'b') report.starts[stage] = e.ts;
      else if (e.ph === 'e' && report.starts[stage] !== undefined) {
        report.times[stage] = (e.ts - report.starts[stage]) / 1000;
        delete report.starts[stage];
      }
    }
  }
  const result = new Map<string, Times>();
  for (const e of feedback) {
    const frame = e.args?.begin_frame_id,
      id = e.args?.id;
    if (!frame || !id) continue;
    const matches = finished.get(
      frame.source_id + '/' + frame.sequence_number + '/' + e.ts
    );
    if (!matches) continue;
    const full = matches.filter((r) => r.state === 'STATE_PRESENTED_ALL');
    const candidates = full.length ? full : matches;
    if (candidates.length === 1) result.set(id, candidates[0].times);
  }
  return result;
};

/** Aligns app submissions with the renderer main thread and Chromium's presentation feedback.
 * @param events Trace events with monotonic microsecond timestamps, in any order.
 * @param gpu Milliseconds from deferred WebGL queries, or null for an unavailable result.
 * @returns Per-frame times in milliseconds, relative to the first rotation request.
 * Missing presentation feedback stays null. Main-thread and GC times cover only the wait. */
export const mvtFrameTimeline = (
  events: TraceEvent[],
  gpu: (number | null)[]
) => {
  const first = events.find((event) => event.name === 'mvt.request.0');
  if (!first) throw new Error('Missing rotation marks in Chromium trace.');
  const thread = events
    .filter((event) => event.pid === first.pid && event.tid === first.tid)
    .sort((a, b) => a.ts - b.ts);
  const marks = new Map(
    thread.filter((e) => e.name.startsWith('mvt.')).map((e) => [e.name, e.ts])
  );
  const presentations = new Map(
    thread
      .filter((e) => e.name === 'AnimationFrame::Presentation')
      .map((e) => [e.args?.id, e.ts])
  );
  const animations = thread.filter(
    (e) => e.name === 'AnimationFrame' && (e.ph === 'b' || e.ph === 'e')
  );
  const tasks = thread.filter(
    (e) => e.name === 'ThreadControllerImpl::RunTask' && e.ph === 'X'
  );
  const gc = thread.filter(
    (e) => (e.name === 'MinorGC' || e.name === 'MajorGC') && e.ph === 'X'
  );
  const occupied = (items: TraceEvent[], start: number, end: number) => {
    let last = start,
      total = 0;
    for (const item of items) {
      if (item.ts >= end) break;
      const high = Math.min(end, item.ts + (item.dur ?? 0));
      if (high <= last) continue;
      total += high - Math.max(last, item.ts);
      last = high;
    }
    return total / 1000;
  };
  let previous: number | undefined;
  let animationIndex = -1;
  return gpu.map((gpuMs, index) => {
    const request = marks.get('mvt.request.' + index),
      begin = marks.get('mvt.begin.' + index),
      end = marks.get('mvt.end.' + index);
    if (
      request === undefined ||
      begin === undefined ||
      end === undefined ||
      request > begin ||
      begin > end
    )
      throw new Error('Incomplete rotation frame ' + index);
    while (animations[animationIndex + 1]?.ts <= begin) animationIndex++;
    const animation = animations[animationIndex];
    const id = animation?.ph === 'b' ? animation.args?.id : undefined;
    const presented = id ? presentations.get(id) : undefined;
    const intervalMs = previous === undefined ? null : (end - previous) / 1000;
    previous = end;
    return {
      index,
      requestMs: (request - first.ts) / 1000,
      intervalMs,
      waitMs: (begin - request) / 1000,
      cpuMs: (end - begin) / 1000,
      waitBusyMs: occupied(tasks, request, begin),
      waitGcMs: occupied(gc, request, begin),
      gpuMs,
      presentedMs:
        presented === undefined ? null : (presented - first.ts) / 1000,
    };
  });
};

/** Associates load and pan frame submissions with presentation feedback on their renderer thread.
 * @param events Chromium trace events in any order. @param prefix Unique mark for the trial origin.
 * @param detailed Includes matching compositor stages if recorded.
 * @returns The underlying animation ID and time from origin, including missing feedback. */
export const mvtPresentations = (
  events: TraceEvent[],
  prefix: string,
  detailed = false
) => {
  const origin = events.find((event) => event.name === prefix);
  if (!origin) throw new Error('Missing load trace origin ' + prefix);
  const stages = detailed ? mvtCompositorStages(events, origin.pid) : undefined;
  const thread = events.filter(
    (e) => e.pid === origin.pid && e.tid === origin.tid
  );
  const feedback = new Map(
    thread
      .filter((e) => e.name === 'AnimationFrame::Presentation')
      .map((e) => [e.args?.id, (e.ts - origin.ts) / 1000])
  );
  const rows: {
    frame: number;
    id: string | null;
    presentedMs: number | null;
    compositor?: Partial<
      Record<'drawToSwapMs' | 'swapMs' | 'swapToPresentMs', number>
    > | null;
  }[] = [];
  let id: string | null = null;
  for (const e of thread.sort((a, b) => a.ts - b.ts)) {
    if (e.name === 'AnimationFrame') {
      if (e.ph === 'b') id = e.args?.id ?? null;
      if (e.ph === 'e') id = null;
    } else if (e.name.startsWith(prefix + '.')) {
      const frame = Number(e.name.slice(prefix.length + 1));
      rows.push({
        frame,
        id,
        presentedMs: id === null ? null : (feedback.get(id) ?? null),
        ...(stages && { compositor: id ? (stages.get(id) ?? null) : null }),
      });
    }
  }
  return rows;
};

/** Matches each input with its first submitted frame before the next input.
 * @param inputs Inputs in chronological order, in milliseconds after adding the layer.
 * @param frames Requested app frames. A missing end means no submission.
 * @param feedback Chromium feedback on the same trial clock.
 * @returns Frame index and input-to-presentation latency, with null for missing observations. */
export const mvtInputPresentation = (
  inputs: readonly { start: number }[],
  frames: readonly {
    index: number;
    begin: number | null;
    end: number | null;
  }[],
  feedback: readonly { frame: number; presentedMs: number | null }[]
) => {
  const times = new Map(feedback.map((f) => [f.frame, f.presentedMs]));
  return inputs.map((input, index) => {
    const next = inputs[index + 1]?.start ?? Infinity;
    const frame = frames.find(
      (f) =>
        f.begin !== null &&
        f.end !== null &&
        f.begin >= input.start &&
        f.end <= next
    );
    const presented = frame && times.get(frame.index);
    return {
      ...input,
      frame: frame?.index ?? null,
      latencyMs: presented == null ? null : presented - input.start,
    };
  });
};
