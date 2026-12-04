#include "elevation-png.h"
#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation allocations[64];
/* Linker interposition is outside the compiler's malloc model. */
static volatile size_t live_bytes, peak_bytes;
static volatile unsigned attempts, failures;
static volatile int fail_at = -1;
static unsigned accounting_checks, allocation_sites;
static int observing;
void *__real_malloc(size_t bytes);
void __real_free(void *pointer);
void *__wrap_malloc(size_t bytes) {
    unsigned attempt = attempts++;
    if (fail_at >= 0 && attempt == (unsigned)fail_at) { ++failures; return NULL; }
    void *pointer = __real_malloc(bytes);
    if (!pointer) return NULL;
    for (unsigned i = 0; i < 64; ++i) if (!allocations[i].pointer) {
        allocations[i] = (Allocation){pointer, bytes}; live_bytes += bytes;
        if (live_bytes > peak_bytes) peak_bytes = live_bytes;
        return pointer;
    }
    assert(0); return NULL;
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (unsigned i = 0; i < 64; ++i) if (allocations[i].pointer == pointer) {
        live_bytes -= allocations[i].bytes;
        allocations[i] = (Allocation){0}; __real_free(pointer); return;
    }
    assert(0);
}
static void accounting(void) {
    const double *m = gm_elevation_memory();
    assert(m[3] + m[4] + m[5] == m[6] && m[6] == (double)live_bytes);
    if (observing) assert(m[7] == (double)peak_bytes);
    ++accounting_checks;
}
static void observe(int enabled) {
    if (enabled && !observing) peak_bytes = live_bytes;
    gm_elevation_observe(enabled); observing = enabled; accounting();
}
static void empty(void) {
    accounting();
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
}
static uint32_t bits(float f) { uint32_t n; memcpy(&n, &f, sizeof(n)); return n; }

typedef struct { uint8_t *data; uint32_t length, capacity; } Buffer;
/* Fixture storage is deliberately separate from the native allocation tracker. */
static Buffer buffer(uint32_t capacity) {
    Buffer b = {__real_malloc(capacity ? capacity : 1), 0, capacity}; assert(b.data); return b;
}
static void append(Buffer *b, const void *data, uint32_t length) {
    assert(length <= b->capacity - b->length);
    if (length) memcpy(b->data + b->length, data, length);
    b->length += length;
}
static void dispose_buffer(Buffer *b) { __real_free(b->data); *b = (Buffer){0}; }
static void be32(uint8_t *p, uint32_t n) {
    p[0] = (uint8_t)(n >> 24); p[1] = (uint8_t)(n >> 16); p[2] = (uint8_t)(n >> 8); p[3] = (uint8_t)n;
}
static uint32_t crc(const uint8_t *bytes, uint32_t length) {
    uint32_t value = UINT32_MAX;
    for (uint32_t i = 0; i < length; ++i) {
        value ^= bytes[i];
        for (unsigned bit = 0; bit < 8; ++bit) value = (value >> 1) ^ ((value & 1) ? 0xedb88320u : 0);
    }
    return value ^ UINT32_MAX;
}
static uint32_t chunk(Buffer *b, const char *type, const uint8_t *data, uint32_t length) {
    uint32_t at = b->length; uint8_t word[4]; be32(word, length); append(b, word, 4);
    append(b, type, 4); append(b, data, length); be32(word, crc(b->data + at + 4, length + 4)); append(b, word, 4);
    return at;
}
static Buffer header(uint32_t width, uint32_t height, unsigned channels, uint32_t capacity) {
    Buffer b = buffer(capacity);
    append(&b, (uint8_t[]){137,80,78,71,13,10,26,10}, 8);
    uint8_t ihdr[13] = {0}; be32(ihdr, width); be32(ihdr + 4, height);
    ihdr[8] = 8; ihdr[9] = channels == 4 ? 6 : 2;
    chunk(&b, "IHDR", ihdr, 13); return b;
}
static void ending(Buffer *b) { chunk(b, "IEND", NULL, 0); }
static Buffer png(uint32_t width, uint32_t height, unsigned channels) {
    Buffer b = header(width, height, channels, 1024);
    /* The host owns deflate; C fixtures supply corresponding expanded rows. */
    chunk(&b, "IDAT", (uint8_t[]){0x78,0x9c,0}, 3); ending(&b); return b;
}
static void repair_crc(Buffer *b, uint32_t at, uint32_t length) {
    be32(b->data + at + 8 + length, crc(b->data + at + 4, length + 4));
}
static GmElevationPng *input(const Buffer *b, uint32_t width, uint32_t height, int encoding) {
    GmElevationPng *job = gm_elevation_png_create(width, height, b->length, encoding);
    if (job) { if (b->length) memcpy(gm_elevation_png_input(job), b->data, b->length); accounting(); }
    return job;
}
static int parse(GmElevationPng *job, uint32_t budget) {
    int status;
    do {
        double before = gm_elevation_png_info(job)[3];
        status = gm_elevation_png_parse_step(job, budget);
        const double *p = gm_elevation_png_info(job);
        assert(p[3] - before <= budget && (status || p[3] > before));
        assert(p[4] <= p[3]); accounting();
    } while (!status);
    return status;
}
static int feed(GmElevationPng *job, const uint8_t *data, uint32_t length,
    uint32_t fragment, uint32_t byte_budget, uint32_t cell_budget) {
    int status = gm_elevation_png_begin_chunk(job, length);
    if (status) return status;
    uint32_t offset = 0;
    while (offset < length) {
        uint32_t available = length - offset;
        if (available > fragment) available = fragment;
        const double *p = gm_elevation_png_info(job);
        double before_bytes = p[9], before_cells = p[10];
        status = gm_elevation_png_filter_step(job, data + offset, available, byte_budget, cell_budget);
        p = gm_elevation_png_info(job);
        assert(p[18] <= byte_budget && p[18] <= available);
        assert(p[9] - before_bytes == p[18] && p[10] - before_cells <= cell_budget);
        accounting();
        if (status) return status;
        assert(p[18] > 0); offset += (uint32_t)p[18];
    }
    assert(gm_elevation_png_info(job)[14] == 0); return 0;
}
static GmElevationSamples *decode(const Buffer *b, const uint8_t *rows, uint32_t length,
    uint32_t width, uint32_t height, int encoding) {
    GmElevationPng *job = input(b, width, height, encoding); assert(job && parse(job, 7) == 1);
    assert(feed(job, rows, length, 11, 3, 1) == 0 && gm_elevation_png_finish(job) == 1);
    GmElevationSamples *samples = gm_elevation_png_take(job); assert(samples);
    gm_elevation_png_destroy(job); accounting(); return samples;
}
static void expect_error(const Buffer *b, unsigned error) {
    GmElevationPng *job = input(b, 1, 1, 0); assert(job && parse(job, 1) == -1);
    if (gm_elevation_png_info(job)[15] != error)
        fprintf(stderr, "container length=%u expected=%u actual=%.0f visited=%.0f\n", b->length, error, gm_elevation_png_info(job)[15], gm_elevation_png_info(job)[3]);
    assert(gm_elevation_png_info(job)[15] == error && !gm_elevation_png_take(job));
    assert(gm_elevation_png_parse_step(job, 5) == -1);
    gm_elevation_png_destroy(job); empty();
}
static void lifecycle(void) {
    Buffer b = png(2, 1, 3); GmElevationPng *job = input(&b, 2, 1, 0); assert(job);
    assert(!gm_elevation_png_encoded(job) && !gm_elevation_png_idat(job, 0) && !gm_elevation_png_take(job));
    assert(parse(job, 1) == 1);
    const double *p = gm_elevation_png_info(job);
    assert(p[3] == b.length && p[4] == 28 && p[5] == 1 && p[6] == 3);
    assert(p[7] == 3 && p[11] == 0 && p[12] == 1 && p[16] == 6 && p[17] == (b.length / 12) * 8);
    assert(!gm_elevation_png_input(job));
    assert(feed(job, (uint8_t[]){0,0,0,123,128,0,0}, 7, 1, 1, 1) == 0);
    assert(!gm_elevation_png_take(job) && gm_elevation_png_finish(job) == 1);
    unsigned before = attempts;
    GmElevationSamples *samples = gm_elevation_png_take(job); assert(samples && attempts == before);
    assert(!gm_elevation_png_take(job) && gm_elevation_png_parse_step(job, 1) == -4);
    assert(gm_elevation_png_finish(job) == -4 && gm_elevation_png_begin_chunk(job, 0) == -4);
    assert(gm_elevation_png_filter_step(job, NULL, 0, 1, 1) == -4);
    assert(gm_elevation_png_encoded(job) && gm_elevation_png_idat(job, 0));
    gm_elevation_png_destroy(job);
    assert(gm_elevation_samples_info(samples)[3] == 1 && gm_elevation_samples_info(samples)[6] == 10);
    assert(bits(gm_elevation_samples_values(samples)[0]) == bits(1.23f));
    assert(!bits(gm_elevation_samples_values(samples)[1]) && !gm_elevation_samples_mask(samples)[1]);
    gm_elevation_samples_release(samples); dispose_buffer(&b); empty();
    assert(!gm_elevation_png_input(NULL) && !gm_elevation_png_info(NULL));
    assert(!gm_elevation_png_encoded(NULL) && !gm_elevation_png_idat(NULL, 0) && !gm_elevation_png_take(NULL));
    assert(gm_elevation_png_parse_step(NULL, 1) == -4 && gm_elevation_png_begin_chunk(NULL, 0) == -4);
    assert(gm_elevation_png_filter_step(NULL, NULL, 0, 1, 1) == -4 && gm_elevation_png_finish(NULL) == -4);
    gm_elevation_png_destroy(NULL);
}
static int paeth(int a, int b, int c) {
    int p = a + b - c, da = abs(p - a), db = abs(p - b), dc = abs(p - c);
    return da <= db && da <= dc ? a : db <= dc ? b : c;
}
static Buffer filtered(const uint8_t *pixels, unsigned width, unsigned height, unsigned channels) {
    unsigned stride = width * channels; Buffer b = buffer((stride + 1) * height);
    for (unsigned y = 0; y < height; ++y) {
        unsigned filter = y % 5; uint8_t marker = (uint8_t)filter; append(&b, &marker, 1);
        for (unsigned x = 0; x < stride; ++x) {
            int left = x >= channels ? pixels[y * stride + x - channels] : 0;
            int up = y ? pixels[(y - 1) * stride + x] : 0;
            int corner = y && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
            int predict = filter == 1 ? left : filter == 2 ? up : filter == 3 ? (left + up) / 2 : filter == 4 ? paeth(left, up, corner) : 0;
            uint8_t byte = (uint8_t)(pixels[y * stride + x] - predict); append(&b, &byte, 1);
        }
    }
    return b;
}
static void filters(void) {
    for (unsigned channels = 3; channels <= 4; ++channels) {
        uint8_t pixels[100];
        for (unsigned i = 0; i < 25; ++i) {
            unsigned code = 1000 + i * 137;
            pixels[i*channels] = (uint8_t)(code >> 16); pixels[i*channels+1] = (uint8_t)(code >> 8); pixels[i*channels+2] = (uint8_t)code;
            if (channels == 4) pixels[i*channels+3] = i % 7 ? 255 : 0;
        }
        Buffer b = png(5, 5, channels), rows = filtered(pixels, 5, 5, channels);
        GmElevationSamples *s = decode(&b, rows.data, rows.length, 5, 5, 0);
        for (unsigned i = 0; i < 25; ++i) {
            int valid = channels == 3 || i % 7;
            assert(gm_elevation_samples_mask(s)[i] == !!valid);
            assert(bits(gm_elevation_samples_values(s)[i]) == bits(valid ? (float)((1000 + i * 137) / 100.0) : 0));
        }
        gm_elevation_samples_release(s); dispose_buffer(&rows); dispose_buffer(&b); empty();
    }
}
static void encodings(void) {
    const uint32_t codes[] = {0,1,255,65535,100000,0x7fffff,0x800000,0x800001,0xffffff};
    for (int encoding = 0; encoding < 3; ++encoding) {
        uint8_t rows[28] = {0};
        for (unsigned i = 0; i < 9; ++i) { rows[1+i*3]=(uint8_t)(codes[i]>>16); rows[2+i*3]=(uint8_t)(codes[i]>>8); rows[3+i*3]=(uint8_t)codes[i]; }
        Buffer b = png(9, 1, 3); GmElevationSamples *s = decode(&b, rows, sizeof(rows), 9, 1, encoding);
        for (unsigned i = 0; i < 9; ++i) {
            int valid = encoding || codes[i] != 0x800000;
            double expected = !valid ? 0 : encoding == 0 ? (codes[i] < 0x800000 ? (double)codes[i] : (double)codes[i]-16777216)/100 : encoding == 1 ? codes[i]/10.0-10000 : codes[i]/256.0-32768;
            assert(gm_elevation_samples_mask(s)[i] == valid);
            assert(bits(gm_elevation_samples_values(s)[i]) == bits((float)expected));
        }
        gm_elevation_samples_release(s); dispose_buffer(&b); empty();
        b = png(2, 1, 4); s = decode(&b, (uint8_t[]){0,255,255,255,0,128,0,0,255}, 9, 2, 1, encoding);
        assert(!bits(gm_elevation_samples_values(s)[0]) && !gm_elevation_samples_mask(s)[0]);
        assert(gm_elevation_samples_mask(s)[1] == (encoding != 0));
        gm_elevation_samples_release(s); dispose_buffer(&b); empty();
    }
}
static void container(void) {
    Buffer b = png(1, 1, 3); b.data[0] = 0; expect_error(&b, GM_ELEVATION_PNG_SIGNATURE); dispose_buffer(&b);
    b = png(1, 1, 3); be32(b.data + 8, 0x80000000u); expect_error(&b, GM_ELEVATION_PNG_CHUNK_BOUNDS); dispose_buffer(&b);
    b = png(1, 1, 3); b.data[14] = 'd'; expect_error(&b, GM_ELEVATION_PNG_CHUNK_TYPE); dispose_buffer(&b);
    b = png(1, 1, 3); b.data[19] = 2; expect_error(&b, GM_ELEVATION_PNG_CRC); repair_crc(&b, 8, 13); expect_error(&b, GM_ELEVATION_PNG_DIMENSIONS); dispose_buffer(&b);
    for (unsigned field = 24; field < 29; ++field) {
        b = png(1, 1, 3); b.data[field] = field == 24 ? 16 : field == 25 ? 3 : 1; repair_crc(&b, 8, 13);
        expect_error(&b, GM_ELEVATION_PNG_FORMAT); dispose_buffer(&b);
    }
    b = png(1, 1, 3); b.length -= 12; expect_error(&b, GM_ELEVATION_PNG_IEND); dispose_buffer(&b);
    b = png(1, 1, 3); append(&b, (uint8_t[]){0}, 1); expect_error(&b, GM_ELEVATION_PNG_IEND); dispose_buffer(&b);
    b = header(1, 1, 3, 1024); chunk(&b, "IDAT", NULL, 0); ending(&b); expect_error(&b, GM_ELEVATION_PNG_IEND); dispose_buffer(&b);
    b = header(1, 1, 3, 1024); chunk(&b, "IHDR", b.data + 16, 13); ending(&b); expect_error(&b, GM_ELEVATION_PNG_IHDR); dispose_buffer(&b);
    b = header(1, 1, 3, 1024); b.length = 8; chunk(&b, "tEXt", (uint8_t[]){0}, 1); ending(&b); expect_error(&b, GM_ELEVATION_PNG_IHDR); dispose_buffer(&b);
    b = header(1, 1, 3, 1024); b.length = 8; chunk(&b, "IHDR", (uint8_t[12]){0}, 12); ending(&b); expect_error(&b, GM_ELEVATION_PNG_IHDR); dispose_buffer(&b);
    const char *unsupported[] = {"tRNS", "acTL", "fcTL", "fdAT", "ABCD"};
    for (unsigned i = 0; i < sizeof(unsupported)/sizeof(*unsupported); ++i) {
        b = header(1, 1, 3, 1024); chunk(&b, unsupported[i], NULL, 0); ending(&b);
        expect_error(&b, GM_ELEVATION_PNG_UNSUPPORTED); dispose_buffer(&b);
    }
    for (unsigned mode = 0; mode < 4; ++mode) {
        b = header(1, 1, 3, 2048);
        if (mode == 3) chunk(&b, "IDAT", (uint8_t[]){1}, 1);
        chunk(&b, "PLTE", (uint8_t[769]){0}, mode == 0 ? 0 : mode == 1 ? 2 : mode == 2 ? 769 : 3);
        ending(&b); expect_error(&b, GM_ELEVATION_PNG_PLTE); dispose_buffer(&b);
    }
    b = header(1, 1, 3, 1024); chunk(&b, "PLTE", (uint8_t[3]){0}, 3); chunk(&b, "PLTE", (uint8_t[3]){0}, 3);
    ending(&b); expect_error(&b, GM_ELEVATION_PNG_PLTE); dispose_buffer(&b);
    /* Truncation inside a data span is detected before its CRC or semantics. */
    b = png(1, 1, 3); b.length = 40; expect_error(&b, GM_ELEVATION_PNG_CHUNK_BOUNDS); dispose_buffer(&b);
}
static void idat(void) {
    Buffer b = header(1, 1, 3, 1024);
    chunk(&b, "PLTE", (uint8_t[3]){0}, 3); chunk(&b, "gAMA", (uint8_t[4]){0}, 4);
    const uint8_t codes[] = {0x78,0x9c,1,2,3,4,5};
    unsigned offsets[4]; offsets[0] = chunk(&b, "IDAT", NULL, 0) + 8;
    offsets[1] = chunk(&b, "IDAT", codes, 3) + 8; offsets[2] = chunk(&b, "IDAT", NULL, 0) + 8;
    offsets[3] = chunk(&b, "IDAT", codes + 3, 4) + 8; ending(&b);
    GmElevationPng *job = input(&b, 1, 1, 0); assert(job && parse(job, 1) == 1);
    unsigned before = attempts; const unsigned lengths[] = {0,3,0,4};
    double work[8]; memcpy(work, gm_elevation_observe(-1), sizeof(work));
    assert(gm_elevation_png_info(job)[5] == 4 && gm_elevation_png_info(job)[6] == 7);
    for (unsigned i = 0; i < 4; ++i) {
        const uint32_t *span = gm_elevation_png_idat(job, i);
        assert(span && span[0] == offsets[i] && span[1] == lengths[i]);
        assert(!memcmp(gm_elevation_png_encoded(job) + span[0], b.data + offsets[i], lengths[i]));
    }
    assert(!gm_elevation_png_idat(job, 4) && !gm_elevation_png_idat(job, UINT32_MAX));
    assert(attempts == before && !memcmp(work, gm_elevation_observe(-1), sizeof(work)));
    gm_elevation_png_destroy(job); dispose_buffer(&b); empty();
    b = header(1, 1, 3, 1024); chunk(&b, "IDAT", codes, 3); chunk(&b, "tEXt", NULL, 0);
    chunk(&b, "IDAT", codes + 3, 4); ending(&b); expect_error(&b, GM_ELEVATION_PNG_IDAT); dispose_buffer(&b);

    /* IHDR and IEND leave exactly 4094 IDAT chunks at the container limit.
       Empty spans retain their positions in the fixed metadata reservation. */
    b = header(1, 1, 3, 60000);
    uint32_t full_offsets[4094], compressed = 0;
    for (unsigned i = 0; i < 4094; ++i) {
        uint8_t value = (uint8_t)i;
        unsigned length = i % 3 ? 1 : 0;
        full_offsets[i] = chunk(&b, "IDAT", &value, length) + 8;
        compressed += length;
    }
    ending(&b);
    job = input(&b, 1, 1, 0); assert(job);
    assert(gm_elevation_png_info(job)[17] == 4096 * 8);
    assert(parse(job, 1) == 1);
    assert(gm_elevation_png_info(job)[5] == 4094 && gm_elevation_png_info(job)[6] == compressed);
    assert(gm_elevation_png_info(job)[17] == 4096 * 8);
    before = attempts; memcpy(work, gm_elevation_observe(-1), sizeof(work));
    const uint32_t *first = gm_elevation_png_idat(job, 0);
    for (unsigned i = 0; i < 4094; ++i) {
        const uint32_t *span = gm_elevation_png_idat(job, i);
        assert(span && span[0] == full_offsets[i] && span[1] == (i % 3 ? 1u : 0u));
        if (span[1]) assert(gm_elevation_png_encoded(job)[span[0]] == (uint8_t)i);
    }
    assert(first == gm_elevation_png_idat(job, 0) && !gm_elevation_png_idat(job, 4094));
    assert(attempts == before && !memcmp(work, gm_elevation_observe(-1), sizeof(work)));
    assert(feed(job, (uint8_t[]){0,0,16,104}, 4, 1, 1, 1) == 0 && gm_elevation_png_finish(job) == 1);
    GmElevationSamples *s = gm_elevation_png_take(job); assert(s && gm_elevation_samples_values(s)[0] == 42);
    gm_elevation_png_destroy(job); gm_elevation_samples_release(s); dispose_buffer(&b); empty();
}
static void unchanged(const double *before, GmElevationPng *job) {
    assert(!memcmp(before, gm_elevation_png_info(job), 19 * sizeof(double)));
}
static void phases(void) {
    Buffer b = png(1, 1, 3); GmElevationPng *job = input(&b, 1, 1, 0); assert(job);
    double before[19]; memcpy(before, gm_elevation_png_info(job), sizeof(before));
    uint8_t *writable = gm_elevation_png_input(job);
    assert(gm_elevation_png_parse_step(job, 0) == -4); unchanged(before, job); assert(writable == gm_elevation_png_input(job));
    assert(gm_elevation_png_begin_chunk(job, 1) == -4); unchanged(before, job);
    assert(gm_elevation_png_filter_step(job, (uint8_t[]){0}, 1, 1, 1) == -4); unchanged(before, job);
    assert(gm_elevation_png_finish(job) == -4); unchanged(before, job);
    assert(parse(job, 2) == 1 && gm_elevation_png_parse_step(job, 2) == 1);
    assert(gm_elevation_png_begin_chunk(job, 0) == 0);
    assert(gm_elevation_png_begin_chunk(job, 4) == 0); memcpy(before, gm_elevation_png_info(job), sizeof(before));
    assert(gm_elevation_png_begin_chunk(job, 0) == -4); unchanged(before, job);
    assert(gm_elevation_png_finish(job) == -4); unchanged(before, job);
    assert(gm_elevation_png_filter_step(job, NULL, 1, 1, 1) == -4); unchanged(before, job);
    assert(gm_elevation_png_filter_step(job, (uint8_t[5]){0}, 5, 1, 1) == -4); unchanged(before, job);
    assert(gm_elevation_png_filter_step(job, (uint8_t[4]){0}, 4, 0, 1) == -4); unchanged(before, job);
    assert(gm_elevation_png_filter_step(job, (uint8_t[4]){0}, 4, 1, 0) == -4); unchanged(before, job);
    assert(gm_elevation_png_filter_step(job, NULL, 0, 1, 1) == 0);
    assert(gm_elevation_png_filter_step(job, (uint8_t[4]){0}, 4, 4, 1) == 0);
    unsigned allocations_before = attempts;
    assert(gm_elevation_png_finish(job) == 1 && gm_elevation_png_finish(job) == 1);
    assert(!gm_elevation_png_input(job) && gm_elevation_png_info(job)[12] == 2);
    assert(attempts == allocations_before); gm_elevation_png_destroy(job); dispose_buffer(&b); empty();
}
static void priority(void) {
    Buffer b = png(1, 2, 4);
    /* A numeric failure in row one remains private until successful host EOF. */
    const uint8_t invalid_alpha[] = {0,1,2,3,128,0,0,0,0,255};
    GmElevationPng *job = input(&b, 1, 2, 0); assert(job && parse(job, 1) == 1);
    assert(feed(job, invalid_alpha, 5, 2, 2, 1) == 0);
    assert(gm_elevation_png_info(job)[11] == 0 && gm_elevation_png_info(job)[15] == 0 && !gm_elevation_png_take(job));
    assert(feed(job, invalid_alpha + 5, 5, 2, 2, 1) == 0);
    assert(gm_elevation_png_info(job)[10] == 2 && gm_elevation_png_finish(job) == -1);
    assert(gm_elevation_png_info(job)[15] == GM_ELEVATION_PNG_ALPHA);
    gm_elevation_png_destroy(job); empty();
    job = input(&b, 1, 2, 0); assert(parse(job, 3) == 1);
    assert(feed(job, invalid_alpha, 5, 5, 9, 3) == 0);
    assert(feed(job, (uint8_t[]){5,0,0,0,255}, 5, 5, 9, 3) == -1);
    assert(gm_elevation_png_info(job)[15] == GM_ELEVATION_PNG_FILTER);
    gm_elevation_png_destroy(job); empty();
    job = input(&b, 1, 2, 0); assert(parse(job, 3) == 1);
    assert(feed(job, invalid_alpha, 5, 5, 9, 3) == 0 && gm_elevation_png_finish(job) == -1);
    assert(gm_elevation_png_info(job)[15] == GM_ELEVATION_PNG_LENGTH);
    gm_elevation_png_destroy(job); empty();
    job = input(&b, 1, 2, 0); assert(parse(job, 3) == 1);
    assert(feed(job, (uint8_t[]){5,0,0,0,0,0,0,0,0,0,0}, 11, 11, 20, 5) == -1);
    assert(gm_elevation_png_info(job)[15] == GM_ELEVATION_PNG_LENGTH && gm_elevation_png_info(job)[9] == 0);
    gm_elevation_png_destroy(job); empty();
    /* A caller observing a zlib failure destroys, rather than finishing, this job. */
    job = input(&b, 1, 2, 0); assert(parse(job, 3) == 1);
    assert(feed(job, invalid_alpha, 10, 3, 5, 2) == 0 && !gm_elevation_png_take(job));
    gm_elevation_png_destroy(job); dispose_buffer(&b); empty();
    /* A later CRC error precedes every expanded-data inspection. */
    b = png(1, 1, 3); b.data[b.length-1] ^= 1; expect_error(&b, GM_ELEVATION_PNG_CRC); dispose_buffer(&b);

    /* Partial alpha is invalid before GSI's reserved RGB can become NoData. */
    b = png(1, 1, 4); job = input(&b, 1, 1, GM_ELEVATION_PNG_GSI);
    assert(job && parse(job, 1) == 1);
    assert(feed(job, (uint8_t[]){0,128,0,0,128}, 5, 1, 1, 1) == 0);
    assert(gm_elevation_png_info(job)[11] == 0 && gm_elevation_png_info(job)[15] == 0);
    assert(!gm_elevation_png_take(job) && gm_elevation_png_finish(job) == -1);
    assert(gm_elevation_png_info(job)[15] == GM_ELEVATION_PNG_ALPHA && !gm_elevation_png_take(job));
    gm_elevation_png_destroy(job); dispose_buffer(&b); empty();
}
static void budgets(void) {
    uint8_t pixels[48]; for (unsigned i = 0; i < 12; ++i) {
        pixels[i*4] = 0; pixels[i*4+1] = 1; pixels[i*4+2] = (uint8_t)(i * 7); pixels[i*4+3] = i % 3 ? 255 : 0;
    }
    Buffer b = png(3, 4, 4), rows = filtered(pixels, 3, 4, 4);
    for (unsigned byte_budget = 1; byte_budget <= 17; byte_budget += 2) for (unsigned cells = 1; cells <= 4; ++cells) {
        GmElevationPng *job = input(&b, 3, 4, 0); assert(job && parse(job, byte_budget) == 1);
        unsigned before = attempts;
        /* Every possible stream split is exercised, including zero-length chunks. */
        for (uint32_t at = 0; at < rows.length; ++at) {
            assert(feed(job, NULL, 0, 1, byte_budget, cells) == 0);
            assert(feed(job, rows.data + at, 1, 1, byte_budget, cells) == 0);
        }
        assert(gm_elevation_png_finish(job) == 1 && attempts == before);
        GmElevationSamples *s = gm_elevation_png_take(job); assert(gm_elevation_samples_info(s)[2] == 12);
        gm_elevation_samples_release(s); gm_elevation_png_destroy(job); empty();
        job = input(&b, 3, 4, 0); assert(parse(job, byte_budget) == 1);
        assert(feed(job, rows.data, rows.length, rows.length, byte_budget, cells) == 0 && gm_elevation_png_finish(job) == 1);
        gm_elevation_png_destroy(job); empty();
    }
    dispose_buffer(&rows); dispose_buffer(&b);
}
static void cancellation(void) {
    Buffer b = png(2, 2, 4); uint8_t rows[18] = {0};
    for (unsigned phase = 0; phase < 7; ++phase) {
        GmElevationPng *job = input(&b, 2, 2, 0); assert(job);
        if (phase == 1) assert(gm_elevation_png_parse_step(job, 10) == 0);
        if (phase >= 2) assert(parse(job, 3) == 1);
        if (phase == 3) assert(gm_elevation_png_begin_chunk(job, sizeof(rows)) == 0);
        if (phase == 4) { assert(gm_elevation_png_begin_chunk(job, sizeof(rows)) == 0); assert(gm_elevation_png_filter_step(job, rows, 2, 2, 1) == 0); }
        if (phase >= 5) assert(feed(job, rows, sizeof(rows), 3, 3, 1) == 0 && gm_elevation_png_finish(job) == 1);
        GmElevationSamples *s = phase == 6 ? gm_elevation_png_take(job) : NULL;
        gm_elevation_png_destroy(job);
        if (s) { assert(gm_elevation_samples_info(s)[3] == 0); gm_elevation_samples_release(s); }
        empty();
    }
    dispose_buffer(&b);
}
static void allocation(void) {
    observe(1); Buffer b = png(1, 1, 3); const uint8_t rows[] = {0,0,16,104};
    GmElevationSamples *old = decode(&b, rows, 4, 1, 1, 0); assert(gm_elevation_samples_values(old)[0] == 42);
    size_t accepted = live_bytes;
    unsigned baseline = attempts; GmElevationPng *job = input(&b, 1, 1, 0);
    assert(job && parse(job, 3) == 1); allocation_sites = attempts - baseline;
    assert(feed(job, rows, 4, 1, 1, 1) == 0 && gm_elevation_png_finish(job) == 1);
    gm_elevation_png_destroy(job); assert(live_bytes == accepted);
    unsigned rejected_before = failures;
    for (unsigned site = 0; site < allocation_sites; ++site) {
        fail_at = (int)(attempts + site); job = input(&b, 1, 1, 0);
        if (job) {
            assert(parse(job, 1) == -3 && gm_elevation_png_info(job)[15] == GM_ELEVATION_PNG_ALLOCATION);
            assert(!gm_elevation_png_take(job) && gm_elevation_png_parse_step(job, 1) == -3);
            gm_elevation_png_destroy(job);
        }
        fail_at = -1; accounting(); assert(live_bytes == accepted);
        assert(gm_elevation_samples_values(old)[0] == 42 && gm_elevation_samples_info(old)[7] == 1);
        GmElevationSamples *retry = decode(&b, rows, 4, 1, 1, 0);
        assert(gm_elevation_samples_values(retry)[0] == 42); gm_elevation_samples_release(retry); accounting();
    }
    assert(failures - rejected_before == allocation_sites && allocation_sites > 0);
    gm_elevation_samples_release(old); dispose_buffer(&b); empty();
}
static void observation(void) {
    observe(0); double work[8]; memcpy(work, gm_elevation_observe(-1), sizeof(work));
    Buffer b = png(1, 1, 4); const uint8_t rows[] = {0,0,0,100,255};
    GmElevationSamples *off = decode(&b, rows, sizeof(rows), 1, 1, 0);
    assert(!memcmp(work, gm_elevation_observe(-1), sizeof(work))); accounting();
    observe(1); GmElevationSamples *on = decode(&b, rows, sizeof(rows), 1, 1, 0);
    assert(!memcmp(gm_elevation_samples_values(off), gm_elevation_samples_values(on), 4));
    assert(!memcmp(gm_elevation_samples_mask(off), gm_elevation_samples_mask(on), 1));
    const double *c = gm_elevation_observe(-1);
    assert(c[0] - work[0] == b.length && c[1] == work[1] && c[2] == work[2]);
    assert(c[3] - work[3] == 1 && c[4] - work[4] == 1 && c[5] > work[5]);
    memcpy(work, c, sizeof(work)); unsigned before = attempts;
    gm_elevation_samples_info(on); gm_elevation_samples_values(on); gm_elevation_samples_mask(on); gm_elevation_memory();
    assert(!memcmp(work, gm_elevation_observe(-1), sizeof(work)) && attempts == before);
    gm_elevation_reset_peaks(); peak_bytes = live_bytes; accounting();
    gm_elevation_samples_release(off); gm_elevation_samples_release(on); dispose_buffer(&b); empty();
}
static void limits(void) {
    unsigned before = attempts;
    assert(!gm_elevation_png_create(0, 1, 10, 0) && !gm_elevation_png_create(1, 0, 10, 0));
    assert(!gm_elevation_png_create(1025, 1024, 10, 0) && !gm_elevation_png_create(UINT32_MAX, 2, 10, 0));
    assert(!gm_elevation_png_create(1, 1, 16777217, 0) && !gm_elevation_png_create(1, 1, 10, -1));
    assert(!gm_elevation_png_create(1, 1, 10, 3) && attempts == before);
    GmElevationPng *job = gm_elevation_png_create(1, 1, 0, 0); assert(job && gm_elevation_png_input(job));
    assert(parse(job, 1) == -1 && gm_elevation_png_info(job)[15] == GM_ELEVATION_PNG_SIGNATURE);
    gm_elevation_png_destroy(job); empty();
    for (unsigned extra = 0; extra < 2; ++extra) {
        Buffer b = header(1, 1, 3, 60000);
        for (unsigned i = 0; i < 4093 + extra; ++i) chunk(&b, "tEXt", NULL, 0);
        chunk(&b, "IDAT", (uint8_t[]){1}, 1); ending(&b);
        job = input(&b, 1, 1, 0); assert(job && parse(job, 17) == (extra ? -1 : 1));
        if (extra) assert(gm_elevation_png_info(job)[15] == GM_ELEVATION_PNG_CHUNK_BOUNDS);
        gm_elevation_png_destroy(job); dispose_buffer(&b); empty();
    }
    Buffer b = header(1, 1, 3, 16777216);
    uint32_t padding = b.capacity - 33 - 12 - 15 - 12;
    uint8_t *zero = __real_malloc(padding); assert(zero); memset(zero, 0, padding);
    chunk(&b, "tEXt", zero, padding); __real_free(zero);
    chunk(&b, "IDAT", (uint8_t[]){0x78,0x9c,0}, 3); ending(&b); assert(b.length == 16777216);
    job = input(&b, 1, 1, 0); assert(job && parse(job, 65536) == 1);
    assert(feed(job, (uint8_t[]){0,0,0,0}, 4, 4, 65536, 16384) == 0 && gm_elevation_png_finish(job) == 1);
    gm_elevation_png_destroy(job); dispose_buffer(&b); empty();
}
static void wide(void) {
    uint32_t width = 1048576, length = width * 4 + 1;
    Buffer b = png(width, 1, 4); uint8_t *rows = __real_malloc(length); assert(rows); memset(rows, 0, length);
    GmElevationPng *job = input(&b, width, 1, 2); assert(job && parse(job, 7) == 1);
    assert(gm_elevation_png_info(job)[16] == width * 4);
    assert(feed(job, rows, length, 65536, 65536, 16384) == 0 && gm_elevation_png_finish(job) == 1);
    GmElevationSamples *s = gm_elevation_png_take(job);
    assert(gm_elevation_samples_info(s)[2] == width && gm_elevation_samples_info(s)[3] == 0);
    assert(gm_elevation_samples_info(s)[4] == 0 && gm_elevation_samples_info(s)[5] == 0);
    assert(!bits(gm_elevation_samples_values(s)[width-1]) && !gm_elevation_samples_mask(s)[width-1]);
    gm_elevation_png_destroy(job); gm_elevation_samples_release(s); __real_free(rows); dispose_buffer(&b); empty();
}
static Buffer file(const char *path) {
    FILE *f = fopen(path, "rb"); assert(f && !fseek(f, 0, SEEK_END)); long length = ftell(f);
    assert(length >= 0 && (unsigned long)length <= UINT32_MAX && !fseek(f, 0, SEEK_SET));
    Buffer b = buffer((uint32_t)length); b.length = (uint32_t)length;
    assert(fread(b.data, 1, b.length, f) == b.length); assert(!fclose(f)); return b;
}
static void compare(int argc, char **argv) {
    assert(argc == 10);
    Buffer b = file(argv[2]), rows = file(argv[3]);
    unsigned width = (unsigned)strtoul(argv[4], NULL, 10), height = (unsigned)strtoul(argv[5], NULL, 10);
    int encoding = atoi(argv[6]); unsigned byte_budget = (unsigned)strtoul(argv[7], NULL, 10);
    unsigned cell_budget = (unsigned)strtoul(argv[8], NULL, 10), chunk_size = (unsigned)strtoul(argv[9], NULL, 10);
    GmElevationPng *job = input(&b, width, height, encoding); assert(job);
    int status = parse(job, byte_budget);
    if (status == 1) {
        for (uint32_t at = 0; at < rows.length;) {
            uint32_t n = rows.length - at; if (n > chunk_size) n = chunk_size;
            status = feed(job, rows.data + at, n, chunk_size, byte_budget, cell_budget); if (status) break; at += n;
        }
        if (status == 0 || rows.length == 0) status = gm_elevation_png_finish(job);
    }
    GmElevationSamples *s = gm_elevation_png_take(job);
    printf("{\"status\":%d,\"error\":%.0f,\"bits\":[", status, gm_elevation_png_info(job)[15]);
    uint32_t count = s ? (uint32_t)gm_elevation_samples_info(s)[2] : 0;
    for (uint32_t i = 0; i < count; ++i) printf("%s%u", i ? "," : "", bits(gm_elevation_samples_values(s)[i]));
    printf("],\"mask\":[");
    for (uint32_t i = 0; i < count; ++i) printf("%s%u", i ? "," : "", gm_elevation_samples_mask(s)[i]);
    puts("]}"); gm_elevation_samples_release(s); gm_elevation_png_destroy(job); dispose_buffer(&rows); dispose_buffer(&b); empty();
}
int main(int argc, char **argv) {
    assert(argc >= 2); observe(1);
    if (!strcmp(argv[1], "compare")) { compare(argc, argv); return 0; }
    struct { const char *name; void (*run)(void); } scenarios[] = {
        {"lifecycle",lifecycle},{"filters",filters},{"encodings",encodings},{"container",container},
        {"idat",idat},{"phases",phases},{"priority",priority},{"budgets",budgets},{"cancellation",cancellation},
        {"allocation",allocation},{"observation",observation},{"limits",limits},{"wide",wide}
    };
    int found = 0;
    for (unsigned i = 0; i < sizeof(scenarios)/sizeof(*scenarios); ++i) if (!strcmp(argv[1], scenarios[i].name)) {
        scenarios[i].run(); found = 1; break;
    }
    assert(found); empty();
    if (getenv("GM_PNG_REPORT")) printf("{\"scenario\":\"%s\",\"allocationSites\":%u,\"injectedFailures\":%u,\"accountingChecks\":%u,\"finalBytes\":%zu,\"peakBytes\":%zu}\n", argv[1], allocation_sites, failures, accounting_checks, (size_t)live_bytes, (size_t)peak_bytes);
    else puts("ok");
    return 0;
}
