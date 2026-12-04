# Reuse the fixed native compiler flags and Node module settings. The three
# explicit targets below add a test executable only, without production exports.
include tests/native/Makefile

.PHONY: surface-build-parity-host surface-build-parity-scalar surface-build-parity-simd
surface-build-parity-host:
	$(CC) $(CFLAGS) -DGM_PARITY_VARIANT='"host"' -I $(NATIVE) tests/native/surface-build-parity.c $(NATIVE)/core.c $(NATIVE)/raster.c -Wl,--gc-sections -lm -o $(OUT)

surface-build-parity-scalar:
	$(EMCC) $(SURFACE_LAYOUT_WASM_FLAGS) -DGM_PARITY_VARIANT='"scalar"' -I $(NATIVE) tests/native/surface-build-parity.c $(NATIVE)/core.c $(NATIVE)/raster.c -Wl,--gc-sections -lm $(SURFACE_LAYOUT_NODE_FLAGS) -o $(OUT).js

surface-build-parity-simd:
	$(EMCC) $(SURFACE_LAYOUT_WASM_FLAGS) -msimd128 -DGM_PARITY_VARIANT='"simd"' -I $(NATIVE) tests/native/surface-build-parity.c $(NATIVE)/core.c $(NATIVE)/raster.c -Wl,--gc-sections -lm $(SURFACE_LAYOUT_NODE_FLAGS) -o $(OUT).js
