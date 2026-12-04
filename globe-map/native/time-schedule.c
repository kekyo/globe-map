// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "time-schedule.h"
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define SCHEDULE_DATE 8640000000000000.0
#define SCHEDULE_SAFE 9007199254740991.0

struct GmTimeSchedule {
    size_t count; /* Nonzero denotes a list; zero denotes a regular schedule. */
    double start, end, step;
    double values[];
};

struct GmTimeQuery {
    GmTimeSource *sources;
    size_t capacity;
    double output[2];
};

#if defined(__wasm__)
/* JavaScript writes this explicitly documented Wasm32 ABI, never the host layout. */
typedef char ScheduleWasmScalarLayout[
    sizeof(void *) == 4 && sizeof(size_t) == 4 && sizeof(int) == 4 && sizeof(double) == 8 ? 1 : -1];
typedef char ScheduleWasmSourceLayout[
    sizeof(GmTimeSource) == 16 && offsetof(GmTimeSource, kind) == 0 &&
    offsetof(GmTimeSource, owner) == 4 && offsetof(GmTimeSource, generation) == 8 ? 1 : -1];
#endif

static double schedule_memory[4], schedule_work[8], query_memory[8];
static int schedule_observing;

static void schedule_refresh_memory(void) {
    query_memory[6] = schedule_memory[2] + query_memory[4];
    if (!schedule_observing) return;
    if (schedule_memory[2] > schedule_memory[3]) schedule_memory[3] = schedule_memory[2];
    if (query_memory[4] > query_memory[5]) query_memory[5] = query_memory[4];
    if (query_memory[6] > query_memory[7]) query_memory[7] = query_memory[6];
}

static int schedule_time(double value) {
    return isfinite(value) && fabs(value) <= SCHEDULE_DATE;
}

static int schedule_integer_time(double value) {
    return schedule_time(value) && trunc(value) == value;
}

static int schedule_positive_safe(double value) {
    return isfinite(value) && value > 0 && value <= SCHEDULE_SAFE && trunc(value) == value;
}

static GmTimeSchedule *schedule_allocate(size_t count) {
    size_t bytes = sizeof(GmTimeSchedule) + count * sizeof(double);
    GmTimeSchedule *schedule = malloc(bytes);
    if (!schedule) return NULL;
    schedule->count = count;
    schedule->start = schedule->end = schedule->step = 0;
    ++schedule_memory[0];
    schedule_memory[1] += count;
    schedule_memory[2] += bytes;
    schedule_refresh_memory();
    return schedule;
}

int gm_time_schedule_create_list(const double *times, size_t count, GmTimeSchedule **output) {
    if (!output || !times || !count) return -1;
    if (count > (SIZE_MAX - sizeof(GmTimeSchedule)) / sizeof(double)) return 1;
    for (size_t i = 0; i < count; ++i)
        if (!schedule_integer_time(times[i]) || (i && times[i] <= times[i - 1])) return -1;
    GmTimeSchedule *schedule = schedule_allocate(count);
    if (!schedule) return 1;
    memcpy(schedule->values, times, count * sizeof(double));
    *output = schedule;
    return 0;
}

int gm_time_schedule_create_regular(double start, double end, double step, GmTimeSchedule **output) {
    if (!output || !schedule_integer_time(start) || !schedule_integer_time(end) ||
        end < start || !schedule_positive_safe(step)) return -1;
    double span = end - start;
    if (span > SCHEDULE_SAFE || trunc(span) != span) return -1;
    GmTimeSchedule *schedule = schedule_allocate(0);
    if (!schedule) return 1;
    schedule->start = start;
    schedule->end = end;
    schedule->step = step;
    *output = schedule;
    return 0;
}

void gm_time_schedule_destroy(GmTimeSchedule *schedule) {
    if (!schedule) return;
    --schedule_memory[0];
    schedule_memory[1] -= schedule->count;
    schedule_memory[2] -= sizeof(*schedule) + schedule->count * sizeof(double);
    schedule_refresh_memory();
    free(schedule);
}

int gm_time_schedule_coverage(const GmTimeSchedule *schedule,
    const double **times, size_t *count, GmTimeRange *range) {
    if (!schedule || !times || !count || !range) return -1;
    *times = schedule->count ? schedule->values : NULL;
    *count = schedule->count;
    range->start = schedule->count ? schedule->values[0] : schedule->start;
    range->end = schedule->count ? schedule->values[schedule->count - 1] : schedule->end;
    return 0;
}

static int schedule_adjacent(const GmTimeSchedule *schedule, double time, int direction, double *output) {
    if (schedule->count) {
        size_t low = 0, high = schedule->count;
        while (low < high) {
            size_t mid = low + (high - low) / 2;
            if (schedule_observing) ++schedule_work[2];
            if (direction < 0 ? schedule->values[mid] < time : schedule->values[mid] <= time)
                low = mid + 1;
            else high = mid;
        }
        if (direction < 0 ? low == 0 : low == schedule->count) return 0;
        *output = schedule->values[direction < 0 ? low - 1 : low];
        return 1;
    }
    if (schedule_observing) ++schedule_work[3];
    double last = floor((schedule->end - schedule->start) / schedule->step);
    double index;
    /* Preserve the legacy arithmetic order, including rounded candidates that fail
     * the final strict test. Do not search for a mathematically closer replacement. */
    if (direction < 0) {
        index = ceil((time - schedule->start) / schedule->step) - 1;
        if (index > last) index = last;
    } else {
        index = floor((time - schedule->start) / schedule->step) + 1;
        if (index < 0) index = 0;
    }
    if (index < 0 || index > last) return 0;
    double candidate = schedule->start + index * schedule->step;
    if (direction < 0 ? candidate >= time : candidate <= time) return 0;
    *output = candidate;
    return 1;
}

static int schedule_source_valid(const GmTimeSource *source) {
    switch (source->kind) {
        case GM_TIME_SOURCE_SCHEDULE: return source->owner.schedule != NULL;
        case GM_TIME_SOURCE_HISTORY: return source->owner.history != NULL;
        case GM_TIME_SOURCE_LIVE_HISTORY:
            return source->owner.live_history && schedule_positive_safe(source->generation);
        default: return 0;
    }
}

int gm_time_sources_adjacent(const GmTimeSource *sources, size_t count,
    double time, int direction, double output[2]) {
    if (schedule_observing) ++schedule_work[0];
    if (!output || (!sources && count) || count > SIZE_MAX / sizeof(GmTimeSource) ||
        !schedule_time(time) || (direction != -1 && direction != 1)) return -1;
    for (size_t i = 0; i < count; ++i) {
        if (schedule_observing) ++schedule_work[1];
        if (!schedule_source_valid(sources + i)) return -1;
    }
    int present = 0;
    double selected = 0;
    for (size_t i = 0; i < count; ++i) {
        const GmTimeSource *source = sources + i;
        if (schedule_observing) ++schedule_work[1];
        int found;
        double candidate = 0;
        if (source->kind == GM_TIME_SOURCE_SCHEDULE) {
            found = schedule_adjacent(source->owner.schedule, time, direction, &candidate);
        } else {
            const double *result;
            if (source->kind == GM_TIME_SOURCE_HISTORY) {
                if (schedule_observing) ++schedule_work[4];
                result = gm_history_adjacent(source->owner.history, time, direction);
            } else {
                if (schedule_observing) ++schedule_work[5];
                result = gm_live_history_adjacent(source->owner.live_history, time, direction, source->generation);
            }
            if (!result) return -1;
            /* A later descriptor can query this same owner's different generation. */
            found = result[0] != 0;
            candidate = result[1];
        }
        if (!found) continue;
        if (schedule_observing) ++schedule_work[6];
        if (!present || (direction < 0 ? candidate > selected : candidate < selected)) {
            present = 1;
            selected = candidate;
        }
    }
    output[0] = present;
    output[1] = selected;
    if (schedule_observing) schedule_work[7] += 2 * sizeof(double);
    return 0;
}

int gm_time_sources_latest(const GmTimeSource *sources, size_t count, double output[2]) {
    if (schedule_observing) ++schedule_work[0];
    if (!output || (!sources && count) || count > SIZE_MAX / sizeof(GmTimeSource)) return -1;
    for (size_t i = 0; i < count; ++i) {
        const GmTimeSource *source = sources + i;
        if (schedule_observing) ++schedule_work[1];
        if (source->kind == GM_TIME_SOURCE_LIVE_HISTORY) {
            if (!source->owner.live_history || source->generation != 0) return -1;
        } else if (!schedule_source_valid(source)) return -1;
    }
    int present = 0;
    double selected = 0;
    for (size_t i = 0; i < count; ++i) {
        const GmTimeSource *source = sources + i;
        if (schedule_observing) ++schedule_work[1];
        int found;
        double candidate;
        if (source->kind == GM_TIME_SOURCE_SCHEDULE) {
            const GmTimeSchedule *schedule = source->owner.schedule;
            found = 1;
            candidate = schedule->count ? schedule->values[schedule->count - 1] : schedule->end;
        } else if (source->kind == GM_TIME_SOURCE_HISTORY) {
            if (schedule_observing) ++schedule_work[4];
            const double *info = gm_history_info(source->owner.history);
            if (!info) return -1;
            found = info[6] != 0;
            candidate = info[7];
        } else {
            if (schedule_observing) ++schedule_work[5];
            double latest[2];
            if (gm_live_history_latest_time(source->owner.live_history, latest)) return -1;
            found = latest[0] != 0;
            candidate = latest[1];
        }
        if (!found) continue;
        if (schedule_observing) ++schedule_work[6];
        /* Unlike strict adjacent queries, Math.max gives +0 priority at a tie. */
        if (!present || candidate > selected ||
            (candidate == 0 && selected == 0 && !signbit(candidate))) {
            present = 1;
            selected = candidate;
        }
    }
    output[0] = present;
    output[1] = selected;
    if (schedule_observing) schedule_work[7] += 2 * sizeof(double);
    return 0;
}

const double *gm_time_schedule_observe(int enabled) {
    if (enabled && !schedule_observing) {
        schedule_memory[3] = schedule_memory[2];
        query_memory[5] = query_memory[4];
        query_memory[7] = query_memory[6];
    }
    schedule_observing = enabled != 0;
    return schedule_work;
}

const double *gm_time_schedule_memory(void) { return schedule_memory; }

GmTimeQuery *gm_time_query_create(void) {
    GmTimeQuery *query = calloc(1, sizeof(*query));
    if (!query) return NULL;
    ++query_memory[0];
    query_memory[3] += sizeof(query->output);
    query_memory[4] += sizeof(*query);
    schedule_refresh_memory();
    return query;
}

GmTimeSource *gm_time_query_reserve(GmTimeQuery *query, size_t count) {
    if (!query || count > SIZE_MAX / sizeof(GmTimeSource)) return NULL;
    if (count <= query->capacity) return query->sources;
    size_t bytes = count * sizeof(GmTimeSource);
    GmTimeSource *sources = calloc(count, sizeof(*sources));
    if (!sources) return NULL;
    query_memory[1] += count;
    query_memory[2] += bytes;
    query_memory[4] += bytes;
    /* Count the candidate before retiring the previous allocation, including overlap. */
    schedule_refresh_memory();
    size_t previous = query->capacity * sizeof(GmTimeSource);
    query_memory[1] -= query->capacity;
    query_memory[2] -= previous;
    query_memory[4] -= previous;
    free(query->sources);
    query->sources = sources;
    query->capacity = count;
    schedule_refresh_memory();
    return sources;
}

void gm_time_query_clear(GmTimeQuery *query, size_t count) {
    if (!query) return;
    if (count > query->capacity) count = query->capacity;
    if (count) memset(query->sources, 0, count * sizeof(GmTimeSource));
}

const double *gm_time_query_adjacent(GmTimeQuery *query, size_t count, double time, int direction) {
    if (!query) return NULL;
    int status = -1;
    if (count <= query->capacity)
        status = gm_time_sources_adjacent(query->sources, count, time, direction, query->output);
    gm_time_query_clear(query, count);
    return status ? NULL : query->output;
}

const double *gm_time_query_latest(GmTimeQuery *query, size_t count) {
    if (!query) return NULL;
    int status = -1;
    if (count <= query->capacity)
        status = gm_time_sources_latest(query->sources, count, query->output);
    gm_time_query_clear(query, count);
    return status ? NULL : query->output;
}

void gm_time_query_destroy(GmTimeQuery *query) {
    if (!query) return;
    size_t bytes = query->capacity * sizeof(GmTimeSource);
    --query_memory[0];
    query_memory[1] -= query->capacity;
    query_memory[2] -= bytes;
    query_memory[3] -= sizeof(query->output);
    query_memory[4] -= sizeof(*query) + bytes;
    free(query->sources);
    free(query);
    schedule_refresh_memory();
}

const double *gm_time_query_memory(void) { return query_memory; }
