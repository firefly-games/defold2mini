const luaName = (name) => name.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
const quoted = JSON.stringify;

function luaValue(value) {
  if (typeof value === "string") return quoted(value);
  if (Array.isArray(value)) return "{ " + value.map(luaValue).join(", ") + " }";
  if (value && typeof value === "object") return "{ " + Object.entries(value)
    .map(([key, child]) => `[${quoted(key)}] = ${luaValue(child)}`).join(", ") + " }";
  return String(value);
}

/** Compact runtime-only metadata and structurally intern schemas, keeping the legal notice intact. */
export function renderRuntime(entries, nativeNames, banner, license) {
  const types = [];
  const ids = new Map();
  const intern = (schema) => {
    if (typeof schema === "string") return schema;
    const key = JSON.stringify(schema);
    if (ids.has(key)) return ids.get(key);
    const id = types.length;
    ids.set(key, id);
    types.push(null);
    let value;
    if (Object.hasOwn(schema, "literal")) value = schema;
    else if (schema.union) value = { union: schema.union.map(intern) };
    else if (schema.array) value = { array: intern(schema.array) };
    else value = { fields: Object.fromEntries(Object.entries(schema.fields).map(([name, field]) => [name,
      { type: intern(field.type), ...(field.optional ? { optional: true } : {}) } ])),
      ...(schema.record ? { record: intern(schema.record) } : {}), ...(schema.omit ? { omit: schema.omit } : {}) };
    types[id] = value;
    return id;
  };
  const runtime = entries.filter((entry) => entry.provider === "generated").map((entry) => ({
    name: entry.name, op: entry.op, form: entry.form,
    ...(entry.parameters ? { parameters: entry.parameters } : {}), ...(entry.off ? { off: entry.off } : {}),
    ...(entry.failure ? { failure: entry.failure } : {}), ...(entry.projection ? { projection: entry.projection } : {}), args: intern(entry.args), result: intern(entry.result),
  }));
  return `// ${banner}\n${license}\nexport const WECHAT_NATIVE_METHODS=${JSON.stringify(nativeNames.join(" "))}.split(" ");\nexport const WECHAT_TYPES=${JSON.stringify(types)};\nexport const WECHAT_APIS=${JSON.stringify(runtime)};\n`;
}

function luaFunction(entry) {
  const service = quoted(entry.service);
  let parameters;
  let body;
  if (entry.op === "query") {
    parameters = entry.parameters?.length ? "args" : "";
    body = [`return sdk.query(${service}, ${parameters ? "args == nil and {} or args" : "{}"})`];
  } else if (entry.op === "command") {
    parameters = "args";
    body = [`return sdk.command(${service}, args == nil and {} or args)`];
  } else if (entry.op === "request") {
    parameters = "self, args, callback";
    body = [`return sdk.request(self, ${service}, args == nil and {} or args, callback)`];
  } else {
    parameters = "self, callback";
    body = [`return sdk.subscribe(self, ${service}, {}, callback)`];
  }
  return [`--- wx.${entry.name}; ${entry.provider}; ${entry.service}.`, `function M.${entry.lua}(${parameters})`,
    ...body.map((line) => "    " + line), "end", ""];
}

export function renderLua(entries, banner, hash) {
  const lines = [`-- ${banner}`, `-- Declaration SHA-256: ${hash}`,
    'local sdk = require "minigame.sdk"', "local M = {}", ""];
  const offs = new Set();
  for (const entry of entries) {
    lines.push(...luaFunction(entry));
    if (entry.off && !offs.has(entry.off)) {
      offs.add(entry.off);
      lines.push(`--- wx.${entry.off}; stop the owned id returned by wx.${entry.name}.`,
        `function M.${luaName(entry.off)}(self, id)`,
        '    local info, err = sdk.query("runtime.info", {})',
        '    if err then return false, err end',
        '    if info.platform ~= "wechat" then return false, { code = "UNSUPPORTED", message = "UNSUPPORTED" } end',
        "    return sdk.stop(self, id)", "end", "");
    }
  }
  lines.push("return M", "");
  return lines.join("\n");
}

export function renderExamples(entries, policies, banner) {
  const lines = [`-- ${banner}`, 'local wx = require "minigame.wechat"', 'local config = require "example.test_config"', "local cases = {}", "",
    "local function finish(done, err)", '    if err then return done(err.code == "UNSUPPORTED" and "skip" or "fail", err.code) end',
    '    done("pass", "completed; values are not logged")', "end", ""];
  for (const entry of entries) {
    const policy = policies.get(entry.name);
    const fixture = !!policy;
    const sample = policy ? policy.sample : entry.sample;
    lines.push(`cases[#cases + 1] = { id = "wx.${entry.name}", label = "${entry.name}", auto = ${!entry.manual}, fixture = ${!!fixture},`,
      "    run = function(done, owner)", `        local args = (config.wechat_api_arguments or {})["${entry.name}"]`);
    if (sample !== undefined || fixture) lines.push(`        if args == nil then args = ${luaValue(sample || {})} end`);
    else lines.push('        if args == nil then return done("skip", "configure wechat_api_arguments before this manual test") end');
    if (entry.op === "query" || entry.op === "command") {
      lines.push(`        local _, err = wx.${entry.lua}(args)`, "        finish(done, err)");
    } else if (entry.op === "request") {
      lines.push(`        local id, err = wx.${entry.lua}(owner, args, function(_, _, issue) finish(done, issue) end)`,
        "        if not id then finish(done, err) end");
    } else lines.push("        owner.wechat_subscriptions = owner.wechat_subscriptions or {}",
      `        local previous = owner.wechat_subscriptions["${entry.name}"]`, "        if previous then",
      `            wx.${luaName(entry.off)}(owner, previous)`, `            owner.wechat_subscriptions["${entry.name}"] = nil`,
      '            return done("pass", "stopped")', "        end",
      `        local id, err = wx.${entry.lua}(owner, function(_, _, issue)`,
      `            if issue then owner.wechat_subscriptions["${entry.name}"] = nil end`,
      '            if issue then finish(done, issue) else done("pass", "event received") end', "        end)",
      "        if not id then return finish(done, err) end", `        owner.wechat_subscriptions["${entry.name}"] = id`,
      '        done("info", "listening; tap again to stop")');
    lines.push("    end,", "}", "");
  }
  lines.push("return cases", "");
  return lines.join("\n");
}

export function renderDocumentation({ entries, inventory, officialApiCount, version, hash, banner }) {
  const generated = entries.filter((entry) => entry.provider === "generated");
  const stops = inventory.filter((entry) => entry.status === "stop-alias").length;
  const pending = inventory.filter((entry) => !["generated", "stop-alias"].includes(entry.status));
  return ["# 微信 API 覆盖与生成", "", `<!-- ${banner} -->`, "",
    `声明来源：[微信官方 minigame-api-typings](https://github.com/wechat-miniprogram/minigame-api-typings)，锁定 ${version}。`,
    `API 声明 SHA-256：\`${hash}\`。逐项扫描 ${officialApiCount} 个 Wx 声明成员，不将“首批新增”当作完整范围。`, "",
    `生成实现 ${generated.length} 项；监听停止别名 ${stops} 项；其余 ${pending.length} 项见完整清单。`, "",
    "“生成”表示声明可表达且已接入本地检查，不表示逐个完成实际宿主或真机验收。只在微信且宿主实际提供 API 时注册。缺失能力返回 UNSUPPORTED。", "",
    "## 使用", "", "```lua", 'local sdk = require "minigame.sdk"', 'local wx = require "minigame.wechat"',
    'wx.login(self, {}, function(owner, result, err)', '    if not err then owner.login_code = result.code end', 'end)',
    'wx.check_session(self, {}, function(owner, result, err)', '    if not err then owner.wechat_session_checked = true end', 'end)', "```", "",
    "Lua 使用 snake_case，参数和结果字段保留官方拼写。普通查询的有参形式是具名表，例如 wx.some_query({ key = value })；异步接口使用 (self, args, callback)。事件使用 (self, callback)，对应 off_xxx(self, id) 只停止该组件持有的句柄。组件仍转发 sdk.on_message 并在 final 调用 sdk.detach；一个 VM 只放一个 pump。", "",
    "## 只保留一份处理器", "",
    "所有可跨 JSON bridge 的微信原生接口统一注册为 wx.*，Lua 包装只调用生成服务。微信不再注册 account.login/check_session、ui.*、system.info/safe_area/menu_rect/exit/restart 或 club.data 的旧转发服务；抖音和 TikTok 保留自身实现。注册表拒绝同名覆盖，不提供旧名称兼容别名。", "",
    "login 采用官方 {timeout?} 参数并返回 {code}，不再接受 mode 或添加 loggedIn。check_session 成功返回空对象，不再添加 valid，失败按 err 处理。微信宿主绑定名称也从全部官方成员生成。业务层仅保留 storage.* 隔离与迁移、share.* 缓存策略、payment.request 订单去重/核实、广告结算与受组件所有权约束的 SDK Object，以及 lifecycle.* 和 diagnostics.*；这些能力不生成伪原生 wx 别名。空的 registerProject 已移除，project.js 只保留 legacyKeys 迁移配置。", "",
    "## 声明边界与人工验证", "",
    "文件系统、Task、二进制、同步返回值回调、无类型 any、空值及递归形状不能直接成为 JSON 透传。需要专门适配的接口全部列在下表，并非遗漏。getSetting/openSetting 的 SubscriptionsSetting.itemSettings 仍是 IAnyObject，本轮只省略该字段而不自动放宽类型。输入检查必填和已声明字段；结果只复制实际存在的已声明 JSON 字段，不转发 errMsg/errno 或未知字段。", "",
    "两条显式上游声明修正：requestSubscribeSystemMessage 的 MSG_TYPE 按动态消息类型键处理，值限定 accept/reject/ban；onUnhandledRejection 不传 Promise，只投影最多 512 个字符的 reason，兼容 Error.message 和基础类型。字典结果也显式剔除 errMsg/errno。这些修正由 JS 和真实 Lua bridge 回归覆盖。", "",
    "保持 ABI 2 的 4096-byte 单项结果限制，超限返回 TOO_LARGE，不截断。stop/detach 只停止业务投递，不等于取消原生副作用。云端写入/删除及其他无法确定结果的动作不自动重试；云写失败或超时返回 OUTCOME_UNKNOWN，应先查状态。", "",
    "除首批已配置的读取检查外，新增接口默认为人工测试。需要在 example/test_config.lua 的 wechat_api_arguments[原生名称] 配置测试参数后才允许点击执行，未配置只显示 skip。不要填生产支付、广告位、联系人或真实消息参数。权限、分享、云端数据、系统 UI 与真机结果仍待验。所有模拟测试均不调用真实平台。", "",
    "## 生成与检查", "",
    "源码工程运行 npm run generate:wechat，再运行 npm run check:local。运行时 JS 使用紧凑 JSON、共享类型索引，去掉文档元数据；保留许可证。完整清单保存在 docs/WECHAT_API_COVERAGE.json。生成件由检查命令离线核对，官方依赖升级必须审查差异。runtime.info 在 4 KiB 内返回能力前缀，完整列表使用 runtime.capabilities 分页读取。", "",
    "## 全量声明清单", "", "| 官方成员 | 状态 | 服务或待适配原因 |", "|---|---|---|",
    ...inventory.map((entry) => `| wx.${entry.name} | ${entry.status} | ${(entry.service || entry.reason || "").replace(/\|/g, "/")} |`), "",
  ].join("\n");
}
