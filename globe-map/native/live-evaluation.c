// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "live-evaluation.h"
#include "allocation-observation.h"
#include "history-position.h"
#include "json-size.h"
#include <math.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>

#define EVALUATION_SAFE UINT64_C(9007199254740991)
#define EVALUATION_DATE 8640000000000000.0
#define EVALUATION_PROPERTY(name) (sizeof("\"" name "\":") - 1)

typedef union {
    struct { size_t bytes; unsigned category; } allocation;
    double alignment;
    void *pointer;
} EvaluationAllocation;
typedef struct {
    GmLiveObservation *observation;
    double received, event, age_basis;
    uint64_t lifetime, sequence, generation, continuity;
    uint32_t has_event, normalized, interpolation;
} EvaluationEntry;
typedef struct {
    GmLiveObservation *right;
    double position[3], start, end;
    GmHistoryHeight height;
    uint64_t height_bytes;
} EvaluationInterpolation;
struct GmLiveEvaluation {
    uint32_t references, count, interpolation_count, interpolation_capacity, bucket_count, output_capacity;
    EvaluationEntry *rows;
    EvaluationInterpolation *interpolations;
    uint32_t *buckets;
    unsigned char *output;
    uint64_t bytes;
    double info[15];
    int error;
};
static double evaluation_memory[5], evaluation_work[6];
static int evaluation_observing;
static void *evaluation_alloc(size_t bytes, unsigned category) {
    if (bytes > SIZE_MAX - sizeof(EvaluationAllocation)) return NULL;
    EvaluationAllocation *value = calloc(1, sizeof(*value) + bytes);
    if (!value) return NULL;
    value->allocation.bytes = sizeof(*value) + bytes; value->allocation.category = category;
    gm_allocation_add(GM_ALLOCATION_EVALUATION, value->allocation.bytes);
    evaluation_memory[category] += (double)value->allocation.bytes; return value + 1;
}
static void evaluation_free(void *pointer) {
    if (!pointer) return;
    EvaluationAllocation *value = (EvaluationAllocation *)pointer - 1;
    evaluation_memory[value->allocation.category] -= (double)value->allocation.bytes;
    gm_allocation_remove(GM_ALLOCATION_EVALUATION, value->allocation.bytes); free(value);
}
static int evaluation_utc(double time) { return isfinite(time) && floor(time) == time && fabs(time) <= EVALUATION_DATE; }
static int evaluation_age(double age) { return age == -1 || (isfinite(age) && floor(age) == age && age >= 0 && age <= (double)EVALUATION_SAFE); }
static int evaluation_safe(uint64_t value) { return value && value <= EVALUATION_SAFE; }
static double evaluation_zero(double value) { return value == 0 ? 0 : value; }
static void evaluation_details(const GmLiveObservation *value, uint32_t normalized, GmLiveObservationDetails *out) {
    gm_live_observation_details(value, out);
    if (!normalized) return;
    out->id.number = evaluation_zero(out->id.number); out->segment.number = evaluation_zero(out->segment.number);
    for (unsigned i = 0; i < 3; ++i) out->position[i] = evaluation_zero(out->position[i]);
    out->observed = evaluation_zero(out->observed); out->end = evaluation_zero(out->end);
    out->height.value = evaluation_zero(out->height.value); out->metadata.issued_time = evaluation_zero(out->metadata.issued_time);
}
static int evaluation_id_valid(const GmHistoryId *id) {
    return id && ((id->type == 1 && !id->length && isfinite(id->number)) ||
        (id->type == 2 && gm_json_utf8_size(id->text, id->length) != GM_JSON_SIZE_INVALID));
}
static uint32_t evaluation_hash(const GmHistoryId *id) {
    uint32_t hash = UINT32_C(2166136261) ^ id->type;
    unsigned char numeric[8]; const unsigned char *bytes = id->text; uint32_t length = id->length;
    if (id->type == 1) { double number = evaluation_zero(id->number); memcpy(numeric, &number, 8); bytes = numeric; length = 8; }
    for (uint32_t i = 0; i < length; ++i) hash = (hash ^ bytes[i]) * UINT32_C(16777619);
    return hash;
}
static int evaluation_id_equal(const GmHistoryId *a, const GmHistoryId *b) {
    if (evaluation_observing) ++evaluation_work[5];
    return a->type == b->type && (a->type == 0 || (a->type == 1 ? a->number == b->number :
        a->length == b->length && (!a->length || !memcmp(a->text, b->text, a->length))));
}
static uint64_t evaluation_id_bytes(const GmHistoryId *id) {
    return !id->type ? 4 : id->type == 1 ? gm_json_number_size(id->number) : gm_json_utf8_size(id->text, id->length);
}
static int evaluation_state_valid(const GmLivePointState *state, int clock) {
    return state && state->present == 1 && state->observation && state->normalized <= 1 && evaluation_safe(state->lifetime) &&
        evaluation_safe(state->receipt.sequence) && evaluation_safe(state->receipt.generation) && evaluation_safe(state->receipt.segment) &&
        evaluation_utc(state->receipt.received) && (!clock || (state->receipt.flags & 1)) &&
        (!(state->receipt.flags & 1) || evaluation_utc(state->receipt.event));
}
static int evaluation_input_valid(const GmLiveEvaluationInput *input, const GmLiveEvaluationInfo *info) {
    if (!evaluation_state_valid(&input->left, info->clock)) return 0;
    if (!input->right) return 1;
    if (!evaluation_state_valid(input->right, info->clock) || !evaluation_utc(input->start) || !evaluation_utc(input->end) ||
        input->end <= input->start || info->time < input->start || info->time > input->end) return 0;
    GmLiveObservationDetails left, right;
    evaluation_details(input->left.observation, 0, &left); evaluation_details(input->right->observation, 0, &right);
    return evaluation_id_equal(&left.id, &right.id);
}
static int evaluation_visible(const GmLiveObservationDetails *value, double time, double basis, double age) {
    if (value->metadata.present && value->metadata.time_basis == 3) return 1;
    if (age >= 0 && time - basis > age) return 0;
    double expiry = INFINITY;
    if (value->metadata.present && (value->metadata.kind == 1 || value->metadata.interpolation == 3))
        expiry = basis >= EVALUATION_DATE ? INFINITY : basis + 1;
    else if (value->has_end) expiry = value->metadata.end_inclusive ?
        value->end >= EVALUATION_DATE ? INFINITY : value->end + 1 : value->end;
    return time < expiry;
}
static double evaluation_basis(const GmLiveObservationDetails *value, const GmLivePointState *state, int clock) {
    return value->has_observed ? value->observed : clock ? state->receipt.event : state->receipt.received;
}
static int evaluation_height_compatible(const GmHistoryHeight *a, const GmHistoryHeight *b) {
    return a->present == b->present && (!a->present || (a->value_present == b->value_present && a->unit == b->unit &&
        a->reference == b->reference && a->placement == b->placement));
}
static int evaluation_interpolate(const GmLiveEvaluationInput *input, const GmLiveObservationDetails *left,
    double time, EvaluationInterpolation *out) {
    if (!input->right || input->left.lifetime != input->right->lifetime ||
        (left->metadata.present && left->metadata.interpolation > 1)) return 0;
    GmLiveObservationDetails right; evaluation_details(input->right->observation, input->right->normalized, &right);
    if (!evaluation_id_equal(&left->segment, &right.segment) || left->metadata.issued_present != right.metadata.issued_present ||
        (left->metadata.issued_present && left->metadata.issued_time != right.metadata.issued_time)) return 0;
    double fraction = (time - input->start) / (input->end - input->start);
    if (fraction != 0 && fraction != 1 && !evaluation_height_compatible(&left->height, &right.height)) return 0;
    if (evaluation_observing) ++evaluation_work[2];
    if (gm_history_position(left->position, right.position, fraction,
        left->metadata.present && left->metadata.interpolation == 1 ? 0 : 1, out->position) != 1) return 0;
    out->right = input->right->observation; out->start = input->start; out->end = input->end;
    const GmLiveObservationDetails *height = fraction == 1 && right.height.present ? &right : left;
    out->height = height->height; out->height_bytes = height->height_bytes;
    /* Spreading an endpoint without a height property preserves the left height. */
    if (fraction != 0 && fraction != 1 && left->height.present && left->height.value_present && left->height.value != right.height.value) {
        out->height.value = left->height.value * (1 - fraction) + right.height.value * fraction;
        out->height_bytes -= gm_json_number_size(left->height.value);
        out->height_bytes += gm_json_number_size(out->height.value);
    }
    return 1;
}
static int evaluation_add_interpolation(GmLiveEvaluation *result, const EvaluationInterpolation *value) {
    if (result->interpolation_count == result->interpolation_capacity) {
        if (result->interpolation_capacity > UINT32_MAX / 2) return 1;
        uint32_t capacity = result->interpolation_capacity ? result->interpolation_capacity * 2 : 4;
        if (sizeof(EvaluationInterpolation) > SIZE_MAX / capacity) return 1;
        EvaluationInterpolation *rows = evaluation_alloc((size_t)capacity * sizeof(*rows), 3);
        if (!rows) return 1;
        if (result->interpolation_count) memcpy(rows, result->interpolations, (size_t)result->interpolation_count * sizeof(*rows));
        evaluation_free(result->interpolations); result->interpolations = rows; result->interpolation_capacity = capacity;
    }
    if (!gm_live_observation_retain(value->right)) return 2;
    result->interpolations[result->interpolation_count++] = *value;
    ++evaluation_memory[2]; if (evaluation_observing) ++evaluation_work[3]; return 0;
}
static int evaluation_add_bytes(uint64_t *total, uint64_t bytes) {
    if (bytes > EVALUATION_SAFE || *total > EVALUATION_SAFE - bytes) return 0;
    *total += bytes; return 1;
}
static uint64_t evaluation_record_bytes(const GmLiveEvaluationRow *row, uint64_t metadata_bytes) {
    uint64_t span = 4;
    if (row->interpolated) span = 3 + EVALUATION_PROPERTY("startUtcTimeMs") + gm_json_number_size(row->interpolation_start) +
        EVALUATION_PROPERTY("endUtcTimeMs") + gm_json_number_size(row->interpolation_end);
    uint64_t bytes = 8 + EVALUATION_PROPERTY("id") + evaluation_id_bytes(&row->id) +
        EVALUATION_PROPERTY("observedUtcTimeMs") + (row->has_observed ? gm_json_number_size(row->observed) : 4) +
        EVALUATION_PROPERTY("receivedUtcTimeMs") + gm_json_number_size(row->received) +
        EVALUATION_PROPERTY("ageBasisUtcTimeMs") + gm_json_number_size(row->age_basis) +
        EVALUATION_PROPERTY("lifetime") + gm_json_number_size((double)row->lifetime) +
        EVALUATION_PROPERTY("segment") + evaluation_id_bytes(&row->segment) + EVALUATION_PROPERTY("interpolation") + span;
    if (row->metadata.present) bytes += 1 + EVALUATION_PROPERTY("metadata") + metadata_bytes;
    return bytes;
}
static int evaluation_charge(GmLiveEvaluation *result) {
    uint64_t points = 2, records = 2;
    for (uint32_t i = 0; i < result->count; ++i) {
        GmLiveEvaluationRow row; gm_live_evaluation_row(result, i, &row);
        GmLiveObservationDetails original; evaluation_details(result->rows[i].observation, 0, &original);
        uint64_t bytes = original.point_bytes;
        if (row.interpolated) {
            const EvaluationInterpolation *span = &result->interpolations[result->rows[i].interpolation - 1];
            for (unsigned axis = 0; axis < 3; ++axis) {
                bytes -= gm_json_number_size(original.position[axis]); bytes += gm_json_number_size(row.position[axis]);
            }
            if (original.height.present) bytes -= 1 + EVALUATION_PROPERTY("height") + original.height_bytes;
            if (row.height.present) bytes += 1 + EVALUATION_PROPERTY("height") + span->height_bytes;
        }
        if (!evaluation_add_bytes(&points, bytes + (i != 0)) ||
            !evaluation_add_bytes(&records, evaluation_record_bytes(&row, original.metadata_bytes) + (i != 0))) return 0;
    }
    static const uint32_t status_bytes[] = {7, 7, 5, 14};
    const double *info = result->info;
    uint64_t total = 14 + EVALUATION_PROPERTY("complete") + (info[13] ? 4 : 5) +
        EVALUATION_PROPERTY("utcTimeMs") + (info[1] ? gm_json_number_size(info[0]) : 4) +
        EVALUATION_PROPERTY("status") + status_bytes[(unsigned)info[2]] +
        EVALUATION_PROPERTY("points") + EVALUATION_PROPERTY("records") +
        EVALUATION_PROPERTY("expiredCount") + gm_json_number_size(info[4]) +
        EVALUATION_PROPERTY("clock") + (info[5] ? 7 : 9) +
        EVALUATION_PROPERTY("generation") + gm_json_number_size(info[6]) +
        EVALUATION_PROPERTY("revision") + gm_json_number_size(info[7]) +
        EVALUATION_PROPERTY("receivedUtcTimeMs") + (info[9] ? gm_json_number_size(info[8]) : 4) +
        EVALUATION_PROPERTY("eventUtcTimeMs") + (info[11] ? gm_json_number_size(info[10]) : 4) +
        EVALUATION_PROPERTY("receiptUncertain") + (info[12] ? 4 : 5) +
        EVALUATION_PROPERTY("onlyPinned") + (info[14] ? 4 : 5);
    if (!evaluation_add_bytes(&total, points) || !evaluation_add_bytes(&total, records)) return 0;
    result->bytes = total; return 1;
}
/* Keep representation bounds separate from transport membership limits. */
static int evaluation_capacity(uint32_t count, uint32_t *buckets) {
    if (count > INT_MAX || (count && (sizeof(GmLiveEvaluationInput) > SIZE_MAX / count ||
        sizeof(EvaluationEntry) > SIZE_MAX / count))) return 0;
    uint64_t required = (uint64_t)count * 2, size = count ? 8 : 0;
    while (size < required) size *= 2;
    if (size > UINT32_MAX || (size && sizeof(uint32_t) > SIZE_MAX / size)) return 0;
    *buckets = (uint32_t)size; return 1;
}
GmLiveEvaluation *gm_live_evaluation_create(const GmLiveEvaluationInfo *info,
    const GmLiveEvaluationInput *rows, uint32_t count, double max_age, int *error) {
    int status = -1; GmLiveEvaluation *result = NULL; uint32_t *validation = NULL;
    if (!info || (count && !rows) || !evaluation_age(max_age) ||
        !evaluation_safe(info->generation) || info->revision > EVALUATION_SAFE ||
        info->has_time > 1 || info->has_received > 1 || info->has_event > 1 || info->status > 3 || info->clock > 1 ||
        info->complete > 1 || info->receipt_uncertain > 1 || info->only_pinned > 1 ||
        (info->has_time ? !evaluation_utc(info->time) : info->time != 0 || count) ||
        (info->has_received ? !evaluation_utc(info->received) : info->received != 0) ||
        (info->has_event ? !evaluation_utc(info->event) : info->event != 0)) goto failure;
    uint32_t buckets = 0, visible = 0, expired = 0;
    if (!evaluation_capacity(count, &buckets)) { status = 1; goto failure; }
    validation = buckets ? evaluation_alloc((size_t)buckets * sizeof(*validation), 3) : NULL;
    if (buckets && !validation) { status = 1; goto failure; }
    for (uint32_t i = 0; i < count; ++i) {
        if (evaluation_observing) ++evaluation_work[0];
        status = -(int)i - 1;
        if (!evaluation_input_valid(rows + i, info)) goto failure;
        GmLiveObservationDetails value; evaluation_details(rows[i].left.observation, rows[i].left.normalized, &value);
        uint32_t at = evaluation_hash(&value.id) & (buckets - 1);
        while (validation[at]) {
            GmLiveObservationDetails previous; evaluation_details(rows[validation[at] - 1].left.observation, 0, &previous);
            if (evaluation_id_equal(&value.id, &previous.id)) goto failure;
            at = (at + 1) & (buckets - 1);
        }
        validation[at] = i + 1;
        if (evaluation_visible(&value, info->time, evaluation_basis(&value, &rows[i].left, info->clock), max_age)) ++visible;
        else { ++expired; if (evaluation_observing) ++evaluation_work[1]; }
    }
    if (expired > UINT32_MAX - info->expired_count) { status = 2; goto failure; }
    result = evaluation_alloc(sizeof(*result), 3);
    if (!result) { status = 1; goto failure; }
    result->references = 1; ++evaluation_memory[0];
    result->rows = visible ? evaluation_alloc((size_t)visible * sizeof(*result->rows), 3) : NULL;
    if (visible && !result->rows) { status = 1; goto failure; }
    if (visible) {
        uint32_t retained;
        if (!evaluation_capacity(visible, &retained)) { status = 1; goto failure; }
        if (retained == buckets) {
            result->buckets = validation; validation = NULL;
            memset(result->buckets, 0, (size_t)buckets * sizeof(*result->buckets));
        } else {
            /* Validation covers expired IDs too; the completed result retains
               an index proportional only to its visible rows. */
            evaluation_free(validation); validation = NULL;
            result->buckets = evaluation_alloc((size_t)retained * sizeof(*result->buckets), 3);
            if (!result->buckets) { status = 1; goto failure; }
        }
        result->bucket_count = buckets = retained;
    }
    for (uint32_t i = 0; i < count; ++i) {
        GmLiveObservationDetails value; evaluation_details(rows[i].left.observation, rows[i].left.normalized, &value);
        double basis = evaluation_basis(&value, &rows[i].left, info->clock);
        if (!evaluation_visible(&value, info->time, basis, max_age)) continue;
        if (!gm_live_observation_retain(rows[i].left.observation)) { status = 2; goto failure; }
        EvaluationEntry *entry = &result->rows[result->count++]; ++evaluation_memory[1];
        *entry = (EvaluationEntry){.observation = rows[i].left.observation, .received = rows[i].left.receipt.received,
            .event = rows[i].left.receipt.event, .age_basis = basis, .lifetime = rows[i].left.lifetime,
            .sequence = rows[i].left.receipt.sequence, .generation = rows[i].left.receipt.generation,
            .continuity = rows[i].left.receipt.segment, .has_event = (rows[i].left.receipt.flags & 1) != 0,
            .normalized = rows[i].left.normalized};
        EvaluationInterpolation interpolation;
        if (evaluation_interpolate(rows + i, &value, info->time, &interpolation)) {
            status = evaluation_add_interpolation(result, &interpolation); if (status) goto failure;
            entry->interpolation = result->interpolation_count;
        }
        uint32_t at = evaluation_hash(&value.id) & (buckets - 1);
        while (result->buckets[at]) at = (at + 1) & (buckets - 1);
        result->buckets[at] = result->count;
    }
    result->info[0] = info->time; result->info[1] = info->has_time;
    result->info[2] = visible ? 0 : info->status < 2 ? 1 : info->status;
    result->info[3] = visible; result->info[4] = info->expired_count + expired;
    result->info[5] = info->clock; result->info[6] = (double)info->generation; result->info[7] = (double)info->revision;
    result->info[8] = info->received; result->info[9] = info->has_received;
    result->info[10] = info->event; result->info[11] = info->has_event;
    result->info[12] = info->receipt_uncertain; result->info[13] = info->complete; result->info[14] = info->only_pinned;
    if (!evaluation_charge(result)) { status = 2; goto failure; }
    evaluation_free(validation); if (error) *error = 0; return result;
failure:
    evaluation_free(validation); gm_live_evaluation_destroy(result); if (error) *error = status; return NULL;
}
int gm_live_evaluation_retain(GmLiveEvaluation *result) {
    if (!result) return 1;
    if (result->references == UINT32_MAX) return 0;
    ++result->references; return 1;
}
void gm_live_evaluation_destroy(GmLiveEvaluation *result) {
    if (!result || --result->references) return;
    for (uint32_t i = 0; i < result->count; ++i) gm_live_observation_destroy(result->rows[i].observation);
    for (uint32_t i = 0; i < result->interpolation_count; ++i) gm_live_observation_destroy(result->interpolations[i].right);
    evaluation_memory[1] -= result->count; evaluation_memory[2] -= result->interpolation_count;
    evaluation_free(result->rows); evaluation_free(result->buckets); evaluation_free(result->interpolations); evaluation_free(result->output);
    --evaluation_memory[0]; evaluation_free(result);
}
int gm_live_evaluation_error(const GmLiveEvaluation *result) { return result ? result->error : -1; }
const double *gm_live_evaluation_info(const GmLiveEvaluation *result) { return result ? result->info : NULL; }
uint32_t gm_live_evaluation_count(const GmLiveEvaluation *result) { return result ? result->count : 0; }
int gm_live_evaluation_row(const GmLiveEvaluation *result, uint32_t index, GmLiveEvaluationRow *out) {
    if (!result || index >= result->count || !out) return 0;
    const EvaluationEntry *entry = &result->rows[index]; GmLiveObservationDetails value;
    evaluation_details(entry->observation, entry->normalized, &value);
    GmLiveEvaluationRow row = {.id = value.id, .segment = value.segment, .height = value.height, .metadata = value.metadata,
        .attributes = value.attributes, .observed = value.observed, .received = entry->received, .age_basis = entry->age_basis,
        .lifetime = entry->lifetime, .sequence = entry->sequence, .generation = entry->generation, .continuity = entry->continuity,
        .has_observed = value.has_observed, .normalized = entry->normalized};
    memcpy(row.position, value.position, sizeof(row.position));
    if (entry->interpolation) {
        const EvaluationInterpolation *span = &result->interpolations[entry->interpolation - 1];
        memcpy(row.position, span->position, sizeof(row.position)); row.height = span->height;
        row.interpolated = 1; row.interpolation_start = span->start; row.interpolation_end = span->end;
    }
    *out = row; return 1;
}
uint32_t gm_live_evaluation_find(const GmLiveEvaluation *result, const GmHistoryId *id) {
    if (!result || !result->bucket_count || !evaluation_id_valid(id)) return UINT32_MAX;
    uint32_t at = evaluation_hash(id) & (result->bucket_count - 1);
    while (result->buckets[at]) {
        uint32_t index = result->buckets[at] - 1; GmLiveObservationDetails value;
        evaluation_details(result->rows[index].observation, 0, &value);
        if (evaluation_id_equal(id, &value.id)) return index;
        at = (at + 1) & (result->bucket_count - 1);
    }
    return UINT32_MAX;
}
static uint64_t evaluation_align(uint32_t bytes) { return ((uint64_t)bytes + 7) & ~UINT64_C(7); }
static void evaluation_put32(unsigned char *out, uint32_t value) { memcpy(out, &value, 4); }
static void evaluation_put64(unsigned char *out, double value) { memcpy(out, &value, 8); }
static uint32_t evaluation_u32(const unsigned char *input) { uint32_t value; memcpy(&value, input, 4); return value; }
const unsigned char *gm_live_evaluation_read(GmLiveEvaluation *result, uint32_t first, uint32_t count) {
    if (!result) return NULL;
    if (first > result->count || count > result->count - first) { result->error = -1; return NULL; }
    uint64_t total = 8;
    for (uint32_t i = first; i < first + count; ++i) {
        GmLiveEvaluationRow row; gm_live_evaluation_row(result, i, &row);
        total += GM_LIVE_EVALUATION_RECORD + evaluation_align(row.id.length) + evaluation_align(row.segment.length) +
            gm_attributes_write(row.attributes, NULL, 0, 0, 0);
    }
    if (total > UINT32_MAX || total > SIZE_MAX) { result->error = 1; return NULL; }
    if (total > result->output_capacity) {
        unsigned char *output = evaluation_alloc((size_t)total, 4);
        if (!output) { result->error = 1; return NULL; }
        evaluation_free(result->output); result->output = output; result->output_capacity = (uint32_t)total;
    }
    memset(result->output, 0, (size_t)total); evaluation_put32(result->output, count); evaluation_put32(result->output + 4, (uint32_t)total);
    uint32_t at = 8;
    for (uint32_t i = first; i < first + count; ++i) {
        GmLiveEvaluationRow value; gm_live_evaluation_row(result, i, &value);
        GmLiveObservationDetails original; evaluation_details(result->rows[i].observation, value.normalized, &original);
        unsigned char *row = result->output + at;
        uint32_t attr_at = (uint32_t)(GM_LIVE_EVALUATION_RECORD + evaluation_align(value.id.length) + evaluation_align(value.segment.length));
        uint32_t attrs = gm_attributes_write(value.attributes, row + attr_at, 0, 0, 0), size = attr_at + attrs;
        evaluation_put32(row, size); evaluation_put32(row + 8, value.id.type); evaluation_put32(row + 12, value.id.length);
        evaluation_put64(row + 16, value.id.number); evaluation_put64(row + 24, result->rows[i].event);
        evaluation_put64(row + 32, value.observed); evaluation_put64(row + 40, original.end); evaluation_put64(row + 48, value.metadata.issued_time);
        for (unsigned axis = 0; axis < 3; ++axis) evaluation_put64(row + 56 + axis * 8, value.position[axis]);
        evaluation_put64(row + 80, value.height.value); evaluation_put64(row + 88, value.segment.number);
        uint32_t flags = result->rows[i].has_event | (value.has_observed ? 2 : 0) | (original.has_end ? 4 : 0) |
            (value.metadata.issued_present ? 8 : 0) | (value.height.present ? 16 : 0) | (value.height.value_present ? 32 : 0) |
            (value.metadata.present ? 64 : 0) | (value.metadata.end_inclusive ? 128 : 0);
        evaluation_put32(row + 96, flags); evaluation_put32(row + 100, value.segment.type); evaluation_put32(row + 104, value.segment.length);
        evaluation_put32(row + 108, value.height.reference); evaluation_put32(row + 116, value.height.unit); evaluation_put32(row + 120, value.height.placement);
        evaluation_put32(row + 124, value.metadata.kind); evaluation_put32(row + 128, value.metadata.interpolation); evaluation_put32(row + 132, value.metadata.time_basis);
        evaluation_put32(row + 136, attrs); evaluation_put64(row + 144, value.received); evaluation_put64(row + 152, value.age_basis);
        evaluation_put64(row + 160, (double)value.lifetime); evaluation_put64(row + 168, (double)value.sequence);
        evaluation_put64(row + 176, (double)value.generation); evaluation_put64(row + 184, (double)value.continuity);
        evaluation_put64(row + GM_LIVE_EVALUATION_START, value.interpolation_start);
        evaluation_put64(row + GM_LIVE_EVALUATION_END, value.interpolation_end);
        evaluation_put32(row + GM_LIVE_EVALUATION_INTERPOLATED, value.interpolated);
        if (value.id.length) memcpy(row + GM_LIVE_EVALUATION_RECORD, value.id.text, value.id.length);
        if (value.segment.length) memcpy(row + GM_LIVE_EVALUATION_RECORD + evaluation_align(value.id.length), value.segment.text, value.segment.length);
        if (value.normalized) for (uint32_t offset = 0; offset < attrs; offset += evaluation_u32(row + attr_at + offset)) {
            unsigned char *attribute = row + attr_at + offset;
            if (evaluation_u32(attribute + 8) == 3) {
                unsigned char *number = attribute + 16 + evaluation_u32(attribute + 4); double scalar;
                memcpy(&scalar, number, 8); evaluation_put64(number, evaluation_zero(scalar));
            }
        }
        at += size;
    }
    if (evaluation_observing) evaluation_work[4] += count;
    result->error = 0; return result->output;
}
uint64_t gm_live_evaluation_bytes(const GmLiveEvaluation *result) { return result ? result->bytes : 0; }
const double *gm_live_evaluation_memory(void) { return evaluation_memory; }
const double *gm_live_evaluation_observe(int enabled) { evaluation_observing = enabled != 0; return evaluation_work; }
