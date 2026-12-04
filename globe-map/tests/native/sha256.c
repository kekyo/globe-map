#include "sha256.h"
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static volatile unsigned allocations;
static volatile int tracking;
void *__real_malloc(size_t size);
void *__real_calloc(size_t count, size_t size);
void *__real_realloc(void *pointer, size_t size);
void *__wrap_malloc(size_t size) {
    if (tracking) ++allocations;
    return __real_malloc(size);
}
void *__wrap_calloc(size_t count, size_t size) {
    if (tracking) ++allocations;
    return __real_calloc(count, size);
}
void *__wrap_realloc(void *pointer, size_t size) {
    if (tracking) ++allocations;
    return __real_realloc(pointer, size);
}

static GmSha256 context;
static uint8_t chunk[4096], digest[32];
static unsigned updates, finishes;

static void expected_hex(const uint8_t *actual, const char *expected) {
    static const char hex[] = "0123456789abcdef";
    for (unsigned i = 0; i < 32; ++i) {
        assert(hex[actual[i] >> 4] == expected[i * 2]);
        assert(hex[actual[i] & 15] == expected[i * 2 + 1]);
    }
}

/** Reset a caller-owned state, with initialized padding for bytewise snapshots. */
void test_reset(void) {
    memset(&context, 0xa5, sizeof(context));
    allocations = updates = finishes = 0;
    tracking = 1;
    gm_sha256_reset(&context);
    tracking = 0;
    assert(context.used == 0 && context.total_bytes == 0);
}
/** Return a reusable input window; no public library test exports are added. */
uint8_t *test_input(void) { return chunk; }
/** Feed a window, then overwrite it to prove that no input pointer is retained. */
void test_push(uint32_t count) {
    assert(count <= sizeof(chunk));
    uint8_t before[sizeof(chunk)];
    memcpy(before, chunk, count);
    uint64_t previous = context.total_bytes;
    tracking = 1;
    assert(gm_sha256_update(&context, chunk, count));
    tracking = 0;
    assert(context.total_bytes == previous + count);
    assert(context.used == (context.total_bytes & 63));
    assert(memcmp(before, chunk, count) == 0);
    memset(chunk, 0x5a, count);
    ++updates;
}
/** Finish twice without changing the state or writing outside the 32-byte result. */
uint8_t *test_finish(void) {
    GmSha256 before;
    uint8_t guarded[34], repeated[32];
    memcpy(&before, &context, sizeof(before));
    memset(guarded, 0xa5, sizeof(guarded));
    tracking = 1;
    assert(gm_sha256_finish(&context, guarded + 1));
    assert(gm_sha256_finish(&context, repeated));
    tracking = 0;
    assert(memcmp(&before, &context, sizeof(before)) == 0);
    assert(guarded[0] == 0xa5 && guarded[33] == 0xa5);
    assert(memcmp(guarded + 1, repeated, sizeof(repeated)) == 0);
    memcpy(digest, repeated, sizeof(digest));
    finishes += 2;
    assert(allocations == 0);
    return digest;
}
/** Observed direct malloc/calloc/realloc calls during production operations. */
uint32_t test_allocations(void) { return allocations; }
/** Number of successful input calls in the current message. */
uint32_t test_updates(void) { return updates; }
/** Number of successful finish calls, including repeated prefix finishes. */
uint32_t test_finishes(void) { return finishes; }

/** Cross the 32-bit bit-length boundary with a fixed 4 KiB repeated window. */
uint8_t *test_large(void) {
    test_reset();
    for (unsigned i = 0; i < sizeof(chunk); ++i)
        chunk[i] = (uint8_t)(i * 17 + 3);
    tracking = 1;
    for (uint32_t i = 0; i < 131072; ++i) {
        assert(gm_sha256_update(&context, chunk, sizeof(chunk)));
        ++updates;
    }
    const uint8_t last = 0x7f;
    assert(gm_sha256_update(&context, &last, 1));
    ++updates;
    tracking = 0;
    assert(context.total_bytes == UINT64_C(536870913) && context.used == 1);
    return test_finish();
}

/** Check nulls, reset/continuation, output atomicity and simulated length limits. */
void test_contract(void) {
    /* Verify the link wrappers actually see all three allocation entry points. */
    allocations = 0;
    tracking = 1;
    void *volatile probe = malloc(7);
    assert(probe);
    probe = realloc(probe, 19);
    assert(probe);
    free(probe);
    probe = calloc(3, 7);
    assert(probe);
    free(probe);
    tracking = 0;
    assert(allocations == 3);

    test_reset();
    GmSha256 before;
    uint8_t output[32], untouched[32], byte = 0x37;
    memset(output, 0x5a, sizeof(output));
    memcpy(untouched, output, sizeof(output));
    tracking = 1;
    gm_sha256_reset(NULL);
    assert(!gm_sha256_update(NULL, NULL, 0));
    assert(!gm_sha256_update(NULL, &byte, 1));
    assert(!gm_sha256_finish(NULL, output));
    assert(memcmp(output, untouched, sizeof(output)) == 0);
    memcpy(&before, &context, sizeof(before));
    assert(gm_sha256_update(&context, NULL, 0));
    assert(gm_sha256_update(&context, &byte, 0));
    assert(!gm_sha256_update(&context, NULL, 1));
    assert(!gm_sha256_finish(&context, NULL));
    assert(memcmp(&before, &context, sizeof(before)) == 0);
    tracking = 0;
    expected_hex(test_finish(),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    chunk[0] = 'a'; test_push(1);
    expected_hex(test_finish(),
        "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb");
    chunk[0] = 'b'; chunk[1] = 'c'; test_push(2);
    expected_hex(test_finish(),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    test_reset();
    memcpy(chunk, "discarded", 9); test_push(9);
    test_reset();
    memcpy(chunk, "abc", 3); test_push(3);
    expected_hex(test_finish(),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

    /* Only this boundary fixture edits private state: no exabyte allocation or
       enormous read is performed. The consistent suffix length is preserved. */
    const uint64_t limit = UINT64_MAX / 8;
    test_reset();
    context.total_bytes = limit - 1;
    context.used = (uint32_t)(context.total_bytes & 63);
    memset(context.block, 0x6b, sizeof(context.block));
    memcpy(&before, &context, sizeof(before));
    tracking = 1;
    assert(!gm_sha256_update(&context, &byte, 2));
    assert(!gm_sha256_update(&context, &byte, UINT32_MAX));
    assert(memcmp(&before, &context, sizeof(before)) == 0);
    assert(gm_sha256_update(&context, &byte, 1));
    assert(context.total_bytes == limit && context.used == 63);
    memcpy(&before, &context, sizeof(before));
    assert(!gm_sha256_update(&context, &byte, 1));
    assert(!gm_sha256_update(&context, NULL, 1));
    assert(gm_sha256_update(&context, NULL, 0));
    assert(memcmp(&before, &context, sizeof(before)) == 0);
    assert(gm_sha256_finish(&context, output));
    assert(memcmp(&before, &context, sizeof(before)) == 0);
    tracking = 0;
    assert(allocations == 0);
    test_finish();
    context.total_bytes = limit + 1;
    context.used = (uint32_t)(context.total_bytes & 63);
    memcpy(&before, &context, sizeof(before));
    memcpy(output, untouched, sizeof(output));
    tracking = 1;
    assert(!gm_sha256_update(&context, &byte, 1));
    assert(!gm_sha256_finish(&context, output));
    tracking = 0;
    assert(memcmp(output, untouched, sizeof(output)) == 0);
    assert(memcmp(&before, &context, sizeof(before)) == 0);
    assert(allocations == 0);
    for (unsigned invalid = 0; invalid < 2; ++invalid) {
        test_reset();
        context.used = invalid ? 1 : 64;
        memcpy(&before, &context, sizeof(before));
        memcpy(output, untouched, sizeof(output));
        tracking = 1;
        assert(!gm_sha256_update(&context, &byte, 1));
        assert(!gm_sha256_update(&context, NULL, 0));
        assert(!gm_sha256_finish(&context, output));
        tracking = 0;
        assert(memcmp(output, untouched, sizeof(output)) == 0);
        assert(memcmp(&before, &context, sizeof(before)) == 0);
        assert(allocations == 0);
    }
    test_reset();
}

#ifndef __EMSCRIPTEN__
static void print_hex(const uint8_t *bytes) {
    for (unsigned i = 0; i < 32; ++i) printf("%02x", bytes[i]);
}
static uint32_t read32(const uint8_t *bytes) {
    return (uint32_t)bytes[0] | (uint32_t)bytes[1] << 8 |
        (uint32_t)bytes[2] << 16 | (uint32_t)bytes[3] << 24;
}
int main(int argc, char **argv) {
    assert(argc == 1 || argc == 2);
    test_contract();
    if (argc == 1) {
        puts("ok contract allocations=0");
        return 0;
    }
    if (strcmp(argv[1], "large") == 0) {
        print_hex(test_large());
        printf(" %u %u %u\n", allocations, updates, finishes);
        return 0;
    }
    FILE *file = fopen(argv[1], "rb");
    assert(file);
    uint8_t header[8];
    size_t header_size;
    while ((header_size = fread(header, 1, sizeof(header), file)) != 0) {
        assert(header_size == sizeof(header));
        uint32_t length = read32(header), schedule = read32(header + 4);
        uint32_t offset = 0, window = 0, halfway = length / 2;
        uint8_t prefix[32];
        test_reset();
        if (!halfway) memcpy(prefix, test_finish(), sizeof(prefix));
        while (offset < length) {
            static const uint32_t chunks[] = {1, 31, 64, 65, 4096, 7};
            uint32_t count = schedule ? schedule : chunks[window++ % 6];
            if (count > sizeof(chunk)) count = sizeof(chunk);
            if (count > length - offset) count = length - offset;
            if (offset < halfway && count > halfway - offset) count = halfway - offset;
            assert(fread(chunk, 1, count, file) == count);
            test_push(count);
            offset += count;
            if (offset == halfway) memcpy(prefix, test_finish(), sizeof(prefix));
        }
        test_finish();
        print_hex(digest); putchar(' '); print_hex(prefix);
        printf(" %u %u %u\n", allocations, updates, finishes);
    }
    assert(feof(file) && !ferror(file));
    assert(fclose(file) == 0);
    return 0;
}
#endif
