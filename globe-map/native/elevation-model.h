// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ELEVATION_MODEL_H
#define GLOBE_MAP_ELEVATION_MODEL_H
#include "terrain.h"

/** Independently retained immutable correction offsets and geographic metadata.
 * @remarks Datum names, model IDs and revisions belong to the caller. Valid
 * offsets need only be finite; drawing-radius and gradient limits do not apply.
 * Missing-cell values retain every original bit, including NaN and signed zero. */
typedef struct GmElevationModel GmElevationModel;
/** Bounded semantic comparison retaining two completed immutable models. */
typedef struct GmElevationModelCompare GmElevationModelCompare;

/** Validate constant-size metadata and allocate unpublished input storage.
 * @param width Interior columns. @param height Interior rows.
 * @param scheme Web Mercator or equirectangular.
 * @param location Nodes require at least two cells per interior axis; cell
 * centres require at least one.
 * @param halo Zero, one or two stored cells outside each interior edge.
 * @param bounds Borrowed double[4]: west,north,east,south in degrees, copied here.
 * @return Owned model with one reference, or NULL on invalid metadata/capacity/OOM.
 * @remarks At most 1,048,576 interior and 1,056,784 stored samples. Geographic
 * bounds follow height-grid coverage, including continuous dateline intervals.
 * No projection, derivative or drawing-height validation is performed.
 * Arrays are uninitialized: write every stored value and mask before step. */
GmElevationModel *gm_elevation_model_create(uint32_t width, uint32_t height,
    GmTilingScheme scheme, GmHeightLocation location, uint32_t halo, const double *bounds);
/** Accept completed immutable samples without copying or rescanning their payload.
 * @param samples Completed same-module samples, retained once on success.
 * @param width Interior columns. @param height Interior rows.
 * @param scheme Web Mercator or equirectangular.
 * @param location Nodes or cell centres, with the same limits as create.
 * @param halo Zero, one or two stored cells outside each interior edge.
 * @param bounds Borrowed double[4]: west,north,east,south in degrees, copied here.
 * @return Completed model with one reference, or NULL on invalid geometry,
 * incomplete/mismatched samples, reference exhaustion or allocation failure.
 * @remarks Stored sample dimensions must equal the interior plus both halos.
 * Only a model descriptor is allocated. Validation count, valid count and
 * signed-zero min/max are inherited from Samples; no inspected-cell work is added.
 * Input getters return NULL. Model retain and comparison retain the model itself;
 * only its final release closes its one Samples reference. All-missing samples
 * remain valid offsets. Drawing-radius and gradient limits do not apply here. */
GmElevationModel *gm_elevation_model_from_samples(GmElevationSamples *samples,
    uint32_t width, uint32_t height, GmTilingScheme scheme,
    GmHeightLocation location, uint32_t halo, const double *bounds);
/** Borrow writable north-to-south row-major Float32 offsets.
 * @param model Live model, or NULL.
 * @return Builder input before the first nonzero-budget step; NULL for shared
 * models or after the builder's input has been locked.
 * @remarks Write the complete declared array before step. Previously borrowed
 * pointers must never be used to mutate data once stepping begins. Heap growth
 * invalidates JS views; get a fresh view before copying. No allocation occurs. */
float *gm_elevation_model_input_values(GmElevationModel *model);
/** Borrow writable validity bytes, using the same input lifetime as values.
 * @param model Live model, or NULL. @return Input pointer, or NULL after locking. */
uint8_t *gm_elevation_model_input_mask(GmElevationModel *model);
/** Validate at most max_samples stored cells and accumulate valid min/max.
 * @param model Live model with every input element initialized.
 * @param max_samples Positive maximum newly inspected cells, including missing.
 * @return 0 pending, 1 complete, -1 invalid mask/nonfinite valid offset, or
 * -4 invalid call. Terminal results remain stable.
 * @remarks No allocation or payload write occurs. Masks must be zero or one;
 * missing values may contain arbitrary bits. All-missing models are valid with
 * min/max positive zero. Otherwise signed-zero min/max match JS Math.min/max.
 * Zero budget/NULL returns -4 without locking input or changing progress. */
int gm_elevation_model_step(GmElevationModel *model, uint32_t max_samples);
/** @param model Live model, or NULL.
 * @return Completed immutable offsets, or NULL before completion/on failure.
 * @remarks Borrowed until final release; reacquire JS views after heap growth. */
const float *gm_elevation_model_values(const GmElevationModel *model);
/** @param model Live model, or NULL.
 * @return Completed immutable validity bytes, or NULL before completion/on failure. */
const uint8_t *gm_elevation_model_mask(const GmElevationModel *model);
/** Read fixed metadata and progress without allocation or work.
 * @param model Live model, or NULL.
 * @return Borrowed double[19]: width,height,stride,rows,count,scheme,location,halo,
 * west,north,east,south,validated,validCount,minimum,maximum,status,references,
 * payloadBytes. NULL for NULL. During preparation min/max describe only the
 * validated prefix; no unfinished payload is published by the const getters.
 * @remarks Shared models report the inherited validated count. payloadBytes is
 * logical count*5, including shared storage; do not add it to physical ownership.
 * Reacquire after mutation, another info call, or JS heap growth. */
const double *gm_elevation_model_info(GmElevationModel *model);
/** Retain a completed model without allocation.
 * @param model Live model, or NULL.
 * @return One on success; zero for NULL/incomplete/failed/reference exhaustion.
 * A rejected retain does not change ownership or observation. */
int gm_elevation_model_retain(GmElevationModel *model);
/** Release one owned reference in any preparation/completion state.
 * @param model Owned model, or NULL (harmless). Final release frees all storage. */
void gm_elevation_model_release(GmElevationModel *model);

/** Retain two completed models and prepare bounded equality comparison.
 * @param a First completed model. @param b Second completed model.
 * @return Owned comparison, or NULL for invalid handles/reference exhaustion/OOM.
 * Failure restores both previous ownership counts.
 * @remarks The same pointer, or the same Samples with equal metadata, completes
 * equal immediately. Mismatched metadata completes different without payload
 * inspection. Even these terminal jobs
 * retain both models (two references when a equals b) until destroy. Metadata
 * numeric equality follows JS ===, so bounds positive/negative zero are equal. */
GmElevationModelCompare *gm_elevation_model_compare_create(GmElevationModel *a, GmElevationModel *b);
/** Compare at most max_samples cells, including missing-cell values and masks.
 * @param comparison Live comparison, or NULL.
 * @param max_samples Positive cell budget.
 * @return 0 pending, 1 equal, 2 different, or -4 invalid call. Zero budget/NULL
 * preserves state. Repeated calls keep the terminal result; no allocation occurs.
 * @remarks Values use Object.is semantics: all NaNs compare equal, signed zeros
 * differ, and identical infinities compare equal even in masked cells. Masks
 * must also match. The compared count includes the first differing cell. */
int gm_elevation_model_compare_step(GmElevationModelCompare *comparison, uint32_t max_samples);
/** @param comparison Live comparison, or NULL.
 * @return Borrowed double[3]: firstModelCount,compared,status; NULL for NULL.
 * @remarks No allocation/work; reacquire after mutation/info calls/heap growth. */
const double *gm_elevation_model_compare_info(GmElevationModelCompare *comparison);
/** Release a comparison and both retained model references, without scanning.
 * @param comparison Owned comparison, or NULL (harmless). */
void gm_elevation_model_compare_destroy(GmElevationModelCompare *comparison);

/** Control optional cumulative model work, independently of elevation codecs.
 * @param enabled Negative reads only, zero disables, positive enables.
 * @return Borrowed double[6]: validatedSamples,comparedSamples,completedModels,
 * successfulAllocations,retains,releases.
 * @remarks Initially disabled. Inspected failing cells count as work; metadata
 * mismatches and identical model/Samples shortcuts inspect zero cells. Successful explicit
 * retains/releases include rollback and cleanup. Reading/toggling adds no work.
 * Shared model creation increments completedModels but not validatedSamples.
 * false-to-true starts peak at current ownership; repeated true preserves peak. */
const double *gm_elevation_model_observe(int enabled);
/** Read always-current, independent model allocation accounting.
 * @return Borrowed double[7]: models,modelReferences,comparisons,payloadBytes,
 * ownerBytes,currentBytes,peakBytes.
 * @remarks Includes partial/candidate allocations and each directly owned payload once.
 * ownerBytes includes model/comparison descriptors; excludes allocator internals
 * and WASM capacity. A shared model adds only its descriptor: its Samples payload
 * and owner remain in elevation memory. These allocation totals are disjoint.
 * Peak is the largest simultaneous owned byte count while observation is on. */
const double *gm_elevation_model_memory(void);
/** Reset peak to current ownership without changing work or observation mode. */
void gm_elevation_model_reset_peaks(void);
#endif
