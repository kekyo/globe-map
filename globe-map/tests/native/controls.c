#include "controls.h"
#include "layout.h"
#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {void *pointer;size_t bytes;} Allocation;
static Allocation tracked[256];
static size_t live_bytes,peak_bytes;
static volatile int attempts,fail_after=-1,injected_failures;
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count,size_t bytes);
void __real_free(void *pointer);
static int reject(void){int no=attempts++;if(no!=fail_after)return 0;++injected_failures;return 1;}
static void *remember(void *pointer,size_t bytes){if(!pointer)return NULL;for(uint32_t i=0;i<256;++i)if(!tracked[i].pointer){tracked[i]=(Allocation){pointer,bytes};live_bytes+=bytes;if(live_bytes>peak_bytes)peak_bytes=live_bytes;return pointer;}assert(0);return NULL;}
void *__wrap_malloc(size_t bytes){return reject()?NULL:remember(__real_malloc(bytes),bytes);}
void *__wrap_calloc(size_t count,size_t bytes){assert(!count||bytes<=SIZE_MAX/count);return reject()?NULL:remember(__real_calloc(count,bytes),count*bytes);}
void __wrap_free(void *pointer){if(!pointer)return;for(uint32_t i=0;i<256;++i)if(tracked[i].pointer==pointer){live_bytes-=tracked[i].bytes;tracked[i]=(Allocation){0};__real_free(pointer);return;}assert(0);}
// Access the fixed owner size only for exact allocation/memory accounting.
#include "../../native/controls.c"
static void u32(void *p,uint32_t n){memcpy(p,&n,4);}
static void f64(void *p,double n){memcpy(p,&n,8);}
typedef struct {GmClock *clock;GmValues *values;GmCamera *camera;GmControls *controls;} Fixture;
static Fixture fixture(double lng,double lat,double z,double bearing,double pitch){
    Fixture f={0};f.clock=gm_clock_create();assert(f.clock);f.values=gm_values_create(5,f.clock);assert(f.values);
    double input[]={lng,lat,z,bearing,pitch},minimum[]={-DBL_MAX,-85.0511287798066,100,-DBL_MAX,0},maximum[]={DBL_MAX,85.0511287798066,50000000,DBL_MAX,90};
    unsigned char *p=gm_values_buffer(f.values);memset(p,0,5*GM_GROUP_ITEM_SIZE);
    for(uint32_t i=0;i<5;++i){unsigned char *row=p+i*GM_GROUP_ITEM_SIZE;f64(row,minimum[i]);f64(row+8,maximum[i]);u32(row+GM_GROUP_KIND,i==0?0:i==3?2:1);u32(row+GM_GROUP_PATH,i==3?2:0);u32(row+GM_GROUP_ITEM,GM_ITEM_HAS_VALUE);f64(row+GM_GROUP_ITEM+GM_ITEM_VALUE,input[i]);}
    assert(!gm_values_apply(f.values,0,1));f.camera=gm_camera_create(lng,lat,z,bearing,pitch,800,600,45);assert(f.camera);gm_values_camera(f.values,f.camera);
    f.controls=gm_controls_create(f.values);assert(f.controls);return f;
}
static Fixture plain(void){return fixture(0,0,12000000,0,20);}
static void destroy(Fixture f){gm_controls_destroy(f.controls);gm_values_destroy(f.values);gm_camera_destroy(f.camera);gm_clock_destroy(f.clock);}
static void empty(void){const double *m=gm_controls_memory();assert(!m[0]&&!m[1]&&!live_bytes);}
static void input_position(Fixture *f,double x,double y,double scale){double a[]={40+x*scale,30+y*scale,40,30,820*scale,640*scale,820,640,10,20,800,600};memcpy(gm_controls_input(f->controls),a,sizeof(a));}
static void local(Fixture *f,double x,double y){input_position(f,x+10,y+20,1);}
static void view(Fixture *f,double out[5]){memcpy(out,gm_values_read(f->values,0,0,0),40);}
static void equal(Fixture *a,Fixture *b){double x[5],y[5];view(a,x);view(b,y);for(uint32_t i=0;i<5;++i)assert(fabs(x[i]-y[i])<1e-8);}
static void command(Fixture *f,uint32_t index,double value,double time,double duration){unsigned char *p=gm_values_buffer(f->values);memset(p,0,5*GM_GROUP_ITEM_SIZE);p+=index*GM_GROUP_ITEM_SIZE+GM_GROUP_ITEM;u32(p,GM_ITEM_HAS_VALUE|(duration?GM_ITEM_SET:GM_ITEM_CLEAR));f64(p+GM_ITEM_VALUE,value);if(duration){u32(p+GM_ITEM_MODE,1);f64(p+GM_ITEM_DURATION,duration);}assert(!gm_values_apply(f->values,time,0));}
static void pan(void){
    for(uint32_t s=0;s<2;++s){Fixture a=plain(),b=plain();double scale=s?1.5:1;
        input_position(&a,460,370,scale);assert(!gm_controls_begin(a.controls,0));double anchor[3];memcpy(anchor,gm_camera_unproject(a.camera,450,350),sizeof(anchor));int n=attempts;
        input_position(&a,480,350,scale);assert(gm_controls_move(a.controls,10)==1);assert(!gm_values_gesture(b.values,0,20,-20,450,350,0,0,10));equal(&a,&b);
        double *projected=gm_camera_project(a.camera,anchor[0],anchor[1]);assert(projected&&hypot(projected[0]-470,projected[1]-330)<1e-5);
        assert(gm_controls_move(a.controls,11)==1);equal(&a,&b);assert(attempts==n);
        gm_controls_cancel(a.controls);input_position(&a,700,100,scale);assert(!gm_controls_move(a.controls,12));equal(&a,&b);destroy(a);destroy(b);empty();}
}
static void wheel(void){
    for(uint32_t mode=0;mode<4;++mode)for(uint32_t ctrl=0;ctrl<2;++ctrl){Fixture a=plain(),b=plain();local(&a,450,350);double factor=exp(-.5*(mode==1?16:mode==2?600:1)*.0015);
        if(ctrl&&mode!=2)for(uint32_t i=0;i<12;++i)gm_controls_input(a.controls)[i]=NAN;
        int n=attempts;assert(gm_controls_wheel(a.controls,-.5,mode,ctrl,1)==1);assert(!gm_values_gesture(b.values,ctrl?4:3,factor,0,ctrl?0:450,ctrl?0:350,0,0,1));equal(&a,&b);assert(attempts==n);
        assert(gm_controls_wheel(a.controls,DBL_MAX,mode,1,2)==1);double v[5];view(&a,v);assert(v[2]==50000000);assert(gm_controls_wheel(a.controls,-DBL_MAX,mode,1,3)==1);view(&a,v);assert(v[2]==100);
        destroy(a);destroy(b);empty();}
}
static void pitch(void){
    Fixture a=plain(),b=plain();local(&a,450,350);assert(!gm_controls_begin(a.controls,1));
    local(&a,700,350);assert(!gm_controls_move(a.controls,1));equal(&a,&b);
    local(&a,700,330);assert(gm_controls_move(a.controls,2)==1);assert(!gm_values_gesture(b.values,6,0,5,450,350,450,330,2));equal(&a,&b);
    local(&a,100,-1000);assert(gm_controls_move(a.controls,3)==1);double v[5];view(&b,v);assert(!gm_values_gesture(b.values,6,0,20+(350+1000)*.25-v[4],450,330,450,-1000,3));equal(&a,&b);
    local(&a,0,340);assert(gm_controls_move(a.controls,4)==1);view(&b,v);assert(!gm_values_gesture(b.values,6,0,22.5-v[4],450,-1000,450,340,4));equal(&a,&b);
    destroy(a);destroy(b);empty();
}
static void rotation(void){
    Fixture a=fixture(899.7,20,2000000,0,20),b=fixture(899.7,20,2000000,0,20);local(&a,480,300);assert(!gm_controls_begin(a.controls,2));
    double previous=0;
    for(uint32_t i=1;i<=48;++i){double angle=i*15*GM_RAD,radius=i%2?120:60;
        local(&a,400+radius*cos(angle),300+radius*sin(angle));assert(gm_controls_move(a.controls,i)==1);
        double current=atan2(radius*sin(angle),radius*cos(angle)),delta=atan2(sin(current-previous),cos(current-previous));previous=current;
        assert(!gm_values_gesture(b.values,6,-delta/GM_RAD,0,400,300,400,300,i));equal(&a,&b);}
    double v[5];view(&a,v);assert(fabs(v[3]+720)<1e-10);destroy(a);destroy(b);empty();
}
static void dead_zone(void){
    Fixture a=plain(),b=plain();local(&a,407.9,300);assert(!gm_controls_begin(a.controls,2));local(&a,480,380);assert(!gm_controls_move(a.controls,1));equal(&a,&b);
    local(&a,480,300);assert(!gm_controls_begin(a.controls,2));local(&a,400,300);assert(!gm_controls_move(a.controls,2));local(&a,400,380);assert(!gm_controls_move(a.controls,3));
    local(&a,320,300);assert(gm_controls_move(a.controls,4)==1);assert(!gm_values_gesture(b.values,6,-90,0,400,300,400,300,4));equal(&a,&b);
    local(&a,480,300);assert(!gm_controls_move(a.controls,5));local(&a,400,380);assert(gm_controls_move(a.controls,6)==1);assert(!gm_values_gesture(b.values,6,-90,0,400,300,400,300,6));equal(&a,&b);
    local(&a,408,300);assert(!gm_controls_begin(a.controls,2));local(&a,408,300);assert(!gm_controls_move(a.controls,7));
    local(&a,408,301);assert(gm_controls_move(a.controls,8)==1);
    destroy(a);destroy(b);empty();
}
static void clocks(void){
    Fixture a=fixture(0,0,2000,0,20),b=fixture(0,0,2000,0,20);command(&a,4,60,0,100);command(&b,4,60,0,100);
    local(&a,450,350);assert(!gm_controls_begin(a.controls,1));local(&a,450,330);
    double *r=gm_values_read(b.values,50,1,0),current=r[4];assert(current==40);
    assert(gm_controls_move(a.controls,50)==1);assert(!gm_values_gesture(b.values,6,0,25-current,450,350,450,330,50));equal(&a,&b);
    assert(!gm_values_moving(a.values));
    gm_clock_publish(a.clock,1);gm_clock_publish(b.clock,1);command(&a,4,50,50,0);command(&b,4,50,50,0);
    double before[5];view(&a,before);assert(before[4]==25);
    local(&a,450,350);assert(!gm_controls_begin(a.controls,1));local(&a,450,330);assert(gm_controls_move(a.controls,51)==1);
    r=gm_values_read(b.values,51,1,0);current=r[4];assert(current==25);assert(!gm_values_gesture(b.values,6,0,30-current,450,350,450,330,51));equal(&a,&b);
    gm_clock_publish(a.clock,0);gm_clock_publish(b.clock,0);assert(gm_scene_tick(a.clock,51)==51);assert(gm_scene_tick(b.clock,51)==51);equal(&a,&b);view(&a,before);assert(before[4]==55);
    destroy(a);destroy(b);empty();
}
static void limits(void){
    for(int side=-1;side<=1;side+=2){Fixture a=fixture(899.9,side*80,4000000,90,0),b=fixture(899.9,side*80,4000000,90,0);local(&a,400,300);assert(!gm_controls_begin(a.controls,0));
        for(uint32_t i=1;i<=20;++i){local(&a,400+i*200,300+side*(double)i*100);assert(gm_controls_move(a.controls,i)==1);assert(!gm_values_gesture(b.values,0,200,side*100,400+(i-1)*200,300+side*(double)(i-1)*100,0,0,i));equal(&a,&b);}
        double v[5];view(&a,v);assert(fabs(v[1])<=85.0511287798066&&v[0]>180);destroy(a);destroy(b);empty();}
}
static void invalid(void){
    Fixture a=plain(),b=plain();local(&a,450,350);local(&b,450,350);assert(!gm_controls_begin(a.controls,0)&&!gm_controls_begin(b.controls,0));
    int n=attempts;assert(!gm_controls_input(NULL));assert(gm_controls_begin(NULL,0)==-1);assert(gm_controls_move(NULL,0)==-1);assert(gm_controls_wheel(NULL,0,0,0,0)==-1);gm_controls_cancel(NULL);gm_controls_destroy(NULL);
    assert(gm_controls_begin(a.controls,3)==-1);double *input=gm_controls_input(a.controls);input[4]=0;assert(gm_controls_begin(a.controls,0)==-1);assert(gm_controls_move(a.controls,1)==-1);equal(&a,&b);
    local(&a,470,360);assert(gm_controls_move(a.controls,NAN)==-1);assert(gm_controls_wheel(a.controls,NAN,0,0,0)==-1);assert(gm_controls_move(a.controls,10)==1);local(&b,470,360);assert(gm_controls_move(b.controls,10)==1);equal(&a,&b);
    local(&a,480,370);assert(gm_controls_move(a.controls,9)==-1);equal(&a,&b);assert(gm_controls_move(a.controls,11)==1);local(&b,480,370);assert(gm_controls_move(b.controls,11)==1);equal(&a,&b);assert(attempts==n);
    destroy(a);destroy(b);empty();
}
static void rollback(void){
    for(uint32_t mode=0;mode<3;++mode){Fixture a=fixture(0,0,2000,0,20),b=fixture(0,0,2000,0,20);local(&a,480,300);local(&b,480,300);assert(!gm_controls_begin(a.controls,mode)&&!gm_controls_begin(b.controls,mode));
        for(uint32_t field=0;field<12;++field){local(&a,480,330);gm_controls_input(a.controls)[field]=NAN;assert(gm_controls_move(a.controls,1)==-1);equal(&a,&b);}
        local(&a,480,330);gm_controls_input(a.controls)[0]=DBL_MAX;gm_controls_input(a.controls)[2]=-DBL_MAX;assert(gm_controls_begin(a.controls,mode)==-1);assert(gm_controls_move(a.controls,1)==-1);equal(&a,&b);
        local(&a,480,330);local(&b,480,330);assert(gm_controls_move(a.controls,10)==1);assert(gm_controls_move(b.controls,10)==1);equal(&a,&b);
        local(&a,450,350);assert(gm_controls_move(a.controls,9)==-1);equal(&a,&b);assert(gm_controls_move(a.controls,11)==1);local(&b,450,350);assert(gm_controls_move(b.controls,11)==1);equal(&a,&b);
        // Wheel rejection must preserve an in-progress drag's next anchor.
        assert(gm_controls_wheel(a.controls,-1,0,0,10)==-1);local(&a,430,370);local(&b,430,370);assert(gm_controls_move(a.controls,12)==1);assert(gm_controls_move(b.controls,12)==1);equal(&a,&b);
        gm_values_camera(a.values,NULL);assert(gm_controls_begin(a.controls,0)==-1&&gm_controls_move(a.controls,13)==-1&&gm_controls_wheel(a.controls,1,0,1,13)==-1);gm_values_camera(a.values,a.camera);
        local(&a,420,380);local(&b,420,380);assert(gm_controls_move(a.controls,14)==1);assert(gm_controls_move(b.controls,14)==1);equal(&a,&b);destroy(a);destroy(b);empty();
    }
}
static void interpolation(void){
    Fixture a=fixture(0,0,2000,0,20),b=fixture(0,0,2000,0,20);command(&a,2,4000,0,100);command(&b,2,4000,0,100);command(&a,3,90,0,100);command(&b,3,90,0,100);
    local(&a,400,300);assert(gm_controls_wheel(a.controls,log(.5)/.0015,0,1,50)==1);assert(!gm_values_gesture(b.values,4,.5,0,0,0,0,0,50));equal(&a,&b);
    const GmValue *items=gm_values_items(a.values);assert(items[2].duration==0&&items[3].duration==100);assert(gm_values_moving(a.values));assert(gm_scene_tick(a.clock,100)==100&&gm_scene_tick(b.clock,100)==100);equal(&a,&b);double out[5];view(&a,out);assert(out[2]==1500&&out[3]==90);
    destroy(a);destroy(b);empty();
}
static void allocation(void){
    Fixture f=plain();gm_controls_destroy(f.controls);f.controls=NULL;size_t base=live_bytes;int n=attempts,failures=injected_failures;
    assert(!gm_controls_create(NULL));assert(attempts==n);GmValues *v=gm_values_create(1,f.clock);assert(v&&!gm_controls_create(v));gm_values_destroy(v);
    gm_values_camera(f.values,NULL);n=attempts;assert(!gm_controls_create(f.values)&&attempts==n);gm_values_camera(f.values,f.camera);
    fail_after=attempts;assert(!gm_controls_create(f.values));fail_after=-1;assert(injected_failures==failures+1&&live_bytes==base);assert(!gm_controls_memory()[0]);
    n=attempts;f.controls=gm_controls_create(f.values);assert(f.controls&&attempts==n+1);assert(gm_controls_memory()[1]==live_bytes-base);assert(live_bytes-base==sizeof(GmControls));
    local(&f,400,300);n=attempts;fail_after=n;assert(!gm_controls_begin(f.controls,0));local(&f,410,310);assert(gm_controls_move(f.controls,1)==1);assert(gm_controls_wheel(f.controls,1,0,0,2)==1);gm_controls_cancel(f.controls);assert(attempts==n&&injected_failures==failures+1);fail_after=-1;
    destroy(f);empty();if(getenv("GM_CONTROLS_REPORT"))printf("{\"callocRejected\":1,\"ownerBytes\":%zu,\"peakFixtureBytes\":%zu,\"finalBytes\":%zu}\n",sizeof(GmControls),peak_bytes,live_bytes);
}
static void observation(void){
    double old[6];memcpy(old,gm_controls_observe(0),sizeof(old));Fixture a=plain(),b=plain();local(&a,450,350);local(&b,450,350);assert(!gm_controls_begin(a.controls,0));local(&a,460,350);assert(gm_controls_move(a.controls,1)==1);assert(!memcmp(old,gm_controls_observe(-1),sizeof(old)));
    gm_controls_observe(1);assert(!gm_controls_begin(b.controls,0));local(&b,460,350);assert(gm_controls_move(b.controls,1)==1);equal(&a,&b);
    assert(gm_controls_wheel(a.controls,0,0,1,2)==1);const double *w=gm_controls_observe(-1);assert(w[0]==old[0]+1&&w[1]==old[1]+1&&w[2]==old[2]+1&&w[3]==old[3]+2&&w[4]==old[4]+2&&w[5]==old[5]);
    assert(gm_controls_memory()[0]==2&&gm_controls_memory()[1]==2*sizeof(GmControls));if(getenv("GM_CONTROLS_REPORT"))printf("{\"work\":[%.0f,%.0f,%.0f,%.0f,%.0f,%.0f],\"memory\":[%.0f,%.0f]}\n",w[0],w[1],w[2],w[3],w[4],w[5],gm_controls_memory()[0],gm_controls_memory()[1]);GmControls *extra=gm_controls_create(a.values);assert(extra&&w[5]==old[5]+1);gm_controls_destroy(extra);memcpy(old,w,sizeof(old));gm_controls_observe(0);gm_controls_cancel(a.controls);assert(!gm_controls_move(a.controls,3));assert(!memcmp(old,gm_controls_observe(-1),sizeof(old)));destroy(a);destroy(b);empty();
}
int main(int argc,char **argv){assert(argc==2);if(!strcmp(argv[1],"pan"))pan();else if(!strcmp(argv[1],"wheel"))wheel();else if(!strcmp(argv[1],"pitch"))pitch();else if(!strcmp(argv[1],"rotation"))rotation();else if(!strcmp(argv[1],"dead-zone"))dead_zone();else if(!strcmp(argv[1],"clocks"))clocks();else if(!strcmp(argv[1],"limits"))limits();else if(!strcmp(argv[1],"invalid"))invalid();else if(!strcmp(argv[1],"rollback"))rollback();else if(!strcmp(argv[1],"interpolation"))interpolation();else if(!strcmp(argv[1],"allocation"))allocation();else if(!strcmp(argv[1],"observation"))observation();else assert(0);puts("ok");return 0;}
