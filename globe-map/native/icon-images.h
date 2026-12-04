// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ICON_IMAGES_H
#define GLOBE_MAP_ICON_IMAGES_H
#include <stdint.h>
/** Native image placement; GPU textures remain owned by the map's JS registry. */
typedef struct {
    uint32_t page, references, live; /**< Placement and retained ownership. */
    double x, y, width, height; /**< Stable pixel rectangle inside its atlas page. */
} GmIconImage;
/** Map-owned atlas pixels, placement metadata and native feature references. */
typedef struct GmIconImages GmIconImages;
/** @return Owned registry, or NULL on allocation failure. */
GmIconImages *gm_icon_images_create(void);
/** Prepares one atlas admission without changing any published image or page.
 * @param images Owned registry with no outstanding preparation.
 * @param width Positive source-pixel width. @param height Positive source-pixel height.
 * @param texture_limit Positive maximum dimension reported by the graphics context.
 * @return Borrowed writable width*height*4 RGBA bytes until commit/discard/destroy,
 * or NULL on rejection.
 * @remarks Copy top-to-bottom straight-alpha RGBA, then synchronously commit or
 * discard, without awaiting or uploading. Existing RGBA is never copied. All
 * capacity for commit and subsequent removal is reserved here. A failed reserve
 * preserves published state, existing preparation and current allocated bytes.
 * During preparation, reserve/reference/remove reject; getters still
 * expose the previous published state. */
void *gm_icon_images_reserve(GmIconImages *images, uint32_t width, uint32_t height, uint32_t texture_limit);
/** Commits the pending admission without allocation; premultiplies RGB exactly once.
 * @return Nonzero image handle, or zero without a preparation. Handles reuse the
 * first vacant image slot; page IDs are monotonic and never reused. */
uint32_t gm_icon_images_commit(GmIconImages *images);
/** Discards a preparation, if any, without changing published state. NULL is harmless. */
void gm_icon_images_discard(GmIconImages *images);
/** @return Last admission error: 0 success, -1 invalid/busy,
 * -2 allocation failure, -3 arithmetic/identity capacity exhaustion. */
int gm_icon_images_error(const GmIconImages *images);
/** @return Borrowed double[6]: page,x,y,width,height,RGBA bytes; NULL if absent.
 * @remarks The fixed scratch is valid until this getter or an owner mutation. */
const double *gm_icon_images_info(GmIconImages *images, uint32_t handle);
/** @return Borrowed premultiplied RGBA, valid until image removal or owner destruction.
 * No getter allocates. */
const unsigned char *gm_icon_images_pixels(GmIconImages *images, uint32_t handle);
/** @return Borrowed double[4]: width,height,storage revision,reserved RGBA texture bytes.
 * Storage revision changes only with dimensions, not ordinary additions/removals.
 * NULL for an absent page. Valid until owner mutation; GPU bytes are not native ownership. */
const double *gm_icon_images_page(GmIconImages *images, uint32_t page);
/** @return Borrowed float[2] dimension reciprocals, computed in double then rounded
 * to float. NULL if absent; valid until owner mutation. */
const float *gm_icon_images_texels(GmIconImages *images, uint32_t page);
/** @return Borrowed uint32 count prefix followed by page IDs in creation order.
 * Valid until owner mutation. An empty owner returns a non-NULL zero prefix. */
const uint32_t *gm_icon_images_pages(GmIconImages *images);
/** @return Borrowed uint32 count prefix followed by image handles in registration
 * order, not slot order. NULL if absent; valid until owner mutation. */
const uint32_t *gm_icon_images_page_images(GmIconImages *images, uint32_t page);
/** Controls optional cumulative work; -1 reads without changing observation.
 * @param enabled 0 disables, positive enables. @return double[11]: reserveCalls,
 * commits,premultipliedPixels,pageVisits,rectangleComparisons,mergeComparisons,
 * pageGrowths,createdPages,descriptorRows,idOutputs,allocations (successful).
 * @remarks Disabled by default; reads do not allocate. false-to-true resets the
 * allocation peak to current ownership; repeated true preserves that peak. */
const double *gm_icon_images_observe(int enabled);
/** @return Always-current double[8]: owners,images,pages,metadataBytes,rgbaBytes,
 * pendingBytes,currentBytes,peakBytes. The three byte categories are disjoint;
 * current is their sum. Peak is their simultaneous maximum while enabled.
 * @remarks Counts successful requested allocations, including temporary metadata,
 * excluding allocator internals, GPU storage, decoding memory and Wasm capacity. */
const double *gm_icon_images_memory(void);
/** Resets peak to current ownership independently of work and observation mode. */
void gm_icon_images_reset_peaks(void);
/** @param images Registry. @param handle Live image. @param delta Retain +1 or release -1.
 * @return Nonzero on success; invalid references are rejected. */
int gm_icon_images_reference(GmIconImages *images, uint32_t handle, int delta);
/** Pure disposal preflight; does not allocate, retain or release anything.
 * @param images Registry. @param handle Image to inspect.
 * @return Nonzero exactly for a live, unreferenced image with no pending admission.
 * @remarks A caller deferring remove must prevent new references until removal. */
int gm_icon_images_can_remove(GmIconImages *images, uint32_t handle);
/** @param images Registry. @param handle Image. @return Nonzero if released, zero while referenced or invalid. */
int gm_icon_images_remove(GmIconImages *images, uint32_t handle);
/** @param images Registry. @param handle Image. @return Borrowed placement, or NULL if invalid.
 * @remarks Reacquire after an owner mutation; item-capacity growth can move it. */
const GmIconImage *gm_icon_images_get(GmIconImages *images, uint32_t handle);
/** @param images Owned registry after all layers; NULL is harmless. */
void gm_icon_images_destroy(GmIconImages *images);
#endif
