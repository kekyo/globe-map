#include "elevation-acquisition.h"
#include "elevation-samples-internal.h"
/* Private access is reserved for identity/generation exhaustion fixtures.
   The acquisition state machine is exercised through its public functions. */
#include "../../native/elevation-acquisition.c"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation ledger[4096];
/* Linker wrappers update counters outside the compiler's allocator model. */
static volatile size_t live_bytes, peak_bytes;
static volatile unsigned attempts, refusals;
static volatile int fail_at = -1;
static unsigned accounting_checks;
void *__real_malloc(size_t);
void *__real_calloc(size_t, size_t);
void *__real_realloc(void *, size_t);
void __real_free(void *);
static void *remember(void *pointer, size_t bytes) {
    if (!pointer) return NULL;
    for (unsigned i = 0; i < 4096; ++i) if (!ledger[i].pointer) {
        ledger[i] = (Allocation){pointer, bytes}; live_bytes += bytes;
        if (live_bytes > peak_bytes) peak_bytes = live_bytes;
        return pointer;
    }
    assert(0); return NULL;
}
void *__wrap_malloc(size_t bytes) {
    if ((int)attempts++ == fail_at) { ++refusals; return NULL; }
    return remember(__real_malloc(bytes), bytes);
}
void *__wrap_calloc(size_t count, size_t bytes) {
    if ((int)attempts++ == fail_at) { ++refusals; return NULL; }
    assert(!count || bytes <= SIZE_MAX / count);
    return remember(__real_calloc(count, bytes), count * bytes);
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    for (unsigned i = 0; i < 4096; ++i) if (ledger[i].pointer == pointer) {
        live_bytes -= ledger[i].bytes; ledger[i] = (Allocation){0};
        __real_free(pointer); return;
    }
    assert(0);
}
void *__wrap_realloc(void *pointer, size_t bytes) {
    if ((int)attempts++ == fail_at) { ++refusals; return NULL; }
    if (!pointer) return remember(__real_realloc(NULL, bytes), bytes);
    unsigned index = 0; while (index < 4096 && ledger[index].pointer != pointer) ++index;
    assert(index < 4096); size_t previous = ledger[index].bytes;
    void *next = __real_realloc(pointer, bytes);
    if (!next && bytes) return NULL;
    live_bytes -= previous; ledger[index] = (Allocation){0};
    return remember(next, bytes);
}
static void accounted(void) {
    const double *e = gm_elevation_memory(), *g = gm_height_grid_memory();
    assert(e[6] + g[1] + g[2] == (double)live_bytes); ++accounting_checks;
}
static void empty(void) {
    accounted(); assert(!live_bytes);
    for (unsigned i = 0; i < 7; ++i) assert(gm_elevation_memory()[i] == 0);
    for (unsigned i = 0; i < 4; ++i) assert(gm_height_grid_memory()[i] == 0);
}
static void source_settings(GmElevationDemandSettings *settings) {
    memset(settings, 0, sizeof(*settings));
    settings->scheme = GM_EQUIRECTANGULAR; settings->location = GM_HEIGHT_NODES;
    settings->tile_size = 2; settings->minimum = settings->maximum = 2;
    settings->bounds[0] = -180; settings->bounds[1] = 90;
    settings->bounds[2] = 180; settings->bounds[3] = -90;
}
static GmRequestsTile tile(uint32_t x) {
    return (GmRequestsTile){2,x,1,0,{x * 45.0 - 180,45,(x + 1) * 45.0 - 180,0}};
}
static GmElevationSamples *samples(float value, int valid) {
    GmElevationSamples *result = gm_elevation_samples_build(2, 2); assert(result);
    for (unsigned i = 0; i < 4; ++i) gm_elevation_samples_put(result, i, value, valid);
    gm_elevation_samples_finish(result); accounted(); return result;
}
static uint32_t start_next(GmElevationAcquisition *owner) {
    const GmElevationAcquisitionCommand *command = gm_elevation_acquisition_command(owner);
    assert(command && command->operation == GM_ELEVATION_ACQUISITION_START);
    uint32_t id = command->id;
    assert(gm_elevation_acquisition_start(owner, id) == GM_ELEVATION_ACQUISITION_OK);
    accounted(); return id;
}
static void lifecycle(void) {
    GmElevationDemandSettings settings; source_settings(&settings);
    GmElevationAcquisition *owner = gm_elevation_acquisition_create(&settings);
    if (!owner) { fputs("A valid acquisition owner must reserve four slots and compose retained Samples into Tiles.\n", stderr); exit(1); }
    GmRequestsTile rows[5]; for (unsigned i = 0; i < 5; ++i) rows[i] = tile(i);
    assert(gm_elevation_acquisition_update_tiles(owner, rows, 5, 0) == GM_ELEVATION_ACQUISITION_OK);
    assert(gm_elevation_acquisition_info(owner)[0] == 5);
    assert(gm_elevation_acquisition_info(owner)[3] == 5);
    assert(gm_elevation_acquisition_pump(owner) == GM_ELEVATION_ACQUISITION_OK);
    assert(gm_elevation_acquisition_info(owner)[7] == 4);
    uint32_t ids[4]; for (unsigned i = 0; i < 4; ++i) ids[i] = start_next(owner);
    assert(gm_elevation_acquisition_info(owner)[8] == 4);
    assert(!gm_elevation_acquisition_command(owner));
    assert(gm_elevation_acquisition_retry(owner) == GM_ELEVATION_ACQUISITION_OK);
    for (unsigned i = 0; i < 4; ++i) {
        const GmElevationAcquisitionCommand *command = gm_elevation_acquisition_command(owner);
        assert(command && command->operation == GM_ELEVATION_ACQUISITION_ABORT && command->id == ids[i]);
        assert(gm_elevation_acquisition_ack(owner, command->operation, command->id) == GM_ELEVATION_ACQUISITION_OK);
    }
    assert(gm_elevation_acquisition_info(owner)[7] == 4);
    assert(gm_elevation_acquisition_pump(owner) >= 0);
    assert(!gm_elevation_acquisition_command(owner));
    assert(gm_elevation_acquisition_missing(owner, ids[1]) == GM_ELEVATION_ACQUISITION_DROP);
    assert(gm_elevation_acquisition_settle(owner, ids[0]) == GM_ELEVATION_ACQUISITION_OK);
    assert(gm_elevation_acquisition_info(owner)[7] == 3);
    assert(gm_elevation_acquisition_pump(owner) == GM_ELEVATION_ACQUISITION_OK);
    uint32_t fresh = start_next(owner); assert(fresh > ids[3]);
    assert(gm_elevation_acquisition_settle(owner, ids[0]) == GM_ELEVATION_ACQUISITION_UNCHANGED);
    assert(gm_elevation_acquisition_info(owner)[7] == 4);
    GmElevationSamples *raw = samples(42, 1);
    assert(gm_elevation_acquisition_success(owner, fresh, raw) == GM_ELEVATION_ACQUISITION_OK);
    assert(gm_elevation_samples_info(raw)[7] == 2);
    gm_elevation_samples_release(raw);
    assert(gm_elevation_acquisition_settle(owner, fresh) == GM_ELEVATION_ACQUISITION_OK);
    for (unsigned i = 1; i < 4; ++i) assert(gm_elevation_acquisition_settle(owner, ids[i]) == GM_ELEVATION_ACQUISITION_OK);
    assert(gm_elevation_acquisition_info(owner)[7] == 0);
    assert(gm_elevation_acquisition_info(owner)[4] == 1);
    double generation = -1;
    GmElevationTiles *tiles = gm_elevation_acquisition_create_tiles(owner, NULL, &generation); assert(tiles);
    assert(generation == gm_elevation_acquisition_info(owner)[11]);
    while (!gm_elevation_tiles_step(tiles, 3)) accounted();
    assert(gm_elevation_tiles_info(tiles)[6] == 1);
    assert(gm_elevation_tiles_info(tiles)[4] == 5);
    assert(gm_elevation_tiles_tile_info(tiles, 0)[10] == 4);
    gm_elevation_acquisition_destroy(owner); accounted();
    const GmElevationSamples *result = gm_elevation_tiles_samples(tiles, 0); assert(result);
    for (unsigned i = 0; i < 4; ++i) {
        assert(gm_elevation_samples_values(result)[i] == 42);
        assert(gm_elevation_samples_mask(result)[i] == 1);
    }
    gm_elevation_tiles_destroy(tiles); empty();
}
static void empty_error(void) {
    GmElevationDemandSettings settings; source_settings(&settings);
    GmElevationAcquisition *owner = gm_elevation_acquisition_create(&settings); assert(owner);
    GmRequestsTile row = tile(1);
    assert(gm_elevation_acquisition_update_tiles(owner, &row, 1, 0) == GM_ELEVATION_ACQUISITION_OK);
    assert(gm_elevation_acquisition_pump(owner) == GM_ELEVATION_ACQUISITION_OK);
    uint32_t id = start_next(owner);
    assert(gm_elevation_acquisition_failure(owner, id, 0) == GM_ELEVATION_ACQUISITION_OK);
    assert(gm_elevation_acquisition_info(owner)[10] == id);
    assert(gm_elevation_acquisition_info(owner)[6] == 1);
    assert(gm_elevation_acquisition_settle(owner, id) == GM_ELEVATION_ACQUISITION_OK);
    assert(gm_elevation_acquisition_update_tiles(owner, &row, 1, 0) >= 0);
    assert(gm_elevation_acquisition_info(owner)[10] == 0);
    assert(gm_elevation_acquisition_info(owner)[6] == 1);
    gm_elevation_acquisition_destroy(owner); empty();
}
static void error_flag(void) {
    GmElevationDemandSettings settings; source_settings(&settings);
    GmElevationAcquisition *owner = gm_elevation_acquisition_create(&settings); assert(owner);
    GmRequestsTile row = tile(1);
    assert(!gm_elevation_acquisition_update_tiles(owner, &row, 1, 0));
    assert(!gm_elevation_acquisition_pump(owner)); uint32_t id = start_next(owner);
    double before[16]; memcpy(before, gm_elevation_acquisition_info(owner), sizeof before);
    size_t bytes = live_bytes;
    assert(gm_elevation_acquisition_failure(owner, id, 2) == GM_ELEVATION_ACQUISITION_INVALID);
    assert(!memcmp(before, gm_elevation_acquisition_info(owner), sizeof before));
    assert(live_bytes == bytes);
    assert(gm_elevation_acquisition_failure(owner, id, 1) == GM_ELEVATION_ACQUISITION_OK);
    gm_elevation_acquisition_destroy(owner); empty();
}
/* Each fixture below describes externally observable state; it does not mirror
   the resource list or derive expected transitions from private implementation. */
static unsigned releases_acked, aborts_acked, fault_sites[5], maximum_unsettled;
static GmElevationAcquisition *new_owner(unsigned count, GmHeightLocation location) {
    GmElevationDemandSettings settings; source_settings(&settings); settings.location=location;
    GmElevationAcquisition *owner=gm_elevation_acquisition_create(&settings); assert(owner);
    GmRequestsTile rows[8]; assert(count<=8);
    for(unsigned i=0;i<count;++i)rows[i]=tile(i);
    assert(gm_elevation_acquisition_update_tiles(owner,rows,count,0)>=0); accounted(); return owner;
}
static void drain_controls(GmElevationAcquisition *owner) {
    const GmElevationAcquisitionCommand *pointer;
    while((pointer=gm_elevation_acquisition_command(owner))) {
        GmElevationAcquisitionCommand command; memcpy(&command,pointer,sizeof command);
        if(command.operation==GM_ELEVATION_ACQUISITION_START)break;
        assert(command.z==0 && command.x==0 && command.y==0 && command.reserved==0);
        for(unsigned i=0;i<4;++i)assert(command.bounds[i]==0);
        assert(!gm_elevation_acquisition_ack(owner,command.operation,command.id));
        if(command.operation==GM_ELEVATION_ACQUISITION_ABORT)++aborts_acked;
        else {assert(command.operation==GM_ELEVATION_ACQUISITION_ERROR_RELEASE);++releases_acked;}
        accounted();
    }
}
static uint32_t next_attempt(GmElevationAcquisition *owner) {
    drain_controls(owner);assert(gm_elevation_acquisition_pump(owner)>=0);
    unsigned unsettled=(unsigned)gm_elevation_acquisition_info(owner)[7];assert(unsettled<=4);
    if(unsettled>maximum_unsettled)maximum_unsettled=unsettled;
    return start_next(owner);
}
static int drive_tiles(GmElevationTiles *tiles,unsigned budget) {
    for(unsigned iteration=0;iteration<1000000;++iteration) {
        double previous[20];memcpy(previous,gm_elevation_tiles_info(tiles),sizeof previous);
        int status=gm_elevation_tiles_step(tiles,budget);accounted();
        const double *info=gm_elevation_tiles_info(tiles);
        assert(info[15]+info[16]-previous[15]-previous[16]<=budget);
        assert(info[13]-previous[13]<=1);
        if(status)return status;
        assert(info[5]>previous[5] || info[15]+info[16]>previous[15]+previous[16]);
    }
    assert(0);return -99;
}
static GmElevationTiles *complete_tiles(GmElevationAcquisition *owner,const GmElevationTiles *previous) {
    double generation=-1;GmElevationTiles *result=gm_elevation_acquisition_create_tiles(owner,previous,&generation);assert(result);
    assert(generation==gm_elevation_acquisition_info(owner)[11]);assert(drive_tiles(result,16384)==1);return result;
}
static void accepted(GmElevationAcquisition *owner,uint32_t id,GmElevationSamples *raw) {
    double work[11];memcpy(work,gm_elevation_observe(-1),sizeof work);
    assert(!gm_elevation_acquisition_success(owner,id,raw));
    const double *after=gm_elevation_observe(-1);
    for(unsigned i=0;i<5;++i)assert(after[i]==work[i]);
    assert(!gm_elevation_acquisition_settle(owner,id));accounted();
}
static void cancel_before_start(void) {
    GmElevationAcquisition *owner=new_owner(1,GM_HEIGHT_NODES);
    assert(!gm_elevation_acquisition_pump(owner));
    GmElevationAcquisitionCommand initial;memcpy(&initial,gm_elevation_acquisition_command(owner),sizeof initial);
    for(unsigned i=0;i<5;++i)assert(!memcmp(&initial,gm_elevation_acquisition_command(owner),sizeof initial));
    assert(gm_elevation_acquisition_ack(owner,GM_ELEVATION_ACQUISITION_START,initial.id)==GM_ELEVATION_ACQUISITION_INVALID);
    assert(!gm_elevation_acquisition_retry(owner));assert(gm_elevation_acquisition_info(owner)[7]==1);
    GmElevationSamples *stale=samples(99,1);
    double unchanged[16];memcpy(unchanged,gm_elevation_acquisition_info(owner),sizeof unchanged);
    assert(gm_elevation_acquisition_missing(owner,initial.id)==GM_ELEVATION_ACQUISITION_DROP);
    assert(gm_elevation_acquisition_success(owner,initial.id,stale)==GM_ELEVATION_ACQUISITION_DROP);
    assert(gm_elevation_acquisition_failure(owner,initial.id,1)==GM_ELEVATION_ACQUISITION_DROP);
    assert(!memcmp(unchanged,gm_elevation_acquisition_info(owner),sizeof unchanged));assert(stale->references==1);
    gm_elevation_samples_release(stale);
    drain_controls(owner);assert(gm_elevation_acquisition_start(owner,initial.id)==GM_ELEVATION_ACQUISITION_DROP);
    assert(gm_elevation_acquisition_info(owner)[7]==0);
    uint32_t id=next_attempt(owner);assert(id>initial.id);
    assert(gm_elevation_acquisition_start(owner,id)==GM_ELEVATION_ACQUISITION_UNCHANGED);
    /* Registration succeeded but queueMicrotask failed after START ack. */
    assert(!gm_elevation_acquisition_settle(owner,id));assert(gm_elevation_acquisition_info(owner)[3]==1);
    assert(gm_elevation_acquisition_info(owner)[7]==0);
    uint32_t retried=next_attempt(owner);assert(retried>id);
    GmElevationSamples *raw=samples(42,1);accepted(owner,retried,raw);gm_elevation_samples_release(raw);
    gm_elevation_acquisition_destroy(owner);empty();
}
static void late_abort(void) {
    GmElevationAcquisition *owner=new_owner(1,GM_HEIGHT_NODES);uint32_t id=next_attempt(owner);
    assert(!gm_elevation_acquisition_update_tiles(owner,NULL,0,0));
    assert(gm_elevation_acquisition_info(owner)[0]==0 && gm_elevation_acquisition_info(owner)[3]==0);
    assert(gm_elevation_acquisition_info(owner)[7]==1 && gm_elevation_acquisition_info(owner)[8]==1);
    drain_controls(owner);double before[16];memcpy(before,gm_elevation_acquisition_info(owner),sizeof before);
    GmElevationSamples *raw=samples(99,1);uint32_t refs=raw->references;
    assert(gm_elevation_acquisition_success(owner,id,raw)==GM_ELEVATION_ACQUISITION_DROP);
    assert(gm_elevation_acquisition_failure(owner,id,1)==GM_ELEVATION_ACQUISITION_DROP);
    assert(gm_elevation_acquisition_missing(owner,id)==GM_ELEVATION_ACQUISITION_DROP);
    assert(!memcmp(before,gm_elevation_acquisition_info(owner),sizeof before));assert(raw->references==refs);
    assert(!gm_elevation_acquisition_settle(owner,id));assert(gm_elevation_acquisition_info(owner)[7]==0);
    assert(gm_elevation_acquisition_settle(owner,id)==GM_ELEVATION_ACQUISITION_UNCHANGED);
    gm_elevation_samples_release(raw);gm_elevation_acquisition_destroy(owner);empty();
}
static void aba(void) {
    GmElevationAcquisition *owner=new_owner(1,GM_HEIGHT_NODES);uint32_t old=next_attempt(owner);
    GmRequestsTile b=tile(1), a=tile(0);
    assert(!gm_elevation_acquisition_update_tiles(owner,&b,1,0));drain_controls(owner);
    assert(!gm_elevation_acquisition_update_tiles(owner,&a,1,0));uint32_t fresh=next_attempt(owner);assert(fresh>old);
    GmElevationSamples *stale=samples(10,1),*current=samples(20,1);
    assert(gm_elevation_acquisition_success(owner,old,stale)==GM_ELEVATION_ACQUISITION_DROP);
    assert(gm_elevation_acquisition_failure(owner,old,1)==GM_ELEVATION_ACQUISITION_DROP);
    accepted(owner,fresh,current);assert(!gm_elevation_acquisition_settle(owner,old));
    GmElevationTiles *tiles=complete_tiles(owner,NULL);assert(gm_elevation_tiles_samples(tiles,0)==current);
    assert(gm_elevation_samples_values(gm_elevation_tiles_samples(tiles,0))[0]==20);
    assert(stale->references==1 && gm_elevation_acquisition_info(owner)[10]==0);
    gm_elevation_samples_release(stale);gm_elevation_samples_release(current);gm_elevation_acquisition_destroy(owner);
    gm_elevation_tiles_destroy(tiles);empty();
}
static void retry_retains(void) {
    GmElevationAcquisition *owner=new_owner(1,GM_HEIGHT_NODES);GmElevationSamples *first=samples(10,1),*second=samples(20,1);
    accepted(owner,next_attempt(owner),first);GmElevationTiles *old=complete_tiles(owner,NULL);
    assert(!gm_elevation_acquisition_retry(owner));assert(gm_elevation_acquisition_info(owner)[3]==1 && gm_elevation_acquisition_info(owner)[4]==1);
    uint32_t id=next_attempt(owner);double generation=gm_elevation_acquisition_info(owner)[11];
    assert(!gm_elevation_acquisition_failure(owner,id,1));assert(!gm_elevation_acquisition_settle(owner,id));
    assert(gm_elevation_acquisition_info(owner)[4]==1 && gm_elevation_acquisition_info(owner)[6]==1);
    assert(gm_elevation_acquisition_info(owner)[11]==generation);
    assert(gm_elevation_acquisition_pump(owner)==GM_ELEVATION_ACQUISITION_UNCHANGED);
    assert(!gm_elevation_acquisition_retry(owner));assert(gm_elevation_acquisition_info(owner)[10]==0);drain_controls(owner);
    accepted(owner,next_attempt(owner),second);GmElevationTiles *next=complete_tiles(owner,old);
    gm_elevation_samples_release(first);gm_elevation_samples_release(second);gm_elevation_acquisition_destroy(owner);
    assert(gm_elevation_samples_values(gm_elevation_tiles_samples(old,0))[0]==10);
    assert(gm_elevation_samples_values(gm_elevation_tiles_samples(next,0))[0]==20);
    gm_elevation_tiles_destroy(next);gm_elevation_tiles_destroy(old);empty();
}
static void missing(void) {
    GmElevationAcquisition *owner=new_owner(1,GM_HEIGHT_NODES);
    GmElevationSamples *valid=samples(10,1),*none=samples(123,0),*latest=samples(30,1);
    accepted(owner,next_attempt(owner),valid);
    for(unsigned http=0;http<2;++http) {
        assert(!gm_elevation_acquisition_retry(owner));uint32_t id=next_attempt(owner);
        assert(!gm_elevation_acquisition_missing(owner,id));
        assert(gm_elevation_acquisition_missing(owner,id)==GM_ELEVATION_ACQUISITION_UNCHANGED);
        assert(!gm_elevation_acquisition_settle(owner,id));
        assert(gm_elevation_acquisition_info(owner)[4]==1 && gm_elevation_acquisition_info(owner)[5]==1);
        GmElevationTiles *tiles=complete_tiles(owner,NULL);assert(gm_elevation_tiles_samples(tiles,0)==valid);gm_elevation_tiles_destroy(tiles);
    }
    assert(!gm_elevation_acquisition_retry(owner));accepted(owner,next_attempt(owner),none);
    assert(gm_elevation_acquisition_info(owner)[4]==0 && gm_elevation_acquisition_info(owner)[5]==1);
    assert(valid->references==1);GmElevationTiles *missing_set=complete_tiles(owner,NULL);
    assert(gm_elevation_tiles_samples(missing_set,0)==none && gm_elevation_tiles_info(missing_set)[11]==0);
    assert(!gm_elevation_acquisition_retry(owner));accepted(owner,next_attempt(owner),latest);
    GmElevationTiles *next=complete_tiles(owner,missing_set);assert(gm_elevation_tiles_samples(next,0)==latest);
    gm_elevation_tiles_destroy(missing_set);gm_elevation_tiles_destroy(next);
    gm_elevation_acquisition_destroy(owner);gm_elevation_samples_release(valid);gm_elevation_samples_release(none);gm_elevation_samples_release(latest);empty();
}
static void errors(void) {
    GmElevationAcquisition *owner=new_owner(3,GM_HEIGHT_NODES);assert(!gm_elevation_acquisition_pump(owner));
    uint32_t a=start_next(owner),b=start_next(owner),c=start_next(owner);
    assert(!gm_elevation_acquisition_failure(owner,a,1));assert(!gm_elevation_acquisition_failure(owner,b,1));
    GmElevationSamples *raw=samples(42,1);accepted(owner,c,raw);
    assert(gm_elevation_acquisition_info(owner)[10]==b);
    assert(!gm_elevation_acquisition_settle(owner,a));assert(!gm_elevation_acquisition_settle(owner,b));
    GmRequestsTile rows[3]={tile(0),tile(1),tile(2)};
    assert(!gm_elevation_acquisition_update_tiles(owner,rows,3,0));assert(gm_elevation_acquisition_info(owner)[10]==a);
    assert(gm_elevation_acquisition_ack(owner,GM_ELEVATION_ACQUISITION_ERROR_RELEASE,b)==GM_ELEVATION_ACQUISITION_INVALID);
    assert(!gm_elevation_acquisition_update_tiles(owner,rows+1,2,0));assert(gm_elevation_acquisition_info(owner)[10]==b);
    const GmElevationAcquisitionCommand *cmd=gm_elevation_acquisition_command(owner);assert(cmd && cmd->operation==GM_ELEVATION_ACQUISITION_ERROR_RELEASE && cmd->id==a);
    /* Leave old errors unacknowledged across further record and attempt reuse. */
    assert(!gm_elevation_acquisition_retry(owner));assert(gm_elevation_acquisition_info(owner)[10]==0);
    assert(!gm_elevation_acquisition_pump(owner));
    cmd=gm_elevation_acquisition_command(owner);assert(cmd->operation==GM_ELEVATION_ACQUISITION_ERROR_RELEASE && cmd->id==a);
    unsigned before=releases_acked;drain_controls(owner);assert(releases_acked==before+2);
    uint32_t fresh=start_next(owner),other=start_next(owner);assert(fresh>c && other>fresh);
    assert(!gm_elevation_acquisition_failure(owner,fresh,1));assert(!gm_elevation_acquisition_retry(owner));
    cmd=gm_elevation_acquisition_command(owner);assert(cmd && cmd->operation==GM_ELEVATION_ACQUISITION_ABORT);
    drain_controls(owner);assert(gm_elevation_acquisition_info(owner)[7]==2);
    assert(!gm_elevation_acquisition_settle(owner,fresh));assert(!gm_elevation_acquisition_settle(owner,other));
    assert(gm_elevation_acquisition_ack(owner,GM_ELEVATION_ACQUISITION_ERROR_RELEASE,a)==GM_ELEVATION_ACQUISITION_UNCHANGED);
    gm_elevation_samples_release(raw);gm_elevation_acquisition_destroy(owner);empty();
}
static void retired_errors(void) {
    GmElevationDemandSettings settings;source_settings(&settings);settings.minimum=settings.maximum=8;
    GmElevationAcquisition *owner=gm_elevation_acquisition_create(&settings);assert(owner);
    GmRequestsTile rows[64];for(unsigned i=0;i<64;++i)rows[i]=(GmRequestsTile){8,i,128,0,{-180,90,180,-90}};
    assert(!gm_elevation_acquisition_update_tiles(owner,rows,64,0));uint32_t retired[64];
    for(unsigned batch=0;batch<16;++batch) {
        assert(!gm_elevation_acquisition_pump(owner));
        for(unsigned i=0;i<4;++i) {
            uint32_t id=start_next(owner);retired[4*batch+i]=id;
            assert(!gm_elevation_acquisition_failure(owner,id,1));assert(!gm_elevation_acquisition_settle(owner,id));
        }
    }
    assert(gm_elevation_acquisition_info(owner)[6]==64 && gm_elevation_acquisition_info(owner)[13]==64);
    for(unsigned i=0;i<64;++i)rows[i].x+=256;
    assert(!gm_elevation_acquisition_update_tiles(owner,rows,64,0));
    double before[16];memcpy(before,gm_elevation_acquisition_info(owner),sizeof before);size_t bytes=live_bytes;
    fail_at=(int)attempts+2;assert(gm_elevation_acquisition_pump(owner)==GM_ELEVATION_ACQUISITION_ALLOCATION);fail_at=-1;
    assert(!memcmp(before,gm_elevation_acquisition_info(owner),sizeof before) && live_bytes==bytes);accounted();
    assert(!gm_elevation_acquisition_pump(owner));
    assert(gm_elevation_acquisition_info(owner)[0]==64 && gm_elevation_acquisition_info(owner)[13]==68);
    assert(gm_elevation_acquisition_info(owner)[14]==(double)live_bytes);
    /* All record slots have been reused, but each retired Error keeps its ID
       until release acknowledgement; the new START commands remain queued. */
    for(unsigned i=0;i<64;++i) {
        const GmElevationAcquisitionCommand *cmd=gm_elevation_acquisition_command(owner);
        assert(cmd && cmd->operation==GM_ELEVATION_ACQUISITION_ERROR_RELEASE && cmd->id==retired[i]);
        assert(!gm_elevation_acquisition_ack(owner,cmd->operation,cmd->id));++releases_acked;accounted();
    }
    assert(gm_elevation_acquisition_info(owner)[13]==4);
    assert(gm_elevation_acquisition_info(owner)[14]==(double)live_bytes);
    uint32_t started[4];for(unsigned i=0;i<4;++i){started[i]=start_next(owner);assert(started[i]>retired[63]);}
    assert(!gm_elevation_acquisition_update_tiles(owner,NULL,0,0));drain_controls(owner);
    for(unsigned i=0;i<4;++i)assert(!gm_elevation_acquisition_settle(owner,started[i]));
    assert(gm_elevation_acquisition_info(owner)[13]==0);
    assert(gm_elevation_acquisition_info(owner)[14]==(double)live_bytes);
    gm_elevation_acquisition_destroy(owner);empty();
}
static void requests_test(void) {
    GmRequests *requests=gm_requests_create();assert(requests);uint32_t display=gm_requests_add(requests);assert(display);
    GmCamera *view=gm_camera_create(138.7274,35.3606,4000,0,0,800,600,45);assert(view);
    GmTerrain *ground=gm_terrain_create();assert(ground);
    const uint32_t record[4]={1,0,0,0};const double world[4]={-180,90,180,-90};
    assert(gm_terrain_replace_set(ground,record,world,1,0,-12000,10000));
    GmRequestsInput *input=gm_requests_reserve(requests,sizeof(*input));assert(input);*input=(GmRequestsInput){display,1,2,0,0};
    for(unsigned scheme=0;scheme<2;++scheme) {
        GmElevationDemandSettings settings;source_settings(&settings);settings.scheme=(GmTilingScheme)scheme;settings.minimum=0;settings.maximum=14;
        GmElevationAcquisition *owner=gm_elevation_acquisition_create(&settings);assert(owner);
        assert(!gm_requests_select(requests,view,settings.scheme,256,0,14,1,1,1,ground,NULL,1));
        const double *slot=gm_requests_slot_info(requests,display);uint32_t count=(uint32_t)slot[0];assert(count && count<=256);
        GmRequestsTile saved[256];memcpy(saved,gm_requests_tiles(requests,display),count*sizeof(*saved));
        GmElevationDemand expected;assert(!gm_elevation_demand_prepare(&settings,saved,count,slot[2]!=0,&expected));
        double statistics[8],memory[4];memcpy(statistics,gm_requests_observe(1),sizeof statistics);memcpy(memory,gm_requests_memory(),sizeof memory);
        unsigned allocations=attempts;
        assert(!gm_elevation_acquisition_update_requests(owner,requests,display));assert(attempts==allocations);
        assert(!memcmp(saved,gm_requests_tiles(requests,display),count*sizeof(*saved)));
        assert(!memcmp(statistics,gm_requests_observe(1),sizeof statistics) && !memcmp(memory,gm_requests_memory(),sizeof memory));
        assert(gm_elevation_acquisition_info(owner)[0]==expected.count && gm_elevation_acquisition_info(owner)[2]==expected.limited);
        double generation=-1;GmElevationTiles *tiles=gm_elevation_acquisition_create_tiles(owner,NULL,&generation);assert(tiles);
        while(gm_elevation_tiles_step(tiles,1)==0) {}
        assert(gm_elevation_tiles_info(tiles)[4]==expected.count);
        for(unsigned i=0;i<expected.count;++i) {
            const double *row=gm_elevation_tiles_tile_info(tiles,i);
            assert(row[0]==expected.tiles[i].z && row[1]==expected.tiles[i].x && row[2]==expected.tiles[i].y);
            for(unsigned k=0;k<4;++k)assert(row[4+k]==expected.tiles[i].bounds[k]);
        }
        gm_elevation_tiles_destroy(tiles);
        double before[16];memcpy(before,gm_elevation_acquisition_info(owner),sizeof before);
        assert(gm_elevation_acquisition_update_requests(owner,requests,display+1)==GM_ELEVATION_ACQUISITION_INVALID);
        assert(!memcmp(before,gm_elevation_acquisition_info(owner),sizeof before));
        gm_requests_clear(requests);assert(!gm_elevation_acquisition_update_requests(owner,requests,display));
        assert(gm_elevation_acquisition_info(owner)[0]==0);gm_elevation_acquisition_destroy(owner);
    }
    gm_requests_observe(0);gm_requests_destroy(requests);gm_camera_destroy(view);gm_terrain_destroy(ground);
    for(unsigned i=0;i<4;++i)assert(gm_requests_memory()[i]==0);
    empty();
}
static void order(void) {
    GmElevationAcquisition *owner=new_owner(3,GM_HEIGHT_NODES);double generation=gm_elevation_acquisition_info(owner)[11];
    GmRequestsTile reordered[3]={tile(2),tile(0),tile(1)};
    assert(gm_elevation_acquisition_update_tiles(owner,reordered,3,0)==GM_ELEVATION_ACQUISITION_UNCHANGED);
    assert(gm_elevation_acquisition_info(owner)[11]==generation);
    GmRequestsTile next[3]={tile(3),tile(2),tile(0)};assert(!gm_elevation_acquisition_update_tiles(owner,next,3,0));
    assert(!gm_elevation_acquisition_pump(owner));const unsigned expected[]={0,2,3};
    for(unsigned i=0;i<3;++i){const GmElevationAcquisitionCommand *cmd=gm_elevation_acquisition_command(owner);assert(cmd && cmd->x==expected[i]);start_next(owner);}
    gm_elevation_acquisition_destroy(owner);empty();
    GmElevationDemandSettings settings;source_settings(&settings);settings.minimum=0;settings.maximum=3;
    owner=gm_elevation_acquisition_create(&settings);assert(owner);
    GmRequestsTile mixed[2]={{3,7,3,0,{-180,90,180,-90}},{1,3,1,0,{-180,90,180,-90}}};
    assert(!gm_elevation_acquisition_update_tiles(owner,mixed,2,0));assert(!gm_elevation_acquisition_pump(owner));
    const uint32_t xyz[4][3]={{0,0,0},{0,1,0},{1,3,1},{2,3,1}};
    for(unsigned i=0;i<4;++i){const GmElevationAcquisitionCommand *cmd=gm_elevation_acquisition_command(owner);assert(cmd && cmd->z==xyz[i][0] && cmd->x==xyz[i][1] && cmd->y==xyz[i][2]);start_next(owner);}
    gm_elevation_acquisition_destroy(owner);empty();
}
static void generation_test(void) {
    GmElevationAcquisition *owner=new_owner(1,GM_HEIGHT_NODES);GmElevationSamples *raw=samples(10,1);
    assert(gm_elevation_acquisition_info(owner)[11]==1);
    accepted(owner,next_attempt(owner),raw);double initial=gm_elevation_acquisition_info(owner)[11];assert(initial==2);
    GmElevationTiles *old=complete_tiles(owner,NULL);double pending_generation=-1;
    GmElevationTiles *pending=gm_elevation_acquisition_create_tiles(owner,old,&pending_generation);assert(pending && pending_generation==initial);
    GmRequestsTile row=tile(0);assert(!gm_elevation_acquisition_update_tiles(owner,&row,1,1));
    assert(gm_elevation_acquisition_info(owner)[11]==initial && gm_elevation_acquisition_info(owner)[2]==1);
    assert(gm_elevation_acquisition_update_tiles(owner,&row,1,1)==GM_ELEVATION_ACQUISITION_UNCHANGED);
    assert(drive_tiles(pending,1)==1);assert(!gm_elevation_acquisition_retry(owner));
    uint32_t id=next_attempt(owner);double changed=gm_elevation_acquisition_info(owner)[11];assert(changed==initial+1);
    assert(!gm_elevation_acquisition_failure(owner,id,1));assert(gm_elevation_acquisition_info(owner)[11]==changed);
    assert(!gm_elevation_acquisition_settle(owner,id));assert(!gm_elevation_acquisition_retry(owner));drain_controls(owner);
    id=next_attempt(owner);assert(!gm_elevation_acquisition_missing(owner,id));assert(gm_elevation_acquisition_info(owner)[11]==changed+2);
    assert(!gm_elevation_acquisition_settle(owner,id));
    gm_elevation_acquisition_destroy(owner);gm_elevation_samples_release(raw);
    assert(gm_elevation_samples_values(gm_elevation_tiles_samples(old,0))[0]==10);
    assert(gm_elevation_samples_values(gm_elevation_tiles_samples(pending,0))[0]==10);
    gm_elevation_tiles_destroy(old);gm_elevation_tiles_destroy(pending);empty();
}
static void tiles_test(void) {
    for(unsigned location=0;location<2;++location) {
        GmElevationDemandSettings settings;source_settings(&settings);settings.minimum=0;settings.maximum=1;settings.location=(GmHeightLocation)location;
        GmElevationAcquisition *owner=gm_elevation_acquisition_create(&settings);assert(owner);
        GmRequestsTile selected[2]={{1,1,0,0,{-90,90,0,0}},{1,2,0,0,{0,90,90,0}}};
        assert(!gm_elevation_acquisition_update_tiles(owner,selected,2,0));
        GmElevationSamples *raw=samples(10,1);assert(!gm_elevation_acquisition_pump(owner));
        for(unsigned i=0;i<4;++i)accepted(owner,start_next(owner),raw);
        GmElevationTiles *first=complete_tiles(owner,NULL);assert(gm_elevation_tiles_info(first)[4]==4);
        assert(gm_elevation_tiles_tile_info(first,1)[3]==0 && gm_elevation_tiles_tile_info(first,3)[3]==2);
        GmElevationTiles *reused=complete_tiles(owner,first);assert(gm_elevation_tiles_info(reused)[12]==4);
        assert(gm_elevation_tiles_info(reused)[13]==0 && gm_elevation_tiles_info(reused)[15]==0 && gm_elevation_tiles_info(reused)[16]==0);
        gm_elevation_acquisition_destroy(owner);gm_elevation_samples_release(raw);gm_elevation_tiles_destroy(first);
        const GmElevationSamples *value=gm_elevation_tiles_samples(reused,1);assert(value);
        unsigned count=location?36:4;assert(gm_elevation_samples_info(value)[2]==count);
        for(unsigned i=0;i<count;++i){assert(gm_elevation_samples_values(value)[i]==10);assert(gm_elevation_samples_mask(value)[i]==1);}
        gm_elevation_tiles_destroy(reused);empty();
    }
}
static void invalid_test(void) {
    assert(!gm_elevation_acquisition_create(NULL));gm_elevation_acquisition_destroy(NULL);
    assert(!gm_elevation_acquisition_info(NULL) && !gm_elevation_acquisition_command(NULL));
    assert(gm_elevation_acquisition_pump(NULL)==GM_ELEVATION_ACQUISITION_INVALID);
    assert(gm_elevation_acquisition_retry(NULL)==GM_ELEVATION_ACQUISITION_INVALID);
    double generation=-99;assert(!gm_elevation_acquisition_create_tiles(NULL,NULL,&generation) && generation==-99);
    GmElevationAcquisition *owner=new_owner(1,GM_HEIGHT_NODES);assert(!gm_elevation_acquisition_pump(owner));
    uint32_t id=gm_elevation_acquisition_command(owner)->id;
    GmElevationSamples *raw=samples(-0.0f,1),*unfinished=gm_elevation_samples_build(2,2),*wrong=gm_elevation_samples_build(1,1);assert(unfinished && wrong);
    gm_elevation_samples_put(wrong,0,42,1);gm_elevation_samples_finish(wrong);
    double before[16];memcpy(before,gm_elevation_acquisition_info(owner),sizeof before);
    assert(gm_elevation_acquisition_success(owner,id,raw)==GM_ELEVATION_ACQUISITION_INVALID);
    assert(!memcmp(before,gm_elevation_acquisition_info(owner),sizeof before));
    assert(!gm_elevation_acquisition_start(owner,id));memcpy(before,gm_elevation_acquisition_info(owner),sizeof before);
    assert(gm_elevation_acquisition_success(owner,id,NULL)==GM_ELEVATION_ACQUISITION_INVALID);
    assert(gm_elevation_acquisition_success(owner,id,unfinished)==GM_ELEVATION_ACQUISITION_INVALID);
    assert(gm_elevation_acquisition_success(owner,id,wrong)==GM_ELEVATION_ACQUISITION_INVALID);
    assert(gm_elevation_acquisition_missing(owner,0)==GM_ELEVATION_ACQUISITION_INVALID);
    assert(gm_elevation_acquisition_failure(owner,id+1,1)==GM_ELEVATION_ACQUISITION_INVALID);
    assert(gm_elevation_acquisition_ack(owner,9,id)==GM_ELEVATION_ACQUISITION_INVALID);
    assert(!memcmp(before,gm_elevation_acquisition_info(owner),sizeof before));
    assert(!gm_elevation_acquisition_success(owner,id,raw));unsigned refs=raw->references;
    assert(gm_elevation_acquisition_success(owner,id,raw)==GM_ELEVATION_ACQUISITION_UNCHANGED && raw->references==refs);
    assert(gm_elevation_acquisition_missing(owner,id)==GM_ELEVATION_ACQUISITION_INVALID);
    assert(gm_elevation_acquisition_failure(owner,id,1)==GM_ELEVATION_ACQUISITION_INVALID);
    assert(!gm_elevation_acquisition_settle(owner,id));assert(gm_elevation_acquisition_success(owner,id,raw)==GM_ELEVATION_ACQUISITION_DROP);
    generation=-99;assert(!gm_elevation_acquisition_create_tiles(owner,NULL,NULL));assert(generation==-99);
    GmElevationTiles *tiles=complete_tiles(owner,NULL);assert(signbit(gm_elevation_samples_values(gm_elevation_tiles_samples(tiles,0))[0]));
    gm_elevation_tiles_destroy(tiles);gm_elevation_samples_release(raw);gm_elevation_samples_release(unfinished);gm_elevation_samples_release(wrong);gm_elevation_acquisition_destroy(owner);empty();
}
static void limits(void) {
    GmElevationDemandSettings settings;source_settings(&settings);settings.minimum=settings.maximum=8;
    GmElevationAcquisition *owner=gm_elevation_acquisition_create(&settings);assert(owner);
    GmRequestsTile rows[65];for(unsigned i=0;i<65;++i)rows[i]=(GmRequestsTile){8,i,128,0,{-180,90,180,-90}};
    assert(!gm_elevation_acquisition_update_tiles(owner,rows,65,0));assert(gm_elevation_acquisition_info(owner)[0]==64 && gm_elevation_acquisition_info(owner)[2]==1);
    assert(!gm_elevation_acquisition_pump(owner));uint32_t ids[4];for(unsigned i=0;i<4;++i)ids[i]=start_next(owner);
    for(unsigned i=0;i<64;++i)rows[i].x+=256;
    assert(!gm_elevation_acquisition_update_tiles(owner,rows,64,0));assert(gm_elevation_acquisition_info(owner)[0]==64 && gm_elevation_acquisition_info(owner)[7]==4);
    drain_controls(owner);assert(gm_elevation_acquisition_pump(owner)==GM_ELEVATION_ACQUISITION_UNCHANGED);
    for(unsigned i=0;i<4;++i)assert(!gm_elevation_acquisition_settle(owner,ids[i]));
    gm_elevation_acquisition_destroy(owner);empty();
    source_settings(&settings);settings.tile_size=1024;settings.location=GM_HEIGHT_CELL_CENTERS;
    owner=gm_elevation_acquisition_create(&settings);assert(owner);GmRequestsTile large[5];for(unsigned i=0;i<5;++i)large[i]=tile(i);
    assert(!gm_elevation_acquisition_update_tiles(owner,large,5,0));assert(gm_elevation_acquisition_info(owner)[0]==4 && gm_elevation_acquisition_info(owner)[1]==4);
    GmElevationSamples *raw=gm_elevation_samples_build(1024,1024);assert(raw);
    for(unsigned i=0;i<1048576;++i)gm_elevation_samples_put(raw,i,42,1);
    gm_elevation_samples_finish(raw);
    accepted(owner,next_attempt(owner),raw);GmElevationTiles *tiles=complete_tiles(owner,NULL);
    assert(gm_elevation_tiles_info(tiles)[17]==4.0*1028*1028*5);
    const GmElevationSamples *value=gm_elevation_tiles_samples(tiles,0);assert(gm_elevation_samples_info(value)[2]==1056784);
    assert(gm_elevation_samples_values(value)[2*1028+2]==42);
    gm_elevation_acquisition_destroy(owner);gm_elevation_samples_release(raw);gm_elevation_tiles_destroy(tiles);empty();
}
static int fault_operation(unsigned path,GmElevationAcquisition *owner,const GmElevationTiles *previous) {
    if(path==0){GmElevationDemandSettings settings;source_settings(&settings);GmElevationAcquisition *created=gm_elevation_acquisition_create(&settings);if(!created)return 0;gm_elevation_acquisition_destroy(created);return 1;}
    if(path==1)return gm_elevation_acquisition_pump(owner)==GM_ELEVATION_ACQUISITION_OK;
    double generation=-77;GmElevationTiles *candidate=gm_elevation_acquisition_create_tiles(owner,path==3?previous:NULL,&generation);
    if(!candidate){assert(generation==-77);return 0;}
    int status=drive_tiles(candidate,5);gm_elevation_tiles_destroy(candidate);return status==1;
}
static unsigned fault_run(unsigned path,int ordinal) {
    GmElevationAcquisition *owner=new_owner(path<2?4:2,path==4?GM_HEIGHT_NODES:GM_HEIGHT_CELL_CENTERS);
    GmElevationSamples *raw=samples(42,1);GmElevationTiles *previous=NULL;
    if(path>=2){assert(!gm_elevation_acquisition_pump(owner));for(unsigned i=0;i<2;++i)accepted(owner,start_next(owner),raw);}
    if(path==3)previous=complete_tiles(owner,NULL);
    double before[16];memcpy(before,gm_elevation_acquisition_info(owner),sizeof before);
    unsigned references=raw->references,base_attempts=attempts,base_refusals=refusals;size_t bytes=live_bytes;
    if(ordinal>=0)fail_at=(int)attempts+ordinal;
    int result=fault_operation(path,owner,previous);fail_at=-1;
    unsigned used=attempts-base_attempts;
    if(ordinal>=0){
        assert(!result && refusals==base_refusals+1);assert(live_bytes==bytes && raw->references==references);
        assert(!memcmp(before,gm_elevation_acquisition_info(owner),sizeof before));
        if(previous)assert(gm_elevation_samples_values(gm_elevation_tiles_samples(previous,0))[14]==42);
        assert(fault_operation(path,owner,previous));++fault_sites[path];
    } else assert(result);
    gm_elevation_tiles_destroy(previous);gm_elevation_acquisition_destroy(owner);gm_elevation_samples_release(raw);empty();return used;
}
static void allocation(void) {
    for(unsigned path=0;path<5;++path){unsigned count=fault_run(path,-1);assert(count>0);for(unsigned i=0;i<count;++i)fault_run(path,(int)i);}
    unsigned sum=0;for(unsigned i=0;i<5;++i)sum+=fault_sites[i];assert(sum==refusals);
}
static void saturation(void) {
    GmElevationAcquisition *owner=new_owner(1,GM_HEIGHT_NODES);uint32_t id=next_attempt(owner);GmElevationSamples *raw=samples(42,1);
    double before[16];memcpy(before,gm_elevation_acquisition_info(owner),sizeof before);size_t bytes=live_bytes;
    unsigned refs=raw->references;raw->references=UINT32_MAX;raw->info[7]=UINT32_MAX;
    assert(gm_elevation_acquisition_success(owner,id,raw)==GM_ELEVATION_ACQUISITION_CAPACITY);
    assert(!memcmp(before,gm_elevation_acquisition_info(owner),sizeof before) && live_bytes==bytes);
    raw->references=refs;raw->info[7]=refs;accepted(owner,id,raw);
    refs=raw->references;bytes=live_bytes;raw->references=UINT32_MAX;raw->info[7]=UINT32_MAX;double generation=-12;
    assert(!gm_elevation_acquisition_create_tiles(owner,NULL,&generation) && generation==-12 && live_bytes==bytes);
    raw->references=refs;raw->info[7]=refs;
    gm_elevation_acquisition_destroy(owner);gm_elevation_samples_release(raw);empty();
    owner=new_owner(2,GM_HEIGHT_NODES);raw=samples(42,1);
    accepted(owner,next_attempt(owner),raw);accepted(owner,start_next(owner),raw);
    GmElevationTiles *old=complete_tiles(owner,NULL);double old_info[20];memcpy(old_info,gm_elevation_tiles_info(old),sizeof old_info);
    memcpy(before,gm_elevation_acquisition_info(owner),sizeof before);bytes=live_bytes;refs=raw->references;
    raw->references=UINT32_MAX-1;raw->info[7]=UINT32_MAX-1;generation=-13;
    /* The first input retain succeeds and the second fails. Rollback must
       undo that first retain while preserving the accepted snapshot. */
    assert(!gm_elevation_acquisition_create_tiles(owner,old,&generation));
    assert(generation==-13 && raw->references==UINT32_MAX-1 && raw->info[7]==UINT32_MAX-1);
    assert(live_bytes==bytes && !memcmp(before,gm_elevation_acquisition_info(owner),sizeof before));
    assert(!memcmp(old_info,gm_elevation_tiles_info(old),sizeof old_info));
    for(unsigned i=0;i<2;++i)assert(gm_elevation_samples_values(gm_elevation_tiles_samples(old,i))[0]==42);
    raw->references=refs;raw->info[7]=refs;accounted();
    GmElevationTiles *retried=complete_tiles(owner,old);gm_elevation_tiles_destroy(retried);gm_elevation_tiles_destroy(old);
    gm_elevation_acquisition_destroy(owner);gm_elevation_samples_release(raw);empty();
    owner=new_owner(4,GM_HEIGHT_NODES);owner->last_id=UINT32_MAX-2;memcpy(before,gm_elevation_acquisition_info(owner),sizeof before);bytes=live_bytes;
    assert(gm_elevation_acquisition_pump(owner)==GM_ELEVATION_ACQUISITION_CAPACITY);assert(!memcmp(before,gm_elevation_acquisition_info(owner),sizeof before) && live_bytes==bytes);
    owner->last_id=0;assert(!gm_elevation_acquisition_pump(owner));id=start_next(owner);raw=samples(42,1);
    owner->generation=9007199254740991.0;memcpy(before,gm_elevation_acquisition_info(owner),sizeof before);bytes=live_bytes;
    assert(gm_elevation_acquisition_retry(owner)==GM_ELEVATION_ACQUISITION_CAPACITY);
    assert(gm_elevation_acquisition_success(owner,id,raw)==GM_ELEVATION_ACQUISITION_CAPACITY);
    assert(gm_elevation_acquisition_missing(owner,id)==GM_ELEVATION_ACQUISITION_CAPACITY);
    assert(gm_elevation_acquisition_update_tiles(owner,NULL,0,0)==GM_ELEVATION_ACQUISITION_CAPACITY);
    assert(!memcmp(before,gm_elevation_acquisition_info(owner),sizeof before) && live_bytes==bytes && raw->references==1);
    GmRequestsTile same[4]={tile(0),tile(1),tile(2),tile(3)};assert(gm_elevation_acquisition_update_tiles(owner,same,4,1)==GM_ELEVATION_ACQUISITION_OK);
    assert(gm_elevation_acquisition_info(owner)[11]==9007199254740991.0);
    owner->generation=1;gm_elevation_acquisition_destroy(owner);gm_elevation_samples_release(raw);empty();
}
static void observation(void) {
    double output[2][16];
    for(unsigned enabled=0;enabled<2;++enabled) {
        gm_elevation_observe((int)enabled);gm_elevation_reset_peaks();peak_bytes=live_bytes;
        double before[11];memcpy(before,gm_elevation_observe(-1),sizeof before);
        GmElevationAcquisition *owner=new_owner(1,GM_HEIGHT_NODES);GmElevationSamples *raw=samples(42,1);
        accepted(owner,next_attempt(owner),raw);assert(!gm_elevation_acquisition_retry(owner));
        uint32_t id=next_attempt(owner);assert(!gm_elevation_acquisition_missing(owner,id));assert(!gm_elevation_acquisition_settle(owner,id));
        memcpy(output[enabled],gm_elevation_acquisition_info(owner),sizeof output[enabled]);
        unsigned calls=attempts;
        for(unsigned i=0;i<10;++i){assert(gm_elevation_acquisition_info(owner));assert(!gm_elevation_acquisition_command(owner));}
        assert(calls==attempts);accounted();
        if(enabled)assert(gm_elevation_memory()[7]==(double)peak_bytes);
        else assert(!memcmp(before,gm_elevation_observe(-1),sizeof before));
        gm_elevation_samples_release(raw);gm_elevation_acquisition_destroy(owner);empty();
    }
    assert(!memcmp(output[0],output[1],sizeof output[0]));gm_elevation_observe(0);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "lifecycle")) lifecycle();
    else if (!strcmp(argv[1], "empty-error")) empty_error();
    else if (!strcmp(argv[1], "error-flag")) error_flag();
    else if (!strcmp(argv[1], "cancel-before-start")) cancel_before_start();
    else if (!strcmp(argv[1], "late-abort")) late_abort();
    else if (!strcmp(argv[1], "aba")) aba();
    else if (!strcmp(argv[1], "retry-retains")) retry_retains();
    else if (!strcmp(argv[1], "missing")) missing();
    else if (!strcmp(argv[1], "errors")) errors();
    else if (!strcmp(argv[1], "retired-errors")) retired_errors();
    else if (!strcmp(argv[1], "requests")) requests_test();
    else if (!strcmp(argv[1], "order")) order();
    else if (!strcmp(argv[1], "generation")) generation_test();
    else if (!strcmp(argv[1], "tiles")) tiles_test();
    else if (!strcmp(argv[1], "invalid")) invalid_test();
    else if (!strcmp(argv[1], "limits")) limits();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "saturation")) saturation();
    else if (!strcmp(argv[1], "observation")) observation();
    else assert(0);
    printf("{\"scenario\":\"%s\",\"accountingChecks\":%u,\"allocationAttempts\":%u,\"refusals\":%u,\"faultSites\":[%u,%u,%u,%u,%u],\"abortsAcknowledged\":%u,\"errorsReleased\":%u,\"maximumUnsettled\":%u,\"peakBytes\":%zu,\"currentBytes\":%zu}\n",
        argv[1], accounting_checks, attempts, refusals,fault_sites[0],fault_sites[1],fault_sites[2],fault_sites[3],fault_sites[4],aborts_acked,releases_acked,maximum_unsettled,(size_t)peak_bytes,(size_t)live_bytes);
    return 0;
}
