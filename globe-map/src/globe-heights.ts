// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from './disposal.ts';
import type { CoordinateCore } from './core.ts';
import {
  correctionGround,
  snapshotHeightCorrections,
  type PreparedHeightCorrection,
} from './height-context.ts';
import type {
  PointHeightCorrection,
  RegisteredHeightCorrection,
  RegisteredTerrain,
} from './height-context-types.ts';
import {
  createTerrain,
  prepareTerrainInput,
  validateVerticalReference,
  type PreparedTerrainInput,
} from './terrain.ts';
import type { TerrainInput } from './terrain-types.ts';

/** Retains immutable dataset ground and correction models independently of the canvases using them.
 * @param core Dataset runtime. @returns Resource registration, selection and final disposal. */
export const createGlobeHeightData = (core: CoordinateCore) => {
  const terrains = new Map<RegisteredTerrain, PreparedTerrainInput>();
  const corrections = new Map<
    RegisteredHeightCorrection,
    PreparedHeightCorrection
  >();
  let closed = false;
  const active = () => {
    if (closed) throw new Error('Globe data has been disposed.');
  };
  const keepTerrain = (input: Exclude<TerrainInput, null>) => {
    active();
    const reference = validateVerticalReference(input.verticalReference);
    const prepared = prepareTerrainInput(
      core,
      input,
      reference,
      active
    ).terrain;
    const handle: RegisteredTerrain = Object.freeze({
      verticalReference: reference,
      ...releaseMethods(() => {
        if (terrains.delete(handle)) prepared.dispose();
      }),
    });
    try {
      // Parent relationships, overlapping coverage and logical budgets are validated
      // by native terrain admission. Reject malformed collections before publication.
      if ('grids' in input || 'tiles' in input) {
        const candidate = createTerrain(core, reference);
        try {
          candidate.set(prepared);
        } finally {
          candidate.dispose();
        }
      }
      active();
      terrains.set(handle, prepared);
      return handle;
    } catch (error) {
      prepared.dispose();
      throw error;
    }
  };
  return {
    registerTerrain: keepTerrain,
    registerHeightCorrection: (
      input: PointHeightCorrection
    ): RegisteredHeightCorrection => {
      active();
      const [definition] = snapshotHeightCorrections(
        core,
        [input],
        input.toReference
      );
      const { model, grid } = correctionGround(definition);
      const prepared =
        grid &&
        prepareTerrainInput(core, grid, model.toReference, active).terrain;
      const handle: RegisteredHeightCorrection = Object.freeze({
        id: model.id,
        revision: model.revision,
        ...releaseMethods(() => {
          if (corrections.delete(handle)) prepared?.dispose();
        }),
      });
      try {
        active();
        corrections.set(handle, { model, grid: prepared });
        return handle;
      } catch (error) {
        prepared?.dispose();
        throw error;
      }
    },
    terrain: (handle: RegisteredTerrain | null) => {
      active();
      if (handle === null) return null;
      const value = terrains.get(handle);
      if (!value) throw new RangeError('Unknown or closed registered terrain.');
      return value;
    },
    corrections: (models: readonly RegisteredHeightCorrection[]) => {
      active();
      if (!Array.isArray(models) || models.length > 64)
        throw new RangeError('Invalid height correction selection.');
      return {
        registered: models.map((handle) => {
          const value = corrections.get(handle);
          if (!value)
            throw new RangeError(
              'Unknown or closed registered height correction.'
            );
          return value;
        }),
      };
    },
    dispose: () => {
      closed = true;
      for (const handle of corrections.keys()) handle.release();
      for (const handle of terrains.keys()) handle.release();
    },
  };
};
