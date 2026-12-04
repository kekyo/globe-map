// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "time-coverage.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

#define COVERAGE_DATE 8640000000000000.0

typedef struct {
    const double *times;
    const GmTimeRange *ranges;
    size_t count, cursor;
    GmTimeRange range;
} CoverageView;

typedef struct {
    void *memory;
    size_t bytes, view_capacity, range_capacity, width_capacity;
    size_t view_bytes, interval_bytes, run_bytes;
    CoverageView *views;
    GmTimeRange *ranges;
    unsigned char *bins;
    double *runs;
} CoverageWorkspace;

struct GmTimeCoverage {
    GmTimeSource *sources;
    size_t capacity;
    CoverageWorkspace workspace;
    double extent[3], resolved[7], empty_runs[1];
};

static double coverage_work[10], coverage_memory[10];
static int coverage_observing;

static void coverage_peak(void) {
    if (coverage_observing && coverage_memory[8] > coverage_memory[9])
        coverage_memory[9] = coverage_memory[8];
}

static void coverage_workspace_charge(const CoverageWorkspace *workspace, int add) {
    double direction = add ? 1 : -1;
    coverage_memory[3] += direction * workspace->bytes;
    coverage_memory[4] += direction * workspace->view_bytes;
    coverage_memory[5] += direction * workspace->interval_bytes;
    coverage_memory[6] += direction * workspace->width_capacity;
    coverage_memory[7] += direction * workspace->run_bytes;
    coverage_memory[8] += direction * workspace->bytes;
    coverage_peak();
}

static int coverage_time(double value) {
    return isfinite(value) && fabs(value) <= COVERAGE_DATE;
}

static int coverage_range(double start, double end) {
    return coverage_time(start) && coverage_time(end) && start <= end;
}

static double coverage_min(double a, double b) {
    if (a == 0 && b == 0) return signbit(a) || signbit(b) ? -0.0 : 0.0;
    return a < b ? a : b;
}

static double coverage_max(double a, double b) {
    if (a == 0 && b == 0) return signbit(a) && signbit(b) ? -0.0 : 0.0;
    return a > b ? a : b;
}

GmTimeCoverage *gm_time_coverage_create(void) {
    GmTimeCoverage *query = calloc(1, sizeof(*query));
    if (!query) return NULL;
    ++coverage_memory[0];
    coverage_memory[8] += sizeof(*query);
    coverage_peak();
    return query;
}

GmTimeSource *gm_time_coverage_reserve(GmTimeCoverage *query, size_t count) {
    if (!query || count > SIZE_MAX / sizeof(GmTimeSource)) return NULL;
    if (count <= query->capacity) return query->sources;
    GmTimeSource *sources = calloc(count, sizeof(*sources));
    if (!sources) return NULL;
    size_t bytes = count * sizeof(*sources), previous = query->capacity * sizeof(*sources);
    coverage_memory[1] += count;
    coverage_memory[2] += bytes;
    coverage_memory[8] += bytes;
    coverage_peak();
    free(query->sources);
    coverage_memory[1] -= query->capacity;
    coverage_memory[2] -= previous;
    coverage_memory[8] -= previous;
    query->sources = sources;
    query->capacity = count;
    return sources;
}

void gm_time_coverage_clear(GmTimeCoverage *query, size_t count) {
    if (!query) return;
    if (count > query->capacity) count = query->capacity;
    if (count) memset(query->sources, 0, count * sizeof(*query->sources));
}

void gm_time_coverage_destroy(GmTimeCoverage *query) {
    if (!query) return;
    coverage_workspace_charge(&query->workspace, 0);
    free(query->workspace.memory);
    free(query->sources);
    --coverage_memory[0];
    coverage_memory[1] -= query->capacity;
    coverage_memory[2] -= query->capacity * sizeof(*query->sources);
    coverage_memory[8] -= sizeof(*query) + query->capacity * sizeof(*query->sources);
    free(query);
}

/* Only fixed-size metadata is read here. Raw union and automatic range never
   prepare gaps, traverse list values, or observe an unadopted live validity end. */
static int coverage_raw(const GmTimeSource *source, GmTimeRange *range) {
    if (coverage_observing) ++coverage_work[1];
    if (source->kind == GM_TIME_SOURCE_SCHEDULE) {
        const double *times;
        size_t count;
        return gm_time_schedule_coverage(source->owner.schedule, &times, &count, range) ? -1 : 1;
    }
    const double *info;
    if (source->kind == GM_TIME_SOURCE_HISTORY) {
        if (!source->owner.history || !(info = gm_history_info(source->owner.history))) return -1;
        if (!info[3]) return 0;
        *range = (GmTimeRange){info[4], info[5]};
    } else if (source->kind == GM_TIME_SOURCE_LIVE_HISTORY) {
        info = gm_live_history_generation_range(source->owner.live_history, source->generation);
        if (!info) return -1;
        if (!info[0]) return 0;
        *range = (GmTimeRange){info[1], info[2]};
    } else return -1;
    return 1;
}

static int coverage_union(GmTimeCoverage *query, size_t count, int extend, double now, double output[3]) {
    double start = INFINITY, end = -INFINITY;
    for (size_t i = 0; i < count; ++i) {
        const GmTimeSource *source = query->sources + i;
        GmTimeRange range;
        int present = coverage_raw(source, &range);
        if (present < 0) return 0;
        if (!present) continue;
        if (extend && source->kind == GM_TIME_SOURCE_LIVE_HISTORY &&
            source->generation == gm_live_history_generation(source->owner.live_history))
            range.end = coverage_max(range.end, now);
        start = coverage_min(start, range.start);
        end = coverage_max(end, range.end);
    }
    output[0] = start <= end;
    output[1] = output[0] ? start : 0;
    output[2] = output[0] ? end : 0;
    return 1;
}

static int coverage_preflight(GmTimeCoverage *query, size_t count, size_t *ranges) {
    *ranges = 0;
    for (size_t i = 0; i < count; ++i) {
        const GmTimeSource *source = query->sources + i;
        if (source->kind == GM_TIME_SOURCE_LIVE_HISTORY) {
            if (coverage_observing) ++coverage_work[1];
            size_t required = 0;
            int status = gm_live_history_coverage(source->owner.live_history, source->generation,
                NULL, NULL, 0, &required, coverage_observing ? coverage_work + 2 : NULL);
            if (status < 0 || required > SIZE_MAX - *ranges) return 0;
            *ranges += required;
        } else {
            GmTimeRange range;
            if (coverage_raw(source, &range) < 0) return 0;
        }
    }
    return 1;
}

static int coverage_layout(size_t *offset, size_t count, size_t size, size_t *begin, size_t *bytes) {
    /* All stored arrays need at most eight-byte alignment on the host/Wasm32 ABI. */
    if (*offset > SIZE_MAX - 7 || count > SIZE_MAX / size) return 0;
    *begin = (*offset + 7) & ~(size_t)7;
    *bytes = count * size;
    if (*bytes > SIZE_MAX - *begin) return 0;
    *offset = *begin + *bytes;
    return 1;
}

static int coverage_workspace(GmTimeCoverage *query, size_t count, size_t ranges, size_t width,
    CoverageWorkspace *output) {
    *output = query->workspace;
    if (count <= output->view_capacity && ranges <= output->range_capacity && width <= output->width_capacity) return 1;
    if (count < output->view_capacity) count = output->view_capacity;
    if (ranges < output->range_capacity) ranges = output->range_capacity;
    if (width < output->width_capacity) width = output->width_capacity;
    CoverageWorkspace next = {0};
    size_t views_at, ranges_at, bins_at, runs_at, bin_bytes;
    if (ranges > SIZE_MAX / 2 ||
        !coverage_layout(&next.bytes, count, sizeof(CoverageView), &views_at, &next.view_bytes) ||
        !coverage_layout(&next.bytes, ranges * 2, sizeof(GmTimeRange), &ranges_at, &next.interval_bytes) ||
        !coverage_layout(&next.bytes, width, 1, &bins_at, &bin_bytes) ||
        !coverage_layout(&next.bytes, width ? 1 + 4 * ((width + 1) / 2) : 0,
            sizeof(double), &runs_at, &next.run_bytes)) return 0;
    next.memory = malloc(next.bytes);
    if (!next.memory) return 0;
    next.view_capacity = count; next.range_capacity = ranges; next.width_capacity = width;
    unsigned char *memory = next.memory;
    next.views = (CoverageView *)(memory + views_at);
    next.ranges = (GmTimeRange *)(memory + ranges_at);
    next.bins = memory + bins_at;
    /* coverage_layout aligns this byte offset to a whole double. */
    next.runs = (double *)next.memory + runs_at / sizeof(*next.runs);
    coverage_workspace_charge(&next, 1);
    *output = next;
    return 1;
}

static int coverage_prepare(GmTimeCoverage *query, size_t count, CoverageWorkspace *workspace) {
    if (count) memset(workspace->views, 0, count * sizeof(*workspace->views));
    size_t used = 0;
    for (size_t i = 0; i < count; ++i) {
        const GmTimeSource *source = query->sources + i;
        CoverageView *view = workspace->views + i;
        if (source->kind == GM_TIME_SOURCE_LIVE_HISTORY) {
            if (coverage_observing) ++coverage_work[1];
            size_t capacity = workspace->range_capacity;
            GmTimeRange *output = capacity ? workspace->ranges + used : NULL;
            GmTimeRange *scratch = capacity ? workspace->ranges + capacity : NULL;
            int status = gm_live_history_coverage(source->owner.live_history, source->generation,
                output, scratch, capacity - used, &view->count, coverage_observing ? coverage_work + 2 : NULL);
            if (status) return 0;
            view->ranges = output;
            used += view->count;
            if (coverage_observing) coverage_work[4] += view->count;
        } else if (source->kind == GM_TIME_SOURCE_SCHEDULE) {
            if (coverage_observing) ++coverage_work[1];
            if (gm_time_schedule_coverage(source->owner.schedule, &view->times, &view->count, &view->range)) return 0;
            if (!view->times) { view->ranges = &view->range; view->count = 1; }
        } else {
            int present = coverage_raw(source, &view->range);
            if (present < 0) return 0;
            view->ranges = &view->range;
            view->count = (size_t)present;
        }
    }
    return 1;
}

static void coverage_finish(GmTimeCoverage *query, size_t count, CoverageWorkspace *workspace, int success) {
    /* Clear views as well as input descriptors: borrowed provider-list pointers
       must not survive a synchronous call, even in unused workspace capacity. */
    if (count) memset(workspace->views, 0, count * sizeof(*workspace->views));
    if (workspace->memory != query->workspace.memory) {
        CoverageWorkspace retired = success ? query->workspace : *workspace;
        if (success) query->workspace = *workspace;
        coverage_workspace_charge(&retired, 0);
        free(retired.memory);
    }
    gm_time_coverage_clear(query, count);
}

static GmTimeRange coverage_interval(const CoverageView *view, size_t index) {
    if (view->times) return (GmTimeRange){view->times[index], view->times[index]};
    return view->ranges[index];
}

static void coverage_common(CoverageWorkspace *workspace, size_t count, double output[3]) {
    if (!count) return;
    for (size_t i = 0; i < count; ++i) if (!workspace->views[i].count) return;
    double first = INFINITY, last = -INFINITY;
    for (;;) {
        double start = -INFINITY, end = INFINITY;
        size_t advance = 0;
        if (coverage_observing) ++coverage_work[5];
        for (size_t i = 0; i < count; ++i) {
            CoverageView *view = workspace->views + i;
            GmTimeRange range = coverage_interval(view, view->cursor);
            start = coverage_max(start, range.start);
            /* Last-on-tie matches the legacy pairwise intersection cursor rule. */
            if (range.end <= end) advance = i;
            end = coverage_min(end, range.end);
        }
        if (start <= end) { first = coverage_min(first, start); last = coverage_max(last, end); }
        CoverageView *next = workspace->views + advance;
        if (++next->cursor == next->count) break;
    }
    output[0] = first <= last;
    output[1] = output[0] ? first : 0;
    output[2] = output[0] ? last : 0;
}

const double *gm_time_coverage_extent(GmTimeCoverage *query, size_t count, int mode) {
    if (coverage_observing) ++coverage_work[0];
    if (!query) return NULL;
    double result[3] = {0};
    if (count > query->capacity || (mode != 0 && mode != 1)) goto failed;
    if (!mode) {
        if (!coverage_union(query, count, 0, 0, result)) goto failed;
        gm_time_coverage_clear(query, count);
    } else {
        size_t ranges;
        CoverageWorkspace workspace;
        if (!coverage_preflight(query, count, &ranges) ||
            !coverage_workspace(query, count, ranges, 0, &workspace)) goto failed;
        if (!coverage_prepare(query, count, &workspace)) {
            coverage_finish(query, count, &workspace, 0); return NULL;
        }
        coverage_common(&workspace, count, result);
        coverage_finish(query, count, &workspace, 1);
    }
    memcpy(query->extent, result, sizeof(result));
    if (coverage_observing) coverage_work[9] += sizeof(result);
    return query->extent;
failed:
    gm_time_coverage_clear(query, count);
    return NULL;
}

const double *gm_time_coverage_resolve(GmTimeCoverage *query, size_t count,
    int has_fixed, double fixed_start, double fixed_end, double now, int has_selected, double selected) {
    if (coverage_observing) ++coverage_work[0];
    if (!query) return NULL;
    double result[7] = {0};
    if (count > query->capacity || (has_fixed != 0 && has_fixed != 1) ||
        (has_selected != 0 && has_selected != 1) || !coverage_time(now) ||
        (has_fixed && !coverage_range(fixed_start, fixed_end)) ||
        (has_selected && !coverage_time(selected))) goto failed;
    if (!coverage_union(query, count, !has_fixed, now, result)) goto failed;
    if (has_fixed) { result[0] = 1; result[1] = fixed_start; result[2] = fixed_end; }
    /* The display range starts with the available range's presence and endpoints. */
    result[3] = result[0];
    result[4] = result[1];
    result[5] = result[2];
    if (result[0] && has_selected && (selected < result[1] || selected > result[2])) {
        result[4] = coverage_min(result[1], selected);
        result[5] = coverage_max(result[2], selected);
        result[6] = 1;
    }
    memcpy(query->resolved, result, sizeof(result));
    if (coverage_observing) coverage_work[9] += sizeof(result);
    gm_time_coverage_clear(query, count);
    return query->resolved;
failed:
    gm_time_coverage_clear(query, count);
    return NULL;
}

static const double *coverage_bin_runs(CoverageWorkspace *workspace, size_t count,
    double start, double end, uint32_t width) {
    memset(workspace->bins, 0, width);
    double duration = end - start + 1;
    for (size_t i = 0; i < count; ++i) {
        const CoverageView *view = workspace->views + i;
        for (size_t j = 0; j < view->count; ++j) {
            GmTimeRange range = coverage_interval(view, j);
            if (coverage_observing) ++coverage_work[6];
            if (range.end < start || range.start > end) continue;
            double first = floor(((range.start - start) * width) / duration);
            first = coverage_max(0, coverage_min(width - 1, first));
            double last = ceil(((range.end - start + 1) * width) / duration);
            last = coverage_max(first + 1, coverage_min(width, last));
            size_t a = (size_t)first, b = (size_t)last;
            memset(workspace->bins + a, 1, b - a);
            if (coverage_observing) coverage_work[7] += b - a;
        }
    }
    size_t used = 0;
    for (uint32_t i = 0; i < width; ++i) {
        if (!workspace->bins[i]) continue;
        uint32_t first = i;
        while (i + 1 < width && workspace->bins[i + 1]) ++i;
        double *run = workspace->runs + 1 + 4 * used++;
        run[0] = first; run[1] = i + 1;
        run[2] = ((double)first / width) * 100;
        run[3] = ((double)(i + 1 - first) / width) * 100;
    }
    workspace->runs[0] = (double)used;
    if (coverage_observing) { coverage_work[8] += used; coverage_work[9] += (1 + 4 * used) * sizeof(double); }
    return workspace->runs;
}

const double *gm_time_coverage_bins(GmTimeCoverage *query, size_t count, double start, double end, uint32_t width) {
    if (coverage_observing) ++coverage_work[0];
    if (!query) return NULL;
    if (count > query->capacity || !coverage_range(start, end) || !width || width > 4096) goto failed;
    if (!count) {
        query->empty_runs[0] = 0;
        if (coverage_observing) coverage_work[9] += sizeof(double);
        return query->empty_runs;
    }
    size_t ranges;
    CoverageWorkspace workspace;
    if (!coverage_preflight(query, count, &ranges) ||
        !coverage_workspace(query, count, ranges, width, &workspace)) goto failed;
    if (!coverage_prepare(query, count, &workspace)) {
        coverage_finish(query, count, &workspace, 0); return NULL;
    }
    const double *result = coverage_bin_runs(&workspace, count, start, end, width);
    coverage_finish(query, count, &workspace, 1);
    return result;
failed:
    gm_time_coverage_clear(query, count);
    return NULL;
}

const double *gm_time_coverage_observe(int enabled) {
    if (enabled && !coverage_observing) coverage_memory[9] = coverage_memory[8];
    coverage_observing = enabled != 0;
    return coverage_work;
}

const double *gm_time_coverage_memory(void) { return coverage_memory; }
