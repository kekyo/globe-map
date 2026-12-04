// Calls the unmodified massive-sprites reference header; no external source is copied.
#include "compute_billboard.h"

static double input[34];
static float output[26];

extern "C" {
/** @return Borrowed doubles: projection, camera, pivot, bounds, rotation, right, up, aspect. */
double *reference_input() { return input; }

/** @return Borrowed original four-vertex output followed by solve mode and screen angle. */
float *reference_compute() {
    scalar_t data[34];
    for (int i = 0; i < 34; ++i) data[i] = static_cast<scalar_t>(input[i]);
    int mode = 0;
    scalar_t angle = 0;
    msp_wasm::detail::writeBillboardVertices(data, data[33],
        data[16], data[17], data[18], data[19], data[20], data[21],
        data[22], data[23], data[24], data[25], data[26], 0, 0, 1, 1,
        COMMON_RENDER_MODE_BILLBOARD_PERSPECTIVE,
        data[27], data[28], data[29], data[30], data[31], data[32], 1,
        output, mode, angle);
    output[24] = static_cast<float>(mode); output[25] = static_cast<float>(angle);
    return output;
}
}
