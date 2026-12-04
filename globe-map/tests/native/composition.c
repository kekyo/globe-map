#include "composition.h"
#include "layout.h"
#include "layers.h"
#include <assert.h>
#include <float.h>
#include <limits.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Real allocator calls are tracked without allocating tracker metadata. Volatile
// controls prevent the optimizer from folding a fault setting across a wrapped call.
typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation tracked[32768];
static size_t live_bytes, peak_bytes;
static volatile int fail_after=-1, attempts, injected_failures;
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count,size_t bytes);
void *__real_realloc(void *pointer,size_t bytes);
void __real_free(void *pointer);
static size_t track_index(void *pointer) {
    for(size_t i=0;i<sizeof(tracked)/sizeof(*tracked);++i)if(tracked[i].pointer==pointer)return i;
    assert(0);return 0;
}
static void *remember(void *pointer,size_t bytes) {
    if(!pointer)return NULL;
    size_t i=track_index(NULL);tracked[i]=(Allocation){pointer,bytes};live_bytes+=bytes;
    if(live_bytes>peak_bytes)peak_bytes=live_bytes;
    return pointer;
}
static int reject(void){int result=attempts++==fail_after;if(result)++injected_failures;return result;}
void *__wrap_malloc(size_t bytes){return reject()?NULL:remember(__real_malloc(bytes),bytes);}
void *__wrap_calloc(size_t count,size_t bytes){assert(!count||bytes<=SIZE_MAX/count);return reject()?NULL:remember(__real_calloc(count,bytes),count*bytes);}
void *__wrap_realloc(void *pointer,size_t bytes){
    if(reject())return NULL;
    size_t i=pointer?track_index(pointer):0;
    void *result=__real_realloc(pointer,bytes);
    if(!result)return NULL;
    if(pointer){live_bytes-=tracked[i].bytes;tracked[i]=(Allocation){0};}
    return remember(result,bytes);
}
void __wrap_free(void *pointer){if(!pointer)return;size_t i=track_index(pointer);live_bytes-=tracked[i].bytes;tracked[i]=(Allocation){0};__real_free(pointer);}

// Private access below is only for capacity arithmetic fixtures, not runtime setup.
#include "../../native/composition.c"
// Terrain registration uses Wasm32 grid pointers. As in the geometry driver,
// register the public missing entry, then attach its real 64-bit host grid.
#include "../../native/terrain.c"
static void put_u32(void *p,uint32_t value){memcpy(p,&value,4);}
static void put_double(void *p,double value){memcpy(p,&value,8);}
typedef struct {GmClock *clock;GmIconImages *images;GmState *state;uint32_t image;} Fixture;
typedef struct {GmValues *values;GmIconStyles *styles;} Icon;
static GmValues *appearance(GmClock *clock,uint32_t count){
    GmValues *v=gm_values_create(count,clock);assert(v);
    unsigned char *p=gm_values_buffer(v);memset(p,0,(size_t)count*GM_GROUP_ITEM_SIZE);
    for(uint32_t i=0;i<count;++i){unsigned char *item=p+(size_t)i*GM_GROUP_ITEM_SIZE;
        put_double(item,-DBL_MAX);put_double(item+8,DBL_MAX);
        put_u32(item+GM_GROUP_ITEM,GM_ITEM_HAS_VALUE);
        put_double(item+GM_GROUP_ITEM+GM_ITEM_VALUE,i==1||i==2?24:i==3?0:1);
    }
    assert(!gm_values_apply(v,0,1));return v;
}
static Fixture fixture(void){Fixture f={0};f.clock=gm_clock_create();f.images=gm_icon_images_create();f.state=gm_state_create();assert(f.clock&&f.images&&f.state);assert(gm_state_bind_clock(f.state,f.clock));void *pixels=gm_icon_images_reserve(f.images,32,32,64);assert(pixels);memset(pixels,255,32*32*4);f.image=gm_icon_images_commit(f.images);assert(f.image);return f;}
static Icon icon(Fixture *f){Icon i={appearance(f->clock,10),NULL};i.styles=gm_icon_styles_create(f->state,i.values,f->images,f->clock);assert(i.styles&&gm_icon_styles_default(i.styles,f->image));return i;}
static void free_icon(Icon i){gm_icon_styles_destroy(i.styles);gm_values_destroy(i.values);}
static void free_fixture(Fixture f){gm_state_destroy(f.state);gm_icon_images_destroy(f.images);gm_clock_destroy(f.clock);}
static void settings(GmComposition *c,int icon){*gm_composition_input(c)=(GmCompositionSettings){1,icon?1u:0u,0,0,icon?.5:0,icon?.5:0,0};}
static void empty(void){assert(live_bytes==0);const double *m=gm_composition_memory();for(uint32_t i=0;i<4;++i)assert(m[i]==0);}
static void ids(const uint32_t *actual,uint32_t count,const uint32_t *expected,uint32_t wanted){assert(count==wanted);if(count)assert(!memcmp(actual,expected,(size_t)count*4));}
static void registration(void){
    Fixture f=fixture();Icon a=icon(&f),b=icon(&f);GmValues *r=appearance(f.clock,1);
    GmPoints *other=gm_points_create();GmComposition *c=gm_composition_create();assert(c&&other);
    assert(sizeof(GmCompositionSettings)==40&&sizeof(GmCompositionGroup)==12);
    assert(!gm_composition_source_add(c,1,0,NULL));assert(!gm_composition_source_add(c,2,1,gm_state_points(f.state)));assert(!gm_composition_source_add(c,3,1,other));
    settings(c,1);assert(!gm_composition_layer_add(c,10,2,0,a.values,a.styles));
    settings(c,0);assert(!gm_composition_layer_add(c,20,1,10,r,NULL));
    settings(c,1);assert(!gm_composition_layer_add(c,30,2,0,b.values,b.styles));
    assert(!gm_composition_referenced(c));uint32_t refs[]={1,2};ids(gm_composition_referenced_data(c),gm_composition_referenced_count(c),refs,2);
    assert(!gm_composition_point_sources(c));uint32_t points[]={2,3};ids(gm_composition_point_sources_data(c),gm_composition_point_sources_count(c),points,2);
    assert(!gm_composition_icon_groups(c));const GmCompositionGroup *g=gm_composition_icon_groups_data(c);assert(gm_composition_icon_groups_count(c)==2&&g[0].layer==10&&g[0].leader==10&&g[1].leader==10);
    // Separate queries never overwrite an earlier query's data.
    ids(gm_composition_referenced_data(c),gm_composition_referenced_count(c),refs,2);
    int before=attempts;assert(!gm_composition_layer_move(c,30,20));assert(!gm_composition_icon_groups(c));g=gm_composition_icon_groups_data(c);assert(g[0].layer==10&&g[1].leader==10);
    assert(gm_composition_source_remove(c,2)==-1);assert(!gm_composition_layer_remove(c,10));assert(!gm_composition_icon_groups(c));g=gm_composition_icon_groups_data(c);assert(g[0].layer==30&&g[0].leader==30);
    assert(!gm_composition_layer_remove(c,30));assert(!gm_composition_source_remove(c,2));assert(attempts==before);
    gm_composition_clear(c);assert(!gm_composition_referenced_count(c)&&!gm_composition_point_sources_count(c)&&!gm_composition_icon_groups_count(c));
    free_icon(a);free_icon(b);gm_values_destroy(r);gm_points_destroy(other);free_fixture(f);gm_composition_destroy(c);empty();
}
static void value_set(GmValues *v,uint32_t count,uint32_t index,double value,double time,double duration){
    unsigned char *p=gm_values_buffer(v);memset(p,0,(size_t)count*GM_GROUP_ITEM_SIZE);p+=(size_t)index*GM_GROUP_ITEM_SIZE+GM_GROUP_ITEM;
    put_u32(p,GM_ITEM_HAS_VALUE|(duration?GM_ITEM_SET:GM_ITEM_CLEAR));put_double(p+GM_ITEM_VALUE,value);
    if(duration){put_u32(p+GM_ITEM_MODE,1);put_double(p+GM_ITEM_DURATION,duration);}
    assert(!gm_values_apply(v,time,0));
}
static void pair(GmComposition *c,Fixture *f,Icon a,Icon b){
    assert(!gm_composition_source_add(c,1,1,gm_state_points(f->state)));settings(c,1);
    assert(!gm_composition_layer_add(c,1,1,0,a.values,a.styles));assert(!gm_composition_layer_add(c,2,1,0,b.values,b.styles));
}
static void leaders(GmComposition *c,uint32_t first,uint32_t second){
    assert(!gm_composition_icon_groups(c));assert(gm_composition_icon_groups_count(c)==2);
    const GmCompositionGroup *g=gm_composition_icon_groups_data(c);assert(g[0].leader==first&&g[1].leader==second);
    assert(g[0].displayed==!!first&&g[1].displayed==!!second);
}
static void shape(void){
    Fixture f=fixture();Icon a=icon(&f),b=icon(&f);GmComposition *c=gm_composition_create();assert(c);pair(c,&f,a,b);leaders(c,1,1);
    for(uint32_t i=1;i<=5;++i){double original=gm_values_items(b.values)[i].current;value_set(b.values,10,i,original+1,i,0);leaders(c,1,2);value_set(b.values,10,i,original,i,0);leaders(c,1,1);}
    // Paint and positive opacity do not enter the geometry key.
    for(uint32_t i=6;i<10;++i)value_set(b.values,10,i,.25,10,0);
    value_set(b.values,10,0,.5,10,0);leaders(c,1,1);
    value_set(a.values,10,3,-0.,10,0);value_set(b.values,10,3,0.,10,0);leaders(c,1,1);
    for(uint32_t field=0;field<6;++field){settings(c,1);GmCompositionSettings *s=gm_composition_input(c);
        if(field==0)s->mode=2;
        if(field==1)s->meters=1;
        if(field==2)s->anchor_x=.25;
        if(field==3)s->anchor_y=.25;
        if(field==4)s->rotation_alignment=GM_ICON_ROTATION_MAP;
        if(field==5)s->rotation_alignment=GM_ICON_ROTATION_BEARING;
        assert(!gm_composition_layer_update(c,2));leaders(c,1,2);settings(c,1);assert(!gm_composition_layer_update(c,2));leaders(c,1,1);
    }
    void *pixels=gm_icon_images_reserve(f.images,32,32,64);assert(pixels);memset(pixels,255,32*32*4);
    uint32_t image=gm_icon_images_commit(f.images);assert(image&&gm_icon_styles_default(b.styles,image));leaders(c,1,2);assert(gm_icon_styles_default(b.styles,f.image));leaders(c,1,1);
    settings(c,1);gm_composition_input(c)->visible=0;assert(!gm_composition_layer_update(c,1));leaders(c,0,2);
    settings(c,1);assert(!gm_composition_layer_update(c,1));assert(!gm_composition_layer_move(c,2,1));leaders(c,1,1);
    // Two distinct sources cannot share even when every shape input matches.
    Fixture other=fixture();Icon foreign=icon(&other);assert(!gm_composition_layer_remove(c,2));assert(!gm_composition_source_add(c,2,1,gm_state_points(other.state)));
    assert(!gm_composition_layer_add(c,3,2,0,foreign.values,foreign.styles));leaders(c,1,3);
    gm_composition_destroy(c);free_icon(foreign);free_fixture(other);free_icon(a);free_icon(b);free_fixture(f);empty();
}
static void clocks(void){
    Fixture f=fixture();Icon a=icon(&f),b=icon(&f);GmComposition *c=gm_composition_create();assert(c);pair(c,&f,a,b);
    value_set(b.values,10,1,48,0,100);leaders(c,1,1);assert(gm_scene_tick(f.clock,50)==50);leaders(c,1,2);
    value_set(a.values,10,1,36,50,0);leaders(c,1,1);assert(gm_scene_tick(f.clock,100)==100);leaders(c,1,2);
    value_set(a.values,10,1,48,100,0);leaders(c,1,1);
    value_set(a.values,10,0,0,100,100);assert(gm_scene_tick(f.clock,150)==150);assert(gm_composition_displayed(c,1));leaders(c,1,1);
    assert(gm_scene_tick(f.clock,200)==200);assert(!gm_composition_displayed(c,1));leaders(c,0,2);
    // Publication queues accepted numeric commands; queries see the evaluated frame.
    gm_clock_publish(f.clock,1);value_set(a.values,10,0,1,200,0);leaders(c,0,2);gm_clock_publish(f.clock,0);
    assert(gm_scene_tick(f.clock,200)==200);leaders(c,1,1);
    double accepted=f.clock->accepted,evaluated=f.clock->evaluated;int n=attempts;
    assert(!gm_composition_referenced(c));assert(!gm_composition_point_sources(c));leaders(c,1,1);
    assert(attempts==n&&f.clock->accepted==accepted&&f.clock->evaluated==evaluated);
    gm_composition_destroy(c);free_icon(a);free_icon(b);free_fixture(f);empty();
}
static uint32_t source_command(GmState *state,uint32_t operation){
    uint32_t bytes=GM_HEADER+GM_RECORD;unsigned char *p=gm_state_reserve(state,0,bytes);assert(p);memset(p,0,bytes);put_u32(p,bytes);put_u32(p+4,1);
    unsigned char *r=p+GM_HEADER;put_u32(r,GM_RECORD);put_u32(r+GM_OP,operation);put_u32(r+GM_ID_TYPE,1);put_double(r+GM_ID_NUMBER,1);put_u32(r+GM_ID_OFFSET,GM_RECORD);
    if(operation==GM_ADD){put_u32(r+GM_FLAGS,GM_POSITION);for(uint32_t i=0;i<3;++i)put_u32(r+GM_ITEMS+i*GM_ITEM_SIZE,GM_ITEM_HAS_VALUE);}
    return bytes;
}
static uint32_t style_command(Fixture *f,Icon i){
    uint32_t bytes=source_command(f->state,GM_QUERY);unsigned char *input=gm_icon_styles_buffer(i.styles,1);assert(input);memset(input,0,GM_ICON_STYLE_RECORD);
    put_u32(input+8,GM_ITEM_HAS_VALUE);put_double(input+8+GM_ITEM_VALUE,.5);return bytes;
}
static void latch(void){
    Fixture f=fixture();assert(!gm_state_apply(f.state,source_command(f.state,GM_ADD)));Icon a=icon(&f),b=icon(&f);GmComposition *c=gm_composition_create();assert(c);pair(c,&f,a,b);
    assert(!gm_icon_styles_has_overrides(b.styles));assert(!gm_icon_styles_apply(b.styles,0,0,NAN,0));leaders(c,1,1);
    assert(gm_icon_styles_apply(b.styles,0,1,NAN,0)==-1);assert(gm_icon_styles_has_overrides(b.styles));leaders(c,1,2);
    uint32_t bytes=style_command(&f,b);assert(!gm_icon_styles_apply(b.styles,bytes,1,0,0));assert(!gm_icon_styles_apply(b.styles,bytes,1,0,1));leaders(c,1,2);
    assert(!gm_icon_styles_has_overrides(a.styles));assert(!gm_icon_styles_apply(a.styles,bytes,1,0,1));assert(gm_icon_styles_has_overrides(a.styles));leaders(c,1,2);
    gm_composition_destroy(c);free_icon(a);free_icon(b);free_fixture(f);empty();
}
static uint32_t latch_fault_sites;
static int latch_attempt(int site){
    Fixture f=fixture();assert(!gm_state_apply(f.state,source_command(f.state,GM_ADD)));Icon a=icon(&f),b=icon(&f);GmComposition *c=gm_composition_create();assert(c);pair(c,&f,a,b);
    uint32_t bytes=style_command(&f,b);int before=attempts,failures=injected_failures;fail_after=site<0?-1:before+site;
    int status=gm_icon_styles_apply(b.styles,bytes,1,0,0);fail_after=-1;int used=attempts-before;
    assert(gm_icon_styles_has_overrides(b.styles));leaders(c,1,2);
    if(site>=0){assert(status!=0&&injected_failures==failures+1);assert(!gm_icon_styles_apply(b.styles,bytes,1,0,0));}else assert(!status);
    assert(!gm_icon_styles_apply(b.styles,bytes,1,0,1));leaders(c,1,2);
    gm_composition_destroy(c);free_icon(a);free_icon(b);free_fixture(f);empty();return used;
}
static void latch_allocation(void){int count=latch_attempt(-1);assert(count>0);for(int i=0;i<count;++i)latch_attempt(i);latch_fault_sites=(uint32_t)count;}
static void point_height(GmPoints *p,double height){uint32_t handle=0;double values[]={0,0,height};assert(gm_points_put(p,values,&handle,1));}
static void terrain_height(GmTerrain *t,double height){
    double bounds[]={-180,90,180,-90};float samples[]={(float)height,(float)height,(float)height,(float)height};uint8_t valid[]={1,1,1,1};
    GmHeightGrid *grid=gm_height_grid_create(2,2,GM_EQUIRECTANGULAR,GM_HEIGHT_NODES,0,bounds,samples,valid,4, NULL);uint32_t record[]={1,0,0,0};
    assert(grid&&gm_terrain_replace_set(t,record,bounds,1,0,height,height));
    t->entries[0].current=grid;grid->owner=t;t->info[2]=t->info[3]=height;t->info[4]=4;t->info[5]+=grid->allocated_bytes;
}
static void clip_expected(GmComposition *c,GmCamera *camera,const GmTerrain *terrain,int elevated,double maximum){
    int allocations=attempts;assert(!gm_composition_clip(c,camera,terrain));assert(attempts==allocations);
    double near=elevated?.1:fmax(.1,camera->view[2]/10),far=camera->view[2]+2*GM_RADIUS+2*fmin(maximum,DBL_MAX/4);
    assert(camera->clip[0]==near&&camera->clip[1]==far);
}
static void clip(void){
    Fixture f=fixture();Icon i=icon(&f);GmValues *r=appearance(f.clock,1);GmComposition *c=gm_composition_create();GmCamera *camera=gm_camera_create(0,0,10000,0,0,800,600,45);assert(c&&camera);
    assert(!gm_composition_source_add(c,1,1,gm_state_points(f.state)));assert(!gm_composition_source_add(c,2,0,NULL));settings(c,1);assert(!gm_composition_layer_add(c,1,1,0,i.values,i.styles));settings(c,0);assert(!gm_composition_layer_add(c,2,2,0,r,NULL));
    clip_expected(c,camera,NULL,0,0);point_height(gm_state_points(f.state),-100);clip_expected(c,camera,NULL,1,0);
    point_height(gm_state_points(f.state),500);clip_expected(c,camera,NULL,1,500);
    settings(c,1);gm_composition_input(c)->visible=0;assert(!gm_composition_layer_update(c,1));clip_expected(c,camera,NULL,0,0);
    const double heights[]={-100,0,500,DBL_MAX};for(uint32_t n=0;n<4;++n){settings(c,0);gm_composition_input(c)->mode=1;gm_composition_input(c)->height=heights[n];assert(!gm_composition_layer_update(c,2));clip_expected(c,camera,NULL,heights[n]!=0,fmax(0,heights[n]));}
    settings(c,0);assert(!gm_composition_layer_update(c,2));GmTerrain *terrain=gm_terrain_create();assert(terrain);
    terrain_height(terrain,400);clip_expected(c,camera,terrain,1,400);
    gm_terrain_clear(terrain);clip_expected(c,camera,terrain,0,0);assert(!gm_composition_referenced(c));uint32_t saved=gm_composition_referenced_data(c)[0];uint32_t count=gm_composition_referenced_count(c);
    clip_expected(c,camera,NULL,0,0);assert(count==gm_composition_referenced_count(c)&&saved==gm_composition_referenced_data(c)[0]);
    double old[2];memcpy(old,camera->clip,sizeof(old));camera->view[2]=NAN;assert(gm_composition_clip(c,camera,NULL)==-1);assert(!memcmp(old,camera->clip,sizeof(old)));
    gm_composition_destroy(c);gm_camera_destroy(camera);gm_terrain_destroy(terrain);gm_values_destroy(r);free_icon(i);free_fixture(f);empty();
}
static void clip_boundaries(void){
    Fixture f=fixture();Icon i=icon(&f);GmComposition *c=gm_composition_create();GmCamera *camera=gm_camera_create(0,0,1000,0,0,800,600,45);GmTerrain *terrain=gm_terrain_create();assert(c&&camera&&terrain);
    assert(!gm_composition_source_add(c,1,1,gm_state_points(f.state)));settings(c,1);assert(!gm_composition_layer_add(c,1,1,0,i.values,i.styles));
    // Selection start and prepare start must both restore the common interval
    // after camera evaluation has reset clip; the two later boundaries see new data.
    clip_expected(c,camera,NULL,0,0);gm_camera_update(camera,0,0,2000,0,0,800,600,45);clip_expected(c,camera,NULL,0,0);
    terrain_height(terrain,3000);
    assert(gm_camera_bind_surface(camera,NULL,terrain,1));assert(camera->view[2]>=3001);clip_expected(c,camera,terrain,1,3000);
    point_height(gm_state_points(f.state),8000);clip_expected(c,camera,terrain,1,8000);
    gm_camera_destroy(camera);gm_composition_destroy(c);gm_terrain_destroy(terrain);free_icon(i);free_fixture(f);empty();
}
static void invalid(void){
    Fixture f=fixture();Icon a=icon(&f),b=icon(&f);GmComposition *c=gm_composition_create();assert(c);pair(c,&f,a,b);leaders(c,1,1);
    const GmCompositionGroup *output=gm_composition_icon_groups_data(c);GmCompositionGroup saved[2];memcpy(saved,output,sizeof(saved));int before=attempts;
    assert(gm_composition_source_add(c,0,0,NULL)==-1);assert(gm_composition_source_add(c,UINT32_MAX,0,NULL)==-1);assert(gm_composition_source_add(c,1,0,NULL)==-1);assert(gm_composition_source_add(c,3,1,NULL)==-1);
    assert(gm_composition_layer_add(c,2,1,0,a.values,a.styles)==-1);assert(gm_composition_layer_add(c,3,5,0,a.values,a.styles)==-1);assert(gm_composition_layer_add(c,3,1,9,a.values,a.styles)==-1);assert(gm_composition_layer_add(c,3,1,0,b.values,a.styles)==-1);
    GmPoints *other=gm_points_create();assert(other);assert(!gm_composition_source_add(c,3,1,other));leaders(c,1,1);before=attempts;assert(gm_composition_layer_add(c,3,3,0,a.values,a.styles)==-1);
    for(uint32_t i=0;i<7;++i){settings(c,1);GmCompositionSettings *s=gm_composition_input(c);if(i==0)s->visible=2;if(i==1)s->mode=3;if(i==2)s->meters=2;if(i==3)s->rotation_alignment=3;if(i==4)s->anchor_x=NAN;if(i==5)s->anchor_y=1.1;if(i==6)s->height=1;assert(gm_composition_layer_update(c,1)==-1);assert(!memcmp(saved,output,sizeof(saved)));}
    assert(gm_composition_layer_move(c,1,999)==-1);assert(gm_composition_layer_remove(c,999)==-1);assert(gm_composition_layer_update(c,999)==-1);assert(!gm_composition_displayed(c,999));assert(attempts==before);
    assert(gm_composition_referenced(NULL)==-1&&gm_composition_point_sources(NULL)==-1&&gm_composition_icon_groups(NULL)==-1);assert(!gm_composition_input(NULL));gm_composition_clear(NULL);gm_composition_destroy(NULL);
    gm_composition_destroy(c);gm_points_destroy(other);free_icon(a);free_icon(b);free_fixture(f);empty();
}
static uint32_t registration_fault_sites[7];
static double observed_memory[4], observed_work[7];
static size_t observed_tracked_bytes;
static int registration_attempt(int layers,uint32_t count,int site){
    Fixture f=fixture();Icon i=icon(&f);GmComposition *c=gm_composition_create();assert(c);
    if(layers){assert(!gm_composition_source_add(c,1,1,gm_state_points(f.state)));settings(c,1);for(uint32_t n=1;n<=count;++n)assert(!gm_composition_layer_add(c,n,1,0,i.values,i.styles));}
    else for(uint32_t n=1;n<=count;++n)assert(!gm_composition_source_add(c,n,n==1?1:0,n==1?gm_state_points(f.state):NULL));
    assert(!gm_composition_referenced(c)&&!gm_composition_point_sources(c)&&!gm_composition_icon_groups(c));
    GmComposition snapshot=*c;GmCompositionGroup groups[8];uint32_t points[8],refs[8];
    if(c->group_count)memcpy(groups,c->groups,(size_t)c->group_count*sizeof(*groups));
    if(c->point_count)memcpy(points,c->points,(size_t)c->point_count*4);
    if(c->referenced_count)memcpy(refs,c->referenced,(size_t)c->referenced_count*4);
    size_t bytes=live_bytes;double own=gm_composition_memory()[3];int before=attempts,failures=injected_failures;fail_after=site<0?-1:before+site;
    int status=layers?gm_composition_layer_add(c,count+1,1,0,i.values,i.styles):gm_composition_source_add(c,count+1,0,NULL);fail_after=-1;int used=attempts-before;
    if(site>=0){assert(status==-2&&injected_failures==failures+1);assert(live_bytes==bytes&&gm_composition_memory()[3]==own);assert(!memcmp(&snapshot,c,sizeof(snapshot)));
        if(c->group_count)assert(!memcmp(groups,c->groups,(size_t)c->group_count*sizeof(*groups)));
    if(c->point_count)assert(!memcmp(points,c->points,(size_t)c->point_count*4));
    if(c->referenced_count)assert(!memcmp(refs,c->referenced,(size_t)c->referenced_count*4));
        assert(!(layers?gm_composition_layer_add(c,count+1,1,0,i.values,i.styles):gm_composition_source_add(c,count+1,0,NULL)));
    }else assert(!status);
    assert((layers?c->layer_count:c->source_count)==count+1);
    gm_composition_destroy(c);free_icon(i);free_fixture(f);empty();return used;
}
static void allocation(void){
    int before=attempts,failures=injected_failures;fail_after=before;assert(!gm_composition_create());fail_after=-1;assert(injected_failures==failures+1);registration_fault_sites[0]=1;empty();
    const uint32_t counts[]={0,2,4};for(int layers=0;layers<=1;++layers)for(uint32_t n=0;n<3;++n){int sites=registration_attempt(layers,counts[n],-1);assert(sites>0);registration_fault_sites[1+layers*3+n]=(uint32_t)sites;for(int site=0;site<sites;++site)registration_attempt(layers,counts[n],site);}
}
static void capacity(void){
    Fixture f=fixture();Icon i=icon(&f);GmComposition *c=gm_composition_create();assert(c);assert(!gm_composition_source_add(c,1,1,gm_state_points(f.state)));settings(c,1);
    int n=attempts;c->source_count=INT32_MAX;assert(gm_composition_source_add(c,2,0,NULL)==-3);c->source_count=1;
    c->layer_count=INT32_MAX;assert(gm_composition_layer_add(c,1,1,0,i.values,i.styles)==-3);c->layer_count=0;
    c->sources->references=UINT32_MAX;assert(gm_composition_layer_add(c,1,1,0,i.values,i.styles)==-3);c->sources->references=0;
    assert(composition_capacity(1u<<30,INT32_MAX)==INT32_MAX);assert(!composition_product(2,SIZE_MAX));assert(attempts==n);
    assert(!gm_composition_layer_add(c,INT32_MAX,1,0,i.values,i.styles));assert(!gm_composition_layer_remove(c,INT32_MAX));assert(!gm_composition_source_remove(c,1));
    gm_composition_destroy(c);free_icon(i);free_fixture(f);empty();
}
static void observation(void){
    Fixture f=fixture();Icon a=icon(&f),b=icon(&f);size_t before=live_bytes;double work[7];memcpy(work,gm_composition_observe(0),sizeof(work));
    GmComposition *c=gm_composition_create();assert(c);pair(c,&f,a,b);leaders(c,1,1);assert(!memcmp(work,gm_composition_observe(0),sizeof(work)));
    assert(gm_composition_memory()[0]==1&&gm_composition_memory()[1]==1&&gm_composition_memory()[2]==2);assert((double)(live_bytes-before)==gm_composition_memory()[3]);
    memcpy(observed_memory,gm_composition_memory(),sizeof(observed_memory));observed_tracked_bytes=live_bytes-before;
    GmCamera *camera=gm_camera_create(0,0,1000,0,0,800,600,45);assert(camera);int n=attempts;
    memcpy(work,gm_composition_observe(1),sizeof(work));assert(!gm_composition_referenced(c)&&!gm_composition_point_sources(c));leaders(c,1,1);clip_expected(c,camera,NULL,0,0);
    const double *now=gm_composition_observe(1);assert(now[0]>work[0]&&now[1]>work[1]&&now[2]-work[2]==1&&now[3]-work[3]==1&&now[4]-work[4]==1&&now[5]-work[5]==8&&now[6]==work[6]);
    for(uint32_t k=0;k<7;++k)observed_work[k]=now[k]-work[k];
    assert(attempts==n);memcpy(work,now,sizeof(work));gm_composition_referenced_data(c);gm_composition_referenced_count(c);gm_composition_memory();assert(!memcmp(work,gm_composition_observe(1),sizeof(work)));
    gm_composition_observe(0);leaders(c,1,1);assert(!memcmp(work,gm_composition_observe(0),sizeof(work)));
    gm_composition_observe(1);double allocations=gm_composition_observe(1)[6];
    assert(!gm_composition_source_add(c,2,0,NULL));settings(c,1);assert(!gm_composition_layer_add(c,3,1,0,a.values,a.styles));
    assert(gm_composition_observe(1)[6]-allocations==2);
    n=attempts;settings(c,1);gm_composition_input(c)->visible=0;assert(!gm_composition_layer_update(c,1));
    assert(!gm_composition_layer_move(c,3,1));assert(!gm_composition_layer_remove(c,3));assert(!gm_composition_source_remove(c,2));assert(attempts==n);
    gm_composition_observe(0);
    gm_camera_destroy(camera);gm_composition_clear(c);free_icon(a);free_icon(b);free_fixture(f);assert(live_bytes==(size_t)gm_composition_memory()[3]);gm_composition_destroy(c);empty();
}
static void large(void){
    Fixture f=fixture();GmValues *r=appearance(f.clock,1);GmComposition *c=gm_composition_create();assert(c);settings(c,0);
    for(uint32_t n=1;n<=1025;++n){assert(!gm_composition_source_add(c,n,0,NULL));assert(!gm_composition_layer_add(c,n,n,0,r,NULL));}
    int before=attempts;assert(!gm_composition_referenced(c));assert(gm_composition_referenced_count(c)==1025);for(uint32_t n=0;n<1025;++n)assert(gm_composition_referenced_data(c)[n]==n+1);
    assert(!gm_composition_layer_move(c,1025,1));assert(!gm_composition_referenced(c));assert(gm_composition_referenced_data(c)[0]==1025);assert(attempts==before);
    gm_composition_destroy(c);gm_values_destroy(r);free_fixture(f);empty();
}
static uint32_t registry(GmLayers *r,const char *text,uint32_t op){size_t length=strlen(text);void *input=gm_layers_reserve(r,(uint32_t)length);assert(input);memcpy(input,text,length);int id=gm_layers_access(r,(uint32_t)length,op);assert(id>0);return (uint32_t)id;}
static void generations(void){
    Fixture f=fixture();Icon a=icon(&f),b=icon(&f);GmLayers *r=gm_layers_create();GmComposition *c=gm_composition_create();assert(r&&c);
    uint32_t first=registry(r,"layer",1),second=registry(r,"other",1);pair(c,&f,a,b);assert(first==1&&second==2);leaders(c,first,first);
    assert(!gm_composition_layer_remove(c,first));assert(registry(r,"layer",2)==first);uint32_t again=registry(r,"layer",1);assert(again>second);
    settings(c,1);assert(!gm_composition_layer_add(c,again,1,second,a.values,a.styles));leaders(c,second,second);const GmCompositionGroup *g=gm_composition_icon_groups_data(c);assert(g[0].layer==second&&g[1].layer==again);
    gm_composition_destroy(c);gm_layers_destroy(r);free_icon(a);free_icon(b);free_fixture(f);empty();
}
int main(int argc,char **argv){assert(argc==2);
    if(!strcmp(argv[1],"registration"))registration();else if(!strcmp(argv[1],"shape"))shape();else if(!strcmp(argv[1],"clocks"))clocks();else if(!strcmp(argv[1],"latch"))latch();else if(!strcmp(argv[1],"latch-allocation"))latch_allocation();else if(!strcmp(argv[1],"clip"))clip();else if(!strcmp(argv[1],"clip-boundaries"))clip_boundaries();else if(!strcmp(argv[1],"invalid"))invalid();else if(!strcmp(argv[1],"allocation"))allocation();else if(!strcmp(argv[1],"capacity"))capacity();else if(!strcmp(argv[1],"observation"))observation();else if(!strcmp(argv[1],"large"))large();else if(!strcmp(argv[1],"generations"))generations();else assert(0);
    if(getenv("GM_COMPOSITION_REPORT"))printf("{\"scenario\":\"%s\",\"attempts\":%d,\"injectedFailures\":%d,\"finalBytes\":%zu,\"peakFixtureBytes\":%zu,\"registrationFaultSites\":[%u,%u,%u,%u,%u,%u,%u],\"latchFaultSites\":%u,\"observedMemory\":[%.0f,%.0f,%.0f,%.0f],\"observedTrackedBytes\":%zu,\"observedWork\":[%.0f,%.0f,%.0f,%.0f,%.0f,%.0f,%.0f]}\n",argv[1],attempts,injected_failures,live_bytes,peak_bytes,registration_fault_sites[0],registration_fault_sites[1],registration_fault_sites[2],registration_fault_sites[3],registration_fault_sites[4],registration_fault_sites[5],registration_fault_sites[6],latch_fault_sites,observed_memory[0],observed_memory[1],observed_memory[2],observed_memory[3],observed_tracked_bytes,observed_work[0],observed_work[1],observed_work[2],observed_work[3],observed_work[4],observed_work[5],observed_work[6]);
    else puts("ok");
    return 0;
}
