// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointHeightContext } from './height-context.ts';
import { validatePointHeight } from './height.ts';
import type { PointHistoryPoint } from './point-history-types.ts';
import type {
  PointLiveProjectionChange,
  PointLiveProjectionEncoder,
} from './point-live-projection-types.ts';
import {
  encodePointScalarAttributes,
  pointInputTextBytes,
} from './point-scalar-input.ts';
import * as L from './layout.ts';

const maximumBytes = 64 * 1024 * 1024;
const noBytes = new Uint8Array();
const align = (bytes: number): number => Math.ceil(bytes / 8) * 8;
const placementNames = [
  'absolute',
  'clamp-to-terrain',
  'relative-to-terrain',
] as const;
const identity = (value: unknown): string | number => {
  if (
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return value;
  throw new RangeError(
    'Expected a string or finite numeric projection identity.'
  );
};
const text = (value: string): Uint8Array => {
  if (value.length > maximumBytes)
    throw new RangeError('Projection input exceeds the 64 MiB limit.');
  return pointInputTextBytes(value);
};

/** Creates an input encoder using the destination runtime's height-reference tokens.
 * @param context Height-reference table shared with the receiving point source.
 * @returns An encoder whose weak observation identities survive successive calls.
 * @remarks Encoding validates and copies values only; it does not update a source
 * or retain a history. Observation tokens are local to this encoder's lifetime. */
export const createPointLiveProjectionEncoder = (
  context: PointHeightContext
): PointLiveProjectionEncoder => {
  const versions = new WeakMap<PointHistoryPoint, number>();
  let nextVersion = 1;
  return Object.freeze({
    encode: (changes: readonly PointLiveProjectionChange[]): Uint8Array => {
      if (!Array.isArray(changes) || changes.length > 100_000)
        throw new RangeError(
          'Projection input exceeds the 100,000 change limit.'
        );
      const addedVersions = new Map<PointHistoryPoint, number>();
      let total = L.PROJECTION_HEADER;
      const prepared = changes.map((change) => {
        if (!change || typeof change !== 'object')
          throw new RangeError('Expected a projection change.');
        const id = identity(change.id),
          idBytes = typeof id === 'string' ? text(id) : noBytes;
        const point = change.point,
          record = change.record;
        if ((point === null) !== (record === null))
          throw new RangeError(
            'A projection point and observation must be supplied together.'
          );
        let lifetime = 0,
          segment: string | number | null = null;
        if (point !== null) {
          if (
            !point ||
            typeof point !== 'object' ||
            Array.isArray(point) ||
            !record ||
            typeof record !== 'object'
          )
            throw new RangeError('Expected a complete projection observation.');
          lifetime = record.lifetime;
          if (!Number.isSafeInteger(lifetime) || lifetime <= 0)
            throw new RangeError(
              'Projection lifetime must be a positive safe integer.'
            );
          segment = record.segment === null ? null : identity(record.segment);
        }
        const segmentBytes =
          typeof segment === 'string' ? text(segment) : noBytes;
        const lng = point === null ? 0 : point.lng,
          lat = point === null ? 0 : point.lat,
          z = point === null ? 0 : point.z;
        if (
          point &&
          (point.id !== id ||
            ![lng, lat, z].every(Number.isFinite) ||
            Math.abs(lat) > 90)
        )
          throw new RangeError(
            'Invalid projection point coordinates or identity.'
          );
        const height =
          point?.height === undefined
            ? undefined
            : validatePointHeight(point.height);
        const attributes = point
          ? encodePointScalarAttributes(point.attributes)
          : noBytes;
        const size =
          L.PROJECTION_RECORD +
          align(idBytes.length) +
          align(segmentBytes.length) +
          attributes.length;
        total += size;
        if (total > maximumBytes)
          throw new RangeError('Projection input exceeds the 64 MiB limit.');
        let version = 0;
        if (point) {
          version = versions.get(point) ?? addedVersions.get(point) ?? 0;
          if (!version) {
            version = nextVersion + addedVersions.size;
            if (!Number.isSafeInteger(version))
              throw new RangeError(
                'Projection observation identity limit exceeded.'
              );
            addedVersions.set(point, version);
          }
        }
        return {
          id,
          idBytes,
          segment,
          segmentBytes,
          lifetime,
          lng,
          lat,
          z,
          height,
          attributes,
          size,
          version,
          remove: point === null,
        };
      });
      const bytes = new Uint8Array(total),
        view = new DataView(bytes.buffer);
      view.setUint32(0, prepared.length, true);
      let at = L.PROJECTION_HEADER;
      for (const entry of prepared) {
        view.setUint32(at, entry.size, true);
        view.setUint32(at + L.PROJECTION_OPERATION, Number(entry.remove), true);
        view.setUint32(
          at + L.PROJECTION_ID_TYPE,
          typeof entry.id === 'number' ? 1 : 2,
          true
        );
        view.setUint32(at + L.PROJECTION_ID_LENGTH, entry.idBytes.length, true);
        view.setFloat64(
          at + L.PROJECTION_ID_NUMBER,
          typeof entry.id === 'number' ? entry.id : 0,
          true
        );
        view.setFloat64(at + L.PROJECTION_LIFETIME, entry.lifetime, true);
        view.setUint32(
          at + L.PROJECTION_SEGMENT_TYPE,
          entry.segment === null
            ? 0
            : typeof entry.segment === 'number'
              ? 1
              : 2,
          true
        );
        view.setUint32(
          at + L.PROJECTION_SEGMENT_LENGTH,
          entry.segmentBytes.length,
          true
        );
        view.setFloat64(
          at + L.PROJECTION_SEGMENT_NUMBER,
          typeof entry.segment === 'number' ? entry.segment : 0,
          true
        );
        view.setFloat64(at + L.PROJECTION_LONGITUDE, entry.lng, true);
        view.setFloat64(at + L.PROJECTION_LATITUDE, entry.lat, true);
        view.setFloat64(at + L.PROJECTION_Z, entry.z, true);
        view.setFloat64(
          at + L.PROJECTION_HEIGHT,
          entry.height?.value ?? 0,
          true
        );
        view.setUint32(
          at + L.PROJECTION_HEIGHT_FLAGS,
          entry.height ? 1 | (entry.height.value === null ? 0 : 2) : 0,
          true
        );
        view.setUint32(
          at + L.PROJECTION_REFERENCE,
          entry.height ? context.referenceId(entry.height.reference) : 0,
          true
        );
        view.setUint32(
          at + L.PROJECTION_UNIT,
          Number(entry.height?.unit === 'feet'),
          true
        );
        view.setUint32(
          at + L.PROJECTION_PLACEMENT,
          entry.height ? placementNames.indexOf(entry.height.placement) : 0,
          true
        );
        view.setUint32(
          at + L.PROJECTION_ATTRIBUTES,
          entry.attributes.length,
          true
        );
        view.setFloat64(at + L.PROJECTION_VERSION, entry.version, true);
        bytes.set(entry.idBytes, at + L.PROJECTION_RECORD);
        const segmentAt =
          at + L.PROJECTION_RECORD + align(entry.idBytes.length);
        bytes.set(entry.segmentBytes, segmentAt);
        bytes.set(
          entry.attributes,
          segmentAt + align(entry.segmentBytes.length)
        );
        at += entry.size;
      }
      for (const [point, version] of addedVersions)
        versions.set(point, version);
      nextVersion += addedVersions.size;
      return bytes;
    },
  });
};
