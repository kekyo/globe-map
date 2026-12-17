// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/// <reference lib="esnext.disposable" preserve="true" />

import type {
  MvtSource,
  MvtViewFeatures,
  MvtSourceOptions,
  MvtLayer,
  MvtLayerOptions,
  MvtVectorLayer,
  MvtVectorLayerOptions,
  MvtIconLayer,
  MvtIconLayerOptions,
} from './mvt-types.ts';
import type {
  VectorSource,
  VectorSourceOptions,
  VectorLayer,
  VectorLayerOptions,
} from './vector-types.ts';
import type {
  InitialValue,
  InterpolationOptions,
  ValueUpdate,
  ValueState,
} from './interpolation-types.ts';
import type { RasterPlacement, RasterPlacementOptions } from './height.ts';
import type {
  PointPlacementOptions,
  PointHeightState,
} from './point-placement-types.ts';
import type {
  PointHeightCorrection,
  RegisteredTerrain,
  RegisteredHeightCorrection,
} from './height-context-types.ts';
import type {
  PointHistory,
  PointHistoryBuilder,
  PointHistoryDisplay,
  PointHistoryRecord,
} from './point-history-types.ts';
import type {
  PointCoordinateBatch,
  PointCoordinateBatchOptions,
} from './point-coordinate-types.ts';
import type { PointLiveProjection } from './point-live-projection-types.ts';
import type { PointLiveHistoryFactory } from './point-live-history-types.ts';
import type { RecordTimeFactory } from './record-time-types.ts';
import type {
  HeightGridFactory,
  HeightGridAcquisition,
  HeightGridAcquisitionStatus,
} from './height-grid-factory-types.ts';
export type {
  PointLiveProjection,
  PointLiveProjectionChange,
  PointLivePreparation,
  PointLivePrepareOptions,
  PointLiveApplyResult,
  PointLiveOperation,
} from './point-live-projection-types.ts';
export type {
  PointCoordinateBatch,
  PointCoordinateBatchOptions,
  PointCoordinateColumns,
  PointCoordinateInterpolation,
} from './point-coordinate-types.ts';
import type {
  TerrainInput,
  TerrainState,
  TerrainTileSelection,
  TerrainTileSelectionOptions,
} from './terrain-types.ts';
export type {
  EasingMode,
  InterpolationEasing,
  InterpolationPath,
  InterpolationOptions,
  InitialValue,
  ValueUpdate,
  ValueState,
} from './interpolation-types.ts';

/** Geographic coordinates in degrees. */
export interface LngLat {
  /** Continuous longitude, positive east. Values may exceed ±180°. */
  readonly lng: number;
  /** Latitude, positive north. */
  readonly lat: number;
}

/** A point on the ground currently represented by rendered triangles. */
export interface SurfaceLocation extends LngLat {
  /** Radial metres in the scene's vertical reference; zero without terrain. */
  readonly z: number;
}

/** Camera position above the spherical Earth. */
export interface GlobeView extends LngLat {
  /** Altitude above the surface in metres, not a tile zoom level. */
  readonly z: number;
  /** Clockwise heading in degrees: 0 is north up, 90 is east up. */
  readonly bearing: number;
  /** Degrees from nadir toward the heading, constrained inside the Earth's tangent. */
  readonly pitch: number;
}

/** Angular input policy; shortest chooses a positive turn for an exact 180-degree difference. */
export type BearingPath = 'shortest' | 'continuous';
/** Heading update. Path-only changes reconstruct the interval without advancing input history. */
export type BearingUpdate =
  | number
  | (Exclude<ValueUpdate<number>, number> & {
      /** Retained policy; defaults to shortest. Continuous preserves multiple revolutions. */
      readonly path?: BearingPath;
    });
/** Immediately placed camera values with independent settings for later updates. */
export interface GlobeInitialView {
  /** Initial degrees from nadir; defaults to zero and is constrained by altitude. */
  readonly pitch?: InitialValue<number>;
  /** Continuous longitude. */
  readonly lng: InitialValue<number>;
  /** Latitude, clamped to the Web Mercator extent. */
  readonly lat: InitialValue<number>;
  /** Altitude, clamped to the map's limits. */
  readonly z: InitialValue<number>;
  /** Initial heading and optional retained angular policy. */
  readonly bearing:
    | InitialValue<number>
    | (Exclude<InitialValue<number>, number> & {
        /** Retained angular policy; defaults to shortest. */
        readonly path?: BearingPath;
      });
}
/** Partial camera update, evaluated at one shared command time. */
export interface GlobeViewUpdate {
  /** Degrees from nadir and/or interpolation settings; altitude constrains the effective value. */
  readonly pitch?: ValueUpdate<number>;
  /** Continuous longitude and/or interpolation settings. */
  readonly lng?: ValueUpdate<number>;
  /** Latitude and/or interpolation settings. */
  readonly lat?: ValueUpdate<number>;
  /** Altitude and/or interpolation settings. */
  readonly z?: ValueUpdate<number>;
  /** Heading value, settings and/or angular policy. */
  readonly bearing?: BearingUpdate;
}
/** Evaluated camera items, retaining input targets and unconstrained prediction endpoints. */
export interface GlobeViewInterpolation {
  /** Pitch with altitude-constrained current value and retained input target. */
  readonly pitch: ValueState<number>;
  /** Continuous longitude. */
  readonly lng: ValueState<number>;
  /** Clamped latitude. */
  readonly lat: ValueState<number>;
  /** Clamped altitude. */
  readonly z: ValueState<number>;
  /** Heading with retained angular policy. */
  readonly bearing: ValueState<number> & {
    /** Policy used to interpret the input heading and prediction delta. */
    readonly path: BearingPath;
  };
}

/** A point in the canvas content area, in CSS pixels before CSS transforms. */
export interface ScreenPoint {
  /** Distance from the content's left edge, excluding border and padding. */
  readonly x: number;
  /** Distance from the content's top edge, excluding border and padding. */
  readonly y: number;
}

/** Permitted camera heights in metres. */
export interface ViewLimits {
  /** Minimum altitude; must be positive. */
  readonly minAltitude: number;
  /** Maximum altitude; must be at least minAltitude. */
  readonly maxAltitude: number;
}

/** Top-left XYZ layout: Web Mercator has 1×1 roots; equirectangular has 2×1 roots including both poles. */
export type TilingScheme = 'web-mercator' | 'equirectangular';

/** An XYZ raster source with an explicit projection and root layout. */
export interface TileSource {
  /** Required immutable coordinate convention. Level z has 2^z rows and either 2^z or 2^(z+1) columns. */
  readonly tilingScheme: TilingScheme;
  /** URL containing {z}, {x} and {y}; {z} is the integer tile zoom. */
  readonly urlTemplate: string;
  /** Width and height of each tile image in pixels. */
  readonly tileSize: number;
  /** Lowest available integer zoom, at least zero. */
  readonly minZoom: number;
  /** Highest available integer zoom, at most 22. */
  readonly maxZoom: number;
}

/** Requested rendering quality, independent of CSS layout and camera coordinates. */
export interface GlobeQuality {
  /** Positive finite multiplier of device pixel ratio; defaults to 1. */
  readonly renderScale: number;
  /** Positive finite pixel-ratio ceiling, or null for no user ceiling; defaults to null. */
  readonly maxPixelRatio: number | null;
  /** Raster minification filter; defaults to trilinear, which uses mipmaps. */
  readonly textureFiltering: 'linear' | 'trilinear';
  /** Cast-shadow map resolution in texels per side: 1024 for standard (default)
   * and 2048 for high. Only applies when lighting casts shadows. */
  readonly shadowQuality: 'standard' | 'high';
  /** Finite anisotropy request of at least 1; defaults to 16 and is capped by GPU support. */
  readonly anisotropy: number;
  /**
   * Positive finite target for projected chord error in drawing-buffer pixels;
   * defaults to 0.075. Resource limits may prevent reaching this target.
   */
  readonly geometryErrorPixels: number;
  /** Positive finite imagery-resolution multiplier relative to the drawing buffer; defaults to 1. */
  readonly tileResolutionScale: number;
}

/** Actual rendering state at the time of the query. */
export interface GlobeRenderingInfo {
  /** Coordinate backend selected during asynchronous initialization. */
  readonly wasm: 'scalar' | 'simd';
  /** Actual drawing-buffer width in pixels; zero while the context is lost. */
  readonly width: number;
  /** Actual drawing-buffer height in pixels; zero while the context is lost. */
  readonly height: number;
  /** Actual context antialiasing, or null while the context is lost. */
  readonly antialias: boolean | null;
  /** Applied texture anisotropy; 1 if unsupported, or null while the context is lost. */
  readonly anisotropy: number | null;
  /** Whether GPU resources are currently unavailable. */
  readonly contextLost: boolean;
  /** Whether the last tile selection relaxed the geometry target to fit resource limits. */
  readonly geometryLimited: boolean;
  /** Number of raster patches in the last submitted frame; zero while the context is lost. */
  readonly tileCount: number;
  /** Number of mesh vertices in the last submitted frame; zero while the context is lost. */
  readonly vertexCount: number;
}

interface ExtrusionLighting {
  /** Shade roofs and walls according to their orientation. Defaults to true in lit modes. */
  readonly extrusionShading?: boolean;
  /** Fraction of direct light blocked by extrusions, in [0,1]. Defaults to zero, which skips the shadow pass. */
  readonly shadowStrength?: number;
}

/** Surface illumination; icons and the star background keep their own colors. */
export type GlobeLighting =
  | {
      /** Bypasses lighting and sRGB conversion, preserving raster colors. */
      readonly mode: 'none';
    }
  | (ExtrusionLighting & {
      /** A directional light fixed relative to the camera. */
      readonly mode: 'fixed';
      /** Direction from the surface toward the light: screen right, up, and toward the viewer.
       * @remarks Any finite nonzero vector is accepted and normalized internally. */
      readonly directionToLight: readonly [number, number, number];
      /** Minimum linear-light brightness in [0,1]; the app defaults to 0.12. */
      readonly ambient: number;
      /** Terminator smoothing in [0,1]; zero is Lambert diffuse, the app defaults to 0.2. */
      readonly softness: number;
    })
  | (ExtrusionLighting & {
      /** Sun direction fixed to the explicitly supplied UTC time, independent of the camera. */
      readonly mode: 'sunlight';
      /** UTC Unix milliseconds in the ECMAScript Date range, inclusive ±8.64e15.
       * @remarks Required; the library never reads the wall clock or advances this time itself. */
      readonly utcTimeMs: number;
      /** Minimum linear-light brightness in [0,1]. */
      readonly ambient: number;
      /** Terminator smoothing in [0,1]; zero is Lambert diffuse. */
      readonly softness: number;
    });

/** Deterministic distant stars, independent of the surface lighting. */
export interface GlobeStars {
  /** Whether to draw stars; defaults to true. */
  readonly enabled: boolean;
  /** Finite intensity multiplier in [0,1]; defaults to 1. */
  readonly brightness: number;
  /** Unsigned 32-bit integer controlling the stable distribution; defaults to 1. */
  readonly seed: number;
  /** Integer star count in [0,10000]; defaults to 1000. */
  readonly count: number;
  /** Maximum random diameter in CSS pixels, in [0.5,32]; defaults to 3.5.
   * Each star retains a seeded diameter fraction between 3/7 and 1. */
  readonly maxDiameter: number;
}

/** Defaults for camera commands and pointer gestures on one map. */
export interface CameraMotionOptions {
  /** Duration in milliseconds for known targets, default 180. Zero applies numeric targets immediately. */
  readonly durationMs?: number;
  /** Continue a sufficiently sampled pan or rotation after release. Defaults to true, independently of durationMs. */
  readonly inertia?: boolean;
}

/** Options for the geographic dataset and its Wasm heap. */
export interface GlobeDataOptions {
  /** Coordinate backend; auto detects SIMD support and falls back to scalar Wasm. */
  readonly wasm?: WasmVariant;
  /** Height-data factory to share with this dataset; omitted creates an independent heap.
   * @remarks Omitted/auto wasm uses the factory's actual backend. An explicit
   * mismatch is rejected before GL acquisition. External samples outlive this map. */
  readonly heightGridFactory?: HeightGridFactory;
}

/** How a view composites labels against visible 3D surfaces. */
export type LabelDepthMode = 'scene' | 'overlay';

/** Initial settings for one independently controlled globe view. */
export interface GlobeOptions {
  /** Hide fragments of labels behind solids by default (scene), or draw them in front (overlay). */
  readonly labelDepthMode?: LabelDepthMode;
  /** Camera smoothing defaults. False requests immediate camera commands and gestures. */
  readonly cameraMotion?: false | CameraMotionOptions;
  /** Initial camera position. */
  readonly view: GlobeInitialView;
  /** Altitude bounds; defaults to 100–50,000,000 metres. */
  readonly limits?: ViewLimits;
  /** Vertical perspective field of view in degrees; defaults to 45. */
  readonly fieldOfView?: number;
  /** Initial quality overrides; omitted fields use their documented defaults. */
  readonly quality?: Partial<GlobeQuality>;
  /** Initial surface illumination; defaults to { mode: 'none' }. */
  readonly lighting?: GlobeLighting;
  /** Initial stars; omitted fields use their documented defaults. */
  readonly stars?: Partial<GlobeStars>;
  /** Datum for normalized rendering heights; defaults to 'sphere'. */
  readonly verticalReference?: string;
  /**
   * Requests context antialiasing; defaults to true. Availability is browser-dependent.
   * @remarks Applies only when the canvas first acquires its WebGL2 context.
   * To change this attribute, create a globe on a different canvas.
   * Multisampled rendering requires OES_shader_multisample_interpolation.
   * Creation rejects when it is unavailable; restoration reports an error and
   * does not resume drawing. Single-sample rendering does not require it.
   */
  readonly antialias?: boolean;
}

/** Wasm backend selection; both explicit backends have the same API. */
export type WasmVariant = 'auto' | 'scalar' | 'simd';

/** Events emitted by a geographic dataset independently of its views. */
export interface GlobeDataEvents {
  /** Source identities, configuration or lifetime changed. */
  readonly sourceschange: undefined;
}

/** Events emitted by a globe view. */
export interface GlobeEvents {
  /** Visible source credits changed. */
  readonly attributionschange: undefined;
  /** Layer identities or their lifetime changed. */
  readonly layerschange: undefined;
  /** The camera changed, after clamping the requested view. */
  readonly viewchange: GlobeView;
  /** A frame was submitted to WebGL. */
  readonly render: GlobeView;
  /** The latest view has been rendered and its requests have settled. */
  readonly idle: GlobeView;
  /** A recoverable tile or rendering error; tile failures identify the owning source. */
  readonly error: Error & { readonly sourceId?: string };
  /** The browser lost the WebGL context. */
  readonly contextlost: undefined;
  /** GPU resources have been recreated after context restoration. */
  readonly contextrestored: undefined;
}

/** Geographic sources, observations and images retained independently of any canvas. */
export interface GlobeData
  extends PointLiveHistoryFactory, RecordTimeFactory, Disposable {
  /** Height jobs and samples in the dataset's heap. External samples retain their own lifetime. */
  readonly heightGrids: HeightGridFactory;
  /** Adapt an independent data source without exposing the native runtime.
   * @param source External observations and time index. @param options Window and memory limits. @returns Dataset-scoped provider. */
  readonly createPointTimelineProvider: (
    source: import('./point-timeline-types.ts').PointTimelineSource,
    options?: import('./point-timeline-types.ts').PointTimelineProviderOptions
  ) => import('./point-timeline-types.ts').PointTimelineProvider;
  /** @param terrain Decoded ground, grid hierarchy or prepared XYZ tiles.
   * @returns Immutable registered terrain. Samples survive disposal of the input and are shared by all selecting views. */
  readonly registerTerrain: (
    terrain: Exclude<TerrainInput, null>
  ) => RegisteredTerrain;
  /** @param model Complete versioned approximation or additive metre grid.
   * @returns A model selectable by any view of this dataset. */
  readonly registerHeightCorrection: (
    model: PointHeightCorrection
  ) => RegisteredHeightCorrection;
  /** Build immutable finite observations without changing any displayed source.
   * @param records Complete original samples/deletions. @returns Owned history on this dataset's runtime. */
  readonly createPointHistory: (
    records: readonly PointHistoryRecord[]
  ) => PointHistory;
  /** @returns Unpublished history builder for bounded cooperative imports; dispose abandoned candidates. */
  readonly beginPointHistory: () => PointHistoryBuilder;
  /** @param options Immutable image input and dataset-wide ID.
   * @returns Registered image after decoding. Views upload pixels to their own contexts. */
  readonly addIcon: (options: AddIconOptions) => Promise<IconImage>;
  /** @param vertices Ordered longitude/latitude pairs for a ground label.
   * @returns An independently disposable path that any view of this dataset can display. */
  readonly createLineLabelPath: (
    vertices: readonly LngLat[]
  ) => import('./icon-types.ts').LineLabelPath;
  /** Registers a geographic source independently of any display layer. */
  readonly addSource: AddSource;
  /** @returns Sources in registration order. */
  readonly getSources: () => readonly GlobeSource[];
  /** @param id Source identity. @returns Live source or undefined. */
  readonly getSource: (id: string) => GlobeSource | undefined;
  /** @param id Source to release. @returns Whether it existed.
   * @remarks Throws RangeError while any layer references it, without changing state. */
  readonly removeSource: (id: string) => boolean;
  /** Creates a view of this dataset.
   * @param canvas Surface owned by the caller. Its CSS determines its size.
   * @param options Initial camera and rendering settings.
   * @returns An independently disposable view after successful WebGL initialization. */
  readonly createGlobeMap: (
    canvas: HTMLCanvasElement,
    options: GlobeOptions
  ) => Promise<GlobeMap>;
  /** @param event Dataset event. @param listener Called after the change commits.
   * @returns Idempotent unsubscribe function. */
  readonly on: <K extends keyof GlobeDataEvents>(
    event: K,
    listener: (value: GlobeDataEvents[K]) => void
  ) => () => void;
  /** Closes admission to new views and releases the data when the last view closes. */
  readonly release: () => void;
}

/** Independently controlled view of a geographic dataset; screen coordinates use CSS pixels. */
export interface GlobeMap extends Disposable {
  /** Centers this view on a displayed point during frame evaluation, before tile selection and projection.
   * @param target Existing point, with optional icon layer providing its interpolated heading. Null stops tracking.
   * @remarks Follows the geographic footprint on the reference sphere while keeping altitude and pitch.
   * Removing the point, reusing its ID or removing the heading layer ends tracking. */
  readonly setCameraTracking: (target: CameraTrackingTarget | null) => void;
  /** Data owner supplied at construction. Disposing this view releases only its reference. */
  readonly data: GlobeData;
  /** Adds a display referencing a source owned by this view's dataset. */
  readonly addLayer: AddLayer;
  /** @param source Registered point or vector source from this dataset.
   * @returns This view's point heights, observations and independent history playhead. */
  readonly getPointView: (source: PointSource) => PointView;
  /** @param source Registered tileset from this view's dataset.
   * @returns Feature queries scoped to tiles displayed by this view. */
  readonly getMvtFeatures: (source: MvtSource) => MvtViewFeatures;
  /** @param point CSS pixels relative to the canvas. @returns The frontmost symbol in the last frame, if any. */
  readonly pickSymbol: (
    point: ScreenPoint
  ) => import('./symbols.ts').SymbolHit | undefined;
  /** Set cross-layer collision priorities. @param layerId Icon or MVT layer ID. @param layout Group and priority, or null for independent placement. */
  readonly setSymbolLayout: (
    layerId: string,
    layout: import('./symbols.ts').SymbolLayout | null
  ) => void;
  /** @returns A stable immutable layer order, from bottom to top. */
  readonly getLayers: () => readonly GlobeLayer[];
  /** @returns A stable observer of structure and order, independent of feature updates. */
  readonly observeLayers: () => StateObserver<readonly GlobeLayer[]>;
  /** @returns Deduplicated credits for visible layers with positive opacity, in stack order. */
  readonly getAttributions: () => readonly Attribution[];
  /** @returns A stable observer of visible source credits. */
  readonly observeAttributions: () => StateObserver<readonly Attribution[]>;
  /** @param id Layer identity. @returns The live layer, or undefined when absent. */
  readonly getLayer: (id: string) => GlobeLayer | undefined;
  /** @param id Layer to move. @param beforeId Place before this layer, or at the top when omitted.
   * @remarks Unknown IDs throw RangeError without changing order. */
  readonly moveLayer: (id: string, beforeId?: string) => void;
  /** @param id Layer to release. @returns Whether the layer existed. */
  readonly removeLayer: (id: string) => boolean;
  /** Changes the solid globe surface beneath imagery, including rendered terrain.
   * @param color Hexadecimal RGB, or null for the standard globe background. */
  readonly setGroundColor: (color: string | null) => void;
  /** Changes label occlusion in this view. @param mode Scene depth or foreground overlay. */
  readonly setLabelDepthMode: (mode: LabelDepthMode) => void;
  /** @returns A copy of the current camera state. */
  readonly getView: () => GlobeView;
  /**
   * Changes the camera and schedules a frame.
   * @param view - Partial values and settings; latitude and altitude are clamped.
   * @param timestampMs - Shared command time; defaults to performance.now().
   * @remarks Latitude is limited to the Web Mercator raster extent (about ±85.051129°).
   * Non-finite values throw RangeError. Longitude remains continuous.
   */
  readonly setView: (view: GlobeViewUpdate, timestampMs?: number) => void;
  /** @param timestampMs Pure query time, or the latest evaluated snapshot. @returns Camera item state. */
  readonly getViewInterpolationState: (
    timestampMs?: number
  ) => GlobeViewInterpolation;
  /** @returns Stable observer of camera values, targets, settings and interval completion. */
  readonly observeViewInterpolation: () => StateObserver<GlobeViewInterpolation>;
  /** @returns The immutable last lighting setting; camera movement does not change it. */
  readonly getLighting: () => GlobeLighting;
  /** Replaces the complete lighting setting and schedules drawing.
   * @param lighting Mode and all required parameters.
   * @remarks Invalid input throws RangeError atomically. Equal settings do not notify or draw.
   * Settings survive context loss; changing lighting does not rebuild imagery or geometry. */
  readonly setLighting: (lighting: GlobeLighting) => void;
  /** Changes only the explicitly specified solar time, preserving brightness and softness.
   * @param utcTimeMs UTC Unix milliseconds in the inclusive range ±8.64e15.
   * @remarks Accepted only in sunlight mode. Invalid values throw RangeError atomically.
   * Earlier times are accepted, independently of the monotonic interpolation clock.
   * Equal times do not notify or draw; no real-time timer is created. */
  readonly setSunlightTime: (utcTimeMs: number) => void;
  /** @returns Stable immutable star settings. */
  readonly getStars: () => GlobeStars;
  /** @returns Settings observer; drawing does not publish notifications. */
  readonly observeStars: () => StateObserver<GlobeStars>;
  /** Replaces star settings atomically. Equal values do not redraw.
   * @param stars Complete settings. @throws RangeError for invalid values. */
  readonly setStars: (stars: GlobeStars) => void;
  /** @returns A stable observer of settings, with no per-frame notifications. */
  readonly observeLighting: () => StateObserver<GlobeLighting>;
  /** Selects terrain loaded on demand for this view.
   * @param options Source coverage, format and tile loader.
   * @returns A provider owned by this view, closed when terrain is replaced.
   * @remarks The source bounds and heights are registered before requests begin. */
  readonly createTerrainProvider: (
    options: import('./terrain-provider.ts').TerrainProviderOptions
  ) => import('./terrain-provider.ts').TerrainProvider;
  /** Replaces normalized terrain atomically; null restores the reference sphere.
   * @param grid A terrain registered with this dataset in the scene's reference, or null.
   * @remarks The view retains its own selection of the immutable samples.
   * Accepted terrain survives disposal of the input descriptor or its factory.
   * Invalid replacement preserves the current terrain.
   * NoData remains distinct from a measured zero; uncovered areas use the reference surface. */
  readonly setTerrain: (grid: RegisteredTerrain | null) => void;
  /** Atomically replaces the vertical reference, terrain and point corrections.
   * @param scene Complete replacement; arrays are copied, shared descriptors are
   * retained independently, and camera limits are checked.
   * @remarks Validation or native allocation failure preserves the accepted scene and
   * point observations. Success updates all derived height states before notifying.
   * Camera targets, constant image heights and original point values are not converted. */
  readonly setHeightScene: (
    scene: import('./height-context-types.ts').HeightScene
  ) => void;
  /** @returns Stable accepted terrain metadata, independent of context loss. */
  readonly getTerrainState: () => TerrainState;
  /** @returns The accepted terrain revision observer, without per-frame notifications. */
  readonly observeTerrain: () => StateObserver<TerrainState>;
  /** Atomically replaces the scene's point-height corrections.
   * @param corrections Explicit approximations or additive metre grids, each with an identity and revision.
   * @remarks Original point values and times remain unchanged. Corrections are evaluated
   * after position interpolation. Missing models leave dependent drawing anchors unresolved. */
  readonly setHeightCorrections: (
    corrections: readonly RegisteredHeightCorrection[]
  ) => void;
  /** Selects visible surface tiles on the sphere or active terrain.
   * @param options Source grid and supported resolutions. @returns At most 256 visible tiles in the requested zoom range. */
  readonly getSurfaceTileRequests: (
    options: Omit<TerrainTileSelectionOptions, 'bounds'>
  ) => TerrainTileSelection;
  /** Selects DEM source tiles using the current view and accepted terrain bounds.
   * @param options Source projection and available sample resolution.
   * @returns Immutable requests and whether selection reached its budget.
   * @remarks Missing terrain regions should be registered before querying, with
   * conservative source height bounds. Disabled terrain returns no requests.
   * Clients own downloads and may query on view/render events; this call does not draw. */
  readonly getTerrainTileRequests: (
    options: TerrainTileSelectionOptions
  ) => TerrainTileSelection;
  /** Updates native DEM demand using the current view and accepted terrain bounds.
   * @param acquisition Genuine live acquisition from a factory sharing this map's heap.
   * @returns Accepted or unchanged status; disabled terrain explicitly selects no tiles.
   * @throws Error for a foreign, closed or busy acquisition, or failed selection/admission.
   * @remarks Uses the acquisition's fixed settings without returning a JS tile list.
   * This call neither pumps IO commands nor draws or publishes terrain. The caller
   * retains acquisition ownership. Source closure after native admission does not
   * undo demand accepted by an acquisition that remains live in another scope. */
  readonly updateTerrainAcquisition: (
    acquisition: HeightGridAcquisition
  ) => HeightGridAcquisitionStatus;
  /** @returns A copy of the requested quality, including default values. */
  readonly getQuality: () => GlobeQuality;
  /**
   * Updates quality and schedules a frame without changing the camera.
   * @param quality - Only the fields to change; omitted fields retain their values.
   * @remarks Invalid values (including explicit undefined) throw RangeError without
   * changing any setting. Updates during context loss apply after restoration.
   */
  readonly setQuality: (quality: Partial<GlobeQuality>) => void;
  /** @returns A snapshot of actual GPU state, which may differ from requested quality. */
  readonly getRenderingInfo: () => GlobeRenderingInfo;
  /**
   * Moves the surface in screen space, respecting bearing.
   * @param dx - Horizontal drag distance in CSS pixels, positive right.
   * @param dy - Vertical drag distance in CSS pixels, positive down.
   * @param origin - Canvas-local starting position; defaults to the view center.
   * @param timestampMs - Gesture time; defaults to performance.now().
   * @remarks Keeps the picked location under the moved pointer while reachable
   * at the current bearing and within latitude limits. Outside the globe or
   * canvas, movement uses the scale at the view center. Non-finite values throw RangeError.
   */
  readonly panBy: (
    dx: number,
    dy: number,
    origin?: ScreenPoint,
    timestampMs?: number
  ) => void;
  /**
   * Changes altitude while preserving the surface point under the anchor where reachable.
   * @param altitude - Target altitude above the surface in metres, clamped to the view limits.
   * @param anchor - Canvas-local CSS pixels; defaults to the viewport center.
   * @param timestampMs - Gesture time; defaults to performance.now().
   * @remarks Preserves bearing. Outside the globe or canvas, only altitude changes.
   * At the silhouette, latitude limit or fixed-bearing reachability limit, follows
   * the anchor to the first boundary, then changes only altitude for the remainder.
   * If the clamped altitude is unchanged, the view is unchanged and no event is emitted.
   * Publishes each evaluated camera view until the target is reached. Non-finite inputs throw
   * RangeError without changing the view.
   */
  readonly zoomTo: (
    altitude: number,
    anchor?: ScreenPoint,
    timestampMs?: number
  ) => void;
  /**
   * Multiplies the target altitude while keeping the picked ground location under the anchor.
   * @param factor - Positive finite multiplier.
   * @param anchor - CSS anchor, or the viewport center.
   * @param timestampMs - Gesture time; defaults to performance.now().
   */
  readonly zoomBy: (
    factor: number,
    anchor?: ScreenPoint,
    timestampMs?: number
  ) => void;
  /**
   * Scales target altitude while preserving longitude, latitude and bearing.
   * @param factor - Positive finite multiplier; the product must remain finite.
   * @param timestampMs - Gesture time; defaults to performance.now().
   * @remarks Clamps altitude to the view limits and uses the altitude item's interpolation.
   * Other active items retain their original intervals. Pitch is reduced if the
   * new altitude would make the center ray miss Earth. Invalid inputs throw RangeError.
   */
  readonly scaleAltitude: (factor: number, timestampMs?: number) => void;
  /**
   * Changes target pitch while preserving camera position and heading.
   * @param degrees - Finite delta from nadir; positive tilts toward the horizon.
   * @param timestampMs - Gesture time; defaults to performance.now().
   * @remarks Uses the pitch item's interpolation and keeps the center ray on Earth.
   */
  readonly tiltBy: (degrees: number, timestampMs?: number) => void;
  /**
   * Changes heading and pitch while dragging a picked surface point to a new screen position.
   * @param bearingDegrees - Finite clockwise heading delta, preserving revolutions.
   * @param pitchDegrees - Finite delta from nadir; positive tilts toward the horizon.
   * @param origin - Canvas-local CSS position before the drag.
   * @param destination - Canvas-local CSS position after the drag.
   * @param timestampMs - Gesture time; defaults to performance.now().
   * @remarks Uses the same surface picking and boundary handling as panBy. Outside
   * the globe or canvas, translation uses the scale at the view center while the
   * angles continue to change. Altitude stays fixed and pitch stays within its limit.
   * The camera publishes a coherent view at every sample along the gesture. Invalid inputs throw RangeError without changing the view.
   */
  readonly orientBy: (
    bearingDegrees: number,
    pitchDegrees: number,
    origin: ScreenPoint,
    destination: ScreenPoint,
    timestampMs?: number
  ) => void;
  /**
   * Adds a rotation to the target heading using the bearing item's interpolation.
   * @param degrees - Finite clockwise delta, preserving revolutions.
   * @param timestampMs - Gesture time; defaults to performance.now().
   */
  readonly rotateBy: (degrees: number, timestampMs?: number) => void;
  /**
   * @param location - Position on the globe.
   * @returns Canvas-local pixels, or null for a hidden/outside location.
   */
  readonly project: (location: LngLat) => ScreenPoint | null;
  /**
   * @param point - Canvas-local CSS pixels.
   * @returns The picked location, or null for space/outside the canvas.
   * @remarks Longitude uses the revolution nearest the current camera.
   */
  readonly unproject: (point: ScreenPoint) => LngLat | null;
  /** Pick the rendered ground in three dimensions.
   * @param point Canvas-local CSS coordinates. @returns Longitude, latitude and
   * radial height, or null when the ray misses visible ground.
   * @remarks Constant-height image layers do not affect the result. */
  readonly pickSurface: (point: ScreenPoint) => SurfaceLocation | null;
  /**
   * Subscribes to map events.
   * @typeParam K - Event name.
   * @param event - Event to observe.
   * @param listener - Callback receiving the event payload.
   * @returns An idempotent unsubscribe callback.
   */
  readonly on: <K extends keyof GlobeEvents>(
    event: K,
    listener: (value: GlobeEvents[K]) => void
  ) => () => void;
  /** Updates CSS coordinates and schedules drawing-buffer resizing for the next frame. */
  readonly resize: () => void;
  /** Releases all owned resources, including live histories and their native results.
   * @remarks A live-history close failure leaves the map usable for a later retry.
   * Once teardown commits, remaining resources are released even if a listener throws.
   * Repeated calls after completed disposal have no effect. Detached values already
   * returned by explicit reads remain usable. */
  readonly release: () => void;
}

/** Immutable snapshot subscription, usable with useSyncExternalStore.
 * @typeParam T Read-only snapshot value. */
export interface StateObserver<T> {
  /** @returns The same reference until the observed values change. */
  readonly getSnapshot: () => T;
  /** @param listener Called after publication. @returns Idempotent unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void;
}

/** Plain-text source credit; URLs must use HTTP or HTTPS. */
export interface Attribution {
  /** Text displayed without interpreting HTML. */
  readonly text: string;
  /** Optional destination for the credit link. */
  readonly url?: string;
}

/** Source metadata copied at registration. */
export interface SourceMetadata {
  /** Credits, empty by default. For TileJSON sources these are the fallback for the service's attribution. */
  readonly attributions?: readonly Attribution[];
}

/** A recoverable loading error associated with one source. */
export interface SourceError {
  /** Source that failed. */
  readonly sourceId: string;
  /** Human-readable error text. */
  readonly message: string;
}

/** Data availability and request state; feature movement does not change this snapshot. */
export interface SourceState {
  /** Committed geometry revision for vector sources. */
  readonly geometryRevision?: number;
  /** Whether visible tile requests or pending vector tile publications remain unsettled. */
  readonly loading: boolean;
  /** Resident feature count for vector tiles, active points for point sources, or decoded image count for imagery. */
  readonly dataCount: number;
  /** Latest failure among wanted tiles, cleared when no failed wanted tile remains. */
  readonly error: SourceError | undefined;
  /** Whether this source generation has been released. */
  readonly disposed: boolean;
}

/** Common source metadata access. */
export interface SourceStateAccess {
  /** Current immutable credits shared by all referencing layers, including credits discovered from TileJSON. */
  readonly attributions: readonly Attribution[];
  /** @returns Stable source snapshot, retained after disposal. */
  readonly getState: () => SourceState;
  /** @returns Observer independent of feature field observations. */
  readonly observeState: () => StateObserver<SourceState>;
}

/** Mutable display settings shared by all layer types. */
export interface LayerSettings {
  /** Nonempty display name; defaults to the layer ID. */
  readonly title: string;
  /** Whether this layer requests and renders data; defaults to true. */
  readonly visible: boolean;
  /** Finite value in [0,1]; defaults to 1. Zero does not request or occlude. */
  readonly opacity: number;
}

/** Stable common display snapshot. */
export interface LayerState extends LayerSettings {
  /** Whether this display generation has been removed. */
  readonly disposed: boolean;
}

/** Common display controls.
 * @typeParam T Snapshot including any type-specific style. @typeParam I Numerical interpolation state. */
export interface LayerStateAccess<
  T extends LayerState,
  I extends LayerInterpolation = LayerInterpolation,
> {
  /** @returns Stable immutable display settings, retained after removal. */
  readonly getState: () => T;
  /** @returns Observer of settings and lifetime. */
  readonly observeState: () => StateObserver<T>;
  /** @param patch Settings to replace; omitted fields retain their values.
   * @param timestampMs Shared command time; defaults to performance.now().
   * @remarks Invalid, unknown or explicitly undefined values reject the whole patch.
   * Throws after disposal; equal updates do not publish. */
  readonly setState: (patch: LayerUpdate, timestampMs?: number) => void;
  /** @param timestampMs Optional pure evaluation time. @returns Independent interpolation state. */
  readonly getInterpolationState: (timestampMs?: number) => I;
  /** @returns Observer of evaluated values, settings and interval completion. */
  readonly observeInterpolation: () => StateObserver<I>;
}

/** Partial display update; numerical settings remain independent of metadata. */
export interface LayerUpdate {
  /** Nonempty display title. */
  readonly title?: string;
  /** Immediate visibility switch. */
  readonly visible?: boolean;
  /** Effective opacity in [0,1]. */
  readonly opacity?: ValueUpdate<number>;
}

/** Initial metadata and immediately placed opacity. */
export interface LayerInitial {
  /** Nonempty display title; defaults to the ID. */
  readonly title?: string;
  /** Initial visibility; defaults to true. */
  readonly visible?: boolean;
  /** Initial opacity and saved settings; defaults to 1. */
  readonly opacity?: InitialValue<number>;
}

/** Common numerical display state. */
export interface LayerInterpolation {
  /** Opacity, constrained to [0,1]. */
  readonly opacity: ValueState<number>;
}

/** Identity of a registered point source. */
export interface PointSourceOptions extends SourceMetadata {
  /** Nonempty ID, unique among sources within the dataset. */
  readonly id: string;
  /** Data kind. */
  readonly type: 'points';
}

/** Complete editable configuration for one independently cached XYZ image dataset. */
export interface RasterSourceConfiguration extends TileSource, SourceMetadata {
  /** Maximum concurrent requests for this source; defaults to 6. */
  readonly maxConcurrentRequests?: number;
  /** Maximum decoded images across all request contexts for this source; defaults to 192.
   * @remarks Must retain at least the root count: 1 for Web Mercator, 2 for equirectangular. */
  readonly maxCachedTiles?: number;
}

/** Independently cached XYZ image dataset. */
export interface RasterSourceOptions extends RasterSourceConfiguration {
  /** Nonempty ID, unique among sources within the map. */
  readonly id: string;
  /** Data kind. */
  readonly type: 'raster-xyz';
}

/** One independently cached XYZ request context; coordinates remain source-defined. */
export interface RasterRequestContext {
  /** XYZ template containing {z}, {x} and {y}; may include an application-selected time. */
  readonly urlTemplate: string;
  /** Opaque application identity, for example configuration generation and requested time.
   * @remarks The URL and this key together identify cached images. An empty key is valid. */
  readonly cacheKey: string;
}

/** Owned image data shared by any number of raster layers. */
export interface RasterSource extends SourceStateAccess, Disposable {
  /** Current coordinate convention, shared by every referencing layer. */
  readonly tilingScheme: TilingScheme;
  /** Stable source ID. */
  readonly id: string;
  /** Source kind. */
  readonly type: 'raster-xyz';
  /** @returns Immutable complete configuration, excluding stable source identity and type. */
  readonly getConfiguration: () => RasterSourceConfiguration;
  /** Replaces all construction settings while retaining this source and every referencing layer.
   * @param configuration Complete validated XYZ, credit and cache configuration.
   * @remarks Validation completes before the active configuration changes. A successful update
   * aborts obsolete requests and releases decoded images and GPU data before selecting tiles
   * for the new configuration. Throws for invalid values or after disposal. */
  readonly setConfiguration: (configuration: RasterSourceConfiguration) => void;
  /** @returns Immutable current context, or null when imagery is unavailable.
   * @remarks Initially uses the construction URL and an empty cache key. */
  readonly getContext: () => RasterRequestContext | null;
  /** Changes the request context for every referencing layer without changing layer settings.
   * @param context New URL and identity, or null to show no imagery and stop requests.
   * @remarks Copies and validates before changing state. Equal contexts do nothing.
   * Obsolete requests and GPU data are released; decoded imagery remains in the bounded
   * shared cache for a later return. Parent fallback never crosses context boundaries.
   * Throws for invalid values or after disposal. */
  readonly setContext: (context: RasterRequestContext | null) => void;
  /** Retries failed wanted tiles, preserving cached data; throws after disposal. */
  readonly retry: () => void;
  /** Discards the current context's images, errors and requests and reloads wanted tiles.
   * @remarks This request generation uses Fetch's reload cache policy to refresh HTTP
   * cache entries. Other contexts remain cached. No effect for null; throws after disposal. */
  readonly reload: () => void;
  /** Discards decoded images and restarts current requests with normal HTTP caching.
   * @param scope Current context by default, or all cached contexts.
   * @remarks HTTP cache entries are retained. Throws for invalid scope or after disposal. */
  readonly clearCache: (scope?: 'current' | 'all') => void;
  /** Releases requests, images and GPU data. Throws while referenced; otherwise idempotent. */
  readonly release: () => void;
}

/** Registered data sources available to views of a GlobeData. */
export type GlobeSource = PointSource | RasterSource | MvtSource;
/** Supported source construction options. */
export type SourceOptions =
  | PointSourceOptions
  | VectorSourceOptions
  | RasterSourceOptions
  | MvtSourceOptions;

/** Typed source registration. */
export interface AddSource {
  /** @param options XYZ vector tileset. @returns The shared read-only source. */
  (options: MvtSourceOptions): MvtSource;
  /** @param options Vector dataset registration. @returns The new owner. */
  (options: VectorSourceOptions): VectorSource;
  /** @param options Point identity. @returns Newly registered point data. */
  (options: PointSourceOptions): Extract<PointSource, { type: 'points' }>;
  /** @param options XYZ data settings. @returns Newly registered imagery. */
  (options: RasterSourceOptions): RasterSource;
  /** @param options Dataset definition. @returns Its registered source. */
  (options: SourceOptions): GlobeSource;
}

/** Raster display configuration. */
export interface RasterLayerOptions extends LayerInitial {
  /** Nonempty ID, unique among layers within the map. */
  readonly id: string;
  /** Display kind. */
  readonly type: 'raster';
  /** Live image source registered on this view’s dataset. */
  readonly source: RasterSource;
  /** Crossfade duration for replacement and newly visible imagery, in milliseconds. Defaults to 300. */
  readonly tileFadeDurationMs?: number;
  /** Display surface; defaults to terrain, which is zero metres without elevation data. */
  readonly placement?: RasterPlacementOptions;
}

/** Evaluated raster display settings, independent of shared imagery. */
export interface RasterLayerState extends LayerState {
  /** Surface and, for a constant surface, explicit height in metres. */
  readonly placement: RasterPlacement;
}

/** A raster display; its source owns image requests and caches. */
export interface RasterLayer
  extends LayerStateAccess<RasterLayerState>, Disposable {
  /** Stable layer ID. */
  readonly id: string;
  /** Display kind. */
  readonly type: 'raster';
  /** Shared imagery, retained after this display is removed. */
  readonly source: RasterSource;
  /** Changes only this display's surface, retaining shared downloaded images.
   * @param placement Ground or constant height settings; validated atomically. */
  readonly setPlacement: (placement: RasterPlacementOptions) => void;
  /** Removes this display without releasing its source; idempotent. */
  readonly release: () => void;
}

/** Typed display registration. */
export interface AddLayer {
  /** @param options Automatically styled MVT basemap. @param beforeId Optional insertion target. @returns One display of the filtered tileset. */
  (options: MvtLayerOptions, beforeId?: string): MvtLayer;
  /** @param options Named MVT polygon or line display. @param beforeId Optional insertion target. @returns The new display. */
  (options: MvtVectorLayerOptions, beforeId?: string): MvtVectorLayer;
  /** @param options Named MVT point display. @param beforeId Optional insertion target. @returns The new display. */
  (options: MvtIconLayerOptions, beforeId?: string): MvtIconLayer;
  /** @param options Line or fill display. @param beforeId Optional insertion target. @returns The new display. */
  (options: VectorLayerOptions, beforeId?: string): VectorLayer;
  /** @param options Icon display. @param beforeId Insert below this layer when specified.
   * @returns Display referencing live point data and registered images from this map. */
  (options: IconLayerOptions, beforeId?: string): IconLayer;
  /** @param options Raster display. @param beforeId Insert below this layer, or at the top when omitted.
   * @returns New display. @remarks Invalid IDs or source ownership throw without changing the stack. */
  (options: RasterLayerOptions, beforeId?: string): RasterLayer;
}

/** A display owned by a globe. */
export type GlobeLayer =
  | RasterLayer
  | IconLayer
  | VectorLayer
  | MvtVectorLayer
  | MvtIconLayer
  | MvtLayer;
/** Supported display construction options. */
export type LayerOptions =
  | RasterLayerOptions
  | IconLayerOptions
  | VectorLayerOptions
  | MvtVectorLayerOptions
  | MvtIconLayerOptions
  | MvtLayerOptions;

/** Stable feature identity within one point source. */
export type PointId = string | number;

/** A point with a radial height relative to the spherical reference surface. */
export interface GlobePoint extends LngLat {
  /** Unique feature ID within its source; numeric IDs must be finite. */
  readonly id: PointId;
  /** Height in scene-datum metres above the 6,378,137 m reference sphere.
   * Negative values use terrain depth when terrain is active; otherwise they are hidden. */
  readonly z: number;
}

/** An attribute value copied into Wasm; numbers must be finite. */
export type PointAttribute = string | number | boolean | null;

/** Complete immediate point state for atomic source replacement. */
export interface PointSnapshotInput extends GlobePoint {
  /** Height interpretation; omission resets to direct scene-reference metres. */
  readonly placement?: PointPlacementOptions;
  /** Complete scalar attributes; omission clears all previous attributes. */
  readonly attributes?: Readonly<Record<string, PointAttribute>>;
  /** Treat an existing ID as a new existence interval and clear its layer overrides.
   * @remarks Omission or false preserves the generation of a continuously present ID. */
  readonly resetGeneration?: boolean;
}

/** Initial attribute; only explicitly configured numbers retain interpolation state. */
export type PointAttributeInitial = PointAttribute | InitialValue<number>;
/** Attribute patch; nonnumeric values discard interpolation and prediction history. */
export type PointAttributeUpdate = PointAttribute | ValueUpdate<number>;

/** Great-circle placement, applied immediately with optional retained settings. */
export interface GreatCircleInitial {
  /** Horizontal positions follow the shortest spherical arc on later feedback updates. */
  readonly path: 'great-circle';
  /** Initial longitude/latitude; longitude revolutions are preserved. */
  readonly value: LngLat;
  /** Settings for subsequent horizontal updates. */
  readonly interpolation?: InterpolationOptions | null;
}

/** One horizontal item with a spherical path; height remains independent. */
export interface GreatCircleUpdate {
  /** Explicitly selects spherical interpolation. */
  readonly path: 'great-circle';
  /** New input position, omitted for settings-only changes. */
  readonly value?: LngLat;
  /** Settings, or null to immediately apply the last input and clear settings. */
  readonly interpolation?: InterpolationOptions | null;
}

/** Initial feature placement; all coordinates are placed immediately.
 * @remarks Specify either lng/lat or horizontal. Combining both rejects the entire batch. */
export type PointInput = {
  /** Source-local identity. */
  readonly id: PointId;
  /** Height above the sphere in metres. */
  readonly z: InitialValue<number>;
  /** Height interpretation; omission uses direct scene-reference metres. */
  readonly placement?: PointPlacementOptions;
  /** Initial attributes. Missing attributes form an empty object. */
  readonly attributes?: Readonly<Record<string, PointAttributeInitial>>;
} & (
  | {
      /** Continuous longitude and optional settings. */
      readonly lng: InitialValue<number>;
      /** Latitude within ±90 degrees. */
      readonly lat: InitialValue<number>;
      /** Mutually exclusive spherical position. */
      readonly horizontal?: never;
    }
  | {
      /** Spherical position and retained settings. */
      readonly horizontal: GreatCircleInitial;
      /** Use horizontal for both axes. */
      readonly lng?: never;
      /** Use horizontal for both axes. */
      readonly lat?: never;
    }
);

/** Ordered partial change of an existing feature. Omitted fields are preserved. */
export type PointUpdate = {
  /** Existing feature identity within the source. */
  readonly id: PointId;
  /** Height above the sphere, in metres. */
  readonly z?: ValueUpdate<number>;
  /** Replace height interpretation; null restores direct scene-reference metres. */
  readonly placement?: PointPlacementOptions | null;
  /** Attribute keys to set; null is a value, not removal. */
  readonly attributes?: Readonly<Record<string, PointAttributeUpdate>>;
  /** Attribute keys to remove; removing an absent key is harmless. */
  readonly removeAttributes?: readonly string[];
} & (
  | {
      /** Continuous longitude; specifying a nonempty item selects geographic interpolation. */
      readonly lng?: ValueUpdate<number>;
      /** Latitude within ±90 degrees. */
      readonly lat?: ValueUpdate<number>;
      /** Mutually exclusive spherical position. */
      readonly horizontal?: never;
    }
  | {
      /** Spherical path; omitted value and settings leave the item unchanged. */
      readonly horizontal: GreatCircleUpdate;
      /** Use horizontal for both axes. */
      readonly lng?: never;
      /** Use horizontal for both axes. */
      readonly lat?: never;
    }
);

/** Independent coordinate states evaluated entirely in Wasm. */
export interface PointInterpolation {
  /** Longitude value, settings and interval. */
  readonly lng: ValueState<number>;
  /** Latitude value, settings and interval. */
  readonly lat: ValueState<number>;
  /** Height value, settings and interval. */
  readonly z: ValueState<number>;
  /** Shared horizontal state while using a great-circle path. The lng/lat entries
   * expose coordinate copies without independent settings in this mode. */
  readonly horizontal: ValueState<LngLat> | undefined;
  /** Explicitly configured numeric keys; type changes and removal discard their states. */
  readonly attributes: Readonly<Record<string, ValueState<number>>>;
}

/** Selectable feature state sections; identity and snapshot time are always included. */
export type PointField =
  'current' | 'target' | 'attributes' | 'interpolation' | 'height';

/** Immutable display copy containing only the requested fields. */
export type PointSnapshot = Readonly<
  Pick<PointState, 'id' | 'generation' | 'timestampMs'> &
    Partial<Pick<PointState, Exclude<PointField, 'height'>>> & {
      readonly height?: PointHeightState;
    }
>;

/** Lazy subscription to one ID and field set, independent of any UI framework. */
export interface PointObserver {
  /** @returns The shared immutable snapshot, or undefined before subscribing/when absent/disposed.
   * @remarks The reference changes only when a selected value changes. */
  readonly getSnapshot: () => PointSnapshot | undefined;
  /** @param listener Called when the selected snapshot changes, including initial publication/deletion.
   * @returns Idempotent unsubscribe. The last unsubscribe releases native registration and cache. */
  readonly subscribe: (listener: () => void) => () => void;
}

/** Generation-bound input operations; false means this connection has been closed. */
export interface PointCommands {
  /** @param points Initial features. @returns Whether this connection accepted the input. */
  readonly add: (points: readonly PointInput[]) => boolean;
  /** @param points Complete immediate source snapshot.
   * @returns Whether this connection accepted the input. */
  readonly replace: (points: readonly PointSnapshotInput[]) => boolean;
  /** @param points Ordered patches. @param timestampMs Shared monotonic command time.
   * @returns Whether this connection accepted the input. */
  readonly updateMany: (
    points: readonly PointUpdate[],
    timestampMs?: number
  ) => boolean;
  /** @param ids Features to remove. @returns Whether this connection accepted the input. */
  readonly remove: (ids: readonly PointId[]) => boolean;
}

/** Double-precision position relative to the reference sphere. */
export interface PointPosition extends LngLat {
  /** Scene-datum height in metres; visibility follows the active ground depth. */
  readonly z: number;
}

/** Independent state copy; mutating it never changes the feature. */
export interface PointState {
  /** Source-local public identity. */
  readonly id: PointId;
  /** Creation generation; changes when the same ID is removed and added again. */
  readonly generation: number;
  /** Time at which the position was last evaluated, in monotonic milliseconds. */
  readonly timestampMs: number;
  /** Current evaluated position. */
  readonly current: PointPosition;
  /** Requested destination; equal to current for immediate updates. */
  readonly target: PointPosition;
  /** Attributes owned by this copy. */
  readonly attributes: Readonly<Record<string, PointAttribute>>;
  /** Per-coordinate settings, targets and active intervals. */
  readonly interpolation: PointInterpolation;
}

/** Generation-bound geographic target for a single view. */
export interface CameraTrackingTarget {
  /** Point source owned by the view’s dataset. */
  readonly source: PointSource;
  /** Existing source identity. */
  readonly id: PointId;
  /** Optional icon layer on the same source and view. Its clockwise rotation supplies the camera bearing. */
  readonly headingLayer?: IconLayer;
}

/** ID-addressed points backed by the globe's coordinate heap. */
export type PointSource =
  (PointSourceAccess & { readonly type: 'points' }) | VectorSource;

/** Displayed point queries scoped to one canvas and its selected surface.
 * @remarks A new view follows live source inputs. Creating a history display or live projection
 * switches this view to its own playback positions. Other views keep their selections. */
export interface PointView extends Pick<
  PointSourceAccess,
  'getPoint' | 'getPointState' | 'getPointStates' | 'getPointCount'
> {
  /** Bind an independent playback selection to this view.
   * @param input Borrowed history. @param options Interpolation, age and drawing policy.
   * @returns Display closed on replacement, followSource or view disposal. */
  readonly createTimelineDisplay: (
    input:
      | PointHistory
      | import('./point-live-history-types.ts').PointLiveHistory
      | import('./point-timeline-types.ts').PointTimelineProvider,
    options?: import('./point-history-types.ts').PointHistorySeekOptions
  ) => import('./point-timeline-types.ts').PointTimelineDisplay;
  /** Creates a view-owned display for finite histories in this view.
   * @returns An empty selection; seek replaces the displayed points atomically without reading all points into JavaScript.
   * @remarks Destroying the display releases its selected original observations without clearing displayed points. */
  readonly createHistoryDisplay: () => PointHistoryDisplay;
  /** Creates a view-owned projection for selected live observations.
   * @returns An owner which prepares validated input and publishes separate atomic phases.
   * @remarks Disposing it releases prepared work and retained observations without clearing displayed points. */
  readonly createLiveProjection: () => PointLiveProjection;
  /** @param id Feature identity. @returns Latest drawing-height evaluation, independent of raw point state.
   * @remarks Newly changed inputs can be pending until the next prepared frame. */
  readonly getPointHeight: (id: PointId) => PointHeightState | undefined;
  /** @param ids Requested identities, preserving order. @returns Latest drawing-height evaluations. */
  readonly getPointHeights: (
    ids: readonly PointId[]
  ) => readonly (PointHeightState | undefined)[];
  /** @param id Feature identity. @param fields State sections to subscribe to.
   * @returns Lazy observer; identical ID/field sets share native work and immutable snapshots. */
  readonly observePoint: (
    id: PointId,
    fields: readonly PointField[]
  ) => PointObserver;
  /** Releases this view's playback operations and resumes the latest live source positions. */
  readonly followSource: () => void;
}

/** Shared point-store operations available to point and vector datasets. */
export interface PointSourceAccess extends SourceStateAccess, Disposable {
  /** Stable source ID. */
  readonly id: string;
  /** @param points Points to add as one batch.
   * @remarks Duplicate IDs, nonfinite coordinates and latitude outside ±90° reject the whole batch. */
  readonly add: (points: readonly PointInput[]) => void;
  /** Replaces all points atomically, immediately and without changing the rendering clock.
   * @param points Complete coordinates and scalar attributes; absent IDs are removed.
   * @remarks Duplicate IDs or invalid values reject the entire snapshot. Existing IDs
   * retain their generation unless resetGeneration is true. All coordinate and
   * attribute interpolation is cleared. Identical snapshots cause no notifications
   * or drawing requests. Empty snapshots remove all points. */
  readonly replace: (points: readonly PointSnapshotInput[]) => void;
  /** @param point Partial change for an existing ID. Explicit undefined is invalid.
   * @param timestampMs Monotonic input time; defaults to performance.now(). */
  readonly update: (point: PointUpdate, timestampMs?: number) => void;
  /** @param points Ordered partial changes. Repeated IDs are allowed; validation is atomic.
   * @param timestampMs Shared monotonic input time; defaults to performance.now(). */
  readonly updateMany: (
    points: readonly PointUpdate[],
    timestampMs?: number
  ) => void;
  /** Register existing IDs once for repeated compact coordinate updates.
   * @param ids Unique existing identities in binding order; an empty binding is allowed.
   * @param options Common interpolation and conditional update behavior.
   * @returns Owned binding, released explicitly or with this source.
   * @throws RangeError for unknown or duplicate IDs or invalid options. */
  readonly createCoordinateBatch: (
    ids: readonly PointId[],
    options?: PointCoordinateBatchOptions
  ) => PointCoordinateBatch;
  /** @param ids Existing IDs to delete. Duplicate or unknown IDs reject the whole batch. */
  readonly remove: (ids: readonly PointId[]) => void;
  /** @param id Feature ID. @returns An independent coordinate copy, or undefined. */
  readonly getPoint: (id: PointId) => GlobePoint | undefined;
  /** @param id Feature identity. @param timestampMs Explicit evaluation time, or latest snapshot.
   * @returns Independent state, or undefined for an absent ID. Throws after disposal. */
  readonly getPointState: (
    id: PointId,
    timestampMs?: number
  ) => PointState | undefined;
  /** @param ids Requested identities, preserving order and missing entries.
   * @param timestampMs Explicit evaluation time, or latest snapshot. @returns One copy per requested ID. */
  readonly getPointStates: (
    ids: readonly PointId[],
    timestampMs?: number
  ) => readonly (PointState | undefined)[];
  /** @returns Number of active points. */
  readonly getPointCount: () => number;
  /** @param id Feature identity. @param fields State sections to subscribe to.
   * @returns Lazy observer; identical ID/field sets share native work and immutable snapshots. */
  readonly observePoint: (
    id: PointId,
    fields: readonly Exclude<PointField, 'height'>[]
  ) => PointObserver;
  /** @param setup Starts an input source using this source generation; returns its cleanup.
   * @returns Disconnects before cleanup. Late inputs return false, including after source disposal.
   * @remarks Input errors throw synchronously. Numeric updates accepted during snapshot
   * notification are held for the next frame without changing that publication. */
  readonly connect: (
    setup: (commands: PointCommands) => () => void
  ) => () => void;
  /** Removes this instance and frees all owned data; repeated calls have no effect. */
  readonly release: () => void;
}
import type {
  AddIconOptions,
  IconImage,
  IconLayer,
  IconLayerOptions,
} from './icon-types.ts';
export type {
  AddIconOptions,
  IconImage,
  IconLayer,
  IconLayerOptions,
  IconMode,
  IconSizeUnit,
  IconStyle,
  IconStyleInitial,
  IconStyleUpdate,
  IconLayerState,
  IconLayerInterpolation,
  IconFeatureState,
  IconFeatureUpdate,
  IconDistanceFadeRange,
  IconDistanceFade,
} from './icon-types.ts';
