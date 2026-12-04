// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createExtrusionDeadlines } from './extrusion-deadlines.ts';
import type { CoordinateCore } from './core.ts';
import { decodeValue, writeValue } from './interpolation.ts';
import type { ValueUpdate } from './interpolation-types.ts';
import { ITEM_SIZE, VALUE_SIZE } from './layout.ts';
import type { createVectorCollection } from './vector-collection.ts';
import type { VectorId } from './vector-types.ts';

interface Command {
  readonly start: number;
  readonly end: number;
  readonly pointer: number;
}
const empty: ReadonlyMap<VectorId, number> = new Map();
const checkTime = (time: number) => {
  if (!Number.isFinite(time) || time < 0)
    throw new RangeError('Invalid extrusion scale time.');
};
// A current command and any not-yet-started commands in chronological order.
const lastAt = (commands: readonly Command[], time: number) => {
  let lo = 0,
    hi = commands.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (commands[mid].start <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
};

/** Owns independent, sparsely configured numeric commands for one extrusion layer.
 * @param core Geometry heap and native scalar interpolator. @param geometry Source membership.
 * @param frameTime Last shared scene tick. Future commands never advance that clock.
 * @returns Commands, projected state, current frame multipliers and native lifetime. */
export const createExtrusionFeatureScales = (
  core: CoordinateCore,
  geometry: ReturnType<typeof createVectorCollection>,
  frameTime: () => number
) => {
  const tracks = new Map<VectorId, Command[]>(),
    moving = new Set<VectorId>();
  const waiting = createExtrusionDeadlines();
  const visible = new Map<VectorId, number>(),
    changes = new Set<VectorId>();
  let published = empty,
    scratch = 0;
  let unsubscribe: (() => void) | undefined;
  const memory = () =>
    (scratch ||= core.allocate(Math.max(ITEM_SIZE, VALUE_SIZE)));
  const effective = (id: VectorId, scale: number) => {
    if (scale === 1) visible.delete(id);
    else visible.set(id, scale);
    if (scale === (published.get(id) ?? 1)) changes.delete(id);
    else changes.add(id);
  };
  const clear = (id: VectorId) => {
    const track = tracks.get(id);
    if (!track) return false;
    for (const command of track) core.api.free(command.pointer);
    tracks.delete(id);
    if (!tracks.size) {
      unsubscribe?.();
      unsubscribe = undefined;
    }
    moving.delete(id);
    waiting.set(id, undefined);
    effective(id, 1);
    return true;
  };
  const evaluate = (id: VectorId, track: Command[], time: number) => {
    const i = lastAt(track, time);
    if (i >= 0) {
      const current = track[i];
      effective(id, core.api.gm_extrusion_scale_at(current.pointer, time, 0));
      if (i)
        for (const expired of track.splice(0, i))
          core.api.free(expired.pointer);
    }
    const current = i < 0 ? undefined : track[0];
    if (current && time < current.end) {
      moving.add(id);
      waiting.set(id, undefined);
    } else {
      moving.delete(id);
      waiting.set(id, track[current ? 1 : 0]?.start);
    }
  };
  return {
    set: (id: VectorId, update: ValueUpdate<number>, time: number) => {
      checkTime(time);
      if (time < frameTime())
        throw new RangeError(
          'Extrusion scale command precedes the current frame.'
        );
      if (!geometry.owner(id)?.hasFeature(id))
        throw new RangeError('Unknown vector feature identity.');
      const buffer = memory();
      new Uint8Array(core.memory.buffer, buffer, ITEM_SIZE).fill(0);
      if (!writeValue(new DataView(core.memory.buffer), buffer, update)) return;
      const track = tracks.get(id) ?? [];
      const i = lastAt(track, time);
      const pointer = core.allocate(core.api.gm_extrusion_scale_size());
      const end = core.api.gm_extrusion_scale_plan(
        pointer,
        track[i]?.pointer ?? 0,
        buffer,
        time
      );
      if (end < 0) {
        core.api.free(pointer);
        throw new RangeError('Invalid extrusion scale command.');
      }
      const first = i >= 0 && track[i].start === time ? i : i + 1;
      for (const superseded of track.splice(first))
        core.api.free(superseded.pointer);
      track.push({ start: time, end, pointer });
      tracks.set(id, track);
      unsubscribe ??= geometry.onReplace(() => {
        for (const existing of tracks.keys())
          if (!geometry.owner(existing)?.hasFeature(existing)) clear(existing);
      });
      evaluate(id, track, frameTime());
    },
    get: (id: VectorId, time: number | undefined) => {
      const current = frameTime();
      const at = time ?? current;
      checkTime(at);
      if (at < current)
        throw new RangeError(
          'Extrusion scale query precedes the current frame.'
        );
      const track = tracks.get(id);
      if (!track) return undefined;
      const buffer = memory();
      core.api.gm_extrusion_scale_at(
        track[lastAt(track, at)]?.pointer ?? 0,
        at,
        buffer
      );
      const state = decodeValue(new DataView(core.memory.buffer), buffer);
      if (state.configuration) {
        if (state.configuration.path) Object.freeze(state.configuration.path);
        if (state.configuration.easing)
          Object.freeze(state.configuration.easing);
        Object.freeze(state.configuration);
      }
      if (state.interpolation) Object.freeze(state.interpolation);
      return Object.freeze(state);
    },
    clear,
    advance: (time: number) => {
      for (const id of moving) evaluate(id, tracks.get(id)!, time);
      let next = waiting.first();
      while (next && next.time <= time) {
        evaluate(next.id, tracks.get(next.id)!, time);
        next = waiting.first();
      }
    },
    snapshot: (): ReadonlyMap<VectorId, number> => {
      if (changes.size) {
        published = visible.size ? new Map(visible) : empty;
        changes.clear();
      }
      return published;
    },
    moving: () => moving.size !== 0,
    nextStart: () => waiting.first()?.time,
    dispose: () => {
      for (const id of tracks.keys()) clear(id);
      if (scratch) core.api.free(scratch);
      scratch = 0;
      published = empty;
      changes.clear();
    },
  };
};
