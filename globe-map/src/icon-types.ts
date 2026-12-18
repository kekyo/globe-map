// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  LngLat,
  InitialValue,
  ValueUpdate,
  ValueState,
  LayerState,
  LayerInitial,
  LayerInterpolation,
  LayerStateAccess,
  PointSource,
  PointId,
  StateObserver,
} from './types.ts';
import type { VectorId } from './vector-types.ts';

/** Optional placement shared by one view's icons, path labels and automatic MVT labels. */
export interface SymbolLayout {
  /** Displays with the same nonempty name compete for space. */
  readonly group: string;
  /** Larger values win. Equal priorities favor the upper display. */
  readonly priority?: number;
  /** A selected identity takes precedence within its group. Omit to restore normal order. */
  readonly preferredId?: VectorId;
}

/** A symbol in the last presented frame. */
export interface SymbolHit {
  /** Display identifier. */
  readonly layerId: string;
  /** Point, line label or MVT feature identity. */
  readonly id: VectorId;
  /** Kind of geometry used for hit testing. */
  readonly kind: 'icon' | 'line-label' | 'mvt';
  /** Physical layer for MVT-derived symbols. */
  readonly sourceLayer?: string;
  /** MVT identity accepted by getMvtFeatures().getFeature(). */
  readonly featureId?: VectorId;
}

/** Screen orientation and choice of center for geographic labels. */
export interface LabelLayout {
  /** Auto follows the road and keeps point names horizontal. Map follows the road or local east. */
  readonly rotation?: 'auto' | 'viewport' | 'map';
  /** Visible centers on the longest visible run. Fixed uses the geographic path midpoint. */
  readonly placement?: 'visible' | 'fixed';
}

/** Immutable geographic path registered on a dataset. */
export interface LineLabelPath extends Disposable {
  /** Number of geographic vertices. */
  readonly length: number;
  /** @param index Vertex index, or a negative offset from the end.
   * @returns A detached longitude/latitude pair, or undefined outside the path. */
  readonly at: (index: number) => LngLat | undefined;
  /** Releases the caller's path. Layers currently using it keep their references. */
  readonly release: () => void;
}

/** One horizontally typeset image to bend along a line on the rendered ground. */
export interface LineLabel extends LabelLayout {
  /** Identity returned by pickSymbol. Omit to use the image ID. */
  readonly id?: string | number;
  /** Registered geographic vertices. Pass a joined path when two tiles describe one label. */
  readonly path: LineLabelPath;
  /** Registered dataset image. Its left edge is the beginning of the label. */
  readonly image: IconImage;
  /** Positive label length along the projected path, in CSS pixels. */
  readonly width: number;
  /** Positive label thickness perpendicular to the path, in CSS pixels. */
  readonly height: number;
}

/** Orientation of a geographic icon. Billboard uses the camera's screen axes. */
export type IconMode = 'billboard' | 'surface' | 'billboard-perspective';
/** CSS pixels at the feature depth, or physical metres independent of camera distance. */
export type IconSizeUnit = 'pixels' | 'meters';

/** Immutable image registered on a dataset and usable by its views. */
export interface IconImage extends Disposable {
  /** Unique registration ID within the owning dataset. */
  readonly id: string;
  /** Image width in source pixels, independent of display size. */
  readonly width: number;
  /** Image height in source pixels. */
  readonly height: number;
  /** Releases the image. Throws while referenced; repeated calls are harmless. */
  readonly release: () => void;
}

/** Static image registration; supplied bitmaps and data remain owned by the caller. */
export interface AddIconOptions {
  /** Nonempty dataset-wide image ID, reserved until loading completes or fails. */
  readonly id: string;
  /** URL fetched with CORS, or decoded static pixels copied during registration. */
  readonly image: string | ImageBitmap | ImageData;
}

/** Primary rotation references in native GmIconRotationAlignment order. */
export const iconRotationAlignments = ['image', 'map', 'bearing'] as const;

/** Evaluated icon display, independent of the source's geographic data. */
export interface IconStyle {
  /** Live image registered on the same dataset. */
  readonly image: IconImage;
  /** Orientation mode; initially billboard. */
  readonly mode: IconMode;
  /** Image rotates in the mode’s own axes. Map projects the geographic course at the point.
   * Bearing turns a billboard by the clockwise geographic course minus the camera bearing, independently of pitch. */
  readonly rotationAlignment: (typeof iconRotationAlignments)[number];
  /** Unit for width and height; initially pixels. */
  readonly sizeUnit: IconSizeUnit;
  /** Nonnegative width, before scaleX. Zero hides the icon. */
  readonly width: number;
  /** Nonnegative height, before scaleY. Zero hides the icon. */
  readonly height: number;
  /** Anchor in [0,1] from the image's top left; initially [0.5,0.5]. */
  readonly anchor: readonly [number, number];
  /** Clockwise degrees about the anchor; initially zero. */
  readonly rotation: number;
  /** Nonnegative horizontal multiplier; initially one. */
  readonly scaleX: number;
  /** Nonnegative vertical multiplier; initially one. */
  readonly scaleY: number;
  /** Normalized RGBA multiplied with the image; initially white. */
  readonly color: readonly [number, number, number, number];
}

/** Initial display values and retained numeric interpolation settings. */
export interface IconStyleInitial {
  /** Live image registered on the dataset. */
  readonly image: IconImage;
  /** Initial orientation. */
  readonly mode?: IconMode;
  /** Rotation reference for the primary image; initially image. */
  readonly rotationAlignment?: IconStyle['rotationAlignment'];
  /** Initial display unit. */
  readonly sizeUnit?: IconSizeUnit;
  /** Required nonnegative width. */
  readonly width: InitialValue<number>;
  /** Required nonnegative height. */
  readonly height: InitialValue<number>;
  /** Immediate normalized anchor. */
  readonly anchor?: readonly [number, number];
  /** Initial clockwise rotation. Updates use the shortest arc, with positive 180-degree ties. */
  readonly rotation?: InitialValue<number>;
  /** Initial horizontal multiplier. */
  readonly scaleX?: InitialValue<number>;
  /** Initial vertical multiplier. */
  readonly scaleY?: InitialValue<number>;
  /** Initial RGBA with common or per-component settings. */
  readonly color?:
    | InitialValue<IconStyle['color']>
    | readonly [
        InitialValue<number>,
        InitialValue<number>,
        InitialValue<number>,
        InitialValue<number>,
      ];
}

/** Atomic display patch. Discrete changes do not restart unrelated numeric intervals. */
export interface IconStyleUpdate {
  /** Rotation reference for the primary image, including per-feature rotation overrides. */
  readonly rotationAlignment?: IconStyle['rotationAlignment'];
  /** Immediate replacement image. */
  readonly image?: IconImage;
  /** Immediate orientation change. */
  readonly mode?: IconMode;
  /** Immediate unit change, without converting numeric width or height. */
  readonly sizeUnit?: IconSizeUnit;
  /** Width value or retained settings. */
  readonly width?: ValueUpdate<number>;
  /** Height value or retained settings. */
  readonly height?: ValueUpdate<number>;
  /** Immediate normalized anchor. */
  readonly anchor?: readonly [number, number];
  /** Clockwise rotation value or settings. */
  readonly rotation?: ValueUpdate<number>;
  /** Horizontal scale value or settings. */
  readonly scaleX?: ValueUpdate<number>;
  /** Vertical scale value or settings. */
  readonly scaleY?: ValueUpdate<number>;
  /** RGBA values/settings together or per component. */
  readonly color?:
    | ValueUpdate<IconStyle['color']>
    | readonly [
        ValueUpdate<number>,
        ValueUpdate<number>,
        ValueUpdate<number>,
        ValueUpdate<number>,
      ];
}

/** Immutable common settings and evaluated icon appearance. */
export interface IconLayerState extends LayerState {
  /** Current shared appearance. */
  readonly style: IconStyle;
}

/** Independent numeric intervals for icon display values. */
export interface IconLayerInterpolation extends LayerInterpolation {
  /** Display width. */
  readonly width: ValueState<number>;
  /** Display height. */
  readonly height: ValueState<number>;
  /** Clockwise angle. */
  readonly rotation: ValueState<number>;
  /** Horizontal multiplier. */
  readonly scaleX: ValueState<number>;
  /** Vertical multiplier. */
  readonly scaleY: ValueState<number>;
  /** Red, green, blue and alpha. */
  readonly color: readonly [
    ValueState<number>,
    ValueState<number>,
    ValueState<number>,
    ValueState<number>,
  ];
}

/** A display referencing geographic point data and a registered image. */
export interface IconLayerOptions extends LayerInitial {
  /** Nonempty map-wide layer ID. */
  readonly id: string;
  /** Display kind. */
  readonly type: 'icons';
  /** Live point source registered on the same dataset. */
  readonly source: PointSource;
  /** Image and explicit display dimensions. */
  readonly style: IconStyleInitial;
}

/** One secondary image repeated for every point in an icon layer's source. */
export interface LinkedIconImage {
  /** Unique, nonempty name within this layer. */
  readonly id: string;
  /** Shared image used by points without an individual image. */
  readonly image: IconImage;
  /** Image replacements for existing points. Repeated IDs use the last entry.
   * Removing a point clears its replacement, including when its ID is later reused. */
  readonly featureImages?: readonly {
    readonly id: PointId;
    readonly image: IconImage;
  }[];
  /** Width in the primary layer's size unit. */
  readonly width: number;
  /** Height in the primary layer's size unit. */
  readonly height: number;
  /** Image plane. Defaults to the primary image's current mode.
   * Both billboard modes orbit parallel to the viewport. A surface image orbits on the reference plane.
   * Choose 'parent-image' to attach in the reference image's rotated axes,
   * sharing its plane and unit scale through changes of camera and placement.
   * In this mode bearing and rotation are clockwise relative to that image. */
  readonly mode?: IconMode | 'parent-image';
  /** Normalized image point attached to the calculated pivot. Defaults to the center. */
  readonly anchor?: readonly [number, number];
  /** Reference image and position on it. Defaults to the primary image's anchor. */
  readonly origin?: {
    /** Name of another linked image, or omit for the primary image. */
    readonly image?: string;
    /** Anchor pivot or visual center after image rotation and scaling. */
    readonly at?: 'anchor' | 'center';
  };
  /** Orbit radius from the referenced origin, in the layer's size unit. */
  readonly distance?: InitialValue<number>;
  /** Clockwise orbit angle from screen up for billboards or from the reference plane's up direction otherwise. */
  readonly bearing?: InitialValue<number>;
  /** Clockwise rotation around this image's own anchor. */
  readonly rotation?: InitialValue<number>;
  /** Opacity multiplied by the layer opacity. */
  readonly opacity?: InitialValue<number>;
  /** Smaller values draw earlier. The primary image uses 0. Default 1.
   * A 'parent-image' decoration uses this order within its point's composite.
   * The outer image orders the composite relative to other images. Composites
   * of the same image at different points paint from farthest to nearest. */
  readonly order?: number;
  /** Segment from the referenced origin to this image's pivot, behind both images. */
  readonly leaderLine?: {
    /** Positive thickness in the layer's size unit on the orbit plane. */
    readonly width: number;
    /** Normalized red, green, blue and alpha. */
    readonly color: IconStyle['color'];
  };
}

/** Independent animated updates for an existing linked image. */
export interface LinkedIconUpdate {
  /** Display width in the layer's size unit. Zero hides the image. */
  readonly width?: ValueUpdate<number>;
  /** Display height in the layer's size unit. Zero hides the image. */
  readonly height?: ValueUpdate<number>;
  /** Positive thickness of an existing leader line in the layer's size unit. */
  readonly leaderLineWidth?: number;
  /** New radius or retained interpolation. */
  readonly distance?: ValueUpdate<number>;
  /** New orbit angle or retained shortest-angle interpolation. */
  readonly bearing?: ValueUpdate<number>;
  /** New rotation about this image's anchor or retained interpolation. */
  readonly rotation?: ValueUpdate<number>;
  /** New opacity or retained interpolation. */
  readonly opacity?: ValueUpdate<number>;
}

/** Linear fade by distance from the camera to a point's displayed position.
 * Distance uses local horizontal metres and the difference in altitude. */
export interface IconDistanceFadeRange {
  /** Distance in metres through which the original opacity is retained. Must be nonnegative. */
  readonly startMeters: number;
  /** Distance in metres at which opacity reaches zero. Must be greater than startMeters. */
  readonly endMeters: number;
}

/** Default fade range for a layer and optional ranges for individual points. */
export interface IconDistanceFade extends IconDistanceFadeRange {
  /** Existing points with independent ranges. A removed point's range expires with its ID generation. */
  readonly features?: readonly (IconDistanceFadeRange & {
    /** ID of a point in this layer's source. Each ID may appear once. */
    readonly id: PointId;
  })[];
}

/** Icon display; removing it preserves its source and registered images. */
export interface IconLayer
  extends LayerStateAccess<IconLayerState, IconLayerInterpolation>, Disposable {
  /** Stable layer ID. */
  readonly id: string;
  /** Display kind. */
  readonly type: 'icons';
  /** Shared geographic data. */
  readonly source: PointSource;
  /** @param patch Appearance patch validated before applying any change.
   * @param timestampMs Shared command time, defaulting to performance.now(). */
  readonly setStyle: (patch: IconStyleUpdate, timestampMs?: number) => void;
  /** Replaces the graph of secondary images for every point. Invalid references and cycles reject the whole graph.
   * @param images Attachment definitions, in tie-breaking draw order. An empty array removes all attachments. */
  readonly setLinkedImages: (images: readonly LinkedIconImage[]) => void;
  /** Updates one attachment's animation without interrupting other channels.
   * @param id Linked image name. @param patch Animated fields. @param timestampMs Shared monotonic input time. */
  readonly updateLinkedImage: (
    id: string,
    patch: LinkedIconUpdate,
    timestampMs?: number
  ) => void;
  /** Treats the image red channel as the foreground mask and the remaining alpha as a halo.
   * @param color Normalized halo RGBA, or null to draw ordinary image colors. Foreground uses the effective feature tint. */
  readonly setMaskHalo: (color: IconStyle['color'] | null) => void;
  /** Replaces the ground-line labels drawn above this layer's point icons.
   * @param labels Labels in drawing order. Each image is centered once on a visible
   * continuous section long enough to contain it, keeping the image upright.
   * @remarks Dimensions are copied and paths and images retained until replacement
   * or disposal. Labels share the layer's tint, halo, visibility and opacity. */
  readonly setLineLabels: (labels: readonly LineLabel[]) => void;
  /** Replaces the distance fade for this view, including its per-point ranges.
   * Each frame multiplies the point's icon, linked images and leaders by the same
   * linear distance factor. Base opacity and its interpolation remain independent.
   * @param fade Default and optional per-point ranges in metres, or null to clear them. */
  readonly setDistanceFade: (fade: IconDistanceFade | null) => void;
  /** Apply an atomic batch; omitted fields keep their override or inherit the layer.
   * @param patches Existing source IDs and display changes. @param timestampMs Shared command time. */
  readonly setFeatureStyles: (
    patches: readonly IconFeatureUpdate[],
    timestampMs?: number
  ) => void;
  /** @param ids Existing source IDs whose complete overrides and intervals are discarded. */
  readonly clearFeatureStyles: (ids: readonly PointId[]) => void;
  /** @param id Source feature. @param timestampMs Optional pure evaluation time.
   * @returns Effective appearance, or undefined if the feature does not exist. */
  readonly getFeatureStyle: (
    id: PointId,
    timestampMs?: number
  ) => IconFeatureState | undefined;
  /** @param ids Selected source features. @param timestampMs Optional pure evaluation time.
   * @returns Effective appearances in the same order. */
  readonly getFeatureStyles: (
    ids: readonly PointId[],
    timestampMs?: number
  ) => readonly (IconFeatureState | undefined)[];
  /** @param id Source feature to observe, including deletion and ID reuse.
   * @returns Stable observer; only subscribed appearances are published each frame. */
  readonly observeFeatureStyle: (
    id: PointId
  ) => StateObserver<IconFeatureState | undefined>;
  /** Removes this display; idempotent. */
  readonly release: () => void;
}

/** Per-feature appearance patch. Dimensions, unit, mode and anchor remain layer-wide. */
export interface IconFeatureUpdate extends Pick<
  IconStyleUpdate,
  'image' | 'rotation' | 'scaleX' | 'scaleY' | 'color'
> {
  /** Existing ID in this layer's source. */
  readonly id: PointId;
  /** Multiplier for layer opacity; initially one, independent of the layer's opacity. */
  readonly opacity?: ValueUpdate<number>;
}

/** Effective per-feature appearance and independent interpolation snapshots. */
export interface IconFeatureState extends Pick<
  IconStyle,
  'image' | 'rotation' | 'scaleX' | 'scaleY' | 'color'
> {
  /** Source feature ID. */
  readonly id: PointId;
  /** Source lifetime generation, changed after deletion and re-addition. */
  readonly generation: number;
  /** Multiplier for layer opacity. */
  readonly opacity: number;
  /** Numeric state; inherited fields reflect their current layer interval. */
  readonly interpolation: Pick<
    IconLayerInterpolation,
    'opacity' | 'rotation' | 'scaleX' | 'scaleY' | 'color'
  >;
}
