// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "requests.h"
#include "terrain.h"
#include <float.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    uint32_t scheme, tile_size, minimum, maximum, has_bounds;
    double bounds[4];
} RequestSettings;
typedef struct {
    double distance;
    uint32_t index;
} RequestPriority;
typedef struct {
    uint32_t id, visible, count, grid, limited, input_index;
    GmSelection *selection;
    GmRequestsTile *tiles;
    RequestPriority *order; // Optional trailing storage in the tile allocation.
    RequestSettings settings;
    int has_settings;
    double info[4];
} RequestSlot;
struct GmRequests {
    RequestSlot *slots;
    uint32_t count, capacity, last_id;
    unsigned char *input;
    uint32_t input_capacity;
    GmTile *tiles;
    uint32_t tile_count, tile_capacity;
    uint32_t *hash;
    size_t hash_capacity;
    int error;
    double info[8];
};
typedef struct {
    GmSelection *selection;
    GmRequestsTile *tiles;
    RequestPriority *order;
    uint32_t count, grid, limited;
} RequestCandidate;

typedef char requests_input_stride[(sizeof(GmRequestsInput) == 24) ? 1 : -1];
typedef char requests_input_height[(offsetof(GmRequestsInput, height) == 16) ? 1 : -1];
typedef char requests_tile_stride[(sizeof(GmRequestsTile) == 48) ? 1 : -1];
typedef char requests_tile_bounds[(offsetof(GmRequestsTile, bounds) == 16) ? 1 : -1];

static int requests_observing;
static double requests_work[8], requests_memory[4];
static int requests_status(GmRequests *r, int status) {
    if (r) r->error = status;
    return status;
}
static size_t requests_exclusive(const GmRequests *r) {
    size_t bytes = sizeof(*r) + (size_t)r->capacity * sizeof(RequestSlot) + r->input_capacity
        + (size_t)r->tile_capacity * sizeof(GmTile) + r->hash_capacity * sizeof(uint32_t);
    for (uint32_t i = 0; i < r->count; ++i)
        bytes += (r->slots[i].selection ? sizeof(GmSelection) : 0)
            + (size_t)r->slots[i].count * (sizeof(GmRequestsTile) + (r->slots[i].order ? sizeof(RequestPriority) : 0));
    return bytes;
}
static void requests_account(const GmRequests *r, int direction) {
    requests_memory[1] += direction * (double)requests_exclusive(r);
    requests_memory[2] += direction * (double)r->input_capacity;
    for (uint32_t i = 0; i < r->count; ++i)
        if (r->slots[i].selection) requests_memory[3] += direction * (double)sizeof(GmSelection);
}
static void requests_refresh(GmRequests *r) {
    memset(r->info, 0, sizeof(r->info));
    r->info[0] = r->count; r->info[1] = r->tile_count;
    r->info[5] = r->input_capacity; r->info[6] = (double)requests_exclusive(r); r->info[7] = r->last_id;
    for (uint32_t i = 0; i < r->count; ++i) {
        RequestSlot *slot = r->slots + i;
        slot->info[0] = slot->count; slot->info[1] = slot->grid;
        slot->info[2] = slot->limited; slot->info[3] = slot->selection ? slot->selection->split_count : 0;
        r->info[2] += slot->info[0]; r->info[3] += slot->info[3];
        r->info[4] += slot->visible && slot->limited;
    }
}
static uint32_t requests_find(const GmRequests *r, uint32_t id, int observe) {
    uint32_t low = 0, high = r->count;
    while (low < high) {
        uint32_t middle = low + (high - low) / 2;
        if (observe && requests_observing) requests_work[4] += 1;
        if (r->slots[middle].id < id) low = middle + 1;
        else if (r->slots[middle].id > id) high = middle;
        else return middle;
    }
    return UINT32_MAX;
}
static int requests_product(size_t count, size_t bytes) { return !count || bytes <= SIZE_MAX / count; }
static uint32_t requests_input_capacity(uint32_t current, uint32_t required) {
    uint32_t capacity = current ? current : 24;
    while (capacity < required) {
        if (capacity > UINT32_MAX / 2) return required;
        capacity *= 2;
    }
    return capacity;
}
GmRequests *gm_requests_create(void) {
    GmRequests *r = calloc(1, sizeof(*r));
    if (!r) return NULL;
    requests_memory[0] += 1; requests_refresh(r); requests_account(r, 1);
    return r;
}
uint32_t gm_requests_add(GmRequests *r) {
    if (!r) return 0;
    if (r->last_id == UINT32_MAX || r->count >= UINT32_MAX / sizeof(GmRequestsInput)) {
        requests_status(r, GM_REQUESTS_CAPACITY); return 0;
    }
    uint32_t count = r->count + 1, capacity = r->capacity;
    if (count > capacity) {
        capacity = capacity && capacity <= UINT32_MAX / 2 ? capacity * 2 : count;
        if (capacity < 4) capacity = 4;
    }
    if (!requests_product(capacity, sizeof(RequestSlot))) {
        requests_status(r, GM_REQUESTS_CAPACITY); return 0;
    }
    uint32_t input_capacity = requests_input_capacity(r->input_capacity, count * (uint32_t)sizeof(GmRequestsInput));
    RequestSlot *slots = r->slots;
    unsigned char *input = r->input;
    if (capacity != r->capacity) {
        slots = calloc(capacity, sizeof(*slots));
        if (!slots) { requests_status(r, GM_REQUESTS_ALLOCATION); return 0; }
        if (r->count) memcpy(slots, r->slots, (size_t)r->count * sizeof(*slots));
    }
    if (input_capacity != r->input_capacity) {
        input = malloc(input_capacity);
        if (!input) {
            if (slots != r->slots) free(slots);
            requests_status(r, GM_REQUESTS_ALLOCATION); return 0;
        }
        if (r->input_capacity) memcpy(input, r->input, r->input_capacity);
    }
    requests_account(r, -1);
    if (slots != r->slots) free(r->slots);
    if (input != r->input) free(r->input);
    r->slots = slots; r->capacity = capacity; r->input = input; r->input_capacity = input_capacity;
    RequestSlot *slot = r->slots + r->count;
    memset(slot, 0, sizeof(*slot)); slot->id = ++r->last_id; slot->grid = 5;
    r->count = count;
    requests_refresh(r); requests_account(r, 1); requests_status(r, GM_REQUESTS_OK);
    return slot->id;
}
void *gm_requests_reserve(GmRequests *r, uint32_t bytes) {
    if (!r) return NULL;
    if (!bytes) bytes = 1;
    if (bytes <= r->input_capacity) { requests_status(r, GM_REQUESTS_OK); return r->input; }
    uint32_t capacity = requests_input_capacity(r->input_capacity, bytes);
    unsigned char *input = malloc(capacity);
    if (!input) { requests_status(r, GM_REQUESTS_ALLOCATION); return NULL; }
    if (r->input_capacity) memcpy(input, r->input, r->input_capacity);
    requests_account(r, -1); free(r->input); r->input = input; r->input_capacity = capacity;
    requests_refresh(r); requests_account(r, 1); requests_status(r, GM_REQUESTS_OK);
    return input;
}
static int requests_positive(double value) { return isfinite(value) && value > 0; }
static int requests_camera(const GmCamera *camera) {
    if (!camera) return 0;
    for (uint32_t i = 0; i < 5; ++i) if (!isfinite(camera->view[i])) return 0;
    for (uint32_t i = 0; i < 4; ++i) if (!requests_positive(camera->viewport[i])) return 0;
    const double *vectors[] = {camera->normal,camera->right,camera->up,camera->back,camera->tangent_up,camera->eye};
    for (uint32_t i = 0; i < sizeof(vectors) / sizeof(*vectors); ++i)
        for (uint32_t j = 0; j < 3; ++j) if (!isfinite(vectors[i][j])) return 0;
    return requests_positive(camera->clip[0]) && requests_positive(camera->clip[1])
        && camera->clip[1] > camera->clip[0] && requests_positive(camera->fov);
}
static int requests_batch(GmRequests *r, uint32_t count, int full, int subset) {
    if ((subset ? count > r->count : count != r->count) || (uint64_t)count * sizeof(GmRequestsInput) > r->input_capacity) return 0;
    for (uint32_t i = 0; i < r->count; ++i) r->slots[i].input_index = UINT32_MAX;
    const GmRequestsInput *rows = (const GmRequestsInput *)r->input;
    for (uint32_t i = 0; i < count; ++i) {
        if (requests_observing) requests_work[3] += 1;
        uint32_t index = requests_find(r, rows[i].id, 1);
        if (!rows[i].id || index == UINT32_MAX || rows[i].visible > 1
            || r->slots[index].input_index != UINT32_MAX) return 0;
        if (full && (rows[i].reserved || rows[i].mode > GM_CARTOGRAPHIC_SHELL || !isfinite(rows[i].height)
            || GM_RADIUS + rows[i].height <= 0 || GM_RADIUS + rows[i].height > FLT_MAX / 2
            || (rows[i].mode != 0 && rows[i].mode != GM_CARTOGRAPHIC_SHELL && rows[i].height != 0))) return 0;
        r->slots[index].input_index = i;
    }
    return 1;
}
static int requests_same_settings(const RequestSettings *a, const RequestSettings *b) {
    if (a->scheme != b->scheme || a->tile_size != b->tile_size || a->minimum != b->minimum
        || a->maximum != b->maximum || a->has_bounds != b->has_bounds) return 0;
    if (a->has_bounds) for (uint32_t i = 0; i < 4; ++i) if (a->bounds[i] != b->bounds[i]) return 0;
    return 1;
}
static size_t requests_hash(GmTile tile) {
    uint64_t hash = ((uint64_t)tile.z << 58) ^ ((uint64_t)tile.x << 29) ^ tile.y;
    hash ^= hash >> 30; hash *= UINT64_C(0xbf58476d1ce4e5b9);
    hash ^= hash >> 27; hash *= UINT64_C(0x94d049bb133111eb);
    return (size_t)(hash ^ (hash >> 31));
}
static void requests_emit(GmTile *tiles, uint32_t *count, uint32_t *hash, size_t capacity, GmTile tile) {
    size_t at = requests_hash(tile) & (capacity - 1);
    while (hash[at]) {
        const GmTile *previous = tiles + hash[at] - 1;
        if (requests_observing) requests_work[5] += 1;
        if (previous->z == tile.z && previous->x == tile.x && previous->y == tile.y) return;
        at = (at + 1) & (capacity - 1);
    }
    tiles[*count] = tile; hash[at] = ++*count;
    if (requests_observing) requests_work[6] += 1;
}
static void requests_rebuild(GmRequests *r) {
    r->tile_count = 0;
    if (r->hash_capacity) memset(r->hash, 0, r->hash_capacity * sizeof(*r->hash));
    for (uint32_t i = 0; i < r->count; ++i) {
        RequestSlot *slot = r->slots + i;
        if (slot->visible) for (uint32_t j = 0; j < slot->count; ++j) {
            // Rendering and label placement still traverse slot->tiles in draw order.
            uint32_t index = slot->order ? slot->order[j].index : j;
            const GmRequestsTile *tile = slot->tiles + index;
            requests_emit(r->tiles, &r->tile_count, r->hash, r->hash_capacity, (GmTile){tile->z,tile->x,tile->y});
        }
    }
}
static int requests_compare_priority(const void *a, const void *b) {
    const RequestPriority *left = a, *right = b;
    if (left->distance != right->distance) return left->distance < right->distance ? -1 : 1;
    return left->index < right->index ? -1 : left->index > right->index;
}
static int requests_select(GmRequests *r, GmCamera *camera, GmTilingScheme scheme,
    uint32_t tile_size, uint32_t min_zoom, uint32_t max_zoom, double dpr,
    double error, double density, const GmTerrain *terrain, const double *bounds, uint32_t count, int subset) {
    if (!r) return GM_REQUESTS_INVALID;
    if (requests_observing) requests_work[0] += 1;
    if (!requests_camera(camera) || (scheme != GM_WEB_MERCATOR && scheme != GM_EQUIRECTANGULAR)
        || !tile_size || min_zoom > max_zoom || max_zoom > 22 || !requests_positive(dpr)
        || !requests_positive(error) || !requests_positive(density)) return requests_status(r, GM_REQUESTS_INVALID);
    if (bounds && (!isfinite(bounds[0]) || !isfinite(bounds[1]) || !isfinite(bounds[2]) || !isfinite(bounds[3])
        || bounds[0] < -180 || bounds[0] >= 180 || bounds[2] <= bounds[0] || bounds[2] > bounds[0] + 360
        || bounds[3] < -90 || bounds[1] > 90 || bounds[1] <= bounds[3])) return requests_status(r, GM_REQUESTS_INVALID);
    if (!requests_batch(r, count, 1, subset)) return requests_status(r, GM_REQUESTS_INVALID);
    const GmRequestsInput *rows = (const GmRequestsInput *)r->input;
    int active = terrain && gm_terrain_info(terrain)[1] != 0;
    for (uint32_t i = 0; i < count; ++i)
        // The elevation grid limit applies to DEM requests. Imagery uses the GL texture limit.
        if ((rows[i].mode == 2 && (!active || tile_size > 1024)) || (bounds && rows[i].mode != 2))
            return requests_status(r, GM_REQUESTS_INVALID);
    RequestSettings settings = {(uint32_t)scheme,tile_size,min_zoom,max_zoom,bounds != NULL,{0,0,0,0}};
    if (bounds) memcpy(settings.bounds,bounds,sizeof(settings.bounds));
    if (!requests_product(r->count, sizeof(RequestCandidate))) return requests_status(r, GM_REQUESTS_CAPACITY);
    RequestCandidate *candidates = r->count ? calloc(r->count, sizeof(*candidates)) : NULL;
    if (r->count && !candidates) return requests_status(r, GM_REQUESTS_ALLOCATION);
    GmTile *tiles = NULL; uint32_t *hash = NULL;
    uint32_t tile_capacity = 0; size_t hash_capacity = 0;
    int status = GM_REQUESTS_ALLOCATION;
    for (uint32_t i = 0; i < r->count; ++i) {
        if (r->slots[i].input_index == UINT32_MAX) {
            if (r->slots[i].count > UINT32_MAX - tile_capacity) { status = GM_REQUESTS_CAPACITY; goto failure; }
            tile_capacity += r->slots[i].count;
            continue;
        }
        const GmRequestsInput *row = rows + r->slots[i].input_index;
        RequestCandidate *candidate = candidates + i; candidate->grid = 5;
        if (!row->visible) continue;
        GmSelection *previous = r->slots[i].selection;
        int data_requests = row->mode >= 2;
        int reset_history = data_requests && (!r->slots[i].has_settings || !requests_same_settings(&r->slots[i].settings,&settings));
        const GmTile *splits = previous && !reset_history ? previous->splits : NULL;
        uint32_t split_count = splits ? previous->split_count : 0;
        if (requests_observing) requests_work[1] += 1;
        candidate->selection = gm_select(camera,scheme,tile_size,min_zoom,max_zoom,dpr,error,density,
            splits,split_count,row->height,active ? terrain : NULL,row->mode == 1 ? (uint32_t)active : row->mode,bounds);
        GmSelection *selection = candidate->selection;
        if (!selection) goto failure;
        if (requests_observing) requests_work[2] += selection->count;
        candidate->grid = selection->grid; candidate->limited = selection->limited;
        for (uint32_t j = 0; j < selection->count; ++j)
            if (!data_requests || selection->tiles[j].z >= min_zoom) ++candidate->count;
        if (candidate->count != selection->count) candidate->limited = 1;
        const double *centre = NULL;
        if (candidate->count > 1 && (row->mode == GM_CARTOGRAPHIC_SURFACE ||
            (row->mode == GM_CARTOGRAPHIC_SHELL && row->height == 0 && !camera->terrain)))
            centre = gm_camera_unproject(camera,camera->viewport[0] / 2,camera->viewport[1] / 2);
        double longitude = centre ? gm_wrap(centre[0]) : 0;
        double longitude_scale = centre ? cos(centre[1] * GM_RAD) : 0;
        if (candidate->count) {
            size_t stride = sizeof(GmRequestsTile) + (centre ? sizeof(RequestPriority) : 0);
            candidate->tiles = malloc((size_t)candidate->count * stride);
            if (!candidate->tiles) goto failure;
            if (centre) candidate->order = (RequestPriority *)(candidate->tiles + candidate->count);
        }
        uint32_t at = 0;
        for (uint32_t j = 0; j < selection->count; ++j) {
            GmTile tile = selection->tiles[j];
            if (data_requests && tile.z < min_zoom) continue;
            GmRequestsTile *output = candidate->tiles + at++;
            output->z = tile.z; output->x = tile.x; output->y = tile.y; output->grid = selection->grids[j];
            double size = (double)(1u << tile.z), columns = size * (scheme == GM_EQUIRECTANGULAR ? 2 : 1);
            gm_tile_location(scheme,tile.x / columns,tile.y / size,output->bounds);
            gm_tile_location(scheme,(tile.x + 1) / columns,(tile.y + 1) / size,output->bounds + 2);
            if (centre) {
                // Distance to the rectangle gives the neighbouring side of a street
                // priority even when the focus lies near a tile boundary or the dateline.
                const double *b = output->bounds;
                double dx = fmax(0, fabs(gm_wrap(longitude - (b[0] + b[2]) / 2)) - (b[2] - b[0]) / 2) * longitude_scale;
                double dy = fmax(0, fmax(centre[1] - b[1], b[3] - centre[1]));
                int contains = longitude >= b[0] && longitude < b[2] && centre[1] <= b[1] && centre[1] > b[3];
                candidate->order[at - 1] = (RequestPriority){contains ? -1 : dx*dx + dy*dy, at - 1};
            }
            if (requests_observing) requests_work[7] += 1;
        }
        if (candidate->order) qsort(candidate->order, at, sizeof(RequestPriority), requests_compare_priority);
        if (candidate->count > UINT32_MAX - tile_capacity) { status = GM_REQUESTS_CAPACITY; goto failure; }
        tile_capacity += candidate->count;
    }
    if (tile_capacity) {
        if (!requests_product(tile_capacity,sizeof(GmTile)) || !requests_product(tile_capacity,2)) {
            status = GM_REQUESTS_CAPACITY; goto failure;
        }
        size_t required = (size_t)tile_capacity * 2; hash_capacity = 1;
        while (hash_capacity < required) {
            if (hash_capacity > SIZE_MAX / 2) { status = GM_REQUESTS_CAPACITY; goto failure; }
            hash_capacity *= 2;
        }
        if (!requests_product(hash_capacity,sizeof(uint32_t))) { status = GM_REQUESTS_CAPACITY; goto failure; }
        tiles = malloc((size_t)tile_capacity * sizeof(*tiles));
        if (!tiles) goto failure;
        hash = calloc(hash_capacity,sizeof(*hash)); if (!hash) goto failure;
    }
    // Every allocation and validation is finished. Hidden slots retain only their
    // prior hysteresis; union capacity covers all retained outputs for filter().
    requests_account(r,-1);
    for (uint32_t i = 0; i < r->count; ++i) {
        if (r->slots[i].input_index == UINT32_MAX) continue;
        RequestSlot *slot = r->slots + i; RequestCandidate *candidate = candidates + i;
        slot->visible = rows[slot->input_index].visible;
        if (candidate->selection) {
            free(slot->selection); slot->selection = candidate->selection;
            // A hidden DEM slot must compare against its last selected settings,
            // not an intervening call that published only an empty visible set.
            slot->settings = settings; slot->has_settings = rows[slot->input_index].mode >= 2;
        }
        free(slot->tiles); slot->tiles = candidate->tiles;
        slot->count = candidate->count; slot->grid = candidate->grid; slot->limited = candidate->limited;
        slot->order = candidate->order;
    }
    free(candidates); free(r->tiles); free(r->hash);
    r->tiles = tiles; r->tile_capacity = tile_capacity;
    r->hash = hash; r->hash_capacity = hash_capacity;
    requests_rebuild(r); requests_refresh(r); requests_account(r,1); return requests_status(r,GM_REQUESTS_OK);
failure:
    for (uint32_t i = 0; i < r->count; ++i) { free(candidates[i].selection); free(candidates[i].tiles); }
    free(candidates); free(tiles); free(hash); return requests_status(r,status);
}
int gm_requests_select(GmRequests *r, GmCamera *camera, GmTilingScheme scheme,
    uint32_t tile_size, uint32_t min_zoom, uint32_t max_zoom, double dpr,
    double error, double density, const GmTerrain *terrain, const double *bounds, uint32_t count) {
    return requests_select(r,camera,scheme,tile_size,min_zoom,max_zoom,dpr,error,density,terrain,bounds,count,0);
}
int gm_requests_select_view(GmRequests *r, GmCamera *camera, GmTilingScheme scheme,
    uint32_t tile_size, uint32_t min_zoom, uint32_t max_zoom, double dpr,
    double error, double density, const GmTerrain *terrain, const double *bounds, uint32_t count) {
    return requests_select(r,camera,scheme,tile_size,min_zoom,max_zoom,dpr,error,density,terrain,bounds,count,1);
}
int gm_requests_remove(GmRequests *r, uint32_t id) {
    if (!r) return GM_REQUESTS_INVALID;
    uint32_t index = requests_find(r,id,1);
    if (index == UINT32_MAX) return requests_status(r,GM_REQUESTS_INVALID);
    requests_account(r,-1); free(r->slots[index].selection); free(r->slots[index].tiles);
    memmove(r->slots + index,r->slots + index + 1,(size_t)(r->count - index - 1) * sizeof(*r->slots));
    --r->count; requests_rebuild(r); requests_refresh(r); requests_account(r,1);
    return requests_status(r,GM_REQUESTS_OK);
}
int gm_requests_filter(GmRequests *r, uint32_t count) {
    if (!r || !requests_batch(r,count,0,0)) return requests_status(r,GM_REQUESTS_INVALID);
    const GmRequestsInput *rows = (const GmRequestsInput *)r->input;
    for (uint32_t i = 0; i < count; ++i) r->slots[i].visible = rows[r->slots[i].input_index].visible;
    requests_rebuild(r); requests_refresh(r); return requests_status(r,GM_REQUESTS_OK);
}
void gm_requests_clear(GmRequests *r) {
    if (!r) return;
    requests_account(r,-1);
    for (uint32_t i = 0; i < r->count; ++i) {
        RequestSlot *slot = r->slots + i;
        free(slot->selection); free(slot->tiles); slot->selection = NULL; slot->tiles = NULL; slot->order = NULL;
        slot->visible = slot->count = slot->limited = 0; slot->grid = 5; slot->has_settings = 0;
    }
    free(r->tiles); free(r->hash); r->tiles = NULL; r->hash = NULL;
    r->tile_count = r->tile_capacity = 0; r->hash_capacity = 0;
    requests_refresh(r); requests_account(r,1); requests_status(r,GM_REQUESTS_OK);
}
void gm_requests_reset_splits(GmRequests *r) {
    if (!r) return;
    for (uint32_t i = 0; i < r->count; ++i)
        if (r->slots[i].selection) r->slots[i].selection->split_count = 0;
    requests_refresh(r); requests_status(r,GM_REQUESTS_OK);
}
void gm_requests_reset_slot_splits(GmRequests *r, uint32_t id) {
    uint32_t index = r ? requests_find(r, id, 0) : UINT32_MAX;
    if (index == UINT32_MAX) return;
    RequestSlot *slot = r->slots + index;
    if (slot->selection) slot->selection->split_count = 0;
    r->info[3] -= slot->info[3];
    slot->info[3] = 0;
}
int gm_requests_error(const GmRequests *r) { return r ? r->error : GM_REQUESTS_INVALID; }
const double *gm_requests_info(const GmRequests *r) { return r ? r->info : NULL; }
const double *gm_requests_slot_info(const GmRequests *r, uint32_t id) {
    uint32_t index = r ? requests_find(r,id,0) : UINT32_MAX;
    return index == UINT32_MAX ? NULL : r->slots[index].info;
}
const GmRequestsTile *gm_requests_tiles(const GmRequests *r, uint32_t id) {
    uint32_t index = r ? requests_find(r,id,0) : UINT32_MAX;
    return index == UINT32_MAX ? NULL : r->slots[index].tiles;
}
const GmTile *gm_requests_union(const GmRequests *r) { return r && r->tile_count ? r->tiles : NULL; }
uint32_t gm_requests_display_count(const GmRequests *r) { return r ? r->count : 0; }
int gm_requests_display_at(const GmRequests *r, uint32_t index, GmRequestsDisplay *out) {
    if (!r || !out || index >= r->count) return 0;
    const RequestSlot *slot = r->slots + index;
    *out = (GmRequestsDisplay){slot->id, slot->visible, slot->count, slot->tiles};
    return 1;
}
int gm_requests_display(const GmRequests *r, uint32_t id, GmRequestsDisplay *out) {
    return r && gm_requests_display_at(r, requests_find(r, id, 0), out);
}
void gm_requests_destroy(GmRequests *r) {
    if (!r) return;
    requests_account(r,-1); requests_memory[0] -= 1;
    for (uint32_t i = 0; i < r->count; ++i) { free(r->slots[i].selection); free(r->slots[i].tiles); }
    free(r->slots); free(r->input); free(r->tiles); free(r->hash); free(r);
}
const double *gm_requests_observe(int enabled) { requests_observing = enabled != 0; return requests_work; }
const double *gm_requests_memory(void) { return requests_memory; }
