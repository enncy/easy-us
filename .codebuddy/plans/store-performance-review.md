# EUS 存储系统性能审查报告

> 审查日期：2026-10-31
> 背景：GM 存储超过 1MB 时，高频 `GM_getValue` / `GM_setValue` 因全量序列化/反序列化产生同步延迟，阻塞主线程。
> 存储层实现：[src/interfaces/store.provider.ts](../../src/interfaces/store.provider.ts)（`GMStoreProvider` 为油猴环境，`MemoryStoreProvider` 为降级环境）
> 全局入口：`$store`（[src/utils/store.ts](../../src/utils/store.ts)）

## 风险分级说明

- 🔴 高频热路径：可能在循环/轮询/连续交互中每次触发，>1MB 存储下直接造成卡顿
- 🟡 中频路径：用户交互或路由切换时触发，单次开销可感知
- 🟢 低频路径：启动/页面加载级别，单次可接受，但存在放大问题（监听器泄漏等）

---

## R1 🔴 配置代理 `createConfigProxy` 的 get/set 陷阱（最高优先级）

**位置**：[src/utils/common.ts:15-35](../../src/utils/common.ts#L15-L35)

```ts
const proxy = new Proxy(script.cfg, {
	set(target, propertyKey, value) {
		$store.set(key, value);              // 每次 cfg.x = v → GM_setValue
		return Reflect.set(target, propertyKey, value);
	},
	get(target, propertyKey) {
		const value = $store.get(...);       // 每次读 cfg.x → GM_getValue
		Reflect.set(target, propertyKey, value);
		return value;
	}
});
```

**问题**：
1. **读无缓存**：任何 `this.cfg.xxx` 读取（脚本业务代码、onrender、渲染逻辑）都是一次同步 `GM_getValue`。用户脚本若在 `setInterval`/视频进度回调/答题循环中读配置，每次 tick 都全量反序列化。
2. **写无合并**：连续 `cfg.a = 1; cfg.b = 2`（如 `setPosition` 中 `cfg.x`/`cfg.y` 两行）产生 2 次独立 `GM_setValue` 全量序列化。
3. **初始化放大**（第 33 行）：`Reflect.set(proxy, key, $store.get(...))` 走 proxy 的 set 陷阱，把刚读出的值又写回 GM。启动时每个配置项 = 1 次 get + 1 次冗余 set，N 个配置 = 2N 次 GM 调用。

**优化方向**：内存缓存 + 脏标记；读取直接走缓存（由 `addChangeListener` 维护缓存一致性）；写入防抖/批量合并（microtask 或 requestIdleCallback 冲刷）；初始化循环绕过 proxy 直接写 target。

**✅ 已实施**（2026-10-31，[common.ts `createConfigProxy`](../../src/utils/common.ts#L15-L107)）：
- 声明键（`configs` 中定义）读走内存缓存，写走脏标记 + `setTimeout(0)` 批量冲刷（同周期同键多次写只持久化一次）；`beforeunload`/`visibilitychange:hidden` 时强制冲刷防丢数据。
- 每个声明键注册 `addChangeListener` 同步缓存，保证跨 tab 及面板直写 store 后的一致性。
- 初始化循环直接写 `script.cfg`（target）与缓存，消除 2N 次冗余调用；**行为变化**：默认值不再于启动时持久化到 GM，改为依赖各读取点的 `defaultValue` 参数兜底。
- 未在 `configs` 声明的动态属性保持原有直读直写语义，不受影响。
- 已知取舍：面板直写 store 后、GM 监听器异步回调到达前，同 tick 内经 proxy 读取可能拿到旧缓存值（下一 tick 即一致）。

---

## R2 🔴 跨域通讯 `CorsEventEmitter.emit` 的存储风暴

**位置**：[src/interfaces/cors.ts:38-72](../../src/interfaces/cors.ts#L38-L72)、[cors.ts:91-116](../../src/interfaces/cors.ts#L91-L116)

**单次 `cors.emit` 的 GM 调用链**：

| 步骤 | 调用 |
|---|---|
| 取 uid | `GM_getTab` ×1 |
| 写状态/参数 | `GM_setValue` ×2（state、arguments） |
| 注册监听 | `GM_addValueChangeListener` ×1 |
| 读+拼队列 | `GM_getValue` ×2 + `GM_setValue` ×1（第 68 行） |
| 处理端回写 | `GM_setValue` ×3（return、state、queue，cors.ts:105-112） |
| 清理 | `GM_deleteValue` ×3 |

**合计每次跨域调用 ≈ 12 次 GM 存储操作**，且分两个 `setTimeout(100ms)` 阶段。iframe 中每次 `$message` / `$modal` 都触发此链路（render.ts:116、148）。若脚本在 iframe 里高频 `$message`（如答题进度提示），即形成持续的 GM 写入风暴。

**优化方向**（不引入新通讯通道，纯减少 GM 调用次数）：
1. **合并临时 key**：state / return / arguments 三个 key 合并为单个 `_temp_.event.<id>` 对象 `{ state, return, arguments }`，写入 3→1、删除 3→1、回调读取 2→1，单程可省 5 次调用。
2. **队列内存化**：第 68 行"读出队列 → 拆分 → 拼接 → 写回"的 get×2+set×1 模式，改为本 tab 内用内存数组维护待处理队列，仅在有跨 tab 消费者时才写 GM。
3. **无回调场景短路**：`callback` 为空时（如纯通知型 `$message`）无需写 state/return 也无需注册监听，只需 1 次队列写入，单程 12→2 次。

**✅ 已实施**（2026-10-31，[cors.ts](../../src/interfaces/cors.ts)）：
- state/arguments/return 合并为单条 `CorsEventRecord`（含 `needReturn` 标记），存于 `_temp_.event.<id>` 一个 key。
- 发起端：回调值直接从监听器负载 `curr.return` 读取（省 1 次 GM_getValue）；队列拼接由 get×2 降为 get×1。
- 处理端：记录一次性读出（含参数）；有回调时回写完成态（1 次 set），无回调时直接 delete（不触发对端监听）。
- 无回调场景不注册监听器，记录由处理端清理。
- `onload` 清理正则更新为 `/_temp_.event.[0-9a-z]{32}/`，新旧格式残留均可匹配。
- **效果**：有回调 12→约 5 次 GM 操作；无回调（纯通知 $message）12→3 次。
- **⚠️ API 变更**：`keyOfState`/`keyOfReturn`/`keyOfArguments` 三个内部方法移除，替换为 `keyOfRecord`（经全库搜索确认仅 cors.ts 内部使用）。

---

## R3 🔴 `GMStoreProvider.setTab` 的三连写

**位置**：[store.provider.ts:170-179](../../src/interfaces/store.provider.ts#L170-L179)

每次 `setTab` = `GM_getTab` + `GM_saveTab` + `GM_setValue`（`_tab_change_` 触发键）**3 次存储操作**。调用点：

- [start.ts:61](../../src/utils/start.ts#L61)（TAB_UID，启动一次）
- [start.ts:69](../../src/utils/start.ts#L69)（TAB_URLS，每次页面加载，且数组随浏览页面数增长）
- [start.ts:279](../../src/utils/start.ts#L279)（TAB_CURRENT_PANEL_NAME，**每次点击切换面板**）
- [start.ts:273](../../src/utils/start.ts#L273)（setRenderURLs）

**附带放大**：TAB_URLS 的变更监听（start.ts:288）触发 `changeRenderURLs` → `rerender` → 整面板配置重建（见 R4），形成"一次 setTab → N 次 GM_getValue"的级联。

**优化方向**：`_tab_change_` 触发键与 tab 数据合并（监听器直接挂数据 key 不可行时，至少防抖）；TAB_CURRENT_PANEL_NAME 切换面板属纯内存状态，可评估是否必须持久化。

**✅ 已实施**（2026-10-31，[store.provider.ts `GMStoreProvider`](../../src/interfaces/store.provider.ts)）：
- `setTab` 改为进入待冲刷队列（`tabPendingWrites`），`setTimeout(0)` 合并冲刷：**同一周期内多次 setTab（含不同 key）只产生一次 `GM_getTab` + 一次 `GM_saveTab`**，触发键按 key 各写一次（跨 frame 监听机制所需，无法合并）；同 key 重复写只持久化最后一次。
- `getTab` 优先返回待冲刷队列中的最新值，避免"写入延迟、读取落后"的语义回退。
- `beforeunload` 强制冲刷防丢数据。
- 保持原有 Promise 语义：resolve 发生在实际持久化完成后，start.ts 中 `await setTab` 的串行依赖不受影响。
- TAB_CURRENT_PANEL_NAME 确认为 GM tab 会话存储（非持久化），维持现状。
- 级联放大问题（TAB_URLS → rerender）随 R4 修复。

---

## R4 🟡 面板重渲染时配置元素全量重建 + 监听器泄漏

**位置**：
- 重建：[custom-window.ts:369-387](../../src/interfaces/custom-window.ts#L369-L387) `renderBody` → `$ui.scriptPanel` → 每个配置 `h('config-element')`
- 每元素读取：[config.ts:60/73/109/118/124](../../src/elements/config.ts#L60)（`connectedCallback` 每个元素 1-2 次 `GM_getValue`）
- 监听器注册：[config.ts:203](../../src/elements/config.ts#L203)（`sync`）、[config.ts:234](../../src/elements/config.ts#L234)（`showIf`）

**问题**：
1. 每次切换面板/URL 变化 → `renderBody` 重建全部 config-element → 当前脚本 N 个配置 = N 次 `GM_getValue`。
2. **监听器只增不减**：`sync`/`showIf` 注册的 `GM_addValueChangeListener` 在元素被 `replaceChildren` 移除后**从不调用 `removeChangeListener`**。反复切换面板后监听器线性堆积，之后每一次对应 key 的 `GM_setValue` 都会触发所有陈旧回调（每个回调里还可能读写 store）。
3. [custom-window.ts:541](../../src/interfaces/custom-window.ts#L541)：每个菜单按钮创建都 `await $store.getTab(TAB_CURRENT_PANEL_NAME)`，M 个菜单 = M 次 `GM_getTab`。

**✅ 已实施**（2026-10-31）：
1. **监听器泄漏修复**：[config.ts](../../src/elements/config.ts) `ConfigElement` 新增 `storeListeners` 句柄追踪，`sync`/`showIf` 注册改用 `addStoreListener` 记录，`disconnectedCallback` 中统一 `removeChangeListener`。元素被 `replaceChildren` 移除时监听器随之释放。
2. **附带 bug 修复**：[store.provider.ts](../../src/interfaces/store.provider.ts) `MemoryStoreProvider.removeChangeListener` 原实现遍历 `tabListeners`（copy-paste 错误），导致内存环境下 store 监听器永远无法移除，已改为遍历 `storeListeners`。
3. **面板配置读取走 R1 缓存**：[common.ts](../../src/utils/common.ts) 新增 `$.createPanelStoreAdapter(script, store)`，已声明配置键的读写转发到 `script.cfg` 代理（内存缓存 + 批量写入），未声明键（如 `_notes_expanded_*`）直传底层 store；[custom-window.ts renderBody](../../src/interfaces/custom-window.ts#L377) 已接入。面板重建的 N 次 `GM_getValue` 降为 0（命中缓存）。
4. **菜单面板名缓存**：[custom-window.ts](../../src/interfaces/custom-window.ts) 新增 `getCurrentPanelNameCached()`（仅首次读存储，promise 共享），由 `changePanel` 维护更新；`menu()` 改为读缓存，M 个菜单 = 最多 1 次 `GM_getTab`。
- **行为变化**：面板中修改配置后，GM 持久化与跨 tab 监听通知延迟到下一 tick（R1 批量冲刷所致），同 tab 内 UI 即时更新不受影响。

**优化方向**：元素 disconnectedCallback 中移除监听器；面板渲染改为 diff 复用而非全量 replaceChildren；菜单名缓存一次读取。

---

## R5 🟡 窗口拖拽/显隐/快捷键路径

**位置**：[custom-window.ts:169-202](../../src/interfaces/custom-window.ts#L169-L202)、[start.ts:256-268](../../src/utils/start.ts#L256-L268)

- `handlePosition` 初始化：`getPosition` = 2 次 `GM_getValue`（cfg.x、cfg.y 各一次，经 proxy get 陷阱）
- 拖拽结束 `positionHandler`：`setPosition` = `cfg.x` + `cfg.y` = **2 次 `GM_setValue`**（可接受，但可合并为 1 次）
- 三击显示窗口（custom-window.ts:198）：`setPosition` + `setVisual` = 3 次 `GM_setValue`
- `ctrl+o` 快捷键（custom-window.ts:231）：`getVisual` = 1 次 `GM_getValue`，随后 `setVisual` = 1 次 `GM_setValue`

频率低，但在 >1MB 存储下单次延迟已可感知（拖拽结束瞬间卡顿）。可随 R1 的缓存/合并方案一并解决。

---

## R6 🟢 启动期一次性调用（可接受，列出备查）

| 位置 | 调用 | 量级 |
|---|---|---|
| [store.provider.ts:134-140](../../src/interfaces/store.provider.ts#L134) 构造函数 | `GM_listValues` + 逐个 `GM_deleteValue` 清理 `_tab_change_` | 每次页面加载，随历史泄漏 key 数增长 |
| [cors.ts:168-183](../../src/interfaces/cors.ts#L168) `window.onload` | `GM_listValues` + 正则匹配后逐个 `GM_deleteValue` | 每次页面加载 |
| [start.ts:59-69](../../src/utils/start.ts#L59) | `getTab`/`setTab` × 2 | 每次页面加载，经 R3 放大为 6 次 |
| [common.ts:30-35](../../src/utils/common.ts#L30) 配置初始化 | 每配置项 get+set 各 1 次 | 见 R1 第 3 点 |

---

## R7 🔴 ScriptCat 本地变更监听不触发（测试发现的功能性 bug，非性能项）

**发现**：测试脚本在 ScriptCat 下 G6/G8/G9 失败、Tampermonkey 全过（2026-10-31）。

**根因**（经 ScriptCat 源码核查，2026-10-31）：ScriptCat 的本地变更事件**会触发但走异步回声通道**——sandbox 写入 → service_worker → `chrome.storage.local` 的 `valueUpdateDelivery` 广播 → 含写入者自身的所有上下文（`remote=false`）。单测 `gm_api.test.ts` 的 `remote: false` 用例锁定该行为；旧版（#809 前）经 `sendMessageToTab` 广播到所有 tab 同理。**但**该通道对大数据敏感（scripting.ts 注释自述"资讯量过大导致 onChanged 触发过慢"）：测试在监听用例前执行了 10MB 写入（G3.5/G12），投递条目堵塞通道导致事件延迟超过等待窗口。另有已知相关 bug：#641（已修）、#1049（P0，顶层改值 iframe 收不到）。

**影响面（ScriptCat 下此前均失效）**：`onConfigChange` 本地变更、配置 `sync`/`showIf` 同页联动、面板切换（start.ts 的 TAB_CURRENT_PANEL_NAME 本地 tab 监听）、R1 配置代理的缓存同步。

**❌ 已回退并定案**（2026-10-31）：曾实施"本地手动分发 + GM 仅转发 remote===true"方案（`set()` 同步分发本地监听、监听器双注册），**已确认该改动导致 ScriptCat 运行卡死**（用户实测：回退后立即恢复正常），`GMStoreProvider` 恢复为直接透传 `GM_addValueChangeListener`/`GM_removeValueChangeListener` 的原始实现。

**最终结论**：
1. ScriptCat 本地变更监听**本身可用**——回退后 ScriptCat 全部测试（含 G6/G8/G9 本地监听组）通过，与源码核查一致。最早的失败纯系 10MB 大数据堵塞 `chrome.storage` 回声通道所致（10MB 组移至末尾并降为 5MB 后未复现）。
2. **禁止**在 `set()` 中同步分发本地监听器：该模式在 ScriptCat 下会引发卡死（疑似同步分发与回声广播的跨 frame 重入/放大，具体链条未定位）。后续任何"本地事件兜底"方案必须先在小规模 ScriptCat 环境专项验证。
- 保留项：R3（setTab 合并冲刷）与 R4 的 MemoryStoreProvider.removeChangeListener bug 修复不受影响，仍然有效

---

## R8 🔴 缓存同步监听器回声重入循环（严重，iframe 场景卡死浏览器）

**发现**（2026-11-01，用户报告多 iframe/多次加载后渐进卡顿直至卡死）：

**根因**：R1 引入的缓存同步监听器（[common.ts createConfigProxy](../../src/utils/common.ts)）通过 `Reflect.set(script.cfg, key, curr)` 同步缓存，但 `start()` 已将 `script.cfg` 替换为 proxy——监听器调用时拿到的是 proxy，写入走 set 陷阱 → 标脏 → flush → `$store.set` → 管理器回声 → 监听器再次触发，形成**回声重入循环**：

```
flush → $store.set → (TM/ScriptCat 回声) → 监听器 → proxy 写回 → 标脏 → flush → ...
```

- Tampermonkey：同值二次写入被抑制，退化为每次配置写 2× 放大
- ScriptCat（旧版"同值也触发 change"）：无限循环
- **跨 frame 放大**：frame A 的 flush 回声到 B → B 的监听器回写 → B 的 flush 再广播回 A → 乒乓风暴，iframe 越多越卡直至浏览器卡死

**✅ 已修复**：创建 proxy 前捕获原始 cfg（`rawCfg`，即 proxy target），监听器与初始化循环一律直写 `rawCfg`，不再经过 proxy 陷阱，回声链彻底切断。

**附带修复**：`ui.ts scriptPanel` 的 notes 监听（`onConfigChange('notes')`）原在**每次面板重渲染时重复注册且永不移除**（R4 只覆盖 ConfigElement 的 sync/showIf，遗漏此处），面板切换 N 次累积 N 个存储监听器。已改为每脚本仅注册一次（模块级 WeakSet 去重），回调经 `script.panel` 引用当前面板。

**教训**：凡"存储监听器回调内写存储/cfg proxy"的代码必须审查回声重入；监听器回调只应写内存对象或 DOM。

---

## 审查清单（建议按此顺序逐项处理）

- [x] R1 配置代理读写缓存 + 写合并（收益最大，一处修复覆盖所有 cfg 访问点）— ✅ 2026-10-31 已实施
- [x] R2 CorsEventEmitter 调用链精简（临时 key 合并 + 队列内存化 + 无回调短路）— ✅ 2026-10-31 已实施
- [x] R4 配置元素监听器随元素销毁移除（修复泄漏，防止劣化）— ✅ 2026-10-31 已实施（含 MemoryStoreProvider.removeChangeListener bug 修复、面板读取走缓存、菜单面板名缓存）
- [x] R3 setTab 三连写合并/防抖 — ✅ 2026-10-31 已实施（同周期合并冲刷 + getTab 感知待写队列）
- [ ] R5 拖拽位置写入合并（依赖 R1 后可能自然解决）
- [ ] R6 启动清理逻辑合并（listValues 一次 + 批量删除）
- [x] R7 ScriptCat 本地变更监听 — 定案：无需修复。ScriptCat 本地事件本身可用（异步回声），早期失败系 10MB 堵塞通道；"set() 同步分发"方案已确认致卡死并回退，禁止再用
- [x] R8 缓存同步监听器回声重入循环 — ✅ 2026-11-01 已修复（监听器直写 rawCfg 切断回声链；附带修复 notes 监听重渲染累积）

## 备注

- `MemoryStoreProvider`（普通浏览器降级）全部为内存操作，不受 1MB 问题影响；上述问题仅在油猴/脚本猫环境（`GMStoreProvider`）出现。
- 验证方式：使用测试用户脚本 [test/store-test.user.js](../../test/store-test.user.js)（`@require` 本地 `dist/index.min.js`，需先 `npm run build` 并在 Tampermonkey 开启文件网址访问）。覆盖：基础 CRUD、1MB 大数据读写计时、高频读写基线、R1 缓存/写合并、onConfigChange、R3 setTab 合并、值/Tab 监听、defineTopFunction；面板 notes 区附 R4 泄漏、sync 跨 tab、iframe cors 通道的手动验证清单。删除脚本头的 `@grant unsafeWindow` 可切换测试 MemoryStoreProvider 降级路径。
