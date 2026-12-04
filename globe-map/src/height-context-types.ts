// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { HeightGrid, SharedHeightGrid } from './terrain-types.ts';

/** Immutable terrain registered with one geographic dataset. */
export interface RegisteredTerrain extends Disposable {
  /** Datum of the registered metre heights. */
  readonly verticalReference: string;
  /** Closes this selection handle. Existing views retain their accepted terrain. */
  readonly release: () => void;
}
/** Immutable correction model registered with one geographic dataset. */
export interface RegisteredHeightCorrection extends Disposable {
  /** Name selected by an input point. */
  readonly id: string;
  /** Revision of these offsets or approximation. */
  readonly revision: string;
  /** Closes this selection handle. Accepted views retain their model. */
  readonly release: () => void;
}

/** Complete atomic replacement of the scene's vertical interpretation.
 * @remarks Selections must be live registrations from the view's dataset. Once accepted,
 * the view retains the terrain and corrections independently of the caller's registrations.
 * A successful change preserves raw point coordinates, times and interpolation,
 * camera input values and constant image heights. Callers choose their conversion
 * or reinterpretation policy. Terrain-following anchors remain unresolved until
 * triangles for the new ground are prepared; old resolved anchors are not published.
 * Existing terrain history is discarded even when retainPrevious is requested. */
export interface HeightScene {
  /** Resolved datum identifier; unknown is not accepted as a scene datum. */
  readonly verticalReference: string;
  /** Complete normalized ground, or null for the reference sphere. */
  readonly terrain: RegisteredTerrain | null;
  /** Complete explicit correction set targeting verticalReference. */
  readonly corrections: readonly RegisteredHeightCorrection[];
  /** Explicitly reinterpret these known direct input references as scene metres.
   * @remarks At most 64 distinct identifiers. Unknown is forbidden; selected
   * correction models always take precedence. Omission or [] removes aliases.
   * This changes interpretation only, without rewriting original point metadata. */
  readonly reinterpretReferences?: readonly string[];
}

/** A regular grid of additive metre offsets from one vertical reference to another.
 * @remarks Coverage, sampling and NoData follow HeightGrid. A missing sample
 * leaves the correction unavailable; it never supplies a zero offset. Values
 * are copied on acceptance and are never exposed by the correction owner. */
export type PointHeightCorrectionGrid = Omit<
  HeightGrid,
  'sourceId' | 'id' | 'revision' | 'verticalReference'
>;

/** Additive metre offsets from a validated shared drawing descriptor.
 * @remarks The descriptor must be live and belong to the receiving dataset's heap.
 * Acceptance keeps an independent reference; callers may then close the source
 * samples, descriptor and factory. Missing samples remain unavailable. */
export type SharedPointHeightCorrectionGrid = Pick<
  SharedHeightGrid,
  'unit' | 'data'
>;

/** A named, explicitly selected conversion of original point heights.
 * @remarks The destination must match the scene reference. Approximation is an
 * explicit identity conversion and may accept the unknown input reference;
 * grid conversion requires a known input reference. The same ID and revision
 * must describe identical metadata and grid samples. Change the revision to
 * update a model. Unchanged definitions reuse their immutable native grids.
 * At most 64 models are accepted. Before copying inputs, stored samples times
 * five bytes plus a 512-byte descriptor allowance bounds snapshots to 64 MiB.
 * Accepted and replacement sets each have a separate 64 MiB logical grid limit,
 * including descriptors, sample payloads and auxiliary terrain summaries.
 * Shared payloads and summaries are charged in full for each model.
 * Legacy arrays are copied temporarily before native allocation; accepted owners
 * retain fixed metadata and native grids, without JavaScript sample snapshots.
 * Same-revision comparison of independent payloads is synchronous and bounded by
 * these limits; descriptors sharing samples and geometry need no sample scan. */
export type PointHeightCorrection = {
  /** Stable model identity, also usable before its data is available. */
  readonly id: string;
  /** Version identifying the complete immutable model definition. */
  readonly revision: string;
  /** Reference of the original metre values; unknown requires approximation. */
  readonly fromReference: string;
  /** Resolved destination, identical to the scene vertical reference. */
  readonly toReference: string;
} & (
  | {
      /** Explicitly keep the numeric height without a datum adjustment. */
      readonly mode: 'approximate';
    }
  | {
      /** Add a location-dependent metre offset after input interpolation. */
      readonly mode: 'grid';
      /** Immutable versioned offset grid; callers retain their inputs. */
      readonly grid:
        PointHeightCorrectionGrid | SharedPointHeightCorrectionGrid;
    }
);
