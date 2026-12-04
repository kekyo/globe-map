// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import type { PointHeightContext } from './height-context.ts';
import type { PointAttribute, PointId } from './types.ts';
import type {
  PointHistoryMetadata,
  PointHistoryPoint,
} from './point-history-types.ts';
import type {
  PointLiveStoreChange,
  PointLiveStoreRecord,
} from './point-live-store-types.ts';
import type { PointLiveEvaluationRow } from './point-live-evaluation-types.ts';
import * as L from './layout.ts';

const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const placements = [
  'absolute',
  'clamp-to-terrain',
  'relative-to-terrain',
] as const;
const kinds = ['sample', 'instant', 'interval'] as const;
const interpolations = ['application', 'linear', 'step', 'discrete'] as const;
const bases = ['source', 'constant', 'arrival', 'timeless'] as const;
const align = (value: number): number => Math.ceil(value / 8) * 8;

/** Decode an explicitly requested native slice.
 * @param core Owning runtime. @param context Original height reference context.
 * @param pointer Borrowed serialized slice. @param mode Native wire format.
 * @returns Detached immutable rows; ordinary projection must not use this boundary. */
export function readPointLiveRows(
  core: CoordinateCore,
  context: PointHeightContext,
  pointer: number,
  mode: 'selection' | 'changes'
): readonly PointLiveStoreChange[];
/** Decode explicitly requested evaluated observations.
 * @param core Owning runtime. @param context Original height reference context.
 * @param pointer Borrowed serialized evaluation slice.
 * @param mode Evaluation wire format and explicit readback boundary.
 * @returns Detached immutable evaluated values and provenance. */
export function readPointLiveRows(
  core: CoordinateCore,
  context: PointHeightContext,
  pointer: number,
  mode: 'evaluation' | 'projection'
): readonly PointLiveEvaluationRow[];
export function readPointLiveRows(
  core: CoordinateCore,
  context: PointHeightContext,
  pointer: number,
  mode: 'selection' | 'changes' | 'evaluation' | 'projection'
): readonly (PointLiveStoreChange | PointLiveEvaluationRow)[] {
  const changes = mode === 'changes',
    evaluation = mode === 'evaluation' || mode === 'projection';
  if (!pointer) throw new Error('Live selection query allocation failed.');
  const header = core.integers(pointer, 2),
    count = header[0],
    size = header[1];
  if (core.meter?.enabled) {
    // Count serialized output, including the header of an empty explicit query.
    const boundary =
      mode === 'projection'
        ? 'liveProjectionOutput'
        : evaluation
          ? 'liveEvaluationOutput'
          : 'liveSelectionOutput';
    core.meter.work(boundary + 'Rows', count);
    core.meter.work(boundary + 'Bytes', size);
  }
  const bytes = new Uint8Array(core.memory.buffer, pointer, size),
    view = new DataView(bytes.buffer, bytes.byteOffset, size);
  const result: (PointLiveStoreChange | PointLiveEvaluationRow)[] = [];
  let at = L.LIVE_HEADER;
  for (let index = 0; index < count; index++) {
    const length = view.getUint32(at, true),
      idLength = view.getUint32(at + L.LIVE_ID_LENGTH, true);
    let tail =
      at + (evaluation ? L.LIVE_EVALUATION_RECORD : L.LIVE_FRAME_RECORD);
    const pointId: PointId =
      view.getUint32(at + L.LIVE_ID_TYPE, true) === 1
        ? view.getFloat64(at + L.LIVE_ID_NUMBER, true)
        : decoder.decode(bytes.subarray(tail, tail + idLength));
    // Change identities use Map identity; the observation keeps its original zero sign.
    const id = pointId === 0 ? 0 : pointId;
    if (view.getUint32(at + L.LIVE_OPERATION, true)) {
      result.push(Object.freeze({ id, point: null, record: null }));
      at += length;
      continue;
    }
    tail += align(idLength);
    const segmentType = view.getUint32(at + L.LIVE_SEGMENT_TYPE, true),
      segmentLength = view.getUint32(at + L.LIVE_SEGMENT_LENGTH, true);
    const segment =
      segmentType === 0
        ? null
        : segmentType === 1
          ? view.getFloat64(at + L.LIVE_SEGMENT_NUMBER, true)
          : decoder.decode(bytes.subarray(tail, tail + segmentLength));
    tail +=
      align(segmentLength) +
      align(view.getUint32(at + L.LIVE_REFERENCE_UNITS, true) * 2);
    const end = tail + view.getUint32(at + L.LIVE_ATTRIBUTES, true);
    const attributes: Record<string, PointAttribute> = {};
    while (tail < end) {
      const keyLength = view.getUint32(tail + 4, true),
        type = view.getUint32(tail + 8, true);
      const valueLength = view.getUint32(tail + 12, true),
        valueStart = tail + 16 + keyLength;
      const key = decoder.decode(bytes.subarray(tail + 16, valueStart));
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
      tail += view.getUint32(tail, true);
    }
    const flags = view.getUint32(at + L.LIVE_FLAGS, true);
    const point: PointHistoryPoint = Object.freeze({
      id: pointId,
      lng: view.getFloat64(at + L.LIVE_LONGITUDE, true),
      lat: view.getFloat64(at + L.LIVE_LATITUDE, true),
      z: view.getFloat64(at + L.LIVE_Z, true),
      attributes: Object.freeze(attributes),
      ...(flags & 16
        ? {
            height: Object.freeze({
              value:
                flags & 32 ? view.getFloat64(at + L.LIVE_HEIGHT, true) : null,
              unit: view.getUint32(at + L.LIVE_UNIT, true)
                ? ('feet' as const)
                : ('meters' as const),
              reference: context.referenceName(
                view.getUint32(at + L.LIVE_REFERENCE, true)
              )!,
              placement:
                placements[view.getUint32(at + L.LIVE_PLACEMENT, true)],
            }),
          }
        : {}),
    });
    const metadata: PointHistoryMetadata | undefined =
      flags & 64
        ? Object.freeze({
            kind: kinds[view.getUint32(at + L.LIVE_KIND, true)],
            endInclusive: Boolean(flags & 128),
            interpolation:
              interpolations[view.getUint32(at + L.LIVE_INTERPOLATION, true)],
            timeBasis: bases[view.getUint32(at + L.LIVE_TIME_BASIS, true)],
            issuedUtcTimeMs:
              flags & 8 ? view.getFloat64(at + L.LIVE_ISSUED, true) : null,
          })
        : undefined;
    const record: PointLiveStoreRecord = Object.freeze({
      id: changes ? id : pointId,
      observedUtcTimeMs:
        flags & 2 ? view.getFloat64(at + L.LIVE_OBSERVED, true) : null,
      receivedUtcTimeMs: view.getFloat64(at + L.LIVE_RECEIVED, true),
      ageBasisUtcTimeMs: view.getFloat64(at + L.LIVE_AGE_BASIS, true),
      lifetime: view.getFloat64(at + L.LIVE_LIFETIME, true),
      segment,
      sequence: view.getFloat64(at + L.LIVE_SEQUENCE, true),
      generation: view.getFloat64(at + L.LIVE_GENERATION, true),
      continuitySegment: view.getFloat64(at + L.LIVE_CONTINUITY, true),
      ...(metadata ? { metadata } : {}),
    });
    result.push(
      evaluation
        ? Object.freeze({
            point,
            record: Object.freeze({
              ...record,
              interpolation: view.getUint32(
                at + L.LIVE_EVALUATION_INTERPOLATED,
                true
              )
                ? Object.freeze({
                    startUtcTimeMs: view.getFloat64(
                      at + L.LIVE_EVALUATION_START,
                      true
                    ),
                    endUtcTimeMs: view.getFloat64(
                      at + L.LIVE_EVALUATION_END,
                      true
                    ),
                  })
                : null,
            }),
          })
        : Object.freeze({ id, point, record })
    );
    at += length;
  }
  return Object.freeze(result);
}
