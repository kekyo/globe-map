#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned allocation_index, fail_at;
static void *test_malloc(size_t bytes) {
    if (fail_at && ++allocation_index == fail_at) return NULL;
    return malloc(bytes);
}
static void *test_calloc(size_t count, size_t bytes) {
    if (fail_at && ++allocation_index == fail_at) return NULL;
    return calloc(count, bytes);
}
#define malloc test_malloc
#define calloc test_calloc
#include "attributes.c"
#include "../../native/live-store.c"
#include "../../native/live-snapshot.c"
#include "../../native/live-log.c"
#include "../../native/live-times.c"
#include "../../native/live-coverage.c"
#include "../../native/live-evaluation.c"
#include "../../native/live-history.c"
#undef malloc
#undef calloc

static void driver_u32(unsigned char *p, uint32_t value) { memcpy(p, &value, 4); }
static void driver_f64(unsigned char *p, double value) { memcpy(p, &value, 8); }
typedef struct { double id, x, event, observed, end, issued; uint32_t flags, operation, interpolation, time_basis; } Sample;
static GmLiveHistory *owner(int clock, int valid) {
    GmLiveBudget *budget = gm_live_budget_create(100000000);
    GmLiveHistory *value = gm_live_history_create(budget, clock, 1000, 100000000, 300000, valid, 1000);
    assert(value); gm_live_budget_release(budget); return value;
}
static void accept(GmLiveHistory *value, double received, double event, int batch, const Sample *samples, uint32_t count) {
    uint32_t bytes = 56 + count * 144;
    unsigned char *p = gm_live_history_reserve(value, bytes); assert(p); memset(p, 0, bytes);
    driver_u32(p, 1); driver_u32(p + 8, bytes - 8); driver_u32(p + 12, (uint32_t)batch);
    driver_u32(p + 16, count); driver_u32(p + 20, 1); driver_f64(p + 24, received); driver_f64(p + 32, event);
    for (uint32_t i = 0; i < count; ++i) {
        const Sample *sample = samples + i; unsigned char *row = p + 56 + i * 144;
        driver_u32(row, 144); driver_u32(row + 4, sample->operation); driver_u32(row + 8, 1);
        driver_f64(row + 16, sample->id); driver_f64(row + 24, sample->event);
        driver_f64(row + 32, sample->observed); driver_f64(row + 40, sample->end);
        driver_f64(row + 48, sample->issued); driver_f64(row + 56, sample->x); driver_u32(row + 96, sample->flags);
        driver_u32(row + 128, sample->interpolation); driver_u32(row + 132, sample->time_basis);
    }
    assert(gm_live_history_accept(value, bytes, 0) == 0);
}
static void close_owner(GmLiveHistory *value) { assert(gm_live_history_close(value) == 0); gm_live_history_destroy(value); }
static void empty_memory(void) {
    for (unsigned i = 0; i < 10; ++i) assert(gm_live_store_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_log_memory()[i] == 0);
    for (unsigned i = 0; i < 6; ++i) assert(gm_live_history_memory()[i] == 0);
    for (unsigned i = 0; i < 3; ++i) assert(gm_live_snapshot_memory()[i] == 0);
    for (unsigned i = 0; i < 5; ++i) {
        assert(gm_live_times_memory()[i] == 0 && gm_live_coverage_memory()[i] == 0 && gm_live_evaluation_memory()[i] == 0);
    }
}
static GmLiveEvaluationRow row(const GmLiveEvaluation *value, uint32_t index) {
    GmLiveEvaluationRow result; assert(gm_live_evaluation_row(value, index, &result)); return result;
}
static void interpolated(void) {
    GmLiveHistory *value=owner(1,0); Sample a={.id=1,.x=0}; accept(value,0,0,0,&a,1);
    a.x=20; accept(value,20,20,0,&a,1);
    GmLiveEvaluation *result=gm_live_history_evaluate(value,10,-1,1,20);
    assert(result&&fabs(row(result,0).position[0]-10)<1e-10&&row(result,0).interpolated);
    gm_live_evaluation_destroy(result);
    result=gm_live_history_current(value,21,-1,20); assert(result&&row(result,0).position[0]==20&&!row(result,0).interpolated);
    gm_live_evaluation_destroy(result); close_owner(value); empty_memory();
}
static void basic(void) {
    GmLiveHistory *value = owner(1, 0);
    GmLiveEvaluation *result = gm_live_history_evaluate(value, 0, -1, 1, -1);
    assert(result && gm_live_evaluation_info(result)[2] == 3);
    gm_live_evaluation_destroy(result);
    assert(!gm_live_history_evaluate(value, NAN, -1, 1, -1) && gm_live_history_error(value) == -1);
    assert(!gm_live_history_evaluate(value, 0, -2, 1, -1));
    assert(!gm_live_history_evaluate(value, 0, -1, 0, -1));
    close_owner(value); empty_memory();
}
static void snapshots(void) {
    GmLiveHistory *value = owner(1, 0); Sample sample = {.id = 1, .x = 100};
    accept(value, 1000, 100, 0, &sample, 1); uint64_t first = value->log->last_frame->info.sequence;
    sample.x = 0; accept(value, 1001, 0, 0, &sample, 1); uint64_t chosen = value->log->last_frame->info.sequence;
    sample.x = 50; accept(value, 1002, 50, 0, &sample, 1);
    HistoryEvaluationBundle bundle = history_evaluate_build(value, 25, -1, 1, -1);
    assert(bundle.result && row(bundle.result, 0).position[0] == 0 && row(bundle.result, 0).lifetime == first);
    assert(bundle.count == 1 && bundle.sequences[0] == chosen); history_evaluation_dispose(&bundle);
    accept(value, 1003, 30, 0, NULL, 0);
    GmLiveEvaluation *result = gm_live_history_evaluate(value, 25, -1, 1, -1);
    assert(result && row(result, 0).lifetime == chosen && row(result, 0).received == 1001);
    close_owner(value); assert(row(result, 0).position[0] == 0); gm_live_evaluation_destroy(result); empty_memory();
}
static void ordering(void) {
    GmLiveHistory *value = owner(0, 0);
    Sample first[] = {{.id=2,.x=2},{.id=1,.x=1}};
    Sample next[] = {{.id=1,.x=10},{.id=3,.x=3},{.id=2,.x=2}};
    Sample removed[] = {{.id=3,.x=3},{.id=1,.x=10}};
    Sample restored[] = {{.id=2,.x=20},{.id=3,.x=3},{.id=1,.x=10}};
    accept(value, 0, 0, 0, first, 2); accept(value, 10, 10, 0, next, 3);
    assert(!value->log->last_frame->checkpoint);
    accept(value, 20, 20, 0, removed, 2); accept(value, 30, 30, 0, restored, 3);
    GmLiveEvaluation *result = gm_live_history_evaluate(value, 30, -1, 1, -1);
    assert(result && row(result,0).id.number == 1 && row(result,1).id.number == 3 && row(result,2).id.number == 2);
    gm_live_evaluation_destroy(result);
    assert(gm_live_history_limits(value, 25, 100000000, 0) == 0);
    result = gm_live_history_evaluate(value, 10, -1, 1, -1);
    assert(result && row(result,0).id.number == 2 && row(result,1).id.number == 1 && row(result,2).id.number == 3);
    gm_live_evaluation_destroy(result); close_owner(value); empty_memory();
}
static void operations(void) {
    GmLiveHistory *value = owner(1, 0);
    Sample initial[] = {{.id=1,.x=1},{.id=2,.x=2}};
    accept(value, 1000, 0, 0, initial, 2);
    Sample late[] = {{.id=1,.x=20,.event=20,.flags=1},{.id=2,.x=10,.event=10,.flags=1}};
    accept(value, 1001, 20, 1, late, 2);
    GmLiveEvaluation *result = gm_live_history_evaluate(value, 10, -1, 1, -1);
    assert(result && row(result,0).position[0] == 1 && row(result,1).position[0] == 10);
    assert(gm_live_evaluation_info(result)[8] == 1001 && gm_live_evaluation_info(result)[10] == 10);
    uint64_t birth = row(result,0).lifetime; gm_live_evaluation_destroy(result);
    Sample restart[] = {{.id=1,.event=20,.flags=1,.operation=1},{.id=1,.x=30,.event=20,.flags=1}};
    accept(value, 1002, 20, 1, restart, 2);
    result = gm_live_history_evaluate(value, 20, -1, 1, -1);
    assert(result && row(result,0).id.number == 2 && row(result,1).id.number == 1 && row(result,1).lifetime != birth);
    gm_live_evaluation_destroy(result); close_owner(value); empty_memory();
}
static void dependencies(void) {
    GmLiveHistory *value = owner(1, 1);
    Sample initial = {.id=1,.x=1,.observed=0,.issued=20,.flags=2|8|64};
    accept(value, 1000, 0, 0, &initial, 1);
    Sample lower = {.id=1,.x=99,.event=10,.observed=0,.issued=10,.flags=1|2|8|64};
    accept(value, 1001, 10, 1, &lower, 1); accept(value, 1002, 15, 1, NULL, 0);
    HistoryEvaluationBundle bundle = history_evaluate_build(value, 15, -1, 1, -1);
    assert(bundle.result && bundle.count == 3 && row(bundle.result,0).position[0] == 1);
    assert(gm_live_evaluation_info(bundle.result)[8] == 1002 && gm_live_evaluation_info(bundle.result)[10] == 15);
    assert(row(bundle.result,0).received == 1000); history_evaluation_dispose(&bundle);
    Sample ineligible = {.id=3,.x=99,.event=1000000,.flags=1};
    accept(value,1003,1000000,1,&ineligible,1);
    bundle=history_evaluate_build(value,15,-1,1, -1);
    assert(bundle.result&&bundle.count==3&&gm_live_evaluation_info(bundle.result)[8]==1002);
    history_evaluation_dispose(&bundle);
    close_owner(value); empty_memory();
}
static void floor_units(void) {
    GmLiveHistory *value = owner(1, 0);
    assert(gm_live_history_limits(value, 10, 100000000, 0) == 0);
    Sample a = {.id=1,.x=80}; accept(value, 0, 80, 0, &a, 1);
    Sample changes[] = {{.id=2,.x=90,.event=90,.flags=1},{.id=3,.x=100,.event=100,.flags=1}};
    accept(value, 1, 100, 1, changes, 2);
    GmLiveEvaluation *result = gm_live_history_evaluate(value, 90, -1, 1, -1);
    assert(result && gm_live_evaluation_count(result) == 2 && row(result,0).id.number == 1 && row(result,1).id.number == 2);
    gm_live_evaluation_destroy(result); close_owner(value); empty_memory();
}
static GmLiveHistory *versioned_fixture(void) {
    GmLiveHistory *value = owner(1, 0); assert(gm_live_history_limits(value, 10, 100000000, 0) == 0);
    Sample a = {.id=1,.x=1,.event=80,.observed=80,.end=1000,.issued=20,.flags=1|2|4|8|64};
    accept(value, 0, 80, 1, &a, 1);
    Sample more[] = {{.id=1,.x=2,.event=80,.observed=80,.end=100,.issued=10,.flags=1|2|4|8|64},
        {.id=2,.x=3,.event=90,.observed=90,.end=95,.issued=10,.flags=1|2|4|8|64}};
    accept(value, 1, 90, 1, more, 2);
    assert(gm_live_history_recording(value, 0) == 0); return value;
}
static void cache_order(void) {
    for (int mode = 0; mode < 4; ++mode) {
        GmLiveHistory *value = versioned_fixture();
        LogFrame *first = value->log->frames; uint64_t before = first->validity_epoch;
        assert(before != value->validity_epoch);
        GmLiveEvaluation *result = mode == 3 ? NULL : gm_live_history_evaluate(value, mode == 0 ? 92 : mode == 1 ? 70 : NAN, -1, 1, -1);
        if (mode < 2) { assert(result && gm_live_evaluation_info(result)[2] == (mode == 0 ? 2 : 3)); assert(first->validity_epoch == value->validity_epoch); }
        else assert(!result && first->validity_epoch == before);
        gm_live_evaluation_destroy(result); accept(value, 2, 100, 0, NULL, 0);
        assert(gm_live_history_info(value)[13] == (mode < 2 ? 1000 : 100));
        close_owner(value); empty_memory();
    }
    GmLiveHistory *value = owner(1, 0); Sample a = {.id=1,.x=1};
    accept(value, 0, 0, 0, &a, 1); accept(value, 1, 10, 0, &a, 1);
    assert(gm_live_history_recording(value, 0) == 0);
    Sample off = {.id=1,.x=1,.event=20,.observed=20,.end=1000,.issued=1,.flags=1|2|4|8|64};
    accept(value, 2, 20, 1, &off, 1);
    assert(value->versioned_intervals && !value->interval_metadata && !value->log->operation_bytes);
    uint64_t epoch = value->log->frames->validity_epoch;
    GmLiveEvaluation *result = gm_live_history_evaluate(value, 12, -1, 1, -1);
    assert(result && gm_live_evaluation_info(result)[2] == 2 && value->log->frames->validity_epoch == epoch);
    gm_live_evaluation_destroy(result); close_owner(value); empty_memory();
}
static void capture_memory(double out[37]) {
    unsigned at = 0;
    const double *parts[] = {gm_live_store_memory(),gm_live_log_memory(),gm_live_history_memory(),gm_live_snapshot_memory(),
        gm_live_times_memory(),gm_live_coverage_memory(),gm_live_evaluation_memory()};
    unsigned sizes[] = {10,3,6,3,5,5,5};
    for (unsigned p = 0; p < 7; ++p) for (unsigned i = 0; i < sizes[p]; ++i) out[at++] = parts[p][i];
    assert(at == 37);
}
static void allocation(void) {
    for (unsigned mode = 0; mode < 4; ++mode) {
        unsigned failures = 0;
        for (unsigned failure = 1; failure < 1000; ++failure) {
            GmLiveHistory *value; double time;
            if (mode >= 2) { value = versioned_fixture(); time = mode == 2 ? 90 : 92; }
            else {
                value = owner(1,0); Sample a = {.id=1,.x=1};
                accept(value, 1000, 100, 0, &a, 1); a.x=0; accept(value, 1001, 0, 0, &a, 1);
                a.x=50; a.event=50; a.flags=mode ? 1 : 0; accept(value, 1002, 50, mode != 0, &a, 1); time=25;
            }
            gm_live_budget_drain(value->budget);
            uint64_t sequence = live_sequence, revision = value->revision, epoch = value->log->frames->validity_epoch;
            double cached = value->log->frames->validity_cached_end, before[37], after[37]; capture_memory(before);
            allocation_index = 0; fail_at = failure;
            GmLiveEvaluation *result = gm_live_history_evaluate(value, time, -1, 1, -1); fail_at = 0;
            if (!result) {
                ++failures; assert(gm_live_history_error(value) == 1);
                assert(live_sequence == sequence && value->revision == revision && value->log->frames->validity_epoch == epoch);
                assert(value->log->frames->validity_cached_end == cached);
                assert(gm_live_budget_drain(value->budget)[0] == 0);
                capture_memory(after); assert(!memcmp(before,after,sizeof(before)));
                result = gm_live_history_evaluate(value,time,-1,1, -1); assert(result);
                gm_live_evaluation_destroy(result); close_owner(value); empty_memory();
            } else { gm_live_evaluation_destroy(result); close_owner(value); empty_memory(); break; }
        }
        assert(failures > 0 && failures < 999);
    }
}
static void reference_limits(void) {
    GmLiveHistory *value = owner(0,0); Sample a = {.id=1,.x=10}; accept(value,0,0,0,&a,1);
    GmLiveObservation *observation = value->log->frames->values[0];
    uint32_t references = observation->references; observation->references = UINT32_MAX;
    double before[37],after[37]; capture_memory(before);
    assert(!gm_live_history_evaluate(value,0,-1,1, -1) && gm_live_history_error(value)==2);
    capture_memory(after); assert(!memcmp(before,after,sizeof(before)));
    observation->references=references;
    GmLiveEvaluation *result=gm_live_history_evaluate(value,0,-1,1, -1); assert(result);
    close_owner(value); assert(row(result,0).position[0]==10); gm_live_evaluation_destroy(result); empty_memory();
}
static void sparse(void) {
    GmLiveHistory *value = owner(0,0); Sample *samples = calloc(1000,sizeof(*samples)); assert(samples);
    for (unsigned i=0;i<1000;++i) samples[i]=(Sample){.id=i,.x=i};
    for (unsigned i=0;i<30;++i) accept(value,i,i,0,samples,1000);
    double before[27], outputs = gm_live_evaluation_observe(1)[4];
    memcpy(before,gm_live_history_observe(1),sizeof(before));
    GmLiveEvaluation *result=gm_live_history_evaluate(value,15,-1,1, -1); assert(result&&gm_live_evaluation_count(result)==1000);
    const double *work=gm_live_history_observe(0);
    assert(work[21]-before[21]<=60 && work[23]-before[23]<=2000 && work[24]-before[24]==2000);
    assert(work[25]-before[25]==1000 && work[26]-before[26]==1 && gm_live_history_memory()[5]==0);
    assert(gm_live_evaluation_observe(0)[4]==outputs);
    gm_live_evaluation_destroy(result); free(samples); close_owner(value); empty_memory();
}
static void zero_provenance(void) {
    GmLiveHistory *value = owner(1,0);
    Sample sample={.id=-0.0,.x=-0.0,.observed=-0.0,.issued=-0.0,.flags=2|8|64};
    accept(value,-0.0,-0.0,0,&sample,1);
    GmLiveEvaluation *result=gm_live_history_evaluate(value,0,-1,1, -1); assert(result);
    GmLiveEvaluationRow selected=row(result,0);
    assert(!signbit(selected.id.number)&&!signbit(selected.position[0])&&!signbit(selected.observed)&&!signbit(selected.metadata.issued_time));
    assert(signbit(gm_live_evaluation_info(result)[8])&&signbit(gm_live_evaluation_info(result)[10]));
    gm_live_evaluation_destroy(result); sample.event=-0.0; sample.flags|=1; accept(value,1,-0.0,1,&sample,1);
    result=gm_live_history_evaluate(value,0,-1,1, -1); assert(result&&!signbit(gm_live_evaluation_info(result)[10]));
    gm_live_evaluation_destroy(result); close_owner(value); empty_memory();
}

static void global_mode(void) {
    GmLiveHistory *value=owner(1,0); Sample a={.id=1,.x=100};
    accept(value,1000,100,0,&a,1); uint64_t first=value->log->last_frame->info.sequence;
    a.x=0; accept(value,1001,0,0,&a,1); uint64_t chosen=value->log->last_frame->info.sequence;
    a.x=50; accept(value,1002,50,0,&a,1);
    GmLiveEvaluation *result=gm_live_history_evaluate(value,25,-1,1, -1); assert(result&&row(result,0).lifetime==first);
    gm_live_evaluation_destroy(result); assert(gm_live_history_resume(value)==0);
    accept(value,1003,0,1,NULL,0);
    result=gm_live_history_evaluate(value,25,-1,1, -1);
    assert(result&&row(result,0).lifetime==chosen&&gm_live_evaluation_info(result)[6]==1);
    gm_live_evaluation_destroy(result); close_owner(value); empty_memory();
}
static void baseline(void) {
    GmLiveHistory *value=owner(1,1); Sample a={.id=1,.x=1};
    accept(value,0,0,0,&a,1); uint64_t birth=value->log->last_frame->info.sequence;
    Sample b={.id=2,.x=10,.event=10,.flags=1}; accept(value,1,10,1,&b,1);
    uint64_t dependency=value->log->last_frame->info.sequence;
    b.x=20; b.event=20; accept(value,2,20,1,&b,1);
    assert(gm_live_history_limits(value,1,100000000,1)==0&&value->bases);
    HistoryEvaluationBundle selected=history_evaluate_build(value,10,-1,1, -1);
    assert(selected.result&&row(selected.result,0).id.number==1&&row(selected.result,0).lifetime==birth);
    assert(selected.count==1&&selected.sequences[0]==dependency&&gm_live_evaluation_info(selected.result)[13]==1);
    history_evaluation_dispose(&selected);
    GmLiveEvaluation *result=gm_live_history_evaluate(value,0,-1,1, -1);
    assert(result&&gm_live_evaluation_info(result)[2]==3); gm_live_evaluation_destroy(result);
    close_owner(value); empty_memory();
}
static void age_provenance(void) {
    GmLiveHistory *value=owner(0,0); Sample points[]={{.id=1,.x=1},{.id=2,.x=2}};
    accept(value,0,0,0,points,2); Sample b={.id=2,.x=3,.event=10,.flags=1}; accept(value,10,10,1,&b,1);
    GmLiveEvaluation *result=gm_live_history_evaluate(value,10,5,1, -1);
    assert(result&&gm_live_evaluation_count(result)==1&&row(result,0).id.number==2);
    assert(row(result,0).received==10&&row(result,0).age_basis==10&&gm_live_evaluation_info(result)[4]==1);
    gm_live_evaluation_destroy(result); close_owner(value); empty_memory();
}
static void typed_ids(void) {
    GmLiveHistory *value=owner(0,0);
    const char *names[]={NULL,"1","","\xef\xbb\xbf"};
    uint32_t sizes[]={144,152,144,152},bytes=56+144+152+144+152;
    unsigned char *input=gm_live_history_reserve(value,bytes); assert(input); memset(input,0,bytes);
    driver_u32(input,1); driver_u32(input+8,bytes-8); driver_u32(input+16,4); driver_u32(input+20,1);
    uint32_t at=56;
    for (unsigned i=0;i<4;++i) {
        unsigned char *p=input+at; driver_u32(p,sizes[i]); driver_u32(p+8,i?2:1);
        if (i) { uint32_t length=(uint32_t)strlen(names[i]); driver_u32(p+12,length); if(length)memcpy(p+144,names[i],length); }
        else driver_f64(p+16,1);
        driver_f64(p+56,i); at+=sizes[i];
    }
    assert(gm_live_history_accept(value,bytes,0)==0);
    GmLiveEvaluation *result=gm_live_history_evaluate(value,0,-1,1, -1); assert(result&&gm_live_evaluation_count(result)==4);
    assert(row(result,0).id.type==1&&row(result,1).id.type==2&&row(result,1).id.length==1);
    assert(row(result,2).id.type==2&&row(result,2).id.length==0&&row(result,3).id.length==3);
    close_owner(value); assert(row(result,3).id.text[0]==0xef); gm_live_evaluation_destroy(result); empty_memory();
}

static GmLiveHistory *future_fixture(unsigned mode) {
    GmLiveHistory *value = owner(1, 0);
    Sample first[] = {{.id=1,.x=0,.flags=64,.interpolation=1}, {.id=2,.x=0,.flags=64,.interpolation=1}};
    if (!mode) { first[0].flags=first[1].flags=0; first[0].interpolation=first[1].interpolation=0; }
    accept(value,0,0,0,first,2);
    if (!mode) { first[0].x=10; first[1].x=20; accept(value,20,20,0,first,2); }
    else {
        Sample one={.id=1,.x=10,.event=10,.flags=65,.interpolation=1}; accept(value,10,10,1,&one,1);
        one.x=20; one.event=20; accept(value,20,20,1,&one,1);
        one.id=2; one.x=30; one.event=30; accept(value,30,30,1,&one,1);
        if (mode == 2) { one=(Sample){.id=3,.x=40,.event=40,.flags=65,.time_basis=3}; accept(value,40,40,1,&one,1); }
    }
    return value;
}
static void future_groups(void) {
    GmLiveHistory *value=future_fixture(1);
    double dependencies=gm_live_history_observe(1)[26];
    HistoryEvaluationBundle bundle=history_evaluate_build(value,5,-1,1,-1);
    assert(bundle.result && gm_live_evaluation_count(bundle.result)==2 && bundle.count==3);
    assert(gm_live_history_observe(0)[26]-dependencies==bundle.count);
    assert(fabs(row(bundle.result,0).position[0]-5)<1e-10 && row(bundle.result,0).interpolation_end==10);
    assert(fabs(row(bundle.result,1).position[0]-5)<1e-10 && row(bundle.result,1).interpolation_end==30);
    assert(bundle.sequences[0]==value->log->frames->info.sequence &&
        bundle.sequences[1]==value->log->frames->next->info.sequence && bundle.sequences[2]==value->log->last_frame->info.sequence);
    close_owner(value); assert(row(bundle.result,0).position[0]==5); history_evaluation_dispose(&bundle); empty_memory();
    value=owner(1,0);
    Sample a={.id=1,.x=0,.flags=64,.interpolation=2}; accept(value,0,0,0,&a,1);
    a.x=10; a.event=10; a.flags=65; accept(value,10,10,1,&a,1);
    accept(value,11,10,1,NULL,0);
    bundle=history_evaluate_build(value,5,-1,1,20);
    assert(bundle.result && !row(bundle.result,0).interpolated && bundle.count==3);
    history_evaluation_dispose(&bundle); close_owner(value); empty_memory();
}
static void current_timeless(void) {
    GmLiveHistory *value=future_fixture(2);
    GmLiveEvaluation *result=gm_live_history_evaluate(value,5,0,1,-1);
    assert(result&&gm_live_evaluation_count(result)==1&&row(result,0).id.number==3&&gm_live_evaluation_info(result)[4]==2);
    gm_live_evaluation_destroy(result);
    result=gm_live_history_evaluate(value,-1,-1,1,-1);
    assert(result&&gm_live_evaluation_info(result)[2]==0&&row(result,0).id.number==3&&!gm_live_evaluation_info(result)[13]);
    gm_live_evaluation_destroy(result);
    assert(gm_live_history_resume(value)==0);
    uint64_t epoch=value->log->frames->validity_epoch;
    result=gm_live_history_current(value,50,-1,-1);
    assert(result&&gm_live_evaluation_count(result)==3&&gm_live_evaluation_info(result)[6]==1);
    assert(value->log->frames->validity_epoch==epoch);
    gm_live_evaluation_destroy(result);
    result=gm_live_history_evaluate(value,5,-1,2,-1);
    assert(result&&!gm_live_evaluation_count(result)&&gm_live_evaluation_info(result)[2]==3);
    gm_live_evaluation_destroy(result);
    assert(!gm_live_history_current(value,50,-1,-2)&&gm_live_history_error(value)==-1);
    close_owner(value); empty_memory();
}
static void readonly_latest(void) {
    GmLiveHistory *value=future_fixture(2); GmLiveStore *store=value->log->store;
    const double *store_info=gm_live_store_info(store); double revision=store_info[0];
    GmLivePointState points[4], before[4]; memset(points,0x39,sizeof(points)); memcpy(before,points,sizeof(points));
    allocation_index=0; fail_at=1;
    assert(gm_live_store_latest_points(store,1,0,NULL,0)==3);
    assert(gm_live_store_latest_points(store,1,0,points,2)==3&&!memcmp(points,before,sizeof(points)));
    assert(gm_live_store_latest_points(store,1,1,points,4)==1&&gm_live_observation_timeless(points[0].observation));
    assert(!allocation_index); fail_at=0;
    assert(gm_live_store_info(store)[0]==revision);
    close_owner(value); empty_memory();
}
static void future_allocation(void) {
    for (unsigned mode=0;mode<4;++mode) {
        unsigned failures=0;
        for (unsigned attempt=1;attempt<1000;++attempt) {
            GmLiveHistory *value=future_fixture(mode);
            gm_live_budget_drain(value->budget);
            double before[37],after[37]; capture_memory(before);
            uint64_t sequence=live_sequence, revision=value->revision, epoch=value->log->frames->validity_epoch;
            double end=value->log->frames->validity_cached_end;
            allocation_index=0; fail_at=attempt;
            GmLiveEvaluation *result=mode==3?gm_live_history_current(value,50,-1,30):gm_live_history_evaluate(value,5,-1,1,30);
            fail_at=0;
            if (!result) {
                ++failures; assert(gm_live_history_error(value)==1);
                capture_memory(after); assert(!memcmp(before,after,sizeof(before)));
                assert(sequence==live_sequence&&revision==value->revision&&epoch==value->log->frames->validity_epoch&&end==value->log->frames->validity_cached_end);
                assert(gm_live_budget_drain(value->budget)[0]==0);
                result=mode==3?gm_live_history_current(value,50,-1,30):gm_live_history_evaluate(value,5,-1,1,30); assert(result);
            }
            gm_live_evaluation_destroy(result); close_owner(value); empty_memory();
            if (attempt>failures) break;
        }
        assert(failures>5&&failures<999);
    }
}
static void future_reference_limits(void) {
    for (unsigned mode=0;mode<2;++mode) {
        GmLiveHistory *value=future_fixture(mode);
        GmLiveObservation *right=mode?value->log->frames->next->operations[0].observation:value->log->last_frame->values[0];
        uint32_t references=right->references; right->references=UINT32_MAX;
        double before[37],after[37]; capture_memory(before);
        assert(!gm_live_history_evaluate(value,5,-1,1,30)&&gm_live_history_error(value)==2);
        capture_memory(after); assert(!memcmp(before,after,sizeof(before)));
        right->references=references;
        GmLiveEvaluation *result=gm_live_history_evaluate(value,5,-1,1,30); assert(result);
        gm_live_evaluation_destroy(result); close_owner(value); empty_memory();
    }
}
static void base_capacity(void) {
    GmLiveHistory *owner_value=owner(1,0); Sample sample={.id=1}; accept(owner_value,0,0,0,&sample,1);
    GmLiveObservation *observation=owner_value->log->frames->values[0];
    GmLiveReceiptInfo receipt=owner_value->log->frames->info;
    GmLiveReceiptRow operation={.id=gm_live_observation_id(observation),.observation=observation,
        .sequence=receipt.sequence,.has_event=1};
    GmLiveBase *base=gm_live_base_create(owner_value->log->store,1); assert(base);
    for (unsigned mode=0;mode<3;++mode) {
        base->view->count=mode==1?0:UINT32_MAX; base->view->deleted=mode==1?UINT32_MAX:0;
        operation.observation=mode==2?NULL:observation;
        uint64_t revision=base->revision;
        GmLiveBaseEdit *edit=gm_live_base_prepare(base,&receipt,&operation,1,0);
        assert(!edit&&gm_live_store_error(owner_value->log->store)==2);
        assert(base->revision==revision&&!base->view->first);
        base->view->count=base->view->deleted=0;
    }
    gm_live_base_destroy(base); close_owner(owner_value); empty_memory();
}
static void call_counters(void) {
    GmLiveHistory *value=owner(0,0);
    double before=gm_live_history_observe(1)[20];
    assert(!gm_live_history_evaluate(value,NAN,-1,1,-1));
    assert(gm_live_history_observe(1)[20]==before+1);
    assert(!gm_live_history_current(value,0,-1,-2));
    assert(gm_live_history_observe(1)[20]==before+2);
    GmLiveEvaluation *result=gm_live_history_current(value,0,-1,-1); assert(result);
    assert(gm_live_history_observe(0)[20]==before+3);
    gm_live_evaluation_destroy(result); close_owner(value); empty_memory();
}
static void capacity_arithmetic(void) {
    GmLiveHistory *value=owner(0,0); HistoryEvaluationPlan plan={0};
    assert(!history_plan_reserve(value,&plan,UINT32_MAX)&&gm_live_history_error(value)==1);
    uint32_t *index=NULL, capacity=0;
    assert(!history_evaluation_index(value,UINT32_MAX,&index,&capacity)&&!index);
    assert(!history_evaluation_array(value,2,SIZE_MAX)&&gm_live_history_error(value)==1);
    uint32_t buckets=0;
    assert(!evaluation_capacity(UINT32_MAX,&buckets));
    assert(evaluation_capacity(100001,&buckets)&&buckets==262144);
    GmLiveEvaluation temporary={.interpolation_count=UINT32_MAX,.interpolation_capacity=UINT32_MAX};
    EvaluationInterpolation interpolation={0};
    assert(evaluation_add_interpolation(&temporary,&interpolation)==1);
    close_owner(value); empty_memory();
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "basic")) basic();
    else if (!strcmp(argv[1], "snapshots")) snapshots();
    else if (!strcmp(argv[1], "ordering")) ordering();
    else if (!strcmp(argv[1], "operations")) operations();
    else if (!strcmp(argv[1], "dependencies")) dependencies();
    else if (!strcmp(argv[1], "floor-units")) floor_units();
    else if (!strcmp(argv[1], "cache-order")) cache_order();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "reference-limits")) reference_limits();
    else if (!strcmp(argv[1], "sparse")) sparse();
    else if (!strcmp(argv[1], "zero-provenance")) zero_provenance();
    else if (!strcmp(argv[1], "global-mode")) global_mode();
    else if (!strcmp(argv[1], "baseline")) baseline();
    else if (!strcmp(argv[1], "age-provenance")) age_provenance();
    else if (!strcmp(argv[1], "typed-ids")) typed_ids();
    else if (!strcmp(argv[1], "interpolated")) interpolated();
    else if (!strcmp(argv[1], "future-groups")) future_groups();
    else if (!strcmp(argv[1], "current-timeless")) current_timeless();
    else if (!strcmp(argv[1], "readonly-latest")) readonly_latest();
    else if (!strcmp(argv[1], "future-allocation")) future_allocation();
    else if (!strcmp(argv[1], "future-reference-limits")) future_reference_limits();
    else if (!strcmp(argv[1], "capacity-arithmetic")) capacity_arithmetic();
    else if (!strcmp(argv[1], "base-capacity")) base_capacity();
    else if (!strcmp(argv[1], "call-counters")) call_counters();
    else return 2;
    puts("ok"); return 0;
}
