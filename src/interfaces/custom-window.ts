import { cors, Project, Script, StoreProvider } from '.';
import { ContainerElement, definedCustomElements, MessageElement, ModalElement } from '../elements';
import { DropdownElement } from '../elements/dropdown';
import { $, $ui, $gm, h, enableElementDraggable, $elements, enableElementTouchDraggable, $qsa } from '../utils';
import { $win } from '../utils/start';

const minimizeSvg =
	'<svg xmlns="http://www.w3.org/2000/svg" height="24" viewBox="0 0 24 24" width="24"><path d="M0 0h24v24H0V0z" fill="none"/><path d="M19 13H5v-2h14v2z"/></svg>';
const expandSvg =
	'<svg xmlns="http://www.w3.org/2000/svg" height="24" viewBox="0 0 24 24" width="24"><path d="M0 0h24v24H0V0z" fill="none"/><path d="M18 4H6c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 14H6V6h12v12z"/></svg>';

/** win11 风格窗口控制按钮图标（12px） */
const tlMinimizeSvg =
	'<svg width="12" height="12" viewBox="0 0 10 10"><path d="M1 5.5h8" stroke="currentColor" stroke-width="1"/></svg>';
const tlMaximizeSvg =
	'<svg width="12" height="12" viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor"/></svg>';
const tlCloseSvg =
	'<svg width="12" height="12" viewBox="0 0 10 10"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor"/></svg>';

/** 边缘吸附范围：视口左右各 100px */
const EDGE_WIDTH = 100;
/** 吸附图标尺寸（px），与样式表 .edge-minimize 宽高一致 */
const EDGE_ICON_SIZE = 64;
/** 吸附过渡动画时长（ms），与 .edge-snapping 的 transition 一致 */
const EDGE_SNAP_ANIMATION_MS = 250;

/**
 * 窗口布局功能样式（仿桌面软件布局 / 简洁布局）。
 * 仅保留必须由库保证存在的功能样式（窗口控制动画、简洁布局隐藏规则），
 * 视觉皮肤样式维护在 assets/less/style.less（编译产物 assets/css/style.css），随 renderConfig.styles 注入。
 */
const windowLayoutStyle = `
/* 窗口控制动画（仿桌面软件布局） */
container-element.desktop-anim-minimize {
	transition: opacity 0.22s ease-in, transform 0.22s ease-in;
	opacity: 0 !important;
	transform: translateX(-100vw) scale(0.3) !important;
	transform-origin: left center;
	pointer-events: none;
}
container-element.desktop-anim-close {
	transition: opacity 0.2s ease-in, transform 0.2s ease-in;
	opacity: 0 !important;
	transform: scale(0.5) !important;
	transform-origin: center center;
	pointer-events: none;
}
container-element.desktop-anim-restore {
	animation: desktop-window-restore 0.22s ease-out;
}
@keyframes desktop-window-restore {
	from { opacity: 0; transform: translateY(24px) scale(0.85); }
	to { opacity: 1; transform: translateY(0) scale(1); }
}

/* 简洁布局：隐藏 $menu 快捷菜单入口、脚本名分隔符与提示区域 */
container-element.simple-layout .extra-menu-bar { display: none !important; }
container-element.simple-layout script-panel-element > .separator { display: none !important; }
container-element.simple-layout script-panel-element > .notes { display: none !important; }
`;

export type ModalAttrs = Pick<
	ModalElement,
	| 'content'
	| 'onConfirm'
	| 'onCancel'
	| 'onClose'
	| 'cancelButtonText'
	| 'confirmButtonText'
	| 'placeholder'
	| 'width'
	| 'cancelButton'
	| 'confirmButton'
	| 'inputDefaultValue'
	| 'profile'
	| 'modalInputType'
	| 'modalStyle'
> & {
	/** 点击遮罩层是否可以关闭弹窗，默认 true */
	maskCloseable?: boolean;
	/** 弹窗标题 */
	title?: ModalElement['title'];
	/** 伴随系统通知一起弹出 */
	notification?: boolean;
	notificationOptions?: {
		/** 是否为重要通知 */
		important?: boolean;
		/** 消息显示时间（秒） */
		duration?: number;
	};
	footer?: HTMLDivElement;
	/** 持续时间，单位秒 */
	duration?: number;
};

export type MessageAttrs = string | Pick<MessageElement, 'duration' | 'onClose' | 'content' | 'closeable'>;

/**
 * Script唯一识别码，通过 namespace 或者 projectName-name 来进行判断
 */
export type ScriptIdentify = { namespace?: string; projectName?: string; name?: string } | Script;

export type VisualType = 'normal' | 'minimize' | 'hidden';

export type CustomWindowRenderConfig = {
	render: {
		/**
		 * 窗口标题，支持文本、HTML 字符串或自定义元素
		 */
		title: string | HTMLElement;
		/**
		 * 默认面板名
		 */
		defaultPanelName: string;
		/**
		 * 窗口样式
		 */
		styles: string[];
		/**
		 * 窗口显示连点（次数）
		 */
		switchPoint: number;
		/**
		 * 窗口显示快捷键
		 */
		switchKey: string;
		/**
		 * 字体大小
		 */
		fontsize: number;
		/**
		 * 仿桌面软件布局：第一行标题栏（标题 + 窗口控制按钮），第二行菜单（脚本下拉框），$menu 快捷菜单仍在第三行
		 */
		desktopLayout?: boolean;
		/**
		 * 简洁布局：隐藏 $menu 快捷菜单入口、脚本面板的脚本名分隔符与提示区域
		 */
		simpleLayout?: boolean;
		/**
		 * 边缘吸附：窗口最小化并靠近屏幕左右边缘时，收缩为吸附图标（点击图标还原窗口）
		 */
		edgeMinimize?: boolean;
		/**
		 * 吸附图标内容（HTML 字符串或元素），未提供时使用默认圆点图标
		 */
		edgeIcon?: string | HTMLElement;
		/**
		 * 吸附图标下方显示的版本号小字
		 */
		edgeIconVersion?: string;
	};
	store: {
		getVisual(): VisualType;
		setVisual(value: VisualType): void;
		setPosition: (x: number, y: number) => void;
		getPosition: () => { x: number; y: number };
		getRenderURLs: () => string[] | Promise<string[]>;
		setRenderURLs: (urls: string[]) => void | Promise<void>;
		getCurrentPanelName: () => string | Promise<string>;
		setCurrentPanelName: (name: string) => void | Promise<void>;
	};
};

export class CustomWindow {
	projects: Project[];
	config: CustomWindowRenderConfig;
	inputStoreProvider: StoreProvider;
	/** 外部面板元素 */
	wrapper: HTMLDivElement;
	/** ShadowRoot 根元素 */
	root: ShadowRoot;
	/** 内部容器元素 */
	container: ContainerElement;

	/** 消息内容元素 */
	messageContainer = h('div', { className: 'message-container' });
	/** 菜单栏（可拖动区域），持久化元素以便绑定 tooltip 与拖动，重渲染时仅替换其子元素 */
	menuBar = h('div', {
		className: 'header-menu-bar',
		title: '菜单栏-可拖动区域',
		style: { display: 'flex', width: '100%' }
	});

	/** 额外的菜单栏 */
	extraMenuBar = h('div', { className: 'extra-menu-bar' });
	/** 桌面布局标题栏（可拖动区域），持久化元素以便绑定 tooltip 与拖动，重渲染时仅替换其子元素 */
	titleBar = h('div', {
		className: 'desktop-title-bar',
		title: '标题栏-可拖动区域',
		style: { display: 'flex', width: '100%' }
	});

	/** 边缘吸附：程序化吸附进行中（防止位置回调重入） */
	private edgeSnapping = false;
	/** 边缘吸附：头部拖动进行中（用于拖放高亮区域显示） */
	private edgeHeaderDragging = false;
	/** 边缘吸附：拖放高亮区域元素 */
	private edgeDropZone?: HTMLElement;

	/** 默认值 */
	defaults = {
		/** 当前页面存在默认页面 */
		urls: (urls: string[]) => (urls && urls.length ? urls : [location.href]),
		/** 默认面板名 */
		panelName: (name: string) => name || this.config.render.defaultPanelName || ''
	};

	constructor(projects: Project[], inputStoreProvider: StoreProvider, config: CustomWindowRenderConfig) {
		this.projects = projects;
		this.inputStoreProvider = inputStoreProvider;
		this.config = config;

		/** 兼容低版本浏览器 */
		handleLowLevelBrowser();

		/** 加载自定义元素 */
		$.loadCustomElements(definedCustomElements as { new (): any }[]);

		this.wrapper = h('div');

		// 挂载全局元素
		// 禁止修改下面赋值顺序，防止平台篡改 attachShadow 导致无法使用 Shadow DOM 模式的窗口
		// =====================================================
		$elements.tooltipContainer = h('div', { className: 'tooltip-container' });
		$elements.wrapper = this.wrapper;

		this.root = this.wrapper.attachShadow({ mode: 'closed' });
		$elements.root = this.root;
		// =====================================================

		/** 根元素 */
		this.container = h('container-element');
		this.root.append(this.container);

		const styles = config.render.styles.map((s: string) => h('style', s));
		// 创建样式元素
		this.container.append(...styles, this.messageContainer);
		// 布局功能样式（仿桌面软件布局/简洁布局），库内置，追加在使用方样式之后
		this.container.append(h('style', windowLayoutStyle));
		// 应用初始布局类名
		this.container.classList.toggle('desktop-layout', !!config.render.desktopLayout);
		this.container.classList.toggle('desktop-mac-layout', !!config.render.desktopLayout && isMacPlatform());
		this.container.classList.toggle('simple-layout', !!config.render.simpleLayout);

		// 视口顶部固定气泡被移除时（定时关闭/手动关闭），重新布局剩余气泡的堆叠位置
		new MutationObserver(() => this.layoutViewportTopMessages()).observe(this.messageContainer, { childList: true });

		/** 处理面板位置 */
		const handlePosition = () => {
			const pos = config.store.getPosition();

			if (pos.x > document.documentElement.clientWidth || pos.x < 0) {
				config.store.setPosition(10, 10);
			}

			if (pos.y > document.documentElement.clientHeight || pos.y < 0) {
				config.store.setPosition(10, 10);
			}

			this.container.style.left = pos.x + 'px';
			this.container.style.top = pos.y + 'px';
			const positionHandler = () => {
				config.store.setPosition(this.container.offsetLeft, this.container.offsetTop);
				// 拖动结束后进行边缘吸附判定
				this.updateEdgeMode();
			};

			// 仅菜单栏区域可拖动
			enableElementDraggable(this.menuBar, this.container, positionHandler);
			enableElementTouchDraggable(this.menuBar, this.container, positionHandler);
			// 桌面布局标题栏同样可拖动
			enableElementDraggable(this.titleBar, this.container, positionHandler);
			enableElementTouchDraggable(this.titleBar, this.container, positionHandler);
		};

		/** 处理面板可视状态 */
		const handleVisible = () => {
			// 捕获阶段监听：平台页面常对 click 调用 stopPropagation，冒泡阶段监听会收不到事件导致连点失效
			window.addEventListener(
				'click',
				(e) => {
					// 点击窗口自身不触发位置重置（composedPath 可穿透 Shadow DOM）
					if (e.composedPath().includes(this.wrapper)) {
						return;
					}
					// 连点 N 次（默认三次）重置位置
					if (e.detail === Math.max(config.render.switchPoint, 3)) {
						this.container.style.top = e.y + 'px';
						this.container.style.left = e.x + 'px';
						config.store.setPosition(e.x, e.y);
						this.setVisual('normal');
					}
				},
				{ capture: true }
			);
		};

		/** 初始化跨域模态框系统 */
		const initCorsModalSystem = () => {
			// 添加 modals 监听队列
			cors.on('modal', async (args) => {
				const [type, _attrs] = args || [];

				return new Promise((resolve, reject) => {
					const attrs = _attrs as ModalAttrs;
					attrs.onCancel = () => resolve('');
					attrs.onConfirm = resolve;
					attrs.onClose = resolve;
					modal(type, attrs);
				});
			});
		};
		/** 初始化跨域消息框系统 */
		const initCorsMessageSystem = () => {
			// 添加 modals 监听队列
			cors.on('message', async (args) => {
				const [type, attrs] = args || [];
				console.log('message', type, attrs);
				this.message(type, attrs);
			});
		};

		// 监听快捷键
		const switchVisual = () => {
			this.setVisual(config.store.getVisual() === 'hidden' ? 'normal' : 'hidden');
		};
		window.addEventListener(
			'keydown',
			(e) => {
				if (e.ctrlKey && e.key === config.render.switchKey) {
					e.stopPropagation();
					e.preventDefault();

					switchVisual();
				}
			},
			{ capture: true }
		);
		// 接收来自 iframe 的快捷键切换请求（iframe 内按键无法被顶层监听捕获，由 start.ts 转发）
		cors.on('switch-visual', () => {
			switchVisual();
		});

		// 首先处理窗口状态，防止下方的IO速度过慢可能导致窗口闪烁
		handleVisible();
		// 初始化面板可视状态
		this.setVisual(config.store.getVisual());

		(async () => {
			const urls = await config.store.getRenderURLs();
			const currentPanelName = await config.store.getCurrentPanelName();

			await this.rerender(this.defaults.urls(urls), this.defaults.panelName(currentPanelName));
		})();

		// 初始化跨域模态框系统
		initCorsModalSystem();
		// 初始化跨域消息框系统
		initCorsMessageSystem();
		// 处理面板位置
		handlePosition();
		// 初始化字体大小
		this.setFontSize(config.render.fontsize);
		// 初始化边缘吸附（图标元素与拖拽/拖放区监听，初始判定在挂载后进行）
		if (config.render.edgeMinimize) {
			this.initEdgeMinimize();
		}
	}

	private async rerender(urls: string[], currentPanelName: string) {
		this.initHeader(urls, currentPanelName);
		await this.renderBody(currentPanelName);
	}

	private initHeader(urls: string[], currentPanelName: string) {
		/** 版本  */
		const title = this.config.render.title;
		const profile = h('div', { className: 'profile', title: '菜单栏（可拖动区域）' }, (el) => {
			// 支持 HTMLElement 或 文本/HTML 字符串
			if (title instanceof HTMLElement) {
				el.append(title);
			} else {
				el.innerHTML = title || '无标题';
			}
		});

		const scriptDropdowns: DropdownElement[] = [];

		for (const project of this.projects) {
			const dropdown = h('dropdown-element');

			let selected = false;

			const options: HTMLDivElement[] = [];

			// 如果整个工程下面有一个需要显示的脚本，那此工程就添加到头部
			const scripts = $.getMatchedScripts([project], urls).filter((s) => !s.hideInPanel);

			if (scripts.length) {
				for (const key in project.scripts) {
					if (Object.prototype.hasOwnProperty.call(project.scripts, key)) {
						const script = project.scripts[key];
						// 只显示需要显示的面板
						if (!script.hideInPanel) {
							const optionSelected = isCurrentPanel(project.name, script, currentPanelName);
							const option = h('div', { className: 'dropdown-option' }, script.name);

							// 仅简洁布局下提示区域被隐藏时，才将 notes 内容挂载到菜单项 tooltip，防止提示丢失
							if (this.config.render.simpleLayout) {
								const notes = String(script.cfg?.notes ?? script.configs?.notes?.defaultValue ?? '');
								if (notes.trim()) {
									option.title = notesToText(notes);
									$ui.tooltip(option, 'bottom-left');
								}
							}

							if (optionSelected) {
								option.classList.add('active');
							}

							if (selected !== true && optionSelected) {
								selected = true;
							}

							option.onclick = async () => {
								await this.config.store.setCurrentPanelName(project.name + '-' + script.name);
								// $store.setTab($const.TAB_CURRENT_PANEL_NAME, project.name + '-' + script.name);
							};

							options.push(option);
						}
					}
				}

				if (selected) {
					dropdown.classList.add('active');
				}

				dropdown.triggerElement = h('div', { className: 'dropdown-trigger-element' }, project.name);
				dropdown.content.append(...options);

				scriptDropdowns.push(dropdown);
			}
		}

		/** 窗口是否最小化 */
		const isMinimize = () => this.config.store.getVisual() === 'minimize';

		this.container.header.replaceChildren();

		if (this.config.render.desktopLayout) {
			// 仿桌面软件布局：第一行标题栏（标题 + 窗口控制按钮），第二行菜单（脚本下拉框），第三行为 $menu 快捷菜单（渲染逻辑不变）
			this.container.header.visualSwitcher = undefined;
			this.buildDesktopTitleBar(profile);
			this.menuBar.replaceChildren(...scriptDropdowns);
			this.container.header.append(
				h('div', { style: { width: '100%' } }, [
					this.titleBar,
					this.menuBar,
					h('div', { style: { display: 'flex', width: '100%' } }, [this.extraMenuBar])
				])
			);
		} else {
			/** 窗口状态切换按钮 */
			const visualSwitcher = $ui.tooltip(
				h('div', {
					className: 'switch ',
					title: isMinimize() ? '点击展开窗口' : '点击最小化窗口',
					innerHTML: isMinimize() ? expandSvg : minimizeSvg,
					onclick: () => {
						this.setVisual(isMinimize() ? 'normal' : 'minimize');
						visualSwitcher.title = isMinimize() ? '点击展开窗口' : '点击最小化窗口';
						visualSwitcher.innerHTML = isMinimize() ? expandSvg : minimizeSvg;
					}
				})
			);
			this.container.header.visualSwitcher = visualSwitcher;

			// menuBar 为持久元素，仅替换其子元素，保留 tooltip 与拖动绑定
			this.menuBar.replaceChildren(profile, ...scriptDropdowns, this.container.header.visualSwitcher || '');
			this.container.header.append(
				h('div', { style: { width: '100%' } }, [
					this.menuBar,
					h('div', { style: { display: 'flex', width: '100%' } }, [this.extraMenuBar])
				])
			);
		}
	}

	/** 最小化前位置（用于从屏幕左边缘还原窗口时恢复） */
	private preMinimizePosition?: { x: number; y: number };

	/**
	 * 构建桌面布局标题栏（第一行）：标题 + 窗口控制按钮（traffic light）。
	 * win 平台为 win11 风格（右侧矩形按钮），mac 平台为 macOS 风格（左侧圆形红绿灯）。
	 */
	private buildDesktopTitleBar(profile: HTMLElement) {
		const isMac = isMacPlatform();
		const isMinimize = () => this.config.store.getVisual() === 'minimize';

		/** 最小化/还原按钮（最小化并移动至屏幕最左侧，贴合吸附图标形态） */
		const minimizeBtn = h('div', { className: 'traffic-light tl-minimize' });
		const updateMinimizeBtn = () => {
			minimizeBtn.title = isMinimize() ? '还原' : '最小化';
			minimizeBtn.innerHTML = isMac
				? '<span class="tl-symbol">–</span>'
				: `<span class="tl-icon">${tlMinimizeSvg}</span>`;
		};
		updateMinimizeBtn();
		minimizeBtn.onclick = () => {
			if (isMinimize()) {
				this.restoreFromMinimize();
			} else {
				this.requestMinimizeToEdge('desktop-anim-minimize', 220);
			}
			updateMinimizeBtn();
		};

		/** 最大化按钮（无实际操作，仅模拟桌面布局控件） */
		const maximizeBtn = h('div', { className: 'traffic-light tl-maximize', title: '最大化' });
		maximizeBtn.innerHTML = isMac
			? '<span class="tl-symbol">+</span>'
			: `<span class="tl-icon">${tlMaximizeSvg}</span>`;

		/** 关闭按钮（同最小化：最小化并移动至屏幕最左侧，播放 渐隐 + 原地缩小 的动画） */
		const closeBtn = h('div', { className: 'traffic-light tl-close', title: '关闭' });
		closeBtn.innerHTML = isMac ? '<span class="tl-symbol">✕</span>' : `<span class="tl-icon">${tlCloseSvg}</span>`;
		closeBtn.onclick = () => this.requestMinimizeToEdge('desktop-anim-close', 200);

		const trafficLights = h(
			'div',
			{ className: 'traffic-lights' },
			// mac 顺序：关闭、最小化、最大化（左侧）；win11 顺序：最小化、最大化、关闭（右侧）
			isMac ? [closeBtn, minimizeBtn, maximizeBtn] : [minimizeBtn, maximizeBtn, closeBtn]
		);

		this.titleBar.replaceChildren(...(isMac ? [trafficLights, profile] : [profile, trafficLights]));
	}

	/**
	 * 桌面布局：最小化并移动至屏幕最左侧（最小化/关闭按钮共用）。
	 * 最小化状态下窗口进入吸附图标形态，可点击图标或最小化按钮还原。
	 */
	private requestMinimizeToEdge(animClass: string, duration: number) {
		this.container.classList.add(animClass);
		setTimeout(() => {
			this.container.classList.remove(animClass);
			this.minimizeToEdge('left');
		}, duration);
	}

	/**
	 * 还原窗口：恢复最小化前位置（无记录时收拢进视口），可选播放恢复动画。
	 * 桌面布局最小化按钮与吸附图标点击共用。
	 */
	private restoreFromMinimize(animate = true) {
		const pos = this.preMinimizePosition;
		if (pos) {
			this.config.store.setPosition(pos.x, pos.y);
			this.container.style.left = pos.x + 'px';
			this.container.style.top = pos.y + 'px';
			this.preMinimizePosition = undefined;
		}
		this.setVisual('normal');
		if (!pos) {
			// 展开为正常尺寸后（下一帧待样式生效），校正位置保证面板完整显示在屏幕内
			requestAnimationFrame(() => this.ensurePanelInViewport());
		}
		if (animate) {
			this.container.classList.add('desktop-anim-restore');
			setTimeout(() => this.container.classList.remove('desktop-anim-restore'), 240);
		}
	}

	/** 切换边缘吸附（窗口最小化并靠近屏幕边缘时显示吸附图标） */
	setEdgeMinimize(enabled: boolean) {
		this.config.render.edgeMinimize = enabled;
		if (enabled) {
			if (!this.container.querySelector(':scope > .edge-minimize-icon')) {
				this.initEdgeMinimize();
			}
			this.updateEdgeMode();
		} else {
			this.container.classList.remove('edge-minimize', 'edge-left', 'edge-right');
			this.hideEdgeDropZone();
		}
	}

	/**
	 * 最小化窗口并吸附到屏幕边缘（进入图标吸附模式）。
	 * @param side 吸附边，默认取面板中心较近的一侧
	 */
	minimizeToEdge(side?: 'left' | 'right') {
		if (!this.config.render.edgeMinimize) {
			return this.minimize();
		}
		// 记录最小化前位置，还原时恢复
		this.preMinimizePosition = this.config.store.getPosition();
		const clientWidth = document.documentElement.clientWidth;
		const targetSide =
			side ??
			(this.container.offsetLeft + this.container.offsetWidth / 2 <= clientWidth / 2 ? 'left' : 'right');
		const snappedX = targetSide === 'left' ? 0 : clientWidth - EDGE_ICON_SIZE;
		const y = this.container.offsetTop;
		this.setVisual('minimize');
		// 加图标类与吸附在同一次调用内完成，避免分步时序导致"吸附了但不变图标"
		this.container.classList.add('edge-minimize');
		this.container.classList.remove('edge-left', 'edge-right');
		this.container.classList.add(`edge-${targetSide}`);
		// 吸附后头部被隐藏，悬停其上的 tooltip 气泡不会触发 mouseleave 而残留显示，强制隐藏
		$ui.hideTooltip();
		this.config.store.setPosition(snappedX, y);
		this.container.style.left = snappedX + 'px';
		this.container.style.top = y + 'px';
	}

	/**
	 * 边缘吸附判定：窗口为 minimize 状态且面板中心点位于视口左右吸附范围内时，
	 * 进入图标吸附模式（隐藏头部、仅显示图标）；否则退出图标模式，恢复普通最小化头部。
	 */
	updateEdgeMode() {
		// 未连接文档时布局尺寸不可用，跳过判定（初始判定在挂载后进行）
		if (!this.config.render.edgeMinimize || this.edgeSnapping || !this.container.isConnected) {
			return;
		}
		const container = this.container;
		const clientWidth = document.documentElement.clientWidth;
		// 以面板中心点判定：避免宽面板仅边缘擦过吸附区就触发吸附
		const centerX = container.offsetLeft + container.offsetWidth / 2;
		const side =
			this.config.store.getVisual() !== 'minimize'
				? undefined
				: centerX <= EDGE_WIDTH
				? 'left'
				: centerX >= clientWidth - EDGE_WIDTH
				? 'right'
				: undefined;

		if (side) {
			const snappedX = side === 'left' ? 0 : clientWidth - EDGE_ICON_SIZE;
			container.classList.add('edge-minimize');
			container.classList.remove('edge-left', 'edge-right');
			container.classList.add(`edge-${side}`);
			// 吸附后头部被隐藏，悬停其上的 tooltip 气泡不会触发 mouseleave 而残留显示，强制隐藏
			$ui.hideTooltip();
			if (container.offsetLeft !== snappedX) {
				// 吸附到边缘并持久化位置（刷新后重新判定可自动恢复），附带过渡动画
				this.edgeSnapping = true;
				container.classList.add('edge-snapping');
				this.config.store.setPosition(snappedX, container.offsetTop);
				container.style.left = snappedX + 'px';
				setTimeout(() => {
					container.classList.remove('edge-snapping');
					this.edgeSnapping = false;
				}, EDGE_SNAP_ANIMATION_MS);
			}
		} else {
			container.classList.remove('edge-minimize', 'edge-left', 'edge-right');
		}
	}

	/** 初始化边缘吸附：挂载图标元素、图标拖拽、拖放高亮区域与视口缩放监听 */
	private initEdgeMinimize() {
		const icon = this.config.render.edgeIcon;
		const edgeIcon = $ui.tooltip(
			h(
				'div',
				{ className: 'edge-minimize-icon', title: '点击展开窗口，或沿边缘拖动' },
				(el) => {
					if (icon instanceof HTMLElement) {
						el.append(icon);
					} else if (icon) {
						el.innerHTML = icon;
					} else {
						el.append(h('span', { className: 'edge-minimize-dot' }));
					}
				}
			)
		);
		// 图标下方显示版本号小字，便于从截图中识别当前版本
		if (this.config.render.edgeIconVersion) {
			edgeIcon.append(h('span', { className: 'edge-minimize-version' }, `v${this.config.render.edgeIconVersion}`));
		}
		this.container.append(edgeIcon);
		this.enableEdgeIconDraggable(edgeIcon);

		// 拖放高亮区域：头部拖动进入吸附区域时显示，松手隐藏并直接判定一次
		this.container.header.addEventListener('pointerdown', () => {
			this.edgeHeaderDragging = true;
		});
		document.addEventListener('pointermove', (e) => {
			if (this.edgeHeaderDragging) {
				this.updateEdgeDropZone(e.clientX);
			}
		});
		document.addEventListener('pointerup', () => {
			if (this.edgeHeaderDragging) {
				this.edgeHeaderDragging = false;
				this.hideEdgeDropZone();
				// 不依赖配置监听时序，松手直接判定
				this.updateEdgeMode();
			}
		});
		document.addEventListener('pointercancel', () => {
			this.edgeHeaderDragging = false;
			this.hideEdgeDropZone();
		});
		// 视口缩放时右侧吸附需重新对齐
		window.addEventListener('resize', () => this.updateEdgeMode());
	}

	/** 创建（或返回已创建的）拖放高亮区域元素 */
	private ensureEdgeDropZone(): HTMLElement {
		if (!this.edgeDropZone) {
			this.edgeDropZone = h('div', { className: 'edge-drop-zone' }, [
				h('span', { className: 'edge-drop-zone-tip' }, '松手自动吸附')
			]);
			this.root.append(this.edgeDropZone);
		}
		return this.edgeDropZone;
	}

	/** 根据指针位置显示/隐藏拖放高亮区域（仅边缘吸附开启、minimize 状态且指针处于吸附区域时显示） */
	private updateEdgeDropZone(clientX: number) {
		// 边缘吸附关闭时不显示拖放高亮区域
		if (!this.config.render.edgeMinimize) {
			this.hideEdgeDropZone();
			return;
		}
		const zone = this.ensureEdgeDropZone();
		const clientWidth = document.documentElement.clientWidth;
		const side =
			this.config.store.getVisual() !== 'minimize'
				? undefined
				: clientX <= EDGE_WIDTH
				? 'left'
				: clientX >= clientWidth - EDGE_WIDTH
				? 'right'
				: undefined;
		zone.classList.toggle('show', !!side);
		zone.classList.toggle('zone-left', side === 'left');
		zone.classList.toggle('zone-right', side === 'right');
	}

	private hideEdgeDropZone() {
		this.edgeDropZone?.classList.remove('show', 'zone-left', 'zone-right');
	}

	/**
	 * 图标拖拽：
	 * - 垂直拖动：沿吸附边缘上下移动
	 * - 向内拖出吸附区域：退出图标模式，跟随指针自由移动（松手后若在区域外则保持普通最小化）
	 * - 无位移点击：还原窗口
	 */
	private enableEdgeIconDraggable(icon: HTMLElement) {
		icon.addEventListener('pointerdown', (e) => {
			e.preventDefault();
			e.stopPropagation();
			const startX = e.clientX;
			const startY = e.clientY;
			const startTop = this.container.offsetTop;
			const side: 'left' | 'right' = this.container.classList.contains('edge-right') ? 'right' : 'left';
			let dragging = false;
			let exited = false;

			const onMove = (ev: PointerEvent) => {
				if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 6) {
					dragging = true;
				}
				if (!dragging) {
					return;
				}
				const clientWidth = document.documentElement.clientWidth;
				// 向内越过吸附范围 + 图标宽度的阈值时退出图标模式
				const outOfZone =
					side === 'left'
						? ev.clientX > EDGE_WIDTH + EDGE_ICON_SIZE
						: ev.clientX < clientWidth - EDGE_WIDTH - EDGE_ICON_SIZE;
				if (outOfZone && !exited) {
					exited = true;
					this.container.classList.remove('edge-minimize', 'edge-left', 'edge-right');
				}
				if (exited) {
					this.container.style.left = ev.clientX - EDGE_ICON_SIZE / 2 + 'px';
				}
				this.container.style.top = Math.max(startTop + (ev.clientY - startY), 10) + 'px';
			};
			const onUp = () => {
				document.removeEventListener('pointermove', onMove);
				document.removeEventListener('pointerup', onUp);
				if (dragging) {
					// 持久化位置并重新判定（拖回吸附区域则重新吸附）
					this.config.store.setPosition(this.container.offsetLeft, this.container.offsetTop);
					this.updateEdgeMode();
				} else {
					this.restoreFromMinimize(false);
				}
			};
			document.addEventListener('pointermove', onMove);
			document.addEventListener('pointerup', onUp);
		});
	}

	/**
	 * 展开后校正面板位置：将面板完整收拢到视口内。
	 * 吸附点位于屏幕边缘（如右侧 x=视口宽-64），直接展开会导致面板超出屏幕、只剩小部分区域可拖动。
	 */
	private ensurePanelInViewport() {
		const clientWidth = document.documentElement.clientWidth;
		const clientHeight = document.documentElement.clientHeight;
		// top 与原生拖拽的下限保持一致（>= 10）
		const maxX = Math.max(clientWidth - this.container.offsetWidth, 0);
		const maxY = Math.max(clientHeight - this.container.offsetHeight, 10);
		const x = Math.min(Math.max(this.container.offsetLeft, 0), maxX);
		const y = Math.min(Math.max(this.container.offsetTop, 10), maxY);
		if (x !== this.container.offsetLeft || y !== this.container.offsetTop) {
			this.config.store.setPosition(x, y);
			this.container.style.left = x + 'px';
			this.container.style.top = y + 'px';
		}
	}

	private async renderBody(currentPanelName: string) {
		for (const project of this.projects) {
			for (const key in project.scripts) {
				if (Object.prototype.hasOwnProperty.call(project.scripts, key)) {
					const script = project.scripts[key];

					if (isCurrentPanel(project.name, script, currentPanelName)) {
						// 生成脚本面板（配置读写走 cfg 代理缓存，避免每次重建都触发 GM_getValue）
						const panel = $ui.scriptPanel(script, $.createPanelStoreAdapter(script, this.inputStoreProvider));
						script.projectName = project.name;
						script.panel = panel;
						script.header = this.container.header;
						$elements.currentScriptPanel = panel;

						this.container.body.replaceChildren(panel);

						// 执行重新渲染钩子
						script.onrender?.({ panel: panel, header: this.container.header });
						script.emit('render', { panel: panel, header: this.container.header });
					}
				}
			}
		}
	}

	setFontSize(fontsize: number) {
		// 仿桌面软件布局使用桌面端常用字体渲染，默认布局保持等宽字体
		const family = this.config.render.desktopLayout
			? `'Segoe UI', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif`
			: `Menlo, Monaco, Consolas, 'Courier New', monospace`;
		this.container.style.font = `${fontsize}px ${family}`;
	}

	setVisual(value: VisualType) {
		// 仅切换可视状态类名，保留布局类名（desktop-layout/simple-layout 等）
		this.container.classList.remove('minimize', 'hidden', 'normal');
		// 最小化
		if (value === 'minimize') {
			this.container.classList.add('minimize');
		}
		// 关闭
		else if (value === 'hidden') {
			this.container.classList.add('hidden');
		}
		// 展开
		else {
			this.container.classList.add('normal');
		}
		this.config.store.setVisual(value);
		// 可视状态变化后进行边缘吸附判定（minimize 且位于边缘时进入图标模式，否则退出）
		this.updateEdgeMode();
	}

	/** 切换仿桌面软件布局（立即重渲染头部） */
	setDesktopLayout(enabled: boolean) {
		this.config.render.desktopLayout = enabled;
		this.container.classList.toggle('desktop-layout', enabled);
		this.container.classList.toggle('desktop-mac-layout', enabled && isMacPlatform());
		// 桌面布局使用桌面常用字体渲染
		this.setFontSize(this.config.render.fontsize);
		this.refreshPanel();
	}

	/** 切换简洁布局（隐藏 $menu 快捷菜单、脚本名分隔符与提示区域，菜单项 notes tooltip 随之增删） */
	setSimpleLayout(enabled: boolean) {
		this.config.render.simpleLayout = enabled;
		this.container.classList.toggle('simple-layout', enabled);
		this.refreshPanel();
	}

	async changeRenderURLs(urls: string[]) {
		const currentPanelName = await this.config.store.getCurrentPanelName();
		await this.rerender(this.defaults.urls(urls), this.defaults.panelName(currentPanelName));
	}

	async changePanel(currentPanelName: string) {
		// 更新面板名缓存，供 menu() 等方法复用
		this.currentPanelNameCache = currentPanelName;
		const urls = (await this.config.store.getRenderURLs()) || [location.href];
		await this.rerender(this.defaults.urls(urls), this.defaults.panelName(currentPanelName));
	}

	/** 当前面板名缓存（避免每个菜单按钮创建都执行一次 getTab），由 changePanel 维护更新 */
	private currentPanelNameCache?: string;
	private currentPanelNamePromise?: Promise<string>;

	/** 获取当前面板名（带缓存，仅首次读取存储） */
	private getCurrentPanelNameCached(): Promise<string> {
		if (this.currentPanelNamePromise === undefined) {
			this.currentPanelNamePromise = Promise.resolve(this.config.store.getCurrentPanelName()).then((name) => {
				this.currentPanelNameCache = name;
				return name;
			});
		}
		return this.currentPanelNamePromise;
	}

	/**
	 * 刷新菜单栏与面板渲染（脚本页显隐状态变化后调用）。
	 * 如果当前显示的脚本已被隐藏，则自动切换到第一个可见的脚本面板。
	 */
	async refreshPanel() {
		const urls = this.defaults.urls((await this.config.store.getRenderURLs()) || [location.href]);
		let currentPanelName = this.defaults.panelName(await this.config.store.getCurrentPanelName());
		// 当前面板脚本已被隐藏时，切换到第一个可见的脚本
		const visibleScripts = $.getMatchedScripts(this.projects, urls).filter((s) => !s.hideInPanel);
		const isCurrentVisible = visibleScripts.some((s) => isCurrentPanel(s.projectName, s, currentPanelName));
		if (!isCurrentVisible && visibleScripts.length > 0) {
			currentPanelName = visibleScripts[0].fullName();
		}
		await this.rerender(urls, currentPanelName);
	}

	/**
	 * 将当前的脚本置顶
	 * @param script 脚本
	 */
	async pin(script: ScriptIdentify) {
		if (script.projectName) {
			await this.config.store.setCurrentPanelName(`${script.projectName}-${script.name}`);
		} else if (script.namespace) {
			await this.config.store.setCurrentPanelName(script.namespace);
		} else {
			console.warn('[ERROR]', `${script.name} 无法置顶， projectName 与 namespace 都为 undefined`);
		}
	}
	/**
	 * 最小化窗口
	 */
	minimize() {
		this.setVisual('minimize');
	}

	normal() {
		this.setVisual('normal');
	}

	hidden() {
		this.setVisual('hidden');
	}

	/**
	 * 消息推送
	 */
	message(type: MessageElement['type'], attrs: MessageAttrs) {
		if (typeof attrs === 'string') {
			attrs = { content: attrs };
		}
		const message = h('message-element', { type, ...attrs });
		this.messageContainer.append(message);
		// 气泡自适应显示：检测气泡是否完整处于窗口可视区域内，
		// 不可视或部分被遮挡时（如面板吸附在屏幕边缘），固定显示在屏幕正上方
		requestAnimationFrame(() => {
			const rect = message.getBoundingClientRect();
			const outOfViewport =
				rect.left < 0 || rect.top < 0 || rect.right > window.innerWidth || rect.bottom > window.innerHeight;
			if (outOfViewport) {
				message.classList.add('message-viewport-top');
				this.layoutViewportTopMessages();
			}
		});
		return message;
	}

	/**
	 * 视口顶部固定气泡的堆叠布局：
	 * 按创建顺序自上而下累加高度，避免多个 message-viewport-top 气泡重叠在一起
	 */
	private layoutViewportTopMessages() {
		/** 顶部起始位置（px） */
		let top = 12;
		/** 气泡之间的间隙（px） */
		const gap = 8;
		const messages = $qsa(this.messageContainer, 'message-element.message-viewport-top');
		for (const el of messages) {
			el.style.top = top + 'px';
			top += el.offsetHeight + gap;
		}
	}

	/**
	 * 注册额外菜单栏
	 * @param label	名称
	 * @param config 设置
	 */
	async menu(label: string, config: { scriptPanelLink?: ScriptIdentify }) {
		this.extraMenuBar.style.display = 'flex';

		const btn = h('button', label);
		btn.addEventListener('click', () => {
			if (config.scriptPanelLink) {
				// 置顶脚本页面
				this.pin(config.scriptPanelLink)
					.then(() => {
						// 最大化窗口
						this.normal();
					})
					.catch(console.error);
			}
		});
		if (config.scriptPanelLink) {
			const full_name =
				(config.scriptPanelLink.projectName ? config.scriptPanelLink.projectName + ' -> ' : '') +
				config.scriptPanelLink.name;
			btn.title = '快捷跳转：' + full_name;
			btn.setAttribute(
				'data-name',
				(config.scriptPanelLink.projectName + '-' + config.scriptPanelLink.name).replace(/\s/g, '_')
			);
			btn.classList.add('script-panel-link');
		}
		this.extraMenuBar.append($ui.tooltip(btn));

		const name = await this.getCurrentPanelNameCached();
		if (config.scriptPanelLink) {
			if (isCurrentPanel(config.scriptPanelLink.projectName, config.scriptPanelLink, name)) {
				// 排除其他
				$qsa(this.extraMenuBar, '.script-panel-link').forEach((el) => el.classList.remove('active'));

				btn.classList.add('active');
			}
		}
		return btn;
	}

	/**
	 * 随机挂载到指定的父元素
	 * @param parent 挂载的父元素
	 */
	mount(parent: Element | HTMLElement | Document) {
		// 随机位置插入操作面板到页面
		parent.children[$.random(0, parent.children.length - 1)].after(this.wrapper);
		// 挂载连接文档后进行初始边缘吸附判定（覆盖刷新后已持久化的吸附状态）
		requestAnimationFrame(() => this.updateEdgeMode());
	}
}

/** 判断这个脚本是否为当前显示页面 */
function isCurrentPanel(projectName: string | undefined, script: ScriptIdentify, currentPanelName: string) {
	return projectName + '-' + script.name === currentPanelName || script.namespace === currentPanelName;
}

/** 是否为 macOS 平台（桌面布局使用 mac 风格红绿灯） */
function isMacPlatform() {
	const platform: string = (navigator as any).userAgentData?.platform || navigator.platform || '';
	return /mac/i.test(platform);
}

/** 将脚本 notes HTML 转换为 tooltip 纯文本（li 按行拼接，其余取文本内容） */
function notesToText(notesHtml: string): string {
	const div = h('div');
	div.innerHTML = notesHtml;
	const items = div.querySelectorAll('li');
	if (items.length) {
		return Array.from(items)
			.map((li) => li.textContent || '')
			.filter((t) => t.trim())
			.join('\n');
	}
	return (div.textContent || '').trim();
}

/** 兼容低版本浏览器 */
function handleLowLevelBrowser() {
	if (typeof Element.prototype.replaceChildren === 'undefined') {
		Element.prototype.replaceChildren = function (...nodes: (string | Node)[]) {
			this.innerHTML = '';
			for (const node of nodes) {
				this.append(node);
			}
		};
	}
}

/**
 * 创建一个模态框代替原生的 alert, confirm, prompt
 * 如果已经调用了 start 函数那么则会挂载到自定义窗口中，否则可以挂载到全局元素中（可以修改 $elements.root 实现自定义挂载位置），或者 document.body 上
 */
export function modal(
	type: ModalElement['type'],
	attrs: ModalAttrs,
	parent: HTMLElement | Document | ShadowRoot = $win?.container || $elements.root || document.body
) {
	const {
		maskCloseable = true,
		onConfirm,
		onCancel,
		onClose,
		notification: notify,
		notificationOptions,
		duration,
		..._attrs
	} = attrs;

	if (notify) {
		$gm.notification(
			typeof _attrs.content === 'string' ? _attrs.content : _attrs.content.textContent || '',
			notificationOptions
		);
	}

	const wrapper = h('div', { className: 'modal-wrapper' }, (wrapper) => {
		const modal = h('modal-element', {
			async onConfirm(val) {
				const isClose: any = await onConfirm?.apply(modal, [val]);
				if (isClose !== false) {
					wrapper.remove();
				}

				return isClose;
			},
			onCancel() {
				onCancel?.apply(modal);
				wrapper.remove();
			},
			onClose(val) {
				onClose?.apply(modal, [val]);
				wrapper.remove();
			},
			type,
			..._attrs
		});
		wrapper.append(modal);

		modal.addEventListener('click', (e) => {
			e.stopPropagation();
		});
		if (maskCloseable) {
			/** 点击遮罩层关闭模态框 */
			wrapper.addEventListener('click', () => {
				onClose?.apply(modal);
				wrapper.remove();
			});
		}
	});

	if (duration) {
		setTimeout(() => {
			wrapper.remove();
		}, duration * 1000);
	}

	parent.append(wrapper);

	return wrapper;
}
