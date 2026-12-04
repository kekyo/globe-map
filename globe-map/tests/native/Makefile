CC = gcc
CFLAGS = -std=c99 -Wall -Wextra -Werror -O1 -g -ffunction-sections -fdata-sections -ffp-contract=off
NATIVE = native
RYU = deps/ryu
OUT ?= /tmp/globe-map-coordinate-batch

.PHONY: time-marks
time-marks:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/time-marks.c $(NATIVE)/time-marks.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $(OUT)

.PHONY: time-playback
time-playback:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/time-playback.c $(NATIVE)/time-playback.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $(OUT)

.PHONY: time-latest
time-latest:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/time-latest.c $(NATIVE)/time-schedule.c $(NATIVE)/history.c $(NATIVE)/history-position.c $(NATIVE)/attributes.c $(NATIVE)/live-history.c $(NATIVE)/live-store.c $(NATIVE)/live-log.c $(NATIVE)/live-snapshot.c $(NATIVE)/live-times.c $(NATIVE)/live-coverage.c $(NATIVE)/live-evaluation.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free,--wrap=gm_history_times,--wrap=gm_history_times_pointer,--wrap=gm_history_times_count,--wrap=gm_live_history_times,--wrap=gm_live_history_info,--wrap=gm_live_history_summary,--wrap=gm_live_history_generation_range,--wrap=gm_live_history_ranges,--wrap=gm_live_history_gaps,--wrap=gm_live_log_times -lm -o $(OUT)

.PHONY: time-coverage
time-coverage:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/time-coverage.c $(NATIVE)/time-coverage.c $(NATIVE)/time-schedule.c $(NATIVE)/history.c $(NATIVE)/history-position.c $(NATIVE)/attributes.c $(NATIVE)/live-history.c $(NATIVE)/live-store.c $(NATIVE)/live-log.c $(NATIVE)/live-snapshot.c $(NATIVE)/live-times.c $(NATIVE)/live-coverage.c $(NATIVE)/live-evaluation.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free,--wrap=gm_history_times,--wrap=gm_history_times_pointer,--wrap=gm_history_times_count,--wrap=gm_live_history_times,--wrap=gm_live_history_ranges,--wrap=gm_live_history_gaps -lm -o $(OUT)

.PHONY: time-schedule
time-schedule:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/time-schedule.c $(NATIVE)/time-schedule.c $(NATIVE)/history.c $(NATIVE)/history-position.c $(NATIVE)/attributes.c $(NATIVE)/live-history.c $(NATIVE)/live-store.c $(NATIVE)/live-log.c $(NATIVE)/live-snapshot.c $(NATIVE)/live-times.c $(NATIVE)/live-coverage.c $(NATIVE)/live-evaluation.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free,--wrap=gm_history_times,--wrap=gm_history_times_pointer,--wrap=gm_history_times_count,--wrap=gm_live_history_times -lm -o $(OUT)

.PHONY: terrain-prepared
terrain-prepared:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/terrain-prepared.c $(NATIVE)/terrain.c $(NATIVE)/elevation-tiles.c $(NATIVE)/elevation-txt.c $(NATIVE)/elevation-halo.c $(NATIVE)/elevation-samples.c $(NATIVE)/core.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $(OUT)

.PHONY: terrain-input
terrain-input:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/terrain-input.c $(NATIVE)/terrain.c $(NATIVE)/elevation-txt.c $(NATIVE)/elevation-halo.c $(NATIVE)/elevation-samples.c $(NATIVE)/core.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $(OUT)

.PHONY: terrain-region
terrain-region:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/terrain-region.c $(NATIVE)/terrain.c $(NATIVE)/raster.c $(NATIVE)/surface.c $(NATIVE)/elevation-txt.c $(NATIVE)/elevation-samples.c $(NATIVE)/core.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $(OUT)

.PHONY: terrain-summary
terrain-summary:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/terrain-summary.c $(NATIVE)/terrain.c $(NATIVE)/elevation-samples.c $(NATIVE)/core.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $(OUT)

.PHONY: terrain-summary-ownership
terrain-summary-ownership:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/terrain-summary-ownership.c $(NATIVE)/elevation-samples.c $(NATIVE)/core.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $(OUT)

.PHONY: elevation-digest
elevation-digest:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/elevation-digest.c $(NATIVE)/elevation-digest.c $(NATIVE)/elevation-samples.c $(NATIVE)/sha256.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $(OUT)

.PHONY: sha256
sha256:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/sha256.c $(NATIVE)/sha256.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc -o $(OUT)

.PHONY: coordinate-batch
coordinate-batch:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/coordinate-batch.c $(NATIVE)/core.c $(NATIVE)/interpolation.c $(NATIVE)/great-circle.c $(NATIVE)/attributes.c $(NATIVE)/clock.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: surface
surface:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/surface.c $(NATIVE)/core.c $(NATIVE)/raster.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: surface-build-observation
surface-build-observation:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/surface-build-observation.c $(NATIVE)/core.c $(NATIVE)/raster.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=free -lm -o $(OUT)

# Test-only layout probes use the activated SDK from the recorded product build.
# Node requires main/stdio, so these do not use the product's standalone/no-entry
# link mode or production exports. OUT must be a fresh commonjs package directory
# plus a distinct filename stem; the procedure records that package boundary.
EMCC ?= emcc
SURFACE_LAYOUT_WASM_FLAGS = -std=c99 -O3 -Wall -Wextra -Werror -ffp-contract=off
SURFACE_LAYOUT_NODE_FLAGS = -sENVIRONMENT=node -sEXIT_RUNTIME=1 -sFILESYSTEM=0 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=2097152 -sSTACK_SIZE=65536

.PHONY: surface-layout-host surface-layout-scalar surface-layout-simd
surface-layout-host:
	$(CC) $(CFLAGS) -DGM_LAYOUT_VARIANT='"host"' -I $(NATIVE) tests/native/surface-layout-probe.c $(NATIVE)/core.c $(NATIVE)/raster.c -Wl,--gc-sections -lm -o $(OUT)

surface-layout-scalar:
	$(EMCC) $(SURFACE_LAYOUT_WASM_FLAGS) -DGM_LAYOUT_VARIANT='"scalar"' -I $(NATIVE) tests/native/surface-layout-probe.c $(NATIVE)/core.c $(NATIVE)/raster.c -Wl,--gc-sections -lm $(SURFACE_LAYOUT_NODE_FLAGS) -o $(OUT).js

surface-layout-simd:
	$(EMCC) $(SURFACE_LAYOUT_WASM_FLAGS) -msimd128 -DGM_LAYOUT_VARIANT='"simd"' -I $(NATIVE) tests/native/surface-layout-probe.c $(NATIVE)/core.c $(NATIVE)/raster.c -Wl,--gc-sections -lm $(SURFACE_LAYOUT_NODE_FLAGS) -o $(OUT).js


.PHONY: point-height
point-height:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/point-height-work.c $(NATIVE)/core.c $(NATIVE)/raster.c $(NATIVE)/surface.c $(NATIVE)/terrain.c $(NATIVE)/height-context.c $(NATIVE)/elevation-samples.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: static-attributes
static-attributes:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/static-attributes.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: history-position
history-position:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/history-position.c $(NATIVE)/history-position.c $(NATIVE)/core.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: history
history:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/history.c $(NATIVE)/history-position.c $(NATIVE)/attributes.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: history-state
history-state:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/history-state.c $(NATIVE)/history.c $(NATIVE)/history-position.c $(NATIVE)/attributes.c $(NATIVE)/interpolation.c $(NATIVE)/great-circle.c $(NATIVE)/clock.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: state-admission
state-admission:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/state-admission.c $(NATIVE)/attributes.c $(NATIVE)/interpolation.c $(NATIVE)/great-circle.c $(NATIVE)/clock.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-projection
live-projection:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/live-projection.c $(NATIVE)/interpolation.c $(NATIVE)/great-circle.c $(NATIVE)/clock.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-projection-selection
live-projection-selection:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-projection-selection.c $(NATIVE)/allocation-observation.c $(NATIVE)/history-position.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/great-circle.c $(NATIVE)/clock.c $(NATIVE)/core.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: json-size
json-size:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/json-size.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc -lm -o $(OUT)

.PHONY: live-store
live-store:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-store.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-log
live-log:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-log.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-base
live-base:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-base.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-history-summary
live-history-summary:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-history-summary.c $(NATIVE)/live-evaluation.c $(NATIVE)/history-position.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc -lm -o $(OUT)

.PHONY: live-history-queries
live-history-queries:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-history-queries.c $(NATIVE)/live-evaluation.c $(NATIVE)/history-position.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-history
live-history:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-history.c $(NATIVE)/live-evaluation.c $(NATIVE)/history-position.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-snapshot
live-snapshot:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-snapshot.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-times
live-times:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/live-times.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-coverage
live-coverage:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-coverage.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-evaluation
live-evaluation:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-evaluation.c $(NATIVE)/history-position.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-history-evaluation
live-history-evaluation:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-history-evaluation.c $(NATIVE)/history-position.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-history-pin
live-history-pin:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-history-pin.c $(NATIVE)/history-position.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-history-projection
live-history-projection:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-history-projection.c $(NATIVE)/history-position.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: live-projection-limits
live-projection-limits:
	$(CC) $(CFLAGS) -I $(NATIVE) -I $(RYU) tests/native/live-projection-limits.c $(NATIVE)/history-position.c $(NATIVE)/json-size.c $(RYU)/ryu/d2s.c $(NATIVE)/interpolation.c $(NATIVE)/great-circle.c $(NATIVE)/clock.c $(NATIVE)/core.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: allocation-observation
allocation-observation:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/allocation-observation.c $(NATIVE)/allocation-observation.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -o $(OUT)

.PHONY: geometry
geometry:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/geometry.c $(NATIVE)/core.c $(NATIVE)/raster.c $(NATIVE)/surface.c $(NATIVE)/elevation-samples.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=free,--wrap=sin,--wrap=cos,--wrap=sincos -lm -o $(OUT)

.PHONY: mesh-edges
mesh-edges:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/mesh-edges.c $(NATIVE)/raster.c -Wl,--gc-sections -lm -o $(OUT)

.PHONY: requests
requests:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/requests.c $(NATIVE)/core.c $(NATIVE)/raster.c $(NATIVE)/terrain.c $(NATIVE)/surface.c $(NATIVE)/elevation-samples.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=free -lm -o $(OUT)

.PHONY: images
images:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/images.c $(NATIVE)/requests.c $(NATIVE)/core.c $(NATIVE)/raster.c $(NATIVE)/terrain.c $(NATIVE)/surface.c $(NATIVE)/elevation-samples.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=free -lm -o $(OUT)

.PHONY: packets
packets:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/packets.c $(NATIVE)/images.c $(NATIVE)/core.c $(NATIVE)/raster.c $(NATIVE)/terrain.c $(NATIVE)/surface.c $(NATIVE)/elevation-samples.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=free -lm -o $(OUT)

.PHONY: draw-frame
draw-frame:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/draw-frame.c $(NATIVE)/core.c $(NATIVE)/lighting.c $(NATIVE)/raster.c $(NATIVE)/terrain.c $(NATIVE)/surface.c $(NATIVE)/elevation-samples.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=free -lm -o $(OUT)

.PHONY: composition
composition:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/composition.c $(NATIVE)/core.c $(NATIVE)/points.c $(NATIVE)/state.c $(NATIVE)/values.c $(NATIVE)/icon-styles.c $(NATIVE)/icon-images.c $(NATIVE)/clock.c $(NATIVE)/interpolation.c $(NATIVE)/great-circle.c $(NATIVE)/attributes.c $(NATIVE)/allocation-observation.c $(NATIVE)/height-context.c $(NATIVE)/raster.c $(NATIVE)/surface.c $(NATIVE)/layers.c $(NATIVE)/elevation-samples.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $(OUT)

.PHONY: controls
controls:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/controls.c $(NATIVE)/values.c $(NATIVE)/clock.c $(NATIVE)/interpolation.c $(NATIVE)/core.c $(NATIVE)/terrain.c $(NATIVE)/surface.c $(NATIVE)/raster.c $(NATIVE)/elevation-samples.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=free -lm -o $(OUT)

.PHONY: icon-atlas
icon-atlas:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/icon-atlas.c -Wl,--gc-sections,--wrap=malloc,--wrap=free -lm -o $(OUT)

.PHONY: elevation-txt
elevation-txt:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/elevation-txt.c $(NATIVE)/elevation-samples.c $(NATIVE)/elevation-txt.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=free -lm -o $(OUT)

.PHONY: height-grid-shared
height-grid-shared:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/height-grid-shared.c $(NATIVE)/elevation-samples.c $(NATIVE)/core.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=free -lm -o $(OUT)

.PHONY: terrain-correction-equality
terrain-correction-equality:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/terrain-correction-equality.c $(NATIVE)/elevation-samples.c $(NATIVE)/core.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $(OUT)

.PHONY: elevation-normalize
elevation-normalize:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/elevation-normalize.c $(NATIVE)/elevation-samples.c $(NATIVE)/elevation-normalize.c $(NATIVE)/elevation-model.c -Wl,--gc-sections,--wrap=malloc,--wrap=free -lm -o $(OUT)

.PHONY: elevation-model
elevation-model:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/elevation-model.c $(NATIVE)/elevation-samples.c -Wl,--gc-sections,--wrap=malloc,--wrap=free -lm -o $(OUT)

.PHONY: elevation-model-shared
elevation-model-shared:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/elevation-model-shared.c $(NATIVE)/elevation-samples.c $(NATIVE)/elevation-normalize.c -Wl,--gc-sections,--wrap=malloc,--wrap=free -lm -o $(OUT)

.PHONY: elevation-normalize-grid
elevation-normalize-grid:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/elevation-normalize-grid.c $(NATIVE)/elevation-samples.c $(NATIVE)/elevation-normalize.c -Wl,--gc-sections,--wrap=malloc,--wrap=free -lm -o $(OUT)

.PHONY: elevation-halo
elevation-halo:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/elevation-halo.c $(NATIVE)/elevation-halo.c $(NATIVE)/elevation-samples.c $(NATIVE)/elevation-normalize.c $(NATIVE)/elevation-model.c -Wl,--gc-sections,--wrap=malloc,--wrap=free -lm -o $(OUT)

.PHONY: elevation-tiles
elevation-tiles:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/elevation-tiles.c $(NATIVE)/elevation-tiles.c $(NATIVE)/elevation-halo.c $(NATIVE)/elevation-samples.c $(NATIVE)/core.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=free -lm -o $(OUT)

.PHONY: elevation-png
elevation-png:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/elevation-png.c $(NATIVE)/elevation-png.c $(NATIVE)/elevation-samples.c -Wl,--gc-sections,--wrap=malloc,--wrap=free -lm -o $(OUT)

.PHONY: json-number
json-number:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/json-number.c $(NATIVE)/json-number.c -Wl,--gc-sections,--wrap=strtod,--wrap=malloc,--wrap=calloc,--wrap=realloc -lm -o $(OUT)

.PHONY: elevation-json
elevation-json:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/elevation-json.c $(NATIVE)/elevation-json.c $(NATIVE)/json-number.c $(NATIVE)/elevation-samples.c -Wl,--gc-sections,--wrap=malloc,--wrap=free -lm -o $(OUT)

.PHONY: elevation-demand
elevation-demand:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/elevation-demand.c $(NATIVE)/elevation-demand.c $(NATIVE)/requests.c $(NATIVE)/core.c $(NATIVE)/raster.c $(NATIVE)/terrain.c $(NATIVE)/surface.c $(NATIVE)/elevation-samples.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $(OUT)

.PHONY: elevation-acquisition
elevation-acquisition:
	$(CC) $(CFLAGS) -I $(NATIVE) tests/native/elevation-acquisition.c $(NATIVE)/elevation-demand.c $(NATIVE)/elevation-tiles.c $(NATIVE)/elevation-halo.c $(NATIVE)/elevation-samples.c $(NATIVE)/requests.c $(NATIVE)/core.c $(NATIVE)/raster.c $(NATIVE)/terrain.c $(NATIVE)/surface.c -Wl,--gc-sections,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $(OUT)

.PHONY: vector
vector:
	$(CC) $(CFLAGS) -fno-builtin-realloc -I $(NATIVE) tests/native/vector.c $(NATIVE)/vector.c -Wl,--wrap=realloc -Wl,--wrap=qsort -lm -o $(OUT)

# Match the wasm32 ABI and the <float.h> constants used by the C99 sources.
.PHONY: cppcheck
cppcheck:
	mkdir -p artifacts/cppcheck
	cppcheck --quiet --error-exitcode=1 --enable=warning,performance,portability \
		--cppcheck-build-dir=artifacts/cppcheck --std=c99 \
		--platform=tests/native/cppcheck-wasm32.xml \
		-D__wasm__=1 -DUINTPTR_MAX=UINT32_MAX -DSIZE_MAX=UINT32_MAX \
		-DFLT_RADIX=2 -DFLT_MANT_DIG=24 -DFLT_MIN_EXP=-125 -DFLT_MAX_EXP=128 \
		-DDBL_MANT_DIG=53 -DDBL_MIN_EXP=-1021 -DDBL_MAX_EXP=1024 \
		-I $(RYU) $(NATIVE)
