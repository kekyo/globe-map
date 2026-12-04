// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "sha256.h"
#include <string.h>

/* SHA-256 functions, constants, padding and compression follow FIPS 180-4,
   sections 4.1.2, 4.2.2, 5 and 6.2:
   https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.180-4.pdf */
static const uint32_t round_constants[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u,
    0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u,
    0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu,
    0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u,
    0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u,
    0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u,
    0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u,
    0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u,
    0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
};

/* Every caller uses a fixed rotation between 1 and 31. */
static uint32_t rotate_right(uint32_t value, unsigned bits) {
    return (value >> bits) | (value << (32 - bits));
}

static void compress(GmSha256 *context, const uint8_t bytes[64]) {
    uint32_t words[64];
    for (unsigned i = 0; i < 16; ++i) {
        const uint8_t *word = bytes + i * 4;
        words[i] = ((uint32_t)word[0] << 24) | ((uint32_t)word[1] << 16) |
                   ((uint32_t)word[2] << 8) | word[3];
    }
    for (unsigned i = 16; i < 64; ++i) {
        uint32_t x = words[i - 15], y = words[i - 2];
        uint32_t low = rotate_right(x, 7) ^ rotate_right(x, 18) ^ (x >> 3);
        uint32_t high = rotate_right(y, 17) ^ rotate_right(y, 19) ^ (y >> 10);
        words[i] = words[i - 16] + low + words[i - 7] + high;
    }
    uint32_t a = context->state[0], b = context->state[1];
    uint32_t c = context->state[2], d = context->state[3];
    uint32_t e = context->state[4], f = context->state[5];
    uint32_t g = context->state[6], h = context->state[7];
    for (unsigned i = 0; i < 64; ++i) {
        uint32_t high = rotate_right(e, 6) ^ rotate_right(e, 11) ^ rotate_right(e, 25);
        uint32_t choose = (e & f) ^ (~e & g);
        uint32_t first = h + high + choose + round_constants[i] + words[i];
        uint32_t low = rotate_right(a, 2) ^ rotate_right(a, 13) ^ rotate_right(a, 22);
        uint32_t majority = (a & b) ^ (a & c) ^ (b & c);
        uint32_t second = low + majority;
        h = g; g = f; f = e; e = d + first;
        d = c; c = b; b = a; a = first + second;
    }
    context->state[0] += a; context->state[1] += b;
    context->state[2] += c; context->state[3] += d;
    context->state[4] += e; context->state[5] += f;
    context->state[6] += g; context->state[7] += h;
}

void gm_sha256_reset(GmSha256 *context) {
    if (!context) return;
    memset(context, 0, sizeof(*context));
    context->state[0] = 0x6a09e667u; context->state[1] = 0xbb67ae85u;
    context->state[2] = 0x3c6ef372u; context->state[3] = 0xa54ff53au;
    context->state[4] = 0x510e527fu; context->state[5] = 0x9b05688cu;
    context->state[6] = 0x1f83d9abu; context->state[7] = 0x5be0cd19u;
}

static int valid_length(const GmSha256 *context) {
    return context && context->total_bytes <= UINT64_MAX / 8 &&
           context->used == (context->total_bytes & 63u);
}

int gm_sha256_update(GmSha256 *context, const uint8_t *bytes, uint32_t length) {
    if (!valid_length(context) || (!bytes && length) ||
        length > UINT64_MAX / 8 - context->total_bytes) return 0;
    if (!length) return 1;
    uint32_t remaining = length;
    if (context->used) {
        uint32_t copied = 64 - context->used;
        if (copied > remaining) copied = remaining;
        memcpy(context->block + context->used, bytes, copied);
        context->used += copied; bytes += copied; remaining -= copied;
        if (context->used == 64) {
            compress(context, context->block);
            context->used = 0;
        }
    }
    /* Full blocks are borrowed directly; only the partial block is retained. */
    while (remaining >= 64) {
        compress(context, bytes);
        bytes += 64; remaining -= 64;
    }
    if (remaining) {
        memcpy(context->block, bytes, remaining);
        context->used = remaining;
    }
    context->total_bytes += length;
    return 1;
}

int gm_sha256_finish(const GmSha256 *context, uint8_t digest[32]) {
    if (!valid_length(context) || !digest) return 0;
    GmSha256 final = *context;
    final.block[final.used++] = 0x80;
    if (final.used > 56) {
        memset(final.block + final.used, 0, 64 - final.used);
        compress(&final, final.block);
        final.used = 0;
    }
    memset(final.block + final.used, 0, 56 - final.used);
    /* Padding is not message input. Do not route it through update: a legal
       maximum-length message still needs these final one or two blocks. */
    uint64_t bits = final.total_bytes * 8;
    for (unsigned i = 0; i < 8; ++i) final.block[63 - i] = (uint8_t)(bits >> (i * 8));
    compress(&final, final.block);
    for (unsigned i = 0; i < 8; ++i) {
        uint32_t word = final.state[i];
        digest[i * 4] = (uint8_t)(word >> 24);
        digest[i * 4 + 1] = (uint8_t)(word >> 16);
        digest[i * 4 + 2] = (uint8_t)(word >> 8);
        digest[i * 4 + 3] = (uint8_t)word;
    }
    return 1;
}
