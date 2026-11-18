//
// 使用说明：
// 1. 本脚本为自包含版本（已内联最新 dist/index.min.js），直接安装即可，无需文件网址权限
// 2. 本文件由 `npm run build` 自动生成（test/store-test.meta.js + dist/index.min.js + test/store-test.body.js），
//    请勿直接编辑生成产物；修改测试代码请编辑 test/store-test.body.js 后重新 build
// 3. @grant unsafeWindow 存在时测试 GMStoreProvider（油猴存储）；
//    删除该行则测试 MemoryStoreProvider（内存降级存储）
// 4. 安装后打开任意网页，悬浮窗「EUS测试 → 存储系统测试」面板中运行测试

(function () {
	'use strict';

	if (typeof EUS === 'undefined') {
		console.error('[eus-test] 未找到 EUS 全局对象，请先构建 dist/index.min.js 并检查 @require 路径');
		return;
	}

	const { start, Project, Script, createRenderScript, $store, $modal, $message, cors, $ } = EUS;

	const NS = 'eus.store.test';
	const sleep = $.sleep;

	/* ============================== 测试框架 ============================== */

	const LOG_PREFIX = '[eus-test]';

	function log(msg) {
		const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
		console.log(`${LOG_PREFIX} [${time}] ${msg}`);
	}

	function logError(msg) {
		const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
		console.error(`${LOG_PREFIX} [${time}] ${msg}`);
	}

	function assert(cond, msg) {
		if (!cond) {
			throw new Error(msg || '断言失败');
		}
	}

	/** 深度比较（仅适用于可 JSON 序列化的值） */
	function eq(a, b) {
		return JSON.stringify(a) === JSON.stringify(b);
	}

	/** 等待事件触发，超时拒绝 */
	function waitEvent(register, timeoutMs = 2000) {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('等待事件超时')), timeoutMs);
			register((value) => {
				clearTimeout(timer);
				resolve(value);
			});
		});
	}

	let running = false;
	async function runGroup(g) {
		if (running) {
			log('⚠ 有测试正在运行，请等待完成');
			return;
		}
		running = true;
		log(`▶ 开始: ${g.name}`);
		try {
			await g.run((m) => log('   ' + m));
			log(`✔ 通过: ${g.name}`);
		} catch (e) {
			logError(`✘ 失败: ${g.name} → ${e.message}`);
			console.error(LOG_PREFIX, g.name, e);
		}
		running = false;
	}

	async function runAll() {
		// 开始测试时在页面中插入 iframe，模拟跨域（跨 frame）读写通信环境
		ensureIframe();
		for (const g of groups) {
			await runGroup(g);
		}
		log('—— 全部测试结束 ——');
	}

	/* ============================== 跨 frame 通信测试设施 ============================== */

	/** history 钩子触发记录（G13 用）：historyEvents=全匹配脚本，targetHistoryEvents=仅匹配目标 URL 的脚本 */
	const historyEvents = [];
	const targetHistoryEvents = [];

	const IFRAME_ID = 'eus-test-frame';
	const KEY_IFRAME_READY = '_eus_test_iframe_ready';
	const KEY_PING_REQ = '_eus_test_ping_request';
	/** 本次 iframe 插入时间（用于识别 iframe 的就绪信号是否属于当前实例） */
	let iframeInsertedAt = 0;
	/** G11 等待 iframe ping 的 resolve 回调 */
	let pingResolve = null;

	/** 在页面中插入同源测试 iframe（幂等，iframe 内会运行本脚本的 iframe 端逻辑） */
	function ensureIframe() {
		if (document.getElementById(IFRAME_ID)) {
			return;
		}
		iframeInsertedAt = Date.now();
		const f = document.createElement('iframe');
		f.id = IFRAME_ID;
		f.src = location.origin + '/';
		f.style.cssText =
			'position:fixed;right:8px;bottom:8px;width:320px;height:180px;z-index:2147483647;' +
			'border:2px dashed #4d8af0;background:#fff;border-radius:4px;';
		f.title = 'eus 跨域通信测试 iframe';
		document.body.appendChild(f);
		log('已插入测试 iframe: ' + f.src);
	}

	/* ============================== 测试用例 ============================== */

	const groups = [
		{
			name: 'G1 基础 CRUD（set/get/delete/list）',
			run: async (info) => {
				info(`当前存储提供器: ${$store.constructor.name}`);
				const K = '_eus_test.case.crud';
				const cases = [
					['字符串', 'hello world'],
					['数字', 123.456],
					['布尔', true],
					['对象', { a: 1, b: [1, 2, { c: 'x' }] }],
					['数组', [1, 'two', null, false]]
				];
				for (const [label, value] of cases) {
					$store.set(K, value);
					assert(eq($store.get(K), value), `${label} 读写不一致`);
					info(`${label} 读写一致`);
				}
				// list
				assert($store.list().includes(K), 'list() 未包含已写入的键');
				// delete
				$store.delete(K);
				assert($store.get(K, '默认值') === '默认值', 'delete 后应返回默认值');
				assert(!$store.list().includes(K), 'delete 后 list() 仍包含该键');
				info('delete/list 行为正确');
			}
		},
		{
			name: 'G2 大数据读写（1MB）',
			run: async (info) => {
				const K = '_eus_test.case.large';
				const data = 'x'.repeat(1024 * 1024);
				let t0 = performance.now();
				$store.set(K, data);
				const setMs = performance.now() - t0;
				t0 = performance.now();
				const got = $store.get(K);
				const getMs = performance.now() - t0;
				assert(typeof got === 'string' && got.length === data.length, '1MB 数据读写不一致');
				$store.delete(K);
				info(`1MB set: ${setMs.toFixed(1)}ms, get: ${getMs.toFixed(1)}ms（>1MB 存储下的基线参考）`);
			}
		},
		{
			name: 'G3 高频直接读写基线（$store 原始性能）',
			run: async (info) => {
				const K = '_eus_test.case.burst';
				const N = 100;
				let t0 = performance.now();
				for (let i = 0; i < N; i++) {
					$store.set(K, i);
				}
				const setMs = performance.now() - t0;
				assert($store.get(K) === N - 1, '高频写入后值不正确');
				t0 = performance.now();
				for (let i = 0; i < N; i++) {
					$store.get(K);
				}
				const getMs = performance.now() - t0;
				$store.delete(K);
				info(`${N} 次 set: ${setMs.toFixed(1)}ms（均 ${(setMs / N).toFixed(2)}ms）`);
				info(`${N} 次 get: ${getMs.toFixed(1)}ms（均 ${(getMs / N).toFixed(2)}ms）`);
			}
		},
		{
			name: 'G4 R1 配置代理读缓存（cfg 高频读取）',
			run: async (info) => {
				testScript.cfg.test_input; // 预热缓存
				const N = 100000;
				const t0 = performance.now();
				for (let i = 0; i < N; i++) {
					testScript.cfg.test_input;
				}
				const dt = performance.now() - t0;
				info(`${N} 次 cfg 读取: ${dt.toFixed(1)}ms（均 ${((dt / N) * 1000).toFixed(2)}µs）`);
				assert(dt < 1000, 'cfg 读取未命中缓存（应与 G3 的 get 基线对比接近 0）');
			}
		},
		{
			name: 'G5 R1 配置代理写合并（批量冲刷）',
			run: async (info) => {
				const K = NS + '.test_input';
				for (let i = 0; i < 100; i++) {
					testScript.cfg.test_input = 'v' + i;
				}
				assert(testScript.cfg.test_input === 'v99', '写入后缓存读取应立即返回最新值');
				info('缓存即时可读 ✓');
				await sleep(300);
				assert($store.get(K) === 'v99', '批量冲刷后存储中应为最终值 v99');
				info('延迟冲刷后存储值正确 ✓（100 次赋值合并为少量 GM_setValue）');
			}
		},
		{
			name: 'G6 配置变更监听（onConfigChange）',
			run: async (info) => {
				// 注意：Tampermonkey 对相同值的 GM_setValue 不触发 change 事件，
				// 而配置值跨运行持久化，因此必须写入与当前不同的值
				const current = Number(testScript.cfg.test_number) || 0;
				const next = (current + 1) % 101;
				const fired = await waitEvent((done) => {
					testScript.onConfigChange('test_number', (curr, pre, remote) => done({ curr, pre, remote }));
					setTimeout(() => {
						testScript.cfg.test_number = next;
					}, 50);
				});
				assert(fired.curr === next, `监听值错误: 期望 ${next}，收到 ${fired.curr}`);
				info(`监听到变更: ${fired.pre} → ${fired.curr} (remote=${fired.remote})`);
			}
		},
		{
			name: 'G7 R3 Tab 存储（setTab 合并 / getTab 感知待写队列）',
			run: async (info) => {
				await $store.setTab('_eus_test_tab', { n: 1 });
				assert(eq(await $store.getTab('_eus_test_tab'), { n: 1 }), 'tab 读写不一致');
				info('基础读写 ✓');
				// 同周期并发写入合并：10 次 setTab 只应产生少量 GM_getTab/GM_saveTab
				const t0 = performance.now();
				await Promise.all(
					Array.from({ length: 10 }, (_, i) => $store.setTab('_eus_test_tab_burst', i))
				);
				const dt = performance.now() - t0;
				assert((await $store.getTab('_eus_test_tab_burst')) === 9, '并发 setTab 后应为最后写入值 9');
				info(`10 次并发 setTab: ${dt.toFixed(1)}ms（已合并冲刷）✓`);
				// getTab 应能读到尚未冲刷的最新值
				const p = $store.setTab('_eus_test_tab_pending', 'latest');
				const v = await $store.getTab('_eus_test_tab_pending');
				assert(v === 'latest', 'setTab 未 await 时 getTab 未读到待冲刷的最新值');
				await p;
				info('getTab 待写队列感知 ✓');
			}
		},
		{
			name: 'G14 setTab 大容量写入（1MB，handle token 化验证）',
			run: async (info) => {
				assert(self === top, '仅顶层窗口可运行此测试');
				const isGMEnv = (() => {
					try {
						return typeof GM_listValues === 'function';
					} catch (e) {
						return false;
					}
				})();
				const K = '_eus_test_tab_large';
				const K2 = '_eus_test_tab_large_silent';
				// 防护：tab 无 delete API，失败也要置空大值，避免残留拖垮后续整 tab 序列化
				try {
					const data = 'x'.repeat(1024 * 1024);
					const t0 = performance.now();
					await $store.setTab(K, data);
					const setMs = performance.now() - t0;
					assert((await $store.getTab(K)) === data, 'setTab 1MB 读写不一致');
					info(`setTab 1MB 写入+冲刷: ${setMs.toFixed(1)}ms ✓`);
					if (isGMEnv) {
						// P0 验证：主存储中的 handle 键应为小体积数字令牌，而非值本体
						const handleKeys = $store.list().filter((k) => k.startsWith('_tab_change_') && k.endsWith(K));
						assert(handleKeys.length === 1, `应存在 1 个 handle 键，实际: ${handleKeys.length}`);
						const handleVal = $store.get(handleKeys[0]);
						assert(typeof handleVal === 'number', `handle 应为数字令牌，实际: ${typeof handleVal}（值本体泄漏进主存储）`);
						info(`handle 已 token 化（${handleKeys[0]} = ${handleVal}）✓`);
					} else {
						info('非 GM 环境，跳过 handle token 化检查');
					}
					// P1 验证：notify:false 不产生 handle 键
					await $store.setTab(K2, data, { notify: false });
					assert((await $store.getTab(K2)) === data, 'notify:false 写入后 getTab 读不到值');
					if (isGMEnv) {
						const silent = $store.list().filter((k) => k.startsWith('_tab_change_') && k.endsWith(K2));
						assert(silent.length === 0, `notify:false 不应产生 handle 键，实际: ${silent.join(',')}`);
						info('notify:false 跳过 handle 写入 ✓');
					}
				} finally {
					await $store.setTab(K, null, { notify: false });
					await $store.setTab(K2, null, { notify: false });
				}
			}
		},
		{
			name: 'G15 setTab 高频写入（突发合并 / 顺序冲刷）',
			run: async (info) => {
				const K = '_eus_test_tab_freq';
				try {
					// 同周期突发：100 次不 await 的 setTab 应合并为一次 GM_getTab + GM_saveTab
					let t0 = performance.now();
					for (let i = 0; i < 100; i++) {
						$store.setTab(K, i);
					}
					assert((await $store.getTab(K)) === 99, '突发写入后应为最后一次写入值 99');
					const burstMs = performance.now() - t0;
					info(`100 次同周期 setTab（合并冲刷）: ${burstMs.toFixed(1)}ms ✓`);
					// 跨周期顺序写：每次 await 产生一次独立冲刷，测量单次冲刷成本
					const N = 20;
					t0 = performance.now();
					for (let i = 0; i < N; i++) {
						await $store.setTab(K, 'seq-' + i);
					}
					const seqMs = performance.now() - t0;
					assert((await $store.getTab(K)) === 'seq-' + (N - 1), '顺序写入后值不正确');
					info(`${N} 次顺序 setTab（逐次冲刷）: ${seqMs.toFixed(1)}ms（均 ${(seqMs / N).toFixed(1)}ms）✓`);
				} finally {
					await $store.setTab(K, null, { notify: false });
				}
			}
		},
		{
			name: 'G8 值变更监听（addChangeListener / removeChangeListener）',
			run: async (info) => {
				const K = '_eus_test_listen';
				let count = 0;
				const fn = () => count++;
				const id = $store.addChangeListener(K, fn);
				// 写入唯一值（油猴对相同值不触发 change 事件）
				$store.set(K, 'a-' + Date.now());
				await sleep(300);
				assert(count >= 1, 'set 后监听器未触发');
				info(`监听器触发 ${count} 次 ✓`);
				// GM 环境返回数字 id，内存环境返回 void 需传函数引用
				$store.removeChangeListener(typeof id === 'number' ? id : fn);
				count = 0;
				$store.set(K, 'b-' + Date.now());
				await sleep(300);
				assert(count === 0, 'removeChangeListener 后监听器仍触发');
				$store.delete(K);
				info('移除后不再触发 ✓');
			}
		},
		{
			name: 'G9 Tab 变更监听（addTabChangeListener）',
			run: async (info) => {
				let firedWith;
				await $store.addTabChangeListener('_eus_test_tab_evt', (curr) => {
					firedWith = curr;
				});
				// 写入唯一值（油猴对相同值不触发 change 事件）
				const uniqueValue = 'tab-value-' + Date.now();
				await $store.setTab('_eus_test_tab_evt', uniqueValue);
				await sleep(500);
				assert(firedWith === uniqueValue, `addTabChangeListener 未触发或值错误: ${firedWith}`);
				info(`tab 监听触发，值: ${firedWith} ✓`);
			}
		},
		{
			name: 'G10 跨域函数调用（defineTopFunction）',
			run: async () => {
				const add = cors.defineTopFunction((a, b) => a + b);
				const res = await add(2, 3);
				assert(res === 5, `defineTopFunction 返回值错误: ${res}`);
			}
		},
		{
			name: 'G11 跨 frame 通信（插入 iframe，cors.emit/on）',
			run: async (info) => {
				assert(self === top, '仅顶层窗口可运行此测试');
				ensureIframe();
				// 等待 iframe 内脚本就绪（ready 值需晚于本次 iframe 插入时间，避免命中历史残留）
				const readyVal = Number($store.get(KEY_IFRAME_READY)) || 0;
				if (readyVal < iframeInsertedAt) {
					info('等待 iframe 脚本就绪…');
					await new Promise((resolve, reject) => {
						const timer = setTimeout(
							() => reject(new Error('等待 iframe 就绪超时（iframe 可能被 X-Frame-Options/CSP 阻止加载）')),
							20000
						);
						const lid = $store.addChangeListener(KEY_IFRAME_READY, (curr) => {
							if (Number(curr) >= iframeInsertedAt) {
								clearTimeout(timer);
								$store.removeChangeListener(lid);
								resolve(curr);
							}
						});
					});
				}
				info('iframe 已就绪 ✓');
				// 触发 iframe 发起 ping，等待其经 cors 通道到达顶层
				const pingPromise = waitEvent((done) => {
					pingResolve = done;
				}, 8000);
				$store.set(KEY_PING_REQ, Date.now());
				const payload = await pingPromise;
				assert(String(payload).startsWith('iframe-ping-'), `ping 负载异常: ${payload}`);
				info(`收到 iframe ping: ${payload}，已返回 pong-from-top ✓`);
				info('（iframe 端往返结果与 $message 跨域提示见 console / 顶层气泡）');
			}
		},
		{
			name: 'G13 history 路由钩子（onhistorychange/onhistorychanged）',
			run: async (info) => {
				assert(self === top, '仅顶层窗口可运行此测试');
				historyEvents.length = 0;
				targetHistoryEvents.length = 0;
				const originalUrl = location.href;
				// push：当前已匹配脚本（testScript）应收 onhistorychange('push')；
				// 新 URL 重新匹配到的脚本应收 onhistorychanged('pushed')，
				// historyTargetScript 仅匹配目标 URL，用它精确验证"用新 URL 重新匹配"的语义
				history.pushState({}, '', location.pathname + '?eus-history-target=1');
				await sleep(100);
				assert(
					historyEvents.some(([k, t]) => k === 'change' && t === 'push'),
					'onhistorychange("push") 未触发'
				);
				assert(
					targetHistoryEvents.some(([k, t]) => k === 'changed' && t === 'pushed'),
					'onhistorychanged("pushed") 未在新匹配到的 historyTargetScript 上触发'
				);
				info('pushState → onhistorychange("push") + onhistorychanged("pushed") ✓');
				// replace：恢复原 URL。testScript 重新匹配，应收 onhistorychange('replace') + onhistorychanged('replaced')；
				// historyTargetScript 不再匹配新 URL，不应再收到 onhistorychanged
				history.replaceState({}, '', originalUrl);
				await sleep(100);
				assert(
					historyEvents.some(([k, t]) => k === 'change' && t === 'replace'),
					'onhistorychange("replace") 未触发'
				);
				assert(
					historyEvents.some(([k, t]) => k === 'changed' && t === 'replaced'),
					'onhistorychanged("replaced") 未在重新匹配的 testScript 上触发'
				);
				assert(
					!targetHistoryEvents.some(([k, t]) => t === 'replaced'),
					'historyTargetScript 已不匹配原 URL，不应收到 onhistorychanged("replaced")'
				);
				info('replaceState → onhistorychange("replace") + onhistorychanged("replaced") ✓');
				info(`触发记录: 全匹配脚本 ${JSON.stringify(historyEvents)} / 目标脚本 ${JSON.stringify(targetHistoryEvents)}`);
			}
		},
		{
			// 放在最后：ScriptCat 的值变更广播经 chrome.storage 通道，大数据条目可能堵塞通道，
			// 拖慢后续监听类用例的事件回声（见 .codebuddy/plans/store-performance-review.md R7）
			name: 'G12 大存储量（5MB）背景下的高频读写',
			run: async (info) => {
				const BIG = '_eus_test.case.big5mb';
				const K = '_eus_test.case.hot';
				// 防护：无论成功失败都清理大数据键，防止中断残留拖垮后续启动
				try {
					const data = 'x'.repeat(5 * 1024 * 1024);
					let t0 = performance.now();
					try {
						$store.set(BIG, data);
					} catch (e) {
						throw new Error(`5MB 写入失败（可能超出管理器存储配额）: ${e.message}`);
					}
					info(`写入 5MB 数据: ${(performance.now() - t0).toFixed(1)}ms`);
					// 注意：大 key 存在期间每次 set 都会全量序列化整个存储（这正是要展示的开销），
					// 次数不宜过多，10 次足以体现与 G3 基线的差距，同时避免极端卡顿
					const N = 10;
					t0 = performance.now();
					for (let i = 0; i < N; i++) {
						$store.set(K, i);
					}
					const setMs = performance.now() - t0;
					t0 = performance.now();
					for (let i = 0; i < N; i++) {
						$store.get(K);
					}
					const getMs = performance.now() - t0;
					// 对照：cfg 缓存读应不受大存储影响
					testScript.cfg.test_input; // 预热
					t0 = performance.now();
					for (let i = 0; i < 10000; i++) {
						testScript.cfg.test_input;
					}
					const cfgMs = performance.now() - t0;
					info(`5MB 背景下 ${N} 次小 key set: ${setMs.toFixed(1)}ms（均 ${(setMs / N).toFixed(2)}ms）`);
					info(`5MB 背景下 ${N} 次小 key get: ${getMs.toFixed(1)}ms（均 ${(getMs / N).toFixed(2)}ms）`);
					info(`5MB 背景下 10000 次 cfg 缓存读: ${cfgMs.toFixed(1)}ms（应接近 0，不受大存储影响）`);
					assert(cfgMs < 200, 'cfg 缓存读耗时异常，R1 缓存可能未生效');
				} finally {
					$store.delete(K);
					$store.delete(BIG);
				}
			}
		}
	];

	/* ============================== 手动测试 ============================== */

	function manualModal() {
		$modal.confirm({
			content: 'R2 测试：确认框（跨域页面 iframe 中触发时走 cors 通道）',
			onConfirm: () => log('手动测试: modal.confirm → onConfirm'),
			onCancel: () => log('手动测试: modal.confirm → onCancel')
		});
	}

	function manualPrompt() {
		$modal.prompt({
			content: 'R2 测试：输入框，返回值应通过 cors 记录回传',
			placeholder: '输入任意内容',
			onConfirm: (v) => log(`手动测试: modal.prompt 返回值 = ${v}`)
		});
	}

	function manualMessage() {
		$message.info({ content: 'R2 测试：消息提示（iframe 中触发时走 cors 通道）', duration: 3 });
		log('手动测试: message.info 已触发');
	}

	function cleanup() {
		const keys = $store.list().filter((k) => k.includes('_eus_test'));
		keys.forEach((k) => $store.delete(k));
		log(`已清理 ${keys.length} 个测试残留键（配置项 ${NS}.* 保留，可在油猴面板中手动清除）`);
	}

	/* ============================== 测试面板 UI ============================== */

	function renderTestUI(body) {
		const container = document.createElement('div');

		const btnRow = document.createElement('div');
		btnRow.className = 'test-btns';

		const addBtn = (label, onclick, primary) => {
			const btn = document.createElement('button');
			btn.textContent = label;
			btn.className = primary ? 'test-btn test-btn-primary' : 'test-btn';
			btn.onclick = onclick;
			btnRow.append(btn);
			return btn;
		};

		addBtn('▶ 运行全部', runAll, true);
		for (const g of groups) {
			addBtn(g.name.split(' ')[0], () => runGroup(g));
		}
		addBtn('弹窗 confirm', manualModal);
		addBtn('弹窗 prompt', manualPrompt);
		addBtn('消息提示', manualMessage);
		addBtn('清理测试数据', cleanup);

		const hint = document.createElement('div');
		hint.className = 'test-hint';
		hint.innerHTML =
			'测试结果输出到浏览器 <b>Console</b> 控制台（按 <b>F12</b> 或 <b>Ctrl+Shift+J</b> 打开），' +
			`请筛选 <b>${LOG_PREFIX}</b> 前缀的日志查看。`;

		container.append(btnRow, hint);
		body.replaceChildren(container);
	}

	/* ============================== 脚本定义与启动 ============================== */

	const testScript = new Script({
		name: '存储系统测试',
		namespace: NS,
		matches: [['所有页面', /.*/]],
		configs: {
			notes: {
				defaultValue: [
					'<b>手动验证清单（自动化未覆盖）：</b>',
					'<ol>',
					'<li><b>R4 监听器泄漏</b>：反复切换「存储系统测试 / 窗口设置」面板 20+ 次后，修改下方「测试文本」，确认输入框只更新一次、控制台无重复回调</li>',
					'<li><b>R4 showIf 联动</b>：勾选/取消「测试开关」，「依赖项」应随之显示/隐藏，切换面板后依然生效</li>',
					'<li><b>跨 tab 同步（sync）</b>：在两个标签页打开相同页面，在一页修改「测试文本」，另一页面板中应自动同步</li>',
					'<li><b>R2 跨域通道</b>：运行 G11（或点击「运行全部」）自动在页面右下角插入同源 iframe，iframe 经 cors 通道向顶层发起 ping 并弹出 $message 气泡，往返结果见 console</li>',
					'<li><b>R3 面板切换</b>：连续快速点击菜单切换面板，不应出现明显卡顿（setTab 已合并）</li>',
					'</ol>'
				].join('')
			},
			test_input: {
				label: '测试文本',
				defaultValue: 'hello',
				sync: true
			},
			test_number: {
				label: '测试数字',
				attrs: { type: 'number', min: 0, max: 100, step: 1 },
				defaultValue: 42
			},
			test_checkbox: {
				label: '测试开关',
				attrs: { type: 'checkbox' },
				defaultValue: false
			},
			test_select: {
				label: '测试选择',
				tag: 'select',
				options: [
					['a', '选项A'],
					['b', '选项B']
				],
				defaultValue: 'a'
			},
			dependent: {
				label: '依赖项（开关打开时显示）',
				defaultValue: '',
				showIf: [NS + '.test_checkbox', (curr) => !!curr]
			}
		},
		onrender({ panel }) {
			renderTestUI(panel.body);
		},
		onhistorychange: (type) => {
			historyEvents.push(['change', type]);
		},
		onhistorychanged: (type) => {
			historyEvents.push(['changed', type]);
		}
	});

	/**
	 * G13 专用：仅匹配带 ?eus-history-target=1 的 URL，
	 * 初始页面不匹配，用于验证 onhistorychanged 会用新 URL 重新匹配脚本并触发
	 */
	const historyTargetScript = new Script({
		name: 'history目标脚本',
		namespace: 'eus.store.test.history',
		matches: [['history测试页', /[?&]eus-history-target=1/]],
		hideInPanel: true,
		onhistorychanged: (type) => {
			targetHistoryEvents.push(['changed', type]);
		}
	});

	const startRet = start({
		projects: [
			Project.create({
				name: 'EUS测试',
				scripts: { store: testScript, historyTarget: historyTargetScript }
			})
		],
		renderConfig: {
			renderScript: createRenderScript(),
			title: 'EUS 存储系统测试',
			defaultPanelName: NS,
			styles: [
				// 框架全局样式（构建时从 assets/css/style.css 注入）
				typeof __EUS_STYLE__ === 'string' ? __EUS_STYLE__ : '',
				'.test-btns { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }',
				'.test-btn { padding: 4px 10px; border: 1px solid #ccc; border-radius: 4px; background: #fff; cursor: pointer; font-size: 12px; }',
				'.test-btn:hover { background: #f0f0f0; }',
				'.test-btn-primary { background: #4d8af0; color: #fff; border-color: #4d8af0; }',
				'.test-btn-primary:hover { background: #3b76e1; }',
				'.test-hint { padding: 8px 10px; background: #fff8e1; border: 1px solid #ffe082; border-radius: 4px; font-size: 12px; line-height: 1.6; color: #6d4c00; }'
			]
		}
	});

	// start() 完成后再注册跨 frame 通信角色（确保 TAB_UID 已分配，两端计算出一致的监听键）
	Promise.resolve(startRet).then(() => {
		if (self === top) {
			// 顶层：注册 ping 处理器，收到 iframe 的 cors.emit 后返回 pong
			cors.on('eus.test.ping', (args) => {
				const payload = args && args[0];
				log(`收到 iframe ping: ${payload}，返回 pong-from-top`);
				if (pingResolve) {
					const r = pingResolve;
					pingResolve = null;
					r(payload);
				}
				return 'pong-from-top';
			});
		} else {
			// iframe 端：上报就绪信号（值为当前时间戳，供顶层识别实例）
			$store.set(KEY_IFRAME_READY, Date.now());
			// 监听顶层的 ping 请求，经 cors 通道发起跨 frame 往返
			$store.addChangeListener(KEY_PING_REQ, (curr, pre, remote) => {
				if (curr === undefined || remote === false) {
					return;
				}
				log('iframe: 收到 ping 请求，发起 cors 往返');
				// 视觉验证：iframe 中触发 $message，应经 cors 通道显示在顶层窗口
				$message.info({ content: '来自 iframe 的消息（cors 通道）', duration: 3 });
				cors.emit('eus.test.ping', ['iframe-ping-' + curr], (ret) => {
					log('iframe: ping 往返完成，顶层返回: ' + ret);
				});
			});
		}
	});

	// 启动时自动清理历史残留的测试键（防止上次运行中断遗留 10MB 级大数据拖垮启动）
	if (self === top) {
		try {
			const leftovers = $store.list().filter((k) => k.includes('_eus_test'));
			if (leftovers.length > 0) {
				leftovers.forEach((k) => $store.delete(k));
				log(`已自动清理 ${leftovers.length} 个历史残留测试键: ${leftovers.join(', ')}`);
			}
		} catch (e) {
			console.error(LOG_PREFIX, '残留测试键清理失败', e);
		}
	}

	log(`测试脚本已加载，存储提供器: ${$store.constructor.name}（${self === top ? '顶层窗口' : 'iframe'}）`);
})();
