// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointId } from './types.ts';
import type { PointHeightContext } from './height-context.ts';
import type { Meter } from './measurement.ts';
import type { PointHistoryMetadata } from './point-history-types.ts';
import type {
  PointLiveStoreSnapshot,
  PointLiveStoreBatch,
  PointLiveStorePoint,
  PointLiveStoreOperation,
} from './point-live-store-types.ts';
import { validatePointHeight } from './height.ts';
import {
  encodePointScalarAttributes,
  pointInputTextBytes,
} from './point-scalar-input.ts';
import * as L from './layout.ts';

const maximumBytes = 64 * 1024 * 1024;
const emptyBytes = new Uint8Array();
const kinds = ['sample', 'instant', 'interval'] as const;
const interpolations = ['application', 'linear', 'step', 'discrete'] as const;
const bases = ['source', 'constant', 'arrival', 'timeless'] as const;
const placements = [
  'absolute',
  'clamp-to-terrain',
  'relative-to-terrain',
] as const;
const align = (size: number): number => Math.ceil(size / 8) * 8;

/** Count an encoded admission unit after it was copied into native input storage.
 * @param meter Optional runtime observer. @param bytes Valid encoder-produced wire.
 * @remarks Counts submitted rows/bytes, including native rejection. Only receipt
 * headers are visited; caller point getters and native observations are not read.
 * These logical transfer amounts are not JS allocation or retained-memory totals. */
export const observePointLiveInput = (
  meter: Meter | undefined,
  bytes: Uint8Array
): void => {
  if (!meter?.enabled) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const receipts = view.getUint32(0, true);
  let rows = 0,
    at = L.LIVE_HEADER;
  for (let index = 0; index < receipts; ++index) {
    rows += view.getUint32(at + L.LIVE_RECEIPT_COUNT, true);
    at += view.getUint32(at, true);
  }
  meter.work('liveInputRows', rows);
  meter.work('liveInputBytes', bytes.length);
};

const record = (value: unknown): void => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new RangeError('Expected a live input object.');
};
const numeric = (value: unknown): number => {
  if (typeof value !== 'number')
    throw new RangeError('Expected a numeric live input field.');
  return value;
};
const nullable = (value: unknown): number | null =>
  value === null ? null : numeric(value);
const idBytes = (id: PointId): Uint8Array => {
  if (typeof id === 'string') return pointInputTextBytes(id);
  numeric(id);
  return emptyBytes;
};
const metadata = (
  value: PointHistoryMetadata | undefined
): PointHistoryMetadata | undefined => {
  if (value === undefined) return undefined;
  record(value);
  if (
    Object.keys(value).length !== 5 ||
    !kinds.includes(value.kind) ||
    !interpolations.includes(value.interpolation) ||
    !bases.includes(value.timeBasis) ||
    typeof value.endInclusive !== 'boolean'
  )
    throw new RangeError('Invalid live temporal metadata.');
  nullable(value.issuedUtcTimeMs);
  return value;
};

interface InputRow {
  readonly point: PointLiveStorePoint | null;
  readonly id: PointId;
  readonly event: number | null;
}
interface InputReceipt {
  readonly kind: number;
  readonly received: number;
  readonly event: number | null;
  readonly issued: number | null;
  readonly issuedProperty: boolean;
  readonly rows: readonly InputRow[];
}

const encode = (
  input: readonly InputReceipt[],
  context: PointHeightContext
): Uint8Array => {
  let total = L.LIVE_HEADER;
  const receipts = input.map((receipt) => {
    let size = L.LIVE_RECEIPT;
    total += size;
    const rows = receipt.rows.map((row) => {
      const id = idBytes(row.id),
        point = row.point;
      if (point !== null) record(point);
      const segment = point?.segment ?? null;
      const segmentBytes = segment === null ? emptyBytes : idBytes(segment);
      const height =
        point?.height === undefined
          ? undefined
          : validatePointHeight(point.height);
      const sourceMetadata = metadata(point?.metadata);
      const observed =
        point === null ? null : nullable(point.observedUtcTimeMs);
      const end =
        point?.endUtcTimeMs == null ? null : numeric(point.endUtcTimeMs);
      const attributes =
        point === null
          ? emptyBytes
          : encodePointScalarAttributes(point.attributes);
      const heightUnits = height?.reference.length ?? 0;
      const length =
        L.LIVE_RECORD +
        align(id.length) +
        align(segmentBytes.length) +
        align(heightUnits * 2) +
        attributes.length;
      total += length;
      size += length;
      if (total > maximumBytes)
        throw new RangeError('Live input exceeds the 64 MiB transport limit.');
      return {
        row,
        id,
        segment,
        segmentBytes,
        height,
        sourceMetadata,
        observed,
        end,
        attributes,
        heightUnits,
        length,
      };
    });
    if (total > maximumBytes)
      throw new RangeError('Live input exceeds the 64 MiB transport limit.');
    return { receipt, rows, size };
  });
  const bytes = new Uint8Array(total),
    view = new DataView(bytes.buffer);
  view.setUint32(0, receipts.length, true);
  let at = L.LIVE_HEADER;
  for (const { receipt, rows, size } of receipts) {
    view.setUint32(at, size, true);
    view.setUint32(at + L.LIVE_RECEIPT_KIND, receipt.kind, true);
    view.setUint32(at + L.LIVE_RECEIPT_COUNT, rows.length, true);
    view.setUint32(
      at + L.LIVE_RECEIPT_FLAGS,
      Number(receipt.event !== null) |
        (receipt.issuedProperty ? 2 : 0) |
        (receipt.issued === null ? 0 : 4),
      true
    );
    view.setFloat64(at + L.LIVE_RECEIPT_TIME, receipt.received, true);
    view.setFloat64(at + L.LIVE_RECEIPT_EVENT, receipt.event ?? 0, true);
    view.setFloat64(at + L.LIVE_RECEIPT_ISSUED, receipt.issued ?? 0, true);
    at += L.LIVE_RECEIPT;
    for (const value of rows) {
      const {
        row,
        id,
        segment,
        segmentBytes,
        height,
        sourceMetadata,
        observed,
        end,
        attributes,
        heightUnits,
        length,
      } = value;
      const point = row.point;
      let flags = row.event === null ? 0 : 1;
      if (observed !== null) flags |= 2;
      if (end !== null) flags |= 4;
      if (sourceMetadata?.issuedUtcTimeMs != null) flags |= 8;
      if (height) flags |= 16 | (height.value === null ? 0 : 32);
      if (sourceMetadata) flags |= 64 | (sourceMetadata.endInclusive ? 128 : 0);
      view.setUint32(at, length, true);
      view.setUint32(at + L.LIVE_OPERATION, point === null ? 1 : 0, true);
      view.setUint32(
        at + L.LIVE_ID_TYPE,
        typeof row.id === 'number' ? 1 : 2,
        true
      );
      view.setUint32(at + L.LIVE_ID_LENGTH, id.length, true);
      view.setFloat64(
        at + L.LIVE_ID_NUMBER,
        typeof row.id === 'number' ? row.id : 0,
        true
      );
      view.setFloat64(at + L.LIVE_EVENT, row.event ?? 0, true);
      view.setFloat64(at + L.LIVE_OBSERVED, observed ?? 0, true);
      view.setFloat64(at + L.LIVE_END, end ?? 0, true);
      view.setFloat64(
        at + L.LIVE_ISSUED,
        sourceMetadata?.issuedUtcTimeMs ?? 0,
        true
      );
      view.setUint32(at + L.LIVE_FLAGS, flags, true);
      if (point !== null) {
        view.setFloat64(at + L.LIVE_LONGITUDE, numeric(point.lng), true);
        view.setFloat64(at + L.LIVE_LATITUDE, numeric(point.lat), true);
        view.setFloat64(at + L.LIVE_Z, numeric(point.z), true);
      }
      view.setUint32(
        at + L.LIVE_SEGMENT_TYPE,
        segment === null ? 0 : typeof segment === 'number' ? 1 : 2,
        true
      );
      view.setUint32(at + L.LIVE_SEGMENT_LENGTH, segmentBytes.length, true);
      view.setFloat64(
        at + L.LIVE_SEGMENT_NUMBER,
        typeof segment === 'number' ? segment : 0,
        true
      );
      if (height) {
        view.setFloat64(at + L.LIVE_HEIGHT, height.value ?? 0, true);
        view.setUint32(
          at + L.LIVE_REFERENCE,
          context.referenceId(height.reference),
          true
        );
        view.setUint32(at + L.LIVE_REFERENCE_UNITS, heightUnits, true);
        view.setUint32(at + L.LIVE_UNIT, height.unit === 'feet' ? 1 : 0, true);
        view.setUint32(
          at + L.LIVE_PLACEMENT,
          placements.indexOf(height.placement),
          true
        );
      }
      if (sourceMetadata) {
        view.setUint32(
          at + L.LIVE_KIND,
          kinds.indexOf(sourceMetadata.kind),
          true
        );
        view.setUint32(
          at + L.LIVE_INTERPOLATION,
          interpolations.indexOf(sourceMetadata.interpolation),
          true
        );
        view.setUint32(
          at + L.LIVE_TIME_BASIS,
          bases.indexOf(sourceMetadata.timeBasis),
          true
        );
      }
      view.setUint32(at + L.LIVE_ATTRIBUTES, attributes.length, true);
      let tail = at + L.LIVE_RECORD;
      bytes.set(id, tail);
      tail += align(id.length);
      bytes.set(segmentBytes, tail);
      tail += align(segmentBytes.length);
      for (let index = 0; index < heightUnits; index++)
        view.setUint16(
          tail + index * 2,
          height!.reference.charCodeAt(index),
          true
        );
      tail += align(heightUnits * 2);
      bytes.set(attributes, tail);
      at += length;
    }
  }
  return bytes;
};

/** Encode new complete receipts once; native admission validates values and relationships.
 * @param input Complete framed snapshot group. @param context Destination height token context.
 * @returns Independent transport bytes, bounded to 64 MiB; no numeric state is retained. */
export const encodePointLiveSnapshots = (
  input: readonly PointLiveStoreSnapshot[],
  context: PointHeightContext
): Uint8Array => {
  if (!Array.isArray(input)) throw new RangeError('Expected a snapshot array.');
  return encode(
    input.map((snapshot: PointLiveStoreSnapshot) => {
      record(snapshot);
      if (!Array.isArray(snapshot.points))
        throw new RangeError('Expected complete live observations.');
      return {
        kind: 0,
        received: numeric(snapshot.receivedUtcTimeMs),
        event: nullable(snapshot.eventUtcTimeMs),
        issued:
          snapshot.issuedUtcTimeMs == null
            ? null
            : numeric(snapshot.issuedUtcTimeMs),
        issuedProperty: Object.hasOwn(snapshot, 'issuedUtcTimeMs'),
        rows: snapshot.points.map((point: PointLiveStorePoint) => {
          record(point);
          return { point, id: point.id, event: null };
        }),
      };
    }),
    context
  );
};

/** Encode explicit changes in wire order, resolving only an omitted operation event time.
 * @param input Complete operation batch. @param context Destination height tokens.
 * @returns Independent transport bytes; semantic admission is atomic in native code. */
export const encodePointLiveBatch = (
  input: PointLiveStoreBatch,
  context: PointHeightContext
): Uint8Array => {
  record(input);
  if (!Array.isArray(input.operations))
    throw new RangeError('Expected a live operation array.');
  const event = nullable(input.eventUtcTimeMs);
  return encode(
    [
      {
        kind: 1,
        received: numeric(input.receivedUtcTimeMs),
        event,
        issued: null,
        issuedProperty: false,
        rows: input.operations.map((operation: PointLiveStoreOperation) => {
          record(operation);
          const operationEvent =
            operation.eventUtcTimeMs === undefined
              ? event
              : nullable(operation.eventUtcTimeMs);
          if (operation.kind === 'delete')
            return { point: null, id: operation.id, event: operationEvent };
          if (operation.kind !== 'sample')
            throw new RangeError('Expected a sample or delete operation.');
          record(operation.point);
          return {
            point: operation.point,
            id: operation.point.id,
            event: operationEvent,
          };
        }),
      },
    ],
    context
  );
};
