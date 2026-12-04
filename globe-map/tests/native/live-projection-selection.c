/* Reuse complete history admissions and their allocation-failure fixtures. */
#include "allocation-observation.h"
#define u32 attributes_u32
#define f64 attributes_f64
#define aligned attributes_aligned
#define main history_evaluation_driver_main
#include "live-history-evaluation.c"
#undef main
#undef u32
#undef f64
#undef aligned

static void *projection_realloc(void *pointer, size_t bytes) {
    if (fail_at && ++allocation_index == fail_at) return NULL;
    return realloc(pointer, bytes);
}
#define malloc test_malloc
#define calloc test_calloc
#define realloc projection_realloc
#include "points.c"
#include "state.c"
#define equal_id projection_equal_id
#include "../../native/live-projection.c"
#undef equal_id
#undef malloc
#undef calloc
#undef realloc

static void configurations(GmLiveProjection *projection) {
    unsigned char *input = gm_live_projection_reserve(projection, 3 * GM_ITEM_SIZE); assert(input);
    memset(input, 0, 3 * GM_ITEM_SIZE);
    for (unsigned axis = 0; axis < 3; ++axis) {
        unsigned char *item = input + axis * GM_ITEM_SIZE;
        driver_u32(item, GM_ITEM_SET); driver_u32(item + GM_ITEM_MODE, 1);
        driver_f64(item + GM_ITEM_DURATION, 1000);
    }
}
static GmLivePreparation *latest_prepare(GmLiveHistory *history, GmLiveProjection *projection, int full, int immediate) {
    GmLiveSelection *selection = gm_live_history_select(history, -1, 1, full); assert(selection);
    configurations(projection);
    GmLivePreparation *prepared = gm_live_projection_prepare_selection(projection, selection, 100,
        0, -1, -1, 0, 0, full, immediate);
    gm_live_selection_destroy(selection);
    return prepared;
}
static GmLiveEvaluationRow selected_row(GmLiveProjection *projection, double id) {
    GmHistoryId key = {1, 0, id, NULL};
    GmLiveEvaluationRow result;
    assert(gm_live_projection_selected(projection, &key, &result));
    return result;
}
static int selected_has(GmLiveProjection *projection, double id) {
    GmHistoryId key = {1, 0, id, NULL};
    GmLiveEvaluationRow result;
    return gm_live_projection_selected(projection, &key, &result);
}
static GmStateTarget target(GmState *state, double id) {
    GmHistoryId key = {1, 0, id, NULL}; GmStateTarget result;
    assert(gm_state_target(state, &key, &result)); return result;
}
static void complete(GmLivePreparation *prepared, int immediate, int commit) {
    assert(prepared);
    if (immediate) assert(!gm_live_projection_apply(prepared, GM_REPLACE));
    else {
        assert(!gm_live_projection_apply(prepared, GM_REMOVE));
        assert(!gm_live_projection_apply(prepared, GM_ADD));
        assert(!gm_live_projection_apply(prepared, GM_UPDATE));
    }
    if (commit) assert(!gm_live_projection_commit_selected(prepared));
    gm_live_projection_discard(prepared);
}
static void direct_latest(void) {
    GmLiveHistory *history = owner(0, 0);
    Sample values[] = {{.id=1,.x=5,.observed=20,.flags=2},{.id=2,.x=10}};
    accept(history, 100, 100, 0, values, 2);
    GmState *state = gm_state_create(); assert(state);
    GmLiveProjection *projection = gm_live_projection_create(state); assert(projection);
    double store_work[8], evaluation_work[6];
    memcpy(store_work, gm_live_store_observe(1), sizeof(store_work));
    memcpy(evaluation_work, gm_live_evaluation_observe(1), sizeof(evaluation_work));
    GmLivePreparation *prepared = latest_prepare(history, projection, 1, 1); assert(prepared);
    close_owner(history);
    assert(state->count == 0 && !selected_has(projection, 1));
    assert(gm_live_projection_commit_selected(prepared) < 0);
    assert(!gm_live_projection_apply(prepared, GM_REPLACE));
    assert(state->count == 2 && target(state, 1).targets[0] == 5);
    assert(!selected_has(projection, 1));
    fail_at = 1; allocation_index = 0;
    assert(!gm_live_projection_commit_selected(prepared));
    assert(!allocation_index); fail_at = 0;
    GmLiveEvaluationRow value = selected_row(projection, 1);
    assert(value.position[0] == 5 && value.observed == 20 && value.has_observed);
    assert(value.received == 100 && value.age_basis == 20 && value.lifetime == 1);
    assert(value.sequence == 1 && value.generation == 1 && value.continuity == 1 && !value.interpolated);
    assert(gm_live_projection_commit_selected(prepared) < 0);
    assert(gm_live_store_observe(0)[7] == store_work[7]);
    assert(gm_live_evaluation_observe(0)[4] == evaluation_work[4]);
    gm_live_projection_discard(prepared);
    assert(selected_row(projection, 2).position[0] == 10);
    gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
static void direct_changes(void) {
    GmLiveHistory *history = owner(0, 0);
    Sample initial[] = {{.id=1},{.id=2,.x=2}};
    accept(history, 0, 0, 0, initial, 2);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    complete(latest_prepare(history, projection, 1, 1), 1, 1);
    Sample changes[] = {{.id=2,.operation=1},{.id=1,.x=20},{.id=3,.x=30}};
    accept(history, 10, 10, 1, changes, 3);
    GmLivePreparation *prepared = latest_prepare(history, projection, 0, 0); assert(prepared);
    assert(!gm_live_projection_apply(prepared, GM_REMOVE) && state->count == 1);
    assert(!gm_live_projection_apply(prepared, GM_ADD) && state->count == 2);
    assert(selected_has(projection, 2) && !selected_has(projection, 3));
    assert(!gm_live_projection_apply(prepared, GM_UPDATE));
    assert(target(state, 1).targets[0] == 20 && selected_row(projection, 1).position[0] == 0);
    assert(!gm_live_projection_commit_selected(prepared));
    assert(selected_row(projection, 1).position[0] == 20 && selected_row(projection, 3).position[0] == 30);
    assert(!selected_has(projection, 2));
    gm_live_projection_discard(prepared); close_owner(history);
    gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
static void expired_changes_capacity(void) {
    GmLiveHistory *history = owner(1, 0);
    Sample *values = calloc(GM_LIVE_MAX_SUBJECTS, sizeof(*values)); assert(values);
    for (uint32_t i = 0; i < GM_LIVE_MAX_SUBJECTS; ++i) values[i].id = i + 1;
    accept(history, 100, 100, 0, values, GM_LIVE_MAX_SUBJECTS); free(values);
    /* The old snapshot replaces arrival membership, while event selection still
     * shows all original IDs. No private view or selection state is fabricated. */
    accept(history, 101, 0, 0, NULL, 0);
    GmState *state = gm_state_create(); assert(state);
    GmLiveProjection *projection = gm_live_projection_create(state); assert(projection);
    GmLiveSelection *selection = gm_live_history_select(history, 0, 1, 0); assert(selection);
    assert(gm_live_selection_info(selection)[5] == 1);
    assert(gm_live_selection_count(selection) == GM_LIVE_MAX_SUBJECTS);
    configurations(projection);
    complete(gm_live_projection_prepare_selection(projection, selection, 100,
        0, -1, -1, 0, 0, 1, 1), 1, 1);
    gm_live_selection_destroy(selection);

    Sample removed = {.id=1,.event=101,.flags=1,.operation=1};
    accept(history, 102, 101, 1, &removed, 1);
    /* At event 1102 the deletion at 101 leaves retained membership, and the
     * original visible points all expire. Dirty membership remains just 2 IDs. */
    Sample added = {.id=GM_LIVE_MAX_SUBJECTS + 1,.x=42,.event=1102,.flags=1};
    accept(history, 1102, 1102, 1, &added, 1);
    selection = gm_live_history_select(history, 0, 1, 0); assert(selection);
    const double *info = gm_live_selection_info(selection);
    assert(info[5] == 0 && info[15] == 1);
    assert(gm_live_selection_count(selection) == GM_LIVE_MAX_SUBJECTS + 1);
    uint32_t removals = 0, additions = 0;
    for (uint32_t i = 0; i < gm_live_selection_count(selection); ++i) {
        GmLiveSelectionRow item; assert(gm_live_selection_row(selection, i, &item));
        if (item.state.observation) ++additions; else ++removals;
    }
    assert(removals == GM_LIVE_MAX_SUBJECTS && additions == 1);
    GmLivePreparation *prepared = gm_live_projection_prepare_selection(projection, selection, 200,
        0, -1, -1, 0, 0, 0, 0);
    assert(prepared && "expired removals must not count as retained projection points");
    gm_live_selection_destroy(selection);
    assert(!gm_live_projection_apply(prepared, GM_REMOVE));
    assert(state->count == 0 && gm_live_projection_info(prepared)[1] == GM_LIVE_MAX_SUBJECTS);
    assert(!gm_live_projection_apply(prepared, GM_ADD));
    assert(state->count == 1 && gm_live_projection_info(prepared)[2] == 1);
    assert(!gm_live_projection_apply(prepared, GM_UPDATE));
    assert(gm_live_projection_info(prepared)[3] == 0);
    assert(!gm_live_projection_commit_selected(prepared));
    gm_live_projection_discard(prepared);
    assert(state->count == 1 && target(state, added.id).targets[0] == 42);
    assert(!selected_has(projection, 1) && selected_has(projection, added.id));
    close_owner(history); gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
static void snapshot_replacement_capacity(void) {
    GmLiveHistory *history = owner(0, 0);
    Sample *values = calloc(GM_LIVE_MAX_SUBJECTS, sizeof(*values)); assert(values);
    for (uint32_t i = 0; i < GM_LIVE_MAX_SUBJECTS; ++i) values[i].id = i + 1;
    accept(history, 0, 0, 0, values, GM_LIVE_MAX_SUBJECTS);
    GmState *state = gm_state_create(); assert(state);
    GmLiveProjection *projection = gm_live_projection_create(state); assert(projection);
    complete(latest_prepare(history, projection, 1, 1), 1, 1);
    for (uint32_t i = 0; i < GM_LIVE_MAX_SUBJECTS; ++i) values[i].id += GM_LIVE_MAX_SUBJECTS;
    accept(history, 1, 1, 0, values, GM_LIVE_MAX_SUBJECTS); free(values);
    GmLiveSelection *selection = gm_live_history_select(history, -1, 1, 0); assert(selection);
    assert(gm_live_selection_info(selection)[5] == 1);
    assert(gm_live_selection_count(selection) == GM_LIVE_MAX_SUBJECTS);
    configurations(projection);
    GmLivePreparation *prepared = gm_live_projection_prepare_selection(projection, selection, 200,
        0, -1, -1, 0, 0, 1, 0); assert(prepared);
    gm_live_selection_destroy(selection);
    assert(!gm_live_projection_apply(prepared, GM_REMOVE));
    assert(state->count == 0 && gm_live_projection_info(prepared)[1] == GM_LIVE_MAX_SUBJECTS);
    assert(!gm_live_projection_apply(prepared, GM_ADD));
    assert(state->count == GM_LIVE_MAX_SUBJECTS && gm_live_projection_info(prepared)[2] == GM_LIVE_MAX_SUBJECTS);
    assert(!gm_live_projection_apply(prepared, GM_UPDATE));
    assert(gm_live_projection_info(prepared)[3] == 0);
    assert(!gm_live_projection_commit_selected(prepared)); gm_live_projection_discard(prepared);
    assert(!selected_has(projection, 1) && !selected_has(projection, GM_LIVE_MAX_SUBJECTS));
    assert(selected_has(projection, GM_LIVE_MAX_SUBJECTS + 1) && selected_has(projection, 2 * GM_LIVE_MAX_SUBJECTS));
    close_owner(history); gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
static void direct_evaluation(void) {
    GmLiveHistory *history = owner(1, 0); Sample value = {.id=1};
    accept(history, 0, 0, 0, &value, 1); value.x = 20; accept(history, 20, 20, 0, &value, 1);
    GmLiveEvaluation *evaluation = gm_live_history_evaluate(history, 10, -1, 1, 20); assert(evaluation);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    configurations(projection);
    GmLivePreparation *prepared = gm_live_projection_prepare_evaluation(projection, evaluation, 100, 0, -1, -1, 0, 0, 0);
    gm_live_evaluation_destroy(evaluation); close_owner(history);
    complete(prepared, 0, 1);
    GmLiveEvaluationRow value_row = selected_row(projection, 1);
    assert(fabs(value_row.position[0] - 10) < 1e-10 && value_row.interpolated);
    assert(value_row.interpolation_start == 0 && value_row.interpolation_end == 20);
    assert(fabs(target(state, 1).targets[0] - 10) < 1e-10);
    gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
static void interrupted_membership(void) {
    GmLiveHistory *history = owner(0, 0); Sample value = {.id=1,.x=1};
    accept(history, 0, 0, 0, &value, 1);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    complete(latest_prepare(history, projection, 1, 1), 1, 1);
    value.id = 2; value.x = 2; accept(history, 1, 1, 0, &value, 1);
    GmLivePreparation *interrupted = latest_prepare(history, projection, 1, 0); assert(interrupted);
    assert(!gm_live_projection_apply(interrupted, GM_REMOVE));
    assert(!gm_live_projection_apply(interrupted, GM_ADD));
    assert(state->count == 1 && target(state, 2).targets[0] == 2);
    assert(selected_has(projection, 1) && !selected_has(projection, 2));
    gm_live_projection_discard(interrupted);
    value.id = 3; value.x = 3; accept(history, 2, 2, 0, &value, 1);
    complete(latest_prepare(history, projection, 1, 0), 0, 1);
    assert(state->count == 1 && target(state, 3).targets[0] == 3);
    assert(!selected_has(projection, 1) && !selected_has(projection, 2) && selected_has(projection, 3));
    close_owner(history); gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
static void height_input(GmLiveHistory *history, double received, double x, double height, int feet) {
    unsigned char *input = gm_live_history_reserve(history, 208); assert(input); memset(input, 0, 208);
    driver_u32(input, 1); driver_u32(input + 8, 200); driver_u32(input + 16, 1);
    driver_f64(input + 24, received);
    unsigned char *sample = input + 56;
    driver_u32(sample, 152); driver_u32(sample + 8, 1); driver_f64(sample + 16, 1);
    driver_f64(sample + 56, x); driver_f64(sample + 72, feet ? height * 0.3048 : height);
    driver_f64(sample + 80, height); driver_u32(sample + 96, 16 | 32);
    driver_u32(sample + 108, 1); driver_u32(sample + 112, 1); driver_u32(sample + 116, (uint32_t)feet);
    sample[144] = 'h'; assert(!gm_live_history_accept(history, 208, 0));
}
static void uncommitted_meaning(void) {
    GmLiveHistory *history = owner(0, 0); height_input(history, 0, 0, 3.048, 0);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    complete(latest_prepare(history, projection, 1, 1), 1, 1);
    height_input(history, 1, 10, 10, 1);
    complete(latest_prepare(history, projection, 1, 0), 0, 0);
    assert(selected_row(projection, 1).height.unit == 0);
    height_input(history, 2, 20, 6.096, 0);
    complete(latest_prepare(history, projection, 1, 0), 0, 1);
    GmStateTarget actual = target(state, 1);
    assert(actual.targets[0] == 20 && state->values[0].current == 20);
    assert(selected_row(projection, 1).position[0] == 20);
    close_owner(history); gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
static void same_preparation_baseline(void) {
    GmLiveHistory *history = owner(0, 0); Sample value = {.id=1,.x=10};
    accept(history, 0, 0, 0, &value, 1);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    GmLivePreparation *prepared = latest_prepare(history, projection, 1, 0); assert(prepared);
    assert(!gm_live_projection_apply(prepared, GM_REMOVE));
    assert(!gm_live_projection_apply(prepared, GM_ADD));
    unsigned char *input = gm_state_reserve(state, 0, GM_HEADER + GM_RECORD); assert(input);
    memset(input, 0, GM_HEADER + GM_RECORD); driver_u32(input, GM_HEADER + GM_RECORD); driver_u32(input + 4, 1);
    unsigned char *command = input + GM_HEADER;
    driver_u32(command, GM_RECORD); driver_u32(command + GM_OP, GM_UPDATE);
    driver_u32(command + GM_ID_TYPE, 1); driver_f64(command + GM_ID_NUMBER, 1);
    driver_u32(command + GM_FLAGS, 1); driver_f64(command + GM_TIME, 90);
    driver_u32(command + GM_ITEMS, GM_ITEM_HAS_VALUE); driver_f64(command + GM_ITEMS + GM_ITEM_VALUE, 99);
    assert(!gm_state_apply(state, GM_HEADER + GM_RECORD));
    assert(!gm_live_projection_apply(prepared, GM_UPDATE));
    /* ADD's recovery record must not become the original meaning of this same
     * preparation: a newly introduced identity retains its immediate reset. */
    assert(target(state, 1).targets[0] == 10 && state->values[0].current == 10);
    assert(!gm_live_projection_commit_selected(prepared)); gm_live_projection_discard(prepared);
    close_owner(history); gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
static void interrupted_capacity(int already_removed) {
    GmLiveHistory *history = owner(0, 0);
    Sample *values = calloc(GM_LIVE_MAX_SUBJECTS, sizeof(*values)); assert(values);
    for (uint32_t i = 0; i < GM_LIVE_MAX_SUBJECTS; ++i) values[i].id = i + 1;
    accept(history, 0, 0, 0, values, GM_LIVE_MAX_SUBJECTS); free(values);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    GmLivePreparation *prepared = latest_prepare(history, projection, 1, 0); assert(prepared);
    assert(!gm_live_projection_apply(prepared, GM_REMOVE));
    assert(!gm_live_projection_apply(prepared, GM_ADD) && state->count == GM_LIVE_MAX_SUBJECTS);
    gm_live_projection_discard(prepared);
    if (already_removed) {
        unsigned char *input = gm_state_reserve(state, 0, GM_HEADER); assert(input);
        memset(input, 0, GM_HEADER); driver_u32(input, GM_HEADER); driver_u32(input + GM_BATCH_OP, GM_REPLACE);
        assert(!gm_state_apply(state, GM_HEADER) && state->count == 0);
    }
    Sample replacement = {.id=GM_LIVE_MAX_SUBJECTS + 1,.x=42};
    accept(history, 1, 1, 0, &replacement, 1);
    prepared = latest_prepare(history, projection, 1, 0); assert(prepared);
    assert(!gm_live_projection_apply(prepared, GM_REMOVE) && state->count == 0);
    assert(!gm_live_projection_apply(prepared, GM_ADD) && state->count == 1);
    assert(!gm_live_projection_apply(prepared, GM_UPDATE));
    assert(!gm_live_projection_commit_selected(prepared)); gm_live_projection_discard(prepared);
    assert(selected_row(projection, replacement.id).position[0] == 42);
    close_owner(history); gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
static void native_allocation(void) {
    unsigned accepted = 0, rejected = 0;
    for (unsigned site = 1; site < 500 && !accepted; ++site) {
        GmLiveHistory *history = owner(0, 0); Sample value = {.id=1,.x=5};
        accept(history, 0, 0, 0, &value, 1);
        GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
        complete(latest_prepare(history, projection, 1, 1), 1, 1);
        value.x = 10; accept(history, 1, 1, 0, &value, 1);
        GmLiveSelection *selection = gm_live_history_select(history, -1, 0, 0); assert(selection);
        GmLivePreparation *older = latest_prepare(history, projection, 1, 0); assert(older);
        Observation *previous = *locate(projection, &(GmHistoryId){1, 0, 1, NULL});
        uint32_t references = previous->references; uint64_t serial = projection->serial;
        fail_at = site; allocation_index = 0;
        GmLivePreparation *prepared = gm_live_projection_prepare_selection(projection, selection, 100,
            0, -1, -1, 0, 0, 1, 0);
        fail_at = 0;
        if (!prepared) {
            ++rejected; assert(gm_live_projection_error(projection) == 1);
            assert(projection->serial == serial && previous->references == references);
            assert(state->count == 1 && target(state, 1).targets[0] == 5 && selected_row(projection, 1).position[0] == 5);
            prepared = gm_live_projection_prepare_selection(projection, selection, 100, 0, -1, -1, 0, 0, 1, 0);
            assert(prepared);
        } else ++accepted;
        assert(gm_live_projection_apply(older, GM_REMOVE) == 2); gm_live_projection_discard(older);
        complete(prepared, 0, 1);
        assert(target(state, 1).targets[0] == 10 && selected_row(projection, 1).position[0] == 10);
        gm_live_selection_destroy(selection); close_owner(history);
        gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
    }
    assert(accepted && rejected >= 5);
}
static void reference_capacity(void) {
    GmLiveHistory *history = owner(0, 0); Sample value = {.id=1,.x=5};
    accept(history, 0, 0, 0, &value, 1);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    complete(latest_prepare(history, projection, 1, 1), 1, 1);
    Observation *previous = *locate(projection, &(GmHistoryId){1, 0, 1, NULL});
    uint32_t references = previous->references; uint64_t serial = projection->serial;
    previous->references = UINT32_MAX;
    assert(!latest_prepare(history, projection, 1, 0));
    assert(gm_live_projection_error(projection) == 2 && projection->serial == serial);
    assert(previous->references == UINT32_MAX && selected_row(projection, 1).position[0] == 5);
    previous->references = references;
    complete(latest_prepare(history, projection, 1, 0), 0, 1);
    close_owner(history); gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
static void explicit_query(void) {
    GmLiveHistory *history = owner(0, 0); height_input(history, 0, -0.0, 10, 1);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    complete(latest_prepare(history, projection, 1, 1), 1, 1); close_owner(history);
    fail_at = 1; allocation_index = 0;
    assert(!gm_live_projection_query(projection, 1, 1, NULL, 0));
    assert(gm_live_projection_error(projection) == 1 && allocation_index == 1); fail_at = 0;
    const unsigned char *output = gm_live_projection_query(projection, 1, 1, NULL, 0); assert(output);
    assert(read32(output) == 1 && read32(output + 4) == 8 + GM_LIVE_EVALUATION_RECORD);
    assert(signbit(read64(output + 8 + 56)) && read64(output + 8 + 80) == 10 && read32(output + 8 + 116) == 1);
    unsigned char copy[8 + GM_LIVE_EVALUATION_RECORD]; memcpy(copy, output, sizeof(copy));
    assert(!gm_live_projection_query(projection, 0, 1, NULL, 0));
    assert(!gm_live_projection_query(projection, 1, NAN, NULL, 0));
    assert(!gm_live_projection_query(projection, 2, 0, (const unsigned char *)"\xc0", 1));
    assert(!memcmp(copy, output, sizeof(copy)));
    fail_at = 1; allocation_index = 0;
    output = gm_live_projection_query(projection, 1, 999, NULL, 0);
    assert(output && !read32(output) && read32(output + 4) == 8 && !allocation_index); fail_at = 0;
    gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
static void observation_empty(void) {
    for (unsigned i = 0; i < 17; ++i) assert(gm_live_projection_memory()[i] == 0);
    empty_memory();
}
static void observation_lifetimes(void) {
    GmLiveHistory *history = owner(0, 0);
    Sample first[] = {{.id=1}, {.id=2,.x=2}};
    accept(history, 0, 0, 0, first, 2);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    const double *memory = gm_live_projection_memory();
    assert(memory[0] == 1 && memory[1] == sizeof(*projection));
    GmLivePreparation *p = latest_prepare(history, projection, 1, 1); assert(p);
    assert(memory[2] == 1 && memory[3] > sizeof(*p));
    assert(memory[4] == 2 && memory[5] == 2 * sizeof(Observation));
    assert(memory[6] == 3 * GM_ITEM_SIZE && memory[7] == 0 && memory[8] == 0);
    assert(!gm_live_projection_apply(p, GM_REPLACE));
    assert(memory[9] == 2 && memory[11] == 0 && memory[15] == 2);
    assert(!gm_live_projection_commit_selected(p));
    assert(memory[4] == 2 && memory[9] == 2 && memory[11] == 2);
    assert(memory[10] == memory[12] && memory[10] == memory[16]);
    gm_live_projection_discard(p);
    assert(memory[2] == 0 && memory[3] == 0 && memory[4] == 2);

    Sample changes[] = {{.id=1,.x=10}, {.id=3,.x=30}};
    accept(history, 10, 10, 1, changes, 2);
    p = latest_prepare(history, projection, 0, 0); assert(p);
    assert(memory[4] == 4); /* Borrowed baselines do not duplicate the old rows. */
    assert(!gm_live_projection_apply(p, GM_REMOVE));
    assert(!gm_live_projection_apply(p, GM_ADD));
    assert(memory[13] == 1 && memory[15] == 3 && memory[4] == 4);
    gm_live_projection_discard(p);
    assert(memory[4] == 3 && memory[13] == 1 && !selected_has(projection, 3));
    p = latest_prepare(history, projection, 1, 0); assert(p);
    assert(memory[4] == 6);
    complete(p, 0, 1);
    assert(memory[4] == 3 && memory[9] == 3 && memory[11] == 3 && memory[13] == 0);
    assert(memory[15] == 3 && selected_has(projection, 3));
    close_owner(history);
    assert(memory[4] == 3 && memory[5] == 3 * sizeof(Observation));
    assert(gm_live_projection_query(projection, 1, 1, NULL, 0));
    assert(memory[7] == 8 + GM_LIVE_EVALUATION_RECORD);
    assert(gm_live_projection_query(projection, 1, 999, NULL, 0));
    assert(memory[7] == 8 + GM_LIVE_EVALUATION_RECORD);
    gm_live_projection_destroy(projection); gm_state_destroy(state); observation_empty();
}
static void observation_failures(void) {
    GmLiveHistory *history = owner(0, 0); Sample sample = {.id=1,.x=10};
    accept(history, 0, 0, 0, &sample, 1);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    complete(latest_prepare(history, projection, 1, 1), 1, 1);
    GmLiveSelection *selected = gm_live_history_select(history, -1, 0, 0); assert(selected);
    double before[17]; memcpy(before, gm_live_projection_memory(), sizeof(before));
    unsigned failures = 0;
    for (unsigned site = 1; site < 100; ++site) {
        fail_at = site; allocation_index = 0;
        GmLivePreparation *p = gm_live_projection_prepare_selection(projection, selected, 100, 0, -1, -1, 0, 0, 1, 1);
        fail_at = 0;
        if (p) { gm_live_projection_discard(p); break; }
        ++failures;
        assert(!memcmp(before, gm_live_projection_memory(), sizeof(before)));
        assert(selected_row(projection, 1).position[0] == 10);
    }
    assert(failures >= 5);
    assert(!memcmp(before, gm_live_projection_memory(), sizeof(before)));
    fail_at = 1; allocation_index = 0;
    assert(!gm_live_projection_reserve(projection, 4096)); fail_at = 0;
    assert(!memcmp(before, gm_live_projection_memory(), sizeof(before)));
    assert(gm_live_projection_reserve(projection, 4096));
    assert(gm_live_projection_memory()[6] == 4096);
    const unsigned char *empty = gm_live_projection_query(projection, 1, 999, NULL, 0); assert(empty);
    assert(gm_live_projection_memory()[7] == 8);
    fail_at = 1; allocation_index = 0;
    assert(!gm_live_projection_query(projection, 1, 1, NULL, 0)); fail_at = 0;
    assert(gm_live_projection_memory()[7] == 8 && !read32(empty));
    assert(gm_live_projection_query(projection, 1, 1, NULL, 0));
    assert(gm_live_projection_memory()[7] == 8 + GM_LIVE_EVALUATION_RECORD);
    gm_live_selection_destroy(selected); close_owner(history);
    gm_live_projection_destroy(projection); gm_state_destroy(state); observation_empty();
}
static void observation_work(void) {
    GmLiveHistory *history = owner(0, 0); Sample first[] = {{.id=1}, {.id=2,.x=2}};
    accept(history, 0, 0, 0, first, 2);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    const double *work = gm_live_projection_observe(1);
    GmLivePreparation *p = latest_prepare(history, projection, 1, 1); assert(p);
    assert(work[0] == 0 && work[1] == 2 && work[2] == 0);
    assert(work[23] == 2 && work[24] == 2 && work[25] == GM_HEADER + 2 * GM_RECORD);
    assert(work[26] == 0 && work[27] == 0);
    complete(p, 1, 1);
    assert(work[23] == 4 && work[24] == 4 && work[26] == 2);
    assert(work[27] == GM_HEADER + 2 * GM_RECORD);
    Sample changes[] = {{.id=1,.x=10}, {.id=2,.operation=1}, {.id=3,.x=30}};
    accept(history, 10, 10, 1, changes, 3);
    complete(latest_prepare(history, projection, 0, 0), 0, 1);
    assert(work[1] == 5);
    assert(work[8] == 3 && work[9] == 1 && work[11] == 1);
    assert(work[13] == 3 && work[14] == 1 && work[16] == 1);
    assert(work[18] == 6 && work[19] == 2 && work[21] == 1);
    assert(work[3] > 0 && work[4] >= 16);
    assert(work[5] == 0 && work[6] == 0 && work[7] == 0);
    assert(gm_live_projection_query(projection, 1, 999, NULL, 0));
    assert(work[6] == 0 && work[7] == 8);
    assert(gm_live_projection_query(projection, 1, 1, NULL, 0));
    assert(work[6] == 1 && work[7] == 16 + GM_LIVE_EVALUATION_RECORD);
    GmLiveEvaluation *evaluation = gm_live_history_evaluate(history, 10, -1, 1, 100); assert(evaluation);
    p = gm_live_projection_prepare_evaluation(projection, evaluation, 100, 0, -1, -1, 0, 0, 1); assert(p);
    assert(work[2] == 2); complete(p, 1, 1); gm_live_evaluation_destroy(evaluation);
    double before[28]; memcpy(before, gm_live_projection_observe(0), sizeof(before));
    complete(latest_prepare(history, projection, 1, 1), 1, 1);
    assert(gm_live_projection_query(projection, 1, 1, NULL, 0));
    assert(!memcmp(before, work, sizeof(before)));
    assert(target(state, 1).targets[0] == 10 && selected_has(projection, 3));
    close_owner(history); gm_live_projection_destroy(projection); gm_state_destroy(state); observation_empty();
}
static void observation_attributes(void) {
    GmLiveHistory *history = owner(0, 0);
    unsigned char *input = gm_live_history_reserve(history, 232); assert(input); memset(input, 0, 232);
    driver_u32(input, 1); driver_u32(input + 8, 224); driver_u32(input + 16, 1);
    driver_u32(input + 20, 1); driver_u32(input + 56, 176); driver_u32(input + 64, 1);
    driver_f64(input + 72, 1); driver_u32(input + 192, 32);
    driver_u32(input + 200, 32); driver_u32(input + 204, 1); driver_u32(input + 208, 3);
    driver_u32(input + 212, 8); input[216] = 'k'; driver_f64(input + 217, 7);
    assert(!gm_live_history_accept(history, 232, 0));
    assert(gm_attributes_memory()[0] == 1);
    double attribute_bytes = gm_attributes_memory()[1];
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    const double *work = gm_live_projection_observe(1);
    GmLivePreparation *p = latest_prepare(history, projection, 1, 1); assert(p);
    close_owner(history);
    assert(gm_live_store_memory()[8] == 0);
    assert(gm_attributes_memory()[0] == 1 && gm_attributes_memory()[1] == attribute_bytes);
    assert(gm_live_projection_memory()[5] == sizeof(Observation));
    complete(p, 1, 1);
    assert(gm_live_projection_memory()[10] == sizeof(Observation) + attribute_bytes);
    assert(gm_live_projection_memory()[12] == sizeof(Observation) + attribute_bytes);
    assert(gm_attributes_memory()[0] == 2);
    /* A first replacement has no prior attribute keys or values to compare. */
    assert(work[5] == 0);
    gm_live_projection_destroy(projection);
    assert(gm_attributes_memory()[0] == 1);
    gm_state_destroy(state); observation_empty();
    assert(gm_attributes_memory()[0] == 0 && gm_attributes_memory()[1] == 0);
}
static void allocation_current(void) {
    const double *store = gm_live_store_memory(), *history = gm_live_history_memory();
    const double *snapshot = gm_live_snapshot_memory(), *times = gm_live_times_memory();
    const double *evaluation = gm_live_evaluation_memory(), *projection = gm_live_projection_memory();
    double expected[9] = {
        store[1] + store[3] + store[5] + store[7] + store[9], gm_live_log_memory()[1],
        history[1] + history[3] + history[4] + history[5], snapshot[1] + snapshot[2],
        times[3] + times[4], gm_live_coverage_memory()[4], evaluation[3] + evaluation[4],
        projection[1] + projection[3] + projection[5] + projection[6] + projection[7] + projection[8],
        gm_attributes_memory()[1]
    };
    const double *memory = gm_allocation_observe(1);
    double total = 0;
    for (unsigned i = 0; i < 9; ++i) {
        assert(memory[2 + i * 2] == expected[i]);
        total += expected[i];
    }
    assert(memory[0] == total);
}
static void allocation_lifetimes(void) {
    const double *memory = gm_allocation_observe(0);
    assert(memory[0] == 0 && memory[1] == 0);
    GmLiveHistory *history = owner(1, 0); Sample value = {.id=1,.x=10};
    accept(history, 0, 0, 0, &value, 1); value.x = 20; accept(history, 10, 10, 0, &value, 1);
    assert(memory[0] > 0 && memory[1] == 0);
    allocation_current();
    assert(memory[1] == memory[0]);
    for (unsigned i = 0; i < 9; ++i) assert(memory[3 + i * 2] == memory[2 + i * 2]);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    GmLiveEvaluation *evaluation = gm_live_history_evaluate(history, 5, -1, 1, 100); assert(evaluation);
    configurations(projection);
    GmLivePreparation *p = gm_live_projection_prepare_evaluation(projection, evaluation, 100, 0, -1, -1, 0, 0, 1); assert(p);
    allocation_current();
    assert(memory[17] > memory[16]); /* The seen table has already been released. */
    assert(memory[1] >= memory[0]);
    double peak = memory[1];
    gm_live_evaluation_destroy(evaluation); close_owner(history);
    complete(p, 1, 1); allocation_current();
    assert(fabs(selected_row(projection, 1).position[0] - 15) < 1e-10);
    assert(memory[1] >= peak);
    gm_allocation_reset_peaks();
    assert(memory[1] == memory[0]);
    gm_allocation_observe(0); peak = memory[1];
    assert(gm_live_projection_query(projection, 1, 1, NULL, 0));
    assert(memory[1] == peak && memory[0] > peak);
    gm_allocation_observe(1); assert(memory[1] == memory[0]);
    fail_at = 1; allocation_index = 0;
    gm_allocation_reset_peaks(); assert(gm_allocation_observe(1) == memory);
    assert(!allocation_index); fail_at = 0;
    gm_live_projection_destroy(projection); gm_state_destroy(state); allocation_current();
    assert(memory[0] == 0 && memory[1] > 0); observation_empty();
}
static void allocation_rollback(void) {
    GmLiveHistory *history = owner(0, 0); Sample value = {.id=1,.x=10};
    accept(history, 0, 0, 0, &value, 1);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    complete(latest_prepare(history, projection, 1, 1), 1, 1);
    GmLiveSelection *selected = gm_live_history_select(history, -1, 0, 0); assert(selected);
    const double *memory = gm_allocation_observe(1); gm_allocation_reset_peaks();
    double before = memory[0], projection_before = memory[16];
    fail_at = 2; allocation_index = 0;
    assert(!gm_live_projection_prepare_selection(projection, selected, 100, 0, -1, -1, 0, 0, 1, 1));
    fail_at = 0;
    assert(memory[0] == before && memory[16] == projection_before);
    assert(memory[1] > before && memory[17] > projection_before);
    assert(selected_row(projection, 1).position[0] == 10); allocation_current();
    gm_allocation_reset_peaks();
    fail_at = 1; allocation_index = 0;
    assert(!gm_live_projection_reserve(projection, 4096)); fail_at = 0;
    assert(memory[0] == before && memory[1] == before);
    assert(gm_live_projection_reserve(projection, 4096)); allocation_current();
    assert(memory[16] == projection_before + 4096 - 3 * GM_ITEM_SIZE);
    gm_live_selection_destroy(selected); close_owner(history);
    gm_live_projection_destroy(projection); gm_state_destroy(state); allocation_current();
    assert(memory[0] == 0); observation_empty();
}
static void allocation_unpublished(void) {
    GmLiveHistory *history = owner(0, 0); Sample value = {.id=1,.x=10};
    accept(history, 0, 0, 0, &value, 1);
    GmLiveSelection *selection = gm_live_history_select(history, -1, 0, 0); assert(selection);
    GmLiveSelectionRow selected; assert(gm_live_selection_row(selection, 0, &selected));
    GmLiveObservation *observation = selected.state.observation;
    GmLiveReceiptRow row = {.id=gm_live_observation_id(observation), .observation=observation};
    uint32_t references = observation->references; observation->references = UINT32_MAX;
    const double *memory = gm_allocation_observe(1); gm_allocation_reset_peaks();
    double before = memory[0], snapshot_before = memory[8];
    GmLiveSnapshot *result = NULL;
    assert(gm_live_snapshot_patch(NULL, &row, 1, 1, &result) == 2 && !result);
    observation->references = references;
    assert(memory[0] == before && memory[8] == snapshot_before);
    /* The rejected node never reaches the published snapshot node counter. */
    assert(memory[9] == snapshot_before + sizeof(GmLiveSnapshot) + sizeof(GmLiveReceiptRow *));
    assert(memory[1] == before + sizeof(GmLiveSnapshot) + sizeof(GmLiveReceiptRow *));
    allocation_current(); gm_allocation_reset_peaks();
    unsigned char attributes[32] = {0};
    driver_u32(attributes, 32); driver_u32(attributes + 4, 1); driver_u32(attributes + 8, 3);
    driver_u32(attributes + 12, 8); attributes[16] = 'k'; driver_f64(attributes + 17, 5);
    double attribute_before = memory[18]; GmAttributes *next = NULL;
    fail_at = 2; allocation_index = 0;
    assert(!gm_attributes_static(attributes, 32, &next) && !next); fail_at = 0;
    assert(memory[18] == attribute_before && memory[19] == attribute_before + sizeof(GmAttributes));
    assert(memory[0] == before && memory[1] == before + sizeof(GmAttributes));
    gm_live_selection_destroy(selection); close_owner(history); allocation_current();
    assert(memory[0] == 0); observation_empty();
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "latest")) direct_latest();
    else if (!strcmp(argv[1], "changes")) direct_changes();
    else if (!strcmp(argv[1], "expired-changes-capacity")) expired_changes_capacity();
    else if (!strcmp(argv[1], "snapshot-replacement-capacity")) snapshot_replacement_capacity();
    else if (!strcmp(argv[1], "evaluation")) direct_evaluation();
    else if (!strcmp(argv[1], "interrupted-membership")) interrupted_membership();
    else if (!strcmp(argv[1], "uncommitted-meaning")) uncommitted_meaning();
    else if (!strcmp(argv[1], "same-preparation-baseline")) same_preparation_baseline();
    else if (!strcmp(argv[1], "interrupted-capacity")) interrupted_capacity(0);
    else if (!strcmp(argv[1], "interrupted-removed-capacity")) interrupted_capacity(1);
    else if (!strcmp(argv[1], "native-allocation")) native_allocation();
    else if (!strcmp(argv[1], "reference-capacity")) reference_capacity();
    else if (!strcmp(argv[1], "query")) explicit_query();
    else if (!strcmp(argv[1], "observation-lifetimes")) observation_lifetimes();
    else if (!strcmp(argv[1], "observation-failures")) observation_failures();
    else if (!strcmp(argv[1], "observation-work")) observation_work();
    else if (!strcmp(argv[1], "observation-attributes")) observation_attributes();
    else if (!strcmp(argv[1], "allocation-lifetimes")) allocation_lifetimes();
    else if (!strcmp(argv[1], "allocation-rollback")) allocation_rollback();
    else if (!strcmp(argv[1], "allocation-unpublished")) allocation_unpublished();
    else return 2;
    puts("ok"); return 0;
}
