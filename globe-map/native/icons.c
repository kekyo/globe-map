// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Billboard basis and anchor transform adapted from massive-sprites.
// Copyright (c) Kouji Matsui. (@kekyo@mi.kekyo.net)
// MIT license; see ../LICENSE-massive-sprites.txt.
// https://github.com/kekyo/massive-sprites/tree/ccc01f09c1411c5f4ee29676976afa51f9adb3d1
#include "icons.h"
#include "layout.h"
#include <float.h>
#include <math.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    uint64_t depth_key;
    uint32_t handle, generation;
} Order;

typedef struct {
    double width, height, rotation, depth;
    uint64_t revision, pose_revision;
    uint32_t generation, page;
    uint16_t visible, deferred_corners;
    float occlusion, distance_alpha;
} Cached;

// Camera-relative eye-space frame at an attachment pivot. Axes are unrotated:
// radial motion and the image's visual rotation have independent clocks.
typedef struct {
    double eye[3], right[3], up[3], unit, width, height;
    // Nested glyphs inherit the rotation of the painted image.
    double cosine, sine;
    uint32_t plane;
} LinkPose;

struct GmIcons {
    GmIcons *parent;
    LinkPose *poses;
    uint64_t *link_blocks;
    uint32_t pose_capacity, center;
    uint64_t revision, parent_revision;
    // Group ordering observes only visibility, pages and anchor sort keys.
    uint64_t membership_revision, page_revision, depth_revision, order_revision;
    double distance, bearing, line_width, opacity;
    int link_changed, opacity_changed;
    GmPoints *points;
    GmValues *values;
    GmIconStyles *styles;
    float *corners, *paint;
    uint32_t *batches, *corner_ranges, *paint_ranges;
    uint32_t *indices, *order_ranges;
    Order *order, *sort_scratch;
    Cached *cached;
    GmCamera camera;
    double common[5], ax, ay;
    uint64_t source_revision;
    uint32_t mode, meters, terrain, rotation_alignment, style_revision, fade_revision, transparent_count;
    int prepared, all_far;
    uint32_t capacity, generation, index_count;
    uint32_t descriptor[GM_ICON_FRAME_SIZE];
};

GmIcons *gm_icons_create(GmPoints *points, GmValues *values, GmIconStyles *styles) {
    GmIcons *icons = calloc(1, sizeof(*icons));
    if (icons) { icons->points = points; icons->values = values; icons->styles = styles; }
    return icons;
}

static int reserve(GmIcons *icons, uint32_t capacity) {
    if (capacity <= icons->capacity) return 1;
    float *corners = calloc((size_t)capacity * 16, sizeof(float));
    float *paint = calloc((size_t)capacity * 40, sizeof(float));
    uint32_t *batches = malloc((size_t)capacity * 3 * sizeof(uint32_t));
    uint32_t *corner_ranges = malloc((size_t)capacity * 2 * sizeof(uint32_t));
    uint32_t *paint_ranges = malloc((size_t)capacity * 2 * sizeof(uint32_t));
    Cached *cached = calloc(capacity, sizeof(Cached));
    uint64_t *link_blocks = calloc(capacity / GM_POINT_BLOCK_SIZE, sizeof(*link_blocks));
    uint32_t *indices = malloc((size_t)capacity * 6 * sizeof(uint32_t));
    uint32_t *order_ranges = malloc((size_t)capacity * 2 * sizeof(uint32_t));
    Order *order = malloc((size_t)capacity * sizeof(Order));
    Order *sort_scratch = malloc((size_t)capacity * sizeof(Order));
    if (!corners || !paint || !batches || !corner_ranges || !paint_ranges || !cached || !link_blocks || !indices || !order_ranges || !order || !sort_scratch) {
        free(link_blocks);
        free(corner_ranges); free(paint_ranges); free(cached);
        free(corners); free(paint); free(batches); free(indices); free(order_ranges); free(order); free(sort_scratch); return 0;
    }
    if (icons->capacity) memcpy(corners, icons->corners, (size_t)icons->capacity * 16 * sizeof(float));
    free(icons->corner_ranges); free(icons->paint_ranges); free(icons->cached);
    free(icons->corners); free(icons->paint); free(icons->batches); free(icons->indices); free(icons->order_ranges); free(icons->order); free(icons->sort_scratch);
    icons->paint = paint; icons->batches = batches;
    icons->corner_ranges = corner_ranges; icons->paint_ranges = paint_ranges; icons->cached = cached;
    icons->corners = corners; icons->indices = indices; icons->order_ranges = order_ranges; icons->order = order; icons->sort_scratch = sort_scratch;
    free(icons->link_blocks); icons->link_blocks = link_blocks;
    icons->capacity = capacity; ++icons->generation; icons->index_count = 0; icons->prepared = 0;
    icons->transparent_count = 0;
    return 1;
}

// Monotonic descending IEEE-754 keys, including offscreen anchors behind the eye.
static uint64_t depth_key(double depth) {
    uint64_t bits;
    memcpy(&bits, &depth, sizeof(bits));
    const uint64_t sign = (uint64_t)1 << 63;
    return bits & sign ? bits : ~bits ^ sign;
}

// Input handles are ascending. Stable byte passes first order by generation,
// then by depth, preserving handle order when both keys are equal. Scratch
// storage is retained; sorting never allocates per frame or calls indirectly.
static void sort_order(Order **ordered, Order **scratch, uint32_t count) {
    for (uint32_t pass = 0; pass < 12; ++pass) {
        uint32_t histogram[256] = {0};
        uint32_t shift = (pass < 4 ? pass : pass - 4) * 8;
        Order *input = *ordered, *output = *scratch;
        for (uint32_t i = 0; i < count; ++i) {
            uint64_t key = pass < 4 ? input[i].generation : input[i].depth_key;
            ++histogram[(key >> shift) & 255];
        }
        uint32_t offset = 0;
        int uniform = 0;
        for (uint32_t byte = 0; byte < 256; ++byte) {
            uint32_t size = histogram[byte];
            uniform |= size == count;
            histogram[byte] = offset; offset += size;
        }
        if (uniform) continue;
        for (uint32_t i = 0; i < count; ++i) {
            uint64_t key = pass < 4 ? input[i].generation : input[i].depth_key;
            output[histogram[(key >> shift) & 255]++] = input[i];
        }
        *ordered = output; *scratch = input;
    }
}

// The radix order is total even when features share a depth and generation.
static int precedes(Order a, Order b) {
    if (a.depth_key != b.depth_key) return a.depth_key < b.depth_key;
    if (a.generation != b.generation) return a.generation < b.generation;
    return a.handle < b.handle;
}

static uint32_t lower_bound(const Order *order, uint32_t count, Order value) {
    uint32_t first = 0;
    while (first < count) {
        uint32_t middle = first + (count - first) / 2;
        if (precedes(order[middle], value)) first = middle + 1;
        else count = middle;
    }
    return first;
}

// The previous key locates the handle after any earlier moves. Only the
// intervening items slide, including in runs with identical visible depths.
static void reposition(GmIcons *icons, uint32_t count, Order old) {
    Order next = {depth_key(icons->cached[old.handle].depth), old.handle, old.generation};
    uint32_t from = lower_bound(icons->order, count, old);
    uint32_t to = lower_bound(icons->order, count, next);
    if (to > from) {
        --to;
        memmove(icons->order + from, icons->order + from + 1, (to - from) * sizeof(Order));
    } else if (to < from) {
        memmove(icons->order + to + 1, icons->order + to, (from - to) * sizeof(Order));
    }
    icons->order[to] = next;
}

static int obscured(const double *direction, const GmCamera *camera) {
    double a = gm_dot(direction, direction), b = -gm_dot(camera->eye, direction);
    double c = camera->view[2] * (2 * GM_RADIUS + camera->view[2]);
    double discriminant = b * b - a * c;
    // Rationalize the near sphere intersection so ground-level pins remain stable.
    return b > 0 && discriminant >= 0 && c / (b + sqrt(discriminant)) < 1 - 1e-10;
}

// Differentiate the perspective divide at the pivot. A rotation in geographic
// space must happen before this projection: pitch compresses the two axes differently.
static void project_axis(const GmPointPosition *p, const GmCamera *camera, const double *eye,
    const double *axis, const double *perpendicular, double *up) {
    double d = -eye[2], nz = gm_dot(axis, camera->back);
    up[0] = gm_dot(axis, camera->right) * d + eye[0] * nz;
    up[1] = gm_dot(axis, camera->up) * d + eye[1] * nz;
    double length = hypot(up[0], up[1]);
    double threshold = 64 * DBL_EPSILON * (d + fabs(eye[0]) + fabs(eye[1]));
    if (length <= threshold) {
        double ez = gm_dot(perpendicular, camera->back);
        double ex = gm_dot(perpendicular, camera->right) * d + eye[0] * ez;
        double ey = gm_dot(perpendicular, camera->up) * d + eye[1] * ez;
        double radius = GM_RADIUS + p->rendered_height;
        double facing = gm_dot(p->world, camera->eye) / radius - radius;
        // Do not let roundoff at an exactly edge-on plane choose random signs.
        double sign = facing < -threshold ? -1 : 1;
        up[0] = -ey * sign; up[1] = ex * sign; length = hypot(up[0], up[1]);
    }
    if (length <= threshold || !isfinite(length)) { up[0] = 0; up[1] = 1; }
    else { up[0] /= length; up[1] /= length; }
}

static void billboard_up(const GmPointPosition *p, const GmCamera *camera, const double *eye,
    uint32_t mode, uint32_t rotation_alignment, double cosine, double sine, double *up) {
    if (rotation_alignment == GM_ICON_ROTATION_MAP) {
        double heading[3], right[3];
        for (uint32_t i = 0; i < 3; ++i) {
            heading[i] = cosine * p->north[i] + sine * p->east[i];
            right[i] = cosine * p->east[i] - sine * p->north[i];
        }
        project_axis(p, camera, eye, heading, right, up);
    } else if (mode == 2 && rotation_alignment == GM_ICON_ROTATION_IMAGE) {
        double north[2];
        project_axis(p, camera, eye, p->north, p->east, north);
        up[0] = north[0] * cosine + north[1] * sine;
        up[1] = north[1] * cosine - north[0] * sine;
    } else { up[0] = sine; up[1] = cosine; }
}

// Both billboard modes share the anchor's depth across the textured quad.
// This keeps texture interpolation consistent across the two triangles.
// Store directly into the four interleaved clip coordinates consumed by WebGL.
static int billboard(const GmCamera *camera, const double *eye, const double *up, double unit,
    double ax, double ay, double width, double height, double z, float *out) {
    double w = -eye[2], scale_x = camera->viewport[2] * camera->viewport[0] / camera->viewport[1];
    double horizontal[2] = {(0.0 - ax) * width * unit, (1.0 - ax) * width * unit};
    int left = 1, right = 1, bottom = 1, top = 1, finite = isfinite((float)z) && isfinite((float)w);
    for (int row = 0; row < 2; ++row) {
        double b = (ay - row) * height * unit;
        for (int side = 0; side < 2; ++side) {
            double x = (eye[0] + horizontal[side] * up[1] + b * up[0]) / scale_x;
            double y = (eye[1] - horizontal[side] * up[0] + b * up[1]) / camera->viewport[2];
            float *corner = out + row * 8 + side * 4;
            corner[0] = (float)x; corner[1] = (float)y; corner[2] = (float)z; corner[3] = (float)w;
            finite &= isfinite(corner[0]) && isfinite(corner[1]);
            left &= x < -w; right &= x > w; bottom &= y < -w; top &= y > w;
        }
    }
    return 2 | (finite && !(left || right || bottom || top || z < -w || z > w));
}

static int project(const GmPointPosition *p, const GmCamera *camera, uint32_t mode, uint32_t meters, uint32_t terrain, uint32_t rotation_alignment,
    double ax, double ay, double width, double height, double rotation, float *out, Cached *cached) {
    cached->occlusion = 0;
    if (p->height_status != 1 || p->rendered_height <= -GM_RADIUS || (!terrain && p->rendered_height < 0)) return 0;
    double direction[3];
    for (uint32_t i = 0; i < 3; ++i) direction[i] = p->world[i] - camera->eye[i];
    // A transparent anchor can still order visible children by its depth.
    if (!out) { cached->depth = -gm_dot(direction, camera->back); return 0; }
    double angle = rotation * GM_RAD, cosine = cos(angle), sine = sin(angle);
    double near = camera->clip[0], far = camera->clip[1];
    double depth_a = -(far + near) / (far - near), depth_b = -2 * far * near / (far - near);
    double eye[3] = {gm_dot(direction, camera->right), gm_dot(direction, camera->up), gm_dot(direction, camera->back)};
    double d = -eye[2]; cached->depth = d;
    if (width <= 0 || height <= 0 || !isfinite(width) || !isfinite(height)) return 0;
    if (d <= 0 || !isfinite(d) || (mode != 1 && (d < near || (!terrain && obscured(direction, camera))))) return 0;
    double unit = meters ? 1 : d / camera->viewport[3];
    if (mode != 1) {
        double rotated_up[2];
        billboard_up(p, camera, eye, mode, rotation_alignment, cosine, sine, rotated_up);
        return billboard(camera, eye, rotated_up, unit, ax, ay, width, height, depth_a * eye[2] + depth_b, out);
    }
    double radius = GM_RADIUS + p->rendered_height;
    int occlusion = !terrain && gm_dot(p->world, camera->eye) / radius < radius;
    cached->occlusion = (float)occlusion;
    uint32_t hidden_corners = 0, outside[6] = {0};
    int finite = 1;
    for (uint32_t corner = 0; corner < 4; ++corner) {
        double a = ((corner & 1) - ax) * width * unit;
        double b = (ay - (corner >> 1)) * height * unit;
        double relative[3], x = a * cosine + b * sine, y = -a * sine + b * cosine;
        // Subtract the camera before applying the local offsets; small
        // ground icons never subtract Earth-sized GPU floats.
        for (uint32_t i = 0; i < 3; ++i) relative[i] = direction[i] + x * p->east[i] + y * p->north[i];
        double q[3] = {gm_dot(relative, camera->right), gm_dot(relative, camera->up), gm_dot(relative, camera->back)};
        if (occlusion && q[2] < 0) hidden_corners += obscured(relative, camera);
        double clip[4] = { q[0] / (camera->viewport[2] * camera->viewport[0] / camera->viewport[1]),
            q[1] / camera->viewport[2], depth_a * q[2] + depth_b, -q[2] };
        for (uint32_t i = 0; i < 4; ++i) { out[corner * 4 + i] = (float)clip[i]; finite &= isfinite(out[corner * 4 + i]); }
        for (uint32_t i = 0; i < 3; ++i) { outside[i * 2] += clip[i] < -clip[3]; outside[i * 2 + 1] += clip[i] > clip[3]; }
    }
    // On a tangent plane behind the camera-facing half-space the sphere's
    // shadow is convex. Four hidden forward corners prove the whole quad hidden.
    int clipped = !finite || hidden_corners == 4;
    for (uint32_t i = 0; i < 6; ++i) clipped |= outside[i] == 4;
    return 2 | !clipped;
}

void gm_icons_link(GmIcons *icons, GmIcons *parent, uint32_t center, double distance, double bearing,
                   double line_width, double opacity) {
    icons->link_changed |= icons->parent != parent || icons->center != center || icons->distance != distance ||
        icons->bearing != bearing || icons->line_width != line_width;
    icons->opacity_changed |= icons->opacity != opacity;
    icons->parent = parent; icons->center = center; icons->distance = distance;
    icons->bearing = bearing; icons->line_width = line_width; icons->opacity = opacity;
}

static void link_basis(LinkPose *pose, const GmCamera *camera, const GmPointPosition *p, uint32_t mode) {
    if (mode == 1) {
        const double *axes[] = {camera->right, camera->up, camera->back};
        for (uint32_t k = 0; k < 3; k++) {
            pose->right[k] = gm_dot(p->east, axes[k]);
            pose->up[k] = gm_dot(p->north, axes[k]);
        }
    } else {
        double up[2] = {0, 1};
        if (mode == 2) project_axis(p, camera, pose->eye, p->north, p->east, up);
        pose->right[0] = up[1]; pose->right[1] = -up[0]; pose->right[2] = 0;
        pose->up[0] = up[0]; pose->up[1] = up[1]; pose->up[2] = 0;
        if (mode == 2) {
            double length = sqrt(gm_dot(pose->eye, pose->eye));
            if (!(length > 0)) return;
            double normal[3];
            for (uint32_t k = 0; k < 3; k++) normal[k] = -pose->eye[k]/length;
            double component = gm_dot(pose->up, normal);
            for (uint32_t k = 0; k < 3; k++) pose->up[k] -= component * normal[k];
            length = sqrt(gm_dot(pose->up, pose->up));
            if (!(length > 0)) return;
            for (uint32_t k = 0; k < 3; k++) pose->up[k] /= length;
            for (uint32_t k = 0; k < 3; k++) {
                uint32_t a = (k + 1) % 3, b = (k + 2) % 3;
                pose->right[k] = pose->up[a]*normal[b] - pose->up[b]*normal[a];
            }
        }
    }
}

static void link_shift(const LinkPose *pose, double x, double y, double *point) {
    for (uint32_t k = 0; k < 3; k++) point[k] = pose->eye[k] + x * pose->right[k] + y * pose->up[k];
}

static void image_basis(LinkPose *pose, const GmCamera *camera, const GmPointPosition *p,
    uint32_t mode, uint32_t rotation_alignment, double angle) {
    pose->plane = mode;
    // A surface child can orbit on this basis independently of the parent's
    // textured quad. A parent-image decoration follows the painted axes below.
    link_basis(pose, camera, p, mode);
    double cosine = cos(angle * GM_RAD), sine = sin(angle * GM_RAD);
    if (mode == 1) { pose->cosine = cosine; pose->sine = sine; }
    else {
        double up[2];
        billboard_up(p, camera, pose->eye, mode, rotation_alignment, cosine, sine, up);
        pose->cosine = up[1]; pose->sine = up[0];
    }
}

static void image_offset(const LinkPose *pose, double x, double y, double *point) {
    double dx = pose->cosine * x + pose->sine * y, dy = -pose->sine * x + pose->cosine * y;
    if (pose->plane == 1) { link_shift(pose, dx, dy, point); return; }
    point[0] = pose->eye[0] + dx; point[1] = pose->eye[1] + dy; point[2] = pose->eye[2];
}

static int project_link(GmIcons *icons, uint32_t slot, const GmPointPosition *p, const GmCamera *camera,
    uint32_t mode, uint32_t meters, uint32_t terrain, double ax, double ay, double width, double height,
    double rotation, float *out, Cached *cached) {
    if (!out && icons->line_width > 0) return 0;
    GmIcons *parent = icons->parent;
    LinkPose origin;
    int viewport_orbit = mode == 0 || mode == 2;
    if (parent->parent) origin = parent->poses[slot];
    else {
        double relative[3];
        for (uint32_t k = 0; k < 3; k++) relative[k] = p->world[k] - camera->eye[k];
        origin.eye[0] = gm_dot(relative, camera->right);
        origin.eye[1] = gm_dot(relative, camera->up);
        origin.eye[2] = gm_dot(relative, camera->back);
        origin.unit = meters ? 1 : -origin.eye[2] / camera->viewport[3];
        origin.width = parent->cached[slot].width; origin.height = parent->cached[slot].height;
        if (icons->center || !viewport_orbit)
            image_basis(&origin, camera, p, parent->mode, parent->rotation_alignment, parent->cached[slot].rotation);
    }
    if (icons->center) {
        double a = (0.5-parent->ax)*origin.width*origin.unit, b = (parent->ay-0.5)*origin.height*origin.unit;
        image_offset(&origin, a, b, origin.eye);
    }
    // Keep the selected pivot on the parent. Both billboard modes orbit in
    // the viewport plane at that depth, including the entire leader ribbon.
    if (viewport_orbit) {
        origin.plane = 0;
        link_basis(&origin, camera, p, 0);
        origin.unit = meters ? 1 : -origin.eye[2] / camera->viewport[3];
    }
    double c = cos(icons->bearing * GM_RAD), s = sin(icons->bearing * GM_RAD);
    // Lines have no descendants; retain per-slot transforms only for images.
    LinkPose line;
    LinkPose *child = icons->line_width > 0 ? &line : &icons->poses[slot];
    double distance = icons->distance * origin.unit;
    if (mode == 3) {
        *child = origin;
        image_offset(&origin, s * distance, c * distance, child->eye);
        double rc = cos(rotation * GM_RAD), rs = sin(rotation * GM_RAD);
        child->cosine = origin.cosine * rc - origin.sine * rs;
        child->sine = origin.sine * rc + origin.cosine * rs;
    } else {
        link_shift(&origin, s * distance, c * distance, child->eye);
        child->unit = meters ? 1 : -child->eye[2] / camera->viewport[3];
        if (icons->line_width == 0) image_basis(child, camera, p, mode, 0, rotation);
    }
    child->width = width; child->height = height;
    cached->depth = -child->eye[2];
    uint32_t plane = icons->line_width > 0 ? origin.plane : child->plane;
    cached->occlusion = !terrain && plane == 1;
    // A grandchild can be visible even if either ancestor is offscreen or transparent.
    // Retain the pose and depth without constructing the transparent image's corners.
    if (!out || p->height_status != 1 || p->rendered_height <= -GM_RADIUS || (!terrain && p->rendered_height < 0) ||
        (icons->line_width > 0 && icons->distance == 0) || width <= 0 || height <= 0) return 0;
    // Billboards use the geographic point for sphere visibility, like the
    // primary image. Fragment-based sphere tests would cut pitched labels in half.
    if (!terrain && plane != 1) {
        double relative[3];
        for (uint32_t k = 0; k < 3; k++) relative[k] = p->world[k] - camera->eye[k];
        if (obscured(relative, camera)) return 0;
    }
    double near = camera->clip[0], far = camera->clip[1];
    double za = -(far + near) / (far - near), zb = -2 * far * near / (far - near);
    double horizontal = camera->viewport[2] * camera->viewport[0] / camera->viewport[1];
    uint32_t outside[6] = {0};
    for (uint32_t i = 0; i < 4; i++) {
        double q[3];
        if (icons->line_width > 0) {
            double normal = ((i & 1) - 0.5) * icons->line_width * origin.unit;
            double along = (i >> 1) * icons->distance * origin.unit;
            if (mode == 3) image_offset(&origin, along*s+normal*c, along*c-normal*s, q);
            else link_shift(&origin, along*s+normal*c, along*c-normal*s, q);
        } else {
            double a = ((i&1)-ax)*width*child->unit, b = (ay-(i>>1))*height*child->unit;
            image_offset(child, a, b, q);
        }
        double clip[4] = {q[0]/horizontal, q[1]/camera->viewport[2], za*q[2]+zb, -q[2]};
        for (uint32_t k = 0; k < 4; k++) {
            out[i*4+k] = (float)clip[k];
            if (!isfinite(out[i*4+k])) return 0;
        }
        for (uint32_t k = 0; k < 3; k++) { outside[k*2] += clip[k]<-clip[3]; outside[k*2+1] += clip[k]>clip[3]; }
    }
    for (uint32_t k = 0; k < 6; k++) if (outside[k] == 4) return 2;
    return 3;
}

// A bounded amount of unchanged data is cheaper than many tiny WebGL calls.
// The allowance is in bytes, independent of attribute stride. An isolated
// dirty slot remains an isolated upload; no whole-buffer fallback is used.
static void dirty_range(uint32_t *ranges, uint32_t *count, uint32_t handle, uint32_t stride) {
    if (*count) {
        uint32_t at = (*count - 1) * 2, end = ranges[at] + ranges[at + 1];
        if (handle - end <= 256 / stride) {
            ranges[at + 1] = handle - ranges[at] + 1; return;
        }
    }
    ranges[*count * 2] = handle; ranges[*count * 2 + 1] = 1; ++*count;
}

// Camera-local metres match the demo's horizontal metric, including its camera-latitude scale.
// The shortest longitudinal displacement keeps the fade continuous at the antimeridian.
static float distance_alpha(const GmIconFade *fade, uint32_t handle, const GmPointPosition *p,
    const GmCamera *camera, double longitude_scale) {
    if (p->height_status != 1) return 0;
    const GmFadeRange *range = handle < fade->capacity && fade->slots[handle].end ? fade->slots + handle : &fade->defaults;
    double lng = p->coordinates[0] - camera->view[0];
    if (fabs(lng) > 180) lng = gm_wrap(lng);
    double x = lng * longitude_scale, y = (p->coordinates[1] - camera->view[1]) * 111320;
    double z = p->rendered_height - camera->view[2], squared = x*x + y*y + z*z;
    if (squared >= range->end_squared) return 0;
    if (squared <= range->start_squared) return 1;
    return (float)((range->end - sqrt(squared)) / (range->end - range->start));
}

const uint32_t *gm_icons_prepare(GmIcons *icons, const GmCamera *camera, uint32_t mode, uint32_t meters, double ax, double ay, uint32_t terrain, uint32_t rotation_alignment) {
    if (mode > 3 || (mode == 3 && !icons->parent) || rotation_alignment > GM_ICON_ROTATION_BEARING) return NULL;
    uint32_t capacity = gm_points_capacity(icons->points);
    if (!reserve(icons, capacity)) return NULL;
    if (icons->parent && icons->line_width == 0 && capacity > icons->pose_capacity) {
        LinkPose *next = realloc(icons->poses, (size_t)capacity * sizeof(LinkPose));
        if (!next) return NULL;
        icons->poses = next; icons->pose_capacity = capacity;
    }
    uint32_t *frame = icons->descriptor;
    frame[GM_ICON_ORDER_RANGE_COUNT] = frame[GM_ICON_ORDER_CHANGED] = frame[GM_ICON_CORNER_RANGE_COUNT] = frame[GM_ICON_PAINT_RANGE_COUNT] = 0;
    frame[GM_ICON_SCANNED_SLOTS] = frame[GM_ICON_COMPUTED_QUADS] = frame[GM_ICON_SORTED] = 0;
    uint64_t source_revision = gm_points_revision(icons->points);
    uint32_t style_revision = icons->styles ? gm_icon_styles_revision(icons->styles) : 0;
    const GmIconFade *fade = icons->parent ? NULL : gm_icon_styles_fade(icons->styles);
    uint32_t fade_revision = fade ? fade->revision : 0;
    int all_far = icons->parent && icons->parent->all_far;
    if (fade) {
        const double *heights = gm_points_height_bounds(icons->points);
        all_far = !heights[2] || camera->view[2] - heights[1] >= fade->maximum_end || heights[0] - camera->view[2] >= fade->maximum_end;
    }
    // Every linked image uses the same anchor distance. No point, style or camera
    // updates can alter their empty draw sets until the height bound intersects.
    if (all_far && icons->all_far && icons->prepared) {
        frame[GM_ICON_TRANSPARENT_COUNT] = icons->parent ? icons->parent->descriptor[GM_ICON_TRANSPARENT_COUNT] : gm_icon_styles_count(icons->styles);
        return frame;
    }
    const double *values = gm_values_read(icons->values, 0, 0, 0);
    int parent_changed = icons->parent && icons->parent_revision != icons->parent->revision;
    int projection_changed = all_far != icons->all_far || icons->link_changed || !icons->prepared || mode != icons->mode || meters != icons->meters || terrain != icons->terrain || rotation_alignment != icons->rotation_alignment || ax != icons->ax || ay != icons->ay ||
        memcmp(camera, &icons->camera, offsetof(GmCamera, result)) ||
        memcmp(camera->clip, icons->camera.clip, sizeof(camera->clip));
    int stable_display = !projection_changed && !icons->opacity_changed && style_revision == icons->style_revision &&
        !memcmp(values + 1, icons->common, sizeof(icons->common));
    if (stable_display && !parent_changed && source_revision == icons->source_revision) return frame;
    int distance_changed = !icons->prepared || icons->all_far != all_far || icons->fade_revision != fade_revision ||
        memcmp(camera->view, icons->camera.view, 3 * sizeof(double));
    double longitude_scale = fade && !all_far ? 111320 * cos(camera->view[1] * GM_RAD) : 0;
    // All billboards use the same final camera bearing. Cache the resulting
    // image angle per slot so attachments use their parent's drawn orientation.
    double camera_bearing = rotation_alignment == GM_ICON_ROTATION_BEARING && mode != 1 ? gm_wrap(camera->view[3]) : 0;
    // All descendants already share the source's point revisions. Publish
    // independent revisions for changes to image poses and endpoint opacity.
    uint64_t revision = icons->revision + (!stable_display || parent_changed);
    enum { sparse_limit = 32 };
    Order moved[sparse_limit];
    uint32_t moved_count = 0;
    int rebuild = !icons->prepared;
    int order_dirty = !icons->prepared, pages_dirty = !icons->prepared;
    int membership_dirty = rebuild, depth_dirty = rebuild;
    uint32_t transparent_count = icons->transparent_count;
    const GmPointPosition *positions = gm_points_positions(icons->points);
    const uint64_t *revisions = gm_points_block_revisions(icons->points);
    for (uint32_t first = 0; first < capacity; first += GM_POINT_BLOCK_SIZE) {
        uint32_t block = first / GM_POINT_BLOCK_SIZE;
        int parent_block = parent_changed && icons->parent->link_blocks[block] > icons->parent_revision;
        if (stable_display && !parent_block && revisions[block] <= icons->source_revision) continue;
        frame[GM_ICON_SCANNED_SLOTS] += GM_POINT_BLOCK_SIZE;
        for (uint32_t handle = first; handle < first + GM_POINT_BLOCK_SIZE; ++handle) {
            const GmPointPosition *p = positions + handle;
            Cached *cached = icons->cached + handle;
            float *destination = icons->paint + (size_t)handle * 40;
            if (!p->active) {
                if (cached->generation && destination[9] == 0) --transparent_count;
                membership_dirty |= cached->visible;
                rebuild |= cached->visible;
                order_dirty |= cached->visible;
                cached->visible = cached->generation = 0;
                continue;
            }
            int parent_pose = parent_block && icons->parent->cached[handle].pose_revision > icons->parent_revision;
            int point_changed = cached->revision != p->revision || cached->generation != p->generation;
            float factor = 1;
            if (all_far) factor = 0;
            else if (icons->parent) factor = icons->parent->cached[handle].distance_alpha;
            else if (fade) factor = distance_changed || point_changed ? distance_alpha(fade, handle, p, camera, longitude_scale) : cached->distance_alpha;
            int factor_changed = factor != cached->distance_alpha;
            if (factor_changed) icons->link_blocks[block] = revision;
            int restore_pose = factor_changed && cached->distance_alpha == 0;
            cached->distance_alpha = factor;
            if (factor == 0) {
                // Nothing in this attachment tree can draw. Defer its poses, paint
                // and corners as well as uploads until this point re-enters range.
                transparent_count += !(cached->generation && destination[9] == 0);
                if (cached->visible) membership_dirty = order_dirty = rebuild = 1;
                cached->visible = 0; cached->generation = p->generation; cached->revision = p->revision;
                destination[9] = 0;
                continue;
            }
            float line_opacity = 1;
            if (icons->line_width > 0) {
                double parent_opacity = icons->parent->paint[(size_t)handle * 40 + 9];
                if (icons->parent->parent) parent_opacity *= icons->parent->opacity;
                line_opacity = fmin(icons->opacity * factor, parent_opacity);
            }
            if (stable_display && !parent_pose && !point_changed && !factor_changed &&
                (icons->line_width == 0 || destination[9] == line_opacity)) continue;
            double display[8] = {1, values[3], values[4], values[5], values[6], values[7], values[8], values[9]};
            uint32_t mask = 0;
            const GmIconImage *image = icons->styles ? gm_icon_styles_current(icons->styles, handle, display, &mask) : NULL;
            if (icons->line_width > 0) display[0] = line_opacity;
            else display[0] *= factor;
            float alpha = (float)display[0];
            if (icons->parent && (float)icons->opacity == 0) alpha = 0;
            int was_zero = destination[9] == 0, transparent = alpha == 0;
            int reveal = !transparent && was_zero;
            transparent_count += transparent - (cached->generation && was_zero);
            if (icons->opacity_changed || destination[9] != alpha) icons->link_blocks[block] = revision;
            double width = values[1] * display[2], height = values[2] * display[3], rotation = gm_wrap(display[1] - camera_bearing);
            int pose_changed = projection_changed || parent_pose || restore_pose || cached->width != width ||
                cached->height != height || cached->rotation != rotation;
            if (pose_changed) {
                cached->pose_revision = revision;
                icons->link_blocks[block] = revision;
            }
            if (pose_changed || point_changed || reveal || (transparent && cached->visible)) {
                double old_depth = cached->depth;
                uint32_t old_visible = cached->visible;
                float output[16];
                float *corners = transparent ? NULL : output;
                int status = icons->parent ? project_link(icons, handle, p, camera, mode, meters, terrain,
                    ax, ay, width, height, rotation, corners, cached) : project(p, camera, mode, meters, terrain, rotation_alignment, ax, ay, width, height, rotation, corners, cached);
                cached->visible = status & 1;
                cached->deferred_corners |= reveal;
                if (corners && (status & 2)) {
                    ++frame[GM_ICON_COMPUTED_QUADS];
                    float *destination = icons->corners + handle * 16;
                    if (cached->deferred_corners || memcmp(destination, corners, sizeof(output))) {
                        memcpy(destination, corners, sizeof(output));
                        dirty_range(icons->corner_ranges, &frame[GM_ICON_CORNER_RANGE_COUNT], handle, 16 * sizeof(float));
                        // Removed slots retain their corners: an identical future
                        // projection omits its upload even after slot reuse.
                        if (handle >= frame[GM_ICON_CORNER_EXTENT]) frame[GM_ICON_CORNER_EXTENT] = handle + 1;
                    }
                    cached->deferred_corners = 0;
                }
                depth_dirty |= old_depth != cached->depth || cached->generation != p->generation;
                if (old_visible != cached->visible || (cached->visible && cached->generation != p->generation)) {
                    membership_dirty = order_dirty = rebuild = 1;
                } else if (cached->visible && old_depth != cached->depth) {
                    order_dirty = 1;
                    if (!rebuild) {
                        if (moved_count == sparse_limit) rebuild = 1;
                        else moved[moved_count++] = (Order){depth_key(old_depth), handle, cached->generation};
                    }
                }
                cached->revision = p->revision; cached->generation = p->generation;
                cached->width = width; cached->height = height; cached->rotation = rotation;
            }
            // Resynchronizing a GPU buffer can omit these stable slots. Mark them
            // for a full corner and paint refresh on reveal, including after ID reuse.
            if (transparent) { destination[9] = 0; continue; }
            uint32_t page = image ? image->page : 0;
            pages_dirty |= cached->page != page;
            cached->page = page;
            float paint[10] = {image ? image->x : 0, image ? image->y : 0, image ? image->width : 1, image ? image->height : 1, 0, 0, 0, 0, cached->occlusion, display[0]};
            for (uint32_t i = 0; i < 4; ++i) paint[4 + i] = mask & (1u << (4 + i)) ? display[4 + i] : -1;
            if (reveal || memcmp(destination, paint, sizeof(paint))) {
                for (uint32_t corner = 0; corner < 4; ++corner) memcpy(destination + corner * 10, paint, sizeof(paint));
                dirty_range(icons->paint_ranges, &frame[GM_ICON_PAINT_RANGE_COUNT], handle, 40 * sizeof(float));
            }
        }
    }
    uint32_t count = icons->index_count / 6;
    if (order_dirty) {
        if (rebuild) {
            count = 0;
            for (uint32_t h = 0; h < capacity; ++h) {
                Cached *cached = icons->cached + h;
                if (cached->visible) icons->order[count++] = (Order){depth_key(cached->depth), h, cached->generation};
            }
            if (count > 1) sort_order(&icons->order, &icons->sort_scratch, count);
        } else {
            for (uint32_t i = 0; i < moved_count; ++i) reposition(icons, count, moved[i]);
        }
        frame[GM_ICON_SORTED] = count > 1;
        static const uint32_t corners[6] = {0, 1, 2, 2, 1, 3};
        uint32_t previous_count = icons->index_count / 6, index_count = count * 6;
        for (uint32_t i = 0; i < count; ++i) {
            uint32_t base = icons->order[i].handle * 4;
            uint32_t *indices = icons->indices + i * 6;
            if (i < previous_count && *indices == base) continue;
            for (uint32_t j = 0; j < 6; ++j) indices[j] = base + corners[j];
            dirty_range(icons->order_ranges, &frame[GM_ICON_ORDER_RANGE_COUNT], i, 6 * sizeof(uint32_t));
        }
        frame[GM_ICON_ORDER_CHANGED] = count != previous_count || frame[GM_ICON_ORDER_RANGE_COUNT] != 0;
        icons->index_count = index_count;
    }
    if (rebuild || pages_dirty || (order_dirty && frame[GM_ICON_BATCH_COUNT] > 1)) {
        uint32_t batches = 0;
        for (uint32_t i = 0; i < count; ++i) {
            uint32_t page = icons->cached[icons->order[i].handle].page;
            if (batches && icons->batches[(batches - 1) * 3] == page) icons->batches[(batches - 1) * 3 + 2] += 6;
            else { uint32_t *batch = icons->batches + batches++ * 3; batch[0] = page; batch[1] = i * 6; batch[2] = 6; }
        }
        frame[GM_ICON_BATCH_COUNT] = batches;
    }
    icons->membership_revision += membership_dirty; icons->page_revision += pages_dirty;
    icons->depth_revision += depth_dirty; icons->order_revision += frame[GM_ICON_ORDER_CHANGED];
    icons->revision = revision;
    icons->link_changed = icons->opacity_changed = 0;
    icons->parent_revision = icons->parent ? icons->parent->revision : 0;
    icons->prepared = 1; icons->camera = *camera; icons->mode = mode; icons->rotation_alignment = rotation_alignment; icons->meters = meters; icons->terrain = terrain; icons->ax = ax; icons->ay = ay;
    icons->all_far = all_far; icons->fade_revision = fade_revision; icons->transparent_count = transparent_count;
    memcpy(icons->common, values + 1, sizeof(icons->common)); icons->source_revision = source_revision; icons->style_revision = style_revision;
    frame[GM_ICON_GENERATION] = icons->generation; frame[GM_ICON_CAPACITY] = icons->capacity;
    frame[GM_ICON_TRANSPARENT_COUNT] = transparent_count;
    frame[GM_ICON_CORNERS] = (uintptr_t)icons->corners; frame[GM_ICON_INDICES] = (uintptr_t)icons->indices;
    frame[GM_ICON_INDEX_COUNT] = icons->index_count; frame[GM_ICON_PAINT] = (uintptr_t)icons->paint;
    frame[GM_ICON_ORDER_RANGES] = (uintptr_t)icons->order_ranges;
    frame[GM_ICON_BATCHES] = (uintptr_t)icons->batches;
    frame[GM_ICON_CORNER_RANGES] = (uintptr_t)icons->corner_ranges; frame[GM_ICON_PAINT_RANGES] = (uintptr_t)icons->paint_ranges;
    return frame;
}

void gm_icons_destroy(GmIcons *icons) {
    if (!icons) return;
    free(icons->link_blocks);
    free(icons->poses); free(icons->corner_ranges); free(icons->paint_ranges); free(icons->cached);
    free(icons->corners); free(icons->paint); free(icons->batches); free(icons->indices); free(icons->order_ranges); free(icons->order); free(icons->sort_scratch); free(icons);
}

typedef struct {
    const GmIcons *geometry;
    uint64_t membership_revision, page_revision;
} GroupMember;

struct GmIconGroup {
    uint32_t count, slot_capacity, quad_capacity, sort_capacity;
    uint32_t *storage;
    Order *scratch, *sorted;
    uint32_t sorted_count;
    int extras;
    const GmIcons *anchor;
    uint64_t anchor_membership, anchor_order, anchor_depth;
    uint32_t frame[5];
    GroupMember members[];
};

GmIconGroup *gm_icon_group_create(uint32_t count) {
    if (!count || (SIZE_MAX - sizeof(GmIconGroup)) / count < sizeof(GroupMember)) return NULL;
    GmIconGroup *group = calloc(1, sizeof(*group) + (size_t)count * sizeof(GroupMember));
    if (group) group->count = count;
    return group;
}

// Usually every child falls within the set of already ordered anchor slots. Only
// when a clipped anchor has visible descendants do we need a separate union sort.
static int group_has_extras(const GmIconGroup *group, const GmIcons *anchor, const GmIcons *const *members) {
    for (uint32_t j = 0; j < group->count; j++) {
        const GmIcons *member = members[j];
        if (member == anchor) continue;
        for (uint32_t i = 0; i < member->index_count / 6; i++) {
            if (!anchor->cached[member->order[i].handle].visible) return 1;
        }
    }
    return 0;
}

static int group_union_order(GmIconGroup *group, const GmIcons *anchor, const GmIcons *const *members) {
    if (group->sort_capacity < anchor->capacity) {
        if (SIZE_MAX / anchor->capacity < 2 * sizeof(Order)) return 0;
        Order *next = realloc(group->scratch, (size_t)anchor->capacity * 2 * sizeof(Order));
        if (!next) return 0;
        group->scratch = next; group->sort_capacity = anchor->capacity;
    }
    uint32_t count = 0;
    for (uint32_t h = 0; h < anchor->capacity; h++) {
        for (uint32_t j = 0; j < group->count; j++) {
            if (members[j]->cached[h].visible) {
                const Cached *item = &anchor->cached[h];
                group->scratch[count++] = (Order){depth_key(item->depth), h, item->generation};
                break;
            }
        }
    }
    group->sorted = group->scratch;
    Order *temp = group->scratch + group->sort_capacity;
    if (count > 1) sort_order(&group->sorted, &temp, count);
    group->sorted_count = count;
    return 1;
}

const uint32_t *gm_icon_group_prepare(GmIconGroup *group, const GmIcons *anchor, const GmIcons *const *members, int replaced) {
    if (!group || !anchor || !anchor->prepared || !members) return NULL;
    uint32_t capacity = anchor->capacity;
    if (capacity && group->count > UINT32_MAX / 4 / capacity) return NULL;
    int membership = replaced || anchor != group->anchor || group->anchor_membership != anchor->membership_revision;
    int pages = 0;
    uint64_t total = 0;
    for (uint32_t j = 0; j < group->count; j++) {
        const GmIcons *member = members[j];
        if (!member || !member->prepared || anchor->points != member->points || member->capacity != capacity) return NULL;
        total += member->index_count;
        GroupMember *previous = &group->members[j];
        membership |= previous->geometry != member || previous->membership_revision != member->membership_revision;
        pages |= previous->page_revision != member->page_revision;
    }
    const int extras = membership ? group_has_extras(group, anchor, members) : group->extras;
    const int reorder = membership || (extras ? group->anchor_depth != anchor->depth_revision :
                                                group->anchor_order != anchor->order_revision);
    if (!reorder && !pages) return group->frame;
    if (total > UINT32_MAX || total / 6 > SIZE_MAX / (9 * sizeof(uint32_t))) return NULL;
    uint32_t quad_count = (uint32_t)total / 6;
    // Perform fallible allocations before changing the published output.
    if (extras && reorder && !group_union_order(group, anchor, members)) return NULL;
    if (quad_count > group->quad_capacity) {
        uint32_t *next = realloc(group->storage, (size_t)quad_count * 9 * sizeof(uint32_t));
        if (!next) {
            // A staged union may already describe the attempted frame. Rebuild
            // it on retry, even when the caller restores the previous members.
            group->anchor = NULL;
            return NULL;
        }
        group->storage = next; group->quad_capacity = quad_count;
    }

    uint32_t *indices = group->storage;
    uint32_t *batches = indices ? indices + (size_t)group->quad_capacity * 6 : NULL;
    const Order *points = extras ? group->sorted : anchor->order;
    uint32_t count = extras ? group->sorted_count : anchor->index_count / 6;
    uint32_t at = 0, batch_count = 0;
    int changed = total != group->frame[1] || capacity != group->slot_capacity;
    static const uint32_t corners[6] = {0, 1, 2, 2, 1, 3};
    for (uint32_t i = 0; i < count; i++) {
        uint32_t slot = points[i].handle;
        for (uint32_t j = 0; j < group->count; j++) {
            const Cached *part = &members[j]->cached[slot];
            if (!part->visible) continue;
            uint32_t vertex = (j * capacity + slot) * 4;
            if (at >= group->frame[1] || indices[at] != vertex) {
                changed = 1;
                for (uint32_t k = 0; k < 6; k++) indices[at + k] = vertex + corners[k];
            }
            if (batch_count && batches[(batch_count - 1) * 3] == part->page) batches[batch_count * 3 - 1] += 6;
            else {
                uint32_t *batch = batches + batch_count++ * 3;
                batch[0] = part->page; batch[1] = at; batch[2] = 6;
            }
            at += 6;
        }
    }
    group->frame[0] = (uintptr_t)indices; group->frame[1] = at;
    group->frame[2] = (uintptr_t)batches; group->frame[3] = batch_count; group->frame[4] += changed;
    group->slot_capacity = capacity; group->extras = extras;
    group->anchor = anchor; group->anchor_membership = anchor->membership_revision;
    group->anchor_order = anchor->order_revision; group->anchor_depth = anchor->depth_revision;
    for (uint32_t j = 0; j < group->count; j++)
        group->members[j] = (GroupMember){members[j], members[j]->membership_revision, members[j]->page_revision};
    return group->frame;
}

void gm_icon_group_destroy(GmIconGroup *group) {
    if (!group) return;
    free(group->storage); free(group->scratch); free(group);
}
