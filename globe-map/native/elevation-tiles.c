// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "elevation-tiles.h"
#include "elevation-halo.h"
#include "elevation-samples-internal.h"
#include <math.h>
#include <stddef.h>
#include <string.h>

typedef struct {
    uint32_t z, x, y;
    int32_t parent;
    double bounds[4];
    GmElevationSamples *input; /* One owned lease, including duplicate row inputs. */
    GmElevationSamples *neighbors[9]; /* Borrowed from this snapshot's input leases. */
    GmHeightGrid *grid; /* Independent untransferred descriptor. */
    GmElevationSamples *output; /* Borrowed through grid's retained payload lease. */
    uint32_t reused;
} ElevationTile;

struct GmElevationTiles {
    uint32_t width, height, count, prepared;
    GmTilingScheme scheme;
    GmHeightLocation location;
    int status;
    uint32_t missing_inputs, valid_inputs, input_valid_samples;
    uint32_t output_grids, output_valid_samples, reused_grids;
    uint32_t validations, halo_grids, copied_interior, copied_boundary;
    size_t logical_bytes, input_reference_bytes, metadata_bytes;
    GmElevationHalo *halo; /* At most one partially copied row. */
    double info[20], tile_info[20];
    ElevationTile tiles[];
};

static int valid_bounds(GmTilingScheme scheme, const double *bounds) {
    for (unsigned i=0;i<4;++i) if (!isfinite(bounds[i])) return 0;
    double latitude=scheme==GM_WEB_MERCATOR ? 85.0511287798066 : 90;
    return bounds[0]>=-180 && bounds[0]<180 && bounds[2]>bounds[0] &&
        bounds[2]<=bounds[0]+360 && bounds[1]>bounds[3] &&
        bounds[1]<=latitude && bounds[3]>=-latitude;
}

static int tile_index(const GmElevationTiles *owner, uint32_t z, uint32_t x, uint32_t y) {
    for (uint32_t i=0;i<owner->count;++i) {
        const ElevationTile *tile=owner->tiles+i;
        if (tile->z==z && tile->x==x && tile->y==y) return (int)i;
    }
    return -1;
}

static void select_neighbors(GmElevationTiles *owner, ElevationTile *tile) {
    if (owner->location==GM_HEIGHT_NODES) { tile->neighbors[4]=tile->input; return; }
    uint32_t rows=1u<<tile->z, columns=rows*(owner->scheme==GM_EQUIRECTANGULAR ? 2u : 1u);
    for (int dy=-1;dy<=1;++dy) for (int dx=-1;dx<=1;++dx) {
        int32_t y=(int32_t)tile->y+dy;
        if (y<0 || (uint32_t)y>=rows) continue;
        uint32_t x=(uint32_t)((int32_t)tile->x+(int32_t)columns+dx)%columns;
        int index=tile_index(owner,tile->z,x,(uint32_t)y);
        /* Keep each direction: zoom-zero wrapping can select one input repeatedly. */
        if (index>=0) tile->neighbors[(dy+1)*3+dx+1]=owner->tiles[index].input;
    }
}

GmElevationTiles *gm_elevation_tiles_create(const GmElevationTiles *previous,
    uint32_t width, uint32_t height, GmTilingScheme scheme, GmHeightLocation location,
    const uint32_t *xyz, const double *bounds, GmElevationSamples *const *inputs, uint32_t count) {
    if ((previous && previous->status!=1) || width<2 || width>1024 || height<2 || height>1024 ||
        (scheme!=GM_WEB_MERCATOR && scheme!=GM_EQUIRECTANGULAR) ||
        (location!=GM_HEIGHT_NODES && location!=GM_HEIGHT_CELL_CENTERS) || count>64 ||
        (count && (!xyz || !bounds || !inputs))) return NULL;
    uint32_t halo=location==GM_HEIGHT_CELL_CENTERS ? 2u : 0u;
    size_t payload=(size_t)(width+2*halo)*(height+2*halo)*5;
    if (count && payload>(24u*1024u*1024u)/count) return NULL;
    for (uint32_t i=0;i<count;++i) {
        uint32_t z=xyz[3*i], x=xyz[3*i+1], y=xyz[3*i+2];
        if (z>22) return NULL;
        uint32_t rows=1u<<z, columns=rows*(scheme==GM_EQUIRECTANGULAR ? 2u : 1u);
        if (x>=columns || y>=rows || !valid_bounds(scheme,bounds+4*i)) return NULL;
        for (uint32_t j=0;j<i;++j)
            if (xyz[3*j]==z && xyz[3*j+1]==x && xyz[3*j+2]==y) return NULL;
        if (inputs[i]) {
            const double *info=gm_elevation_samples_info(inputs[i]);
            if (!info || info[0]!=width || info[1]!=height) return NULL;
        }
    }
    size_t bytes=sizeof(GmElevationTiles)+(size_t)count*sizeof(ElevationTile);
    GmElevationTiles *owner=gm_elevation_allocate(bytes,GM_ELEVATION_OWNER_BYTES);
    if (!owner) return NULL;
    memset(owner,0,bytes);
    owner->width=width; owner->height=height; owner->scheme=scheme; owner->location=location;
    owner->count=count; owner->logical_bytes=payload*count; owner->metadata_bytes=bytes;
    for (uint32_t i=0;i<count;++i) {
        ElevationTile *tile=owner->tiles+i;
        tile->z=xyz[3*i]; tile->x=xyz[3*i+1]; tile->y=xyz[3*i+2]; tile->parent=-1;
        memcpy(tile->bounds,bounds+4*i,sizeof(tile->bounds));
        if (!inputs[i]) { ++owner->missing_inputs; continue; }
        if (!gm_elevation_samples_retain(inputs[i])) { gm_elevation_tiles_destroy(owner); return NULL; }
        tile->input=inputs[i];
        const double *info=gm_elevation_samples_info(tile->input);
        owner->valid_inputs+=info[3]!=0;
        owner->input_valid_samples+=(uint32_t)info[3];
        owner->input_reference_bytes+=(size_t)info[6];
    }
    int compatible=previous && previous->width==width && previous->height==height &&
        previous->scheme==scheme && previous->location==location;
    for (uint32_t i=0;i<count;++i) {
        ElevationTile *tile=owner->tiles+i;
        for (uint32_t j=0;j<count;++j) {
            const ElevationTile *parent=owner->tiles+j;
            if (parent->z>=tile->z) continue;
            uint32_t shift=tile->z-parent->z;
            if ((tile->x>>shift)==parent->x && (tile->y>>shift)==parent->y &&
                (tile->parent<0 || parent->z>owner->tiles[tile->parent].z)) tile->parent=(int32_t)j;
        }
        select_neighbors(owner,tile);
        if (!tile->input || !compatible) continue;
        int index=tile_index(previous,tile->z,tile->x,tile->y);
        if (index<0) continue;
        const ElevationTile *old=previous->tiles+index;
        if (!old->grid || memcmp(tile->bounds,old->bounds,sizeof(tile->bounds))) continue;
        int same=1;
        for (unsigned j=0;j<9;++j) if (tile->neighbors[j]!=old->neighbors[j]) { same=0; break; }
        if (!same) continue;
        /* Every input is retained before looking at previous. Cloning gives the
           output an independent payload lease without retaining the old snapshot. */
        tile->grid=gm_height_grid_clone_shared(old->grid);
        if (!tile->grid) { gm_elevation_tiles_destroy(owner); return NULL; }
        tile->output=old->output; tile->reused=1; ++owner->reused_grids;
    }
    return owner;
}

static void prepared_row(GmElevationTiles *owner, const ElevationTile *tile) {
    if (tile->grid) {
        ++owner->output_grids;
        owner->output_valid_samples+=(uint32_t)gm_elevation_samples_info(tile->output)[3];
    }
    ++owner->prepared;
}

int gm_elevation_tiles_step(GmElevationTiles *owner, uint32_t max_samples) {
    if (!owner || !max_samples) return -4;
    if (owner->status) return owner->status;
    int validated=0;
    while (owner->prepared<owner->count) {
        ElevationTile *tile=owner->tiles+owner->prepared;
        if (!tile->input || tile->reused) { prepared_row(owner,tile); continue; }
        if (validated) break;
        GmElevationSamples *output=tile->input;
        uint32_t halo=owner->location==GM_HEIGHT_CELL_CENTERS ? 2u : 0u;
        if (halo) {
            if (!owner->halo) {
                owner->halo=gm_elevation_halo_create(tile->neighbors);
                if (!owner->halo) return owner->status=-3;
                ++owner->halo_grids;
            }
            const double *progress=gm_elevation_halo_info(owner->halo);
            uint32_t interior=(uint32_t)progress[5], boundary=(uint32_t)progress[6];
            int status=gm_elevation_halo_step(owner->halo,max_samples);
            progress=gm_elevation_halo_info(owner->halo);
            owner->copied_interior+=(uint32_t)progress[5]-interior;
            owner->copied_boundary+=(uint32_t)progress[6]-boundary;
            if (!status) return 0;
            if (status<0) return owner->status=-3;
            output=gm_elevation_halo_take(owner->halo);
            gm_elevation_halo_destroy(owner->halo); owner->halo=NULL;
        }
        ++owner->validations;
        tile->grid=gm_height_grid_from_samples(output,owner->width,owner->height,
            owner->scheme,owner->location,halo,tile->bounds);
        if (tile->grid) tile->output=output;
        /* A successful descriptor now supports the borrowed output pointer.
           Release the temporary halo result on either success or rejection. */
        if (halo) gm_elevation_samples_release(output);
        if (!tile->grid) return owner->status=-3;
        validated=1; prepared_row(owner,tile);
    }
    if (owner->prepared==owner->count) owner->status=1;
    return owner->status;
}

const double *gm_elevation_tiles_info(GmElevationTiles *owner) {
    if (!owner) return NULL;
    double *p=owner->info;
    p[0]=owner->width; p[1]=owner->height; p[2]=owner->scheme; p[3]=owner->location;
    p[4]=owner->count; p[5]=owner->prepared; p[6]=owner->status;
    p[7]=owner->missing_inputs; p[8]=owner->valid_inputs; p[9]=owner->input_valid_samples;
    p[10]=owner->output_grids; p[11]=owner->output_valid_samples; p[12]=owner->reused_grids;
    p[13]=owner->validations; p[14]=owner->halo_grids; p[15]=owner->copied_interior; p[16]=owner->copied_boundary;
    p[17]=(double)owner->logical_bytes; p[18]=(double)owner->input_reference_bytes; p[19]=(double)owner->metadata_bytes;
    return p;
}

const double *gm_elevation_tiles_tile_info(GmElevationTiles *owner, uint32_t index) {
    if (!owner || index>=owner->count) return NULL;
    const ElevationTile *tile=owner->tiles+index;
    int prepared=index<owner->prepared;
    const double *input=gm_elevation_samples_info(tile->input);
    const double *output=prepared ? gm_elevation_samples_info(tile->output) : NULL;
    uint32_t halo=owner->location==GM_HEIGHT_CELL_CENTERS ? 2u : 0u;
    double *p=owner->tile_info;
    p[0]=tile->z; p[1]=tile->x; p[2]=tile->y; p[3]=tile->parent;
    memcpy(p+4,tile->bounds,sizeof(tile->bounds));
    p[8]=prepared; p[9]=input!=NULL; p[10]=input ? input[3] : 0;
    p[11]=output!=NULL; p[12]=output ? output[3] : 0; p[13]=tile->reused;
    p[14]=halo; p[15]=owner->width+2*halo; p[16]=owner->height+2*halo;
    p[17]=(owner->width+2*halo)*(owner->height+2*halo);
    p[18]=output ? output[4] : 0; p[19]=output ? output[5] : 0;
    return p;
}

GmElevationSamples *gm_elevation_tiles_samples(const GmElevationTiles *owner, uint32_t index) {
    return owner && owner->status==1 && index<owner->count ? owner->tiles[index].output : NULL;
}

GmHeightGrid *gm_elevation_tiles_clone_grid(const GmElevationTiles *owner, uint32_t index) {
    return owner && owner->status==1 && index<owner->count ? gm_height_grid_clone_shared(owner->tiles[index].grid) : NULL;
}

void gm_elevation_tiles_destroy(GmElevationTiles *owner) {
    if (!owner) return;
    gm_elevation_halo_destroy(owner->halo);
    for (uint32_t i=0;i<owner->count;++i) {
        gm_height_grid_destroy(owner->tiles[i].grid);
        gm_elevation_samples_release(owner->tiles[i].input);
    }
    gm_elevation_free(owner,owner->metadata_bytes,GM_ELEVATION_OWNER_BYTES);
}
