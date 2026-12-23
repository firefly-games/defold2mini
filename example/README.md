# ABI 2 integration sample

Build the root game.project using Defold 1.14.2 release wasm-web. Export with `--assets example/assets` so a host without the engine mixer can use the tone. See the [quick start](../docs/QUICK_START.md).

The driver and GUI share one pump. Each checks session status without logging in. OK means delivery to the right component. The second field reports the account response, including HOST_ERROR. Restart to compare KV and SAVE counters, return from the background to check LIFE, and tap to request audio. Confirm audible playback on a device. No orders or ad impressions are initiated.

For content mounting use [startup](../demo/startup/README.md).
