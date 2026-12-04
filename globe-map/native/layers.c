// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "layers.h"
#include <stdlib.h>
#include <string.h>
#include <limits.h>

typedef struct Entry {
    unsigned char *id;
    uint32_t length;
    int generation;
    struct Entry *next;
} Entry;
struct GmLayers { Entry *first; unsigned char *input; uint32_t capacity; int generation; };
GmLayers *gm_layers_create(void) { return calloc(1, sizeof(GmLayers)); }
void *gm_layers_reserve(GmLayers *layers, uint32_t bytes) {
    if (!bytes) bytes = 1;
    if (bytes > layers->capacity) {
        unsigned char *input = realloc(layers->input, bytes);
        if (!input) return NULL;
        layers->input = input; layers->capacity = bytes;
    }
    return layers->input;
}
int gm_layers_access(GmLayers *layers, uint32_t bytes, uint32_t operation) {
    if (operation == 3) return !bytes && layers->generation < INT_MAX ? ++layers->generation : -1;
    if (bytes > layers->capacity || operation > 2) return -1;
    if (!bytes) return operation == 1 ? -1 : 0;
    Entry **at = &layers->first;
    while (*at && ((*at)->length != bytes || memcmp((*at)->id, layers->input, bytes))) at = &(*at)->next;
    if (operation == 0) return *at ? (*at)->generation : 0;
    if (operation == 2) {
        if (!*at) return 0;
        Entry *entry = *at; int generation = entry->generation;
        *at = entry->next; free(entry->id); free(entry); return generation;
    }
    if (*at || layers->generation == INT_MAX) return -1;
    Entry *entry = calloc(1, sizeof(Entry));
    if (!entry) return -2;
    entry->id = malloc(bytes);
    if (!entry->id) { free(entry); return -2; }
    memcpy(entry->id, layers->input, bytes); entry->length = bytes;
    entry->generation = ++layers->generation; *at = entry;
    return entry->generation;
}
void gm_layers_destroy(GmLayers *layers) {
    if (!layers) return;
    while (layers->first) {
        Entry *entry = layers->first; layers->first = entry->next; free(entry->id); free(entry);
    }
    free(layers->input); free(layers);
}
