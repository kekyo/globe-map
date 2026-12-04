// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ATTRIBUTES_H
#define GLOBE_MAP_ATTRIBUTES_H
#include <stddef.h>
#include <stdint.h>

/** Packed attributes with an index of only the currently moving numeric keys. */
typedef struct GmAttributes GmAttributes;
/** @param data Packed patch. @param length Bytes. @return Nonzero if structurally valid. */
int gm_attributes_validate(const unsigned char *data, uint32_t length);
/** Copy a complete scalar snapshot into a compact immutable owner.
 * @param data Packed attributes of types 1..4 only; NULL is allowed for an empty snapshot.
 * @param length Packed bytes. @param result Receives the new owner, or NULL for empty attributes.
 * @return One success, zero allocation failure, minus one invalid input. Failure leaves result unchanged.
 * @remarks No moving-index array or interpolation records are retained. */
int gm_attributes_static(const unsigned char *data, uint32_t length, GmAttributes **result);
/** Retain immutable attributes across histories, selected frames and drawing sources.
 * @param attributes Static owner, or NULL. @return One success, zero for mutable owners or reference overflow. */
int gm_attributes_retain(GmAttributes *attributes);
/** @param attributes Owner or NULL. @return Owned descriptor and array bytes, excluding allocator overhead. */
size_t gm_attributes_bytes(const GmAttributes *attributes);
/** @return Borrowed double[2]: allocated attribute owners and exclusive bytes.
 * @remarks Counts descriptors and successfully allocated data/active arrays,
 * including unfinished patches. Always current; retaining shared immutable
 * attributes does not allocate or increase either count. The final release
 * removes their ownership. Allocator overhead and Wasm capacity are excluded. */
const double *gm_attributes_memory(void);
/** Construct a transaction copy without modifying the previous owner.
 * @param previous Existing data, or NULL. @param data Packed patch. @param length Bytes.
 * @param time Command time. @param initial_feature Whether every supplied entry must have an initial value.
 * @param result Receives owned data on success.
 * @return One on success, zero allocation failure, minus one invalid derived state. */
int gm_attributes_patch(const GmAttributes *previous, const unsigned char *data, uint32_t length, double time, int initial_feature, GmAttributes **result);
/** @param a First state or NULL. @param b Second state or NULL.
 * @param numeric Compare interpolation states rather than effective attribute values.
 * @return Nonzero when the selected state is equal, independent of key order. */
int gm_attributes_equal(const GmAttributes *a, const GmAttributes *b, int numeric);
/** Compare a complete scalar snapshot with current input targets and emit a minimal packed patch.
 * @param current Mutable/static owner, or NULL for no existing attributes.
 * @param snapshot Immutable scalar owner, or NULL for a complete empty snapshot. Mutable owners are invalid.
 * @param out Independent writable storage, disjoint from both owners; NULL only measures the required size.
 * @param capacity Available output bytes. Insufficient capacity leaves every output byte unchanged.
 * @param comparisons Optional output count, reset for each call: one per candidate-key comparison and one
 * per matched-key value comparison, including the second pass when writing. Counts saturate at UINT32_MAX.
 * @return Required bytes, zero for no changes, or UINT32_MAX for an invalid snapshot or size overflow.
 * @remarks No allocation or owner mutation occurs. Numeric values compare against GmValue.target,
 * with positive and negative zero equal. Only changed scalar values and missing-key removals are emitted,
 * preserving existing interpolation settings when the patch is applied. Failure writes no output. */
uint32_t gm_attributes_difference(const GmAttributes *current, const GmAttributes *snapshot,
    unsigned char *out, uint32_t capacity, uint32_t *comparisons);
/** @param attributes Owner or NULL. @param time Frame time.
 * @return Bit zero effective values changed, bit one interpolation states changed. */
int gm_attributes_tick(GmAttributes *attributes, double time);
/** @param attributes Owner or NULL. @return Nonzero while a numeric attribute moves. */
int gm_attributes_moving(const GmAttributes *attributes);
/** @param attributes Owner or NULL. @param out Output buffer, or NULL to measure.
 * @param time Query time. @param explicit_time Pure evaluation when nonzero.
 * @param numeric Write named VALUE_SIZE states instead of plain attributes.
 * @return Written or required bytes. */
uint32_t gm_attributes_write(const GmAttributes *attributes, unsigned char *out, double time, int explicit_time, int numeric);
/** Release one owned reference. @param attributes Owner; NULL is harmless. */
void gm_attributes_destroy(GmAttributes *attributes);
#endif
