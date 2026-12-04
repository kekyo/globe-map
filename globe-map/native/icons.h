// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_ICONS_H
#define GLOBE_MAP_ICONS_H
#include "points.h"
#include "values.h"
#include "icon-styles.h"

/** Layer-owned projected corners and draw order, borrowing source and appearance. */
typedef struct GmIcons GmIcons;
/** @param points Shared positions. @param values Layer numeric display values.
 * @param styles Borrowed feature appearance, or NULL for geometry-only evaluation.
 * @return Owned output, or NULL on allocation failure. All inputs must outlive it. */
GmIcons *gm_icons_create(GmPoints *points, GmValues *values, GmIconStyles *styles);
/** Configure a secondary geometry before preparing it. The parent must have been prepared for
 * the same camera and source; its lifetime extends through this preparation.
 * @param icons Child output. @param parent Parent output. @param center Select the visible center instead of its pivot.
 * @param distance Radial offset in layer units. @param bearing Clockwise degrees in the child's orbit plane.
 * @param line_width Positive for a leader quad in that plane, zero for an image. @param opacity Child opacity. */
void gm_icons_link(GmIcons *icons, GmIcons *parent, uint32_t center, double distance, double bearing,
                   double line_width, double opacity);
/** Prepare homogeneous corners in stable feature slots and far-to-near indices.
 * @remarks Fully transparent images have zero paint opacity and do not enter the draw order.
 * A hidden image retains its attachment pose while descendants can draw. A zero distance
 * fade defers poses throughout the attachment tree until reveal. Dirty ranges may bridge short gaps.
 * @param icons Output owner. @param camera Final frame projection. @param mode Billboard 0, surface 1, perspective 2, parent image 3 (linked only).
 * @param meters Nonzero for world metres, zero for CSS pixels. @param ax Left-origin anchor X.
 * @param ay Top-origin anchor Y. @param terrain Nonzero to defer occlusion to the rendered terrain depth.
 * @param rotation_alignment Primary image's GmIconRotationAlignment.
 * @return Borrowed generated uint32 descriptor, or NULL on failure.
 * All layer preparations must finish before borrowing typed views from the heap. */
const uint32_t *gm_icons_prepare(GmIcons *icons, const GmCamera *camera, uint32_t mode, uint32_t meters, double ax, double ay, uint32_t terrain, uint32_t rotation_alignment);
/** @param icons Owner or NULL. Releases outputs, leaving borrowed state intact. */
void gm_icons_destroy(GmIcons *icons);
/** Shared painter order for the parts belonging to each visible point. */
typedef struct GmIconGroup GmIconGroup;
/** @param count Number of member geometries in local painting order. @return Owned group, or NULL. */
GmIconGroup *gm_icon_group_create(uint32_t count);
/** @param group Live owner. @param anchor Prepared geometry supplying depth and generation, even if clipped.
 * @param members Prepared geometries on the same point source, in local painting order.
 * @param replaced Nonzero when the referenced owners changed identity.
 * @return Borrowed uint32 array [index pointer, index count, batch pointer, batch count, index revision],
 * or NULL on invalid input or allocation failure. Each batch is [atlas page, first index, index count].
 * The returned pointers are valid until the next group preparation or disposal. */
const uint32_t *gm_icon_group_prepare(GmIconGroup *group, const GmIcons *anchor, const GmIcons *const *members, int replaced);
/** @param group Owner or NULL. Releases only group buffers. */
void gm_icon_group_destroy(GmIconGroup *group);
#endif
