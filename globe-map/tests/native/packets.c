#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "packets.h"
// Track successful requested allocations, including nested gm_select scratch.
typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation tracked[32768];
// Linker wrapping is invisible to the compiler's calloc side-effect model.
static volatile size_t live_bytes, peak_bytes;
static volatile int fail_after = -1, attempts, injected_failures;
static uint32_t fault_sites[5];
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void __real_free(void *pointer);
static void *remember(void *pointer, size_t bytes) {
    if (!pointer) return NULL;
    for (size_t i = 0; i < sizeof(tracked) / sizeof(*tracked); ++i)
        if (!tracked[i].pointer) {
            tracked[i] = (Allocation){pointer, bytes}; live_bytes += bytes;
            if (live_bytes > peak_bytes) peak_bytes = live_bytes;
            return pointer;
        }
    assert(0); return NULL;
}
void *__wrap_malloc(size_t bytes) {
    int reject = attempts++ == fail_after;
    if (reject) ++injected_failures;
    return reject ? NULL : remember(__real_malloc(bytes), bytes);
}
void *__wrap_calloc(size_t count, size_t bytes) {
    int reject = attempts++ == fail_after;
    if (reject) ++injected_failures;
    assert(!count || bytes <= SIZE_MAX / count);
    return reject ? NULL : remember(__real_calloc(count, bytes), count * bytes);
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (size_t i = 0; i < sizeof(tracked) / sizeof(*tracked); ++i)
        if (tracked[i].pointer == pointer) {
            live_bytes -= tracked[i].bytes; tracked[i] = (Allocation){0};
            __real_free(pointer); return;
        }
    assert(0);
}


// Private owner access creates exact tile fixtures and arithmetic exhaustion only.
#include "../../native/geometry.c"
#include "../../native/requests.c"
#include "../../native/packets.c"

static const GmTile roots[2] = {{0,0,0},{0,1,0}};
static GmGeometry *geometry(const GmTile *tiles, uint32_t count, double height) {
    GmGeometry *g = gm_geometry_create(height, 0); assert(g);
    geometry_account(g, -1);
    g->patches = count ? calloc(count, sizeof(*g->patches)) : NULL;
    assert(!count || g->patches); g->count = count;
    for (uint32_t i = 0; i < count; ++i) {
        GmTile tile = tiles[i]; uint32_t grid = tile.z + 2;
        GmMesh *mesh = gm_mesh_create(GM_EQUIRECTANGULAR, tile.z, tile.x, tile.y, grid, NULL, 0, height, NULL); assert(mesh);
        GmGeometryPatch *p = g->patches + i;
        *p = (GmGeometryPatch){.identity=++g->last_identity,.mesh=mesh,.z=tile.z,.x=tile.x,.y=tile.y,
            .grid=grid,.vertex_count=mesh->count,.index_count=mesh->index_count,.vertices=mesh->vertices,.indices=mesh->indices};
        memcpy(p->origin, mesh->origin, sizeof(p->origin));
        double rows = (double)(1u << tile.z);
        gm_tile_location(GM_EQUIRECTANGULAR, tile.x / (rows * 2), tile.y / rows, p->bounds);
        gm_tile_location(GM_EQUIRECTANGULAR, (tile.x + 1) / (rows * 2), (tile.y + 1) / rows, p->bounds + 2);
    }
    geometry_refresh(g); geometry_account(g, 1); return g;
}
static void selection(GmRequests *requests, const GmTile *tiles, uint32_t count) {
    assert(requests->count == 1);
    requests_account(requests, -1);
    RequestSlot *slot = requests->slots;
    free(slot->tiles); slot->tiles = count ? calloc(count, sizeof(*slot->tiles)) : NULL;
    assert(!count || slot->tiles); slot->count = count; slot->visible = 1;
    for (uint32_t i = 0; i < count; ++i) {
        slot->tiles[i].z=tiles[i].z;slot->tiles[i].x=tiles[i].x;slot->tiles[i].y=tiles[i].y;
    }
    requests_refresh(requests); requests_account(requests, 1);
}
static GmRequests *requests(const GmTile *tiles, uint32_t count) {
    GmRequests *r = gm_requests_create(); assert(r && gm_requests_add(r) == 1);
    selection(r, tiles, count); return r;
}
static GmImages *images(GmTilingScheme scheme, const GmTile *tiles, uint32_t count) {
    static const unsigned char context[] = "[\"fixture/{z}/{x}/{y}\",\"\"]";
    GmImages *r=gm_images_create(scheme,0,22,256,256,256,context,sizeof(context)-1);
    assert(r && !gm_images_update_tiles(r,tiles,count)); return r;
}
static uint32_t load(GmImages *r, GmTile tile) {
    assert(!gm_images_pump(r));
    const GmImagesCommand *commands=gm_images_commands(r);
    uint32_t count=gm_images_command_count(r), id=0;
    for(uint32_t i=0;i<count;++i)if(commands[i].operation==GM_IMAGES_START&&commands[i].z==tile.z
        &&commands[i].x==tile.x&&commands[i].y==tile.y){id=commands[i].id;break;}
    assert(id && !gm_images_start(r,id));
    assert(!gm_images_success(r,id) && !gm_images_settle(r,id));return id;
}
static void zero(void) {
    assert(!live_bytes);
    const double *m=gm_packets_memory();for(uint32_t i=0;i<7;++i)assert(m[i]==0);
    m=gm_geometry_memory();for(uint32_t i=0;i<4;++i)assert(m[i]==0);
    m=gm_mesh_memory();assert(m[0]==0&&m[1]==0);
    m=gm_images_memory();for(uint32_t i=0;i<6;++i)assert(m[i]==0);
    m=gm_requests_memory();for(uint32_t i=0;i<4;++i)assert(m[i]==0);
}
static void check_row(const GmPacket *row, const GmGeometryPatch *patch,
    GmTilingScheme scheme, GmImagesTile image, uint32_t index) {
    assert(row->id && row->index==index && row->patch_id==patch->identity && row->image_id==image.image);
    assert(row->mesh==patch->mesh && row->vertex_count==patch->vertex_count && row->index_count==patch->index_count);
    float *uv=gm_mesh_uv(patch->mesh,scheme,image.z,image.x,image.y);assert(uv);
    assert(!memcmp(row->uv,uv,(size_t)row->vertex_count*2*sizeof(float)));free(uv);
    double rows=ldexp(1.0,(int)image.z),cols=rows*(scheme==GM_EQUIRECTANGULAR?2:1),nw[2],se[2];
    gm_tile_location(scheme,image.x/cols,image.y/rows,nw);
    gm_tile_location(scheme,(image.x+1)/cols,(image.y+1)/rows,se);
    float projection[3]={0,0,0};
    if(scheme==GM_WEB_MERCATOR){projection[0]=(float)(nw[1]*3.14159265358979323846/180);
        projection[1]=(float)((nw[1]-se[1])*3.14159265358979323846/180);
        projection[2]=(float)(rows/(2*3.14159265358979323846));}
    float coverage[4]={(float)((nw[0]-patch->bounds[0])/(patch->bounds[2]-patch->bounds[0])),
        (float)((patch->bounds[1]-nw[1])/(patch->bounds[1]-patch->bounds[3])),
        (float)((se[0]-patch->bounds[0])/(patch->bounds[2]-patch->bounds[0])),
        (float)((patch->bounds[1]-se[1])/(patch->bounds[1]-patch->bounds[3]))};
    int32_t closed[2]={image.x+1==cols,image.y+1==rows};
    int32_t clip[4]={nw[0]>patch->bounds[0],nw[1]<patch->bounds[1],se[0]<patch->bounds[2],se[1]>patch->bounds[3]};
    double scale=ldexp(1.0,(int)image.image_z-(int)image.z);
    float transform[3]={(float)scale,(float)(image.x*scale-image.image_x),(float)(image.y*scale-image.image_y)};
    assert(!memcmp(row->projection,projection,sizeof(projection))&&!memcmp(row->coverage,coverage,sizeof(coverage)));
    assert(!memcmp(row->closed,closed,sizeof(closed))&&!memcmp(row->clip,clip,sizeof(clip)));
    assert(!memcmp(row->transform,transform,sizeof(transform)));
}
static void parity(void) {
    for(int scheme=GM_WEB_MERCATOR;scheme<=GM_EQUIRECTANGULAR;++scheme){
        uint32_t count=scheme==GM_EQUIRECTANGULAR?2:1;
        GmGeometry *g=geometry(roots,2,250);GmRequests *r=requests(roots,count);GmImages *im=images((GmTilingScheme)scheme,roots,count);
        for(uint32_t i=0;i<count;++i)load(im,roots[i]);
        GmPackets *p=gm_packets_create();assert(p);
        assert(gm_packets_prepare(p,g,im,r,1)==1 && gm_packets_count(p,0)==0 && gm_packets_count(p,1)==2);
        const GmPacket *rows=gm_packets_rows(p,1);uint32_t found=0;
        const GmImagesTile *resolved=gm_images_tiles(im);
        for(uint32_t i=0;i<2;++i)for(uint32_t j=0;j<count;++j){
            double b[4];packets_bounds((GmTilingScheme)scheme,roots[j],b);
            const double *a=g->patches[i].bounds;
            if(a[2]<=b[0]||a[0]>=b[2]||a[1]<=b[3]||a[3]>=b[1])continue;
            check_row(rows+found++,g->patches+i,(GmTilingScheme)scheme,resolved[j],i);
        }
        assert(found==2);uint32_t token=gm_packets_token(p);assert(token);
        int before=attempts;assert(!gm_packets_commit(p,token)&&attempts==before&&gm_packets_rows(p,0)==rows);
        gm_packets_destroy(p);gm_images_destroy(im);gm_requests_destroy(r);gm_geometry_destroy(g);zero();
    }
}
static void direct(void) {
    GmCamera *view=gm_camera_create(12,35,7000000,30,40,800,600,45);assert(view);
    for(int scheme=GM_WEB_MERCATOR;scheme<=GM_EQUIRECTANGULAR;++scheme){
        GmGeometry *g=gm_geometry_create(0,0);GmRequests *r=gm_requests_create();assert(g&&r&&gm_requests_add(r)==1);
        GmRequestsInput *input=gm_requests_reserve(r,sizeof(*input));assert(input);
        *input=(GmRequestsInput){.id=1,.visible=1};
        assert(!gm_requests_select(r,view,(GmTilingScheme)scheme,256,0,3,1,8,1,NULL,NULL,1));
        assert(!gm_geometry_select(g,view,1,8,1,NULL)&&gm_geometry_prepare(g,NULL)==1);
        GmImages *im=images((GmTilingScheme)scheme,NULL,0);assert(!gm_images_update_requests(im,r));
        for(;;){assert(!gm_images_pump(im));uint32_t n=gm_images_command_count(im),i=0;
            const GmImagesCommand *c=gm_images_commands(im);while(i<n&&c[i].operation!=GM_IMAGES_START)++i;
            if(i==n)break;
            GmTile tile={c[i].z,c[i].x,c[i].y};load(im,tile);
        }
        GmPackets *p=gm_packets_create();assert(p&&gm_packets_prepare(p,g,im,r,1)==1&&gm_packets_count(p,1)>0);
        const GmImagesTile *resolved=gm_images_tiles(im);const GmPacket *out=gm_packets_rows(p,1);
        uint32_t found=0;
        for(uint32_t i=0;i<g->count;++i)for(uint32_t j=0;j<gm_images_tile_count(im);++j){
            double b[4];packets_bounds((GmTilingScheme)scheme,(GmTile){resolved[j].z,resolved[j].x,resolved[j].y},b);
            const double *a=g->patches[i].bounds;
            if(a[2]<=b[0]||a[0]>=b[2]||a[1]<=b[3]||a[3]>=b[1])continue;
            check_row(out+found++,g->patches+i,(GmTilingScheme)scheme,resolved[j],i);
        }
        assert(found==gm_packets_count(p,1));assert(!gm_packets_commit(p,gm_packets_token(p)));
        assert(!gm_packets_prepare(p,g,im,r,1));
        gm_packets_destroy(p);gm_images_destroy(im);gm_requests_destroy(r);gm_geometry_destroy(g);
    }
    gm_camera_destroy(view);zero();
    const double *work=gm_packets_observe(0);for(uint32_t i=0;i<14;++i)assert(work[i]==0);
}
static void bindings(void) {
    GmGeometry *g=geometry(roots,2,0);GmRequests *r=requests(roots,2);GmImages *first=images(GM_EQUIRECTANGULAR,roots,2);
    load(first,roots[0]);load(first,roots[1]);GmPackets *p=gm_packets_create();assert(gm_packets_prepare(p,g,first,r,1)==1);
    assert(!gm_packets_commit(p,gm_packets_token(p)));GmPacket old=gm_packets_rows(p,0)[0];
    gm_images_destroy(first);gm_packets_clear(p);
    GmImages *second=images(GM_EQUIRECTANGULAR,roots,2);load(second,roots[0]);load(second,roots[1]);
    assert(gm_packets_prepare(p,g,second,r,1)==1);const GmPacket *row=gm_packets_rows(p,1);
    assert(row->image_id==old.image_id&&row->id>old.id&&row->mesh==old.mesh);
    gm_packets_destroy(p);gm_images_destroy(second);gm_requests_destroy(r);gm_geometry_destroy(g);zero();
}
static void reuse(void) {
    GmGeometry *g=geometry(roots,2,0);GmRequests *r=requests(roots,2);GmImages *im=images(GM_EQUIRECTANGULAR,roots,2);
    load(im,roots[0]);load(im,roots[1]);GmPackets *p=gm_packets_create();assert(p);
    const double *work=gm_packets_observe(1);assert(gm_packets_prepare(p,g,im,r,1)==1);
    uint32_t token=gm_packets_token(p);const GmPacket *rows=gm_packets_rows(p,1);
    double before[14];memcpy(before,work,sizeof(before));int allocs=attempts;
    assert(gm_packets_prepare(p,g,im,r,1)==1&&gm_packets_token(p)==token&&gm_packets_rows(p,1)==rows);
    assert(attempts==allocs&&work[3]==before[3]&&work[7]==before[7]&&work[9]==before[9]+1);
    assert(!gm_packets_commit(p,token));memcpy(before,work,sizeof(before));allocs=attempts;
    assert(!gm_packets_prepare(p,g,im,r,1)&&!gm_packets_token(p)&&attempts==allocs);
    assert(work[1]==before[1]+2&&work[2]==before[2]+2&&work[3]==before[3]&&work[7]==before[7]);
    gm_packets_observe(0);memcpy(before,work,sizeof(before));assert(!gm_packets_prepare(p,g,im,r,1));
    assert(!memcmp(before,work,sizeof(before)));
    gm_packets_destroy(p);gm_images_destroy(im);gm_requests_destroy(r);gm_geometry_destroy(g);zero();
}
static void fallback(void) {
    const GmTile child={1,1,0};GmGeometry *g=geometry(roots,2,0);GmRequests *r=requests(&child,1);
    GmImages *im=images(GM_EQUIRECTANGULAR,&child,1);uint32_t parent=load(im,roots[0]);
    GmPackets *p=gm_packets_create();assert(p&&gm_packets_prepare(p,g,im,r,1)==1);assert(!gm_packets_commit(p,gm_packets_token(p)));
    GmPacket before=gm_packets_rows(p,0)[0];assert(before.image_id==parent&&before.transform[0]==.5f);
    double uv_bytes=gm_packets_memory()[3];uint32_t child_id=load(im,child);
    assert(gm_packets_prepare(p,g,im,r,1)==1);
    const GmPacket *next=gm_packets_rows(p,1);assert(next->id==before.id&&next->uv==before.uv&&next->image_id==child_id);
    assert(next->transform[0]==1&&next->transform[1]==0&&next->transform[2]==0);
    assert(gm_packets_memory()[2]==1&&gm_packets_memory()[3]==uv_bytes);
    assert(gm_packets_rows(p,0)[0].image_id==parent);assert(!gm_packets_commit(p,gm_packets_token(p)));
    gm_packets_destroy(p);gm_images_destroy(im);gm_requests_destroy(r);gm_geometry_destroy(g);zero();
}
static void lifecycle(void) {
    GmGeometry *g=geometry(roots,2,0);GmRequests *r=requests(roots,2);GmImages *im=images(GM_EQUIRECTANGULAR,roots,2);
    load(im,roots[0]);load(im,roots[1]);GmPackets *p=gm_packets_create();assert(p&&gm_packets_prepare(p,g,im,r,1)==1);
    uint32_t token=gm_packets_token(p);const GmPacket *rows=gm_packets_rows(p,1);
    float first=rows[0].uv[0];gm_geometry_destroy(g);gm_images_destroy(im);gm_requests_destroy(r);
    assert(rows[0].uv[0]==first&&rows[0].mesh->references==1&&rows[0].mesh->vertices[0]==rows[0].mesh->vertices[0]);
    assert((size_t)(gm_packets_memory()[1]+gm_packets_memory()[3]+gm_mesh_memory()[1])==live_bytes);
    assert(!gm_packets_commit(p,token));assert(gm_packets_rows(p,0)==rows);
    gm_packets_clear(p);assert(gm_packets_count(p,0)==0&&gm_packets_count(p,1)==0);
    assert(gm_packets_commit(p,token)==GM_PACKETS_INVALID);gm_packets_destroy(p);zero();
}
static void transactions(void) {
    GmGeometry *a=geometry(roots,2,0),*b=geometry(roots,2,100),*c=geometry(roots,2,200);
    GmRequests *r=requests(roots,2);GmImages *im=images(GM_EQUIRECTANGULAR,roots,2);
    load(im,roots[0]);load(im,roots[1]);GmPackets *p=gm_packets_create();assert(p);
    assert(gm_packets_prepare(p,a,im,r,1)==1);uint32_t ta=gm_packets_token(p);assert(!gm_packets_commit(p,ta));
    const GmPacket *active=gm_packets_rows(p,0);uint32_t first_id=active[0].id;
    assert(gm_packets_prepare(p,b,im,r,1)==1);uint32_t tb=gm_packets_token(p);
    assert(gm_packets_prepare(p,c,im,r,1)==1);uint32_t tc=gm_packets_token(p);assert(tc>tb&&tb>ta);
    const GmPacket *pending=gm_packets_rows(p,1);uint32_t pending_id=pending[0].id;
    assert(gm_packets_commit(p,tb)==-1&&gm_packets_abort(p,tb)==-1&&gm_packets_rows(p,1)==pending&&gm_packets_rows(p,0)==active);
    assert(!gm_packets_prepare(p,a,im,r,1)&&!gm_packets_token(p)&&gm_packets_rows(p,0)==active);
    assert(gm_packets_commit(p,tc)==-1);
    assert(gm_packets_prepare(p,b,im,r,1)==1);assert(gm_packets_rows(p,1)[0].id>pending_id);
    uint32_t latest=gm_packets_token(p);int allocations=attempts;assert(!gm_packets_abort(p,latest)&&attempts==allocations);
    gm_packets_clear(p);assert(gm_packets_prepare(p,a,im,r,1)==1&&gm_packets_token(p)>latest&&gm_packets_rows(p,1)[0].id>first_id);
    gm_packets_destroy(p);gm_images_destroy(im);gm_requests_destroy(r);gm_geometry_destroy(a);gm_geometry_destroy(b);gm_geometry_destroy(c);zero();
}
static void ordering(void) {
    GmGeometry *g=geometry(roots,2,0);GmRequests *r=requests(roots,2);GmImages *im=images(GM_EQUIRECTANGULAR,roots,2);
    load(im,roots[0]);load(im,roots[1]);GmPackets *p=gm_packets_create();assert(p&&gm_packets_prepare(p,g,im,r,1)==1);
    GmPacket before[2];memcpy(before,gm_packets_rows(p,1),sizeof(before));assert(!gm_packets_commit(p,gm_packets_token(p)));
    GmGeometryPatch swap=g->patches[0];g->patches[0]=g->patches[1];g->patches[1]=swap;
    assert(gm_packets_prepare(p,g,im,r,1)==1);const GmPacket *rows=gm_packets_rows(p,1);
    assert(rows[0].id==before[1].id&&rows[1].id==before[0].id&&rows[0].index==0&&rows[1].index==1);
    assert(rows[0].uv==before[1].uv&&rows[1].uv==before[0].uv);assert(!gm_packets_commit(p,gm_packets_token(p)));
    selection(r,NULL,0);assert(gm_packets_prepare(p,g,im,r,1)==1&&gm_packets_count(p,1)==0);
    assert(gm_packets_count(p,0)==2);assert(!gm_packets_commit(p,gm_packets_token(p))&&gm_packets_count(p,0)==0);
    assert(gm_packets_memory()[2]==0&&gm_packets_memory()[3]==0);
    gm_packets_destroy(p);gm_images_destroy(im);gm_requests_destroy(r);gm_geometry_destroy(g);zero();
}
static void boundaries(void) {
    const GmTile tile={22,4194303,2097152};
    const GmTile patches[2]={{22,8388607,2097152},{22,0,2097152}};
    GmGeometry *g=geometry(patches,2,0);GmRequests *r=requests(&tile,1);GmImages *im=images(GM_WEB_MERCATOR,&tile,1);
    load(im,tile);GmPackets *p=gm_packets_create();assert(p&&gm_packets_prepare(p,g,im,r,1)==1);
    assert(gm_packets_count(p,1)==1);check_row(gm_packets_rows(p,1),g->patches,GM_WEB_MERCATOR,gm_images_tiles(im)[0],0);
    const GmPacket *row=gm_packets_rows(p,1);for(uint32_t i=0;i<row->vertex_count*2;++i)assert(isfinite(row->uv[i]));
    assert(row->closed[0]==1);gm_packets_destroy(p);gm_images_destroy(im);gm_requests_destroy(r);gm_geometry_destroy(g);zero();
    const GmTile polar={0,0,0};g=geometry(&polar,1,0);r=requests(&polar,1);im=images(GM_WEB_MERCATOR,&polar,1);
    load(im,polar);p=gm_packets_create();assert(gm_packets_prepare(p,g,im,r,1)==1);row=gm_packets_rows(p,1);
    assert(row->clip[1]&&row->clip[3]);assert(row->uv[row->vertex_count]<0);
    gm_packets_destroy(p);gm_images_destroy(im);gm_requests_destroy(r);gm_geometry_destroy(g);zero();
}
static void allocation(void) {
    for(uint32_t path=0;path<3;++path)for(int site=0;site<100;++site){
        GmGeometry *a=geometry(roots,2,0),*b=geometry(roots,2,100),*c=geometry(roots,2,200);
        if(path==2){geometry_account(c,-1);gm_mesh_destroy(c->patches[0].mesh);
            c->patches[0]=a->patches[0];assert(gm_mesh_retain(c->patches[0].mesh));
            geometry_refresh(c);geometry_account(c,1);}
        GmRequests *r=requests(roots,2);GmImages *im=images(GM_EQUIRECTANGULAR,roots,2);
        load(im,roots[0]);load(im,roots[1]);GmPackets *p=gm_packets_create();assert(p);
        assert(!gm_images_resolve_display(im,r,1));
        if(path){assert(gm_packets_prepare(p,a,im,r,1)==1);assert(!gm_packets_commit(p,gm_packets_token(p)));
            assert(gm_packets_prepare(p,b,im,r,1)==1);}
        const GmPacket *active=gm_packets_rows(p,0),*pending=gm_packets_rows(p,1);uint32_t token=gm_packets_token(p);
        uint32_t last_id=p->last_id,last_token=p->last_token;double memory[7];memcpy(memory,gm_packets_memory(),sizeof(memory));
        size_t before=live_bytes;int injected=injected_failures;attempts=0;fail_after=site;
        int status=gm_packets_prepare(p,c,im,r,1);fail_after=-1;
        if(status<0){++fault_sites[path];assert(status==GM_PACKETS_ALLOCATION&&injected_failures==injected+1);
            assert(live_bytes==before&&!memcmp(memory,gm_packets_memory(),sizeof(memory)));
            assert(gm_packets_rows(p,0)==active&&gm_packets_rows(p,1)==pending&&gm_packets_token(p)==token);
            assert(p->last_id==last_id&&p->last_token==last_token);assert(gm_packets_prepare(p,c,im,r,1)==1);}
        gm_packets_destroy(p);gm_images_destroy(im);gm_requests_destroy(r);gm_geometry_destroy(a);gm_geometry_destroy(b);gm_geometry_destroy(c);zero();
        if(status>=0)break;
        assert(site<99);
    }
    attempts=0;fail_after=0;assert(!gm_packets_create());fail_after=-1;++fault_sites[3];zero();
    assert(fault_sites[0]>5&&fault_sites[1]>5&&injected_failures==(int)(fault_sites[0]+fault_sites[1]+fault_sites[2]+fault_sites[3]));
}
static void resolution_failure(void) {
    GmGeometry *g=geometry(roots,2,0);GmRequests *r=requests(roots,1);GmImages *im=images(GM_EQUIRECTANGULAR,roots,2);
    load(im,roots[0]);load(im,roots[1]);GmPackets *p=gm_packets_create();assert(gm_packets_prepare(p,g,im,r,1)==1);
    uint32_t token=gm_packets_token(p);const GmPacket *pending=gm_packets_rows(p,1);selection(r,roots,2);
    size_t before=live_bytes;int rejected=injected_failures;attempts=0;fail_after=0;
    assert(gm_packets_prepare(p,g,im,r,1)==GM_PACKETS_ALLOCATION);fail_after=-1;
    assert(injected_failures==rejected+1&&live_bytes==before);++fault_sites[4];
    assert(gm_packets_token(p)==token&&gm_packets_rows(p,1)==pending);
    assert(gm_packets_prepare(p,g,im,r,1)==1&&gm_packets_count(p,1)==2);
    gm_packets_destroy(p);gm_images_destroy(im);gm_requests_destroy(r);gm_geometry_destroy(g);zero();
}
static void invalid(void) {
    assert(!gm_packets_rows(NULL,0)&&!gm_packets_count(NULL,0)&&!gm_packets_token(NULL));
    assert(gm_packets_error(NULL)==-1&&gm_packets_commit(NULL,1)==-1&&gm_packets_abort(NULL,1)==-1);
    gm_packets_clear(NULL);gm_packets_destroy(NULL);
    GmGeometry *g=geometry(roots,2,0);GmRequests *r=requests(roots,2);GmImages *im=images(GM_EQUIRECTANGULAR,roots,2);
    load(im,roots[0]);load(im,roots[1]);GmPackets *p=gm_packets_create();assert(gm_packets_prepare(p,g,im,r,1)==1);
    const GmPacket *before=gm_packets_rows(p,1);uint32_t token=gm_packets_token(p);size_t bytes=live_bytes;
    assert(gm_packets_prepare(p,NULL,im,r,1)==-1&&gm_packets_prepare(p,g,NULL,r,1)==-1);
    assert(gm_packets_prepare(p,g,im,NULL,1)==-1&&gm_packets_prepare(p,g,im,r,9)==-1);
    assert(gm_packets_commit(p,0)==-1&&gm_packets_abort(p,0)==-1);
    assert(!gm_packets_rows(p,2)&&!gm_packets_count(p,2));
    assert(gm_packets_rows(p,1)==before&&gm_packets_token(p)==token&&live_bytes==bytes);
    gm_packets_destroy(p);gm_images_destroy(im);gm_requests_destroy(r);gm_geometry_destroy(g);zero();
}
static void exhausted(void) {
    GmGeometry *a=geometry(roots,2,0),*b=geometry(roots,2,100);GmRequests *r=requests(roots,2);
    GmImages *im=images(GM_EQUIRECTANGULAR,roots,2);load(im,roots[0]);load(im,roots[1]);
    GmPackets *p=gm_packets_create();assert(gm_packets_prepare(p,a,im,r,1)==1);assert(!gm_packets_commit(p,gm_packets_token(p)));
    const GmPacket *active=gm_packets_rows(p,0);size_t before=live_bytes;
    uint32_t references=b->patches[1].mesh->references;b->patches[1].mesh->references=UINT32_MAX;
    assert(gm_packets_prepare(p,b,im,r,1)==GM_PACKETS_CAPACITY);b->patches[1].mesh->references=references;
    assert(gm_packets_rows(p,0)==active&&live_bytes==before);
    uint32_t token=p->last_token;p->last_token=UINT32_MAX;
    assert(gm_packets_prepare(p,b,im,r,1)==GM_PACKETS_CAPACITY);assert(!gm_packets_prepare(p,a,im,r,1));p->last_token=token;
    uint32_t id=p->last_id;p->last_id=UINT32_MAX;
    assert(gm_packets_prepare(p,b,im,r,1)==GM_PACKETS_CAPACITY);p->last_id=id;
    GmGeometryPatch swap=a->patches[0];a->patches[0]=a->patches[1];a->patches[1]=swap;
    PacketResource *resource=p->active->resources[0];references=resource->references;resource->references=UINT32_MAX;
    assert(gm_packets_prepare(p,a,im,r,1)==GM_PACKETS_CAPACITY);resource->references=references;
    assert(live_bytes==before&&gm_packets_rows(p,0)==active);assert(gm_packets_prepare(p,a,im,r,1)==1);
    assert(!packets_size(SIZE_MAX,2)&&!packets_size(1,SIZE_MAX)&&packets_size(0,SIZE_MAX));
    gm_packets_destroy(p);gm_images_destroy(im);gm_requests_destroy(r);gm_geometry_destroy(a);gm_geometry_destroy(b);zero();
}
int main(int argc,char **argv) {
    assert(argc==2);
    if(!strcmp(argv[1],"parity"))parity();else if(!strcmp(argv[1],"direct"))direct();
    else if(!strcmp(argv[1],"bindings"))bindings();else if(!strcmp(argv[1],"resolution-failure"))resolution_failure();else if(!strcmp(argv[1],"reuse"))reuse();
    else if(!strcmp(argv[1],"fallback"))fallback();else if(!strcmp(argv[1],"lifecycle"))lifecycle();
    else if(!strcmp(argv[1],"transactions"))transactions();else if(!strcmp(argv[1],"ordering"))ordering();
    else if(!strcmp(argv[1],"boundaries"))boundaries();else if(!strcmp(argv[1],"allocation"))allocation();
    else if(!strcmp(argv[1],"invalid"))invalid();else if(!strcmp(argv[1],"exhausted"))exhausted();else assert(0);
    zero();
    if(getenv("GM_PACKETS_REPORT"))printf("{\"scenario\":\"%s\",\"injected\":%d,\"initialFailures\":%u,\"replacementFailures\":%u,\"mixedFailures\":%u,\"createFailures\":%u,\"resolutionFailures\":%u,\"peakBytes\":%zu,\"finalBytes\":%zu}\n",argv[1],injected_failures,fault_sites[0],fault_sites[1],fault_sites[2],fault_sites[3],fault_sites[4],peak_bytes,live_bytes);
    else puts("ok");
    return 0;
}
