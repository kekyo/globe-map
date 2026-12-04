// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ICON_STYLES_H
#define GLOBE_MAP_ICON_STYLES_H
#include "state.h"
#include "values.h"
#include "icon-images.h"
/** Per-layer feature overrides, borrowing a source and shared layer values. */
typedef struct GmIconStyles GmIconStyles;
/** Rotation reference for a primary icon, shared by geometry and layer composition. */
typedef enum {
    GM_ICON_ROTATION_IMAGE = 0, /**< Clockwise in the image's own axes. */
    GM_ICON_ROTATION_MAP = 1, /**< Project the geographic course at the point. */
    GM_ICON_ROTATION_BEARING = 2 /**< On billboards, subtract the camera bearing from the course. */
} GmIconRotationAlignment;
/** Precomputed boundaries for a linear fade in metres. */
typedef struct {
    double start, end, start_squared, end_squared;
} GmFadeRange;
/** Borrowed per-layer fade settings, valid until the next configuration or source change. */
typedef struct {
    GmFadeRange defaults; /**< Zero end disables the fade. */
    GmFadeRange *slots; /**< Zero end inherits the layer range. */
    uint32_t capacity, revision;
    double maximum_end; /**< Conservative upper bound over the layer and slot ranges. */
} GmIconFade;
/** Atomically replace all distance ranges. Start and end of zero clear the configuration.
 * @param styles Layer owner. @param start Default near threshold. @param end Default far threshold.
 * @param count Override count. @param handles Unique, live source slots. @param ranges Interleaved near/far metres.
 * @return One on success, zero on invalid input or allocation failure. */
int gm_icon_styles_set_fade(GmIconStyles *styles, double start, double end, uint32_t count, const uint32_t *handles, const double *ranges);
/** @param styles Layer owner or NULL. @return Borrowed active configuration, or NULL when disabled. */
const GmIconFade *gm_icon_styles_fade(const GmIconStyles *styles);
/** @param styles Layer owner. @return Number of live point identities. */
uint32_t gm_icon_styles_count(const GmIconStyles *styles);
/** @param state Source. @param values Shared appearance. @param images Map images. @param clock Timeline.
 * @return Owned override state; all borrowed owners must outlive it. */
GmIconStyles *gm_icon_styles_create(GmState *state, GmValues *values, GmIconImages *images, GmClock *clock);
/** @param styles Owner. @param image Live default image. @return Nonzero on success. */
int gm_icon_styles_default(GmIconStyles *styles, uint32_t image);
/** Assign static images without allocating per-feature interpolation channels.
 * @param styles Owner bound to the source. @param bytes Encoded source ID query.
 * @param count Number of assignments. @param images Corresponding live atlas handles.
 * @return Nonzero on success. Repeated IDs use the last image. Removing a point releases its image. */
int gm_icon_styles_assign_images(GmIconStyles *styles, uint32_t bytes, uint32_t count, const uint32_t *images);
/** Bind future feature queries to this view's active source. Switching source generations drops old overrides.
 * @param styles Layer styles. @param source Live or playback identities. @param drawing Borrowed projected positions. */
void gm_icon_styles_bind_view(GmIconStyles *styles, GmState *source, GmPoints *drawing);
/** @param styles Owner. @param count Patch count. @return Borrowed count * ICON_STYLE_RECORD bytes. */
void *gm_icon_styles_buffer(GmIconStyles *styles, uint32_t count);
/** Validate all IDs, values and images before accepting any patch.
 * @param styles Owner. @param bytes Source's packed ID query size. @param count Patch count.
 * @param time Monotonic command time. @param clear Clear complete overrides immediately.
 * @return Zero success, -1 invalid batch, 1 allocation failure. */
int gm_icon_styles_apply(GmIconStyles *styles, uint32_t bytes, uint32_t count, double time, int clear);
/** @param styles Owner. @param bytes Source ID query length. @param count ID count.
 * @param time Pure query time. @param explicit_time Whether time is explicit.
 * @return Borrowed count * ICON_STYLE_OUTPUT bytes, or NULL on invalid input/failure. */
void *gm_icon_styles_query(GmIconStyles *styles, uint32_t bytes, uint32_t count, double time, int explicit_time);
/** Read effective evaluated feature values in opacity, rotation, scales and RGBA order.
 * @param styles Owner. @param handle Live source slot. @param output Eight doubles. @param mask Overridden item bits.
 * @return Borrowed image placement. */
const GmIconImage *gm_icon_styles_current(GmIconStyles *styles, uint32_t handle, double *output, uint32_t *mask);
/** @param styles Owner. @return Nonzero while feature interpolation is active or queued. */
int gm_icon_styles_moving(GmIconStyles *styles);
/** @param styles Owner. @return Evaluated override/placement revision, independent of common layer colors. */
uint32_t gm_icon_styles_revision(GmIconStyles *styles);
/** C-only composition identity query. @param styles Live owner or NULL.
 * @return Borrowed source points, invalidated by source destruction; NULL for NULL styles. */
GmPoints *gm_icon_styles_points(const GmIconStyles *styles);
/** C-only composition identity query. @param styles Live owner or NULL.
 * @return Borrowed common appearance; NULL for NULL styles. */
GmValues *gm_icon_styles_values(const GmIconStyles *styles);
/** @param styles Live owner or NULL. @return Current default image identity, or zero for NULL. */
uint32_t gm_icon_styles_default_image(const GmIconStyles *styles);
/** @param styles Live owner or NULL. @return Nonzero when geometry needs an independent display.
 * @remarks A configured distance fade or a latched appearance override requires independent geometry.
 * Invalid/allocation-failed appearance batches and clear set the latch; empty batches do not. */
int gm_icon_styles_has_overrides(const GmIconStyles *styles);
/** @param styles Owned display after geometry destruction; NULL is harmless. */
void gm_icon_styles_destroy(GmIconStyles *styles);
#endif
