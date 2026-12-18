// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  LayerInitial,
  LayerInterpolation,
  LayerStateAccess,
  LngLat,
  PointSnapshotInput,
  PointId,
  PointSourceAccess,
  RasterLayerState,
  SourceMetadata,
  ScreenPoint,
} from './types.ts';
import type {
  InitialValue,
  ValueState,
  ValueUpdate,
} from './interpolation-types.ts';
import type { RasterPlacementOptions } from './height.ts';

/** Typed source-local identity. Big integers preserve projected datasets' 64-bit IDs. */
export type VectorId = string | number | bigint;
/** Identity and original attributes of a feature independently of its geometry. */
export interface VectorFeature {
  /** Unique source-local identity. */
  readonly id: VectorId;
  /** Structured attributes copied by the source. */
  readonly properties: Readonly<Record<string, unknown>>;
  /** Members represented in the source's icon point store, in component order. */
  readonly pointIds?: readonly PointId[];
}
/** Geographic vertex of a user-supplied line or polygon. */
export interface VectorPosition extends LngLat {
  /** Optional ellipsoid height in metres. Zero is an explicit height. */
  readonly z?: number;
}
/** One geographic line or polygon belonging to a feature. */
export type VectorFeatureGeometry =
  | {
      /** Draw an open path through the vertices in order. */
      readonly type: 'line';
      /** At least two positions in travel order. */
      readonly vertices: readonly VectorPosition[];
    }
  | {
      /** Fill the area inside the outer ring, excluding any holes. */
      readonly type: 'polygon';
      /** Exterior boundary in perimeter order. The closing vertex is optional. */
      readonly outer: readonly VectorPosition[];
      /** Interior rings of this polygon, each with optional closure. */
      readonly holes?: readonly (readonly VectorPosition[])[];
    };
/** Identity, attributes and geographic shapes of one source feature. */
export interface VectorFeatureInput extends Omit<VectorFeature, 'properties'> {
  /** Structured attributes copied on replacement. Defaults to an empty object. */
  readonly properties?: Readonly<Record<string, unknown>>;
  /** One shape, several shapes in order, or an empty array for a feature without paths. */
  readonly geometry: VectorFeatureGeometry | readonly VectorFeatureGeometry[];
}
/** A contiguous part of one feature, in source order. */
export interface VectorPath {
  /** Ground distance from the original path origin to this part's first vertex, for continuous dashes across pre-cut parts. Defaults to zero. */
  readonly distanceOffsetMeters?: number;
  /** Nested collection and multipart member indices, independent of drawing splits. */
  readonly component?: readonly number[];
  /** Index into the feature table. */
  readonly feature: number;
  /** Independent line, polygon exterior, or hole of the preceding exterior. */
  readonly kind: 'line' | 'outer' | 'hole';
  /** First position in the coordinate column. */
  readonly start: number;
  /** Number of positions, including ring closure. */
  readonly count: number;
}
/** XYZ Web Mercator tile coordinate space. Integer coordinates may extend past the tile. */
export interface VectorTileSpace {
  /** Projection used for linear path interpolation. */
  readonly projection: 'web-mercator';
  /** XYZ zoom from zero through 22. */
  readonly z: number;
  /** Tile column. */
  readonly x: number;
  /** Tile row increasing southward. */
  readonly y: number;
  /** Positive coordinate units across this tile, independent of image resolution. */
  readonly extent: number;
}
/** Complete geometry transaction. Positions remain owned by the caller. */
export interface VectorData {
  /** Original identities and attributes, including features without drawable paths. */
  readonly features: readonly VectorFeature[];
  /** Ordered, disjoint ranges covering the coordinate column. */
  readonly paths: readonly VectorPath[];
  /** Packed x, y and optional ellipsoid height in metres. NaN marks absent height. */
  readonly coordinates: Float64Array;
  /** Omit for longitude/latitude in degrees. Projected positions use signed 32-bit integers except for line endpoints clipped at tile edges. */
  readonly space?: VectorTileSpace;
  /** Draw only inside the specified XYZ tile. Buffered coordinates remain available through getFeature. */
  readonly clipToTile?: boolean;
  /** Per-position outgoing-edge flags. Bit 0 marks an original edge, bits 1 and 2 mark clipped start/end points whose caps are suppressed. Omit for original geometry. */
  readonly edgeFlags?: Uint8Array;
}
/** One independently projected portion of a vector dataset, in draw order. */
export interface VectorGeometryPart {
  /** Stable paint group shared by parts using the same drawing rule. */
  readonly group: string;
  /** Geometry whose feature identities are unique across the submitted parts. */
  readonly data: VectorData;
}
/** A group of geographic features that can be reused across replacements. */
export interface VectorFeaturePart {
  /** Paint group shared by features using the same drawing rule. */
  readonly group: string;
  /** Features in source order, with identities unique across all submitted parts. */
  readonly features: readonly VectorFeatureInput[];
}
/** Color, stroke width and dash pattern overrides for a named geometry group. */
export type VectorGroupPaint = Partial<
  Pick<VectorPaint, 'color' | 'width' | 'dash'>
>;
/** Snapshot of geometry successfully admitted to a source. */
export interface VectorGeometryState {
  /** Increases on each successful replacement. */
  readonly revision: number;
  /** Original features including empty geometries. */
  readonly featureCount: number;
  /** Number of paths and rings. */
  readonly pathCount: number;
  /** Number of input coordinates. */
  readonly vertexCount: number;
}
/** A feature and just its own detached coordinate ranges. */
export interface VectorFeatureDetail extends VectorFeature {
  /** Coordinate system of the returned positions. Omitted for longitude/latitude. */
  readonly space?: VectorTileSpace;
  /** Independent components in input order. */
  readonly paths: readonly {
    /** Index of the original path in the submitted table. */
    readonly part: number;
    /** Nested member address, when provided by the caller. */
    readonly component?: readonly number[];
    /** Path role. */
    readonly kind: VectorPath['kind'];
    /** Ground distance of the first vertex along the original path, when nonzero. */
    readonly distanceOffsetMeters?: number;
    /** Original positions with optional input height. */
    readonly coordinates: readonly (readonly number[])[];
  }[];
}
/** A registered vector source with an icon point store and resident variable-length geometry. */
export interface VectorSource extends PointSourceAccess {
  /** Source kind. */
  readonly type: 'vector';
  /** Atomically replaces the complete vector dataset using named geographic coordinates.
   * @param features Features in source order. An empty array clears the geometry.
   * @param points Optional complete icon point membership, published in the same revision.
   * Omit to preserve the current points. Invalid input preserves both geometry and points. */
  readonly replaceFeatures: (
    features: readonly VectorFeatureInput[],
    points?: readonly PointSnapshotInput[]
  ) => void;
  /** @param data Complete copied revision. Failure preserves the previous revision. @param points Optional point membership to publish atomically with the paths. */
  readonly replaceGeometry: (
    data: VectorData,
    points?: readonly PointSnapshotInput[]
  ) => void;
  /** Replaces independently clipped geometries atomically. Parts in the new list that retain
   * their object identity reuse their previously copied geometry. Submit a new part after editing.
   * @param parts Complete ordered membership of geographic feature groups or packed geometries.
   * @param points Optional replacement icon membership. */
  readonly replaceGeometryParts: (
    parts: readonly (VectorGeometryPart | VectorFeaturePart)[],
    points?: readonly PointSnapshotInput[]
  ) => void;
  /** @returns Counts and revision without reading back coordinates. */
  readonly getGeometryState: () => VectorGeometryState;
  /** @param offset First feature in source order. @param limit Requested IDs, at most 1000. @returns Detached page of original identities. */
  readonly getFeatureIds: (
    offset: number,
    limit: number
  ) => readonly VectorId[];
  /** @param id Original identity. @returns Detached attributes without copying geometry. */
  readonly getFeatureProperties: (
    id: VectorId
  ) => Readonly<Record<string, unknown>> | undefined;
  /** @param id Original identity. @returns A detached feature, or undefined. */
  readonly getFeature: (id: VectorId) => VectorFeatureDetail | undefined;
}
/** Registers an empty vector dataset with the map. */
export interface VectorSourceOptions extends SourceMetadata {
  /** Unique map-local source ID. */
  readonly id: string;
  /** Source kind. */
  readonly type: 'vector';
}
/** Vector paint shared by the public API and saved projects. */
export interface VectorPaint {
  /** Ink and gap lengths in multiples of the line width. Omit or use null for a solid stroke. */
  readonly dash?: readonly [number, number] | null;
  /** CSS-style hexadecimal RGB. */
  readonly color: string;
  /** Stroke width for a line display. */
  readonly width: number;
  /** Width unit. Pixels are CSS pixels. */
  readonly unit: 'pixels' | 'meters';
  /** Which original boundaries to stroke. */
  readonly lines: 'all' | 'lines' | 'outlines';
  /** Treatment of open endpoints. */
  readonly cap: 'round' | 'butt' | 'square';
  /** Treatment of bends. Miter protrusions are limited to four half-widths. */
  readonly join: 'round' | 'bevel' | 'miter';
}
/** Polygon extrusion heights measured in metres above the selected placement surface. */
export interface VectorExtrusion {
  /** Numeric feature attribute holding the roof height. */
  readonly heightProperty: string;
  /** Optional numeric lower height attribute. Missing bases default to zero. */
  readonly baseProperty?: string;
  /** Initial nonnegative multiplier of both heights above the placement surface, defaulting to one. */
  readonly scale?: InitialValue<number>;
}
/** A vector display referencing one dataset. */
export interface VectorLayerOptions extends LayerInitial {
  /** Map-local display ID. */
  readonly id: string;
  /** Drawable geometry. */
  readonly type: 'line' | 'fill';
  /** Live source registered on the view’s dataset. */
  readonly source: VectorSource;
  /** Draw fill polygons with roofs and walls. Missing or inverted heights draw flat. */
  readonly extrusion?: VectorExtrusion;
  /** Initial paint overrides. */
  readonly paint?: Partial<VectorPaint>;
  /** Terrain by default, or a constant height in the scene datum. */
  readonly placement?: RasterPlacementOptions;
}
/** Line or fill display with a common independently editable placement and paint. */
export interface VectorLayer
  extends
    LayerStateAccess<
      RasterLayerState & {
        readonly paint: VectorPaint;
        /** Current height multiplier on an extrusion display. */
        readonly extrusionScale?: number;
      },
      LayerInterpolation & {
        /** Height multiplier state on an extrusion display. */
        readonly extrusionScale?: ValueState<number>;
      }
    >,
    Disposable {
  /** Display identity. */
  readonly id: string;
  /** Geometry drawn by this display. */
  readonly type: 'line' | 'fill';
  /** Shared original geometry. */
  readonly source: VectorSource;
  /** @param point CSS pixel relative to the canvas. @returns Nearest rendered extrusion feature in this layer, or undefined. */
  readonly pickExtrusion: (point: ScreenPoint) => VectorId | undefined;
  /** Changes both roof and base heights about the placement surface without replacing geometry.
   * @param scale Nonnegative multiplier or numerical interpolation command.
   * @param timestampMs Shared command time, defaulting to the current monotonic time.
   * @throws When the display has no extrusion configuration. */
  readonly setExtrusionScale: (
    scale: ValueUpdate<number>,
    timestampMs?: number
  ) => void;
  /** Schedules a nonnegative building multiplier, combined with the layer scale. Each identity starts at one.
   * @param id Resident source feature identity, preserving its number, bigint or string type.
   * @param scale Multiplier or numeric interpolation command with retained settings.
   * @param timestampMs Start on the map's monotonic time base, defaulting to performance.now().
   * @remarks An earlier retarget supersedes later scheduled commands for the same identity.
   * Future starts leave other features and the camera clock unchanged. */
  readonly setFeatureExtrusionScale: (
    id: VectorId,
    scale: ValueUpdate<number>,
    timestampMs?: number
  ) => void;
  /** Reads the individual multiplier independently of the layer scale.
   * @param id Source identity. @param timestampMs Optional projection time; defaults to the last evaluated frame.
   * @returns Immutable interpolation state, or undefined when no override is configured.
   * @throws RangeError for an invalid time or a time earlier than the last evaluated map frame.
   * @remarks Completed commands are released as the map advances. A query does not advance the frame. */
  readonly getFeatureExtrusionInterpolationState: (
    id: VectorId,
    timestampMs?: number
  ) => ValueState<number> | undefined;
  /** Clears the current and scheduled overrides for one identity and restores its unit multiplier.
   * @param id Source feature identity. Clearing an unconfigured identity has no effect. */
  readonly clearFeatureExtrusionScale: (id: VectorId) => void;
  /** @returns Current immutable paint. */
  readonly getPaint: () => VectorPaint;
  /** @param paint Fields to change; rejects an invalid update atomically. */
  readonly setPaint: (paint: Partial<VectorPaint>) => void;
  /** Replaces group-specific paint overrides. Unlisted groups inherit the display paint.
   * @param paints Overrides keyed by the geometry part's group. */
  readonly setGroupPaints: (
    paints: Readonly<Record<string, VectorGroupPaint>>
  ) => void;
  /** @param placement Terrain or a constant height in metres. */
  readonly setPlacement: (placement: RasterPlacementOptions) => void;
  /** Removes the display and releases its rendering resources. */
  readonly release: () => void;
}
