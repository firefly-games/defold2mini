#include <dmsdk/sdk.h>
#if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)
#include <emscripten.h>
#include <limits.h>
#include <stdio.h>

// Single-threaded wasm-web. The queue and all business callbacks stay out of C++.
namespace {
struct Binding {
    lua_State* vm;
    dmMessage::URL pump;
    dmhash_t key;
    int epoch;
};
Binding binding = {};

void Release() {
    binding.vm = 0;
    EM_ASM({ Module['mgUnbindPump']($0); }, binding.epoch);
}

int Bind(lua_State* L) {
    if (binding.vm || binding.epoch == INT_MAX)
        return luaL_error(L, "notify: pump already bound or generation exhausted");
    if (!dmScript::CheckURL(L, &binding.pump))
        return luaL_error(L, "notify: missing pump URL");
    int ready = EM_ASM_INT({
        return typeof Module['_NotifyPumpReady'] === 'function' &&
               typeof Module['mgBindPump'] === 'function' &&
               typeof Module['mgUnbindPump'] === 'function' &&
               typeof Module['mgPumpReady'] === 'function' ? 1 : 0;
    });
    if (!ready) return 0; // Ordinary browsers and other hosts retain the Lua deadline.
    char name[48];
    snprintf(name, sizeof(name), "notify_ready_%d", ++binding.epoch);
    binding.key = dmHashString64(name);
    binding.vm = L;
    EM_ASM({ Module['mgBindPump']($0); }, binding.epoch);
    lua_pushinteger(L, binding.epoch);
    lua_pushstring(L, name);
    return 2;
}

int Unbind(lua_State* L) {
    if (binding.vm != L || luaL_checkinteger(L, 1) != binding.epoch)
        return luaL_error(L, "notify: stale binding");
    Release();
    return 0;
}

int More(lua_State* L) {
    lua_pushboolean(L, binding.vm == L && EM_ASM_INT({return Module['mgPumpReady']() ? 1 : 0;}));
    return 1;
}

ExtensionResult Initialize(ExtensionParams* p) {
    static const luaL_reg methods[] = {{"bind", Bind}, {"unbind", Unbind}, {"more", More}, {0, 0}};
    luaL_register(p->m_L, "minigame_notify", methods);
    lua_pop(p->m_L, 1);
    return EXTENSION_RESULT_OK;
}
ExtensionResult Finalize(ExtensionParams* p) {
    if (binding.vm == p->m_L) Release();
    return EXTENSION_RESULT_OK;
}
ExtensionResult RegisterNotify(HExtension extension) {
    ExtensionSetInitializeFn(extension, Initialize);
    ExtensionSetFinalizeFn(extension, Finalize);
    return EXTENSION_RESULT_OK;
}
}

extern "C" EMSCRIPTEN_KEEPALIVE int NotifyPumpReady(int epoch) {
    if (!binding.vm || binding.epoch != epoch) return -1;
    dmMessage::Result r = dmMessage::Post(&binding.pump, &binding.pump, binding.key, 0, 0, 0, 0, 0, 0);
    return r == dmMessage::RESULT_OK ? 1 : 0;
}
#else
static ExtensionResult RegisterNotify(HExtension) { return EXTENSION_RESULT_OK; }
#endif
DM_DECLARE_EXTENSION(MinigameNotify, RegisterNotify, 0);
