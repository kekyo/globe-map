// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { IconLayer, IconLayerOptions } from './icon-types.ts';
import type {
  LngLat,
  ScreenPoint,
  RasterLayer,
  RasterLayerOptions,
  SourceMetadata,
  SourceStateAccess,
} from './types.ts';
import type {
  VectorFeatureDetail,
  VectorId,
  VectorLayer,
  VectorLayerOptions,
} from './vector-types.ts';

/** Web Mercator XYZ vector tiles, supplied directly or through one TileJSON document. */
export type MvtSourceOptions = SourceMetadata & {
  /** Unique map-local dataset identity. */
  readonly id: string;
  /** Tiled vector data, decoded when a referencing display is visible. */
  readonly type: 'mvt-xyz';
  /** Maximum parallel basemap workers per source. Zero paints on the main thread.
   * Defaults to four when the browser reports at least eight logical processors, otherwise two. */
  readonly workerCount?: 0 | 1 | 2 | 3 | 4;
} & (
    | {
        /** Validated settings to reuse without repeating discovery. */
        readonly metadata: import('./mvt-metadata.ts').MvtMetadata;
        readonly urlTemplate?: never;
        readonly tileJsonUrl?: never;
        readonly minZoom?: never;
        readonly maxZoom?: never;
      }
    | {
        /** Absolute or page-relative HTTP(S) URL containing {z}, {x} and {y}. */
        readonly urlTemplate: string;
        /** Lowest available zoom (default zero). */
        readonly minZoom?: number;
        /** Highest available zoom (default 22). */
        readonly maxZoom?: number;
        /** Direct templates supply their own zoom range. */
        readonly tileJsonUrl?: never;
      }
    | {
        /** Absolute or page-relative TileJSON URL. Tile templates and credit links resolve relative to this document.
         * Its attribution replaces the configured attributions once displayable credits are available. */
        readonly tileJsonUrl: string;
        /** The metadata supplies the template. */
        readonly urlTemplate?: never;
        /** The metadata supplies its minimum zoom. */
        readonly minZoom?: never;
        /** The metadata supplies its maximum zoom. */
        readonly maxZoom?: never;
      }
  );

/** Identifies one original feature in a resident source tile. */
export interface MvtFeatureReference {
  /** Physical layer name in the tile. */
  readonly sourceLayer: string;
  /** Tile-qualified ID accepted by getMvtFeatures().getFeature(). */
  readonly id: VectorId;
}

/** A picked building outline and the source feature that contains it. */
export interface MvtBuildingHit extends MvtFeatureReference {
  /** Identifies this footprint within the source, including when several footprints share a feature.
   * The same source tile geometry yields the same ID on roofs, walls and flat displays at any overzoom.
   * Adjacent source tiles can contain separate pieces of a building. */
  readonly footprintId: string;
  /** Configured levels above the placement surface, in metres, including in flat mode.
   * Absent when the source and the fallback define no valid extrusion. */
  readonly height?: {
    /** Roof height in metres. */
    readonly roofMeters: number;
    /** Base height in metres. */
    readonly baseMeters: number;
    /** Whether the roof was inferred because the source lacks a height. */
    readonly estimated: boolean;
  };
}

/** Resident feature including its original attributes and optional unsigned MVT identifier. */
export interface MvtFeatureDetail extends VectorFeatureDetail {
  /** Source ID in the wire format. Integers beyond Number's safe range are returned as bigint. */
  readonly originalId?: number | bigint;
}

/** Features resident in the selected physical tile layers. */
export interface MvtViewFeatures {
  /** Lists resident tile-qualified feature identities within one physical layer.
   * @param sourceLayer Name in the tile. @param offset First feature. @param limit Page length, at most 1000.
   * @returns A detached page, empty when no features are resident. */
  readonly getFeatureIds: (
    sourceLayer: string,
    offset: number,
    limit: number
  ) => readonly VectorId[];
  /** Reads one resident feature. Point members reference their drawable icon IDs.
   * @param sourceLayer Name in the tile. @param id Identity returned by getFeatureIds. @returns Detached geometry and attributes if resident. */
  readonly getFeature: (
    sourceLayer: string,
    id: VectorId
  ) => MvtFeatureDetail | undefined;
}

/** Dataset tileset. Source-level inspection includes features resident in any view, counted once. */
export interface MvtSource
  extends SourceStateAccess, MvtViewFeatures, Disposable {
  /** Unique source identity. */
  readonly id: string;
  /** Dataset kind. */
  readonly type: 'mvt-xyz';
  /** Retries failed visible tile or metadata requests. Successful geometry stays resident. */
  readonly retry: () => void;
  /** Removes this source and cancels outstanding work. Throws while referenced by a layer. */
  readonly release: () => void;
}

/** Names in the service's vector layer inventory. Exclusions take precedence. */
export interface MvtLayerFilter {
  /** Draw only these exact names. Omit to accept every layer, including newly discovered ones. */
  readonly include?: readonly string[];
  /** Skip these exact names. */
  readonly exclude?: readonly string[];
}

/** Drawing overrides for a physical layer, in tile pixels at the display's nominal zoom. */
export interface MvtLayerStyle {
  /** Replace default road grading. Matching lines draw above street level. */
  readonly bridgeFilter?: readonly unknown[];
  /** Matching lines draw below street level, dashed from z14. Takes precedence over bridgeFilter. */
  readonly tunnelFilter?: readonly unknown[];
  /** Select matching features after the physical layer filter. */
  readonly filter?: readonly unknown[];
  /** Polygon interior as a six-digit RGB hex color. */
  readonly fillColor?: string;
  /** Stroke color for linear features. */
  readonly lineColor?: string;
  /** Total line width in tile pixels, including the edge of a cased road. */
  readonly lineWidth?:
    | number
    | readonly [
        'interpolate',
        readonly ['linear'],
        readonly ['zoom'],
        ...number[],
      ];
  /** Point marker color. */
  readonly pointColor?: string;
  /** Radius of a point marker in pixels. */
  readonly pointRadius?: number;
  /** Text color for named features. */
  readonly textColor?: string;
  /** Font size in pixels. */
  readonly textSize?: number;
  /** Attribute names to try in order for labels. An empty array suppresses text in this layer. */
  readonly labelFields?: readonly string[];
}

/** Cartography for the entire basemap. Objects may be loaded from JSON. */
export type MvtTheme =
  | 'light'
  | 'dark'
  | {
      /** Built-in starting palette. Defaults to light. */
      readonly base?: 'light' | 'dark';
      /** Land/background RGB color, including tiles without any features. */
      readonly background?: string;
      /** Highlight one tile-local footprint with a six-digit RGB color. */
      readonly buildingHighlight?: {
        /** ID from pickBuilding. */ readonly footprintId: string;
        /** Opaque #rrggbb. */ readonly color: string;
      };
      /** Drawing overrides keyed by exact source layer name. */
      readonly layers?: Readonly<Record<string, MvtLayerStyle>>;
    };

/** Whether to use building roof and base heights or paint footprints on the placement surface. */
export type MvtBuildingMode = 'extruded' | 'flat';

/** Use a fixed missing roof height or vary it with source-tile coverage and footprint identity. */
export type MvtFallbackHeightMode = 'fixed' | 'density';

/** One automatically styled display of a vector tileset. */
export interface MvtLayerOptions extends Omit<
  RasterLayerOptions,
  'type' | 'source'
> {
  /** Complete cartographic display. */
  readonly type: 'mvt';
  /** Tileset shared with other automatic or individually styled displays. */
  readonly source: MvtSource;
  /** Label orientation and road positioning. Defaults to auto rotation and fixed tile-local centers. */
  readonly labelLayout?: import('./icon-types.ts').LabelLayout;
  /** Light by default. */
  readonly theme?: MvtTheme;
  /** Building presentation. Extruded mode retains a flat footprint when walls and shadows
   * have subpixel detail or exceed the available geometry budget. Defaults to extruded. */
  readonly buildingMode?: MvtBuildingMode;
  /** Roof height in metres for buildings without a supplied height. Defaults to zero (flat).
   * Explicit roof and base attributes take precedence. */
  readonly fallbackHeightMeters?: number;
  /** Defaults to fixed. Density varies missing heights and their building colours.
   * Detail selection uses the configured fallback height for inferred roofs.
   * The individual estimates determine roof, wall and shadow geometry.
   * A source-tile cut uses the configured fallback height and neutral colour. */
  readonly fallbackHeightMode?: MvtFallbackHeightMode;
  /** Visible source layers. Defaults to all layers supplied by the service. */
  readonly filter?: MvtLayerFilter;
}

/** Map-owned MVT basemap with the usual visibility, opacity, ordering and placement controls. */
export interface MvtLayer extends Omit<RasterLayer, 'type' | 'source'> {
  /** Complete cartographic display. */
  readonly type: 'mvt';
  /** Original vector data. */
  readonly source: MvtSource;
  /** Picks a roof, wall or flat footprint in the last drawn view. @param point Canvas CSS pixels.
   * @returns The selected footprint and its source feature reference, or undefined when no building is hit. */
  readonly pickBuilding: (point: ScreenPoint) => MvtBuildingHit | undefined;
  /** Sets building presentation. @param mode Extruded solids or flat footprints.
   * @param interpolation Height transition on the map clock. Omission switches immediately.
   * When raising a flat map, interpolation starts once the roof geometry is available.
   * @param timestampMs Command time in milliseconds. Defaults to performance.now(). */
  readonly setBuildingMode: (
    mode: MvtBuildingMode,
    interpolation?: import('./interpolation-types.ts').InterpolationOptions,
    timestampMs?: number
  ) => void;
  /** @returns Evaluated height multiplier between ground (0) and full height (1). */
  readonly getBuildingScale: () => number;
  /** Highlight a single footprint without changing source attributes.
   * @param footprintId ID returned by pickBuilding, or null to clear. @param color Six-digit RGB color. */
  readonly setBuildingHighlight: (
    footprintId: string | null,
    color?: string
  ) => void;
  /** Restyles this display, retaining its source and camera. @param theme Built-in name or theme data. */
  readonly setTheme: (theme: MvtTheme) => void;
  /** Replaces label layout settings. Omitted properties return to their defaults. @param layout Orientation and road placement. */
  readonly setLabelLayout: (
    layout: import('./icon-types.ts').LabelLayout
  ) => void;
  /** Changes the visible physical layers. @param filter Include/exclude lists, or null to show all. */
  readonly setFilter: (filter: MvtLayerFilter | null) => void;
}

/** Identifies the physical tile layer drawn by an MVT display. */
interface MvtLayerBinding {
  /** Map-owned tileset. */
  readonly source: MvtSource;
  /** Exact layer name supplied by the producer. */
  readonly sourceLayer: string;
}
interface MvtSelectionOptions {
  /** JSON expression evaluated independently for this display. */
  readonly filter?: readonly unknown[];
}
interface MvtSelection {
  /** Re-evaluates resident geometry. @param filter Expression, or null to include all features. */
  readonly setFeatureFilter: (filter: readonly unknown[] | null) => void;
  /** @returns Resident feature identities matching the current expression and geometry kind. */
  readonly getDisplayedFeatureIds: () => readonly VectorId[];
}
/** A single unambiguous traversal, suitable for GlobeData.createLineLabelPath. */
export interface MvtJoinedLine {
  /** Geographic vertices with producer buffers removed. */
  readonly vertices: readonly LngLat[];
  /** Tile-local source identities in traversal order, for getMvtFeatures. */
  readonly featureIds: readonly VectorId[];
}
/** Settings for drawing lines or polygons from a named MVT layer. */
export type MvtVectorLayerOptions = Omit<VectorLayerOptions, 'source'> &
  MvtLayerBinding &
  MvtSelectionOptions & {
    /** Join lines with matching attributes at unique endpoints. Use [] to ignore attributes. */
    readonly joinBy?: readonly string[];
  };
/** Settings for drawing point members using a registered icon image. */
export type MvtIconLayerOptions = Omit<IconLayerOptions, 'source'> &
  MvtLayerBinding &
  MvtSelectionOptions;
/** Line or fill display of a named MVT layer. */
export type MvtVectorLayer = Omit<VectorLayer, 'source'> &
  MvtLayerBinding &
  MvtSelection & {
    /** @returns The current immutable traversals, or an empty list without joinBy. */
    readonly getJoinedLines: () => readonly MvtJoinedLine[];
  };
/** Icon display of a named MVT layer. */
export type MvtIconLayer = Omit<IconLayer, 'source'> &
  MvtLayerBinding &
  MvtSelection;
