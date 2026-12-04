#include "elevation-tiles.h"
/* Validated sample builders and explicit reference-saturation fixtures only. */
#include "elevation-samples-internal.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { void *pointer; size_t bytes; int elevation; } Allocation;
static Allocation allocations[4096];
/* Linker wrappers change globals outside the compiler's malloc side-effect model. */
static volatile size_t live_bytes, peak_bytes, elevation_bytes, elevation_peak;
static volatile int attempts, fail_at=-1, failures;
static int track_peak;
static unsigned accounting_checks, fault_sites[4];
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void __real_free(void *pointer);
static void *remember(void *pointer, size_t bytes, int elevation) {
    if (!pointer) return NULL;
    for (unsigned i=0;i<4096;++i) if (!allocations[i].pointer) {
        allocations[i]=(Allocation){pointer,bytes,elevation}; live_bytes+=bytes;
        if (live_bytes>peak_bytes) peak_bytes=live_bytes;
        if (elevation) {
            elevation_bytes+=bytes;
            if (track_peak && elevation_bytes>elevation_peak) elevation_peak=elevation_bytes;
        }
        return pointer;
    }
    assert(0); return NULL;
}
void *__wrap_malloc(size_t bytes) {
    if (attempts++==fail_at) { ++failures; return NULL; }
    return remember(__real_malloc(bytes),bytes,1);
}
void *__wrap_calloc(size_t count, size_t bytes) {
    if (attempts++==fail_at) { ++failures; return NULL; }
    assert(!count || bytes<=SIZE_MAX/count);
    return remember(__real_calloc(count,bytes),count*bytes,0);
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (unsigned i=0;i<4096;++i) if (allocations[i].pointer==pointer) {
        live_bytes-=allocations[i].bytes;
        if (allocations[i].elevation) elevation_bytes-=allocations[i].bytes;
        allocations[i]=(Allocation){0}; __real_free(pointer); return;
    }
    assert(0);
}
/* Terrain's collection wire carries Wasm32 pointers. The host fixture registers
   a public missing entry, then attaches the real 64-bit descriptor for sampling. */
#include "../../native/terrain.c"
static void accounted(void) {
    const double *e=gm_elevation_memory(), *g=gm_height_grid_memory(), *s=gm_terrain_summary_memory();
    /* Auxiliary summaries are separate physical allocations, not payload leases. */
    assert(e[6]+g[1]+g[2]+s[3]==(double)live_bytes); ++accounting_checks;
}
static void empty(void) {
    accounted(); assert(!live_bytes);
    for (unsigned i=0;i<7;++i) assert(gm_elevation_memory()[i]==0);
    for (unsigned i=0;i<4;++i) assert(gm_height_grid_memory()[i]==0);
    /* Count, references, reference bytes and current bytes clear; peak may remain. */
    for (unsigned i=0;i<4;++i) assert(gm_terrain_summary_memory()[i]==0);
}
static uint32_t bits(float v) { uint32_t b; memcpy(&b,&v,4); return b; }
static GmElevationSamples *raw(uint32_t width,uint32_t height,float base,int missing) {
    GmElevationSamples *s=gm_elevation_samples_build(width,height); assert(s);
    for (uint32_t i=0;i<width*height;++i) gm_elevation_samples_put(s,i,base+(float)i,!missing);
    gm_elevation_samples_finish(s); return s;
}
typedef struct { uint32_t xyz[192]; double bounds[256]; GmElevationSamples *inputs[64]; uint32_t count; } Input;
static void add(Input *in,uint32_t z,uint32_t x,uint32_t y,GmElevationSamples *s) {
    unsigned i=in->count++; assert(i<64);
    in->xyz[3*i]=z; in->xyz[3*i+1]=x; in->xyz[3*i+2]=y; in->inputs[i]=s;
    double rows=(double)(1u<<z), columns=rows*2;
    in->bounds[4*i]=x/columns*360-180; in->bounds[4*i+1]=90-y/rows*180;
    in->bounds[4*i+2]=(x+1)/columns*360-180; in->bounds[4*i+3]=90-(y+1)/rows*180;
}
static GmElevationTiles *create(const GmElevationTiles *previous,uint32_t width,uint32_t height,
    GmHeightLocation location,const Input *in) {
    return gm_elevation_tiles_create(previous,width,height,GM_EQUIRECTANGULAR,location,
        in->xyz,in->bounds,in->inputs,in->count);
}
static int drive(GmElevationTiles *owner,uint32_t budget) {
    int status;
    do {
        double old[20]; memcpy(old,gm_elevation_tiles_info(owner),sizeof(old));
        status=gm_elevation_tiles_step(owner,budget);
        const double *p=gm_elevation_tiles_info(owner);
        assert(p[15]+p[16]-old[15]-old[16]<=budget && p[13]-old[13]<=1);
        if (!status) assert(p[5]>old[5] || p[15]+p[16]>old[15]+old[16]);
        accounted();
    } while (!status);
    return status;
}
static void finish(GmElevationTiles *owner,uint32_t budget) {
    assert(drive(owner,budget)==1);
    int n=attempts;
    assert(gm_elevation_tiles_step(owner,budget)==1 && attempts==n);
}
static void lifecycle(void) {
    GmElevationSamples *s=raw(2,2,1,0); Input in={0}; add(&in,1,1,0,s);
    GmElevationTiles *owner=create(NULL,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(owner);
    double before[20]; memcpy(before,gm_elevation_tiles_info(owner),sizeof(before));
    assert(before[4]==1 && before[5]==0 && before[6]==0 && before[9]==4 && before[17]==180 && before[18]==20);
    assert(before[19]>0 && gm_elevation_samples_info(s)[7]==2);
    assert(!gm_elevation_tiles_samples(owner,0) && !gm_elevation_tiles_clone_grid(owner,0));
    int n=attempts; assert(gm_elevation_tiles_step(owner,0)==-4 && attempts==n);
    assert(!memcmp(before,gm_elevation_tiles_info(owner),sizeof(before)));
    gm_elevation_samples_release(s); finish(owner,5);
    const double *p=gm_elevation_tiles_info(owner);
    assert(p[5]==1 && p[6]==1 && p[10]==1 && p[11]==36 && p[12]==0 && p[13]==1 && p[14]==1 && p[15]==4 && p[16]==32);
    const double *row=gm_elevation_tiles_tile_info(owner,0);
    assert(row[3]==-1 && row[8]==1 && row[10]==4 && row[11]==1 && row[12]==36 && row[14]==2 && row[15]==6 && row[17]==36);
    GmElevationSamples *output=gm_elevation_tiles_samples(owner,0); assert(output && output!=s);
    assert(gm_elevation_samples_info(output)[7]==1);
    n=attempts;
    for (unsigned i=0;i<10;++i) { assert(gm_elevation_tiles_info(owner)); assert(gm_elevation_tiles_tile_info(owner,0)); assert(gm_elevation_tiles_samples(owner,0)==output); }
    assert(attempts==n && !gm_elevation_tiles_tile_info(owner,1) && !gm_elevation_tiles_samples(owner,1));
    GmHeightGrid *clone=gm_elevation_tiles_clone_grid(owner,0); assert(clone);
    gm_elevation_tiles_destroy(owner); accounted();
    GmTerrain *terrain=gm_terrain_create(); assert(terrain);
    const uint32_t record[4]={1,0,0,0};
    assert(gm_terrain_replace_set(terrain,record,clone->bounds,1,0,clone->minimum,clone->maximum));
    terrain->entries[0].current=clone; clone->owner=terrain;
    assert(gm_terrain_sample(terrain,-45,45).height==2.5);
    gm_terrain_destroy(terrain); empty();
    owner=gm_elevation_tiles_create(NULL,2,2,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,NULL,NULL,NULL,0);
    assert(owner); finish(owner,1); assert(gm_elevation_tiles_info(owner)[4]==0);
    gm_elevation_tiles_destroy(owner); gm_elevation_tiles_destroy(NULL);
    assert(!gm_elevation_tiles_info(NULL) && !gm_elevation_tiles_tile_info(NULL,0));
    assert(!gm_elevation_tiles_samples(NULL,0) && !gm_elevation_tiles_clone_grid(NULL,0));
    assert(gm_elevation_tiles_step(NULL,1)==-4); empty();
}
static void directions(void) {
    Input in={0}; GmElevationSamples *s[9];
    for (unsigned y=0;y<3;++y) for (unsigned x=0;x<3;++x) {
        unsigned i=y*3+x; s[i]=raw(3,4,(float)(100*i+1),0); add(&in,2,x+2,y,s[i]);
    }
    GmElevationTiles *owner=create(NULL,3,4,GM_HEIGHT_CELL_CENTERS,&in); assert(owner); finish(owner,7);
    const float *v=gm_elevation_samples_values(gm_elevation_tiles_samples(owner,4));
    const int expected[][3]={{-2,-2,8},{-1,-1,12},{0,-2,107},{2,-1,112},{3,-2,207},{4,-1,211},
        {-2,0,302},{-1,3,312},{0,0,401},{2,3,412},{3,0,501},{4,3,511},
        {-2,4,602},{-1,5,606},{0,4,701},{2,5,706},{3,4,801},{4,5,805}};
    for (unsigned i=0;i<sizeof(expected)/sizeof(*expected);++i) assert(v[(expected[i][1]+2)*7+expected[i][0]+2]==expected[i][2]);
    assert(gm_elevation_tiles_info(owner)[13]==9 && gm_elevation_tiles_info(owner)[15]==108 && gm_elevation_tiles_info(owner)[16]==396);
    gm_elevation_tiles_destroy(owner); for (unsigned i=0;i<9;++i) gm_elevation_samples_release(s[i]); empty();
}
static void wrapping(void) {
    GmElevationSamples *a=raw(2,2,1,0),*b=raw(2,2,101,0); Input in={0};
    add(&in,0,0,0,a); add(&in,0,1,0,b);
    GmElevationTiles *owner=create(NULL,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(owner); finish(owner,1);
    const float *v=gm_elevation_samples_values(gm_elevation_tiles_samples(owner,0));
    assert(v[0]==101 && v[1]==102 && v[2]==1 && v[3]==2 && v[4]==101 && v[5]==102);
    assert(v[30]==103 && v[31]==104 && v[32]==3 && v[33]==4 && v[34]==103 && v[35]==104);
    gm_elevation_tiles_destroy(owner);
    const uint32_t xyz[3]={0,0,0}; const double region[4]={-180,85.0511287798066,180,-85.0511287798066};
    owner=gm_elevation_tiles_create(NULL,2,2,GM_WEB_MERCATOR,GM_HEIGHT_CELL_CENTERS,xyz,region,&a,1); assert(owner); finish(owner,7);
    v=gm_elevation_samples_values(gm_elevation_tiles_samples(owner,0));
    for (unsigned y=0;y<6;++y) for (unsigned x=0;x<6;++x) assert(v[y*6+x]==1+x%2+(y<3 ? 0 : 2));
    gm_elevation_tiles_destroy(owner); gm_elevation_samples_release(a); gm_elevation_samples_release(b); empty();
}
static void missing(void) {
    Input in={0}; GmElevationSamples *a=raw(2,2,1,1),*b=raw(2,2,101,0);
    add(&in,0,0,0,a); add(&in,0,1,0,b); add(&in,1,0,0,NULL);
    GmElevationTiles *owner=create(NULL,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(owner); finish(owner,3);
    const double *p=gm_elevation_tiles_info(owner);
    assert(p[7]==1 && p[8]==1 && p[9]==4 && p[10]==2 && p[11]>4);
    const double *r=gm_elevation_tiles_tile_info(owner,0); assert(r[10]==0 && r[12]==24);
    r=gm_elevation_tiles_tile_info(owner,2); assert(r[3]==0 && r[9]==0 && r[11]==0);
    assert(!gm_elevation_tiles_samples(owner,2) && !gm_elevation_tiles_clone_grid(owner,2));
    const uint8_t *m=gm_elevation_samples_mask(gm_elevation_tiles_samples(owner,0));
    assert(m[0]==1 && m[2]==0 && m[14]==0);
    gm_elevation_tiles_destroy(owner); gm_elevation_samples_release(a); gm_elevation_samples_release(b);
    a=gm_elevation_samples_build(2,2); assert(a);
    gm_elevation_samples_put(a,0,-0.0f,1); gm_elevation_samples_put(a,1,0,0);
    gm_elevation_samples_put(a,2,1,1); gm_elevation_samples_put(a,3,2,1); gm_elevation_samples_finish(a);
    in=(Input){0}; add(&in,1,1,0,a); owner=create(NULL,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(owner); finish(owner,7);
    const float *v=gm_elevation_samples_values(gm_elevation_tiles_samples(owner,0));
    assert(bits(v[14])==0x80000000 && bits(v[15])==0 && gm_elevation_samples_mask(gm_elevation_tiles_samples(owner,0))[15]==0);
    gm_elevation_tiles_destroy(owner); gm_elevation_samples_release(a); empty();
}
static void nodes(void) {
    Input in={0}; GmElevationSamples *s=raw(2,2,42,0);
    add(&in,2,3,1,s); add(&in,0,0,0,NULL); add(&in,1,1,0,NULL);
    GmElevationTiles *owner=create(NULL,2,2,GM_HEIGHT_NODES,&in); assert(owner); finish(owner,1);
    assert(gm_elevation_tiles_samples(owner,0)==s && gm_elevation_tiles_tile_info(owner,0)[3]==2);
    assert(gm_elevation_tiles_tile_info(owner,2)[3]==1 && gm_elevation_tiles_tile_info(owner,1)[3]==-1);
    const double *p=gm_elevation_tiles_info(owner); assert(p[13]==1 && !p[14] && !p[15] && !p[16]);
    assert(gm_elevation_samples_info(s)[7]==3);
    gm_elevation_tiles_destroy(owner); gm_elevation_samples_release(s); empty();
}
static void reuse(void) {
    Input in={0}; GmElevationSamples *a=raw(2,2,1,0),*b=raw(2,2,101,0);
    add(&in,0,0,0,a); add(&in,0,1,0,b);
    GmElevationTiles *previous=create(NULL,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(previous); finish(previous,9);
    GmElevationSamples *outputs[2]={gm_elevation_tiles_samples(previous,0),gm_elevation_tiles_samples(previous,1)};
    Input reversed={0}; add(&reversed,0,1,0,b); add(&reversed,0,0,0,a);
    GmElevationTiles *next=create(previous,2,2,GM_HEIGHT_CELL_CENTERS,&reversed); assert(next);
    assert(gm_elevation_tiles_info(next)[12]==2 && gm_elevation_tiles_info(next)[5]==0);
    int n=attempts; gm_elevation_tiles_destroy(previous); gm_elevation_samples_release(a); gm_elevation_samples_release(b);
    finish(next,1); assert(attempts==n);
    assert(gm_elevation_tiles_samples(next,0)==outputs[1] && gm_elevation_tiles_samples(next,1)==outputs[0]);
    const double *p=gm_elevation_tiles_info(next); assert(p[13]==0 && p[14]==0 && p[15]==0 && p[16]==0);
    gm_elevation_tiles_destroy(next); empty();
}
static void local_update(void) {
    Input in={0}; GmElevationSamples *s[4];
    for (unsigned i=0;i<4;++i) { s[i]=raw(2,2,(float)(100*i),0); add(&in,3,i==3 ? 10 : i+2,3,s[i]); }
    GmElevationTiles *previous=create(NULL,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(previous); finish(previous,101);
    GmElevationSamples *replacement=raw(2,2,100,0); in.inputs[1]=replacement;
    GmElevationTiles *next=create(previous,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(next);
    assert(gm_elevation_tiles_info(next)[12]==1); finish(next,11);
    assert(gm_elevation_tiles_info(next)[13]==3 && gm_elevation_tiles_tile_info(next,3)[13]==1);
    for (unsigned i=0;i<3;++i) assert(gm_elevation_tiles_samples(previous,i)!=gm_elevation_tiles_samples(next,i));
    assert(gm_elevation_tiles_samples(previous,3)==gm_elevation_tiles_samples(next,3));
    gm_elevation_tiles_destroy(next);
    in.inputs[1]=s[1]; in.bounds[12]=-0.0; in.bounds[14]=1;
    next=create(previous,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(next); finish(next,11);
    assert(gm_elevation_tiles_info(next)[12]==3 && gm_elevation_tiles_info(next)[13]==1);
    gm_elevation_tiles_destroy(next);
    next=create(previous,2,2,GM_HEIGHT_NODES,&in); assert(next); finish(next,1);
    assert(gm_elevation_tiles_info(next)[12]==0 && gm_elevation_tiles_info(next)[13]==4);
    gm_elevation_tiles_destroy(next); gm_elevation_tiles_destroy(previous);
    gm_elevation_samples_release(replacement); for (unsigned i=0;i<4;++i) gm_elevation_samples_release(s[i]); empty();
}
static void metadata(void) {
    Input in={0}; GmElevationSamples *s=raw(2,2,1,0); add(&in,1,1,0,s);
    GmElevationTiles *pending=create(NULL,2,2,GM_HEIGHT_NODES,&in); assert(pending);
    size_t before=live_bytes; int n=attempts;
    assert(!create(pending,2,2,GM_HEIGHT_NODES,&in));
    assert(!create(NULL,1,2,GM_HEIGHT_NODES,&in) && !create(NULL,2,1025,GM_HEIGHT_NODES,&in));
    assert(!gm_elevation_tiles_create(NULL,2,2,2,GM_HEIGHT_NODES,in.xyz,in.bounds,in.inputs,1));
    assert(!gm_elevation_tiles_create(NULL,2,2,GM_EQUIRECTANGULAR,2,in.xyz,in.bounds,in.inputs,1));
    assert(!gm_elevation_tiles_create(NULL,2,2,GM_EQUIRECTANGULAR,0,NULL,in.bounds,in.inputs,1));
    assert(!gm_elevation_tiles_create(NULL,2,2,GM_EQUIRECTANGULAR,0,in.xyz,NULL,in.inputs,1));
    assert(!gm_elevation_tiles_create(NULL,2,2,GM_EQUIRECTANGULAR,0,in.xyz,in.bounds,NULL,1));
    const uint32_t invalid[][3]={{23,0,0},{1,4,0},{1,0,2},{1,UINT32_MAX,0}};
    for (unsigned i=0;i<4;++i) assert(!gm_elevation_tiles_create(NULL,2,2,GM_EQUIRECTANGULAR,0,invalid[i],in.bounds,in.inputs,1));
    const double bad[][4]={{NAN,2,2,0},{-181,2,2,0},{180,2,181,0},{0,91,2,0},{0,2,0,0},{0,2,361,0},{0,2,2,2},{0,2,2,-91}};
    for (unsigned i=0;i<8;++i) assert(!gm_elevation_tiles_create(NULL,2,2,GM_EQUIRECTANGULAR,0,in.xyz,bad[i],in.inputs,1));
    add(&in,1,1,0,s); assert(!create(NULL,2,2,GM_HEIGHT_NODES,&in)); --in.count;
    assert(attempts==n && live_bytes==before);
    GmElevationSamples *wrong=raw(3,2,1,0); in.inputs[0]=wrong; assert(!create(NULL,2,2,GM_HEIGHT_NODES,&in)); gm_elevation_samples_release(wrong);
    wrong=gm_elevation_samples_build(2,2); assert(wrong); in.inputs[0]=wrong;
    assert(!create(NULL,2,2,GM_HEIGHT_NODES,&in)); gm_elevation_samples_release(wrong);
    in.inputs[0]=s; memcpy(in.bounds,(double[]){0,1,0x1p-1074,0},32);
    GmElevationTiles *failed=create(NULL,2,2,GM_HEIGHT_NODES,&in); assert(failed);
    assert(drive(failed,1)==-3 && !gm_elevation_tiles_samples(failed,0));
    n=attempts; assert(gm_elevation_tiles_step(failed,1)==-3 && gm_elevation_tiles_step(failed,0)==-4 && attempts==n);
    gm_elevation_tiles_destroy(failed); gm_elevation_tiles_destroy(pending); gm_elevation_samples_release(s); empty();
}
static void limits(void) {
    Input in={0}; for (unsigned i=0;i<64;++i) add(&in,6,i,0,NULL);
    GmElevationTiles *owner=create(NULL,2,2,GM_HEIGHT_NODES,&in); assert(owner); finish(owner,1);
    assert(gm_elevation_tiles_info(owner)[7]==64 && gm_elevation_tiles_info(owner)[5]==64); gm_elevation_tiles_destroy(owner);
    assert(!gm_elevation_tiles_create(NULL,2,2,GM_EQUIRECTANGULAR,0,in.xyz,in.bounds,in.inputs,65));
    in=(Input){0}; GmElevationSamples *s=raw(1024,1024,1,0);
    for (unsigned i=0;i<4;++i) add(&in,2,i,1,i==0 ? s : NULL);
    owner=create(NULL,1024,1024,GM_HEIGHT_CELL_CENTERS,&in); assert(owner);
    assert(gm_elevation_tiles_info(owner)[17]==4.0*1028*1028*5); finish(owner,16381);
    assert(gm_elevation_samples_info(gm_elevation_tiles_samples(owner,0))[2]==1056784);
    add(&in,2,4,1,NULL); assert(!create(NULL,1024,1024,GM_HEIGHT_CELL_CENTERS,&in));
    gm_elevation_tiles_destroy(owner); gm_elevation_samples_release(s); empty();
}
static void budgets(void) {
    GmElevationSamples *s=raw(3,4,1,0); Input in={0};
    add(&in,2,1,1,s); add(&in,2,2,1,s); add(&in,2,3,1,NULL); add(&in,2,4,1,s);
    for (unsigned b=1;b<20;b+=2) {
        GmElevationTiles *owner=create(NULL,3,4,GM_HEIGHT_CELL_CENTERS,&in); assert(owner); finish(owner,b);
        assert(gm_elevation_tiles_info(owner)[13]==3 && gm_elevation_tiles_info(owner)[15]+gm_elevation_tiles_info(owner)[16]==168);
        gm_elevation_tiles_destroy(owner);
    }
    GmElevationTiles *owner=create(NULL,3,4,GM_HEIGHT_NODES,&in); assert(owner);
    assert(gm_elevation_tiles_step(owner,UINT32_MAX)==0 && gm_elevation_tiles_info(owner)[13]==1);
    finish(owner,UINT32_MAX); gm_elevation_tiles_destroy(owner); gm_elevation_samples_release(s); empty();
}
static void cancellation(void) {
    GmElevationSamples *s=raw(2,2,1,0); Input in={0}; add(&in,1,1,0,s);
    GmElevationTiles *old=create(NULL,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(old); finish(old,3);
    GmElevationSamples *next=raw(2,2,101,0); in.inputs[0]=next;
    size_t before=live_bytes;
    for (unsigned writes=0;writes<36;writes+=7) {
        GmElevationTiles *a=create(old,2,2,GM_HEIGHT_CELL_CENTERS,&in),*b=create(old,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(a&&b);
        if (writes) assert(gm_elevation_tiles_step(a,writes)==0);
        gm_elevation_tiles_destroy(a); finish(b,5); gm_elevation_tiles_destroy(b);
        assert(live_bytes==before && gm_elevation_samples_values(gm_elevation_tiles_samples(old,0))[14]==1); accounted();
    }
    gm_elevation_tiles_destroy(old); gm_elevation_samples_release(s); gm_elevation_samples_release(next); empty();
}
static int attempt_path(unsigned path,GmElevationTiles *old,const Input *in) {
    if (path==3) {
        GmHeightGrid *g=gm_elevation_tiles_clone_grid(old,0); if (!g) return 0;
        gm_height_grid_destroy(g); return 1;
    }
    Input one=*in; if (path==2) one.count=1;
    GmElevationTiles *candidate=create(path==1 ? old : NULL,2,2,
        path==2 ? GM_HEIGHT_NODES : GM_HEIGHT_CELL_CENTERS,&one);
    if (!candidate) return 0;
    int status=drive(candidate,5);
    if (status<0) assert(gm_elevation_tiles_step(candidate,5)==status);
    gm_elevation_tiles_destroy(candidate); return status==1;
}
static void allocation(void) {
    GmElevationSamples *s=raw(2,2,42,0); Input in={0}; add(&in,0,0,0,s); add(&in,0,1,0,s);
    GmElevationTiles *old=create(NULL,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(old); finish(old,7);
    for (unsigned path=0;path<4;++path) {
        int start=attempts; assert(attempt_path(path,old,&in)); unsigned count=(unsigned)(attempts-start);
        assert(count>0);
        for (unsigned site=0;site<count;++site) {
            size_t bytes=live_bytes; uint32_t refs=s->references; int refused=failures;
            fail_at=attempts+(int)site; assert(!attempt_path(path,old,&in)); fail_at=-1;
            assert(failures==refused+1 && live_bytes==bytes && s->references==refs); ++fault_sites[path];
            assert(gm_elevation_samples_values(gm_elevation_tiles_samples(old,0))[14]==42);
            assert(attempt_path(path,old,&in)); assert(live_bytes==bytes && s->references==refs); accounted();
        }
    }
    gm_elevation_tiles_destroy(old); gm_elevation_samples_release(s); empty();
}
static void saturation(void) {
    GmElevationSamples *s=raw(2,2,1,0); Input in={0}; add(&in,0,0,0,s); add(&in,0,1,0,s);
    size_t bytes=live_bytes;
    s->references=UINT32_MAX-1; s->info[7]=UINT32_MAX-1;
    assert(!create(NULL,2,2,GM_HEIGHT_NODES,&in) && s->references==UINT32_MAX-1 && live_bytes==bytes);
    s->references=1; s->info[7]=1;
    GmElevationTiles *owner=create(NULL,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(owner);
    uint32_t refs=s->references; s->references=UINT32_MAX-1; s->info[7]=UINT32_MAX-1;
    assert(gm_elevation_tiles_step(owner,1)==-3 && s->references==UINT32_MAX-1);
    s->references=refs; s->info[7]=refs; gm_elevation_tiles_destroy(owner);
    owner=create(NULL,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(owner); finish(owner,7);
    GmElevationSamples *output=gm_elevation_tiles_samples(owner,0); refs=output->references;
    output->references=UINT32_MAX; output->info[7]=UINT32_MAX; bytes=live_bytes;
    assert(!gm_elevation_tiles_clone_grid(owner,0) && live_bytes==bytes);
    assert(!create(owner,2,2,GM_HEIGHT_CELL_CENTERS,&in) && live_bytes==bytes);
    output->references=refs; output->info[7]=refs;
    gm_elevation_tiles_destroy(owner); gm_elevation_samples_release(s); empty();
}
static void observation(void) {
    GmElevationSamples *s=raw(2,2,1,0); Input in={0}; add(&in,0,0,0,s);
    uint32_t expected[36]; uint8_t validity[36];
    for (unsigned enabled=0;enabled<2;++enabled) {
        gm_elevation_observe((int)enabled); gm_elevation_reset_peaks();
        track_peak=(int)enabled; elevation_peak=elevation_bytes;
        double work[8]; memcpy(work,gm_elevation_observe(-1),sizeof(work));
        GmElevationTiles *owner=create(NULL,2,2,GM_HEIGHT_CELL_CENTERS,&in); assert(owner); finish(owner,5);
        GmElevationSamples *out=gm_elevation_tiles_samples(owner,0);
        if (!enabled) {
            memcpy(expected,gm_elevation_samples_values(out),sizeof(expected));
            memcpy(validity,gm_elevation_samples_mask(out),sizeof(validity));
            assert(!memcmp(work,gm_elevation_observe(-1),sizeof(work)));
        } else {
            assert(!memcmp(expected,gm_elevation_samples_values(out),sizeof(expected)));
            assert(!memcmp(validity,gm_elevation_samples_mask(out),sizeof(validity)));
            assert(gm_elevation_observe(-1)[3]==work[3] && gm_elevation_observe(-1)[4]==work[4]+1);
            assert(gm_elevation_memory()[7]==(double)elevation_peak);
        }
        accounted(); gm_elevation_tiles_destroy(owner); accounted(); track_peak=0;
    }
    gm_elevation_samples_release(s); empty();
}
int main(int argc,char **argv) {
    assert(argc==2);
    if (!strcmp(argv[1],"lifecycle")) lifecycle(); else if (!strcmp(argv[1],"directions")) directions();
    else if (!strcmp(argv[1],"wrapping")) wrapping(); else if (!strcmp(argv[1],"missing")) missing();
    else if (!strcmp(argv[1],"nodes")) nodes(); else if (!strcmp(argv[1],"reuse")) reuse();
    else if (!strcmp(argv[1],"local-update")) local_update(); else if (!strcmp(argv[1],"metadata")) metadata();
    else if (!strcmp(argv[1],"limits")) limits(); else if (!strcmp(argv[1],"budgets")) budgets();
    else if (!strcmp(argv[1],"cancellation")) cancellation(); else if (!strcmp(argv[1],"allocation")) allocation();
    else if (!strcmp(argv[1],"saturation")) saturation(); else if (!strcmp(argv[1],"observation")) observation(); else assert(0);
    if (getenv("GM_TILES_REPORT")) printf("{\"scenario\":\"%s\",\"faultSites\":[%u,%u,%u,%u],\"refusals\":%d,\"accountingChecks\":%u,\"peakBytes\":%zu,\"finalBytes\":%zu}\n",
        argv[1],fault_sites[0],fault_sites[1],fault_sites[2],fault_sites[3],failures,accounting_checks,(size_t)peak_bytes,(size_t)live_bytes);
    else puts("ok");
    return 0;
}
