// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { SummaryPerformanceResult } from './terrain-summary-performance-harness.ts';

/** One observed scalar value; unavailable entries remain explicit. */
export type SequenceSampleValue = number | null | undefined;
/** Ordered nine-sample result, without removing invalid or missing values. */
export type NineSampleSummary =
  | {
      /** Eligibility of all nine values. */
      status: 'complete';
      /** Original sample order. */
      values: readonly SequenceSampleValue[];
      /** Fifth sorted value. */
      median: number;
      /** Ninth sorted value, the nearest-rank95th percentile. */
      p95: number;
    }
  | {
      /** Missing or invalid sample. */
      status: 'incomplete';
      /** Original values, including missing entries. */
      values: readonly SequenceSampleValue[];
      /** No median is produced from a partial set. */
      median: null;
      /** No percentile is produced from a partial set. */
      p95: null;
    };
/** Before/after summaries for one independently identified campaign. */
export interface CampaignTimingSummary {
  /** Zero-based campaign identity. */
  readonly campaignIndex: number;
  /** Baseline sample summary. */
  readonly before: NineSampleSummary;
  /** Candidate sample summary. */
  readonly after: NineSampleSummary;
}
/** Three capacity observations; these are not a latency distribution. */
export interface SequenceMemoryRange {
  /** Whether all three observations are available. */
  readonly status: 'complete' | 'incomplete';
  /** Original campaign order. */
  readonly values: readonly SequenceSampleValue[];
  /** Smallest available value only when complete. */
  readonly minimum: number | null;
  /** Largest available value only when complete. */
  readonly maximum: number | null;
}
/** Minimal CPU frame record used by the standalone arithmetic checks. */
export interface SequenceTimingFrame {
  /** Frame correspondence tag, not an independent GPU wall-clock start. */
  readonly at: number;
  /** Observed map RAF CPU milliseconds. */
  readonly cpuMs: number;
  /** Whether the map frame reached submission. */
  readonly submitted: boolean;
}
/** Minimal GPU query result; arbitrary status strings remain ineligible unless ready. */
export interface SequenceTimingGpuSample {
  /** Corresponding frame tag. */
  readonly at: number;
  /** Elapsed milliseconds, or unavailable. */
  readonly ms: number | null;
  /** Ready or an explicit unavailable/failure status. */
  readonly status: string;
  /** Recorded exception text, or null. */
  readonly error: string | null;
}
/** Disjoint ordinal range assigned to one action. */
export interface SequenceTimingFrameRange {
  /** Action name. */
  readonly action: string;
  /** Inclusive first frame ordinal. */
  readonly startInclusive: number;
  /** Exclusive ending frame ordinal. */
  readonly endExclusive: number;
  /** First tag, or null for an action without frames. */
  readonly firstAt: number | null;
  /** Following action's first tag, or null at the end. */
  readonly nextAt: number | null;
}
/** Minimal action input for hand-computable time checks. */
export interface SequenceTimingAction {
  /** Fixed action identity. */
  readonly name: string;
  /** Synchronous input window milliseconds. */
  readonly inputMs: number;
  /** Action wall duration including its settling wait. */
  readonly settledMs: number;
  /** Ordered map RAF attempts; the helper never mutates this array. */
  readonly frames: readonly SequenceTimingFrame[];
  /** Ordered assigned GPU results; the helper never mutates this array. */
  readonly gpu: readonly SequenceTimingGpuSample[];
}
/** Minimal sequence metadata needed to compare saved totals with raw windows. */
export interface SequenceTimingObservation {
  /** The extractor accepts timing mode only. */
  readonly mode: string;
  /** Saved within-sample CPU reductions. */
  readonly cpu: {
    /** Sum of input windows. */
    inputMs: number;
    /** Sum of flattened map RAF windows. */
    mapRafCpuMs: number;
    /** Input plus RAF, within this one sample. */
    inputAndMapRafCpuMs: number;
  };
  /** Whole-column wall interval, separate from CPU/GPU time. */
  readonly wall: {
    /** Start in page-clock milliseconds. */
    beganAtMs: number;
    /** End before final GPU drain and getters. */
    endedAtMs: number;
    /** Difference of the two endpoints. */
    elapsedMs: number;
  };
  /** Action ownership of the flattened frames. */
  readonly frameRanges: readonly SequenceTimingFrameRange[];
  /** Saved GPU correspondence and elapsed result. */
  readonly gpu: {
    /** All queries have valid ownership and elapsed values. */
    complete: boolean;
    /** Total elapsed, or null when unavailable. */
    elapsedMs: number | null;
    /** Number of assigned queries. */
    samples: number;
    /** Every original query result. */
    rawSamples: readonly SequenceTimingGpuSample[];
    /** Missing/duplicate or otherwise invalid associations. */
    associationErrors: readonly string[];
  };
}
/** Pure extractor input; production memory/work/fixture records are not required.
 * @remarks Numeric fields remain ordinary writable properties for small synthetic fixtures.
 * Readonly arrays from saved production observations are also accepted. */
export interface SequenceTimingInput {
  /** Instrumentation pass; only gpu adds GPU metrics. */
  readonly options: {
    /** Pass name. */
    pass: string;
  };
  /** Ordered raw action windows. */
  readonly actions: readonly SequenceTimingAction[];
  /** Missing metadata is rejected explicitly. */
  readonly sequence?: SequenceTimingObservation;
}
/** Identity of a fixed input body. */
export interface SequenceAnalysisFileIdentity {
  /** Absolute input path. */
  readonly file: string;
  /** Expected byte length. */
  readonly bytes: number;
  /** Expected SHA256 digest. */
  readonly sha256: string;
}
/** Explicit fixed-plan invocation; importing this module performs no I/O. */
export interface SequenceAggregationRequest {
  /** Already frozen matrix plan. */
  readonly plan: SequenceAnalysisFileIdentity;
  /** New output directory, whose parent must exist. */
  readonly output: string;
}

type Side = 'before' | 'after';
type Schedule = 'fresh-page' | 'same-page';
type Host = 'browser';
type Variant = 'scalar' | 'simd';
type Pass = 'cpu' | 'gpu' | 'memory';
type Observation = 'on' | 'off';
type InitialOrder = 'before-first' | 'after-first';
type Direction = 'lower' | 'higher' | 'equal';
type Classification = Direction | 'mixed' | 'incomplete';
type SampleIdentity = NonNullable<
  SummaryPerformanceResult['options']['querySample']
>;
type StoredAction = SummaryPerformanceResult['actions'][number];
type StoredMemory = StoredAction['beforeMemory'];
type StoredPage = NonNullable<SummaryPerformanceResult['sampleExecution']>;
interface SamplingConfiguration {
  readonly schedule: Schedule;
  readonly campaignIndex: number;
  readonly warmupPairs: number;
  readonly measurementPairs: number;
}
interface CaseConfiguration {
  readonly output: string;
  readonly order: InitialOrder;
  readonly scenario: string;
  readonly pointCount?: number;
  readonly geometryEvidence?: boolean;
  readonly localEdit?: boolean;
  readonly sequence: string;
  readonly sampling?: SamplingConfiguration;
  readonly pair: SequenceAnalysisFileIdentity;
}
interface MatrixCase {
  readonly id: string;
  readonly host: Host;
  readonly variant: Variant;
  readonly observation: Observation;
  readonly pass: Pass;
  readonly config: SequenceAnalysisFileIdentity;
  readonly output: string;
  readonly round?: number;
}
interface MatrixPlan {
  readonly pair: SequenceAnalysisFileIdentity;
  readonly cases: MatrixCase[];
}
interface ProductPair {
  readonly comparison: string;
  readonly counterCounts: { before: number; after: number };
  readonly roots: Record<Side, string>;
  readonly copies: { side: string; copied: SequenceAnalysisFileIdentity }[];
  readonly observationMapping: {
    name: string;
    before: string;
    after: string;
  }[];
}
interface SavedRun {
  readonly host: Host;
  readonly variant: Variant;
  readonly observation: boolean;
  readonly pass: Pass;
  readonly round: number;
  readonly order: InitialOrder;
  readonly failure: string | null;
  readonly cleanupErrors?: unknown[];
  readonly postErrors?: unknown[];
  readonly queryApp?: {
    sampling?: SamplingConfiguration;
    pair?: SequenceAnalysisFileIdentity;
    scenario?: string;
    localEdit?: boolean;
    counterCounts?: { before: number; after: number };
    sequence?: string;
    comparison?: string;
  };
  readonly identities?: {
    version: Side;
    sourceRoot: string;
    wasmSha256: string;
  }[];
  readonly results?: { key: string; version: Side; sample: SampleIdentity }[];
}
interface Dimensions {
  readonly fixture: string;
  readonly host: Host;
  readonly variant: Variant;
  readonly observation: Observation;
  readonly pass: Pass;
  readonly schedule: Schedule;
}
interface SavedSample {
  readonly key: string;
  readonly side: Side;
  readonly sample: SampleIdentity;
  readonly file: string;
  readonly issues: string[];
  metrics: Record<string, number | null>;
  work:
    | {
        action: string;
        geometry: StoredAction['geometryMetadata'];
        counters: Record<string, Record<string, number> | null>;
      }[]
    | null;
  capacity: { peakScope: string; values: Record<string, number | null> } | null;
}
interface AnalysisJob {
  readonly id: string;
  readonly dimensions: Dimensions;
  readonly campaignIndex: number;
  readonly config: SequenceAnalysisFileIdentity;
  readonly directory: string;
  readonly issues: string[];
  readonly samples: SavedSample[];
}
interface AnalysisGroup {
  readonly dimensions: Dimensions;
  readonly campaigns: Map<number, AnalysisJob>;
}
interface TimingReport {
  readonly condition: string;
  readonly dimensions: Dimensions;
  readonly kind: 'time-nine-samples-three-campaigns';
  readonly primaryMetric: string;
  readonly metrics: {
    metric: string;
    classification: Classification;
    campaigns: (CampaignTimingSummary & {
      pairedRatios: ReturnType<typeof pairedRatio>[];
    })[];
  }[];
}
interface CapacityReport {
  readonly condition: string;
  readonly dimensions: Dimensions;
  readonly kind: 'capacity-three-observations';
  readonly status: 'complete' | 'incomplete';
  readonly fields: {
    metric: string;
    before: SequenceMemoryRange;
    after: SequenceMemoryRange;
  }[];
}

const finiteTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const sum = (values: readonly number[]) =>
  values.reduce((total, value) => total + value, 0);
const same = (left: unknown, right: unknown) =>
  JSON.stringify(left) === JSON.stringify(right);
const requireValue: (
  condition: unknown,
  message: string
) => asserts condition = (condition, message) => {
  if (!condition) throw new Error(message);
};
const direction = (before: number, after: number): Direction =>
  after < before ? 'lower' : after > before ? 'higher' : 'equal';

/** Summarizes exactly nine eligible values; null/missing/invalid values are never dropped.
 * @param values Ordered per-sample values, including unavailable entries.
 * @returns Ordered inputs and median/p95, or null statistics when incomplete. */
export const summarizeNine = (
  values: readonly SequenceSampleValue[]
): NineSampleSummary => {
  if (values.length !== 9 || !values.every(finiteTime))
    return { status: 'incomplete', values, median: null, p95: null };
  const sorted = [...values].sort((a, b) => a - b);
  return { status: 'complete', values, median: sorted[4], p95: sorted[8] };
};

/** Classifies median and nearest-rank p95 jointly across the three distinct campaigns.
 * @param campaigns Before/after summaries labelled with campaignIndex0,1,2.
 * @returns Strict lower/higher/equal, mixed directions, or incomplete. */
export const classifyThree = (
  campaigns: readonly CampaignTimingSummary[]
): Classification => {
  if (!same(campaigns.map((row) => row.campaignIndex).sort(), [0, 1, 2]))
    return 'incomplete';
  const signs: Direction[] = [];
  for (const row of campaigns) {
    if (row.before.status !== 'complete' || row.after.status !== 'complete')
      return 'incomplete';
    signs.push(
      direction(row.before.median, row.after.median),
      direction(row.before.p95, row.after.p95)
    );
  }
  return signs.every((value) => value === signs[0]) ? signs[0] : 'mixed';
};

/** Reports the paired ratio without assigning a number to a zero or unavailable baseline.
 * @param before Baseline value; zero has no finite ratio interpretation.
 * @param after Candidate value.
 * @returns Ratio or null with an explicit reason. */
export const pairedRatio = (
  before: SequenceSampleValue,
  after: SequenceSampleValue
): { value: number | null; reason: 'unavailable' | 'zero-baseline' | null } =>
  !finiteTime(before) || !finiteTime(after)
    ? { value: null, reason: 'unavailable' }
    : before === 0
      ? { value: null, reason: 'zero-baseline' }
      : { value: after / before, reason: null };

/** Describes three capacity observations without pretending they form a latency distribution.
 * @param values Ordered campaign observations, including unavailable entries.
 * @returns Original values and range, or null extrema when incomplete. */
export const memoryRange = (
  values: readonly SequenceSampleValue[]
): SequenceMemoryRange => ({
  status:
    values.length === 3 && values.every(finiteTime) ? 'complete' : 'incomplete',
  values,
  minimum:
    values.length === 3 && values.every(finiteTime)
      ? Math.min(...values)
      : null,
  maximum:
    values.length === 3 && values.every(finiteTime)
      ? Math.max(...values)
      : null,
});

/** Recomputes per-sample CPU and GPU from raw windows. No summarized times are added together.
 * Unavailable GPU queries affect only GPU metrics. Invalid frame ownership invalidates both sums.
 * Every invalid metric remains null with a reason and retains its source result path externally.
 * @param raw One saved harness result, not a precomputed statistical summary.
 * @returns Separate per-action/column metrics and correspondence issues. */
export const extractTimes = (
  raw: SequenceTimingInput
): { metrics: Record<string, number | null>; issues: string[] } => {
  const metrics: Record<string, number | null> = {},
    issues: string[] = [];
  const actions = raw.actions,
    sequence = raw.sequence;
  requireValue(
    Array.isArray(raw.actions) &&
      sequence !== undefined &&
      sequence.mode === 'timing',
    'Missing timing sequence'
  );
  const frames = actions.flatMap((action) => action.frames);
  const frameIssues: string[] = [];
  if (
    new Set(frames.map((frame) => frame.at)).size !== frames.length ||
    frames.some(
      (frame, index) =>
        !finiteTime(frame.at) || (index > 0 && frame.at <= frames[index - 1].at)
    )
  )
    frameIssues.push('nonunique/unordered frame tags');
  let cursor = 0;
  const ranges = actions.map((action) => {
    const startInclusive = cursor;
    cursor += action.frames.length;
    return {
      action: action.name,
      startInclusive,
      endExclusive: cursor,
      firstAt: action.frames[0]?.at ?? null,
      nextAt: frames[cursor]?.at ?? null,
    };
  });
  if (!same(ranges, sequence.frameRanges))
    frameIssues.push('frame ordinal ranges differ');
  const framesValid = frameIssues.length === 0;
  issues.push(...frameIssues.map((issue) => 'Frames: ' + issue));
  for (const action of actions) {
    const prefix = `action.${action.name}`;
    const valid =
      framesValid &&
      finiteTime(action.inputMs) &&
      action.frames.every((frame) => finiteTime(frame.cpuMs));
    const actionRaf = valid
      ? sum(action.frames.map((frame) => frame.cpuMs))
      : null;
    metrics[`${prefix}.cpu.inputMs`] = valid ? action.inputMs : null;
    metrics[`${prefix}.cpu.mapRafMs`] = actionRaf;
    metrics[`${prefix}.cpu.inputAndMapRafMs`] =
      actionRaf !== null ? action.inputMs + actionRaf : null;
    metrics[`${prefix}.wallMs`] = finiteTime(action.settledMs)
      ? action.settledMs
      : null;
    if (!valid) issues.push(`${prefix}: invalid raw CPU window`);
  }
  const cpuValid =
    framesValid &&
    actions.every((action) => finiteTime(action.inputMs)) &&
    frames.every((frame) => finiteTime(frame.cpuMs));
  // Match the original left-to-right flattened RAF reduction, not a sum of rounded action totals.
  const input = cpuValid ? sum(actions.map((action) => action.inputMs)) : null;
  const raf = cpuValid ? sum(frames.map((frame) => frame.cpuMs)) : null;
  const combined = input === null || raf === null ? null : input + raf;
  const cpuStoredMatches =
    cpuValid &&
    sequence.cpu.inputMs === input &&
    sequence.cpu.mapRafCpuMs === raf &&
    sequence.cpu.inputAndMapRafCpuMs === combined;
  metrics['column.cpu.inputMs'] = cpuStoredMatches ? input : null;
  metrics['column.cpu.mapRafMs'] = cpuStoredMatches ? raf : null;
  metrics['column.cpu.inputAndMapRafMs'] = cpuStoredMatches ? combined : null;
  if (!cpuStoredMatches)
    issues.push('column: stored CPU differs from raw windows');
  const wall = sequence.wall;
  metrics['column.wallMs'] =
    finiteTime(wall.beganAtMs) &&
    finiteTime(wall.endedAtMs) &&
    wall.endedAtMs >= wall.beganAtMs &&
    wall.elapsedMs === wall.endedAtMs - wall.beganAtMs
      ? wall.elapsedMs
      : null;
  if (metrics['column.wallMs'] === null)
    issues.push('column: invalid wall interval');
  if (raw.options.pass === 'gpu') {
    const gpuIssues: string[] = [];
    const samples = actions.flatMap((action) => action.gpu);
    for (const action of actions) {
      if (
        !same(
          action.gpu.map((sample) => sample.at),
          action.frames.map((frame) => frame.at)
        )
      )
        gpuIssues.push(`${action.name}: query/frame ownership differs`);
      if (
        action.frames.some((frame) => frame.submitted !== true) ||
        action.gpu.some(
          (sample) =>
            sample.status !== 'ready' ||
            sample.error !== null ||
            !finiteTime(sample.ms)
        )
      )
        gpuIssues.push(`${action.name}: unavailable GPU elapsed`);
    }
    const stored = sequence.gpu;
    if (
      !same(samples, stored.rawSamples) ||
      stored.samples !== samples.length ||
      samples.length !== frames.length ||
      stored.associationErrors.length !== 0
    )
      gpuIssues.push('raw GPU correspondence incomplete');
    if (
      stored.complete !== true ||
      stored.elapsedMs !== sum(samples.map((sample) => sample.ms ?? 0))
    )
      gpuIssues.push('column GPU completion/total differs');
    // A nonready query is never converted to zero. Keep the whole GPU sample incomplete.
    const valid = framesValid && gpuIssues.length === 0;
    for (const action of actions)
      metrics[`action.${action.name}.gpuMs`] = valid
        ? sum(
            action.gpu.map((sample) => {
              requireValue(sample.ms !== null, 'Missing ready GPU elapsed');
              return sample.ms;
            })
          )
        : null;
    metrics['column.gpuMs'] = valid
      ? sum(
          samples.map((sample) => {
            requireValue(sample.ms !== null, 'Missing ready GPU elapsed');
            return sample.ms;
          })
        )
      : null;
    issues.push(...gpuIssues.map((issue) => 'GPU: ' + issue));
  }
  return { metrics, issues };
};

// The fixed writer's JSON contracts are typed here; existing pin and behavior checks remain authoritative.
const readJson = async <T>(file: string): Promise<T> =>
  JSON.parse(await readFile(file, 'utf8')) as T;
const pinnedJson = async <T>(pin: SequenceAnalysisFileIdentity): Promise<T> => {
  const bytes = await readFile(pin.file);
  requireValue(
    bytes.length === pin.bytes &&
      createHash('sha256').update(bytes).digest('hex') === pin.sha256,
    'Input pin mismatch: ' + pin.file
  );
  return JSON.parse(bytes.toString()) as T;
};
const fixtureFor = (config: CaseConfiguration) => {
  if (
    config.scenario === 'local-tent' &&
    config.localEdit === true &&
    config.pointCount === undefined
  )
    return 'local-child-3';
  requireValue(
    config.scenario === 'height-rough-33' &&
      config.pointCount !== undefined &&
      [10000, 100000].includes(config.pointCount),
    'Unknown fixture'
  );
  return 'height-rough-33-' + config.pointCount;
};
const actionNames = (fixture: string) =>
  fixture === 'local-child-3'
    ? ['first-build', 'local-edit', 'all-horizontal', 'z-only', 'idle']
    : ['first-build', 'all-horizontal', 'z-only', 'idle'];
const keyFor = (d: Dimensions) =>
  [d.fixture, d.host, d.variant, d.observation, d.pass, d.schedule].join('/');
const metricNames = (d: Dimensions) =>
  ['column', ...actionNames(d.fixture).map((name) => 'action.' + name)].flatMap(
    (scope) =>
      [
        'cpu.inputMs',
        'cpu.mapRafMs',
        'cpu.inputAndMapRafMs',
        'wallMs',
        ...(d.pass === 'gpu' ? ['gpuMs'] : []),
      ].map((name) => scope + '.' + name)
  );
const capacitySnapshot = (
  memory: StoredMemory
): Record<string, number | null> => ({
  wasmCapacityBytes: memory.wasmBytes,
  observedAllocationCurrentBytes: memory.allocation.currentBytes,
  observedAllocationPeakBytes: memory.allocation.peakBytes,
  surfaceAccelerationChargeBytes:
    memory.native.geometry.surfaceAccelerationBytes,
  geometryExclusiveBytes: memory.native.geometry.exclusiveBytes,
  cachedMeshReferenceBytes: memory.native.geometry.cachedMeshReferenceBytes,
  meshExclusiveBytes: memory.native.meshes.exclusiveBytes,
  summaryCurrentBytes: memory.summary?.currentBytes ?? null,
  summaryPeakBytes: memory.summary?.peakBytes ?? null,
  glCurrentBytes: memory.gpu
    ? sum(Object.values(memory.gpu.live).map((item) => item.bytes))
    : null,
  glPeakBytes: memory.gpu?.peak.bytes ?? null,
  glUnknownStorageCount: memory.gpu
    ? sum(Object.values(memory.gpu.live).map((item) => item.unknownStorage))
    : null,
  glPeakUnknownStorageCount: memory.gpu?.peak.unknownStorage ?? null,
});
const capacityValues = (
  raw: SummaryPerformanceResult
): Record<string, number | null> => {
  const result: Record<string, number | null> = {};
  requireValue(raw.sequence !== undefined, 'Missing sequence memory');
  const entries: [string, StoredMemory][] = [
    ['column.before', raw.sequence.memory.before],
    ['column.after', raw.sequence.memory.after],
    ...raw.actions.flatMap((action): [string, StoredMemory][] => [
      [`action.${action.name}.before`, action.beforeMemory],
      [`action.${action.name}.after`, action.afterMemory],
    ]),
  ];
  for (const [scope, memory] of entries)
    for (const [name, value] of Object.entries(capacitySnapshot(memory)))
      result[scope + '.' + name] = value;
  return result;
};

/** Reads the browser campaign plan, configurations and measurements. Missing results remain incomplete.
 * Source and binary closure,actual outer process exits and prior full-content preflight are root audits.
 * @param request Explicit pinned plan and new output directory; no formal plan is generated here.
 * @returns Output location and counts, never a W4 acceptance decision. */
export const aggregate = async (request: SequenceAggregationRequest) => {
  const plan = await pinnedJson<MatrixPlan>(request.plan),
    pair = await pinnedJson<ProductPair>(plan.pair);
  requireValue(
    pair.comparison === 'whole-W4-16-to-26' &&
      same(pair.counterCounts, { before: 16, after: 26 }),
    'Wrong pair'
  );
  const groups = new Map<string, AnalysisGroup>(),
    jobs: AnalysisJob[] = [],
    matrixIssues: string[] = [];
  // Fixed dimensions make omitted whole conditions visible, not silently absent from output.
  const host = 'browser' as const;
  for (const fixture of [
    'local-child-3',
    'height-rough-33-10000',
    'height-rough-33-100000',
  ])
    for (const variant of ['scalar', 'simd'] as const)
      for (const [pass, observation] of [
        ['cpu', 'off'],
        ['cpu', 'on'],
        ['gpu', 'off'],
        ['gpu', 'on'],
        ['memory', 'on'],
      ] as const)
        for (const schedule of pass === 'memory'
          ? (['fresh-page'] as const)
          : (['fresh-page', 'same-page'] as const)) {
          const d = { fixture, host, variant, observation, pass, schedule };
          groups.set(keyFor(d), { dimensions: d, campaigns: new Map() });
        }
  const expectedCases = groups.size * 3;
  if (plan.cases.length !== expectedCases)
    matrixIssues.push(`Expected ${expectedCases} declared cases`);
  const ids = new Set<string>();
  for (const item of plan.cases) {
    requireValue(!ids.has(item.id), 'Duplicate case id');
    ids.add(item.id);
    const config = await pinnedJson<CaseConfiguration>(item.config),
      sampling = config.sampling;
    requireValue(
      config.output === item.output &&
        config.sequence === 'timing' &&
        config.geometryEvidence === undefined,
      'Wrong case output/mode: ' + item.id
    );
    requireValue(
      ['before-first', 'after-first'].includes(config.order),
      'Wrong initial pair order'
    );
    requireValue(
      same(config.pair, plan.pair) &&
        sampling &&
        [0, 1, 2].includes(sampling.campaignIndex),
      'Wrong sampling/pair'
    );
    const d: Dimensions = {
      fixture: fixtureFor(config),
      host: item.host,
      variant: item.variant,
      observation: item.observation,
      pass: item.pass,
      schedule: sampling.schedule,
    };
    const group = groups.get(keyFor(d));
    requireValue(
      group && !group.campaigns.has(sampling.campaignIndex),
      'Unknown/duplicate condition campaign'
    );
    const expectedWarmups =
      d.pass !== 'memory' && d.schedule === 'same-page' ? 5 : 0;
    const expectedMeasurements = d.pass === 'memory' ? 1 : 9;
    requireValue(
      sampling.warmupPairs === expectedWarmups &&
        sampling.measurementPairs === expectedMeasurements,
      'Counts differ from fixed design'
    );
    const round = item.round ?? 0;
    requireValue(Number.isInteger(round) && round >= 0, 'Invalid runner round');
    const directory = join(
      item.output,
      `${d.host}-${d.variant}-${d.observation}-${d.pass}`,
      `round-${round}`
    );
    const job: AnalysisJob = {
      id: item.id,
      dimensions: d,
      campaignIndex: sampling.campaignIndex,
      config: item.config,
      directory,
      issues: [],
      samples: [],
    };
    jobs.push(job);
    group.campaigns.set(sampling.campaignIndex, job);
    let run: SavedRun;
    try {
      run = await readJson<SavedRun>(join(directory, 'run.json'));
    } catch (error) {
      job.issues.push('Unreadable run: ' + String(error));
      continue;
    }
    if (
      run.failure !== null ||
      run.cleanupErrors?.length !== 0 ||
      run.postErrors?.length !== 0
    )
      job.issues.push('Run failure/cleanup/POST errors');
    if (
      run.host !== d.host ||
      run.variant !== d.variant ||
      run.observation !== (d.observation === 'on') ||
      run.pass !== d.pass ||
      run.round !== round ||
      run.order !== config.order ||
      !same(run.queryApp?.sampling, sampling) ||
      !same(run.queryApp?.pair, config.pair) ||
      run.queryApp?.scenario !== config.scenario ||
      run.queryApp?.localEdit !== config.localEdit ||
      !same(run.queryApp?.counterCounts, pair.counterCounts) ||
      run.queryApp?.sequence !== 'timing' ||
      run.queryApp?.comparison !== pair.comparison
    )
      job.issues.push('Run/config correspondence differs');
    for (const side of ['before', 'after'] as const) {
      const wasm = pair.copies.find(
        (copy) =>
          copy.side === side &&
          copy.copied.file ===
            join(
              pair.roots[side],

              'wasm',
              `core-${d.variant}.wasm`
            )
      );
      const identity = run.identities?.find((value) => value.version === side);
      if (
        !wasm ||
        identity?.sourceRoot !== pair.roots[side] ||
        identity?.wasmSha256 !== wasm.copied.sha256
      )
        job.issues.push(side + ': runtime identity differs');
    }
    const planned: { side: Side; sample: SampleIdentity }[] = [];
    for (
      let ordinal = 0;
      ordinal < expectedWarmups + expectedMeasurements;
      ordinal++
    ) {
      const phase = ordinal < expectedWarmups ? 'warmup' : 'measurement';
      const sampleIndex =
        ordinal < expectedWarmups ? ordinal : ordinal - expectedWarmups;
      const order =
        ordinal % 2 === 0
          ? config.order
          : config.order === 'before-first'
            ? 'after-first'
            : 'before-first';
      for (const side of order === 'before-first'
        ? (['before', 'after'] as const)
        : (['after', 'before'] as const))
        planned.push({
          side,
          sample: {
            schedule: d.schedule,
            campaignIndex: sampling.campaignIndex,
            phase,
            sampleIndex,
            ordinal,
            order,
          },
        });
    }
    const entries = Array.isArray(run.results) ? run.results : [];
    const previousPage = new Map<Side, StoredPage>(),
      pageUrls = new Set<string>();
    if (
      entries.length !== planned.length ||
      new Set(entries.map((entry) => entry.key)).size !== entries.length
    )
      job.issues.push('Missing/duplicate result entries');
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index],
        expected = planned[index];
      if (
        !expected ||
        entry.version !== expected.side ||
        !same(entry.sample, expected.sample)
      ) {
        job.issues.push('Ordered sample identity differs at' + index);
        continue;
      }
      const saved: SavedSample = {
        key: entry.key,
        side: entry.version,
        sample: entry.sample,
        file: join(directory, entry.key + '.json'),
        issues: [],
        metrics: {},
        work: null,
        capacity: null,
      };
      job.samples.push(saved);
      try {
        requireValue(/^[a-z0-9-]+$/.test(entry.key), 'Unexpected result key');
        const raw = await readJson<SummaryPerformanceResult>(saved.file);
        requireValue(
          raw.options.key === entry.key &&
            raw.options.querySide === entry.version &&
            same(raw.options.querySample, expected.sample) &&
            raw.variant === d.variant &&
            raw.options.pass === d.pass &&
            raw.options.observation === (d.observation === 'on') &&
            raw.options.scenario === config.scenario &&
            raw.options.querySequence === 'timing' &&
            raw.options.queryLocalEdit === config.localEdit &&
            raw.options.queryGeometry === undefined &&
            raw.options.queryPointCount === config.pointCount,
          'Raw/config correspondence differs'
        );
        requireValue(
          raw.errors.length === 0 &&
            raw.glError === 0 &&
            raw.forbiddenReadbacks === 0 &&
            raw.forbiddenFinishes === 0 &&
            raw.device.hidden === false,
          'Raw execution failure'
        );
        requireValue(
          same(
            raw.actions.map((action) => action.name),
            actionNames(d.fixture)
          ),
          'Wrong action sequence'
        );
        const page = raw.sampleExecution,
          prior = previousPage.get(entry.version),
          window = page?.resourceWindow;
        requireValue(
          page &&
            page.pageExecutionIndex ===
              (d.schedule === 'fresh-page' ? 0 : expected.sample.ordinal) &&
            typeof page.pageUrl === 'string' &&
            window !== undefined &&
            finiteTime(window.beganAtMs) &&
            finiteTime(window.endedAtMs) &&
            window.endedAtMs >= window.beganAtMs &&
            Array.isArray(window.entries),
          'Missing per-execute page/resource window'
        );
        requireValue(
          d.schedule === 'fresh-page'
            ? !pageUrls.has(page.pageUrl)
            : !prior ||
                (page.pageUrl === prior.pageUrl &&
                  window.beganAtMs >= prior.resourceWindow.endedAtMs),
          'Page reuse/window differs'
        );
        requireValue(
          window.entries.every(
            (value) =>
              finiteTime(value.startTime) &&
              value.startTime >= window.beganAtMs &&
              value.startTime <= window.endedAtMs
          ) &&
            same(
              window.entries.map((value) => value.name),
              raw.loadedResources
            ) &&
            raw.loadedResources.filter((value) => value.endsWith('.wasm'))
              .length === 1 &&
            raw.loadedResources.some((value) =>
              value.endsWith(`/core-${d.variant}.wasm`)
            ),
          'Loaded resources cross execute boundaries'
        );
        previousPage.set(entry.version, page);
        pageUrls.add(page.pageUrl);
        const names = pair.observationMapping
          .filter((field) => field[entry.version] === 'available')
          .map((field) => field.name);
        for (const action of raw.actions) {
          requireValue(
            action.beforeWork.surface !== undefined &&
              action.afterWork.surface !== undefined &&
              same(Object.keys(action.beforeWork.surface), names) &&
              same(Object.keys(action.afterWork.surface), names),
            'Counter availability differs'
          );
          requireValue(
            action.hidden === false &&
              action.queryApp === undefined &&
              action.residentGeometry === undefined,
            'Hidden action or timing contains full-content capture'
          );
        }
        const times = extractTimes(raw);
        saved.metrics = times.metrics;
        saved.issues.push(...times.issues);
        saved.work =
          d.observation === 'on'
            ? raw.actions.map((action) => ({
                action: action.name,
                geometry: action.geometryMetadata,
                counters: Object.fromEntries(
                  (['surface', 'geometry', 'height', 'summary'] as const).map(
                    (category): [string, Record<string, number> | null] => {
                      const before:
                        Readonly<Record<string, number>> | null | undefined =
                        action.beforeWork[category];
                      const after:
                        Readonly<Record<string, number>> | null | undefined =
                        action.afterWork[category];
                      if (before === null || after === null)
                        return [category, null];
                      requireValue(
                        before !== undefined && after !== undefined,
                        'Missing counter category'
                      );
                      return [
                        category,
                        Object.fromEntries(
                          Object.keys(before).map((name) => [
                            name,
                            after[name] - before[name],
                          ])
                        ),
                      ];
                    }
                  )
                ),
              }))
            : null;
        requireValue(raw.sequence !== undefined, 'Missing sequence memory');
        saved.capacity = {
          peakScope: raw.sequence.memory.peakScope,
          values: capacityValues(raw),
        };
        if (d.pass === 'memory')
          requireValue(
            saved.capacity.peakScope === 'whole-column',
            'Wrong memory peak scope'
          );
      } catch (error) {
        saved.issues.push(String(error));
        saved.metrics = {};
        saved.capacity = null;
      }
    }
  }
  const reports: (TimingReport | CapacityReport)[] = [];
  for (const [condition, group] of groups) {
    const d = group.dimensions;
    const valueFor = (
      campaign: number,
      side: Side,
      index: number,
      metric: string,
      memory: boolean
    ): number | null => {
      const job = group.campaigns.get(campaign);
      const rows =
        job?.samples.filter(
          (row) =>
            row.side === side &&
            row.sample.phase === 'measurement' &&
            row.sample.sampleIndex === index
        ) ?? [];
      if (!job || job.issues.length || rows.length !== 1) return null;
      const row = rows[0];
      return memory
        ? (row.capacity?.values[metric] ?? null)
        : (row.metrics[metric] ?? null);
    };
    if (d.pass === 'memory') {
      const keys = new Set(
        [...group.campaigns.values()].flatMap((job) =>
          job.samples.flatMap((row) => Object.keys(row.capacity?.values ?? {}))
        )
      );
      const fields = [...keys].map((metric) => ({
        metric,
        before: memoryRange(
          [0, 1, 2].map((campaign) =>
            valueFor(campaign, 'before', 0, metric, true)
          )
        ),
        after: memoryRange(
          [0, 1, 2].map((campaign) =>
            valueFor(campaign, 'after', 0, metric, true)
          )
        ),
      }));
      reports.push({
        condition,
        dimensions: d,
        kind: 'capacity-three-observations',
        status:
          fields.length > 0 &&
          fields.every(
            (field) =>
              field.before.status === 'complete' &&
              field.after.status === 'complete'
          )
            ? 'complete'
            : 'incomplete',
        fields,
      });
    } else {
      const metrics = metricNames(d).map((metric) => {
        const campaigns = [0, 1, 2].map((campaignIndex) => {
          const before = summarizeNine(
            Array.from({ length: 9 }, (_, index) =>
              valueFor(campaignIndex, 'before', index, metric, false)
            )
          );
          const after = summarizeNine(
            Array.from({ length: 9 }, (_, index) =>
              valueFor(campaignIndex, 'after', index, metric, false)
            )
          );
          return {
            campaignIndex,
            before,
            after,
            pairedRatios: before.values.map((value, index) =>
              pairedRatio(value, after.values[index])
            ),
          };
        });
        return { metric, classification: classifyThree(campaigns), campaigns };
      });
      reports.push({
        condition,
        dimensions: d,
        kind: 'time-nine-samples-three-campaigns',
        primaryMetric:
          d.pass === 'cpu' ? 'column.cpu.inputAndMapRafMs' : 'column.gpuMs',
        metrics,
      });
    }
  }
  const output = {
    status: 'AGGREGATED_NOT_ACCEPTED',
    plan: request.plan,
    pair: plan.pair,
    matrixIssues,
    counts: {
      plannedCases: plan.cases.length,
      readJobs: jobs.length,
      conditions: reports.length,
      rawResults: sum(jobs.map((job) => job.samples.length)),
      warmupResults: sum(
        jobs.map(
          (job) =>
            job.samples.filter((row) => row.sample.phase === 'warmup').length
        )
      ),
    },
    reports,
    jobs,
    acceptanceClaimed: false,
    outerProcessExitVerified: false,
    limits: [
      'No inferred usage frequency or CPU+GPU total. No sum of native incremental gains.',
      'Unavailable fields are not zero; capacity categories are not physical memory.',
      'Raw results remain authoritative; all warmups and adverse observations are referenced,not overwritten.',
      'This aggregation does not replace actual terminal,source closure,functional/geometry preflight or final W4 judgment.',
    ],
  };
  await mkdir(request.output);
  await writeFile(
    join(request.output, 'aggregate.json'),
    JSON.stringify(output, null, 2) + '\n',
    { flag: 'wx' }
  );
  return {
    status: output.status,
    output: join(request.output, 'aggregate.json'),
    counts: output.counts,
  };
};
