import debounce from 'lodash/debounce';
import { Config } from '../interfaces/config';
import { Project } from '../interfaces/project';
import { Script } from '../interfaces/script';
import { StoreProvider } from '../interfaces/store.provider';
import { $store } from './store';

/**
 * 公共的工具库
 */
export const $ = {
	/**
	 * 构造 config 配置对象， 可进行响应式存储
	 * @param script 脚本
	 */
	createConfigProxy(script: Script) {
		/** 已声明的配置键（script.configs 中定义），仅这些键走缓存与批量写入优化 */
		const declaredKeys = new Set<string>();
		for (const key in script.configs) {
			if (Object.prototype.hasOwnProperty.call(script.configs, key)) {
				declaredKeys.add($.namespaceKey(script.namespace, key));
			}
		}

		/** 内存缓存，避免每次读取都触发 GM_getValue 全量反序列化 */
		const cache: Record<string, any> = Object.create(null);
		/** 待持久化的脏键，同一冲刷周期内对同一键的多次写入只持久化一次 */
		const dirtyKeys = new Set<string>();
		let flushTimer: any = undefined;

		const flush = () => {
			flushTimer = undefined;
			for (const key of dirtyKeys) {
				dirtyKeys.delete(key);
				$store.set(key, cache[key]);
			}
		};
		const scheduleFlush = () => {
			if (flushTimer === undefined) {
				flushTimer = setTimeout(flush, 0);
			}
		};

		// 页面隐藏/关闭前立即冲刷，防止延迟写入导致的数据丢失
		window.addEventListener('beforeunload', flush);
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'hidden') {
				flush();
			}
		});

		/**
		 * 捕获原始 cfg 对象（proxy 的 target）。
		 * 注意：start() 会把 script.cfg 替换为返回的 proxy，之后的代码若通过 script.cfg 写入
		 * 会经过 proxy 的 set 陷阱再次标脏冲刷，与存储变更回声形成重入循环
		 * （flush -> $store.set -> 回声触发监听器 -> proxy 写回 -> 再 flush -> ...，
		 * 跨 frame 广播时互相放大导致页面卡死），因此缓存同步必须直写 rawCfg。
		 */
		const rawCfg = script.cfg;

		const proxy = new Proxy(rawCfg, {
			set(target, propertyKey, value) {
				const key = $.namespaceKey(script.namespace, propertyKey);
				if (declaredKeys.has(key)) {
					cache[key] = value;
					dirtyKeys.add(key);
					scheduleFlush();
				} else {
					// 未在 configs 中声明的动态属性，保持原有的直写语义
					$store.set(key, value);
				}
				return Reflect.set(target, propertyKey, value);
			},
			get(target, propertyKey) {
				const key = $.namespaceKey(script.namespace, propertyKey);
				if (declaredKeys.has(key)) {
					if (!(key in cache)) {
						cache[key] = $store.get(key);
					}
					Reflect.set(target, propertyKey, cache[key]);
					return cache[key];
				}
				const value = $store.get(key);
				Reflect.set(target, propertyKey, value);
				return value;
			}
		});

		// 为 proxy 创建属性，并设置默认值
		// 直接写 target 与缓存，绕过 proxy 的 set 陷阱，避免把刚读出的值冗余写回存储
		for (const key in script.configs) {
			if (Object.prototype.hasOwnProperty.call(script.configs, key)) {
				const element = Reflect.get(script.configs, key);
				const storeKey = $.namespaceKey(script.namespace, key);
				const value = $store.get(storeKey, element.defaultValue);
				cache[storeKey] = value;
				Reflect.set(rawCfg, key, value);

				// 监听远端（其他 tab）或绕过 proxy 的写入，同步内存缓存
				// 必须直写 rawCfg（proxy target），写 proxy 会再次标脏冲刷形成回声重入循环
				$store.addChangeListener(storeKey, (curr: any) => {
					cache[storeKey] = curr;
					Reflect.set(rawCfg, key, curr);
				});
			}
		}

		if (script.namespace) {
			// 重置特殊的 notes 对象
			proxy.notes = script.configs?.notes?.defaultValue;
		}

		return proxy;
	},

	/**
	 * 创建脚本配置面板的存储适配器：
	 * 已声明的配置键（script.configs 中定义）读写转发到 script.cfg 代理，
	 * 享受 createConfigProxy 的内存缓存与批量写入，避免面板每次重建时每个配置元素都触发 GM_getValue；
	 * 未声明的键（如 notes 收缩状态等面板私有键）直传底层 store。
	 * @param script 脚本
	 * @param store 底层存储器
	 */
	createPanelStoreAdapter(script: Script, store: StoreProvider): StoreProvider {
		/** 将带命名空间的存储键解析为 configs 中声明的属性名，未声明时返回 undefined */
		const declaredPropOf = (key: string): string | undefined => {
			const prefix = script.namespace ? script.namespace + '.' : '';
			if (prefix && key.startsWith(prefix) === false) {
				return undefined;
			}
			const prop = prefix ? key.slice(prefix.length) : key;
			return Object.prototype.hasOwnProperty.call(script.configs, prop) ? prop : undefined;
		};

		return {
			get: (key: string, defaultValue?: any) => {
				const prop = declaredPropOf(key);
				return prop === undefined ? store.get(key, defaultValue) : Reflect.get(script.cfg, prop) ?? defaultValue;
			},
			set: (key: string, value: any) => {
				const prop = declaredPropOf(key);
				if (prop === undefined) {
					store.set(key, value);
				} else {
					Reflect.set(script.cfg, prop, value);
				}
			},
			delete: (key: string) => store.delete(key),
			list: () => store.list(),
			getTab: (key: string) => store.getTab(key),
			setTab: (key: string, value: any, opts?: { notify?: boolean }) => store.setTab(key, value, opts),
			addChangeListener: (key, listener) => store.addChangeListener(key, listener),
			removeChangeListener: (listener) => store.removeChangeListener(listener),
			addTabChangeListener: (key, listener) => store.addTabChangeListener(key, listener),
			removeTabChangeListener: (key, listener) => store.removeTabChangeListener(key, listener)
		};
	},

	/**
	 * 获取所有原生（未处理的）脚本配置
	 * @param scripts 脚本列表
	 */
	getAllRawConfigs(scripts: Script[]): Record<string, Config> {
		const object = {};
		for (const script of scripts) {
			for (const key in script.configs) {
				if (Object.prototype.hasOwnProperty.call(script.configs, key)) {
					const { label, ...element } = script.configs[key];
					Reflect.set(object, $.namespaceKey(script.namespace, key), {
						label: $.namespaceKey(script.namespace, key),
						...element
					} as Config);
				}
			}
		}
		return object;
	},

	/**
	 * 获取匹配到的脚本
	 * @param projects 程序列表
	 */
	getMatchedScripts(projects: Project[], urls: string[]) {
		const scripts = [];

		for (const project of projects) {
			for (const key in project.scripts) {
				if (Object.prototype.hasOwnProperty.call(project.scripts, key)) {
					const script = project.scripts[key];
					const script_matches_urls = script.matches.map((u) => (Array.isArray(u) ? u[1] : u));
					const script_excludes_urls = (script.excludes || []).map((u) => (Array.isArray(u) ? u[1] : u));
					// 平台域名是否匹配
					if (
						project.domains === undefined ||
						project.domains.length === 0 ||
						project.domains.some((d) => urls.some((url) => new URL(url).origin.includes(d)))
					) {
						// 被排除的网页
						if (script_excludes_urls.some((u) => urls.some((url) => RegExp(u).test(url)))) {
							continue;
						}

						if (script_matches_urls.some((u) => urls.some((url) => RegExp(u).test(url)))) {
							scripts.push(script);
						}
					}
				}
			}
		}
		return scripts;
	},

	/**
	 * 获取具名键
	 * @param namespace 命名空间
	 * @param key 键
	 */
	namespaceKey(namespace: string | undefined, key: any) {
		return namespace ? namespace + '.' + key.toString() : key.toString();
	},

	/** 创建唯一id ， 不带横杠 */
	uuid() {
		return 'xxxxxxxxxxxx4xxxyxxxxxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
			const r = (Math.random() * 16) | 0;
			const v = c === 'x' ? r : (r & 0x3) | 0x8;
			return v.toString(16);
		});
	},

	/**
	 * 生成随机数， 使用 Math.round 取整
	 * @param min 最小值
	 * @param max 最大值
	 */
	random(min: number, max: number) {
		return Math.round(Math.random() * (max - min)) + min;
	},
	/**
	 * 暂停
	 * @param period 毫秒
	 */
	async sleep(period: number): Promise<void> {
		return new Promise((resolve) => {
			setTimeout(resolve, period);
		});
	},
	/**
	 * 当前是否处于浏览器环境
	 */
	isInBrowser(): boolean {
		return typeof window !== 'undefined' && typeof window.document !== 'undefined';
	},
	/**
	 * 监听页面宽度变化
	 * @param el 任意元素，如果此元素被移除，则不执行 resize 回调
	 * @param handler resize 回调
	 */
	onresize<E extends HTMLElement>(el: E, handler: (el: E) => void) {
		const resize = debounce(() => {
			/**
			 * 如果元素被删除，则移除监听器
			 * 不使用 el.parentElement 是因为如果是顶级元素，例如 shadowRoot 中的一级子元素， el.parentNode 不为空，但是 el.parentElement 为空
			 */
			if (el.parentNode === null) {
				window.removeEventListener('resize', resize);
			} else {
				handler(el);
			}
		}, 200);
		resize();
		window.addEventListener('resize', resize);
	},

	/** 加载自定义元素 */
	loadCustomElements(elements: { new (): HTMLElement }[]) {
		for (const element of elements) {
			const name = resolveCustomElementName(element, '-');
			// 不能重复加载
			if (customElements.get(name) === undefined) {
				customElements.define(name, element);
			}
		}
	},
	/** 是否处于顶级 window ，而不是子 iframe */
	isInTopWindow() {
		return self === top;
	},
	/**
	 * 创建弹出窗口
	 * @param url 地址
	 * @param winName 窗口名
	 * @param w 宽
	 * @param h 高
	 * @param scroll 滚动条
	 */
	createCenteredPopupWindow(
		url: string,
		winName: string,
		opts: {
			width: number;
			height: number;
			scrollbars: boolean;
			resizable: boolean;
		}
	) {
		const { width, height, scrollbars, resizable } = opts;
		const LeftPosition = screen.width ? (screen.width - width) / 2 : 0;
		const TopPosition = screen.height ? (screen.height - height) / 2 : 0;

		const settings =
			'height=' +
			height +
			',width=' +
			width +
			',top=' +
			TopPosition +
			',left=' +
			LeftPosition +
			',scrollbars=' +
			(scrollbars ? 'yes' : 'no') +
			',resizable=' +
			(resizable ? 'yes' : 'no');

		return window.open(url, winName, settings);
	},

	waitForElement(
		selector: string | { (): HTMLElement | undefined },
		opts?: { timeout_seconds?: number; check_period_ms?: number }
	) {
		return this.waitFor(() => {
			return typeof selector === 'function' ? selector() : document.querySelector<HTMLElement>(selector);
		}, opts);
	},

	waitFor<T>(predicate: () => T, opts?: { timeout_seconds?: number; check_period_ms?: number }) {
		return new Promise<T>((resolve, reject) => {
			let timeout: any;
			const interval = setInterval(() => {
				const result = predicate();
				if (result) {
					clearInterval(interval);
					timeout && clearTimeout(timeout);
					resolve(result);
				}
			}, opts?.check_period_ms || 1000);

			// 超时跳过
			if (opts?.timeout_seconds) {
				timeout = setTimeout(
					() => {
						clearInterval(interval);
						resolve(undefined as any);
					},
					(opts?.timeout_seconds || 10) * 1000
				);
			}
		});
	}
};

/**
 * 将每个驼峰前面添加目标字符串，用于自定义元素名的转换
 * @param el  自定义元素
 * @param target 目标字符串
 */
export function resolveCustomElementName<T extends HTMLElement = HTMLElement>(el: { new (): T }, target: string) {
	return el.name
		.replace(/([A-Z])/g, target + '$1')
		.toLowerCase()
		.split(target)
		.slice(1)
		.join(target);
}
