// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import type { PointHeightCorrection } from './height-context-types.ts';
import type { TerrainInput } from './terrain-types.ts';
import type { PreparedTerrainInput } from './terrain.ts';
import { heightGridDescriptorInfo } from './height-grid-factory.ts';
import {
  createTerrain,
  validateVerticalReference,
  type Terrain,
} from './terrain.ts';

const unknownReference = 0xffffffff;
const maximumBytes = 64 * 1024 * 1024;
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value === value.trim();
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

interface Tokens {
  readonly ids: Map<string, number>;
  readonly names: Map<number, string>;
  next: number;
}

/** Shared stable datum and model identities for one dataset and its views. */
export interface HeightRegistry {
  references: Tokens;
  models: Tokens;
  busy: boolean;
  users: number;
}
const newTokens = (): Tokens => ({ ids: new Map(), names: new Map(), next: 1 });

const intern = (tokens: Tokens, name: string): number => {
  if (!text(name))
    throw new RangeError('Expected a nonempty trimmed identifier.');
  const previous = tokens.ids.get(name);
  if (previous !== undefined) return previous;
  if (tokens.next >= unknownReference)
    throw new RangeError('Height context identity space exhausted.');
  const id = tokens.next++;
  tokens.ids.set(name, id);
  tokens.names.set(id, name);
  return id;
};

const cloneTokens = (tokens: Tokens): Tokens => ({
  ids: new Map(tokens.ids),
  names: new Map(tokens.names),
  next: tokens.next,
});

const lookup = (tokens: Tokens, id: number): string => {
  const name = tokens.names.get(id);
  if (name === undefined)
    throw new RangeError('Unregistered height context token.');
  return name;
};

type CorrectionMetadata = Omit<PointHeightCorrection, 'grid'>;

/** Detached correction identity and its dataset-owned optional elevation grid. */
export interface PreparedHeightCorrection {
  readonly model: CorrectionMetadata;
  readonly grid: PreparedTerrainInput | undefined;
}
/** Immutable model selections can be consumed independently by each scene. */
export type CorrectionSelection =
  | readonly PointHeightCorrection[]
  | { readonly registered: readonly PreparedHeightCorrection[] };
const registered = (
  input: CorrectionSelection
): input is { readonly registered: readonly PreparedHeightCorrection[] } =>
  !Array.isArray(input) &&
  input !== null &&
  typeof input === 'object' &&
  'registered' in input;

/** Snapshots borrowed raw columns before native allocation and validates the destination of registered models.
 * @param core Scene heap. @param input Raw definitions or a dataset selection. @param reference Target datum. */
export const snapshotCorrectionSelection = (
  core: CoordinateCore,
  input: CorrectionSelection,
  reference: string
): CorrectionSelection => {
  if (!registered(input))
    return snapshotHeightCorrections(core, input, reference);
  if (
    input.registered.length > 64 ||
    input.registered.some((entry) => entry.model.toReference !== reference)
  )
    throw new RangeError(
      'Invalid correction selection for the scene reference.'
    );
  return input;
};

/** Extracts immutable metadata and a complete optional ground input from a detached correction.
 * @param model Validated definition. @returns Model identity and offsets in terrain format. */
export const correctionGround = (model: PointHeightCorrection) => ({
  model: metadata(model),
  grid:
    model.mode === 'grid'
      ? {
          ...model.grid,
          sourceId: 'point-height-correction',
          id: model.id,
          revision: model.revision,
          verticalReference: model.toReference,
        }
      : undefined,
});

interface OwnedCorrection {
  readonly model: CorrectionMetadata;
  terrain: Terrain | undefined;
}

const equalModel = (a: CorrectionMetadata, b: CorrectionMetadata): boolean =>
  a.id === b.id &&
  a.revision === b.revision &&
  a.fromReference === b.fromReference &&
  a.toReference === b.toReference &&
  a.mode === b.mode;

const metadata = (model: PointHeightCorrection): CorrectionMetadata =>
  Object.freeze({
    id: model.id,
    revision: model.revision,
    fromReference: model.fromReference,
    toReference: model.toReference,
    mode: model.mode,
  });

// This preflight bounds snapshot allocation. createTerrain performs the complete
// grid and sample validation before a candidate can enter the native table.
const validateModel = (
  core: CoordinateCore,
  model: PointHeightCorrection,
  target: string
): number => {
  if (
    !record(model) ||
    Object.keys(model).some(
      (key) =>
        ![
          'id',
          'revision',
          'fromReference',
          'toReference',
          'mode',
          ...(model.mode === 'grid' ? ['grid'] : []),
        ].includes(key)
    ) ||
    !text(model.id) ||
    !text(model.revision) ||
    !text(model.fromReference) ||
    model.toReference !== target ||
    !['approximate', 'grid'].includes(model.mode)
  )
    throw new RangeError(
      'Invalid correction metadata or destination reference.'
    );
  if (model.mode === 'approximate') return 0;
  const grid = model.grid;
  if (
    model.fromReference === 'unknown' ||
    !record(grid) ||
    grid.unit !== 'meters'
  )
    throw new RangeError(
      'Correction grids require a known input reference and metre data.'
    );
  if ('data' in grid) {
    if (Object.keys(grid).some((key) => !['unit', 'data'].includes(key)))
      throw new RangeError('Invalid shared correction grid metadata.');
    // Private descriptor metadata is already drawing-validated. Public info
    // methods can be replaced by callers and must not determine admission.
    return heightGridDescriptorInfo(core, grid.data).count * 5 + 512;
  }
  if (
    Object.keys(grid).some(
      (key) =>
        ![
          'unit',
          'tilingScheme',
          'width',
          'height',
          'sampleLocation',
          'halo',
          'bounds',
          'values',
          'validity',
        ].includes(key)
    ) ||
    ![grid.width, grid.height].every(
      (value) => Number.isInteger(value) && value > 0
    ) ||
    ![0, 1, 2].includes(grid.halo) ||
    grid.width * grid.height > 1024 * 1024 ||
    !record(grid.bounds) ||
    Object.keys(grid.bounds).some(
      (key) => !['west', 'north', 'east', 'south'].includes(key)
    ) ||
    !(grid.values instanceof Float32Array) ||
    !(grid.validity instanceof Uint8Array)
  )
    throw new RangeError(
      'Correction grids require a known input reference and bounded height-grid data.'
    );
  const count = (grid.width + 2 * grid.halo) * (grid.height + 2 * grid.halo);
  if (
    count > 1028 * 1028 ||
    grid.values.length !== count ||
    grid.validity.length !== count
  )
    throw new RangeError('Invalid correction grid sample dimensions.');
  // Bound copied inputs with a descriptor allowance. Native logical ownership,
  // including auxiliary summaries, is checked separately after preparation.
  return count * 5 + 512;
};

const snapshotDefinition = (
  input: PointHeightCorrection
): PointHeightCorrection => {
  if (!record(input)) throw new RangeError('Invalid correction metadata.');
  // Read caller getters once before validation and before native allocation.
  const model = { ...input };
  if (model.mode === 'grid') {
    if (!record(model.grid)) throw new RangeError('Invalid correction grid.');
    const grid = { ...model.grid };
    if (!('data' in grid)) {
      if (!record(grid.bounds))
        throw new RangeError('Invalid correction grid bounds.');
      grid.bounds = Object.freeze({ ...grid.bounds });
    }
    model.grid = grid;
  }
  return model;
};

/** Copies every bounded correction grid before any scene native allocation.
 * @param core Receiving heap. @param input Complete definitions.
 * @param target Required destination datum.
 * @returns Private input snapshots; model identity validation remains in the owner. */
export const snapshotHeightCorrections = (
  core: CoordinateCore,
  input: readonly PointHeightCorrection[],
  target: string
): readonly PointHeightCorrection[] => {
  validateVerticalReference(target);
  if (!Array.isArray(input) || input.length > 64)
    throw new RangeError('Expected at most 64 point height correction models.');
  const definitions = input.map(snapshotDefinition);
  let bytes = 0;
  for (const model of definitions) {
    bytes += validateModel(core, model, target);
    if (bytes > maximumBytes)
      throw new RangeError(
        'Correction grids exceed the 64 MiB ownership limit.'
      );
  }
  return definitions.map((model) => {
    if (model.mode === 'approximate') return Object.freeze(model);
    const grid = model.grid;
    if ('data' in grid)
      return Object.freeze({ ...model, grid: Object.freeze(grid) });
    core.meter?.work(
      'gridCopiedBytes',
      grid.values.byteLength + grid.validity.byteLength
    );
    return Object.freeze({
      ...model,
      grid: Object.freeze({
        ...grid,
        values: grid.values.slice(),
        validity: grid.validity.slice(),
      }),
    });
  });
};

/** Copies explicit known-reference identity reinterpretations before preparation.
 * @param input Optional complete list; omission removes every alias.
 * @returns Bounded distinct identifiers; unknown always requires an explicit model. */
export const snapshotReinterpretReferences = (
  input: readonly string[] | undefined
): readonly string[] => {
  if (input === undefined) return [];
  if (
    !Array.isArray(input) ||
    input.length > 64 ||
    input.some((name) => !text(name) || name === 'unknown') ||
    new Set(input).size !== input.length
  )
    throw new RangeError(
      'Expected at most 64 distinct known reinterpretation references.'
    );
  return [...input];
};

/** Owns point-height correction models independently of the graphics context.
 * @param core Shared coordinate heap, which must outlive this owner.
 * @param targetReference Resolved vertical reference of the scene.
 * @returns Stable reference/model tokens and atomic correction replacement.
 * @remarks Registered grids are private immutable owners. Original input arrays
 * remain caller-owned. Logical grid budgets apply independently to the accepted
 * and replacement sets; no sample snapshots or removed grids are retained. */
export const createPointHeightContext = (
  core: CoordinateCore,
  targetReference: string,
  registry: HeightRegistry = {
    references: newTokens(),
    models: newTokens(),
    users: 0,
    busy: false,
  }
) => {
  validateVerticalReference(targetReference);
  if (registry.busy) throw new Error('Point height context is busy.');
  let pointer = core.api.gm_height_context_create(
    intern(registry.references, targetReference)
  );
  if (!pointer) throw new Error('Point height context allocation failed.');
  registry.users++;
  let accepted = new Map<string, OwnedCorrection>();
  let closed = false,
    preparing = false,
    generation = 0;
  const active = () => {
    if (closed || !pointer)
      throw new Error('Point height context has been disposed.');
  };
  const available = () => {
    active();
    if (preparing || registry.busy)
      throw new Error('Point height context is busy.');
  };
  const release = () => {
    const current = pointer;
    pointer = 0;
    if (current) core.api.gm_height_context_destroy(current);
    for (const candidate of accepted.values()) candidate.terrain?.dispose();
    accepted.clear();
    if (--registry.users === 0) {
      registry.references.ids.clear();
      registry.references.names.clear();
      registry.models.ids.clear();
      registry.models.names.clear();
    }
  };
  const prepareCandidate = (
    input: CorrectionSelection,
    nextReference: string,
    replaceContext: boolean,
    reinterpretReferences: readonly string[]
  ) => {
    active();
    const basis = generation;
    const aliasesInput = snapshotReinterpretReferences(reinterpretReferences);
    const selection = snapshotCorrectionSelection(core, input, nextReference);
    const snapshots: readonly {
      model: CorrectionMetadata;
      grid: TerrainInput | PreparedTerrainInput | undefined;
    }[] = registered(selection)
      ? selection.registered
      : selection.map(correctionGround);
    active();
    const ids = new Set<string>();
    for (const { model } of snapshots) {
      if (ids.has(model.id))
        throw new RangeError('Duplicate point height correction identity.');
      ids.add(model.id);
      const previous = accepted.get(model.id);
      if (
        previous &&
        previous.model.revision === model.revision &&
        !equalModel(previous.model, model)
      )
        throw new RangeError(
          'A changed correction definition needs a new revision.'
        );
    }
    // Copy every input before the first native allocation. A caller's grids can
    // borrow the WASM heap, whose growth detaches all views at once. Only these
    // temporary rows retain inputs; accepted owners keep fixed metadata.
    const rows = snapshots.map(({ model, grid }) => {
      const previous = accepted.get(model.id);
      const unchanged = previous?.model.revision === model.revision;
      return {
        owner: unchanged
          ? previous
          : ({
              model,
              terrain: undefined,
            } satisfies OwnedCorrection),
        grid,
        previous: unchanged ? previous : undefined,
      };
    });
    const candidates: OwnedCorrection[] = rows.map((row) => row.owner);
    // Finish fallible JS registration before any candidate native allocation or
    // table replacement. Later terrain assignments update these same objects.
    const nextAccepted = new Map(
      candidates.map((candidate) => [candidate.model.id, candidate])
    );
    const previousReferences = registry.references,
      previousModels = registry.models;
    const referenceCount = previousReferences.next,
      modelCount = previousModels.next;
    const nextReferences = cloneTokens(previousReferences),
      nextModels = cloneTokens(previousModels);
    const created: Terrain[] = [];
    let records = 0;
    active();
    const nextPointer = replaceContext
      ? core.api.gm_height_context_create(intern(nextReferences, nextReference))
      : pointer;
    if (!nextPointer)
      throw new Error('Point height context allocation failed.');
    try {
      active();
      if (replaceContext) {
        const aliases = aliasesInput.map((name) =>
          intern(nextReferences, name)
        );
        const bytes = aliases.length ? core.allocate(aliases.length * 4) : 0;
        try {
          active();
          if (bytes) core.integers(bytes, aliases.length).set(aliases);
          if (
            !core.api.gm_height_context_reinterpret(
              nextPointer,
              bytes,
              aliases.length
            )
          )
            throw new Error('Point height reinterpretation rejected.');
        } finally {
          if (bytes) core.api.free(bytes);
        }
        active();
      }
      let bytes = 0;
      for (const row of rows) {
        const candidate = row.owner;
        const model = candidate.model;
        intern(nextModels, model.id);
        if (model.fromReference !== 'unknown')
          intern(nextReferences, model.fromReference);
        if (row.grid) {
          const terrain = createTerrain(core, nextReference);
          try {
            created.push(terrain);
          } catch (error) {
            // Registration may throw before or after insertion. Disposal is
            // idempotent when the outer cleanup also sees this owner.
            terrain.dispose();
            throw error;
          }
          active();
          terrain.set(row.grid);
          active();
          if (row.previous) {
            const equal = core.api.gm_terrain_correction_equal(
              row.previous.terrain!.native(),
              terrain.native()
            );
            active();
            if (equal !== 1)
              throw new RangeError(
                'A changed correction definition needs a new revision.'
              );
            terrain.dispose();
          } else candidate.terrain = terrain;
        }
        if (candidate.terrain) {
          // Charge the final owner once, including a reused accepted model.
          // Temporary equality candidates and the removed old set are excluded.
          const information = core.api.gm_terrain_info(
            candidate.terrain.native()
          );
          active();
          const allocated = core.doubles(information, 10)[5];
          if (allocated > maximumBytes - bytes)
            throw new RangeError(
              'Correction grids exceed the 64 MiB ownership limit.'
            );
          bytes += allocated;
        }
      }
      if (candidates.length) {
        records = core.allocate(candidates.length * 16);
        active();
        for (let i = 0; i < candidates.length; i++) {
          const { model, terrain } = candidates[i];
          core
            .integers(records + i * 16, 4)
            .set([
              nextModels.ids.get(model.id)!,
              model.fromReference === 'unknown'
                ? unknownReference
                : nextReferences.ids.get(model.fromReference)!,
              model.mode === 'approximate' ? 1 : 2,
              terrain?.native() ?? 0,
            ]);
        }
      }
      active();
      if (
        !core.api.gm_height_context_replace(
          nextPointer,
          records,
          candidates.length
        )
      )
        throw new Error('Point height correction replacement failed.');
    } catch (error) {
      if (replaceContext) core.api.gm_height_context_destroy(nextPointer);
      for (const terrain of created) terrain.dispose();
      throw error;
    } finally {
      if (records) core.api.free(records);
    }
    let pending = true;
    const replacement = {
      commit: (): (() => void) => {
        if (!pending)
          throw new Error('Height context candidate already consumed.');
        if (
          closed ||
          !pointer ||
          generation !== basis ||
          registry.references !== previousReferences ||
          registry.models !== previousModels ||
          previousReferences.next !== referenceCount ||
          previousModels.next !== modelCount
        ) {
          replacement.dispose();
          active();
          throw new Error(
            'Point height context changed during scene preparation.'
          );
        }
        pending = false;
        generation++;
        const previous = accepted,
          previousPointer = pointer;
        accepted = nextAccepted;
        pointer = nextPointer;
        targetReference = nextReference;
        registry.references = nextReferences;
        registry.models = nextModels;
        return () => {
          if (replaceContext)
            core.api.gm_height_context_destroy(previousPointer);
          for (const [id, candidate] of previous)
            if (nextAccepted.get(id) !== candidate)
              candidate.terrain?.dispose();
        };
      },
      dispose: (): void => {
        if (!pending) return;
        pending = false;
        if (replaceContext) core.api.gm_height_context_destroy(nextPointer);
        for (const terrain of created) terrain.dispose();
      },
    };
    return replacement;
  };
  const prepare = (
    input: CorrectionSelection,
    nextReference: string,
    replaceContext: boolean,
    reinterpretReferences: readonly string[]
  ) => {
    available();
    registry.busy = preparing = true;
    try {
      return prepareCandidate(
        input,
        nextReference,
        replaceContext,
        reinterpretReferences
      );
    } finally {
      registry.busy = preparing = false;
      // Closing is immediately visible, but the current synchronous preparation
      // keeps the old context and borrowed accepted grids alive until it unwinds.
      if (closed) release();
    }
  };
  return {
    registry,
    /** Returns the borrowed native context until disposal; callers never free it. */
    native: (): number => {
      active();
      return pointer;
    },
    /** Interns an input reference; undefined is scene-relative token zero.
     * @param name Explicit identifier, unknown, or an omitted scene reference.
     * @returns Stable token; unknown is UINT32_MAX and never aliases the scene. */
    referenceId: (name: string | undefined): number => {
      available();
      return name === undefined
        ? 0
        : name === 'unknown'
          ? unknownReference
          : intern(registry.references, name);
    },
    /** Resolves a reference token; zero preserves the omitted-reference value.
     * @param token Previously interned token, zero or UINT32_MAX.
     * @returns The identifier, or undefined for zero. Unknown tokens throw. */
    referenceName: (token: number): string | undefined => {
      active();
      return token === 0
        ? undefined
        : token === unknownReference
          ? 'unknown'
          : lookup(registry.references, token);
    },
    /** Interns a selected model without requiring its data to have arrived.
     * @param name Stable model identifier, or null for direct reference matching.
     * @returns Stable token, retained across removal and re-registration; null is zero. */
    modelId: (name: string | null): number => {
      available();
      return name === null ? 0 : intern(registry.models, name);
    },
    /** Resolves a model token, including one whose correction is unavailable.
     * @param token Previously interned token or zero.
     * @returns The model identifier, or null for zero. Unknown tokens throw. */
    modelName: (token: number): string | null => {
      active();
      return token === 0 ? null : lookup(registry.models, token);
    },
    /** Atomically installs at most 64 explicitly selected correction models.
     * @param input Complete replacement set; an empty array removes all models.
     * @remarks A rejected set preserves every accepted model and dependency.
     * Reusing an ID/revision with different content throws. Accepted and candidate
     * sets each have a 64 MiB logical grid bound, including shared payloads. */
    setCorrections: (input: CorrectionSelection): void => {
      prepare(input, targetReference, false, []).commit()();
    },
    /** Prepares a new scene datum while preserving every interned input/model token.
     * @param reference New scene datum. @param input Detached complete model set.
     * @param reinterpretReferences Explicit known-reference aliases.
     * @returns One-shot no-allocation commit/release or candidate disposal. */
    prepareScene: (
      reference: string,
      input: CorrectionSelection,
      reinterpretReferences: readonly string[]
    ) => {
      validateVerticalReference(reference);
      return prepare(input, reference, true, reinterpretReferences);
    },
    /** Releases the borrowing native context before its grid owners; idempotent. */
    dispose: (): void => {
      if (closed) return;
      closed = true;
      generation++;
      if (!preparing) release();
    },
  };
};

/** Private-grid owner of the scene's point-height correction table. */
export type PointHeightContext = ReturnType<typeof createPointHeightContext>;
