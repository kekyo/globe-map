// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "attributes.h"
#include "allocation-observation.h"
#include "interpolation.h"
#include "layout.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

struct GmAttributes {
    unsigned char *data;
    uint32_t length, *active, moving;
    uint32_t references, immutable;
    size_t bytes;
};

static double attributes_memory[2];

// Account each successful allocation before another can fail. The same byte
// total then releases complete owners and partially constructed candidates.
static void attributes_account(GmAttributes *owner, size_t bytes) {
    owner->bytes += bytes;
    attributes_memory[1] += (double)bytes;
    gm_allocation_add(GM_ALLOCATION_ATTRIBUTES, bytes);
}

static uint32_t u32(const unsigned char *p) { uint32_t value; memcpy(&value, p, 4); return value; }
static double f64(const unsigned char *p) { double value; memcpy(&value, p, 8); return value; }
static void put32(unsigned char *p, uint32_t value) { memcpy(p, &value, 4); }
static uint32_t aligned(uint32_t n) { return (n + 7u) & ~7u; }
static const unsigned char *find(const unsigned char *data, uint32_t length, const unsigned char *key) {
    for (uint32_t at = 0; at < length; at += u32(data + at))
        if (u32(data + at + 4) == u32(key + 4) && !memcmp(data + at + 16, key + 16, u32(key + 4))) return data + at;
    return NULL;
}

int gm_attributes_validate(const unsigned char *data, uint32_t length) {
    uint32_t at = 0;
    while (at < length) {
        if (length - at < 16) return 0;
        const unsigned char *p = data + at;
        uint32_t size = u32(p), key = u32(p + 4), type = u32(p + 8), value = u32(p + 12);
        if (size < 16 || size % 8 || size > length - at || key > size - 16 || value > size - 16 - key || type > 5) return 0;
        if ((type < 2 && value) || (type == 2 && (value != 1 || p[16 + key] > 1)) ||
            (type == 3 && (value != 8 || !isfinite(f64(p + 16 + key)))) ||
            (type == 5 && (value != GM_ITEM_SIZE || !gm_value_validate(p + 16 + key, 0, -DBL_MAX, DBL_MAX)))) return 0;
        // Attribute patches cannot assign and remove the same key in one record.
        if (find(data, at, p)) return 0;
        at += size;
    }
    return at == length;
}

int gm_attributes_static(const unsigned char *data, uint32_t length, GmAttributes **result) {
    if (!result || (length && !data) || !gm_attributes_validate(data, length)) return -1;
    for (uint32_t at = 0; at < length; at += u32(data + at))
        if (u32(data + at + 8) < 1 || u32(data + at + 8) > 4) return -1;
    if (!length) { *result = NULL; return 1; }
    size_t bytes = length;
    if (bytes > SIZE_MAX - sizeof(GmAttributes)) return 0;
    GmAttributes *owner = calloc(1, sizeof(*owner));
    if (!owner) return 0;
    owner->references = 1; owner->immutable = 1;
    ++attributes_memory[0]; attributes_account(owner, sizeof(*owner));
    owner->data = malloc(length);
    if (!owner->data) { gm_attributes_destroy(owner); return 0; }
    attributes_account(owner, length);
    memcpy(owner->data, data, length); owner->length = length;
    *result = owner;
    return 1;
}

int gm_attributes_retain(GmAttributes *attributes) {
    if (!attributes) return 1;
    if (!attributes->immutable || attributes->references == UINT32_MAX) return 0;
    ++attributes->references;
    return 1;
}

size_t gm_attributes_bytes(const GmAttributes *attributes) { return attributes ? attributes->bytes : 0; }
const double *gm_attributes_memory(void) { return attributes_memory; }

int gm_attributes_patch(const GmAttributes *previous, const unsigned char *data, uint32_t length, double time, int initial_feature, GmAttributes **result) {
    uint32_t old_length = previous ? previous->length : 0, records = 0;
    uint64_t capacity = (uint64_t)old_length + length;
    for (uint32_t at = 0; at < length; at += u32(data + at)) { capacity += sizeof(GmValue) + 8; ++records; }
    if (capacity > INT32_MAX) return 0;
    GmAttributes *next = calloc(1, sizeof(*next));
    if (!next) return 0;
    next->references = 1;
    ++attributes_memory[0]; attributes_account(next, sizeof(*next));
    next->data = calloc((size_t)capacity + 1, 1);
    if (next->data) attributes_account(next, (size_t)capacity + 1);
    next->active = malloc(((size_t)old_length / 16 + records + 1) * sizeof(uint32_t));
    if (next->active) attributes_account(next, ((size_t)old_length / 16 + records + 1) * sizeof(uint32_t));
    if (!next->data || !next->active) { gm_attributes_destroy(next); return 0; }
    for (uint32_t at = 0; at < old_length; at += u32(previous->data + at)) {
        const unsigned char *old = previous->data + at;
        if (!find(data, length, old)) { memcpy(next->data + next->length, old, u32(old)); next->length += u32(old); }
    }
    for (uint32_t at = 0; at < length; at += u32(data + at)) {
        const unsigned char *p = data + at;
        uint32_t type = u32(p + 8), key = u32(p + 4);
        if (!type) continue;
        const unsigned char *old = previous ? find(previous->data, old_length, p) : NULL;
        if (!initial_feature && type == 5 && !u32(p + 16 + key + GM_ITEM_FLAGS)) {
            if (old) { memcpy(next->data + next->length, old, u32(old)); next->length += u32(old); }
            continue;
        }
        if (type == 5 || (type == 3 && old && u32(old + 8) == 5)) {
            unsigned char command[GM_ITEM_SIZE] = {0};
            if (type == 5) memcpy(command, p + 16 + key, GM_ITEM_SIZE);
            else { put32(command + GM_ITEM_FLAGS, GM_ITEM_HAS_VALUE); memcpy(command + GM_ITEM_VALUE, p + 16 + key, 8); }
            GmValue value = {0};
            int initial = !old || (u32(old + 8) != 3 && u32(old + 8) != 5);
            if (!initial) {
                if (u32(old + 8) == 5) memcpy(&value, old + 16 + key, sizeof(value));
                else value.current = value.target = value.previous = value.resolved = value.from = f64(old + 16 + key);
            }
            if (!gm_value_validate(command, initial, -DBL_MAX, DBL_MAX) || !gm_value_apply(&value, command, time, initial, -DBL_MAX, DBL_MAX)) {
                gm_attributes_destroy(next); return -1;
            }
            unsigned char *out = next->data + next->length;
            int tracked = value.configuration.mode || (old && u32(old + 8) == 5);
            uint32_t value_size = tracked ? sizeof(value) : 8;
            uint32_t size = aligned(16 + key + value_size);
            put32(out, size); put32(out + 4, key); put32(out + 8, tracked ? 5 : 3); put32(out + 12, value_size);
            memcpy(out + 16, p + 16, key); memcpy(out + 16 + key, &value, value_size);
            next->length += size;
        } else { memcpy(next->data + next->length, p, u32(p)); next->length += u32(p); }
    }
    for (uint32_t at = 0; at < next->length; at += u32(next->data + at)) if (u32(next->data + at + 8) == 5) {
        GmValue value; memcpy(&value, next->data + at + 16 + u32(next->data + at + 4), sizeof(value));
        if (value.duration > 0) next->active[next->moving++] = at;
    }
    *result = next;
    return 1;
}

int gm_attributes_equal(const GmAttributes *a, const GmAttributes *b, int numeric) {
    if (a == b) return 1;
    uint32_t a_length = a ? a->length : 0, b_length = b ? b->length : 0, count_a = 0, count_b = 0;
    for (uint32_t at = 0; at < b_length; at += u32(b->data + at)) if (!numeric || u32(b->data + at + 8) == 5) ++count_b;
    for (uint32_t at = 0; at < a_length; at += u32(a->data + at)) {
        const unsigned char *p = a->data + at;
        uint32_t type = u32(p + 8), key = u32(p + 4);
        if (numeric && type != 5) continue;
        ++count_a;
        const unsigned char *q = b ? find(b->data, b_length, p) : NULL;
        if (!q) return 0;
        uint32_t other = u32(q + 8);
        if (numeric) {
            if (other != 5 || memcmp(p + 16 + key, q + 16 + key, sizeof(GmValue))) return 0;
        } else if ((type == 3 || type == 5) && (other == 3 || other == 5)) {
            // GmValue.current is the first double in the owned numeric record.
            if (f64(p + 16 + key) != f64(q + 16 + key)) return 0;
        } else if (type != other || u32(p + 12) != u32(q + 12) || memcmp(p + 16 + key, q + 16 + key, u32(p + 12))) return 0;
    }
    return count_a == count_b;
}

static void comparison(uint32_t *count) { if (count && *count != UINT32_MAX) ++*count; }

static const unsigned char *difference_find(const GmAttributes *owner, const unsigned char *key, uint32_t *comparisons) {
    if (!owner) return NULL;
    for (uint32_t at = 0; at < owner->length; at += u32(owner->data + at)) {
        const unsigned char *candidate = owner->data + at;
        comparison(comparisons);
        if (u32(candidate + 4) == u32(key + 4) && !memcmp(candidate + 16, key + 16, u32(key + 4))) return candidate;
    }
    return NULL;
}

static int same_target(const unsigned char *current, const unsigned char *snapshot, uint32_t *comparisons) {
    if (!current) return 0;
    comparison(comparisons);
    uint32_t type = u32(current + 8), requested = u32(snapshot + 8), key = u32(snapshot + 4);
    if (requested == 3 && (type == 3 || type == 5)) {
        // Owned moving records contain GmValue, not the packed input command.
        double target;
        if (type == 5) {
            GmValue value; memcpy(&value, current + 16 + key, sizeof(value)); target = value.target;
        } else target = f64(current + 16 + key);
        return target == f64(snapshot + 16 + key);
    }
    return type == requested && u32(current + 12) == u32(snapshot + 12) &&
        !memcmp(current + 16 + key, snapshot + 16 + key, u32(snapshot + 12));
}

static uint32_t difference_pass(const GmAttributes *current, const GmAttributes *snapshot,
    unsigned char *out, uint32_t *comparisons) {
    uint64_t used = 0;
    uint32_t length = snapshot ? snapshot->length : 0;
    for (uint32_t at = 0; at < length; at += u32(snapshot->data + at)) {
        const unsigned char *item = snapshot->data + at;
        if (same_target(difference_find(current, item, comparisons), item, comparisons)) continue;
        uint32_t size = u32(item);
        if (used + size > UINT32_MAX) return UINT32_MAX;
        if (out) memcpy(out + (uint32_t)used, item, size);
        used += size;
    }
    length = current ? current->length : 0;
    for (uint32_t at = 0; at < length; at += u32(current->data + at)) {
        const unsigned char *item = current->data + at;
        if (difference_find(snapshot, item, comparisons)) continue;
        uint32_t key = u32(item + 4);
        uint64_t size = ((uint64_t)16 + key + 7u) & ~(uint64_t)7;
        if (used + size > UINT32_MAX) return UINT32_MAX;
        if (out) {
            unsigned char *entry = out + (uint32_t)used;
            memset(entry, 0, (size_t)size);
            put32(entry, (uint32_t)size); put32(entry + 4, key);
            memcpy(entry + 16, item + 16, key);
        }
        used += size;
    }
    return (uint32_t)used;
}

uint32_t gm_attributes_difference(const GmAttributes *current, const GmAttributes *snapshot,
    unsigned char *out, uint32_t capacity, uint32_t *comparisons) {
    if (comparisons) *comparisons = 0;
    if (snapshot && !snapshot->immutable) return UINT32_MAX;
    uint32_t required = difference_pass(current, snapshot, NULL, comparisons);
    if (required == UINT32_MAX || !required || !out || capacity < required) return required;
    return difference_pass(current, snapshot, out, comparisons);
}

int gm_attributes_tick(GmAttributes *a, double time) {
    if (!a || a->immutable) return 0;
    uint32_t moving = 0;
    int changes = 0;
    for (uint32_t i = 0; i < a->moving; ++i) {
        unsigned char *p = a->data + a->active[i];
        GmValue value; memcpy(&value, p + 16 + u32(p + 4), sizeof(value));
        GmValue before = value;
        gm_value_tick(&value, time, -DBL_MAX, DBL_MAX);
        if (value.current != before.current) changes |= 1;
        if (memcmp(&value, &before, sizeof(value))) changes |= 2;
        memcpy(p + 16 + u32(p + 4), &value, sizeof(value));
        if (value.duration > 0) a->active[moving++] = a->active[i];
    }
    a->moving = moving;
    return changes;
}

int gm_attributes_moving(const GmAttributes *a) { return a && a->moving; }

uint32_t gm_attributes_write(const GmAttributes *a, unsigned char *out, double time, int explicit_time, int numeric) {
    if (!a) return 0;
    uint32_t used = 0;
    for (uint32_t at = 0; at < a->length; at += u32(a->data + at)) {
        const unsigned char *p = a->data + at;
        uint32_t key = u32(p + 4), type = u32(p + 8);
        if (numeric && type != 5) continue;
        uint32_t size = numeric ? aligned(8 + GM_VALUE_SIZE + key) : type == 5 ? aligned(24 + key) : u32(p);
        if (out) {
            unsigned char *q = out + used;
            memset(q, 0, size);
            if (type == 5) {
                GmValue value; memcpy(&value, p + 16 + key, sizeof(value));
                put32(q, size); put32(q + 4, key);
                if (numeric) { gm_value_write(&value, q + 8, time, explicit_time, -DBL_MAX, DBL_MAX); memcpy(q + 8 + GM_VALUE_SIZE, p + 16, key); }
                else {
                    put32(q + 8, 3); put32(q + 12, 8); memcpy(q + 16, p + 16, key);
                    double current = explicit_time ? gm_value_evaluate(&value, time, -DBL_MAX, DBL_MAX) : value.current;
                    memcpy(q + 16 + key, &current, 8);
                }
            } else memcpy(q, p, size);
        }
        used += size;
    }
    return used;
}

void gm_attributes_destroy(GmAttributes *a) {
    if (a && --a->references == 0) {
        --attributes_memory[0]; attributes_memory[1] -= (double)a->bytes;
        gm_allocation_remove(GM_ALLOCATION_ATTRIBUTES, a->bytes);
        free(a->data); free(a->active); free(a);
    }
}
