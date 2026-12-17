// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_STATE_H
#define GLOBE_MAP_STATE_H
#include "points.h"
#include "motion.h"
#include "clock.h"
#include "history.h"
#include "interpolation.h"

/** Owns public IDs, attributes, reusable transport buffers and spatial points. */
typedef struct GmState GmState;
/** Borrowed native comparison view, including an accepted deferred command. */
typedef struct {
    double targets[3]; /**< Input targets, independent of current or predicted endpoints. */
    const GmAttributes *attributes; /**< Borrowed effective attribute owner; do not retain across source mutations. */
    GmPointPlacement placement; /**< Effective drawing interpretation. */
    uint32_t generation; /**< Live identity generation. */
} GmStateTarget;
/** Read one native target without serializing a public point snapshot.
 * @param state Source. @param id Valid typed identity. @param result Receives a copied view only when found.
 * @return One found, zero absent. No allocation or evaluation occurs. */
int gm_state_target(GmState *state, const GmHistoryId *id, GmStateTarget *result);
/** Preview a complete generated command, discarding every temporary attribute owner.
 * @param state Source. @param bytes Input size. @param operation Expected command kind.
 * @return Same validation status as apply, without changing accepted values, revisions or clocks. */
int gm_state_validate(GmState *state, uint32_t bytes, uint32_t operation);
/** Interpret recorded height provenance using the same policy as finite histories.
 * @param point Borrowed observation. @param flags Height policy bits 0..3.
 * @param mode Source -1, absolute 0, clamp 1, relative 2. @param unit Source -1, metres 0, feet 1.
 * @param reference Override token, zero preserves source. @param correction Explicit model token.
 * @param z Receives metre coordinate. @param placement Receives drawing interpretation.
 * @return Nonzero for valid finite derived coordinates and interpretation. */
int gm_state_interpret_height(const GmHistoryPoint *point, uint32_t flags, int mode, int unit,
    uint32_t reference, uint32_t correction, double *z, GmPointPlacement *placement);
/** Source-owned binding of public IDs to stable integer handles and generations. */
typedef struct GmCoordinateBatch GmCoordinateBatch;
/** Bind distinct existing IDs without returning point state to the caller.
 * @param state Source. @param bytes Complete QUERY in the source input buffer.
 * @return Owned binding, also released when its source is destroyed; NULL for
 * invalid, missing or duplicate IDs, or allocation failure. Empty bindings are valid. */
GmCoordinateBatch *gm_state_batch_create(GmState *state, uint32_t bytes);
/** Reserve a batch-owned input region without changing accepted point state.
 * @param batch Live binding. @param bytes Required bytes, at most INT32_MAX.
 * @return Borrowed reusable input or NULL on failure; previous allocation is retained.
 * @remarks Growth can invalidate all JS views. Save aliased input before growing
 * this buffer; reacquire views after any call which may grow Wasm memory. */
void *gm_state_batch_reserve(GmCoordinateBatch *batch, uint32_t bytes);
/** Replace all three common configuration policies atomically.
 * @param batch Binding with three generated ITEM_SIZE records in its input.
 * Flags zero retain each point's settings; SET/CLEAR apply only to updated axes.
 * HAS_VALUE is forbidden. @return Zero success, negative invalid input.
 * @remarks This changes the binding only, never its points or their clock. */
int gm_state_batch_configure(GmCoordinateBatch *batch);
/** Validate and accept a compact coordinate command as one transaction.
 * @param batch Binding. @param count Number of selected entries.
 * @param axes Bit zero longitude, bit one latitude, bit two height; nonzero.
 * @param sparse Zero uses every bound ID in order and requires the bound count;
 * one prefixes the input with count uint32 binding indices, padded to eight bytes.
 * Selected Float64 coordinate planes follow in axis order, each count items.
 * Repeated sparse indices are processed in order. @param time Common monotonic time.
 * @param flags Bit zero skips target-equal axes, including their configuration;
 * bit one requires empty effective attributes, including pending changes.
 * @return Zero accepted, one allocation failure, two stale identity/attribute
 * precondition, negative invalid input. Every failure preserves points, pending
 * commands and the accepted clock. An empty or entirely skipped batch does not
 * advance time. gm_state_changes reports whether any command was applied.
 * @remarks The input is consumed synchronously. Publication defers owned numeric
 * state until the next frame. Attributes and placement are retained. */
int gm_state_batch_apply(GmCoordinateBatch *batch, uint32_t count, uint32_t axes,
    uint32_t sparse, double time, uint32_t flags);
/** @param batch Owned binding or NULL; source must still be alive. */
void gm_state_batch_destroy(GmCoordinateBatch *batch);
/** Embedded dependent registration. Source and registration must outlive its binding. */
typedef struct GmStateDependent {
    struct GmStateDependent *next; /**< Intrusive dependent list. */
    void *owner; /**< Callback receiver. */
    void (*remove)(void *owner, uint32_t handle); /**< Releases a removed feature before handle reuse. */
} GmStateDependent;
/** @param state Source. @param dependent Registration. @param owner Receiver. @param remove Removal callback. */
void gm_state_attach(GmState *state, GmStateDependent *dependent, void *owner, void (*remove)(void *, uint32_t));
/** @param state Source. @param dependent Previously attached registration. */
void gm_state_detach(GmState *state, GmStateDependent *dependent);
/** Resolve a validated packed QUERY without expanding geographic or attribute state.
 * @param state Source. @param bytes Query input length. @param count Expected ID count.
 * @return Borrowed handles, UINT32_MAX for missing IDs, or NULL for invalid input. */
const uint32_t *gm_state_resolve(GmState *state, uint32_t bytes, uint32_t count);
/** @param state Source. @param handle Slot. @return Live generation, or zero for a missing slot. */
uint32_t gm_state_generation(GmState *state, uint32_t handle);
/** @return Independent owned state, or NULL on allocation failure. */
GmState *gm_state_create(void);
/** @param state Live feature store. @return Last insertion generation at draw time. */
uint32_t gm_state_symbol_epoch(const GmState *state);
/** @param state Live store. @param handle Rendered slot. @param epoch Last insertion at draw time.
 * @return Borrowed numeric identity, UTF-8 address and length (-1 for a number), or NULL after slot reuse.
 * Copy before the next mutation or lookup. */
const double *gm_state_symbol_id(GmState *state, uint32_t handle, uint32_t epoch);
/** Bind an empty source to the map's clock before any commands or subscriptions.
 * @param state New owner. @param clock Borrowed clock, which must outlive the owner.
 * @return Nonzero on success; an existing binding or populated source is rejected. */
int gm_state_bind_clock(GmState *state, GmClock *clock);
/** @param state Owner. @return Borrowed last scene result flags. */
const int *gm_state_result(GmState *state);
/** @param state Owner or NULL. Frees transport buffers, IDs, attributes and points. */
void gm_state_destroy(GmState *state);
/** @param state Owner. @param kind Input 0 or output 1. @param bytes Required byte capacity.
 * @return Borrowed buffer, reusable until growth or destroy; NULL on failure.
 * Reacquire all JS memory views after this call, including buffers owned by other layers. */
void *gm_state_reserve(GmState *state, uint32_t kind, uint32_t bytes);
/** Validate an entire packed batch synchronously; numerical updates during publication are deferred.
 * @param state Owner. @param bytes Used input bytes including header.
 * @return 0 success, negative failing record index minus one (no mutation), 1 allocation failure
 * without publication, or 2 for generation exhaustion without mutation.
 * Input is reusable after return. */
int gm_state_apply(GmState *state, uint32_t bytes);
/** Apply numeric longitude updates from two double planes in the reserved state input.
 * @param state Feature owner. @param count Number of numeric IDs followed by as many longitudes.
 * @param time Shared update timestamp. @return Zero on success, one on allocation failure,
 * a negative one-based row on invalid input, or three for ordered duplicate-ID record replay.
 * Errors and replay leave published positions and accepted time untouched. */
int gm_state_apply_longitudes(GmState *state, uint32_t count, double time);
/** @param state Owner. @return Nonzero when the last accepted replacement or compact batch applied a change. */
int gm_state_changes(GmState *state);
/** Apply a native selected history frame directly, without transport re-encoding.
 * @param state Destination source. @param frame Borrowed complete selection.
 * @param previous Borrowed preceding selection, or NULL; matching IDs whose
 * recorded lifetimes differ receive new source generations.
 * @param flags Bit zero supplies a height policy, one flattens absolute heights,
 * two flattens relative heights, three selects missing-height zero, four resets
 * every matching generation. Without a policy, missing heights use default zero;
 * an observation without height provenance retains its raw z.
 * @param placement -1 preserves source placement, otherwise 0 absolute/1 clamp/2 relative.
 * @param unit -1 preserves source units, otherwise 0 metres/1 feet.
 * @param reference Zero preserves the original reference; UINT32_MAX means unknown.
 * @param correction Explicit correction token, or zero.
 * @return Zero accepted, one allocation/attribute-retain failure, two generation
 * exhaustion, or a negative invalid record index minus one. Every failure leaves
 * accepted points, pending commands, changes and the display clock unchanged.
 * @remarks Successful snapshots apply immediately even during publication and
 * discard this source's pending updates only after complete admission. UTC never
 * enters the display clock. The frame remains immutable and independently owned. */
int gm_state_history(GmState *state, const GmHistoryFrame *frame,
    const GmHistoryFrame *previous, uint32_t flags, int placement, int unit,
    uint32_t reference, uint32_t correction);
/** @param state Owner. @param bytes Used query input bytes. @param time Explicit evaluation time.
 * @param explicit_time Whether time is specified. Does not advance the render snapshot.
 * @return Required output bytes, or zero for invalid input. If capacity is insufficient, no output
 * is consumed; reserve and repeat the query. Output lasts until the next output operation. */
uint32_t gm_state_query(GmState *state, uint32_t bytes, double time, int explicit_time);
/** Query the latest derived heights without changing raw interpolation or observation time.
 * @param state Owner. @param bytes Serialized query identities.
 * @return Required output bytes, or zero for invalid identities/input. */
uint32_t gm_state_query_height(GmState *state, uint32_t bytes);
/** @param state Source identity owner. @param bytes Packed ID query. @param view Borrowed view heights.
 * @return Required/written result bytes, or zero on rejection. */
uint32_t gm_state_query_view_height(GmState *state, uint32_t bytes, GmPoints *view);
/** @param state Source. @param bytes One packed ID. @param fields Selected fields.
 * @param view Drawing heights borrowed until unsubscribe. @return Token, or zero on rejection. */
uint32_t gm_state_subscribe_view(GmState *state, uint32_t bytes, uint32_t fields, GmPoints *view);
/** Preflight a complete observation publication without consuming revisions.
 * @param state Owner. @return Output bytes for every subscription, or zero on overflow.
 * @remarks Reserving this size before a height-scene commit makes its later drain allocation-free. */
uint32_t gm_state_observation_size(GmState *state);
/** @param state Owner. @return Active feature count. */
uint32_t gm_state_count(GmState *state);
/** @param state Owner. @return Borrowed spatial storage; lifetime is bounded by state. */
GmPoints *gm_state_points(GmState *state);
/** Benchmark-only trajectory constructor; it does not change the public interpolation contract.
 * @param state Owner. @param bytes Complete target update records. @param period Cycle frames.
 * @return Owned trajectory, or NULL for invalid input/allocation failure. */
GmMotion *gm_state_motion(GmState *state, uint32_t bytes, uint32_t period);
/** Advance active transitions only; the spatial coordinates and queried snapshot share this time.
 * @param state Owner. @param time Monotonic milliseconds. @return 1 while moving, 0 stopped,
 * -1 invalid time, -2 allocation failure requiring owner destruction. */
int gm_state_tick(GmState *state, double time);
/** Register one packed query, owned until unsubscribe/destroy.
 * @param state Owner. @param bytes Query input size. @param fields Generated field mask.
 * @return Nonzero registration token; zero means invalid input or allocation failure. */
uint32_t gm_state_subscribe(GmState *state, uint32_t bytes, uint32_t fields);
/** @param state Owner. @param token Registration to release; unknown tokens have no effect. */
void gm_state_unsubscribe(GmState *state, uint32_t token);
/** Atomically acknowledge and output only changed selected fields.
 * @param state Owner. @return Required bytes. Insufficient capacity consumes no notifications;
 * reserve output and retry. Zero reports an output-size overflow. */
uint32_t gm_state_drain(GmState *state);
#endif
