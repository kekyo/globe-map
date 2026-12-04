// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ALLOCATION_OBSERVATION_H
#define GLOBE_MAP_ALLOCATION_OBSERVATION_H
#include <stddef.h>
#include <stdint.h>

/** Ownership groups included in the allocation ledger. */
enum {
    GM_ALLOCATION_STORE = 0, /**< Live store/base owners, observations, keys, selections and admission scratch. */
    GM_ALLOCATION_LOG = 1, /**< Retained receipt logs and reconstruction storage. */
    GM_ALLOCATION_HISTORY = 2, /**< Live history, shared budgets and transaction/evaluation scratch. */
    GM_ALLOCATION_SNAPSHOT = 3, /**< Shared snapshot nodes and preparation scratch. */
    GM_ALLOCATION_TIMES = 4, /**< Native-time indexes and pending edits. */
    GM_ALLOCATION_COVERAGE = 5, /**< Adopted coverage indexes and pending edits. */
    GM_ALLOCATION_EVALUATION = 6, /**< Independent evaluation results and output buffers. */
    GM_ALLOCATION_PROJECTION = 7, /**< Projection rows, indexes, preparations and input/output buffers. */
    GM_ALLOCATION_ATTRIBUTES = 8, /**< All immutable and mutable attribute owners. */
    GM_ALLOCATION_MODULES = 9 /**< Number of included ownership groups. */
};

/** Record bytes after a successful allocation, without allocating storage.
 * @param module One GM_ALLOCATION_* ownership group; invalid groups are ignored.
 * @param bytes Successfully requested bytes, including any module-private header.
 * @remarks Notify each physical allocation once, not each shared reference.
 * This ledger observes allocations; it neither performs nor replaces them. */
void gm_allocation_add(uint32_t module, size_t bytes);
/** Record bytes when their allocation is released, without freeing storage.
 * @param module Original ownership group; invalid groups are ignored.
 * @param bytes Bytes previously added to this group and not yet removed.
 * @remarks Callers must balance successful allocation notifications. A successful
 * realloc reports only its capacity difference; failure reports no change. */
void gm_allocation_remove(uint32_t module, size_t bytes);
/** Enable or disable peak observation and read the current ledger.
 * @param enabled Nonzero enables peak observation, initially disabled.
 * @return Borrowed double[20]: total current bytes, simultaneous total peak bytes,
 * followed by current/peak pairs in GM_ALLOCATION_* order.
 * @remarks Current values are updated while enabled or disabled. A disabled-to-enabled transition starts
 * a new interval with every peak equal to its current value; repeated enable calls
 * preserve peaks. Disabled observation preserves earlier peaks. The total peak is
 * measured at allocation events, not calculated by adding the module peaks.
 * Only the nine listed groups are covered. Allocator-private overhead, realloc's
 * internal copy overlap, Wasm capacity, and allocations outside these groups are
 * excluded. Reading/toggling observation performs no allocation. */
const double *gm_allocation_observe(int enabled);
/** Start a new peak interval at the current ownership without changing observation.
 * @remarks All peaks become their corresponding current values. No work counter,
 * ownership, allocation, or recording mode changes. */
void gm_allocation_reset_peaks(void);

#endif
