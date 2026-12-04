/* Reuse the established wire builder and allocator-failure harness. */
#define main history_evaluation_driver_main
#include "live-history-evaluation.c"
#undef main

static void ownership(void) {
    GmLiveHistory *value=owner(0,0); Sample sample={.id=1,.x=10}; accept(value,0,0,0,&sample,1);
    gm_live_budget_drain(value->budget); uint64_t revision=value->revision;
    assert(gm_live_history_pin(value,0,-1,1,-1)==0);
    const double *info=gm_live_history_pin_info(value);
    assert(info[0]==1&&info[1]==0&&info[2]==0&&info[3]>0&&value->revision==revision);
    assert(gm_live_budget_drain(value->budget)[0]==1);
    GmLiveEvaluation *fixed=gm_live_history_pinned(value); assert(fixed&&row(fixed,0).position[0]==10);
    assert(gm_live_history_info(value)[19]==gm_live_evaluation_bytes(fixed));
    assert(gm_live_history_unpin(value)==0&&gm_live_budget_drain(value->budget)[0]==1);
    assert(!gm_live_history_pinned(value)&&gm_live_history_error(value)==0);
    assert(gm_live_history_unpin(value)==0&&gm_live_budget_drain(value->budget)[0]==0);
    close_owner(value); assert(row(fixed,0).position[0]==10);
    gm_live_evaluation_destroy(fixed); empty_memory();
}
static uint64_t capture_charge(GmLiveHistory *value,double time) {
    GmLiveEvaluation *result=gm_live_history_evaluate(value,time,-1,1,-1); assert(result);
    uint64_t bytes=gm_live_evaluation_bytes(result); gm_live_evaluation_destroy(result); return bytes;
}
static void exact_budget(void) {
    GmLiveHistory *value=owner(0,0); Sample sample={.id=1,.x=10}; accept(value,0,0,0,&sample,1);
    uint64_t bytes=capture_charge(value,0);
    assert(gm_live_history_limits(value,1000,(double)bytes-1,0)==0);
    uint64_t count=value->log->count,revision=value->revision;
    gm_live_budget_drain(value->budget);
    assert(gm_live_history_pin(value,0,-1,1,-1)==3&&gm_live_history_error(value)==3);
    assert(value->log->count==count&&value->revision==revision&&!gm_live_history_pin_info(value)[0]);
    assert(gm_live_budget_drain(value->budget)[0]==0);
    assert(gm_live_history_limits(value,1000,(double)bytes,0)==0);
    assert(gm_live_history_pin(value,0,-1,1,-1)==0);
    const double *info=gm_live_history_pin_info(value);
    assert(info[0]&&info[1]&&info[2]&&info[3]==bytes&&history_bytes(value)==bytes&&!value->log->count);
    GmLiveEvaluation *fixed=gm_live_history_pinned(value); assert(fixed&&!gm_live_evaluation_info(fixed)[14]);
    revision=value->revision; uint64_t epoch=value->validity_epoch;
    assert(gm_live_history_limits(value,10,(double)bytes-1,1)==3&&value->revision==revision&&value->validity_epoch==epoch);
    assert(value->maximum==bytes&&value->retention==1000&&!value->valid_time);
    accept(value,1,1,0,NULL,0);
    assert(gm_live_history_contains(value,1,1,NULL,0,1)==1);
    assert(gm_live_history_unpin(value)==0&&gm_live_history_contains(value,1,1,NULL,0,1)==0);
    close_owner(value); assert(row(fixed,0).position[0]==10); gm_live_evaluation_destroy(fixed); empty_memory();
}
static void lifecycle(void) {
    GmLiveHistory *value=owner(0,0); Sample sample={.id=1,.x=1}; accept(value,0,0,0,&sample,1);
    assert(gm_live_history_pin(value,0,-1,1,-1)==0);
    GmLiveEvaluation *fixed=gm_live_history_pinned(value); assert(fixed);
    assert(gm_live_history_clock(value,1)==0&&!gm_live_history_pin_info(value)[2]);
    assert(gm_live_history_clock(value,0)==0&&!gm_live_history_pin_info(value)[2]);
    assert(gm_live_history_resume(value)==0&&gm_live_history_pin_info(value)[2]);
    accept(value,1,1,0,NULL,0);
    assert(gm_live_history_limits(value,0,(double)value->pin_bytes,0)==0);
    assert(gm_live_history_contains(value,1,1,NULL,0,1)==1&&gm_live_history_contains(value,1,1,NULL,0,2)==0);
    assert(gm_live_history_clock(value,1)==0&&gm_live_history_contains(value,1,1,NULL,0,1)==0);
    assert(gm_live_history_clock(value,0)==0&&gm_live_history_contains(value,1,1,NULL,0,1)==1);
    assert(gm_live_history_reset(value)==0);
    for(unsigned i=0;i<4;++i) assert(gm_live_history_pin_info(value)[i]==0);
    assert(!gm_live_history_pinned(value)&&gm_live_history_error(value)==0);
    assert(gm_live_history_pin(value,0,-1,3,-1)==0);
    assert(gm_live_evaluation_count(value->pin.result)==0);
    close_owner(value); assert(row(fixed,0).position[0]==1); gm_live_evaluation_destroy(fixed); empty_memory();
}
static void shared_budget(void) {
    GmLiveBudget *budget=gm_live_budget_create(900); assert(budget);
    GmLiveHistory *a=gm_live_history_create(budget,0,1000,900,300000,0,1000);
    GmLiveHistory *b=gm_live_history_create(budget,0,1000,900,300000,0,1000); assert(a&&b);
    Sample sample={.id=1};
    for(unsigned i=0;i<3;++i) {sample.x=i;accept(a,i,i,0,&sample,1);}
    for(unsigned i=0;i<3;++i) {sample.x=i;accept(b,i,i,0,&sample,1);}
    uint64_t before=a->log->count; assert(before==3);
    gm_live_budget_drain(budget);
    assert(gm_live_history_pin(b,2,-1,1,-1)==0&&a->log->count<before);
    assert(gm_live_budget_info(budget)[1]<=900);
    const double *notifications=gm_live_budget_drain(budget); assert(notifications[0]==2);
    assert(notifications[1]==(double)(uintptr_t)b&&notifications[2]==(double)(uintptr_t)a);
    GmLiveEvaluation *fixed=gm_live_history_pinned(b); assert(fixed);
    Sample statics[2]={{.id=100,.flags=64,.time_basis=3},{.id=101,.flags=64,.time_basis=3}};
    accept(a,3,3,0,statics,2);
    assert(gm_live_history_pin(a,3,-1,1,-1)==3);
    assert(gm_live_history_pinned(a)==NULL&&!gm_live_history_error(a));
    close_owner(a); close_owner(b); gm_live_budget_release(budget);
    assert(row(fixed,0).position[0]==2); gm_live_evaluation_destroy(fixed); empty_memory();
}
static void reservations(void) {
    GmLiveBudget *budget=gm_live_budget_create(1000);
    GmLiveHistory *a=gm_live_history_create(budget,0,1000,1000,300000,0,1000);
    GmLiveHistory *b=gm_live_history_create(budget,0,1000,1000,300000,0,1000); assert(a&&b);
    Sample sample={.id=1}; accept(a,0,0,0,&sample,1); assert(gm_live_history_pin(a,0,-1,1,-1)==0);
    Sample points[20]; for(unsigned i=0;i<20;++i) points[i]=(Sample){.id=i,.x=i};
    accept(b,1,1,0,points,20); assert(b->stopped&&!b->log->count);
    assert(gm_live_store_latest_points(b->log->store,0,0,NULL,0)==20&&a->pin.result);
    uint64_t bytes=a->pin_bytes;
    assert(gm_live_history_limits(a,1000,(double)bytes+100,0)==0);
    accept(a,2,2,0,&sample,1); assert(a->stopped&&!a->log->count&&a->pin_bytes==bytes);
    assert(gm_live_history_unpin(a)==0&&a->stopped);
    close_owner(a);close_owner(b);gm_live_budget_release(budget);empty_memory();
}
static void reference_exhaustion(void) {
    GmLiveHistory *value=owner(0,0); Sample sample={.id=1};accept(value,0,0,0,&sample,1);
    assert(gm_live_history_pin(value,0,-1,1,-1)==0);
    GmLiveEvaluation *fixed=value->pin.result; uint32_t references=fixed->references;fixed->references=UINT32_MAX;
    assert(!gm_live_history_pinned(value)&&gm_live_history_error(value)==2&&value->pin.result==fixed);
    fixed->references=references;
    GmLiveObservation *observation=value->log->frames->values[0];references=observation->references;observation->references=UINT32_MAX;
    assert(gm_live_history_pin(value,0,-1,1,-1)==2&&value->pin.result==fixed);observation->references=references;
    assert(gm_live_history_pin(value,0,-1,1,-1)==0);close_owner(value);empty_memory();
}
static void cache_rejection(void) {
    GmLiveHistory *value=owner(1,1);
    Sample sample={.id=1,.event=0,.observed=0,.end=1000,.issued=1,.flags=1|2|4|8|64};
    accept(value,0,0,1,&sample,1);
    uint64_t bytes=capture_charge(value,0); assert(history_bytes(value)<bytes);
    assert(gm_live_history_limits(value,1000,(double)bytes-1,1)==0);
    LogFrame *frame=value->log->frames;assert(frame&&frame->validity_epoch!=value->validity_epoch);
    uint64_t epoch=frame->validity_epoch;
    assert(gm_live_history_pin(value,NAN,-1,1,-1)<0&&frame->validity_epoch==epoch);
    allocation_index=0;fail_at=1;assert(gm_live_history_pin(value,0,-1,1,-1)==1);fail_at=0;
    assert(frame->validity_epoch==epoch);
    assert(gm_live_history_pin(value,0,-1,1,-1)==3&&frame->validity_epoch==value->validity_epoch);
    assert(!value->pin.result);close_owner(value);empty_memory();
}

static void pin_allocation(void) {
    for(unsigned mode=0;mode<4;++mode) {
        unsigned failures=0;
        for(unsigned attempt=1;attempt<2000;++attempt) {
            GmLiveBudget *budget=gm_live_budget_create(1800);
            GmLiveHistory *a=gm_live_history_create(budget,0,1000,1800,300000,0,1000);
            GmLiveHistory *b=gm_live_history_create(budget,0,1000,1800,300000,0,1000);assert(a&&b);
            Sample first={.id=1}; for(unsigned i=0;i<10;++i) {first.x=i;accept(a,i,i,0,&first,1);}
            accept(b,0,0,0,&first,1);
            Sample second[2]={{.id=1,.x=20},{.id=2,.x=30}};accept(b,1,1,0,second,2);
            assert(gm_live_history_pin(b,0,-1,1,-1)==0);
            gm_live_budget_drain(budget);history_mark(a);
            double a_info[24],b_info[24],memory[37],after[37];
            memcpy(a_info,gm_live_history_info(a),sizeof(a_info));memcpy(b_info,gm_live_history_info(b),sizeof(b_info));capture_memory(memory);
            GmLiveEvaluation *old=b->pin.result;uint64_t sequence=live_sequence;
            allocation_index=0;fail_at=attempt;
            int status=mode==0?gm_live_history_pin(b,1,-1,1,-1):mode==1?gm_live_history_unpin(b):mode==2?gm_live_history_reset(b):gm_live_history_close(b);
            fail_at=0;
            if(status) {
                ++failures;assert(status==1&&b->pin.result==old&&live_sequence==sequence);
                assert(!memcmp(a_info,gm_live_history_info(a),sizeof(a_info))&&!memcmp(b_info,gm_live_history_info(b),sizeof(b_info)));
                capture_memory(after);assert(!memcmp(memory,after,sizeof(memory)));
                const double *pending=gm_live_budget_drain(budget);assert(pending[0]==1&&pending[1]==(double)(uintptr_t)a);
                status=mode==0?gm_live_history_pin(b,1,-1,1,-1):mode==1?gm_live_history_unpin(b):mode==2?gm_live_history_reset(b):gm_live_history_close(b);
                assert(!status);
            }
            if(mode==0) assert(a->log->count<(uint64_t)a_info[16]);
            close_owner(a);close_owner(b);gm_live_budget_release(budget);empty_memory();
            if(attempt>failures) break;
        }
        assert(failures>0&&failures<1999);
    }
}
static void pin_dependencies(void) {
    for(unsigned native=0;native<2;++native) {
        GmLiveHistory *value=owner(1,0);
        Sample a={.id=1,.x=20,.flags=native?64:0,.interpolation=native?2:0};
        if(native) a.x=0;
        accept(value,native?0:100,native?0:100,0,&a,1); uint64_t future=value->log->frames->info.sequence;
        a.x=native?20:0;accept(value,101,native?100:0,0,&a,1);
        if(native) accept(value,102,100,1,NULL,0);
        assert(gm_live_history_pin(value,50,-1,1,100)==0);
        assert(value->pin.count==(native?3u:2u));
        double before[29];memcpy(before,gm_live_history_observe(1),sizeof(before));
        double output=gm_live_evaluation_observe(1)[4];
        for(unsigned i=0;i<100;++i) {gm_live_history_pin_info(value);gm_live_history_info(value);GmLiveEvaluation *fixed=gm_live_history_pinned(value);assert(fixed);gm_live_evaluation_destroy(fixed);}
        assert(gm_live_history_observe(1)[27]==before[27]&&gm_live_history_observe(1)[28]==before[28]);
        assert(gm_live_evaluation_observe(0)[4]==output);
        HistoryTransaction *transaction=history_control(value);assert(transaction);
        assert(value->log->frames->info.sequence==future&&history_evict(transaction,value));
        assert(history_finish(transaction,1)==0&&gm_live_history_pin_info(value)[1]);
        assert(gm_live_history_observe(0)[28]-before[28]==1&&gm_live_history_observe(0)[27]-before[27]<20);
        GmLiveEvaluation *fixed=gm_live_history_pinned(value);assert(fixed&&row(fixed,0).interpolated==!native);
        close_owner(value);gm_live_evaluation_destroy(fixed);empty_memory();
    }
}
static void empty_states(void) {
    GmLiveHistory *value=owner(0,0);
    assert(gm_live_history_pin(value,0,-1,1,-1)==0&&value->pin.count==0);
    assert(gm_live_evaluation_info(value->pin.result)[2]==3&&!gm_live_history_pin_info(value)[1]);
    accept(value,1,1,0,NULL,0);assert(gm_live_history_pin(value,1,-1,1,-1)==0);
    assert(gm_live_evaluation_info(value->pin.result)[2]==1);
    Sample sample={.id=1,.observed=0,.flags=2};accept(value,2,2,0,&sample,1);
    assert(gm_live_history_pin(value,2,0,1,-1)==0&&gm_live_evaluation_info(value->pin.result)[4]==1);
    assert(gm_live_history_limits(value,0,(double)value->pin_bytes,0)==0);
    accept(value,3,3,0,NULL,0);assert(gm_live_history_contains(value,1,1,NULL,0,1)==0);
    close_owner(value);empty_memory();
}

static void cache_transaction_failure(void) {
    GmLiveHistory *value=owner(1,1);
    Sample sample={.id=1,.event=0,.observed=0,.end=1000,.issued=1,.flags=1|2|4|8|64};
    accept(value,0,0,1,&sample,1);assert(gm_live_history_pin(value,0,-1,1,-1)==0);
    GmLiveEvaluation *fixed=value->pin.result;
    assert(gm_live_history_limits(value,1000,100000000,1)==0);
    allocation_index=0;fail_at=UINT32_MAX;
    GmLiveEvaluation *measured=gm_live_history_evaluate(value,0,-1,1,-1);assert(measured);
    unsigned evaluation_allocations=allocation_index;fail_at=0;gm_live_evaluation_destroy(measured);
    assert(gm_live_history_limits(value,1000,100000000,1)==0);
    LogFrame *frame=value->log->frames;assert(frame->validity_epoch!=value->validity_epoch);
    gm_live_budget_drain(value->budget);
    double before[37],after[37];capture_memory(before);
    allocation_index=0;fail_at=evaluation_allocations+1;
    assert(gm_live_history_pin(value,0,-1,1,-1)==1);fail_at=0;
    assert(value->pin.result==fixed&&frame->validity_epoch==value->validity_epoch);
    assert(gm_live_budget_drain(value->budget)[0]==0);capture_memory(after);assert(!memcmp(before,after,sizeof(before)));
    assert(gm_live_history_pin(value,0,-1,1,-1)==0);close_owner(value);empty_memory();
}
static void safe_rollback(void) {
    for(unsigned mode=0;mode<2;++mode) {
        GmLiveHistory *value=owner(0,0);Sample sample={.id=1};accept(value,0,0,0,&sample,1);
        uint64_t revision=value->revision,epoch=value->validity_epoch;
        value->revision=HISTORY_SAFE;
        uint64_t charge=capture_charge(value,0);
        value->maximum=charge;
        if(mode) {value->revision=revision;value->validity_epoch=UINT64_MAX;}
        gm_live_budget_drain(value->budget);
        double before[37],after[37];capture_memory(before);
        assert(gm_live_history_pin(value,0,-1,1,-1)==2&&!value->pin.result&&value->log->count==1);
        assert(!value->pin_missing&&gm_live_budget_drain(value->budget)[0]==0);
        capture_memory(after);assert(!memcmp(before,after,sizeof(before)));
        value->revision=revision;value->validity_epoch=epoch;
        assert(gm_live_history_pin(value,0,-1,1,-1)==0);
        close_owner(value);empty_memory();
    }
}
static void indexed_dependencies(void) {
    for(unsigned size=64;size<=4096;size*=64) {
        GmLiveHistory *value=owner(0,0);
        assert(gm_live_history_limits(value,100000,100000000,0)==0);
        Sample sample={.id=1,.flags=65,.interpolation=2};
        for(unsigned i=0;i<size;++i) {sample.x=i;sample.event=i;accept(value,i,i,1,&sample,1);}
        assert(gm_live_history_pin(value,size-1,-1,1,-1)==0&&value->pin.count==size);
        double before[29];memcpy(before,gm_live_history_observe(1),sizeof(before));
        for(unsigned i=0;i<100;++i) {
            const double *info=gm_live_history_pin_info(value);assert(info[0]&&!info[1]&&!info[2]);
            gm_live_history_info(value);GmLiveEvaluation *fixed=gm_live_history_pinned(value);assert(fixed);gm_live_evaluation_destroy(fixed);
        }
        const double *work=gm_live_history_observe(1);
        for(unsigned i=20;i<29;++i) assert(work[i]==before[i]);
        for(unsigned i=0;i<size;++i) {
            HistoryTransaction *transaction=history_control(value);assert(transaction);
            assert(history_evict(transaction,value)&&history_finish(transaction,1)==0);
        }
        work=gm_live_history_observe(0);
        assert(work[28]-before[28]==size&&work[27]-before[27]>size&&work[27]-before[27]<size*10);
        assert(value->pin_missing&&!value->log->count&&gm_live_history_pin_info(value)[2]);
        GmLiveEvaluation *fixed=gm_live_history_pinned(value);assert(row(fixed,0).position[0]==size-1);
        close_owner(value);gm_live_evaluation_destroy(fixed);empty_memory();
    }
}
static void unmatched_eviction(void) {
    GmLiveHistory *value=owner(1,0);Sample a={.id=1,.x=20};
    accept(value,0,20,0,&a,1);a.x=0;accept(value,1,0,0,&a,1);
    assert(gm_live_history_pin(value,0,-1,1,-1)==0&&value->pin.count==1);
    double before[29];memcpy(before,gm_live_history_observe(1),sizeof(before));
    HistoryTransaction *transaction=history_control(value);assert(transaction);
    assert(history_evict(transaction,value)&&history_finish(transaction,1)==0);
    assert(!value->pin_missing&&gm_live_history_observe(0)[28]==before[28]);
    assert(gm_live_history_observe(0)[27]-before[27]<10);
    assert(gm_live_history_pin_info(value)[2]);close_owner(value);empty_memory();
}

static void future_only_dependency(void) {
    GmLiveHistory *value=owner(1,1);Sample sample={.id=1,.event=0,.flags=65,.interpolation=2};
    accept(value,0,0,1,&sample,1);sample.x=10;sample.event=10;accept(value,1,10,1,&sample,1);
    uint64_t right=value->log->last_frame->info.sequence;
    accept(value,2,1,1,NULL,0);uint64_t chosen=value->log->last_frame->info.sequence;
    accept(value,3,20,1,NULL,0);
    assert(gm_live_history_limits(value,2,100000000,1)==0&&value->log->frames->info.sequence==right);
    assert(gm_live_history_pin(value,5,-1,1,20)==0&&value->pin.count==2);
    assert(value->pin.sequences[0]==chosen&&value->pin.sequences[1]==right);
    assert(!row(value->pin.result,0).interpolated&&!value->pin_missing);
    assert(gm_live_history_limits(value,1,100000000,1)==0&&value->log->frames->info.sequence==chosen&&value->pin_missing);
    close_owner(value);empty_memory();
}
int main(int argc,char **argv) {
    assert(argc==2);
    if (!strcmp(argv[1],"ownership")) ownership();
    else if (!strcmp(argv[1],"exact-budget")) exact_budget();
    else if (!strcmp(argv[1],"lifecycle")) lifecycle();
    else if (!strcmp(argv[1],"shared-budget")) shared_budget();
    else if (!strcmp(argv[1],"reservations")) reservations();
    else if (!strcmp(argv[1],"reference-exhaustion")) reference_exhaustion();
    else if (!strcmp(argv[1],"cache-rejection")) cache_rejection();
    else if (!strcmp(argv[1],"pin-allocation")) pin_allocation();
    else if (!strcmp(argv[1],"pin-dependencies")) pin_dependencies();
    else if (!strcmp(argv[1],"empty-states")) empty_states();
    else if (!strcmp(argv[1],"cache-transaction-failure")) cache_transaction_failure();
    else if (!strcmp(argv[1],"safe-rollback")) safe_rollback();
    else if (!strcmp(argv[1],"indexed-dependencies")) indexed_dependencies();
    else if (!strcmp(argv[1],"unmatched-eviction")) unmatched_eviction();
    else if (!strcmp(argv[1],"future-only-dependency")) future_only_dependency();
    else return 2;
    puts("ok"); return 0;
}
