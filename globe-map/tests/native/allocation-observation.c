#include "allocation-observation.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned allocations, frees;
void *__wrap_malloc(size_t bytes) { (void)bytes; ++allocations; return NULL; }
void *__wrap_calloc(size_t count, size_t bytes) { (void)count; (void)bytes; ++allocations; return NULL; }
void *__wrap_realloc(void *pointer, size_t bytes) { (void)pointer; (void)bytes; ++allocations; return NULL; }
void __wrap_free(void *pointer) { (void)pointer; ++frees; }

static void off_and_windows(void) {
    const double *values = gm_allocation_observe(0);
    gm_allocation_add(GM_ALLOCATION_STORE, 64);
    assert(values[0] == 64 && values[1] == 0 && values[2] == 64 && values[3] == 0);
    assert(gm_allocation_observe(1) == values);
    assert(values[0] == 64 && values[1] == 64 && values[3] == 64);
    gm_allocation_add(GM_ALLOCATION_STORE, 32);
    gm_allocation_remove(GM_ALLOCATION_STORE, 80);
    assert(values[0] == 16 && values[1] == 96 && values[2] == 16 && values[3] == 96);
    gm_allocation_observe(1);
    assert(values[1] == 96 && values[3] == 96);
    gm_allocation_observe(0);
    gm_allocation_add(GM_ALLOCATION_LOG, 100);
    assert(values[0] == 116 && values[1] == 96 && values[4] == 100 && values[5] == 0);
    gm_allocation_remove(GM_ALLOCATION_STORE, 16);
    gm_allocation_observe(1);
    assert(values[0] == 100 && values[1] == 100 && values[3] == 0 && values[5] == 100);
    gm_allocation_remove(GM_ALLOCATION_LOG, 100);
    assert(values[0] == 0 && values[1] == 100);
}

static void simultaneous_peak(void) {
    const double *values = gm_allocation_observe(1);
    gm_allocation_add(GM_ALLOCATION_STORE, 100);
    gm_allocation_add(GM_ALLOCATION_LOG, 50);
    gm_allocation_remove(GM_ALLOCATION_STORE, 100);
    gm_allocation_add(GM_ALLOCATION_LOG, 150);
    assert(values[0] == 200 && values[1] == 200);
    assert(values[3] == 100 && values[5] == 200);
    assert(values[1] < values[3] + values[5]);
    gm_allocation_remove(GM_ALLOCATION_LOG, 200);
    assert(values[0] == 0 && values[1] == 200);
}

static void reset(void) {
    const double *values = gm_allocation_observe(1);
    gm_allocation_add(GM_ALLOCATION_HISTORY, 200);
    gm_allocation_remove(GM_ALLOCATION_HISTORY, 150);
    gm_allocation_reset_peaks();
    assert(values[0] == 50 && values[1] == 50 && values[6] == 50 && values[7] == 50);
    gm_allocation_add(GM_ALLOCATION_HISTORY, 25);
    assert(values[1] == 75 && values[7] == 75);
    gm_allocation_observe(0);
    gm_allocation_remove(GM_ALLOCATION_HISTORY, 50);
    gm_allocation_reset_peaks();
    assert(values[1] == 25 && values[7] == 25);
    gm_allocation_add(GM_ALLOCATION_HISTORY, 10);
    assert(values[0] == 35 && values[1] == 25 && values[7] == 25);
    gm_allocation_remove(GM_ALLOCATION_HISTORY, 35);
    gm_allocation_reset_peaks();
    for (unsigned i = 0; i < 20; ++i) assert(values[i] == 0);
}

static void all_modules_without_allocation(void) {
    const double *values = gm_allocation_observe(0);
    double total = 0;
    for (uint32_t module = 0; module < GM_ALLOCATION_MODULES; ++module) {
        gm_allocation_add(module, module + 1); total += module + 1;
        assert(values[2 + 2 * module] == module + 1 && values[3 + 2 * module] == 0);
    }
    gm_allocation_add(UINT32_MAX, 100); gm_allocation_remove(GM_ALLOCATION_MODULES, 100);
    assert(values[0] == total && values[1] == 0);
    gm_allocation_observe(1);
    assert(values[1] == total);
    for (uint32_t module = 0; module < GM_ALLOCATION_MODULES; ++module) {
        assert(values[3 + 2 * module] == module + 1);
        gm_allocation_remove(module, module + 1);
    }
    gm_allocation_reset_peaks();
    for (unsigned i = 0; i < 20; ++i) assert(values[i] == 0);
    assert(!allocations && !frees);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "windows")) off_and_windows();
    else if (!strcmp(argv[1], "simultaneous")) simultaneous_peak();
    else if (!strcmp(argv[1], "reset")) reset();
    else if (!strcmp(argv[1], "no-allocation")) all_modules_without_allocation();
    else return 2;
    const double *values = gm_allocation_observe(0);
    assert(values[0] == 0);
    for (unsigned i = 0; i < GM_ALLOCATION_MODULES; ++i) assert(values[2 + 2 * i] == 0);
    assert(!allocations && !frees);
    puts("ok"); return 0;
}
