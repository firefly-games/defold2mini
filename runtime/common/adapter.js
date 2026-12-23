import { PlatformRuntime } from "./js/platform_runtime";
import { BrowserEnvironment } from "./js/environment";
import { createLogger, defineSafeProperty } from "./js/primitives";

PlatformRuntime.requireCapabilities(["canvas", "windowInfo", "touch"], "adapter");
const environment = new BrowserEnvironment(PlatformRuntime, PlatformRuntime.global.__defoldMiniGameConfig);
const adapter = environment.toAdapter();

defineSafeProperty(PlatformRuntime.global, "__defoldMiniGameAdapter", adapter);

createLogger("adapter").log(
  `ready: ${adapter.platform}, viewport ${adapter.getViewport().width}x${adapter.getViewport().height},`
  + ` pixel ratio ${adapter.pixelRatio} (host ${adapter.hostPixelRatio}),`
  + ` canvas ${adapter.nativeCanvas.width}x${adapter.nativeCanvas.height}`
  + `${adapter.usesProxyCanvas ? " via Proxy" : ""}, engine audio ${adapter.engineAudio ? "on" : "off"}`,
);

export { BrowserEnvironment, adapter };
export default adapter;
