// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { VectorLayerOptions, VectorPaint } from './vector-types.ts';
import { vectorPaint } from './vector-paint.ts';
import { createState } from './state';
import { createValueStore } from './value-store';
import { completeDisposal } from './disposal.ts';
import { validateRasterPlacement } from './height.ts';
import type { RasterPlacementOptions } from './height.ts';
import type { CoordinateCore } from './core';
import type { ValueState, ValueUpdate } from './interpolation-types.ts';
import type {
  LayerInterpolation,
  RasterLayerOptions,
  RasterLayerState,
  LayerState,
  LayerUpdate,
  StateObserver,
} from './types';

const keys = (value: object, allowed: readonly string[]): void => {
  // Validate explicit undefined and unknown fields before assembling a native transaction.
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.entries(value).some(
      ([key, entry]) => !allowed.includes(key) || entry === undefined
    )
  )
    throw new RangeError('Invalid display settings.');
};

/** Owns native display values and stable snapshots; capture always precedes notification.
 * @param core Shared heap. @param clock Shared timeline. @param options Initial display.
 * @returns Display commands, state publications and native lifetime. */
export const createLayerAppearance = (
  core: CoordinateCore,
  clock: number,
  options: RasterLayerOptions | VectorLayerOptions
) => {
  let paint =
    options.type === 'raster'
      ? undefined
      : vectorPaint(options.type, options.paint ?? {});
  let placement = validateRasterPlacement(
    'placement' in options ? options.placement : { mode: 'terrain' }
  );
  const title = 'title' in options ? options.title : options.id;
  const visible = 'visible' in options ? options.visible : true;
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    typeof visible !== 'boolean' ||
    ('opacity' in options && options.opacity === undefined)
  )
    throw new RangeError('Invalid layer settings.');
  const extrusion = options.type === 'fill' ? options.extrusion : undefined;
  const opacity = 'opacity' in options ? options.opacity! : 1;
  const values = createValueStore(
    core,
    clock,
    extrusion ? [opacity, extrusion.scale ?? 1] : [opacity],
    extrusion
      ? [
          [0, 1],
          [0, Number.MAX_VALUE],
        ]
      : [[0, 1]],
    extrusion ? [0, 0] : [0],
    extrusion ? [0, 0] : [0]
  );
  const display = (
    numbers: readonly number[],
    previous: {
      readonly title: string;
      readonly visible: boolean;
      readonly disposed: boolean;
    }
  ): RasterLayerState & {
    readonly paint?: VectorPaint;
    readonly extrusionScale?: number;
  } =>
    Object.freeze({
      ...previous,
      opacity: numbers[0],
      ...(extrusion && { extrusionScale: numbers[1] }),
      placement,
      ...(paint && { paint }),
    });
  const state = createState(
    display(values.current(), { title, visible, disposed: false })
  );
  const read = (
    time: number | undefined
  ): LayerInterpolation & { readonly extrusionScale?: ValueState<number> } => {
    const items = values.read(time);
    return Object.freeze({
      opacity: items[0],
      ...(extrusion && { extrusionScale: items[1] }),
    });
  };
  let observation:
    ReturnType<typeof createState<LayerInterpolation>> | undefined;
  let observer: StateObserver<LayerInterpolation> | undefined;
  const capture = (metadata: LayerState): void => {
    const next = display(values.current(), metadata);
    if (JSON.stringify(next) !== JSON.stringify(state.observer.getSnapshot()))
      state.stage(next);
    if (observation?.observed()) {
      const nextInterpolation = read(undefined);
      if (
        JSON.stringify(nextInterpolation) !==
        JSON.stringify(observation.observer.getSnapshot())
      )
        observation.stage(nextInterpolation);
    }
  };
  const notify = (current: () => boolean): void => {
    state.notify(current);
    observation?.notify(current);
  };
  return {
    /** Borrows the native appearance for map-owned composition queries. */
    nativeOwner: values.nativeOwner,
    /** Releases native clock membership before the layer's terminal notifications. */
    release: values.dispose,
    state,
    setPaint: (patch: Partial<VectorPaint>): boolean => {
      if (options.type === 'raster')
        throw new Error('Vector paint requires a vector layer.');
      const next = vectorPaint(options.type, patch, paint);
      if (JSON.stringify(next) === JSON.stringify(paint)) return false;
      paint = next;
      capture(state.observer.getSnapshot());
      return true;
    },
    read,
    observe: () => {
      if (observer) return observer;
      observation = createState(read(undefined));
      const target = observation;
      const refresh = (): void => {
        if (target.observed() || state.observer.getSnapshot().disposed) return;
        const next = read(undefined);
        if (
          JSON.stringify(next) !== JSON.stringify(target.observer.getSnapshot())
        )
          target.stage(next);
        target.notify(() => true);
      };
      observer = Object.freeze({
        getSnapshot: () => {
          refresh();
          return target.observer.getSnapshot();
        },
        subscribe: (listener: () => void) => {
          refresh();
          return target.observer.subscribe(listener);
        },
      });
      return observer;
    },
    setState: (patch: LayerUpdate, time: number): void => {
      keys(patch, ['title', 'visible', 'opacity']);
      const previous = state.observer.getSnapshot();
      const title = 'title' in patch ? patch.title! : previous.title,
        visible = 'visible' in patch ? patch.visible! : previous.visible;
      if (
        typeof title !== 'string' ||
        !title.trim() ||
        typeof visible !== 'boolean'
      )
        throw new RangeError('Invalid layer settings.');
      const opacityUpdate = 'opacity' in patch ? patch.opacity! : {};
      values.apply(
        extrusion ? [opacityUpdate, {}] : [opacityUpdate],
        time,
        undefined
      );
      capture({ ...previous, title, visible });
    },
    setExtrusionScale: (scale: ValueUpdate<number>, time: number): void => {
      if (!extrusion)
        throw new RangeError(
          'Height scale requires an extruded polygon layer.'
        );
      values.apply([{}, scale], time, undefined);
      capture(state.observer.getSnapshot());
    },
    setPlacement: (input: RasterPlacementOptions): void => {
      const next = validateRasterPlacement(input);
      if (JSON.stringify(next) === JSON.stringify(placement)) return;
      placement = next;
      capture(state.observer.getSnapshot());
    },
    advance: (time: number): void => {
      if (values.advance(time)) capture(state.observer.getSnapshot());
    },
    notify,
    moving: values.moving,
    dispose: (): void => {
      if (state.observer.getSnapshot().disposed) return;
      // Disposal observers may dispose the map and its shared native clock.
      // Release the clock member before publishing the terminal snapshot.
      completeDisposal([
        values.dispose,
        () =>
          state.set(
            Object.freeze({ ...state.observer.getSnapshot(), disposed: true })
          ),
        state.dispose,
        () => observation?.dispose(),
      ]);
    },
  };
};
