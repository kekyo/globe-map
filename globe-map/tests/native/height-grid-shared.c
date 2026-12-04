#include "terrain.h"
#include "elevation-samples-internal.h"
#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { void *pointer; size_t bytes; } Tracked;
static Tracked tracked[1024];
/* Linker wrapping changes these outside the compiler's malloc side-effect model. */
static volatile size_t live_bytes;
static volatile int attempts, fail_at = -1, failures;
static unsigned fault_sites[4];
static int audit_allocations;
static size_t audit_other_bytes;
static unsigned audited_allocations;
static void audit_allocating(void);
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void __real_free(void *pointer);
static void *remember(void *pointer, size_t bytes) {
    if (!pointer) return NULL;
    for (unsigned i = 0; i < 1024; ++i) if (!tracked[i].pointer) {
        tracked[i] = (Tracked){pointer, bytes}; live_bytes += bytes; return pointer;
    }
    assert(0); return NULL;
}
void *__wrap_malloc(size_t bytes) {
    audit_allocating();
    if (attempts++ == fail_at) { ++failures; return NULL; }
    return remember(__real_malloc(bytes), bytes);
}
void *__wrap_calloc(size_t count, size_t bytes) {
    audit_allocating();
    assert(!count || bytes <= SIZE_MAX / count);
    if (attempts++ == fail_at) { ++failures; return NULL; }
    return remember(__real_calloc(count, bytes), count * bytes);
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (unsigned i = 0; i < 1024; ++i) if (tracked[i].pointer == pointer) {
        live_bytes -= tracked[i].bytes; tracked[i] = (Tracked){0};
        __real_free(pointer); return;
    }
    assert(0);
}

static const void *watched_values[2], *watched_masks[2];
static volatile unsigned value_comparisons, mask_comparisons;
static volatile size_t value_requested_bytes, mask_requested_bytes;
static unsigned zero_comparison_checks;
/* Count only terrain's requests for these payloads, not metadata comparisons.
   Requested lengths do not measure libc's actual reads or CPU work. */
static int payload_memcmp(const void *a, const void *b, size_t bytes) {
    for (unsigned i=0;i<2;++i) {
        if (watched_values[i] && (a==watched_values[i] || b==watched_values[i])) {
            ++value_comparisons; value_requested_bytes+=bytes; break;
        }
    }
    for (unsigned i=0;i<2;++i) {
        if (watched_masks[i] && (a==watched_masks[i] || b==watched_masks[i])) {
            ++mask_comparisons; mask_requested_bytes+=bytes; break;
        }
    }
    return memcmp(a,b,bytes);
}

/* Inspect immutable bits and capacity arithmetic. The terrain wire contains
   Wasm32 pointers, so host setup first registers a public missing entry and
   then attaches its real 64-bit pointer, as in geometry/composition fixtures. */
#define memcmp payload_memcmp
#include "../../native/terrain.c"
#undef memcmp

static void watch_payloads(const GmHeightGrid *a, const GmHeightGrid *b) {
    watched_values[0]=a ? a->values : NULL; watched_values[1]=b ? b->values : NULL;
    watched_masks[0]=a ? a->mask : NULL; watched_masks[1]=b ? b->mask : NULL;
    value_comparisons=mask_comparisons=0; value_requested_bytes=mask_requested_bytes=0;
}
static void no_payload_comparison(void) {
    assert(!value_comparisons && !mask_comparisons && !value_requested_bytes && !mask_requested_bytes);
    ++zero_comparison_checks;
}

static const double bounds[4] = {0, 2, 2, 0};
static const float values[4] = {42, 42, 42, 42};
static const uint8_t mask[4] = {1, 1, 1, 1};
static GmElevationSamples *samples(uint32_t width, uint32_t height,
    const float *v, const uint8_t *m) {
    GmElevationSamples *s = gm_elevation_samples_build(width, height); assert(s);
    for (uint32_t i = 0; i < width * height; ++i) gm_elevation_samples_put(s, i, v[i], m[i]);
    gm_elevation_samples_finish(s); return s;
}
static GmHeightGrid *shared(GmElevationSamples *s) {
    return gm_height_grid_from_samples(s, 2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0, bounds);
}
static GmHeightGrid *copied(void) {
    return gm_height_grid_create(2, 2, GM_EQUIRECTANGULAR, GM_HEIGHT_NODES, 0,
        bounds, values, mask, 4, NULL);
}
static void accounting(size_t other_bytes) {
    const double *g = gm_height_grid_memory(), *s = gm_elevation_memory();
    assert(g[1] == g[0] * sizeof(GmHeightGrid));
    assert(g[1] + g[2] + s[6] + other_bytes == (double)live_bytes);
}
static void audit_allocating(void) {
    if (audit_allocations) { accounting(audit_other_bytes); ++audited_allocations; }
}
static void zero(void) {
    accounting(0); assert(!live_bytes);
    for (unsigned i = 0; i < 4; ++i) assert(gm_height_grid_memory()[i] == 0);
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
}
static GmTerrain *attach(GmHeightGrid *g) {
    GmTerrain *t = gm_terrain_create(); assert(t);
    const uint32_t record[4] = {1, 0, 0, 0};
    assert(gm_terrain_replace_set(t, record, g->bounds, 1, 0, g->minimum, g->maximum));
    t->entries[0].current = g; g->owner = t;
    t->info[2] = g->minimum; t->info[3] = g->maximum; t->info[4] = g->valid_count;
    t->info[5] += g->allocated_bytes; return t;
}
static void legacy(void) {
    float v[4] = {-0.0f, 0.0f, NAN, -INFINITY}, saved[4];
    uint8_t m[4] = {1, 1, 0, 0}; memcpy(saved, v, sizeof(v));
    GmHeightGrid *g = gm_height_grid_create(2, 2, GM_EQUIRECTANGULAR,
        GM_HEIGHT_NODES, 0, bounds, v, m, 4, NULL); assert(g);
    assert(g->values != v && g->mask != m && !memcmp(g->values, saved, sizeof(v)));
    memset(v, 0, sizeof(v)); memset(m, 0, sizeof(m));
    assert(!memcmp(g->values, saved, sizeof(v)) && g->mask[0] == 1);
    assert(signbit(g->values[0]) && !signbit(g->values[1]) && isnan(g->values[2]));
    int n = attempts; assert(!gm_height_grid_clone_shared(g)); assert(n == attempts);
    assert(gm_height_grid_memory()[2] == 20 && gm_height_grid_memory()[3] == 0);
    accounting(0); gm_height_grid_destroy(g); gm_height_grid_destroy(NULL); zero();
}
static void share(void) {
    const float v[4] = {-0.0f, 12, 9, 42}; const uint8_t m[4] = {1, 1, 0, 1};
    GmElevationSamples *s = samples(2, 2, v, m); int n = attempts;
    GmHeightGrid *g = shared(s); assert(g && attempts == n + 1);
    assert(g->values == gm_elevation_samples_values(s) && g->mask == gm_elevation_samples_mask(s));
    assert(gm_elevation_samples_info(s)[7] == 2 && gm_height_grid_memory()[3] == 20);
    assert(signbit(g->values[0]) && g->values[2] == 0 && !signbit(g->values[2]));
    gm_elevation_samples_release(s); assert(g->values[3] == 42);
    assert(gm_elevation_memory()[1] == 1 && gm_elevation_memory()[2] == 1);
    accounting(0); gm_height_grid_destroy(g); zero();
}
static void validation(void) {
    assert(!shared(NULL) && !gm_height_grid_clone_shared(NULL));
    GmElevationSamples *s = gm_elevation_samples_build(2, 2); assert(s);
    assert(!shared(s));
    for (uint32_t i = 0; i < 4; ++i) gm_elevation_samples_put(s, i, values[i], 1);
    gm_elevation_samples_finish(s);
    struct { uint32_t width, height, scheme, location, halo; const double *bounds; } bad[] = {
        {0,2,1,0,0,bounds},{1,2,1,0,0,bounds},{2,0,1,0,0,bounds},
        {2,2,2,0,0,bounds},{2,2,1,2,0,bounds},{2,2,1,0,3,bounds},
        {2,2,1,0,1,bounds},{2,2,1,0,0,NULL},{UINT32_MAX,2,1,0,2,bounds},
        {2,2,1,0,0,(double[]){0,NAN,2,0}},
        {2,2,1,0,0,(double[]){-181,2,2,0}},
        {2,2,1,0,0,(double[]){0,2,361,0}},
        {2,2,1,0,0,(double[]){0,2,0,0}},
        {2,2,1,0,0,(double[]){0,2,2,2}},
        {2,2,0,0,0,(double[]){0,90,2,0}},
        {2,2,1,0,0,(double[]){0,2,0x1p-1074,0}}
    };
    size_t before = live_bytes; int n = attempts;
    for (unsigned i = 0; i < sizeof(bad)/sizeof(*bad); ++i)
        assert(!gm_height_grid_from_samples(s,bad[i].width,bad[i].height,
            (GmTilingScheme)bad[i].scheme,(GmHeightLocation)bad[i].location,bad[i].halo,bad[i].bounds));
    assert(n == attempts && before == live_bytes && s->references == 1);
    gm_elevation_samples_release(s);
    s = samples(1, 4, values, mask);
    assert(!shared(s)); gm_elevation_samples_release(s);
    /* Deliberately malformed unpublished samples test complete drawing preflight. */
    const float invalid[] = {NAN, INFINITY, -6378137.0f, FLT_MAX};
    for (unsigned i = 0; i < sizeof(invalid)/sizeof(*invalid); ++i) {
        float v[4] = {invalid[i],0,0,0}; s = samples(2,2,v,mask);
        assert(!shared(s) && s->references == 1); gm_elevation_samples_release(s);
    }
    float huge[4] = {0,FLT_MAX/4,0,0}; s = samples(2,2,huge,mask);
    assert(!gm_height_grid_from_samples(s,2,2,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,0,
        (double[]){0,2,1e-280,0})); gm_elevation_samples_release(s);
    s = samples(2,2,values,mask); s->mask[0] = 2;
    assert(!shared(s)); s->mask[0] = 1; gm_elevation_samples_release(s);
    const float one[] = {42}; const uint8_t valid[] = {1}; s = samples(1,1,one,valid);
    GmHeightGrid *g = gm_height_grid_from_samples(s,1,1,GM_EQUIRECTANGULAR,
        GM_HEIGHT_CELL_CENTERS,0,bounds); assert(g); gm_height_grid_destroy(g); gm_elevation_samples_release(s);
    float halo_values[25]; uint8_t halo_mask[25];
    for (unsigned i=0;i<25;++i) { halo_values[i]=(float)i; halo_mask[i]=1; }
    s=samples(5,5,halo_values,halo_mask);
    g=gm_height_grid_from_samples(s,1,1,GM_EQUIRECTANGULAR,GM_HEIGHT_CELL_CENTERS,2,bounds);
    assert(g && g->stride==5 && g->rows==5); gm_height_grid_destroy(g); gm_elevation_samples_release(s); zero();
}
static void clone(void) {
    const float varying[16] = {0,10,30,80, 20,50,90,140, 60,100,160,230, 120,180,250,330};
    const uint8_t valid[16] = {1,1,1,1, 1,1,1,1, 1,1,1,1, 1,1,1,1};
    const double region[4] = {170,60,190,40};
    GmElevationSamples *s = samples(4,4,varying,valid);
    GmHeightGrid *a = gm_height_grid_from_samples(s,2,2,GM_WEB_MERCATOR,GM_HEIGHT_NODES,1,region);
    assert(a && a->longitude_slope>0 && a->latitude_slope>0);
    int n = attempts; GmHeightGrid *b = gm_height_grid_clone_shared(a); assert(b && n + 1 == attempts);
    assert(a != b && a->values == b->values && a->mask == b->mask && b->owner == NULL && b->references == 1);
    assert(a->width==b->width && a->height==b->height && a->stride==b->stride && a->rows==b->rows);
    assert(a->count==b->count && a->halo==b->halo && a->scheme==b->scheme && a->location==b->location);
    assert(!memcmp(a->bounds,b->bounds,sizeof(a->bounds)) && a->north_axis==b->north_axis && a->south_axis==b->south_axis);
    assert(a->minimum==b->minimum && a->maximum==b->maximum && a->longitude_slope==b->longitude_slope);
    assert(a->latitude_slope==b->latitude_slope && a->missing==b->missing && a->valid_count==b->valid_count);
    assert(a->allocated_bytes==b->allocated_bytes && s->references == 3);
    accounting(0);
    GmTerrain *first=attach(a), *second=attach(b);
    const double locations[][2] = {{170,60},{180,50},{-175,45},{190,40},{195,45}};
    GmTerrainSample expected[5];
    for(unsigned i=0;i<5;++i) {
        expected[i]=gm_terrain_sample(first,locations[i][0],locations[i][1]);
        GmTerrainSample actual=gm_terrain_sample(second,locations[i][0],locations[i][1]);
        assert(actual.height==expected[i].height && actual.status==expected[i].status);
        assert(actual.longitude_gradient==expected[i].longitude_gradient && actual.latitude_gradient==expected[i].latitude_gradient);
        if(i<4) assert(actual.status==GM_HEIGHT_VALID && actual.longitude_gradient!=0 && actual.latitude_gradient!=0);
        else assert(actual.status==GM_HEIGHT_OUTSIDE);
    }
    assert(expected[0].height!=expected[1].height && expected[1].height!=expected[3].height);
    gm_terrain_destroy(first); gm_elevation_samples_release(s);
    for(unsigned i=0;i<5;++i) {
        GmTerrainSample actual=gm_terrain_sample(second,locations[i][0],locations[i][1]);
        assert(actual.height==expected[i].height && actual.status==expected[i].status);
        assert(actual.longitude_gradient==expected[i].longitude_gradient && actual.latitude_gradient==expected[i].latitude_gradient);
    }
    accounting(sizeof(GmTerrain)+sizeof(TerrainEntry)); gm_terrain_destroy(second); zero();
}
static void terrain(void) {
    GmElevationSamples *s=samples(2,2,values,mask); GmHeightGrid *a=shared(s); assert(a);
    GmTerrain *first=attach(a); GmHeightGrid *b=gm_height_grid_clone_shared(a); assert(b);
    GmTerrain *second=attach(b); gm_elevation_samples_release(s);
    assert(gm_elevation_memory()[1]==1 && gm_elevation_memory()[2]==2);
    gm_height_grid_destroy(a); assert(gm_terrain_sample(first,1,1).height==42);
    gm_terrain_destroy(first); assert(gm_terrain_sample(second,1,1).height==42);
    assert(gm_elevation_memory()[2]==1); gm_terrain_destroy(second); zero();
}
static void previous(void) {
    GmElevationSamples *s=samples(2,2,values,mask); GmHeightGrid *g=shared(s); assert(g);
    GmTerrain *t=attach(g); gm_elevation_samples_release(s);
    uint32_t record[4]={1,0,0,0}; int n=attempts;
    assert(gm_terrain_replace_set(t,record,bounds,1,1,42,42)); assert(attempts==n+1);
    assert(t->entries[0].previous==g && g->references==1 && gm_elevation_memory()[2]==1);
    GmTerrainSample value=gm_terrain_sample(t,1,1); assert(value.height==42 && value.status==GM_HEIGHT_PREVIOUS);
    double old[10]; memcpy(old,t->info,sizeof(old)); size_t before=live_bytes;
    assert(!gm_terrain_replace_set(t,record,(double[]){0,3,2,0},1,1,42,42));
    assert(before==live_bytes && !memcmp(old,t->info,sizeof(old)) && gm_elevation_memory()[2]==1);
    assert(gm_terrain_replace_set(t,record,bounds,1,1,42,42));
    assert(t->entries[0].previous==g && g->references==1 && gm_elevation_memory()[2]==1);
    gm_terrain_clear(t); assert(gm_elevation_memory()[1]==0 && gm_height_grid_memory()[0]==0);
    gm_terrain_destroy(t); zero();
}
static void limits(void) {
    GmElevationSamples *s=samples(2,2,values,mask); GmHeightGrid *g=shared(s); assert(g);
    assert(g->allocated_bytes==sizeof(GmHeightGrid)+20);
    s->references=UINT32_MAX;
    assert(!shared(s) && !gm_height_grid_clone_shared(g));
    s->references=2; s->info[7]=2; accounting(0);
    GmTerrain *t=attach(g); uint32_t record[4]={1,0,0,0};
    size_t charge=g->allocated_bytes;
    /* Only the accounting field is expanded; no host pointer enters Wasm32 wire. */
    g->allocated_bytes=GM_TERRAIN_MAX_BYTES-sizeof(TerrainEntry);
    assert(gm_terrain_replace_set(t,record,bounds,1,1,42,42));
    assert(t->info[5]==GM_TERRAIN_MAX_BYTES);
    double old[10]; memcpy(old,t->info,sizeof(old)); ++g->allocated_bytes;
    assert(!gm_terrain_replace_set(t,record,bounds,1,1,42,42));
    assert(!memcmp(old,t->info,sizeof(old)) && gm_terrain_sample(t,1,1).height==42);
    g->allocated_bytes=charge; assert(gm_terrain_replace_set(t,record,bounds,1,1,42,42));
    gm_terrain_destroy(t); gm_elevation_samples_release(s); zero();
}
static void allocation(void) {
    GmElevationSamples *s=samples(2,2,values,mask); GmHeightGrid *base=shared(s); assert(base);
    GmTerrain *scene=attach(base); uint32_t record[4]={1,0,0,0};
    audit_other_bytes=sizeof(GmTerrain)+sizeof(TerrainEntry);
    const unsigned sites[]={3,1,1,1};
    for(unsigned path=0;path<4;++path) for(unsigned site=0;site<sites[path];++site) {
        size_t before=live_bytes; double old[10]; memcpy(old,scene->info,sizeof(old));
        uint32_t refs=s->references; int refused=failures; fail_at=attempts+(int)site;
        GmHeightGrid *candidate=NULL; int accepted=0; audit_allocations=1;
        if(path==0) candidate=copied();
        else if(path==1) candidate=shared(s);
        else if(path==2) candidate=gm_height_grid_clone_shared(base);
        else accepted=gm_terrain_replace_set(scene,record,bounds,1,1,42,42);
        audit_allocations=0; fail_at=-1; assert(!candidate && !accepted && failures==refused+1);
        assert(live_bytes==before && s->references==refs && !memcmp(old,scene->info,sizeof(old)));
        assert(gm_terrain_sample(scene,1,1).height==42); ++fault_sites[path];
        if(path==0) candidate=copied();
        else if(path==1) candidate=shared(s);
        else if(path==2) candidate=gm_height_grid_clone_shared(base);
        else assert(gm_terrain_replace_set(scene,record,bounds,1,1,42,42));
        if(path<3) { assert(candidate); gm_height_grid_destroy(candidate); }
        assert(live_bytes==before && s->references==refs);
    }
    assert(failures==6 && audited_allocations>=6);
    gm_terrain_destroy(scene); gm_elevation_samples_release(s); zero();
}
static void observe_accounting(void) {
    gm_elevation_observe(0); double work[8]; memcpy(work,gm_elevation_observe(-1),sizeof(work));
    GmElevationSamples *s=samples(2,2,values,mask); GmHeightGrid *a=shared(s),*b=copied(); assert(a&&b);
    GmHeightGrid *c=gm_height_grid_clone_shared(a); assert(c); accounting(0);
    const double *m=gm_height_grid_memory();
    assert(m[0]==3 && m[1]==3*sizeof(GmHeightGrid) && m[2]==20 && m[3]==40);
    assert(gm_elevation_memory()[1]==1 && gm_elevation_memory()[2]==3);
    assert(!memcmp(work,gm_elevation_observe(-1),sizeof(work)));
    int n=attempts; gm_elevation_observe(1); memcpy(work,gm_elevation_observe(-1),sizeof(work));
    for(unsigned i=0;i<10;++i) assert(gm_height_grid_memory()[0]==3);
    assert(n==attempts && !memcmp(work,gm_elevation_observe(-1),sizeof(work)));
    gm_elevation_samples_release(s); accounting(0);
    gm_height_grid_destroy(a); accounting(0); gm_height_grid_destroy(b); accounting(0);
    gm_height_grid_destroy(c); assert(gm_elevation_observe(-1)[7]==work[7]+3); zero();
}
static void shared_comparison(void) {
    unsigned unexpected=0;
    for (unsigned enabled=0;enabled<2;++enabled) for (unsigned partial=0;partial<2;++partial) {
        const uint8_t validity[4]={1,1,partial ? 0 : 1,1};
        gm_terrain_observe((int)enabled); gm_elevation_observe((int)enabled);
        GmElevationSamples *s=samples(2,2,values,validity);
        GmHeightGrid *a=shared(s), *b=partial ? gm_height_grid_clone_shared(a) : shared(s);
        assert(a && b && a!=b && a->samples==b->samples);
        double grid_memory[4], sample_memory[7];
        memcpy(grid_memory,gm_height_grid_memory(),sizeof(grid_memory));
        memcpy(sample_memory,gm_elevation_memory(),sizeof(sample_memory));
        int before_attempts=attempts; size_t before_bytes=live_bytes; uint32_t refs=s->references;
        watch_payloads(a,b);
        assert(same_grid(a,b) && same_grid_status(a,b));
        if (value_comparisons || mask_comparisons) {
            fprintf(stderr,"shared comparison: observation=%u partial=%u valueCalls=%u maskCalls=%u valueRequestedBytes=%zu maskRequestedBytes=%zu\n",
                enabled,partial,(unsigned)value_comparisons,(unsigned)mask_comparisons,
                (size_t)value_requested_bytes,(size_t)mask_requested_bytes);
            ++unexpected;
        } else no_payload_comparison();
        assert(attempts==before_attempts && live_bytes==before_bytes && s->references==refs);
        assert(!memcmp(grid_memory,gm_height_grid_memory(),sizeof(grid_memory)));
        assert(!memcmp(sample_memory,gm_elevation_memory(),sizeof(sample_memory)));
        watch_payloads(NULL,NULL);
        gm_height_grid_destroy(a); gm_height_grid_destroy(b); gm_elevation_samples_release(s); zero();
    }
    assert(!unexpected && zero_comparison_checks==4);
}
static void comparison_boundaries(void) {
    float v[16]; uint8_t m[16];
    for (unsigned i=0;i<16;++i) { v[i]=(float)i; m[i]=i!=0; }
    GmElevationSamples *s=samples(4,4,v,m);
    GmHeightGrid *a=gm_height_grid_from_samples(s,4,4,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,0,bounds); assert(a);
    struct { uint32_t width,height,halo; GmTilingScheme scheme; GmHeightLocation location; double region[4]; } changes[]={
        {2,2,1,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,{0,2,2,0}},
        {4,4,0,GM_WEB_MERCATOR,GM_HEIGHT_NODES,{0,2,2,0}},
        {4,4,0,GM_EQUIRECTANGULAR,GM_HEIGHT_CELL_CENTERS,{0,2,2,0}},
        {4,4,0,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,{0,3,2,0}},
        {4,4,0,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,{-0.0,2,2,0}}
    };
    for (unsigned i=0;i<sizeof(changes)/sizeof(*changes);++i) {
        GmHeightGrid *b=gm_height_grid_from_samples(s,changes[i].width,changes[i].height,
            changes[i].scheme,changes[i].location,changes[i].halo,changes[i].region); assert(b);
        watch_payloads(a,b); assert(!same_grid(a,b) && !same_grid_status(a,b)); no_payload_comparison();
        watch_payloads(NULL,NULL); gm_height_grid_destroy(b);
    }
    gm_height_grid_destroy(a); gm_elevation_samples_release(s); zero();

    /* Fully valid status ignores resolution/projection, as before this optimization. */
    s=samples(2,2,values,mask); a=shared(s);
    GmHeightGrid *b=gm_height_grid_from_samples(s,2,2,GM_WEB_MERCATOR,GM_HEIGHT_NODES,0,bounds); assert(a&&b);
    watch_payloads(a,b); assert(!same_grid(a,b) && same_grid_status(a,b)); no_payload_comparison();
    watch_payloads(NULL,NULL); gm_height_grid_destroy(a); gm_height_grid_destroy(b); gm_elevation_samples_release(s); zero();

    const uint8_t partial[4]={1,1,0,1};
    s=samples(2,2,values,partial); a=shared(s); assert(a);
    for (unsigned change=0;change<3;++change) {
        float next[4]={42,42,42,42}; uint8_t valid[4]={1,1,0,1};
        if (change==1) next[0]=43;
        if (change==2) valid[2]=1;
        GmElevationSamples *other=samples(2,2,next,valid); b=shared(other); assert(b && b->samples!=a->samples);
        watch_payloads(a,b); assert(same_grid(a,b)==(change==0));
        assert(same_grid_status(a,b)==(change!=2));
        assert(mask_comparisons==2 && mask_requested_bytes==8);
        assert(value_comparisons==(change==2 ? 0u : 1u));
        assert(value_requested_bytes==(change==2 ? 0u : 16u));
        watch_payloads(NULL,NULL); gm_height_grid_destroy(b); gm_elevation_samples_release(other);
    }
    gm_height_grid_destroy(a); gm_elevation_samples_release(s); zero();

    uint32_t nan_bits[2]={0x7fc00001,0x7fc00002}; float nan_values[2]; memcpy(nan_values,nan_bits,sizeof(nan_values));
    const float legacy_a[4]={-0.0f,0.0f,nan_values[0],INFINITY};
    const float legacy_b[4]={0.0f,-0.0f,nan_values[1],-INFINITY};
    const uint8_t legacy_mask[4]={1,1,0,0};
    a=gm_height_grid_create(2,2,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,0,bounds,legacy_a,legacy_mask,4, NULL);
    b=gm_height_grid_create(2,2,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,0,bounds,legacy_b,legacy_mask,4, NULL); assert(a&&b);
    watch_payloads(a,b); assert(!a->samples && !b->samples && same_grid(a,b) && same_grid_status(a,b));
    assert(mask_comparisons==2 && value_comparisons==1 && value_requested_bytes==16);
    watch_payloads(NULL,NULL); gm_height_grid_destroy(b);
    const float changed[4]={1,-0.0f,nan_values[1],-INFINITY};
    b=gm_height_grid_create(2,2,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,0,bounds,changed,legacy_mask,4, NULL); assert(b);
    assert(!same_grid(a,b) && same_grid_status(a,b));
    gm_height_grid_destroy(a); gm_height_grid_destroy(b); zero();
}
static void comparison_provenance(void) {
    const uint8_t partial[4]={1,1,0,1}, missing[4]={0,0,0,0};
    GmElevationSamples *s=samples(2,2,values,partial), *empty=samples(2,2,values,missing);
    GmHeightGrid *a=shared(s), *b=gm_height_grid_clone_shared(a), *none=shared(empty); assert(a&&b&&none);
    TerrainEntry old={0}, next={0}; memcpy(old.bounds,bounds,sizeof(bounds)); memcpy(next.bounds,bounds,sizeof(bounds));
    old.current=a; next.current=b;
    watch_payloads(a,b); assert(same_geometry(&old,&next) && same_status(&old,&next)); no_payload_comparison();
    next.current=NULL; next.previous=b;
    assert(same_geometry(&old,&next) && !same_status(&old,&next)); no_payload_comparison();
    old.current=none; old.previous=a;
    assert(same_geometry(&old,&next) && same_status(&old,&next)); no_payload_comparison();
    next.parent=1; assert(!same_geometry(&old,&next) && !same_status(&old,&next)); next.parent=0;
    next.level=1; assert(!same_geometry(&old,&next) && !same_status(&old,&next));
    watch_payloads(NULL,NULL); gm_height_grid_destroy(a); gm_height_grid_destroy(b); gm_height_grid_destroy(none);
    gm_elevation_samples_release(s); gm_elevation_samples_release(empty); zero();

    /* Public replacement moves the same descriptor into previous without a new sample retain. */
    s=samples(2,2,values,mask); a=shared(s); assert(a); GmTerrain *t=attach(a);
    const uint32_t record[4]={1,0,0,0}; double revision=t->info[0]; uint32_t refs=s->references;
    watch_payloads(a,NULL); assert(gm_terrain_replace_set(t,record,bounds,1,1,42,42));
    assert(!gm_terrain_region_changed(t,revision,bounds) && gm_terrain_status_region_changed(t,revision,bounds));
    assert(gm_terrain_sample(t,1,1).status==GM_HEIGHT_PREVIOUS && s->references==refs); no_payload_comparison();
    revision=t->info[0]; assert(gm_terrain_replace_set(t,record,bounds,1,1,42,42));
    assert(!gm_terrain_region_changed(t,revision,bounds) && !gm_terrain_status_region_changed(t,revision,bounds));
    assert(s->references==refs); no_payload_comparison(); watch_payloads(NULL,NULL);
    revision=t->info[0]; assert(gm_terrain_replace_set(t,record,bounds,1,0,42,42));
    assert(gm_terrain_region_changed(t,revision,bounds) && gm_terrain_status_region_changed(t,revision,bounds));
    assert(s->references==1 && gm_terrain_sample(t,1,1).status==GM_HEIGHT_NO_DATA);
    gm_terrain_destroy(t); gm_elevation_samples_release(s); zero();
}
int main(int argc, char **argv) {
    assert(argc==2);
    if(!strcmp(argv[1],"legacy"))legacy(); else if(!strcmp(argv[1],"shared"))share();
    else if(!strcmp(argv[1],"validation"))validation(); else if(!strcmp(argv[1],"clone"))clone();
    else if(!strcmp(argv[1],"terrain"))terrain(); else if(!strcmp(argv[1],"previous"))previous();
    else if(!strcmp(argv[1],"limits"))limits(); else if(!strcmp(argv[1],"allocation"))allocation();
    else if(!strcmp(argv[1],"accounting"))observe_accounting();
    else if(!strcmp(argv[1],"shared-comparison"))shared_comparison();
    else if(!strcmp(argv[1],"comparison-boundaries"))comparison_boundaries();
    else if(!strcmp(argv[1],"comparison-provenance"))comparison_provenance(); else assert(0);
    if(getenv("GM_HEIGHT_GRID_REPORT")) printf("{\"scenario\":\"%s\",\"faultSites\":[%u,%u,%u,%u],\"refusals\":%d,\"allocationAudits\":%u,\"zeroPayloadComparisonChecks\":%u,\"descriptorBytes\":%zu,\"finalBytes\":%zu}\n",
        argv[1],fault_sites[0],fault_sites[1],fault_sites[2],fault_sites[3],failures,audited_allocations,zero_comparison_checks,sizeof(GmHeightGrid),(size_t)live_bytes);
    else puts("ok");
    return 0;
}
