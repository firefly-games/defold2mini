// Simulated native APIs, intentionally independent of the generated schemas.
export function installWechatFixture(api) {
  const calls = [];
  const events = new Map();
  const cloud = new Map([["example.wx.codegen", "test"]]);
  const responses = {
    getAppBaseInfo: { SDKVersion: "3.18.1", language: "en", enableDebug: false, host: { env: "WeChat" } },
    getDeviceInfo: { platform: "devtools", benchmarkLevel: 0, model: "fixture" },
    getWindowInfo: { pixelRatio: 2, screenWidth: 390, screenHeight: 844, windowWidth: 390, windowHeight: 844,
      statusBarHeight: 0, safeArea: { left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 } },
    getSystemSetting: { bluetoothEnabled: false, deviceOrientation: "portrait", locationEnabled: false, wifiEnabled: true },
    getAppAuthorizeSetting: { microphoneAuthorized: "not determined", locationReducedAccuracy: false },
    getBatteryInfoSync: { level: 0, isCharging: false },
  };
  const record = (name, receiver) => {
    if (receiver !== api) throw new Error("Lost native receiver: " + name);
    calls.push(name);
  };
  for (const [name, result] of Object.entries(responses)) api[name] = function() {
    record(name, this);
    return result;
  };
  const asyncResponses = {
    getNetworkType: () => ({ networkType: "wifi", signalStrength: 0, unknownPrivate: "not forwarded" }),
    getBatteryInfo: () => ({ level: 0, isCharging: false }),
    getSetting: () => ({ authSetting: { "scope.record": false }, subscriptionsSetting: {
      mainSwitch: false, itemSettings: { privateTemplate: "private value" },
    } }),
    openSetting: () => ({ authSetting: { "scope.record": true }, subscriptionsSetting: { mainSwitch: true } }),
    authorize: () => ({}),
    getUserCloudStorage: ({ keyList }) => ({ KVDataList: keyList.filter((key) => cloud.has(key))
      .map((key) => ({ key, value: cloud.get(key) })) }),
    setUserCloudStorage: ({ KVDataList }) => { for (const { key, value } of KVDataList) cloud.set(key, value); return {}; },
    removeUserCloudStorage: ({ keyList }) => { for (const key of keyList) cloud.delete(key); return {}; },
    getFriendCloudStorage: () => ({ data: [{ openid: "test-friend", nickname: "fixture", avatarUrl: "",
      KVDataList: [{ key: "example.wx.codegen", value: "test" }] }] }),
  };
  for (const [name, result] of Object.entries(asyncResponses)) api[name] = function(options) {
    record(name, this);
    const value = { ...result(options), errMsg: "native success text" };
    options.success(value);
    // Promise completion after a callback must not produce a second terminal.
    return Promise.resolve(value);
  };
  for (const name of ["NetworkStatusChange", "MemoryWarning"]) {
    const listeners = new Set();
    events.set(name, listeners);
    api["on" + name] = function(listener) { record("on" + name, this); listeners.add(listener); };
    api["off" + name] = function(listener) { record("off" + name, this); listeners.delete(listener); };
  }
  return { calls, events, cloud, responses, emit(name, value) {
    for (const callback of [...events.get(name)]) callback(value);
  } };
}
