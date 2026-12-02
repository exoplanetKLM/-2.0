/**
 * 单文件免安装版打包器 —— 把整个 2.0 游戏压成一个可以直接双击打开的 HTML。
 *
 * 为什么要自己做打包：
 *   · 浏览器不允许 file:// 页面加载 ES 模块，所以不能直接双击 public/index.html；
 *   · 2.0 坚持零运行时依赖、零素材文件，不想为了发一个游戏让朋友先装 Node；
 *   · Three.js、全部业务模块、CSS 都是本地文件，完全可以静态内联。
 *
 * 做法：
 *   1. 从 public/js/main.js 出发解析 import 依赖图；
 *   2. 按拓扑顺序把每个 ES 模块包进一个独立作用域的 IIFE，
 *      import/export 改写成普通变量（three.module.js 的 re-export 也兼容）；
 *   3. 把 CSS、打包后的 JS 内联进 index.html，去掉 file:// 拦截看门狗；
 *   4. 输出单文件 HTML、玩法说明，以及方便转发的 zip。
 *
 * 产物：
 *   dist/燕双鹰2.0-单机版.html
 *   dist/玩法说明.txt
 *   dist/燕双鹰2.0-免安装版.zip
 *
 * 用法：npm run build
 * 零依赖：只用 Node 内置模块。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const ENTRY = 'public/js/main.js';
const THREE_ENTRY = 'public/vendor/three.module.js';

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const abs = (p) => path.join(ROOT, p);
const read = (p) => fs.readFileSync(abs(p), 'utf8');

/* ────────────────────────── 1. 解析依赖图 ────────────────────────── */

const IMPORT_RE =
  /^[ \t]*import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"];?[ \t]*$/gm;
// 同时兼容 `export { A, B };` 与 `export { A, B } from './three.core.js';`
const EXPORT_BLOCK_RE =
  /^export\s*\{([^}]*)\}(?:\s*from\s*['"][^'"]+['"])?\s*;?[ \t]*$/gm;
const EXPORT_DECL_RE =
  /^export\s+(?=(?:async\s+)?(?:const|let|var|function|class)\s+[A-Za-z0-9_$]+)/gm;
const EXPORT_DECL_NAME_RE =
  /^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z0-9_$]+)/gm;

const modules = new Map();

function resolveSpec(spec, importer) {
  if (spec === 'three') return THREE_ENTRY;
  if (spec.startsWith('./') || spec.startsWith('../')) {
    return path.posix.normalize(path.posix.join(path.posix.dirname(importer), spec));
  }
  throw new Error(`不支持的模块路径「${spec}」（来自 ${importer}）`);
}

function parseImportClause(clause, importer) {
  const c = clause.trim();
  const ns = c.match(/^\*\s+as\s+([A-Za-z0-9_$]+)$/);
  if (ns) return { kind: 'ns', name: ns[1] };

  const named = c.match(/^\{([\s\S]*)\}$/);
  if (named) {
    const pairs = named[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const m = s.match(/^([A-Za-z0-9_$]+)(?:\s+as\s+([A-Za-z0-9_$]+))?$/);
        if (!m) throw new Error(`无法解析 import 片段「${s}」（来自 ${importer}）`);
        return m[2] ? `${m[1]}: ${m[2]}` : m[1];
      });
    return { kind: 'named', pairs };
  }

  const def = c.match(/^([A-Za-z0-9_$]+)$/);
  if (def) return { kind: 'default', name: def[1] };

  throw new Error(`无法解析 import「${c}」（来自 ${importer}）`);
}

function parseExportBlock(inner, importer) {
  return inner
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = s.match(/^([A-Za-z0-9_$]+)(?:\s+as\s+([A-Za-z0-9_$]+))?$/);
      if (!m) throw new Error(`无法解析 export 片段「${s}」（来自 ${importer}）`);
      return { local: m[1], exported: m[2] || m[1] };
    });
}

function loadModule(key) {
  if (modules.has(key)) return modules.get(key);
  const source = read(key);
  const imports = [];
  const deps = [];

  source.replace(IMPORT_RE, (full, clause) => {
    const spec = full.match(/from\s+['"]([^'"]+)['"]/)[1];
    const dep = resolveSpec(spec, key);
    imports.push({ clause: clause.trim(), dep });
    deps.push(dep);
    return full;
  });

  const blockExports = [];
  source.replace(EXPORT_BLOCK_RE, (full, inner) => {
    blockExports.push(...parseExportBlock(inner, key));
    return full;
  });

  const declExports = [];
  source.replace(EXPORT_DECL_NAME_RE, (full, name) => {
    declExports.push({ local: name, exported: name });
    return full;
  });

  const mod = {
    key,
    source,
    imports,
    deps: [...new Set(deps)],
    exports: [...blockExports, ...declExports],
    blockExports,
    declExports,
  };
  modules.set(key, mod);
  for (const dep of mod.deps) loadModule(dep);
  return mod;
}

/** 从入口出发做后序 DFS；无环模块图的顺序就是可靠的求值顺序 */
function topoSort(entry) {
  const state = new Map(); // 1=访问中 2=完成
  const order = [];
  const visit = (key) => {
    const st = state.get(key);
    if (st === 1) throw new Error(`检测到循环依赖：${key}`);
    if (st === 2) return;
    state.set(key, 1);
    for (const dep of loadModule(key).deps) visit(dep);
    state.set(key, 2);
    order.push(key);
  };
  visit(entry);
  return order;
}

/* ────────────────────────── 2. 生成单文件 JS ────────────────────────── */

function bindingFor(importDecl, depVar, importer) {
  const c = parseImportClause(importDecl.clause, importer);
  if (c.kind === 'ns') return `const ${c.name} = ${depVar};`;
  if (c.kind === 'default') return `const ${c.name} = ${depVar}.default;`;
  if (!c.pairs.length) return '';
  return `const { ${c.pairs.join(', ')} } = ${depVar};`;
}

function buildBundle() {
  loadModule(ENTRY);
  const order = topoSort(ENTRY);
  const varByKey = new Map(order.map((key, i) => [key, `__ysy_mod_${i}`]));
  const pieces = [];

  pieces.push('/* 燕双鹰 2.0 · 单文件免安装版 —— 由 tools/build-standalone.js 生成，请勿手改 */');
  pieces.push('(function () {');
  pieces.push("'use strict';");

  for (const key of order) {
    const mod = modules.get(key);
    const varName = varByKey.get(key);
    const isThreeCore = key === 'public/vendor/three.core.js';
    const isThreeModule = key === THREE_ENTRY;

    let body = mod.source;

    // 去掉 export { ... }（three.core / three.module 用的是语句块导出）
    body = body.replace(EXPORT_BLOCK_RE, '');

    // 去掉 export 关键字；导出的名字最后统一放进 return 对象
    body = body.replace(EXPORT_DECL_RE, '');

    // import → const 解构 / 命名空间别名
    body = body.replace(IMPORT_RE, (full, clause) => {
      const spec = full.match(/from\s+['"]([^'"]+)['"]/)[1];
      const depKey = resolveSpec(spec, key);
      const depVar = varByKey.get(depKey);
      if (!depVar) throw new Error(`依赖没有排序：${depKey}（来自 ${key}）`);
      return bindingFor({ clause }, depVar, key);
    });

    if (/^\s*import\s/m.test(body)) {
      throw new Error(`模块 ${key} 仍残留 import 语句`);
    }
    if (/^\s*export\s/m.test(body)) {
      throw new Error(`模块 ${key} 仍残留 export 语句`);
    }

    pieces.push(`/* ── module: ${key} ── */`);
    pieces.push(`const ${varName} = (function () {`);

    // 单独一行起，避免源文件末尾的行注释吞掉 return
    pieces.push(body.endsWith('\n') ? body : body + '\n');

    if (isThreeModule) {
      const coreVar = varByKey.get('public/vendor/three.core.js');
      pieces.push(`const __ysy_exports = Object.assign({}, ${coreVar});`);
      for (const { local, exported } of mod.exports) {
        pieces.push(
          `if (typeof ${local} !== 'undefined') __ysy_exports[${JSON.stringify(exported)}] = ${local};`
        );
      }
      pieces.push('return __ysy_exports;');
    } else if (isThreeCore) {
      pieces.push('return {');
      for (const { local, exported } of mod.exports) {
        pieces.push(exported === local ? `  ${local},` : `  ${JSON.stringify(exported)}: ${local},`);
      }
      pieces.push('};');
    } else {
      pieces.push('return {');
      for (const { local, exported } of mod.exports) {
        pieces.push(exported === local ? `  ${local},` : `  ${JSON.stringify(exported)}: ${local},`);
      }
      pieces.push('};');
    }

    pieces.push('})();');
  }

  pieces.push('})();');
  return { code: pieces.join('\n'), order };
}

/* ────────────────────────── 3. 生成 HTML ────────────────────────── */

function buildHtml(bundle) {
  let html = read('public/index.html');
  const css = read('public/css/style.css');

  if (!html.includes('href="/css/style.css"')) {
    throw new Error('index.html 里找不到 CSS 引用，打包器需要更新');
  }
  // 注意：内联内容里可能出现 $'、$& 等序列，必须用函数形式替换，
  // 否则 String.replace 会把它们当成替换模式，导致脚本被截断。
  html = html.replace(
    '<link rel="stylesheet" href="/css/style.css">',
    () => `<style>\n${css}\n</style>`
  );

  // 原看门狗会在 file:// 下直接把页面替换成警告；单文件版要允许双击打开，
  // 只保留“4 秒后仍未启动就显示错误面板”的兜底。
  const watchdogStart = html.indexOf('<!-- 看门狗');
  if (watchdogStart < 0) throw new Error('index.html 里找不到看门狗注释');
  const watchdogEnd = html.indexOf('</script>', watchdogStart);
  if (watchdogEnd < 0) throw new Error('index.html 里找不到看门狗脚本结尾');
  const replacement = `<!-- 启动看门狗：单文件版允许 file:// 直接打开 -->
<script>
(function () {
  window.__ysy2Booted = false;
  setTimeout(function () {
    if (window.__ysy2Booted) return;
    var el = document.getElementById('bootError');
    if (el) el.style.display = 'block';
  }, 4000);
})();
</script>`;
  html =
    html.slice(0, watchdogStart) +
    replacement +
    html.slice(watchdogEnd + '</script>'.length);

  // 去掉 importmap 和模块入口，注入打包后的普通脚本
  if (!html.includes('<script type="importmap">')) {
    throw new Error('index.html 里找不到 importmap');
  }
  html = html.replace(/<script type="importmap">[\s\S]*?<\/script>\s*/, '');

  const moduleTag = '<script type="module" src="/js/main.js"></script>';
  if (!html.includes(moduleTag)) {
    throw new Error('index.html 里找不到模块入口');
  }
  // 字符串里出现 </script> 会提前关闭内联脚本；转义后 JS 语义不变。
  // 用函数形式替换：bundle 里大量 $' / $& 不能被当成 String.replace 的替换模式。
  const safeBundle = bundle.replace(/<\/script/gi, '<\\/script');
  html = html.replace(moduleTag, () => `<script>\n${safeBundle}\n</script>`);

  html = html.replace(
    '<title>燕双鹰 2.0 · 3D 球笼对决</title>',
    '<title>燕双鹰 2.0 · 3D 球笼对决（单机免安装版）</title>'
  );

  return html;
}

/* ────────────────────────── 4. 玩法说明 + zip ────────────────────────── */

function playerGuide() {
  return [
    '燕双鹰 2.0 · 单机免安装版',
    '==============================',
    '',
    '【怎么玩】',
    '1. 如果收到的是压缩包，先完整解压到任意文件夹（不要在压缩包里直接双击）。',
    '2. 双击「燕双鹰2.0-单机版.html」。',
    '   如果没有用浏览器打开：右键 → 打开方式 → Microsoft Edge 或 Google Chrome。',
    '3. 在游戏主菜单选好角色、难度和瞄准方式，点「开始对战」。',
    '4. 用鼠标左键点一下游戏画面锁定鼠标；按 Esc 暂停并释放鼠标。',
    '',
    '【操作】',
    '  移动：W A S D        视角：鼠标左右（上下不控制视角）',
    '  开火：鼠标左键 / J   护盾：鼠标右键 / K',
    '  切换锁定目标：Tab（仅自动锁定模式）',
    '  暂停 / 释放鼠标：Esc      静音：M 或右下角 ♪',
    '',
    '【电脑要求】',
    '· Windows / macOS / Linux 都可以，只要浏览器支持 WebGL2。',
    '· 推荐最新版 Edge、Chrome 或 Firefox。',
    '· 不需要安装 Node.js，不需要联网，不需要启动服务器。',
    '· 远程桌面、虚拟机或很老的集成显卡可能不支持 WebGL2。',
    '',
    '【关于这个版本】',
    '所有代码、Three.js 和样式都打包进了这一个 HTML，游戏内容与 2.0 服务器版一致：',
    '单机 1v2、球壳边界、3D 燕子/老鹰、自由锁定默认、三档 AI。',
    '不要用记事本修改 .html；改名可以，但请把 HTML 和本说明一起发送。',
    '',
    '【如果打开时被系统拦截】',
    'Windows 可能给下载的文件加“来自 Internet”的标记：',
    '右键 HTML → 属性 → 勾选“解除锁定” → 确定，然后再双击打开。',
    '',
    '祝你对局愉快！',
    '',
  ].join('\r\n');
}

/* 极简 ZIP（deflate，UTF-8 文件名），避免为了发一个文件再装压缩依赖 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const time =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day =
    ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time: time & 0xffff, date: day & 0xffff };
}

function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dt = dosDateTime(now);

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(dt.time, 10);
    local.writeUInt16LE(dt.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, name, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(dt.time, 12);
    cd.writeUInt16LE(dt.date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30); // extra
    cd.writeUInt16LE(0, 32); // comment
    cd.writeUInt16LE(0, 34); // disk
    cd.writeUInt16LE(0, 36); // internal attrs
    cd.writeUInt32LE(0, 38); // external attrs
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);

    offset += local.length + name.length + compressed.length;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, centralBuf, end]);
}

/* ────────────────────────── 5. 主流程 ────────────────────────── */

const { code: bundle, order } = buildBundle();
const html = buildHtml(bundle);
const guide = playerGuide();
const guideName = '玩法说明.txt';
const htmlName = '燕双鹰2.0-单机版.html';
const zipName = '燕双鹰2.0-免安装版.zip';

fs.mkdirSync(DIST, { recursive: true });
fs.writeFileSync(path.join(DIST, htmlName), html, 'utf8');
fs.writeFileSync(path.join(DIST, guideName), guide, 'utf8');
fs.writeFileSync(
  path.join(DIST, zipName),
  makeZip([
    { name: htmlName, data: html },
    { name: guideName, data: guide },
  ])
);

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log('✓ 单文件免安装版打包完成');
console.log(`  模块：${order.length} 个（含 Three.js）`);
console.log(`  JS bundle：${kb(Buffer.byteLength(bundle))}`);
console.log(`  ${rel(path.join(DIST, htmlName))}  ${kb(Buffer.byteLength(html))}`);
console.log(`  ${rel(path.join(DIST, guideName))}  ${kb(Buffer.byteLength(guide))}`);
console.log(`  ${rel(path.join(DIST, zipName))}  ${kb(fs.statSync(path.join(DIST, zipName)).size)}`);
console.log('  发给别人：发送 zip，或直接发送那个 HTML 文件。');
