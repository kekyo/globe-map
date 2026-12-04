#include <assert.h>
#include <float.h>
#include <inttypes.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "elevation-demand.h"

/* Only calls inside demand preparation are counted. Native request selection
   may allocate; this driver separately checks its public ownership returns to zero. */
static int preparing;
static unsigned allocation_calls, preparations, invalid_calls, alias_cases, request_cases;
void *__real_malloc(size_t);
void *__real_calloc(size_t, size_t);
void *__real_realloc(void *, size_t);
void __real_free(void *);
void *__wrap_malloc(size_t bytes) { if (preparing) ++allocation_calls; return __real_malloc(bytes); }
void *__wrap_calloc(size_t count, size_t bytes) { if (preparing) ++allocation_calls; return __real_calloc(count, bytes); }
void *__wrap_realloc(void *pointer, size_t bytes) { if (preparing) ++allocation_calls; return __real_realloc(pointer, bytes); }
void __wrap_free(void *pointer) { if (preparing) ++allocation_calls; __real_free(pointer); }

static int prepare(const GmElevationDemandSettings *settings, const GmRequestsTile *tiles,
    uint32_t count, uint32_t limited, GmElevationDemand *out) {
    preparing = 1;
    int result = gm_elevation_demand_prepare(settings, tiles, count, limited, out);
    preparing = 0; ++preparations;
    assert(allocation_calls == 0);
    return result;
}
static uint64_t bits(double value) { uint64_t result; memcpy(&result, &value, sizeof result); return result; }
static void settings(GmElevationDemandSettings *out) {
    /* Initialize padding too: immutability assertions snapshot actual input bytes. */
    memset(out, 0, sizeof(*out));
    out->scheme = GM_EQUIRECTANGULAR; out->location = GM_HEIGHT_CELL_CENTERS;
    out->tile_size = 256; out->maximum = 22;
    out->bounds[0] = -180; out->bounds[1] = 90;
    out->bounds[2] = 180; out->bounds[3] = -90;
}
static GmRequestsTile tile(uint32_t z, uint32_t x, uint32_t y) {
    double rows = (double)(1u << z), columns = rows * 2;
    return (GmRequestsTile){z,x,y,UINT32_MAX,
        {x / columns * 360 - 180,90 - 180 * (y / rows),
         (x + 1) / columns * 360 - 180,90 - 180 * ((y + 1) / rows)}};
}
static void zero_tail(const GmElevationDemand *out) {
    GmElevationDemandTile zero; memset(&zero, 0, sizeof zero);
    assert(out->count <= out->budget && out->budget <= 64);
    for (uint32_t i = out->count; i < 64; ++i)
        assert(!memcmp(out->tiles + i, &zero, sizeof zero));
}
static void checked(const GmElevationDemandSettings *source,
    const GmRequestsTile *rows, uint32_t count, uint32_t limited, GmElevationDemand *out) {
    assert(count <= 1024);
    GmRequestsTile before[1024];
    if (count) memcpy(before, rows, count * sizeof(*rows));
    unsigned char initial[sizeof(*source)]; memcpy(initial, source, sizeof initial);
    memset(out, 0xa5, sizeof(*out));
    assert(prepare(source, rows, count, limited, out) == GM_ELEVATION_DEMAND_OK);
    assert(!memcmp(source, initial, sizeof initial));
    assert(!count || !memcmp(rows, before, count * sizeof(*rows)));
    zero_tail(out);
}
static void basic(void) {
    GmElevationDemandSettings source; settings(&source);
    GmRequestsTile row = tile(2,3,1);
    GmElevationDemand out; checked(&source, &row, 1, 0,&out);
    assert(out.count == 3 && out.budget == 64 && out.maximum_zoom == 2 && !out.limited);
    const uint32_t expected[3][3] = {{0,0,0},{1,1,0},{2,3,1}};
    for (unsigned i = 0; i < 3; ++i) {
        assert(out.tiles[i].z == expected[i][0] && out.tiles[i].x == expected[i][1] && out.tiles[i].y == expected[i][2]);
        GmRequestsTile bounds = tile(expected[i][0],expected[i][1],expected[i][2]);
        assert(!memcmp(out.tiles[i].bounds, bounds.bounds, sizeof bounds.bounds));
    }
    checked(&source, NULL, 0, 1,&out);
    assert(out.count == 0 && out.limited == 1 && out.maximum_zoom == 0);
    source.minimum = 2;
    checked(&source, &row, 1, 0,&out); assert(out.count == 1 && out.tiles[0].z == 2);
}
static void reject(const GmElevationDemandSettings *source, const GmRequestsTile *rows,
    uint32_t count, uint32_t limited) {
    GmElevationDemandSettings source_before;
    GmRequestsTile rows_before[1024];
    assert(count <= 1024);
    if (source) memcpy(&source_before, source, sizeof source_before);
    if (rows && count) memcpy(rows_before, rows, count * sizeof(*rows));
    GmElevationDemand out, before; memset(&out,0x6d,sizeof out); memcpy(&before,&out,sizeof out);
    assert(prepare(source,rows,count,limited,&out) == GM_ELEVATION_DEMAND_INVALID);
    assert(!memcmp(&out,&before,sizeof out));
    assert(!source || !memcmp(source, &source_before, sizeof source_before));
    assert(!rows || !count || !memcmp(rows, rows_before, count * sizeof(*rows)));
    ++invalid_calls;
}
static void invalid(void) {
    GmElevationDemandSettings source; settings(&source); GmRequestsTile row = tile(2,3,1);
    reject(NULL,&row,1,0); reject(&source,NULL,1,0); reject(&source,&row,1,2);
    assert(prepare(&source,&row,1,0,NULL) == GM_ELEVATION_DEMAND_INVALID); ++invalid_calls;
    for (unsigned field = 0; field < 7; ++field) {
        GmElevationDemandSettings bad; memcpy(&bad, &source, sizeof bad);
        if (field == 0) bad.scheme = (GmTilingScheme)2;
        if (field == 1) bad.location = (GmHeightLocation)2;
        if (field == 2) bad.tile_size = 1;
        if (field == 3) bad.tile_size = 1025;
        if (field == 4) bad.minimum = 23;
        if (field == 5) bad.maximum = 23;
        if (field == 6) bad.minimum = 3, bad.maximum = 2;
        reject(&bad,&row,1,0);
    }
    for (unsigned axis = 0; axis < 4; ++axis)
        for (unsigned value = 0; value < 3; ++value) {
            GmElevationDemandSettings bad; memcpy(&bad, &source, sizeof bad);
            bad.bounds[axis] = value == 0 ? NAN : value == 1 ? INFINITY : -INFINITY;
            reject(&bad,&row,1,0);
            GmRequestsTile bad_row = row; bad_row.bounds[axis] = bad.bounds[axis];
            reject(&source,&bad_row,1,0);
        }
    const double invalid_bounds[][4] = {{-181,90,180,-90},{180,90,181,-90},
        {0,90,0,-90},{0,90,361,-90},{-180,91,180,-90},{-180,90,180,-91},{-180,0,180,0}};
    for (size_t i=0;i<sizeof(invalid_bounds)/sizeof(*invalid_bounds);++i) {
        GmElevationDemandSettings bad; memcpy(&bad, &source, sizeof bad); memcpy(bad.bounds,invalid_bounds[i],sizeof bad.bounds);
        reject(&bad,&row,1,0);
    }
    for (unsigned axis=0;axis<3;++axis) {
        GmRequestsTile bad = row;
        if (axis==0) bad.z=23;
        if (axis==1) bad.x=8;
        if (axis==2) bad.y=4;
        reject(&source,&bad,1,0);
    }
    source.minimum=3; reject(&source,&row,1,0); settings(&source);
    /* Invalid tails are rejected even outside coverage or beyond a retained prefix. */
    GmRequestsTile many[80]; for (unsigned i=0;i<80;++i) many[i]=tile(6,i,20);
    source.minimum=source.maximum=6; many[79].z=23; reject(&source,many,80,0);
    source.bounds[1]=-80; source.bounds[3]=-90; reject(&source,many,80,0);
    settings(&source); source.scheme=GM_WEB_MERCATOR; row.x=4; reject(&source,&row,1,0);
}
static void alias(void) {
    GmElevationDemandSettings source; settings(&source); GmRequestsTile rows[3] = {tile(3,7,3),tile(3,8,3),tile(3,7,3)};
    GmElevationDemand expected; checked(&source,rows,3,0,&expected);
    void *storage = malloc(sizeof(GmElevationDemand)); assert(storage);
    memcpy(storage,&source,sizeof source);
    assert(prepare(storage,rows,3,0,storage)==GM_ELEVATION_DEMAND_OK);
    assert(!memcmp(storage,&expected,sizeof expected)); ++alias_cases;
    memcpy(storage,rows,sizeof rows);
    assert(prepare(&source,storage,3,0,storage)==GM_ELEVATION_DEMAND_OK);
    assert(!memcmp(storage,&expected,sizeof expected)); ++alias_cases;
    /* Both inputs overlap the eventual output, but not each other. */
    unsigned char *bytes=storage; size_t offset=sizeof(GmElevationDemandSettings);
    assert(offset % sizeof(double)==0);
    memcpy(bytes,&source,sizeof source); memcpy(bytes+offset,rows,sizeof rows);
    assert(prepare(storage,(const GmRequestsTile *)(bytes+offset),3,0,storage)==GM_ELEVATION_DEMAND_OK);
    assert(!memcmp(storage,&expected,sizeof expected)); ++alias_cases;
    memset(storage,0xa5,sizeof expected); memcpy(storage,&source,sizeof source);
    GmElevationDemand before; memcpy(&before,storage,sizeof before);
    assert(prepare(storage,rows,3,2,storage)==GM_ELEVATION_DEMAND_INVALID);
    assert(!memcmp(storage,&before,sizeof before)); ++alias_cases;
    free(storage);
}
static void budgets(void) {
    GmElevationDemandSettings source; settings(&source); GmRequestsTile rows[256];
    for (unsigned i=0;i<256;++i) rows[i]=tile(8,i,128);
    GmElevationDemand out; checked(&source,rows,256,0,&out);
    assert(out.limited && out.maximum_zoom<8 && out.count<=64);
    for (unsigned i=0;i<256;++i) {
        int covered=0;
        for (uint32_t j=0;j<out.count;++j) {
            uint32_t scale=1u<<(rows[i].z-out.tiles[j].z);
            covered |= out.tiles[j].x==rows[i].x/scale && out.tiles[j].y==rows[i].y/scale;
        }
        assert(covered);
    }
    source.minimum=source.maximum=8;
    const unsigned sizes[]={2,276,277,280,281,1024};
    for (unsigned location=0;location<2;++location)
        for(unsigned i=0;i<sizeof(sizes)/sizeof(*sizes);++i) {
            source.location=(GmHeightLocation)location; source.tile_size=sizes[i];
            checked(&source,rows,256,0,&out);
            unsigned edge=sizes[i]+(location?4:0),budget=24u*1024u*1024u/(edge*edge*5);
            if(budget>64)budget=64;
            assert(out.count==budget && out.budget==budget && out.limited && out.maximum_zoom==8);
            for(unsigned j=0;j<budget;++j) assert(out.tiles[j].x==j && out.tiles[j].z==8);
            checked(&source,rows,budget,0,&out); assert(out.count==budget && !out.limited);
            checked(&source,rows,budget+1,0,&out); assert(out.limited);
        }
}
static void adjacency(void) {
    for(unsigned scheme=0;scheme<2;++scheme)
        for(unsigned z=1;z<=22;++z) {
            GmElevationDemandSettings source; settings(&source);source.scheme=(GmTilingScheme)scheme;
            source.minimum=source.maximum=z;
            uint32_t side=1u<<z;
            const uint32_t ys[]={0,side/2-1,side-2};
            for(unsigned k=0;k<3;++k) {
                /* Coverage-filter bounds are deliberately broad; output must be recomputed. */
                GmRequestsTile rows[3]={{z,side/2-1,ys[k],0,{-180,90,180,-90}},
                    {z,side/2,ys[k],7,{-180,90,180,-90}},
                    {z,side/2-1,ys[k]+1,9,{-180,90,180,-90}}};
                GmElevationDemand out; checked(&source,rows,3,0,&out);assert(out.count==3);
                assert(bits(out.tiles[0].bounds[2])==bits(out.tiles[1].bounds[0]));
                assert(bits(out.tiles[0].bounds[3])==bits(out.tiles[2].bounds[1]));
            }
        }
}
static void requests(void) {
    GmElevationDemandSettings source; settings(&source);
    GmRequests *owner=gm_requests_create();assert(owner);uint32_t id=gm_requests_add(owner);assert(id);
    GmElevationDemand out,before;memset(&out,0xac,sizeof out);memcpy(&before,&out,sizeof out);
    assert(gm_elevation_demand_from_requests(&source,NULL,id,&out)==GM_ELEVATION_DEMAND_INVALID);
    assert(gm_elevation_demand_from_requests(&source,owner,id+1,&out)==GM_ELEVATION_DEMAND_INVALID);
    assert(!memcmp(&before,&out,sizeof out));
    preparing=1;assert(gm_elevation_demand_from_requests(&source,owner,id,&out)==0);preparing=0;
    assert(!out.count && !out.limited);zero_tail(&out);++request_cases;
    GmCamera *view=gm_camera_create(138.7274,35.3606,4000,0,0,800,600,45);assert(view);
    GmTerrain *ground=gm_terrain_create();assert(ground);
    const uint32_t record[4]={1,0,0,0};const double world[4]={-180,90,180,-90};
    assert(gm_terrain_replace_set(ground,record,world,1,0,-12000,10000));
    GmRequestsInput *input=gm_requests_reserve(owner,sizeof(*input));assert(input);
    *input=(GmRequestsInput){id,1,2,0,0};
    for(unsigned observing=0;observing<2;++observing)
        for(unsigned scheme=0;scheme<2;++scheme) {
            gm_requests_observe(observing);source.scheme=(GmTilingScheme)scheme;
            source.minimum=0;source.maximum=14;
            assert(!gm_requests_select(owner,view,source.scheme,256,0,14,1,1,1,ground,NULL,1));
            const double *info=gm_requests_slot_info(owner,id);uint32_t count=(uint32_t)info[0];
            assert(count>0 && count<=256);
            const GmRequestsTile *rows=gm_requests_tiles(owner,id);GmRequestsTile saved[256];
            memcpy(saved,rows,count*sizeof(*rows));double stats[8],memory[4],slot[4];
            memcpy(stats,gm_requests_observe(observing),sizeof stats);memcpy(memory,gm_requests_memory(),sizeof memory);memcpy(slot,info,sizeof slot);
            GmElevationDemand expected; checked(&source,rows,count,info[2]!=0,&expected);
            preparing=1;assert(!gm_elevation_demand_from_requests(&source,owner,id,&out));preparing=0;
            assert(!memcmp(&out,&expected,sizeof out));assert(!memcmp(saved,rows,count*sizeof(*rows)));
            assert(!memcmp(stats,gm_requests_observe(observing),sizeof stats));assert(!memcmp(memory,gm_requests_memory(),sizeof memory));assert(!memcmp(slot,gm_requests_slot_info(owner,id),sizeof slot));
            ++request_cases;
        }
    source.minimum=source.maximum=22;
    assert(!gm_requests_select(owner,view,source.scheme,256,22,22,1,1,1,ground,NULL,1));
    assert(gm_requests_slot_info(owner,id)[0]==0 && gm_requests_slot_info(owner,id)[2]==1);
    preparing=1;assert(!gm_elevation_demand_from_requests(&source,owner,id,&out));preparing=0;
    assert(out.limited==1);++request_cases;
    gm_requests_clear(owner);preparing=1;assert(!gm_elevation_demand_from_requests(&source,owner,id,&out));preparing=0;
    assert(out.count==0);++request_cases;
    assert(!gm_requests_remove(owner,id));memcpy(&before,&out,sizeof out);
    assert(gm_elevation_demand_from_requests(&source,owner,id,&out)==GM_ELEVATION_DEMAND_INVALID);
    assert(!memcmp(&before,&out,sizeof out));
    gm_requests_destroy(owner);gm_camera_destroy(view);gm_terrain_destroy(ground);
    for(unsigned i=0;i<4;++i)assert(gm_requests_memory()[i]==0);
    assert(allocation_calls==0);
}
static void corpus(const char *path) {
    FILE *input=fopen(path,"r");assert(input);unsigned cases;assert(fscanf(input,"%u",&cases)==1);
    for(unsigned c=0;c<cases;++c) {
        unsigned scheme,location,count,limited;GmElevationDemandSettings source; settings(&source);
        assert(fscanf(input,"%u %u %u %u %u %lf %lf %lf %lf %u %u",&scheme,&location,
            &source.tile_size,&source.minimum,&source.maximum,&source.bounds[0],&source.bounds[1],&source.bounds[2],&source.bounds[3],&count,&limited)==11);
        source.scheme=(GmTilingScheme)scheme;source.location=(GmHeightLocation)location;assert(count<=1024);
        GmRequestsTile rows[1024];
        for(unsigned i=0;i<count;++i)assert(fscanf(input,"%u %u %u %u %lf %lf %lf %lf",&rows[i].z,&rows[i].x,&rows[i].y,&rows[i].grid,&rows[i].bounds[0],&rows[i].bounds[1],&rows[i].bounds[2],&rows[i].bounds[3])==8);
        GmElevationDemand out; checked(&source,rows,count,limited,&out);
        printf("{\"index\":%u,\"budget\":%u,\"limited\":%u,\"maximumZoom\":%u,\"tiles\":[",c,out.budget,out.limited,out.maximum_zoom);
        for(uint32_t i=0;i<out.count;++i) {
            GmElevationDemandTile *t=out.tiles+i;if(i)putchar(',');
            printf("{\"z\":%u,\"x\":%u,\"y\":%u,\"bounds\":[%.17g,%.17g,%.17g,%.17g],\"bits\":[\"%016" PRIx64 "\",\"%016" PRIx64 "\",\"%016" PRIx64 "\",\"%016" PRIx64 "\"]}",t->z,t->x,t->y,t->bounds[0],t->bounds[1],t->bounds[2],t->bounds[3],bits(t->bounds[0]),bits(t->bounds[1]),bits(t->bounds[2]),bits(t->bounds[3]));
        }
        printf("]}\n");
    }
    assert(fclose(input)==0);
}
int main(int argc,char **argv) {
    assert(argc>=2);
    if(!strcmp(argv[1],"corpus")){assert(argc==3);corpus(argv[2]);return 0;}
    if(!strcmp(argv[1],"basic"))basic();
    else if(!strcmp(argv[1],"invalid"))invalid();
    else if(!strcmp(argv[1],"alias"))alias();
    else if(!strcmp(argv[1],"budgets"))budgets();
    else if(!strcmp(argv[1],"adjacency"))adjacency();
    else if(!strcmp(argv[1],"requests"))requests();
    else assert(0);
    printf("{\"scenario\":\"%s\",\"preparations\":%u,\"invalidCalls\":%u,\"aliasCases\":%u,\"requestCases\":%u,\"allocationCalls\":%u,\"requestBytes\":%.0f}\n",argv[1],preparations,invalid_calls,alias_cases,request_cases,allocation_calls,gm_requests_memory()[1]);
    return 0;
}
