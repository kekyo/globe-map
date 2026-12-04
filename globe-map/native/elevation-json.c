// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

#include "elevation-json.h"
#include "elevation-samples-internal.h"
#include "json-number.h"
#include <float.h>
#include <math.h>
#include <string.h>

enum { KIND_NONE, KIND_OBJECT, KIND_ARRAY, KIND_STRING, KIND_NUMBER, KIND_NULL, KIND_BOOL };
enum { ARRAY_FIRST, ARRAY_VALUE, ARRAY_AFTER, OBJECT_FIRST, OBJECT_KEY, OBJECT_COLON, OBJECT_VALUE, OBJECT_AFTER };
enum { TOKEN_NONE, TOKEN_STRING, TOKEN_NUMBER, TOKEN_LITERAL };
enum { FORMAT, VERSION, REFERENCE, UNIT, TILING, WIDTH, HEIGHT, LOCATION, HALO, BOUNDS, VALUES };
enum { PHASE_UTF8, PHASE_SYNTAX, PHASE_METADATA, PHASE_BOUNDS, PHASE_VALUES, PHASE_COMPLETE };

/* The syntax pass retains only the last top-level field's source span and
   fixed summary. No JSON DOM or per-sample numeric array is constructed. */
typedef struct JsonSpan {
    uint32_t start, end, count, units;
    double number;
    unsigned kind, text_matches, control;
    uint16_t first, last;
} JsonSpan;

/* Only initialized stack slots are read. Blocks never move, and a later pass
   reuses them without clearing/copying a depth-dependent contiguous array. */
typedef struct JsonStack {
    struct JsonStack *previous, *next;
    uint8_t state[1024];
} JsonStack;

typedef struct JsonParser {
    JsonStack *head, *block;
    uint32_t depth, position, end, skip_until;
    unsigned token, kind, root_kind, root_started, root_done, is_key;
    unsigned escape, hex_left, hex_value, utf8_left, codepoint;
    unsigned text_matches, text_control, key_invalid;
    uint32_t text_units;
    uint16_t text_first, text_last;
    char key[24];
    const char *literal;
    unsigned literal_at;
    int current_key, failure;
    JsonSpan *fields, *active;
    unsigned field_count, fields_mask, unknown;
    uint16_t *reference_output;
    uint32_t reference_capacity;
    GmJsonNumber number;
} JsonParser;

struct GmElevationJson {
    uint8_t *input;
    uint16_t *reference;
    GmElevationSamples *samples;
    uint32_t length, utf8_position, width, height, stride, rows, count, completed;
    unsigned utf8_left, utf8_minimum, utf8_maximum;
    unsigned phase, error, started, taken;
    int status;
    double syntax_bytes, metadata_bytes, value_bytes;
    double halo, west, north, east, south;
    unsigned tiling, location;
    JsonSpan fields[11], bounds[4];
    JsonParser parser;
    double info[23];
};

static const char *const field_names[] = {
    "format", "version", "verticalReference", "unit", "tilingScheme", "width",
    "height", "sampleLocation", "halo", "bounds", "values"
};
static const char *const bound_names[] = { "west", "north", "east", "south" };
static const char *const text_names[] = {
    "chronical-elevation-grid", "meters", "equirectangular", "web-mercator",
    "nodes", "cell-centers"
};
static const unsigned text_lengths[] = { 24, 6, 15, 12, 5, 12 };

static void update_info(GmElevationJson *d) {
    double *i = d->info;
    i[0] = d->width; i[1] = d->height; i[2] = d->stride; i[3] = d->rows;
    i[4] = d->count; i[5] = d->length; i[6] = d->utf8_position;
    i[7] = d->syntax_bytes; i[8] = d->metadata_bytes; i[9] = d->value_bytes;
    i[10] = d->completed; i[11] = d->tiling; i[12] = d->location; i[13] = d->halo;
    i[14] = d->west; i[15] = d->north; i[16] = d->east; i[17] = d->south;
    i[18] = d->fields[REFERENCE].units; i[19] = d->status; i[20] = d->phase;
    i[21] = d->taken; i[22] = d->error;
}

static int finish_step(GmElevationJson *d, int status) {
    d->status = status;
    update_info(d);
    return status;
}

GmElevationJson *gm_elevation_json_create(uint32_t length) {
    if (length > GM_JSON_NUMBER_INPUT_LIMIT) return NULL;
    GmElevationJson *d = gm_elevation_allocate(sizeof(*d), GM_ELEVATION_OWNER_BYTES);
    if (!d) return NULL;
    memset(d, 0, sizeof(*d));
    d->length = length;
    gm_elevation_decoder_count(1);
    d->input = gm_elevation_allocate((size_t)length + 1, GM_ELEVATION_INPUT_BYTES);
    if (!d->input) { gm_elevation_json_destroy(d); return NULL; }
    d->input[length] = 0;
    update_info(d);
    return d;
}

uint8_t *gm_elevation_json_input(GmElevationJson *d) { return d && !d->started ? d->input : NULL; }

static int utf8_byte(GmElevationJson *d, uint8_t byte) {
    if (d->utf8_left) {
        if (byte < d->utf8_minimum || byte > d->utf8_maximum) return 0;
        --d->utf8_left; d->utf8_minimum = 0x80; d->utf8_maximum = 0xbf;
        return 1;
    }
    d->utf8_minimum = 0x80; d->utf8_maximum = 0xbf;
    if (byte < 0x80) return 1;
    if (byte >= 0xc2 && byte <= 0xdf) d->utf8_left = 1;
    else if (byte >= 0xe0 && byte <= 0xef) {
        d->utf8_left = 2;
        if (byte == 0xe0) d->utf8_minimum = 0xa0;
        if (byte == 0xed) d->utf8_maximum = 0x9f;
    } else if (byte >= 0xf0 && byte <= 0xf4) {
        d->utf8_left = 3;
        if (byte == 0xf0) d->utf8_minimum = 0x90;
        if (byte == 0xf4) d->utf8_maximum = 0x8f;
    } else return 0;
    return 1;
}

static void parser_reset(GmElevationJson *d, uint32_t start, uint32_t end, JsonSpan *fields, unsigned count) {
    JsonStack *head = d->parser.head;
    memset(&d->parser, 0, sizeof(d->parser));
    d->parser.head = head;
    d->parser.position = start; d->parser.end = end;
    d->parser.fields = fields; d->parser.field_count = count;
    d->parser.current_key = -1;
}

static uint8_t *top_state(JsonParser *p) { return &p->block->state[(p->depth - 1) % 1024]; }

static int push_state(JsonParser *p, uint8_t state) {
    if (p->depth % 1024 == 0) {
        JsonStack *next = p->block ? p->block->next : p->head;
        if (!next) {
            next = gm_elevation_allocate(sizeof(*next), GM_ELEVATION_OWNER_BYTES);
            if (!next) { p->failure = -3; return 0; }
            next->previous = p->block; next->next = NULL;
            if (p->block) p->block->next = next;
            else p->head = next;
        }
        p->block = next;
    }
    p->block->state[p->depth % 1024] = state;
    ++p->depth;
    return 1;
}

static void pop_state(JsonParser *p) {
    --p->depth;
    if (p->depth % 1024 == 0) p->block = p->block->previous;
}

static int whitespace(uint8_t byte) { return byte == ' ' || byte == '\t' || byte == '\r' || byte == '\n'; }

static int trim_space(uint16_t unit) {
    /* ECMAScript WhiteSpace + LineTerminator, not the host C locale's isspace. */
    return (unit >= 9 && unit <= 13) || unit == 0x20 || unit == 0xa0 ||
        unit == 0x1680 || (unit >= 0x2000 && unit <= 0x200a) ||
        unit == 0x2028 || unit == 0x2029 || unit == 0x202f || unit == 0x205f ||
        unit == 0x3000 || unit == 0xfeff;
}

static int emit_unit(JsonParser *p, uint16_t unit) {
    if (!p->text_units) p->text_first = unit;
    p->text_last = unit;
    if (unit <= 0x1f || unit == 0x7f) p->text_control = 1;
    for (unsigned i = 0; i < 6; ++i)
        if (p->text_units >= text_lengths[i] || unit != (uint8_t)text_names[i][p->text_units])
            p->text_matches &= ~(1u << i);
    if (p->is_key) {
        if (p->text_units < sizeof(p->key) && unit < 128) p->key[p->text_units] = (char)unit;
        else p->key_invalid = 1;
    }
    if (p->reference_output) {
        if (p->text_units >= p->reference_capacity) return 0;
        p->reference_output[p->text_units] = unit;
    }
    ++p->text_units;
    return 1;
}

static int complete_value(GmElevationJson *d, unsigned kind, double number, uint32_t end, uint32_t *samples) {
    JsonParser *p = &d->parser;
    if (p->depth == 1 && p->active) {
        JsonSpan *s = p->active;
        s->end = end;
        if (kind == KIND_NUMBER) s->number = number;
        if (kind == KIND_STRING) {
            s->units = p->text_units; s->first = p->text_first; s->last = p->text_last;
            s->control = p->text_control; s->text_matches = p->text_matches;
        }
        p->active = NULL;
    }
    if (d->phase == PHASE_VALUES && p->depth == 1) {
        if (!*samples || d->completed >= d->count) { d->error = 5; p->failure = -1; return 0; }
        float value = 0;
        if (kind == KIND_NUMBER) {
            /* Reject outside the Float32 range before the C conversion itself.
               The tighter drawing limit is still checked after rounding. */
            if (!isfinite(number) || fabs(number) > FLT_MAX) {
                d->error = 8; p->failure = -1; return 0;
            }
            value = (float)number;
            if (!isfinite(number) || !isfinite(value) || value <= -6378137.0 ||
                value > FLT_MAX / 2 || fabs((double)value - number) > 0.01 + fabs(number) * DBL_EPSILON * 4) {
                d->error = 8; p->failure = -1; return 0;
            }
        } else if (kind != KIND_NULL) { d->error = 8; p->failure = -1; return 0; }
        gm_elevation_samples_put(d->samples, d->completed++, value, kind != KIND_NULL);
        gm_elevation_count(GM_ELEVATION_SAMPLE_WORK, 1);
        --*samples;
    }
    if (!p->depth) p->root_done = 1;
    return 1;
}

static void begin_string(JsonParser *p, unsigned key) {
    p->token = TOKEN_STRING; p->is_key = key;
    p->escape = p->hex_left = p->hex_value = p->utf8_left = p->codepoint = 0;
    p->text_units = p->text_control = p->key_invalid = 0;
    p->text_matches = 63; p->text_first = p->text_last = 0;
}

static int begin_value(GmElevationJson *d, uint8_t byte) {
    JsonParser *p = &d->parser;
    unsigned kind = byte == '{' ? KIND_OBJECT : byte == '[' ? KIND_ARRAY :
        byte == '"' ? KIND_STRING : byte == 'n' ? KIND_NULL :
        byte == 't' || byte == 'f' ? KIND_BOOL :
        byte == '-' || (byte >= '0' && byte <= '9') ? KIND_NUMBER : KIND_NONE;
    if (!kind) return 0;
    if (d->phase == PHASE_VALUES && p->depth == 1 && kind != KIND_NULL && kind != KIND_NUMBER) {
        d->error = 8; p->failure = -1; return 0;
    }
    if (p->depth == 2 && p->active && p->active->kind == KIND_ARRAY) ++p->active->count;
    if (p->depth == 1 && p->root_kind == KIND_OBJECT && p->fields) {
        p->active = p->current_key < 0 ? NULL : &p->fields[p->current_key];
        if (p->active) {
            memset(p->active, 0, sizeof(*p->active));
            p->active->kind = kind; p->active->start = p->position;
        }
    }
    if (!p->root_started) { p->root_started = 1; p->root_kind = kind; }
    p->kind = kind;
    if (kind == KIND_OBJECT) return push_state(p, OBJECT_FIRST);
    if (kind == KIND_ARRAY) return push_state(p, ARRAY_FIRST);
    if (kind == KIND_STRING) { begin_string(p, 0); return 1; }
    if (kind == KIND_NUMBER) {
        p->token = TOKEN_NUMBER; gm_json_number_reset(&p->number);
        return gm_json_number_push(&p->number, byte);
    }
    p->token = TOKEN_LITERAL;
    p->literal = byte == 'n' ? "null" : byte == 't' ? "true" : "false";
    p->literal_at = 1;
    return 1;
}

static int string_byte(GmElevationJson *d, uint8_t byte, uint32_t *samples) {
    JsonParser *p = &d->parser;
    if (p->hex_left) {
        unsigned digit = byte >= '0' && byte <= '9' ? (unsigned)(byte - '0') :
            byte >= 'a' && byte <= 'f' ? (unsigned)(byte - 'a' + 10) :
            byte >= 'A' && byte <= 'F' ? (unsigned)(byte - 'A' + 10) : 16u;
        if (digit > 15) return 0;
        p->hex_value = p->hex_value * 16 + digit;
        return --p->hex_left ? 1 : emit_unit(p, (uint16_t)p->hex_value);
    }
    if (p->escape) {
        p->escape = 0;
        if (byte == 'u') { p->hex_left = 4; p->hex_value = 0; return 1; }
        uint16_t unit;
        switch (byte) {
        case '"': case '\\': case '/': unit = byte; break;
        case 'b': unit = '\b'; break; case 'f': unit = '\f'; break;
        case 'n': unit = '\n'; break; case 'r': unit = '\r'; break; case 't': unit = '\t'; break;
        default: return 0;
        }
        return emit_unit(p, unit);
    }
    if (p->utf8_left) {
        p->codepoint = (p->codepoint << 6) | (byte & 0x3f);
        if (--p->utf8_left) return 1;
        if (p->codepoint <= 0xffff) return emit_unit(p, (uint16_t)p->codepoint);
        unsigned cp = p->codepoint - 0x10000;
        return emit_unit(p, (uint16_t)(0xd800 + (cp >> 10))) &&
            emit_unit(p, (uint16_t)(0xdc00 + (cp & 1023)));
    }
    if (byte == '"') {
        p->token = TOKEN_NONE;
        for (unsigned i = 0; i < 6; ++i)
            if (p->text_units != text_lengths[i]) p->text_matches &= ~(1u << i);
        if (!p->is_key) return complete_value(d, KIND_STRING, 0, p->position + 1, samples);
        *top_state(p) = OBJECT_COLON;
        if (p->depth == 1 && p->fields) {
            p->current_key = -1;
            const char *const *names = p->field_count == 4 ? bound_names : field_names;
            if (!p->key_invalid)
                for (unsigned i = 0; i < p->field_count; ++i)
                    if (strlen(names[i]) == p->text_units && !memcmp(names[i], p->key, p->text_units))
                        p->current_key = (int)i;
            if (p->current_key < 0) p->unknown = 1;
            else p->fields_mask |= 1u << p->current_key;
        }
        return 1;
    }
    if (byte == '\\') { p->escape = 1; return 1; }
    if (byte < 0x20) return 0;
    if (byte < 0x80) return emit_unit(p, byte);
    /* The first pass has already checked Unicode scalar UTF-8. */
    if (byte < 0xe0) { p->utf8_left = 1; p->codepoint = byte & 31; }
    else if (byte < 0xf0) { p->utf8_left = 2; p->codepoint = byte & 15; }
    else { p->utf8_left = 3; p->codepoint = byte & 7; }
    return 1;
}

static int parser_byte(GmElevationJson *d, uint8_t byte, uint32_t *samples) {
    JsonParser *p = &d->parser;
    if (p->position < p->skip_until) return 1;
    if (p->token == TOKEN_STRING) return string_byte(d, byte, samples);
    if (p->token == TOKEN_LITERAL) {
        if (byte != (uint8_t)p->literal[p->literal_at++]) return 0;
        if (!p->literal[p->literal_at]) {
            p->token = TOKEN_NONE;
            return complete_value(d, p->kind, 0, p->position + 1, samples);
        }
        return 1;
    }
    if (p->token == TOKEN_NUMBER) {
        if (!whitespace(byte) && byte != ',' && byte != ']' && byte != '}')
            return gm_json_number_push(&p->number, byte);
        double value;
        if (!gm_json_number_finish(&p->number, &value)) return 0;
        p->token = TOKEN_NONE;
        if (!complete_value(d, KIND_NUMBER, value, p->position, samples)) return 0;
    }
    if (whitespace(byte)) return 1;
    if (p->root_done) return 0;
    if (!p->depth) return begin_value(d, byte);
    uint8_t *state = top_state(p);
    if ((*state == ARRAY_FIRST || *state == ARRAY_AFTER) && byte == ']') {
        pop_state(p); return complete_value(d, KIND_ARRAY, 0, p->position + 1, samples);
    }
    if ((*state == OBJECT_FIRST || *state == OBJECT_AFTER) && byte == '}') {
        pop_state(p); return complete_value(d, KIND_OBJECT, 0, p->position + 1, samples);
    }
    switch (*state) {
    case ARRAY_FIRST: case ARRAY_VALUE:
        *state = ARRAY_AFTER; return begin_value(d, byte);
    case ARRAY_AFTER:
        if (byte != ',') return 0;
        *state = ARRAY_VALUE; return 1;
    case OBJECT_FIRST: case OBJECT_KEY:
        if (byte != '"') return 0;
        begin_string(p, 1); return 1;
    case OBJECT_COLON:
        if (byte != ':') return 0;
        *state = OBJECT_VALUE; return 1;
    case OBJECT_VALUE:
        *state = OBJECT_AFTER; return begin_value(d, byte);
    case OBJECT_AFTER:
        if (byte != ',') return 0;
        *state = OBJECT_KEY; return 1;
    default: return 0;
    }
}

static int parser_eof(GmElevationJson *d, uint32_t *samples) {
    JsonParser *p = &d->parser;
    if (p->token == TOKEN_NUMBER) {
        double value;
        if (!gm_json_number_finish(&p->number, &value)) return 0;
        p->token = TOKEN_NONE;
        if (!complete_value(d, KIND_NUMBER, value, p->position, samples)) return 0;
    }
    return !p->token && !p->depth && p->root_done;
}

static int string_is(const JsonSpan *s, unsigned flag) {
    return s->kind == KIND_STRING && (s->text_matches & flag);
}
static int dimension(const JsonSpan *s) {
    return s->kind == KIND_NUMBER && isfinite(s->number) && s->number >= 1 &&
        s->number <= 1048576 && floor(s->number) == s->number;
}
static int semantic_failure(GmElevationJson *d, unsigned error) { d->error = error; return 0; }

static int prepare_metadata(GmElevationJson *d) {
    JsonSpan *f = d->fields;
    JsonParser *p = &d->parser;
    /* Preserve schema -> metadata -> dimensions/nodes -> array length. Bounds
       are inspected in a later pass, before any sample can be rejected. */
    if (p->root_kind != KIND_OBJECT || p->unknown || p->fields_mask != 2047)
        return semantic_failure(d, 1);
    if (!string_is(&f[FORMAT], 1) || f[VERSION].kind != KIND_NUMBER || f[VERSION].number != 1 ||
        !string_is(&f[UNIT], 2) || f[REFERENCE].kind != KIND_STRING || !f[REFERENCE].units ||
        f[REFERENCE].control || trim_space(f[REFERENCE].first) || trim_space(f[REFERENCE].last) ||
        !string_is(&f[TILING], 4 | 8) || !string_is(&f[LOCATION], 16 | 32) ||
        f[HALO].kind != KIND_NUMBER || (f[HALO].number != 0 && f[HALO].number != 1))
        return semantic_failure(d, 2);
    d->halo = f[HALO].number;
    d->tiling = string_is(&f[TILING], 8) ? 1 : 0;
    d->location = string_is(&f[LOCATION], 32) ? 1 : 0;
    if (!dimension(&f[WIDTH]) || !dimension(&f[HEIGHT]) ||
        f[WIDTH].number * f[HEIGHT].number > 1048576) return semantic_failure(d, 3);
    d->width = (uint32_t)f[WIDTH].number; d->height = (uint32_t)f[HEIGHT].number;
    if (!d->location && (d->width < 2 || d->height < 2)) return semantic_failure(d, 4);
    d->stride = d->width + 2 * (uint32_t)d->halo; d->rows = d->height + 2 * (uint32_t)d->halo;
    if (d->stride > 1048576u / d->rows) return semantic_failure(d, 3);
    d->count = d->stride * d->rows;
    if (f[VALUES].kind != KIND_ARRAY || f[VALUES].count != d->count) return semantic_failure(d, 5);
    return 1;
}

static int validate_bounds(GmElevationJson *d) {
    JsonParser *p = &d->parser;
    if (p->root_kind != KIND_OBJECT || p->unknown || p->fields_mask != 15)
        return semantic_failure(d, 6);
    for (unsigned i = 0; i < 4; ++i)
        if (d->bounds[i].kind != KIND_NUMBER || !isfinite(d->bounds[i].number))
            return semantic_failure(d, 7);
    d->west = d->bounds[0].number; d->north = d->bounds[1].number;
    d->east = d->bounds[2].number; d->south = d->bounds[3].number;
    double limit = d->tiling ? 85.0511287798066 : 90;
    if (d->west < -180 || d->west >= 180 || d->east <= d->west || d->east > d->west + 360 ||
        d->north <= d->south || d->north > limit || d->south < -limit)
        return semantic_failure(d, 7);
    return 1;
}

int gm_elevation_json_step(GmElevationJson *d, uint32_t max_bytes, uint32_t max_samples) {
    if (!d || !max_bytes || !max_samples || d->taken) return -4;
    if (d->status) return d->status;
    if (!d->started) { d->started = 1; gm_elevation_count(GM_ELEVATION_INPUT_WORK, d->length); }
    uint32_t bytes = max_bytes, samples = max_samples;
    while (d->phase == PHASE_UTF8 && d->utf8_position < d->length && bytes) {
        uint8_t byte = d->input[d->utf8_position++]; --bytes;
        gm_elevation_count(GM_ELEVATION_UTF8_WORK, 1);
        if (!utf8_byte(d, byte)) return finish_step(d, -2);
    }
    if (d->phase == PHASE_UTF8) {
        if (d->utf8_position < d->length) return finish_step(d, 0);
        if (d->utf8_left) return finish_step(d, -2);
        d->phase = PHASE_SYNTAX;
        parser_reset(d, 0, d->length, d->fields, 11);
        if (d->length >= 3 && !memcmp(d->input, "\xef\xbb\xbf", 3)) d->parser.skip_until = 3;
    }
    for (;;) {
        JsonParser *p = &d->parser;
        while (p->position < p->end && bytes && (d->phase != PHASE_VALUES || samples)) {
            uint8_t byte = d->input[p->position];
            --bytes;
            if (d->phase == PHASE_SYNTAX) ++d->syntax_bytes;
            else if (d->phase == PHASE_VALUES) ++d->value_bytes;
            else ++d->metadata_bytes;
            int valid = parser_byte(d, byte, &samples);
            ++p->position;
            if (!valid) return finish_step(d, p->failure ? p->failure : -5);
        }
        if (p->position < p->end) return finish_step(d, 0);
        if (!parser_eof(d, &samples)) return finish_step(d, p->failure ? p->failure : -5);
        if (d->phase == PHASE_SYNTAX) {
            if (!prepare_metadata(d)) return finish_step(d, -1);
            d->reference = gm_elevation_allocate((size_t)d->fields[REFERENCE].units * 2, GM_ELEVATION_OWNER_BYTES);
            if (!d->reference) return finish_step(d, -3);
            d->phase = PHASE_METADATA;
            parser_reset(d, d->fields[REFERENCE].start, d->fields[REFERENCE].end, NULL, 0);
            d->parser.reference_output = d->reference;
            d->parser.reference_capacity = d->fields[REFERENCE].units;
        } else if (d->phase == PHASE_METADATA) {
            if (d->fields[BOUNDS].kind != KIND_OBJECT) {
                d->error = 6; return finish_step(d, -1);
            }
            d->phase = PHASE_BOUNDS;
            parser_reset(d, d->fields[BOUNDS].start, d->fields[BOUNDS].end, d->bounds, 4);
        } else if (d->phase == PHASE_BOUNDS) {
            if (!validate_bounds(d)) return finish_step(d, -1);
            d->samples = gm_elevation_samples_build(d->stride, d->rows);
            if (!d->samples) return finish_step(d, -3);
            d->phase = PHASE_VALUES;
            parser_reset(d, d->fields[VALUES].start, d->fields[VALUES].end, NULL, 0);
        } else {
            if (d->completed != d->count) { d->error = 5; return finish_step(d, -1); }
            gm_elevation_samples_finish(d->samples);
            d->phase = PHASE_COMPLETE;
            return finish_step(d, 1);
        }
    }
}

const double *gm_elevation_json_info(const GmElevationJson *d) { return d ? d->info : NULL; }
const uint16_t *gm_elevation_json_reference(const GmElevationJson *d) {
    return d && d->status == 1 ? d->reference : NULL;
}
GmElevationSamples *gm_elevation_json_take(GmElevationJson *d) {
    if (!d || d->status != 1 || d->taken) return NULL;
    GmElevationSamples *s = d->samples;
    d->samples = NULL; d->taken = 1; update_info(d);
    return s;
}
void gm_elevation_json_destroy(GmElevationJson *d) {
    if (!d) return;
    gm_elevation_samples_release(d->samples);
    JsonStack *block = d->parser.head;
    while (block) {
        JsonStack *next = block->next;
        gm_elevation_free(block, sizeof(*block), GM_ELEVATION_OWNER_BYTES);
        block = next;
    }
    gm_elevation_free(d->reference, (size_t)d->fields[REFERENCE].units * 2, GM_ELEVATION_OWNER_BYTES);
    gm_elevation_free(d->input, (size_t)d->length + 1, GM_ELEVATION_INPUT_BYTES);
    gm_elevation_decoder_count(-1);
    gm_elevation_free(d, sizeof(*d), GM_ELEVATION_OWNER_BYTES);
}
