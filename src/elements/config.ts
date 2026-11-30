import { StoreProvider } from '../interfaces';
import { $ui } from '../utils/ui';
import { CustomElementStyleAttrs, h } from '../utils/dom';

import { ConfigTagMap } from './configs/interface';
import { IElement } from './interface';

/** `config-mount` 事件的 detail */
export interface ConfigMountEventDetail {
	element: ConfigElement<any>;
	key: string;
	value: any;
}

/** `config-unmount` 事件的 detail */
export interface ConfigUnmountEventDetail {
	element: ConfigElement<any>;
	key: string;
}

/** {@link ConfigElement} 的事件映射，为 addEventListener / removeEventListener 提供类型提示 */
export interface ConfigElementEventMap {
	'config-mount': CustomEvent<ConfigMountEventDetail>;
	'config-unmount': CustomEvent<ConfigUnmountEventDetail>;
}

declare global {
	/** config-mount / config-unmount 为冒泡事件，允许在任意祖先元素上委托监听并获得类型提示 */
	interface HTMLElementEventMap {
		'config-mount': CustomEvent<ConfigMountEventDetail>;
		'config-unmount': CustomEvent<ConfigUnmountEventDetail>;
	}
}

/**
 * 配置表单元素
 *
 * 可以根据 {@link Script.configs} 在面板中生成设置表单，并对数据进行双向绑定。
 *
 * 挂载/卸载时会派发 `config-mount` / `config-unmount` 事件（bubbles + composed），
 * 可在祖先元素上委托监听。注意：元素每次重新插入 DOM 都会触发，非一次性。
 */
export class ConfigElement<T extends keyof ConfigTagMap = 'input'> extends IElement {
	/**  存储器 */
	store: StoreProvider;
	/** 描述 */
	label: HTMLLabelElement = h('label');
	/** 外层 */
	wrapper: HTMLDivElement = h('div', { className: 'config-wrapper' });
	key: string = '';
	tag?: T;
	/** 默认值 */
	defaultValue: any;
	/** 表单元素 input 或者 textarea 等 */
	provider!: ConfigTagMap[keyof ConfigTagMap];
	/**
	 * 将本地修改后的值同步到元素中
	 */
	sync?: boolean;
	/** 元素属性 */
	attrs?: CustomElementStyleAttrs<Partial<ConfigTagMap[T]>>;
	/** tag 为 select 时的选项 */
	options?: string[][] | { label: string; value: string; title?: string }[];
	/**
	 * 控制元素是否可见。支持三种形式：
	 *
	 * - **`string`（存储键）**：该键对应的值为真（truthy）时显示，键值变更时自动联动显隐。
	 * - **`[string, (curr, pre, store) => boolean]`（存储键 + 谓词）**：用谓词对键值做自定义判断
	 *   （例如仅在 `val === 'custom'` 时显示），键值变更时自动重新求值并联动显隐。
	 *   元组第一个元素是**订阅声明**：框架据此注册变更监听，没有它则无法知道何时需要重新求值。
	 *   初始渲染时以 `(val, val, store)` 调用谓词（此时无历史值，`pre` 与 `curr` 相同）。
	 * - **`(store) => boolean`（纯函数）**：直接返回显隐结果。因没有可订阅的存储键
	 *   （{@link StoreProvider.addChangeListener StoreProvider} 仅支持按 key 注册监听），
	 *   **仅在面板渲染时求值一次，之后不会自动联动**；需要联动时请改用前两种形式。
	 *
	 * ⚠️ 注意：`string` 与元组首元素均为**完整存储键**（带命名空间前缀，格式为 `namespace.配置键`），
	 * 而不是 configs 中的裸属性名；脚本无 namespace 时直接写配置键即可。
	 *
	 * @example
	 * ```ts
	 * // 1. 真值联动：my.script.advancedSettings 为真时显示
	 * showIf: 'my.script.advancedSettings',
	 *
	 * // 2. 谓词联动：my.script.mode 选中 'custom' 时才显示
	 * showIf: ['my.script.mode', (val) => val === 'custom'],
	 *
	 * // 3. 纯函数：仅在面板渲染时求值一次，不随存储变更联动
	 * showIf: (store) => Boolean(store.get('my.script.mode', '')),
	 * ```
	 */
	showIf?:
		| string
		| [string, { (curr: any, pre: any, store: StoreProvider): boolean }]
		| { (store: StoreProvider): boolean };
	/** 启用 for 属性 */
	enableForAttribute?: boolean;
	elementClassName?: string;
	labelClassName?: string;
	providerClassName?: string;
	/** 前置插槽元素，插入到输入元素之前，支持字符串（HTML）或元素 */
	prefixSlotElement?: string | HTMLElement;
	/** 后置插槽元素，插入到输入元素之后，支持字符串（HTML）或元素 */
	suffixSlotElement?: string | HTMLElement;

	_onload?: (this: ConfigTagMap[T], el: this) => void;

	/** 已注册的存储监听器（元素销毁时移除，防止重建面板导致监听器堆积） */
	private storeListeners: { id: number | void; fn: (curr: any, pre: any) => void }[] = [];

	constructor(store: StoreProvider) {
		super();
		this.store = store;
	}

	/** 注册存储监听器并记录句柄，供 disconnectedCallback 移除 */
	private addStoreListener(key: string, fn: (curr: any, pre: any) => void) {
		const id = this.store.addChangeListener(key, fn);
		this.storeListeners.push({ id, fn });
	}

	disconnectedCallback() {
		for (const { id, fn } of this.storeListeners) {
			this.store.removeChangeListener(typeof id === 'number' ? id : (fn as EventListener));
		}
		this.storeListeners = [];

		this.dispatchEvent(
			new CustomEvent<ConfigUnmountEventDetail>('config-unmount', {
				bubbles: true,
				composed: true,
				detail: { element: this, key: this.key }
			})
		);
	}

	/**
	 * 注意这里的 value 和 provider.value 是不同的，provider 是真正的输入元素，而 ConfigElement 只是外层元素。
	 */
	get value() {
		return this.store.get(this.key, this.defaultValue);
	}

	set value(value) {
		this.provider.value = value;
		this.store.set(this.key, value);
	}

	/** 重置为默认值，并同步更新输入元素中的值显示 */
	reset() {
		this.store.set(this.key, this.defaultValue);
		if (['checkbox', 'radio'].some((t) => t === this.attrs?.type)) {
			(this.provider as HTMLInputElement).checked = this.defaultValue;
		} else {
			this.provider.value = this.defaultValue;
		}
	}

	connectedCallback() {
		switch (this.tag) {
			case 'select': {
				this.provider = h('select');
				// select 表情不能直接设置 value ，需要根据子元素 selected
				const value = this.store.get(this.key, this.defaultValue);

				// 创建选项
				for (const item of this.options || []) {
					const option = $ui.tooltip(h('option'));
					if (Array.isArray(item)) {
						option.value = item[0];
						option.textContent = item[1] ?? item[0];
						if (item[2]) {
							option.title = item[2];
						}
						if (String(item[0]) === String(value)) {
							option.selected = true;
							option.toggleAttribute('selected');
						}
						this.provider.add(option);
					} else {
						option.value = item.value;
						option.textContent = item.label ?? item.value;
						if (item.title) {
							option.title = item.title;
						}
						if (String(item.value) === String(value)) {
							option.selected = true;
							option.toggleAttribute('selected');
						}
						this.provider.add(option);
					}
				}
				this.provider.onchange = () => {
					this.store.set(this.key, this.provider.value);
				};
				break;
			}
			case 'textarea': {
				this.provider = h('textarea');
				this.provider.value = this.store.get(this.key, this.defaultValue);
				this.provider.onchange = () => {
					this.store.set(this.key, this.provider.value);
				};
				break;
			}
			default: {
				this.provider = h('input');
				if (['checkbox', 'radio'].some((t) => t === this.attrs?.type)) {
					this.provider.checked = this.store.get(this.key, this.defaultValue);
					const provider = this.provider;
					provider.onchange = () => {
						this.store.set(this.key, provider.checked);
					};
				} else {
					this.provider.value = this.store.get(this.key, this.defaultValue);
					this.provider.setAttribute('value', this.provider.value);

					this.provider.onchange = () => {
						const { min, max, type } = (this.attrs || {}) as Partial<ConfigTagMap['input']>;
						/** 计算属性，不能超过 min 和 max */
						if (type === 'number') {
							if (this.provider.value.trim() === '') {
								this.provider.value = this.defaultValue;
								this.store.set(this.key, this.defaultValue);
								return;
							}

							const val = parseFloat(this.provider.value);
							const _min = min ? parseFloat(min) : undefined;
							const _max = max ? parseFloat(max) : undefined;
							if (_min && val < _min) {
								this.provider.value = _min.toString();
								this.store.set(this.key, parseFloat(this.provider.value));
							} else if (_max && val > _max) {
								this.provider.value = _max.toString();
								this.store.set(this.key, parseFloat(this.provider.value));
							} else {
								this.store.set(this.key, val);
							}
						} else {
							this.store.set(this.key, this.provider.value);
						}
					};
				}
				break;
			}
		}

		if (this.enableForAttribute) {
			this.provider.setAttribute('id', this.key);
			this.label.setAttribute('for', this.key);
		}
		if (this.labelClassName) {
			this.label.className = this.labelClassName;
		}
		if (this.providerClassName) {
			this.provider.className = this.providerClassName;
		}
		if (this.elementClassName) {
			this.className = this.elementClassName;
		}

		// 存在前后插槽时，用容器包裹 插槽 + 输入元素
		if (this.prefixSlotElement !== undefined || this.suffixSlotElement !== undefined) {
			const toNode = (slot: string | HTMLElement, className: string): HTMLElement =>
				typeof slot === 'string' ? h('span', { className, innerHTML: slot }) : slot;
			const children: HTMLElement[] = [];
			if (this.prefixSlotElement !== undefined) {
				children.push(toNode(this.prefixSlotElement, 'config-prefix'));
			}
			children.push(this.provider);
			if (this.suffixSlotElement !== undefined) {
				children.push(toNode(this.suffixSlotElement, 'config-suffix'));
			}
			this.wrapper.replaceChildren(h('div', { className: 'config-provider-container' }, children));
		} else {
			this.wrapper.replaceChildren(this.provider);
		}
		this.append(this.label, this.wrapper);

		// 合并元素属性
		for (const key in this.attrs) {
			if (key === 'style') {
				Object.assign(this.provider.style, this.attrs[key]);
				continue;
			}
			if (Object.prototype.hasOwnProperty.call(this.attrs, key)) {
				Reflect.set(this.provider, key, Reflect.get(this.attrs, key));
			}
		}

		// 处理跨域
		if (this.sync) {
			this.addStoreListener(this.key, (curr) => {
				this.provider.value = curr;
			});
		}

		// 处理提示
		$ui.tooltip(this.provider);

		// 判断是否可见
		if (this.showIf) {
			/** 应用显隐状态 */
			const setVisible = (show: boolean) => {
				this.style.display = show ? '' : 'none';
			};

			if (typeof this.showIf === 'function') {
				// 函数形式 (store) => boolean：无关联配置键，无法订阅变更，仅在渲染时求值一次
				setVisible(Boolean(this.showIf.call(null, this.store)));
			} else {
				let show_if = false;
				if (Array.isArray(this.showIf)) {
					if (typeof this.showIf[0] !== 'string') {
						throw new Error('EUS Config.showIf first element must be a string');
					}
					const val = this.store.get(this.showIf[0], false) || false;
					const res = this.showIf[1].call(null, val, val, this.store);
					show_if = Boolean(res);
				} else {
					show_if = this.store.get(this.showIf, false) || false;
				}
				setVisible(Boolean(show_if));

				if (Array.isArray(this.showIf)) {
					if (typeof this.showIf[1] !== 'function') {
						throw new Error('EUS Config.showIf second element must be a function');
					}
					this.addStoreListener(this.showIf[0], (curr, pre) => {
						if (this.isConnected) {
							if (this.showIf && Array.isArray(this.showIf)) {
								const res = this.showIf[1].call(null, curr, pre, this.store);
								setVisible(Boolean(res));
							}
						}
					});
				} else {
					this.addStoreListener(this.showIf, (curr) => {
						if (this.isConnected) {
							setVisible(Boolean(curr));
						}
					});
				}
			}
		}

		/**
		 * 触发输入组件的加载回调
		 * 可用于高度定制化组件
		 */
		this._onload?.call(this.provider as any, this);

		// 所有结构（provider / label / 插槽）构建完成后派发挂载事件，外部可监听并客制化操作
		this.dispatchEvent(
			new CustomEvent<ConfigMountEventDetail>('config-mount', {
				bubbles: true,
				composed: true,
				detail: { element: this, key: this.key, value: this.value }
			})
		);
	}
}
