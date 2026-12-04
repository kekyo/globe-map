/* Reuse the public admission/evaluation fixture. Its enclosing selection driver
 * already renames this main, so include the underlying fixture directly. */
#define u32 attributes_u32
#define f64 attributes_f64
#define aligned attributes_aligned
#define main history_evaluation_driver_main
#include "live-history-evaluation.c"
#undef main
#undef u32
#undef f64
#undef aligned
static void *limits_realloc(void *pointer, size_t bytes) {
    if (fail_at && ++allocation_index == fail_at) return NULL;
    return realloc(pointer, bytes);
}
#define malloc test_malloc
#define calloc test_calloc
#define realloc limits_realloc
#include "points.c"
#include "state.c"
#define equal_id projection_equal_id
#include "../../native/live-projection.c"
#undef equal_id
#undef malloc
#undef calloc
#undef realloc

/* Historical layout from 814fc06, only as evidence of the narrower acceptance
 * boundary. No allocation, charge or production limit uses this layout. */
typedef struct PreviousProjectionObservation {
    struct PreviousProjectionObservation *next;
    GmHistoryPoint point;
    GmHistoryId segment;
    double lifetime, version;
    uint32_t remove, generation, added, policy[5];
    double z;
    GmPointPlacement placement;
    size_t bytes;
} PreviousProjectionObservation;
typedef struct { GmLiveSelection *selection; GmLiveEvaluation *evaluation; } LimitsInput;

static uint32_t limits_length(void) {
    assert(sizeof(Observation) > sizeof(PreviousProjectionObservation));
    assert(sizeof(Observation) < MAXIMUM_BYTES);
    uint32_t length = MAXIMUM_BYTES - (uint32_t)sizeof(Observation);
    /* Both candidates reach the retained-byte check, including wire padding. */
    assert(GM_HEADER + (uint64_t)GM_RECORD + padding(length + 1) <= MAXIMUM_BYTES);
    assert(sizeof(PreviousProjectionObservation) + (uint64_t)length + 1 <= MAXIMUM_BYTES);
    return length;
}
static void limits_configure(GmLiveProjection *projection) {
    unsigned char *input = gm_live_projection_reserve(projection, 3 * GM_ITEM_SIZE);
    assert(input); memset(input, 0, 3 * GM_ITEM_SIZE);
}
static void limits_accept(GmLiveStore *store, uint32_t length, double id, double x, int batch) {
    uint32_t bytes = 56 + 144 + padding(length);
    assert(bytes <= GM_LIVE_INPUT_MAX_BYTES);
    unsigned char *input = gm_live_store_reserve(store, bytes); assert(input);
    memset(input, 0, bytes);
    driver_u32(input, 1); driver_u32(input + 8, bytes - 8);
    driver_u32(input + 12, (uint32_t)batch); driver_u32(input + 16, 1); driver_u32(input + 20, 1);
    unsigned char *value = input + 56;
    driver_u32(value, bytes - 56); driver_u32(value + 8, length ? 2 : 1);
    driver_u32(value + 12, length); driver_f64(value + 16, id); driver_f64(value + 56, x);
    if (length) memset(value + 144, 'x', length);
    /* The 32 MiB final-membership limit applies to batches, not snapshots. */
    assert(!gm_live_store_accept(store, bytes));
}
static LimitsInput limits_input(GmLiveStore *store, int evaluated, int changes) {
    LimitsInput input = {gm_live_store_select(store, 0, -1, changes, 0), NULL};
    assert(input.selection && gm_live_selection_count(input.selection) == 1);
    if (evaluated) {
        GmLiveSelectionRow selected; assert(gm_live_selection_row(input.selection, 0, &selected));
        GmLiveEvaluationInfo info = {.time=0,.received=0,.event=0,.generation=1,.revision=1,
            .has_time=1,.has_received=1,.has_event=1,.status=0,.clock=0,.complete=1};
        GmLiveEvaluationInput candidate = {.left=selected.state}; int error = -1;
        input.evaluation = gm_live_evaluation_create(&info, &candidate, 1, -1, &error);
        assert(input.evaluation && !error && gm_live_evaluation_count(input.evaluation) == 1);
    }
    return input;
}
static void limits_input_destroy(LimitsInput *input) {
    gm_live_evaluation_destroy(input->evaluation); gm_live_selection_destroy(input->selection);
    *input = (LimitsInput){0};
}
static GmLivePreparation *limits_prepare(GmLiveProjection *projection, const LimitsInput *input, int full, int snapshot) {
    limits_configure(projection);
    return input->evaluation ?
        gm_live_projection_prepare_evaluation(projection, input->evaluation, 100, 0, -1, -1, 0, 0, snapshot) :
        gm_live_projection_prepare_selection(projection, input->selection, 100, 0, -1, -1, 0, 0, full, snapshot);
}
static GmLivePreparation *limits_raw(GmLiveProjection *projection, uint32_t length) {
    uint32_t bytes = 3 * GM_ITEM_SIZE + GM_PROJECTION_HEADER + GM_PROJECTION_RECORD + padding(length);
    assert(bytes <= MAXIMUM_BYTES + 3 * GM_ITEM_SIZE);
    unsigned char *input = gm_live_projection_reserve(projection, bytes); assert(input); memset(input, 0, bytes);
    unsigned char *raw = input + 3 * GM_ITEM_SIZE, *value = raw + GM_PROJECTION_HEADER;
    driver_u32(raw, 1); driver_u32(value, GM_PROJECTION_RECORD + padding(length));
    driver_u32(value + GM_PROJECTION_ID_TYPE, 2); driver_u32(value + GM_PROJECTION_ID_LENGTH, length);
    driver_f64(value + GM_PROJECTION_LIFETIME, 1); driver_f64(value + GM_PROJECTION_VERSION, 1);
    driver_f64(value + GM_PROJECTION_LONGITUDE, 42); memset(value + GM_PROJECTION_RECORD, 'x', length);
    return gm_live_projection_prepare(projection, bytes, 100, 0, -1, -1, 0, 0, 1);
}
static void limits_apply(GmLivePreparation *prepared, int confirm) {
    assert(prepared && !gm_live_projection_apply(prepared, GM_REPLACE));
    if (confirm) assert(!gm_live_projection_commit_selected(prepared));
    gm_live_projection_discard(prepared);
}
static void limits_old(GmLiveProjection *projection, double x) {
    GmHistoryId id = {1, 0, 1, NULL}; GmLiveEvaluationRow selected; GmStateTarget actual;
    assert(projection->state->count == 1 && gm_state_target(projection->state, &id, &actual));
    assert(actual.targets[0] == x);
    assert(gm_live_projection_selected(projection, &id, &selected) && selected.position[0] == x);
    assert((*locate(projection, &id))->point.position[0] == x);
}
static void limits_boundary(int mode) {
    uint32_t length = limits_length();
    GmLiveStore *small = gm_live_store_create(1000, 1000, 0); assert(small);
    GmState *state = gm_state_create(); assert(state);
    GmLiveProjection *projection = gm_live_projection_create(state); assert(projection);
    limits_accept(small, 0, 1, 7, 0); LimitsInput initial = limits_input(small, 0, 0);
    limits_apply(limits_prepare(projection, &initial, 1, 1), 1); limits_input_destroy(&initial);
    limits_accept(small, 0, 1, 9, 0); LimitsInput update = limits_input(small, 0, 0);
    GmLivePreparation *pending = limits_prepare(projection, &update, 1, 1); assert(pending);
    limits_input_destroy(&update); gm_live_store_destroy(small);
    uint64_t serial = projection->serial;
    Observation *compared = *locate(projection, &(GmHistoryId){1, 0, 1, NULL});
    Observation *confirmed = *locate_kind(projection, &(GmHistoryId){1, 0, 1, NULL}, 1);
    uint32_t references = compared->references; GmClock clock = *state->clock;
    GmLiveStore *large = mode ? gm_live_store_create(1000, 1000, 0) : NULL;
    LimitsInput excess = {0};
    if (mode) { limits_accept(large, length + 1, 0, 42, 0); excess = limits_input(large, mode == 2, 0); }
    GmLivePreparation *rejected = mode ? limits_prepare(projection, &excess, 1, 1) : limits_raw(projection, length + 1);
    assert(!rejected && gm_live_projection_error(projection) == 1);
    assert(projection->serial == serial && compared->references == references);
    assert(*locate(projection, &(GmHistoryId){1, 0, 1, NULL}) == compared);
    assert(*locate_kind(projection, &(GmHistoryId){1, 0, 1, NULL}, 1) == confirmed);
    assert(!memcmp(state->clock, &clock, sizeof(clock))); limits_old(projection, 7);
    if (mode) {
        GmLiveSelectionRow selected; assert(gm_live_selection_row(excess.selection, 0, &selected));
        assert(selected.id.length == length + 1);
        if (excess.evaluation) assert(gm_live_evaluation_count(excess.evaluation) == 1);
    }
    limits_input_destroy(&excess); limits_apply(pending, 1); limits_old(projection, 9);
    LimitsInput exact = {0};
    if (mode) { limits_accept(large, length, 0, 42, 0); exact = limits_input(large, mode == 2, 0); }
    GmLivePreparation *accepted = mode ? limits_prepare(projection, &exact, 1, 1) : limits_raw(projection, length);
    assert(accepted && accepted->count == 1 && accepted->rows[0]->bytes == MAXIMUM_BYTES);
    GmHistoryId identity = accepted->rows[0]->point.id;
    limits_input_destroy(&exact); gm_live_store_destroy(large); limits_apply(accepted, mode != 0);
    assert(projection->retained == MAXIMUM_BYTES && projection->tracked_bytes == MAXIMUM_BYTES);
    assert(projection->count == 1 && projection->tracked_count == 1 && state->count == 1);
    GmStateTarget actual; assert(gm_state_target(state, &identity, &actual) && actual.targets[0] == 42);
    if (mode) {
        GmLiveEvaluationRow selected; assert(gm_live_projection_selected(projection, &identity, &selected));
        assert(projection->selected_bytes == MAXIMUM_BYTES && selected.position[0] == 42 && selected.id.length == length);
    }
    gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
static void limits_selected(void) {
    uint32_t length = limits_length();
    GmLiveStore *large = gm_live_store_create(1000, 1000, 0); assert(large);
    limits_accept(large, length, 0, 42, 0); LimitsInput initial = limits_input(large, 0, 0);
    GmState *state = gm_state_create(); GmLiveProjection *projection = gm_live_projection_create(state);
    limits_apply(limits_prepare(projection, &initial, 1, 1), 1);
    limits_input_destroy(&initial); gm_live_store_destroy(large);
    assert(projection->selected_bytes == MAXIMUM_BYTES);
    GmLiveStore *small = gm_live_store_create(1000, 1000, 0); assert(small);
    limits_accept(small, 0, 2, 5, 0); LimitsInput replacement = limits_input(small, 0, 0);
    limits_apply(limits_prepare(projection, &replacement, 1, 1), 0);
    GmLivePreparation *pending = limits_prepare(projection, &replacement, 1, 1); assert(pending);
    limits_input_destroy(&replacement);
    GmLiveSelection *cursor = gm_live_store_select(small, 0, -1, 1, 1); assert(cursor); gm_live_selection_destroy(cursor);
    limits_accept(small, 0, 3, 6, 1); LimitsInput change = limits_input(small, 0, 1);
    assert(!gm_live_selection_info(change.selection)[5]);
    uint64_t serial = projection->serial;
    assert(!limits_prepare(projection, &change, 0, 0));
    assert(gm_live_projection_error(projection) == 1 && projection->serial == serial);
    assert(projection->selected_bytes == MAXIMUM_BYTES && projection->selected_count == 1);
    assert(projection->count == 1 && projection->retained == sizeof(Observation));
    GmStateTarget actual; assert(gm_state_target(state, &(GmHistoryId){1,0,2,NULL}, &actual));
    assert(state->count == 1 && actual.targets[0] == 5);
    limits_apply(pending, 1);
    assert(projection->selected_count == 1 && projection->selected_bytes == sizeof(Observation));
    GmLivePreparation *retry = limits_prepare(projection, &change, 0, 0); assert(retry);
    assert(!gm_live_projection_apply(retry, GM_REMOVE) && !gm_live_projection_apply(retry, GM_ADD));
    assert(!gm_live_projection_apply(retry, GM_UPDATE) && !gm_live_projection_commit_selected(retry));
    gm_live_projection_discard(retry);
    assert(projection->selected_count == 2 && projection->selected_bytes == 2 * sizeof(Observation));
    limits_input_destroy(&change); gm_live_store_destroy(small);
    gm_live_projection_destroy(projection); gm_state_destroy(state); empty_memory();
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "raw")) limits_boundary(0);
    else if (!strcmp(argv[1], "selection")) limits_boundary(1);
    else if (!strcmp(argv[1], "evaluation")) limits_boundary(2);
    else if (!strcmp(argv[1], "selected")) limits_selected();
    else if (!strcmp(argv[1], "layout")) {
        printf("{\"currentRowBytes\":%zu,\"previousRowBytes\":%zu,\"acceptedTextBytes\":%u,\"rejectedTextBytes\":%u}\n",
            sizeof(Observation), sizeof(PreviousProjectionObservation), limits_length(), limits_length() + 1);
        return 0;
    } else return 2;
    puts("ok"); return 0;
}
