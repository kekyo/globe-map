// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "images.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

#define IMAGES_SAFE_INTEGER 9007199254740991.0
#define IMAGES_MAX_ZOOM 22u

typedef struct ImageContext ImageContext;
typedef struct ImageKey ImageKey;
typedef struct ImageResource ImageResource;
typedef struct ImageCommand ImageCommand;
struct ImageContext {
    ImageContext *next;
    uint64_t references;
    uint32_t id, length;
    unsigned char text[];
};
struct ImageKey {
    ImageKey *next, *hash_next;
    ImageContext *context;
    GmTile tile;
    ImageResource *image, *request, *failure;
    // Every resource node, including retired resources awaiting ACK, owns one
    // reference. A retry-only key can survive with zero references until pruned.
    uint32_t references;
    double attempts, due;
};
struct ImageCommand {
    ImageCommand *previous, *next;
    ImageResource *resource;
    uint32_t operation;
    int pending;
};
struct ImageResource {
    ImageResource *next, *hash_next, *lru_previous, *lru_next, *failure_previous, *failure_next;
    ImageKey *key;
    uint32_t id, started, cancelled, result;
    double generation;
    uint64_t used_visit, spatial_order;
    // Embedded links make cancellation/release/ACK allocation-free. A pending
    // command keeps this resource and its context alive after cache retirement.
    ImageCommand commands[4];
};
typedef union { size_t bytes; double alignment; void *pointer; } ImageAllocation;
typedef struct {
    GmTile *visible, *wanted;
    uint32_t visible_count, wanted_count, required_count, zoom, reduction;
    double budget;
    uint32_t *hash;
    size_t hash_capacity;
} ImagePlan;
struct GmImages {
    GmTilingScheme scheme;
    uint32_t minimum, maximum, last_context, last_resource;
    double concurrent, cached, retained, generation;
    ImageContext *contexts, *current;
    ImageKey *keys, **key_buckets;
    ImageResource *resources, **resource_buckets, *lru_first, *lru_last, *failure_first, *failure_last;
    ImageResource **spatial; // Accepted images in (context, quadtree preorder), independent of LRU.
    void *buckets;
    size_t bucket_capacity;
    uint32_t key_count, resource_count, image_count, request_count, failure_count;
    ImagePlan plan;
    ImageCommand *command_first, *command_last;
    GmImagesCommand *command_output;
    uint32_t command_count, command_capacity;
    GmImagesTile *tile_output;
    uint32_t tile_count, tile_capacity;
    uint32_t *used;
    uint32_t used_count, image_capacity;
    uint64_t used_visit;
    unsigned char *input;
    uint32_t input_capacity;
    int error, defer_parents;
    double info[12];
};
typedef char images_command_stride[(sizeof(GmImagesCommand)==32)?1:-1];
typedef char images_command_generation[(offsetof(GmImagesCommand,generation)==24)?1:-1];
typedef char images_tile_stride[(sizeof(GmImagesTile)==32)?1:-1];
static double images_memory[6], images_work[12];
static int images_observing;
static int images_status(GmImages *r,int status){if(r)r->error=status;return status;}
static void images_count(uint32_t index,double count){if(images_observing)images_work[index]+=count;}
static void *images_alloc(size_t count,size_t size){
    if(count && size>(SIZE_MAX-sizeof(ImageAllocation))/count)return NULL;
    size_t bytes=count*size+sizeof(ImageAllocation);
    ImageAllocation *p=calloc(1,bytes);if(!p)return NULL;
    p->bytes=bytes;images_memory[1]+=(double)bytes;return p+1;
}
static void images_free(void *pointer){
    if(!pointer)return;
    ImageAllocation *p=(ImageAllocation*)pointer-1;
    images_memory[1]-=(double)p->bytes;free(p);
}
static int images_product(size_t count,size_t size){return !count||size<=(SIZE_MAX-sizeof(ImageAllocation))/count;}
static int images_text(const unsigned char *text,uint32_t length){
    if(!text)return length==0;
    if(!length)return 0;
    for(uint32_t i=0;i<length;){
        unsigned char c=text[i++];if(c<128)continue;
        uint32_t remaining,code,minimum;
        if(c>=0xc2&&c<=0xdf){remaining=1;code=c&31u;minimum=0x80;}
        else if(c>=0xe0&&c<=0xef){remaining=2;code=c&15u;minimum=0x800;}
        else if(c>=0xf0&&c<=0xf4){remaining=3;code=c&7u;minimum=0x10000;}
        else return 0;
        if(remaining>length-i)return 0;
        while(remaining--){c=text[i++];if((c&0xc0u)!=0x80u)return 0;code=(code<<6)|(c&63u);}
        if(code<minimum||code>0x10ffff||(code>=0xd800&&code<=0xdfff))return 0;
    }
    return 1;
}
static uint32_t images_hash(GmTile tile){
    uint32_t h=tile.x*0x9e3779b1u ^ tile.y*0x85ebca6bu ^ tile.z*0xc2b2ae35u;
    h^=h>>16;h*=0x7feb352du;h^=h>>15;return h;
}
static int images_equal(GmTile a,GmTile b){return a.z==b.z&&a.x==b.x&&a.y==b.y;}
static int images_tile_valid(const GmImages *r,GmTile t){
    return t.z<=IMAGES_MAX_ZOOM&&t.y<(1u<<t.z)&&t.x<(1u<<t.z)*(r->scheme==GM_EQUIRECTANGULAR?2u:1u);
}
static GmTile images_ancestor(GmTile t,uint32_t z){uint32_t shift=t.z-z;return(GmTile){z,t.x>>shift,t.y>>shift};}
// Number tiles in quadtree preorder. Each tile and all of its descendants occupy
// one contiguous interval, including when several zoom levels have no cached image.
static uint64_t images_subtree_size(uint32_t z) {
    return ((UINT64_C(1) << (2 * (IMAGES_MAX_ZOOM - z + 1))) - 1) / 3;
}
static uint64_t images_spatial_order(GmTile tile) {
    uint64_t order = 0, size = images_subtree_size(tile.z);
    while (tile.z) {
        uint32_t quadrant = (tile.x & 1u) + 2 * (tile.y & 1u);
        order += 1 + quadrant * size;
        tile = images_ancestor(tile, tile.z - 1);
        size = 4 * size + 1;
    }
    return order + tile.x * size; // Equirectangular imagery has two roots.
}
static uint32_t images_lower_bound(const GmImages *r, const ImageContext *context, uint64_t order) {
    uint32_t low = 0, high = r->image_count;
    while (low < high) {
        uint32_t middle = low + (high - low) / 2;
        const ImageResource *p = r->spatial[middle];
        if (p->key->context->id < context->id || (p->key->context == context && p->spatial_order < order))
            low = middle + 1;
        else high = middle;
    }
    return low;
}
static size_t images_key_bucket(const GmImages *r,ImageContext *context,GmTile tile){
    return (images_hash(tile)^(context->id*0x9e3779b1u))&(r->bucket_capacity-1);
}
static ImageKey *images_key(const GmImages *r,ImageContext *context,GmTile tile,int observe){
    if(observe)images_count(3,1);
    if(!context||!r->bucket_capacity)return NULL;
    for(ImageKey *k=r->key_buckets[images_key_bucket(r,context,tile)];k;k=k->hash_next)
        if(k->context==context&&images_equal(k->tile,tile))return k;
    return NULL;
}
static ImageResource *images_resource(const GmImages *r,uint32_t id){
    if(!id||!r->bucket_capacity)return NULL;
    for(ImageResource *p=r->resource_buckets[id&(r->bucket_capacity-1)];p;p=p->hash_next)
        if(p->id==id)return p;
    return NULL;
}
static ImageContext *images_context(GmImages *r,const unsigned char *text,uint32_t length){
    if(!text)return NULL;
    for(ImageContext *c=r->contexts;c;c=c->next)
        if(c->length==length&&!memcmp(c->text,text,length)){
            if(c->references==UINT64_MAX){images_status(r,GM_IMAGES_CAPACITY);return NULL;}
            c->references++;return c;
        }
    size_t context_bytes=length;
    if(r->last_context==UINT32_MAX||context_bytes>SIZE_MAX-sizeof(ImageContext)-sizeof(ImageAllocation)){
        images_status(r,GM_IMAGES_CAPACITY);return NULL;
    }
    context_bytes+=sizeof(ImageContext);
    ImageContext *c=images_alloc(1,context_bytes);
    if(!c){images_status(r,GM_IMAGES_ALLOCATION);return NULL;}
    c->id=r->last_context+1;c->length=length;c->references=1;memcpy(c->text,text,length);
    c->next=r->contexts;r->contexts=c;images_memory[2]+=1;return c;
}
static void images_context_release(GmImages *r,ImageContext *c){
    if(!c||--c->references)return;
    ImageContext **p=&r->contexts;while(*p!=c)p=&(*p)->next;
    *p=c->next;images_memory[2]-=1;images_free(c);
}
static void images_key_maybe_free(GmImages *r,ImageKey *key){
    if(key->references||key->attempts)return;
    ImageKey **p=&r->keys;while(*p!=key)p=&(*p)->next;*p=key->next;
    p=&r->key_buckets[images_key_bucket(r,key->context,key->tile)];
    while(*p!=key)p=&(*p)->hash_next;
    *p=key->hash_next;r->key_count--;
    images_context_release(r,key->context);images_free(key);
}
static void images_resource_maybe_free(GmImages *r,ImageResource *p){
    ImageKey *key=p->key;
    if(key->request==p||key->image==p||key->failure==p)return;
    for(int i=0;i<4;++i)if(p->commands[i].pending)return;
    ImageResource **at=&r->resources;while(*at!=p)at=&(*at)->next;*at=p->next;
    at=&r->resource_buckets[p->id&(r->bucket_capacity-1)];
    while(*at!=p)at=&(*at)->hash_next;
    *at=p->hash_next;r->resource_count--;images_memory[3]-=1;images_free(p);
    key->references--;images_key_maybe_free(r,key);
}
static void images_enqueue(GmImages *r,ImageResource *p,uint32_t operation){
    ImageCommand *c=p->commands+operation-1;if(c->pending)return;
    c->resource=p;c->operation=operation;c->pending=1;c->previous=r->command_last;c->next=NULL;
    if(r->command_last)r->command_last->next=c;else r->command_first=c;
    r->command_last=c;r->command_count++;images_memory[4]+=1;
}
static void images_unqueue(GmImages *r,ImageCommand *c){
    if(!c->pending)return;
    if(c->previous)c->previous->next=c->next;else r->command_first=c->next;
    if(c->next)c->next->previous=c->previous;else r->command_last=c->previous;
    c->pending=0;c->previous=c->next=NULL;r->command_count--;images_memory[4]-=1;
}
static void images_lru_remove(GmImages *r,ImageResource *p){
    if(p->lru_previous)p->lru_previous->lru_next=p->lru_next;else r->lru_first=p->lru_next;
    if(p->lru_next)p->lru_next->lru_previous=p->lru_previous;else r->lru_last=p->lru_previous;
    p->lru_previous=p->lru_next=NULL;
}
static void images_lru_append(GmImages *r,ImageResource *p){
    p->lru_previous=r->lru_last;p->lru_next=NULL;
    if(r->lru_last)r->lru_last->lru_next=p;else r->lru_first=p;
    r->lru_last=p;
}
static void images_touch(GmImages *r,ImageResource *p){
    if(r->lru_last==p)return;
    images_lru_remove(r,p);images_lru_append(r,p);
}
static void images_release_image(GmImages *r,ImageResource *p){
    uint32_t at=images_lower_bound(r,p->key->context,p->spatial_order);
    images_lru_remove(r,p);p->key->image=NULL;r->image_count--;
    memmove(r->spatial+at,r->spatial+at+1,(size_t)(r->image_count-at)*sizeof(*r->spatial));
    images_enqueue(r,p,GM_IMAGES_RELEASE);images_count(10,1);
}
static void images_release_error(GmImages *r,ImageResource *p){
    if(p->failure_previous)p->failure_previous->failure_next=p->failure_next;else r->failure_first=p->failure_next;
    if(p->failure_next)p->failure_next->failure_previous=p->failure_previous;else r->failure_last=p->failure_previous;
    p->failure_previous=p->failure_next=NULL;p->key->failure=NULL;r->failure_count--;
    images_enqueue(r,p,GM_IMAGES_ERROR_RELEASE);
}
// One-based order in the current plan, or zero outside the viewport.
static uint32_t images_wanted_plan(const ImagePlan *plan,GmTile tile){
    if(!plan->wanted_count)return 0;
    size_t at=images_hash(tile)&(plan->hash_capacity-1);
    while(plan->hash[at]){
        if(images_equal(plan->wanted[plan->hash[at]-1],tile))return plan->hash[at];
        at=(at+1)&(plan->hash_capacity-1);
    }
    return 0;
}
static GmTile images_target(const GmImages *r,const ImagePlan *plan,GmTile tile){
    uint32_t zoom=tile.z<r->maximum?tile.z:r->maximum;
    uint32_t available=zoom>r->minimum?zoom-r->minimum:0;
    zoom-=plan->reduction<available?plan->reduction:available;
    return images_ancestor(tile,zoom);
}
static ImageResource *images_cached(const GmImages *r,GmTile tile){
    if(!r->current)return NULL;
    uint32_t maximum=tile.z<r->maximum?tile.z:r->maximum;
    if(maximum<r->minimum)return NULL;
    GmTile target=images_target(r,&r->plan,tile);
    // A finer image from an earlier view is useful only until the current
    // target arrives. Otherwise settled detail would depend on cache history.
    if(target.z<maximum){
        images_count(4,1);
        ImageKey *key=images_key(r,r->current,target,1);
        if(key&&key->image)return key->image;
    }
    for(uint32_t z=maximum;;--z){
        if(z!=target.z||z==maximum){
            images_count(4,1);
            ImageKey *key=images_key(r,r->current,images_ancestor(tile,z),1);
            if(key&&key->image)return key->image;
        }
        if(z==r->minimum)break;
    }
    return NULL;
}
// Optional MVT images are expensive to synthesize. Keep any existing fallback,
// but start a new one only while a selected child would otherwise be blank.
// The required prefix also covers mixed zooms where a parent is itself a target.
static int images_needed(const GmImages *r,GmTile tile,uint32_t order){
    if(!order)return 0;
    if(!r->defer_parents||order<=r->plan.required_count)return 1;
    ImageResource *cover=images_cached(r,tile);
    if(cover)return images_equal(cover->key->tile,tile);
    for(uint32_t i=0;i<4;++i){
        GmTile child={tile.z+1,2*tile.x+(i&1),2*tile.y+(i>>1)};
        uint32_t index=images_wanted_plan(&r->plan,child);
        if(!index||index>r->plan.required_count)continue;
        ImageKey *key=images_key(r,r->current,child,0);
        if(!key||!key->image)return 1;
    }
    return 0;
}
static int images_wanted(const GmImages *r,const ImageKey *key){
    return key->context==r->current&&images_needed(r,key->tile,images_wanted_plan(&r->plan,key->tile));
}
void gm_images_defer_parents(GmImages *r){
    if(r)r->defer_parents=1;
}
double gm_images_priority(const GmImages *r,uint32_t id){
    ImageResource *p=r?images_resource(r,id):NULL;
    if(!p||p->cancelled||p->generation!=r->generation)return INFINITY;
    GmTile tile=p->key->tile;
    uint32_t order=images_wanted_plan(&r->plan,tile);
    if(!images_needed(r,tile,order))return INFINITY;
    // Fill holes first, then refine already covered regions in centre-first order.
    return (double)order+(images_cached(r,tile)?r->plan.wanted_count:0);
}
static ImageResource *images_eviction(GmImages *r,const GmTile *incoming){
    // Skip the best currently displayed fallback until an already cached or
    // incoming planned image covers that region at an equally useful level.
    for(ImageResource *p=r->lru_first;p;p=p->lru_next){
        images_count(5,1);if(images_wanted(r,p->key))continue;
        if(p->key->context!=r->current)return p;
        GmTile image=p->key->tile;
        int protected=0;
        for(uint32_t i=0;i<r->plan.visible_count&&!protected;++i){
            GmTile tile=r->plan.visible[i];
            uint32_t common=tile.z<image.z?tile.z:image.z;
            if(!images_equal(images_ancestor(tile,common),images_ancestor(image,common)))continue;
            GmTile target=images_target(r,&r->plan,tile);
            if(!images_wanted_plan(&r->plan,target))continue;
            ImageResource *best=images_cached(r,tile);
            if(best!=p){
                if(image.z<=tile.z||(best&&best->key->tile.z>=target.z))continue;
                // The missing target is being drawn in pieces. An unrelated
                // arrival cannot replace the pixels covered by this descendant.
                tile=image;
            }
            uint32_t minimum=image.z<target.z?image.z:target.z;
            uint32_t maximum=tile.z<r->maximum?tile.z:r->maximum;
            int covered=0;
            for(uint32_t z=maximum;;--z){
                images_count(6,1);GmTile a=images_ancestor(tile,z);
                if(images_wanted_plan(&r->plan,a)){
                    ImageKey *key=images_key(r,r->current,a,1);
                    if((incoming&&images_equal(a,*incoming))||(key&&key->image)){covered=1;break;}
                }
                if(z==minimum)break;
            }
            if(!covered)protected=1;
        }
        if(!protected)return p;
    }
    return NULL;
}
static void images_trim(GmImages *r){
    while((double)r->image_count>r->plan.budget){
        ImageResource *old=images_eviction(r,NULL);
        if(!old)break; // The remaining fallbacks still cover visible tiles.
        images_release_image(r,old);
    }
}
static void images_plan_free(ImagePlan *plan){images_free(plan->visible);images_free(plan->wanted);images_free(plan->hash);memset(plan,0,sizeof(*plan));}
static void images_plan_add(ImagePlan *plan,GmTile tile,double limit){
    if((double)plan->wanted_count>=limit)return;
    size_t at=images_hash(tile)&(plan->hash_capacity-1);
    while(plan->hash[at]){
        if(images_equal(plan->wanted[plan->hash[at]-1],tile))return;
        at=(at+1)&(plan->hash_capacity-1);
    }
    plan->wanted[plan->wanted_count]=tile;plan->hash[at]=++plan->wanted_count;
}
static int images_plan_build(GmImages *r,const GmTile *tiles,uint32_t count,ImageContext *context,ImagePlan *out){
    if(count&&!tiles)return GM_IMAGES_INVALID;
    if(count>UINT32_MAX/3||!images_product(count,sizeof(GmTile))||!images_product((size_t)count*3,sizeof(GmTile)))return GM_IMAGES_CAPACITY;
    ImagePlan plan={0};plan.zoom=r->minimum;plan.budget=r->retained;
    for(uint32_t i=0;i<count;++i){
        if(!images_tile_valid(r,tiles[i]))return GM_IMAGES_INVALID;
        if(tiles[i].z>plan.zoom)plan.zoom=tiles[i].z;
    }
    if(plan.zoom>r->maximum)plan.zoom=r->maximum;
    if(count){
        size_t capacity=8;
        while(capacity<(size_t)count*6){if(capacity>SIZE_MAX/2)return GM_IMAGES_CAPACITY;capacity*=2;}
        if(!images_product(capacity,sizeof(uint32_t)))return GM_IMAGES_CAPACITY;
        plan.visible=images_alloc(count,sizeof(GmTile));plan.wanted=images_alloc((size_t)count*3,sizeof(GmTile));
        plan.hash=images_alloc(capacity,sizeof(uint32_t));plan.hash_capacity=capacity;
        if(!plan.visible||!plan.wanted||!plan.hash){images_plan_free(&plan);return GM_IMAGES_ALLOCATION;}
        memcpy(plan.visible,tiles,(size_t)count*sizeof(GmTile));plan.visible_count=count;
        // Coarsen each tile relative to its source-limited demand, retaining all
        // minimum-zoom ancestors first. A shared absolute ceiling would preserve
        // distant detail while disproportionately reducing foreground density.
        // Only after that coverage fits do optional parents consume spare slots.
        for(;;){
            memset(plan.hash,0,capacity*sizeof(uint32_t));plan.wanted_count=0;
            for(uint32_t i=0;i<count;++i)if(tiles[i].z>=r->minimum)images_plan_add(&plan,images_ancestor(tiles[i],r->minimum),INFINITY);
            for(uint32_t i=0;i<count;++i)if(tiles[i].z>=r->minimum)images_plan_add(&plan,images_target(r,&plan,tiles[i]),INFINITY);
            if((double)plan.wanted_count<=r->cached||plan.zoom==r->minimum)break;
            --plan.zoom;++plan.reduction;
        }
        if((double)plan.wanted_count>r->cached)plan.wanted_count=(uint32_t)r->cached;
        // Grow for the current view's roots and targets. Optional parents and
        // offscreen history must not grow the cache beyond this working set.
        if(context)plan.budget=fmax(plan.budget,(double)plan.wanted_count);
        memset(plan.hash,0,capacity*sizeof(uint32_t));
        uint32_t wanted=plan.wanted_count;plan.wanted_count=0;
        for(uint32_t i=0;i<wanted;++i)images_plan_add(&plan,plan.wanted[i],plan.budget);
        plan.required_count=plan.wanted_count;
        for(uint32_t i=0;i<count;++i)if(tiles[i].z>r->minimum){
            uint32_t z=images_target(r,&plan,tiles[i]).z;
            if(z>r->minimum)--z;
            images_plan_add(&plan,images_ancestor(tiles[i],z),plan.budget);
        }
        if(!context){memset(plan.hash,0,capacity*sizeof(uint32_t));plan.wanted_count=0;}
    }
    *out=plan;return GM_IMAGES_OK;
}
static void images_abort(GmImages *r,ImageResource *p){
    if(p->cancelled)return;
    p->cancelled=1;images_enqueue(r,p,GM_IMAGES_ABORT);images_count(8,1);
}
static void images_prune(GmImages *r,int all){
    for(ImageKey *key=r->keys,*next;key;key=next){
        next=key->next;
        if(all||!images_wanted(r,key)){
            if(key->request)images_abort(r,key->request);
            if(key->failure)images_release_error(r,key->failure);
            key->attempts=key->due=0;images_key_maybe_free(r,key);
        }
    }
}
GmImages *gm_images_create(GmTilingScheme scheme,uint32_t minimum,uint32_t maximum,double concurrent,double cached,double retained,const unsigned char *context,uint32_t bytes){
    if((scheme!=GM_WEB_MERCATOR&&scheme!=GM_EQUIRECTANGULAR)||minimum>maximum||maximum>IMAGES_MAX_ZOOM||
       !isfinite(concurrent)||concurrent<1||floor(concurrent)!=concurrent||!isfinite(cached)||floor(cached)!=cached||
       !isfinite(retained)||floor(retained)!=retained||retained<(scheme==GM_EQUIRECTANGULAR?2:1)||
       retained>cached||!images_text(context,bytes))return NULL;
    GmImages *r=images_alloc(1,sizeof(*r));if(!r)return NULL;
    images_memory[0]+=1;r->scheme=scheme;r->minimum=minimum;r->maximum=maximum;r->concurrent=concurrent;
    r->cached=cached;r->retained=retained;r->plan.budget=retained;r->plan.zoom=maximum;
    r->current=images_context(r,context,bytes);
    if(context&&!r->current){gm_images_destroy(r);return NULL;}
    if(r->current)r->last_context=r->current->id;
    return r;
}
void *gm_images_reserve(GmImages *r,uint32_t bytes){
    if(!r)return NULL;
    if(bytes<=r->input_capacity){images_status(r,0);return r->input;}
    unsigned char *p=images_alloc(bytes,1);if(!p){images_status(r,GM_IMAGES_ALLOCATION);return NULL;}
    if(r->input_capacity)memcpy(p,r->input,r->input_capacity);
    images_memory[5]+=(double)bytes-r->input_capacity;
    images_free(r->input);r->input=p;r->input_capacity=bytes;images_status(r,0);return p;
}
int gm_images_update_tiles(GmImages *r,const GmTile *tiles,uint32_t count){
    if(!r)return GM_IMAGES_INVALID;
    images_count(0,1);images_count(1,count);ImagePlan plan;
    int status=images_plan_build(r,tiles,count,r->current,&plan);if(status)return images_status(r,status);
    images_count(2,plan.wanted_count);images_plan_free(&r->plan);r->plan=plan;
    images_prune(r,0);images_trim(r);return images_status(r,0);
}
int gm_images_update_requests(GmImages *r,const GmRequests *requests){
    if(!r||!requests)return images_status(r,GM_IMAGES_INVALID);
    return gm_images_update_tiles(r,gm_requests_union(requests),(uint32_t)gm_requests_info(requests)[1]);
}
int gm_images_set_context(GmImages *r,const unsigned char *text,uint32_t bytes){
    if(!r||!images_text(text,bytes))return images_status(r,GM_IMAGES_INVALID);
    if((!text&&!r->current)||(text&&r->current&&r->current->length==bytes&&!memcmp(text,r->current->text,bytes)))return images_status(r,GM_IMAGES_UNCHANGED);
    if(r->generation>=IMAGES_SAFE_INTEGER)return images_status(r,GM_IMAGES_CAPACITY);
    ImageContext *context=images_context(r,text,bytes);if(text&&!context)return r->error;
    ImagePlan plan;int status=images_plan_build(r,r->plan.visible,r->plan.visible_count,context,&plan);
    if(status){images_context_release(r,context);return images_status(r,status);}
    ImageContext *old=r->current;r->current=context;if(context&&context->id>r->last_context)r->last_context=context->id;
    r->generation++;images_plan_free(&r->plan);r->plan=plan;images_prune(r,1);images_trim(r);images_context_release(r,old);
    return images_status(r,0);
}

typedef struct { ImageKey *key; ImageResource *resource; int new_key; } ImagePending;
static int images_eligible(GmImages *r,GmTile tile){
    ImageKey *key=images_key(r,r->current,tile,1);
    return (!key||(!key->image&&!key->request&&!key->failure))&&
        (!r->defer_parents||images_needed(r,tile,images_wanted_plan(&r->plan,tile)))&&
        ((double)r->image_count<r->plan.budget||images_eviction(r,&tile)!=NULL);
}
int gm_images_pump(GmImages *r){
    if(!r)return GM_IMAGES_INVALID;
    if(!r->current)return images_status(r,0);
    uint32_t count=0;
    for(uint32_t i=0;i<r->plan.wanted_count&&(double)r->request_count+count<r->concurrent;++i)
        if(images_eligible(r,r->plan.wanted[i]))++count;
    if(!count)return images_status(r,0);
    if(count>UINT32_MAX-r->last_resource||count>UINT32_MAX-r->resource_count||
       r->resource_count+count>UINT32_MAX/4||count>UINT32_MAX-r->key_count||
       count>UINT64_MAX-r->current->references||!images_product(count,sizeof(ImagePending)))return images_status(r,GM_IMAGES_CAPACITY);
    uint32_t total=r->resource_count+count, command_capacity=r->command_capacity;
    size_t bucket_capacity=r->bucket_capacity?r->bucket_capacity:16;
    while(bucket_capacity<(size_t)total*2){if(bucket_capacity>SIZE_MAX/2)return images_status(r,GM_IMAGES_CAPACITY);bucket_capacity*=2;}
    if(bucket_capacity>SIZE_MAX/(2*sizeof(void*))||!images_product(bucket_capacity,2*sizeof(void*)))return images_status(r,GM_IMAGES_CAPACITY);
    if(command_capacity<total*4)command_capacity=total*4;
    if(!images_product(command_capacity,sizeof(GmImagesCommand)))return images_status(r,GM_IMAGES_CAPACITY);
    // Prepare every new node/index/output capacity before publishing any start.
    // Four embedded actions per live resource also reserve enough output for
    // later abort/retirement/ACK operations without allocating during callbacks.
    ImagePending *pending=images_alloc(count,sizeof(*pending));
    void *buckets=r->buckets;
    GmImagesCommand *output=r->command_output;
    if(bucket_capacity!=r->bucket_capacity)buckets=images_alloc(bucket_capacity,2*sizeof(void*));
    if(command_capacity!=r->command_capacity)output=images_alloc(command_capacity,sizeof(*output));
    int status=GM_IMAGES_ALLOCATION;uint32_t prepared=0;
    if(!pending||!buckets||!output)goto failure;
    for(uint32_t i=0;i<r->plan.wanted_count&&prepared<count;++i){
        GmTile tile=r->plan.wanted[i];if(!images_eligible(r,tile))continue;
        ImageKey *key=images_key(r,r->current,tile,0);int new_key=!key;
        if(key&&key->references==UINT32_MAX){status=GM_IMAGES_CAPACITY;goto failure;}
        if(new_key){key=images_alloc(1,sizeof(*key));if(!key)goto failure;key->context=r->current;key->tile=tile;}
        ImageResource *p=images_alloc(1,sizeof(*p));
        if(!p){if(new_key)images_free(key);goto failure;}
        p->key=key;p->id=r->last_resource+prepared+1;p->generation=r->generation;
        pending[prepared++]=(ImagePending){key,p,new_key};
    }
    // No fallible operation remains below: index replacement and node linking
    // publish the batch together, with no full clone of the existing image state.
    if(bucket_capacity!=r->bucket_capacity){
        images_free(r->buckets);r->buckets=buckets;r->bucket_capacity=bucket_capacity;
        r->key_buckets=buckets;r->resource_buckets=(ImageResource**)((ImageKey**)buckets+bucket_capacity);
        for(ImageKey *key=r->keys;key;key=key->next){size_t at=images_key_bucket(r,key->context,key->tile);key->hash_next=r->key_buckets[at];r->key_buckets[at]=key;}
        for(ImageResource *p=r->resources;p;p=p->next){size_t at=p->id&(bucket_capacity-1);p->hash_next=r->resource_buckets[at];r->resource_buckets[at]=p;}
    }
    if(output!=r->command_output){images_free(r->command_output);r->command_output=output;r->command_capacity=command_capacity;}
    for(uint32_t i=0;i<prepared;++i){
        ImageKey *key=pending[i].key;ImageResource *p=pending[i].resource;
        if(pending[i].new_key){
            key->context->references++;key->next=r->keys;r->keys=key;r->key_count++;
            size_t at=images_key_bucket(r,key->context,key->tile);key->hash_next=r->key_buckets[at];r->key_buckets[at]=key;
        }
        key->references++;key->request=p;p->next=r->resources;r->resources=p;
        size_t at=p->id&(r->bucket_capacity-1);p->hash_next=r->resource_buckets[at];r->resource_buckets[at]=p;
        r->resource_count++;r->request_count++;images_memory[3]+=1;images_enqueue(r,p,GM_IMAGES_START);
    }
    r->last_resource+=prepared;images_free(pending);return images_status(r,0);
 failure:
    for(uint32_t i=0;i<prepared;++i){if(pending[i].new_key)images_free(pending[i].key);images_free(pending[i].resource);}
    images_free(pending);if(buckets!=r->buckets)images_free(buckets);if(output!=r->command_output)images_free(output);
    return images_status(r,status);
}
int gm_images_settle(GmImages *r,uint32_t id){
    if(!r)return GM_IMAGES_INVALID;
    ImageResource *p=images_resource(r,id);
    if(!p||p->key->request!=p)return images_status(r,GM_IMAGES_UNCHANGED);
    p->key->request=NULL;r->request_count--;
    images_unqueue(r,p->commands+GM_IMAGES_START-1);images_unqueue(r,p->commands+GM_IMAGES_ABORT-1);
    images_resource_maybe_free(r,p);return images_status(r,0);
}
int gm_images_start(GmImages *r,uint32_t id){
    if(!r)return GM_IMAGES_INVALID;
    ImageResource *p=images_resource(r,id);
    if(!p||p->key->request!=p)return images_status(r,GM_IMAGES_DROP);
    if(p->started)return images_status(r,GM_IMAGES_UNCHANGED);
    if(p->cancelled||p->generation!=r->generation||!images_wanted(r,p->key)){
        gm_images_settle(r,id);return images_status(r,GM_IMAGES_DROP);
    }
    images_unqueue(r,p->commands+GM_IMAGES_START-1);p->started=1;images_count(7,1);return images_status(r,0);
}
static int images_response(GmImages *r,uint32_t id,uint32_t result,ImageResource **out){
    ImageResource *p=images_resource(r,id);
    if(!p||p->key->request!=p||!p->started)return GM_IMAGES_INVALID;
    if(p->result)return p->result==result?GM_IMAGES_UNCHANGED:p->result==3?GM_IMAGES_DROP:GM_IMAGES_INVALID;
    if(p->cancelled||p->generation!=r->generation||!images_wanted(r,p->key)){p->result=3;return GM_IMAGES_DROP;}
    *out=p;return GM_IMAGES_OK;
}
int gm_images_success(GmImages *r,uint32_t id){
    if(!r)return GM_IMAGES_INVALID;
    ImageResource *p;int status=images_response(r,id,1,&p);if(status)return images_status(r,status);
    ImageResource *old=(double)r->image_count>=r->plan.budget?images_eviction(r,&p->key->tile):NULL;
    if((double)r->image_count>=r->plan.budget&&!old){p->result=3;return images_status(r,GM_IMAGES_DROP);}
    uint32_t needed=r->image_count+(old?0:1);
    if(!needed||!images_product(needed,sizeof(uint32_t)))return images_status(r,GM_IMAGES_CAPACITY);
    uint32_t capacity=r->image_capacity;
    if(needed>capacity){
        capacity=capacity&&capacity<=UINT32_MAX/2?capacity*2:needed;if(capacity<needed)capacity=needed;
        if(!images_product(capacity,sizeof(uint32_t))||!images_product(capacity,sizeof(*r->spatial)))return images_status(r,GM_IMAGES_CAPACITY);
        uint32_t *used=images_alloc(capacity,sizeof(*used));
        ImageResource **spatial=images_alloc(capacity,sizeof(*spatial));
        if(!used||!spatial){images_free(used);images_free(spatial);return images_status(r,GM_IMAGES_ALLOCATION);}
        if(r->used_count)memcpy(used,r->used,(size_t)r->used_count*sizeof(uint32_t));
        if(r->image_count)memcpy(spatial,r->spatial,(size_t)r->image_count*sizeof(*spatial));
        images_free(r->used);images_free(r->spatial);r->used=used;r->spatial=spatial;r->image_capacity=capacity;
    }
    if(old)images_release_image(r,old);
    p->spatial_order=images_spatial_order(p->key->tile);
    uint32_t at=images_lower_bound(r,p->key->context,p->spatial_order);
    memmove(r->spatial+at+1,r->spatial+at,(size_t)(r->image_count-at)*sizeof(*r->spatial));
    r->spatial[at]=p;
    p->result=1;p->key->image=p;r->image_count++;images_lru_append(r,p);
    if(r->defer_parents&&r->plan.wanted_count>r->plan.required_count){
        // Stop in-flight optional parents as soon as coverage changes. Do not
        // cancel the image being admitted or revoke an already published bitmap.
        for(uint32_t i=r->plan.required_count;i<r->plan.wanted_count;++i){
            ImageKey *key=images_key(r,r->current,r->plan.wanted[i],0);
            if(!key||key->image||images_needed(r,key->tile,i+1))continue;
            if(key->request)images_abort(r,key->request);
            if(key->failure)images_release_error(r,key->failure);
        }
    }
    p->key->attempts=p->key->due=0;images_count(9,1);images_trim(r);return images_status(r,0);
}
int gm_images_failure(GmImages *r,uint32_t id,double now,double random){
    if(!r||!isfinite(now)||!isfinite(random)||random<0||random>=1)return images_status(r,GM_IMAGES_INVALID);
    ImageResource *p;int status=images_response(r,id,2,&p);if(status)return images_status(r,status);
    double attempts=p->key->attempts+1, exponent=attempts-1;
    if(exponent>6)exponent=6;
    double delay=500*pow(2,exponent);if(delay>30000)delay=30000;
    double due=now+delay*(.8+random*.2);if(!isfinite(due))return images_status(r,GM_IMAGES_INVALID);
    p->result=2;p->key->attempts=attempts;p->key->due=due;p->key->failure=p;
    p->failure_previous=r->failure_last;p->failure_next=NULL;
    if(r->failure_last)r->failure_last->failure_next=p;else r->failure_first=p;
    r->failure_last=p;r->failure_count++;return images_status(r,0);
}
int gm_images_ack(GmImages *r,uint32_t operation,uint32_t id){
    if(!r||operation<GM_IMAGES_ABORT||operation>GM_IMAGES_ERROR_RELEASE)return images_status(r,GM_IMAGES_INVALID);
    ImageResource *p=images_resource(r,id);
    if(!p||!p->commands[operation-1].pending)return images_status(r,GM_IMAGES_UNCHANGED);
    images_unqueue(r,p->commands+operation-1);images_resource_maybe_free(r,p);return images_status(r,0);
}
int gm_images_tick(GmImages *r,double now){
    if(!r||!isfinite(now))return images_status(r,GM_IMAGES_INVALID);
    for(ImageResource *p=r->failure_first,*next;p;p=next){
        next=p->failure_next;if(p->key->due<=now&&images_wanted(r,p->key))images_release_error(r,p);
    }
    return images_status(r,0);
}
int gm_images_retry(GmImages *r){
    if(!r)return GM_IMAGES_INVALID;
    while(r->failure_first)images_release_error(r,r->failure_first);
    for(ImageKey *key=r->keys,*next;key;key=next){next=key->next;key->attempts=key->due=0;images_key_maybe_free(r,key);}
    return images_status(r,0);
}
int gm_images_invalidate(GmImages *r,int all){
    if(!r||(all!=0&&all!=1))return images_status(r,GM_IMAGES_INVALID);
    if(r->generation>=IMAGES_SAFE_INTEGER)return images_status(r,GM_IMAGES_CAPACITY);
    r->generation++;images_prune(r,1);
    for(ImageResource *p=r->lru_first,*next;p;p=next){next=p->lru_next;if(all||p->key->context==r->current)images_release_image(r,p);}
    return images_status(r,0);
}
int gm_images_error(const GmImages *r){return r?r->error:GM_IMAGES_INVALID;}
uint32_t gm_images_command_count(const GmImages *r){return r?r->command_count:0;}
const GmImagesCommand *gm_images_commands(GmImages *r){
    if(!r)return NULL;
    uint32_t count=0;
    for(ImageCommand *c=r->command_first;c;c=c->next){ImageResource *p=c->resource;
        r->command_output[count++]=(GmImagesCommand){c->operation,p->id,p->key->context->id,p->key->tile.z,p->key->tile.x,p->key->tile.y,p->generation};}
    return r->command_output;
}
const double *gm_images_info(const GmImages *r){
    if(!r)return NULL;
    double *info=((GmImages*)r)->info;
    info[0]=r->current?r->current->id:0;info[1]=r->generation;info[2]=r->plan.visible_count;info[3]=r->plan.wanted_count;
    info[4]=r->image_count;info[5]=r->request_count;info[6]=r->failure_count;info[7]=r->plan.zoom;
    info[8]=info[9]=0;info[10]=INFINITY;info[11]=r->failure_last?r->failure_last->id:0;
    for(ImageResource *p=r->lru_first;p;p=p->lru_next)if(p->key->context==r->current)info[8]+=1;
    for(uint32_t i=0;i<r->plan.wanted_count;++i){ImageKey *key=images_key(r,r->current,r->plan.wanted[i],0);
        if((!key||(!key->image&&!key->failure))&&images_needed(r,r->plan.wanted[i],i+1))info[9]=1;
        if(key&&key->failure&&key->due<info[10])info[10]=key->due;
    }
    return info;
}
typedef struct {
    GmImages *owner;
    GmImagesTile *rows;
    uint64_t count;
    uint32_t display;
    int usage;
} ImageCoverage;
static void images_emit(ImageCoverage *coverage, GmTile tile, ImageResource *p) {
    if (!p) return;
    GmImages *r = coverage->owner;
    if (coverage->rows || coverage->usage) images_touch(r, p);
    if (coverage->usage) {
        if (p->used_visit != r->used_visit) {
            p->used_visit = r->used_visit;
            r->used[r->used_count++] = p->id;
        }
        return;
    }
    if (coverage->rows) {
        GmTile image = p->key->tile;
        coverage->rows[coverage->count] = (GmImagesTile){coverage->display, tile.z, tile.x, tile.y,
            p->id, image.z, image.x, image.y};
        images_count(11, 1);
    }
    ++coverage->count;
}
static void images_cover_descendants(ImageCoverage *coverage, GmTile tile, uint64_t order, uint64_t size,
                                     uint32_t *at, ImageResource *fallback) {
    GmImages *r = coverage->owner;
    ImageResource *next = *at < r->image_count ? r->spatial[*at] : NULL;
    if (next && next->key->context == r->current && next->spatial_order == order) {
        fallback = next;
        ++*at;
        next = *at < r->image_count ? r->spatial[*at] : NULL;
    }
    if (!next || next->key->context != r->current || next->spatial_order >= order + size) {
        images_emit(coverage, tile, fallback);
        return;
    }
    // Only subdivide along paths to resident images. Empty siblings sample the
    // inherited ancestor, or remain uncovered when there is no such image.
    uint64_t child_size = size / 4;
    for (uint32_t q = 0; q < 4; ++q) {
        GmTile child = {tile.z + 1, 2 * tile.x + (q & 1u), 2 * tile.y + q / 2};
        images_cover_descendants(coverage, child, order + 1 + q * child_size, child_size, at, fallback);
    }
}
static void images_cover(ImageCoverage *coverage, GmTile tile) {
    GmImages *r = coverage->owner;
    if (!r->current || !r->image_count || tile.z < r->minimum) return;
    ImageResource *best = images_cached(r, tile);
    if (tile.z >= r->maximum || (best && best->key->tile.z >= images_target(r, &r->plan, tile).z)) {
        images_emit(coverage, tile, best);
        return;
    }
    uint64_t order = images_spatial_order(tile);
    uint32_t at = images_lower_bound(r, r->current, order);
    images_cover_descendants(coverage, tile, order, images_subtree_size(tile.z), &at, best);
}
static int images_resolve(GmImages *r,const void *tiles,uint32_t count,size_t stride,uint32_t display){
    if(!r||(count&&!tiles))return images_status(r,GM_IMAGES_INVALID);
    if(!images_product(count,sizeof(GmImagesTile)))return images_status(r,GM_IMAGES_CAPACITY);
    // Preflight the disjoint rows before touching the LRU or replacing the last output.
    ImageCoverage coverage={.owner=r,.display=display};
    for(uint32_t i=0;i<count;++i){
        GmTile tile;memcpy(&tile,(const unsigned char*)tiles+(size_t)i*stride,sizeof(tile));
        if(!images_tile_valid(r,tile))return images_status(r,GM_IMAGES_INVALID);
        images_cover(&coverage,tile);
        if(coverage.count>UINT32_MAX||!images_product((size_t)coverage.count,sizeof(GmImagesTile)))return images_status(r,GM_IMAGES_CAPACITY);
    }
    if(coverage.count>r->tile_capacity){
        GmImagesTile *output=images_alloc((size_t)coverage.count,sizeof(*output));
        if(!output)return images_status(r,GM_IMAGES_ALLOCATION);
        images_free(r->tile_output);r->tile_output=output;r->tile_capacity=(uint32_t)coverage.count;
    }
    coverage.count=0;coverage.rows=r->tile_output;
    for(uint32_t i=0;i<count;++i){
        GmTile tile;memcpy(&tile,(const unsigned char*)tiles+(size_t)i*stride,sizeof(tile));
        images_cover(&coverage,tile);
    }
    r->tile_count=(uint32_t)coverage.count;return images_status(r,0);
}
int gm_images_resolve_tiles(GmImages *r,const GmTile *tiles,uint32_t count){return images_resolve(r,tiles,count,sizeof(*tiles),0);}
int gm_images_resolve_display(GmImages *r,const GmRequests *requests,uint32_t display){
    GmRequestsDisplay view;
    if(!r||!gm_requests_display(requests,display,&view))return images_status(r,GM_IMAGES_INVALID);
    return images_resolve(r,view.tiles,view.visible?view.count:0,sizeof(GmRequestsTile),display);
}
static int images_usage(GmImages *r,const GmRequests *requests,uint32_t display){
    if(!r||!requests)return images_status(r,GM_IMAGES_INVALID);
    if(r->used_visit==UINT64_MAX)return images_status(r,GM_IMAGES_CAPACITY);
    ++r->used_visit;r->used_count=0;
    ImageCoverage coverage={.owner=r,.usage=1};
    for(uint32_t i=0;i<gm_requests_display_count(requests);++i){
        GmRequestsDisplay view;gm_requests_display_at(requests,i,&view);if(!view.visible || (display && display!=view.id))continue;
        for(uint32_t j=0;j<view.count;++j){
            const GmRequestsTile *t=view.tiles+j;GmTile tile={t->z,t->x,t->y};
            images_cover(&coverage,tile);
        }
    }
    return images_status(r,0);
}
int gm_images_prepare_usage(GmImages *r,const GmRequests *requests){
    return images_usage(r,requests,0);
}
int gm_images_prepare_display_usage(GmImages *r,const GmRequests *requests,uint32_t display){
    return images_usage(r,requests,display);
}
static int images_tile_pending(const GmImages *r,GmTile tile) {
    if (!images_needed(r,tile,images_wanted_plan(&r->plan,tile))) return 0;
    const ImageKey *key=images_key(r,r->current,tile,0);
    return !key || (!key->image && !key->failure);
}
int gm_images_display_pending(const GmImages *r,const GmRequests *requests,uint32_t id) {
    GmRequestsDisplay display;
    if (!r || !r->current || !gm_requests_display(requests,id,&display) || !display.visible) return 0;
    for (uint32_t i=0;i<display.count;i++) {
        const GmRequestsTile *t=display.tiles+i;
        GmTile tile={t->z,t->x,t->y};
        if (tile.z<r->minimum) continue;
        GmTile target=images_target(r,&r->plan,tile);
        if (images_tile_pending(r,target) || images_tile_pending(r,images_ancestor(tile,r->minimum))) return 1;
        if (target.z>r->minimum && images_tile_pending(r,images_ancestor(tile,target.z-1))) return 1;
    }
    return 0;
}
uint32_t gm_images_tile_count(const GmImages *r){return r?r->tile_count:0;}
const GmImagesTile *gm_images_tiles(const GmImages *r){return r?r->tile_output:NULL;}
uint32_t gm_images_used_count(const GmImages *r){return r?r->used_count:0;}
const uint32_t *gm_images_used(const GmImages *r){return r?r->used:NULL;}
void gm_images_destroy(GmImages *r){
    if(!r)return;
    for(ImageResource *p=r->resources,*next;p;p=next){next=p->next;images_memory[3]-=1;images_free(p);}
    for(ImageKey *key=r->keys,*next;key;key=next){next=key->next;images_free(key);}
    for(ImageContext *c=r->contexts,*next;c;c=next){next=c->next;images_memory[2]-=1;images_free(c);}
    images_memory[4]-=r->command_count;images_memory[5]-=r->input_capacity;
    images_plan_free(&r->plan);images_free(r->buckets);images_free(r->command_output);
    images_free(r->tile_output);images_free(r->used);images_free(r->spatial);images_free(r->input);images_free(r);images_memory[0]-=1;
}
const double *gm_images_observe(int enabled){images_observing=enabled!=0;return images_work;}
const double *gm_images_memory(void){return images_memory;}

GmTilingScheme gm_images_scheme(const GmImages *owner) { return owner ? owner->scheme : (GmTilingScheme)-1; }
