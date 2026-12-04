// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core';
import type {
  PointAttribute,
  PointId,
  PointInput,
  PointSnapshotInput,
  PointPosition,
  PointState,
  PointSnapshot,
  PointUpdate,
  PointAttributeUpdate,
} from './types';
import * as L from './layout';
import {
  writeValue,
  decodeValue,
  writeHorizontal,
  decodeHorizontal,
} from './interpolation';
import type { ValueUpdate } from './types';
import type { PointHeightState } from './point-placement-types.ts';
import type { PointHeightContext } from './height-context.ts';
import { validatePointPlacement } from './point-placement.ts';

/** Scene-owned token translation without exposing correction grids or lifetime operations. */
export type PointHeightTokens = Pick<
  PointHeightContext,
  'referenceId' | 'referenceName' | 'modelId' | 'modelName'
>;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const coordinateNames = ['lng', 'lat', 'z'] as const;
const noBytes = new Uint8Array();
const align = (bytes: number): number => Math.ceil(bytes / 8) * 8;
const placementModes = [
  'absolute',
  'clamp-to-terrain',
  'relative-to-terrain',
] as const;
const heightStatuses = [
  'pending',
  'resolved',
  'reference-mismatch',
  'correction-unavailable',
  'invalid-height',
  'missing',
  'surface-unavailable',
] as const;
const surfaceStatuses = [
  'base',
  'valid',
  'no-data',
  'outside',
  'previous',
  'parent',
  'parent-previous',
] as const;
const stringBytes = (value: string): Uint8Array => {
  const bytes = encoder.encode(value);
  if (decoder.decode(bytes) !== value)
    throw new RangeError('Strings must contain valid Unicode.');
  return bytes;
};

/** Reusable transport borrowed from a native feature owner.
 * @param core Coordinate heap. @param owner Feature owner.
 * @param context Optional scene token table; omission supports legacy direct values and unknown references.
 * @returns Serialization and decoding boundary.
 * @remarks Performs format checks only; feature identity, coordinates and patch semantics are validated in C. */
export const createPointTransport = (
  core: CoordinateCore,
  owner: number,
  context?: PointHeightTokens
) => {
  let output = 0,
    outputCapacity = 0;
  const encodeRecords = (
    op: number,
    points: readonly (
      PointInput | PointUpdate | PointSnapshotInput | { readonly id: PointId }
    )[],
    timestampMs: number
  ): number => {
    const records = points.map((point) => {
      if (
        !point ||
        (typeof point.id !== 'string' && typeof point.id !== 'number')
      )
        throw new RangeError('Invalid point ID type.');
      const id = typeof point.id === 'string' ? stringBytes(point.id) : noBytes;
      const replacement = op === L.REPLACE;
      const allowed = replacement
        ? [
            'id',
            'lng',
            'lat',
            'z',
            'attributes',
            'resetGeneration',
            'placement',
          ]
        : [
            'id',
            'lng',
            'lat',
            'z',
            'horizontal',
            'attributes',
            'removeAttributes',
            'placement',
          ];
      if (Object.keys(point).some((key) => !allowed.includes(key)))
        throw new RangeError('Unknown point command option.');
      let flags = 0;
      const placement =
        'placement' in point
          ? validatePointPlacement(point.placement)
          : undefined;
      let reference = 0,
        model = 0;
      if (placement) {
        if (placement.reference !== null) {
          if (context) reference = context.referenceId(placement.reference);
          else if (placement.reference === 'unknown') reference = 0xffffffff;
          else
            throw new RangeError(
              'Named height references require a scene context.'
            );
        }
        if (placement.correctionId !== null) {
          if (!context)
            throw new RangeError('Height corrections require a scene context.');
          model = context.modelId(placement.correctionId);
        }
        flags |= L.PLACEMENT;
      }
      if (replacement) {
        const snapshot = point as PointSnapshotInput;
        if (coordinateNames.some((axis) => typeof snapshot[axis] !== 'number'))
          throw new RangeError('Snapshot coordinates must be plain numbers.');
        if ('resetGeneration' in snapshot) {
          if (typeof snapshot.resetGeneration !== 'boolean')
            throw new RangeError('resetGeneration must be boolean.');
          if (snapshot.resetGeneration) flags |= L.RESET_GENERATION;
        }
      }
      const patch = point as PointUpdate;
      if ('horizontal' in point && ('lng' in point || 'lat' in point))
        throw new RangeError(
          'Horizontal and independent coordinates are mutually exclusive.'
        );
      const attributes: {
        key: Uint8Array;
        type: number;
        value: PointAttributeUpdate | Uint8Array;
        bytes: number;
        length: number;
      }[] = [];
      if ('attributes' in point) {
        if (
          !patch.attributes ||
          typeof patch.attributes !== 'object' ||
          Array.isArray(patch.attributes)
        )
          throw new RangeError('Attributes must be an object.');
        flags |= L.ATTRIBUTES;
        for (const [name, value] of Object.entries(patch.attributes)) {
          const key = stringBytes(name);
          let data: PointAttributeUpdate | Uint8Array = value,
            type: number,
            bytes: number;
          if (value === null) {
            type = 1;
            bytes = 0;
          } else if (typeof value === 'boolean') {
            type = 2;
            bytes = 1;
          } else if (typeof value === 'number') {
            type = 3;
            bytes = 8;
          } else if (typeof value === 'string') {
            data = stringBytes(value);
            type = 4;
            bytes = data.length;
          } else if (!replacement && typeof value === 'object') {
            type = 5;
            bytes = L.ITEM_SIZE;
          } else throw new RangeError('Invalid attribute type.');
          attributes.push({
            key,
            type,
            value: data,
            bytes,
            length: align(16 + key.length + bytes),
          });
        }
      }
      if ('removeAttributes' in point) {
        if (!Array.isArray(patch.removeAttributes))
          throw new RangeError('Attribute removals must be an array.');
        flags |= L.ATTRIBUTES;
        for (const name of patch.removeAttributes) {
          if (typeof name !== 'string')
            throw new RangeError('Attribute keys must be strings.');
          const key = stringBytes(name);
          attributes.push({
            key,
            type: 0,
            value: null,
            bytes: 0,
            length: align(16 + key.length),
          });
        }
      }
      const attributeLength = attributes.reduce(
        (sum, attribute) => sum + attribute.length,
        0
      );
      return {
        point,
        id,
        flags,
        placement,
        reference,
        model,
        attributes,
        attributeLength,
        length: L.RECORD + align(id.length) + attributeLength,
      };
    });
    const bytes =
      L.HEADER + records.reduce((sum, record) => sum + record.length, 0);
    core.meter?.work('pointInputRecords', points.length);
    core.meter?.work('intermediatePointRecords', records.length);
    core.meter?.work('pointEncodedBytes', bytes);
    core.meter?.work('pointInitializedBytes', bytes);
    const pointer = core.api.gm_state_reserve(owner, 0, bytes);
    if (!pointer) throw new Error('Point input allocation failed.');
    const view = new DataView(core.memory.buffer, pointer, bytes);
    const data = new Uint8Array(core.memory.buffer, pointer, bytes);
    data.fill(0);
    view.setUint32(0, bytes, true);
    view.setUint32(4, records.length, true);
    view.setUint32(L.BATCH_OP, op, true);
    let at = L.HEADER;
    for (const record of records) {
      const { point, id, length, attributeLength } = record;
      let flags = record.flags;
      view.setUint32(at + L.LENGTH, length, true);
      view.setUint32(at + L.OP, op, true);
      view.setFloat64(at + L.TIME, timestampMs, true);
      if (record.placement) {
        view.setUint32(
          at + L.PLACEMENT_ITEM,
          placementModes.indexOf(record.placement.mode),
          true
        );
        view.setUint32(
          at + L.PLACEMENT_ITEM + 4,
          Number(record.placement.heightPresent),
          true
        );
        view.setUint32(at + L.PLACEMENT_ITEM + 8, record.reference, true);
        view.setUint32(at + L.PLACEMENT_ITEM + 12, record.model, true);
      }

      view.setUint32(
        at + L.ID_TYPE,
        typeof point.id === 'number' ? 1 : 2,
        true
      );
      view.setFloat64(
        at + L.ID_NUMBER,
        typeof point.id === 'number' ? point.id : 0,
        true
      );
      view.setUint32(at + L.ID_OFFSET, L.RECORD, true);
      view.setUint32(at + L.ID_LENGTH, id.length, true);
      if (id.length) data.set(id, at + L.RECORD);
      // Numeric payloads go straight to the native input; no per-item byte arrays.
      for (let axis = 0; axis < coordinateNames.length; axis++) {
        const name = coordinateNames[axis];
        if (
          name in point &&
          writeValue(
            view,
            at + L.ITEMS + axis * L.ITEM_SIZE,
            (point as unknown as Record<string, ValueUpdate<number>>)[name]
          )
        )
          flags |= 1 << axis;
      }
      if (
        'horizontal' in point &&
        writeHorizontal(view, at + L.HORIZONTAL_ITEM, point.horizontal!)
      )
        flags |= L.HORIZONTAL;
      view.setUint32(at + L.FLAGS, flags, true);
      const attrOffset = L.RECORD + align(id.length);
      view.setUint32(at + L.ATTR_OFFSET, attrOffset, true);
      view.setUint32(at + L.ATTR_LENGTH, attributeLength, true);
      let attrAt = at + attrOffset;
      for (const attribute of record.attributes) {
        view.setUint32(attrAt, attribute.length, true);
        view.setUint32(attrAt + 4, attribute.key.length, true);
        view.setUint32(attrAt + 8, attribute.type, true);
        view.setUint32(attrAt + 12, attribute.bytes, true);
        if (attribute.key.length) data.set(attribute.key, attrAt + 16);
        const valueAt = attrAt + 16 + attribute.key.length;
        if (attribute.type === 2)
          view.setUint8(valueAt, Number(attribute.value));
        else if (attribute.type === 3)
          view.setFloat64(valueAt, attribute.value as number, true);
        else if (attribute.type === 4 && attribute.bytes)
          data.set(attribute.value as Uint8Array, valueAt);
        else if (attribute.type === 5)
          writeValue(view, valueAt, attribute.value as ValueUpdate<number>);
        attrAt += attribute.length;
      }
      at += length;
    }
    return bytes;
  };
  const encode: typeof encodeRecords = (op, points, timestampMs) =>
    core.meter
      ? core.meter.stage('pointEncoding', () =>
          encodeRecords(op, points, timestampMs)
        )
      : encodeRecords(op, points, timestampMs);
  // A record trap may append or remove rows between the compact probe and
  // ordinary encoding. Replay only the rows admitted by this invocation.
  const updateRows = (
    points: Parameters<typeof encodeRecords>[1],
    count: number
  ) => {
    const length = points.length;
    if (length < count)
      throw new RangeError('Point update row removed during encoding.');
    return length === count ? points : points.slice(0, count);
  };
  const longitudePlanes = (
    points: readonly { readonly id: PointId }[],
    count: number
  ): Float64Array | undefined => {
    const first = points[0];
    if (!first || typeof first !== 'object' || !('lng' in first)) return;
    let values: Float64Array | undefined;
    for (let index = 0; index < count; index++) {
      const point = points[index];
      if (!point || typeof point !== 'object') return;
      const prototype = Object.getPrototypeOf(point);
      if (prototype !== Object.prototype && prototype !== null) return;
      const id = Object.getOwnPropertyDescriptor(point, 'id')?.value;
      const lng = Object.getOwnPropertyDescriptor(point, 'lng')?.value;
      if (
        typeof id !== 'number' ||
        typeof lng !== 'number' ||
        Object.getOwnPropertyNames(point).length !== 2
      )
        return;
      // Snapshot before reserving native input: inspection of a later row may
      // enter user code, and heap growth invalidates previous native views.
      values ??= new Float64Array(count * 2);
      values[index] = id;
      values[count + index] = lng;
    }
    return values;
  };
  const reserveOutput = (bytes: number): void => {
    if (bytes <= outputCapacity) return;
    // The native allocator reserves at least 256 bytes. Request that minimum
    // explicitly so a drain that already fits is not mistaken for a size probe:
    // repeating a completed drain would discard its initial notifications.
    const capacity = Math.max(256, bytes);
    const candidate = core.api.gm_state_reserve(owner, 1, capacity);
    if (!candidate) throw new Error('Point output allocation failed.');
    output = candidate;
    outputCapacity = capacity;
  };
  const decode = (): {
    token: number;
    snapshot: PointSnapshot | undefined;
  }[] => {
    const view = new DataView(core.memory.buffer, output);
    const bytes = new Uint8Array(core.memory.buffer, output);
    const result: { token: number; snapshot: PointSnapshot | undefined }[] = [];
    let at = L.HEADER;
    for (let i = 0, count = view.getUint32(4, true); i < count; i++) {
      const length = view.getUint32(at, true);
      const token = view.getUint32(at + L.OUT_TOKEN, true);
      const fields = view.getUint32(at + L.OUT_FIELDS, true);
      if (!view.getUint32(at + L.OUT_EXISTS, true))
        result.push({ token, snapshot: undefined });
      else {
        const idLength = view.getUint32(at + L.OUT_ID_LENGTH, true);
        const id =
          view.getUint32(at + L.OUT_ID_TYPE, true) === 1
            ? view.getFloat64(at + L.OUT_ID_NUMBER, true)
            : decoder.decode(
                bytes.subarray(at + L.OUT_RECORD, at + L.OUT_RECORD + idLength)
              );
        const position = (offset: number): PointPosition => ({
          lng: view.getFloat64(at + offset, true),
          lat: view.getFloat64(at + offset + 8, true),
          z: view.getFloat64(at + offset + 16, true),
        });
        let height: PointHeightState | undefined;
        if (fields & L.FIELD_HEIGHT) {
          const mode =
            placementModes[view.getUint32(at + L.OUT_PLACEMENT, true)];
          const present = !!view.getUint32(at + L.OUT_PLACEMENT + 4, true);
          const reference = view.getUint32(at + L.OUT_PLACEMENT + 8, true);
          const model = view.getUint32(at + L.OUT_PLACEMENT + 12, true);
          const status =
            heightStatuses[view.getUint32(at + L.OUT_HEIGHT_STATUS, true)];
          const surfaceStatus =
            surfaceStatuses[view.getUint32(at + L.OUT_HEIGHT_SURFACE, true)];
          if (
            !mode ||
            !status ||
            !surfaceStatus ||
            (!context && (model || (reference && reference !== 0xffffffff)))
          )
            throw new Error(
              'Invalid native point height state or missing scene context.'
            );
          height = {
            inputMeters: present
              ? view.getFloat64(at + L.OUT_HEIGHT_INPUT, true)
              : null,
            placement: {
              mode,
              heightPresent: present,
              reference:
                reference === 0
                  ? null
                  : reference === 0xffffffff
                    ? 'unknown'
                    : (context!.referenceName(reference) ?? null),
              correctionId: model === 0 ? null : context!.modelName(model),
            },
            position:
              status === 'resolved' ? position(L.OUT_HEIGHT_POSITION) : null,
            status,
            surfaceStatus: mode === 'absolute' ? null : surfaceStatus,
          };
        }
        const attributes: Record<string, PointAttribute> = {};
        let attr = at + L.OUT_RECORD + align(idLength);
        const end = attr + view.getUint32(at + L.OUT_ATTR_LENGTH, true);
        while (attr < end) {
          const keyLength = view.getUint32(attr + 4, true),
            type = view.getUint32(attr + 8, true),
            valueLength = view.getUint32(attr + 12, true);
          const key = decoder.decode(
            bytes.subarray(attr + 16, attr + 16 + keyLength)
          );
          const start = attr + 16 + keyLength;
          const value =
            type === 1
              ? null
              : type === 2
                ? Boolean(bytes[start])
                : type === 3
                  ? view.getFloat64(start, true)
                  : decoder.decode(bytes.subarray(start, start + valueLength));
          Object.defineProperty(attributes, key, {
            value,
            enumerable: true,
            configurable: true,
            writable: true,
          });
          attr += view.getUint32(attr, true);
        }

        const numeric: Record<string, ReturnType<typeof decodeValue>> = {};
        const numericEnd =
          end + view.getUint32(at + L.OUT_NUMERIC_LENGTH, true);
        while (attr < numericEnd) {
          const keyLength = view.getUint32(attr + 4, true);
          const key = decoder.decode(
            bytes.subarray(
              attr + 8 + L.VALUE_SIZE,
              attr + 8 + L.VALUE_SIZE + keyLength
            )
          );
          Object.defineProperty(numeric, key, {
            value: decodeValue(view, attr + 8),
            enumerable: true,
            configurable: true,
            writable: true,
          });
          attr += view.getUint32(attr, true);
        }
        result.push({
          token,
          snapshot: {
            id,
            generation: view.getUint32(at + L.OUT_GENERATION, true),
            timestampMs: view.getFloat64(at + L.OUT_TIME, true),
            ...(height ? { height } : {}),
            ...(fields & L.FIELD_CURRENT
              ? { current: position(L.OUT_CURRENT) }
              : {}),
            ...(fields & L.FIELD_TARGET
              ? { target: position(L.OUT_TARGET) }
              : {}),
            ...(fields & L.FIELD_ATTRIBUTES ? { attributes } : {}),
            ...(fields & L.FIELD_INTERPOLATION
              ? {
                  interpolation: {
                    attributes: numeric,
                    lng: decodeValue(view, at + L.OUT_ITEMS),
                    lat: decodeValue(view, at + L.OUT_ITEMS + L.VALUE_SIZE),
                    z: decodeValue(view, at + L.OUT_ITEMS + L.VALUE_SIZE * 2),
                    horizontal: view.getUint32(at + L.OUT_HORIZONTAL, true)
                      ? decodeHorizontal(view, at + L.OUT_HORIZONTAL_ITEMS)
                      : undefined,
                  },
                }
              : {}),
          },
        });
      }
      at += length;
    }
    core.meter?.work('pointOutputRecords', result.length);
    return result;
  };
  return {
    encode,
    /** Return zero for the two numeric planes, otherwise the ordinary command length. */
    encodeUpdate: (
      points: Parameters<typeof encodeRecords>[1],
      timestampMs: number,
      count: number
    ) => {
      const write = () => {
        const compact = core.meter
          ? core.meter.stage('pointCompactProbe', () =>
              longitudePlanes(points, count)
            )
          : longitudePlanes(points, count);
        if (compact) {
          const transfer = () => {
            const pointer = core.api.gm_state_reserve(
              owner,
              0,
              compact.byteLength
            );
            if (!pointer) throw new Error('Point input allocation failed.');
            // `reserve` may grow Wasm memory. Construct the destination view
            // only after it returns, then copy the immutable JS snapshot.
            core.doubles(pointer, compact.length).set(compact);
          };
          if (core.meter) core.meter.stage('pointTransfer', transfer);
          else transfer();
          core.meter?.work('pointInputRecords', count);
          core.meter?.work('pointEncodedBytes', compact.byteLength);
          core.meter?.work('pointInitializedBytes', compact.byteLength);
          return 0;
        }
        return encodeRecords(L.UPDATE, updateRows(points, count), timestampMs);
      };
      return core.meter ? core.meter.stage('pointEncoding', write) : write();
    },
    encodeCompactReplay: (
      points: Parameters<typeof encodeRecords>[1],
      timestampMs: number,
      count: number
    ) => encode(L.UPDATE, updateRows(points, count), timestampMs),
    /** Queries only completed height evaluation, preserving the raw state query shape.
     * @param ids Source identities. @returns Height states in input order, with undefined for missing IDs. */
    queryHeights: (
      ids: readonly PointId[],
      drawing = 0
    ): (PointHeightState | undefined)[] => {
      const bytes = encode(
        L.QUERY,
        ids.map((id) => ({ id })),
        0
      );
      const query = () =>
        drawing
          ? core.api.gm_state_query_view_height(owner, bytes, drawing)
          : core.api.gm_state_query_height(owner, bytes);
      let required = query();
      if (!required) throw new RangeError('Invalid point height query.');
      if (required > outputCapacity) {
        reserveOutput(required);
        required = query();
        if (!required) throw new Error('Point height query retry failed.');
      }
      return decode().map(({ snapshot }) => snapshot?.height);
    },
    subscribe: (id: PointId, fields: number, drawing: number): number => {
      const bytes = encode(L.QUERY, [{ id }], 0);
      const token = drawing
        ? core.api.gm_state_subscribe_view(owner, bytes, fields, drawing)
        : core.api.gm_state_subscribe(owner, bytes, fields);
      if (!token) throw new Error('Unable to register point subscription.');
      return token;
    },
    drain: () => {
      let required = core.api.gm_state_drain(owner);
      if (!required) throw new Error('Point observation size overflow.');
      if (required > outputCapacity) {
        reserveOutput(required);
        required = core.api.gm_state_drain(owner);
        if (!required) throw new Error('Point observation retry failed.');
      }
      return { bytes: required, records: decode() };
    },
    /** Reserves all current subscription output before an atomic height-scene commit. */
    prepareCapture: (): void => {
      const bytes = core.api.gm_state_observation_size(owner);
      if (!bytes) throw new Error('Point observation size overflow.');
      reserveOutput(bytes);
    },
    query: (
      ids: readonly PointId[],
      timestampMs: number | undefined
    ): (PointState | undefined)[] => {
      const bytes = encode(
        L.QUERY,
        ids.map((id) => ({ id })),
        0
      );
      let required = core.api.gm_state_query(
        owner,
        bytes,
        timestampMs ?? 0,
        Number(timestampMs !== undefined)
      );
      if (!required) throw new RangeError('Invalid point query.');
      if (required > outputCapacity) {
        reserveOutput(required);
        required = core.api.gm_state_query(
          owner,
          bytes,
          timestampMs ?? 0,
          Number(timestampMs !== undefined)
        );
        if (!required) throw new Error('Point query retry failed.');
      }
      return decode().map(({ snapshot }) => snapshot as PointState | undefined);
    },
  };
};
