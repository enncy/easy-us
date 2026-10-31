/**
 * 构建存储系统测试用户脚本：
 * 拼接  test/store-test.meta.js（油猴元数据头）
 *     + dist/index.min.js（最新库产物，内联）
 *     + test/store-test.body.js（测试代码）
 * 生成  test/store-test.user.js（自包含，可直接安装到 Tampermonkey）
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const metaPath = path.join(root, 'test', 'store-test.meta.js');
const libPath = path.join(root, 'dist', 'index.min.js');
const stylePath = path.join(root, 'assets', 'css', 'style.css');
const bodyPath = path.join(root, 'test', 'store-test.body.js');
const outPath = path.join(root, 'test', 'store-test.user.js');

for (const p of [metaPath, libPath, stylePath, bodyPath]) {
	if (!fs.existsSync(p)) {
		console.error(`[build:test] 缺少文件: ${p}`);
		process.exit(1);
	}
}

const meta = fs.readFileSync(metaPath, 'utf8').replace(/\s+$/, '');
const lib = fs.readFileSync(libPath, 'utf8').replace(/\s+$/, '');
const body = fs.readFileSync(bodyPath, 'utf8').replace(/^\s+/, '').replace(/\s+$/, '');

/** 框架全局样式，注入为字符串变量供 body 中 renderConfig.styles 引用（JSON.stringify 保证转义安全） */
const style = fs.readFileSync(stylePath, 'utf8');
const stylePrelude = `/** 框架全局样式（构建时从 assets/css/style.css 注入） */\nvar __EUS_STYLE__ = ${JSON.stringify(style)};`;

const out = [meta, lib, stylePrelude, body].join('\n\n') + '\n';
fs.writeFileSync(outPath, out);

console.log(`[build:test] ${path.relative(root, outPath)} 已生成（${(out.length / 1024).toFixed(1)} KB，内联最新 dist/index.min.js）`);
