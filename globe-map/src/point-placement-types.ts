// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { PointPlacement } from './height.ts';
import type { PointPosition } from './types.ts';

/** How to evaluate the input z value, which remains in its original reference's metres.
 * @remarks Unit conversion belongs before this boundary; original units and source
 * provenance stay with the application's observations. Terrain or correction updates
 * never overwrite z, its interpolation target, or its observation timestamp. */
export interface PointPlacementOptions {
  /** Absolute height, current rendered ground, or a radial offset from that ground. */
  readonly mode: PointPlacement;
  /** Input datum; omission/null explicitly means the scene reference, unknown stays unresolved. */
  readonly reference?: string | null;
  /** Named scene correction, applied after position interpolation for absolute heights only. */
  readonly correctionId?: string | null;
  /** Whether the input height exists; defaults to true. Ground clamping ignores this flag. */
  readonly heightPresent?: boolean;
}

/** Effective placement interpretation, separate from source-height provenance. */
export interface PointPlacementState {
  /** Accepted placement mode. */
  readonly mode: PointPlacement;
  /** Input datum, or null for the scene reference. */
  readonly reference: string | null;
  /** Explicit correction identity, or null for direct values. */
  readonly correctionId: string | null;
  /** Whether z represents a supplied height rather than a missing-value placeholder. */
  readonly heightPresent: boolean;
}

/** Latest completed native height evaluation, independent of input interpolation state. */
export interface PointHeightState {
  /** Evaluated original-reference metres, or null when no height was supplied. */
  readonly inputMeters: number | null;
  /** Accepted interpretation of the original metre value. */
  readonly placement: PointPlacementState;
  /** Resolved geographic drawing anchor; null while its prerequisites are unavailable. */
  readonly position: PointPosition | null;
  /** Resolution state; an unavailable correction is never silently replaced by zero. */
  readonly status:
    | 'pending'
    | 'resolved'
    | 'reference-mismatch'
    | 'correction-unavailable'
    | 'invalid-height'
    | 'missing'
    | 'surface-unavailable';
  /** Ground data used beneath a terrain anchor; null for absolute placement.
   * @remarks Missing ground data can still yield a resolved anchor on the actual
   * rendered fallback triangles, distinguished here from a measured zero. */
  readonly surfaceStatus:
    | 'base'
    | 'valid'
    | 'no-data'
    | 'outside'
    | 'previous'
    | 'parent'
    | 'parent-previous'
    | null;
}
