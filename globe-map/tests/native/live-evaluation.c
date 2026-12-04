#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned allocation_index, fail_at;
static void *test_malloc(size_t bytes) {
    if (fail_at && ++allocation_index == fail_at) return NULL;
    return malloc(bytes);
}
static void *test_calloc(size_t count, size_t bytes) {
    if (fail_at && ++allocation_index == fail_at) return NULL;
    return calloc(count, bytes);
}
#define malloc test_malloc
#define calloc test_calloc
#include "attributes.c"
#include "../../native/live-store.c"
#include "../../native/live-evaluation.c"
#undef malloc
#undef calloc

static void driver_u32(unsigned char *p, uint32_t value) { memcpy(p, &value, 4); }
static void driver_f64(unsigned char *p, double value) { memcpy(p, &value, 8); }
static double driver_read64(const unsigned char *p) { double value; memcpy(&value, p, 8); return value; }
typedef struct {
    double id, x, y, z, observed, end, issued, height;
    uint32_t flags, interpolation, kind, unit, reference, placement, time_basis;
} Sample;
static GmLivePointState observation(GmLiveStore *store, Sample sample) {
    uint32_t bytes = sample.flags & 16 ? 208 : 200;
    unsigned char *input = gm_live_store_reserve(store, bytes); assert(input);
    memset(input, 0, bytes); driver_u32(input, 1); driver_u32(input + 8, bytes - 8);
    driver_u32(input + 16, 1); driver_u32(input + 20, 1);
    driver_f64(input + 24, 3); driver_f64(input + 32, 2);
    unsigned char *row = input + 56;
    driver_u32(row, bytes - 56); driver_u32(row + 8, 1); driver_f64(row + 16, sample.id);
    driver_f64(row + 32, sample.observed); driver_f64(row + 40, sample.end); driver_f64(row + 48, sample.issued);
    driver_f64(row + 56, sample.x); driver_f64(row + 64, sample.y); driver_f64(row + 72, sample.z);
    driver_f64(row + 80, sample.height); driver_u32(row + 96, sample.flags);
    driver_u32(row + 124, sample.kind); driver_u32(row + 128, sample.interpolation); driver_u32(row + 132, sample.time_basis);
    if (sample.flags & 16) {
        driver_u32(row + 108, sample.reference ? sample.reference : 1); driver_u32(row + 112, 1);
        driver_u32(row + 116, sample.unit); driver_u32(row + 120, sample.placement); row[144] = 'x';
    }
    GmLiveAdmission *admission = gm_live_store_prepare(store, bytes); assert(admission);
    GmLiveReceipt *receipt = gm_live_admission_receipt(admission, 0);
    GmLiveReceiptRow value; assert(gm_live_receipt_row(receipt, 0, &value));
    assert(gm_live_observation_retain(value.observation));
    GmLivePointState state = {.observation = value.observation, .lifetime = 9, .present = 1};
    gm_live_receipt_info(receipt, &state.receipt);
    gm_live_admission_destroy(admission); return state;
}
static GmLiveEvaluationInfo metadata(void) {
    return (GmLiveEvaluationInfo){.time = 5, .received = 3, .event = 2, .generation = 1,
        .revision = 7, .has_time = 1, .has_received = 1, .has_event = 1, .clock = 1, .complete = 1};
}
static void empty_memory(void) {
    for (unsigned i = 0; i < 5; ++i) assert(gm_live_evaluation_memory()[i] == 0);
    for (unsigned i = 0; i < 10; ++i) assert(gm_live_store_memory()[i] == 0);
}
static void ownership(void) {
    GmLiveStore *store = gm_live_store_create(1000, 300000, 0);
    GmLiveEvaluationInput input = {.left = observation(store, (Sample){.id = 1, .x = 10, .y = 20, .z = 30})};
    GmLiveEvaluationInfo info = metadata(); int error = -99;
    GmLiveEvaluation *result = gm_live_evaluation_create(&info, &input, 1, -1, &error);
    assert(result && !error && gm_live_evaluation_count(result) == 1);
    assert(gm_live_evaluation_memory()[3] == sizeof(*result) + sizeof(EvaluationEntry) +
        result->bucket_count * sizeof(uint32_t) + 3 * sizeof(EvaluationAllocation));
    gm_live_observation_destroy(input.left.observation); gm_live_store_destroy(store);
    GmLiveEvaluationRow row;
    assert(gm_live_evaluation_row(result, 0, &row));
    assert(row.position[0] == 10 && row.position[1] == 20 && row.position[2] == 30 && row.lifetime == 9);
    GmHistoryId id = {.type = 1, .number = 1}; assert(gm_live_evaluation_find(result, &id) == 0);
    id.number = 2; assert(gm_live_evaluation_find(result, &id) == UINT32_MAX);
    const unsigned char *output = gm_live_evaluation_read(result, 0, 1); assert(output);
    assert(driver_read64(output + 8 + 56) == 10);
    assert(gm_live_evaluation_retain(result)); gm_live_evaluation_destroy(result);
    assert(gm_live_evaluation_row(result, 0, &row));
    assert(!gm_live_evaluation_read(result, 1, 1) && gm_live_evaluation_error(result) == -1);
    assert(driver_read64(output + 8 + 56) == 10);
    gm_live_evaluation_destroy(result); empty_memory();
}
static void charge(void) {
    GmLiveStore *store = gm_live_store_create(1000, 300000, 0);
    GmLiveEvaluationInput input = {.left = observation(store, (Sample){.id = 1, .x = 10, .y = 20, .z = 30})};
    GmLiveEvaluationInfo info = metadata(); int error;
    GmLiveEvaluation *result = gm_live_evaluation_create(&info, &input, 1, -1, &error); assert(result && !error);
    printf("%llu\n", (unsigned long long)gm_live_evaluation_bytes(result));
    gm_live_observation_destroy(input.left.observation); gm_live_store_destroy(store);
    gm_live_evaluation_destroy(result); empty_memory();
}
static void filtering(void) {
    GmLiveStore *store = gm_live_store_create(1000, 300000, 0);
    GmLiveEvaluationInput rows[4] = {
        {.left = observation(store, (Sample){.id = 1, .observed = 0, .end = 10, .flags = 2 | 4})},
        {.left = observation(store, (Sample){.id = 2, .observed = 0, .end = 5, .flags = 2 | 4})},
        {.left = observation(store, (Sample){.id = 3, .observed = 0, .end = 5, .flags = 2 | 4 | 64 | 128})},
        {.left = observation(store, (Sample){.id = 4, .observed = 0, .end = 4, .flags = 2 | 4 | 64, .time_basis = 3})}
    };
    GmLiveEvaluationInfo info = metadata(); info.expired_count = 2; int error;
    GmLiveEvaluation *result = gm_live_evaluation_create(&info, rows, 4, 5, &error);
    assert(result && !error && gm_live_evaluation_count(result) == 3 && gm_live_evaluation_info(result)[4] == 3);
    gm_live_evaluation_destroy(result);
    result = gm_live_evaluation_create(&info, rows, 4, 3, &error);
    assert(result && gm_live_evaluation_count(result) == 1 && gm_live_evaluation_info(result)[4] == 5);
    gm_live_evaluation_destroy(result);
    for (unsigned i = 0; i < 4; ++i) gm_live_observation_destroy(rows[i].left.observation);
    for (unsigned kind = 0; kind < 2; ++kind) {
        GmLiveEvaluationInput input = {.left = observation(store, (Sample){.id = 1, .observed = 4,
            .flags = 2 | 64, .kind = kind ? 0 : 1, .interpolation = kind ? 3 : 0})};
        info = metadata(); result = gm_live_evaluation_create(&info, &input, 1, -1, &error);
        assert(result && gm_live_evaluation_count(result) == 0 && gm_live_evaluation_info(result)[2] == 1);
        gm_live_evaluation_destroy(result); info.time = 4;
        result = gm_live_evaluation_create(&info, &input, 1, -1, &error);
        assert(result && gm_live_evaluation_count(result) == 1); gm_live_evaluation_destroy(result);
        gm_live_observation_destroy(input.left.observation);
    }
    for (unsigned status = 0; status < 4; ++status) {
        info = metadata(); info.status = status;
        result = gm_live_evaluation_create(&info, NULL, 0, -1, &error);
        assert(result && gm_live_evaluation_info(result)[2] == (status < 2 ? 1 : status));
        gm_live_evaluation_destroy(result);
    }
    gm_live_store_destroy(store); empty_memory();
}
static void interpolation(void) {
    for (unsigned mode = 0; mode < 7; ++mode) {
        GmLiveStore *store = gm_live_store_create(1000, 300000, 0);
        Sample left = {.id = 1, .x = 170}, right = {.id = 1, .x = -170};
        if (mode == 1) { left.flags = right.flags = 64; left.interpolation = right.interpolation = 1; }
        if (mode == 2) { left.x = 0; right.x = 180; }
        if (mode == 3) { left.flags = 64; left.interpolation = 2; }
        if (mode == 5) { left.flags = right.flags = 64 | 8; left.issued = 1; right.issued = 2; }
        if (mode == 6) { left.x = right.x = 10; left.y = right.y = 20; }
        GmLivePointState future = observation(store, right);
        GmLiveEvaluationInput input = {.left = observation(store, left), .right = &future, .start = 0, .end = 10};
        if (mode == 4) ++future.lifetime;
        GmLiveEvaluationInfo info = metadata(); int error;
        GmLiveEvaluation *result = gm_live_evaluation_create(&info, &input, 1, -1, &error); assert(result && !error);
        GmLiveEvaluationRow row; assert(gm_live_evaluation_row(result, 0, &row));
        int interpolated = mode == 0 || mode == 1 || mode == 6;
        assert(row.interpolated == (unsigned)interpolated);
        if (!mode) assert(fabs(fabs(row.position[0]) - 180) < 1e-10);
        else if (mode == 1) assert(row.position[0] == 0);
        else assert(row.position[0] == left.x);
        if (interpolated) assert(row.interpolation_start == 0 && row.interpolation_end == 10);
        gm_live_observation_destroy(input.left.observation); gm_live_observation_destroy(future.observation); gm_live_store_destroy(store);
        assert(gm_live_store_memory()[2] == (interpolated ? 2 : 1));
        assert(gm_live_evaluation_row(result, 0, &row));
        gm_live_evaluation_destroy(result); empty_memory();
    }
}
static void heights(void) {
    for (unsigned mode = 0; mode < 5; ++mode) {
        GmLiveStore *store = gm_live_store_create(1000, 300000, 0);
        Sample left = {.id = 1, .flags = 16 | 32, .height = 10}, right = {.id = 1, .x = 20};
        if (mode != 0) { right.flags = 16 | 32; right.height = 30; right.unit = mode == 1 || mode == 2; }
        if (mode == 4) { left.flags = 0; left.height = 0; }
        GmLivePointState future = observation(store, right);
        GmLiveEvaluationInput input = {.left = observation(store, left), .right = &future, .start = 0, .end = 10};
        GmLiveEvaluationInfo info = metadata(); info.time = mode < 2 ? 10 : mode == 4 ? 0 : 5; int error;
        GmLiveEvaluation *result = gm_live_evaluation_create(&info, &input, 1, -1, &error); assert(result && !error);
        GmLiveEvaluationRow row; assert(gm_live_evaluation_row(result, 0, &row));
        assert(row.interpolated == (mode == 2 ? 0u : 1u));
        assert(row.height.present == (mode == 4 ? 0u : 1u));
        if (mode == 0 || mode == 2) assert(row.height.value == 10 && row.height.unit == 0);
        if (mode == 1) assert(row.height.value == 30 && row.height.unit == 1);
        if (mode == 3) assert(row.height.value == 20);
        gm_live_observation_destroy(input.left.observation); gm_live_observation_destroy(future.observation); gm_live_store_destroy(store);
        gm_live_evaluation_destroy(result); empty_memory();
    }
}
static void normalized(void) {
    GmLiveStore *store = gm_live_store_create(1000, 300000, 0);
    GmLivePointState value = observation(store, (Sample){.id = -0.0, .x = -0.0, .y = -0.0, .z = -0.0,
        .observed = -0.0, .issued = -0.0, .height = -0.0, .flags = 2 | 8 | 16 | 32 | 64});
    for (unsigned normalized = 0; normalized < 2; ++normalized) {
        GmLiveEvaluationInput input = {.left = value, .right = &value, .start = 0, .end = 10};
        input.left.normalized = value.normalized = normalized;
        GmLiveEvaluationInfo info = metadata(); info.time = 0; int error;
        GmLiveEvaluation *result = gm_live_evaluation_create(&info, &input, 1, -1, &error); assert(result && !error);
        GmLiveEvaluationRow row; assert(gm_live_evaluation_row(result, 0, &row));
        assert(!!signbit(row.id.number) == !normalized && !!signbit(row.observed) == !normalized);
        assert(!!signbit(row.position[0]) == !normalized && !!signbit(row.height.value) == !normalized);
        assert(!!signbit(row.metadata.issued_time) == !normalized && row.interpolated);
        GmHistoryId zero = {.type = 1, .number = 0}; assert(gm_live_evaluation_find(result, &zero) == 0);
        gm_live_evaluation_destroy(result);
    }
    gm_live_observation_destroy(value.observation); gm_live_store_destroy(store); empty_memory();
}
static void invalid(void) {
    GmLiveStore *store = gm_live_store_create(1000, 300000, 0);
    GmLiveEvaluationInput rows[2] = {
        {.left = observation(store, (Sample){.id = 1})}, {.left = observation(store, (Sample){.id = 2})}
    };
    GmLiveEvaluationInfo info = metadata(); int error;
    uint64_t sequence = live_sequence; double memory[10]; memcpy(memory, gm_live_store_memory(), sizeof(memory));
    for (unsigned mode = 0; mode < 6; ++mode) {
        GmLiveEvaluationInput input[2] = {rows[0], rows[1]}; GmLiveEvaluationInfo metadata = info;
        if (mode == 0) input[1].left.lifetime = 0;
        if (mode == 1) input[1] = input[0];
        if (mode == 2) { input[1].right = &input[1].left; input[1].start = 10; input[1].end = 0; }
        if (mode == 3) metadata.time = NAN;
        if (mode == 4) input[1].left.normalized = 2;
        if (mode == 5) metadata.generation = EVALUATION_SAFE + 1;
        assert(!gm_live_evaluation_create(&metadata, input, 2, -1, &error));
        assert(error == (mode == 3 || mode == 5 ? -1 : -2));
        assert(live_sequence == sequence && !memcmp(memory, gm_live_store_memory(), sizeof(memory)));
        for (unsigned i = 0; i < 5; ++i) assert(gm_live_evaluation_memory()[i] == 0);
    }
    rows[0].left.observation->references = UINT32_MAX;
    assert(!gm_live_evaluation_create(&info, rows, 2, -1, &error) && error == 2);
    rows[0].left.observation->references = 1;
    GmLivePointState future = observation(store, (Sample){.id = 1, .x = 20});
    rows[0].right = &future; rows[0].end = 10;
    future.observation->references = UINT32_MAX;
    assert(!gm_live_evaluation_create(&info, rows, 2, -1, &error) && error == 2);
    assert(rows[0].left.observation->references == 1);
    future.observation->references = 1; rows[0].right = NULL;
    gm_live_observation_destroy(future.observation);
    GmLiveEvaluation *result = gm_live_evaluation_create(&info, rows, 2, -1, &error); assert(result);
    result->references = UINT32_MAX; assert(!gm_live_evaluation_retain(result)); result->references = 1;
    gm_live_evaluation_destroy(result);
    for (unsigned i = 0; i < 2; ++i) gm_live_observation_destroy(rows[i].left.observation);
    gm_live_store_destroy(store); empty_memory();
}
static void allocation(void) {
    unsigned failures = 0;
    for (unsigned attempt = 1; attempt < 100; ++attempt) {
        GmLiveStore *store = gm_live_store_create(1000, 300000, 0);
        GmLivePointState future[6]; GmLiveEvaluationInput inputs[6];
        for (unsigned i = 0; i < 6; ++i) {
            future[i] = observation(store, (Sample){.id = i, .x = 20});
            inputs[i] = (GmLiveEvaluationInput){.left = observation(store, (Sample){.id = i}),
                .right = future + i, .start = 0, .end = 10};
        }
        GmLiveEvaluationInfo info = metadata(); int error;
        double memory[10]; memcpy(memory, gm_live_store_memory(), sizeof(memory));
        allocation_index = 0; fail_at = attempt;
        GmLiveEvaluation *result = gm_live_evaluation_create(&info, inputs, 6, -1, &error); fail_at = 0;
        if (!result) {
            ++failures; assert(error == 1 && !memcmp(memory, gm_live_store_memory(), sizeof(memory)));
            for (unsigned i = 0; i < 5; ++i) assert(gm_live_evaluation_memory()[i] == 0);
            result = gm_live_evaluation_create(&info, inputs, 6, -1, &error); assert(result && !error);
        }
        const unsigned char *empty = gm_live_evaluation_read(result, 0, 0); assert(empty);
        allocation_index = 0; fail_at = 1;
        assert(!gm_live_evaluation_read(result, 0, 1) && gm_live_evaluation_error(result) == 1); fail_at = 0;
        assert(evaluation_u32(empty) == 0 && gm_live_evaluation_read(result, 0, 1));
        for (unsigned i = 0; i < 6; ++i) {
            gm_live_observation_destroy(inputs[i].left.observation); gm_live_observation_destroy(future[i].observation);
        }
        gm_live_store_destroy(store);
        gm_live_evaluation_destroy(result); empty_memory();
        if (attempt > failures) break;
    }
    assert(failures >= 4 && failures < 99);
}
static void capacity(void) {
    const uint32_t count = GM_LIVE_MAX_SUBJECTS;
    GmLiveStore *store = gm_live_store_create(1000, 300000, 0);
    uint32_t bytes = 56 + count * 144;
    unsigned char *input = gm_live_store_reserve(store, bytes); assert(input);
    memset(input, 0, bytes); driver_u32(input, 1); driver_u32(input + 8, bytes - 8);
    driver_u32(input + 16, count); driver_u32(input + 20, 1); driver_f64(input + 24, 3); driver_f64(input + 32, 2);
    for (uint32_t i = 0; i < count; ++i) {
        unsigned char *row = input + 56 + i * 144;
        driver_u32(row, 144); driver_u32(row + 8, 1); driver_f64(row + 16, i); driver_f64(row + 56, i);
        driver_f64(row + 32, i + 1 == count ? 5 : 0); driver_u32(row + 96, 2);
    }
    GmLiveAdmission *admission = gm_live_store_prepare(store, bytes); assert(admission);
    GmLiveReceipt *receipt = gm_live_admission_receipt(admission, 0);
    GmLiveEvaluationInput *rows = calloc(count + 1, sizeof(*rows)); assert(rows);
    GmLiveReceiptInfo provenance; gm_live_receipt_info(receipt, &provenance);
    for (uint32_t i = 0; i < count; ++i) {
        GmLiveReceiptRow row; assert(gm_live_receipt_row(receipt, i, &row));
        rows[i].left = (GmLivePointState){.observation = row.observation, .receipt = provenance, .lifetime = 9, .present = 1};
    }
    GmLiveEvaluationInfo info = metadata(); int error;
    double before[6]; memcpy(before, gm_live_evaluation_observe(1), sizeof(before));
    GmLiveEvaluation *result = gm_live_evaluation_create(&info, rows, count, -1, &error); assert(result && !error);
    assert(gm_live_evaluation_count(result) == count && gm_live_evaluation_memory()[2] == 0);
    assert(gm_live_evaluation_observe(1)[0] - before[0] == count && gm_live_evaluation_observe(1)[4] == before[4]);
    double compared = gm_live_evaluation_observe(1)[5]; GmHistoryId id = {.type = 1, .number = count - 1};
    assert(gm_live_evaluation_find(result, &id) == count - 1);
    assert(gm_live_evaluation_observe(1)[5] - compared < 100);
    assert(gm_live_evaluation_read(result, count - 1, 1));
    assert(gm_live_evaluation_observe(0)[4] - before[4] == 1);
    const unsigned char *previous_output=result->output;
    unsigned char previous_header[8]; memcpy(previous_header,previous_output,8);
    allocation_index=0; fail_at=1;
    assert(!gm_live_evaluation_read(result,0,count)&&gm_live_evaluation_error(result)==1); fail_at=0;
    assert(result->output==previous_output&&!memcmp(result->output,previous_header,8));
    GmLiveKey *key=result->rows[0].observation->id; uint32_t length=key->length; key->length=UINT32_MAX;
    assert(!gm_live_evaluation_read(result,0,1)&&gm_live_evaluation_error(result)==1);
    assert(result->output==previous_output&&!memcmp(result->output,previous_header,8)); key->length=length;
    assert(gm_live_evaluation_read(result,count-1,1));
    double retained = gm_live_evaluation_memory()[3];
    GmLiveEvaluation *small = gm_live_evaluation_create(&info, rows, count, 0, &error);
    assert(small && !error && gm_live_evaluation_count(small) == 1);
    assert(gm_live_evaluation_memory()[3] - retained < 4096);
    assert(gm_live_evaluation_info(small)[4] == count - 1);
    gm_live_evaluation_destroy(small);
    unsigned failures = 0;
    for (unsigned attempt = 1; attempt < 20; ++attempt) {
        double memory[10], owned[5]; memcpy(memory, gm_live_store_memory(), sizeof(memory));
        memcpy(owned, gm_live_evaluation_memory(), sizeof(owned));
        allocation_index = 0; fail_at = attempt;
        small = gm_live_evaluation_create(&info, rows, count, 0, &error); fail_at = 0;
        if (!small) {
            ++failures; assert(error == 1);
            assert(!memcmp(memory, gm_live_store_memory(), sizeof(memory)) && !memcmp(owned, gm_live_evaluation_memory(), sizeof(owned)));
            assert(gm_live_evaluation_find(result, &id) == count - 1);
            small = gm_live_evaluation_create(&info, rows, count, 0, &error); assert(small && !error);
        }
        assert(gm_live_evaluation_memory()[3] - retained < 4096);
        gm_live_evaluation_destroy(small);
        if (attempt > failures) break;
    }
    assert(failures >= 4 && failures < 19);
    assert(!gm_live_evaluation_create(&info, rows, UINT32_MAX, -1, &error) && error == 1);
    rows[count].left = observation(store, (Sample){.id=count,.x=15});
    GmLiveEvaluation *larger = gm_live_evaluation_create(&info, rows, count + 1, -1, &error);
    assert(larger && !error && gm_live_evaluation_count(larger) == count + 1);
    assert(gm_live_evaluation_read(larger, count, 1));
    id.number=count; assert(gm_live_evaluation_find(larger, &id) == count);
    gm_live_observation_destroy(rows[count].left.observation); gm_live_evaluation_destroy(larger);
    free(rows); gm_live_admission_destroy(admission); gm_live_store_destroy(store);
    GmLiveEvaluationRow row; assert(gm_live_evaluation_row(result, count - 1, &row) && row.position[0] == count - 1);
    gm_live_evaluation_destroy(result); empty_memory();
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "ownership")) ownership();
    else if (!strcmp(argv[1], "charge")) { charge(); return 0; }
    else if (!strcmp(argv[1], "filtering")) filtering();
    else if (!strcmp(argv[1], "interpolation")) interpolation();
    else if (!strcmp(argv[1], "heights")) heights();
    else if (!strcmp(argv[1], "normalized")) normalized();
    else if (!strcmp(argv[1], "invalid")) invalid();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "capacity")) capacity();
    else assert(0);
    puts("ok"); return 0;
}
