// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  ElevationAcquisition,
  ElevationAcquisitionSettings,
  ElevationAcquisitionStatus,
  ElevationAcquisitionCommand,
  ElevationAcquisitionInfo,
} from './elevation-acquisition.ts';
import type {
  ElevationDigest,
  ElevationDigestInfo,
} from './elevation-digest.ts';
import type {
  ElevationPng,
  ElevationPngEncoding,
  ElevationPngInfo,
} from './elevation-png-decoding.ts';
import type { WasmVariant } from './types.ts';
import type { HeightGridRows } from './height-grid-rows.ts';
import type {
  ElevationJson,
  ElevationJsonInfo,
} from './elevation-json-decoding.ts';
import type {
  ElevationSamplesInfo,
  ElevationTxtInfo,
} from './elevation-decoding.ts';
import type { ElevationHaloInfo } from './elevation-halo.ts';
import type {
  ElevationTileGeometry,
  ElevationTileInput,
  ElevationTileInfo,
  ElevationTilesInfo,
} from './elevation-tiles.ts';
import type { NativeHeightGridDescriptorInfo } from './height-grid-descriptor.ts';
import type {
  ElevationGridGeometry,
  ElevationModelInfo,
  ElevationModelComparison,
  ElevationModelComparisonInfo,
  ElevationNormalizeInfo,
  ElevationNormalizationBounds,
} from './elevation-processing.ts';

/** Fixed-size metadata for immutable samples, including native references. */
export type HeightGridSamplesInfo = ElevationSamplesInfo;
/** Fixed-size local JSON validation progress and completed geographic metadata. */
export type HeightGridJsonInfo = ElevationJsonInfo;
/** Local JSON decoder with bounded UTF-16 reference copies and shared samples.
 * @remarks Samples include the halo; completed metadata describes the inner grid. */
export interface HeightGridJson extends Omit<ElevationJson, 'take'> {
  /** @returns Completed immutable samples once, owned by this factory scope. */
  readonly take: () => HeightGridSamples;
}
/** Numeric interpretation of unchanged PNG RGB channels. */
export type HeightGridPngEncoding = ElevationPngEncoding;
/** Fixed-size PNG container, filter and ownership progress. */
export type HeightGridPngInfo = ElevationPngInfo;
/** PNG container/filter job; deflate runs in the host, with independent compressed copies. */
export interface HeightGridPng extends Omit<ElevationPng, 'take'> {
  /** @returns Completed immutable samples once, owned by this factory scope. */
  readonly take: () => HeightGridSamples;
}
/** Fixed-size byte/sample progress of a TXT input. */
export type HeightGridTxtInfo = ElevationTxtInfo;
/** Geographic interpretation of north-to-south row-major samples.
 * @remarks Model input allows halo zero through two; raw grid normalization
 * allows zero or one. Bounds may cross the date line using continuous longitude. */
export type HeightGridGeometry = ElevationGridGeometry;
/** Geometry, validation progress and ownership of a correction model. */
export type HeightGridModelInfo = ElevationModelInfo;
/** Progress of bounded comparison: zero pending, one equal, two different. */
export type HeightGridModelComparisonInfo = ElevationModelComparisonInfo;
/** Progress, transfer state and conservative bounds of normalization. */
export type HeightGridNormalizeInfo = ElevationNormalizeInfo;
/** Conservative output bounds in metres, including Float32 rounding. */
export type HeightGridNormalizationBounds = ElevationNormalizationBounds;
/** Interior/stored dimensions, bounded copy progress and result transfer state. */
export type HeightGridHaloInfo = ElevationHaloInfo;
/** Validated geographic geometry and fixed sample metadata of a shared grid. */
export type HeightGridDescriptorInfo = NativeHeightGridDescriptorInfo;
/** Common dimensions, projection and sample placement for normalized XYZ interiors. */
export type HeightGridTileGeometry = ElevationTileGeometry;
/** One normalized tile interior, or null samples for an unavailable tile. */
export type HeightGridTileInput = ElevationTileInput<HeightGridSamples>;
/** Independent geographic metadata and preparation progress for one tile. */
export type HeightGridTileInfo = ElevationTileInfo;
/** Fixed snapshot progress, logical budget and distinct ownership-reference counts. */
export type HeightGridTilesInfo = ElevationTilesInfo;
/** Nine normalized cell-centre interiors in north-west to south-east row order.
 * @remarks The centre is required. Null means an unavailable neighbour, not a
 * missing cell in an available neighbour. Repeated leases preserve each direction. */
export type HeightGridHaloSlots = readonly [
  HeightGridSamples | null,
  HeightGridSamples | null,
  HeightGridSamples | null,
  HeightGridSamples | null,
  HeightGridSamples,
  HeightGridSamples | null,
  HeightGridSamples | null,
  HeightGridSamples | null,
  HeightGridSamples | null,
];

/** Backend selection for an independent height-data heap, before any map exists. */
export interface HeightGridFactoryOptions {
  /** Auto detects SIMD support; omitted means auto. */
  readonly wasm?: WasmVariant;
}

/** One immutable native sample reference, before assigning geographic bounds or a datum.
 * @remarks Samples use metres and retain missing values separately from measured zero.
 * The creating factory owns this lease and releases it when disposed. */
export interface HeightGridSamples extends Disposable {
  /** @returns Width, height, valid count, extrema and reference ownership. */
  readonly info: () => HeightGridSamplesInfo;
  /** @returns Independent row-major values and validity copies.
   * @remarks This is an explicit readback; ordinary native consumers need no JS arrays. */
  readonly read: () => {
    readonly values: Float32Array;
    readonly validity: Uint8Array;
  };
  /** @returns An independently disposable lease owned by the same factory. */
  readonly retain: () => HeightGridSamples;
  /** Releases this lease; repeated calls are harmless. */
  readonly release: () => void;
}

/** A validated drawing-grid descriptor sharing immutable native metre samples.
 * @remarks Geographic geometry is fixed. Source IDs, revisions and datum names
 * are assigned when presenting terrain. The creating factory owns this lease. */
export interface HeightGridDescriptor extends Disposable {
  /** @returns Independent geometry and sample metadata, without array readback. */
  readonly info: () => HeightGridDescriptorInfo;
  /** @returns A separate descriptor owned by the same scope, sharing the payload.
   * @remarks Does not revalidate or copy samples. Existing map scopes may retain
   * descriptors after the external root factory closes. */
  readonly retain: () => HeightGridDescriptor;
  /** Closes this lease; other descriptors and accepted terrain remain valid.
   * @remarks Idempotent. Native release waits for any active synchronous borrow. */
  readonly release: () => void;
}

/** An incremental TXT input owned by its creating height factory.
 * @remarks Never exposes unfinished samples. Dispose also cancels unfinished work. */
export interface HeightGridTxt extends Disposable {
  /** Copies the complete input once; a failed copy may be retried.
   * @param bytes UTF-8 bytes matching the declared encoded length. */
  readonly write: (bytes: Uint8Array) => void;
  /** @param maxBytes Positive uint32 UTF-8 plus parsing byte budget.
   * @param maxSamples Positive uint32 completed-cell budget.
   * @returns True when complete. Yield between calls when processing large inputs.
   * @throws TypeError for invalid UTF-8; RangeError for format, range or budget errors. */
  readonly step: (maxBytes: number, maxSamples: number) => boolean;
  /** @returns Completed samples, transferring the reference exactly once. */
  readonly take: () => HeightGridSamples;
  /** @returns A fixed-size progress snapshot, including failure or transfer state. */
  readonly info: () => HeightGridTxtInfo;
  /** Cancels the job and releases encoded input; taken samples remain independent. */
  readonly release: () => void;
}

/** Immutable additive offsets in metres, owned by the creating factory scope.
 * @remarks Datum names, model IDs and revisions belong to the caller. Native
 * consumers share payloads; explicit readback is the only array-copy operation. */
export interface HeightGridModel extends Disposable {
  /** @returns Independent fixed-size metadata, without reading sample arrays. */
  readonly info: () => HeightGridModelInfo;
  /** @returns Independent values and validity arrays, preserving masked bits and signed zero. */
  readonly read: () => {
    readonly values: Float32Array;
    readonly validity: Uint8Array;
  };
  /** @returns Another lease owned by the same factory, without copying samples. */
  readonly retain: () => HeightGridModel;
  /** Closes this lease immediately; active native borrows finish before release.
   * Repeated calls are harmless. Other operations reject a closed lease. */
  readonly release: () => void;
}

/** Incremental correction input owned by its creating factory scope. */
export interface HeightGridModelBuilder extends Disposable {
  /** Copies a complete rectangular grid of offsets, including the configured halo.
   * @param rows Metres ordered north to south and west to east. Use null for missing cells.
   * @throws RangeError if the shape or a measurement is invalid. A failed copy may be retried. */
  readonly writeRows: (rows: HeightGridRows) => void;
  /** Copies both complete arrays once; failed copies may be retried.
   * @param values Stored offsets in metres, including halo and arbitrary masked bits.
   * @param validity Zero/one bytes, validated by step.
   * @remarks Obtain same-heap array views after creating this builder. */
  readonly write: (values: Float32Array, validity: Uint8Array) => void;
  /** @param maxSamples Positive uint32 cell-validation budget.
   * @returns Whether complete. @throws RangeError for invalid valid values, masks or budget. */
  readonly step: (maxSamples: number) => boolean;
  /** @returns A completed model owned by this scope, transferring its reference once.
   * @remarks After take, every operation except release rejects. Failed public
   * registration releases the transferred reference instead of retaining a partial result. */
  readonly take: () => HeightGridModel;
  /** @returns Fixed-size geometry and progress, without unfinished sample arrays. */
  readonly info: () => HeightGridModelInfo;
  /** Cancels input or closes the builder; taken models remain independent. */
  readonly release: () => void;
}

/** Bounded equality retaining both models until disposed.
 * @remarks step returns true for equal or different; info.status distinguishes
 * them. Values use Object.is semantics, including masked NaN and signed zero. */
export type HeightGridModelComparison = ElevationModelComparison;

/** Bounded direct or grid normalization retaining its inputs independently. */
export interface HeightGridNormalize extends Disposable {
  /** @param maxSamples Positive uint32 budget shared by validation and writes.
   * @returns Whether complete. @throws RangeError for invalid budget, source range,
   * missing correction coverage or unrepresentable output; Error for allocation failure. */
  readonly step: (maxSamples: number) => boolean;
  /** @returns Fixed-size progress and conservative bounds; available after take. */
  readonly info: () => HeightGridNormalizeInfo;
  /** @returns A completed sample lease owned by this scope, transferred exactly once.
   * @remarks No sample arrays are read into JS. Direct normalization may share
   * the original payload; grid correction produces a separate immutable payload. */
  readonly take: () => HeightGridSamples;
  /** Cancels or closes this job without closing taken samples; idempotent. */
  readonly release: () => void;
}

/** Bounded two-cell halo construction owned by its creating factory scope.
 * @remarks Inputs are retained independently until completion or cancellation.
 * A missing neighbour falls back by direction; missing cells are never filled
 * from another neighbour. Valid signed zero and validity are preserved. */
export interface HeightGridHalo extends Disposable {
  /** @param maxSamples Positive uint32 budget, one unit per stored output cell.
   * @returns Whether complete. @throws RangeError for invalid budget.
   * @remarks After take this operation rejects. Yield between calls as needed. */
  readonly step: (maxSamples: number) => boolean;
  /** @returns Independent progress, including interior width/height and stored
   * stride/rows. Available after take; no sample arrays are read back. */
  readonly info: () => HeightGridHaloInfo;
  /** @returns Immutable stored samples owned by this scope, transferred once.
   * @remarks Their width/height equal info.stride/rows, including the halo.
   * Public registration failure releases the transferred reference. */
  readonly take: () => HeightGridSamples;
  /** Cancels or closes this job; taken samples remain independent. Idempotent. */
  readonly release: () => void;
}

/** Owns height inputs in one Wasm heap that maps can share explicitly.
 * @remarks Dispose closes this factory's jobs, samples and model leases. References already
 * owned by an attached map remain valid. No new job or map can join a closed heap. */
export interface HeightGridFactory extends Disposable {
  /** Actual backend selected for this heap. */
  readonly variant: 'scalar' | 'simd';
  /** @param raw Completed live samples from any scope on this heap.
   * @param metadataLength Opaque metadata byte length as uint32, including zero.
   * @returns An independently retained SHA-256 job owned by this scope.
   * @throws RangeError for length; Error for foreign/closed samples or allocation failure.
   * @remarks Hashes LE32 metadata length, metadata, all Float32 LE values, then
   * all validity bytes. Write metadata once before stepping. No JSON input cap
   * applies. Existing map jobs can finish after the root factory closes. */
  readonly createDigest: (
    raw: HeightGridSamples,
    metadataLength: number
  ) => HeightGridDigest;
  /** @param length Complete UTF-8 JSON bytes, from zero through 16 MiB.
   * @returns A local version-one JSON job owned by this scope.
   * @remarks Write the complete input once before stepping. UTF-8, syntax and
   * schema validation precede values. The halo-inclusive limit is 1,048,576
   * cells. Copy required reference metadata before disposing the job. */
  readonly createJson: (length: number) => HeightGridJson;
  /** @param width Positive columns. @param height Positive rows.
   * @param length Complete PNG bytes, at most 16 MiB. @param encoding RGB interpretation.
   * @returns PNG job with at most 1,048,576 cells.
   * @remarks Validate the container before reading compressed chunks. Admit each
   * complete decompressor output chunk before filtering its bounded parts, and
   * finish only after successful decompression EOF. All storage belongs to the scope. */
  readonly createPng: (
    width: number,
    height: number,
    length: number,
    encoding: HeightGridPngEncoding
  ) => HeightGridPng;
  /** @param width Positive columns. @param height Positive rows.
   * @param length Complete UTF-8 input length, at most 16 MiB.
   * @returns Writable TXT job with at most 1,048,576 cells, including missing cells.
   * @remarks GSI TXT supports signed centimetres and e for missing data. A job
   * must receive one successful write before stepping; empty input is malformed. */
  readonly createTxt: (
    width: number,
    height: number,
    length: number
  ) => HeightGridTxt;
  /** @param geometry Interior dimensions, projection, sample placement, halo and bounds.
   * @returns Incremental model input, with at most 1,048,576 interior cells.
   * @throws RangeError for invalid metadata; Error for unavailable ownership/allocation.
   * @remarks A model contains additive offsets, not drawing heights; finite
   * valid offsets may exceed drawing limits. Halo storage allows up to 1,056,784 cells. */
  readonly createModel: (
    geometry: HeightGridGeometry
  ) => HeightGridModelBuilder;
  /** @param samples Completed immutable samples from any scope on this heap.
   * @param geometry Interior dimensions, projection, placement, halo and bounds.
   * @returns A completed correction model owned by this scope, sharing the payload.
   * @throws RangeError for invalid geometry or mismatched stored dimensions;
   * Error for foreign/forged/disposed/busy samples, a closed scope/root or native rejection.
   * @remarks Retains the samples independently without payload copy or rescan.
   * Disposing the input does not close the model. Geometry has the same limits as
   * createModel; drawing radius and gradient constraints do not apply to offsets.
   * No new model is allowed after the external root factory closes. */
  readonly createModelFromSamples: (
    samples: HeightGridSamples,
    geometry: HeightGridGeometry
  ) => HeightGridModel;
  /** @param a First completed model. @param b Second completed model.
   * @returns An independently retained comparison job owned by this scope.
   * @remarks Exact live leases from any scope on this heap are accepted;
   * foreign heaps and copied/forged objects are rejected. */
  readonly compareModels: (
    a: HeightGridModel,
    b: HeightGridModel
  ) => HeightGridModelComparison;
  /** @param minimum Declared minimum raw value in metres.
   * @param maximum Declared maximum raw value in metres.
   * @param model Completed correction model, or null for a positive-zero offset.
   * @returns Conservative output bounds before decoding raw input.
   * @throws RangeError for invalid/unrepresentable bounds or an all-missing model.
   * @remarks Does not create a job, scan arrays or retain inputs. An existing
   * map scope can continue queries after the external root factory closes. */
  readonly normalizationBounds: (
    minimum: number,
    maximum: number,
    model: HeightGridModel | null
  ) => HeightGridNormalizationBounds;
  /** @param raw Completed same-heap samples.
   * @param minimum Declared raw minimum. @param maximum Declared raw maximum.
   * @returns A bounded positive-zero-offset normalization job owned by this scope.
   * @remarks Valid negative zero becomes positive zero; missing values remain missing.
   * No new job is allowed after the external root factory closes. */
  readonly createNormalize: (
    raw: HeightGridSamples,
    minimum: number,
    maximum: number
  ) => HeightGridNormalize;
  /** @param raw Completed same-heap samples, including the declared halo.
   * @param geometry Raw sample placement; halo zero or one and at most 1,048,576 stored cells.
   * @param minimum Declared raw minimum. @param maximum Declared raw maximum.
   * @param model Completed same-heap additive correction model with valid coverage.
   * @returns A bounded interpolation/normalization job owned by this scope.
   * @remarks Jobs already created by a map can finish and take after the root
   * factory closes. Native construction failure is Error because invalid
   * conservative bounds, allocation and retain exhaustion are not distinguished
   * by the constructor ABI. Use normalizationBounds first to classify invalid
   * conservative bounds as RangeError before creating a job. */
  readonly createGridNormalize: (
    raw: HeightGridSamples,
    geometry: HeightGridGeometry,
    minimum: number,
    maximum: number,
    model: HeightGridModel
  ) => HeightGridNormalize;
  /** @param slots Nine same-heap, same-sized interiors; each dimension is at least two.
   * @returns A bounded job producing an independent two-cell halo.
   * @throws RangeError for invalid slots/dimensions; Error for invalid ownership,
   * reference exhaustion or allocation failure.
   * @remarks Inputs have at most 1,048,576 cells; output has at most 1,056,784.
   * Select neighbours, omit rows beyond the poles and wrap longitude before
   * calling. Samples carry no geographic tag: bypass nodes or existing halos.
   * Finish normalization before adding a halo, whose stored size may exceed the
   * normalization limit. Existing map jobs can finish after the root closes. */
  readonly createHalo: (slots: HeightGridHaloSlots) => HeightGridHalo;
  /** @param samples Completed same-heap samples, already normalized to drawing metres.
   * @param geometry Required interior geometry; stored dimensions must match the samples.
   * @returns A validated shared descriptor owned by this factory scope.
   * @throws RangeError for geometry/dimension mismatch; Error for native drawing
   * validation, reference exhaustion or allocation failure.
   * @remarks Creation validates radius and gradients synchronously in native code.
   * It copies only fixed geometry, retaining the existing sample payload once. */
  readonly createGrid: (
    samples: HeightGridSamples,
    geometry: HeightGridGeometry
  ) => HeightGridDescriptor;
  /** @param geometry Common interior dimensions, projection and sample placement.
   * @param entries Ordered XYZ rows with bounds and normalized halo-free samples.
   * @param previous Completed same-heap snapshot for reuse, or null.
   * @returns An independently owned candidate with at most 64 rows and a 24 MiB
   * logical output-payload budget, including unavailable rows.
   * @throws RangeError for invalid metadata; Error for unavailable ownership,
   * an incomplete previous snapshot, reference exhaustion or allocation failure.
   * @remarks Native code selects same-zoom neighbors with longitude wrapping
   * and polar exclusion. Unchanged sample identities reuse validated grids;
   * equal values in different sample blocks still require new preparation.
   * The previous owner and inputs can close after this method succeeds. */
  readonly createTiles: (
    geometry: HeightGridTileGeometry,
    entries: readonly HeightGridTileInput[],
    previous: HeightGridTiles | null
  ) => HeightGridTiles;
  /** @param settings Source projection, grid placement, resolution and coverage.
   * @returns A native demand/acquisition owner belonging to this factory scope.
   * @remarks Settings are copied once. Use a same-heap map to update demand;
   * downloads, cancellation and captured Error text remain the caller's resources.
   * Existing map-owned acquisitions may continue after the root factory closes. */
  readonly createAcquisition: (
    settings: HeightGridAcquisitionSettings
  ) => HeightGridAcquisition;
  /** Releases this factory's inputs; repeated calls are harmless.
   * @remarks Disposing a map's attached factory leaves external factory inputs alive. */
  readonly release: () => void;
}

/** Bounded content digest retaining samples independently until disposal.
 * @remarks Only metadata input and an independent 32-byte result cross the JS
 * boundary. No unfinished result or native sample array is exposed. */
export type HeightGridDigest = ElevationDigest;
/** Fixed-size canonical-byte progress of a SHA-256 content digest. */
export type HeightGridDigestInfo = ElevationDigestInfo;

/** Fixed source projection, sample placement, resolution and geographic coverage. */
export type HeightGridAcquisitionSettings = ElevationAcquisitionSettings;
/** Zero accepted, one unchanged, or two dropped because the attempt is obsolete. */
export type HeightGridAcquisitionStatus = ElevationAcquisitionStatus;
/** A detached IO command whose acknowledgement remains the caller's responsibility. */
export type HeightGridAcquisitionCommand = ElevationAcquisitionCommand;
/** Fixed acquisition statistics and the captured preparation generation. */
export type HeightGridAcquisitionInfo = ElevationAcquisitionInfo;

/** Bounded native demand and acquired samples, independent of browser IO.
 * @remarks Update demand with GlobeMap.updateTerrainAcquisition. No raw pointer
 * is exposed. Disposal releases native ownership; cancel JS resources separately.
 * Operations reject reentry and use after this lease or its scope closes. */
export interface HeightGridAcquisition extends Omit<
  ElevationAcquisition,
  'updateRequests' | 'success' | 'createTiles'
> {
  /** @param id Started attempt. @param samples Completed normalized same-heap interior.
   * @returns Response status; the caller retains its input lease.
   * @remarks Acquired samples survive disposal of the input lease. */
  readonly success: (
    id: number,
    samples: HeightGridSamples
  ) => HeightGridAcquisitionStatus;
  /** @param previous Completed same-heap snapshot for reuse, or null.
   * @returns An independently owned pending snapshot and its acquisition generation.
   * @remarks This does not publish terrain. The snapshot can outlive this acquisition
   * while its factory scope remains active, including after root factory closure. */
  readonly createTiles: (previous: HeightGridTiles | null) => {
    /** Independent candidate owned by this factory scope. */
    readonly tiles: HeightGridTiles;
    /** Generation captured when the candidate was created. */
    readonly generation: number;
  };
}

/** Independent XYZ snapshot retaining inputs and prepared drawing descriptors.
 * @remarks Completed snapshots are immutable. Their descriptor clones can outlive
 * them, and existing map jobs can finish after the external root factory closes. */
export interface HeightGridTiles extends Disposable {
  /** @param maxSamples Positive uint32 halo-output-cell budget.
   * @returns Whether the entire snapshot is prepared.
   * @throws RangeError for invalid budget; Error for preparation failure or closure.
   * @remarks At most one new descriptor is validated per call. Its synchronous
   * validation scans are outside the halo-copy budget. A failed job remains failed;
   * release it and create a new candidate to retry. */
  readonly step: (maxSamples: number) => boolean;
  /** @returns Independent fixed metadata, also available after preparation failure. */
  readonly info: () => HeightGridTilesInfo;
  /** @returns Independent metadata for at most 64 rows in input order.
   * @remarks Available during preparation; never reads sample arrays. */
  readonly entries: () => readonly HeightGridTileInfo[];
  /** @param index Zero-based row in the original input order.
   * @returns A newly owned validated descriptor, or null for an unavailable row.
   * @throws RangeError for invalid index; Error unless the entire snapshot is
   * complete, or when ownership, allocation or reference retention fails.
   * @remarks Each result shares its immutable payload and survives snapshot
   * disposal. Creation neither copies nor revalidates sample arrays. */
  readonly getGrid: (index: number) => HeightGridDescriptor | null;
  /** Cancels preparation or releases the snapshot; repeated calls are harmless.
   * @remarks Independently returned descriptors and other snapshots stay alive. */
  readonly release: () => void;
}
