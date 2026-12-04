#include "draw-frame.h"
#include "lighting.h"
#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Private access checks actual owner bytes and malformed camera inputs.
#include "../../native/draw-frame.c"

typedef union { size_t size; long double alignment; } Allocation;
static volatile size_t live_bytes, peak_bytes;
static volatile int attempts, injected_failures;
static volatile int fail_after = -1;
static uint32_t frame_create_failures;
void *__real_malloc(size_t size);
void *__real_calloc(size_t count, size_t size);
void __real_free(void *pointer);
static void *tracked_allocate(size_t size, int zero) {
    int attempt = attempts++;
    if (attempt == fail_after) { ++injected_failures; return NULL; }
    assert(size <= SIZE_MAX - sizeof(Allocation));
    Allocation *allocation = zero ? __real_calloc(1, sizeof(*allocation) + size)
        : __real_malloc(sizeof(*allocation) + size);
    if (!allocation) return NULL;
    allocation->size = size;
    live_bytes += size;
    if (live_bytes > peak_bytes) peak_bytes = live_bytes;
    return allocation + 1;
}
void *__wrap_malloc(size_t size) { return tracked_allocate(size, 0); }
void *__wrap_calloc(size_t count, size_t size) {
    assert(!size || count <= SIZE_MAX / size);
    return tracked_allocate(count * size, 1);
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    Allocation *allocation = (Allocation *)pointer - 1;
    assert(live_bytes >= allocation->size);
    live_bytes -= allocation->size;
    __real_free(allocation);
}
static GmCamera *draw_camera(void) {
    GmCamera *camera = gm_camera_create(139.7, 35.7, 12000000, 123, 15, 800, 600, 45);
    assert(camera); return camera;
}
static void draw_zero(void) {
    const double *memory = gm_draw_memory();
    assert(memory[0] == 0 && memory[1] == 0 && live_bytes == 0);
}
static void prepare_frame(GmDrawFrame *frame, GmCamera *camera) {
    assert(gm_draw_frame_prepare(frame, camera, 0, NAN, NAN, NAN, NAN, NAN, NAN) == GM_DRAW_OK);
}
static void float_same(float actual, double expected) {
    float value = (float)expected;
    assert(!memcmp(&actual, &value, sizeof(value)));
}
static void frame_parity(void) {
    GmDrawFrame *frame = gm_draw_frame_create(); assert(frame);
    assert(!gm_draw_frame_data(frame));
    GmCamera *camera = draw_camera();
    const double locations[][5] = {{0,0,12000000,0,0},{139.7,35.7,900000,123,30},
        {720,-80,100,270,75},{-180,85,40000000,181,1}};
    for (uint32_t i=0; i<sizeof(locations)/sizeof(*locations); ++i) {
        const double *v=locations[i];
        gm_camera_update(camera,v[0],v[1],v[2],v[3],v[4],997+i,611-i,35+i);
        assert(gm_camera_set_clip(camera,0.1+i,40000000+i));
        GmCamera before=*camera; int allocations=attempts;
        prepare_frame(frame,camera);
        assert(allocations==attempts && !memcmp(&before,camera,sizeof(before)));
        const float *out=gm_draw_frame_data(frame); assert(out);
        for(uint32_t axis=0;axis<3;++axis) {
            float_same(out[axis*3],camera->right[axis]);
            float_same(out[axis*3+1],camera->up[axis]);
            float_same(out[axis*3+2],camera->back[axis]);
            float_same(out[9+axis],camera->right[axis]);
            float_same(out[12+axis],camera->up[axis]);
            float_same(out[15+axis],camera->back[axis]);
            float_same(out[35+axis],camera->eye[axis]);
            float_same(out[38+axis],camera->eye[axis]-(float)camera->eye[axis]);
        }
        float_same(out[18],camera->viewport[2]*camera->viewport[0]/camera->viewport[1]);
        float_same(out[19],camera->viewport[2]);
        float_same(out[20],-(camera->clip[1]+camera->clip[0])/(camera->clip[1]-camera->clip[0]));
        float_same(out[21],(-2*camera->clip[1]*camera->clip[0])/(camera->clip[1]-camera->clip[0]));
        float_same(out[22],camera->clip[0]); float_same(out[23],camera->view[2]);
        double angle=camera->view[4]*3.141592653589793/180, distance=GM_RADIUS+camera->view[2];
        float_same(out[24],0); float_same(out[25],-distance*sin(angle)); float_same(out[26],-distance*cos(angle));
        float_same(out[27],camera->viewport[0]); float_same(out[28],camera->viewport[1]);
        assert(out[29]==0 && out[30]==0 && out[31]==1 && out[32]==1 && out[33]==0 && out[34]==0);
    }
    float saved[GM_DRAW_FLOATS]; memcpy(saved,gm_draw_frame_data(frame),sizeof(saved));
    gm_camera_destroy(camera); assert(!memcmp(saved,gm_draw_frame_data(frame),sizeof(saved)));
    gm_draw_frame_destroy(frame); draw_zero();
}
static void frame_lighting(void) {
    GmCamera *camera=draw_camera(); GmDrawFrame *frame=gm_draw_frame_create(); assert(frame);
    const double directions[][3]={{-.3,.5,1},{DBL_MAX,DBL_MAX,DBL_MAX},{0x1p-1074,0,0}};
    for(uint32_t i=0;i<3;++i) {
        const double *d=directions[i]; double expected[3];
        assert(gm_lighting_fixed(camera,d[0],d[1],d[2],expected));
        assert(!gm_draw_frame_prepare(frame,camera,1,d[0],d[1],d[2],NAN,.12,.2));
        const float *out=gm_draw_frame_data(frame);
        for(uint32_t j=0;j<3;++j)float_same(out[29+j],expected[j]);
        float_same(out[32],.12);float_same(out[33],.2);assert(out[34]==1);
    }
    const double times[]={-8640000000000000.0,-1,0,1709251200000.0,8640000000000000.0};
    for(uint32_t i=0;i<5;++i) {
        double expected[3]; assert(gm_lighting_sunlight(times[i],expected));
        assert(!gm_draw_frame_prepare(frame,camera,2,NAN,NAN,NAN,times[i],0,1));
        for(uint32_t j=0;j<3;++j)float_same(gm_draw_frame_data(frame)[29+j],expected[j]);
    }
    gm_draw_frame_destroy(frame);gm_camera_destroy(camera);draw_zero();
}
static void frame_invalid(void) {
    GmCamera *camera=draw_camera();GmDrawFrame *frame=gm_draw_frame_create();assert(frame);prepare_frame(frame,camera);
    float saved[GM_DRAW_FLOATS];memcpy(saved,gm_draw_frame_data(frame),sizeof(saved));GmCamera original=*camera;
    double *fields[]={&camera->view[0],&camera->view[2],&camera->view[4],&camera->viewport[0],&camera->viewport[2],
        &camera->right[0],&camera->up[1],&camera->back[2],&camera->eye[0],&camera->clip[0],&camera->clip[1]};
    for(uint32_t i=0;i<sizeof(fields)/sizeof(*fields);++i) {
        *fields[i]=NAN;assert(gm_draw_frame_prepare(frame,camera,0,0,0,0,0,0,0)==GM_DRAW_INVALID);
        assert(!memcmp(saved,gm_draw_frame_data(frame),sizeof(saved)));*camera=original;
    }
    const double modes[][7]={{3,0,0,1,0,0,0},{1,0,0,0,0,0,0},{1,INFINITY,0,1,0,0,0},
        {1,0,0,1,0,-1,0},{1,0,0,1,0,0,1.1},{2,0,0,0,8640000000000001.0,0,0}};
    for(uint32_t i=0;i<6;++i){const double *v=modes[i];assert(gm_draw_frame_prepare(frame,camera,(uint32_t)v[0],v[1],v[2],v[3],v[4],v[5],v[6])==GM_DRAW_INVALID);assert(!memcmp(saved,gm_draw_frame_data(frame),sizeof(saved)));}
    camera->clip[0]=camera->clip[1];assert(gm_draw_frame_prepare(frame,camera,0,0,0,0,0,0,0)==GM_DRAW_INVALID);*camera=original;
    camera->viewport[0]=0;assert(gm_draw_frame_prepare(frame,camera,0,0,0,0,0,0,0)==GM_DRAW_INVALID);*camera=original;
    camera->view[2]=DBL_MAX;assert(gm_draw_frame_prepare(frame,camera,0,0,0,0,0,0,0)==GM_DRAW_INVALID);
    assert(!memcmp(saved,gm_draw_frame_data(frame),sizeof(saved)));
    assert(gm_draw_frame_prepare(NULL,camera,0,0,0,0,0,0,0)==GM_DRAW_INVALID);
    assert(gm_draw_frame_prepare(frame,NULL,0,0,0,0,0,0,0)==GM_DRAW_INVALID);
    gm_draw_frame_destroy(frame);gm_camera_destroy(camera);draw_zero();
}
static void frame_float_boundaries(void) {
    GmCamera *camera = draw_camera();
    GmDrawFrame *frame = gm_draw_frame_create(); assert(frame);
    // Isolate split-position float limits and signed zero from geographic rounding.
    camera->view[2] = -0.0;
    camera->eye[0] = -0.0; camera->eye[1] = FLT_MAX; camera->eye[2] = 0x1p-1074;
    prepare_frame(frame, camera);
    const float *values = gm_draw_frame_data(frame);
    assert(signbit(values[GM_DRAW_ALTITUDE]));
    assert(signbit(values[GM_DRAW_EYE_HIGH]));
    assert(values[GM_DRAW_EYE_HIGH + 1] == FLT_MAX);
    assert(values[GM_DRAW_EYE_HIGH + 2] == 0 && !signbit(values[GM_DRAW_EYE_HIGH + 2]));
    for (uint32_t i = 0; i < 3; ++i) assert(values[GM_DRAW_EYE_LOW + i] == 0);
    float saved[GM_DRAW_FLOATS]; memcpy(saved, values, sizeof(saved));
    camera->eye[1] = nextafter((double)FLT_MAX, INFINITY);
    int before = attempts;
    assert(gm_draw_frame_prepare(frame, camera, 0, 0, 0, 0, 0, 0, 0) == GM_DRAW_INVALID);
    assert(attempts == before && !memcmp(saved, values, sizeof(saved)));
    gm_draw_frame_destroy(frame); gm_camera_destroy(camera); draw_zero();
}
static void draw_allocation(void) {
    GmCamera *camera = draw_camera();
    GmDrawFrame *existing = gm_draw_frame_create(); assert(existing);
    prepare_frame(existing, camera);
    float saved[GM_DRAW_FLOATS]; memcpy(saved, gm_draw_frame_data(existing), sizeof(saved));
    size_t before = live_bytes;
    int rejected = injected_failures;
    attempts = 0; fail_after = 0;
    GmDrawFrame *candidate = gm_draw_frame_create();
    fail_after = -1;
    assert(!candidate && injected_failures == rejected + 1 && live_bytes == before);
    ++frame_create_failures;
    assert(!memcmp(saved, gm_draw_frame_data(existing), sizeof(saved)));
    candidate = gm_draw_frame_create(); assert(candidate);
    prepare_frame(candidate, camera);
    assert(!memcmp(saved, gm_draw_frame_data(candidate), sizeof(saved)));
    gm_draw_frame_destroy(candidate);
    assert(live_bytes == before);
    gm_draw_frame_destroy(existing); gm_camera_destroy(camera); draw_zero();
}
static void draw_observation(void) {
    double initial = gm_draw_observe(0)[0];
    GmCamera *camera = draw_camera();
    size_t fixture_bytes = live_bytes;
    GmDrawFrame *frame = gm_draw_frame_create(); assert(frame);
    prepare_frame(frame, camera);
    float saved[GM_DRAW_FLOATS]; memcpy(saved, gm_draw_frame_data(frame), sizeof(saved));
    assert(gm_draw_observe(1)[0] == initial);
    const double *memory = gm_draw_memory();
    assert(memory[0] == 1 && memory[1] == sizeof(*frame));
    assert(memory[1] == (double)(live_bytes - fixture_bytes));
    int before = attempts;
    prepare_frame(frame, camera);
    assert(attempts == before && gm_draw_observe(0)[0] == initial + 1);
    assert(!memcmp(saved, gm_draw_frame_data(frame), sizeof(saved)));
    prepare_frame(frame, camera);
    assert(gm_draw_observe(0)[0] == initial + 1);
    assert(!memcmp(saved, gm_draw_frame_data(frame), sizeof(saved)));
    assert(memory[1] == (double)(live_bytes - fixture_bytes));
    gm_draw_frame_destroy(frame); gm_camera_destroy(camera); draw_zero();
}
static void draw_failed_work(void) {
    GmCamera *camera = draw_camera();
    GmDrawFrame *frame = gm_draw_frame_create(); assert(frame);
    prepare_frame(frame, camera);
    float saved[GM_DRAW_FLOATS]; memcpy(saved, gm_draw_frame_data(frame), sizeof(saved));
    double initial = gm_draw_observe(1)[0];
    size_t bytes = live_bytes;
    int before = attempts;
    assert(gm_draw_frame_prepare(frame, NULL, 0, 0, 0, 0, 0, 0, 0) == GM_DRAW_INVALID);
    assert(gm_draw_observe(1)[0] == initial + 1);
    assert(!memcmp(saved, gm_draw_frame_data(frame), sizeof(saved)));
    assert(gm_draw_frame_prepare(NULL, camera, 0, 0, 0, 0, 0, 0, 0) == GM_DRAW_INVALID);
    assert(gm_draw_observe(1)[0] == initial + 1);
    prepare_frame(frame, camera);
    assert(gm_draw_observe(0)[0] == initial + 2);
    assert(attempts == before && live_bytes == bytes);
    gm_draw_frame_destroy(frame); gm_camera_destroy(camera); draw_zero();
}
static void draw_null(void) {
    assert(!gm_draw_frame_data(NULL));
    gm_draw_frame_destroy(NULL); draw_zero();
}
int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "frame")) frame_parity();
    else if (!strcmp(argv[1], "lighting")) frame_lighting();
    else if (!strcmp(argv[1], "invalid-frame")) frame_invalid();
    else if (!strcmp(argv[1], "float-boundaries")) frame_float_boundaries();
    else if (!strcmp(argv[1], "allocation")) draw_allocation();
    else if (!strcmp(argv[1], "observation")) draw_observation();
    else if (!strcmp(argv[1], "failed-work")) draw_failed_work();
    else if (!strcmp(argv[1], "null")) draw_null();
    else assert(0);
    draw_zero();
    if (getenv("GM_DRAW_REPORT"))
        printf("{\"scenario\":\"%s\",\"injected\":%d,\"frameCreateFailures\":%u,\"frameBytes\":%zu,\"fixturePeakBytes\":%zu,\"finalBytes\":%zu}\n",
            argv[1], injected_failures, frame_create_failures, sizeof(GmDrawFrame), peak_bytes, live_bytes);
    else puts("ok");
    return 0;
}
