// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "core.h"
#include "surface.h"
#include "terrain.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

// A label's ground point belongs to one rendered mesh generation. Its sightline
// also depends on the eye position, while projection and clipping depend on the basis.
typedef enum { ANCHOR_EMPTY, ANCHOR_MISSING, ANCHOR_GROUND, ANCHOR_VISIBLE, ANCHOR_HIDDEN } AnchorState;
typedef struct GmGroundAnchor {
    double lng, lat, generation, world[3], eye[3];
    AnchorState state;
} GmGroundAnchor;

double gm_wrap(double value) {
    return fmod(fmod(value + 180.0, 360.0) + 360.0, 360.0) - 180.0;
}

void gm_normal(double lng, double lat, double *out) {
    double l = gm_wrap(lng) * GM_RAD;
    double p = lat * GM_RAD;
    out[0] = cos(p) * cos(l);
    out[1] = cos(p) * sin(l);
    out[2] = sin(p);
}

double gm_dot(const double *a, const double *b) {
    // Keep short reductions scalar: the SIMD form slowed measured point preparation.
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

double gm_camera_pitch_limit(double altitude) {
    return fmax(0, asin(GM_RADIUS / (GM_RADIUS + altitude)) / GM_RAD - 0.1);
}

GmCamera *gm_camera_create(double lng, double lat, double z, double bearing, double pitch,
                           double width, double height, double fov) {
    GmCamera *camera = calloc(1, sizeof(GmCamera));
    if (!camera) return NULL;
    gm_camera_update(camera, lng, lat, z, bearing, pitch, width, height, fov);
    return camera;
}

void gm_camera_update(GmCamera *camera, double lng, double lat, double z, double bearing, double pitch, double width, double height, double fov) {
    z = gm_camera_constrain_altitude(camera, lng, lat, z);
    camera->view[0] = lng;
    camera->view[1] = lat;
    camera->view[2] = z;
    camera->view[3] = bearing;
    camera->view[4] = fmax(0, fmin(gm_camera_pitch_limit(z), pitch));
    camera->viewport[0] = width;
    camera->viewport[1] = height;
    camera->viewport[2] = tan(fov * GM_RAD / 2);
    camera->viewport[3] = height / (2 * camera->viewport[2]);
    camera->fov = fov;
    camera->clip[0] = camera->terrain ? 0.1 : fmax(0.1, z / 10);
    camera->clip[1] = z + 2 * GM_RADIUS +
        (camera->terrain ? 2 * fmax(0, gm_terrain_info(camera->terrain)[3]) : 0);
    gm_normal(lng, lat, camera->normal);
    double l = gm_wrap(lng) * GM_RAD;
    double p = lat * GM_RAD;
    double b = gm_wrap(bearing) * GM_RAD;
    double east[3] = {-sin(l), cos(l), 0};
    double north[3] = {-sin(p) * cos(l), -sin(p) * sin(l), cos(p)};
    double tilt = camera->view[4] * GM_RAD, cosine = cos(tilt), sine = sin(tilt);
    for (int i = 0; i < 3; ++i) {
        camera->right[i] = east[i] * cos(b) - north[i] * sin(b);
        camera->tangent_up[i] = north[i] * cos(b) + east[i] * sin(b);
        camera->up[i] = camera->tangent_up[i] * cosine + camera->normal[i] * sine;
        camera->back[i] = camera->normal[i] * cosine - camera->tangent_up[i] * sine;
        camera->eye[i] = camera->normal[i] * (GM_RADIUS + z);
    }
}

double gm_camera_constrain_altitude(const GmCamera *camera, double lng, double lat, double altitude) {
    if (!camera || !camera->terrain) return altitude;
    GmTerrainSample sample = gm_terrain_sample(camera->terrain, lng, lat);
    const double *rendered = gm_surface_sample(camera->surface, lng, lat);
    double floor = rendered ? fmax(sample.height, rendered[4]) : sample.height;
    return fmax(altitude, floor + camera->clearance);
}

int gm_camera_bind_surface(GmCamera *camera, GmSurface *surface, const GmTerrain *terrain, double clearance) {
    if (!camera || !isfinite(clearance) || clearance <= 0) return 0;
    if (camera->anchors && (surface != camera->surface || !terrain)) {
        free(camera->anchors); camera->anchors = NULL; camera->anchor_capacity = 0;
    }
    camera->surface = surface; camera->terrain = terrain; camera->clearance = clearance;
    gm_camera_update(camera, camera->view[0], camera->view[1], camera->view[2], camera->view[3], camera->view[4],
        camera->viewport[0], camera->viewport[1], camera->fov);
    return 1;
}

int gm_camera_set_clip(GmCamera *camera, double near, double far) {
    if (!camera || !isfinite(near) || !isfinite(far) || near <= 0 || far <= near) return 0;
    camera->clip[0] = near;
    camera->clip[1] = far;
    return 1;
}

void gm_camera_destroy(GmCamera *camera) {
    if (camera) free(camera->anchors);
    free(camera);
}

double *gm_camera_local(GmCamera *camera, double x, double y, double z) {
    double delta[3] = {x - camera->eye[0], y - camera->eye[1], z - camera->eye[2]};
    camera->result[0] = gm_dot(delta, camera->right);
    camera->result[1] = gm_dot(delta, camera->up);
    camera->result[2] = gm_dot(delta, camera->back);
    return camera->result;
}

static double *camera_project_world(GmCamera *camera, const double *world) {
    double *p = gm_camera_local(camera, world[0], world[1], world[2]);
    if (p[2] >= 0) return NULL;
    if (camera->terrain && (-p[2] < camera->clip[0] || -p[2] > camera->clip[1])) return NULL;
    double x = camera->viewport[0] / 2 + p[0] * camera->viewport[3] / -p[2];
    double y = camera->viewport[1] / 2 - p[1] * camera->viewport[3] / -p[2];
    p[0] = x;
    p[1] = y;
    return p;
}

static double *camera_project_normal(GmCamera *camera, const double *n, double min_cosine) {
    if (gm_dot(n, camera->normal) < min_cosine) return NULL;
    double world[3];
    for (int axis = 0; axis < 3; ++axis) world[axis] = n[axis] * GM_RADIUS;
    return camera_project_world(camera, world);
}

static double *camera_project_ground(GmCamera *camera, double lng, double lat, int viewport_only,
                                     GmGroundAnchor *anchor, double generation) {
    const double *sample;
    if (anchor && anchor->state != ANCHOR_EMPTY && anchor->generation == generation &&
        anchor->lng == lng && anchor->lat == lat) {
        sample = anchor->state == ANCHOR_MISSING ? NULL : anchor->world;
    } else {
        sample = gm_surface_sample(camera->surface, lng, lat);
        if (anchor) {
            anchor->generation = generation; anchor->lng = lng; anchor->lat = lat;
            anchor->state = sample ? ANCHOR_GROUND : ANCHOR_MISSING;
            if (sample) memcpy(anchor->world, sample, sizeof(anchor->world));
        }
    }
    if (!sample) return NULL;
    double *p = camera_project_world(camera, sample);
    if (!p || (viewport_only &&
        (p[0] < 0 || p[0] >= camera->viewport[0] || p[1] < 0 || p[1] >= camera->viewport[1]))) return NULL;
    if (anchor && anchor->state >= ANCHOR_VISIBLE && !memcmp(anchor->eye, camera->eye, sizeof(anchor->eye)))
        return anchor->state == ANCHOR_VISIBLE ? p : NULL;
    double direction[3], hit[7];
    for (int axis = 0; axis < 3; ++axis) direction[axis] = sample[axis] - camera->eye[axis];
    double distance = hypot(hypot(direction[0], direction[1]), direction[2]);
    int hidden = distance == 0 || (gm_surface_intersect(camera->surface, camera->eye, direction, 0, distance, hit) &&
        hit[3] < distance - fmax(1e-6, distance * 64 * DBL_EPSILON));
    if (anchor) {
        memcpy(anchor->eye, camera->eye, sizeof(anchor->eye));
        anchor->state = hidden ? ANCHOR_HIDDEN : ANCHOR_VISIBLE;
    }
    return hidden ? NULL : p;
}

double *gm_camera_project_line(GmCamera *camera, double lng, double lat) {
    if (!isfinite(lng) || !isfinite(lat) || fabs(lat) > 90) return NULL;
    if (camera->terrain) return camera_project_ground(camera, lng, lat, 0, NULL, 0);
    double n[3];
    gm_normal(lng, lat, n);
    return camera_project_normal(camera, n, GM_RADIUS / (GM_RADIUS + camera->view[2]));
}

double gm_camera_footprint_cosine(const GmCamera *camera, double radius) {
    double eye = GM_RADIUS + camera->view[2];
    if (eye <= radius) return -1;
    double ty = camera->viewport[2], tx = ty * camera->viewport[0] / camera->viewport[1];
    double pitch = camera->view[4] * GM_RAD;
    double down = (cos(pitch) - ty * sin(pitch)) / sqrt(1 + tx * tx + ty * ty);
    double b = eye * down, c = (eye - radius) * (eye + radius);
    double discriminant = b * b - c;
    if (b <= 0 || discriminant <= 0) return -1;
    double distance = c / (b + sqrt(discriminant));
    return (eye - distance * down) / radius - 8 * DBL_EPSILON;
}

int gm_camera_footprint_sides(const GmCamera *camera, double sides[2][3]) {
    double ty = camera->viewport[2], tx = ty * camera->viewport[0] / camera->viewport[1];
    double pitch = camera->view[4] * GM_RAD;
    double forward = sin(pitch) - ty * cos(pitch);
    if (forward <= 0) return 0;
    for (int side = 0; side < 2; ++side) {
        double across = side ? forward : -forward;
        for (int i = 0; i < 3; ++i)
            sides[side][i] = tx * camera->tangent_up[i] + across * camera->right[i];
    }
    return 1;
}

uint32_t gm_camera_project_anchors(GmCamera *camera, double *rows, uint32_t count, uint32_t changed,
                                   double *directions) {
    if (!count) return 0;
    double min_cosine = camera->terrain ? -1 : fmax(GM_RADIUS / (GM_RADIUS + camera->view[2]),
                                                    gm_camera_footprint_cosine(camera, GM_RADIUS));
    uint32_t visible = 0;
    const double *surface = camera->terrain ? gm_surface_info(camera->surface) : NULL;
    uint32_t capacity = count < 4096 ? count : 4096;
    if (surface && capacity > camera->anchor_capacity) {
        // Limit per-camera storage even when many source tiles contribute labels.
        // Allocation failure only reduces reuse.
        GmGroundAnchor *slots = calloc(capacity, sizeof(*slots));
        if (slots) {
            free(camera->anchors); camera->anchors = slots; camera->anchor_capacity = capacity;
        }
    }
    double sides[2][3];
    int sector = camera->terrain && gm_camera_footprint_sides(camera, sides);
    // The two normals have equal length. Keep points on or numerically close to either plane.
    double margin = sector ? 128 * DBL_EPSILON * hypot(hypot(sides[0][0], sides[0][1]), sides[0][2]) : 0;
    double *normals = rows + (size_t)count * 2, *out = normals + (size_t)count * 3;
    for (uint32_t i = 0; i < count; ++i, rows += 2, normals += 3) {
        if (changed) {
            if (isfinite(rows[0]) && isfinite(rows[1]) && fabs(rows[1]) <= 90) gm_normal(rows[0], rows[1], normals);
            else normals[2] = NAN;
        }
        if (!isfinite(normals[2]) || (sector &&
            (gm_dot(normals, sides[0]) < -margin || gm_dot(normals, sides[1]) < -margin))) continue;
        GmGroundAnchor *anchor = surface && camera->anchor_capacity ? camera->anchors + i % camera->anchor_capacity : NULL;
        double *p = camera->terrain ? camera_project_ground(camera, rows[0], rows[1], 1, anchor, surface ? surface[0] : 0)
                                    : camera_project_normal(camera, normals, min_cosine);
        if (!p || p[0] < 0 || p[0] >= camera->viewport[0] || p[1] < 0 || p[1] >= camera->viewport[1]) continue;
        out[0] = i; out[1] = p[0]; out[2] = p[1]; out[3] = -1 / p[2];
        if (directions) {
            // A road can point beyond the viewport. Use the ordinary line projection
            // only after copying the anchor out of the camera's shared result buffer.
            const double *along = directions + (size_t)i * 2;
            const double *q = isfinite(along[0]) ? gm_camera_project_line(camera, along[0], along[1]) : NULL;
            double *xy = directions + ((size_t)count + visible) * 2;
            xy[0] = q ? q[0] : NAN;
            xy[1] = q ? q[1] : NAN;
        }
        out += 4;
        ++visible;
    }
    return visible;
}

double *gm_camera_project(GmCamera *camera, double lng, double lat) {
    double *p = gm_camera_project_line(camera, lng, lat);
    if (!p || p[0] < 0 || p[1] < 0 || p[0] > camera->viewport[0] || p[1] > camera->viewport[1]) return NULL;
    return p;
}

static int surface_pick(const GmCamera *camera, double x, double y, double *out) {
    if (!camera->surface || !isfinite(x) || !isfinite(y) || x < 0 || y < 0 ||
        x > camera->viewport[0] || y > camera->viewport[1]) return 0;
    double sx = (x - camera->viewport[0] / 2) / camera->viewport[3];
    double sy = (camera->viewport[1] / 2 - y) / camera->viewport[3];
    double direction[3], length = sqrt(sx * sx + sy * sy + 1);
    for (int axis = 0; axis < 3; ++axis)
        direction[axis] = sx * camera->right[axis] + sy * camera->up[axis] - camera->back[axis];
    return gm_surface_intersect(camera->surface, camera->eye, direction,
        camera->clip[0] * length, camera->clip[1] * length, out);
}

// Intersect a screen ray with the sphere in the radial camera basis. The
// intersection depends on altitude and projection, not longitude or latitude.
static int camera_pick(const GmCamera *camera, double altitude, double x, double y, double *out) {
    if (!isfinite(x) || !isfinite(y) || x < 0 || y < 0 ||
        x > camera->viewport[0] || y > camera->viewport[1]) return 0;
    double sx = (x - camera->viewport[0] / 2) / camera->viewport[3];
    double sy = (camera->viewport[1] / 2 - y) / camera->viewport[3];
    double length = sqrt(sx * sx + sy * sy + 1);
    double pitch = fmin(camera->view[4], gm_camera_pitch_limit(altitude)) * GM_RAD;
    double dx = sx / length, dy = (sy * cos(pitch) + sin(pitch)) / length,
        dz = (sy * sin(pitch) - cos(pitch)) / length;
    double b = -(GM_RADIUS + altitude) * dz;
    double c = altitude * (2 * GM_RADIUS + altitude);
    double discriminant = b * b - c;
    if (b <= 0 || discriminant < 0) return 0;
    // Rationalized near root avoids subtracting two Earth-sized distances.
    double t = c / (b + sqrt(discriminant));
    out[0] = dx * t;
    out[1] = dy * t;
    out[2] = GM_RADIUS + altitude + dz * t;
    return 1;
}

double *gm_camera_unproject(GmCamera *camera, double x, double y) {
    if (camera->terrain) {
        double hit[7];
        if (!surface_pick(camera, x, y, hit)) return NULL;
        camera->result[0] = camera->view[0] + gm_wrap(hit[5] - gm_wrap(camera->view[0]));
        camera->result[1] = hit[6]; camera->result[2] = hit[4];
        return camera->result;
    }
    double local[3];
    if (!camera_pick(camera, camera->view[2], x, y, local)) return NULL;
    double world[3];
    for (int i = 0; i < 3; ++i)
        world[i] = camera->normal[i] * local[2] +
                   camera->right[i] * local[0] + camera->tangent_up[i] * local[1];
    double raw = atan2(world[1], world[0]) / GM_RAD;
    camera->result[0] = camera->view[0] + gm_wrap(raw - gm_wrap(camera->view[0]));
    camera->result[1] = atan2(world[2], hypot(world[0], world[1])) / GM_RAD;
    camera->result[2] = 0;
    return camera->result;
}

// Align a world-space surface point with a camera-local surface point. A zero
// branch selects the nearest orientation; +/-1 keeps one continuous solution.
static int camera_align(GmCamera *camera, const double *anchor, const double *to, int branch) {
    double b = gm_wrap(camera->view[3]) * GM_RAD;
    double east = to[0] * cos(b) + to[1] * sin(b);
    double north = -to[0] * sin(b) + to[1] * cos(b);
    // With bearing fixed, anchor.z = north*cos(lat) + to.z*sin(lat).
    // Solve this rotation directly instead of accumulating a tangent-plane
    // approximation. Clamp asin's input for unreachable polar destinations.
    double angle = asin(fmax(-1, fmin(1, anchor[2] / hypot(north, to[2])))) / GM_RAD;
    double offset = atan2(north, to[2]) / GM_RAD;
    double latitudes[2] = {gm_wrap(angle - offset), gm_wrap(180 - angle - offset)};
    double anchor_lng = atan2(anchor[1], anchor[0]) / GM_RAD;
    double best = -2;
    for (int i = 0; i < 2; ++i) {
        if (branch != 0 && branch != (i == 0 ? 1 : -1)) continue;
        double lat = latitudes[i];
        if (fabs(lat) > 90) continue;
        double horizontal = to[2] * cos(lat * GM_RAD) - north * sin(lat * GM_RAD);
        double lng = anchor_lng - atan2(east, horizontal) / GM_RAD;
        double normal[3];
        gm_normal(lng, lat, normal);
        double score = gm_dot(normal, camera->normal);
        // Both solutions can be valid when the grabbed point lies beyond a
        // pole. Keep the nearby camera orientation to avoid a hemisphere flip.
        if (score > best) {
            best = score;
            camera->result[0] = camera->view[0] + gm_wrap(lng - gm_wrap(camera->view[0]));
            camera->result[1] = lat;
        }
    }
    return best > -2;
}

// Once a rendered triangle is picked, its world point is fixed. The target
// pointer intersects a sphere through that point, allowing the existing exact
// fixed-heading rotation solve to retain its 3D position through a gesture.
static int camera_pick_radius(const GmCamera *camera, double x, double y, double radius, double *out) {
    if (x < 0 || y < 0 || x > camera->viewport[0] || y > camera->viewport[1]) return 0;
    double sx = (x - camera->viewport[0] / 2) / camera->viewport[3];
    double sy = (camera->viewport[1] / 2 - y) / camera->viewport[3];
    double length = sqrt(sx * sx + sy * sy + 1), pitch = camera->view[4] * GM_RAD;
    double dx = sx / length, dy = (sy * cos(pitch) + sin(pitch)) / length;
    double dz = (sy * sin(pitch) - cos(pitch)) / length, eye = GM_RADIUS + camera->view[2];
    double b = -eye * dz, c = (eye - radius) * (eye + radius), discriminant = b * b - c;
    if (discriminant < 0 || (c > 0 && b <= 0)) return 0;
    double t = c > 0 ? c / (b + sqrt(discriminant)) : b + sqrt(discriminant);
    if (!isfinite(t) || t < 0) return 0;
    out[0] = dx * t; out[1] = dy * t; out[2] = eye + dz * t;
    return 1;
}

static int terrain_align(GmCamera *next, const double *anchor, double x, double y, double max_latitude) {
    double radius = hypot(hypot(anchor[0], anchor[1]), anchor[2]);
    // A translated camera may encounter higher terrain. Re-solve the same
    // anchor after raising the eye; convergence is bounded and never lowers it.
    for (int iteration = 0; iteration < 12; ++iteration) {
        double local[3];
        if (!camera_pick_radius(next, x, y, radius, local)) return 0;
        double bearing = gm_wrap(next->view[3]) * GM_RAD;
        double north = -local[0] * sin(bearing) + local[1] * cos(bearing);
        // The clamped rotation solve also returns a position beyond its polar
        // reach, but that position cannot keep the grabbed triangle fixed.
        if (fabs(anchor[2]) > hypot(north, local[2]) * (1 + 8 * DBL_EPSILON)) return 0;
        if (!camera_align(next, anchor, local, 0) || fabs(next->result[1]) > max_latitude) return 0;
        double altitude = next->view[2], pitch = next->view[4];
        gm_camera_update(next, next->result[0], next->result[1], altitude, next->view[3], pitch,
            next->viewport[0], next->viewport[1], next->fov);
        if (next->view[2] == altitude && next->view[4] == pitch) return 1;
    }
    return 0;
}

static int terrain_drag(const GmCamera *camera, GmCamera *next, double x, double y, double to_x, double to_y) {
    double hit[7];
    return surface_pick(camera, x, y, hit) && terrain_align(next, hit, to_x, to_y, 90);
}

static void terrain_zoom(GmCamera *camera, double altitude, double x, double y, double max_latitude) {
    GmCamera accepted = *camera;
    double hit[7];
    if (!surface_pick(camera, x, y, hit)) {
        gm_camera_update(&accepted, camera->view[0], camera->view[1], altitude, camera->view[3], camera->view[4],
            camera->viewport[0], camera->viewport[1], camera->fov);
    } else {
        double ratio = log(altitude / camera->view[2]), progress = 0;
        for (int step = 1; step <= 64; ++step) {
            double requested = step == 64 ? altitude : camera->view[2] * exp(ratio * step / 64.0);
            GmCamera next = accepted;
            gm_camera_update(&next, accepted.view[0], accepted.view[1], requested, camera->view[3], camera->view[4],
                camera->viewport[0], camera->viewport[1], camera->fov);
            if (terrain_align(&next, hit, x, y, max_latitude)) { accepted = next; progress = step / 64.0; continue; }
            double low = progress, high = step / 64.0;
            for (int iteration = 0; iteration < 40; ++iteration) {
                double middle = (low + high) / 2;
                next = accepted;
                gm_camera_update(&next, accepted.view[0], accepted.view[1], camera->view[2] * exp(ratio * middle),
                    camera->view[3], camera->view[4], camera->viewport[0], camera->viewport[1], camera->fov);
                if (terrain_align(&next, hit, x, y, max_latitude)) { low = middle; accepted = next; }
                else high = middle;
            }
            break;
        }
    }
    for (int axis = 0; axis < 5; ++axis) camera->result[axis] = accepted.view[axis];
}

// Use the same picking and nearest-orientation rules for pan and orientation drags.
static int camera_drag_anchor(const GmCamera *camera, GmCamera *next,
                              double x, double y, double to_x, double to_y) {
    double from[3], to[3];
    if (camera_pick(camera, camera->view[2], x, y, from) &&
        camera_pick(next, next->view[2], to_x, to_y, to)) {
        double anchor[3];
        for (int i = 0; i < 3; ++i)
            anchor[i] = camera->right[i] * from[0] + camera->tangent_up[i] * from[1] +
                        camera->normal[i] * from[2];
        return camera_align(next, anchor, to, 0);
    }
    return 0;
}

static void camera_drag_fallback(GmCamera *camera, double dx, double dy) {
    // Captured pointers can leave the globe or viewport. Continue panning at
    // the center scale there, including gestures spanning multiple revolutions.
    double b = gm_wrap(camera->view[3]) * GM_RAD;
    double metres = camera->view[2] / camera->viewport[3];
    double e = -dx * cos(b) + dy * sin(b);
    double n = dx * sin(b) + dy * cos(b);
    camera->result[0] = camera->view[0] + e * metres /
                       (GM_RADIUS * fmax(0.01, cos(camera->view[1] * GM_RAD))) / GM_RAD;
    camera->result[1] = camera->view[1] + n * metres / GM_RADIUS / GM_RAD;
}

double *gm_camera_pan(GmCamera *camera, double dx, double dy, double x, double y) {
    for (int i = 0; i < 5; ++i) camera->result[i] = camera->view[i];
    if (dx == 0 && dy == 0) return camera->result;
    if (camera->terrain) {
        GmCamera next = *camera;
        if (terrain_drag(camera, &next, x, y, x + dx, y + dy))
            for (int axis = 0; axis < 5; ++axis) camera->result[axis] = next.view[axis];
        else camera_drag_fallback(camera, dx, dy);
        return camera->result;
    }
    if (!camera_drag_anchor(camera, camera, x, y, x + dx, y + dy))
        camera_drag_fallback(camera, dx, dy);
    return camera->result;
}

double *gm_camera_orient(GmCamera *camera, double bearing, double pitch,
                         double x, double y, double to_x, double to_y) {
    return gm_camera_transform(camera, camera->view[2], bearing, pitch, x, y, to_x, to_y);
}

double *gm_camera_transform(GmCamera *camera, double altitude, double bearing, double pitch,
                            double x, double y, double to_x, double to_y) {
    GmCamera next = *camera;
    gm_camera_update(&next, camera->view[0], camera->view[1], altitude, bearing, pitch,
        camera->viewport[0], camera->viewport[1], camera->fov);
    for (int i = 0; i < 5; ++i) camera->result[i] = next.view[i];
    if (camera->terrain) {
        if (terrain_drag(camera, &next, x, y, to_x, to_y))
            for (int axis = 0; axis < 5; ++axis) camera->result[axis] = next.view[axis];
        else camera_drag_fallback(camera, to_x - x, to_y - y);
        return camera->result;
    }
    if (camera_drag_anchor(camera, &next, x, y, to_x, to_y)) {
        camera->result[0] = next.result[0];
        camera->result[1] = next.result[1];
    } else camera_drag_fallback(camera, to_x - x, to_y - y);
    return camera->result;
}

// Evaluate one altitude on the same fixed-heading branch. Pitch may decrease as
// altitude rises, so this path cannot assume one constant radial screen angle.
static int tilted_zoom_at(const GmCamera *camera, const double *anchor, double altitude,
                          double x, double y, double max_latitude, double *out) {
    GmCamera next = *camera;
    double local[3];
    if (!camera_pick(&next, altitude, x, y, local)) return 0;
    double bearing = gm_wrap(next.view[3]) * GM_RAD;
    double north = -local[0] * sin(bearing) + local[1] * cos(bearing);
    if (fabs(anchor[2]) > hypot(north, local[2]) * (1 + 8 * DBL_EPSILON)) return 0;
    if (!camera_align(&next, anchor, local, 0) || fabs(next.result[1]) > max_latitude) return 0;
    out[0] = next.result[0]; out[1] = next.result[1];
    return 1;
}

static void tilted_zoom(GmCamera *camera, double altitude, double x, double y, double max_latitude) {
    double from[3];
    if (!camera_pick(camera, camera->view[2], x, y, from)) return;
    double anchor[3];
    for (int i = 0; i < 3; ++i)
        anchor[i] = camera->right[i] * from[0] + camera->tangent_up[i] * from[1] + camera->normal[i] * from[2];
    GmCamera previous = *camera;
    double accepted = 0, position[2] = {camera->view[0], camera->view[1]};
    double ratio = log(altitude / camera->view[2]);
    // Follow the nearby solution, stopping at the first unreachable boundary.
    // Bisection locates that boundary independently of input event frequency.
    for (int step = 1; step <= 64; ++step) {
        double progress = step / 64.0;
        double height = step == 64 ? altitude : camera->view[2] * exp(ratio * progress);
        if (!tilted_zoom_at(&previous, anchor, height, x, y, max_latitude, position)) {
            double low = accepted, high = progress;
            for (int i = 0; i < 48; ++i) {
                double mid = (low + high) / 2;
                if (tilted_zoom_at(&previous, anchor, camera->view[2] * exp(ratio * mid), x, y, max_latitude, position)) low = mid;
                else high = mid;
            }
            break;
        }
        accepted = progress;
        // Keep the original requested pitch while tracking the orientation.
        gm_camera_update(&previous, position[0], position[1], camera->view[2], camera->view[3], camera->view[4],
            camera->viewport[0], camera->viewport[1], camera->fov);
    }
    camera->result[0] = position[0]; camera->result[1] = position[1];
}

double *gm_camera_zoom(GmCamera *camera, double altitude, double x, double y, double max_latitude) {
    if (camera->terrain) {
        terrain_zoom(camera, altitude, x, y, max_latitude);
        return camera->result;
    }
    for (int i = 0; i < 5; ++i) camera->result[i] = camera->view[i];
    camera->result[2] = altitude;
    camera->result[4] = fmin(camera->view[4], gm_camera_pitch_limit(altitude));
    if (camera->view[4] > 0) {
        tilted_zoom(camera, altitude, x, y, max_latitude);
        return camera->result;
    }
    double sx = x - camera->viewport[0] / 2;
    double sy = camera->viewport[1] / 2 - y;
    double radius = hypot(sx, sy);
    double from[3], to[3];
    if (altitude == camera->view[2] || radius == 0 ||
        !camera_pick(camera, camera->view[2], x, y, from)) return camera->result;
    double anchor[3];
    for (int i = 0; i < 3; ++i)
        anchor[i] = camera->right[i] * from[0] + camera->up[i] * from[1] +
                    camera->normal[i] * from[2];

    // At a fixed screen radius, the surface angle grows monotonically with
    // altitude until the ray is tangent. Work in that angle to clip the entire
    // zoom path, even when the requested endpoint alone would be reachable.
    double start = atan2(hypot(from[0], from[1]), from[2]);
    double end = camera_pick(camera, altitude, x, y, to)
        ? atan2(hypot(to[0], to[1]), to[2])
        : atan2(camera->viewport[3], radius);
    // Longitude is undetermined at a geographic pole. Preserve the current
    // longitude instead of turning roundoff-sized horizontal components into
    // an arbitrary azimuth. The tolerance only covers double-precision noise.
    if (hypot(anchor[0], anchor[1]) <= 16 * DBL_EPSILON * GM_RADIUS) {
        camera->result[1] = copysign(fmin(max_latitude, 90 - end / GM_RAD), anchor[2]);
        return camera->result;
    }
    double b = gm_wrap(camera->view[3]) * GM_RAD;
    double east = (sx * cos(b) + sy * sin(b)) / radius;
    double north = (-sx * sin(b) + sy * cos(b)) / radius;
    double lat = camera->view[1] * GM_RAD;
    int branch = cos(start) * cos(lat) - north * sin(start) * sin(lat) >= 0 ? 1 : -1;
    double vertical = anchor[2] / GM_RADIUS;
    if (end > start && fabs(east) > 0) {
        // The two fixed-bearing solutions merge when the available horizontal
        // radius vanishes. Beyond it no latitude can preserve the anchor.
        double reachable = hypot(anchor[0], anchor[1]) / (GM_RADIUS * fabs(east));
        if (reachable < 1) end = fmax(start, fmin(end, asin(reachable)));
    }
    int direction = end >= start ? 1 : -1;
    for (int hemisphere = -1; hemisphere <= 1; hemisphere += 2) {
        double limit = hemisphere * max_latitude * GM_RAD;
        double a = north * cos(limit), c = sin(limit);
        double length = hypot(a, c);
        if (fabs(vertical) > length) continue;
        double angle = asin(fmax(-1, fmin(1, vertical / length)));
        double offset = atan2(c, a);
        double candidates[2] = {angle - offset, 180 * GM_RAD - angle - offset};
        for (int i = 0; i < 2; ++i) {
            double gamma = gm_wrap(candidates[i] / GM_RAD) * GM_RAD;
            if (direction * (gamma - start) < -1e-14 || direction * (end - gamma) < 0) continue;
            double horizontal = cos(gamma) * cos(limit) - north * sin(gamma) * sin(limit);
            if (branch * horizontal < -1e-14) continue;
            // Ignore tangencies to the latitude limit; stop only when this
            // continuous branch would leave the permitted latitude interval.
            double slope = branch * (sin(gamma) * sin(limit) - north * cos(gamma) * cos(limit));
            if (direction * hemisphere * slope > 1e-14)
                end = direction > 0 ? fmax(start, gamma) : fmin(start, gamma);
        }
    }
    if (end == start) return camera->result;
    to[0] = GM_RADIUS * (sx / radius) * sin(end);
    to[1] = GM_RADIUS * (sy / radius) * sin(end);
    to[2] = GM_RADIUS * cos(end);
    camera_align(camera, anchor, to, branch);
    // Absorb rounding at a clipped boundary without allowing latitude overflow.
    camera->result[1] = fmax(-max_latitude, fmin(max_latitude, camera->result[1]));
    return camera->result;
}
