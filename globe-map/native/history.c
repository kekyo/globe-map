// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "history.h"
#include "history-position.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

#define HISTORY_BUCKETS 8192u
#define HISTORY_NONE UINT32_MAX
#define HISTORY_DELETED 128u
#define DATE_LIMIT 8640000000000000.0
#define SAFE_INTEGER 9007199254740991.0

typedef struct {
    double time, end, position[3], height, issued;
    GmAttributes *attributes;
    uint32_t subject, line, segment, flags, reference, unit, placement;
    uint32_t kind, interpolation, basis, lifetime;
} HistoryRecord;

typedef struct {
    GmHistoryId id;
    uint32_t next, first, count, timeless;
} HistorySubject;

struct GmHistory {
    HistoryRecord *records;
    HistorySubject *subjects;
    uint32_t count, record_capacity, subject_count, subject_capacity;
    uint32_t buckets[HISTORY_BUCKETS];
    uint32_t *order, order_capacity;
    double *times;
    uint32_t time_count, time_capacity;
    unsigned char *input;
    uint32_t input_capacity;
    size_t id_bytes, attribute_bytes, exclusive_accounted, attributes_accounted;
    double info[10], adjacent[2];
    int sealed;
    uint32_t last_error;
};

struct GmHistoryFrame {
    GmHistoryPoint *points;
    uint32_t *links, *buckets, count, capacity;
    unsigned char *text, *output;
    uint32_t text_bytes, output_capacity;
    size_t attribute_bytes, exclusive_accounted, attributes_accounted;
    double info[6];
};

static int observing;
static double work[4], memory[6];
static void count_work(uint32_t index, uint32_t count) { if (observing) work[index] += count; }
const double *gm_history_observe(int enabled) { observing = enabled != 0; return work; }
const double *gm_history_memory(void) { return memory; }
uint32_t gm_history_error(const GmHistory *h) { return h ? h->last_error : 0; }

static int history_invalid(GmHistory *h, uint32_t row, uint32_t reason) {
    h->last_error = reason;
    return -(int)row - 1;
}

static uint32_t read32(const unsigned char *p) { uint32_t value; memcpy(&value, p, 4); return value; }
static double read64(const unsigned char *p) { double value; memcpy(&value, p, 8); return value; }
static void write32(unsigned char *p, uint32_t value) { memcpy(p, &value, 4); }
static void write64(unsigned char *p, double value) { memcpy(p, &value, 8); }
static uint32_t align8(uint32_t n) { return (n + 7u) & ~7u; }
static int timestamp(double value) { return isfinite(value) && fabs(value) <= DATE_LIMIT && trunc(value) == value; }
static int setting(double value) { return value == -1 || (isfinite(value) && value >= 0 && value <= SAFE_INTEGER && trunc(value) == value); }

static size_t history_bytes(const GmHistory *h) {
    return sizeof(*h) + (size_t)h->record_capacity * sizeof(HistoryRecord) +
        (size_t)h->subject_capacity * sizeof(HistorySubject) + h->id_bytes +
        (size_t)h->order_capacity * sizeof(uint32_t) + (size_t)h->time_capacity * sizeof(double) + h->input_capacity;
}
static void account_history(GmHistory *h) {
    size_t bytes = history_bytes(h);
    memory[1] += (double)bytes - h->exclusive_accounted;
    memory[4] += (double)h->attribute_bytes - h->attributes_accounted;
    h->exclusive_accounted = bytes; h->attributes_accounted = h->attribute_bytes;
    h->info[8] = (double)(bytes - h->input_capacity + h->attribute_bytes); h->info[9] = h->input_capacity;
}
static size_t frame_bytes(const GmHistoryFrame *f) {
    return sizeof(*f) + (size_t)f->capacity * (sizeof(GmHistoryPoint) + sizeof(uint32_t)) +
        (f->buckets ? HISTORY_BUCKETS * sizeof(uint32_t) : 0) + f->text_bytes + f->output_capacity;
}
static void account_frame(GmHistoryFrame *f) {
    size_t bytes = frame_bytes(f);
    memory[3] += (double)bytes - f->exclusive_accounted;
    memory[5] += (double)f->attribute_bytes - f->attributes_accounted;
    f->exclusive_accounted = bytes; f->attributes_accounted = f->attribute_bytes;
    f->info[4] = (double)(bytes - f->output_capacity + f->attribute_bytes); f->info[5] = f->output_capacity;
}

static int utf8(const unsigned char *text, uint32_t length) {
    for (uint32_t i = 0; i < length;) {
        unsigned char c = text[i++];
        if (c < 128) continue;
        uint32_t remaining, code, minimum;
        if (c >= 0xc2 && c <= 0xdf) { remaining = 1; code = c & 31u; minimum = 0x80; }
        else if (c >= 0xe0 && c <= 0xef) { remaining = 2; code = c & 15u; minimum = 0x800; }
        else if (c >= 0xf0 && c <= 0xf4) { remaining = 3; code = c & 7u; minimum = 0x10000; }
        else return 0;
        if (remaining > length - i) return 0;
        while (remaining--) { c = text[i++]; if ((c & 0xc0u) != 0x80u) return 0; code = (code << 6) | (c & 63u); }
        if (code < minimum || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return 0;
    }
    return 1;
}
static int valid_id(const GmHistoryId *id) {
    return id && ((id->type == 1 && isfinite(id->number) && !id->length) ||
        (id->type == 2 && (!id->length || (id->text && utf8(id->text, id->length)))));
}
static uint32_t hash_id(const GmHistoryId *id) {
    double number = id->number == 0 ? 0 : id->number;
    const unsigned char *data = id->type == 1 ? (const unsigned char *)&number : id->text;
    uint32_t length = id->type == 1 ? 8 : id->length, hash = 2166136261u ^ id->type;
    for (uint32_t i = 0; i < length; ++i) hash = (hash ^ data[i]) * 16777619u;
    return hash & (HISTORY_BUCKETS - 1);
}
static int same_id(const GmHistoryId *a, const GmHistoryId *b) {
    return a->type == b->type && (a->type == 1 ? a->number == b->number :
        a->length == b->length && (!a->length || !memcmp(a->text, b->text, a->length)));
}
static uint32_t subject(const GmHistory *h, const GmHistoryId *id) {
    for (uint32_t i = h->buckets[hash_id(id)]; i != HISTORY_NONE; i = h->subjects[i].next)
        if (same_id(&h->subjects[i].id, id)) return i;
    return HISTORY_NONE;
}

GmHistory *gm_history_create(void) {
    GmHistory *h = calloc(1, sizeof(*h)); if (!h) return NULL;
    for (uint32_t i = 0; i < HISTORY_BUCKETS; ++i) h->buckets[i] = HISTORY_NONE;
    ++memory[0]; account_history(h); return h;
}
void gm_history_destroy(GmHistory *h) {
    if (!h) return;
    for (uint32_t i = 0; i < h->count; ++i) gm_attributes_destroy(h->records[i].attributes);
    for (uint32_t i = 0; i < h->subject_count; ++i) free((void *)h->subjects[i].id.text);
    free(h->records); free(h->subjects); free(h->input); free(h->order); free(h->times);
    --memory[0]; memory[1] -= h->exclusive_accounted; memory[4] -= h->attributes_accounted; free(h);
}
void *gm_history_reserve(GmHistory *h, uint32_t bytes) {
    if (!h || bytes > GM_HISTORY_MAX_BYTES || history_bytes(h) - h->input_capacity + h->attribute_bytes + bytes > GM_HISTORY_MAX_BYTES) return NULL;
    if (bytes <= h->input_capacity) return h->input;
    unsigned char *next = malloc(bytes); if (!next) return NULL;
    if (h->input_capacity) memcpy(next, h->input, h->input_capacity);
    free(h->input); h->input = next; h->input_capacity = bytes; account_history(h); return next;
}

static int valid_record(const unsigned char *p, uint32_t available) {
    if (available < GM_HISTORY_INPUT_RECORD) return 0;
    uint32_t size = read32(p), op = read32(p + 4), type = read32(p + 8), length = read32(p + 12);
    if (size < GM_HISTORY_INPUT_RECORD || size % 8 || size > available || op > 1 || length > size - GM_HISTORY_INPUT_RECORD) return 0;
    uint32_t id_bytes = align8(length), attributes = read32(p + 112), flags = read32(p + 84);
    if (id_bytes > size - GM_HISTORY_INPUT_RECORD || attributes != size - GM_HISTORY_INPUT_RECORD - id_bytes || read32(p + 116) || flags > 127) return 0;
    GmHistoryId id = {type, length, read64(p + 16), type == 2 ? p + GM_HISTORY_INPUT_RECORD : NULL};
    if (!valid_id(&id)) return 0;
    if (op) return !flags && !attributes && timestamp(read64(p + 24));
    int timeless = (flags & GM_HISTORY_FLAG_TIMELESS) != 0;
    if ((!timeless && !timestamp(read64(p + 24))) || !isfinite(read64(p + 48)) ||
        !isfinite(read64(p + 56)) || fabs(read64(p + 56)) > 90 || !isfinite(read64(p + 64))) return 0;
    if ((flags & GM_HISTORY_FLAG_END) && (timeless || !timestamp(read64(p + 32)) || read64(p + 32) < read64(p + 24) ||
        (read64(p + 32) == read64(p + 24) && !(flags & GM_HISTORY_FLAG_END_INCLUSIVE)))) return 0;
    if (flags & GM_HISTORY_FLAG_METADATA) {
        uint32_t kind = read32(p + 100), interpolation = read32(p + 104), basis = read32(p + 108);
        if (kind > 2 || interpolation > 3 || basis > 3 || (kind == 2 && !(flags & GM_HISTORY_FLAG_END)) ||
            (kind == 1 && (flags & GM_HISTORY_FLAG_END)) || (timeless && (kind != 0 || basis != 3))) return 0;
        if ((flags & GM_HISTORY_FLAG_ISSUED) && !timestamp(read64(p + 40))) return 0;
    } else if (flags & (GM_HISTORY_FLAG_ISSUED | GM_HISTORY_FLAG_END_INCLUSIVE)) return 0;
    if (flags & GM_HISTORY_FLAG_HEIGHT) {
        if (!read32(p + 88) || read32(p + 92) > 1 || read32(p + 96) > 2 ||
            ((flags & GM_HISTORY_FLAG_HEIGHT_VALUE) && !isfinite(read64(p + 72)))) return 0;
    } else if (flags & GM_HISTORY_FLAG_HEIGHT_VALUE) return 0;
    const unsigned char *data = p + GM_HISTORY_INPUT_RECORD + id_bytes;
    if (!gm_attributes_validate(data, attributes)) return 0;
    for (uint32_t at = 0; at < attributes; at += read32(data + at)) {
        const unsigned char *a = data + at; uint32_t attr_type = read32(a + 8), key = read32(a + 4);
        if (attr_type < 1 || attr_type > 4 || !utf8(a + 16, key) ||
            (attr_type == 4 && !utf8(a + 16 + key, read32(a + 12)))) return 0;
    }
    return 1;
}

static uint32_t grow_capacity(uint32_t previous, uint32_t needed) {
    uint32_t capacity = previous ? previous : 16;
    while (capacity < needed) capacity *= 2;
    return capacity;
}
static int new_subject(GmHistory *h, const GmHistoryId *id, uint32_t timeless, uint32_t *result) {
    if (h->subject_count >= GM_HISTORY_MAX_SUBJECTS) return 0;
    if (h->subject_count == h->subject_capacity) {
        uint32_t capacity = grow_capacity(h->subject_capacity, h->subject_count + 1);
        if (capacity > GM_HISTORY_MAX_SUBJECTS) capacity = GM_HISTORY_MAX_SUBJECTS;
        if (history_bytes(h) + h->attribute_bytes + (size_t)(capacity - h->subject_capacity) * sizeof(HistorySubject) > GM_HISTORY_MAX_BYTES) return 0;
        HistorySubject *subjects = malloc((size_t)capacity * sizeof(*subjects)); if (!subjects) return 0;
        if (h->subject_count) memcpy(subjects, h->subjects, (size_t)h->subject_count * sizeof(*subjects));
        free(h->subjects); h->subjects = subjects; h->subject_capacity = capacity; account_history(h);
    }
    unsigned char *text = NULL;
    if (id->length) {
        if (history_bytes(h) + h->attribute_bytes + id->length > GM_HISTORY_MAX_BYTES) return 0;
        text = malloc(id->length); if (!text) return 0; memcpy(text, id->text, id->length);
    }
    uint32_t index = h->subject_count++, bucket = hash_id(id);
    h->subjects[index] = (HistorySubject){.id=*id,.next=h->buckets[bucket],.timeless=timeless};
    h->subjects[index].id.text = text; h->buckets[bucket] = index;
    h->id_bytes += id->length; account_history(h); *result = index; return 1;
}

int gm_history_append(GmHistory *h, uint32_t bytes) {
    if (!h) return -1;
    h->last_error = 0;
    if (h->sealed || bytes < 8 || bytes > h->input_capacity || read32(h->input + 4)) return history_invalid(h, 0, 1);
    uint32_t count = read32(h->input), at = 8;
    if (count > (bytes - 8) / GM_HISTORY_INPUT_RECORD || count > INT32_MAX - h->count) return history_invalid(h, 0, 1);
    for (uint32_t i = 0; i < count; ++i) {
        if (!valid_record(h->input + at, bytes - at)) return history_invalid(h, i, 1);
        at += read32(h->input + at);
    }
    if (at != bytes) return history_invalid(h, 0, 1);
    if (!count) return 0;
    if ((size_t)count * sizeof(HistoryRecord) > GM_HISTORY_MAX_BYTES - sizeof(GmHistory)) return 1;
    GmHistory *pending = gm_history_create(); if (!pending) return 1;
    pending->records = calloc(count, sizeof(HistoryRecord));
    if (!pending->records) { gm_history_destroy(pending); return 1; }
    pending->record_capacity = count; account_history(pending);
    int result = 1; at = 8;
    for (uint32_t i = 0; i < count; ++i) {
        const unsigned char *p = h->input + at; uint32_t flags = read32(p + 84), length = read32(p + 12);
        GmHistoryId id = {read32(p + 8), length, read64(p + 16), read32(p + 8) == 2 ? p + GM_HISTORY_INPUT_RECORD : NULL};
        uint32_t index = subject(h, &id), timeless = (flags & GM_HISTORY_FLAG_TIMELESS) != 0;
        if (index != HISTORY_NONE) {
            if (h->subjects[index].timeless != timeless) { result = history_invalid(h, i, 2); goto finished; }
        } else {
            uint32_t fresh = subject(pending, &id);
            if (fresh == HISTORY_NONE) {
                if (h->subject_count + pending->subject_count >= GM_HISTORY_MAX_SUBJECTS || !new_subject(pending, &id, timeless, &fresh)) goto finished;
            } else if (pending->subjects[fresh].timeless != timeless) { result = history_invalid(h, i, 2); goto finished; }
            index = h->subject_count + fresh;
        }
        HistoryRecord *r = pending->records + i;
        r->subject = index; r->line = h->count + i; r->flags = flags | (read32(p + 4) ? HISTORY_DELETED : 0);
        r->time = timeless ? 0 : read64(p + 24);
        if (!(r->flags & HISTORY_DELETED)) {
            r->end = flags & GM_HISTORY_FLAG_END ? read64(p + 32) : 0;
            for (uint32_t axis = 0; axis < 3; ++axis) r->position[axis] = read64(p + 48 + axis * 8);
            r->segment = read32(p + 80);
            if (flags & GM_HISTORY_FLAG_HEIGHT) {
                r->height = flags & GM_HISTORY_FLAG_HEIGHT_VALUE ? read64(p + 72) : 0;
                r->reference = read32(p + 88); r->unit = read32(p + 92); r->placement = read32(p + 96);
            }
            if (flags & GM_HISTORY_FLAG_METADATA) {
                r->kind = read32(p + 100); r->interpolation = read32(p + 104); r->basis = read32(p + 108);
                r->issued = flags & GM_HISTORY_FLAG_ISSUED ? read64(p + 40) : 0;
            }
            uint32_t attr_bytes = read32(p + 112);
            if (history_bytes(h) + h->attribute_bytes + history_bytes(pending) + pending->attribute_bytes + attr_bytes > GM_HISTORY_MAX_BYTES) goto finished;
            int attributes = gm_attributes_static(p + GM_HISTORY_INPUT_RECORD + align8(length), attr_bytes, &r->attributes);
            if (attributes != 1) { result = attributes == 0 ? 1 : history_invalid(h, i, 1); goto finished; }
            pending->attribute_bytes += gm_attributes_bytes(r->attributes);
        }
        ++pending->count; account_history(pending); at += read32(p);
    }
    uint32_t total = h->count + count, subjects = h->subject_count + pending->subject_count;
    uint32_t record_capacity = grow_capacity(h->record_capacity, total), subject_capacity = grow_capacity(h->subject_capacity, subjects);
    if (subject_capacity > GM_HISTORY_MAX_SUBJECTS) subject_capacity = GM_HISTORY_MAX_SUBJECTS;
    size_t base = history_bytes(h) + h->attribute_bytes + pending->id_bytes + pending->attribute_bytes -
        (size_t)h->record_capacity * sizeof(HistoryRecord) - (size_t)h->subject_capacity * sizeof(HistorySubject);
    if (base + (size_t)record_capacity * sizeof(HistoryRecord) + (size_t)subject_capacity * sizeof(HistorySubject) > GM_HISTORY_MAX_BYTES) {
        record_capacity = total; subject_capacity = subjects;
        if (base + (size_t)record_capacity * sizeof(HistoryRecord) + (size_t)subject_capacity * sizeof(HistorySubject) > GM_HISTORY_MAX_BYTES) goto finished;
    }
    HistoryRecord *records = record_capacity == h->record_capacity ? h->records : malloc((size_t)record_capacity * sizeof(*records));
    HistorySubject *next_subjects = subject_capacity == h->subject_capacity ? h->subjects : malloc((size_t)subject_capacity * sizeof(*next_subjects));
    if (!records || !next_subjects) {
        if (records != h->records) free(records);
        if (next_subjects != h->subjects) free(next_subjects);
        goto finished;
    }
    // No failing operation follows: both candidate arrays and all owned payloads exist.
    if (records != h->records) { if (h->count) memcpy(records, h->records, (size_t)h->count * sizeof(*records)); free(h->records); }
    if (next_subjects != h->subjects) { if (h->subject_count) memcpy(next_subjects, h->subjects, (size_t)h->subject_count * sizeof(*next_subjects)); free(h->subjects); }
    h->records = records; h->record_capacity = record_capacity; h->subjects = next_subjects; h->subject_capacity = subject_capacity;
    memcpy(h->records + h->count, pending->records, (size_t)count * sizeof(*records));
    if (pending->subject_count) memcpy(h->subjects + h->subject_count, pending->subjects, (size_t)pending->subject_count * sizeof(*next_subjects));
    h->count = total;
    for (uint32_t i = h->subject_count; i < subjects; ++i) {
        uint32_t bucket = hash_id(&h->subjects[i].id); h->subjects[i].next = h->buckets[bucket]; h->buckets[bucket] = i;
    }
    h->subject_count = subjects; h->id_bytes += pending->id_bytes; h->attribute_bytes += pending->attribute_bytes;
    pending->count = pending->subject_count = 0; pending->id_bytes = pending->attribute_bytes = 0;
    account_history(pending); account_history(h); result = 0;
finished:
    gm_history_destroy(pending); return result;
}

static int same_record(const HistoryRecord *a, const HistoryRecord *b) {
    if ((a->flags & HISTORY_DELETED) || (b->flags & HISTORY_DELETED)) return (a->flags & HISTORY_DELETED) == (b->flags & HISTORY_DELETED);
    return a->flags == b->flags && a->end == b->end && a->segment == b->segment &&
        a->position[0] == b->position[0] && a->position[1] == b->position[1] && a->position[2] == b->position[2] &&
        a->height == b->height && a->reference == b->reference && a->unit == b->unit && a->placement == b->placement &&
        a->kind == b->kind && a->interpolation == b->interpolation && a->basis == b->basis && a->issued == b->issued &&
        gm_attributes_equal(a->attributes, b->attributes, 0);
}
static int order_less(const GmHistory *h, uint32_t left, uint32_t right) {
    const HistoryRecord *a = h->records + left, *b = h->records + right;
    return a->subject != b->subject ? a->subject < b->subject : a->time != b->time ? a->time < b->time : a->line < b->line;
}
static void sift(const GmHistory *h, uint32_t *order, uint32_t root, uint32_t count) {
    while (root < count / 2) {
        uint32_t child = root * 2 + 1;
        if (child + 1 < count && order_less(h, order[child], order[child + 1])) ++child;
        if (!order_less(h, order[root], order[child])) break;
        uint32_t swap = order[root]; order[root] = order[child]; order[child] = swap; root = child;
    }
}
static void sort_order(const GmHistory *h, uint32_t *order, uint32_t count) {
    for (uint32_t i = count / 2; i > 0; --i) sift(h, order, i - 1, count);
    for (uint32_t i = count; i > 1; --i) { uint32_t swap = order[0]; order[0] = order[i - 1]; order[i - 1] = swap; sift(h, order, 0, i - 1); }
}
static int compare_time(const void *left, const void *right) {
    double a = *(const double *)left, b = *(const double *)right; return (a > b) - (a < b);
}

int gm_history_seal(GmHistory *h) {
    if (!h) return -1;
    h->last_error = 0;
    if (h->sealed) return 0;
    // Staging is unnecessary once numeric records and attribute owners are detached.
    free(h->input); h->input = NULL; h->input_capacity = 0; account_history(h);
    if (history_bytes(h) + h->attribute_bytes + (size_t)h->count * (sizeof(uint32_t) + sizeof(double)) > GM_HISTORY_MAX_BYTES) return 1;
    uint32_t *order = h->count ? malloc((size_t)h->count * sizeof(uint32_t)) : NULL;
    double *times = h->count ? malloc((size_t)h->count * sizeof(double)) : NULL;
    if (h->count && (!order || !times)) { free(order); free(times); return 1; }
    uint32_t time_count = 0;
    for (uint32_t i = 0; i < h->count; ++i) { order[i] = i; if (!(h->records[i].flags & GM_HISTORY_FLAG_TIMELESS)) times[time_count++] = h->records[i].time; }
    sort_order(h, order, h->count);
    if (time_count) qsort(times, time_count, sizeof(double), compare_time);
    uint32_t unique = 0;
    for (uint32_t i = 0; i < time_count; ++i) if (!unique || times[i] != times[unique - 1]) times[unique++] = times[i];
    double end = -INFINITY, conflicts = 0; uint32_t kept = 0, at = 0;
    for (uint32_t subject_index = 0; subject_index < h->subject_count; ++subject_index) {
        HistorySubject *s = h->subjects + subject_index; uint32_t first = at;
        while (at < h->count && h->records[order[at]].subject == subject_index) ++at;
        s->first = kept; s->count = 0;
        if (s->timeless) {
            uint32_t best = order[first];
            for (uint32_t i = first + 1; i < at; ++i) {
                const HistoryRecord *a = h->records + order[i], *b = h->records + best;
                if ((a->flags & GM_HISTORY_FLAG_ISSUED ? a->issued : -INFINITY) >= (b->flags & GM_HISTORY_FLAG_ISSUED ? b->issued : -INFINITY)) best = order[i];
            }
            h->records[best].lifetime = 1; order[kept++] = best; s->count = 1; continue;
        }
        for (uint32_t i = first; i < at;) {
            uint32_t next = i + 1, issued = HISTORY_NONE;
            while (next < at && h->records[order[next]].time == h->records[order[i]].time) ++next;
            for (uint32_t j = i; j < next; ++j) {
                HistoryRecord *r = h->records + order[j];
                if (!(r->flags & HISTORY_DELETED) && (r->flags & GM_HISTORY_FLAG_ISSUED) &&
                    (issued == HISTORY_NONE || r->issued >= h->records[issued].issued)) issued = order[j];
            }
            for (uint32_t j = i; j < next; ++j) {
                uint32_t index = order[j]; HistoryRecord *r = h->records + index;
                if (issued != HISTORY_NONE && !(r->flags & HISTORY_DELETED) && index != issued) {
                    if (!same_record(r, h->records + issued)) ++conflicts;
                    continue;
                }
                order[kept++] = index; ++s->count;
            }
            i = next;
        }
        HistoryRecord *previous = NULL, *explicit_end = NULL, *last_sample = NULL;
        uint32_t lifetime = 0; int exists = 0;
        for (uint32_t i = s->first; i < s->first + s->count; ++i) {
            HistoryRecord *r = h->records + order[i];
            double covered_end = r->flags & GM_HISTORY_FLAG_END ? r->end : r->time;
            if (covered_end > end) end = covered_end;
            if (previous && previous->time == r->time && !same_record(previous, r)) ++conflicts;
            if (!(r->flags & HISTORY_DELETED)) {
                if (explicit_end && (r->time < explicit_end->end || ((explicit_end->flags & GM_HISTORY_FLAG_END_INCLUSIVE) && r->time == explicit_end->end)) &&
                    !(r->time == explicit_end->time && same_record(r, explicit_end))) {
                    free(order); free(times); return history_invalid(h, r->line, 3);
                }
                if (r->flags & GM_HISTORY_FLAG_END) explicit_end = r;
                if (!exists || (last_sample && (last_sample->flags & GM_HISTORY_FLAG_END) && last_sample->end < r->time)) ++lifetime;
                exists = 1; last_sample = r;
            } else exists = 0;
            r->lifetime = lifetime; previous = r;
        }
    }
    h->order = order; h->order_capacity = h->count; h->times = times; h->time_capacity = h->count; h->time_count = unique;
    h->sealed = 1; h->info[0] = h->count; h->info[1] = conflicts; h->info[2] = h->subject_count;
    h->info[3] = unique != 0; h->info[4] = unique ? times[0] : 0; h->info[5] = unique ? end : 0;
    h->info[6] = unique != 0; h->info[7] = unique ? times[unique - 1] : 0;
    account_history(h); return 0;
}

int gm_history_window(GmHistory *h, double start, double end, const uint32_t *offsets, uint32_t count) {
    if (!h || !h->sealed || !timestamp(start) || !timestamp(end) || start > end ||
        (count && (!offsets || count != h->subject_count))) return 0;
    for (uint32_t i = 0; i < count; ++i) {
        const HistorySubject *s = h->subjects + i;
        if (offsets[i] > UINT32_MAX - s->count || (s->timeless && offsets[i])) return 0;
    }
    for (uint32_t i = 0; i < count; ++i) {
        const HistorySubject *s = h->subjects + i;
        for (uint32_t j = 0; j < s->count; ++j)
            h->records[h->order[s->first + j]].lifetime += offsets[i];
    }
    // Endpoints needed for interpolation may lie outside the complete range.
    // Conversely, a held observation may cover the whole slice on its own.
    h->info[3] = 1; h->info[4] = start; h->info[5] = end;
    return 1;
}

const double *gm_history_info(const GmHistory *h) { return h && h->sealed ? h->info : NULL; }
int gm_history_has_id(const GmHistory *h, const GmHistoryId *id) { return h && h->sealed && valid_id(id) && subject(h, id) != HISTORY_NONE; }
int gm_history_contains(const GmHistory *h, uint32_t type, double number, const unsigned char *text, uint32_t length) {
    GmHistoryId id = {type, length, number, text}; return gm_history_has_id(h, &id);
}
const double *gm_history_times(const GmHistory *h, uint32_t *count) {
    if (count) *count = h && h->sealed ? h->time_count : 0;
    return h && h->sealed && h->time_count ? h->times : NULL;
}
uint32_t gm_history_times_count(const GmHistory *h) { return h && h->sealed ? h->time_count : 0; }
const double *gm_history_times_pointer(const GmHistory *h) { return gm_history_times(h, NULL); }
const double *gm_history_adjacent(GmHistory *h, double time, int direction) {
    if (!h || !h->sealed || !isfinite(time) || fabs(time) > DATE_LIMIT ||
        (direction != -1 && direction != 1)) return NULL;
    uint32_t lower = 0, upper = h->time_count;
    while (lower < upper) {
        count_work(1, 1);
        uint32_t middle = lower + (upper - lower) / 2;
        if (h->times[middle] < time || (direction > 0 && h->times[middle] == time)) lower = middle + 1;
        else upper = middle;
    }
    int present = direction < 0 ? lower != 0 : lower < h->time_count;
    h->adjacent[0] = present;
    h->adjacent[1] = present ? h->times[direction < 0 ? lower - 1 : lower] : 0;
    return h->adjacent;
}

typedef struct { uint32_t record, next; double fraction; } HistorySelection;
static int compatible_height(const HistoryRecord *a, const HistoryRecord *b) {
    return (a->flags & (GM_HISTORY_FLAG_HEIGHT | GM_HISTORY_FLAG_HEIGHT_VALUE)) == (b->flags & (GM_HISTORY_FLAG_HEIGHT | GM_HISTORY_FLAG_HEIGHT_VALUE)) &&
        a->reference == b->reference && a->unit == b->unit && a->placement == b->placement;
}
static uint32_t select_record(const GmHistory *h, const HistorySubject *s, double time, double age, double gap, HistorySelection *selection, uint32_t *expired) {
    count_work(0, 1);
    uint32_t lower = 0, upper = s->count;
    if (s->timeless) lower = 1;
    else while (lower < upper) {
        count_work(1, 1); uint32_t middle = lower + (upper - lower) / 2;
        if (h->records[h->order[s->first + middle]].time <= time) lower = middle + 1; else upper = middle;
    }
    if (!lower) return 0;
    uint32_t index = h->order[s->first + lower - 1]; const HistoryRecord *r = h->records + index;
    if (r->flags & HISTORY_DELETED) return 0;
    if (!s->timeless && (((r->kind == 1 || r->interpolation == 3) && time != r->time) ||
        ((r->flags & GM_HISTORY_FLAG_END) && ((r->flags & GM_HISTORY_FLAG_END_INCLUSIVE) ? time > r->end : time >= r->end)) ||
        (age != -1 && time - r->time > age))) { ++*expired; return 0; }
    *selection = (HistorySelection){index, HISTORY_NONE, 0};
    if (!s->timeless && r->kind == 0 && (r->interpolation == 1 || (r->interpolation == 0 && gap != -1)) && time > r->time && lower < s->count) {
        uint32_t next = lower;
        while (next + 1 < s->count && h->records[h->order[s->first + next + 1]].time == h->records[h->order[s->first + lower]].time) ++next;
        uint32_t next_index = h->order[s->first + next]; const HistoryRecord *n = h->records + next_index;
        if (!(n->flags & HISTORY_DELETED) && r->lifetime == n->lifetime && r->segment == n->segment &&
            (r->flags & GM_HISTORY_FLAG_ISSUED) == (n->flags & GM_HISTORY_FLAG_ISSUED) && r->issued == n->issued &&
            (r->interpolation == 1 || n->time - r->time <= gap) && compatible_height(r, n)) {
            selection->next = next_index; selection->fraction = (time - r->time) / (n->time - r->time);
        }
    }
    return 1;
}

void gm_history_frame_destroy(GmHistoryFrame *f) {
    if (!f) return;
    for (uint32_t i = 0; i < f->count; ++i) gm_attributes_destroy(f->points[i].attributes);
    free(f->points); free(f->links); free(f->buckets); free(f->text); free(f->output);
    --memory[2]; memory[3] -= f->exclusive_accounted; memory[5] -= f->attributes_accounted; free(f);
}
int gm_history_evaluate(const GmHistory *h, double time, double age, double gap, GmHistoryFrame **result) {
    if (!h || !h->sealed || !result || !timestamp(time) || !setting(age) || !setting(gap)) return -1;
    HistorySelection *selected = h->subject_count ? malloc((size_t)h->subject_count * sizeof(*selected)) : NULL;
    if (h->subject_count && !selected) return 1;
    int outside = h->info[3] && (time < h->info[4] || time > h->info[5]);
    uint32_t count = 0, expired = 0, timeless = 0; size_t text_bytes = 0, attributes = 0;
    // Timeless subjects retain their own insertion order ahead of timed subjects.
    for (int pass = 1; pass >= 0; --pass) for (uint32_t i = 0; i < h->subject_count; ++i) {
        const HistorySubject *s = h->subjects + i;
        if ((int)s->timeless != pass || (outside && !pass)) continue;
        if (select_record(h, s, time, age, gap, selected + count, &expired)) {
            text_bytes += s->id.length; attributes += gm_attributes_bytes(h->records[selected[count].record].attributes);
            ++count; if (pass) ++timeless;
        }
    }
    size_t bytes = sizeof(GmHistoryFrame) + (size_t)count * (sizeof(GmHistoryPoint) + sizeof(uint32_t)) +
        (count ? HISTORY_BUCKETS * sizeof(uint32_t) : 0) + text_bytes;
    if (bytes + attributes > GM_HISTORY_MAX_BYTES) { free(selected); return 1; }
    GmHistoryFrame *f = calloc(1, sizeof(*f)); if (!f) { free(selected); return 1; }
    ++memory[2]; account_frame(f);
    f->points = count ? calloc(count, sizeof(GmHistoryPoint)) : NULL;
    f->links = count ? malloc((size_t)count * sizeof(uint32_t)) : NULL;
    f->buckets = count ? malloc(HISTORY_BUCKETS * sizeof(uint32_t)) : NULL;
    f->text = text_bytes ? malloc(text_bytes) : NULL;
    if ((count && (!f->points || !f->links || !f->buckets)) || (text_bytes && !f->text)) { free(selected); gm_history_frame_destroy(f); return 1; }
    f->capacity = count; f->text_bytes = (uint32_t)text_bytes; account_frame(f);
    if (count) for (uint32_t i = 0; i < HISTORY_BUCKETS; ++i) f->buckets[i] = HISTORY_NONE;
    uint32_t text_at = 0;
    for (uint32_t i = 0; i < count; ++i) {
        const HistorySelection *selection = selected + i; const HistoryRecord *r = h->records + selection->record;
        GmHistoryPoint *p = f->points + i; p->id = h->subjects[r->subject].id;
        if (p->id.length) { memcpy(f->text + text_at, p->id.text, p->id.length); p->id.text = f->text + text_at; text_at += p->id.length; }
        else p->id.text = NULL;
        memcpy(p->position, r->position, sizeof(p->position));
        p->height = (GmHistoryHeight){r->height, (r->flags & GM_HISTORY_FLAG_HEIGHT) != 0, (r->flags & GM_HISTORY_FLAG_HEIGHT_VALUE) != 0, r->unit, r->reference, r->placement};
        p->metadata = (GmHistoryMetadata){r->issued, (r->flags & GM_HISTORY_FLAG_METADATA) != 0, r->kind,
            (r->flags & GM_HISTORY_FLAG_END_INCLUSIVE) != 0, r->interpolation, r->basis, (r->flags & GM_HISTORY_FLAG_ISSUED) != 0};
        p->observed_time = r->time; p->lifetime = r->lifetime; p->timeless = (r->flags & GM_HISTORY_FLAG_TIMELESS) != 0;
        if (selection->next != HISTORY_NONE) {
            const HistoryRecord *next = h->records + selection->next;
            if (gm_history_position(r->position, next->position, selection->fraction, r->interpolation == 1 ? 0 : 1, p->position) == 1) {
                p->interpolated = 1; p->interpolation_start = r->time; p->interpolation_end = next->time; count_work(2, 1);
                if (p->height.value_present && r->height != next->height) p->height.value = r->height * (1 - selection->fraction) + next->height * selection->fraction;
            }
        }
        if (!gm_attributes_retain(r->attributes)) { free(selected); gm_history_frame_destroy(f); return 1; }
        p->attributes = r->attributes; f->attribute_bytes += gm_attributes_bytes(p->attributes); ++f->count;
        uint32_t bucket = hash_id(&p->id); f->links[i] = f->buckets[bucket]; f->buckets[bucket] = i; count_work(3, 1);
    }
    free(selected); f->info[0] = time; f->info[1] = outside && !timeless ? 2 : count ? 0 : 1;
    f->info[2] = count; f->info[3] = expired; account_frame(f); *result = f; return 0;
}

const GmHistoryPoint *gm_history_frame_points(const GmHistoryFrame *f, uint32_t *count) {
    if (count) *count = f ? f->count : 0;
    return f ? f->points : NULL;
}
const double *gm_history_frame_info(const GmHistoryFrame *f) { return f ? f->info : NULL; }
const GmHistoryPoint *gm_history_frame_find(const GmHistoryFrame *f, const GmHistoryId *id) {
    if (!f || !f->count || !valid_id(id)) return NULL;
    for (uint32_t i = f->buckets[hash_id(id)]; i != HISTORY_NONE; i = f->links[i]) if (same_id(&f->points[i].id, id)) return f->points + i;
    return NULL;
}
static const unsigned char *write_frame(GmHistoryFrame *f, const GmHistoryPoint *points, uint32_t count) {
    size_t bytes = 8;
    /* Both callers pass count == 0 when points is NULL. */
    for (uint32_t i = 0; i < count; ++i) bytes += GM_HISTORY_FRAME_RECORD + align8(points[i].id.length) + gm_attributes_write(points[i].attributes, NULL, 0, 0, 0);
    if (bytes > GM_HISTORY_MAX_BYTES || frame_bytes(f) - f->output_capacity + f->attribute_bytes + bytes > GM_HISTORY_MAX_BYTES) return NULL;
    if (bytes > f->output_capacity) {
        unsigned char *output = malloc(bytes); if (!output) return NULL;
        free(f->output); f->output = output; f->output_capacity = (uint32_t)bytes; account_frame(f);
    }
    memset(f->output, 0, bytes); write32(f->output, count); write32(f->output + 4, (uint32_t)bytes);
    uint32_t at = 8;
    for (uint32_t i = 0; i < count; ++i) {
        const GmHistoryPoint *p = points + i; unsigned char *out = f->output + at;
        uint32_t attributes = gm_attributes_write(p->attributes, NULL, 0, 0, 0), id_bytes = align8(p->id.length);
        uint32_t size = GM_HISTORY_FRAME_RECORD + id_bytes + attributes;
        uint32_t flags = (p->height.present ? GM_HISTORY_FLAG_HEIGHT : 0) | (p->height.value_present ? GM_HISTORY_FLAG_HEIGHT_VALUE : 0) |
            (p->metadata.present ? GM_HISTORY_FLAG_METADATA : 0) | (p->metadata.issued_present ? GM_HISTORY_FLAG_ISSUED : 0) |
            (p->metadata.end_inclusive ? GM_HISTORY_FLAG_END_INCLUSIVE : 0) | (p->timeless ? GM_HISTORY_FLAG_TIMELESS : 0);
        write32(out, size); write32(out + 8, p->id.type); write32(out + 12, p->id.length); write64(out + 16, p->id.number);
        write64(out + 24, p->observed_time); write64(out + 40, p->metadata.issued_time);
        for (uint32_t axis = 0; axis < 3; ++axis) write64(out + 48 + axis * 8, p->position[axis]);
        write64(out + 72, p->height.value); write32(out + 84, flags); write32(out + 88, p->height.reference);
        write32(out + 92, p->height.unit); write32(out + 96, p->height.placement); write32(out + 100, p->metadata.kind);
        write32(out + 104, p->metadata.interpolation); write32(out + 108, p->metadata.time_basis); write32(out + 112, attributes);
        write32(out + 120, p->lifetime); write32(out + 124, p->interpolated); write64(out + 128, p->interpolation_start); write64(out + 136, p->interpolation_end);
        if (p->id.length) memcpy(out + GM_HISTORY_FRAME_RECORD, p->id.text, p->id.length);
        gm_attributes_write(p->attributes, out + GM_HISTORY_FRAME_RECORD + id_bytes, 0, 0, 0); at += size;
    }
    return f->output;
}
const unsigned char *gm_history_frame_read(GmHistoryFrame *f, uint32_t first, uint32_t count) {
    if (!f || first > f->count || count > f->count - first) return NULL;
    return write_frame(f, count ? f->points + first : NULL, count);
}
const unsigned char *gm_history_frame_query(GmHistoryFrame *f, uint32_t type, double number, const unsigned char *text, uint32_t length) {
    GmHistoryId id = {type, length, number, text}; if (!f || !valid_id(&id)) return NULL;
    const GmHistoryPoint *point = gm_history_frame_find(f, &id);
    return point ? write_frame(f, point, 1) : write_frame(f, NULL, 0);
}
