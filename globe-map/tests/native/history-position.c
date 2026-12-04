#include "history-position.h"
#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void close_to(double actual, double expected, double tolerance) {
    assert(isfinite(actual)); assert(fabs(actual - expected) <= tolerance);
}

static void paths(void) {
    const double from[3] = {170, 0, -100}, to[3] = {-170, 0, 300};
    double out[3];
    assert(gm_history_position(from, to, .5, 0, out) == 1);
    assert(out[0] == 0 && out[1] == 0 && out[2] == 100);
    assert(gm_history_position(from, to, .5, 1, out) == 1);
    close_to(fabs(out[0]), 180, 1e-12); close_to(out[1], 0, 1e-12); assert(out[2] == 100);
    const double north_from[3] = {-45, 60, -4}, north_to[3] = {45, 60, 12};
    assert(gm_history_position(north_from, north_to, .5, 1, out) == 1);
    close_to(out[0], 0, 1e-12); close_to(out[1], 67.7923457014035, 1e-12); assert(out[2] == 4);
    assert(gm_history_position(north_from, north_to, .25, 0, out) == 1);
    assert(out[0] == -22.5 && out[1] == 60 && out[2] == 0);
    assert(from[0] == 170 && to[0] == -170);
}

static void endpoints(void) {
    const double from[3] = {540, -0.0, -DBL_MAX}, to[3] = {-720, 90, DBL_MAX};
    double out[3];
    for (int mode = 0; mode < 2; ++mode) {
        assert(gm_history_position(from, to, 0, mode, out) == 1);
        assert(!memcmp(from, out, sizeof(out)));
        assert(gm_history_position(from, to, 1, mode, out) == 1);
        assert(!memcmp(to, out, sizeof(out)));
    }
    const double stationary[3] = {721.25, -33.125, -0.0};
    assert(gm_history_position(stationary, stationary, .37, 1, out) == 1);
    assert(!memcmp(stationary, out, sizeof(out)));
    const double higher[3] = {721.25, -33.125, 100};
    assert(gm_history_position(stationary, higher, .25, 1, out) == 1);
    assert(out[0] == stationary[0] && out[1] == stationary[1] && out[2] == 25);
}

static void antipodes(void) {
    const double from[3] = {0, 0, 0}, to[3] = {180, 0, 10};
    const double untouched[3] = {7, 8, 9}; double out[3]; memcpy(out, untouched, sizeof(out));
    assert(gm_history_position(from, to, .5, 1, out) == 0);
    assert(!memcmp(out, untouched, sizeof(out)));
    const double tilted_from[3] = {15, 45, 1}, tilted_to[3] = {195, -45, 3};
    assert(gm_history_position(tilted_from, tilted_to, .5, 1, out) == 0);
    assert(!memcmp(out, untouched, sizeof(out)));
    const double within[3] = {180 - 1e-11, 0, 10}, beyond[3] = {180 - 1e-9, 0, 10};
    assert(gm_history_position(from, within, .5, 1, out) == 0);
    assert(!memcmp(out, untouched, sizeof(out)));
    assert(gm_history_position(from, beyond, .5, 1, out) == 1);
    close_to(out[0], beyond[0] / 2, 1e-10); assert(out[2] == 5);
    assert(gm_history_position(from, to, 1, 1, out) == 1);
    assert(!memcmp(out, to, sizeof(out)));
}

static void limits(void) {
    const double from[3] = {1e308, 23, -DBL_MAX}, to[3] = {-1e308, -23, DBL_MAX};
    const double reduced_from[3] = {fmod(from[0], 360), 23, -DBL_MAX};
    const double reduced_to[3] = {fmod(to[0], 360), -23, DBL_MAX};
    double out[3], reduced[3];
    assert(gm_history_position(from, to, .5, 0, out) == 1);
    assert(out[0] == 0 && out[1] == 0 && out[2] == 0);
    assert(gm_history_position(from, to, .25, 1, out) == 1);
    assert(gm_history_position(reduced_from, reduced_to, .25, 1, reduced) == 1);
    for (int i = 0; i < 3; ++i) assert(isfinite(out[i]) && out[i] == reduced[i]);
    const double near_from[3] = {1, 2, -1e308}, near_to[3] = {1 + 1e-11, 2 + 1e-11, 1e308};
    assert(gm_history_position(near_from, near_to, .5, 1, out) == 1);
    close_to(out[0], 1 + 5e-12, 1e-13); close_to(out[1], 2 + 5e-12, 1e-13); assert(out[2] == 0);
    const double pole_from[3] = {40, 90, -1e308}, pole_to[3] = {-140, 90, 1e308};
    assert(gm_history_position(pole_from, pole_to, .5, 1, out) == 1);
    assert(isfinite(out[0])); close_to(out[1], 90, 1e-12); assert(out[2] == 0);
}

static void invalid(void) {
    const double valid[3] = {20, 30, 40}, untouched[3] = {7, 8, 9}; double out[3];
    memcpy(out, untouched, sizeof(out));
    const double fractions[] = {-.01, 1.01, NAN, INFINITY, -INFINITY};
    for (int mode = 0; mode < 2; ++mode) {
        for (size_t i = 0; i < sizeof(fractions) / sizeof(fractions[0]); ++i) {
            assert(gm_history_position(valid, valid, fractions[i], mode, out) == -1);
            assert(!memcmp(out, untouched, sizeof(out)));
        }
        const double bad[] = {NAN, INFINITY, -INFINITY};
        for (int axis = 0; axis < 3; ++axis) for (int i = 0; i < 3; ++i) {
            double point[3]; memcpy(point, valid, sizeof(point)); point[axis] = bad[i];
            // Both endpoints are validated even when the fraction selects the other one.
            assert(gm_history_position(point, valid, 1, mode, out) == -1);
            assert(gm_history_position(valid, point, 0, mode, out) == -1);
            assert(!memcmp(out, untouched, sizeof(out)));
        }
        const double north[3] = {20, 90.01, 0}, south[3] = {20, -90.01, 0};
        assert(gm_history_position(north, valid, .5, mode, out) == -1);
        assert(gm_history_position(valid, south, .5, mode, out) == -1);
        assert(gm_history_position(NULL, valid, .5, mode, out) == -1);
        assert(gm_history_position(valid, NULL, .5, mode, out) == -1);
        assert(gm_history_position(valid, valid, .5, mode, NULL) == -1);
        assert(!memcmp(out, untouched, sizeof(out)));
    }
    assert(gm_history_position(valid, valid, .5, -1, out) == -1);
    assert(gm_history_position(valid, valid, .5, 2, out) == -1);
    assert(!memcmp(out, untouched, sizeof(out)));
}

static void overlap(void) {
    const double from[3] = {170, 20, -10}, to[3] = {-170, 30, 90};
    for (int mode = 0; mode < 2; ++mode) {
        double expected[3], storage[7];
        assert(gm_history_position(from, to, .25, mode, expected) == 1);
        memcpy(storage, from, sizeof(from)); memcpy(storage + 3, to, sizeof(to));
        assert(gm_history_position(storage, storage + 3, .25, mode, storage) == 1);
        assert(!memcmp(storage, expected, sizeof(expected)));
        memcpy(storage, from, sizeof(from)); memcpy(storage + 3, to, sizeof(to));
        assert(gm_history_position(storage, storage + 3, .25, mode, storage + 2) == 1);
        assert(!memcmp(storage + 2, expected, sizeof(expected)));
    }
}

int main(int argc, char **argv) {
    assert(argc >= 2);
    if (!strcmp(argv[1], "evaluate")) {
        assert(argc == 10); double from[3], to[3], out[3] = {0};
        for (int i = 0; i < 3; ++i) { from[i] = strtod(argv[2 + i], NULL); to[i] = strtod(argv[5 + i], NULL); }
        int result = gm_history_position(from, to, strtod(argv[8], NULL), atoi(argv[9]), out);
        printf("%d %.17g %.17g %.17g\n", result, out[0], out[1], out[2]); return 0;
    }
    if (!strcmp(argv[1], "paths")) paths();
    else if (!strcmp(argv[1], "endpoints")) endpoints();
    else if (!strcmp(argv[1], "antipodes")) antipodes();
    else if (!strcmp(argv[1], "limits")) limits();
    else if (!strcmp(argv[1], "invalid")) invalid();
    else if (!strcmp(argv[1], "overlap")) overlap();
    else return 2;
    puts("ok"); return 0;
}
