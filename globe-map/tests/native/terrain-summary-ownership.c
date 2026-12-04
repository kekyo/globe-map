#include "terrain.h"
#include "elevation-samples-internal.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Include the implementation only to inspect descriptor charge and exercise
 * otherwise unreachable reference saturation; lifetime checks use public APIs. */
#include "../../native/terrain.c"

typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation allocations[8192];
static volatile size_t live_bytes;
static volatile unsigned attempts, failures;
static volatile int fail_at = -1;
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void __real_free(void *pointer);
static void *remember(void *pointer, size_t bytes) {
    if (!pointer) return NULL;
    for (unsigned i = 0; i < 8192; ++i) if (!allocations[i].pointer) {
        allocations[i] = (Allocation){pointer, bytes}; live_bytes += bytes; return pointer;
    }
    assert(0); return NULL;
}
void *__wrap_malloc(size_t bytes) {
    if ((int)attempts++ == fail_at) { ++failures; return NULL; }
    return remember(__real_malloc(bytes), bytes);
}
void *__wrap_calloc(size_t count, size_t bytes) {
    assert(!count || bytes <= SIZE_MAX / count);
    if ((int)attempts++ == fail_at) { ++failures; return NULL; }
    return remember(__real_calloc(count, bytes), count * bytes);
}
void *__wrap_realloc(void *pointer, size_t bytes) {
    (void)pointer; (void)bytes; assert(0); return NULL;
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (unsigned i = 0; i < 8192; ++i) if (allocations[i].pointer == pointer) {
        live_bytes -= allocations[i].bytes; allocations[i] = (Allocation){0};
        __real_free(pointer); return;
    }
    assert(0);
}
static const double bounds[4] = {0, 64, 64, 0};
static void memory(unsigned owners, unsigned references, uint64_t referenced, size_t physical) {
    const double *m = gm_terrain_summary_memory();
    assert(m[0] == owners && m[1] == references && m[2] == (double)referenced && m[3] == (double)physical);
}
static void empty(void) {
    memory(0, 0, 0, 0);
    for (unsigned i = 0; i < 4; ++i) assert(gm_height_grid_memory()[i] == 0);
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
    assert(!live_bytes);
}
static GmElevationSamples *samples(unsigned width, unsigned height, unsigned kind) {
    GmElevationSamples *s = gm_elevation_samples_build(width, height); assert(s);
    for (unsigned i = 0; i < width * height; ++i)
        gm_elevation_samples_put(s, i, kind == 1 ? 42 : (i == width * height - 1 ? 1000 : 0), kind < 2 || (kind == 2 && i != width * height - 1));
    gm_elevation_samples_finish(s); return s;
}
static GmHeightGrid *shared(GmElevationSamples *s, unsigned width, unsigned height, unsigned halo) {
    return gm_height_grid_from_samples(s, width, height, GM_EQUIRECTANGULAR,
        GM_HEIGHT_CELL_CENTERS, halo, bounds);
}
static GmHeightGrid *copied(GmElevationSamples *s, unsigned width, unsigned height) {
    return gm_height_grid_create(width, height, GM_EQUIRECTANGULAR, GM_HEIGHT_CELL_CENTERS,
        0, bounds, gm_elevation_samples_values(s), gm_elevation_samples_mask(s), width * height, NULL);
}
static GmTerrainInput input(GmHeightGrid *grid, unsigned key, unsigned parent, unsigned level) {
    GmTerrainInput value = {key, parent, level, grid, {0}};
    memcpy(value.bounds, bounds, sizeof(bounds)); return value;
}
static void construction(void) {
    const unsigned dimensions[][4] = {{64,64,0,0}, {1,4097,0,7240}, {65,65,0,520}, {1024,1024,2,61000}, {1,1048576,0,1835024}};
    gm_terrain_summary_observe(1);
    for (unsigned i = 0; i < 5; ++i) {
        unsigned w=dimensions[i][0], h=dimensions[i][1], halo=dimensions[i][2], bytes=dimensions[i][3];
        GmElevationSamples *s;
        if (halo) {
            s=gm_elevation_samples_build_grid(w,h,halo); assert(s);
            for (unsigned j=0;j<s->count;++j) gm_elevation_samples_put(s,j,j==s->count-1?1000:0,1);
            gm_elevation_samples_finish(s);
        } else s=samples(w,h,0);
        double before[7]; memcpy(before,gm_terrain_summary_observe(-1),sizeof(before));
        size_t prior=live_bytes; GmHeightGrid *g=shared(s,w,h,halo); assert(g);
        memory(!!bytes,!!bytes,bytes,bytes);
        assert(live_bytes-prior == sizeof(GmHeightGrid)+bytes);
        assert(g->allocated_bytes == sizeof(GmHeightGrid)+(size_t)g->count*5+bytes);
        const double *work=gm_terrain_summary_observe(-1);
        assert(work[0]-before[0] == (bytes ? g->count : 0));
        assert(work[1]-before[1] == !!bytes && work[4]-before[4] == !!bytes && work[5]-before[5] == !!bytes);
        GmTerrain *t=gm_terrain_create(); assert(t && gm_terrain_replace(t,g));
        assert(gm_terrain_info(t)[5] == sizeof(TerrainEntry)+g->allocated_bytes);
        assert(gm_terrain_sample(t,0,64).height == 0 && gm_terrain_sample(t,64,0).height == (halo ? 0 : 1000));
        gm_elevation_samples_release(s); gm_terrain_destroy(t); empty();
    }
    for (unsigned kind=1;kind<=3;++kind) {
        GmElevationSamples *s=samples(65,65,kind); GmHeightGrid *g=shared(s,65,65,0); assert(g);
        memory(kind>=2,kind>=2,kind>=2?520:0,kind>=2?520:0);
        gm_height_grid_destroy(g); gm_elevation_samples_release(s); empty();
    }
    GmElevationSamples *s=samples(65,65,0); GmHeightGrid *g=copied(s,65,65); assert(g);
    memory(1,1,520,520);
    assert(gm_height_grid_memory()[2]==4225*5 && gm_height_grid_memory()[3]==0);
    gm_elevation_samples_release(s);
    GmTerrain *t=gm_terrain_create(); assert(t && gm_terrain_replace(t,g));
    assert(gm_terrain_sample(t,64,0).height==1000); gm_terrain_destroy(t); empty();
}
static void leases(void) {
    for (unsigned order=0;order<3;++order) {
        GmElevationSamples *s=samples(65,65,0); GmHeightGrid *g[3]; g[0]=shared(s,65,65,0); assert(g[0]);
        gm_terrain_summary_observe(1);
        double work[7]; memcpy(work,gm_terrain_summary_observe(-1),sizeof(work));
        g[1]=gm_height_grid_clone_shared(g[0]); assert(g[1]);
        g[2]=shared(s,65,65,0); assert(g[2]);
        memory(2,3,1560,1040);
        assert(gm_terrain_summary_observe(-1)[0]-work[0] == 4225);
        assert(gm_terrain_summary_observe(-1)[1]-work[1] == 1);
        gm_elevation_samples_release(s);
        for (unsigned j=0;j<3;++j) {
            unsigned k=(j+order)%3; GmTerrain *t=gm_terrain_create(); assert(t && gm_terrain_replace(t,g[k]));
            assert(gm_terrain_sample(t,64,0).height==1000); gm_terrain_destroy(t);
        }
        empty();
    }
    GmElevationSamples *s=samples(1,1048576,0); GmHeightGrid *g=shared(s,1,1048576,0); assert(g);
    GmHeightGrid *clones[2400]; gm_terrain_summary_observe(1);
    double work[7]; memcpy(work,gm_terrain_summary_observe(-1),sizeof(work));
    for (unsigned i=0;i<2400;++i) { clones[i]=gm_height_grid_clone_shared(g); assert(clones[i]); }
    memory(1,2401,UINT64_C(1835024)*2401,1835024);
    assert(gm_terrain_summary_observe(-1)[0]==work[0] && gm_terrain_summary_observe(-1)[1]==work[1]);
    gm_height_grid_destroy(g); gm_elevation_samples_release(s);
    for (unsigned i=0;i<2400;++i) gm_height_grid_destroy(clones[i]);
    empty();
}
static void failure(void) {
    GmElevationSamples *s=samples(65,65,0); size_t stable=live_bytes;
    gm_terrain_summary_observe(1);
    for (unsigned site=0;site<4;++site) {
        fail_at=(int)attempts+(int)site; unsigned old_failures=failures;
        GmHeightGrid *g=copied(s,65,65); fail_at=-1;
        assert(!g && failures==old_failures+1 && live_bytes==stable); memory(0,0,0,0);
    }
    for (unsigned site=0;site<2;++site) {
        fail_at=(int)attempts+(int)site;
        GmHeightGrid *g=shared(s,65,65,0); fail_at=-1;
        assert(!g && s->references==1 && live_bytes==stable); memory(0,0,0,0);
    }
    GmHeightGrid *g=shared(s,65,65,0); assert(g); stable=live_bytes;
    double before[7]; memcpy(before,gm_terrain_summary_observe(-1),sizeof(before));
    fail_at=(int)attempts; assert(!gm_height_grid_clone_shared(g)); fail_at=-1;
    assert(live_bytes==stable && s->references==2); memory(1,1,520,520);
    assert(!memcmp(before,gm_terrain_summary_observe(-1),sizeof(before)));
    /* The first uint32 of the sole 520-byte allocation is the summary lease
     * count. Saturation must be rejected before touching Samples or allocating. */
    uint32_t *lease=NULL;
    for (unsigned i=0;i<8192;++i) if (allocations[i].bytes==520) { assert(!lease); lease=allocations[i].pointer; }
    assert(lease && *lease==1); *lease=UINT32_MAX;
    unsigned n=attempts; assert(!gm_height_grid_clone_shared(g)); assert(attempts==n && s->references==2); *lease=1;
    gm_height_grid_destroy(g); gm_elevation_samples_release(s); empty();
}
static void observation(void) {
    GmElevationSamples *s=samples(65,65,0);
    double initial[7]; memcpy(initial,gm_terrain_summary_observe(-1),sizeof(initial));
    GmHeightGrid *a=shared(s,65,65,0); assert(a); memory(1,1,520,520);
    assert(!memcmp(initial,gm_terrain_summary_observe(-1),sizeof(initial)));
    gm_terrain_summary_observe(1); assert(gm_terrain_summary_memory()[4]==520);
    GmHeightGrid *b=shared(s,65,65,0); assert(b); assert(gm_terrain_summary_memory()[4]==1040);
    gm_terrain_summary_observe(0);
    double work[7]; memcpy(work,gm_terrain_summary_observe(-1),sizeof(work));
    GmHeightGrid *c=shared(s,65,65,0); assert(c); memory(3,3,1560,1560); assert(gm_terrain_summary_memory()[4]==1040);
    gm_terrain_summary_reset_peaks(); assert(gm_terrain_summary_memory()[4]==1560);
    gm_height_grid_destroy(c); gm_terrain_summary_observe(1); assert(gm_terrain_summary_memory()[4]==1040);
    gm_height_grid_destroy(b); gm_terrain_summary_observe(1); assert(gm_terrain_summary_memory()[4]==1040);
    assert(gm_terrain_summary_observe(-1)[6]==work[6]+1);
    gm_terrain_summary_reset_peaks(); assert(gm_terrain_summary_memory()[4]==520);
    gm_height_grid_destroy(a); gm_elevation_samples_release(s); empty(); assert(gm_terrain_summary_memory()[4]==520);
}
static void previous(void) {
    GmElevationSamples *s=samples(65,65,0); GmHeightGrid *a=shared(s,65,65,0), *b=gm_height_grid_clone_shared(a); assert(a && b);
    GmTerrain *t=gm_terrain_create(); assert(t && gm_terrain_replace(t,a));
    GmTerrainInput candidate=input(b,1,0,0); assert(gm_terrain_replace_entries(t,&candidate,1,1,0,1000));
    memory(1,2,1040,520); assert(gm_terrain_info(t)[7]==1);
    candidate.grid=NULL; assert(gm_terrain_replace_entries(t,&candidate,1,1,0,1000));
    memory(1,1,520,520); assert(gm_terrain_sample(t,64,0).height==1000);
    gm_elevation_samples_release(s); gm_terrain_destroy(t); empty();
}
static void admission(void) {
    GmElevationSamples *s=samples(1,1048576,0); GmHeightGrid *g=shared(s,1,1048576,0); assert(g);
    GmTerrainInput candidates[10];
    for(unsigned i=0;i<10;++i) { GmHeightGrid *c=gm_height_grid_clone_shared(g); assert(c); candidates[i]=input(c,i+1,i,i); }
    GmTerrain *t=gm_terrain_create(); assert(t);
    assert(!gm_terrain_replace_entries(t,candidates,10,0,0,1000));
    memory(1,11,UINT64_C(1835024)*11,1835024);
    assert(gm_terrain_info(t)[0]==0 && gm_terrain_info(t)[6]==0);
    for(unsigned i=0;i<10;++i) assert(!candidates[i].grid->owner);
    assert(gm_terrain_replace_entries(t,candidates,9,0,0,1000));
    assert(gm_terrain_info(t)[5]==9*(sizeof(TerrainEntry)+g->allocated_bytes));
    GmHeightGrid *last=candidates[9].grid;
    GmTerrainInput next[9];
    for(unsigned i=0;i<9;++i) { GmHeightGrid *c=gm_height_grid_clone_shared(g); assert(c); next[i]=input(c,i+1,i,i); }
    double saved[10]; memcpy(saved,gm_terrain_info(t),sizeof(saved));
    assert(!gm_terrain_replace_entries(t,next,9,1,0,1000));
    assert(!memcmp(saved,gm_terrain_info(t),sizeof(saved)) && gm_terrain_sample(t,64,0).height==1000);
    assert(gm_terrain_replace_entries(t,next,9,0,0,1000));
    gm_height_grid_destroy(last); gm_height_grid_destroy(g); gm_elevation_samples_release(s); gm_terrain_destroy(t); empty();
}
int main(int argc,char **argv) {
    assert(argc==2);
    if(!strcmp(argv[1],"construction")) construction();
    else if(!strcmp(argv[1],"leases")) leases();
    else if(!strcmp(argv[1],"failure")) failure();
    else if(!strcmp(argv[1],"observation")) observation();
    else if(!strcmp(argv[1],"previous")) previous();
    else if(!strcmp(argv[1],"admission")) admission();
    else assert(0);
    empty();
    printf("{\"scenario\":\"%s\",\"liveBytes\":%zu,\"allocationAttempts\":%u,\"injectedFailures\":%u}\n",argv[1],live_bytes,attempts,failures);
}
