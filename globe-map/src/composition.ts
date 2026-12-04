// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Camera } from './camera.ts';
import type { CoordinateCore } from './core.ts';
import type { IconLayerState, RasterLayerState } from './types.ts';
import { iconRotationAlignments } from './icon-types.ts';

/** Owns numeric layer composition while JavaScript retains the corresponding resources.
 * @param core Shared native heap. @returns Registrations, borrowed ID iteration and explicit disposal.
 * @remarks Detach registrations before releasing their borrowed point, appearance or style owners. */
export const createComposition = (core: CoordinateCore) => {
  const pointer = core.api.gm_composition_create();
  if (!pointer) throw new Error('Composition allocation failed.');
  let disposed = false;
  const active = (): void => {
    if (disposed) throw new Error('Composition has been disposed.');
  };
  const status = (result: number): void => {
    if (result === -1) throw new RangeError('Invalid composition input.');
    if (result < 0)
      throw new Error(`Composition operation failed (${result}).`);
  };
  const settings = (state: RasterLayerState | IconLayerState): void => {
    active();
    const at = core.api.gm_composition_input(pointer);
    const view = new DataView(core.memory.buffer);
    view.setUint32(at, Number(state.visible), true);
    view.setUint32(
      at + 12,
      'style' in state
        ? iconRotationAlignments.indexOf(state.style.rotationAlignment)
        : 0,
      true
    );
    if ('style' in state) {
      const style = state.style;
      view.setUint32(
        at + 4,
        style.mode === 'surface' ? 0 : style.mode === 'billboard' ? 1 : 2,
        true
      );
      view.setUint32(at + 8, Number(style.sizeUnit === 'meters'), true);
      view.setFloat64(at + 16, style.anchor[0], true);
      view.setFloat64(at + 24, style.anchor[1], true);
      view.setFloat64(at + 32, 0, true);
    } else {
      const constant = state.placement.mode === 'constant';
      view.setUint32(at + 4, Number(constant), true);
      view.setUint32(at + 8, 0, true);
      view.setFloat64(at + 16, 0, true);
      view.setFloat64(at + 24, 0, true);
      view.setFloat64(
        at + 32,
        constant ? state.placement.heightMeters : 0,
        true
      );
    }
    core.meter?.work('compositionSettingBytes', 40);
  };
  const visitIds = (
    points: boolean,
    visit: (id: number) => boolean,
    current: () => boolean
  ): void => {
    active();
    status(
      points
        ? core.api.gm_composition_point_sources(pointer)
        : core.api.gm_composition_referenced(pointer)
    );
    const count = points
      ? core.api.gm_composition_point_sources_count(pointer)
      : core.api.gm_composition_referenced_count(pointer);
    const data = points
      ? core.api.gm_composition_point_sources_data(pointer)
      : core.api.gm_composition_referenced_data(pointer);
    for (let index = 0; index < count && !disposed && current(); index++) {
      // Keep only the primitive ID across a callback, which may grow or destroy the heap owner.
      const id = new Uint32Array(core.memory.buffer, data + index * 4, 1)[0];
      core.meter?.work('compositionOutputBytes', 4);
      if (!visit(id)) break;
    }
  };
  return {
    /** @param id Unique source generation. @param points Borrowed points, or undefined for imagery. */
    addSource: (
      id: number,
      points: number | undefined,
      vector = false
    ): void => {
      active();
      status(
        core.api.gm_composition_source_add(
          pointer,
          id,
          vector ? 2 : Number(points !== undefined),
          points ?? 0
        )
      );
    },
    /** @param id Registered source generation; no layer may still reference it. */
    removeSource: (id: number): void => {
      active();
      status(core.api.gm_composition_source_remove(pointer, id));
    },
    /** @param id Unique layer generation. @param source Registered source generation.
     * @param before Insertion target, or zero to append. @param values Borrowed native appearance.
     * @param styles Borrowed icon styles, or undefined for imagery. @param state Validated public settings. */
    addLayer: (
      id: number,
      source: number,
      before: number,
      values: number,
      styles: number | undefined,
      state: RasterLayerState | IconLayerState
    ): void => {
      settings(state);
      status(
        core.api.gm_composition_layer_add(
          pointer,
          id,
          source,
          before,
          values,
          styles ?? 0
        )
      );
    },
    /** @param id Registered layer generation. @param state Validated public settings. */
    updateLayer: (
      id: number,
      state: RasterLayerState | IconLayerState
    ): void => {
      settings(state);
      status(core.api.gm_composition_layer_update(pointer, id));
    },
    /** @param id Registered layer generation. @param before Insertion target, or zero to append. */
    moveLayer: (id: number, before: number): void => {
      active();
      status(core.api.gm_composition_layer_move(pointer, id, before));
    },
    /** @param id Registered layer generation; detach before destroying borrowed appearance/styles. */
    removeLayer: (id: number): void => {
      active();
      status(core.api.gm_composition_layer_remove(pointer, id));
    },
    /** @param id Layer generation. @returns Visibility combined with current native opacity. */
    displayed: (id: number): boolean => {
      active();
      return !!core.api.gm_composition_displayed(pointer, id);
    },
    /** @param visit Consumes a source ID; false stops iteration.
     * @param current Checks publication validity before each read, including after reentry. */
    referenced: (
      visit: (id: number) => boolean,
      current: () => boolean
    ): void => visitIds(false, visit, current),
    /** @param visit Consumes every point-source ID, including hidden/unreferenced sources.
     * @param current Checks publication validity before each read. */
    pointSources: (
      visit: (id: number) => boolean,
      current: () => boolean
    ): void => visitIds(true, visit, current),
    /** @param visit Consumes layer ID, creation-ordered leader ID and visibility; false stops.
     * @param current Checks publication validity before each read. */
    iconGroups: (
      visit: (id: number, leader: number, displayed: boolean) => boolean,
      current: () => boolean
    ): void => {
      active();
      status(core.api.gm_composition_icon_groups(pointer));
      const count = core.api.gm_composition_icon_groups_count(pointer);
      const data = core.api.gm_composition_icon_groups_data(pointer);
      for (let index = 0; index < count && !disposed && current(); index++) {
        const row = new Uint32Array(core.memory.buffer, data + index * 12, 3);
        const id = row[0],
          leader = row[1],
          displayed = row[2] !== 0;
        core.meter?.work('compositionOutputBytes', 12);
        if (!visit(id, leader, displayed)) break;
      }
    },
    /** @param camera Evaluated camera sharing this heap. @param terrain Borrowed terrain, or zero. */
    clip: (camera: Camera, terrain: number): void => {
      active();
      if (camera.core !== core)
        throw new Error('Camera belongs to another coordinate heap.');
      status(core.api.gm_composition_clip(pointer, camera.pointer, terrain));
    },
    /** Detaches borrowed owners while retaining reusable query capacity. */
    clear: (): void => {
      active();
      core.api.gm_composition_clear(pointer);
    },
    /** Releases this owner once; borrowed resources remain owned by the caller. */
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      core.api.gm_composition_destroy(pointer);
    },
  };
};
