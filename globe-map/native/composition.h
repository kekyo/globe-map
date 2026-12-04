// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_COMPOSITION_H
#define GLOBE_MAP_COMPOSITION_H
#include "icon-styles.h"
#include "points.h"
#include "terrain.h"
#include "values.h"
#include <stdint.h>

/** Map-owned registration order, draw order and reusable integer query outputs.
 * Points, appearance and styles are borrowed; detach registrations before destroying them.
 * The caller supplies positive generations from its source/layer ID registries and
 * does not reuse a generation after removal. Source and layer namespaces are independent. */
typedef struct GmComposition GmComposition;
/** Fixed 40-byte settings input, identical on host and Wasm32. */
typedef struct {
    uint32_t visible; /**< Zero hidden, one visible; evaluated opacity must also be positive. */
    uint32_t mode; /**< Icons: surface 0, billboard 1, perspective 2. Images: terrain 0, constant 1. */
    uint32_t meters; /**< Icon units: pixels 0, metres 1. Zero for images. */
    uint32_t rotation_alignment; /**< GmIconRotationAlignment for icons; zero for raster images. */
    double anchor_x; /**< Icon horizontal anchor in [0,1]; zero for images. */
    double anchor_y; /**< Icon vertical anchor in [0,1]; zero for images. */
    double height; /**< Finite constant image height; zero for terrain images and icons. */
} GmCompositionSettings;
/** One creation-ordered icon result; 12-byte packed row on host and Wasm32. */
typedef struct {
    uint32_t layer; /**< Registered layer generation. */
    uint32_t leader; /**< First compatible visible layer in creation order, or zero while hidden. */
    uint32_t displayed; /**< One visible with positive current opacity, otherwise zero. */
} GmCompositionGroup;

/** @return Owned empty composition, or NULL on allocation failure. */
GmComposition *gm_composition_create(void);
/** @param owner Live composition. @return Borrowed 40-byte settings scratch, or NULL.
 * @remarks Layer add/update synchronously copy this input; other operations ignore it. */
GmCompositionSettings *gm_composition_input(GmComposition *owner);
/** @param owner Composition. @param id Positive registry generation, at most INT32_MAX.
 * @param kind Image source 0, point source 1, or mixed vector source 2. @param points NULL for images, borrowed points otherwise.
 * @return 0 success, -1 invalid/duplicate, -2 allocation failure, -3 capacity overflow.
 * @remarks Registration failure preserves all registrations, ordering, buffers and output rows. */
int gm_composition_source_add(GmComposition *owner, uint32_t id, uint32_t kind, GmPoints *points);
/** @param owner Composition. @param id Registered source.
 * @return 0 removed, -1 absent or still referenced by any registered layer. Never allocates. */
int gm_composition_source_remove(GmComposition *owner, uint32_t id);
/** @param owner Composition with settings in its input. @param id New layer generation.
 * @param source Registered source generation. @param before Existing layer, or zero to append.
 * @param values Borrowed initialized appearance: one item for images, ten for icons.
 * @param styles Borrowed matching icon styles for point sources; NULL for image sources.
 * @return 0 success, -1 invalid/duplicate/association mismatch, -2 allocation, -3 capacity overflow.
 * @remarks Appearance items use the existing opacity,width,height,rotation,scaleX,scaleY,RGBA order.
 * Borrowed appearance/style owners and their source must outlive their registrations. */
int gm_composition_layer_add(GmComposition *owner, uint32_t id, uint32_t source,
    uint32_t before, GmValues *values, GmIconStyles *styles);
/** @param owner Composition with replacement settings in its input. @param id Existing layer.
 * @return 0 success or -1 invalid; failure preserves settings and outputs. Never allocates. */
int gm_composition_layer_update(GmComposition *owner, uint32_t id);
/** @param owner Composition. @param id Existing layer. @param before Existing layer, or zero append.
 * @return 0 success or -1 invalid. Moving before itself is a no-op; creation order is unchanged. */
int gm_composition_layer_move(GmComposition *owner, uint32_t id, uint32_t before);
/** @param owner Composition. @param id Existing layer. @return 0 removed or -1 absent; never allocates. */
int gm_composition_layer_remove(GmComposition *owner, uint32_t id);
/** @param owner Composition. @param id Layer generation.
 * @return One when visible and current native opacity is positive; zero absent/hidden. No allocation. */
int gm_composition_displayed(GmComposition *owner, uint32_t id);
/** Refresh visible-source IDs in first draw-order occurrence order.
 * @param owner Composition. @return 0 success, -1 NULL owner. Never allocates or evaluates clocks. */
int gm_composition_referenced(GmComposition *owner);
/** @param owner Composition. @return Count from the last referenced query; zero after mutation. */
uint32_t gm_composition_referenced_count(const GmComposition *owner);
/** @param owner Composition. @return Borrowed source ID array, or NULL without capacity.
 * @remarks Reacquire after any mutation. Same-query calls overwrite rows; other query types do not.
 * Never retain a JS heap view across callbacks, memory growth or borrowed-owner destruction. */
const uint32_t *gm_composition_referenced_data(const GmComposition *owner);
/** Refresh all point-source IDs in registration order, including hidden/unreferenced sources.
 * @param owner Composition. @return 0 success, -1 NULL owner. Never allocates. */
int gm_composition_point_sources(GmComposition *owner);
/** @param owner Composition. @return Count from the last point-source query; zero after mutation. */
uint32_t gm_composition_point_sources_count(const GmComposition *owner);
/** @param owner Composition. @return Borrowed point-source IDs; same lifetime as referenced_data. */
const uint32_t *gm_composition_point_sources_data(const GmComposition *owner);
/** Refresh all icon rows in creation order from evaluated native values and the override latch.
 * @param owner Composition. @return 0 success, -1 NULL owner. Never allocates or advances clocks.
 * @remarks Color/opacity are not shape keys; opacity only controls visibility. Numeric +/-0 compare equal.
 * A styles owner that has received any nonempty apply batch always leads itself when visible. */
int gm_composition_icon_groups(GmComposition *owner);
/** @param owner Composition. @return Count from the last icon query; zero after mutation. */
uint32_t gm_composition_icon_groups_count(const GmComposition *owner);
/** @param owner Composition. @return Borrowed 12-byte group rows; same lifetime as referenced_data. */
const GmCompositionGroup *gm_composition_icon_groups_data(const GmComposition *owner);
/** Apply the existing shared clip formula without touching query buffers or advancing clocks.
 * @param owner Composition. @param camera Live evaluated camera. @param terrain Borrowed terrain or NULL.
 * @return 0 success, -1 invalid camera/distances, leaving its old clip unchanged. Never allocates.
 * @remarks Call at selection start, prepare start, after surface binding and after height notifications.
 * These four boundaries remain distinct: camera evaluation can reset clip or raise its altitude.
 * Negative nonzero point/constant heights still require a near plane of 0.1. */
int gm_composition_clip(GmComposition *owner, GmCamera *camera, const GmTerrain *terrain);
/** @param owner Composition or NULL. Detach all borrowed owners without callbacks or allocation.
 * Retains the three output capacities for reuse, with all output counts reset to zero. */
void gm_composition_clear(GmComposition *owner);
/** @param owner Owned composition or NULL; never destroys borrowed resources. */
void gm_composition_destroy(GmComposition *owner);
/** Optional cumulative actual work, disabled initially.
 * @param enabled Enable without resetting totals, or zero to disable.
 * @return Borrowed double[7]: sourceVisits, layerVisits, shapeComparisons, clipCalls,
 * pointBoundsQueries, outputIds, allocations. Visits include registration lookups and query walks;
 * shapeComparisons count tested leader pairs, outputIds counts each emitted integer (three per icon row),
 * allocations counts successful owner/node/output allocations only. Getters themselves are not observed. */
const double *gm_composition_observe(int enabled);
/** @return Borrowed double[4]: owners, sources, layers, exclusiveBytes, always current.
 * Includes owner/settings, nodes and reserved output capacity. Excludes borrowed owners,
 * allocator-internal overhead and transient failed-registration peak; no extra allocator metadata is used. */
const double *gm_composition_memory(void);
#endif
