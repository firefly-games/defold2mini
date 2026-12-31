# Lua 与 JavaScript 代码规范

**已批准，基线为 `7ed2fe2`。** 适用于[新框架](FRAMEWORK_zh.md)实施后的新增和修改代码。现有 0.4.x 维护按[当前 API](API_zh.md)保持原行为。本文中的 SDK 用法以 [ABI 2](BRIDGE_ABI_2_zh.md) 为准。

## 1. 按运行环境确定语言边界

| 环境 | 项目基线 | 验证方式 |
|---|---|---|
| Defold `.lua`、`.script`、`.gui_script`、`.render_script` | Lua 5.1 公共子集和目标 Defold API | 原生 Lua 5.1 解析、LuaJIT 回归、Bob HTML5 构建 |
| 小游戏手写 JS、模板和生成入口 | 静态 ESM，新增语法以 ES2019 为基线。保留已使用的 `??`，解析上限 ES2020 | 对实际导出文件解析和检查依赖，使用对应平台工具及设备复核 |
| Node 工具、测试和脚本 | Node ≥ 22.12.0 ESM，依赖锁定 | CI 覆盖 Node 22 和 24 |
| 官方 dmloader、glue、WASM | 独立的引擎输入和受控改写 | 结构检查、改写计数、组合后解析及实例化 |

[Defold 的 Lua 版本说明](https://defold.com/manuals/lua/#lua-versions)列出 HTML5 使用 Lua 5.1.4。小游戏的语法范围是本项目的保守选择。平台工具能编译、Acorn 能解析、宿主有某个 API 是三项独立证据。禁止以本机 Node 或 LuaJIT 通过推断目标可运行。

## 2. 书写与命名

遵循 [.editorconfig](../.editorconfig)。UTF-8、LF、文件末尾换行，Lua 4 空格，JS 和 JSON 2 空格。使用双引号，JS 语句带分号，Lua 每行一条语句。建议每行不超过 120 列。只格式化改动范围，不重排第三方样本。

| 含义 | Lua | JS |
|---|---|---|
| 文件、目录 | `content_mount.lua` | `package_loader.js`、`bundle_reader.mjs` |
| 函数、局部变量 | `load_content`、`request_id` | `loadContent`、`requestId` |
| 布尔值 | `is_ready`、`has_focus` | `isReady`、`hasFocus` |
| 类型、构造 | `local Sound = {}`、`Sound.new` | `class Sound`、`createSound` |
| 常量 | `MAX_PENDING` | `MAX_PENDING` |
| 回调 | `on_close` | `onClose` |
| 数值单位 | `timeout_ms`、`size_bytes` | `timeoutMs`、`sizeBytes` |

- 函数用动词表达效果。get 读取，create 分配，load 加载，release 释放持有权，destroy 销毁实例。名称含 sync 必须同步完成。条件优先正向命名。避免 `mgr`、`misc`、`data2` 等含义不明的名字。
- 清楚区分请求或订阅 id、Lua 消息 ticket、本地实例标记、服务资源引用与启动标识。禁止为不同脚本引入桥客户端编号。缩写按单词处理，如 `apiName`、`wasmPath`。
- 宿主键和协议字段保留原拼写，如 `SDKVersion`、`subPackages`、`adUnitId`、`hostCode`。仅在明确边界转换，禁止递归改名业务对象。服务名使用 `领域.动作`，多词段用下划线，如 `account.check_session`。
- 公开方法说明参数、返回值、执行时机、失败条件和资源责任。代码注释沿用仓库英文风格，优先解释平台限制与取舍。禁止把没有运行证据的猜测写成宿主保证。

## 3. Lua 与 Defold

- 模块使用局部表并显式 return，文件顶部用完整静态路径 `local sdk = require "minigame.sdk"`。模块函数用点，实例方法用冒号。禁止动态拼 require、循环依赖、改写 package.loaded、隐式全局。引擎脚本生命周期入口按 Defold 要求声明。
- 禁止 `goto`、标签、整除运算符、原生位运算、`<const>`、`<close>`、`\xNN`、`\z` 和依赖 `ffi`、`jit`、`table.unpack`、`table.pack`、`_ENV` 或新版 utf8 库。使用 5.1 的 `unpack`。依赖具体 Defold 扩展前先验证目标构建。
- 脚本状态放 self。只用 require 缓存共享游戏级状态。一个 VM 内只有一个 pump。异步 API 显式传 self，原组件转交消息并在 final 调用 `sdk.detach(self)`。不以 URL 作为实例身份，不在别的脚本中操作 GUI 节点。
- 仅传输代码能调用 `html5.run`。分别保护编码、同步调用和解码。不要拼可执行脚本或阻塞等待宿主回调。先建立状态再调用宿主，先移除一次性记录再保护调用用户函数。
- 序列从 1 开始且连续。禁止依赖 pairs 顺序、稀疏表长度或空表自动判型。保留多返回值。接受 false 的成功值时显式检查 err 或 nil。

```lua
local result, err = sdk.query("storage.get", { key = "sound_enabled" })
if err then
    self.storage_error = err.code
elseif result.found then
    self.sound_enabled = result.value
end
```

公开 Lua 方法的单行声明、紧邻文档和分组须能被仓库 API 提取器识别。调整目录、签名或对象方法时同步调整提取器测试。不要为生成文档引入第二套服务定义。

## 4. 小游戏 JavaScript

- 从平台要求的调用形态和资源所有权选择函数或类。单个操作用函数。需要独立状态和原型方法的实例可以用类。浏览器构造器签名由引擎决定。实现类放在模块顶层，环境内只允许定义仅含构造方法的绑定子类，按环境复用。禁止用模块全局变量保存当前宿主。
- 闭包用于保留必要的局部状态，例如一次请求的完成标记、监听解绑函数或绑定宿主。避免让整个类、与上下文无关的计算和多段生命周期流程藏在闭包中。优先抽出能命名并独立测试的函数，避免层层转交完整环境对象。
- 禁止把 this 直接赋给局部别名来穿透对象边界。回调用箭头函数保留接收者，跨对象传递所需依赖。注册与解绑成对，正常释放与启动失败都要清理，重复释放和迟到回调需有回归。
- npm run check 的 [Acorn 检查](../test/runtime_contract.test.mjs)覆盖导出后的手写 JS，拒绝直接声明或赋值的 this 别名、裸调用传入字面字符串或模板的定时器、禁用语法和非法依赖。该检查不分析间接数据流。类的必要性、职责划分、平台语义和释放顺序仍需评审与行为测试。

- 首选 const，重新赋值才用 let。使用普通函数、箭头函数、类方法、解构、模板字符串、对象展开和 async/await。默认全等，判断 null 和 undefined 可用 `value == null`。不要用逻辑或覆盖 false、0 和空串。
- 按包内约定使用无扩展名的相对静态导入。新增代码不使用可选链、BigInt 字面量、私有字段、类字段、逻辑赋值、顶层 await、动态 import、import.meta 或 CommonJS。导入时无宿主副作用。禁止 eval、Function 构造、字符串定时器和修改内建原型。
- 禁止依赖 Node、外部 npm 包和未注入的浏览器全局。新增内建方法或平台 API 要有可用性证据与缺失路径。平台调用保留原始 this，不将宿主方法解构后裸调。不能用 try/catch 解决解析期不兼容。
- 方法表用 Map 或无原型字典，仅匹配自有键和规定模式。分字段验证输入，避免将未知数据合并到配置与宿主对象。二进制视图保留 byteOffset 和 byteLength。
- 宿主可能同步回调，分别处理抛错、fail 和 Promise 拒绝。记录初次完成后再通知上层。注销使用原函数引用。业务停止等待后若原生动作仍未结束，保留必要的收尾监听。禁止无条件重试有副作用的调用。
- 每帧路径避免重复获取设备信息、编码整个存档或传递大对象。新增缓存、队列和资源池说明上限、清理时机及测量结果。没有实测收益时保持直接函数调用。

跨模块的 JavaScript 入口用 JSDoc 交代参数、返回值和失败条件。涉及宿主回调或资源时，说明调用时机、是否可能同步完成、由谁取消或释放。简单字段和局部函数无需复述参数名。

[导出检查](../test/runtime_contract.test.mjs)使用 TypeScript 解析 `runtime/js` 和 `src` 的 JS 模块和 JSDoc，跟踪本地别名、默认导出和显式构造函数。跨文件重导出在原定义处检查。函数写明带类型的 `@param` 和 `@returns`，构造函数只检查参数。常量无需套用函数注释，简单的内部单表达式箭头函数可标记 `@internal`。失败条件、时机与资源归属需逐项人工复核。

微信接口的英文用途和使用限制由[说明表](../scripts/lib/wechat_descriptions.mjs)维护。参数、类型、投递方式和配对退订从同一份已审查签名生成。更新声明包时同时复核权限、平台和业务限制，运行 `npm run generate:wechat` 后检查产物。说明表不随运行时加载。

## 5. Node 与验证

- 纯检查、转换及固定顺序的构建步骤使用命名函数。业务对象只有在维护实例状态、身份或原型契约时才使用类。CLI 仅向需要替换的 I/O 边界传参，例如日志和子进程。不要在构造器参数默认值里用 new 建立一串步骤实例。
- [架构检查](../test/runtime_contract.test.mjs)针对 src 顶层类与导出运行时。无父类且没有构造方法或实例字段的工具类、工具类构造参数中的直接 new 默认值、运行时函数内含业务方法的局部类均拒绝。无法据此判断所有权是否恰当，评审必须能指出状态的创建、使用和销毁位置。

`.mjs` 使用完整相对扩展名和 `node:` 内建导入。系统路径用 node:path，包内键统一 POSIX 斜杠。CLI 处理参数、日志和退出码。可预期错误用 ExportError 给出修复建议。用户输入的 glue 只解析和改写。文件经暂存、校验和事务发布。

现有命令与待实施的检查分列于[工程规范](ENGINEERING_zh.md)。语法、依赖和契约可以自动检查。命名、回调归属、资源寿命、脱敏及宿主行为需要评审和对应环境验证。
