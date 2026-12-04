// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Native counters sampled at frame boundaries; observation is not timed as an ABI call. */
export interface NativeSample {
  /** Cumulative point-height and terrain work; absent when observation is unavailable. */
  readonly heightWork?: Readonly<Record<string, number>>;
  /** Cumulative surface work; absent for hosts without surface observation. */
  readonly surface?: Readonly<Record<string, number>>;
  /** Cumulative resident geometry work; independent of exported ABI calls. */
  readonly geometry?: Readonly<Record<string, number>>;
  /** Cumulative resident request-selection and union work. */
  readonly requests?: Readonly<Record<string, number>>;
  /** Cumulative native image planning, fallback and resource selection work. */
  readonly images?: Readonly<Record<string, number>>;
  /** Cumulative native image-packet comparisons, UV preparation and publication work. */
  readonly packets?: Readonly<Record<string, number>>;
  /** Cumulative native frame and patch-origin preparation work. */
  readonly draw?: Readonly<Record<string, number>>;
  /** Cumulative native layer composition, sharing and clip work. */
  readonly composition?: Readonly<Record<string, number>>;
  /** Cumulative native pointer work, including input events outside drawing. */
  readonly controls?: Readonly<Record<string, number>>;
  /** Cumulative native atlas registration, pixel and placement work. */
  readonly atlas?: Readonly<Record<string, number>>;
  /** Cumulative native elevation input validation and decoding work. */
  readonly elevation?: Readonly<Record<string, number>>;
  /** Cumulative correction-model validation, comparison and reference work. */
  readonly elevationModel?: Readonly<Record<string, number>>;
  /** Cumulative terrain-summary construction, query and reference work. */
  readonly terrainSummary?: Readonly<Record<string, number>>;
  /** Active points. */
  readonly pointCount: number;
  /** Cumulative vertices passed through the coordinate update path. */
  readonly transformedPoints: number;
  /** Cumulative active numeric or spherical interval evaluations, including command/query evaluations. */
  readonly interpolationEvaluations: number;
  /** Cumulative linear-memory expansions. */
  readonly memoryGrowths: number;
  /** Current linear-memory capacity in bytes, including unused heap. */
  readonly memoryBytes: number;
}

/** One synchronous input interval, independent of animation frame observation. */
export interface InputMeasurement {
  /** Elapsed CPU milliseconds, including observation overhead. */
  readonly cpuMs: number;
  /** JS-to-Wasm calls, excluding statistics observation. */
  readonly wasmCalls: number;
  /** Inclusive elapsed ABI milliseconds. */
  readonly wasmMs: number;
  /** Per-export calls and milliseconds. */
  readonly operations: Readonly<
    Record<string, { readonly calls: number; readonly ms: number }>
  >;
  /** Named inclusive stages; may contain ABI calls and must not be summed with wasmMs. */
  readonly stages: Readonly<
    Record<string, { readonly calls: number; readonly ms: number }>
  >;
  /** Logical work quantities; names identify the unit and boundary, not heap allocations. */
  readonly work: Readonly<Record<string, number>>;
}

/** One instrumented frame; times are CPU elapsed milliseconds, not GPU execution times. */
export interface FrameMeasurement extends InputMeasurement {
  /** Point-height and terrain work during the frame; keys match NativeSample.heightWork. */
  readonly heightWork: Readonly<Record<string, number>>;
  /** Surface work performed during the frame, with the same keys as NativeSample.surface. */
  readonly surface: Readonly<Record<string, number>>;
  /** Native selection, preparation and mesh work during this frame. */
  readonly geometry: Readonly<Record<string, number>>;
  /** Native request selection and union work during this frame. */
  readonly requests: Readonly<Record<string, number>>;
  /** Native image planning and resource selection work during this frame. */
  readonly images: Readonly<Record<string, number>>;
  /** Native image-packet work during this frame; excludes descriptor getter reads. */
  readonly packets: Readonly<Record<string, number>>;
  /** Native frame/offset work, including origin validation before writing. */
  readonly draw: Readonly<Record<string, number>>;
  /** Native composition searches and clip work during this frame. */
  readonly composition: Readonly<Record<string, number>>;
  /** Native pointer work inside this frame interval; earlier input events are excluded. */
  readonly controls: Readonly<Record<string, number>>;
  /** Native atlas work inside this frame; earlier image registration is excluded. */
  readonly atlas: Readonly<Record<string, number>>;
  /** Native elevation work during this frame; earlier input decoding is excluded. */
  readonly elevation: Readonly<Record<string, number>>;
  /** Correction-model work inside this frame; earlier model input is excluded. */
  readonly elevationModel: Readonly<Record<string, number>>;
  /** Terrain-summary work inside this frame; earlier grid input is excluded. */
  readonly terrainSummary: Readonly<Record<string, number>>;
  /** Browser animation timestamp in milliseconds. */
  readonly timestamp: number;
  /** Time spent updating and submitting the frame, including instrumentation overhead. */
  readonly cpuMs: number;
  /** Interval between submitted animation frames; null on the first frame. */
  readonly intervalMs: number | null;
  /** Active points at the end of the frame. */
  readonly pointCount: number;
  /** Points transformed during this frame, including repeated updates. */
  readonly updatedPoints: number;
  /** Active intervals evaluated during this frame, including input retargets and explicit queries. */
  readonly interpolationEvaluations: number;
  /** Linear-memory expansions during this frame. */
  readonly memoryGrowths: number;
  /** Current linear-memory capacity, including unused heap. */
  readonly memoryBytes: number;
  /** JS-to-Wasm calls, excluding native statistics observation. */
  readonly wasmCalls: number;
  /** Sum of elapsed ABI call times, including allocation and call overhead. */
  readonly wasmMs: number;
  /** Per-export call counts and elapsed milliseconds. Internal C calls are not counted again. */
  readonly operations: Readonly<
    Record<string, { readonly calls: number; readonly ms: number }>
  >;
  /** Logical buffer bytes supplied to WebGL; excludes uniforms and driver-internal copies. */
  readonly bufferBytes: number;
  /** Image and vector packet bytes supplied to WebGL; excludes GPU mipmap generation. */
  readonly textureBytes: number;
  /** bufferData calls, including first uploads. */
  readonly fullUploads: number;
  /** bufferSubData calls for dirty attribute ranges. */
  readonly partialUploads: number;
  /** Newly projected icon quads. */
  readonly computedQuads: number;
  /** Layers that sorted their visible depth order. */
  readonly sorts: number;
  /** Icon draw batches. */
  readonly batches: number;
  /** Icon draw submissions. */
  readonly drawCalls: number;
  /** Icon page bindings, including each layer's first page. */
  readonly pageSwitches: number;
  /** Vertex bytes copied into JS-owned buffers; zero for direct native views. */
  readonly copiedVertexBytes: number;
  /** Native output views recreated after allocation or heap growth. */
  readonly viewRebuilds: number;
  /** Homogeneous corner bytes supplied to WebGL. */
  readonly cornerBytes: number;
  /** Image/color/opacity attribute bytes supplied to WebGL. */
  readonly paintBytes: number;
  /** Draw-order index bytes supplied to WebGL. */
  readonly orderBytes: number;
  /** Tracked icon and star GPU objects created during this frame. */
  readonly createdGPUResources: number;
  /** Tracked icon and star GPU objects released during this frame. */
  readonly freedGPUResources: number;
  /** Retained source RGBA bytes across registered icon images. */
  readonly imagePixelBytes: number;
  /** Bytes reserved in resident icon texture pages. */
  readonly imageReservedBytes: number;
}

/** @param now Monotonic millisecond clock, injected for correctness tests.
 * @returns Disabled recorder; enabling it explicitly starts a new frame sequence. */
export const createMeter = (now: () => number) => {
  let enabled = false;
  let before: NativeSample | undefined;
  let started = 0,
    timestamp = 0;
  let previous: number | undefined;
  let operations: Record<string, { calls: number; ms: number }> = {};
  let stages: Record<string, { calls: number; ms: number }> = {};
  let work: Record<string, number> = {};
  let inputActive = false;
  const totals = (cpuMs: number): InputMeasurement => {
    const values = Object.values(operations);
    return {
      cpuMs,
      wasmCalls: values.reduce((sum, entry) => sum + entry.calls, 0),
      wasmMs: values.reduce((sum, entry) => sum + entry.ms, 0),
      operations,
      stages,
      work,
    };
  };
  let bufferBytes = 0,
    textureBytes = 0,
    fullUploads = 0,
    partialUploads = 0;
  let computedQuads = 0,
    sorts = 0,
    viewRebuilds = 0,
    batches = 0,
    cornerBytes = 0,
    paintBytes = 0,
    orderBytes = 0;
  let created = 0,
    freed = 0,
    createdBefore = 0,
    freedBefore = 0,
    imagePixelBytes = 0,
    imageReservedBytes = 0;
  return {
    get enabled() {
      return enabled;
    },
    set enabled(value: boolean) {
      enabled = value;
      before = undefined;
      previous = undefined;
    },
    begin: (time: number, sample: NativeSample): void => {
      if (!enabled) return;
      before = sample;
      timestamp = time;
      operations = {};
      stages = {};
      work = {};
      bufferBytes = textureBytes = fullUploads = partialUploads = 0;
      computedQuads =
        sorts =
        viewRebuilds =
        batches =
        cornerBytes =
        paintBytes =
        orderBytes =
          0;
      createdBefore = created;
      freedBefore = freed;
      started = now();
    },
    call: <T>(name: string, operation: () => T): T => {
      if (!enabled || (!before && !inputActive)) return operation();
      const start = now();
      try {
        return operation();
      } finally {
        const elapsed = now() - start;
        const entry = (operations[name] ??= { calls: 0, ms: 0 });
        entry.calls++;
        entry.ms += elapsed;
      }
    },
    /** @typeParam T Operation result. @param name Inclusive stage name.
     * @param operation Synchronous work. @returns Original result; exceptions pass through. */
    stage: <T>(name: string, operation: () => T): T => {
      if (!enabled || (!before && !inputActive)) return operation();
      const start = now();
      try {
        return operation();
      } finally {
        const entry = (stages[name] ??= { calls: 0, ms: 0 });
        entry.calls++;
        entry.ms += now() - start;
      }
    },
    /** @param name Quantity with a documented unit. @param count Work performed in this scope. */
    work: (name: string, count: number): void => {
      if (enabled && (before || inputActive))
        work[name] = (work[name] ?? 0) + count;
    },
    /** @typeParam T Operation result. @param operation Synchronous input operation.
     * @returns Original result and an optional measurement. Does not schedule rendering.
     * @remarks Nested input scopes own their counters; elapsed parent time and stages remain inclusive. */
    measureInput: <T>(
      operation: () => T
    ): { value: T; measurement: InputMeasurement | undefined } => {
      if (!enabled) return { value: operation(), measurement: undefined };
      const saved = { operations, stages, work, inputActive };
      operations = {};
      stages = {};
      work = {};
      inputActive = true;
      const start = now();
      try {
        const value = operation();
        return { value, measurement: totals(now() - start) };
      } finally {
        ({ operations, stages, work, inputActive } = saved);
      }
    },
    upload: (kind: 'full' | 'partial' | 'texture', bytes: number): void => {
      if (!enabled || !before) return;
      if (kind === 'texture') textureBytes += bytes;
      else {
        bufferBytes += bytes;
        if (kind === 'full') fullUploads++;
        else partialUploads++;
      }
    },
    iconWork: (quads: number, sorted: number, views: number): void => {
      if (!enabled || !before) return;
      computedQuads += quads;
      sorts += sorted;
      viewRebuilds += views;
    },
    iconDraw: (): void => {
      if (enabled && before) batches++;
    },
    iconTransfer: (
      kind: 'corners' | 'paint' | 'order',
      bytes: number
    ): void => {
      if (!enabled || !before) return;
      if (kind === 'corners') cornerBytes += bytes;
      else if (kind === 'paint') paintBytes += bytes;
      else orderBytes += bytes;
    },
    resource: (delta: number): void => {
      if (delta > 0) created += delta;
      else freed -= delta;
    },
    resources: () => ({ created, freed }),
    imageBytes: (actual: number, reserved: number): void => {
      imagePixelBytes += actual;
      imageReservedBytes += reserved;
    },
    end: (after: NativeSample): FrameMeasurement | undefined => {
      if (!enabled || !before) return undefined;
      const cpuMs = now() - started;
      const sample = before;
      before = undefined;
      const intervalMs = previous === undefined ? null : timestamp - previous;
      previous = timestamp;
      return {
        ...totals(cpuMs),
        heightWork: Object.fromEntries(
          Object.entries(after.heightWork ?? {}).map(([name, value]) => [
            name,
            value - (sample.heightWork?.[name] ?? 0),
          ])
        ),
        surface: Object.fromEntries(
          Object.entries(after.surface ?? {}).map(([name, value]) => [
            name,
            value - (sample.surface?.[name] ?? 0),
          ])
        ),
        geometry: Object.fromEntries(
          Object.entries(after.geometry ?? {}).map(([name, value]) => [
            name,
            value - (sample.geometry?.[name] ?? 0),
          ])
        ),
        requests: Object.fromEntries(
          Object.entries(after.requests ?? {}).map(([name, value]) => [
            name,
            value - (sample.requests?.[name] ?? 0),
          ])
        ),

        images: Object.fromEntries(
          Object.entries(after.images ?? {}).map(([name, value]) => [
            name,
            value - (sample.images?.[name] ?? 0),
          ])
        ),
        packets: Object.fromEntries(
          Object.entries(after.packets ?? {}).map(([name, value]) => [
            name,
            value - (sample.packets?.[name] ?? 0),
          ])
        ),
        draw: Object.fromEntries(
          Object.entries(after.draw ?? {}).map(([name, value]) => [
            name,
            value - (sample.draw?.[name] ?? 0),
          ])
        ),
        composition: Object.fromEntries(
          Object.entries(after.composition ?? {}).map(([name, value]) => [
            name,
            value - (sample.composition?.[name] ?? 0),
          ])
        ),
        controls: Object.fromEntries(
          Object.entries(after.controls ?? {}).map(([name, value]) => [
            name,
            value - (sample.controls?.[name] ?? 0),
          ])
        ),
        atlas: Object.fromEntries(
          Object.entries(after.atlas ?? {}).map(([name, value]) => [
            name,
            value - (sample.atlas?.[name] ?? 0),
          ])
        ),
        elevation: Object.fromEntries(
          Object.entries(after.elevation ?? {}).map(([name, value]) => [
            name,
            value - (sample.elevation?.[name] ?? 0),
          ])
        ),
        elevationModel: Object.fromEntries(
          Object.entries(after.elevationModel ?? {}).map(([name, value]) => [
            name,
            value - (sample.elevationModel?.[name] ?? 0),
          ])
        ),
        terrainSummary: Object.fromEntries(
          Object.entries(after.terrainSummary ?? {}).map(([name, value]) => [
            name,
            value - (sample.terrainSummary?.[name] ?? 0),
          ])
        ),
        timestamp,
        cpuMs,
        intervalMs,
        pointCount: after.pointCount,
        updatedPoints: after.transformedPoints - sample.transformedPoints,
        interpolationEvaluations:
          after.interpolationEvaluations - sample.interpolationEvaluations,
        memoryGrowths: after.memoryGrowths - sample.memoryGrowths,
        memoryBytes: after.memoryBytes,
        bufferBytes,
        textureBytes,
        fullUploads,
        partialUploads,
        computedQuads,
        sorts,
        viewRebuilds,
        batches,
        drawCalls: batches,
        pageSwitches: batches,
        copiedVertexBytes: 0,
        cornerBytes,
        paintBytes,
        orderBytes,
        createdGPUResources: created - createdBefore,
        freedGPUResources: freed - freedBefore,
        imagePixelBytes,
        imageReservedBytes,
      };
    },
  };
};

/** Internal opt-in recorder, never constructed by the ordinary map factory. */
export type Meter = ReturnType<typeof createMeter>;

/** @typeParam T ABI shape. @param raw Original exports. @param meter Opt-in recorder.
 * @returns A separate export table; memory and statistics retain their identity. */
export const instrumentExports = <T extends object>(raw: T, meter: Meter): T =>
  Object.fromEntries(
    Object.entries(raw).map(([name, value]) => [
      name,
      typeof value === 'function' && name !== 'gm_points_statistics'
        ? (...args: number[]) => meter.call(name, () => value(...args))
        : value,
    ])
  ) as T;
