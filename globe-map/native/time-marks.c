// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "time-marks.h"
#include <math.h>
#include <stddef.h>

static const double intervals[][3] = {
    {0, 1, 1000}, {0, 5, 5000}, {0, 10, 10000},
    {0, 15, 15000}, {0, 30, 30000},
    {1, 1, 60000}, {1, 5, 300000}, {1, 10, 600000},
    {1, 15, 900000}, {1, 30, 1800000},
    {2, 1, 3600000}, {2, 3, 10800000}, {2, 6, 21600000}, {2, 12, 43200000},
    {3, 1, 86400000}, {3, 2, 172800000}, {3, 7, 604800000}, {3, 14, 1209600000},
    {4, 1, 1 * 30.0 * 86400000}, {4, 3, 3 * 30.0 * 86400000},
    {4, 6, 6 * 30.0 * 86400000},
    {5, 1, 1 * 365.25 * 86400000}, {5, 2, 2 * 365.25 * 86400000},
    {5, 5, 5 * 365.25 * 86400000}, {5, 10, 10 * 365.25 * 86400000},
    {5, 20, 20 * 365.25 * 86400000}, {5, 50, 50 * 365.25 * 86400000},
    {5, 100, 100 * 365.25 * 86400000}, {5, 200, 200 * 365.25 * 86400000},
    {5, 500, 500 * 365.25 * 86400000}, {5, 1000, 1000 * 365.25 * 86400000},
    {5, 10000, 10000 * 365.25 * 86400000}, {5, 100000, 100000 * 365.25 * 86400000},
};

static int valid_time(double value) {
    // Date accepts fractional milliseconds; only calendar operations clip them.
    return isfinite(value) && fabs(value) <= 8.64e15;
}

static int valid_range(double start, double end) {
    return valid_time(start) && valid_time(end) && end >= start;
}

static int valid_width(double width) {
    return isfinite(width) && width > 0;
}

int gm_time_marks_plan(double start, double end, double width, double output[5]) {
    if (!output || !valid_range(start, end)) return -1;
    double span = end - start;
    double step = floor(span / 100);
    if (step < 1) step = 1;
    if (!valid_width(width)) {
        output[0] = output[1] = output[2] = output[3] = 0;
        output[4] = step;
        return 0;
    }
    double minimum = span > 60 * 86400000.0 ? 28 * 86400000.0 :
        span > 2 * 86400000.0 ? 86400000 : 1000;
    double slots = floor(width / 105);
    if (slots < 1) slots = 1;
    double desired = span / slots;
    double limit = minimum > desired ? minimum : desired;
    size_t last = sizeof(intervals) / sizeof(intervals[0]) - 1;
    size_t index = 0;
    while (index < last && intervals[index][2] < limit) index++;
    output[0] = 1;
    output[1] = intervals[index][0];
    output[2] = intervals[index][1];
    output[3] = intervals[index][2];
    output[4] = step;
    return 0;
}

static double label_width(const uint16_t *text, uint32_t length, double width) {
    double sum = 0;
    for (uint32_t index = 0; index < length; index++) {
        uint16_t first = text[index];
        // String iteration combines only a valid leading/trailing surrogate pair.
        if (first >= 0xd800 && first <= 0xdbff && index + 1 < length &&
            text[index + 1] >= 0xdc00 && text[index + 1] <= 0xdfff) index++;
        sum += first > 255 ? 10 : 6.2;
    }
    return width < sum ? width : sum;
}

int gm_time_marks_label_width(const uint16_t *text, uint32_t length,
    double width, double output[1]) {
    if (!output || !valid_width(width) || (length && !text)) return -1;
    output[0] = label_width(text, length, width);
    return 0;
}

static int valid_slice(double offset, double length, uint32_t available) {
    // Check exact range before casting, and subtract before adding to avoid wrap.
    return isfinite(offset) && offset >= 0 && offset <= available &&
        floor(offset) == offset && isfinite(length) && length >= 0 &&
        length <= available - (uint32_t)offset && floor(length) == length;
}

static void position(double time, double start, double span, double width,
    double label, double *alignment, double *left, double *right) {
    double x = span ? ((time - start) / span) * width : 0;
    *alignment = x < label / 2 ? 0 : x + label / 2 > width ? 2 : 1;
    *left = x - (*alignment == 0 ? 0 : *alignment == 2 ? label : label / 2);
    *right = *left + label;
}

int gm_time_marks_layout(double start, double end, double width, double now,
    const double *candidates, uint32_t count, const uint16_t *text,
    uint32_t text_length, uint32_t now_offset, uint32_t now_length,
    double *output, uint32_t capacity) {
    if (!valid_range(start, end)) return -1;
    if (!valid_width(width)) return 0;
    if (count > 1000 || (count && !candidates) || (text_length && !text)) return -1;
    int present = now >= start && now <= end;
    uint32_t maximum = count + (uint32_t)present;
    if (capacity < maximum || (maximum && !output)) return -1;
    for (uint32_t index = 0; index < count; index++) {
        const double *candidate = candidates + index * 3;
        if (!valid_time(candidate[0]) ||
            !valid_slice(candidate[1], candidate[2], text_length)) return -1;
    }
    if (present && (now_offset > text_length || now_length > text_length - now_offset))
        return -1;

    double span = end - start;
    double current_width = 0, current_alignment = 0, current_left = 0, current_right = 0;
    if (present) {
        current_width = label_width(text ? text + now_offset : NULL, now_length, width);
        position(now, start, span, width, current_width,
            &current_alignment, &current_left, &current_right);
    }
    double previous_right = -INFINITY;
    uint32_t accepted = 0;
    for (uint32_t index = 0; index < count; index++) {
        const double *candidate = candidates + index * 3;
        double label = label_width(text ? text + (uint32_t)candidate[1] : NULL,
            (uint32_t)candidate[2], width);
        double alignment, left, right;
        position(candidate[0], start, span, width, label, &alignment, &left, &right);
        if (present && right + 8 > current_left && left - 8 < current_right) continue;
        if (left >= 0 && right <= width && left - previous_right >= 8) {
            double *row = output + accepted++ * 4;
            row[0] = index;
            row[1] = candidate[0];
            row[2] = label;
            row[3] = alignment;
            previous_right = right;
        }
    }
    if (present) {
        double *row = output + accepted++ * 4;
        row[0] = count;
        row[1] = now;
        row[2] = current_width;
        row[3] = current_alignment;
    }
    // Sort only accepted rows; equal UTC values retain input-before-now ordering.
    // Scalar temporaries avoid both allocator-backed sorting and a scratch array.
    for (uint32_t index = 1; index < accepted; index++) {
        double *row = output + index * 4;
        double source = row[0], time = row[1], label = row[2], alignment = row[3];
        uint32_t target = index;
        while (target && output[(target - 1) * 4 + 1] > time) {
            for (uint32_t field = 0; field < 4; field++)
                output[target * 4 + field] = output[(target - 1) * 4 + field];
            target--;
        }
        row = output + target * 4;
        row[0] = source;
        row[1] = time;
        row[2] = label;
        row[3] = alignment;
    }
    return (int)accepted;
}
