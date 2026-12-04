#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int fail_after = -1, allocations;
static int reject_allocation(void) { return fail_after >= 0 && allocations++ == fail_after; }
static void *checked_malloc(size_t bytes) { return reject_allocation() ? NULL : malloc(bytes); }
static void *checked_calloc(size_t count, size_t bytes) { return reject_allocation() ? NULL : calloc(count, bytes); }
#define malloc checked_malloc
#define calloc checked_calloc
#include "attributes.c"
#undef malloc
#undef calloc

static uint32_t entry(unsigned char *out, const char *key, uint32_t type, const void *value, uint32_t length) {
    uint32_t key_length = (uint32_t)strlen(key), size = (16 + key_length + length + 7u) & ~7u;
    memset(out, 0, size);
    put32(out, size); put32(out + 4, key_length); put32(out + 8, type); put32(out + 12, length);
    memcpy(out + 16, key, key_length);
    if (length) memcpy(out + 16 + key_length, value, length);
    return size;
}

static GmAttributes *snapshot(const unsigned char *data, uint32_t length) {
    GmAttributes *result = NULL;
    assert(gm_attributes_static(data, length, &result) == 1);
    return result;
}

static GmValue numeric(const GmAttributes *attributes, const char *key) {
    unsigned char name[128] = {0};
    entry(name, key, 1, NULL, 0);
    const unsigned char *item = find(attributes->data, attributes->length, name);
    assert(item && u32(item + 8) == 5);
    GmValue value;
    memcpy(&value, item + 16 + strlen(key), sizeof(value));
    return value;
}

static void difference_targets(int mode) {
    unsigned char input[256] = {0}, configuration[GM_ITEM_SIZE] = {0}, output[256];
    put32(configuration + GM_ITEM_FLAGS, GM_ITEM_HAS_VALUE | GM_ITEM_SET);
    put32(configuration + GM_ITEM_MODE, (uint32_t)mode);
    double duration = 20; memcpy(configuration + GM_ITEM_DURATION, &duration, 8);
    uint32_t length = entry(input, "x", 5, configuration, GM_ITEM_SIZE);
    length += entry(input + length, "y", 5, configuration, GM_ITEM_SIZE);
    GmAttributes *initial = NULL, *current = NULL, *next = NULL;
    assert(gm_attributes_patch(NULL, input, length, 0, 1, &initial) == 1);
    double target = 10;
    length = entry(input, "x", 3, &target, 8);
    length += entry(input + length, "y", 3, &target, 8);
    assert(gm_attributes_patch(initial, input, length, 0, 0, &current) == 1);
    gm_attributes_destroy(initial);
    assert(gm_attributes_tick(current, 5) & 1);
    GmValue old_x = numeric(current, "x"), old_y = numeric(current, "y");
    assert(old_x.target == 10 && old_x.current != old_x.target);
    assert(old_x.resolved == (mode == 2 ? 20 : 10));
    length = entry(input, "x", 3, &target, 8);
    target = 20; length += entry(input + length, "y", 3, &target, 8);
    GmAttributes *wanted = snapshot(input, length);
    uint32_t comparisons = 0;
    uint32_t required = gm_attributes_difference(current, wanted, NULL, 0, &comparisons);
    assert(required == 32 && comparisons > 0);
    assert(gm_attributes_difference(current, wanted, output, sizeof(output), NULL) == required);
    assert(gm_attributes_validate(output, required) && output[16] == 'y');
    assert(gm_attributes_patch(current, output, required, 5, 0, &next) == 1);
    GmValue x = numeric(next, "x"), y = numeric(next, "y");
    assert(x.target == old_x.target && x.start == old_x.start && x.duration == old_x.duration);
    assert(x.previous == old_x.previous && x.resolved == old_x.resolved && x.current == old_x.current);
    assert(y.target == 20 && y.previous == 10 && y.start == 5 && y.from == old_y.current);
    assert(y.configuration.mode == (uint32_t)mode && y.configuration.duration == 20 && y.duration == 20);
    assert(gm_attributes_tick(next, 10) & 1);
    x = numeric(next, "x"); y = numeric(next, "y");
    assert(x.current == (mode == 2 ? 10 : 5));
    assert(y.current == (mode == 2 ? 11.25 : 6.875));
    assert(gm_attributes_difference(next, wanted, NULL, 0, NULL) == 0);
    gm_attributes_destroy(next); gm_attributes_destroy(current); gm_attributes_destroy(wanted);
}

static void difference_scalars(void) {
    unsigned char input[512] = {0}, output[512];
    double zero = 0;
    unsigned char boolean = 1;
    uint32_t length = entry(input, "", 1, NULL, 0);
    length += entry(input + length, "数値", 3, &zero, 8);
    length += entry(input + length, "flag", 2, &boolean, 1);
    length += entry(input + length, "label", 4, "old", 3);
    length += entry(input + length, "removed", 1, NULL, 0);
    GmAttributes *current = snapshot(input, length);
    length = entry(input, "label", 4, "新値", (uint32_t)strlen("新値"));
    zero = -0.0; length += entry(input + length, "数値", 3, &zero, 8);
    boolean = 0; length += entry(input + length, "flag", 2, &boolean, 1);
    length += entry(input + length, "", 1, NULL, 0);
    length += entry(input + length, "追加", 4, "", 0);
    GmAttributes *wanted = snapshot(input, length), *next = NULL;
    uint32_t required = gm_attributes_difference(current, wanted, output, sizeof(output), NULL);
    assert(required && required != UINT32_MAX && gm_attributes_validate(output, required));
    uint32_t records = 0, removals = 0;
    for (uint32_t at = 0; at < required; at += u32(output + at)) {
        ++records; removals += u32(output + at + 8) == 0;
    }
    assert(records == 4 && removals == 1);
    assert(gm_attributes_patch(current, output, required, 0, 0, &next) == 1);
    assert(gm_attributes_equal(next, wanted, 0));
    assert(gm_attributes_difference(next, wanted, NULL, 0, NULL) == 0);
    assert(gm_attributes_difference(wanted, wanted, NULL, 0, NULL) == 0);
    gm_attributes_destroy(current); gm_attributes_destroy(next); gm_attributes_destroy(wanted);
}

static void difference_capacity(void) {
    unsigned char input[32], output[128], untouched[128];
    double value = 1;
    uint32_t length = entry(input, "x", 3, &value, 8);
    GmAttributes *current = snapshot(input, length);
    value = 2; entry(input, "x", 3, &value, 8);
    GmAttributes *wanted = snapshot(input, length), *mutable = NULL;
    memset(output, 0xa5, sizeof(output)); memcpy(untouched, output, sizeof(output));
    uint32_t comparisons = 99;
    assert(gm_attributes_difference(current, wanted, NULL, 0, &comparisons) == 32 && comparisons == 3);
    assert(gm_attributes_difference(current, wanted, output, 31, &comparisons) == 32 && comparisons == 3);
    assert(!memcmp(output, untouched, sizeof(output)));
    assert(gm_attributes_difference(current, wanted, output, 32, &comparisons) == 32 && comparisons == 6);
    assert(!memcmp(output + 32, untouched + 32, sizeof(output) - 32));
    assert(gm_attributes_difference(current, current, output, 0, &comparisons) == 0 && comparisons == 3);
    assert(gm_attributes_patch(NULL, input, length, 0, 1, &mutable) == 1);
    memcpy(output, untouched, sizeof(output));
    assert(gm_attributes_difference(current, mutable, output, sizeof(output), &comparisons) == UINT32_MAX);
    assert(comparisons == 0 && !memcmp(output, untouched, sizeof(output)));
    assert(gm_attributes_difference(NULL, NULL, output, sizeof(output), &comparisons) == 0 && comparisons == 0);
    assert(!memcmp(output, untouched, sizeof(output)));
    assert(gm_attributes_difference(NULL, wanted, output, sizeof(output), &comparisons) == 32 && comparisons == 0);
    assert(gm_attributes_difference(current, NULL, output, sizeof(output), &comparisons) == 24 && comparisons == 0);
    assert(u32(output + 8) == 0 && gm_attributes_validate(output, 24));
    GmAttributes *empty = NULL;
    assert(gm_attributes_patch(current, output, 24, 0, 0, &empty) == 1);
    assert(gm_attributes_write(empty, NULL, 0, 0, 0) == 0);
    gm_attributes_destroy(empty); gm_attributes_destroy(mutable);
    gm_attributes_destroy(current); gm_attributes_destroy(wanted);
}

static void difference_no_allocation(void) {
    unsigned char input[64], output[64]; double value = 1;
    uint32_t length = entry(input, "x", 3, &value, 8);
    GmAttributes *current = snapshot(input, length);
    value = 2; entry(input, "x", 3, &value, 8);
    GmAttributes *wanted = snapshot(input, length);
    fail_after = 0; allocations = 0;
    assert(gm_attributes_difference(current, wanted, NULL, 0, NULL) == 32);
    assert(gm_attributes_difference(current, wanted, output, sizeof(output), NULL) == 32);
    assert(allocations == 0);
    fail_after = -1;
    gm_attributes_destroy(current); gm_attributes_destroy(wanted);
}

static void difference_overflow(void) {
    unsigned char input[32], output[64], untouched[64]; double value = 1;
    uint32_t length = entry(input, "y", 3, &value, 8);
    GmAttributes *current = snapshot(input, length);
    entry(input, "x", 3, &value, 8);
    GmAttributes *wanted = snapshot(input, length);
    // A large padded record needs no padding reads during measurement. Model
    // its extent without allocating four GiB to verify total-size arithmetic.
    GmAttributes padded = *wanted;
    padded.length = UINT32_MAX - 7u;
    padded.data = input;
    put32(input, padded.length);
    memset(output, 0xa5, sizeof(output)); memcpy(untouched, output, sizeof(output));
    assert(gm_attributes_difference(current, &padded, NULL, 0, NULL) == UINT32_MAX);
    assert(gm_attributes_difference(current, &padded, output, sizeof(output), NULL) == UINT32_MAX);
    assert(!memcmp(output, untouched, sizeof(output)));
    gm_attributes_destroy(current); gm_attributes_destroy(wanted);
}

static void memory_sharing(void) {
    const double *memory = gm_attributes_memory();
    assert(memory && memory[0] == 0 && memory[1] == 0);
    unsigned char input[64]; double value = 3;
    uint32_t length = entry(input, "x", 3, &value, sizeof(value));
    GmAttributes *attributes = snapshot(input, length);
    size_t bytes = sizeof(GmAttributes) + length;
    assert(memory[0] == 1 && memory[1] == (double)bytes);
    assert(gm_attributes_bytes(attributes) == bytes);
    assert(gm_attributes_retain(attributes) && gm_attributes_retain(attributes));
    assert(gm_attributes_retain(NULL)); gm_attributes_destroy(NULL);
    assert(memory[0] == 1 && memory[1] == (double)bytes);
    gm_attributes_destroy(attributes); gm_attributes_destroy(attributes);
    assert(memory[0] == 1 && memory[1] == (double)bytes);
    fail_after = 0; allocations = 0;
    assert(gm_attributes_memory() == memory);
    assert(gm_attributes_write(attributes, NULL, 0, 0, 0) == length);
    assert(!gm_attributes_tick(attributes, 100));
    assert(!allocations); fail_after = -1;
    gm_attributes_destroy(attributes);
    assert(memory[0] == 0 && memory[1] == 0);
    assert(gm_attributes_static(NULL, 0, &attributes) == 1 && !attributes);
    assert(memory[0] == 0 && memory[1] == 0);
}

static void memory_patch(void) {
    unsigned char input[64]; double value = 1;
    uint32_t length = entry(input, "x", 3, &value, sizeof(value));
    GmAttributes *previous = snapshot(input, length), *next = NULL;
    size_t old_bytes = gm_attributes_bytes(previous);
    value = 2; entry(input, "y", 3, &value, sizeof(value));
    assert(gm_attributes_patch(previous, input, length, 0, 0, &next) == 1);
    const double *memory = gm_attributes_memory();
    assert(memory[0] == 2);
    assert(memory[1] == (double)(old_bytes + gm_attributes_bytes(next)));
    assert(gm_attributes_write(next, NULL, 0, 0, 0) == 2 * length);
    assert(gm_attributes_write(previous, NULL, 0, 0, 0) == length);
    assert(!gm_attributes_retain(next));
    gm_attributes_destroy(previous);
    assert(memory[0] == 1 && memory[1] == (double)gm_attributes_bytes(next));
    gm_attributes_destroy(next);
    assert(memory[0] == 0 && memory[1] == 0);
}

static void memory_failures(void) {
    unsigned char input[64]; double value = 1;
    uint32_t length = entry(input, "x", 3, &value, sizeof(value));
    GmAttributes *previous = snapshot(input, length);
    const double *memory = gm_attributes_memory();
    double baseline = memory[1];
    assert(memory[0] == 1 && baseline == (double)gm_attributes_bytes(previous));
    for (int patch = 0; patch <= 1; ++patch) {
        for (int failure = 0; failure < (patch ? 3 : 2); ++failure) {
            GmAttributes *result = previous;
            fail_after = failure; allocations = 0;
            int status = patch ? gm_attributes_patch(previous, input, length, 0, 0, &result) :
                gm_attributes_static(input, length, &result);
            assert(!status && result == previous);
            /* A failed data allocation still attempts active allocation, so
             * cleanup must release and uncharge that successful allocation. */
            assert(allocations == (patch && failure ? 3 : failure + 1));
            fail_after = -1;
            assert(memory[0] == 1 && memory[1] == baseline);
            status = patch ? gm_attributes_patch(previous, input, length, 0, 0, &result) :
                gm_attributes_static(input, length, &result);
            assert(status == 1 && result != previous);
            assert(memory[0] == 2 && memory[1] == baseline + (double)gm_attributes_bytes(result));
            gm_attributes_destroy(result);
            assert(memory[0] == 1 && memory[1] == baseline);
        }
    }
    gm_attributes_destroy(previous);
    assert(memory[0] == 0 && memory[1] == 0);
}

static void memory_invalid(void) {
    unsigned char input[128], command[GM_ITEM_SIZE] = {0}; double value = 1;
    uint32_t length = entry(input, "x", 3, &value, sizeof(value));
    GmAttributes *previous = snapshot(input, length), *result = previous;
    const double *memory = gm_attributes_memory(); double baseline = memory[1];
    put32(command + GM_ITEM_FLAGS, GM_ITEM_HAS_VALUE | GM_ITEM_SET);
    put32(command + GM_ITEM_MODE, UINT32_MAX);
    length = entry(input, "x", 5, command, sizeof(command));
    assert(gm_attributes_static(input, length, &result) == -1 && result == previous);
    /* Derived validation rejects after creating all three patch allocations. */
    fail_after = 10; allocations = 0;
    assert(gm_attributes_patch(previous, input, length, 0, 0, &result) == -1);
    assert(result == previous && allocations == 3); fail_after = -1;
    assert(memory[0] == 1 && memory[1] == baseline);
    previous->references = UINT32_MAX;
    assert(!gm_attributes_retain(previous));
    assert(memory[0] == 1 && memory[1] == baseline);
    previous->references = 1; gm_attributes_destroy(previous);
    assert(memory[0] == 0 && memory[1] == 0);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    unsigned char input[32] = {0};
    put32(input, 32); put32(input + 4, 1); put32(input + 8, 3); put32(input + 12, 8);
    input[16] = 'x'; double value = 25; memcpy(input + 17, &value, 8);
    if (!strcmp(argv[1], "sharing")) {
        GmAttributes *a = NULL; assert(gm_attributes_static(input, sizeof(input), &a) == 1 && a);
        assert(gm_attributes_bytes(a) == sizeof(GmAttributes) + sizeof(input));
        assert(gm_attributes_retain(a)); gm_attributes_destroy(a);
        input[16] = 'y';
        unsigned char output[32] = {0};
        assert(gm_attributes_write(a, output, 0, 0, 0) == 32 && output[16] == 'x');
        assert(gm_attributes_tick(a, 1000) == 0);
        GmAttributes *patched = NULL;
        assert(gm_attributes_patch(a, input, sizeof(input), 0, 0, &patched) == 1);
        assert(gm_attributes_write(patched, NULL, 0, 0, 0) == 64);
        assert(gm_attributes_write(a, output, 0, 0, 0) == 32 && output[16] == 'x');
        gm_attributes_destroy(patched); gm_attributes_destroy(a);
        assert(gm_attributes_static(NULL, 0, &a) == 1 && !a);
        assert(gm_attributes_retain(NULL) && gm_attributes_bytes(NULL) == 0);
    } else if (!strcmp(argv[1], "validation")) {
        GmAttributes *a = NULL; assert(gm_attributes_static(input, sizeof(input), &a) == 1);
        GmAttributes *result = a;
        assert(gm_attributes_static(NULL, 32, &result) == -1 && result == a);
        unsigned char dynamic[88] = {0};
        put32(dynamic, sizeof(dynamic)); put32(dynamic + 4, 1); put32(dynamic + 8, 5);
        put32(dynamic + 12, GM_ITEM_SIZE); dynamic[16] = 'x';
        put32(dynamic + 17 + GM_ITEM_FLAGS, GM_ITEM_HAS_VALUE);
        assert(gm_attributes_validate(dynamic, sizeof(dynamic)));
        assert(gm_attributes_static(dynamic, sizeof(dynamic), &result) == -1 && result == a);
        unsigned char removed[24] = {0};
        put32(removed, sizeof(removed)); put32(removed + 4, 1); removed[16] = 'x';
        assert(gm_attributes_static(removed, sizeof(removed), &result) == -1 && result == a);
        gm_attributes_destroy(a);
    } else if (!strcmp(argv[1], "allocation")) {
        GmAttributes *a = NULL; assert(gm_attributes_static(input, sizeof(input), &a) == 1);
        for (int failure = 0; failure < 2; ++failure) {
            GmAttributes *result = a; fail_after = failure; allocations = 0;
            assert(gm_attributes_static(input, sizeof(input), &result) == 0 && result == a);
            fail_after = -1;
            assert(gm_attributes_write(a, NULL, 0, 0, 0) == 32);
        }
        gm_attributes_destroy(a);
    } else if (!strcmp(argv[1], "overflow")) {
        GmAttributes *a = NULL; assert(gm_attributes_static(input, sizeof(input), &a) == 1);
        a->references = UINT32_MAX;
        assert(!gm_attributes_retain(a) && a->references == UINT32_MAX);
        a->references = 1; gm_attributes_destroy(a);
        assert(gm_attributes_patch(NULL, input, sizeof(input), 0, 1, &a) == 1);
        assert(!gm_attributes_retain(a)); gm_attributes_destroy(a);
    } else if (!strcmp(argv[1], "difference-targets")) difference_targets(1);
    else if (!strcmp(argv[1], "difference-feedforward")) difference_targets(2);
    else if (!strcmp(argv[1], "difference-scalars")) difference_scalars();
    else if (!strcmp(argv[1], "difference-capacity")) difference_capacity();
    else if (!strcmp(argv[1], "difference-allocation")) difference_no_allocation();
    else if (!strcmp(argv[1], "difference-overflow")) difference_overflow();
    else if (!strcmp(argv[1], "memory-sharing")) memory_sharing();
    else if (!strcmp(argv[1], "memory-patch")) memory_patch();
    else if (!strcmp(argv[1], "memory-failures")) memory_failures();
    else if (!strcmp(argv[1], "memory-invalid")) memory_invalid();
    else return 2;
    assert(gm_attributes_memory()[0] == 0 && gm_attributes_memory()[1] == 0);
    puts("ok"); return 0;
}
