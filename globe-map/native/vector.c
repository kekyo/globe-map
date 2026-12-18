// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "vector.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

// Every shape, index, output and temporary topology allocation uses the same
// ledger. The size header preserves alignment for the stored doubles on WASM32.
typedef union { size_t bytes; double alignment; } Allocation;
static double observations[5];
const double *gm_vector_observe(int reset_peak) {
    if (reset_peak) observations[1] = observations[0];
    return observations;
}
static void charge(size_t previous, size_t next) {
    observations[0] += (double)next - (double)previous;
    observations[1] = fmax(observations[1], observations[0]);
}
static void *vector_resize(void *pointer, size_t bytes) {
    if (bytes > SIZE_MAX-sizeof(Allocation)) return NULL;
    Allocation *old = pointer ? (Allocation *)pointer-1 : NULL;
    size_t previous = old ? old->bytes : 0;
    Allocation *next = realloc(old, sizeof(Allocation)+bytes);
    if (!next) return NULL;
    next->bytes = bytes;
    charge(previous,bytes);
    return next+1;
}
static void *vector_alloc(size_t bytes) { return vector_resize(NULL,bytes); }
static void *vector_calloc(size_t count, size_t width) {
    if (width && count > SIZE_MAX/width) return NULL;
    size_t bytes = count*width;
    void *pointer = vector_alloc(bytes);
    if (pointer) memset(pointer,0,bytes);
    return pointer;
}
static void vector_free(void *pointer) {
    if (!pointer) return;
    Allocation *header=(Allocation *)pointer-1;
    charge(header->bytes,0);
    free(header);
}

#define VERTEX_LIMIT 250000u
#define PRIMITIVE_LIMIT 500000u
#define POLYGON_WORK_LIMIT 16000000
typedef struct { double x, y; } Position;
typedef struct {
    Position a, b, c, d;
    double west, south, east, north;
    uint32_t kind, feature, part;
    int first, last;
} Primitive;
typedef struct {
    double west, south, east, north;
    uint32_t start, count, left, right;
} Node;
struct GmVector {
    uint32_t vertices, paths, count, capacity, node_count;
    uint32_t tile_x, tile_y, extent;
    double tile_span;
    uint8_t *edge_flags, *metadata;
    double *coordinates, *path_offsets;
    int measured;
    uint32_t *descriptors;
    Primitive *primitives;
    Node *nodes;
};

struct GmVectorOutput {
    uint32_t selected, capacity;
    float *packet;
};
GmVectorOutput *gm_vector_output_create(void) {
    return vector_calloc(1, sizeof(GmVectorOutput));
}
void gm_vector_output_destroy(GmVectorOutput *output) {
    if (!output) return;
    vector_free(output->packet);
    vector_free(output);
}
void gm_vector_destroy(GmVector *v) {
    if (!v) return;
    vector_free(v->coordinates);
    vector_free(v->path_offsets);
    vector_free(v->edge_flags);
    vector_free(v->metadata);
    vector_free(v->descriptors);
    vector_free(v->primitives);
    vector_free(v->nodes);
    vector_free(v);
}
GmVector *gm_vector_create(uint32_t vertices, uint32_t paths) {
    if (vertices > VERTEX_LIMIT || paths > VERTEX_LIMIT) return NULL;
    GmVector *v = vector_calloc(1, sizeof(*v));
    if (!v) return NULL;
    v->vertices = vertices;
    v->paths = paths;
    v->coordinates = vector_calloc((size_t)vertices * 3, sizeof(double));
    v->descriptors = vector_calloc((size_t)paths * 4, sizeof(uint32_t));
    if ((vertices && !v->coordinates) || (paths && !v->descriptors)) {
        gm_vector_destroy(v);
        return NULL;
    }
    return v;
}
double *gm_vector_coordinates(GmVector *v) { return v->coordinates; }
uint32_t *gm_vector_paths(GmVector *v) { return v->descriptors; }
double *gm_vector_path_offsets(GmVector *v) {
    if (!v->path_offsets) v->path_offsets=vector_calloc(v->paths,sizeof(double));
    return v->path_offsets;
}
const float *gm_vector_packet(const GmVectorOutput *output) { return output->packet; }
int gm_vector_project(GmVector *v, uint32_t z, uint32_t x, uint32_t y, uint32_t extent) {
    if (!v || z>22 || x>=(1u<<z) || y>=(1u<<z) || !extent || extent>(1u<<30)) return 0;
    v->tile_x=x; v->tile_y=y; v->extent=extent; v->tile_span=360.0/(1u<<z);
    return 1;
}
uint8_t *gm_vector_edge_flags(GmVector *v) {
    if (!v->edge_flags) v->edge_flags=vector_alloc(v->vertices);
    return v->edge_flags;
}
uint8_t *gm_vector_metadata(GmVector *v, uint32_t bytes) {
    if (v->metadata || bytes>32u*1024*1024) return NULL;
    v->metadata=vector_alloc(bytes);
    return v->metadata;
}

static double longitude(double value) {
    double x = fmod(value, 360.0);
    return x < -180 ? x + 360 : x > 180 ? x - 360 : x;
}
static int primitive(GmVector *v, Primitive p) {
    if (v->count == v->capacity) {
        if (v->capacity == PRIMITIVE_LIMIT) return -1;
        uint32_t capacity = v->capacity ? v->capacity * 2 : 16;
        if (capacity > PRIMITIVE_LIMIT) capacity = PRIMITIVE_LIMIT;
        Primitive *next = vector_resize(v->primitives, sizeof(*next) * capacity);
        if (!next) return -1;
        v->primitives = next;
        v->capacity = capacity;
    }
    p.west = fmin(p.a.x, p.b.x); p.east = fmax(p.a.x, p.b.x);
    p.south = fmin(p.a.y, p.b.y); p.north = fmax(p.a.y, p.b.y);
    if (p.kind == 3) {
        p.west = fmin(p.west, p.c.x); p.east = fmax(p.east, p.c.x);
        p.south = fmin(p.south, p.c.y); p.north = fmax(p.north, p.c.y);
    }
    double center = (p.west + p.east) / 2, shift = longitude(center) - center;
    p.a.x += shift; p.b.x += shift; p.d.x += shift;
    if (p.kind==3) p.c.x += shift;
    p.west += shift; p.east += shift;
    v->primitives[v->count++] = p;
    return 1;
}
// Sort compact keys once in Morton order, then pack neighbouring groups into
// an index. Exact double bounds are retained for every selection, even when
// long edges span multiple cells or several centres receive the same key.
typedef struct { uint32_t key, source; } SpatialKey;
#define LEAF_SIZE 16u

static uint32_t interleave_byte(uint32_t x) {
    x = (x | (x << 4)) & 0x0f0fu;
    x = (x | (x << 2)) & 0x3333u;
    return (x | (x << 1)) & 0x5555u;
}
static void sort_key_byte(const SpatialKey *from, SpatialKey *to, uint32_t count, uint32_t shift) {
    uint32_t offsets[256] = {0};
    for (uint32_t i = 0; i < count; i++) offsets[(from[i].key >> shift) & 255u]++;
    uint32_t start = 0;
    for (uint32_t k = 0; k < 256; k++) {
        uint32_t next = start + offsets[k];
        offsets[k] = start;
        start = next;
    }
    for (uint32_t i = 0; i < count; i++) to[offsets[(from[i].key >> shift) & 255u]++] = from[i];
}
static int order_primitives(Primitive *items, uint32_t count) {
    double west = items[0].west + items[0].east, east = west;
    double south = items[0].south + items[0].north, north = south;
    for (uint32_t i = 1; i < count; i++) {
        double x = items[i].west + items[i].east, y = items[i].south + items[i].north;
        west = fmin(west, x); east = fmax(east, x);
        south = fmin(south, y); north = fmax(north, y);
    }
    SpatialKey *keys = vector_alloc(count * sizeof(*keys));
    SpatialKey *scratch = vector_alloc(count * sizeof(*scratch));
    if (!keys || !scratch) { vector_free(keys); vector_free(scratch); return 0; }
    for (uint32_t i = 0; i < count; i++) {
        double x = items[i].west + items[i].east, y = items[i].south + items[i].north;
        uint32_t col = east > west ? (uint32_t)(255.0 * ((x - west) / (east - west))) : 0;
        uint32_t row = north > south ? (uint32_t)(255.0 * ((y - south) / (north - south))) : 0;
        keys[i] = (SpatialKey){interleave_byte(col) | (interleave_byte(row) << 1), i};
    }
    sort_key_byte(keys, scratch, count, 0);
    sort_key_byte(scratch, keys, count, 8);
    vector_free(scratch);
    // Apply the permutation in place so building a tile never duplicates its
    // full primitive array. Each source slot is consumed just once.
    for (uint32_t i = 0; i < count; i++) {
        if (keys[i].source == i) continue;
        Primitive first = items[i];
        uint32_t dest = i;
        while (keys[dest].source != i) {
            uint32_t source = keys[dest].source;
            items[dest] = items[source];
            keys[dest].source = dest;
            dest = source;
        }
        items[dest] = first;
        keys[dest].source = dest;
    }
    vector_free(keys);
    return 1;
}
static uint32_t index_leaves(GmVector *v, uint32_t start, uint32_t leaves) {
    uint32_t id = v->node_count++;
    Node *n = v->nodes + id;
    if (leaves == 1) {
        const Primitive *p = v->primitives + start;
        uint32_t remaining = v->count - start;
        *n = (Node){.west=p->west, .south=p->south, .east=p->east, .north=p->north,
                    .start=start, .count=remaining < LEAF_SIZE ? remaining : LEAF_SIZE};
        for (uint32_t i = 1; i < n->count; i++) {
            n->west = fmin(n->west, p[i].west); n->east = fmax(n->east, p[i].east);
            n->south = fmin(n->south, p[i].south); n->north = fmax(n->north, p[i].north);
        }
    } else {
        uint32_t half = leaves / 2;
        n->count = 0;
        n->left = index_leaves(v, start, half);
        n->right = index_leaves(v, start + half * LEAF_SIZE, leaves - half);
        const Node *left = v->nodes + n->left, *right = v->nodes + n->right;
        n->west = fmin(left->west, right->west); n->east = fmax(left->east, right->east);
        n->south = fmin(left->south, right->south); n->north = fmax(left->north, right->north);
    }
    return id;
}
typedef struct {
    Position *p;
    uint8_t *flags;
    uint32_t n;
    double west, east, south, north;
} Path;
typedef struct { const Position *low, *high; } Edge;
typedef struct { double left, right, mid; } Crossing;

static int read_path(const GmVector *v, uint32_t part, Path *path) {
    const uint32_t *d = v->descriptors + 4 * part;
    uint32_t start = d[2], count = d[3];
    int ring = d[1] != 0;
    if (count < (ring ? 4u : 2u)) return 0;
    path->p = vector_alloc(sizeof(Position) * count);
    if (v->edge_flags) path->flags=vector_alloc(count);
    if (!path->p || (v->edge_flags && !path->flags)) return -1;
    for (uint32_t i = 0; i < count; i++) {
        const double *in = v->coordinates + 3 * (start + i);
        if (!isfinite(in[0]) || !isfinite(in[1]) || isinf(in[2])) return 0;
        Position p;
        if (v->extent) {
            // Clipping a buffered line at the tile boundary can yield a fractional
            // ordinate. Ring topology and producer vertices still use integer inputs.
            int cut = !ring && (i==0 || i+1==count) &&
                (in[0]==0 || in[1]==0 || in[0]==v->extent || in[1]==v->extent);
            for (int j=0; j<2; j++)
                if (in[j]<INT32_MIN || in[j]>INT32_MAX || (!cut && trunc(in[j])!=in[j])) return 0;
            p=(Position){(v->tile_x+in[0]/v->extent)*v->tile_span-180,
                180-(v->tile_y+in[1]/v->extent)*v->tile_span};
        } else {
            if (fabs(in[1])>90) return 0;
            if (ring && fabs(in[1])==90) return -2;
            p=(Position){longitude(in[0]),in[1]};
        }
        uint8_t flags=v->edge_flags ? v->edge_flags[start+i] : 1;
        if (flags>7) return 0;
        if (path->n) {
            Position last = path->p[path->n - 1];
            if (!v->extent) p.x = last.x + longitude(p.x - last.x);
            if (p.x == last.x && p.y == last.y) {
                if (path->flags) path->flags[path->n-1]=flags;
                continue;
            }
        }
        if (path->flags) path->flags[path->n]=flags;
        path->p[path->n++] = p;
    }
    if (!ring) return path->n >= 2;
    const double *a = v->coordinates + 3 * start, *b = a + 3 * (count - 1);
    if (a[0] != b[0] || a[1] != b[1] || !(a[2] == b[2] || (isnan(a[2]) && isnan(b[2])))) return 0;
    if (path->n < 4) return 0;
    // A ring winding around a pole has no single regional longitude chart.
    if (fabs(path->p[0].x - path->p[path->n - 1].x) > 1e-8) return -2;
    path->p[--path->n] = path->p[0];
    return 1;
}

static double orient(Position a, Position b, Position c) {
    return (b.x-a.x)*(c.y-a.y) - (b.y-a.y)*(c.x-a.x);
}
static int on_segment(Position p, Position a, Position b) {
    return p.x >= fmin(a.x,b.x) && p.x <= fmax(a.x,b.x)
        && p.y >= fmin(a.y,b.y) && p.y <= fmax(a.y,b.y);
}
static int intersect(Position a, Position b, Position c, Position d, int allow_touch) {
    double ac = orient(a,b,c), ad = orient(a,b,d), ca = orient(c,d,a), cb = orient(c,d,b);
    if (!allow_touch && ((!ac && on_segment(c,a,b)) || (!ad && on_segment(d,a,b))
        || (!ca && on_segment(a,c,d)) || (!cb && on_segment(b,c,d)))) return 1;
    return ((ac < 0 && ad > 0) || (ac > 0 && ad < 0)) && ((ca < 0 && cb > 0) || (ca > 0 && cb < 0));
}
// A quantized hole can touch its exterior at its first vertex. Classify its
// first off-boundary point (including edge midpoints for corner-to-corner cuts).
static int ring_location(const Path *outer, const Path *ring, int projected, int *remaining) {
    for (uint32_t i=0; i<ring->n; i++) {
        Position a=ring->p[i], b=ring->p[(i+1)%ring->n];
        Position probes[2]={a,{(a.x+b.x)/2,(a.y+b.y)/2}};
        for (uint32_t p=0; p<2; p++) {
            Position point=probes[p];
            if (point.x < outer->west || point.x > outer->east ||
                point.y < outer->south || point.y > outer->north) return 0;
            int parity=0, boundary=0;
            for (uint32_t j=0; j<outer->n; j++) {
                if (--*remaining < 0) return -2;
                Position c=outer->p[j], d=outer->p[(j+1)%outer->n];
                if (projected && !orient(c,d,point) && on_segment(point,c,d)) { boundary=1; break; }
                if ((c.y > point.y) != (d.y > point.y) &&
                    point.x < c.x+(point.y-c.y)*(d.x-c.x)/(d.y-c.y)) parity ^= 1;
            }
            if (!boundary) return parity;
        }
    }
    return -1;
}
static int prepare_rings(Path *rings, uint32_t count, int projected, int *remaining) {
    for (uint32_t k = 0; k < count; k++) {
        Path *r = rings+k;
        // Put holes in the same periodic copy as the exterior before testing edges.
        double shift = projected ? 0 : 360.0 * round((rings[0].p[0].x - r->p[0].x)/360.0);
        for (uint32_t i=0; i<r->n; i++) r->p[i].x += shift;
        r->west = r->east = r->p[0].x;
        r->south = r->north = r->p[0].y;
        double area = 0;
        for (uint32_t i=0; i<r->n; i++) {
            Position a = r->p[i], b = r->p[(i+1)%r->n], c = r->p[(i+2)%r->n];
            r->west = fmin(r->west,a.x); r->east = fmax(r->east,a.x);
            r->south = fmin(r->south,a.y); r->north = fmax(r->north,a.y);
            area += orient(r->p[0],a,b);
            // Collinear consecutive edges may proceed forward, but not double back.
            if (!projected && !orient(a,b,c) && (b.x-a.x)*(c.x-b.x)+(b.y-a.y)*(c.y-b.y)<0) return 0;
        }
        if (!projected && r->east - r->west >= 180.0) return -2;
        if (!area) return 0;
        for (uint32_t h=0; h<k; h++) {
            if (--*remaining < 0) return -1;
            const Path *other=rings+h;
            if (h && (r->east < other->west || r->west > other->east ||
                      r->north < other->south || r->south > other->north)) continue;
            int location=ring_location(other,r,projected,remaining);
            if (location == -2) return -1;
            if (h == 0 ? location == 0 : location > 0) return 0;
            if (h) {
                location=ring_location(r,other,projected,remaining);
                if (location == -2) return -1;
                if (location > 0) return 0;
            }
        }
    }
    return 1;
}
static int by_number(const void *a, const void *b) {
    double x = *(const double *)a, y = *(const double *)b;
    return (x>y)-(x<y);
}
static int by_mid(const void *a, const void *b) {
    double x = ((const Crossing *)a)->mid, y = ((const Crossing *)b)->mid;
    return (x>y)-(x<y);
}
static int by_low(const void *a, const void *b) {
    double x=((const Edge *)a)->low->y, y=((const Edge *)b)->low->y;
    return (x>y)-(x<y);
}
static int edges_intersect(Edge a, Edge b, int projected) {
    // Adjacent edges share a vertex in the same ring. Coincident coordinates
    // in separate rings still follow the normal projected/geographic touch rules.
    if (a.low==b.low || a.low==b.high || a.high==b.low || a.high==b.high) return 0;
    if (fmax(a.low->x,a.high->x)<fmin(b.low->x,b.high->x) ||
        fmax(b.low->x,b.high->x)<fmin(a.low->x,a.high->x)) return 0;
    return intersect(*a.low,*a.high,*b.low,*b.high,projected);
}
static int append_face(GmVector *v, uint32_t feature, Position a, Position b, Position c) {
    if (!orient(a,b,c)) return 1;
    return primitive(v, (Primitive){.a=a,.b=b,.c=c,.feature=feature,.kind=3});
}
static int tessellate(GmVector *v, uint32_t feature, Path *rings, uint32_t count, uint32_t vertices, int *remaining) {
    if (count == 1 && vertices <= 4) {
        const Position *p = rings[0].p;
        if (vertices == 3) return append_face(v, feature, p[0], p[1], p[2]);
        // Four strictly equal turn directions prove a simple convex quad.
        // Other rings still need the intersection and parity checks below.
        double turn = orient(p[0], p[1], p[2]);
        int convex = turn != 0;
        for (uint32_t i = 1; convex && i < 4; i++) {
            double next = orient(p[i], p[(i + 1) % 4], p[(i + 2) % 4]);
            convex = turn > 0 ? next > 0 : next < 0;
        }
        if (convex) {
            if (append_face(v, feature, p[0], p[1], p[2]) < 0) return -1;
            return append_face(v, feature, p[0], p[2], p[3]);
        }
    }
    double *levels = vector_alloc(sizeof(double)*vertices);
    Edge *edges = vector_alloc(sizeof(Edge)*vertices);
    const Edge **active = vector_alloc(sizeof(*active)*vertices);
    Crossing *crossings = vector_alloc(sizeof(Crossing)*vertices);
    int status = -1;
    if (!levels || !edges || !active || !crossings) goto done;
    uint32_t n = 0;
    for (uint32_t k=0; k<count; k++) for (uint32_t i=0; i<rings[k].n; i++) {
        const Position *a=rings[k].p+i, *b=rings[k].p+(i+1)%rings[k].n;
        levels[n]=a->y;
        edges[n++]=a->y <= b->y ? (Edge){a,b} : (Edge){b,a};
    }
    qsort(levels,n,sizeof(*levels),by_number);
    qsort(edges,n,sizeof(*edges),by_low);
    uint32_t next=0, present=0;
    // Each open slab has a fixed order of nonintersecting edges. Adjacent
    // even/odd crossings bound the filled trapezoids, independent of winding.
    for (uint32_t l=0; l<n;) {
        double low=levels[l];
        while (l<n && levels[l]==low) l++;
        // Check each pair once when its second edge starts. Keep endpoints
        // through the event so horizontal edges and point touches are tested.
        while (next<n && edges[next].low->y==low) {
            const Edge *edge=edges+next++;
            if ((*remaining-=(int)present)<0) goto done;
            for (uint32_t i=0; i<present; i++)
                if (edges_intersect(*edge,*active[i],v->extent!=0)) { status=0; goto done; }
            active[present++]=edge;
        }
        if (l==n) break;
        double high=levels[l];
        if ((*remaining-=(int)present)<0) goto done;
        uint32_t used = 0;
        for (uint32_t i=0; i<present; i++) {
            const Edge *edge=active[i];
            Position a=*edge->low, b=*edge->high;
            if (b.y==low) continue;
            active[used]=edge;
            double slope=(b.x-a.x)/(b.y-a.y);
            double x=low == a.y ? a.x : a.x+(low-a.y)*slope;
            double y=high == b.y ? b.x : a.x+(high-a.y)*slope;
            crossings[used++] = (Crossing){x,y,(x+y)*.5};
        }
        present=used;
        if (used%2) { status=0; goto done; }
        qsort(crossings,used,sizeof(*crossings),by_mid);
        for (uint32_t i=0; i<used; i+=2) {
            Position a={crossings[i].left,low}, b={crossings[i+1].left,low};
            Position c={crossings[i+1].right,high}, d={crossings[i].right,high};
            if (append_face(v,feature,a,b,c)<0 || append_face(v,feature,a,c,d)<0) goto done;
        }
    }
    status=1;
done:
    vector_free(levels); vector_free(edges); vector_free(active); vector_free(crossings);
    return status;
}
static int build_parts(GmVector *v, uint32_t part, uint32_t count, int *remaining) {
    const uint32_t *d = v->descriptors + part*4;
    int ring = d[1] == 1, status = -1;
    Path *paths = vector_calloc(count,sizeof(*paths));
    if (!paths) return -1;
    uint32_t vertices=0;
    for (uint32_t k=0; k<count; k++) {
        status=read_path(v,part+k,paths+k);
        if (status != 1) goto done;
        vertices+=paths[k].n;
    }
    if (ring) {
        status=prepare_rings(paths,count,v->extent!=0,remaining);
        if (status != 1) goto done;
        uint32_t first_face=v->count;
        status=tessellate(v,d[0],paths,count,vertices,remaining);
        if (status != 1) goto done;
        for (uint32_t i=first_face;i<v->count;i++) v->primitives[i].part=part;
    }
    for (uint32_t k=0; k<count; k++) {
        Path path=paths[k];
        for (uint32_t i=0; i<path.n-(ring ? 0u : 1u); i++) {
            uint8_t flags=path.flags ? path.flags[i] : 1;
            if (!(flags&1)) continue;
            Primitive edge={.a=path.p[i],.b=path.p[(i+1)%path.n],
                .c={(double)(v->descriptors[4*(part+k)+2]+i),0},
                .d=path.p[ring ? (i+2)%path.n : i+2 < path.n ? i+2 : path.n-1],
                .first=!ring && !i,.last=!ring && i+2==path.n,.kind=ring ? 1u : 0u,.feature=d[0]};
            if (flags&2) edge.first=-1;
            edge.part=part+k;
            if ((flags&4) || (path.flags && !edge.last && !(path.flags[(i+1)%path.n]&1))) edge.last=-1;
            status=primitive(v,edge);
            if (status != 1) goto done;
        }
    }
done:
    for (uint32_t k=0; k<count; k++) { vector_free(paths[k].flags); vector_free(paths[k].p); }
    vector_free(paths);
    return status;
}
int gm_vector_build(GmVector *v, uint32_t features) {
    if (!v || v->nodes || v->count) return 0;
    observations[2]++;
    uint32_t cursor = 0;
    for (uint32_t part = 0; part < v->paths; part++) {
        const uint32_t *d = v->descriptors + part*4;
        if (d[0]>=features || d[1]>2 || d[2]!=cursor || d[3]>v->vertices-cursor) return 0;
        cursor += d[3];
    }
    if (cursor != v->vertices) return 0;
    int remaining=POLYGON_WORK_LIMIT;
    for (uint32_t part=0; part<v->paths;) {
        const uint32_t *d=v->descriptors+4*part;
        if (d[1]==2) return 0;
        uint32_t end=part+1;
        if (d[1]==1) {
            while (end<v->paths && v->descriptors[4*end+1]==2 && v->descriptors[4*end]==d[0]) end++;
        }
        int status=build_parts(v,part,end-part,&remaining);
        if (status != 1) return status;
        part=end;
    }
    if (v->count) {
        uint32_t leaves = (v->count + LEAF_SIZE - 1) / LEAF_SIZE;
        if (leaves > 1 && !order_primitives(v->primitives, v->count)) return -1;
        v->nodes = vector_alloc((2 * leaves - 1) * sizeof(Node));
        if (!v->nodes) return -1;
        index_leaves(v, 0, leaves);
    }
    return 1;
}
// A straight Mercator segment has constant bearing. Its length is its
// meridional arc multiplied by the ratio of projected length to northing.
static double stroke_metres(Position a, Position b, int projected) {
    const double radians=0.017453292519943295, radius=6378137.0;
    double dx=(b.x-a.x)*radians, dy=(b.y-a.y)*radians;
    double middle=(a.y+b.y)*.5*radians;
    if (!projected) return radius*hypot(dx*cos(middle),dy);
    // The limit of delta(latitude)/delta(northing) keeps horizontal and
    // nearly horizontal strokes accurate without subtracting close latitudes.
    double scale=fabs(dy)<1e-6 ? 1/cosh(middle)
        : (atan(sinh(b.y*radians))-atan(sinh(a.y*radians)))/dy;
    return radius*hypot(dx,dy)*scale;
}

// A solid stroke needs only its endpoints and its next vertex for the join.
// On the first dashed selection replace the spare vertex slot (input index)
// with ground distance and segment length. Sorting and spatial cuts retain phase.
static int measure_strokes(GmVector *v) {
    double *distances=vector_alloc(sizeof(*distances)*v->vertices);
    if (!distances) return 0;
    for (uint32_t part=0;part<v->paths;part++) {
        const uint32_t *d=v->descriptors+4*part;
        Path path={0};
        int ok=read_path(v,part,&path);
        if (ok==1) {
            double *at=distances+d[2];
            at[0]=v->path_offsets ? v->path_offsets[part] : 0;
            uint32_t edges=path.n-(d[1]==0);
            for (uint32_t i=0;i<edges;i++) {
                Position a=path.p[i],b=path.p[(i+1)%path.n];
                at[i+1]=at[i]+stroke_metres(a,b,v->extent!=0);
            }
        }
        vector_free(path.flags); vector_free(path.p);
        if (ok!=1) {vector_free(distances);return 0;}
    }
    for (uint32_t i=0;i<v->count;i++) {
        Primitive *p=v->primitives+i;
        if (p->kind==3) continue;
        uint32_t vertex=(uint32_t)p->c.x;
        p->c=(Position){distances[vertex],distances[vertex+1]-distances[vertex]};
    }
    vector_free(distances);
    v->measured=1;
    return 1;
}
typedef struct { double west, north, span, pad, min_y, max_y; uint32_t mode; int dashed; const uint8_t *features; GmVectorOutput *output; } Query;
static int intersects(const Query *q, double west, double south, double east, double north) {
    return east >= q->west - q->pad && west <= q->west + q->span + q->pad
        && north >= q->min_y && south <= q->max_y;
}
// Clip in double precision before converting to a tile-local float. At close
// zoom a remote regional endpoint can be millions of local tile widths away.
static int append_packet(const Query *q, const Primitive *p) {
    GmVectorOutput *output = q->output;
    if (output->selected == output->capacity) {
        uint32_t size = output->capacity ? 2 * output->capacity : 16;
        float *next = vector_resize(output->packet, sizeof(float) * size * 16);
        if (!next) return 0;
        output->packet = next; output->capacity = size;
    }
    float *out = output->packet + 16 * output->selected++;
    const Position points[] = {p->a, p->b, p->c, p->d};
    for (uint32_t j = 0; j < 4; j++) {
        out[2*j] = (float)((points[j].x - q->west) / q->span);
        out[2*j+1] = (float)((q->north - points[j].y) / q->span);
    }
    out[8] = (float)p->first; out[9] = (float)p->last;
    if (q->dashed) {out[4]=(float)p->c.x;out[5]=(float)p->c.y;}
    out[10] = (float)p->feature; out[11] = (float)p->part;
    out[12]=fminf(out[0],out[2]); out[13]=fminf(out[1],out[3]);
    out[14]=fmaxf(out[0],out[2]); out[15]=fmaxf(out[1],out[3]);
    if (p->kind==3) {
        out[12]=fminf(out[12],out[4]); out[13]=fminf(out[13],out[5]);
        out[14]=fmaxf(out[14],out[4]); out[15]=fmaxf(out[15],out[5]);
    }
    return 1;
}
static double axis(Position p, int side) { return side<2 ? p.x : p.y; }
static Position cut(Position a, Position b, int side, double boundary) {
    double t=(boundary-axis(a,side))/(axis(b,side)-axis(a,side));
    return side<2 ? (Position){boundary,a.y+t*(b.y-a.y)} : (Position){a.x+t*(b.x-a.x),boundary};
}
// Clip original segments independently of roof triangles: a roof clipping edge
// never becomes a wall. The triangle/rectangle intersection has at most 7 vertices.
static uint32_t clip_shape(Primitive *p, const double edges[4], Position polygon[8], int dashed, int projected) {
    Position next[8];
    uint32_t n=3;
    polygon[0]=p->a; polygon[1]=p->b; polygon[2]=p->c;
    for (int side=0; side<4; side++) {
        double edge=edges[side], sign=side%2 ? -1 : 1;
        if (p->kind!=3) {
            int a=(axis(p->a,side)-edge)*sign>=0, b=(axis(p->b,side)-edge)*sign>=0;
            if (!a && !b) return 0;
            if (a!=b) {
                Position clipped=cut(p->a,p->b,side,edge);
                if (dashed) {
                    double t=(edge-axis(p->a,side))/(axis(p->b,side)-axis(p->a,side));
                    double prefix=projected ? stroke_metres(p->a,clipped,1) : t*p->c.y;
                    if (a) p->c.y=prefix;
                    else {
                        p->c.x+=prefix;
                        p->c.y=projected ? stroke_metres(clipped,p->b,1) : p->c.y-prefix;
                    }
                }
                if (!a) {p->a=clipped;p->first=-1;} else {p->b=clipped;p->last=-1;}
            }
        } else {
            uint32_t used=0;
            for (uint32_t i=0; i<n; i++) {
                Position a=polygon[i],b=polygon[(i+1)%n];
                double da=(axis(a,side)-edge)*sign,db=(axis(b,side)-edge)*sign;
                if (da>=0) next[used++]=a;
                if ((da<0 && db>0) || (da>0 && db<0)) next[used++]=cut(a,b,side,edge);
            }
            if (used<3) return 0;
            memcpy(polygon,next,used*sizeof(Position));n=used;
        }
    }
    if (p->kind != 3) { polygon[0]=p->a; polygon[1]=p->b; return 2; }
    return n;
}

int gm_vector_extrusion_face(const GmVector *v, uint32_t index, int clip, double *out) {
    if (!v || !out || index>=v->count) return -1;
    Primitive p=v->primitives[index];
    if (p.kind==0) return 0;
    Position polygon[8]={p.a,p.b,p.c};
    uint32_t n=p.kind==3 ? 3 : 2;
    if (clip && v->extent) {
        double west=v->tile_x*v->tile_span-180, north=180-v->tile_y*v->tile_span;
        double center=(p.west+p.east)*.5;
        double shift=360*round((west+v->tile_span*.5-center)/360);
        p.a.x+=shift; p.b.x+=shift; p.c.x+=shift;
        const double edges[]={west,west+v->tile_span,north-v->tile_span,north};
        n=clip_shape(&p,edges,polygon,0,1);
    }
    out[0]=p.feature; out[1]=p.kind;
    for (uint32_t i=0;i<n;i++) {
        out[2+2*i]=polygon[i].x;
        out[3+2*i]=polygon[i].y;
    }
    return (int)n;
}
uint32_t gm_vector_extrusion_faces(const GmVector *v, uint32_t first, uint32_t capacity, int clip, double *out) {
    if (!v || !out || first>=v->count) return 0;
    uint32_t count=v->count-first;
    if (count>capacity) count=capacity;
    for (uint32_t i=0;i<count;i++,out+=17)
        out[0]=gm_vector_extrusion_face(v,first+i,clip,out+1);
    return count;
}
static int emit_clipped(const GmVector *v, const Query *q, Primitive p) {
    const double guard=q->span*.001;
    const double edges[]={q->west-q->pad-guard,q->west+q->span+q->pad+guard,q->min_y-guard,q->max_y+guard};
    Position polygon[8];
    uint32_t n=clip_shape(&p,edges,polygon,q->dashed,v->extent!=0);
    if (!n) return 1;
    if (p.kind!=3) return append_packet(q,&p);
    for (uint32_t i=2;i<n;i++) {
        p.a=polygon[0];p.b=polygon[i-1];p.c=polygon[i];
        if (orient(p.a,p.b,p.c) && !append_packet(q,&p)) return 0;
    }
    return 1;
}
static int emit_range(const GmVector *v, uint32_t index, const Query *q) {
    const Node *n = v->nodes + index;
    if (!intersects(q, n->west, n->south, n->east, n->north)) return 1;
    if (!n->count) return emit_range(v, n->left, q) && emit_range(v, n->right, q);
    for (uint32_t i = n->start; i < n->start + n->count; i++) {
        const Primitive *p = v->primitives + i;
        if ((q->mode == 2 ? p->kind == 3 : p->kind != q->mode)
            || (q->features && !q->features[p->feature])
            || !intersects(q, p->west, p->south, p->east, p->north)) continue;
        if (!emit_clipped(v,q,*p)) return 0;
    }
    return 1;
}
static double mercator_y(double degrees) {
    const double radians=0.017453292519943295;
    return asinh(tan(radians*fmax(-89.9,fmin(89.9,degrees))))/radians;
}
static int select_primitives(GmVector *v, GmVectorOutput *output, double west, double north, double span, double margin, uint32_t mode, const uint8_t *features) {
    if (!v || !output || !isfinite(west) || !isfinite(north) || !(span > 0) || !isfinite(span)
        || !(margin >= 0) || !isfinite(margin) || mode > 6) return -1;
    observations[3]++;
    output->selected = 0;
    if (v->nodes) {
        int dashed=mode>=4;
        if (dashed && !v->measured && !measure_strokes(v)) return -1;
        for (int wrap = -1; wrap <= 1; wrap++) {
            Query q = {west + wrap * 360.0, north, span, margin, north-span-margin, north+margin, mode%4, dashed, features, output};
            if (v->extent) {
                q.north=mercator_y(north); q.min_y=mercator_y(q.min_y); q.max_y=mercator_y(q.max_y);
            }
            if (!emit_range(v, 0, &q)) return -1;
        }
    }
    // The final texel of each row bounds its largest aligned group. A fragment
    // outside that group jumps over it. This index reuses the packet's padding.
    for (uint32_t stride=1;stride<output->selected;stride*=2) {
        for (uint32_t i=0;i+stride<output->selected;i+=2*stride) {
            float *a=output->packet+i*16+12;
            const float *b=a+stride*16;
            a[0]=fminf(a[0],b[0]); a[1]=fminf(a[1],b[1]);
            a[2]=fmaxf(a[2],b[2]); a[3]=fmaxf(a[3],b[3]);
        }
    }
    observations[4] += output->selected;
    return (int)output->selected;
}
int gm_vector_select(GmVector *v, GmVectorOutput *output, double west, double north, double span, double margin, uint32_t mode) {
    return select_primitives(v,output,west,north,span,margin,mode,NULL);
}
int gm_vector_select_fills(GmVector *v, GmVectorOutput *output, double west, double north, double span, const uint8_t *features) {
    return select_primitives(v,output,west,north,span,0,3,features);
}
