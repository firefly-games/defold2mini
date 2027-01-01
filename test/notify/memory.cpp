// Linked only into the diagnostic fixture. Cross-check the active memory view
// against the engine and verify that the allocator gauge responds to a real allocation.
#include <emscripten.h>
#include <emscripten/heap.h>
#include <malloc.h>
#include <stdlib.h>

extern "C" {
EMSCRIPTEN_KEEPALIVE size_t SoakCapacity() {
    return emscripten_get_heap_size();
}

EMSCRIPTEN_KEEPALIVE size_t SoakAllocated() {
    return mallinfo().uordblks;
}

EMSCRIPTEN_KEEPALIVE size_t SoakCalibrate() {
    const size_t before = SoakAllocated();
    void* block = malloc(256 * 1024);
    if (!block) return 0;
    static_cast<volatile unsigned char*>(block)[0] = 1;
    const size_t during = SoakAllocated();
    free(block);
    return during > before ? during - before : 0;
}
}
