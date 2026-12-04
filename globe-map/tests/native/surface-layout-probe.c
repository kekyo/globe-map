#include <stdio.h>

// Use the real private definitions, as the existing host surface tests do.
// Compile this translation unit instead of compiling surface.c separately.
#include "../../native/surface.c"

#ifndef GM_LAYOUT_VARIANT
#error "Set GM_LAYOUT_VARIANT to the recorded host, scalar or simd build label."
#endif

/** Print compiler-observed private sizes without constructing a surface.
 * @return Zero after successful output, one on output failure, or two when the
 * required 29-counter observation has not been applied, or three when the full-domain
 * sizeof budget bound exceeds 64 MiB. No size is prescribed. */
int main(void) {
    const size_t counter_count = sizeof(statistics) / sizeof(*statistics);
    if (counter_count != 29) return 2;
    // Packed patches reserve their share of the global triangle budget. For
    // unpacked patches N_i <= (T_i+1)/2 also keeps their per-triangle cost below it.
    uint64_t triangles = GM_SURFACE_TRIANGLES, patches = 256;
    uint64_t overhead = (sizeof(SurfacePatch) + sizeof(SurfacePatch *) + 2 * sizeof(SurfaceUpper)) * patches;
    uint64_t share = (GM_SURFACE_BYTES - overhead) / triangles;
    if (sizeof(SurfaceNode) + sizeof(uint32_t) + sizeof(double) > share) return 3;
    uint64_t bound = share * triangles + overhead;
    if (bound > GM_SURFACE_BYTES) return 3;
    int written = printf(
        "{\"format\":1,\"kind\":\"surface-private-layout\",\"variant\":\"%s\","
        "\"counterCount\":%zu,\"sizes\":{\"GmSurface\":%zu,\"SurfacePatch\":%zu,"
        "\"SurfaceNode\":%zu,\"SurfaceUpper\":%zu,\"void*\":%zu,\"BuildRecord\":%zu,\"uint32_t\":%zu,\"double\":%zu},\"candidateDomainBoundBytes\":%llu}\n",
        GM_LAYOUT_VARIANT, counter_count, sizeof(GmSurface), sizeof(SurfacePatch),
        sizeof(SurfaceNode), sizeof(SurfaceUpper), sizeof(void *), sizeof(BuildRecord),
        sizeof(uint32_t), sizeof(double), (unsigned long long)bound);
    return written < 0 ? 1 : 0;
}
