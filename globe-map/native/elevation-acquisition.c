// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "elevation-acquisition.h"
#include "elevation-samples-internal.h"
#include <string.h>

/* The record table follows demand membership. Resource nodes outlive removed
   records until their IO settles and both Error references have been released. */
typedef struct AcquisitionResource AcquisitionResource;
struct AcquisitionResource {
    AcquisitionResource *next;
    GmElevationDemandTile tile;
    uint32_t id, active, started, obsolete, abort_pending, response;
    uint32_t error_live, error_references, error_nonempty;
};
typedef struct {
    GmElevationDemandTile tile;
    GmElevationSamples *samples;
    AcquisitionResource *error;
    uint32_t state, token;
} AcquisitionRecord;
enum { PENDING, LOADING, READY, NO_DATA, FAILED };
enum { NO_RESPONSE, SAMPLE_RESPONSE, MISSING_RESPONSE, ERROR_RESPONSE };
struct GmElevationAcquisition {
    GmElevationDemandSettings settings;
    AcquisitionRecord records[64];
    AcquisitionResource *resources, *tail, *last_error;
    uint32_t count, budget, limited, selected, unsettled, started, resource_count, last_id;
    double generation;
    double info[16];
    GmElevationAcquisitionCommand command;
};
static const double maximum_generation = 9007199254740991.0;

static AcquisitionResource *resource(GmElevationAcquisition *owner, uint32_t id) {
    for (AcquisitionResource *entry = owner->resources; entry; entry = entry->next)
        if (entry->id == id) return entry;
    return NULL;
}
static AcquisitionRecord *record(GmElevationAcquisition *owner, uint32_t token) {
    for (uint32_t i = 0; i < owner->count; ++i)
        if (owner->records[i].token == token) return owner->records + i;
    return NULL;
}
static int same_address(const GmElevationDemandTile *a, const GmElevationDemandTile *b) {
    return a->z == b->z && a->x == b->x && a->y == b->y;
}
static void error_reference(AcquisitionResource **target, AcquisitionResource *next) {
    if (*target == next) return;
    if (next) ++next->error_references;
    if (*target) --(*target)->error_references;
    *target = next;
}
static void prune(GmElevationAcquisition *owner) {
    AcquisitionResource **link = &owner->resources, *previous = NULL;
    while (*link) {
        AcquisitionResource *entry = *link;
        if (!entry->active && !entry->error_live) {
            *link = entry->next;
            if (owner->tail == entry) owner->tail = previous;
            --owner->resource_count;
            gm_elevation_free(entry, sizeof(*entry), GM_ELEVATION_OWNER_BYTES);
        } else {
            previous = entry;
            link = &entry->next;
        }
    }
}
static void cancel(GmElevationAcquisition *owner, uint32_t token) {
    if (!token) return;
    AcquisitionResource *entry = resource(owner, token);
    if (entry && entry->active) {
        entry->obsolete = 1;
        entry->abort_pending = 1;
    }
}
static int update(GmElevationAcquisition *owner, const GmElevationDemand *demand) {
    AcquisitionRecord next[64];
    uint32_t kept[64] = {0}, count = 0;
    memset(next, 0, sizeof next);
    /* Wanted order is only used for new records. Reordering survivors would
       change stable same-zoom request priority and the first public Error. */
    for (uint32_t i = 0; i < owner->count; ++i)
        for (uint32_t j = 0; j < demand->count; ++j)
            if (same_address(&owner->records[i].tile, demand->tiles + j)) {
                memcpy(next + count++, owner->records + i, sizeof(*next));
                kept[i] = 1;
                break;
            }
    int changed = count != owner->count;
    for (uint32_t j = 0; j < demand->count; ++j) {
        int found = 0;
        for (uint32_t i = 0; i < count; ++i)
            if (same_address(&next[i].tile, demand->tiles + j)) { found = 1; break; }
        if (!found) {
            memcpy(&next[count++].tile, demand->tiles + j, sizeof(*demand->tiles));
            changed = 1;
        }
    }
    if (changed && owner->generation >= maximum_generation)
        return GM_ELEVATION_ACQUISITION_CAPACITY;
    AcquisitionResource *first_error = NULL;
    for (uint32_t i = 0; i < count; ++i)
        if (next[i].error && next[i].error->error_nonempty) { first_error = next[i].error; break; }
    int different = changed || !owner->selected || owner->limited != demand->limited ||
        owner->budget != demand->budget || owner->last_error != first_error;
    error_reference(&owner->last_error, first_error);
    for (uint32_t i = 0; i < owner->count; ++i) if (!kept[i]) {
        AcquisitionRecord *old = owner->records + i;
        cancel(owner, old->token);
        gm_elevation_samples_release(old->samples);
        error_reference(&old->error, NULL);
    }
    memcpy(owner->records, next, sizeof next);
    owner->count = count; owner->budget = demand->budget;
    owner->limited = demand->limited; owner->selected = 1;
    if (changed) ++owner->generation;
    prune(owner);
    return different ? GM_ELEVATION_ACQUISITION_OK : GM_ELEVATION_ACQUISITION_UNCHANGED;
}

GmElevationAcquisition *gm_elevation_acquisition_create(const GmElevationDemandSettings *settings) {
    GmElevationDemand empty;
    if (gm_elevation_demand_prepare(settings, NULL, 0, 0, &empty)) return NULL;
    GmElevationAcquisition *owner = gm_elevation_allocate(sizeof(*owner), GM_ELEVATION_OWNER_BYTES);
    if (!owner) return NULL;
    memset(owner, 0, sizeof(*owner));
    memcpy(&owner->settings, settings, sizeof(*settings));
    owner->budget = empty.budget;
    return owner;
}
int gm_elevation_acquisition_update_requests(GmElevationAcquisition *owner,
    const GmRequests *requests, uint32_t display) {
    if (!owner) return GM_ELEVATION_ACQUISITION_INVALID;
    GmElevationDemand demand;
    if (gm_elevation_demand_from_requests(&owner->settings, requests, display, &demand))
        return GM_ELEVATION_ACQUISITION_INVALID;
    return update(owner, &demand);
}
int gm_elevation_acquisition_update_tiles(GmElevationAcquisition *owner,
    const GmRequestsTile *tiles, uint32_t count, uint32_t limited) {
    if (!owner) return GM_ELEVATION_ACQUISITION_INVALID;
    GmElevationDemand demand;
    if (gm_elevation_demand_prepare(&owner->settings, tiles, count, limited, &demand))
        return GM_ELEVATION_ACQUISITION_INVALID;
    return update(owner, &demand);
}
int gm_elevation_acquisition_pump(GmElevationAcquisition *owner) {
    if (!owner) return GM_ELEVATION_ACQUISITION_INVALID;
    uint32_t indices[4], needed = 0;
    while (needed < 4 - owner->unsettled) {
        int best = -1;
        for (uint32_t i = 0; i < owner->count; ++i) {
            if (owner->records[i].state != PENDING) continue;
            int chosen = 0;
            for (uint32_t j = 0; j < needed; ++j) if (indices[j] == i) chosen = 1;
            if (!chosen && (best < 0 || owner->records[i].tile.z < owner->records[best].tile.z))
                best = (int)i;
        }
        if (best < 0) break;
        indices[needed++] = (uint32_t)best;
    }
    if (!needed) return GM_ELEVATION_ACQUISITION_UNCHANGED;
    if (needed > UINT32_MAX - owner->last_id) return GM_ELEVATION_ACQUISITION_CAPACITY;
    AcquisitionResource *created[4];
    for (uint32_t i = 0; i < needed; ++i) {
        created[i] = gm_elevation_allocate(sizeof(*created[i]), GM_ELEVATION_OWNER_BYTES);
        if (!created[i]) {
            for (uint32_t j = 0; j < i; ++j)
                gm_elevation_free(created[j], sizeof(*created[j]), GM_ELEVATION_OWNER_BYTES);
            return GM_ELEVATION_ACQUISITION_ALLOCATION;
        }
        memset(created[i], 0, sizeof(*created[i]));
        memcpy(&created[i]->tile, &owner->records[indices[i]].tile, sizeof(created[i]->tile));
        created[i]->id = owner->last_id + i + 1;
        created[i]->active = 1;
    }
    /* No fallible work follows publication of the first resource node. */
    for (uint32_t i = 0; i < needed; ++i) {
        AcquisitionResource *entry = created[i];
        if (owner->tail) owner->tail->next = entry;
        else owner->resources = entry;
        owner->tail = entry;
        AcquisitionRecord *row = owner->records + indices[i];
        row->token = entry->id;
        row->state = LOADING;
    }
    owner->last_id += needed;
    owner->resource_count += needed;
    owner->unsettled += needed;
    return GM_ELEVATION_ACQUISITION_OK;
}
const GmElevationAcquisitionCommand *gm_elevation_acquisition_command(GmElevationAcquisition *owner) {
    if (!owner) return NULL;
    const uint32_t operations[3] = {GM_ELEVATION_ACQUISITION_ABORT,
        GM_ELEVATION_ACQUISITION_ERROR_RELEASE, GM_ELEVATION_ACQUISITION_START};
    for (unsigned i = 0; i < 3; ++i)
        for (AcquisitionResource *entry = owner->resources; entry; entry = entry->next) {
            uint32_t operation = operations[i];
            int pending = operation == GM_ELEVATION_ACQUISITION_ABORT ? entry->abort_pending != 0 :
                operation == GM_ELEVATION_ACQUISITION_ERROR_RELEASE ? entry->error_live && !entry->error_references :
                entry->active && !entry->started;
            if (!pending) continue;
            memset(&owner->command, 0, sizeof owner->command);
            owner->command.operation = operation;
            owner->command.id = entry->id;
            if (operation == GM_ELEVATION_ACQUISITION_START) {
                owner->command.z = entry->tile.z; owner->command.x = entry->tile.x; owner->command.y = entry->tile.y;
                memcpy(owner->command.bounds, entry->tile.bounds, sizeof owner->command.bounds);
            }
            return &owner->command;
        }
    return NULL;
}
int gm_elevation_acquisition_start(GmElevationAcquisition *owner, uint32_t id) {
    if (!owner || !id || id > owner->last_id) return GM_ELEVATION_ACQUISITION_INVALID;
    AcquisitionResource *entry = resource(owner, id);
    if (!entry || !entry->active) return GM_ELEVATION_ACQUISITION_DROP;
    if (entry->obsolete || !record(owner, id)) {
        if (!entry->started) gm_elevation_acquisition_settle(owner, id);
        return GM_ELEVATION_ACQUISITION_DROP;
    }
    if (entry->started) return GM_ELEVATION_ACQUISITION_UNCHANGED;
    entry->started = 1;
    ++owner->started;
    return GM_ELEVATION_ACQUISITION_OK;
}
int gm_elevation_acquisition_ack(GmElevationAcquisition *owner, uint32_t operation, uint32_t id) {
    if (!owner || !id || id > owner->last_id ||
        (operation != GM_ELEVATION_ACQUISITION_ABORT && operation != GM_ELEVATION_ACQUISITION_ERROR_RELEASE))
        return GM_ELEVATION_ACQUISITION_INVALID;
    AcquisitionResource *entry = resource(owner, id);
    if (!entry) return GM_ELEVATION_ACQUISITION_UNCHANGED;
    if (operation == GM_ELEVATION_ACQUISITION_ABORT) {
        if (!entry->abort_pending) return GM_ELEVATION_ACQUISITION_UNCHANGED;
        entry->abort_pending = 0;
    } else {
        if (!entry->error_live) return GM_ELEVATION_ACQUISITION_UNCHANGED;
        if (entry->error_references) return GM_ELEVATION_ACQUISITION_INVALID;
        entry->error_live = 0;
    }
    prune(owner);
    return GM_ELEVATION_ACQUISITION_OK;
}

static int response(GmElevationAcquisition *owner, uint32_t id, uint32_t kind,
    AcquisitionResource **entry, AcquisitionRecord **row) {
    if (!owner || !id || id > owner->last_id) return GM_ELEVATION_ACQUISITION_INVALID;
    *entry = resource(owner, id);
    if (!*entry || !(*entry)->active) return GM_ELEVATION_ACQUISITION_DROP;
    *row = record(owner, id);
    if ((*entry)->obsolete || !*row) return GM_ELEVATION_ACQUISITION_DROP;
    if (!(*entry)->started) return GM_ELEVATION_ACQUISITION_INVALID;
    if ((*entry)->response)
        return (*entry)->response == kind ? GM_ELEVATION_ACQUISITION_UNCHANGED : GM_ELEVATION_ACQUISITION_INVALID;
    return GM_ELEVATION_ACQUISITION_OK;
}
int gm_elevation_acquisition_success(GmElevationAcquisition *owner, uint32_t id, GmElevationSamples *samples) {
    AcquisitionResource *entry; AcquisitionRecord *row;
    int status = response(owner, id, SAMPLE_RESPONSE, &entry, &row);
    if (status) return status;
    const double *info = gm_elevation_samples_info(samples);
    if (!info || info[0] != owner->settings.tile_size || info[1] != owner->settings.tile_size)
        return GM_ELEVATION_ACQUISITION_INVALID;
    if (owner->generation >= maximum_generation || !gm_elevation_samples_retain(samples))
        return GM_ELEVATION_ACQUISITION_CAPACITY;
    GmElevationSamples *previous = row->samples;
    row->samples = samples;
    row->state = info[3] ? READY : NO_DATA;
    error_reference(&row->error, NULL);
    entry->response = SAMPLE_RESPONSE;
    ++owner->generation;
    gm_elevation_samples_release(previous);
    prune(owner);
    return GM_ELEVATION_ACQUISITION_OK;
}
int gm_elevation_acquisition_missing(GmElevationAcquisition *owner, uint32_t id) {
    AcquisitionResource *entry; AcquisitionRecord *row;
    int status = response(owner, id, MISSING_RESPONSE, &entry, &row);
    if (status) return status;
    if (owner->generation >= maximum_generation) return GM_ELEVATION_ACQUISITION_CAPACITY;
    row->state = NO_DATA;
    error_reference(&row->error, NULL);
    entry->response = MISSING_RESPONSE;
    ++owner->generation;
    prune(owner);
    return GM_ELEVATION_ACQUISITION_OK;
}
int gm_elevation_acquisition_failure(GmElevationAcquisition *owner, uint32_t id, uint32_t nonempty) {
    if (nonempty > 1) return GM_ELEVATION_ACQUISITION_INVALID;
    AcquisitionResource *entry; AcquisitionRecord *row;
    int status = response(owner, id, ERROR_RESPONSE, &entry, &row);
    if (status) return status;
    entry->error_live = 1;
    entry->error_nonempty = nonempty;
    error_reference(&row->error, entry);
    error_reference(&owner->last_error, entry);
    row->state = FAILED;
    entry->response = ERROR_RESPONSE;
    prune(owner);
    return GM_ELEVATION_ACQUISITION_OK;
}
int gm_elevation_acquisition_settle(GmElevationAcquisition *owner, uint32_t id) {
    if (!owner || !id || id > owner->last_id) return GM_ELEVATION_ACQUISITION_INVALID;
    AcquisitionResource *entry = resource(owner, id);
    if (!entry || !entry->active) return GM_ELEVATION_ACQUISITION_UNCHANGED;
    AcquisitionRecord *row = record(owner, id);
    if (row) {
        row->token = 0;
        if (row->state == LOADING) row->state = PENDING;
    }
    --owner->unsettled;
    if (entry->started) --owner->started;
    entry->active = entry->abort_pending = 0;
    prune(owner);
    return GM_ELEVATION_ACQUISITION_OK;
}
int gm_elevation_acquisition_retry(GmElevationAcquisition *owner) {
    if (!owner) return GM_ELEVATION_ACQUISITION_INVALID;
    if (owner->generation >= maximum_generation) return GM_ELEVATION_ACQUISITION_CAPACITY;
    for (uint32_t i = 0; i < owner->count; ++i) {
        AcquisitionRecord *row = owner->records + i;
        cancel(owner, row->token);
        row->token = 0;
        row->state = PENDING;
        error_reference(&row->error, NULL);
    }
    error_reference(&owner->last_error, NULL);
    ++owner->generation;
    prune(owner);
    return GM_ELEVATION_ACQUISITION_OK;
}
GmElevationTiles *gm_elevation_acquisition_create_tiles(GmElevationAcquisition *owner,
    const GmElevationTiles *previous, double *generation) {
    if (!owner || !generation) return NULL;
    uint32_t xyz[192]; double bounds[256]; GmElevationSamples *inputs[64];
    for (uint32_t i = 0; i < owner->count; ++i) {
        const AcquisitionRecord *row = owner->records + i;
        xyz[3*i] = row->tile.z; xyz[3*i+1] = row->tile.x; xyz[3*i+2] = row->tile.y;
        memcpy(bounds + 4*i, row->tile.bounds, sizeof row->tile.bounds);
        inputs[i] = row->samples;
    }
    GmElevationTiles *tiles = gm_elevation_tiles_create(previous,
        owner->settings.tile_size, owner->settings.tile_size, owner->settings.scheme,
        owner->settings.location, xyz, bounds, inputs, owner->count);
    if (tiles) *generation = owner->generation;
    return tiles;
}
const double *gm_elevation_acquisition_info(GmElevationAcquisition *owner) {
    if (!owner) return NULL;
    double *info = owner->info;
    memset(info, 0, sizeof owner->info);
    info[0] = owner->count; info[1] = owner->budget; info[2] = owner->limited;
    for (uint32_t i = 0; i < owner->count; ++i) {
        const AcquisitionRecord *row = owner->records + i;
        if (row->state == PENDING || row->state == LOADING) ++info[3];
        if (row->samples) {
            const double *sample = gm_elevation_samples_info(row->samples);
            info[4] += sample[3] != 0;
            info[9] += sample[6];
        }
        info[5] += row->state == NO_DATA;
        info[6] += row->state == FAILED;
    }
    info[7] = owner->unsettled; info[8] = owner->started;
    info[10] = owner->last_error ? owner->last_error->id : 0;
    info[11] = owner->generation; info[12] = owner->selected;
    info[13] = owner->resource_count;
    info[14] = (double)sizeof(*owner) + (double)owner->resource_count * sizeof(AcquisitionResource);
    for (AcquisitionResource *entry = owner->resources; entry; entry = entry->next) {
        info[15] += entry->abort_pending != 0;
        info[15] += entry->error_live && !entry->error_references;
        info[15] += entry->active && !entry->started;
    }
    return info;
}
void gm_elevation_acquisition_destroy(GmElevationAcquisition *owner) {
    if (!owner) return;
    for (uint32_t i = 0; i < owner->count; ++i)
        gm_elevation_samples_release(owner->records[i].samples);
    AcquisitionResource *entry = owner->resources;
    while (entry) {
        AcquisitionResource *next = entry->next;
        gm_elevation_free(entry, sizeof(*entry), GM_ELEVATION_OWNER_BYTES);
        entry = next;
    }
    gm_elevation_free(owner, sizeof(*owner), GM_ELEVATION_OWNER_BYTES);
}
