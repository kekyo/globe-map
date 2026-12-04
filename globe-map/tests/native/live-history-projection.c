/* Reuse the existing wire fixtures and allocator-failure harness. */
#define main history_evaluation_driver_main
#include "live-history-evaluation.c"
#undef main

static uint32_t projection_input(GmLiveHistory *value, double received, double event,
    int batch, const Sample *samples, uint32_t count, int issued, double issue) {
    uint32_t bytes = 56 + count * 144;
    unsigned char *p = gm_live_history_reserve(value, bytes); assert(p); memset(p, 0, bytes);
    driver_u32(p, 1); driver_u32(p + 8, bytes - 8); driver_u32(p + 12, (uint32_t)batch);
    driver_u32(p + 16, count); driver_u32(p + 20, issued ? 7 : 1);
    driver_f64(p + 24, received); driver_f64(p + 32, event); driver_f64(p + 40, issue);
    for (uint32_t i = 0; i < count; ++i) {
        const Sample *sample = samples + i; unsigned char *out = p + 56 + i * 144;
        driver_u32(out, 144); driver_u32(out + 4, sample->operation); driver_u32(out + 8, 1);
        driver_f64(out + 16, sample->id); driver_f64(out + 24, sample->event);
        driver_f64(out + 32, sample->observed); driver_f64(out + 40, sample->end);
        driver_f64(out + 48, sample->issued); driver_f64(out + 56, sample->x);
        driver_u32(out + 96, sample->flags); driver_u32(out + 128, sample->interpolation);
        driver_u32(out + 132, sample->time_basis);
    }
    return bytes;
}
static void projection_accept(GmLiveHistory *value, double received, double event,
    int batch, const Sample *samples, uint32_t count, int issued, double issue) {
    assert(!gm_live_history_accept(value, projection_input(value, received, event, batch, samples, count, issued, issue), 0));
}
static void projection_count(GmLiveHistory *value, double expected) {
    const double *info = gm_live_history_projection_info(value);
    assert(info && info[0] == value->clock && info[1] == value->generation && info[2] == value->revision && info[3] == expected);
}
static GmLiveHistory *projection_fixture(void) {
    GmLiveHistory *value = owner(1, 0);
    Sample points[] = {{.id=1,.x=1},{.id=2,.x=2},{.id=3,.x=3}};
    projection_accept(value, 0, 0, 0, points, 3, 1, 20);
    Sample future = {.id=1,.x=100,.event=100,.flags=1};
    accept(value, 100, 100, 1, &future, 1);
    return value;
}
static uint32_t projection_late(GmLiveHistory *value, double received) {
    Sample changes[] = {
        {.id=1,.event=10,.flags=1,.operation=1},
        {.id=2,.x=20,.event=20,.flags=1},
        {.id=3,.x=30,.event=1000000,.flags=1},
        {.id=2,.x=21,.event=20,.flags=1}
    };
    return projection_input(value, received, 20, 1, changes, 4, 0, 0);
}
static void projection_metadata(void) {
    assert(!gm_live_history_projection_info(NULL));
    GmLiveHistory *value = owner(1, 0);
    projection_count(value, 0);
    Sample interval = {.id=1,.end=1000,.flags=4};
    projection_accept(value, 0, 0, 0, &interval, 1, 1, 1);
    LogFrame *first = value->log->frames;
    assert(first->validity_epoch != value->validity_epoch);
    double memory[6], work[29];
    memcpy(memory, gm_live_history_memory(), sizeof(memory));
    memcpy(work, gm_live_history_observe(1), sizeof(work));
    value->error = 2; allocation_index = 0; fail_at = 1;
    for (unsigned i = 0; i < 100; ++i) projection_count(value, 0);
    fail_at = 0;
    assert(!allocation_index && value->error == 2 && first->validity_epoch != value->validity_epoch);
    assert(!memcmp(memory, gm_live_history_memory(), sizeof(memory)));
    assert(!memcmp(work, gm_live_history_observe(0), sizeof(work)));
    assert(!gm_live_history_clock(value, 0)); projection_count(value, 0);
    assert(!gm_live_history_resume(value)); projection_count(value, 0);
    GmLiveSelection *selected = gm_live_history_select(value, -1, 0, 0); assert(selected);
    assert(gm_live_selection_info(selected)[13] == 1 && gm_live_history_projection_info(value)[1] == 2);
    gm_live_selection_destroy(selected);
    assert(!gm_live_history_close(value)); projection_count(value, 0);
    gm_live_history_destroy(value); empty_memory();
}
static void projection_receipts(void) {
    GmLiveHistory *value = projection_fixture();
    assert(!gm_live_history_accept(value, projection_late(value, 200), 0));
    projection_count(value, 3);
    Sample point = {.id=1};
    uint64_t revision = value->revision, sequence = live_sequence;
    projection_accept(value, 201, 0, 0, &point, 1, 1, 10);
    assert(value->revision == revision && live_sequence == sequence); projection_count(value, 3);
    uint32_t bytes = projection_late(value, 202);
    unsigned char *raw = gm_live_history_reserve(value, bytes);
    driver_f64(raw + 56 + 3 * 144 + 64, 91);
    assert(gm_live_history_accept(value, bytes, 0) < 0); projection_count(value, 3);
    assert(!gm_live_history_clock(value, 0)); projection_count(value, 3);
    assert(!gm_live_history_limits(value, 1000, 100000000, -1)); projection_count(value, 3);
    assert(!gm_live_history_resume(value)); projection_count(value, 3);
    assert(!gm_live_history_reset(value)); projection_count(value, 3);
    accept(value, 203, 203, 1, NULL, 0); projection_count(value, 0);
    close_owner(value); empty_memory();

    value = projection_fixture();
    assert(!gm_live_history_accept(value, projection_late(value, 200), 0)); projection_count(value, 3);
    assert(!gm_live_history_recording(value, 0)); projection_count(value, 3);
    accept(value, 201, 201, 1, NULL, 0); projection_count(value, 0);
    close_owner(value); empty_memory();

    value = projection_fixture();
    assert(!gm_live_history_accept(value, projection_late(value, 200), 0)); projection_count(value, 3);
    assert(!gm_live_history_limits(value, 1000, 0, -1)); projection_count(value, 3);
    accept(value, 201, 201, 0, &point, 1); projection_count(value, 0);
    assert(value->stopped);
    accept(value, 202, 202, 1, NULL, 0); projection_count(value, 0);
    close_owner(value); empty_memory();
}
static void projection_full(void) {
    GmLiveHistory *value = owner(1, 1);
    Sample first[] = {{.id=1,.x=1,.event=0,.flags=1},{.id=2,.x=2,.event=0,.flags=1},
        {.id=3,.event=0,.flags=1,.operation=1}};
    accept(value, 0, 0, 1, first, 3);
    accept(value, 1, 10, 1, NULL, 0); accept(value, 2, 20, 1, NULL, 0);
    assert(!gm_live_history_limits(value, 1, 100000000, 1));
    assert(value->bases);
    assert(!gm_live_history_limits(value, 1000, 100000000, 1));
    Sample replacement = {.id=4,.x=4};
    accept(value, 3, 5, 0, &replacement, 1);
    projection_count(value, 2);
    GmLiveSelection *selected = gm_live_history_select(value, -1, 0, 0); assert(selected);
    assert(gm_live_selection_info(selected)[3] == 1); gm_live_selection_destroy(selected);
    close_owner(value); empty_memory();

    value = owner(1, 0);
    Sample original[] = {{.id=1},{.id=2}};
    accept(value, 0, 0, 0, original, 2); accept(value, 1, 20, 0, original, 2);
    accept(value, 2, 10, 0, original, 1);
    projection_count(value, 0);
    close_owner(value); empty_memory();
}
static uint32_t projection_collection(GmLiveHistory *value, int ending_suppressed) {
    Sample point = {.id=1};
    uint32_t first_size = projection_input(value, 201, 0, 0, &point, 1, 1, 10);
    unsigned char first[192]; memcpy(first, value->log->store->input + 8, sizeof(first));
    uint32_t second_size = projection_input(value, 202, ending_suppressed ? 0 : 200, 0, &point, 1, ending_suppressed, 10);
    unsigned char second[192]; memcpy(second, value->log->store->input + 8, sizeof(second));
    uint32_t bytes = first_size + second_size - 8;
    unsigned char *raw = gm_live_history_reserve(value, bytes); assert(raw); memset(raw, 0, bytes);
    driver_u32(raw, 2); memcpy(raw + 8, first, sizeof(first)); memcpy(raw + first_size, second, sizeof(second));
    return bytes;
}
static void projection_collections(void) {
    GmLiveHistory *value = projection_fixture();
    assert(!gm_live_history_accept(value, projection_late(value, 200), 0)); projection_count(value, 3);
    assert(!gm_live_history_accept(value, projection_collection(value, 1), 1)); projection_count(value, 3);
    uint32_t bytes = projection_collection(value, 0);
    driver_f64(value->log->store->input + 200 + 48 + 64, 91);
    assert(gm_live_history_accept(value, bytes, 1) < 0); projection_count(value, 3);
    assert(!gm_live_history_accept(value, projection_collection(value, 0), 1)); projection_count(value, 0);
    close_owner(value); empty_memory();
}
static void projection_allocation(void) {
    for (unsigned mode = 0; mode < 2; ++mode) {
        unsigned failures = 0;
        for (unsigned attempt = 1; attempt < 2000; ++attempt) {
            GmLiveHistory *value = projection_fixture();
            assert(!gm_live_history_accept(value, projection_late(value, 200), 0)); projection_count(value, 3);
            Sample change = {.id=2,.x=22,.event=21,.flags=1};
            uint32_t bytes = mode ? projection_collection(value, 0) :
                projection_input(value, 201, 21, 1, &change, 1, 0, 0);
            gm_live_budget_drain(value->budget);
            double before[4], memory[6];
            memcpy(before, gm_live_history_projection_info(value), sizeof(before));
            memcpy(memory, gm_live_history_memory(), sizeof(memory));
            uint64_t sequence = live_sequence;
            allocation_index = 0; fail_at = attempt;
            int result = gm_live_history_accept(value, bytes, mode);
            fail_at = 0;
            if (result) {
                ++failures; assert(result == 1 && sequence == live_sequence);
                assert(!memcmp(before, gm_live_history_projection_info(value), sizeof(before)));
                assert(!memcmp(memory, gm_live_history_memory(), sizeof(memory)));
                assert(!gm_live_budget_drain(value->budget)[0]);
                assert(!gm_live_history_accept(value, bytes, mode));
            }
            projection_count(value, mode ? 0 : 1);
            close_owner(value); empty_memory();
            if (!result) break;
        }
        assert(failures > 20 && failures < 1999);
    }
}
static void projection_diagnostics(void) {
    GmLiveHistory *value = owner(1, 1);
    Sample timeless = {.id=1,.flags=64,.time_basis=3};
    Sample timed = {.id=1};
    accept(value, 0, 0, 1, &timeless, 1);
    assert(!gm_live_history_input_error(value));
    uint32_t bytes = projection_input(value, 1, 1, 1, &timed, 1, 0, 0);
    assert(gm_live_history_accept(value, bytes, 0) < 0);
    assert(gm_live_history_input_error(value) == 1);
    assert(!gm_live_history_clock(value, 0));
    assert(gm_live_history_input_error(value) == 1);
    /* Empty latest membership leaves timeless evidence in retained history. */
    accept(value, 2, 2, 0, NULL, 0);
    bytes = projection_input(value, 3, 3, 1, &timed, 1, 0, 0);
    assert(gm_live_history_accept(value, bytes, 0) < 0);
    assert(gm_live_history_input_error(value) == 1);
    allocation_index = 0; fail_at = 1;
    assert(gm_live_history_accept(value, bytes, 0) == 1);
    fail_at = 0; assert(!gm_live_history_input_error(value));
    bytes = projection_input(value, 3, 3, 1, &timed, 1, 0, 0);
    driver_f64(value->log->store->input + 56 + 64, 91);
    assert(gm_live_history_accept(value, bytes, 0) < 0);
    assert(!gm_live_history_input_error(value));
    bytes = 56 + 100001 * 144;
    unsigned char *raw = gm_live_history_reserve(value, bytes); assert(raw); memset(raw, 0, bytes);
    driver_u32(raw, 1); driver_u32(raw + 8, bytes - 8); driver_u32(raw + 16, 100001);
    assert(gm_live_history_accept(value, bytes, 0) < 0);
    assert(gm_live_history_input_error(value) == 2);
    double memory[6], work[29];
    memcpy(memory, gm_live_history_memory(), sizeof(memory));
    memcpy(work, gm_live_history_observe(1), sizeof(work));
    allocation_index = 0; fail_at = 1;
    for (unsigned i = 0; i < 100; ++i) assert(gm_live_history_input_error(value) == 2);
    fail_at = 0;
    assert(!allocation_index && !memcmp(memory, gm_live_history_memory(), sizeof(memory)));
    assert(!memcmp(work, gm_live_history_observe(0), sizeof(work)));
    accept(value, 4, 4, 0, NULL, 0);
    assert(!gm_live_history_input_error(value));
    close_owner(value); empty_memory();
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "metadata")) projection_metadata();
    else if (!strcmp(argv[1], "diagnostics")) projection_diagnostics();
    else if (!strcmp(argv[1], "receipts")) projection_receipts();
    else if (!strcmp(argv[1], "full")) projection_full();
    else if (!strcmp(argv[1], "collections")) projection_collections();
    else if (!strcmp(argv[1], "allocation")) projection_allocation();
    else assert(0);
    puts("ok"); return 0;
}
