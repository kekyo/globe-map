// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "clock.h"
#include <math.h>
#include <stdlib.h>

GmClock *gm_clock_create(void) { return calloc(1, sizeof(GmClock)); }
void gm_clock_destroy(GmClock *clock) { free(clock); }
double gm_clock_tick(GmClock *clock, double time) {
    if (!isfinite(time) || time < 0) return -1;
    clock->evaluated = fmax(fmax(clock->evaluated, clock->accepted), time);
    return clock->evaluated;
}

void gm_clock_register(GmClock *clock, GmClockMember *member, void *owner, int (*flush)(void *), int (*tick)(void *, double)) {
    member->owner = owner; member->flush = flush; member->tick = tick;
    member->next = clock->members;
    if (clock->members) clock->members->previous = member;
    clock->members = member;
}

void gm_clock_unregister(GmClock *clock, GmClockMember *member) {
    if (!member->owner) return;
    if (member->previous) member->previous->next = member->next;
    else clock->members = member->next;
    if (member->next) member->next->previous = member->previous;
    member->owner = NULL; member->previous = member->next = NULL;
}

void gm_clock_publish(GmClock *clock, int publishing) { clock->publishing = publishing != 0; }

double gm_scene_tick(GmClock *clock, double time) {
    if (clock->publishing || !isfinite(time) || time < 0) return -1;
    for (GmClockMember *m = clock->members; m; m = m->next) if (!m->flush(m->owner)) return -2;
    clock->queued = 0;
    double evaluated = gm_clock_tick(clock, time);
    for (GmClockMember *m = clock->members; m; m = m->next) {
        m->result = m->tick(m->owner, evaluated);
        if (m->result < 0) return -2;
    }
    return evaluated;
}
