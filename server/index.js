/**
 * 燕双鹰 2.0 的静态文件服务器 —— 零依赖，只用 Node 自带的 http。
 *
 * 2.0 是纯单机游戏，没有 WebSocket、没有房间、没有服务器权威模拟。
 * 起服务器只有一个原因：浏览器不允许 file:// 加载 ES 模块。
 *
 * 默认端口 3100（1.0 用 3000，两个版本可以同时开）。
 * 换端口：PORT=3101 npm start
 */

import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PUBLIC = path.join(ROOT, 'public');
const SHARED = path.join(ROOT, 'shared');
const PORT = Number(process.env.PORT) || 3100;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const ROUTES = [
  { prefix: '/shared/', root: SHARED },
  { prefix: '/js/', root: path.join(PUBLIC, 'js') },
  { prefix: '/css/', root: path.join(PUBLIC, 'css') },
  { prefix: '/vendor/', root: path.join(PUBLIC, 'vendor') },
];

/** 白名单路由 + ../ 穿越防护 */
function resolveSafePath(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const url = decoded.replace(/\\/g, '/');

  for (const route of ROUTES) {
    if (!url.startsWith(route.prefix)) continue;
    const rest = url.slice(route.prefix.length);
    const rootResolved = path.resolve(route.root);
    const resolved = path.resolve(rootResolved, rest);
    if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
      return null;
    }
    return resolved;
  }
  return null;
}

function sendText(res, code, text) {
  res.writeHead(code, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(res, 405, '只支持 GET');
      return;
    }

    const urlPath = (req.url || '/').split('?')[0].split('#')[0];

    if (urlPath === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    let file = null;
    if (urlPath === '/' || urlPath === '/index.html') {
      file = path.join(PUBLIC, 'index.html');
    } else {
      file = resolveSafePath(urlPath);
    }

    if (!file) {
      sendText(res, 404, `404 找不到这个文件：${urlPath}`);
      return;
    }

    const info = await stat(file).catch(() => null);
    if (!info || !info.isFile()) {
      sendText(res, 404, `404 找不到这个文件：${urlPath}`);
      return;
    }

    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': info.size,
      // 开发期必须 no-store：否则改了 shared/sim.js 浏览器还在跑旧缓存
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(file).pipe(res);
  } catch (err) {
    console.error('[server] 处理请求出错：', err);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('500 服务器内部错误');
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  端口 ${PORT} 已被占用。`);
    console.error(`  换一个端口：PORT=${PORT + 1} npm start\n`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

server.listen(PORT, () => {
  console.log('\n  燕双鹰 2.0 —— 3D 球笼对决\n');
  console.log(`  本机访问：   http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) {
        console.log(`  同一局域网： http://${info.address}:${PORT}`);
      }
    }
  }
  console.log('\n  按 Ctrl+C 停止服务器。\n');
});
