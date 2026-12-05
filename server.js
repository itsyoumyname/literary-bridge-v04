'use strict';
/*
 * 文桥 Literary Bridge · v0.4 本地服务（薄壳）
 * 分析逻辑全部在 lib/core.js；本文件只负责：读 .env、托管 public/index.html、
 * 提供 /api/health 与 /api/analyze 两个接口。
 * 运行：node server.js（需 Node 18+）  访问：http://127.0.0.1:3000
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const core = require('./lib/core.js');

if (typeof fetch !== 'function') {
  console.error('[错误] 检测不到内置 fetch，需要 Node 18 或更高版本。');
  console.error('请到 https://nodejs.org 安装 LTS 版本后重试。');
  process.exit(1);
}

/* .env 读取（仅本地需要；云端用平台环境变量） */
function loadDotEnv(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim() || line.trim().startsWith('#')) continue;
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (process.env[m[1]] === undefined || process.env[m[1]] === '') process.env[m[1]] = v;
    }
  } catch (e) { /* 无 .env 时静默跳过 */ }
}
loadDotEnv(path.join(__dirname, '.env'));

let HTML;
try {
  HTML = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
} catch (e) {
  console.error('[错误] 找不到 public/index.html。请确认项目结构：');
  console.error('  literary-bridge/');
  console.error('  ├─ server.js');
  console.error('  ├─ lib/core.js');
  console.error('  └─ public/index.html');
  process.exit(1);
}

const cfg = core.loadConfig(process.env);
const limiter = core.createRateLimiter(cfg);
const provider = cfg.live ? core.createProvider(cfg) : null;
const runtime = { limiter: limiter, provider: provider, inflight: 0 };

function sendJSON(res, status, payload, retryAfter) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (retryAfter) headers['Retry-After'] = String(retryAfter);
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

const server = http.createServer(async function (req, res) {
  const u = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && (u === '/' || u === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
    return;
  }

  if (req.method === 'GET' && u === '/api/health') {
    sendJSON(res, 200, { mode: cfg.live ? 'live' : 'demo' });
    return;
  }

  if (req.method === 'GET' && u === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'POST' && u === '/api/analyze') {
    const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
    let raw = '';
    let oversize = false;
    req.on('data', function (c) {
      if (oversize) return; /* 排空但不累积 */
      raw += c;
      if (raw.length > cfg.bodyLimit) { oversize = true; raw = ''; }
    });
    req.on('end', async function () {
      if (oversize) return sendJSON(res, 413, { mode: 'error', code: 'PAYLOAD_TOO_LARGE' });
      let body = {};
      try { body = JSON.parse(raw || '{}'); }
      catch (e) { return sendJSON(res, 400, { mode: 'error', code: 'BAD_REQUEST' }); }
      const r = await core.handleAnalyze(cfg, runtime, ip, body);
      sendJSON(res, r.status, r.payload, r.retryAfter);
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.on('error', function (err) {
  if (err && err.code === 'EADDRINUSE') {
    console.error('[错误] 端口 ' + cfg.port + ' 被占用。关掉占用它的程序，或换端口启动：');
    console.error('  Windows:  set "PORT=3001" && node server.js');
  } else {
    console.error('[错误] 服务启动失败：', err && err.message);
  }
  process.exit(1);
});

server.listen(cfg.port, cfg.host, function () {
  const line = '────────────────────────────────────';
  console.log(line);
  console.log('  文桥 Literary Bridge · v0.4');
  console.log('  已启动：http://127.0.0.1:' + cfg.port);
  console.log('  模式：' + (cfg.live ? '实时 AI（provider: ' + provider.name + '）' : '示例模式（未配置 AI Key）'));
  console.log('  请求保护：每 ' + Math.round(cfg.rateWindowMs / 1000) + ' 秒最多 ' + cfg.rateMax + ' 次/IP · 实时并发上限 ' + cfg.maxConcurrent);
  console.log('  停止：在本窗口按 Ctrl+C');
  console.log(line);
});
