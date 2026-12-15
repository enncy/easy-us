# 边缘吸附最小化功能迁移方案（ocsjs → easy-us）

## 背景

ocsjs 的"侧边栏吸附 + 小图标"功能（`packages/scripts/src/utils/edge-minimize.ts` + `custom.less` L686-790）属于通用窗口操作能力，应由 easy-us 库提供 API。当前 ocsjs 实现通过 `RenderScript.onConfigChange('visual'/'x')` 存储监听联动，存在异步时序问题（需 `snapping` 锁防重入），且 easy-us 桌面样式的最小化按钮需要用"面板半探出屏外"（x = -width/2）来凑 ocsjs 的中心点判定。

## 功能解构（ocsjs 现状）

| 组成 | 位置 |
|------|------|
| 吸附判定 `updateEdgeMode()`：visual==='minimize' 且面板中心点在视口左右 100px 内 → 加 `edge-minimize`/`edge-left|right` 类并吸附归位（64px 图标位，带 250ms 过渡） | edge-minimize.ts L32-72 |
| 图标元素 `.edge-minimize-icon`（logo + 版本号）：点击还原、沿边垂直拖拽、向内拖出退出图标模式 | L124-210 |
| 拖放高亮区 `.edge-drop-zone`（拖动面板进入吸附区时提示"松手自动吸附"） | L74-105 + custom.less L745-779 |
| 监听：`onConfigChange('visual'/'x')`、window resize、header 拖动 pointerdown/up | L214-240 |
| 展开位置校正 `ensurePanelInViewport()`（从边缘还原后收拢进视口） | L111-122 |
| 样式：`.edge-minimize`（64px、隐藏 header）、单侧圆角、`.edge-snapping` 过渡 | custom.less L686-743 |
| 调用方：`CommonProject.scripts.edgeMinimize`（onactive 初始化）、`$render.moveToEdge()` ×5（background.ts L1133、icourse.ts L159/388、zhs.ts L223/430） | - |

## 迁移设计（easy-us 侧）

### API

- `createRenderScript({ defaultEdgeMinimize?: boolean })`：配置区「窗口样式」新增 `edgeMinimize`（边缘吸附）开关，默认开启
- `renderConfig.edgeIcon?: string | HTMLElement`：吸附图标内容（logo SVG），`renderConfig.edgeIconVersion?: string` 版本号小字；未提供时使用默认圆点图标
- `RenderScript.methods.minimizeToEdge(side?: 'left' | 'right')`：最小化并吸附到指定边缘（默认取当前面板中心较近的一侧）

### 实现（`src/interfaces/custom-window.ts` 内置）

- 新增私有方法 `updateEdgeMode()` / `initEdgeMinimize()`，逻辑等价于 ocsjs 版本，但数据源改为 `CustomWindow` 内部状态（`config.store.getVisual()`、`container.offsetLeft/offsetWidth`）
- 判定触发点（替代存储监听，消除时序问题与 `snapping` 锁）：
  - `setVisual()` / `setPosition()` 内部末尾调用
  - 拖动结束回调（`enableElementDraggable` 的 `positionHandler`）
  - window resize
- 桌面样式最小化按钮改为直接调用 `minimizeToEdge('left')`，移除 `x = -offsetWidth/2` 的凑判定逻辑
- 类名保持不变：`edge-minimize`、`edge-left/right`、`edge-snapping`、`edge-drop-zone`、`edge-minimize-icon`、`edge-minimize-version`

### 样式

- custom.less L686-790 迁入 `assets/less/style.less`；高亮区颜色 `rgba(43,103,255,*)` 改用 `@primary` 变量的 `fade()` 形式（两者色值一致）
- 图标默认样式保持 64px、隐藏 header-element、单侧圆角、`.edge-snapping` 过渡

## ocsjs 侧清理（迁移后）

1. 删除 `packages/scripts/src/utils/edge-minimize.ts`
2. 删除 `CommonProject.scripts.edgeMinimize`（common.ts L1868-1879）
3. `$render.moveToEdge()` 5 处调用替换为 `RenderScript.methods.minimizeToEdge()`；`$render`（utils/render.ts）若只剩该方法则一并删除
4. custom.less L686-790 已迁移段落删除
5. `renderConfig` 传入 `edgeIcon: logoSvg`、`edgeIconVersion: $gm.getInfos()?.script?.version`
6. `$render.moveToEdge(x=80, y=100)` 的原语义（minimize + setPosition(80,100)，面板宽 ≤200 时中心点 ≤100 命中吸附）由 `minimizeToEdge()` 直接语义化替代

## 风险与注意

- `ensurePanelInViewport`（从边缘还原后位置校正）需一并迁移，否则还原后面板可能贴边不可拖
- ocsjs 判定依赖"刷新后持久化的 edge 状态自动恢复"（initEdgeMinimize 末尾的 `updateEdgeMode()`），迁移后由 `CustomWindow` 构造末尾初始判定覆盖
- 桌面样式标题栏在吸附图标态会被隐藏，还原入口是图标点击（点击 → `normal()`），与桌面样式最小化按钮的还原逻辑不冲突
