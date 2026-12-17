// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createGlobeDataRuntime } from './globe-data.ts';
import type { GlobeData, GlobeDataOptions } from './types.ts';

/** Creates geographic data before any canvas or WebGL context is needed.
 * @param options Optional Wasm backend or external height-data factory.
 * @returns A dataset. Register sources on it and call createGlobeMap for each canvas.
 * @remarks The caller owns the returned dataset and each view it creates. */
export const createGlobeData = async (
  options: GlobeDataOptions = {}
): Promise<GlobeData> =>
  (await createGlobeDataRuntime(options, undefined)).data;
export type { GlobeData, GlobeDataOptions, GlobeDataEvents } from './types.ts';
export { convertGeoJson, type GeoJsonConversion } from './geo-json.ts';
export { combinePointTimelines } from './point-timeline-queries.ts';
export {
  getTimelineTiles,
  type TimelineTileOptions,
} from './point-timeline-area.ts';
export type {
  TimelineArea,
  TimelineInterest,
  PointTimelineSubscription,
  PointTimelineDisplay,
  PointTimelineRow,
  PointTimelineState,
  PointTimelineQueries,
  PointTimelineSource,
  PointTimelineSnapshot,
  PointTimelineWindow,
  PointTimelineCacheStats,
  PointTimelineProviderOptions,
  PointTimelineProvider,
  PointTimelineRenderer,
  PointTimelineTarget,
  PointTimelineRequest,
} from './point-timeline-types.ts';
export type { LinkedIconImage, LinkedIconUpdate } from './icon-types.ts';
export type { LineLabel, LineLabelPath, LabelLayout } from './icon-types.ts';
export {
  readMvtMetadata,
  type MvtZoomRange,
  type MvtMetadata,
} from './mvt-metadata.ts';
export type { SymbolLayout, SymbolHit } from './symbols.ts';
export type { MvtViewFeatures } from './mvt-types.ts';
export {
  heightGridSamplesFromRows,
  type HeightGridRows,
} from './height-grid-rows.ts';
export {
  createHeightGridFactory,
  createHeightGridScope,
  createTimelineCalculation,
  createTimelineMarksCalculation,
} from './height-grid-factory.ts';
export type {
  TimelineMarkInterval,
  TimelineMarksPlan,
  TimelineMarkCandidate,
  TimelineMark,
  TimelineMarksCalculation,
  TimelineMarksCalculationResources,
} from './time-marks-types.ts';
export type {
  TimelineCalculation,
  TimelineCalculationResult,
  TimelineCalculationResources,
} from './time-playback-types.ts';
export type {
  RecordTimeFactory,
  RecordTimeScheduleInput,
  RecordTimeSchedule,
  RecordTimeSource,
  RecordTimeLatestSource,
  RecordTimeQuery,
  RecordTimeRange,
  ResolvedRecordTimeRange,
  RecordTimeCoverageRun,
} from './record-time-types.ts';
export type {
  HeightGridFactory,
  HeightGridFactoryOptions,
  HeightGridAcquisition,
  HeightGridAcquisitionSettings,
  HeightGridAcquisitionStatus,
  HeightGridAcquisitionCommand,
  HeightGridAcquisitionInfo,
  HeightGridDigest,
  HeightGridDigestInfo,
  HeightGridDescriptor,
  HeightGridDescriptorInfo,
  HeightGridGeometry,
  HeightGridHalo,
  HeightGridHaloInfo,
  HeightGridHaloSlots,
  HeightGridModel,
  HeightGridModelBuilder,
  HeightGridModelInfo,
  HeightGridModelComparison,
  HeightGridModelComparisonInfo,
  HeightGridNormalize,
  HeightGridNormalizeInfo,
  HeightGridNormalizationBounds,
  HeightGridSamples,
  HeightGridSamplesInfo,
  HeightGridTxt,
  HeightGridJson,
  HeightGridJsonInfo,
  HeightGridPng,
  HeightGridPngInfo,
  HeightGridPngEncoding,
  HeightGridTxtInfo,
  HeightGridTileGeometry,
  HeightGridTileInput,
  HeightGridTileInfo,
  HeightGridTilesInfo,
  HeightGridTiles,
} from './height-grid-factory-types.ts';

export type {
  PointLiveHistoryFactory,
  PointLiveHistory,
  PointLiveHistoryOptions,
  PointLiveHistoryBudget,
  PointLiveHistoryState,
  PointLiveHistorySummary,
  PointLiveHistoryRange,
  PointLiveHistoryGap,
  PointLiveHistorySelection,
  PointLiveHistorySelectionState,
} from './point-live-history-types.ts';
export type {
  PointLiveEvaluation,
  PointLiveEvaluationState,
  PointLiveEvaluationRow,
  PointLiveEvaluationRecord,
} from './point-live-evaluation-types.ts';
export type {
  PointLiveStoreClock,
  PointLiveStorePoint,
  PointLiveStoreSnapshot,
  PointLiveStoreBatch,
  PointLiveStoreOperation,
  PointLiveStoreRecord,
  PointLiveStoreChange,
  PointLiveSelection,
  PointLiveSelectionState,
} from './point-live-store-types.ts';

export type {
  PointLiveProjection,
  PointLiveProjectionChange,
  PointLivePreparation,
  PointLivePrepareOptions,
  PointLiveApplyResult,
  PointLiveOperation,
} from './point-live-projection-types.ts';

export type {
  PointHistory,
  PointHistoryBuilder,
  PointHistoryFactory,
  PointHistoryRecord,
  PointHistoryPoint,
  PointHistoryMetadata,
  PointHistoryRange,
  PointHistorySelection,
  PointHistoryEvaluation,
  PointHistoryInterpolation,
  PointHistoryHeightPolicy,
  PointHistorySeekOptions,
  PointHistorySeekResult,
  PointHistoryDisplay,
} from './point-history-types.ts';

export {
  evaluatePointHeight,
  validatePointHeight,
  validateRasterPlacement,
} from './height.ts';
export type {
  PointHeight,
  PointHeightEvaluation,
  PointPlacement,
  RasterPlacement,
  RasterPlacementOptions,
} from './height.ts';
export type {
  PointPlacementOptions,
  PointPlacementState,
  PointHeightState,
} from './point-placement-types.ts';
export type {
  PointHeightCorrection,
  PointHeightCorrectionGrid,
  SharedPointHeightCorrectionGrid,
  RegisteredHeightCorrection,
  RegisteredTerrain,
  HeightScene,
} from './height-context-types.ts';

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
  EasingMode,
  InterpolationEasing,
  InterpolationPath,
  InterpolationOptions,
  InitialValue,
  ValueUpdate,
  ValueState,
  StateObserver,
  Attribution,
  SourceMetadata,
  SourceError,
  SourceState,
  SourceStateAccess,
  LayerSettings,
  LayerUpdate,
  LayerInitial,
  LayerInterpolation,
  LayerState,
  LayerStateAccess,
  AddSource,
  AddLayer,
  GlobeSource,
  SourceOptions,
  PointSource,
  PointView,
  PointSourceOptions,
  PointCoordinateBatch,
  PointCoordinateBatchOptions,
  PointCoordinateColumns,
  PointCoordinateInterpolation,
  RasterSource,
  RasterSourceConfiguration,
  RasterSourceOptions,
  RasterRequestContext,
  LayerOptions,
  GlobePoint,
  PointId,
  PointAttribute,
  PointAttributeInitial,
  PointAttributeUpdate,
  PointInput,
  PointSnapshotInput,
  GreatCircleInitial,
  GreatCircleUpdate,
  PointUpdate,
  PointPosition,
  PointState,
  PointInterpolation,
  PointField,
  PointSnapshot,
  PointObserver,
  PointCommands,
  GlobeLayer,
  RasterLayer,
  RasterLayerOptions,
  RasterLayerState,
  GlobeEvents,
  GlobeMap,
  GlobeOptions,
  LabelDepthMode,
  CameraMotionOptions,
  CameraTrackingTarget,
  GlobeQuality,
  GlobeLighting,
  GlobeStars,
  GlobeRenderingInfo,
  GlobeView,
  GlobeInitialView,
  GlobeViewUpdate,
  GlobeViewInterpolation,
  BearingPath,
  BearingUpdate,
  LngLat,
  SurfaceLocation,
  ScreenPoint,
  TileSource,
  TilingScheme,
  ViewLimits,
  WasmVariant,
} from './types.ts';

export type {
  HeightGrid,
  SharedHeightGrid,
  TerrainInput,
  TerrainGridSet,
  TerrainTileSet,
  TerrainGridEntry,
  TerrainState,
  TerrainTileSelection,
  TerrainTileSelectionOptions,
  TerrainTileRequest,
} from './terrain-types.ts';

export type {
  VectorId,
  VectorFeature,
  VectorFeatureInput,
  VectorFeatureGeometry,
  VectorFeaturePart,
  VectorPosition,
  VectorPath,
  VectorData,
  VectorGeometryPart,
  VectorExtrusion,
  VectorGroupPaint,
  VectorTileSpace,
  VectorFeatureDetail,
  VectorGeometryState,
  VectorSource,
  VectorSourceOptions,
  VectorLayer,
  VectorLayerOptions,
  VectorPaint,
} from './vector-types.ts';

export { vectorPaint as validateVectorPaint } from './vector-paint.ts';

export type {
  MvtSource,
  MvtSourceOptions,
  MvtFeatureDetail,
  MvtFeatureReference,
  MvtBuildingHit,
  MvtLayer,
  MvtLayerOptions,
  MvtBuildingMode,
  MvtFallbackHeightMode,
  MvtLayerFilter,
  MvtLayerStyle,
  MvtJoinedLine,
  MvtTheme,
  MvtVectorLayer,
  MvtVectorLayerOptions,
  MvtIconLayer,
  MvtIconLayerOptions,
} from './mvt-types.ts';

export type {
  TerrainProvider,
  TerrainProviderOptions,
  TerrainProviderState,
} from './terrain-provider.ts';
