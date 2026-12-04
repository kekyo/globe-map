#include "icon-images.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Tracking itself allocates nothing, so every byte belongs to the atlas.
typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation tracked[16384];
// Linker interposition is invisible to the compiler's builtin malloc model.
// Reload counters changed by wrappers across calls to the included production code.
static volatile size_t live_bytes, peak_bytes;
static volatile int attempts, fail_at = -1, failures;
void *__real_malloc(size_t bytes);
void __real_free(void *pointer);
void *__wrap_malloc(size_t bytes) {
    if (attempts++ == fail_at) { ++failures; return NULL; }
    void *pointer = __real_malloc(bytes);
    if (!pointer) return NULL;
    for (size_t i=0;i<sizeof(tracked)/sizeof(*tracked);++i) if(!tracked[i].pointer) {
        tracked[i]=(Allocation){pointer,bytes}; live_bytes+=bytes;
        if(live_bytes>peak_bytes)peak_bytes=live_bytes;
        return pointer;
    }
    assert(0); return NULL;
}
void __wrap_free(void *pointer) {
    if(!pointer)return;
    for(size_t i=0;i<sizeof(tracked)/sizeof(*tracked);++i)if(tracked[i].pointer==pointer){
        live_bytes-=tracked[i].bytes;tracked[i]=(Allocation){0};__real_free(pointer);return;
    }
    assert(0);
}
// Private fields are used only for otherwise unreachable identity/reference limits.
#include "../../native/icon-images.c"
static void accounting(void){const double *m=gm_icon_images_memory();assert(m[3]+m[4]+m[5]==m[6]&&m[6]==(double)live_bytes);}
static void empty(void){accounting();for(unsigned i=0;i<7;++i)assert(gm_icon_images_memory()[i]==0);assert(!live_bytes);}
static void placement(GmIconImages *s,uint32_t h,uint32_t page,uint32_t x,uint32_t y,uint32_t w,uint32_t height){
    const double *p=gm_icon_images_info(s,h);assert(p&&p[0]==page&&p[1]==x&&p[2]==y&&p[3]==w&&p[4]==height&&p[5]==(double)w*height*4);
}
static uint32_t add(GmIconImages *s,uint32_t w,uint32_t h,uint32_t limit){
    unsigned char *p=gm_icon_images_reserve(s,w,h,limit);assert(p);
    for(size_t i=0;i<(size_t)w*h*4;++i)p[i]=(unsigned char)(i*37+19);
    accounting();int before=attempts;uint32_t handle=gm_icon_images_commit(s);assert(handle&&attempts==before);accounting();return handle;
}
static void page_size(GmIconImages *s,uint32_t id,uint32_t w,uint32_t h){
    const double *p=gm_icon_images_page(s,id);assert(p&&p[0]==w&&p[1]==h&&p[3]==(double)w*h*4);
    const float *t=gm_icon_images_texels(s,id);assert(t&&t[0]==(float)(1.0/w)&&t[1]==(float)(1.0/h));
}
static void lifecycle(void){
    GmIconImages *s=gm_icon_images_create();assert(s);
    unsigned char *p=gm_icon_images_reserve(s,2,1,4096);assert(p);
    memcpy(p,(unsigned char[]){255,128,0,128,10,20,30,255},8);assert(!gm_icon_images_pages(s)[0]);
    uint32_t a=gm_icon_images_commit(s);assert(a);
    assert(!memcmp(gm_icon_images_pixels(s,a),(unsigned char[]){128,64,0,128,10,20,30,255},8));
    placement(s,a,1,0,0,2,1);assert(!gm_icon_images_commit(s)&&gm_icon_images_pixels(s,a)[0]==128);
    int before=attempts;assert(gm_icon_images_remove(s,a));
    assert(!gm_icon_images_remove(s,a)&&!gm_icon_images_get(s,a));
    assert(!gm_icon_images_page(s,1)&&!gm_icon_images_texels(s,1)&&!gm_icon_images_page_images(s,1)&&!gm_icon_images_pages(s)[0]);
    assert(attempts==before&&add(s,1,1,64)==a);placement(s,a,2,0,0,1,1);
    gm_icon_images_destroy(s);empty();
}
static void rounding(void){
    GmIconImages *s=gm_icon_images_create();assert(s);
    unsigned char *p=gm_icon_images_reserve(s,256,256,1024);assert(p);
    for(unsigned a=0;a<256;++a)for(unsigned c=0;c<256;++c){size_t i=((size_t)a*256+c)*4;p[i]=p[i+1]=p[i+2]=c;p[i+3]=a;}
    uint32_t h=gm_icon_images_commit(s);assert(h);const unsigned char *out=gm_icon_images_pixels(s,h);
    for(unsigned a=0;a<256;++a)for(unsigned c=0;c<256;++c){
        size_t i=((size_t)a*256+c)*4;unsigned char expected=(unsigned char)floor(c*(a/255.0)+.5);
        assert(out[i]==expected&&out[i+1]==expected&&out[i+2]==expected&&out[i+3]==a);
    }
    // Asymmetry in both axes detects row reversal and transposition.
    unsigned char source[]={1,2,3,255,4,5,6,255,7,8,9,255,10,11,12,255,13,14,15,255,16,17,18,255};
    p=gm_icon_images_reserve(s,2,3,1024);assert(p);memcpy(p,source,sizeof(source));
    h=gm_icon_images_commit(s);assert(h&&!memcmp(gm_icon_images_pixels(s,h),source,sizeof(source)));
    gm_icon_images_destroy(s);empty();
}
static void rectangles(void){
    GmIconImages *s=gm_icon_images_create();assert(s);
    uint32_t a=add(s,8,8,16),b=add(s,8,8,16),c=add(s,8,8,16),d=add(s,8,8,16);
    // Best area selects the smaller bottom remainder before the right one.
    placement(s,a,1,0,0,8,8);placement(s,b,1,0,8,8,8);placement(s,c,1,8,0,8,8);placement(s,d,1,8,8,8,8);
    assert(gm_icon_images_remove(s,a)&&gm_icon_images_remove(s,d));
    // Equal-area candidates keep release order; right/bottom splits stay stable.
    a=add(s,4,4,16);d=add(s,4,4,16);placement(s,a,1,0,0,4,4);placement(s,d,1,0,4,4,4);
    uint32_t e=add(s,4,8,16);placement(s,e,1,4,0,4,8);
    uint32_t expected[]={5,b,c,a,d,e};assert(!memcmp(gm_icon_images_page_images(s,1),expected,sizeof(expected)));
    int before=attempts;assert(gm_icon_images_remove(s,c)&&gm_icon_images_remove(s,e)&&gm_icon_images_remove(s,a)&&gm_icon_images_remove(s,d));assert(attempts==before);
    // Repeated horizontal/vertical merging recovers the complete right half.
    c=add(s,8,16,16);placement(s,c,1,8,0,8,16);a=add(s,8,8,16);placement(s,a,1,0,0,8,8);
    gm_icon_images_destroy(s);empty();
}
static void growth(void){
    GmIconImages *s=gm_icon_images_create();assert(s);
    uint32_t a=add(s,64,64,1024);page_size(s,1,64,64);const unsigned char *pixels=gm_icon_images_pixels(s,a);double rev=gm_icon_images_page(s,1)[2];
    uint32_t b=add(s,64,64,1024);placement(s,b,1,64,0,64,64);page_size(s,1,128,64);assert(gm_icon_images_page(s,1)[2]>rev);
    uint32_t c=add(s,128,64,1024);placement(s,c,1,0,64,128,64);page_size(s,1,128,128);
    assert(gm_icon_images_pixels(s,a)==pixels);placement(s,a,1,0,0,64,64);gm_icon_images_destroy(s);empty();
    s=gm_icon_images_create();assert(s);a=add(s,65,64,73);page_size(s,1,73,64);
    b=add(s,8,64,73);placement(s,b,1,65,0,8,64);rev=gm_icon_images_page(s,1)[2];
    c=add(s,73,9,73);placement(s,c,1,0,64,73,9);page_size(s,1,73,73);assert(gm_icon_images_page(s,1)[2]>rev);
    gm_icon_images_destroy(s);empty();
    s=gm_icon_images_create();assert(s);a=add(s,1024,1024,4096);
    b=add(s,1,1,4096);placement(s,b,2,0,0,1,1);
    page_size(s,1,1024,1024);page_size(s,2,64,64);
    gm_icon_images_destroy(s);empty();
}
static void large_pages(void){
    GmIconImages *s=gm_icon_images_create();assert(s);
    uint32_t large=add(s,1536,64,4096);page_size(s,1,2048,64);
    uint32_t small=add(s,512,64,4096);placement(s,small,1,1536,0,512,64);double rev=gm_icon_images_page(s,1)[2];
    uint32_t next=add(s,64,64,4096);placement(s,next,1,0,64,64,64);page_size(s,1,2048,128);assert(gm_icon_images_page(s,1)[2]>rev);
    placement(s,large,1,0,0,1536,64);
    uint32_t second=add(s,1536,128,4096);placement(s,second,2,0,0,1536,128);
    // The later page's existing free area wins over growing the earlier page.
    rev=gm_icon_images_page(s,1)[2];uint32_t later=add(s,64,128,4096);placement(s,later,2,1536,0,64,128);
    assert(gm_icon_images_page(s,1)[2]==rev&&gm_icon_images_pages(s)[0]==2);
    gm_icon_images_destroy(s);empty();
}
static void pending(void){
    GmIconImages *s=gm_icon_images_create();assert(s);uint32_t a=add(s,8,8,64);assert(gm_icon_images_reference(s,a,1));
    double old[4];memcpy(old,gm_icon_images_page(s,1),sizeof(old));const unsigned char *pixels=gm_icon_images_pixels(s,a);size_t bytes=live_bytes;
    unsigned char *p=gm_icon_images_reserve(s,64,64,128);assert(p);memset(p,123,64*64*4);int before=attempts;
    assert(!gm_icon_images_reserve(s,1,1,64)&&gm_icon_images_error(s)==-1);
    assert(!gm_icon_images_reference(s,a,1)&&!gm_icon_images_reference(s,a,-1)&&!gm_icon_images_remove(s,a));
    assert(gm_icon_images_get(s,a)->references==1&&!memcmp(old,gm_icon_images_page(s,1),sizeof(old)));
    assert(gm_icon_images_pixels(s,a)==pixels&&gm_icon_images_pages(s)[0]==1&&gm_icon_images_page_images(s,1)[0]==1);
    assert(!gm_icon_images_get(s,2)&&!gm_icon_images_info(s,2)&&!gm_icon_images_pixels(s,2));accounting();assert(gm_icon_images_memory()[5]>64*64*4);
    gm_icon_images_discard(s);assert(attempts==before&&live_bytes==bytes&&!gm_icon_images_error(s));gm_icon_images_discard(s);assert(live_bytes==bytes);
    assert(!gm_icon_images_remove(s,a)&&gm_icon_images_reference(s,a,-1)&&!gm_icon_images_reference(s,a,-1));
    assert(!gm_icon_images_reference(s,a,0)&&!gm_icon_images_reference(s,a,2));
    p=gm_icon_images_reserve(s,64,64,128);assert(p);memset(p,255,64*64*4);assert(gm_icon_images_commit(s)==2&&gm_icon_images_pixels(s,a)==pixels);
    assert(gm_icon_images_reserve(s,1,1,64));gm_icon_images_destroy(s);empty();
}
static void limits(void){
    GmIconImages *s=gm_icon_images_create();assert(s);int before=attempts;
    assert(!gm_icon_images_reserve(NULL,1,1,1)&&!gm_icon_images_reserve(s,0,1,1)&&!gm_icon_images_reserve(s,1,0,1)&&!gm_icon_images_reserve(s,1,1,0));
    assert(!gm_icon_images_reserve(s,2,1,1)&&!gm_icon_images_reserve(s,1,2,1));
    assert(!gm_icon_images_reserve(s,UINT32_MAX,UINT32_MAX,UINT32_MAX)&&gm_icon_images_error(s)==-3&&attempts==before);
    assert(!gm_icon_images_pages(NULL)&&!gm_icon_images_page(NULL,1)&&!gm_icon_images_info(NULL,1)&&!gm_icon_images_pixels(NULL,1));
    assert(!gm_icon_images_texels(NULL,1)&&!gm_icon_images_page_images(NULL,1));gm_icon_images_discard(NULL);gm_icon_images_destroy(NULL);
    assert(!gm_icon_images_commit(NULL)&&!gm_icon_images_reference(NULL,1,1)&&!gm_icon_images_remove(NULL,1)&&gm_icon_images_error(NULL)==-1);
    s->next_page=UINT32_MAX;uint32_t a=add(s,1,1,1);placement(s,a,UINT32_MAX,0,0,1,1);size_t bytes=live_bytes;
    assert(!gm_icon_images_reserve(s,1,1,1)&&gm_icon_images_error(s)==-3&&live_bytes==bytes);
    s->items[a-1].image.references=UINT32_MAX;assert(!gm_icon_images_reference(s,a,1)&&!gm_icon_images_remove(s,a)&&gm_icon_images_reference(s,a,-1));
    s->items[a-1].image.references=0;s->pages->revision=UINT32_MAX;
    assert(!gm_icon_images_reserve(s,1,1,2)&&gm_icon_images_error(s)==-3&&live_bytes==bytes);
    placement(s,a,UINT32_MAX,0,0,1,1);gm_icon_images_destroy(s);empty();
}
// Hash observable state, independently of metadata capacity or allocator layout.
static uint64_t snapshot(GmIconImages *s){
    uint64_t hash=UINT64_C(1469598103934665603);const uint32_t *pages=gm_icon_images_pages(s);
    for(uint32_t i=1;i<=pages[0];++i){
        hash=(hash^pages[i])*UINT64_C(1099511628211);const double *page=gm_icon_images_page(s,pages[i]);
        for(unsigned j=0;j<4;++j)hash=(hash^(uint64_t)page[j])*UINT64_C(1099511628211);
        const uint32_t *ids=gm_icon_images_page_images(s,pages[i]);
        for(uint32_t j=1;j<=ids[0];++j){
            hash=(hash^ids[j])*UINT64_C(1099511628211);const double *image=gm_icon_images_info(s,ids[j]);
            for(unsigned k=0;k<6;++k)hash=(hash^(uint64_t)image[k])*UINT64_C(1099511628211);
            hash=(hash^gm_icon_images_get(s,ids[j])->references)*UINT64_C(1099511628211);
            const unsigned char *pixels=gm_icon_images_pixels(s,ids[j]);
            for(size_t k=0;k<(size_t)image[5];++k)hash=(hash^pixels[k])*UINT64_C(1099511628211);
        }
    }
    return hash;
}
static GmIconImages *failure_fixture(unsigned scenario,uint32_t *w,uint32_t *h,uint32_t *limit){
    GmIconImages *s=gm_icon_images_create();assert(s);*w=3;*h=5;*limit=64;
    if(scenario==1)add(s,2,2,64);
    if(scenario==2){add(s,64,64,1024);*w=96;*h=100;*limit=1024;}
    if(scenario==3){for(unsigned i=0;i<16;++i)add(s,2,2,2);*w=*h=*limit=2;}
    if(scenario==4){add(s,2048,64,4096);add(s,64,2048,4096);*w=*h=1024;*limit=4096;}
    return s;
}
static void allocation(void){
    fail_at=attempts;assert(!gm_icon_images_create());fail_at=-1;empty();gm_icon_images_observe(1);
    unsigned rejected_counts[5]={0};
    for(unsigned scenario=0;scenario<5;++scenario){
        unsigned rejected=0;
        for(unsigned position=0;position<64;++position){
            uint32_t w,h,limit;GmIconImages *s=failure_fixture(scenario,&w,&h,&limit);uint64_t old=snapshot(s);size_t bytes=live_bytes;
            double memory_before[7];memcpy(memory_before,gm_icon_images_memory(),sizeof(memory_before));
            gm_icon_images_reset_peaks();peak_bytes=live_bytes;int previous_failures=failures;fail_at=attempts+(int)position;
            unsigned char *p=gm_icon_images_reserve(s,w,h,limit);fail_at=-1;assert(gm_icon_images_memory()[7]==(double)peak_bytes);
            if(p){assert(failures==previous_failures);gm_icon_images_discard(s);assert(live_bytes==bytes&&snapshot(s)==old);gm_icon_images_destroy(s);empty();assert(rejected>0);rejected_counts[scenario]=rejected;break;}
            assert(failures==previous_failures+1&&gm_icon_images_error(s)==-2);++rejected;accounting();assert(live_bytes==bytes&&snapshot(s)==old);
            assert(!memcmp(memory_before,gm_icon_images_memory(),sizeof(memory_before)));
            // Retry every rejected allocation on the same unchanged owner.
            p=gm_icon_images_reserve(s,w,h,limit);assert(p);memset(p,255,(size_t)w*h*4);int before=attempts;
            uint32_t handle=gm_icon_images_commit(s);assert(handle&&attempts==before);assert(gm_icon_images_remove(s,handle)&&attempts==before);
            accounting();gm_icon_images_destroy(s);empty();assert(position<63);
        }
    }
    if(getenv("GM_ATLAS_REPORT"))printf("{\"createFailures\":1,\"reserveFailures\":[%u,%u,%u,%u,%u],\"finalBytes\":%zu}\n",
        rejected_counts[0],rejected_counts[1],rejected_counts[2],rejected_counts[3],rejected_counts[4],(size_t)live_bytes);
}
static void observations(void){
    double initial[11];memcpy(initial,gm_icon_images_observe(-1),sizeof(initial));GmIconImages *s=gm_icon_images_create();assert(s);
    uint32_t a=add(s,2,3,64);placement(s,a,1,0,0,2,3);page_size(s,1,64,64);assert(!memcmp(initial,gm_icon_images_observe(-1),sizeof(initial)));
    assert(gm_icon_images_memory()[1]==1&&gm_icon_images_memory()[2]==1&&gm_icon_images_memory()[4]==24&&!gm_icon_images_memory()[5]);
    uint64_t off_result=snapshot(s);gm_icon_images_destroy(s);empty();gm_icon_images_observe(1);peak_bytes=live_bytes;
    s=gm_icon_images_create();assert(s);a=add(s,2,3,64);assert(snapshot(s)==off_result);const double *w=gm_icon_images_observe(-1);
    assert(w[0]-initial[0]==1&&w[1]-initial[1]==1&&w[2]-initial[2]==6&&w[7]-initial[7]==1&&w[8]>initial[8]&&w[9]>initial[9]&&w[10]>initial[10]);
    assert(gm_icon_images_memory()[7]==(double)peak_bytes);gm_icon_images_reset_peaks();assert(gm_icon_images_memory()[7]==(double)live_bytes);
    int before=attempts;assert(gm_icon_images_info(s,a)&&gm_icon_images_pixels(s,a)&&gm_icon_images_get(s,a));
    assert(gm_icon_images_pages(s)[0]==1&&gm_icon_images_page_images(s,1)[0]==1);page_size(s,1,64,64);accounting();assert(attempts==before);
    double observed[11];memcpy(observed,gm_icon_images_observe(0),sizeof(observed));uint32_t b=add(s,3,2,64);assert(gm_icon_images_remove(s,a));placement(s,b,1,2,0,3,2);
    assert(!memcmp(observed,gm_icon_images_observe(-1),sizeof(observed)));gm_icon_images_observe(1);assert(gm_icon_images_memory()[7]==(double)live_bytes);
    assert(gm_icon_images_reserve(s,1,1,64));double pending_peak=gm_icon_images_memory()[7];gm_icon_images_observe(1);assert(gm_icon_images_memory()[7]==pending_peak);
    gm_icon_images_discard(s);gm_icon_images_destroy(s);empty();gm_icon_images_reset_peaks();assert(!gm_icon_images_memory()[7]);
}
static void preflight(void){
    GmIconImages *s=gm_icon_images_create();assert(s);uint32_t h=add(s,1,1,64);
    int before=attempts;size_t bytes=live_bytes;
    assert(!gm_icon_images_can_remove(NULL,h)&&!gm_icon_images_can_remove(s,0)&&!gm_icon_images_can_remove(s,h+1));
    assert(gm_icon_images_can_remove(s,h)&&gm_icon_images_can_remove(s,h));
    assert(gm_icon_images_reference(s,h,1)&&!gm_icon_images_can_remove(s,h));
    assert(gm_icon_images_get(s,h)->references==1&&gm_icon_images_reference(s,h,-1));
    assert(gm_icon_images_can_remove(s,h)&&attempts==before&&live_bytes==bytes);
    assert(gm_icon_images_reserve(s,1,1,64));before=attempts;bytes=live_bytes;
    assert(!gm_icon_images_can_remove(s,h)&&!gm_icon_images_can_remove(s,h+1));
    assert(attempts==before&&live_bytes==bytes);gm_icon_images_discard(s);
    assert(gm_icon_images_can_remove(s,h)&&gm_icon_images_remove(s,h)&&!gm_icon_images_can_remove(s,h));
    gm_icon_images_destroy(s);empty();
}
int main(int argc,char **argv){
    assert(argc==2);
    if(!strcmp(argv[1],"lifecycle"))lifecycle();else if(!strcmp(argv[1],"rounding"))rounding();
    else if(!strcmp(argv[1],"rectangles"))rectangles();else if(!strcmp(argv[1],"growth"))growth();
    else if(!strcmp(argv[1],"large-pages"))large_pages();else if(!strcmp(argv[1],"pending"))pending();
    else if(!strcmp(argv[1],"limits"))limits();else if(!strcmp(argv[1],"allocation"))allocation();
    else if(!strcmp(argv[1],"observation"))observations();
    else if(!strcmp(argv[1],"preflight"))preflight();else assert(0);
    puts("ok");return 0;
}
