// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "icon-images.h"
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

enum { META, PIXELS, PENDING };
enum { RESERVES, COMMITS, PIXEL_WORK, PAGE_VISITS, RECT_COMPARE, MERGE_COMPARE,
       GROWTHS, CREATED_PAGES, DESCRIPTORS, IDS, ALLOCATIONS };
typedef struct { uint32_t x, y, width, height; } AtlasRect;
typedef struct { GmIconImage image; unsigned char *pixels; size_t bytes; } AtlasItem;
typedef struct AtlasPage {
    /* Published pages use next; pending replacements use staged_next and borrow
       original until the allocation-free publication replaces that page. */
    struct AtlasPage *next, *staged_next, *original;
    uint32_t id, width, height, revision, free_count, free_capacity, id_capacity;
    AtlasRect *free;
    uint32_t *ids;
    double info[4];
    float texels[2];
} AtlasPage;
typedef struct {
    AtlasPage *changes, *last_change, *target;
    AtlasItem *items;
    uint32_t capacity, handle, *page_ids, page_capacity;
    unsigned char *pixels;
    size_t bytes;
    AtlasRect rectangle;
} AtlasPending;
struct GmIconImages {
    AtlasItem *items;
    uint32_t capacity, next_page, *page_ids, page_capacity, empty;
    AtlasPage *pages;
    AtlasPending *pending;
    int error;
    double info[6];
};
static int observation;
static double work[11], owners, images_count, pages_count, memory[8];
static size_t owned[3], peak;
static void count(unsigned field, double amount) { if (observation) work[field] += amount; }
static size_t current(void) { return owned[META] + owned[PIXELS] + owned[PENDING]; }
static void *allocate(size_t bytes, unsigned category) {
    void *p = malloc(bytes);
    if (!p) return NULL;
    owned[category] += bytes;
    if (observation && current() > peak) peak = current();
    count(ALLOCATIONS, 1);
    return p;
}
static void release(void *p, size_t bytes, unsigned category) {
    if (!p) return;
    owned[category] -= bytes;
    free(p);
}
static void transfer(size_t bytes, unsigned from, unsigned to) {
    /* Publication changes ownership categories, not the live allocation total. */
    owned[from] -= bytes; owned[to] += bytes;
}
static int product(uint32_t count_value, size_t stride, size_t *out) {
    if (count_value && stride > SIZE_MAX / count_value) return 0;
    *out = (size_t)count_value * stride; return 1;
}
static uint32_t capacity_for(uint32_t previous, uint32_t required) {
    uint32_t capacity = previous ? previous : 16;
    while (capacity < required) {
        if (capacity > UINT32_MAX / 2) return required;
        capacity *= 2;
    }
    return capacity;
}
static AtlasPage *page_find(GmIconImages *s, uint32_t id) {
    if (!s) return NULL;
    for (AtlasPage *p = s->pages; p; p = p->next) {
        count(PAGE_VISITS, 1);
        if (p->id == id) return p;
    }
    return NULL;
}
static void page_release(AtlasPage *p, unsigned category) {
    if (!p) return;
    release(p->free, (size_t)p->free_capacity * sizeof(*p->free), category);
    release(p->ids, (size_t)p->id_capacity * sizeof(*p->ids), category);
    release(p, sizeof(*p), category);
}
static void page_transfer(AtlasPage *p) {
    transfer(sizeof(*p) + (size_t)p->free_capacity * sizeof(*p->free) +
        (size_t)p->id_capacity * sizeof(*p->ids), PENDING, META);
}
static void page_info(AtlasPage *p) {
    p->info[0] = p->width; p->info[1] = p->height; p->info[2] = p->revision;
    p->info[3] = (double)p->width * p->height * 4;
    p->texels[0] = (float)(1.0 / p->width); p->texels[1] = (float)(1.0 / p->height);
}
static AtlasPage *page_clone(const AtlasPage *original, int *error) {
    uint32_t free_count = original ? original->free_count : 1;
    uint32_t count_value = original ? original->ids[0] : 0;
    /* Reserve every future remove append and at most 64 axis doublings. This
       keeps commit/removal allocation-free even before any rectangles merge. */
    if (count_value > UINT32_MAX - 66 || free_count > UINT32_MAX - count_value - 66) {
        *error = -3; return NULL;
    }
    uint32_t free_capacity = free_count + count_value + 66, id_capacity = count_value + 2;
    size_t free_bytes, id_bytes;
    if (!product(free_capacity, sizeof(AtlasRect), &free_bytes) ||
        !product(id_capacity, sizeof(uint32_t), &id_bytes)) { *error = -3; return NULL; }
    AtlasPage *p = allocate(sizeof(*p), PENDING);
    if (!p) { *error = -2; return NULL; }
    memset(p, 0, sizeof(*p));
    p->free_capacity = free_capacity; p->id_capacity = id_capacity;
    p->free = allocate(free_bytes, PENDING);
    if (!p->free) { *error = -2; page_release(p, PENDING); return NULL; }
    p->ids = allocate(id_bytes, PENDING);
    if (!p->ids) { *error = -2; page_release(p, PENDING); return NULL; }
    p->ids[0] = count_value;
    if (original) {
        p->id = original->id; p->width = original->width; p->height = original->height;
        p->revision = original->revision; p->free_count = original->free_count;
        p->original = (AtlasPage *)original;
        memcpy(p->free, original->free, (size_t)p->free_count * sizeof(*p->free));
        memcpy(p->ids, original->ids, (size_t)(count_value + 1) * sizeof(*p->ids));
    }
    return p;
}
static uint32_t best_fit(const AtlasPage *p, uint32_t width, uint32_t height) {
    uint32_t result = UINT32_MAX;
    uint64_t area = UINT64_MAX;
    for (uint32_t i = 0; i < p->free_count; ++i) {
        const AtlasRect *r = p->free + i;
        count(RECT_COMPARE, 1);
        uint64_t candidate = (uint64_t)r->width * r->height;
        /* Strict comparison preserves the first free rectangle on equal area. */
        if (r->width >= width && r->height >= height && candidate < area) {
            area = candidate; result = i;
        }
    }
    return result;
}
// Guillotine rectangles keep existing pixel locations stable as a page grows.
// Sampling is clamped to each image's edge texels, so no mipmap gutter is used.
static void place_image(AtlasPending *pending, AtlasPage *p, uint32_t index, uint32_t width, uint32_t height) {
    AtlasRect r = p->free[index];
    memmove(p->free + index, p->free + index + 1, (size_t)(p->free_count - index - 1) * sizeof(r));
    --p->free_count;
    /* Right full-height remainder precedes the lower requested-width remainder. */
    if (r.width > width) p->free[p->free_count++] = (AtlasRect){r.x + width, r.y, r.width - width, r.height};
    if (r.height > height) p->free[p->free_count++] = (AtlasRect){r.x, r.y + height, width, r.height - height};
    p->ids[++p->ids[0]] = pending->handle;
    pending->target = p;
    pending->rectangle = (AtlasRect){r.x, r.y, width, height};
}
static void rectangle_release(AtlasPage *p, AtlasRect merged) {
    uint32_t i = 0;
    while (i < p->free_count) {
        AtlasRect other = p->free[i];
        count(MERGE_COMPARE, 1);
        if (merged.y == other.y && merged.height == other.height &&
            (merged.x + merged.width == other.x || other.x + other.width == merged.x)) {
            if (other.x < merged.x) merged.x = other.x;
            merged.width += other.width;
        } else if (merged.x == other.x && merged.width == other.width &&
            (merged.y + merged.height == other.y || other.y + other.height == merged.y)) {
            if (other.y < merged.y) merged.y = other.y;
            merged.height += other.height;
        } else { ++i; continue; }
        memmove(p->free + i, p->free + i + 1, (size_t)(p->free_count - i - 1) * sizeof(other));
        --p->free_count; i = 0;
    }
    p->free[p->free_count++] = merged;
}
static void stage(AtlasPending *pending, AtlasPage *page) {
    if (pending->last_change) pending->last_change->staged_next = page;
    else pending->changes = page;
    pending->last_change = page;
}
static void pending_release(AtlasPending *p) {
    if (!p) return;
    for (AtlasPage *page = p->changes; page;) {
        AtlasPage *next = page->staged_next; page_release(page, PENDING); page = next;
    }
    release(p->items, (size_t)p->capacity * sizeof(*p->items), PENDING);
    release(p->page_ids, (size_t)p->page_capacity * sizeof(*p->page_ids), PENDING);
    release(p->pixels, p->bytes, PENDING);
    release(p, sizeof(*p), PENDING);
}
GmIconImages *gm_icon_images_create(void) {
    GmIconImages *s = allocate(sizeof(*s), META);
    if (!s) return NULL;
    memset(s, 0, sizeof(*s)); s->next_page = 1; ++owners; return s;
}
static uint32_t dimension(uint32_t value, uint32_t limit) {
    uint64_t result = 64;
    while (result < value) result *= 2;
    return result > limit ? limit : (uint32_t)result;
}
void *gm_icon_images_reserve(GmIconImages *s, uint32_t width, uint32_t height, uint32_t limit) {
    count(RESERVES, 1);
    if (!s) return NULL;
    if (!width || !height || !limit || width > limit || height > limit || s->pending) {
        s->error = -1; return NULL;
    }
    size_t row_bytes, pixel_bytes;
    if (!product(width, 4, &row_bytes) || !product(height, row_bytes, &pixel_bytes)) { s->error = -3; return NULL; }
    uint32_t index = 0;
    while (index < s->capacity && s->items[index].image.live) ++index;
    if (index == UINT32_MAX) { s->error = -3; return NULL; }
    AtlasPending *p = allocate(sizeof(*p), PENDING);
    if (!p) { s->error = -2; return NULL; }
    memset(p, 0, sizeof(*p)); p->handle = index + 1; p->bytes = pixel_bytes;
    int error = -2;
    p->pixels = allocate(pixel_bytes, PENDING);
    if (!p->pixels) goto failed;
    if (index == s->capacity) {
        p->capacity = capacity_for(s->capacity, index + 1);
        size_t bytes;
        if (!product(p->capacity, sizeof(*p->items), &bytes)) { error = -3; goto failed; }
        p->items = allocate(bytes, PENDING);
        if (!p->items) goto failed;
        memset(p->items, 0, bytes);
        if (s->capacity) memcpy(p->items, s->items, (size_t)s->capacity * sizeof(*s->items));
    }
    /* Exhaust every existing page's free rectangles before growing any page. */
    for (AtlasPage *page = s->pages; page; page = page->next) {
        count(PAGE_VISITS, 1);
        uint32_t at = best_fit(page, width, height);
        if (at == UINT32_MAX) continue;
        AtlasPage *next = page_clone(page, &error); if (!next) goto failed;
        stage(p, next); place_image(p, next, at, width, height); break;
    }
    uint32_t maximum = limit < 1024 ? limit : 1024;
    if (!p->target && width <= maximum && height <= maximum)
        for (AtlasPage *page = s->pages; page; page = page->next) {
            count(PAGE_VISITS, 1);
            if (page->width >= maximum && page->height >= maximum) continue;
            if (page->revision == UINT32_MAX) { error = -3; goto failed; }
            AtlasPage *next = page_clone(page, &error); if (!next) goto failed;
            stage(p, next); ++next->revision;
            /* A large page is not exclusive: its shorter side can still grow.
               Earlier unsuccessfully grown pages also remain grown on commit. */
            while (next->width < maximum || next->height < maximum) {
                if (next->width < maximum && (next->width <= next->height || next->height >= maximum)) {
                    uint32_t w = next->width > maximum / 2 ? maximum : next->width * 2;
                    rectangle_release(next, (AtlasRect){next->width, 0, w - next->width, next->height}); next->width = w;
                } else {
                    uint32_t h = next->height > maximum / 2 ? maximum : next->height * 2;
                    rectangle_release(next, (AtlasRect){0, next->height, next->width, h - next->height}); next->height = h;
                }
                count(GROWTHS, 1);
                uint32_t at = best_fit(next, width, height);
                if (at != UINT32_MAX) { place_image(p, next, at, width, height); break; }
            }
            if (p->target) break;
        }
    /* Stage a new page if the existing pages could not fit this image. */
    if (!p->target) {
        uint32_t count_value = s->page_ids ? s->page_ids[0] : 0;
        if (!s->next_page || count_value > UINT32_MAX - 2) { error = -3; goto failed; }
        AtlasPage *page = page_clone(NULL, &error); if (!page) goto failed;
        stage(p, page);
        page->id = s->next_page; page->revision = 1;
        page->width = dimension(width, limit); page->height = dimension(height, limit);
        page->free[0] = (AtlasRect){0, 0, page->width, page->height}; page->free_count = 1;
        place_image(p, page, 0, width, height); count(CREATED_PAGES, 1);
        if (count_value + 2 > s->page_capacity) {
            p->page_capacity = capacity_for(s->page_capacity, count_value + 2);
            size_t bytes;
            if (!product(p->page_capacity, sizeof(uint32_t), &bytes)) { error = -3; goto failed; }
            p->page_ids = allocate(bytes, PENDING); if (!p->page_ids) goto failed;
            p->page_ids[0] = count_value;
            if (count_value) memcpy(p->page_ids + 1, s->page_ids + 1, (size_t)count_value * sizeof(uint32_t));
        }
    }
    for (AtlasPage *page = p->changes; page; page = page->staged_next) page_info(page);
    s->pending = p; s->error = 0; return p->pixels;
failed:
    pending_release(p); s->error = error; return NULL;
}
uint32_t gm_icon_images_commit(GmIconImages *s) {
    if (!s || !s->pending) { if (s) s->error = -1; return 0; }
    AtlasPending *p = s->pending;
    if (p->items) {
        release(s->items, (size_t)s->capacity * sizeof(*s->items), META);
        s->items = p->items; s->capacity = p->capacity; p->items = NULL;
        transfer((size_t)s->capacity * sizeof(*s->items), PENDING, META);
    }
    if (p->page_ids) {
        release(s->page_ids, (size_t)s->page_capacity * sizeof(uint32_t), META);
        s->page_ids = p->page_ids; s->page_capacity = p->page_capacity; p->page_ids = NULL;
        transfer((size_t)s->page_capacity * sizeof(uint32_t), PENDING, META);
    }
    uint32_t page_id = p->target->id;
    for (AtlasPage *page = p->changes; page;) {
        AtlasPage *next = page->staged_next;
        AtlasPage **at = &s->pages;
        if (page->original) {
            while (*at != page->original) at = &(*at)->next;
            page->next = page->original->next;
            page_release(page->original, META);
        } else {
            while (*at) at = &(*at)->next;
            s->page_ids[++s->page_ids[0]] = page->id;
            s->next_page = page->id == UINT32_MAX ? 0 : page->id + 1;
            ++pages_count;
        }
        *at = page; page->original = page->staged_next = NULL;
        page_transfer(page); page = next;
    }
    p->changes = NULL;
    for (size_t i = 0; i < p->bytes; i += 4) {
        unsigned alpha = p->pixels[i + 3];
        for (unsigned c = 0; c < 3; ++c) p->pixels[i + c] = (unsigned char)((p->pixels[i + c] * alpha + 127u) / 255u);
    }
    count(PIXEL_WORK, (double)(p->bytes / 4)); count(COMMITS, 1);
    AtlasRect r = p->rectangle;
    uint32_t handle = p->handle;
    s->items[handle - 1] = (AtlasItem){{page_id, 0, 1, r.x, r.y, r.width, r.height}, p->pixels, p->bytes};
    transfer(p->bytes, PENDING, PIXELS); p->pixels = NULL;
    ++images_count; s->pending = NULL; s->error = 0;
    pending_release(p); return handle;
}
void gm_icon_images_discard(GmIconImages *s) {
    if (!s) return;
    pending_release(s->pending); s->pending = NULL; s->error = 0;
}
int gm_icon_images_error(const GmIconImages *s) { return s ? s->error : -1; }
const GmIconImage *gm_icon_images_get(GmIconImages *s, uint32_t handle) {
    return s && handle && handle <= s->capacity && s->items[handle - 1].image.live ? &s->items[handle - 1].image : NULL;
}
int gm_icon_images_reference(GmIconImages *s, uint32_t handle, int delta) {
    const GmIconImage *image = gm_icon_images_get(s, handle);
    if (!image || s->pending || (delta != 1 && delta != -1) || (delta < 0 && !image->references) || (delta > 0 && image->references == UINT32_MAX)) return 0;
    s->items[handle - 1].image.references += delta; return 1;
}
int gm_icon_images_can_remove(GmIconImages *s, uint32_t handle) {
    const GmIconImage *image = gm_icon_images_get(s, handle);
    return image && !image->references && !s->pending;
}
int gm_icon_images_remove(GmIconImages *s, uint32_t handle) {
    if (!gm_icon_images_can_remove(s, handle)) return 0;
    const GmIconImage *image = gm_icon_images_get(s, handle);
    AtlasItem *item = s->items + handle - 1;
    {
        AtlasPage *page = page_find(s, image->page);
        rectangle_release(page, (AtlasRect){(uint32_t)image->x, (uint32_t)image->y, (uint32_t)image->width, (uint32_t)image->height});
        uint32_t at = 1;
        while (page->ids[at] != handle) ++at;
        memmove(page->ids + at, page->ids + at + 1, (size_t)(page->ids[0] - at) * sizeof(uint32_t));
        if (!--page->ids[0]) {
            AtlasPage **p = &s->pages;
            while (*p != page) p = &(*p)->next;
            *p = page->next;
            at = 1; while (s->page_ids[at] != page->id) ++at;
            memmove(s->page_ids + at, s->page_ids + at + 1, (size_t)(s->page_ids[0] - at) * sizeof(uint32_t));
            --s->page_ids[0]; --pages_count; page_release(page, META);
        }
        release(item->pixels, item->bytes, PIXELS);
    }
    memset(item, 0, sizeof(*item)); --images_count; return 1;
}
const double *gm_icon_images_info(GmIconImages *s, uint32_t handle) {
    const GmIconImage *image = gm_icon_images_get(s, handle); if (!image) return NULL;
    s->info[0] = image->page; s->info[1] = image->x; s->info[2] = image->y;
    s->info[3] = image->width; s->info[4] = image->height; s->info[5] = (double)s->items[handle - 1].bytes;
    count(DESCRIPTORS, 1); return s->info;
}
const unsigned char *gm_icon_images_pixels(GmIconImages *s, uint32_t handle) {
    if (!gm_icon_images_get(s, handle)) return NULL;
    return s->items[handle - 1].pixels;
}
const double *gm_icon_images_page(GmIconImages *s, uint32_t id) {
    AtlasPage *p = page_find(s, id); if (!p) return NULL;
    count(DESCRIPTORS, 1); return p->info;
}
const float *gm_icon_images_texels(GmIconImages *s, uint32_t id) {
    AtlasPage *p = page_find(s, id); return p ? p->texels : NULL;
}
const uint32_t *gm_icon_images_pages(GmIconImages *s) {
    if (!s) return NULL;
    const uint32_t *out = s->page_ids ? s->page_ids : &s->empty;
    count(IDS, out[0]); return out;
}
const uint32_t *gm_icon_images_page_images(GmIconImages *s, uint32_t id) {
    AtlasPage *p = page_find(s, id); if (!p) return NULL;
    count(IDS, p->ids[0]); return p->ids;
}
void gm_icon_images_destroy(GmIconImages *s) {
    if (!s) return;
    pending_release(s->pending);
    for (uint32_t i = 0; i < s->capacity; ++i) if (s->items[i].image.live) {
        release(s->items[i].pixels, s->items[i].bytes, PIXELS); --images_count;
    }
    for (AtlasPage *page = s->pages; page;) {
        AtlasPage *next = page->next; page_release(page, META); --pages_count; page = next;
    }
    release(s->items, (size_t)s->capacity * sizeof(*s->items), META);
    release(s->page_ids, (size_t)s->page_capacity * sizeof(uint32_t), META);
    release(s, sizeof(*s), META); --owners;
}
const double *gm_icon_images_observe(int enabled) {
    if (enabled >= 0) {
        if (enabled && !observation) peak = current();
        observation = !!enabled;
    }
    return work;
}
const double *gm_icon_images_memory(void) {
    memory[0] = owners; memory[1] = images_count; memory[2] = pages_count;
    memory[3] = (double)owned[META]; memory[4] = (double)owned[PIXELS]; memory[5] = (double)owned[PENDING];
    memory[6] = (double)current(); memory[7] = (double)peak; return memory;
}
void gm_icon_images_reset_peaks(void) { peak = current(); }
