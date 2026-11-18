/* global GM_getValue GM_setValue GM_deleteValue GM_listValues GM_getTab GM_addValueChangeListener GM_saveTab EventListener  */

import { $const } from '../utils/const';

/**
 * 存储器提供类
 *
 * 在油猴环境下 getTab 指的是获取当前标签页的唯一全局对象，如果在普通浏览器环境中， getTab 则为 localStorage 里的一个对象
 */
export interface StoreProvider {
	/**
	 * 获取存储的值
	 * @param key 			键
	 * @param defaultValue	默认值
	 */
	get(key: string, defaultValue?: any): any;
	/**
	 * 设置存储的值
	 * @param key 	键
	 * @param value	值
	 */
	set(key: string, value: any): void;
	/**
	 * 删除存储的值
	 * @param key 键
	 */
	delete(key: string): any;
	/**
	 * 获取所有存储的键
	 */
	list(): string[];
	/**
	 * 获取当前标签页的存储数据
	 * @param key 键
	 */
	getTab(key: string): Promise<any>;
	/**
	 * 设置当前标签页的存储数据
	 * @param key	键
	 * @param value	值
	 * @param opts	选项：notify 为 false 时跳过跨 frame 变更通知（不触发 addTabChangeListener），适用于纯按需读取的大体积数据
	 */
	setTab(key: string, value: any, opts?: { notify?: boolean }): Promise<any>;
	addChangeListener(key: string, listener: (curr: any, pre: any, remote?: boolean) => void): number | void;
	removeChangeListener(listener: number | void | EventListener): void;
	/**
	 * 原理：在使用 OCS.start 后，每个页面会自动分配一个 uid，存储监听器的Key到油猴的本地存储中，通过改变这个的值，可以触发监听
	 * 脚本猫和油猴实现有区别，脚本猫相同的值设置后同样会触发 change，油猴不会，截止1.1.2 版本
	 *
	 * 注意：自 1.1.3 起 handle 键只存储通知令牌（不存值本体），listener 收到的 curr 为回调时经 getTab 读取的最新值，pre 恒为 undefined
	 */
	addTabChangeListener(key: string, listener: (curr: any, pre: any) => void): void | Promise<number>;
	removeTabChangeListener(key: string, listener: number | EventListener): void;
}

export type StoreListenerType = number | void | EventListener;

export class LocalStoreChangeEvent extends Event {
	key: string = '';
	value: any;
	previousValue: any;
}

/**
 * 内存存储提供器
 */
export class MemoryStoreProvider implements StoreProvider {
	static _source: { store: object; tab: object } = { store: {}, tab: {} };
	static storeListeners = new Map<string, { (curr: any, pre: any): void }[]>();
	static tabListeners = new Map<string, { (curr: any, pre: any): void }[]>();

	get(key: string, defaultValue?: any) {
		return Reflect.get(MemoryStoreProvider._source.store, key) ?? defaultValue;
	}

	set(key: string, value: any) {
		const pre = Reflect.get(MemoryStoreProvider._source.store, key);
		Reflect.set(MemoryStoreProvider._source.store, key, value);
		MemoryStoreProvider.storeListeners.get(key)?.forEach((lis) => lis(value, pre));
	}

	delete(key: string) {
		Reflect.deleteProperty(MemoryStoreProvider._source.store, key);
	}

	list(): string[] {
		return Object.keys(MemoryStoreProvider._source.store);
	}

	async getTab(key: string) {
		return Reflect.get(MemoryStoreProvider._source.tab, key);
	}

	async setTab(key: string, value: any, _opts?: { notify?: boolean }) {
		Reflect.set(MemoryStoreProvider._source.tab, key, value);
		MemoryStoreProvider.tabListeners.get(key)?.forEach((lis) => lis(value, this.getTab(key)));
	}

	addChangeListener(key: string, listener: (curr: any, pre: any, remote?: boolean | undefined) => void): void {
		const listeners = MemoryStoreProvider.storeListeners.get(key) || [];
		listeners.push(listener);
		MemoryStoreProvider.storeListeners.set(key, listeners);
	}

	removeChangeListener(listener: EventListener): void {
		MemoryStoreProvider.storeListeners.forEach((lis, key) => {
			const index = lis.findIndex((l) => l === listener);
			if (index !== -1) {
				lis.splice(index, 1);
				MemoryStoreProvider.storeListeners.set(key, lis);
			}
		});
	}

	addTabChangeListener(key: string, listener: (curr: any, pre: any) => void) {
		const listeners = MemoryStoreProvider.tabListeners.get(key) || [];
		listeners.push(listener);
		MemoryStoreProvider.tabListeners.set(key, listeners);
	}

	removeTabChangeListener(key: string, listener: EventListener): void {
		const listeners = MemoryStoreProvider.tabListeners.get(key) || [];
		const index = listeners.findIndex((l) => l === listener);
		if (index !== -1) {
			listeners.splice(index, 1);
			MemoryStoreProvider.tabListeners.set(key, listeners);
		}
	}
}

/**
 * 油猴存储器
 */
export class GMStoreProvider implements StoreProvider {
	/** 待冲刷的 tab 写入队列：同一周期内多次 setTab 合并为一次 GM_getTab + GM_saveTab */
	private tabPendingWrites = new Map<string, { value: any; notify: boolean; resolves: (() => void)[] }>();
	private tabFlushTimer: any = undefined;
	/** 变更通知令牌：单调递增，避免油猴对相同值不触发 change 的问题 */
	private tabChangeToken: number = Date.now();

	constructor() {
		// 当页面首次加载时删除之前的监听数据
		if (self === top && typeof globalThis.GM_listValues !== 'undefined') {
			for (const val of GM_listValues()) {
				if (val.startsWith('_tab_change_')) {
					GM_deleteValue(val);
				}
			}
		}
		// 页面关闭前冲刷待写入的 tab 数据，防止延迟写入导致的数据丢失
		window.addEventListener('beforeunload', () => this.flushTabWrites());
	}

	/** 生成单调递增的通知令牌 */
	private nextTabChangeToken() {
		this.tabChangeToken = Math.max(this.tabChangeToken + 1, Date.now());
		return this.tabChangeToken;
	}

	/** 冲刷 tab 写入队列，合并为一次 GM_getTab + GM_saveTab */
	private flushTabWrites() {
		this.tabFlushTimer = undefined;
		if (this.tabPendingWrites.size === 0) {
			return;
		}
		const entries = Array.from(this.tabPendingWrites.entries());
		this.tabPendingWrites.clear();
		GM_getTab((tab = {}) => {
			for (const [key, pending] of entries) {
				Reflect.set(tab, key, pending.value);
			}
			// 先持久化 tab 再发通知：handle 只是令牌，监听器收到通知后会经 getTab 回读，
			// 若先发通知，同步派发的 change 事件会读到落盘前的旧值
			GM_saveTab(tab);
			for (const [key, pending] of entries) {
				if (pending.notify) {
					// handle 只写轻量令牌作为变更信号，值本体不进主存储，监听器收到通知后经 getTab 按需取值
					this.set(
						this.getTabChangeHandleKey(Reflect.get(tab, $const.TAB_UID), key),
						this.nextTabChangeToken()
					);
				}
			}
			for (const [, pending] of entries) {
				pending.resolves.forEach((resolve) => resolve());
			}
		});
	}

	/** 获取本地能够触发 tab 监听的key */
	getTabChangeHandleKey(tabUid: string, key: string) {
		return `_tab_change_${tabUid}_${key}`;
	}

	get(key: string, defaultValue?: any) {
		return GM_getValue(key, defaultValue);
	}

	set(key: string, value: any) {
		GM_setValue(key, value);
	}

	delete(key: string) {
		GM_deleteValue(key);
	}

	list(): string[] {
		return GM_listValues();
	}

	getTab(key: string) {
		return new Promise((resolve, reject) => {
			// 优先返回待冲刷队列中的最新值，避免读取落后于延迟写入
			const pending = this.tabPendingWrites.get(key);
			if (pending) {
				resolve(pending.value);
				return;
			}
			GM_getTab((tab = {}) => resolve(Reflect.get(tab, key)));
		});
	}

	setTab(key: string, value: any, opts?: { notify?: boolean }) {
		return new Promise<void>((resolve, reject) => {
			// 合并到待冲刷队列，同周期内对同一键的多次写入只持久化最后一次
			const notify = opts?.notify !== false;
			const pending = this.tabPendingWrites.get(key);
			if (pending) {
				pending.value = value;
				// 同周期内任意一次写入要求通知则通知，避免后写的 notify:false 吞掉前写的通知
				pending.notify = pending.notify || notify;
				pending.resolves.push(resolve);
			} else {
				this.tabPendingWrites.set(key, { value, notify, resolves: [resolve] });
			}
			if (this.tabFlushTimer === undefined) {
				this.tabFlushTimer = setTimeout(() => this.flushTabWrites(), 0);
			}
		});
	}

	addChangeListener(key: string, listener: (curr: any, pre: any, remote?: boolean) => void): number {
		return GM_addValueChangeListener(key, (_, pre, curr, remote) => {
			listener(curr, pre, remote);
		});
	}

	removeChangeListener(listenerId: number | void): void {
		if (typeof listenerId === 'number') {
			// eslint-disable-next-line no-undef
			GM_removeValueChangeListener(listenerId);
		}
	}

	async addTabChangeListener(key: string, listener: (curr: any, pre: any) => void) {
		const uid: string = (await this.getTab($const.TAB_UID)) as string;
		return GM_addValueChangeListener(this.getTabChangeHandleKey(uid, key), () => {
			// handle 值仅为通知令牌，数据经 getTab 按需读取，pre 不再提供
			this.getTab(key).then((curr) => listener(curr, undefined));
		});
	}

	removeTabChangeListener(key: string, listener: number): void {
		return this.removeChangeListener(listener);
	}
}
