import { $gm } from '../utils';
import { $ } from '../utils/common';
import { $const } from '../utils/const';
import { $store } from '../utils/store';

/**
 * 跨域事件的临时存储记录（状态/参数/返回值合并存储，减少 GM 读写次数）
 */
export interface CorsEventRecord {
	/** 状态, 0 等待交互 ， 1 完成 */
	state: 0 | 1;
	/** 事件参数 */
	arguments: any[];
	/** 处理端返回值 */
	return?: any;
	/** 发起端是否需要返回值（传了 callback），为 false 时处理端处理完直接删除记录 */
	needReturn: boolean;
}

/**
 * 跨域脚本事件通讯
 */
export class CorsEventEmitter {
	eventMap: Map<string, number> = new Map();

	private eventKey(name: string) {
		return 'cors.events.' + name;
	}

	tempKey(...args: string[]) {
		return ['_temp_', ...args].join('.');
	}

	/** 事件记录的存储键（状态/参数/返回值合并为单条记录，减少 GM 调用次数） */
	keyOfRecord(id: string) {
		return this.tempKey('event', id);
	}

	/**
	 * 提交事件
	 * @param name 事件名
	 * @param args 事件参数
	 * @param callback 事件回调，可以接收返回值
	 */
	emit(name: string, args: any[] = [], callback?: (returnValue: any) => void): void {
		$store
			.getTab($const.TAB_UID)
			.then((uid: string) => {
				const id = $.uuid().replace(/-/g, '');
				const key = uid + '.' + this.eventKey(name);
				const recordKey = this.keyOfRecord(id);

				/** 状态（0 等待交互，1 完成）/参数/返回值合并写入，一次 GM_setValue */
				$store.set(recordKey, { state: 0, arguments: args, needReturn: !!callback } as CorsEventRecord);

				/**
				 * 由于部分脚本管理器API实现不同，脚本猫中 setValue 后立即监听变化会监听到上一个 set 0 的事件
				 * 所以这里等待一段时间后再进行监听，避免监听到上一个 set 0 的事件
				 */
				setTimeout(() => {
					// 无回调的纯通知场景无需注册监听，记录由处理端直接清理
					if (callback) {
						const listenerId =
							$store.addChangeListener(recordKey, (curr: CorsEventRecord) => {
								// 仅响应处理端回写的完成态
								if (curr?.state !== 1) {
									return;
								}
								// 移除此监听器
								$store.removeChangeListener(listenerId);
								// 执行回调（返回值直接从监听负载中读取，省去一次 GM_getValue）
								callback(curr.return);
								// 移除冗余的本地临时存储变量
								$store.delete(recordKey);
							}) || 0;
					}

					/** 添加 id 到监听队列 */
					const queue = $store.get(key);
					$store.set(key, (queue ? String(queue).split(',') : []).concat(id).join(','));
				}, 100);
			})
			.catch(console.error);
	}

	/**
	 * 监听跨域事件
	 * @param name 事件名，全局唯一
	 * @param handler 处理器，可以通过处理器返回任意值作为另外一端的回调值
	 * @returns
	 */
	on(name: string, handler: (args: any[]) => any) {
		return new Promise<number>((resolve) => {
			$store
				.getTab($const.TAB_UID)
				.then((uid: string) => {
					const key = uid + '.' + this.eventKey(name);
					const originId = this.eventMap.get(key);

					if (originId) {
						resolve(originId);
					} else {
						const id =
							$store.addChangeListener(key, async (curr, pre, remote) => {
								if (remote) {
									// 删除当前 key 也会导致触发监听。
									if (curr === undefined) {
										return;
									}

									const list = String(curr).split(',');
									// 处理队列
									const eventId = list.pop();

									if (eventId) {
										const recordKey = this.keyOfRecord(eventId);
										/** 合并记录一次性读出（含参数），替代原来的 arguments 单独读取 */
										const record = $store.get(recordKey) as CorsEventRecord | undefined;
										const returnValue = await handler(record?.arguments ?? []);

										// 更新队列
										setTimeout(() => {
											if (record?.needReturn) {
												// 回写完成态（含返回值），触发另一端的监听
												$store.set(recordKey, { ...record, state: 1, return: returnValue });
											} else {
												// 无回调场景：另一端未注册监听，直接清理记录
												$store.delete(recordKey);
											}
											// 完成监听，删除id
											$store.set(key, list.join(','));
										}, 100);
									}
								}
							}) || 0;
						this.eventMap.set(key, id);

						resolve(id);
					}
				})
				.catch(console.error);
		});
	}

	off(name: string) {
		const key = this.eventKey(name);
		const originId = this.eventMap.get(key);
		if (originId) {
			this.eventMap.delete(key);
			$store.removeChangeListener(originId);
		}
	}

	defineTopFunction<
		T extends (...args: any[]) => string | number | boolean | void | Promise<string | number | boolean | void>
	>(func: T): { (...args: Parameters<T>): Promise<ReturnType<T>> } {
		if ($gm.isInGMContext() === false) {
			return (() => {}) as any;
		}

		const event_name = '_top_function_.' + getFuncId(func);
		if (self === top) {
			cors.on(event_name, async (args) => {
				return await func(...args);
			});
		}

		return async (...args) => {
			if (self === top) {
				return (await func(...args)) as ReturnType<T>;
			}

			const res = await new Promise<ReturnType<T>>((resolve, reject) => {
				try {
					cors.emit(event_name, args, (val) => {
						resolve(val);
					});
				} catch (e) {
					reject(e);
				}
			});
			return res;
		};
	}
}

if (typeof GM_listValues !== 'undefined' && self === top) {
	// 加载页面后
	window.onload = () => {
		// 删除全部未处理的模态框临时变量，以及监听队列
		$store.list().forEach((key) => {
			// 同时匹配新格式（_temp_.event.<id>）与旧格式（_temp_.event.<id>.state|return|arguments）的残留记录
			if (/_temp_.event.[0-9a-z]{32}/.test(key)) {
				$store.delete(key);
			}
			if (/_top_function_.*/.test(key)) {
				$store.delete(key);
			}
			if (/[0-9a-z]{32}.cors.events/.test(key)) {
				$store.delete(key);
			}
		});
	};
}

/**
 * 全局跨域对象
 */
export const cors = new CorsEventEmitter();

function getFuncId(fn: Function) {
	if (typeof fn !== 'function') {
		throw new Error('first argument in defineTopFunction() is not Function!');
	}

	// 匿名函数：生成 16 位短哈希
	const str = fn.toString();
	let hash = 0;
	for (let i = 0; i < str.length; i++) {
		hash = (hash << 5) - hash + str.charCodeAt(i);
		hash |= 0; // 转成整数
	}
	// 转成字母+数字，保证16位
	return Math.abs(hash).toString(36).padStart(16, '0').slice(-16);
}
