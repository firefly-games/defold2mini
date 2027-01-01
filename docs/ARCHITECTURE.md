# ABI 2 architecture

The [framework](FRAMEWORK_zh.md), [wire contract](BRIDGE_ABI_2_zh.md) and [migration plan](MIGRATION_zh.md) define the implementation.

The exporter validates a Defold 1.14.2 single-threaded wasm-web bundle, composes one ES module and publishes a managed tree. The manifest owns generated paths. Runtime schema 2 and bridge ABI 2 are independent of manifest schema 1.

By default the bridge uses Lua and JavaScript with the stock engine. WeChat can opt into [native wake notifications](WECHAT_NOTIFY_zh.md) when building. Only that mode adds the C++ extension and its JavaScript module. Both modes use the same ABI 2 queue and Lua component delivery.

The platform entry imports the config, engine and bootstrap. One startup promise owns preflight, environment, package reads, storage and engine startup. The game can run without Lua integration. The first valid SDK probe enables a private transport. No general JavaScript execution or host API forwarding is available.

One Lua VM shares the SDK. A persistent pump polls bounded batches and posts tickets to the original component. That component forwards on_message and releases its requests, subscriptions, resources and content on detach. On WeChat only, the runtime stages content. Lua confirms the native mount and verifies removal before deleting the archive.

See [acceptance gates](ACCEPTANCE_zh.md) for scope and rollback evidence.

![Runtime and export boundaries for Defold HTML5](images/architecture-en.svg)

![ABI 2 delivery through the pump to the owning component](images/bridge-en.svg)
