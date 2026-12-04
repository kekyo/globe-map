#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "images.h"
// Track successful requested allocations, including nested gm_select scratch.
typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation tracked[32768];
// Linker wrapping is invisible to the compiler's calloc side-effect model.
static volatile size_t live_bytes, peak_bytes;
static volatile int fail_after = -1, attempts, injected_failures;
static uint32_t fault_sites[8], create_fault_sites;
static uint32_t display_counts[2], display_overlap, display_order_differences;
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


// Private access is restricted to arithmetic exhaustion and ownership assertions.
#include "../../native/images.c"

static const unsigned char context_a[] = "[\"a/{z}/{x}/{y}\",\"\"]";
static const unsigned char context_b[] = "[\"b/{z}/{x}/{y}\",\"\"]";
static const GmTile root = {0,0,0};
static GmImages *create(double concurrent, double cached) {
    GmImages *r = gm_images_create(GM_WEB_MERCATOR,0,22,concurrent,cached,cached,context_a,sizeof(context_a)-1);
    assert(r); return r;
}
static void empty(void) {
    assert(live_bytes == 0);
    const double *m=gm_images_memory(); for(int i=0;i<6;++i)assert(m[i]==0);
}
static uint32_t next_start(GmImages *r) {
    assert(gm_images_pump(r)==GM_IMAGES_OK);
    uint32_t count=gm_images_command_count(r);
    const GmImagesCommand *commands=gm_images_commands(r);
    for(uint32_t i=0;i<count;++i)if(commands[i].operation==GM_IMAGES_START){
        uint32_t id=commands[i].id; assert(gm_images_start(r,id)==GM_IMAGES_OK);return id;
    }
    return 0;
}
static void acknowledge(GmImages *r) {
    for(;;){
        const GmImagesCommand *commands=gm_images_commands(r);uint32_t index=0;
        while(index<gm_images_command_count(r)&&commands[index].operation==GM_IMAGES_START)++index;
        if(index==gm_images_command_count(r))return;
        GmImagesCommand c=commands[index];assert(gm_images_ack(r,c.operation,c.id)==GM_IMAGES_OK);
    }
}
static void loaded(GmImages *r,uint32_t id){assert(gm_images_success(r,id)==GM_IMAGES_OK);assert(!gm_images_settle(r,id));acknowledge(r);}
static void lifecycle(void){
    GmImages *r=create(1,2);assert(!gm_images_update_tiles(r,&root,1));
    assert(gm_images_info(r)[9]==1);uint32_t id=next_start(r);assert(id);
    assert(gm_images_start(r,id)==GM_IMAGES_UNCHANGED);loaded(r,id);
    assert(gm_images_info(r)[8]==1&&gm_images_info(r)[9]==0);
    assert(!gm_images_resolve_tiles(r,&root,1));assert(gm_images_tile_count(r)==1);
    assert(gm_images_tiles(r)[0].image==id);
    assert(!gm_images_set_context(r,context_b,sizeof(context_b)-1));
    assert(gm_images_info(r)[8]==0);loaded(r,next_start(r));
    assert(!gm_images_set_context(r,context_a,sizeof(context_a)-1));
    assert(gm_images_info(r)[8]==1);assert(!next_start(r));
    gm_images_destroy(r);empty();
}
static void generations(void){
    GmImages *r=create(1,2);assert(!gm_images_update_tiles(r,&root,1));
    uint32_t old=next_start(r);assert(old);
    assert(!gm_images_set_context(r,context_b,sizeof(context_b)-1));
    assert(!gm_images_set_context(r,context_a,sizeof(context_a)-1));
    assert(gm_images_info(r)[5]==1);assert(!next_start(r));acknowledge(r);
    assert(gm_images_success(r,old)==GM_IMAGES_DROP);assert(!gm_images_settle(r,old));
    uint32_t current=next_start(r);assert(current>old);loaded(r,current);
    assert(!gm_images_invalidate(r,0));acknowledge(r);
    uint32_t reload=next_start(r);assert(reload>current);
    assert(!gm_images_invalidate(r,0));acknowledge(r);
    assert(gm_images_failure(r,reload,1000,.5)==GM_IMAGES_DROP);assert(!gm_images_settle(r,reload));
    gm_images_destroy(r);empty();
}
static void commands(void){
    GmImages *r=create(1,2);assert(!gm_images_update_tiles(r,&root,1));assert(!gm_images_pump(r));
    GmImagesCommand c=gm_images_commands(r)[0];assert(c.operation==GM_IMAGES_START);
    assert(gm_images_ack(r,GM_IMAGES_START,c.id)==GM_IMAGES_INVALID);
    assert(gm_images_command_count(r)==1);assert(!gm_images_update_tiles(r,NULL,0));
    assert(gm_images_info(r)[5]==1);int before=attempts;
    assert(gm_images_start(r,c.id)==GM_IMAGES_DROP);assert(attempts==before);
    assert(gm_images_info(r)[5]==0&&gm_images_command_count(r)==0);
    assert(gm_images_start(r,c.id)==GM_IMAGES_DROP);
    assert(!gm_images_update_tiles(r,&root,1));uint32_t next=next_start(r);loaded(r,next);
    assert(!gm_images_invalidate(r,1));c=gm_images_commands(r)[0];
    assert(c.operation==GM_IMAGES_RELEASE&&c.id==next);
    before=attempts;assert(!gm_images_ack(r,c.operation,c.id));assert(attempts==before);
    assert(gm_images_ack(r,c.operation,c.id)==GM_IMAGES_UNCHANGED);
    gm_images_destroy(r);empty();
}
static void retry(void){
    GmImages *r=create(1,2);assert(!gm_images_update_tiles(r,&root,1));uint32_t first=next_start(r);
    assert(!gm_images_failure(r,first,1000,.5));
    assert(gm_images_info(r)[5]==1&&gm_images_info(r)[11]==first&&gm_images_info(r)[10]==1450);
    assert(gm_images_info(r)[9]==0);assert(!gm_images_settle(r,first));assert(!next_start(r));
    assert(!gm_images_tick(r,1449));assert(gm_images_info(r)[11]==first);
    assert(!gm_images_tick(r,1450));acknowledge(r);uint32_t second=next_start(r);
    assert(!gm_images_failure(r,second,2000,.5));assert(gm_images_info(r)[10]==2900);
    assert(!gm_images_retry(r));acknowledge(r);assert(gm_images_info(r)[5]==1);
    assert(!gm_images_settle(r,second));uint32_t third=next_start(r);
    assert(!gm_images_failure(r,third,3000,.5));assert(gm_images_info(r)[10]==3450);
    assert(!gm_images_settle(r,third));gm_images_destroy(r);empty();
}
static void coverage(void){
    GmImages *r=create(2,3);GmTile tiles[]={{2,0,0},{2,1,0},{2,2,0},{2,3,0}};
    assert(!gm_images_update_tiles(r,tiles,4));assert(gm_images_info(r)[3]<=3);
    assert(gm_images_info(r)[7]==1);
    for(int i=0;i<20&&gm_images_info(r)[9];++i){uint32_t id=next_start(r);assert(id);loaded(r,id);}
    assert(!gm_images_resolve_tiles(r,tiles,4));assert(gm_images_tile_count(r)==4);
    for(uint32_t i=0;i<4;++i)assert(gm_images_tiles(r)[i].image_z==1);
    assert(gm_images_info(r)[4]<=3);gm_images_destroy(r);empty();
}
static void relative_resolution(void){
    for(uint32_t scheme=0;scheme<2;++scheme)for(uint32_t minimum=0;minimum<=2;minimum+=2)
        for(uint32_t geometry=6;geometry<=8;geometry+=2){
            GmTile tiles[16];uint32_t count=0;
            // Distant tiles occupy the upper left; the four nearby siblings
            // occupy a separate region (the other root for equirectangular).
            for(uint32_t y=0;y<3;++y)for(uint32_t x=0;x<4;++x)
                tiles[count++]=(GmTile){3,x,y};
            for(uint32_t y=0;y<2;++y)for(uint32_t x=0;x<2;++x)
                tiles[count++]=(GmTile){geometry,(48+x+scheme*64)<<(geometry-6),(48+y)<<(geometry-6)};
            GmImages *r=gm_images_create((GmTilingScheme)scheme,minimum,6,1,13,13,context_a,sizeof(context_a)-1);assert(r);
            assert(!gm_images_update_tiles(r,tiles,count));
            // Rebuilding for a new identity must retain the same density policy.
            for(uint32_t visit=0;visit<2;++visit){
                if(visit)assert(!gm_images_set_context(r,context_b,sizeof(context_b)-1));
                uint32_t starts=0;
                while(gm_images_info(r)[9]){
                    uint32_t id=next_start(r);assert(id);loaded(r,id);
                    assert(++starts<=13);assert(gm_images_info(r)[4]<=13);
                }
                assert(!gm_images_resolve_tiles(r,tiles,count));assert(gm_images_tile_count(r)==count);
                for(uint32_t i=0;i<count;++i){
                    const GmImagesTile *row=gm_images_tiles(r)+i;
                    // Cap geometry demand to the source maximum before applying
                    // the common reduction; never request below the source minimum.
                    assert(row->image_z==(i<12?2u:5u));
                }
            }
            gm_images_destroy(r);empty();
        }
}
static void relative_fallback(void){
    GmImages *r=create(1,13);GmTile tiles[16],reverse[12];uint32_t count=0;
    for(uint32_t y=0;y<3;++y)for(uint32_t x=0;x<4;++x)tiles[count++]=(GmTile){3,x,y};
    assert(!gm_images_update_tiles(r,tiles,count));
    while(gm_images_info(r)[9]){uint32_t id=next_start(r);assert(id);loaded(r,id);}
    assert(gm_images_info(r)[4]==13);
    // Make the last region to receive its coarser replacement the first LRU
    // eviction candidate. Its old image must survive unrelated completions.
    for(uint32_t i=0;i<12;++i)reverse[i]=tiles[11-i];
    assert(!gm_images_resolve_tiles(r,reverse,12));
    for(uint32_t y=0;y<2;++y)for(uint32_t x=0;x<2;++x)tiles[count++]=(GmTile){6,48+x,48+y};
    assert(!gm_images_update_tiles(r,tiles,count));uint32_t starts=0;
    while(gm_images_info(r)[9]){
        uint32_t id=next_start(r);assert(id);loaded(r,id);
        assert(++starts<=13);assert(gm_images_info(r)[4]<=13);
        assert(!gm_images_resolve_tiles(r,reverse,12));assert(gm_images_tile_count(r)==12);
        for(uint32_t i=0;i<12;++i)assert(gm_images_tiles(r)[i].image_z>=2);
    }
    assert(starts>0);assert(!gm_images_resolve_tiles(r,tiles,count));assert(gm_images_tile_count(r)==count);
    // Settling the replacements must give a previously visited region the same
    // detail as a cold visit, even when some of its old images still fit.
    for(uint32_t i=0;i<count;++i)assert(gm_images_tiles(r)[i].image_z==(i<12?2u:5u));
    gm_images_destroy(r);empty();
}
static uint32_t image_at(const GmImages *r,GmTile point){
    uint32_t image=0;
    for(uint32_t i=0;i<gm_images_tile_count(r);++i){
        const GmImagesTile *row=gm_images_tiles(r)+i;
        assert(row->z<=point.z);
        uint32_t shift=point.z-row->z;
        if((point.x>>shift)==row->x&&(point.y>>shift)==row->y){
            assert(!image); // A translucent layer must sample each location only once.
            image=row->image;
        }
    }
    return image;
}
static void zoom_out(void){
    for(uint32_t root_x=0;root_x<2;++root_x)for(int has_root=0;has_root<=1;++has_root){
        // Exercise the second equirectangular root as well as the Mercator root.
        uint32_t x4=root_x*16,x2=root_x*4;
        const GmTile fine[]={{4,x4+8,4},{4,x4+9,4},{4,x4+14,11}},wide[]={{2,x2+3,2},{2,x2+2,1}};
        GmImages *r=gm_images_create(root_x?GM_EQUIRECTANGULAR:GM_WEB_MERCATOR,
            0,22,4,4,4,context_a,sizeof(context_a)-1);assert(r);
        assert(!gm_images_update_tiles(r,fine,3));
        uint32_t world=next_start(r),detail[3];
        if(has_root)loaded(r,world);
        for(uint32_t i=0;i<3;++i){detail[i]=next_start(r);loaded(r,detail[i]);}
        assert(!gm_images_resolve_tiles(r,fine,3));
        for(uint32_t i=0;i<3;++i)assert(image_at(r,fine[i])==detail[i]);

        assert(!gm_images_update_tiles(r,wide,2));
        for(int arrival=0;arrival<2;++arrival){
            if(arrival)loaded(r,next_start(r)); // The other visible parent arrives first.
            assert(!gm_images_resolve_tiles(r,wide,2));
            for(uint32_t y=4;y<8;++y)for(uint32_t x=8;x<12;++x){
                uint32_t expected=y==4&&x<10?detail[x-8]:(has_root?world:0);
                assert(image_at(r,(GmTile){4,x4+x,y})==expected);
            }
        }
        uint32_t replacement=next_start(r);loaded(r,replacement);
        assert(!gm_images_resolve_tiles(r,wide,2));
        assert(gm_images_tile_count(r)==2&&image_at(r,fine[0])==replacement);
        assert(!gm_images_set_context(r,context_b,sizeof(context_b)-1));
        assert(!gm_images_resolve_tiles(r,wide,2)&&gm_images_tile_count(r)==0);
        gm_images_destroy(r);empty();
    }
}
static void viewport_cache(void){
    GmImages *r=gm_images_create(GM_WEB_MERCATOR,0,22,1,10,3,context_a,sizeof(context_a)-1);assert(r);
    GmTile tiles[16];
    for(uint32_t i=0;i<16;++i)tiles[i]=(GmTile){4,i%4,i/4};
    assert(!gm_images_update_tiles(r,tiles,8));
    while(gm_images_info(r)[9])loaded(r,next_start(r));
    assert(gm_images_info(r)[4]==9); // Eight visible tiles and their world root.
    assert(!gm_images_resolve_tiles(r,tiles,8));assert(gm_images_tile_count(r)==8);
    for(uint32_t i=0;i<8;++i)assert(gm_images_tiles(r)[i].image_z==4);

    // A smaller view keeps its visible roof data and releases the surplus history.
    assert(!gm_images_update_tiles(r,tiles,1));
    assert(!gm_images_resolve_tiles(r,tiles,1));assert(gm_images_tiles(r)[0].image_z==4);
    while(gm_images_info(r)[9])loaded(r,next_start(r));
    assert(gm_images_info(r)[4]==3);
    assert(!gm_images_resolve_tiles(r,tiles,1));assert(gm_images_tiles(r)[0].image_z==4);

    // A view larger than the hard ceiling still coarsens consistently.
    assert(!gm_images_update_tiles(r,tiles,16));
    while(gm_images_info(r)[9])loaded(r,next_start(r));
    assert(gm_images_info(r)[4]<=10);
    assert(!gm_images_resolve_tiles(r,tiles,16));assert(gm_images_tile_count(r)==16);
    for(uint32_t i=0;i<16;++i)assert(gm_images_tiles(r)[i].image_z==3);
    gm_images_destroy(r);empty();
}
static void invalid(void){
    assert(!gm_images_create(GM_WEB_MERCATOR,0,22,0,1,1,context_a,sizeof(context_a)-1));
    assert(!gm_images_create(GM_EQUIRECTANGULAR,0,22,1,1,1,context_a,sizeof(context_a)-1));
    assert(!gm_images_create(GM_WEB_MERCATOR,0,22,1,2,3,context_a,sizeof(context_a)-1));
    GmImages *r=create(4294967296.0,1e100);assert(!gm_images_update_tiles(r,&root,1));
    GmTile bad={23,0,0};double before[12];memcpy(before,gm_images_info(r),sizeof(before));
    assert(gm_images_update_tiles(r,&bad,1)==GM_IMAGES_INVALID);
    assert(!memcmp(before,gm_images_info(r),sizeof(before)));
    unsigned char bad_utf8[]={0xed,0xa0,0x80};
    assert(gm_images_set_context(r,bad_utf8,sizeof(bad_utf8))==GM_IMAGES_INVALID);
    assert(!memcmp(before,gm_images_info(r),sizeof(before)));
    assert(gm_images_invalidate(r,2)==GM_IMAGES_INVALID);
    gm_images_destroy(r);empty();
}
static void observation(void){
    double before[12];memcpy(before,gm_images_observe(0),sizeof(before));
    GmImages *r=create(1,2);assert(!gm_images_update_tiles(r,&root,1));loaded(r,next_start(r));
    assert(gm_images_memory()[1]==(double)live_bytes);
    assert(!memcmp(before,gm_images_observe(0),sizeof(before)));
    gm_images_observe(1);assert(!gm_images_resolve_tiles(r,&root,1));
    const double *after=gm_images_observe(1);assert(after[11]>before[11]);
    memcpy(before,after,sizeof(before));int allocations=attempts;
    gm_images_info(r);gm_images_commands(r);gm_images_tile_count(r);gm_images_tiles(r);gm_images_memory();
    assert(attempts==allocations&&!memcmp(before,gm_images_observe(0),sizeof(before)));
    gm_images_destroy(r);empty();
}
static void fallback(void){
    GmImages *r=create(1,4);GmTile original[]={{6,40,20},{6,41,20},{6,42,20}};
    assert(!gm_images_update_tiles(r,original,3));
    for(int i=0;i<20&&gm_images_info(r)[9];++i){uint32_t id=next_start(r);assert(id);loaded(r,id);}
    assert(!gm_images_resolve_tiles(r,original,3));assert(gm_images_tile_count(r)==3);
    for(uint32_t i=0;i<3;++i)assert(gm_images_tiles(r)[i].image_z==6);
    GmTile next[]={{6,43,20},{6,40,20},{6,41,20},{6,42,20}};
    assert(!gm_images_update_tiles(r,next,4));
    for(int i=0;i<20&&gm_images_info(r)[9];++i){
        uint32_t id=next_start(r);assert(id);loaded(r,id);
        assert(!gm_images_resolve_tiles(r,original,3));assert(gm_images_tile_count(r)==3);
        for(uint32_t j=0;j<3;++j)assert(gm_images_tiles(r)[j].image_z>=5);
        assert(gm_images_info(r)[4]<=4);
    }
    assert(gm_images_info(r)[9]==0);gm_images_destroy(r);empty();
}
static void lru(void){
    GmImages *r=create(1,2);assert(!gm_images_update_tiles(r,&root,1));uint32_t a=next_start(r);loaded(r,a);
    assert(!gm_images_set_context(r,context_b,sizeof(context_b)-1));uint32_t b=next_start(r);loaded(r,b);
    assert(!gm_images_set_context(r,context_a,sizeof(context_a)-1));assert(!gm_images_resolve_tiles(r,&root,1));
    const unsigned char c[]="[\"c\",\"\"]";assert(!gm_images_set_context(r,c,sizeof(c)-1));uint32_t id=next_start(r);
    assert(!gm_images_success(r,id));assert(!gm_images_settle(r,id));
    const GmImagesCommand *command=gm_images_commands(r);assert(gm_images_command_count(r)==1&&command[0].operation==GM_IMAGES_RELEASE&&command[0].id==b);
    assert(gm_images_memory()[2]==3);acknowledge(r);assert(gm_images_memory()[2]==2);
    assert(!gm_images_set_context(r,context_a,sizeof(context_a)-1));assert(!gm_images_resolve_tiles(r,&root,1));assert(gm_images_tiles(r)[0].image==a);
    gm_images_destroy(r);empty();
}
static void reports(void){
    GmImages *r=create(1,2);assert(!gm_images_update_tiles(r,&root,1));uint32_t a=next_start(r);
    assert(!gm_images_success(r,a));assert(gm_images_success(r,a)==GM_IMAGES_UNCHANGED);
    assert(gm_images_failure(r,a,0,.5)==GM_IMAGES_INVALID);assert(!gm_images_settle(r,a));
    assert(gm_images_success(r,a)==GM_IMAGES_INVALID);assert(!gm_images_invalidate(r,1));acknowledge(r);
    uint32_t b=next_start(r);assert(!gm_images_failure(r,b,0,0));assert(gm_images_failure(r,b,900,.9)==GM_IMAGES_UNCHANGED);
    assert(gm_images_info(r)[10]==400);assert(gm_images_success(r,b)==GM_IMAGES_INVALID);
    assert(!gm_images_retry(r));acknowledge(r);assert(gm_images_info(r)[5]==1);
    assert(!gm_images_settle(r,b));gm_images_destroy(r);empty();
}
static void exhausted(void){
    GmImages *r=create(1,2);assert(!gm_images_update_tiles(r,&root,1));
    r->last_resource=UINT32_MAX;assert(gm_images_pump(r)==GM_IMAGES_CAPACITY);assert(gm_images_info(r)[5]==0);
    r->last_resource=0;uint32_t id=next_start(r);loaded(r,id);
    r->last_context=UINT32_MAX;assert(gm_images_set_context(r,context_b,sizeof(context_b)-1)==GM_IMAGES_CAPACITY);
    r->generation=IMAGES_SAFE_INTEGER;assert(gm_images_invalidate(r,0)==GM_IMAGES_CAPACITY);assert(gm_images_info(r)[8]==1);
    assert(gm_images_set_context(r,context_a,sizeof(context_a)-1)==GM_IMAGES_UNCHANGED);
    assert(gm_images_update_tiles(r,&root,UINT32_MAX)==GM_IMAGES_CAPACITY);
    assert(images_product(SIZE_MAX,2)==0);gm_images_destroy(r);empty();
}
static void direct_requests(void){
    GmRequests *requests=gm_requests_create();assert(requests);
    uint32_t a=gm_requests_add(requests),b=gm_requests_add(requests);
    GmRequestsInput *input=gm_requests_reserve(requests,2*sizeof(*input));assert(input);
    input[0]=(GmRequestsInput){a,1,0,0,0};input[1]=(GmRequestsInput){b,1,0,0,0};
    GmCamera *view=gm_camera_create(0,0,12000000,0,0,800,600,45);assert(view);
    assert(!gm_requests_select(requests,view,GM_EQUIRECTANGULAR,256,0,0,1,1,1,NULL,NULL,2));
    GmImages *r=gm_images_create(GM_EQUIRECTANGULAR,0,0,1,2,2,context_a,sizeof(context_a)-1);assert(r);
    assert(!gm_images_update_requests(r,requests));
    while(gm_images_info(r)[9])loaded(r,next_start(r));
    int before=attempts;GmRequestsDisplay invalid={123,456,789,NULL},saved=invalid;
    assert(!gm_requests_display_at(requests,2,&invalid));assert(!memcmp(&saved,&invalid,sizeof(saved)));
    assert(gm_requests_display_count(requests)==2);assert(!gm_images_prepare_usage(r,requests));assert(attempts==before);
    assert(gm_images_used_count(r)==gm_requests_info(requests)[1]);
    assert(!gm_images_resolve_display(r,requests,a));assert(gm_images_tile_count(r)==gm_requests_slot_info(requests,a)[0]);
    for(uint32_t i=0;i<gm_images_tile_count(r);++i)assert(gm_images_tiles(r)[i].display==a);
    input=gm_requests_reserve(requests,2*sizeof(*input));input[0].visible=0;input[1].visible=1;
    assert(!gm_requests_filter(requests,2));assert(!gm_images_resolve_display(r,requests,a));assert(gm_images_tile_count(r)==0);
    gm_requests_destroy(requests);gm_camera_destroy(view);
    // The retained planner owns its visible values, independent of the borrowed request owner.
    assert(!gm_images_update_tiles(r,NULL,0));assert(gm_images_info(r)[4]>0);gm_images_destroy(r);empty();
}
typedef struct { double info[12];GmImagesCommand commands[128];uint32_t count;size_t bytes; } Snapshot;
static Snapshot snapshot(GmImages *r){
    Snapshot s={0};memcpy(s.info,gm_images_info(r),sizeof(s.info));s.count=gm_images_command_count(r);assert(s.count<=128);
    if(s.count)memcpy(s.commands,gm_images_commands(r),(size_t)s.count*sizeof(*s.commands));
    s.bytes=live_bytes;return s;
}
static void preserved(GmImages *r,const Snapshot *s){
    assert(!memcmp(s->info,gm_images_info(r),sizeof(s->info)));assert(s->count==gm_images_command_count(r));
    if(s->count)assert(!memcmp(s->commands,gm_images_commands(r),(size_t)s->count*sizeof(*s->commands)));
    assert(s->bytes==live_bytes);
}
static int fault_operation(GmImages *r,int operation,uint32_t request){
    GmTile tiles[]={{2,0,0},{2,1,0},{2,2,0}};
    switch(operation){
        case 0:return gm_images_update_tiles(r,tiles,3);
        case 1:return gm_images_set_context(r,context_b,sizeof(context_b)-1);
        case 2:return gm_images_pump(r);
        case 3:return gm_images_success(r,request);
        case 4:return gm_images_resolve_tiles(r,tiles,3);
        case 5:return gm_images_reserve(r,8192)?0:gm_images_error(r);
        case 6:return gm_images_pump(r);
        case 7:return gm_images_success(r,request);
    }
    assert(0);return -1;
}
static void allocation(void){
    for(int operation=0;operation<8;++operation){
        int failures=0;
        for(int site=0;site<100;++site){
            GmImages *r=create(operation==6?32:2,operation==6?64:4);assert(!gm_images_update_tiles(r,&root,1));uint32_t request=0;
            if(operation!=2&&operation!=3){loaded(r,next_start(r));assert(!gm_images_resolve_tiles(r,&root,1));}
            if(operation==3)request=next_start(r);
            if(operation==6){
                GmTile many[16];for(uint32_t i=0;i<16;++i)many[i]=(GmTile){4,i,0};
                assert(!gm_images_update_tiles(r,many,16));
            }
            if(operation==7){GmTile child={1,0,0};assert(!gm_images_update_tiles(r,&child,1));request=next_start(r);assert(request);}
            Snapshot before=snapshot(r);fail_after=attempts+site;
            int status=fault_operation(r,operation,request);fail_after=-1;
            if(status<0){
                assert(status==GM_IMAGES_ALLOCATION);++failures;preserved(r,&before);
                assert(!fault_operation(r,operation,request));
            }
            gm_images_destroy(r);empty();
            if(status>=0)break;
            assert(site<99);
        }
        assert(failures>0);
        fault_sites[operation]=(uint32_t)failures;
    }
    for(int site=0;site<10;++site){
        fail_after=attempts+site;GmImages *r=gm_images_create(GM_WEB_MERCATOR,0,22,1,2,2,context_a,sizeof(context_a)-1);fail_after=-1;
        if(r){gm_images_destroy(r);empty();break;}empty();++create_fault_sites;assert(site<9);
    }
    uint32_t total=create_fault_sites;
    for(uint32_t i=0;i<8;++i)total+=fault_sites[i];
    assert(total>0&&total==(uint32_t)injected_failures);
}
static void large_membership(void){
    GmImages *r=create(400,512);GmTile tiles[300];
    for(uint32_t i=0;i<300;++i)tiles[i]=(GmTile){9,i,0};
    assert(!gm_images_update_tiles(r,tiles,300));assert(gm_images_info(r)[3]>256);
    uint32_t loaded_count=0;
    while(gm_images_info(r)[9]){uint32_t id=next_start(r);assert(id);loaded(r,id);assert(++loaded_count<513);}
    assert(!gm_images_resolve_tiles(r,tiles,300));assert(gm_images_tile_count(r)==300);
    for(uint32_t i=0;i<300;++i){const GmImagesTile *row=gm_images_tiles(r)+i;assert(row->z==9&&row->x==i&&row->image_z==9&&row->image_x==i);}
    assert(gm_images_info(r)[4]<=512);gm_images_destroy(r);empty();
}

static void display_order(void){
    GmRequests *requests=gm_requests_create();assert(requests);
    uint32_t a=gm_requests_add(requests),b=gm_requests_add(requests);
    GmRequestsInput *input=gm_requests_reserve(requests,2*sizeof(*input));assert(input);
    // The lower shell selects eight tiles, the elevated shell shares six of them.
    input[0]=(GmRequestsInput){a,1,0,0,0};input[1]=(GmRequestsInput){b,1,0,0,1000};
    GmCamera *view=gm_camera_create(0,0,10000,0,89,800,600,45);assert(view);
    assert(!gm_requests_select(requests,view,GM_WEB_MERCATOR,256,0,2,1,.3,1,NULL,NULL,2));
    GmRequestsDisplay displays[2];assert(gm_requests_display_at(requests,0,displays));assert(gm_requests_display_at(requests,1,displays+1));
    assert(displays[0].count&&displays[1].count&&displays[0].count!=displays[1].count);
    uint32_t overlap=0;
    for(uint32_t i=0;i<displays[0].count;++i)for(uint32_t j=0;j<displays[1].count;++j)
        if(displays[0].tiles[i].z==displays[1].tiles[j].z&&displays[0].tiles[i].x==displays[1].tiles[j].x&&displays[0].tiles[i].y==displays[1].tiles[j].y)++overlap;
    assert(overlap>0);
    GmImages *r[3]={create(1,1024),create(1,1024),create(1,1024)};
    for(uint32_t k=0;k<3;++k){assert(!gm_images_update_requests(r[k],requests));while(gm_images_info(r[k])[9])loaded(r[k],next_start(r[k]));}
    assert(!gm_images_prepare_usage(r[0],requests));
    for(uint32_t i=0;i<2;++i){
        GmTile tiles[256];assert(displays[i].count<=256);
        for(uint32_t j=0;j<displays[i].count;++j){const GmRequestsTile *t=displays[i].tiles+j;tiles[j]=(GmTile){t->z,t->x,t->y};}
        assert(!gm_images_resolve_tiles(r[1],tiles,displays[i].count));
    }
    assert(!gm_images_resolve_tiles(r[2],gm_requests_union(requests),(uint32_t)gm_requests_info(requests)[1]));
    ImageResource *actual=r[0]->lru_first,*expected=r[1]->lru_first,*union_only=r[2]->lru_first;uint32_t differences=0;
    for(;actual;actual=actual->lru_next,expected=expected->lru_next,union_only=union_only->lru_next){
        assert(expected&&union_only);assert(images_equal(actual->key->tile,expected->key->tile));
        if(!images_equal(actual->key->tile,union_only->key->tile))++differences;
    }
    assert(!expected&&!union_only&&differences>0);
    display_counts[0]=displays[0].count;display_counts[1]=displays[1].count;
    display_overlap=overlap;display_order_differences=differences;
    for(uint32_t k=0;k<3;++k)gm_images_destroy(r[k]);
    gm_requests_destroy(requests);gm_camera_destroy(view);empty();
}

int main(int argc,char **argv){
    assert(argc==2);
    if(!strcmp(argv[1],"lifecycle"))lifecycle();
    else if(!strcmp(argv[1],"generations"))generations();
    else if(!strcmp(argv[1],"commands"))commands();
    else if(!strcmp(argv[1],"retry"))retry();
    else if(!strcmp(argv[1],"coverage"))coverage();
    else if(!strcmp(argv[1],"relative-resolution"))relative_resolution();
    else if(!strcmp(argv[1],"relative-fallback"))relative_fallback();
    else if(!strcmp(argv[1],"zoom-out"))zoom_out();
    else if(!strcmp(argv[1],"viewport-cache"))viewport_cache();
    else if(!strcmp(argv[1],"invalid"))invalid();
    else if(!strcmp(argv[1],"observation"))observation();
    else if(!strcmp(argv[1],"fallback"))fallback();
    else if(!strcmp(argv[1],"lru"))lru();
    else if(!strcmp(argv[1],"reports"))reports();
    else if(!strcmp(argv[1],"exhausted"))exhausted();
    else if(!strcmp(argv[1],"direct-requests"))direct_requests();
    else if(!strcmp(argv[1],"allocation"))allocation();
    else if(!strcmp(argv[1],"large-membership"))large_membership();
    else if(!strcmp(argv[1],"display-order"))display_order();
    else assert(0);
    if(getenv("GM_IMAGES_REPORT")){
        printf("{\"scenario\":\"%s\",\"failures\":%d,\"faultSites\":[",argv[1],injected_failures);
        for(int i=0;i<8;++i)printf("%s%u",i?",":"",fault_sites[i]);
        printf("],\"displayCounts\":[%u,%u],\"displayOverlap\":%u,\"displayOrderDifferences\":%u,\"createFaultSites\":%u,\"peakRequestedBytes\":%zu,\"currentRequestedBytes\":%zu,\"ownerBytes\":%zu,\"keyBytes\":%zu,\"resourceBytes\":%zu}\n",display_counts[0],display_counts[1],display_overlap,display_order_differences,create_fault_sites,(size_t)peak_bytes,(size_t)live_bytes,sizeof(GmImages),sizeof(ImageKey),sizeof(ImageResource));
    }else puts("ok");return 0;
}
