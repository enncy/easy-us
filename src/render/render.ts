import { ModalElement } from '../elements';
import { Script } from '../interfaces/script';
import { $ui } from '../utils/ui';
import { h } from '../utils/dom';
import { MessageAttrs, modal, ModalAttrs, ScriptIdentify, VisualType } from '../interfaces/custom-window';
import { $win } from '../utils/start';
import { cors } from '../interfaces';

export const createRenderScript = (config?: {
	name?: string;
	matches?: (string | RegExp)[] | [string, string | RegExp][];
	/** 桌面样式开关的默认值（默认关闭） */
	defaultDesktopLayout?: boolean;
	/** 简洁布局开关的默认值（默认关闭） */
	defaultSimpleLayout?: boolean;
	/** 边缘吸附开关的默认值（默认开启） */
	defaultEdgeMinimize?: boolean;
}) =>
	new Script({
		name: config?.name || '窗口设置',
		matches: config?.matches || [['所有', /.*/]],
		namespace: 'render.panel',
		configs: {
			notes: {
				defaultValue: $ui.notes([
					[
						'如果需要隐藏整个窗口，可以点击下方隐藏按钮，',
						'隐藏后可以快速三击屏幕中的任意地方',
						'来重新在鼠标位置显示窗口。'
					],
					'窗口连续点击显示的次数可以自定义，默认为三次',
					['窗口快捷键列表：', 'ctrl + o : 隐藏/打开 面板']
				]).outerHTML
			},
			x: { defaultValue: window.innerWidth * 0.1 },
			y: { defaultValue: window.innerWidth * 0.1 },

			/**
			 * - minimize: 最小化
			 * - hidden: 隐藏
			 * - normal: 正常
			 */
			visual: { defaultValue: 'normal' as VisualType },
			// 首次关闭时警告
			firstCloseAlert: {
				defaultValue: true
			},
			fontsize: {
				label: '字体大小（像素）',
				attrs: { type: 'number', min: 12, max: 24, step: 1 },
				defaultValue: 14
			},
			switchPoint: {
				label: '窗口显示连点（次数）',
				attrs: {
					type: 'number',
					min: 3,
					max: 10,
					step: 1,
					title: '设置当连续点击屏幕 N 次时，可以进行面板的 隐藏/显示 切换，默认连续点击屏幕三下'
				},
				defaultValue: 3
			},
			desktopLayout: {
				label: '桌面样式',
				tag: 'input',
				attrs: {
					type: 'checkbox',
					title: '将窗口切换为桌面软件样式，最小化后自动收缩到屏幕边缘'
				},
				defaultValue: config?.defaultDesktopLayout ?? false,
				separator: '窗口样式',
				sync: true
			},
			simpleLayout: {
				label: '简洁布局',
				tag: 'input',
				attrs: {
					type: 'checkbox',
					title: '隐藏快捷菜单、脚本名和提示信息，让面板更简洁'
				},
				defaultValue: config?.defaultSimpleLayout ?? false,
				sync: true
			},
			edgeMinimize: {
				label: '边缘吸附',
				tag: 'input',
				attrs: {
					type: 'checkbox',
					title: '窗口最小化并拖动到屏幕边缘时，自动收缩为小图标，点击即可还原'
				},
				defaultValue: config?.defaultEdgeMinimize ?? true,
				sync: true
			}
			},
		// 暴露给外部的方法
		methods() {
			return {
				/**
				 * 将当前的脚本置顶
				 * @param script 脚本
				 */
				pin: (script) => $win?.pin(script),
				/**
				 * 最小化窗口
				 */
				minimize: () => $win?.minimize(),
				/**
				 * 最小化窗口并吸附到屏幕边缘（显示为吸附图标，点击图标还原）
				 * @param side 吸附边，默认取面板中心较近的一侧
				 */
				minimizeToEdge: (side?: 'left' | 'right') => $win?.minimizeToEdge(side),
				/**
				 * 将窗口最小化，并移动至窗口边缘
				 */
				setPosition: (x: number, y: number) => {
					if ($win) {
						$win.config.store.setPosition(x, y);
						$win.container.style.left = x + 'px';
						$win.container.style.top = y + 'px';
					}
				},
				/**
				 * 还原窗口
				 */
				normal: () => {
					$win?.normal();
				}
			};
		},
		onrender({ panel }) {
			const closeBtn = h('button', { className: 'base-style-button' }, '隐藏窗口');
			closeBtn.onclick = () => {
				confirmWindowHide(this, () => $win?.hidden());
			};

			panel.body.replaceChildren(h('hr'), closeBtn);
		}
		});

		/**
		* 隐藏窗口前的用户提示：首次隐藏时弹出确认框（说明如何重新调出窗口），
		* 确认后执行隐藏且此后不再提示；非首次直接隐藏。
		* 面板"隐藏窗口"按钮与桌面布局的最小化/关闭按钮共用此逻辑。
		*/
		export function confirmWindowHide(script: { cfg: Record<string, any> }, hide: () => void) {
		if (script.cfg.firstCloseAlert) {
			$modal.confirm({
				content: $ui.notes([
					'隐藏脚本页面后，快速点击页面三下（可以在悬浮窗设置中调整次数）即可重新显示脚本。如果三下无效，可以尝试删除脚本重新安装。',
					'请确认是否关闭。（此后不再显示此弹窗）'
				]),
				onConfirm: () => {
					hide();
					script.cfg.firstCloseAlert = false;
				}
			});
		} else {
			hide();
		}
		}

function _modal(type: ModalElement['type'], attrs: ModalAttrs, parent?: HTMLElement | Document | ShadowRoot) {
	if (self === top) {
		return modal(type, attrs, parent);
	} else {
		cors.emit('modal', [type, attrs], (args) => {
			if (args) {
				attrs.onConfirm?.(args);
			} else {
				attrs.onCancel?.();
			}
			attrs.onClose?.(args);
		});
	}
}

/**
 * 打开弹窗，如果调用时不在顶级窗口，则会通过跨域通信发送消息
 */
export const $modal = {
	confirm: (attrs: ModalAttrs, parent?: HTMLElement | Document | ShadowRoot) => _modal('confirm', attrs, parent),
	alert: (attrs: ModalAttrs, parent?: HTMLElement | Document | ShadowRoot) => _modal('alert', attrs, parent),
	prompt: (attrs: ModalAttrs, parent?: HTMLElement | Document | ShadowRoot) => _modal('prompt', attrs, parent),
	simple: (attrs: ModalAttrs, parent?: HTMLElement | Document | ShadowRoot) => _modal('simple', attrs, parent)
};

function _message(type: 'info' | 'success' | 'warn' | 'error', attrs: MessageAttrs) {
	if (self === top) {
		return $win?.message(type, attrs);
	} else {
		if (typeof attrs === 'string') {
			attrs = { content: attrs };
		}
		// 跨域无法传递 HTMLElement，所以这里需要将 HTMLElement 转换为字符串
		else if (typeof attrs.content !== 'string') {
			attrs.content = (attrs.content as HTMLElement).innerHTML;
		}
		cors.emit('message', [type, attrs]);
	}
}

/**
 * 消息提示，如果调用时不在顶级窗口，则会通过跨域通信发送消息
 */
export const $message = {
	info: (attrs: MessageAttrs) => _message('info', attrs),
	success: (attrs: MessageAttrs) => _message('success', attrs),
	warn: (attrs: MessageAttrs) => _message('warn', attrs),
	error: (attrs: MessageAttrs) => _message('error', attrs)
};

/**
 * 注册菜单
 * @param label 菜单名称
 * @param config 菜单配置
 */
export function $menu(
	label: string,
	config: {
		scriptPanelLink?: ScriptIdentify;
	}
) {
	if (self !== top) {
		return;
	}
	return $win?.menu(label, config);
}
