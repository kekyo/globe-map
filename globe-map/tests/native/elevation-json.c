#include "elevation-json.h"
#include <assert.h>
#include <fenv.h>
#include <float.h>
#include <inttypes.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Only product allocations enter this ledger. Fixture text uses __real_malloc.
   Volatile prevents the compiler from hiding linker-wrap side effects. */
static struct { void *pointer; size_t bytes; } allocations[32768];
static size_t allocation_count;
static volatile size_t live_bytes, peak_bytes, allocation_calls, refused;
static volatile int64_t failure_index = -1;
static volatile size_t failure_attempt;
static size_t accounting_checks, injected_failures, allocation_sites;
static int observing;
void *__real_malloc(size_t bytes);
void __real_free(void *pointer);
void *__wrap_malloc(size_t bytes) {
    ++allocation_calls;
    if (failure_index >= 0 && failure_attempt++ == (size_t)failure_index) {
        failure_index = -1; ++refused; return NULL;
    }
    void *pointer = __real_malloc(bytes);
    if (!pointer) return NULL;
    assert(allocation_count < sizeof(allocations) / sizeof(allocations[0]));
    allocations[allocation_count].pointer = pointer;
    allocations[allocation_count++].bytes = bytes;
    live_bytes += bytes;
    if (live_bytes > peak_bytes) peak_bytes = live_bytes;
    return pointer;
}
void __wrap_free(void *pointer) {
    if (!pointer) return;
    size_t i;
    for (i = 0; i < allocation_count; ++i) if (allocations[i].pointer == pointer) break;
    assert(i < allocation_count);
    live_bytes -= allocations[i].bytes;
    allocations[i] = allocations[--allocation_count];
    __real_free(pointer);
}
static void account(void) {
    size_t before = allocation_calls;
    const double *memory = gm_elevation_memory();
    assert(memory[6] == (double)live_bytes);
    assert(memory[3] + memory[4] + memory[5] == memory[6]);
    if (observing) assert(memory[7] == (double)peak_bytes);
    assert(allocation_calls == before);
    ++accounting_checks;
}
static void observe(int enabled) {
    observing = enabled;
    gm_elevation_observe(enabled);
    peak_bytes = live_bytes;
    gm_elevation_reset_peaks();
    account();
}
static uint32_t float_bits(float value) {
    uint32_t bits; memcpy(&bits, &value, sizeof(bits)); return bits;
}
static uint64_t double_bits(double value) {
    uint64_t bits; memcpy(&bits, &value, sizeof(bits)); return bits;
}
static const char document[] =
    "{\"format\":\"chronical-elevation-grid\",\"version\":1,\"verticalReference\":\"unknown\","
    "\"unit\":\"meters\",\"tilingScheme\":\"equirectangular\",\"width\":2,\"height\":2,"
    "\"sampleLocation\":\"nodes\",\"halo\":-0,"
    "\"bounds\":{\"west\":-0,\"north\":1,\"east\":1,\"south\":-0},\"values\":[-0,42,null,-1.25]}";

static GmElevationJson *create(const uint8_t *bytes, size_t length) {
    assert(length <= UINT32_MAX);
    GmElevationJson *job = gm_elevation_json_create((uint32_t)length);
    account();
    if (job) {
        uint8_t *input = gm_elevation_json_input(job);
        assert(input);
        if (length) memcpy(input, bytes, length);
    }
    return job;
}
static int advance(GmElevationJson *job, uint32_t bytes, uint32_t samples) {
    double before[23]; memcpy(before, gm_elevation_json_info(job), sizeof(before));
    int status = gm_elevation_json_step(job, bytes, samples);
    const double *after = gm_elevation_json_info(job);
    double consumed = 0;
    for (unsigned i = 6; i <= 9; ++i) {
        assert(after[i] >= before[i]); consumed += after[i] - before[i];
    }
    assert(consumed <= bytes && after[10] - before[10] <= samples);
    if (!status) assert(consumed > 0 || after[10] > before[10] || after[20] != before[20]);
    assert(status == (int)after[19]);
    assert(!gm_elevation_json_input(job));
    account();
    return status;
}
static int finish(GmElevationJson *job, uint32_t bytes, uint32_t samples) {
    size_t steps = 0;
    int status;
    do {
        status = advance(job, bytes, samples);
        assert(++steps < 200000000u);
    } while (!status);
    double saved[23]; memcpy(saved, gm_elevation_json_info(job), sizeof(saved));
    size_t calls = allocation_calls;
    assert(gm_elevation_json_step(job, bytes, samples) == status);
    assert(!memcmp(saved, gm_elevation_json_info(job), sizeof(saved)));
    assert(allocation_calls == calls);
    account();
    return status;
}
static GmElevationSamples *decoded(const char *text) {
    GmElevationJson *job = create((const uint8_t *)text, strlen(text));
    assert(job && finish(job, 4096, 16384) == 1);
    GmElevationSamples *samples = gm_elevation_json_take(job);
    assert(samples);
    gm_elevation_json_destroy(job); account();
    return samples;
}
static void expected(const uint8_t *text, size_t length, int status, int error) {
    GmElevationJson *job = create(text, length);
    assert(job && finish(job, 7, 1) == status);
    assert(gm_elevation_json_info(job)[22] == error);
    if (status == 1) assert(gm_elevation_json_reference(job));
    else { assert(!gm_elevation_json_reference(job)); assert(!gm_elevation_json_take(job)); }
    gm_elevation_json_destroy(job); account();
}

static void lifecycle(void) {
    assert(!gm_elevation_json_info(NULL));
    assert(!gm_elevation_json_input(NULL));
    assert(!gm_elevation_json_reference(NULL));
    assert(!gm_elevation_json_take(NULL));
    assert(gm_elevation_json_step(NULL, 1, 1) == -4);
    gm_elevation_json_destroy(NULL);
    GmElevationJson *job = create((const uint8_t *)document, strlen(document));
    assert(job && !gm_elevation_json_take(job) && !gm_elevation_json_reference(job));
    double before[23]; memcpy(before, gm_elevation_json_info(job), sizeof(before));
    uint8_t *input = gm_elevation_json_input(job);
    assert(gm_elevation_json_step(job, 0, 1) == -4);
    assert(gm_elevation_json_step(job, 1, 0) == -4);
    assert(!memcmp(before, gm_elevation_json_info(job), sizeof(before)));
    assert(gm_elevation_json_input(job) == input);
    assert(finish(job, 1, 1) == 1);
    const double *info = gm_elevation_json_info(job);
    assert(info[0] == 2 && info[1] == 2 && info[2] == 2 && info[3] == 2 && info[4] == 4);
    assert(info[11] == 0 && info[12] == 0 && signbit(info[13]));
    assert(signbit(info[14]) && signbit(info[17]) && info[18] == 7 && info[20] == 5);
    const uint16_t *reference = gm_elevation_json_reference(job);
    for (unsigned i = 0; i < 7; ++i) assert(reference[i] == (uint16_t)"unknown"[i]);
    size_t calls = allocation_calls;
    GmElevationSamples *samples = gm_elevation_json_take(job);
    assert(samples && !gm_elevation_json_take(job) && allocation_calls == calls);
    assert(gm_elevation_json_info(job)[21] == 1);
    assert(gm_elevation_json_step(job, 1, 1) == -4);
    gm_elevation_json_destroy(job); account();
    assert(gm_elevation_samples_info(samples)[0] == 2 && gm_elevation_samples_info(samples)[3] == 3);
    const float *values = gm_elevation_samples_values(samples);
    const uint8_t *mask = gm_elevation_samples_mask(samples);
    assert(float_bits(values[0]) == 0x80000000u && values[1] == 42 && float_bits(values[2]) == 0 && values[3] == -1.25f);
    assert(mask[0] == 1 && mask[1] == 1 && mask[2] == 0 && mask[3] == 1);
    assert(gm_elevation_samples_retain(samples));
    gm_elevation_samples_release(samples); account();
    assert(gm_elevation_samples_values(samples)[1] == 42);
    gm_elevation_samples_release(samples); account();
}
static void syntax(void) {
    const char *invalid[] = {"", " ", "{", "[0,]", "{\"a\":1,}", "{}{}", "01", "1.", "1e+", "\"\\x20\"", "\"\\u000g\"", "\"a\n\""};
    for (unsigned i = 0; i < sizeof(invalid)/sizeof(invalid[0]); ++i)
        expected((const uint8_t *)invalid[i], strlen(invalid[i]), -5, 0);
    const char *root[] = {"null", "[]", "42", "true", "\"x\"", "{}"};
    for (unsigned i = 0; i < sizeof(root)/sizeof(root[0]); ++i)
        expected((const uint8_t *)root[i], strlen(root[i]), -1, 1);
}
static void utf8(void) {
    uint8_t invalid[] = {'{',0xff};
    expected(invalid, sizeof(invalid), -2, 0);
    const uint8_t sequences[][4] = {{0xc0,0x80,0,0},{0xed,0xa0,0x80,0},{0xf4,0x90,0x80,0x80},{0xe2,0x82,0,0}};
    const size_t sizes[] = {2,3,4,2};
    for (unsigned i=0;i<4;++i) expected(sequences[i],sizes[i],-2,0);
    size_t length = strlen(document);
    uint8_t *bom = __real_malloc(length + 6); assert(bom);
    memcpy(bom,"\xef\xbb\xbf",3); memcpy(bom+3,document,length);
    expected(bom,length+3,1,0);
    memcpy(bom+3,"\xef\xbb\xbf",3); memcpy(bom+6,document,length);
    expected(bom,length+6,-5,0);
    bom[0]=' '; memcpy(bom+1,"\xef\xbb\xbf",3); memcpy(bom+4,document,length);
    expected(bom,length+4,-5,0);
    __real_free(bom);
}
static char *nested(size_t depth) {
    size_t length = 11 + 2*depth + strlen(document);
    char *text = __real_malloc(length + 1); assert(text);
    size_t at = 0;
    memcpy(text+at,"{\"values\":",10); at += 10;
    memset(text+at,'[',depth); at += depth; text[at++]='0';
    memset(text+at,']',depth); at += depth; text[at++]=',';
    memcpy(text+at,document+1,strlen(document)-1); at += strlen(document)-1;
    text[at]=0;
    return text;
}
static void deep(void) {
    char *text = nested(65536);
    GmElevationJson *job = create((uint8_t *)text,strlen(text));
    assert(job && finish(job,31,1)==1);
    gm_elevation_json_destroy(job); account();
    text[strlen(text)-1]=',';
    expected((uint8_t *)text,strlen(text),-5,0);
    __real_free(text);
}
static void budgets(void) {
    const uint32_t budgets[][2]={{1,1},{3,1},{17,3},{65536,16384}};
    for(unsigned i=0;i<4;++i){
        GmElevationJson *job=create((uint8_t *)document,strlen(document));
        assert(job && finish(job,budgets[i][0],budgets[i][1])==1);
        gm_elevation_json_destroy(job); account();
    }
}
static void float_cast(void) {
    const char *numbers[] = {"1e40", "-1e40", "1e308", "-1e308"};
    const char *values = strstr(document, "[-0,42,null,-1.25]");
    assert(values);
    for (unsigned i = 0; i < 4; ++i) {
        char text[1024];
        int length = snprintf(text, sizeof(text), "%.*s[%s,0,0,0]}",
            (int)(values - document), document, numbers[i]);
        assert(length > 0 && (size_t)length < sizeof(text));
        GmElevationJson *job = create((uint8_t *)text, (size_t)length);
        assert(job);
        /* Clear sticky flags before the operation, then inspect only overflow
           and invalid. These tokens fit double, so strtod does not overflow.
           https://www.gnu.org/s/libc/manual/html_node/Status-bit-operations.html */
        assert(feclearexcept(FE_ALL_EXCEPT) == 0);
        assert(finish(job, 127, 2) == -1 && gm_elevation_json_info(job)[22] == 8);
        int raised = fetestexcept(FE_OVERFLOW | FE_INVALID);
        if (raised) fprintf(stderr, "finite token %s raised floating exception flags %d\n", numbers[i], raised);
        assert(raised == 0);
        gm_elevation_json_destroy(job); account();
    }
}
static void cancellation(void) {
    /* Stop at every boundary of the one-byte/one-cell schedule. */
    size_t terminal=0;
    GmElevationJson *job=create((uint8_t *)document,strlen(document)); assert(job);
    do { ++terminal; } while(!advance(job,1,1));
    gm_elevation_json_destroy(job); account();
    for(size_t stop=0;stop<=terminal;++stop){
        job=create((uint8_t *)document,strlen(document)); assert(job);
        for(size_t i=0;i<stop;++i) advance(job,1,1);
        gm_elevation_json_destroy(job); account(); assert(live_bytes==0);
    }
}
static void limits(void) {
    size_t calls=allocation_calls;
    assert(!gm_elevation_json_create(16u*1024u*1024u+1));
    assert(allocation_calls==calls);
    const size_t limit=16u*1024u*1024u;
    char *text=__real_malloc(limit); assert(text);
    memcpy(text,document,strlen(document)); memset(text+strlen(document),' ',limit-strlen(document));
    GmElevationJson *job=create((uint8_t *)text,limit); assert(job && finish(job,65536,16384)==1);
    gm_elevation_json_destroy(job); account(); __real_free(text);
    /* Keep the whole maximum-length reference in the native job. Only its
       representative UTF-16 units are inspected; no huge JS result is needed. */
    const char *reference_start=strstr(document,"unknown"); assert(reference_start);
    size_t reference_prefix=(size_t)(reference_start-document);
    size_t reference_length=limit-(strlen(document)-strlen("unknown"));
    size_t reference_suffix=strlen(document)-reference_prefix-strlen("unknown");
    text=__real_malloc(limit); assert(text);
    memcpy(text,document,reference_prefix);
    memset(text+reference_prefix,'a',reference_length);
    text[reference_prefix]='A';
    text[reference_prefix+reference_length/2]='M';
    text[reference_prefix+reference_length-1]='Z';
    memcpy(text+reference_prefix+reference_length,reference_start+strlen("unknown"),reference_suffix);
    assert(reference_prefix+reference_length+reference_suffix==limit);
    job=create((uint8_t *)text,limit); assert(job);
    memset(text,0,limit); __real_free(text);
    assert(finish(job,65536,16384)==1);
    const double *info=gm_elevation_json_info(job);
    assert(info[5]==limit && info[18]==reference_length);
    const uint16_t *reference=gm_elevation_json_reference(job); assert(reference);
    assert(reference[0]=='A' && reference[1]=='a');
    assert(reference[reference_length/2]=='M' && reference[reference_length/2+1]=='a');
    assert(reference[reference_length-2]=='a' && reference[reference_length-1]=='Z');
    const double *memory=gm_elevation_memory();
    assert(memory[0]==1 && memory[1]==1 && memory[2]==1);
    assert(memory[3]==limit+1 && memory[4]==20 && memory[5]>reference_length*2);
    GmElevationSamples *held=gm_elevation_json_take(job); assert(held);
    assert(gm_elevation_json_reference(job)==reference && reference[reference_length-1]=='Z');
    gm_elevation_json_destroy(job); account();
    memory=gm_elevation_memory();
    assert(memory[0]==0 && memory[1]==1 && memory[2]==1 && memory[3]==0 && memory[4]==20);
    assert(gm_elevation_samples_values(held)[1]==42);
    gm_elevation_samples_release(held); account(); assert(live_bytes==0);
    const char prefix[]="{\"format\":\"chronical-elevation-grid\",\"version\":1,\"verticalReference\":\"sphere\",\"unit\":\"meters\",\"tilingScheme\":\"equirectangular\",\"width\":1024,\"height\":1024,\"sampleLocation\":\"nodes\",\"halo\":0,\"bounds\":{\"west\":0,\"north\":1,\"east\":1,\"south\":0},\"values\":[";
    size_t count=1048576, length=strlen(prefix)+count*5+1;
    text=__real_malloc(length+1); assert(text); memcpy(text,prefix,strlen(prefix));
    size_t at=strlen(prefix);
    for(size_t i=0;i<count;++i){memcpy(text+at,"null,",5);at+=5;}
    text[at-1]=']';text[at++]='}';text[at]=0;
    job=create((uint8_t *)text,at);assert(job && finish(job,65536,16384)==1);
    GmElevationSamples *samples=gm_elevation_json_take(job);assert(samples);
    assert(gm_elevation_samples_info(samples)[2]==1048576 && gm_elevation_samples_info(samples)[3]==0);
    gm_elevation_json_destroy(job);gm_elevation_samples_release(samples);account();__real_free(text);
}
static void allocation(void) {
    GmElevationSamples *held=decoded(document);
    size_t baseline=live_bytes;
    char *deep_text=nested(9000);
    const char *paths[]={document,deep_text};
    for(unsigned path=0;path<2;++path){
        size_t before=allocation_calls;
        GmElevationJson *job=create((uint8_t *)paths[path],strlen(paths[path]));assert(job && finish(job,127,3)==1);
        size_t sites=allocation_calls-before;gm_elevation_json_destroy(job);account();
        allocation_sites+=sites;
        for(size_t fail=0;fail<sites;++fail){
            size_t rejects=refused;failure_attempt=0;failure_index=(int64_t)fail;
            job=create((uint8_t *)paths[path],strlen(paths[path]));
            if(job){assert(finish(job,127,3)==-3);gm_elevation_json_destroy(job);}
            failure_index=-1;account();
            assert(refused==rejects+1 && live_bytes==baseline);
            assert(gm_elevation_samples_info(held)[7]==1 && gm_elevation_samples_values(held)[1]==42);
            ++injected_failures;
            job=create((uint8_t *)paths[path],strlen(paths[path]));assert(job && finish(job,127,3)==1);
            gm_elevation_json_destroy(job);account();assert(live_bytes==baseline);
        }
    }
    __real_free(deep_text);gm_elevation_samples_release(held);account();
}
static void observation(void) {
    observe(0);double before[11];memcpy(before,gm_elevation_observe(-1),sizeof(before));
    GmElevationSamples *samples=decoded(document);gm_elevation_samples_release(samples);account();
    assert(!memcmp(before,gm_elevation_observe(-1),sizeof(before)));
    observe(1);samples=decoded(document);
    const double *work=gm_elevation_observe(-1);
    assert(work[0]-before[0]==strlen(document) && work[1]-before[1]==strlen(document));
    assert(work[2]==before[2] && work[3]-before[3]==4 && work[4]-before[4]==1);
    for(unsigned i=8;i<11;++i)assert(work[i]==before[i]);
    gm_elevation_samples_release(samples);account();
}
static void compare(const char *path, uint32_t bytes, uint32_t cells) {
    FILE *file=fopen(path,"rb");assert(file && fseek(file,0,SEEK_END)==0);
    long size=ftell(file);assert(size>=0 && fseek(file,0,SEEK_SET)==0);
    uint8_t *text=__real_malloc((size_t)size+1);assert(text && fread(text,1,(size_t)size,file)==(size_t)size);assert(fclose(file)==0);
    GmElevationJson *job=create(text,(size_t)size);assert(job);
    __real_free(text);
    int status=finish(job,bytes,cells);
    double info[23];memcpy(info,gm_elevation_json_info(job),sizeof(info));
    printf("{\"status\":%d,\"error\":%d,\"info\":[",status,(int)info[22]);
    for(unsigned i=0;i<23;++i){if(i)putchar(',');if(isfinite(info[i]))printf("%.17g",info[i]);else printf("null");}
    printf("],\"metadataBits\":[");
    const unsigned fields[]={13,14,15,16,17};
    for(unsigned i=0;i<5;++i){if(i)putchar(',');printf("\"%016" PRIx64 "\"",double_bits(info[fields[i]]));}
    printf("],\"reference\":[");
    if(status==1){const uint16_t *reference=gm_elevation_json_reference(job);assert(reference);for(uint32_t i=0;i<(uint32_t)info[18];++i){if(i)putchar(',');printf("%u",reference[i]);}}
    printf("],\"bits\":[");
    GmElevationSamples *samples=status==1?gm_elevation_json_take(job):NULL;
    gm_elevation_json_destroy(job);account();
    if(samples){const float *values=gm_elevation_samples_values(samples);for(uint32_t i=0;i<(uint32_t)info[4];++i){if(i)putchar(',');printf("%" PRIu32,float_bits(values[i]));}}
    printf("],\"mask\":[");
    if(samples){const uint8_t *mask=gm_elevation_samples_mask(samples);for(uint32_t i=0;i<(uint32_t)info[4];++i){if(i)putchar(',');printf("%u",mask[i]);}}
    gm_elevation_samples_release(samples);account();
    printf("],\"finalBytes\":%zu,\"accountingChecks\":%zu}\n",(size_t)live_bytes,accounting_checks);
}
int main(int argc,char **argv) {
    assert(argc>=2);observe(1);
    if(!strcmp(argv[1],"compare")){assert(argc==5);compare(argv[2],(uint32_t)strtoul(argv[3],NULL,10),(uint32_t)strtoul(argv[4],NULL,10));return 0;}
    if(!strcmp(argv[1],"lifecycle"))lifecycle();
    else if(!strcmp(argv[1],"syntax"))syntax();
    else if(!strcmp(argv[1],"utf8"))utf8();
    else if(!strcmp(argv[1],"deep"))deep();
    else if(!strcmp(argv[1],"budgets"))budgets();
    else if(!strcmp(argv[1],"float-cast"))float_cast();
    else if(!strcmp(argv[1],"cancellation"))cancellation();
    else if(!strcmp(argv[1],"limits"))limits();
    else if(!strcmp(argv[1],"allocation"))allocation();
    else if(!strcmp(argv[1],"observation"))observation();
    else assert(0);
    account();assert(live_bytes==0 && allocation_count==0);
    printf("{\"scenario\":\"%s\",\"finalBytes\":%zu,\"peakBytes\":%zu,\"accountingChecks\":%zu,\"allocationSites\":%zu,\"injectedFailures\":%zu}\n",argv[1],(size_t)live_bytes,(size_t)peak_bytes,accounting_checks,allocation_sites,injected_failures);
    return 0;
}
