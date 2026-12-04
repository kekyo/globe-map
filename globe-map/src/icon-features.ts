// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core';
import type { createPointStore } from './points';
import type { IconImages } from './icon-images';
import type { IconDistanceFade } from './icon-types.ts';
import type {
  IconFeatureState,
  IconFeatureUpdate,
  IconImage,
  PointId,
  StateObserver,
} from './types';
import { iconKeys, iconColorItems } from './icon-appearance';
import { writeValue, decodeValue } from './interpolation';
import { createState } from './state';
import * as L from './layout';

/** Native feature display commands and opt-in immutable publications.
 * @param core Shared heap. @param clock Map timeline. @param source Borrowed geographic data.
 * @param values Common numeric display. @param images Map image registry. @param image Default image.
 * @returns Appearance access; dispose before source, values and images. */
export const createIconFeatures = (
  core: CoordinateCore,
  clock: number,
  source: ReturnType<typeof createPointStore>,
  values: number,
  images: IconImages,
  image: IconImage
) => {
  let owner = core.api.gm_icon_styles_create(
    source.nativeOwner(),
    values,
    images.nativeOwner(),
    clock
  );
  if (!owner) throw new Error('Icon feature allocation failed.');
  let disposed = false;
  const release = (): void => {
    if (!owner) return;
    core.api.gm_icon_styles_destroy(owner);
    owner = 0;
  };
  const active = (): void => {
    if (!owner) throw new Error('Icon features have been disposed.');
  };
  const setDefault = (next: IconImage): void => {
    active();
    if (!core.api.gm_icon_styles_default(owner, images.handle(next)))
      throw new RangeError('Invalid default image.');
  };
  try {
    setDefault(image);
  } catch (error) {
    core.api.gm_icon_styles_destroy(owner);
    owner = 0;
    throw error;
  }
  const states = new Map<
    PointId,
    ReturnType<typeof createState<IconFeatureState | undefined>>
  >();
  const observers = new Map<
    PointId,
    StateObserver<IconFeatureState | undefined>
  >();
  const getMany = (
    ids: readonly PointId[],
    time: number | undefined
  ): readonly (IconFeatureState | undefined)[] => {
    active();
    if (!ids.length) return [];
    const pointer = core.api.gm_icon_styles_query(
      owner,
      source.encodeIds(ids),
      ids.length,
      time ?? 0,
      Number(time !== undefined)
    );
    if (!pointer) throw new RangeError('Invalid icon appearance query.');
    const view = new DataView(core.memory.buffer);
    return Object.freeze(
      ids.map((id, index) => {
        const at = pointer + index * L.ICON_STYLE_OUTPUT;
        if (!view.getUint32(at, true)) return undefined;
        const items = Array.from({ length: 8 }, (_, i) => {
          const value = decodeValue(view, at + 16 + i * L.VALUE_SIZE);
          if (value.configuration) {
            if (value.configuration.path)
              Object.freeze(value.configuration.path);
            Object.freeze(value.configuration.easing);
            Object.freeze(value.configuration);
          }
          if (value.interpolation) Object.freeze(value.interpolation);
          return Object.freeze(value);
        });
        const color = Object.freeze(
          items.slice(4).map((item) => item.current)
        ) as IconFeatureState['color'];
        return Object.freeze({
          id,
          generation: view.getUint32(at + 4, true),
          image: images.fromHandle(view.getUint32(at + 8, true)),
          opacity: items[0].current,
          rotation: items[1].current,
          scaleX: items[2].current,
          scaleY: items[3].current,
          color,
          interpolation: Object.freeze({
            opacity: items[0],
            rotation: items[1],
            scaleX: items[2],
            scaleY: items[3],
            color: Object.freeze(
              items.slice(4)
            ) as IconFeatureState['interpolation']['color'],
          }),
        });
      })
    );
  };
  const get = (
    id: PointId,
    time: number | undefined
  ): IconFeatureState | undefined => getMany([id], time)[0];
  const capture = (): void => {
    if (!owner) return;
    const ids = [...states]
      .filter(([, state]) => state.observed())
      .map(([id]) => id);
    if (!ids.length) return;
    const snapshots = getMany(ids, undefined);
    ids.forEach((id, index) => {
      const state = states.get(id)!;
      if (
        JSON.stringify(state.observer.getSnapshot()) !==
        JSON.stringify(snapshots[index])
      )
        state.stage(snapshots[index]);
    });
  };
  return {
    /** Detaches native source/value/clock borrowers without notifying feature observers. */
    release,
    // Native batches may allocate partially before reporting a failure. Once a
    // nonempty batch reaches native apply, its latch keeps this layer independent,
    // including failed batches and successful overrides that are later cleared.
    nativeOwner: (): number => {
      active();
      return owner;
    },
    rebind: () => {
      active();
      core.api.gm_icon_styles_bind_view(
        owner,
        source.nativeOwner(),
        source.nativePoints()
      );
    },
    setDefault,
    setDistanceFade: (options: IconDistanceFade | null): void => {
      active();
      if (options === null) {
        core.api.gm_icon_styles_set_fade(owner, 0, 0, 0, 0, 0);
        return;
      }
      iconKeys(options, ['startMeters', 'endMeters', 'features']);
      const validRange = (start: number, end: number) =>
        Number.isFinite(start) &&
        Number.isFinite(end) &&
        start >= 0 &&
        end > start;
      if (!validRange(options.startMeters, options.endMeters))
        throw new RangeError('Invalid icon distance fade thresholds.');
      const overrides = options.features ?? [];
      if (!Array.isArray(overrides) || options.features === null)
        throw new RangeError('Expected distance fade features.');
      // Decode IDs in bounded batches, then publish all ranges in one operation.
      // A bad ID in the last batch leaves the previously drawn configuration intact.
      const count = overrides.length;
      const ranges = count ? core.allocate(count * 20) : 0;
      const handles = ranges + count * 16;
      try {
        for (let first = 0; first < count; first += 1024) {
          const batch = overrides.slice(first, first + 1024);
          const ids = batch.map((entry, index) => {
            iconKeys(entry, ['id', 'startMeters', 'endMeters']);
            if (!validRange(entry.startMeters, entry.endMeters))
              throw new RangeError('Invalid feature distance fade thresholds.');
            const row = new Float64Array(
              core.memory.buffer,
              ranges + (first + index) * 16,
              2
            );
            row[0] = entry.startMeters;
            row[1] = entry.endMeters;
            return entry.id;
          });
          const resolved = core.api.gm_state_resolve(
            source.nativeOwner(),
            source.encodeIds(ids),
            batch.length
          );
          if (!resolved)
            throw new RangeError('Invalid distance fade feature IDs.');
          core
            .integers(handles + first * 4, batch.length)
            .set(core.integers(resolved, batch.length));
        }
        if (
          !core.api.gm_icon_styles_set_fade(
            owner,
            options.startMeters,
            options.endMeters,
            count,
            handles,
            ranges
          )
        )
          throw new RangeError(
            'Invalid, duplicate or unavailable distance fade feature.'
          );
      } finally {
        if (ranges) core.api.free(ranges);
      }
    },
    get,
    getMany,
    capture,
    set: (patches: readonly IconFeatureUpdate[], time: number): void => {
      active();
      if (!Array.isArray(patches))
        throw new RangeError('Expected feature appearance patches.');
      if (!patches.length) return;
      const pointer = core.api.gm_icon_styles_buffer(owner, patches.length);
      if (!pointer) throw new Error('Icon command allocation failed.');
      const data = new Uint8Array(
        core.memory.buffer,
        pointer,
        patches.length * L.ICON_STYLE_RECORD
      );
      data.fill(0);
      const view = new DataView(core.memory.buffer);
      patches.forEach((patch, index) => {
        iconKeys(patch, [
          'id',
          'image',
          'opacity',
          'rotation',
          'scaleX',
          'scaleY',
          'color',
        ]);
        const at = pointer + index * L.ICON_STYLE_RECORD;
        if ('image' in patch) {
          view.setUint32(at, 256, true);
          view.setUint32(at + 4, images.handle(patch.image!), true);
        }
        const commands = [
          ...(['opacity', 'rotation', 'scaleX', 'scaleY'] as const).map(
            (key) => (key in patch ? patch[key]! : {})
          ),
          ...('color' in patch
            ? iconColorItems(patch.color!)
            : [{}, {}, {}, {}]),
        ];
        commands.forEach((command, i) =>
          writeValue(view, at + 8 + i * L.ITEM_SIZE, command)
        );
      });
      const ids = source.encodeIds(patches.map((patch) => patch.id));
      const result = core.api.gm_icon_styles_apply(
        owner,
        ids,
        patches.length,
        time,
        0
      );
      if (result < 0)
        throw new RangeError('Invalid icon feature batch or command time.');
      if (result > 0) throw new Error('Icon feature allocation failed.');
      capture();
    },
    clear: (ids: readonly PointId[]): void => {
      active();
      if (!Array.isArray(ids)) throw new RangeError('Expected feature IDs.');
      if (!ids.length) return;
      const pointer = source.encodeIds(ids);
      if (core.api.gm_icon_styles_apply(owner, pointer, ids.length, 0, 1))
        throw new RangeError('Unknown source feature.');
      capture();
    },
    observe: (id: PointId): StateObserver<IconFeatureState | undefined> => {
      active();
      const previous = observers.get(id);
      if (previous) return previous;
      const state = createState(get(id, undefined));
      states.set(id, state);
      const refresh = (): void => {
        if (!owner || state.observed()) return;
        const next = get(id, undefined);
        if (
          JSON.stringify(next) !== JSON.stringify(state.observer.getSnapshot())
        )
          state.stage(next);
        state.notify(() => true);
      };
      const observer = Object.freeze({
        getSnapshot: () => {
          refresh();
          return state.observer.getSnapshot();
        },
        subscribe: (listener: () => void) => {
          refresh();
          return state.observer.subscribe(listener);
        },
      });
      observers.set(id, observer);
      return observer;
    },
    notify: (current: () => boolean): void => {
      for (const state of states.values()) {
        if (!current()) return;
        state.notify(current);
      }
    },
    moving: (): boolean => !!owner && !!core.api.gm_icon_styles_moving(owner),
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      release();
      let failed = false,
        failure: unknown;
      for (const state of states.values()) {
        try {
          state.set(undefined);
        } catch (error) {
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
        state.dispose();
      }
      states.clear();
      observers.clear();
      if (failed) throw failure;
    },
  };
};
