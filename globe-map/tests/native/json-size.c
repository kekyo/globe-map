#include "json-size.h"

#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int tracking;
static unsigned allocations;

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

static void numbers(void) {
    assert(gm_json_number_size(0) == 1);
    assert(gm_json_number_size(-0.0) == 1);
    assert(gm_json_number_size(NAN) == 4);
    assert(gm_json_number_size(INFINITY) == 4);
    assert(gm_json_number_size(-INFINITY) == 4);
    assert(gm_json_number_size(0.000001) == 8);
    assert(gm_json_number_size(0.0000001) == 4);
    assert(gm_json_number_size(1e20) == 21);
    assert(gm_json_number_size(1e21) == 5);
    assert(gm_json_number_size(-1.5e21) == 8);
    assert(gm_json_number_size(1000000000000000100.0) == 19);
    assert(gm_json_number_size(DBL_MAX) == 23);
    assert(gm_json_number_size(-DBL_MAX) == 24);
    assert(gm_json_number_size(nextafter(0, 1)) == 6);
    assert(gm_json_number_size(-0.0000010000000000000002) == 25);
}

static void strings(void) {
    const unsigned char escaped[] = {0, 8, 9, 10, 12, 13, 31, '"', '\\', '/'};
    const uint16_t wide[] = {0, 8, 9, 10, 12, 13, 31, '"', '\\', '/'};
    assert(gm_json_utf8_size(NULL, 0) == 2);
    assert(gm_json_utf16_size(NULL, 0) == 2);
    assert(gm_json_utf8_size(escaped, sizeof(escaped)) == 29);
    assert(gm_json_utf16_size(wide, sizeof(wide) / sizeof(*wide)) == 29);
    const unsigned char scalars[] = {0x7f, 0xc2, 0x80, 0xdf, 0xbf, 0xe0, 0xa0,
        0x80, 0xed, 0x9f, 0xbf, 0xee, 0x80, 0x80, 0xef, 0xbf, 0xbf, 0xf0,
        0x90, 0x80, 0x80, 0xf4, 0x8f, 0xbf, 0xbf, 0xe2, 0x80, 0xa8, 0xe2,
        0x80, 0xa9, 0xef, 0xbb, 0xbf};
    assert(gm_json_utf8_size(scalars, sizeof(scalars)) == sizeof(scalars) + 2);
    const uint16_t pairs[] = {0xd800, 0xdc00, 0xdbff, 0xdfff};
    const uint16_t singles[] = {0xd800, 'x', 0xdfff, 0xdc00, 0xdbff};
    const uint16_t mixed[] = {0xd800, 0xd800, 0xdc00, 0xdc00};
    assert(gm_json_utf16_size(pairs, 4) == 10);
    assert(gm_json_utf16_size(singles, 5) == 27);
    assert(gm_json_utf16_size(mixed, 4) == 18);
}

static void invalid(void) {
    const unsigned char bytes[][5] = {
        {1, 0x80}, {1, 0xbf}, {2, 0xc0, 0x80}, {2, 0xc1, 0xbf}, {1, 0xc2},
        {2, 0xc2, 0x7f}, {3, 0xe0, 0x9f, 0xbf}, {3, 0xed, 0xa0, 0x80},
        {3, 0xed, 0xbf, 0xbf}, {1, 0xef}, {2, 0xef, 0xbf}, {3, 0xef, 0xbf, 0x7f},
        {4, 0xf0, 0x8f, 0xbf, 0xbf}, {4, 0xf4, 0x90, 0x80, 0x80},
        {4, 0xf5, 0x80, 0x80, 0x80}, {1, 0xf0}, {2, 0xf0, 0x90},
        {3, 0xf0, 0x90, 0x80}, {4, 0xf0, 0x90, 0x80, 0x7f},
        {1, 0xf8}, {1, 0xfc}, {1, 0xfe}, {1, 0xff},
    };
    assert(gm_json_utf8_size(NULL, 1) == GM_JSON_SIZE_INVALID);
    assert(gm_json_utf16_size(NULL, 1) == GM_JSON_SIZE_INVALID);
    assert(gm_json_utf8_size(NULL, UINT32_MAX) == GM_JSON_SIZE_INVALID);
    assert(gm_json_utf16_size(NULL, UINT32_MAX) == GM_JSON_SIZE_INVALID);
    for (size_t index = 0; index < sizeof(bytes) / sizeof(*bytes); ++index) {
        assert(gm_json_utf8_size(bytes[index] + 1, bytes[index][0]) == GM_JSON_SIZE_INVALID);
        unsigned char tail[8] = {'a', 0, 0, 0, 0};
        memcpy(tail + 1, bytes[index] + 1, bytes[index][0]);
        assert(gm_json_utf8_size(tail, bytes[index][0] + 1) == GM_JSON_SIZE_INVALID);
    }
}

static void allocation(void) {
    tracking = 1;
    numbers();
    strings();
    invalid();
    for (int power = -1074; power <= 1023; ++power) {
        uint64_t size = gm_json_number_size(ldexp(1, power));
        assert(size > 0 && size <= 25);
    }
    tracking = 0;
    assert(allocations == 0);
}

/* Binary streams let Node compare actual JSON encodings without decimal
 * parsing in this driver changing the input's binary64 or UTF-16 value. */
static int number_stream(void) {
    double values[1024];
    unsigned char sizes[1024];
    size_t count;
    while ((count = fread(values, sizeof(*values), 1024, stdin))) {
        for (size_t index = 0; index < count; ++index) {
            uint64_t size = gm_json_number_size(values[index]);
            assert(size > 0 && size <= 25);
            sizes[index] = (unsigned char)size;
        }
        if (fwrite(sizes, 1, count, stdout) != count) return 1;
    }
    return ferror(stdin) || ferror(stdout);
}

static int string_stream(int utf16) {
    uint32_t length;
    while (fread(&length, sizeof(length), 1, stdin) == 1) {
        size_t unit = utf16 ? sizeof(uint16_t) : 1;
        if (length && unit > SIZE_MAX / length) return 1;
        void *input = length ? malloc((size_t)length * unit) : NULL;
        if (length && !input) return 1;
        if (length && fread(input, unit, length, stdin) != length) { free(input); return 1; }
        uint64_t size = utf16 ? gm_json_utf16_size(input, length) : gm_json_utf8_size(input, length);
        free(input);
        if (fwrite(&size, sizeof(size), 1, stdout) != 1) return 1;
    }
    return ferror(stdin) || ferror(stdout);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "numbers")) numbers();
    else if (!strcmp(argv[1], "strings")) strings();
    else if (!strcmp(argv[1], "invalid")) invalid();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "number-stream")) return number_stream();
    else if (!strcmp(argv[1], "utf8-stream")) return string_stream(0);
    else if (!strcmp(argv[1], "utf16-stream")) return string_stream(1);
    else return 1;
    puts("ok");
    return 0;
}
