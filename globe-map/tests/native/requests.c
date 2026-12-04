#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "requests.h"
#include "terrain.h"

// Track successful requested allocations, including nested gm_select scratch.
typedef struct { void *pointer; size_t bytes; } Allocation;
static Allocation tracked[32768];
static size_t live_bytes, peak_bytes;
static int fail_after = -1, attempts, injected_failures;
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

// Private access validates retained histories and injects arithmetic/identity exhaustion.
#include "../../native/requests.c"

static void empty(void) {
    assert(live_bytes == 0);
    const double *memory = gm_requests_memory();
    for (int i = 0; i < 4; ++i) assert(memory[i] == 0);
}
static void lifecycle(void) {
    GmRequests *owner = gm_requests_create(); assert(owner);
    uint32_t first = gm_requests_add(owner), second = gm_requests_add(owner);
    assert(first && second > first);
    assert(gm_requests_info(owner)[0] == 2);
    assert(gm_requests_info(owner)[5] >= 2 * sizeof(GmRequestsInput));
    int before = attempts;
    assert(!gm_requests_remove(owner, first));
    assert(attempts == before && gm_requests_info(owner)[0] == 1);
    gm_requests_clear(owner); gm_requests_reset_splits(owner);
    gm_requests_destroy(owner); empty();
}

static GmCamera *camera(double lng, double lat, double height) {
    GmCamera *value = gm_camera_create(lng, lat, height, 0, 0, 800, 600, 45);
    assert(value); return value;
}
static GmTerrain *terrain(void) {
    GmTerrain *value = gm_terrain_create(); assert(value);
    const uint32_t record[4] = {1,0,0,0};
    const double bounds[4] = {-180,90,180,-90};
    assert(gm_terrain_replace_set(value, record, bounds, 1, 0, -12000, 10000));
    return value;
}
static void input(GmRequests *owner, uint32_t id, uint32_t mode, double height) {
    GmRequestsInput *rows = gm_requests_reserve(owner, sizeof(*rows)); assert(rows);
    rows[0] = (GmRequestsInput){id, 1, mode, 0, height};
}
static int select_one(GmRequests *owner, GmCamera *view) {
    return gm_requests_select(owner, view, GM_EQUIRECTANGULAR, 256, 0, 22,
        1, 1, 1, NULL, NULL, 1);
}
static void reference(GmRequests *owner, uint32_t id, const GmSelection *selection,
                      GmTilingScheme scheme, uint32_t minimum, int requests) {
    const GmRequestsTile *rows = gm_requests_tiles(owner, id);
    const double *info = gm_requests_slot_info(owner, id);
    uint32_t count = 0;
    for (uint32_t i = 0; i < selection->count; ++i) {
        GmTile tile = selection->tiles[i];
        if (requests && tile.z < minimum) continue;
        assert(rows && rows[count].z == tile.z && rows[count].x == tile.x && rows[count].y == tile.y);
        assert(rows[count].grid == selection->grids[i]);
        double nw[2], se[2], size = (double)(1u << tile.z), columns = size * (scheme == GM_EQUIRECTANGULAR ? 2 : 1);
        gm_tile_location(scheme, tile.x / columns, tile.y / size, nw);
        gm_tile_location(scheme, (tile.x + 1) / columns, (tile.y + 1) / size, se);
        assert(rows[count].bounds[0] == nw[0] && rows[count].bounds[1] == nw[1]);
        assert(rows[count].bounds[2] == se[0] && rows[count].bounds[3] == se[1]);
        ++count;
    }
    assert(info[0] == count && info[1] == selection->grid);
    assert(info[2] == (selection->limited || count != selection->count));
    assert(info[3] == selection->split_count);
}
static void parity(void) {
    for (uint32_t scheme = 0; scheme < 2; ++scheme)
        for (uint32_t mode = 0; mode < 3; ++mode) {
            GmRequests *owner = gm_requests_create(); uint32_t id = gm_requests_add(owner);
            GmCamera *view = camera(179.99, mode == 2 ? 84 : 20, 1000000);
            GmTerrain *ground = terrain(); GmSelection *before = NULL;
            input(owner, id, mode, mode == 0 ? 10000 : 0);
            for (uint32_t step = 0; step < 3; ++step) {
                gm_camera_update(view,179.99 + step * .001,mode == 2 ? 84 : 20,1000000 + step,0,0,800,600,45);
                GmSelection *next = gm_select(view, (GmTilingScheme)scheme, 256, 0, 8, 1, 2, 1,
                    before ? before->splits : NULL, before ? before->split_count : 0,
                    mode == 0 ? 10000 : 0, ground, mode, NULL); assert(next);
                assert(!gm_requests_select(owner, view, (GmTilingScheme)scheme, 256, 0, 8,
                    1, 2, 1, ground, NULL, 1));
                reference(owner, id, next, (GmTilingScheme)scheme, 0, mode == 2);
                assert(gm_requests_info(owner)[1] == next->count);
                free(before); before = next;
            }
            free(before); gm_requests_destroy(owner); gm_camera_destroy(view); gm_terrain_destroy(ground); empty();
        }
}
static int tile_equal(GmTile a, GmTile b) { return a.z == b.z && a.x == b.x && a.y == b.y; }
static void union_order(void) {
    GmRequests *owner = gm_requests_create(); uint32_t ids[3];
    for (int i = 0; i < 3; ++i) ids[i] = gm_requests_add(owner);
    GmCamera *view = camera(0, 0, 12000000);
    GmRequestsInput *rows = gm_requests_reserve(owner, 3 * sizeof(*rows));
    for (int i = 0; i < 3; ++i) rows[2-i] = (GmRequestsInput){ids[i], 1, 0, 0, i * 3000000.0};
    assert(!gm_requests_select(owner, view, GM_EQUIRECTANGULAR, 256, 0, 22, 1, .1, 8, NULL, NULL, 3));
    GmTile expected[768]; uint32_t count = 0;
    for (int s = 0; s < 3; ++s) {
        const GmRequestsTile *tiles = gm_requests_tiles(owner, ids[s]);
        for (uint32_t i = 0; i < (uint32_t)gm_requests_slot_info(owner, ids[s])[0]; ++i) {
            GmTile tile = {tiles[i].z, tiles[i].x, tiles[i].y}; int found = 0;
            for (uint32_t j = 0; j < count; ++j) found |= tile_equal(tile, expected[j]);
            if (!found) expected[count++] = tile;
        }
    }
    assert(count > 256 && gm_requests_info(owner)[1] == count);
    assert(!memcmp(expected, gm_requests_union(owner), count * sizeof(GmTile)));
    const GmRequestsTile *retained = gm_requests_tiles(owner, ids[2]);
    double split = gm_requests_slot_info(owner, ids[2])[3];
    int calls = attempts;
    rows[0].visible = rows[2].visible = 0;
    assert(!gm_requests_filter(owner, 3) && attempts == calls);
    assert(gm_requests_info(owner)[1] == gm_requests_slot_info(owner, ids[1])[0]);
    assert(gm_requests_tiles(owner, ids[2]) == retained && gm_requests_slot_info(owner, ids[2])[3] == split);
    rows[0].visible = rows[2].visible = 1;
    assert(!gm_requests_filter(owner, 3) && attempts == calls);
    assert(gm_requests_info(owner)[1] == count);
    assert(!gm_requests_remove(owner, ids[0]) && attempts == calls);
    assert(gm_requests_tiles(owner, ids[2]) == retained);
    uint32_t added = gm_requests_add(owner); assert(added > ids[2]);
    rows = gm_requests_reserve(owner, 3 * sizeof(*rows));
    rows[0] = (GmRequestsInput){ids[1],1,0,0,0}; rows[1] = (GmRequestsInput){ids[2],1,0,0,0};
    rows[2] = (GmRequestsInput){added,1,0,0,0};
    calls = attempts;
    assert(!gm_requests_remove(owner, ids[1]));
    rows[0] = rows[1]; rows[1] = rows[2];
    assert(!gm_requests_filter(owner, 2) && attempts == calls);
    assert(gm_requests_info(owner)[1] == gm_requests_slot_info(owner, ids[2])[0]);
    gm_requests_destroy(owner); gm_camera_destroy(view); empty();
}
static void history(void) {
    GmRequests *owner = gm_requests_create(); uint32_t id = gm_requests_add(owner);
    GmCamera *view = camera(0,0,12000000); input(owner,id,0,0); assert(!select_one(owner,view));
    double splits = gm_requests_slot_info(owner,id)[3]; assert(splits > 0);
    GmRequestsInput *rows = gm_requests_reserve(owner,sizeof(*rows)); rows[0].visible = 0;
    assert(!select_one(owner,view));
    assert(!gm_requests_slot_info(owner,id)[0] && gm_requests_slot_info(owner,id)[3] == splits);
    assert(!gm_requests_info(owner)[1] && !gm_requests_tiles(owner,id));
    rows[0].visible = 1; rows[0].height = 10000;
    GmSelection *reference_value = gm_select(view, GM_EQUIRECTANGULAR,256,0,22,1,1,1,
        owner->slots[0].selection->splits, owner->slots[0].selection->split_count,10000,NULL,0,NULL);
    assert(!select_one(owner,view)); reference(owner,id,reference_value,GM_EQUIRECTANGULAR,0,0); free(reference_value);
    const GmRequestsTile *tiles = gm_requests_tiles(owner,id); uint32_t count = (uint32_t)gm_requests_info(owner)[1];
    int calls = attempts; gm_requests_reset_splits(owner);
    assert(!gm_requests_slot_info(owner,id)[3] && gm_requests_tiles(owner,id) == tiles && gm_requests_info(owner)[1] == count);
    gm_requests_clear(owner); assert(attempts == calls);
    assert(!gm_requests_info(owner)[1] && !gm_requests_slot_info(owner,id)[3]);
    assert(!select_one(owner,view)); gm_requests_destroy(owner); gm_camera_destroy(view); empty();
}
static void dem(void) {
    GmRequests *owner = gm_requests_create(); uint32_t id = gm_requests_add(owner);
    GmCamera *view = camera(138.7274,35.3606,4000); GmTerrain *ground = terrain(); input(owner,id,2,0);
    double nw[2],se[2]; gm_tile_location(GM_WEB_MERCATOR,14505.0/16384,6469.0/16384,nw);
    gm_tile_location(GM_WEB_MERCATOR,14506.0/16384,6470.0/16384,se);
    double bounds[4] = {nw[0],nw[1],se[0],se[1]};
    assert(!gm_requests_select(owner,view,GM_WEB_MERCATOR,256,14,14,1,1,1,ground,bounds,1));
    const GmRequestsTile *tile = gm_requests_tiles(owner,id);
    assert(gm_requests_slot_info(owner,id)[0] == 1 && !gm_requests_slot_info(owner,id)[2]);
    assert(tile->z == 14 && tile->x == 14505 && tile->y == 6469);
    // Changed numeric settings start from empty history, not the prior source's splits.
    GmSelection *fresh = gm_select(view,GM_EQUIRECTANGULAR,512,0,6,1,1,1,NULL,0,0,ground,2,NULL); assert(fresh);
    assert(!gm_requests_select(owner,view,GM_EQUIRECTANGULAR,512,0,6,1,1,1,ground,NULL,1));
    reference(owner,id,fresh,GM_EQUIRECTANGULAR,0,1); free(fresh);
    // A bounded high minimum may have no available leaves; their omission remains observable.
    assert(!gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,22,22,1,1,1,ground,NULL,1));
    assert(gm_requests_slot_info(owner,id)[2]);
    tile = gm_requests_tiles(owner,id);
    for (uint32_t i=0;i<(uint32_t)gm_requests_slot_info(owner,id)[0];++i) assert(tile[i].z == 22);
    gm_requests_destroy(owner); gm_camera_destroy(view); gm_terrain_destroy(ground); empty();
}
static void invalid(void) {
    GmRequests *owner = gm_requests_create(); uint32_t id = gm_requests_add(owner);
    GmCamera *view = camera(0,0,12000000); input(owner,id,0,0); assert(!select_one(owner,view));
    GmRequestsInput *rows = gm_requests_reserve(owner,sizeof(*rows));
    const GmRequestsTile *before = gm_requests_tiles(owner,id); const GmTile *set = gm_requests_union(owner);
    double info[8]; memcpy(info,gm_requests_info(owner),sizeof(info));
    rows[0].height = NAN; assert(select_one(owner,view) == GM_REQUESTS_INVALID); rows[0].height = 0;
    rows[0].id = id+1; assert(select_one(owner,view) == GM_REQUESTS_INVALID); rows[0].id = id;
    rows[0].reserved = 1; assert(select_one(owner,view) == GM_REQUESTS_INVALID); rows[0].reserved = 0;
    rows[0].visible = 2; assert(gm_requests_filter(owner,1) == GM_REQUESTS_INVALID); rows[0].visible = 1;
    assert(gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,0,1,1,NULL,NULL,1) == GM_REQUESTS_INVALID);
    assert(gm_requests_select(owner,view,GM_EQUIRECTANGULAR,0,0,22,1,1,1,NULL,NULL,1) == GM_REQUESTS_INVALID);
    GmCamera bad = *view; bad.viewport[0] = NAN; assert(select_one(owner,&bad) == GM_REQUESTS_INVALID);
    assert(gm_requests_remove(owner,id+1) == GM_REQUESTS_INVALID);
    assert(!memcmp(info,gm_requests_info(owner),sizeof(info)) && gm_requests_tiles(owner,id) == before && gm_requests_union(owner) == set);
    gm_requests_destroy(owner); gm_camera_destroy(view); empty();
}
static void capacity(void) {
    GmRequests *owner = gm_requests_create();
    owner->last_id = UINT32_MAX - 1;
    assert(gm_requests_add(owner) == UINT32_MAX); int calls = attempts;
    assert(!gm_requests_add(owner) && gm_requests_error(owner) == GM_REQUESTS_CAPACITY && calls == attempts);
    assert(!gm_requests_remove(owner,UINT32_MAX));
    assert(!gm_requests_add(owner) && gm_requests_error(owner) == GM_REQUESTS_CAPACITY);
    gm_requests_destroy(owner); empty();
}
static void allocation(void) {
    int completed = 0;
    for (int fail = 0; fail < 64; ++fail) {
        GmRequests *owner = gm_requests_create(); uint32_t ids[2] = {gm_requests_add(owner),gm_requests_add(owner)};
        GmCamera *view = camera(0,0,12000000); GmRequestsInput *rows = gm_requests_reserve(owner,2*sizeof(*rows));
        rows[0]=(GmRequestsInput){ids[0],1,0,0,0}; rows[1]=(GmRequestsInput){ids[1],1,0,0,5000};
        assert(!gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,1,1,1,NULL,NULL,2));
        double info[8]; memcpy(info,gm_requests_info(owner),sizeof(info));
        GmSelection histories[2] = {*owner->slots[0].selection,*owner->slots[1].selection};
        const GmRequestsTile *first = gm_requests_tiles(owner,ids[0]), *second = gm_requests_tiles(owner,ids[1]);
        const GmTile *set = gm_requests_union(owner); size_t bytes = live_bytes;
        rows[0].height = 3000000; rows[1].height = 6000000;
        attempts = 0; fail_after = fail;
        int status = gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,1,.1,8,NULL,NULL,2);
        fail_after = -1;
        if (!status) completed = 1;
        else {
            assert(status == GM_REQUESTS_ALLOCATION && live_bytes == bytes);
            assert(!memcmp(info,gm_requests_info(owner),sizeof(info)));
            assert(gm_requests_tiles(owner,ids[0]) == first && gm_requests_tiles(owner,ids[1]) == second && gm_requests_union(owner) == set);
            for (int i=0;i<2;++i) assert(!memcmp(&histories[i],owner->slots[i].selection,sizeof(GmSelection)));
            assert(!gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,1,.1,8,NULL,NULL,2));
        }
        gm_requests_destroy(owner); gm_camera_destroy(view); empty();
        if (completed) break;
    }
    assert(completed);
    for (int fail=0;fail<2;++fail) {
        GmRequests *owner=gm_requests_create(); size_t bytes=live_bytes;
        attempts=0; fail_after=fail; assert(!gm_requests_add(owner)); fail_after=-1;
        assert(live_bytes==bytes && gm_requests_info(owner)[0]==0 && gm_requests_info(owner)[7]==0);
        assert(gm_requests_add(owner)==1); gm_requests_destroy(owner); empty();
    }
    GmRequests *owner=gm_requests_create(); assert(gm_requests_add(owner));
    unsigned char *buffer=gm_requests_reserve(owner,24); memset(buffer,0x5a,24);
    size_t bytes=live_bytes; attempts=0; fail_after=0;
    assert(!gm_requests_reserve(owner,1024)); fail_after=-1;
    assert(live_bytes==bytes && gm_requests_info(owner)[5]>=24);
    buffer=gm_requests_reserve(owner,1024);
    for (int i=0;i<24;++i) assert(buffer[i]==0x5a);
    gm_requests_destroy(owner); empty();
}
static void observation(void) {
    GmRequests *owner=gm_requests_create(); uint32_t id=gm_requests_add(owner);
    GmCamera *view=camera(0,0,12000000); input(owner,id,0,0);
    double before[8]; memcpy(before,gm_requests_observe(0),sizeof(before));
    assert(!select_one(owner,view)); assert(!memcmp(before,gm_requests_observe(1),sizeof(before)));
    assert(!select_one(owner,view)); const double *work=gm_requests_observe(1);
    assert(work[0]>before[0] && work[1]>before[1] && work[7]>before[7]);
    memcpy(before,work,sizeof(before)); int calls=attempts;
    for(int i=0;i<10;++i) {gm_requests_info(owner);gm_requests_slot_info(owner,id);gm_requests_tiles(owner,id);gm_requests_union(owner);gm_requests_memory();}
    assert(attempts==calls && !memcmp(before,gm_requests_observe(0),sizeof(before)));
    assert(!select_one(owner,view)); assert(!memcmp(before,gm_requests_observe(0),sizeof(before)));
    assert(gm_requests_memory()[0]==1 && gm_requests_memory()[1]>gm_requests_memory()[2]+gm_requests_memory()[3]);
    gm_requests_destroy(owner); gm_camera_destroy(view); empty();
}

static void dem_hidden_settings(void) {
    GmRequests *owner=gm_requests_create(); uint32_t id=gm_requests_add(owner);
    GmCamera *view=camera(0,0,12000000); GmTerrain *ground=terrain(); input(owner,id,2,0);
    assert(!gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,12,1,1,1,ground,NULL,1));
    GmSelection *old=owner->slots[0].selection;
    GmSelection *fresh=gm_select(view,GM_EQUIRECTANGULAR,300,0,12,1,1,1,NULL,0,0,ground,2,NULL);
    GmSelection *stale=gm_select(view,GM_EQUIRECTANGULAR,300,0,12,1,1,1,old->splits,old->split_count,0,ground,2,NULL);
    assert(fresh && stale && memcmp(fresh,stale,sizeof(*fresh)));
    GmRequestsInput *rows=gm_requests_reserve(owner,sizeof(*rows)); rows[0].visible=0;
    assert(!gm_requests_select(owner,view,GM_EQUIRECTANGULAR,300,0,12,1,1,1,ground,NULL,1));
    rows[0].visible=1;
    assert(!gm_requests_select(owner,view,GM_EQUIRECTANGULAR,300,0,12,1,1,1,ground,NULL,1));
    reference(owner,id,fresh,GM_EQUIRECTANGULAR,0,1);
    free(fresh);free(stale);gm_requests_destroy(owner);gm_camera_destroy(view);gm_terrain_destroy(ground);empty();
}


static void initial_allocation(void) {
    int completed=0;
    for(int fail=0;fail<32;++fail) {
        GmRequests *owner=gm_requests_create();uint32_t id=gm_requests_add(owner);
        GmCamera *view=camera(179.99,0,1000000);GmTerrain *ground=terrain();
        GmRequestsInput *rows=gm_requests_reserve(owner,sizeof(*rows)+32);
        rows[0]=(GmRequestsInput){id,1,2,0,0};
        double *bounds=(double *)(rows+1);const double values[4]={179.9,1,180.1,.1};memcpy(bounds,values,sizeof(values));
        double info[8];memcpy(info,gm_requests_info(owner),sizeof(info));size_t bytes=live_bytes;
        attempts=0;fail_after=fail;
        int status=gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,14,1,1,1,ground,bounds,1);
        fail_after=-1;
        if(!status) completed=1;
        else {
            assert(status==GM_REQUESTS_ALLOCATION && live_bytes==bytes);
            assert(!memcmp(info,gm_requests_info(owner),sizeof(info)));
            assert(!owner->slots[0].selection && !owner->slots[0].has_settings);
            assert(!gm_requests_tiles(owner,id) && !gm_requests_union(owner));
            assert(!gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,14,1,1,1,ground,bounds,1));
        }
        assert(!memcmp(bounds,values,sizeof(values)));
        GmSelection *fresh=gm_select(view,GM_EQUIRECTANGULAR,256,0,14,1,1,1,NULL,0,0,ground,2,bounds);
        assert(fresh);reference(owner,id,fresh,GM_EQUIRECTANGULAR,0,1);free(fresh);
        gm_requests_destroy(owner);gm_camera_destroy(view);gm_terrain_destroy(ground);empty();
        if(completed)break;
    }
    assert(completed);
}
static void add_allocation(void) {
    fail_after=0;attempts=0;assert(!gm_requests_create());fail_after=-1;empty();
    for(int fail=0;fail<2;++fail) {
        GmRequests *owner=gm_requests_create();uint32_t ids[4];
        for(int i=0;i<4;++i)ids[i]=gm_requests_add(owner);
        GmRequestsInput *rows=gm_requests_reserve(owner,4*sizeof(*rows));
        for(int i=0;i<4;++i)rows[i]=(GmRequestsInput){ids[i],1,0,0,i*1000.0};
        GmCamera *view=camera(0,0,12000000);
        assert(!gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,1,1,1,NULL,NULL,4));
        size_t bytes=live_bytes;double info[8];memcpy(info,gm_requests_info(owner),sizeof(info));
        const GmTile *set=gm_requests_union(owner);const GmRequestsTile *tiles=gm_requests_tiles(owner,ids[0]);
        attempts=0;fail_after=fail;assert(!gm_requests_add(owner));fail_after=-1;
        assert(gm_requests_error(owner)==GM_REQUESTS_ALLOCATION && live_bytes==bytes);
        assert(!memcmp(info,gm_requests_info(owner),sizeof(info)) && gm_requests_union(owner)==set && gm_requests_tiles(owner,ids[0])==tiles);
        assert(gm_requests_add(owner)==ids[3]+1);
        gm_requests_destroy(owner);gm_camera_destroy(view);empty();
    }
}
static void malformed_batch(void) {
    GmRequests *owner=gm_requests_create();uint32_t a=gm_requests_add(owner),b=gm_requests_add(owner);
    GmRequestsInput *rows=gm_requests_reserve(owner,2*sizeof(*rows));
    rows[0]=(GmRequestsInput){a,1,0,0,0};rows[1]=(GmRequestsInput){b,1,0,0,1000};
    GmCamera *view=camera(0,0,12000000);
    assert(!gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,1,1,1,NULL,NULL,2));
    double info[8];memcpy(info,gm_requests_info(owner),sizeof(info));size_t bytes=live_bytes;int calls=attempts;
    rows[0].visible=0;rows[1].id=a;
    assert(gm_requests_filter(owner,2)==GM_REQUESTS_INVALID);
    assert(gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,1,1,1,NULL,NULL,2)==GM_REQUESTS_INVALID);
    rows[1].id=b;rows[1].height=NAN;
    assert(gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,1,1,1,NULL,NULL,2)==GM_REQUESTS_INVALID);
    rows[1].height=1000;
    assert(gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,1,1,1,NULL,NULL,1)==GM_REQUESTS_INVALID);
    const double bounds[4]={180,1,181,0};
    assert(gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,1,1,1,NULL,bounds,2)==GM_REQUESTS_INVALID);
    rows[1].mode=5;
    assert(gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,1,1,1,NULL,NULL,2)==GM_REQUESTS_INVALID);
    assert(attempts==calls && live_bytes==bytes && !memcmp(info,gm_requests_info(owner),sizeof(info)));
    // Capacity checks occur before touching hypothetical slot/output arrays.
    uint32_t saved=owner->count;owner->count=UINT32_MAX/(uint32_t)sizeof(GmRequestsInput);
    assert(!gm_requests_add(owner) && gm_requests_error(owner)==GM_REQUESTS_CAPACITY && attempts==calls);
    owner->count=saved;
    gm_requests_destroy(owner);gm_camera_destroy(view);empty();
}
static void ownership(void) {
    GmRequests *owner=gm_requests_create();uint32_t id=gm_requests_add(owner);
    assert(gm_requests_memory()[1]==live_bytes);
    GmCamera *view=camera(0,0,12000000);GmTerrain *ground=terrain();input(owner,id,1,0);
    assert(!gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,1,1,1,ground,NULL,1));
    gm_camera_destroy(view);gm_terrain_destroy(ground);
    assert(gm_requests_memory()[1]==live_bytes && gm_requests_memory()[3]==sizeof(GmSelection));
    GmRequestsTile first=gm_requests_tiles(owner,id)[0];assert(gm_requests_union(owner));
    assert(first.bounds[0]<first.bounds[2]);
    view=camera(0,0,12000000);
    GmSelection *fresh=gm_select(view,GM_EQUIRECTANGULAR,256,0,22,1,1,1,
        owner->slots[0].selection->splits,owner->slots[0].selection->split_count,0,NULL,0,NULL);
    assert(fresh && !select_one(owner,view));reference(owner,id,fresh,GM_EQUIRECTANGULAR,0,0);free(fresh);
    gm_camera_destroy(view);gm_requests_clear(owner);
    assert(!gm_requests_memory()[3] && gm_requests_memory()[1]==live_bytes);
    int calls=attempts;assert(!gm_requests_remove(owner,id));assert(attempts==calls);
    view=camera(0,0,12000000);
    assert(!gm_requests_select(owner,view,GM_EQUIRECTANGULAR,256,0,22,1,1,1,NULL,NULL,0));
    gm_camera_destroy(view);gm_requests_destroy(owner);empty();
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "lifecycle")) lifecycle();
    else if (!strcmp(argv[1], "parity")) parity();
    else if (!strcmp(argv[1], "union")) union_order();
    else if (!strcmp(argv[1], "history")) history();
    else if (!strcmp(argv[1], "dem")) dem();
    else if (!strcmp(argv[1], "dem-hidden-settings")) dem_hidden_settings();
    else if (!strcmp(argv[1], "invalid")) invalid();
    else if (!strcmp(argv[1], "capacity")) capacity();
    else if (!strcmp(argv[1], "allocation")) allocation();
    else if (!strcmp(argv[1], "observation")) observation();
    else if (!strcmp(argv[1], "initial-allocation")) initial_allocation();
    else if (!strcmp(argv[1], "add-allocation")) add_allocation();
    else if (!strcmp(argv[1], "malformed-batch")) malformed_batch();
    else if (!strcmp(argv[1], "ownership")) ownership();
    else assert(0);
    if (getenv("GM_REQUESTS_REPORT")) printf("{\"scenario\":\"%s\",\"failures\":%d,\"peakRequestedBytes\":%zu,\"currentBytes\":%zu,\"ownerSize\":%zu,\"slotSize\":%zu,\"selectionSize\":%zu}\n",argv[1],injected_failures,peak_bytes,live_bytes,sizeof(GmRequests),sizeof(RequestSlot),sizeof(GmSelection));
    else puts("ok");
    return 0;
}
