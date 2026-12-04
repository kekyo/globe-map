// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createCoreFacade, type CoordinateCore } from './core.ts';
import {
  cleanupRecordTime,
  createRecordTimeBorrow,
  type RecordTimeBorrow,
  type RecordTimeOwner,
} from './record-time-borrow.ts';
import type { PointHeightContext } from './height-context.ts';
import { releaseMethods, completeDisposal } from './disposal.ts';
import { validatePointHeight } from './height.ts';
import type { PointAttribute, PointId } from './types.ts';
import type {
  PointHistory,
  PointHistoryBuilder,
  PointHistoryEvaluation,
  PointHistoryFactory,
  PointHistoryInterpolation,
  PointHistoryMetadata,
  PointHistoryPoint,
  PointHistoryRecord,
  PointHistorySelection,
} from './point-history-types.ts';
import * as L from './layout.ts';
import {
  encodePointScalarAttributes,
  pointInputTextBytes,
} from './point-scalar-input.ts';

const maximumBytes = 64 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const noBytes = new Uint8Array();
const placementNames = [
  'absolute',
  'clamp-to-terrain',
  'relative-to-terrain',
] as const;
const kindNames = ['sample', 'instant', 'interval'] as const;
const interpolationNames = [
  'application',
  'linear',
  'step',
  'discrete',
] as const;
const basisNames = ['source', 'constant', 'arrival', 'timeless'] as const;
const statusNames = ['ready', 'empty', 'out-of-range'] as const;
const align = (bytes: number): number => Math.ceil(bytes / 8) * 8;
const validId = (id: PointId): void => {
  if (
    typeof id !== 'string' &&
    (typeof id !== 'number' || !Number.isFinite(id))
  )
    throw new RangeError(
      'Expected a string or finite numeric history identity.'
    );
};
const utc = (value: number): void => {
  if (!Number.isInteger(value) || Math.abs(value) > 8_640_000_000_000_000)
    throw new RangeError(
      'History timestamps must be integer UTC milliseconds within the Date range.'
    );
};
const duration = (value: number | null): number => {
  if (value === null) return -1;
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError(
      'Expected a nonnegative safe-integer history duration.'
    );
  return value;
};

/** Evaluates into an independently owned native frame without reading selected points.
 * @param core Owning runtime. @param history Validated native history handle.
 * @param time UTC instant. @param age Maximum age, or null. @param interpolation Application interpolation.
 * @param output Borrowed four-byte pointer destination, valid across memory growth.
 * @returns Owned selected frame. The caller must destroy it after a rejected adoption or final use. */
export const evaluatePointHistoryFrame = (
  core: CoordinateCore,
  history: number,
  time: number,
  age: number | null,
  interpolation: PointHistoryInterpolation | null,
  output: number
): number => {
  utc(time);
  if (
    interpolation !== null &&
    (!interpolation ||
      typeof interpolation !== 'object' ||
      Array.isArray(interpolation) ||
      Object.keys(interpolation).length !== 1 ||
      !Object.hasOwn(interpolation, 'maxGapMs') ||
      typeof interpolation.maxGapMs !== 'number' ||
      !Number.isSafeInteger(interpolation.maxGapMs) ||
      interpolation.maxGapMs < 0)
  )
    throw new RangeError('Invalid history interpolation.');
  const maximumAge = duration(age),
    gap = interpolation === null ? -1 : interpolation.maxGapMs;
  core.integers(output, 1)[0] = 0;
  const status = core.api.gm_history_evaluate(
    history,
    time,
    maximumAge,
    gap,
    output
  );
  if (status)
    throw status < 0
      ? new RangeError('Invalid history evaluation.')
      : new Error('History evaluation allocation failed.');
  return core.integers(output, 1)[0];
};
const metadataFlags = (metadata: PointHistoryMetadata | undefined): number => {
  if (metadata === undefined) return 0;
  if (
    !metadata ||
    typeof metadata !== 'object' ||
    Array.isArray(metadata) ||
    Object.keys(metadata).length !== 5 ||
    !kindNames.includes(metadata.kind) ||
    typeof metadata.endInclusive !== 'boolean' ||
    !interpolationNames.includes(metadata.interpolation) ||
    !basisNames.includes(metadata.timeBasis)
  )
    throw new RangeError('Invalid history metadata.');
  if (metadata.issuedUtcTimeMs !== null) utc(metadata.issuedUtcTimeMs);
  return (
    16 |
    (metadata.issuedUtcTimeMs === null ? 0 : 2) |
    (metadata.endInclusive ? 64 : 0)
  );
};

interface HistoryOwner {
  readonly core: CoordinateCore;
  readonly context: PointHeightContext;
  pointer: number;
  readonly borrow: RecordTimeBorrow;
  readonly queryActive: () => void;
}
const owners = new WeakMap<PointHistory, HistoryOwner>();

/** Resolve a finite time source without entering native code or invoking public getters.
 * @param core Destination runtime. @param context Destination map context.
 * @param history Registered finite owner. @returns Shared borrow identity.
 * @remarks Unlike other history handles, legitimate facades of the same heap are accepted. */
export const pointHistoryTimeOwner = (
  core: CoordinateCore,
  context: PointHeightContext,
  history: PointHistory
): RecordTimeOwner => {
  const owner = owners.get(history);
  if (
    !owner ||
    owner.core.memory !== core.memory ||
    owner.context.registry !== context.registry
  )
    throw new RangeError('History belongs to a different native runtime.');
  owner.borrow.active();
  return owner;
};

/** Resolve an opaque history only on the runtime and token table which created it.
 * @param core Destination heap. @param context Destination height tokens. @param history Owned history.
 * @returns Borrowed native handle. Foreign or disposed histories are rejected. */
export const pointHistoryHandle = (
  core: CoordinateCore,
  context: PointHeightContext,
  history: PointHistory
): number => {
  const owner = owners.get(history);
  if (
    !owner ||
    owner.core !== core ||
    owner.context.registry !== context.registry
  )
    throw new RangeError('History belongs to a different native runtime.');
  if (!owner.pointer) throw new Error('History has been disposed.');
  return owner.pointer;
};

/** Decode an explicitly requested native selection. Ordinary playback never calls this boundary.
 * @param core Owning heap. @param context Height token names. @param pointer Frame output buffer.
 * @returns Detached original points and provenance. */
export const readPointHistoryFrame = (
  core: CoordinateCore,
  context: PointHeightContext,
  pointer: number
): {
  readonly points: readonly PointHistoryPoint[];
  readonly records: readonly PointHistorySelection[];
} => {
  if (!pointer) throw new Error('History query allocation failed.');
  const header = core.integers(pointer, 2),
    count = header[0],
    total = header[1];
  const bytes = new Uint8Array(core.memory.buffer, pointer, total),
    view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const points: PointHistoryPoint[] = [],
    records: PointHistorySelection[] = [];
  let at = L.HISTORY_HEADER;
  for (let index = 0; index < count; index++) {
    const size = view.getUint32(at, true),
      idType = view.getUint32(at + L.HISTORY_ID_TYPE, true);
    const idLength = view.getUint32(at + L.HISTORY_ID_LENGTH, true),
      flags = view.getUint32(at + L.HISTORY_FLAGS, true);
    const id =
      idType === 1
        ? view.getFloat64(at + L.HISTORY_ID_NUMBER, true)
        : decoder.decode(
            bytes.subarray(
              at + L.HISTORY_FRAME_RECORD,
              at + L.HISTORY_FRAME_RECORD + idLength
            )
          );
    const attributes: Record<string, PointAttribute> = {};
    let attribute = at + align(L.HISTORY_FRAME_RECORD + idLength);
    const attributeEnd =
      attribute + view.getUint32(at + L.HISTORY_ATTRIBUTES, true);
    while (attribute < attributeEnd) {
      const keyLength = view.getUint32(attribute + 4, true),
        type = view.getUint32(attribute + 8, true);
      const valueLength = view.getUint32(attribute + 12, true),
        valueStart = attribute + 16 + keyLength;
      const key = decoder.decode(bytes.subarray(attribute + 16, valueStart));
      const value =
        type === 1
          ? null
          : type === 2
            ? bytes[valueStart] !== 0
            : type === 3
              ? view.getFloat64(valueStart, true)
              : decoder.decode(
                  bytes.subarray(valueStart, valueStart + valueLength)
                );
      Object.defineProperty(attributes, key, { value, enumerable: true });
      attribute += view.getUint32(attribute, true);
    }
    const point: PointHistoryPoint = Object.freeze({
      id,
      lng: view.getFloat64(at + L.HISTORY_LONGITUDE, true),
      lat: view.getFloat64(at + L.HISTORY_LATITUDE, true),
      z: view.getFloat64(at + L.HISTORY_Z, true),
      attributes: Object.freeze(attributes),
      ...(flags & 4
        ? {
            height: Object.freeze({
              value:
                flags & 8 ? view.getFloat64(at + L.HISTORY_HEIGHT, true) : null,
              unit: view.getUint32(at + L.HISTORY_UNIT, true)
                ? ('feet' as const)
                : ('meters' as const),
              reference: context.referenceName(
                view.getUint32(at + L.HISTORY_REFERENCE, true)
              )!,
              placement:
                placementNames[view.getUint32(at + L.HISTORY_PLACEMENT, true)],
            }),
          }
        : {}),
    });
    const selection: PointHistorySelection = Object.freeze({
      id,
      observedUtcTimeMs:
        flags & 32 ? null : view.getFloat64(at + L.HISTORY_TIME, true),
      lifetime: view.getUint32(at + L.HISTORY_LIFETIME, true),
      interpolation: view.getUint32(at + L.HISTORY_INTERPOLATED, true)
        ? Object.freeze({
            startUtcTimeMs: view.getFloat64(at + L.HISTORY_SPAN_START, true),
            endUtcTimeMs: view.getFloat64(at + L.HISTORY_SPAN_END, true),
          })
        : null,
      ...(flags & 16
        ? {
            metadata: Object.freeze({
              kind: kindNames[view.getUint32(at + L.HISTORY_KIND, true)],
              endInclusive: !!(flags & 64),
              interpolation:
                interpolationNames[
                  view.getUint32(at + L.HISTORY_INTERPOLATION, true)
                ],
              timeBasis:
                basisNames[view.getUint32(at + L.HISTORY_TIME_BASIS, true)],
              issuedUtcTimeMs:
                flags & 2 ? view.getFloat64(at + L.HISTORY_ISSUED, true) : null,
            }),
          }
        : {}),
    });
    points.push(point);
    records.push(selection);
    at += size;
  }
  core.meter?.work('historyOutputPoints', count);
  return { points: Object.freeze(points), records: Object.freeze(records) };
};

/** Prepare finite-history construction on an initialized map runtime.
 * @param core Owned-by-map native heap. @param context Borrowed stable height-token owner.
 * @returns A factory and its map-owned cleanup operation. */
export const createPointHistoryFactory = (
  core: CoordinateCore,
  context: PointHeightContext
): PointHistoryFactory & { readonly dispose: () => void } => {
  const raw = createCoreFacade(core, undefined);
  const releases = new Set<() => void>();
  let disposed = false,
    query = 0,
    queryCapacity = 0;
  const active = (): void => {
    if (disposed) throw new Error('History factory has been disposed.');
  };
  const queryBuffer = (bytes: number): number => {
    if (bytes > maximumBytes)
      throw new RangeError('History query exceeds the ownership limit.');
    if (bytes > queryCapacity) {
      const next = core.allocate(Math.max(8, bytes));
      if (query) core.api.free(query);
      query = next;
      queryCapacity = Math.max(8, bytes);
    }
    return query;
  };
  const wrap = (pointer: number): PointHistory => {
    const owner: HistoryOwner = {
      core,
      context,
      pointer,
      queryActive: () => owner.borrow.active(),
      borrow: createRecordTimeBorrow(
        () => {
          handle();
        },
        () =>
          cleanupRecordTime(core, 'gm_history_destroy', () =>
            raw.api.gm_history_destroy(pointer)
          )
      ),
    };
    const info = [...core.doubles(core.api.gm_history_info(pointer), 10)];
    let times: readonly number[] | undefined;
    const handle = (): number => {
      active();
      if (!owner.pointer) throw new Error('History has been disposed.');
      return owner.pointer;
    };
    const dispose = (): void => {
      if (!owner.pointer) return;
      // Instrumentation can close the owner before an entered ABI runs.
      // Invalidate its public handle now, but retain storage until its borrow unwinds.
      owner.pointer = 0;
      releases.delete(dispose);
      owner.borrow.retire();
    };
    const history: PointHistory = Object.freeze({
      recordCount: info[0],
      conflictCount: info[1],
      range: info[3]
        ? Object.freeze({ startUtcTimeMs: info[4], endUtcTimeMs: info[5] })
        : null,
      latestUtcTimeMs: info[6] ? info[7] : null,
      get recordTimes(): readonly number[] {
        const native = handle();
        times ??= Object.freeze([
          ...core.doubles(
            core.api.gm_history_times_pointer(native),
            core.api.gm_history_times_count(native)
          ),
        ]);
        return times;
      },
      adjacentRecordTime: (
        time: number,
        direction: 'previous' | 'next'
      ): number | null => {
        const native = handle();
        if (
          !Number.isFinite(time) ||
          Math.abs(time) > 8_640_000_000_000_000 ||
          (direction !== 'previous' && direction !== 'next')
        )
          throw new RangeError('Invalid adjacent history time query.');
        owner.borrow.acquire();
        try {
          const address = core.api.gm_history_adjacent(
            native,
            time,
            direction === 'previous' ? -1 : 1
          );
          handle();
          if (!address) throw new Error('History time query failed.');
          // Read the current heap after instrumentation, then detach before work hooks.
          const output = core.doubles(address, 2);
          const present = output[0],
            result = present ? output[1] : null;
          core.meter?.work('historyAdjacentCandidates', present);
          core.meter?.work('historyAdjacentOutputBytes', 16);
          handle();
          return result;
        } finally {
          owner.borrow.release();
        }
      },
      hasId: (id: PointId): boolean => {
        const native = handle();
        validId(id);
        const text = typeof id === 'string' ? pointInputTextBytes(id) : noBytes;
        const buffer = queryBuffer(text.length);
        if (text.length)
          new Uint8Array(core.memory.buffer, buffer, text.length).set(text);
        return !!core.api.gm_history_contains(
          native,
          typeof id === 'string' ? 2 : 1,
          typeof id === 'number' ? id : 0,
          buffer,
          text.length
        );
      },
      evaluate: (
        time: number,
        age: number | null,
        interpolation: PointHistoryInterpolation | null = null
      ): PointHistoryEvaluation => {
        const native = handle();
        const frame = evaluatePointHistoryFrame(
          core,
          native,
          time,
          age,
          interpolation,
          queryBuffer(4)
        );
        try {
          const frameInfo = [
            ...core.doubles(core.api.gm_history_frame_info(frame), 6),
          ];
          return Object.freeze({
            utcTimeMs: time,
            status: statusNames[frameInfo[1]],
            expiredCount: frameInfo[3],
            ...readPointHistoryFrame(
              core,
              context,
              core.api.gm_history_frame_read(frame, 0, frameInfo[2])
            ),
          });
        } finally {
          core.api.gm_history_frame_destroy(frame);
        }
      },
      ...releaseMethods(dispose),
    });
    owners.set(history, owner);
    releases.add(dispose);
    return history;
  };
  const begin = (): PointHistoryBuilder => {
    active();
    let pointer = core.api.gm_history_create();
    let acceptedRecords = 0;
    if (!pointer) throw new Error('History allocation failed.');
    const segments = new Map<string | number, number>();
    const handle = (): number => {
      active();
      if (!pointer)
        throw new Error('History builder has been disposed or finished.');
      return pointer;
    };
    const dispose = (): void => {
      if (!pointer) return;
      core.api.gm_history_destroy(pointer);
      pointer = 0;
      segments.clear();
      releases.delete(dispose);
    };
    releases.add(dispose);
    return Object.freeze({
      append: (records: readonly PointHistoryRecord[]): void => {
        const native = handle();
        if (!Array.isArray(records))
          throw new RangeError('Expected a history record array.');
        const addedSegments = new Map<string | number, number>();
        const prepared = records.map((record, recordIndex) => {
          try {
            if (
              !record ||
              typeof record !== 'object' ||
              !['sample', 'delete', 'timeless'].includes(record.kind)
            )
              throw new RangeError('Invalid history record.');
            validId(record.id);
            const id =
              typeof record.id === 'string'
                ? pointInputTextBytes(record.id)
                : noBytes;
            if (record.kind !== 'timeless') utc(record.utcTimeMs);
            if (record.kind === 'sample' && record.endUtcTimeMs !== null)
              utc(record.endUtcTimeMs);
            const point = record.kind === 'delete' ? undefined : record.point;
            if (
              point &&
              (point.id !== record.id ||
                ![point.lng, point.lat, point.z].every(Number.isFinite) ||
                Math.abs(point.lat) > 90)
            )
              throw new RangeError(
                'Invalid history point coordinates or identity.'
              );
            if (!point && record.kind !== 'delete')
              throw new RangeError(
                'History observation needs a complete point.'
              );
            const attributes = point
              ? encodePointScalarAttributes(point.attributes)
              : noBytes;
            const height =
              point?.height === undefined
                ? undefined
                : validatePointHeight(point.height);
            const metadata =
              record.kind === 'delete' ? undefined : record.metadata;
            let flags = metadataFlags(metadata);
            if (height) flags |= 4 | (height.value === null ? 0 : 8);
            if (record.kind === 'timeless') flags |= 32;
            if (record.kind === 'sample' && record.endUtcTimeMs !== null)
              flags |= 1;
            let segment = 0;
            if (record.kind === 'sample' && record.segment !== null) {
              if (
                typeof record.segment !== 'string' &&
                (typeof record.segment !== 'number' ||
                  !Number.isFinite(record.segment))
              )
                throw new RangeError('Invalid history segment.');
              if (typeof record.segment === 'string')
                pointInputTextBytes(record.segment);
              segment =
                segments.get(record.segment) ??
                addedSegments.get(record.segment) ??
                segments.size + addedSegments.size + 1;
              if (!segments.has(record.segment))
                addedSegments.set(record.segment, segment);
            }
            const size =
              align(L.HISTORY_RECORD + id.length) + attributes.length;
            return {
              record,
              id,
              point,
              attributes,
              height,
              metadata,
              flags,
              segment,
              size,
            };
          } catch (error) {
            throw Object.assign(
              error instanceof Error ? error : new RangeError(String(error)),
              { recordIndex: acceptedRecords + recordIndex }
            );
          }
        });
        const total =
          L.HISTORY_HEADER +
          prepared.reduce((sum, record) => sum + record.size, 0);
        if (total > maximumBytes)
          throw new RangeError(
            'History input exceeds the 64 MiB ownership limit.'
          );
        const bytes = new Uint8Array(total),
          view = new DataView(bytes.buffer);
        view.setUint32(0, prepared.length, true);
        let at = L.HISTORY_HEADER;
        for (const entry of prepared) {
          const { record, point, height, metadata } = entry;
          view.setUint32(at, entry.size, true);
          view.setUint32(
            at + L.HISTORY_OPERATION,
            Number(record.kind === 'delete'),
            true
          );
          view.setUint32(
            at + L.HISTORY_ID_TYPE,
            typeof record.id === 'string' ? 2 : 1,
            true
          );
          view.setUint32(at + L.HISTORY_ID_LENGTH, entry.id.length, true);
          view.setFloat64(
            at + L.HISTORY_ID_NUMBER,
            typeof record.id === 'number' ? record.id : 0,
            true
          );
          view.setFloat64(
            at + L.HISTORY_TIME,
            record.kind === 'timeless' ? 0 : record.utcTimeMs,
            true
          );
          view.setFloat64(
            at + L.HISTORY_END,
            record.kind === 'sample' ? (record.endUtcTimeMs ?? 0) : 0,
            true
          );
          view.setFloat64(
            at + L.HISTORY_ISSUED,
            metadata?.issuedUtcTimeMs ?? 0,
            true
          );
          view.setFloat64(at + L.HISTORY_LONGITUDE, point?.lng ?? 0, true);
          view.setFloat64(at + L.HISTORY_LATITUDE, point?.lat ?? 0, true);
          view.setFloat64(at + L.HISTORY_Z, point?.z ?? 0, true);
          view.setFloat64(at + L.HISTORY_HEIGHT, height?.value ?? 0, true);
          view.setUint32(at + L.HISTORY_SEGMENT, entry.segment, true);
          view.setUint32(at + L.HISTORY_FLAGS, entry.flags, true);
          view.setUint32(
            at + L.HISTORY_REFERENCE,
            height ? context.referenceId(height.reference) : 0,
            true
          );
          view.setUint32(
            at + L.HISTORY_UNIT,
            Number(height?.unit === 'feet'),
            true
          );
          view.setUint32(
            at + L.HISTORY_PLACEMENT,
            height ? placementNames.indexOf(height.placement) : 0,
            true
          );
          view.setUint32(
            at + L.HISTORY_KIND,
            metadata ? kindNames.indexOf(metadata.kind) : 0,
            true
          );
          view.setUint32(
            at + L.HISTORY_INTERPOLATION,
            metadata ? interpolationNames.indexOf(metadata.interpolation) : 0,
            true
          );
          view.setUint32(
            at + L.HISTORY_TIME_BASIS,
            metadata ? basisNames.indexOf(metadata.timeBasis) : 0,
            true
          );
          view.setUint32(
            at + L.HISTORY_ATTRIBUTES,
            entry.attributes.length,
            true
          );
          bytes.set(entry.id, at + L.HISTORY_RECORD);
          bytes.set(
            entry.attributes,
            at + align(L.HISTORY_RECORD + entry.id.length)
          );
          at += entry.size;
        }
        const input = core.api.gm_history_reserve(native, total);
        if (!input) throw new Error('History input allocation failed.');
        new Uint8Array(core.memory.buffer, input, total).set(bytes);
        core.meter?.work('historyInputRecords', prepared.length);
        core.meter?.work('historyInputBytes', total);
        const status = core.api.gm_history_append(native, total);
        if (status)
          throw status < 0
            ? Object.assign(
                new RangeError(
                  core.api.gm_history_error(native) === 2
                    ? 'An ID cannot mix timeless and timed records.'
                    : `Invalid history record ${acceptedRecords - status - 1}.`
                ),
                { recordIndex: acceptedRecords - status - 1 }
              )
            : new Error('History allocation or capacity limit exceeded.');
        acceptedRecords += records.length;
        for (const [name, token] of addedSegments) segments.set(name, token);
      },
      finish: (): PointHistory => {
        const native = handle(),
          status = core.api.gm_history_seal(native);
        if (status)
          throw status < 0
            ? Object.assign(
                new RangeError(
                  core.api.gm_history_error(native) === 3
                    ? `History records overlap at record ${-status - 1}.`
                    : `Invalid history record ${-status - 1}.`
                ),
                { recordIndex: -status - 1 }
              )
            : new Error('History allocation or capacity limit exceeded.');
        const history = wrap(native);
        pointer = 0;
        segments.clear();
        releases.delete(dispose);
        return history;
      },
      ...releaseMethods(dispose),
    });
  };
  return Object.freeze({
    beginPointHistory: begin,
    createPointHistory: (
      records: readonly PointHistoryRecord[]
    ): PointHistory => {
      const builder = begin();
      try {
        builder.append(records);
        return builder.finish();
      } finally {
        builder.release();
      }
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      const buffer = query;
      query = 0;
      queryCapacity = 0;
      completeDisposal([
        ...releases,
        () => {
          if (buffer)
            cleanupRecordTime(core, 'free', () => raw.api.free(buffer));
        },
      ]);
    },
  });
};
