// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "live-coverage.h"
#include "allocation-observation.h"
#include <math.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

#define COVERAGE_SAFE UINT64_C(9007199254740991)
#define COVERAGE_DATE 8640000000000000.0
#define COVERAGE_BUCKETS 8192u

typedef struct CoverageGroup CoverageGroup;
typedef struct CoverageId CoverageId;
typedef struct CoverageNode CoverageNode;
struct CoverageNode {
    CoverageNode *left, *right;
    GmLiveCoverageCandidate *snapshot;
    int height;
};
struct GmLiveCoverageCandidate {
    CoverageNode group_node, id_node;
    GmLiveCoverage *owner;
    CoverageGroup *group;
    CoverageId *id;
    GmLiveObservation *observation;
    GmLiveSnapshot *snapshot;
    uint64_t sequence;
    uint32_t references;
    int complete, active;
};
struct CoverageId {
    CoverageId *hash_next, *previous, *next;
    CoverageGroup *group;
    GmLiveKey *key;
    CoverageNode *operations;
    uint32_t references;
};
struct CoverageGroup {
    CoverageGroup *left, *right;
    GmLiveCoverage *owner;
    CoverageId *ids;
    CoverageNode *candidates;
    GmLiveSnapshot *adopted;
    uint64_t generation, first_generation, last_generation, count;
    uint32_t references;
    double time, maximum;
    int height;
};
struct GmLiveCoverage {
    CoverageGroup *groups;
    CoverageId **identities;
    GmLiveCoverageEdit *top;
    uint64_t revision, count;
    uint32_t edits;
    int finishing, error;
};
struct GmLiveCoverageEdit {
    GmLiveCoverage *owner;
    GmLiveCoverageCandidate *candidate;
    GmLiveCoverageEdit *previous;
    GmLiveSnapshot *before, *after;
    uint64_t revision;
    int add, published;
};
typedef union {
    struct { size_t bytes; int category; } value;
    double alignment;
    void *pointer_alignment;
} CoverageAllocation;
static double coverage_memory[5], coverage_work[5];
static int coverage_observing;

static void *coverage_alloc(size_t size, int category) {
    if (size > SIZE_MAX - sizeof(CoverageAllocation)) return NULL;
    CoverageAllocation *allocation = malloc(sizeof(*allocation) + size);
    if (!allocation) return NULL;
    allocation->value.bytes = sizeof(*allocation) + size; allocation->value.category = category;
    gm_allocation_add(GM_ALLOCATION_COVERAGE, allocation->value.bytes);
    coverage_memory[4] += (double)allocation->value.bytes;
    if (category >= 0) ++coverage_memory[category];
    memset(allocation + 1, 0, size); return allocation + 1;
}
static void coverage_free(void *pointer) {
    if (!pointer) return;
    CoverageAllocation *allocation = (CoverageAllocation *)pointer - 1;
    coverage_memory[4] -= (double)allocation->value.bytes;
    if (allocation->value.category >= 0) --coverage_memory[allocation->value.category];
    gm_allocation_remove(GM_ALLOCATION_COVERAGE, allocation->value.bytes);
    free(allocation);
}
static int coverage_generation(uint64_t value) { return value && value <= COVERAGE_SAFE; }
static int coverage_time(double value) { return isfinite(value) && floor(value) == value && fabs(value) <= COVERAGE_DATE; }
static int coverage_group_order(uint64_t generation, double time, const CoverageGroup *group) {
    if (coverage_observing) ++coverage_work[0];
    if (generation != group->generation) return generation < group->generation ? -1 : 1;
    return time < group->time ? -1 : time > group->time;
}
static CoverageGroup *coverage_group_find(const GmLiveCoverage *owner, uint64_t generation, double time) {
    CoverageGroup *group = owner->groups;
    while (group) {
        int order = coverage_group_order(generation, time, group);
        if (!order) return group;
        group = order < 0 ? group->left : group->right;
    }
    return NULL;
}
static int coverage_group_height(const CoverageGroup *group) { return group ? group->height : 0; }
static void coverage_group_set(CoverageGroup *group) {
    group->height = 1; group->first_generation = group->last_generation = group->generation;
    group->maximum = gm_live_snapshot_end(group->adopted);
    CoverageGroup *children[2] = {group->left, group->right};
    for (int i = 0; i < 2; ++i) if (children[i]) {
        CoverageGroup *child = children[i];
        if (group->height <= child->height) group->height = child->height + 1;
        if (child->first_generation < group->first_generation) group->first_generation = child->first_generation;
        if (child->last_generation > group->last_generation) group->last_generation = child->last_generation;
        group->maximum = fmax(group->maximum, child->maximum);
    }
}
static CoverageGroup *coverage_group_left(CoverageGroup *group) {
    CoverageGroup *next = group->right; group->right = next->left; next->left = group;
    coverage_group_set(group); coverage_group_set(next); return next;
}
static CoverageGroup *coverage_group_right(CoverageGroup *group) {
    CoverageGroup *next = group->left; group->left = next->right; next->right = group;
    coverage_group_set(group); coverage_group_set(next); return next;
}
static CoverageGroup *coverage_group_balance(CoverageGroup *group) {
    if (!group) return NULL;
    coverage_group_set(group);
    int balance = coverage_group_height(group->left) - coverage_group_height(group->right);
    if (balance > 1) {
        if (coverage_group_height(group->left->left) < coverage_group_height(group->left->right)) group->left = coverage_group_left(group->left);
        return coverage_group_right(group);
    }
    if (balance < -1) {
        if (coverage_group_height(group->right->right) < coverage_group_height(group->right->left)) group->right = coverage_group_right(group->right);
        return coverage_group_left(group);
    }
    return group;
}
static CoverageGroup *coverage_group_insert(CoverageGroup *root, CoverageGroup *group) {
    if (!root) { group->left = group->right = NULL; coverage_group_set(group); return group; }
    if (coverage_group_order(group->generation, group->time, root) < 0) root->left = coverage_group_insert(root->left, group);
    else root->right = coverage_group_insert(root->right, group);
    return coverage_group_balance(root);
}
static CoverageGroup *coverage_group_minimum(CoverageGroup *root, CoverageGroup **minimum) {
    if (!root->left) { *minimum = root; return root->right; }
    root->left = coverage_group_minimum(root->left, minimum); return coverage_group_balance(root);
}
static CoverageGroup *coverage_group_remove(CoverageGroup *root, const CoverageGroup *group) {
    int order = coverage_group_order(group->generation, group->time, root);
    if (order < 0) root->left = coverage_group_remove(root->left, group);
    else if (order > 0) root->right = coverage_group_remove(root->right, group);
    else {
        if (!root->right) return root->left;
        CoverageGroup *next, *right = coverage_group_minimum(root->right, &next);
        next->left = root->left; next->right = right; return coverage_group_balance(next);
    }
    return coverage_group_balance(root);
}
static void coverage_group_refresh(CoverageGroup *root, const CoverageGroup *group) {
    int order = coverage_group_order(group->generation, group->time, root);
    if (order < 0) coverage_group_refresh(root->left, group);
    else if (order > 0) coverage_group_refresh(root->right, group);
    coverage_group_set(root);
}
static GmLiveCoverageCandidate *coverage_candidate(const CoverageNode *node, int id) {
    return (GmLiveCoverageCandidate *)((unsigned char *)node - (id ? offsetof(GmLiveCoverageCandidate, id_node) : 0));
}
static int coverage_node_height(const CoverageNode *node) { return node ? node->height : 0; }
static void coverage_node_set(CoverageNode *node, int id) {
    GmLiveCoverageCandidate *candidate = coverage_candidate(node, id);
    node->snapshot = candidate->complete ? candidate : NULL;
    node->height = 1;
    CoverageNode *children[2] = {node->left, node->right};
    for (int i = 0; i < 2; ++i) if (children[i]) {
        CoverageNode *child = children[i];
        if (node->height <= child->height) node->height = child->height + 1;
        if (child->snapshot && (!node->snapshot || child->snapshot->sequence > node->snapshot->sequence)) node->snapshot = child->snapshot;
    }
}
static CoverageNode *coverage_node_left(CoverageNode *node, int id) {
    CoverageNode *next = node->right; node->right = next->left; next->left = node;
    coverage_node_set(node, id); coverage_node_set(next, id); return next;
}
static CoverageNode *coverage_node_right(CoverageNode *node, int id) {
    CoverageNode *next = node->left; node->left = next->right; next->right = node;
    coverage_node_set(node, id); coverage_node_set(next, id); return next;
}
static CoverageNode *coverage_node_balance(CoverageNode *node, int id) {
    if (!node) return NULL;
    coverage_node_set(node, id);
    int balance = coverage_node_height(node->left) - coverage_node_height(node->right);
    if (balance > 1) {
        if (coverage_node_height(node->left->left) < coverage_node_height(node->left->right)) node->left = coverage_node_left(node->left, id);
        return coverage_node_right(node, id);
    }
    if (balance < -1) {
        if (coverage_node_height(node->right->right) < coverage_node_height(node->right->left)) node->right = coverage_node_right(node->right, id);
        return coverage_node_left(node, id);
    }
    return node;
}
static CoverageNode *coverage_node_insert(CoverageNode *root, CoverageNode *node, int id) {
    if (!root) { node->left = node->right = NULL; coverage_node_set(node, id); return node; }
    if (coverage_observing) ++coverage_work[1];
    if (coverage_candidate(node, id)->sequence < coverage_candidate(root, id)->sequence) root->left = coverage_node_insert(root->left, node, id);
    else root->right = coverage_node_insert(root->right, node, id);
    return coverage_node_balance(root, id);
}
static CoverageNode *coverage_node_minimum(CoverageNode *root, CoverageNode **minimum, int id) {
    if (!root->left) { *minimum = root; return root->right; }
    root->left = coverage_node_minimum(root->left, minimum, id); return coverage_node_balance(root, id);
}
static CoverageNode *coverage_node_remove(CoverageNode *root, const GmLiveCoverageCandidate *candidate, int id) {
    if (coverage_observing) ++coverage_work[1];
    uint64_t at = coverage_candidate(root, id)->sequence;
    if (candidate->sequence < at) root->left = coverage_node_remove(root->left, candidate, id);
    else if (candidate->sequence > at) root->right = coverage_node_remove(root->right, candidate, id);
    else {
        if (!root->right) return root->left;
        CoverageNode *next, *right = coverage_node_minimum(root->right, &next, id);
        next->left = root->left; next->right = right; return coverage_node_balance(next, id);
    }
    return coverage_node_balance(root, id);
}
static GmLiveCoverageCandidate *coverage_node_find(const CoverageNode *node, uint64_t sequence) {
    while (node) {
        if (coverage_observing) ++coverage_work[1];
        GmLiveCoverageCandidate *candidate = coverage_candidate(node, 0);
        if (candidate->sequence == sequence) return candidate;
        node = sequence < candidate->sequence ? node->left : node->right;
    }
    return NULL;
}
static GmLiveCoverageCandidate *coverage_previous_snapshot(const CoverageNode *node, uint64_t sequence) {
    if (!node || !node->snapshot) return NULL;
    if (node->snapshot->sequence < sequence) return node->snapshot;
    GmLiveCoverageCandidate *candidate = coverage_candidate(node, 0);
    if (candidate->sequence >= sequence) return coverage_previous_snapshot(node->left, sequence);
    GmLiveCoverageCandidate *later = coverage_previous_snapshot(node->right, sequence);
    if (later) return later;
    return candidate->complete ? candidate : node->left ? node->left->snapshot : NULL;
}
static uint32_t coverage_id_bucket(const CoverageGroup *group, const GmLiveKey *key) {
    return (gm_live_key_hash(key) ^ (uint32_t)((uintptr_t)group >> 4)) % COVERAGE_BUCKETS;
}
static CoverageId *coverage_id_get(CoverageGroup *group, GmLiveKey *key) {
    uint32_t bucket = coverage_id_bucket(group, key);
    for (CoverageId *id = group->owner->identities[bucket]; id; id = id->hash_next) {
        if (coverage_observing) ++coverage_work[1];
        if (id->group == group && id->key == key) {
            if (id->references == UINT32_MAX) { group->owner->error = 2; return NULL; }
            ++id->references; return id;
        }
    }
    CoverageId *id = coverage_alloc(sizeof(*id), 2);
    if (!id) { group->owner->error = 1; return NULL; }
    if (!gm_live_key_retain(key)) { coverage_free(id); group->owner->error = 2; return NULL; }
    id->group = group; id->key = key; id->references = 1;
    id->hash_next = group->owner->identities[bucket]; group->owner->identities[bucket] = id;
    id->next = group->ids; if (id->next) id->next->previous = id; group->ids = id; return id;
}
static void coverage_id_release(CoverageId *id) {
    if (!id || --id->references) return;
    CoverageGroup *group = id->group;
    CoverageId **link = &group->owner->identities[coverage_id_bucket(group, id->key)];
    while (*link != id) link = &(*link)->hash_next;
    *link = id->hash_next;
    if (id->previous) id->previous->next = id->next; else group->ids = id->next;
    if (id->next) id->next->previous = id->previous;
    gm_live_key_destroy(id->key); coverage_free(id);
}
static void coverage_candidate_release(GmLiveCoverageCandidate *candidate) {
    if (!candidate || --candidate->references) return;
    CoverageGroup *group = candidate->group;
    coverage_id_release(candidate->id); gm_live_observation_destroy(candidate->observation);
    gm_live_snapshot_destroy(candidate->snapshot); coverage_free(candidate);
    if (!--group->references) { gm_live_snapshot_destroy(group->adopted); coverage_free(group); }
}
static void coverage_apply(GmLiveObservation **value, const GmLiveCoverageCandidate *candidate) {
    if (coverage_observing) ++coverage_work[2];
    if (gm_live_observation_accepts(*value, candidate->observation)) *value = candidate->observation;
}
typedef struct {
    GmLiveObservation *value;
    const GmLiveCoverageCandidate *pending, *removed;
    uint64_t boundary;
} CoverageFold;
static void coverage_fold_nodes(const CoverageNode *node, CoverageFold *fold) {
    if (!node) return;
    const GmLiveCoverageCandidate *candidate = coverage_candidate(node, 1);
    if (coverage_observing) ++coverage_work[1];
    if (candidate->sequence <= fold->boundary) { coverage_fold_nodes(node->right, fold); return; }
    coverage_fold_nodes(node->left, fold);
    if (fold->pending && fold->pending->sequence < candidate->sequence) {
        coverage_apply(&fold->value, fold->pending);
        fold->pending = NULL;
    }
    if (candidate != fold->removed) coverage_apply(&fold->value, candidate);
    coverage_fold_nodes(node->right, fold);
}
static GmLiveObservation *coverage_fold(CoverageId *id, const GmLiveCoverageCandidate *baseline,
    const GmLiveCoverageCandidate *changed, int add) {
    CoverageFold fold = {
        .value = baseline ? gm_live_snapshot_get(baseline->snapshot, id->key) : NULL,
        .boundary = baseline ? baseline->sequence : 0,
        .removed = add ? NULL : changed
    };
    if (add && changed && changed->id == id && changed->sequence > fold.boundary) fold.pending = changed;
    coverage_fold_nodes(id->operations, &fold);
    /* An addition after the last stored operation is still pending here. */
    if (fold.pending) coverage_apply(&fold.value, fold.pending);
    return fold.value;
}
static int coverage_patch(GmLiveSnapshot **root, GmLiveKey *id, GmLiveObservation *observation) {
    GmLiveReceiptRow row = {.id = id, .observation = observation};
    GmLiveSnapshot *next = NULL;
    int result = gm_live_snapshot_patch(*root, &row, 1, 0, &next);
    if (!result) { gm_live_snapshot_destroy(*root); *root = next; }
    return result;
}
static int coverage_prepare_root(GmLiveCoverageEdit *edit) {
    GmLiveCoverageCandidate *changed = edit->candidate;
    CoverageGroup *group = changed->group;
    GmLiveCoverageCandidate *before = group->candidates ? group->candidates->snapshot : NULL, *baseline = before;
    if (changed->complete) {
        if (edit->add && (!baseline || changed->sequence > baseline->sequence)) baseline = changed;
        if (!edit->add && baseline == changed) baseline = coverage_previous_snapshot(group->candidates, changed->sequence);
        edit->after = before == baseline ? group->adopted : baseline ? baseline->snapshot : NULL;
        if (!gm_live_snapshot_retain(edit->after)) { edit->after = NULL; return 2; }
        if (before == baseline) return 0;
        for (CoverageId *id = group->ids; id; id = id->next) if (id->operations) {
            if (coverage_observing) ++coverage_work[3];
            int result = coverage_patch(&edit->after, id->key, coverage_fold(id, baseline, NULL, 0));
            if (result) return result;
        }
        return 0;
    }
    edit->after = group->adopted;
    if (!gm_live_snapshot_retain(edit->after)) { edit->after = NULL; return 2; }
    return coverage_patch(&edit->after, changed->id->key, coverage_fold(changed->id, baseline, changed, edit->add));
}
static int coverage_ready(GmLiveCoverage *owner) {
    if (!owner) return 0;
    owner->error = 0;
    if (owner->finishing || owner->revision == UINT64_MAX || owner->edits == UINT32_MAX) { owner->error = 2; return 0; }
    return 1;
}
static GmLiveCoverageEdit *coverage_edit(GmLiveCoverage *owner, GmLiveCoverageCandidate *candidate, int add) {
    GmLiveCoverageEdit *edit = coverage_alloc(sizeof(*edit), -1);
    if (!edit) { owner->error = 1; coverage_candidate_release(candidate); return NULL; }
    edit->owner = owner; edit->candidate = candidate; edit->revision = owner->revision; edit->add = add;
    ++owner->edits;
    if (coverage_observing) ++coverage_work[4];
    int result = coverage_prepare_root(edit);
    if (result) { gm_live_coverage_finish(edit, 0); owner->error = result; return NULL; }
    return edit;
}
static GmLiveCoverageEdit *coverage_add(GmLiveCoverage *owner, uint64_t generation, double time, uint64_t sequence,
    GmLiveKey *id, GmLiveObservation *observation, GmLiveSnapshot *snapshot, int complete) {
    if (!coverage_ready(owner)) return NULL;
    if (!coverage_generation(generation) || !coverage_time(time) || !coverage_generation(sequence) ||
        (!complete && (!id || (observation && gm_live_observation_id(observation) != id)))) { owner->error = -1; return NULL; }
    if (owner->count == UINT64_MAX) { owner->error = 2; return NULL; }
    CoverageGroup *group = coverage_group_find(owner, generation, time);
    if (group && coverage_node_find(group->candidates, sequence)) { owner->error = -1; return NULL; }
    if (group && group->references == UINT32_MAX) { owner->error = 2; return NULL; }
    GmLiveCoverageCandidate *candidate = coverage_alloc(sizeof(*candidate), 3);
    if (!candidate) { owner->error = 1; return NULL; }
    if (!group) {
        group = coverage_alloc(sizeof(*group), 1);
        if (!group) { coverage_free(candidate); owner->error = 1; return NULL; }
        group->owner = owner; group->generation = generation; group->time = time;
    }
    candidate->owner = owner; candidate->group = group; candidate->sequence = sequence;
    candidate->references = 1; candidate->complete = complete; ++group->references;
    if (complete) {
        if (!gm_live_snapshot_retain(snapshot)) { owner->error = 2; coverage_candidate_release(candidate); return NULL; }
        candidate->snapshot = snapshot;
    } else {
        candidate->id = coverage_id_get(group, id);
        if (!candidate->id) { coverage_candidate_release(candidate); return NULL; }
        if (!gm_live_observation_retain(observation)) { owner->error = 2; coverage_candidate_release(candidate); return NULL; }
        candidate->observation = observation;
    }
    return coverage_edit(owner, candidate, 1);
}
GmLiveCoverage *gm_live_coverage_create(void) {
    GmLiveCoverage *owner = coverage_alloc(sizeof(*owner), 0);
    if (!owner) return NULL;
    owner->identities = coverage_alloc(COVERAGE_BUCKETS * sizeof(*owner->identities), -1);
    if (!owner->identities) { coverage_free(owner); return NULL; }
    return owner;
}
int gm_live_coverage_error(const GmLiveCoverage *owner) { return owner ? owner->error : -1; }
GmLiveCoverageEdit *gm_live_coverage_prepare_add_operation(GmLiveCoverage *owner, uint64_t generation,
    double time, uint64_t sequence, GmLiveKey *id, GmLiveObservation *observation) {
    return coverage_add(owner, generation, time, sequence, id, observation, NULL, 0);
}
GmLiveCoverageEdit *gm_live_coverage_prepare_add_snapshot(GmLiveCoverage *owner, uint64_t generation,
    double time, uint64_t sequence, GmLiveSnapshot *snapshot) {
    return coverage_add(owner, generation, time, sequence, NULL, NULL, snapshot, 1);
}
GmLiveCoverageEdit *gm_live_coverage_prepare_remove(GmLiveCoverage *owner, GmLiveCoverageCandidate *candidate) {
    if (!coverage_ready(owner)) return NULL;
    if (!candidate || candidate->owner != owner || !candidate->active) { owner->error = -1; return NULL; }
    if (candidate->references == UINT32_MAX) { owner->error = 2; return NULL; }
    ++candidate->references; return coverage_edit(owner, candidate, 0);
}
GmLiveCoverageCandidate *gm_live_coverage_edit_handle(const GmLiveCoverageEdit *edit) { return edit ? edit->candidate : NULL; }
static void coverage_membership(GmLiveCoverageCandidate *candidate, int add) {
    CoverageGroup *group = candidate->group; GmLiveCoverage *owner = candidate->owner;
    group->candidates = add ? coverage_node_insert(group->candidates, &candidate->group_node, 0) :
        coverage_node_remove(group->candidates, candidate, 0);
    if (candidate->id) candidate->id->operations = add ? coverage_node_insert(candidate->id->operations, &candidate->id_node, 1) :
        coverage_node_remove(candidate->id->operations, candidate, 1);
    candidate->active = add;
    if (add) { ++owner->count; if (!group->count++) owner->groups = coverage_group_insert(owner->groups, group); }
    else { --owner->count; if (!--group->count) owner->groups = coverage_group_remove(owner->groups, group); }
    if (group->count) coverage_group_refresh(owner->groups, group);
}
int gm_live_coverage_publish(GmLiveCoverageEdit *edit) {
    if (!edit) return -1;
    GmLiveCoverage *owner = edit->owner;
    if (edit->published || owner->finishing || owner->revision == UINT64_MAX || edit->revision != owner->revision) return owner->error = 2;
    if (edit->add) ++edit->candidate->references; /* Active ownership, preflighted at preparation. */
    CoverageGroup *group = edit->candidate->group;
    edit->before = group->adopted; group->adopted = edit->after; edit->after = NULL;
    coverage_membership(edit->candidate, edit->add);
    edit->previous = owner->top; owner->top = edit; edit->published = 1; ++owner->revision;
    return owner->error = 0;
}
void gm_live_coverage_finish(GmLiveCoverageEdit *edit, int commit) {
    if (!edit) return;
    GmLiveCoverage *owner = edit->owner;
    if (edit->published) {
        int decision = commit ? 2 : 1;
        if (owner->top != edit || (owner->finishing && owner->finishing != decision)) { owner->error = 2; return; }
        owner->finishing = decision;
        if (!commit) {
            CoverageGroup *group = edit->candidate->group;
            gm_live_snapshot_destroy(group->adopted); group->adopted = edit->before; edit->before = NULL;
            coverage_membership(edit->candidate, !edit->add);
            if (edit->add) coverage_candidate_release(edit->candidate);
            owner->revision = edit->revision;
        } else {
            gm_live_snapshot_destroy(edit->before); edit->before = NULL;
            if (!edit->add) coverage_candidate_release(edit->candidate);
        }
        owner->top = edit->previous;
        if (!owner->top) owner->finishing = 0;
    }
    gm_live_snapshot_destroy(edit->after); coverage_candidate_release(edit->candidate);
    --owner->edits; coverage_free(edit); owner->error = 0;
}
static double coverage_generation_end(const CoverageGroup *group, uint64_t generation) {
    if (!group) return -INFINITY;
    if (coverage_observing) ++coverage_work[0];
    if (group->first_generation > generation || group->last_generation < generation) return -INFINITY;
    if (group->first_generation == generation && group->last_generation == generation) return group->maximum;
    double end = group->generation == generation ? gm_live_snapshot_end(group->adopted) : -INFINITY;
    end = fmax(end, coverage_generation_end(group->left, generation));
    return fmax(end, coverage_generation_end(group->right, generation));
}
double gm_live_coverage_generation_end(GmLiveCoverage *owner, uint64_t generation) {
    if (!owner) return -INFINITY;
    owner->error = coverage_generation(generation) ? 0 : -1;
    return owner->error ? -INFINITY : coverage_generation_end(owner->groups, generation);
}
GmLiveObservation *gm_live_coverage_observation(GmLiveCoverage *owner, uint64_t generation, double time, const GmLiveKey *id) {
    if (!owner) return NULL;
    owner->error = coverage_generation(generation) && coverage_time(time) && id ? 0 : -1;
    if (owner->error) return NULL;
    CoverageGroup *group = coverage_group_find(owner, generation, time);
    return group ? gm_live_snapshot_get(group->adopted, id) : NULL;
}
uint64_t gm_live_coverage_count(const GmLiveCoverage *owner) { return owner ? owner->count : 0; }
static void coverage_destroy_candidates(CoverageNode *node) {
    if (!node) return;
    CoverageNode *left = node->left, *right = node->right;
    GmLiveCoverageCandidate *candidate = coverage_candidate(node, 0);
    coverage_destroy_candidates(left); coverage_destroy_candidates(right); coverage_candidate_release(candidate);
}
static void coverage_destroy_groups(CoverageGroup *group) {
    if (!group) return;
    CoverageGroup *left = group->left, *right = group->right;
    coverage_destroy_groups(left); coverage_destroy_groups(right); coverage_destroy_candidates(group->candidates);
}
void gm_live_coverage_destroy(GmLiveCoverage *owner) {
    if (!owner) return;
    if (owner->edits) { owner->error = 2; return; }
    coverage_destroy_groups(owner->groups); coverage_free(owner->identities); coverage_free(owner);
}
const double *gm_live_coverage_memory(void) { return coverage_memory; }
const double *gm_live_coverage_observe(int enabled) { coverage_observing = enabled != 0; return coverage_work; }
