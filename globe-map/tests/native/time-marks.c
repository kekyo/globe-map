#include "time-marks.h"
#include <assert.h>
#include <float.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int observe;
static size_t allocations, releases;
void *__real_malloc(size_t bytes);
void *__real_calloc(size_t count, size_t bytes);
void *__real_realloc(void *pointer, size_t bytes);
void __real_free(void *pointer);
void *__wrap_malloc(size_t bytes) { if (observe) allocations++; return __real_malloc(bytes); }
void *__wrap_calloc(size_t count, size_t bytes) { if (observe) allocations++; return __real_calloc(count, bytes); }
void *__wrap_realloc(void *pointer, size_t bytes) { if (observe) allocations++; return __real_realloc(pointer, bytes); }
void __wrap_free(void *pointer) { if (observe) releases++; __real_free(pointer); }

static uint64_t bits(double value) { uint64_t result; memcpy(&result, &value, 8); return result; }
static void same(double actual, double expected) { assert(bits(actual) == bits(expected)); }
static void fill(double *output, size_t count) { for (size_t i = 0; i < count; i++) output[i] = -123.75; }
static void unchanged(const double *output, size_t count) { for (size_t i = 0; i < count; i++) same(output[i], -123.75); }

static void plan_cases(void) {
    double out[5];
    assert(gm_time_marks_plan(0, 1000, 105, out) == 0);
    same(out[0], 1); same(out[1], 0); same(out[2], 1); same(out[3], 1000); same(out[4], 10);
    assert(gm_time_marks_plan(0.75, 100.5, 105, out) == 0);
    same(out[4], 1);
    assert(gm_time_marks_plan(-100.75, -0.25, 105, out) == 0); same(out[4], 1);
    assert(gm_time_marks_plan(-8.64e15, 8.64e15, 1, out) == 0);
    same(out[1], 5); same(out[2], 100000); same(out[4], 172800000000000.0);
    assert(gm_time_marks_plan(-0.0, 0, 1, out) == 0); same(out[4], 1);
    const double disabled[] = {0, -0.0, -1, NAN, INFINITY, -INFINITY};
    for (size_t i = 0; i < sizeof(disabled) / sizeof(disabled[0]); i++) {
        assert(gm_time_marks_plan(0, 200, disabled[i], out) == 0);
        for (size_t j = 0; j < 4; j++) same(out[j], 0);
        same(out[4], 2);
    }
}

static void width_cases(void) {
    double out;
    const uint16_t ascii[] = {'a','a','a','a','a','a','a','a','a','a'};
    assert(gm_time_marks_label_width(ascii, 10, 1000, &out) == 0);
    assert(bits(out) == UINT64_C(0x404f000000000002));
    const uint16_t text[] = {'A',0xff,0x100,0xd83d,0xde00,0xd800,'B',0xdc00};
    assert(gm_time_marks_label_width(text, 8, 1000, &out) == 0); same(out, 58.6);
    assert(gm_time_marks_label_width(text, 8, 7, &out) == 0); same(out, 7);
    assert(gm_time_marks_label_width(NULL, 0, 7, &out) == 0); same(out, 0);
    const uint16_t boundary[] = {0xdbff,0xdfff,0xd800,0xdc00,0xdc00,0xd800};
    assert(gm_time_marks_label_width(boundary, 6, 100, &out) == 0); same(out, 40);
}

static void layout_cases(void) {
    const uint16_t text[] = {'a'};
    double out[16]; fill(out, 16);
    const double candidates[] = {0,0,1, 50,0,1, 100,0,1};
    assert(gm_time_marks_layout(0,100,100,50,candidates,3,text,1,0,1,out,4) == 3);
    const double expected[] = {0,0,6.2,0, 3,50,6.2,1, 2,100,6.2,2};
    for (size_t i = 0; i < 12; i++) same(out[i], expected[i]);
    unchanged(out + 12, 4);
    const double unsorted[] = {75,0,0, 25,0,0};
    assert(gm_time_marks_layout(0,100,100,10,unsorted,2,NULL,0,0,0,out,3) == 2);
    same(out[0],2); same(out[1],10); same(out[4],0); same(out[5],75);
    const double duplicate[] = {0.5,0,1};
    assert(gm_time_marks_layout(0,1,DBL_MAX,0.5,duplicate,1,text,1,0,1,out,2) == 2);
    same(out[0],0); same(out[4],1); same(out[1],0.5); same(out[5],0.5);
    const double empty_duplicate[] = {0.5,0,0};
    assert(gm_time_marks_layout(0,1,DBL_MAX,0.5,empty_duplicate,1,NULL,0,0,0,out,2) == 2);
    same(out[0],0); same(out[4],1); same(out[2],0); same(out[6],0);
    const double zero[] = {-0.0,-0.0,-0.0};
    assert(gm_time_marks_layout(-0.0,1,100,NAN,zero,1,NULL,0,UINT32_MAX,UINT32_MAX,out,1) == 1);
    same(out[1],-0.0);
    const double gap[] = {0,0,0,8,0,0,15.999999999999998,0,0,16,0,0};
    assert(gm_time_marks_layout(0,100,100,NAN,gap,4,NULL,0,0,0,out,4) == 3);
    same(out[0],0); same(out[4],1); same(out[8],3);
    const double edge[] = {-1,0,0,101,0,0};
    assert(gm_time_marks_layout(0,100,100,NAN,edge,2,NULL,0,0,0,out,2) == 0);
    assert(gm_time_marks_layout(0.5,0.5,100,0.5,NULL,0,NULL,0,0,0,out,1) == 1);
    same(out[1],0.5); same(out[2],0); same(out[3],1);
    // Exactly 8px from now is accepted on both sides, including rounded equality.
    const double touching[] = {56,0,0,72,0,0};
    assert(gm_time_marks_layout(0,128,128,64,touching,2,NULL,0,0,0,out,3) == 3);
    same(out[0],0); same(out[1],56); same(out[4],2); same(out[5],64); same(out[8],1); same(out[9],72);
    const double rounded_touch[] = {56.00000000000001,0,0};
    assert(gm_time_marks_layout(0,128,128,64,rounded_touch,1,NULL,0,0,0,out,2) == 2);
    same(out[0],0); same(out[1],56.00000000000001); same(out[4],1); same(out[5],64);
    const double overlapping[] = {56.000000000000014,0,0,71.99999999999999,0,0};
    assert(gm_time_marks_layout(0,128,128,64,overlapping,2,NULL,0,0,0,out,3) == 1);
    same(out[0],2); same(out[1],64);
    // Division overflows before multiplication even when the final width is tiny.
    const double tiny = 0x1p-1074;
    const double overflow_position[] = {-1,0,0,1,0,0,0,0,0,tiny,0,0};
    assert(gm_time_marks_layout(0,tiny,tiny,NAN,overflow_position,4,NULL,0,0,0,out,4) == 1);
    same(out[0],2); same(out[1],0); same(out[3],1);
    assert(gm_time_marks_layout(0,tiny,DBL_MAX,NAN,overflow_position,4,NULL,0,0,0,out,4) == 2);
    same(out[0],2); same(out[4],3); same(out[5],tiny);
}

static void validation_cases(void) {
    const double invalid[] = {NAN,INFINITY,-INFINITY,8640000000000001.0,-8640000000000001.0};
    double out[4004]; fill(out,4004);
    const uint16_t text[] = {'x'};
    double row[] = {0,0,1};
    for (size_t i = 0; i < sizeof(invalid) / sizeof(invalid[0]); i++) {
        assert(gm_time_marks_plan(invalid[i],100,100,out) == -1); unchanged(out,4004);
        assert(gm_time_marks_plan(0,invalid[i],NAN,out) == -1); unchanged(out,4004);
        assert(gm_time_marks_layout(invalid[i],100,NAN,0,NULL,0,NULL,0,0,0,out,0) == -1); unchanged(out,4004);
        assert(gm_time_marks_layout(0,invalid[i],100,0,row,1,text,1,0,1,out,2) == -1); unchanged(out,4004);
        const double bad_candidate[] = {invalid[i],0,1};
        assert(gm_time_marks_layout(0,100,100,NAN,bad_candidate,1,text,1,0,0,out,1) == -1); unchanged(out,4004);
    }
    assert(gm_time_marks_plan(1,0,100,out) == -1); unchanged(out,4004);
    assert(gm_time_marks_plan(0,1,100,NULL) == -1);
    const double widths[] = {0,-0.0,-1,NAN,INFINITY,-INFINITY};
    for (size_t i = 0; i < sizeof(widths) / sizeof(widths[0]); i++) {
        assert(gm_time_marks_label_width(text,1,widths[i],out) == -1); unchanged(out,4004);
        // Disabled axes ignore every remaining argument, including invalid addresses.
        assert(gm_time_marks_layout(0,1,widths[i],0,(const double *)(uintptr_t)1,UINT32_MAX,
            (const uint16_t *)(uintptr_t)1,UINT32_MAX,UINT32_MAX,UINT32_MAX,
            (double *)(uintptr_t)1,UINT32_MAX) == 0);
    }
    assert(gm_time_marks_label_width(NULL,1,100,out) == -1); unchanged(out,4004);
    assert(gm_time_marks_label_width(text,1,100,NULL) == -1);
    assert(gm_time_marks_layout(1,0,100,0,NULL,0,NULL,0,0,0,out,0) == -1); unchanged(out,4004);
    assert(gm_time_marks_layout(0,1,100,0,row,1001,text,1,0,1,out,1001) == -1); unchanged(out,4004);
    assert(gm_time_marks_layout(0,1,100,0,NULL,1,text,1,0,1,out,2) == -1); unchanged(out,4004);
    assert(gm_time_marks_layout(0,1,100,NAN,row,1,NULL,1,0,0,out,1) == -1); unchanged(out,4004);
    assert(gm_time_marks_layout(0,1,100,NAN,row,1,text,1,0,0,NULL,1) == -1);
    assert(gm_time_marks_layout(0,1,100,0,row,1,text,1,0,1,out,1) == -1); unchanged(out,4004);
    const double invalid_slice[] = {-1,0.5,NAN,INFINITY,4294967296.0,4294967295.0};
    for (size_t i = 0; i < sizeof(invalid_slice) / sizeof(invalid_slice[0]); i++) {
        row[1] = invalid_slice[i];
        assert(gm_time_marks_layout(0,1,100,NAN,row,1,text,1,0,0,out,1) == -1); unchanged(out,4004);
        row[1] = 0; row[2] = invalid_slice[i];
        assert(gm_time_marks_layout(0,1,100,NAN,row,1,text,1,0,0,out,1) == -1); unchanged(out,4004);
        row[2] = 1;
    }
    const double bad_late[] = {0,0,1, NAN,0,1};
    assert(gm_time_marks_layout(0,1,100,NAN,bad_late,2,text,1,0,0,out,2) == -1); unchanged(out,4004);
    assert(gm_time_marks_layout(0,1,100,0,NULL,0,text,1,UINT32_MAX,1,out,1) == -1); unchanged(out,4004);
    assert(gm_time_marks_layout(0,1,100,0,NULL,0,text,1,1,UINT32_MAX,out,1) == -1); unchanged(out,4004);
    // Invalid slices must be rejected before accessing the deliberately short text storage.
    const double wrapping_slice[] = {0,4294967295.0,1};
    assert(gm_time_marks_layout(0,1,100,NAN,wrapping_slice,1,text,UINT32_MAX,0,0,out,1) == -1); unchanged(out,4004);
    const double wrapping_length[] = {0,1,4294967295.0};
    assert(gm_time_marks_layout(0,1,100,NAN,wrapping_length,1,text,UINT32_MAX,0,0,out,1) == -1); unchanged(out,4004);
    assert(gm_time_marks_layout(0,1,100,0,NULL,0,text,UINT32_MAX,UINT32_MAX,1,out,1) == -1); unchanged(out,4004);
    assert(gm_time_marks_layout(0,1,100,0,NULL,0,text,UINT32_MAX,1,UINT32_MAX,out,1) == -1); unchanged(out,4004);
    assert(gm_time_marks_layout(0,1,100,NAN,NULL,0,NULL,0,UINT32_MAX,UINT32_MAX,NULL,0) == 0);
    assert(gm_time_marks_layout(0,1,100,INFINITY,NULL,0,NULL,0,UINT32_MAX,UINT32_MAX,NULL,0) == 0);
    assert(gm_time_marks_layout(0,1,100,-INFINITY,NULL,0,NULL,0,UINT32_MAX,UINT32_MAX,NULL,0) == 0);
}

static void lifetime_cases(void) {
    double first[5], second[5];
    assert(gm_time_marks_plan(-0.0,100,105,first) == 0);
    memcpy(second,first,sizeof(first));
    double later[5]; assert(gm_time_marks_plan(0,1000000,105,later) == 0);
    assert(memcmp(first,second,sizeof(first)) == 0);
    const uint16_t text[] = {'a'}; const double rows[] = {0,0,1,100,0,1};
    double output[12], saved[12]; fill(output,12);
    assert(gm_time_marks_layout(0,100,100,NAN,rows,2,text,1,0,0,output,3) == 2);
    memcpy(saved,output,sizeof(output));
    assert(gm_time_marks_plan(0,0,100,later) == 0);
    assert(memcmp(output,saved,sizeof(output)) == 0);
    assert(gm_time_marks_layout(0,100,100,0,rows,2,text,1,1,1,output,3) == -1);
    assert(memcmp(output,saved,sizeof(output)) == 0);
}

static void allocation_cases(void) {
    double plan[5], width[1], output[8]; const uint16_t text[] = {'a'};
    const double rows[] = {0,0,1,100,0,1};
    observe = 1;
    for (size_t i = 0; i < 10000; i++) {
        assert(gm_time_marks_plan(0,100,105,plan) == 0);
        assert(gm_time_marks_label_width(text,1,100,width) == 0);
        assert(gm_time_marks_layout(0,100,100,NAN,rows,2,text,1,0,0,output,2) == 2);
    }
    observe = 0;
    assert(allocations == 0 && releases == 0);
    printf("{\"calls\":30000,\"outputPayloadBytes\":1120000,\"callerOutputBytes\":%zu,\"allocationCalls\":%zu,\"freeCalls\":%zu}\n",
        sizeof(plan)+sizeof(width)+sizeof(output), allocations,releases);
}

static uint32_t read_u32(FILE *input) {
    unsigned char bytes[4]; assert(fread(bytes,1,4,input) == 4);
    return (uint32_t)bytes[0] | (uint32_t)bytes[1]<<8 | (uint32_t)bytes[2]<<16 | (uint32_t)bytes[3]<<24;
}
static double read_double(FILE *input) {
    unsigned char bytes[8]; assert(fread(bytes,1,8,input) == 8); uint64_t value = 0;
    for (size_t i = 0; i < 8; i++) value |= (uint64_t)bytes[i] << (8*i);
    double result; memcpy(&result,&value,8); return result;
}
static void corpus_cases(const char *path) {
    FILE *input = fopen(path,"rb"); assert(input); uint32_t cases = read_u32(input);
    double candidates[3000], output[4004]; uint16_t text[65536];
    for (uint32_t i = 0; i < cases; i++) {
        uint32_t op = read_u32(input), count = read_u32(input), length = read_u32(input),
            now_offset = read_u32(input), now_length = read_u32(input), capacity = read_u32(input),
            output_length = read_u32(input); int32_t expected_status = (int32_t)read_u32(input);
        assert(count <= 1000 && length <= 65536 && output_length <= 4004 && capacity <= 1001);
        double start = read_double(input), end = read_double(input), width = read_double(input), now = read_double(input);
        for (uint32_t j = 0; j < count*3; j++) candidates[j] = read_double(input);
        for (uint32_t j = 0; j < length; j++) {
            unsigned char bytes[2]; assert(fread(bytes,1,2,input) == 2);
            text[j] = (uint16_t)bytes[0] | (uint16_t)bytes[1]<<8;
        }
        fill(output,4004);
        int status = op == 0 ? gm_time_marks_plan(start,end,width,output) : op == 1 ?
            gm_time_marks_label_width(text,length,width,output) :
            gm_time_marks_layout(start,end,width,now,candidates,count,text,length,now_offset,now_length,output,capacity);
        if (status != expected_status) { fprintf(stderr,"case %u op%u: status%d expected%d\n",i,op,status,expected_status); abort(); }
        for (uint32_t j = 0; j < output_length; j++) {
            double expected = read_double(input);
            if (bits(output[j]) != bits(expected)) {
                fprintf(stderr,"case %u op%u output%u: %a expected %a\n",i,op,j,output[j],expected); abort();
            }
        }
        unchanged(output+output_length,4004-output_length);
    }
    assert(fgetc(input) == EOF && !ferror(input)); assert(fclose(input) == 0);
    printf("{\"cases\":%u,\"bitExact\":true}\n",cases);
}

int main(int argc, char **argv) {
    assert(sizeof(double) == 8 && DBL_MANT_DIG == 53 && FLT_RADIX == 2 && argc >= 2);
    if (!strcmp(argv[1],"plan")) plan_cases();
    else if (!strcmp(argv[1],"width")) width_cases();
    else if (!strcmp(argv[1],"layout")) layout_cases();
    else if (!strcmp(argv[1],"validation")) validation_cases();
    else if (!strcmp(argv[1],"lifetime")) lifetime_cases();
    else if (!strcmp(argv[1],"allocation")) allocation_cases();
    else if (!strcmp(argv[1],"corpus")) { assert(argc == 3); corpus_cases(argv[2]); }
    else abort();
    puts("ok"); return 0;
}
