// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_CLOCK_H
#define GLOBE_MAP_CLOCK_H

/** Owner callback registration, embedded in the owner and released before its memory. */
typedef struct GmClockMember {
    struct GmClockMember *next, *previous; /**< Intrusive map-owner list. */
    void *owner; /**< Opaque callback receiver. */
    int (*flush)(void *owner); /**< Commit accepted deferred changes; zero on failure. */
    int (*tick)(void *owner, double time); /**< Evaluate active items; negative on failure. */
    int result; /**< Last frame flags: bit zero changed, bit one moving. */
} GmClockMember;

/** Monotonic display time shared by every owner in one map. */
typedef struct {
    double evaluated; /**< Last committed frame time. */
    double accepted; /**< Latest accepted command time. */
    GmClockMember *members; /**< Registered owners, each present exactly once. */
    int publishing, queued; /**< Notification guard and pending numeric input. */
} GmClock;

/** @return Owned zero-based display clock, or NULL on allocation failure. */
GmClock *gm_clock_create(void);
/** @param clock Owner after all users have been destroyed; NULL is harmless. */
void gm_clock_destroy(GmClock *clock);
/** @param clock Shared timeline. @param time Requested frame time.
 * @return Max of requested, accepted and evaluated times, or -1 for invalid input. */
double gm_clock_tick(GmClock *clock, double time);
/** @param clock Timeline. @param member Owner registration. @param owner Callback receiver.
 * @param flush Deferred commit. @param tick Evaluation. */
void gm_clock_register(GmClock *clock, GmClockMember *member, void *owner, int (*flush)(void *), int (*tick)(void *, double));
/** @param clock Timeline. @param member Registered owner; safe before registration. */
void gm_clock_unregister(GmClock *clock, GmClockMember *member);
/** @param clock Timeline. @param publishing Nonzero while immutable snapshots are being published. */
void gm_clock_publish(GmClock *clock, int publishing);
/** @param clock Timeline. @param time Requested frame time.
 * @return Effective time after flushing and evaluating every owner, or -1 invalid time/-2 allocation failure. */
double gm_scene_tick(GmClock *clock, double time);
#endif
