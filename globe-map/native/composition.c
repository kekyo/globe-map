// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "composition.h"
#include <float.h>
#include <limits.h>
#include <stddef.h>
#include <stdlib.h>
#include <math.h>
#include <string.h>

typedef struct CompositionSource {
    struct CompositionSource *next, *previous;
    GmPoints *points;
    uint32_t id, kind, references, seen;
} CompositionSource;
typedef struct CompositionLayer {
    struct CompositionLayer *next, *previous, *draw_next, *draw_previous;
    CompositionSource *source;
    GmValues *values;
    GmIconStyles *styles;
    GmCompositionSettings settings;
    uint32_t id, leader;
} CompositionLayer;
struct GmComposition {
    CompositionSource *sources, *last_source;
    CompositionLayer *layers, *last_layer, *draw, *last_draw;
    uint32_t source_count, layer_count, source_capacity, layer_capacity;
    uint32_t referenced_count, point_count, group_count;
    uint32_t *referenced, *points;
    GmCompositionGroup *groups;
    GmCompositionSettings input;
};
typedef char CompositionSettingsSize[(sizeof(GmCompositionSettings)==40&&
    offsetof(GmCompositionSettings,anchor_x)==16&&offsetof(GmCompositionSettings,height)==32)?1:-1];
typedef char CompositionGroupSize[sizeof(GmCompositionGroup)==12?1:-1];
static int composition_enabled;
static double composition_work[7], composition_memory[4];
static void composition_count(uint32_t index,double amount){if(composition_enabled)composition_work[index]+=amount;}
static void *composition_alloc(size_t bytes){
    void *p=calloc(1,bytes);
    if(p){composition_memory[3]+=(double)bytes;composition_count(6,1);}
    return p;
}
static void composition_free(void *p,size_t bytes){if(p){composition_memory[3]-=(double)bytes;free(p);}}
static int composition_product(uint32_t count,size_t unit){return (size_t)count<=SIZE_MAX/unit;}
static uint32_t composition_capacity(uint32_t old,uint32_t needed){
    uint32_t capacity=old?old:4;
    while(capacity<needed){if(capacity>(uint32_t)INT32_MAX/2)return INT32_MAX;capacity*=2;}
    return capacity;
}
static int composition_id(uint32_t id){return id&&id<=INT32_MAX;}
static CompositionSource *composition_source(GmComposition *o,uint32_t id){
    if(o)for(CompositionSource *s=o->sources;s;s=s->next){composition_count(0,1);if(s->id==id)return s;}
    return NULL;
}
static CompositionLayer *composition_layer(GmComposition *o,uint32_t id){
    if(o)for(CompositionLayer *l=o->layers;l;l=l->next){composition_count(1,1);if(l->id==id)return l;}
    return NULL;
}
static int composition_settings(const GmCompositionSettings *s,int icon){
    if(s->visible>1||s->rotation_alignment>(icon ? GM_ICON_ROTATION_BEARING : GM_ICON_ROTATION_IMAGE))return 0;
    if(icon)return s->mode<=2&&s->meters<=1&&isfinite(s->anchor_x)&&s->anchor_x>=0&&s->anchor_x<=1&&
        isfinite(s->anchor_y)&&s->anchor_y>=0&&s->anchor_y<=1&&s->height==0;
    return s->mode<=1&&!s->meters&&s->anchor_x==0&&s->anchor_y==0&&isfinite(s->height)&&
        (s->mode==1||s->height==0);
}
static int composition_visible(const CompositionLayer *l){return l->settings.visible&&gm_values_items(l->values)[0].current>0;}
static void composition_invalidate(GmComposition *o){o->referenced_count=o->point_count=o->group_count=0;}
static void composition_draw_insert(GmComposition *o,CompositionLayer *l,CompositionLayer *before){
    l->draw_next=before;l->draw_previous=before?before->draw_previous:o->last_draw;
    if(l->draw_previous)l->draw_previous->draw_next=l;else o->draw=l;
    if(before)before->draw_previous=l;else o->last_draw=l;
}
static void composition_draw_remove(GmComposition *o,CompositionLayer *l){
    if(l->draw_previous)l->draw_previous->draw_next=l->draw_next;else o->draw=l->draw_next;
    if(l->draw_next)l->draw_next->draw_previous=l->draw_previous;else o->last_draw=l->draw_previous;
}
GmComposition *gm_composition_create(void){
    GmComposition *o=composition_alloc(sizeof(*o));if(o)++composition_memory[0];return o;
}
GmCompositionSettings *gm_composition_input(GmComposition *o){return o?&o->input:NULL;}
int gm_composition_source_add(GmComposition *o,uint32_t id,uint32_t kind,GmPoints *points){
    if(!o||!composition_id(id)||kind>2||!!points!=!!kind||composition_source(o,id))return -1;
    if(o->source_count>=INT32_MAX)return -3;
    uint32_t capacity=composition_capacity(o->source_capacity,o->source_count+1);
    if(!composition_product(capacity,sizeof(uint32_t)))return -3;
    CompositionSource *s=composition_alloc(sizeof(*s));if(!s)return -2;
    uint32_t *refs=NULL,*ids=NULL;
    // Prepare both independent result buffers before replacing either old buffer.
    // Failed registration must leave even the last borrowed query output intact.
    if(capacity!=o->source_capacity){
        refs=composition_alloc((size_t)capacity*sizeof(*refs));
        if(refs)ids=composition_alloc((size_t)capacity*sizeof(*ids));
        if(!refs||!ids){composition_free(refs,(size_t)capacity*sizeof(*refs));composition_free(ids,(size_t)capacity*sizeof(*ids));composition_free(s,sizeof(*s));return -2;}
    }
    if(refs){
        composition_free(o->referenced,(size_t)o->source_capacity*sizeof(*refs));
        composition_free(o->points,(size_t)o->source_capacity*sizeof(*ids));
        o->referenced=refs;o->points=ids;o->source_capacity=capacity;
    }
    s->id=id;s->kind=kind;s->points=points;s->previous=o->last_source;
    if(o->last_source)o->last_source->next=s;else o->sources=s;
    o->last_source=s;++o->source_count;++composition_memory[1];composition_invalidate(o);return 0;
}
int gm_composition_source_remove(GmComposition *o,uint32_t id){
    CompositionSource *s=composition_source(o,id);if(!s||s->references)return -1;
    if(s->previous)s->previous->next=s->next;else o->sources=s->next;
    if(s->next)s->next->previous=s->previous;else o->last_source=s->previous;
    --o->source_count;--composition_memory[1];composition_free(s,sizeof(*s));composition_invalidate(o);return 0;
}
int gm_composition_layer_add(GmComposition *o,uint32_t id,uint32_t source,uint32_t before,GmValues *values,GmIconStyles *styles){
    if(!o||!composition_id(id)||!values||composition_layer(o,id))return -1;
    CompositionSource *s=composition_source(o,source);CompositionLayer *next=before?composition_layer(o,before):NULL;
    if(!s||(before&&!next)||(s->kind!=2 && !!styles!=(int)s->kind)||!composition_settings(&o->input,styles!=NULL))return -1;
    if(styles&&(gm_icon_styles_points(styles)!=s->points||gm_icon_styles_values(styles)!=values))return -1;
    if(o->layer_count>=INT32_MAX||s->references==UINT32_MAX)return -3;
    uint32_t capacity=composition_capacity(o->layer_capacity,o->layer_count+1);
    if(!composition_product(capacity,sizeof(GmCompositionGroup)))return -3;
    CompositionLayer *l=composition_alloc(sizeof(*l));if(!l)return -2;
    GmCompositionGroup *groups=NULL;
    if(capacity!=o->layer_capacity){groups=composition_alloc((size_t)capacity*sizeof(*groups));if(!groups){composition_free(l,sizeof(*l));return -2;}}
    if(groups){composition_free(o->groups,(size_t)o->layer_capacity*sizeof(*groups));o->groups=groups;o->layer_capacity=capacity;}
    l->id=id;l->source=s;l->values=values;l->styles=styles;l->settings=o->input;l->previous=o->last_layer;
    if(o->last_layer)o->last_layer->next=l;else o->layers=l;
    o->last_layer=l;composition_draw_insert(o,l,next);++s->references;++o->layer_count;++composition_memory[2];composition_invalidate(o);return 0;
}
int gm_composition_layer_update(GmComposition *o,uint32_t id){
    CompositionLayer *l=composition_layer(o,id);if(!l||!composition_settings(&o->input,l->styles!=NULL))return -1;
    l->settings=o->input;composition_invalidate(o);return 0;
}
int gm_composition_layer_move(GmComposition *o,uint32_t id,uint32_t before){
    CompositionLayer *l=composition_layer(o,id),*next=before?composition_layer(o,before):NULL;
    if(!l||(before&&!next))return -1;
    if(l!=next&&l->draw_next!=next){composition_draw_remove(o,l);composition_draw_insert(o,l,next);composition_invalidate(o);}
    return 0;
}
int gm_composition_layer_remove(GmComposition *o,uint32_t id){
    CompositionLayer *l=composition_layer(o,id);if(!l)return -1;
    composition_draw_remove(o,l);
    if(l->previous)l->previous->next=l->next;else o->layers=l->next;
    if(l->next)l->next->previous=l->previous;else o->last_layer=l->previous;
    --l->source->references;--o->layer_count;--composition_memory[2];composition_free(l,sizeof(*l));composition_invalidate(o);return 0;
}
int gm_composition_displayed(GmComposition *o,uint32_t id){CompositionLayer *l=composition_layer(o,id);return l?composition_visible(l):0;}
static void composition_reset_seen(GmComposition *o){for(CompositionSource *s=o->sources;s;s=s->next){composition_count(0,1);s->seen=0;}}
int gm_composition_referenced(GmComposition *o){
    if(!o)return -1;
    composition_reset_seen(o);o->referenced_count=0;
    for(CompositionLayer *l=o->draw;l;l=l->draw_next){composition_count(1,1);
        if(composition_visible(l)&&!l->source->seen){l->source->seen=1;o->referenced[o->referenced_count++]=l->source->id;composition_count(5,1);}
    }
    return 0;
}
uint32_t gm_composition_referenced_count(const GmComposition *o){return o?o->referenced_count:0;}
const uint32_t *gm_composition_referenced_data(const GmComposition *o){return o?o->referenced:NULL;}
int gm_composition_point_sources(GmComposition *o){
    if(!o)return -1;
    o->point_count=0;
    for(CompositionSource *s=o->sources;s;s=s->next){composition_count(0,1);if(s->kind){o->points[o->point_count++]=s->id;composition_count(5,1);}}
    return 0;
}
uint32_t gm_composition_point_sources_count(const GmComposition *o){return o?o->point_count:0;}
const uint32_t *gm_composition_point_sources_data(const GmComposition *o){return o?o->points:NULL;}
static int composition_same(const CompositionLayer *a,const CompositionLayer *b){
    composition_count(2,1);
    if(gm_icon_styles_default_image(a->styles)!=gm_icon_styles_default_image(b->styles)||
        a->settings.mode!=b->settings.mode||a->settings.rotation_alignment!=b->settings.rotation_alignment||a->settings.meters!=b->settings.meters||
        a->settings.anchor_x!=b->settings.anchor_x||a->settings.anchor_y!=b->settings.anchor_y)return 0;
    const GmValue *left=gm_values_items(a->values),*right=gm_values_items(b->values);
    for(uint32_t i=1;i<=5;++i)if(left[i].current!=right[i].current)return 0;
    return 1;
}
int gm_composition_icon_groups(GmComposition *o){
    if(!o)return -1;
    o->group_count=0;
    for(CompositionLayer *l=o->layers;l;l=l->next){
        composition_count(1,1);if(!l->styles)continue;
        int visible=composition_visible(l);l->leader=visible?l->id:0;
        // Search creation-ordered leaders, never draw order. A latched override
        // is independent even after its final individual value has been cleared.
        if(visible&&!gm_icon_styles_has_overrides(l->styles))
            for(CompositionLayer *candidate=o->layers;candidate!=l;candidate=candidate->next){
                composition_count(1,1);
                if(candidate->styles&&candidate->source==l->source&&candidate->leader==candidate->id&&
                    !gm_icon_styles_has_overrides(candidate->styles)&&composition_same(candidate,l)){
                    l->leader=candidate->id;break;
                }
            }
        o->groups[o->group_count++]=(GmCompositionGroup){l->id,l->leader,(uint32_t)visible};composition_count(5,3);
    }
    return 0;
}
uint32_t gm_composition_icon_groups_count(const GmComposition *o){return o?o->group_count:0;}
const GmCompositionGroup *gm_composition_icon_groups_data(const GmComposition *o){return o?o->groups:NULL;}
int gm_composition_clip(GmComposition *o,GmCamera *camera,const GmTerrain *terrain){
    if(!o||!camera)return -1;
    composition_count(3,1);
    double z=camera->view[2];if(!isfinite(z))return -1;
    const double *info=terrain?gm_terrain_info(terrain):NULL;
    int elevated=info&&info[1]!=0;double maximum=info?info[9]:0;
    composition_reset_seen(o);
    for(CompositionLayer *l=o->draw;l;l=l->draw_next){
        composition_count(1,1);if(!composition_visible(l))continue;
        CompositionSource *s=l->source;
        if(s->kind&&!s->seen){s->seen=1;composition_count(4,1);const double *bounds=gm_points_height_bounds(s->points);
            elevated|=bounds[0]!=0||bounds[1]!=0;maximum=fmax(maximum,bounds[1]);
        }
        if(!l->styles&&l->settings.mode==1&&l->settings.height!=0){elevated=1;maximum=fmax(maximum,l->settings.height);}
    }
    // Keep this order identical to the old shared clip expression. The caller
    // repeats it at four distinct frame boundaries, including after notifications.
    double near=elevated?.1:fmax(.1,z/10),far=z+2*GM_RADIUS+2*fmin(maximum,DBL_MAX/4);
    return gm_camera_set_clip(camera,near,far)?0:-1;
}
void gm_composition_clear(GmComposition *o){
    if(!o)return;
    for(CompositionLayer *l=o->layers;l;){CompositionLayer *next=l->next;--composition_memory[2];composition_free(l,sizeof(*l));l=next;}
    for(CompositionSource *s=o->sources;s;){CompositionSource *next=s->next;--composition_memory[1];composition_free(s,sizeof(*s));s=next;}
    o->sources=o->last_source=NULL;o->layers=o->last_layer=o->draw=o->last_draw=NULL;o->source_count=o->layer_count=0;composition_invalidate(o);
}
void gm_composition_destroy(GmComposition *o){
    if(!o)return;
    gm_composition_clear(o);composition_free(o->referenced,(size_t)o->source_capacity*sizeof(*o->referenced));
    composition_free(o->points,(size_t)o->source_capacity*sizeof(*o->points));
    composition_free(o->groups,(size_t)o->layer_capacity*sizeof(*o->groups));--composition_memory[0];composition_free(o,sizeof(*o));
}
const double *gm_composition_observe(int enabled){composition_enabled=!!enabled;return composition_work;}
const double *gm_composition_memory(void){return composition_memory;}
