// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_CORE_H
#define GLOBE_MAP_CORE_H
#include <stdint.h>

#define GM_RADIUS 6378137.0
#define GM_RAD 0.017453292519943295

struct GmSurface;
struct GmTerrain;

/** Camera state owned by the caller until gm_camera_destroy(). */
typedef struct {
    double view[5]; /**< Continuous longitude, latitude, height, heading, constrained pitch. */
    double viewport[4]; /**< CSS width, height, tangent, focal length. */
    double normal[3]; /**< Outward unit vector. */
    double right[3]; /**< Camera right unit vector. */
    double up[3]; /**< Camera up unit vector. */
    double back[3]; /**< Opposite the viewing direction, distinct from the radial normal. */
    double tangent_up[3]; /**< Heading-oriented up direction on the tangent plane. */
    double eye[3]; /**< World position in metres. */
    double result[5]; /**< Scratch output, invalidated by the next operation. */
    double fov; /**< Retained vertical angle in degrees for in-place basis updates. */
    double clip[2]; /**< Shared near and far clipping distances, independent of the depth-buffer encoding. */
    struct GmSurface *surface; /**< Borrowed rendered triangles; owner must outlive the camera binding. */
    const struct GmTerrain *terrain; /**< Borrowed normalized height data for collision avoidance. */
    double clearance; /**< Minimum radial distance from the local terrain, in metres. */
    struct GmGroundAnchor *anchors; /**< Optional bounded storage for projected terrain labels. */
    uint32_t anchor_capacity; /**< Number of owned anchor slots. */
} GmCamera;

/** Periodic longitude in degrees. @param value Continuous degrees. @return [-180,180). */
double gm_wrap(double value);
/** Unit surface normal. @param lng Longitude. @param lat Latitude. @param out Three doubles. */
void gm_normal(double lng, double lat, double *out);
/** Dot product. @param a Three doubles. @param b Three doubles. @return Scalar product. */
double gm_dot(const double *a, const double *b);
/** @param altitude Height above the sphere in metres. @return Maximum pitch in degrees,
 * 0.1 degrees inside the center ray's tangent direction. */
double gm_camera_pitch_limit(double altitude);
/** Allocate a camera. @param lng Longitude. @param lat Latitude. @param z Height in metres.
 * @param bearing Heading. @param pitch Degrees from nadir. @param width CSS width. @param height CSS height.
 * @param fov Vertical field of view in degrees. @return Owned camera or NULL on allocation failure. */
GmCamera *gm_camera_create(double lng, double lat, double z, double bearing, double pitch,
                           double width, double height, double fov);
/** Recompute a camera without allocation. @param camera Owned projection.
 * @param lng Longitude. @param lat Latitude. @param z Altitude. @param bearing Heading. @param pitch Degrees from nadir.
 * @param width CSS width. @param height CSS height. @param fov Vertical degrees. */
void gm_camera_update(GmCamera *camera, double lng, double lat, double z, double bearing, double pitch, double width, double height, double fov);
/** Set shared clipping distances without changing the view. @param camera Owned camera.
 * @param near Positive finite near distance. @param far Finite distance greater than near.
 * @return One on success, zero without mutation for invalid distances. */
int gm_camera_set_clip(GmCamera *camera, double near, double far);
/** Bind rendered triangles and terrain without taking ownership.
 * @param camera Owned camera. @param surface Borrowed rendered surface or NULL.
 * @param terrain Borrowed terrain or NULL to restore sphere behavior.
 * @param clearance Positive finite minimum height over terrain.
 * @return One on success, zero without mutation for invalid settings.
 * @remarks Re-evaluates the current camera height immediately. Clear bindings
 * before destroying either owner; camera destruction never releases them. */
int gm_camera_bind_surface(GmCamera *camera, struct GmSurface *surface,
    const struct GmTerrain *terrain, double clearance);
/** Resolve a safe camera height without changing any owner.
 * @param camera Camera with optional terrain binding. @param lng Degrees.
 * @param lat Degrees. @param altitude Requested datum height in metres.
 * @return Requested height, raised when necessary to keep terrain clearance. */
double gm_camera_constrain_altitude(const GmCamera *camera, double lng, double lat, double altitude);
/** Free a camera. @param camera Owned camera; NULL is accepted. */
void gm_camera_destroy(GmCamera *camera);
/** Transform a world point. @param camera Camera. @param x World x. @param y World y.
 * @param z World z. @return Borrowed three-double result. */
double *gm_camera_local(GmCamera *camera, double x, double y, double z);
/** Project a surface location. @param camera Camera. @param lng Longitude.
 * @param lat Latitude. @return Borrowed x/y output, or NULL when hidden/outside. */
double *gm_camera_project(GmCamera *camera, double lng, double lat);
/** Project a ground vertex for clipping paths across the viewport.
 * @param camera Camera. @param lng Longitude. @param lat Latitude.
 * @return Borrowed CSS x/y and negative camera-space depth, or NULL for hidden ground.
 * Out-of-viewport vertices retain their screen coordinates. */
double *gm_camera_project_line(GmCamera *camera, double lng, double lat);
/** Enclose all viewport ray hits on a sphere in a cap about the camera's subpoint.
 * @param camera Ground camera. @param radius Sphere radius in metres.
 * @return Lower bound on the cosine of angular separation, or -1 when the cap is unavailable. */
double gm_camera_footprint_cosine(const GmCamera *camera, double radius);
/** Bound the azimuth of all viewport rays when they point forward over the ground.
 * @param camera Evaluated ground camera.
 * @param sides Receives two inward plane normals through the eye and Earth's centre.
 * @return One if both planes bound the view at every radius, zero if looking down between the rays. */
int gm_camera_footprint_sides(const GmCamera *camera, double sides[2][3]);
/** Project resident geographic label anchors with the same visibility and depth rules as a ground line.
 * @param camera View's camera. @param rows Nine doubles per anchor in three contiguous arrays:
 * longitude/latitude pairs in degrees, cached unit normals, and output index/x/y/inverse-depth rows.
 * @param count Number of valid geographic anchors. @param changed Recompute normals after input changes.
 * @param directions Optional four doubles per anchor. Input longitude/latitude pairs (NaN for
 * point labels), then projected x/y pairs in visible row order. A hidden direction yields NaN.
 * @return Number of visible rows, in original order. The caller owns the arrays. */
uint32_t gm_camera_project_anchors(GmCamera *camera, double *rows, uint32_t count, uint32_t changed,
                                   double *directions);
/** Pick the rendered ground, or the sphere when terrain is disabled.
 * @param camera Camera. @param x CSS x. @param y CSS y.
 * @return Borrowed lng/lat/height output, or NULL when no visible ground is hit. */
double *gm_camera_unproject(GmCamera *camera, double x, double y);
/** Pan the camera. @param camera Camera. @param dx CSS delta x. @param dy CSS delta y.
 * @param x Canvas-local CSS x before the drag. @param y Canvas-local CSS y before the drag.
 * @remark Keeps the picked surface point under the pointer when reachable at fixed bearing.
 * Uses the center scale when either endpoint is outside the sphere or viewport.
 * @return Borrowed five-double view. */
double *gm_camera_pan(GmCamera *camera, double dx, double dy, double x, double y);
/** Move a surface point while changing altitude and orientation in one solve.
 * @param camera Camera. @param altitude Target height in metres.
 * @param bearing Target heading in degrees. @param pitch Target degrees from nadir.
 * @param x Initial CSS x. @param y Initial CSS y. @param to_x Final CSS x. @param to_y Final CSS y.
 * @return Borrowed five-double view, including terrain height correction. */
double *gm_camera_transform(GmCamera *camera, double altitude, double bearing, double pitch,
                            double x, double y, double to_x, double to_y);
/** Orient the camera while dragging a picked surface point.
 * @param camera Camera. @param bearing Target heading in degrees. @param pitch Target degrees from nadir.
 * @param x Starting CSS x. @param y Starting CSS y. @param to_x Destination CSS x. @param to_y Destination CSS y.
 * @remarks Uses the same picking, nearest-orientation and center-scale fallback as pan.
 * Altitude stays fixed; pitch is constrained to keep the center ray on Earth.
 * @return Borrowed five-double view; the caller applies latitude limits. */
double *gm_camera_orient(GmCamera *camera, double bearing, double pitch,
                         double x, double y, double to_x, double to_y);
/** Zoom about a surface point. @param camera Camera. @param altitude Clamped target height in metres.
 * @param x Canvas-local anchor x in CSS pixels. @param y Canvas-local anchor y in CSS pixels.
 * @param max_latitude Maximum absolute camera latitude in degrees.
 * @remark Preserves bearing and follows the anchor up to the first reachable boundary;
 * any remaining altitude change keeps that boundary's longitude and latitude.
 * Outside the sphere or viewport, longitude and latitude stay fixed.
 * Pitch is reduced when required by the target altitude.
 * @return Borrowed five-double view. */
double *gm_camera_zoom(GmCamera *camera, double altitude, double x, double y, double max_latitude);
#endif
