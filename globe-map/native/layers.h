// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#ifndef GLOBE_MAP_LAYERS_H
#define GLOBE_MAP_LAYERS_H
#include <stdint.h>
/** Owns layer IDs and monotonically assigned instance generations. */
typedef struct GmLayers GmLayers;
/** @return Owned registry, or NULL on allocation failure. */
GmLayers *gm_layers_create(void);
/** @param layers Owner. @param bytes Required input bytes.
 * @return Reusable borrowed input; reacquire JS views after reservation. NULL on allocation failure. */
void *gm_layers_reserve(GmLayers *layers, uint32_t bytes);
/** @param layers Owner. @param bytes Used UTF-8 ID bytes (zero for an anonymous owner).
 * @param operation 0 lookup, 1 add, 2 remove, 3 issue a generation without a registered name.
 * @return Positive instance generation; 0 absent; -1 invalid/duplicate; -2 allocation failure. */
int gm_layers_access(GmLayers *layers, uint32_t bytes, uint32_t operation);
/** @param layers Owned registry or NULL. Releases IDs and input buffer. */
void gm_layers_destroy(GmLayers *layers);
#endif
