// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_HISTORY_H
#define GLOBE_MAP_HISTORY_H
#include "attributes.h"
#include <stdint.h>

#define GM_HISTORY_MAX_BYTES (64u * 1024u * 1024u)
#define GM_HISTORY_MAX_SUBJECTS 100000u

/** Unpublished builder, then immutable finite observation history after sealing. */
typedef struct GmHistory GmHistory;
/** Independently owned evaluated observations; no reference to their complete history. */
typedef struct GmHistoryFrame GmHistoryFrame;

/** Typed source-local identity. Text is borrowed from its enclosing history/frame. */
typedef struct {
    uint32_t type; /**< One numeric, two UTF-8 text; numeric zero has one identity. */
    uint32_t length; /**< UTF-8 byte length, zero for numeric IDs. Empty text IDs are valid. */
    double number; /**< Finite numeric ID; unused for text. */
    const unsigned char *text; /**< Exact UTF-8 text, not necessarily terminated. */
} GmHistoryId;

/** Original height provenance, independent of the normalized coordinate z. */
typedef struct {
    double value; /**< Original finite value, used only when value_present is nonzero. */
    uint32_t present; /**< Whether the original height object exists. */
    uint32_t value_present; /**< Whether the original height value exists, distinguishing missing from zero. */
    uint32_t unit; /**< Zero metres, one feet. */
    uint32_t reference; /**< Nonzero reference token registered in the destination factory's scene context. */
    uint32_t placement; /**< Zero absolute, one terrain clamp, two terrain-relative. */
} GmHistoryHeight;

/** Source temporal meaning; omitted metadata remains distinguishable from defaults. */
typedef struct {
    double issued_time; /**< Integer UTC milliseconds, used only when issued_present is nonzero. */
    uint32_t present; /**< Whether the source supplied temporal metadata. */
    uint32_t kind; /**< Zero sample, one isolated instant, two explicitly bounded interval. */
    uint32_t end_inclusive; /**< Whether an explicit validity end belongs to its observation. */
    uint32_t interpolation; /**< Zero application, one geographic-axis linear, two step, three discrete. */
    uint32_t time_basis; /**< Zero source, one constant, two arrival, three timeless. */
    uint32_t issued_present; /**< Whether an explicit source publication time exists. */
} GmHistoryMetadata;

/** One selected observation. All pointers remain valid until its frame is destroyed. */
typedef struct {
    GmHistoryId id; /**< Original identity; frame-owned text bytes. */
    double position[3]; /**< Evaluated longitude, latitude and normalized z. */
    GmHistoryHeight height; /**< Evaluated original height with its unchanged interpretation. */
    GmHistoryMetadata metadata; /**< Earlier observation's original time semantics. */
    double observed_time; /**< Selected record UTC milliseconds; unused for timeless observations. */
    double interpolation_start, interpolation_end; /**< Endpoint instants when interpolated is nonzero. */
    uint32_t lifetime; /**< One-based recorded existence interval, independent of maximum-age filtering. */
    uint32_t timeless; /**< Nonzero for an independently visible, explicitly timeless observation. */
    uint32_t interpolated; /**< Nonzero only when a compatible coordinate interval was evaluated. */
    GmAttributes *attributes; /**< Retained immutable scalar attributes, or NULL when empty. */
} GmHistoryPoint;

/* Initial bulk input: an eight-byte header {uint32 count, uint32 reserved=0},
 * followed by count variable-length records. Every record is eight-byte aligned:
 *  0 u32 size, 4 u32 operation (0 sample, 1 delete), 8 u32 ID type,
 * 12 u32 ID text length, 16 f64 numeric ID, 24 f64 time, 32 f64 end,
 * 40 f64 issued, 48/56/64 f64 longitude/latitude/z, 72 f64 original height,
 * 80 u32 segment token (0 null), 84 u32 flags, 88 u32 height reference token,
 * 92 u32 height unit, 96 u32 height placement, 100 u32 metadata kind,
 * 104 u32 metadata interpolation, 108 u32 metadata time basis,
 * 112 u32 packed-attribute byte count, 116 u32 reserved=0.
 * Flags: bit 0 end present, 1 issued present, 2 height object present,
 * 3 original height value present, 4 metadata present, 5 timeless,
 * 6 inclusive end. UTF-8 ID bytes follow the 120-byte prefix, padded to eight
 * bytes, then the existing packed scalar attribute format (types 1..4 only).
 * Text/number segment identity is interned once by the input factory. Reference
 * tokens and their names belong to that factory's scene context. No JS numeric
 * history is retained after append succeeds. */
#define GM_HISTORY_INPUT_HEADER 8u
#define GM_HISTORY_INPUT_RECORD 120u
#define GM_HISTORY_FRAME_RECORD 144u
#define GM_HISTORY_FLAG_END 1u
#define GM_HISTORY_FLAG_ISSUED 2u
#define GM_HISTORY_FLAG_HEIGHT 4u
#define GM_HISTORY_FLAG_HEIGHT_VALUE 8u
#define GM_HISTORY_FLAG_METADATA 16u
#define GM_HISTORY_FLAG_TIMELESS 32u
#define GM_HISTORY_FLAG_END_INCLUSIVE 64u

/** @return Empty unpublished builder, or NULL on allocation failure. */
GmHistory *gm_history_create(void);
/** @param history Owner. @param bytes Required input/query capacity, at most the owner limit.
 * @return Reusable borrowed buffer, or NULL preserving the previous allocation.
 * @remarks Any allocation may grow Wasm memory; recreate borrowed JS views. */
void *gm_history_reserve(GmHistory *history, uint32_t bytes);
/** Append one completely validated initial-input batch without publishing it.
 * @param history Unsealed builder. @param bytes Used input bytes.
 * @return Zero success, one allocation/capacity failure, negative failing record index minus one.
 * @remarks Failure preserves accepted builder records. The input can be reused
 * immediately. Every subject keeps its first input order across batches. */
int gm_history_append(GmHistory *history, uint32_t bytes);
/** Sort, resolve publication precedence and validate complete lifetime coverage.
 * @param history Unpublished builder. @return Zero success, one allocation/capacity
 * failure, negative failing original record index minus one.
 * @remarks Failure leaves the builder unsealed and safely destroyable. Repeated
 * sealing of an already sealed history succeeds without rebuilding its index. */
int gm_history_seal(GmHistory *history);
/** Read the diagnostic for the most recent append or seal without changing accepted data.
 * @param history Owner, or NULL.
 * @return Zero for success/allocation failure/no owner, one for invalid fields,
 * two for mixing timed and timeless records of one ID, three for overlapping validity.
 * @remarks Append and seal reset the diagnostic before attempting work. The negative
 * operation result still identifies the failing original row or append-batch row. */
uint32_t gm_history_error(const GmHistory *history);
/** Configure an unpublished, sealed slice once, before any display evaluates it.
 * @param history Private slice, owned by the timeline adapter.
 * @param start First instant with complete membership.
 * @param end Last instant with complete membership.
 * @param offsets Lifetimes omitted before each subject's first retained sample, in insertion order.
 * @param count Number of offsets, or zero to leave all lifetimes unchanged.
 * @return Nonzero on success. Invalid input leaves the history unchanged. */
int gm_history_window(GmHistory *history, double start, double end, const uint32_t *offsets, uint32_t count);
/** @param history Sealed owner.
 * @return Borrowed double[10]: input record count, conflict count, subject count,
 * has finite range, range start/end, has actual latest time, latest time,
 * retained history bytes, reserved input bytes; NULL before successful seal. */
const double *gm_history_info(const GmHistory *history);
/** @param history Sealed owner. @param id Valid typed identity.
 * @return Nonzero if any accepted input record names this identity. */
int gm_history_has_id(const GmHistory *history, const GmHistoryId *id);
/** @param history Sealed owner. @param count Receives the number of unique times.
 * @return Borrowed sorted unique observation/deletion times, excluding implicit ends. */
const double *gm_history_times(const GmHistory *history, uint32_t *count);
/** Flat ABI identity lookup; arguments describe the same identity as GmHistoryId.
 * @param history Sealed owner. @param type Identity type. @param number Numeric identity.
 * @param text UTF-8 text bytes. @param length Text byte count. @return Membership. */
int gm_history_contains(const GmHistory *history, uint32_t type, double number,
    const unsigned char *text, uint32_t length);
/** @param history Sealed owner. @return Unique observation/deletion time count. */
uint32_t gm_history_times_count(const GmHistory *history);
/** @param history Sealed owner. @return Borrowed sorted record times, or NULL when empty. */
const double *gm_history_times_pointer(const GmHistory *history);
/** Find one strictly preceding or following record time without enumeration or allocation.
 * @param history Sealed owner.
 * @param time Finite UTC milliseconds in the Date range; fractional boundaries are allowed.
 * @param direction Minus one selects the greatest time below the boundary; one selects
 * the least time above it. Equal times are excluded.
 * @return Borrowed double[2]: presence and time (positive zero when absent), or NULL
 * for invalid input or an unsealed owner. Present values retain the existing time column's zero sign.
 * @remarks Observation and deletion times are candidates; implicit validity ends are not.
 * The result belongs to this history and must be consumed before its next adjacent query
 * or destruction. Other histories do not invalidate it. Query work counts binary-search comparisons. */
const double *gm_history_adjacent(GmHistory *history, double time, int direction);
/** Purely evaluate a finite history into a separately owned selected frame.
 * @param history Sealed owner. @param time Integer UTC milliseconds in the Date range.
 * @param max_age Nonnegative safe integer, or -1 for unlimited age.
 * @param max_gap Nonnegative safe integer enables application great-circle interpolation;
 * -1 holds application-directed positions. Source-declared linear movement is independent.
 * @param result Receives an owned frame only on success; otherwise remains unchanged.
 * @return Zero success, one allocation/capacity failure, negative invalid settings.
 * @remarks The frame copies selected numeric state and ID text, retaining only
 * selected immutable attributes. Destroying history cannot invalidate this frame. */
int gm_history_evaluate(const GmHistory *history, double time, double max_age,
    double max_gap, GmHistoryFrame **result);
/** @param frame Evaluated owner. @param count Receives its point count.
 * @return Borrowed selected points in timeless-first, then first-subject input order. */
const GmHistoryPoint *gm_history_frame_points(const GmHistoryFrame *frame, uint32_t *count);
/** @param frame Evaluated owner.
 * @return Borrowed double[6]: selected time, status (0 ready, 1 empty, 2 outside),
 * point count, expired count, retained bytes, reserved query bytes. */
const double *gm_history_frame_info(const GmHistoryFrame *frame);
/** @param frame Evaluated owner. @param id Requested typed identity.
 * @return Borrowed selected observation, or NULL without evaluating any other subject. */
const GmHistoryPoint *gm_history_frame_find(const GmHistoryFrame *frame, const GmHistoryId *id);
/** Materialize an explicitly requested slice only; playback must use native points directly.
 * @param frame Evaluated owner. @param first First selected index. @param count Requested count.
 * @return Borrowed output or NULL for invalid range/allocation failure.
 * @remarks Header is {uint32 count, uint32 totalBytes}. Each record uses the input
 * 120-byte prefix with operation zero, selected observation time, unused end/segment
 * zero, followed by uint32 lifetime/interpolated and double span start/end at offsets
 * 120/124/128/136. ID bytes and attributes follow the 144-byte prefix. The returned
 * buffer is invalidated by another read/query or frame destruction. */
const unsigned char *gm_history_frame_read(GmHistoryFrame *frame, uint32_t first, uint32_t count);
/** Materialize one selected identity without enumerating any other point.
 * @param frame Evaluated owner. @param type ID type. @param number Numeric ID.
 * @param text UTF-8 text ID. @param length Text byte count.
 * @return The same wire format as frame_read, containing zero or one point; NULL on failure. */
const unsigned char *gm_history_frame_query(GmHistoryFrame *frame, uint32_t type,
    double number, const unsigned char *text, uint32_t length);
/** Enable optional cumulative work counters, initially disabled.
 * @param enabled Nonzero enables work counting without resetting totals.
 * @return Borrowed double[4]: evaluated IDs, binary-search comparisons,
 * interpolated IDs, selected point copies into independent frames. */
const double *gm_history_observe(int enabled);
/** @return Borrowed double[6] current counts: histories, exclusive history bytes,
 * frames, exclusive frame bytes, history attribute-reference bytes, frame
 * attribute-reference bytes. Exclusive bytes include reserved transport buffers.
 * @remarks Memory accounting is always current. Attributes may be shared between
 * owners; the final two values describe logical references and must not be added
 * together as physical memory. Allocator metadata and Wasm page capacity are excluded. */
const double *gm_history_memory(void);
/** @param frame Owned selected frame or NULL. Releases only its own selected state. */
void gm_history_frame_destroy(GmHistoryFrame *frame);
/** @param history Owned history or NULL; selected frames remain valid. */
void gm_history_destroy(GmHistory *history);

#endif
