// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  EasingMode,
  InterpolationEasing,
  InterpolationOptions,
  ValueState,
  ValueUpdate,
} from './interpolation-types';
import * as L from './layout';
import type { GreatCircleUpdate, LngLat } from './types';

const curves = [
  'linear',
  'ease',
  'exponential',
  'quadratic',
  'cubic',
  'sine',
  'bounce',
  'back',
  'sigmoid',
] as const;
const modes: readonly EasingMode[] = ['in-out', 'in', 'out'];
const keys: readonly (readonly string[])[] = [
  [],
  ['power', 'mode'],
  ['exponent', 'mode'],
  ['mode'],
  ['mode'],
  ['amplitude', 'mode'],
  ['bounces', 'decay'],
  ['overshoot'],
  ['k', 'mid'],
];
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new RangeError('Expected interpolation options.');
  return value as Record<string, unknown>;
};
const number = (value: unknown): number => {
  if (typeof value !== 'number')
    throw new RangeError('Interpolation values must be numbers.');
  return value;
};

/** Write one value update directly into a generated native input record.
 * @param view Current native input memory. @param at Byte offset of a zeroed item.
 * @param input Value or partial update. @returns Written item flags.
 * @remarks Shape validation is performed here; native commands validate all numbers and derived endpoints.
 * The caller must not apply a partially written batch if validation throws. */
export const writeValue = (
  view: DataView,
  at: number,
  input: ValueUpdate<number>
): number => {
  const update = typeof input === 'number' ? { value: input } : object(input);
  if (
    Object.keys(update).some((key) => !['value', 'interpolation'].includes(key))
  )
    throw new RangeError('Unknown value update option.');
  let flags = 0;
  if ('value' in update) {
    flags |= L.ITEM_HAS_VALUE;
    view.setFloat64(at + L.ITEM_VALUE, number(update.value), true);
  }
  if ('interpolation' in update) {
    if (update.interpolation === null) flags |= L.ITEM_CLEAR;
    else {
      const config = object(update.interpolation);
      if (
        Object.keys(config).some(
          (key) => !['mode', 'durationMs', 'easing', 'path'].includes(key)
        ) ||
        !['feedback', 'feedforward'].includes(config.mode as string)
      )
        throw new RangeError('Invalid interpolation mode or setting.');
      flags |= L.ITEM_SET;
      view.setUint32(
        at + L.ITEM_MODE,
        config.mode === 'feedback' ? 1 : 2,
        true
      );
      view.setFloat64(at + L.ITEM_DURATION, number(config.durationMs), true);
      if ('path' in config) {
        const path = object(config.path);
        if (
          path.type !== 'arc' ||
          Object.keys(path).some((key) => !['type', 'height'].includes(key))
        )
          throw new RangeError('Invalid interpolation path.');
        view.setUint32(at + L.ITEM_PATH, 1, true);
        view.setFloat64(at + L.ITEM_HEIGHT, number(path.height), true);
      }
      const easing =
        'easing' in config ? object(config.easing) : { type: 'linear' };
      const curve = curves.indexOf(easing.type as (typeof curves)[number]);
      if (
        curve < 0 ||
        Object.keys(easing).some(
          (key) => key !== 'type' && !keys[curve].includes(key)
        )
      )
        throw new RangeError('Invalid easing curve or coefficient.');
      const mode =
        'mode' in easing ? modes.indexOf(easing.mode as EasingMode) : 0;
      if (mode < 0) throw new RangeError('Invalid easing direction.');
      const coefficient = (name: string, fallback: number): number =>
        name in easing ? number(easing[name]) : fallback;
      const p0 = [
        0,
        () => coefficient('power', 3),
        () => coefficient('exponent', 5),
        0,
        0,
        () => coefficient('amplitude', 1),
        () => coefficient('bounces', 3),
        () => coefficient('overshoot', 1.70158),
        () => coefficient('k', 10),
      ][curve];
      view.setUint32(at + L.ITEM_CURVE, curve, true);
      view.setUint32(at + L.ITEM_EASING_MODE, mode, true);
      view.setFloat64(
        at + L.ITEM_PARAM0,
        typeof p0 === 'function' ? p0() : p0,
        true
      );
      view.setFloat64(
        at + L.ITEM_PARAM1,
        curve === 6
          ? coefficient('decay', 0.5)
          : curve === 8
            ? coefficient('mid', 0.5)
            : 0,
        true
      );
    }
  }
  view.setUint32(at + L.ITEM_FLAGS, flags, true);
  return flags;
};

/** @param view Current native input memory. @param at Byte offset of a zeroed horizontal record.
 * @param input Coupled longitude/latitude update. @returns Written item flags.
 * @remarks Numerical validation and spherical calculations stay in Wasm.
 * The caller must not apply a partially written batch if validation throws. */
export const writeHorizontal = (
  view: DataView,
  at: number,
  input: GreatCircleUpdate
): number => {
  const update = object(input);
  if (
    update.path !== 'great-circle' ||
    Object.keys(update).some(
      (key) => !['path', 'value', 'interpolation'].includes(key)
    )
  )
    throw new RangeError('Invalid horizontal path.');
  const value = 'value' in update ? object(update.value) : undefined;
  if (update.interpolation && 'path' in object(update.interpolation))
    throw new RangeError(
      'Scalar paths cannot be used for great-circle coordinates.'
    );
  if (value && Object.keys(value).some((key) => !['lng', 'lat'].includes(key)))
    throw new RangeError('Invalid horizontal coordinate.');
  const flags = writeValue(view, at, {
    ...(value ? { value: number(value.lng) } : {}),
    ...('interpolation' in update
      ? { interpolation: update.interpolation as InterpolationOptions | null }
      : {}),
  });
  if (value) view.setFloat64(at + L.ITEM_SIZE, number(value.lat), true);
  return flags;
};

/** Decode a native value snapshot after all allocations have completed.
 * @param view Fresh memory view. @param at Generated VALUE_SIZE record offset. @returns Independent state. */
export const decodeValue = (view: DataView, at: number): ValueState<number> => {
  const read = (offset: number): number => view.getFloat64(at + offset, true);
  const mode = modes[view.getUint32(at + L.VALUE_EASING_MODE, true)];
  const p0 = read(L.VALUE_PARAM0),
    p1 = read(L.VALUE_PARAM1);
  const easing: InterpolationEasing = [
    { type: 'linear' },
    { type: 'ease', power: p0, mode },
    { type: 'exponential', exponent: p0, mode },
    { type: 'quadratic', mode },
    { type: 'cubic', mode },
    { type: 'sine', amplitude: p0, mode },
    { type: 'bounce', bounces: p0, decay: p1 },
    { type: 'back', overshoot: p0 },
    { type: 'sigmoid', k: p0, mid: p1 },
  ][view.getUint32(at + L.VALUE_CURVE, true)] as InterpolationEasing;
  const durationMs = read(L.VALUE_DURATION),
    saved = read(L.VALUE_CONFIG_DURATION);
  const configuration: InterpolationOptions | undefined =
    saved > 0
      ? {
          mode:
            view.getUint32(at + L.VALUE_MODE, true) === 2
              ? 'feedforward'
              : 'feedback',
          durationMs: saved,
          easing,
          ...(view.getUint32(at + L.VALUE_PATH, true) === 1
            ? { path: { type: 'arc' as const, height: read(L.VALUE_HEIGHT) } }
            : {}),
        }
      : undefined;
  return {
    current: read(L.VALUE_CURRENT),
    target: read(L.VALUE_TARGET),
    resolvedTarget: read(L.VALUE_RESOLVED),
    configuration,
    interpolation:
      durationMs > 0
        ? {
            from: read(L.VALUE_FROM),
            to: read(L.VALUE_RESOLVED),
            startTimeMs: read(L.VALUE_START),
            durationMs,
          }
        : undefined,
  };
};

/** @param view Fresh native output. @param at First of two value records.
 * @returns One coupled horizontal value, preserving its spherical endpoint. */
export const decodeHorizontal = (
  view: DataView,
  at: number
): ValueState<LngLat> => {
  const lng = decodeValue(view, at),
    lat = decodeValue(view, at + L.VALUE_SIZE);
  return {
    current: { lng: lng.current, lat: lat.current },
    target: { lng: lng.target, lat: lat.target },
    resolvedTarget: { lng: lng.resolvedTarget, lat: lat.resolvedTarget },
    configuration: lng.configuration,
    interpolation:
      lng.interpolation && lat.interpolation
        ? {
            from: { lng: lng.interpolation.from, lat: lat.interpolation.from },
            to: { lng: lng.interpolation.to, lat: lat.interpolation.to },
            startTimeMs: lng.interpolation.startTimeMs,
            durationMs: lng.interpolation.durationMs,
          }
        : undefined,
  };
};
