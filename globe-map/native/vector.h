// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_VECTOR_H
#define GLOBE_MAP_VECTOR_H
#include <stdint.h>

/** @param reset_peak Nonzero resets the peak to current ownership.
 * @return Borrowed doubles: live allocation payload bytes, peak bytes, build attempts, patch queries and emitted primitives. */
const double *gm_vector_observe(int reset_peak);

/** Resident geographic coordinates, path boundaries and spatial drawing index. */
typedef struct GmVector GmVector;
/** Reusable tile selection storage owned by one display. */
typedef struct GmVectorOutput GmVectorOutput;
/** @return Owned empty selection storage, or NULL on allocation failure. */
GmVectorOutput *gm_vector_output_create(void);
/** @param output Selection storage to release, or NULL. */
void gm_vector_output_destroy(GmVectorOutput *output);
/** @param vertices Number of packed longitude/latitude/height triples.
 * @param paths Number of four-word feature/kind/start/count descriptors.
 * @return Owned candidate with writable input columns, or NULL on capacity/allocation failure. */
GmVector *gm_vector_create(uint32_t vertices, uint32_t paths);
/** @param owner Live candidate. @return Borrowed input triples. NaN height denotes absence. */
double *gm_vector_coordinates(GmVector *owner);
/** @param owner Live candidate. @return Borrowed path descriptors. */
uint32_t *gm_vector_paths(GmVector *owner);
/** @param owner Candidate. @return Lazily allocated zero-filled per-path distances in metres, or NULL on failure. */
double *gm_vector_path_offsets(GmVector *owner);
/** @param owner Unpublished candidate. @param z XYZ zoom level.
 * @param x Tile column. @param y Tile row. @param extent Local units across one tile.
 * @return 1 for a valid XYZ address and extent, otherwise 0. */
int gm_vector_project(GmVector *owner, uint32_t z, uint32_t x, uint32_t y, uint32_t extent);
/** @param owner Unpublished candidate. @return Writable per-position edge flags, or NULL on allocation failure. */
uint8_t *gm_vector_edge_flags(GmVector *owner);
/** @param owner Unpublished candidate. @param bytes Encoded feature and component metadata size.
 * @return Writable storage retained until destruction, or NULL when unavailable. */
uint8_t *gm_vector_metadata(GmVector *owner, uint32_t bytes);
/** @param owner Unpublished candidate. @param features Number of feature identities.
 * @return 1 for valid, 0 for malformed geometry, -2 for unsupported geographic extent, -1 for capacity/allocation failure. */
int gm_vector_build(GmVector *owner, uint32_t features);
/** Reads one roof facet or original outline for extrusion.
 * @param owner Built source. @param index Spatial primitive index. @param clip Clip to the XYZ tile when nonzero.
 * @param out Space for 16 doubles: feature index, kind (1 wall or 3 roof), then longitude and latitude pairs
 * (Mercator ordinate in degrees for projected data).
 * @return Vertex count, zero for a discarded primitive, or -1 at the end. */
int gm_vector_extrusion_face(const GmVector *owner, uint32_t index, int clip, double *out);
/** Reads consecutive spatial primitives in source index order without allocating.
 * @param owner Built source. @param first First primitive index, inclusive.
 * @param capacity Maximum number of primitive rows. @param clip Clip to the XYZ tile when nonzero.
 * @param out Caller-owned space for 17 doubles per row. Each starts with the corner count,
 * followed by the feature, kind and coordinate pairs from gm_vector_extrusion_face.
 * Only the count is meaningful for a discarded primitive.
 * @return Number of visited primitives, including discarded ones, or zero at the end. */
uint32_t gm_vector_extrusion_faces(const GmVector *owner, uint32_t first, uint32_t capacity, int clip, double *out);
/** @param owner Built source. @param output Receives this display's selection.
 * @param west Western edge. @param north Northern edge.
 * @param span Equirectangular square width in degrees. @param margin Stroke padding in degrees.
 * @param mode 0 lines, 1 outlines, 2 all strokes, 3 fill. Add 4 to a stroke mode for cumulative dash distances.
 * @return Number of tile-local primitives, or -1 on allocation failure. */
int gm_vector_select(GmVector *owner, GmVectorOutput *output, double west, double north, double span, double margin, uint32_t mode);
/** Selects only the specified polygon fills on a surface patch.
 * @param owner Built source. @param output Receives this display's selection.
 * @param west Western edge. @param north Northern edge.
 * @param span Equirectangular square width in degrees.
 * @param features Borrowed byte for each source feature in input order; nonzero includes its polygons.
 * @return Number of tile-local triangles, or -1 on allocation failure. */
int gm_vector_select_fills(GmVector *owner, GmVectorOutput *output, double west, double north, double span, const uint8_t *features);
/** @param output Live display storage. @return Primitive rows valid until the next selection into this output or destruction. */
const float *gm_vector_packet(const GmVectorOutput *output);
/** @param owner Source, or NULL. Releases the input and its spatial index. */
void gm_vector_destroy(GmVector *owner);
#endif
