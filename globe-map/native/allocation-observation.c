// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "allocation-observation.h"

static double allocation_values[2 + 2 * GM_ALLOCATION_MODULES];
static int allocation_enabled;

void gm_allocation_add(uint32_t module, size_t bytes) {
    if (module >= GM_ALLOCATION_MODULES) return;
    uint32_t index = 2 + 2 * module;
    allocation_values[0] += (double)bytes;
    allocation_values[index] += (double)bytes;
    if (allocation_enabled) {
        if (allocation_values[0] > allocation_values[1])
            allocation_values[1] = allocation_values[0];
        if (allocation_values[index] > allocation_values[index + 1])
            allocation_values[index + 1] = allocation_values[index];
    }
}

void gm_allocation_remove(uint32_t module, size_t bytes) {
    if (module >= GM_ALLOCATION_MODULES) return;
    allocation_values[0] -= (double)bytes;
    allocation_values[2 + 2 * module] -= (double)bytes;
}

void gm_allocation_reset_peaks(void) {
    allocation_values[1] = allocation_values[0];
    for (uint32_t module = 0; module < GM_ALLOCATION_MODULES; ++module) {
        uint32_t index = 2 + 2 * module;
        allocation_values[index + 1] = allocation_values[index];
    }
}

const double *gm_allocation_observe(int enabled) {
    if (enabled && !allocation_enabled) gm_allocation_reset_peaks();
    allocation_enabled = enabled != 0;
    return allocation_values;
}
