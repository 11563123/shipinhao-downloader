import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  loadConfig, saveConfig, defaultDownloadDir, pushHistory, loadHistory, removeHistory,
  DATA_DIR, PROFILE_DIR,
} from './lib/config.mjs';
import { getFeedInfo, extractFeed } from './lib/feed.mjs';
import { getUserId, parseShareUrl, tokenAndEid, resolveFromLongLink, ResolveError } from './lib/yuanbao.mjs';
import { downloadAndDecrypt } from './lib/download.mjs';
import {
  findBrowser, getFreePort, readCookies, ensureBrowser, openChromeApp,
  closeTargetByUrl, focusOrOpenApp,
} from './lib/cdp.mjs';
import { sanitizeFilename, timestampSuffix, extractUrls } from './lib/util.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const FIXED_PORT = 17899;
const YUANBAO_URL = 'https://yuanbao.tencent.com/';

const cfg = loadConfig();
let cdpPort = cfg.cdpPort || 17898;
let loginPending = false;
let loginTimer = null;
let browserPath = findBrowser();

const resolveCache = new Map(); // link -> {at, info}
const jobs = new Map();

function logLine(msg) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(
      path.join(DATA_DIR, 'app.log'),
      `[${new Date().toISOString()}] ${msg}\n`,
    );
  } catch { /* ignore */ }
}

function openInDefaultBrowser(url) {
  try {
    spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* ignore */ }
}

process.on('uncaughtException', (e) => logLine('uncaught: ' + (e?.stack || e)));
process.on('unhandledRejection', (e) => logLine('unhandled: ' + (e?.stack || e)));

// ---------------------------------------------------------------- helpers

function hasLoginCookie(cookies) {
  return Array.isArray(cookies) &&
    cookies.some((c) => (c.name === 'hy_token' || c.name === 'hy_user') && c.value);
}

function tencentCookies(cookies) {
  return (cookies || []).filter((c) => {
    const d = c.domain || '';
    return /(^|\.)tencent\.com$/.test(d) || /yuanbao/.test(d) || /(^|\.)qq\.com$/.test(d);
  });
}

function extractShortUri(input) {
  try {
    const u = new URL(input);
    const m = u.pathname.match(/\/sph\/([A-Za-z0-9_-]+)/);
    if (m) return m[1];
    const id = u.searchParams.get('id');
    if (id) return id;
    const shortUri = u.searchParams.get('shortUri');
    if (shortUri) return shortUri;
  } catch { /* ignore */ }
  const m = String(input).match(/\/sph\/([A-Za-z0-9_-]+)/);
  return m ? m[1] : '';
}

function normalizeInput(raw) {
  const urls = extractUrls(raw);
  return urls.length ? urls[0] : String(raw || '').trim();
}

function isDirectMedia(url) {
  return /^https?:\/\/finder\.video\.qq\.com\//i.test(url) ||
    /^https?:\/\/[^/]*(mpvideo\.qpic\.cn|vd\.qq\.com)/i.test(url);
}

async function refreshCookies() {
  try {
    const fresh = await readCookies(cdpPort);
    const keep = tencentCookies(fresh);
    if (keep.length) {
      cfg.cookies = keep;
      saveConfig(cfg);
    }
    return keep;
  } catch {
    return cfg.cookies || [];
  }
}

function startLoginWatcher() {
  if (loginTimer) return;
  loginPending = true;
  const deadline = Date.now() + 5 * 60 * 1000;
  loginTimer = setInterval(async () => {
    try {
      const cookies = await refreshCookies();
      if (hasLoginCookie(cookies)) {
        loginPending = false;
        cfg.lastLoginAt = Date.now();
        cfg.lastError = null;
        saveConfig(cfg);
        clearInterval(loginTimer);
        loginTimer = null;
        // 关掉登录窗口
        setTimeout(() => closeTargetByUrl(cdpPort, 'yuanbao.tencent.com'), 1200);
        return;
      }
    } catch { /* keep waiting */ }
    if (Date.now() > deadline) {
      loginPending = false;
      clearInterval(loginTimer);
      loginTimer = null;
    }
  }, 2000);
}

// ---------------------------------------------------------------- resolve

async function resolveLink(rawInput) {
  const input = normalizeInput(rawInput);
  if (!input) throw new ResolveError('EMPTY', 'input', '请先粘贴视频号链接');

  if (isDirectMedia(input)) {
    return {
      videoUrl: input, decodeKey: '', quality: 'direct', cover: '', desc: '',
      nickname: '', duration: 0, hasVideo: true, source: 'direct', stats: {},
    };
  }

  const cached = resolveCache.get(`${input}|${cfg.preferHevc ? 'hevc' : 'avc'}`);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.info;

  if (!/^https?:\/\//.test(input)) {
    throw new ResolveError('BAD_LINK', 'input', '这看起来不是链接，请粘贴视频号分享链接');
  }

  const shortUri = extractShortUri(input);
  const longLink = resolveFromLongLink(input);

  let meta = null;
  let video = null;

  // 1) 免登录：短链只能拿到标题 / 封面 / 作者
  if (shortUri) {
    try {
      const feed = await getFeedInfo({ shortUri });
      meta = extractFeed(feed, { preferHevc: cfg.preferHevc });
      if (meta.hasVideo) video = meta;
    } catch { /* not fatal */ }
  }

  // 2) 长链自带 token + eid：直接查详情
  if (!video && longLink) {
    const feed = await getFeedInfo({ token: longLink.token, eid: longLink.eid });
    const info = extractFeed(feed, { preferHevc: cfg.preferHevc });
    if (info.hasVideo) video = info;
    meta = meta || info;
  }

  // 3) 元宝解析
  if (!video) {
    const cookies = cfg.cookies || [];
    if (!hasLoginCookie(cookies)) {
      if (meta) {
        const err = new ResolveError('LOGIN_REQUIRED', 'auth', '拿到标题和封面了，但下载视频需要先登录一次（点右上角「登录」）');
        err.partial = meta;
        throw err;
      }
      throw new ResolveError('LOGIN_REQUIRED', 'auth', '需要先登录一次（点右上角「登录」扫码）');
    }
    const userId = await getUserId(cookies);
    const parsed = await parseShareUrl(input, cookies, userId);
    const { token, eid } = tokenAndEid(parsed);
    if (!token || !eid) {
      throw new ResolveError('TOKEN_MISSING', 'parse', '元宝没有返回 token / eid，无法继续查询视频');
    }
    const feed = await getFeedInfo({ token, eid });
    const info = extractFeed(feed, { preferHevc: cfg.preferHevc });
    if (!info.hasVideo) {
      throw new ResolveError('NO_STREAM', 'stream', '已查到详情，但没有可下载的视频流（可能是图文内容或权限受限）');
    }
    video = { ...info, source: 'yuanbao' };
    meta = video;
  }

  const info = { ...(meta || {}), ...video, source: video?.source || 'preview' };
  resolveCache.set(`${input}|${cfg.preferHevc ? 'hevc' : 'avc'}`, { at: Date.now(), info });
  return info;
}

// ---------------------------------------------------------------- download

function uniquePath(dir, baseName) {
  const ext = '.mp4';
  let full = path.join(dir, `${baseName}${ext}`);
  let i = 2;
  while (fs.existsSync(full)) {
    full = path.join(dir, `${baseName} (${i})${ext}`);
    i++;
  }
  return full;
}

function buildBaseName(info) {
  const parts = [];
  if (info.nickname) parts.push(info.nickname);
  if (info.desc) parts.push(info.desc.slice(0, 48));
  if (!parts.length) parts.push('视频号视频');
  const base = sanitizeFilename(parts.join('-'), 90);
  return `${base}_${timestampSuffix()}`;
}

async function startDownload(link, explicitInfo) {
  const jobId = Math.random().toString(36).slice(2, 10);
  const job = {
    id: jobId,
    status: 'resolving',
    percent: 0,
    downloaded: 0,
    total: 0,
    speed: 0,
    eta: '',
    message: '正在解析链接…',
    info: null,
    file: '',
    error: '',
    startedAt: Date.now(),
  };
  jobs.set(jobId, job);

  (async () => {
    try {
      const info = explicitInfo?.videoUrl ? explicitInfo : await resolveLink(link);
      job.info = {
        nickname: info.nickname, desc: info.desc, cover: info.cover,
        duration: info.duration, quality: info.quality, decodeKey: info.decodeKey,
        source: info.source,
      };
      if (!info.videoUrl) throw new Error('没有拿到可下载的视频地址');
      job.status = 'downloading';
      job.message = '正在下载…';

      const baseName = buildBaseName(info);
      const destPath = uniquePath(cfg.saveDir, baseName);
      const referer = 'https://channels.weixin.qq.com/';

      const result = await downloadAndDecrypt({
        url: info.videoUrl,
        destPath,
        decodeKey: info.decodeKey,
        referer,
        onProgress: (p) => {
          job.downloaded = p.downloaded;
          job.total = p.total;
          job.percent = p.total > 0 ? p.percent : 0;
          job.speed = p.speed || 0;
          job.eta = p.eta || '';
          broadcast(jobId, { type: 'progress', ...snapshot(job) });
        },
      });

      job.status = 'done';
      job.percent = 100;
      job.file = destPath;
      job.message = '下载完成';
      job.result = result;

      pushHistory({
        id: jobId,
        file: destPath,
        name: path.basename(destPath),
        size: result.bytes,
        nickname: info.nickname || '',
        desc: info.desc || '',
        cover: info.cover || '',
        link,
        at: Date.now(),
        decrypted: result.decryptApplied,
        isMp4: result.isMp4,
      });
      broadcast(jobId, { type: 'done', ...snapshot(job) });
    } catch (e) {
      job.status = 'error';
      job.error = e.message || String(e);
      job.message = job.error;
      job.code = e.code || '';
      if (e.partial) job.partial = e.partial;
      broadcast(jobId, { type: 'error', ...snapshot(job) });
    }
  })();

  return job;
}

function snapshot(job) {
  return {
    id: job.id,
    status: job.status,
    percent: job.percent,
    downloaded: job.downloaded,
    total: job.total,
    speed: job.speed,
    eta: job.eta,
    message: job.message,
    file: job.file,
    error: job.error,
    code: job.code || '',
    info: job.info,
    partial: job.partial || null,
  };
}

const sseClients = new Map();
function broadcast(jobId, payload) {
  const set = sseClients.get(jobId);
  if (!set) return;
  const line = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of set) {
    try { res.write(line); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------- native dialogs

function pickFolder() {
  return new Promise((resolve) => {
    const ps = `
Add-Type -AssemblyName System.Windows.Forms | Out-Null
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = "选择视频保存位置"
$dlg.ShowNewFolderButton = $true
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::Out.Write($dlg.SelectedPath)
}
`;
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { timeout: 180000 }, (err, stdout) => {
      if (err) return resolve('');
      resolve((stdout || '').trim());
    });
  });
}

function openInExplorer(target) {
  try {
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      spawn('explorer.exe', ['/select,', target], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------- http

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return {}; }
}

function serveStatic(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  let rel = url.pathname === '/' ? '/index.html' : url.pathname;
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      if (rel === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;

  try {
    if (p === '/api/ping') return json(res, 200, { ok: true, app: 'sph-downloader' });

    if (p === '/api/state') {
      const history = loadHistory();
      return json(res, 200, {
        ok: true,
        loggedIn: hasLoginCookie(cfg.cookies),
        loginPending,
        saveDir: cfg.saveDir,
        defaultSaveDir: defaultDownloadDir(),
        preferHevc: cfg.preferHevc,
        browser: browserPath ? path.basename(browserPath) : '',
        history,
      });
    }

    if (p === '/api/login' && req.method === 'POST') {
      if (!browserPath) return json(res, 500, { ok: false, error: '没有找到 Chrome 或 Edge 浏览器' });
      openChromeApp({ browserPath, profileDir: PROFILE_DIR, url: YUANBAO_URL, cdpPort, width: 1180, height: 900 });
      startLoginWatcher();
      return json(res, 200, { ok: true, pending: true });
    }

    if (p === '/api/logout' && req.method === 'POST') {
      cfg.cookies = [];
      saveConfig(cfg);
      return json(res, 200, { ok: true });
    }

    if (p === '/api/resolve' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const info = await resolveLink(body.url || '');
        return json(res, 200, { ok: true, info });
      } catch (e) {
        if (e.code === 'LOGIN_REQUIRED') {
          // 顺手刷新一次 cookie，避免误判
          await refreshCookies();
        }
        if (e.code === 'AUTH_EXPIRED') {
          // 登录态已失效：清掉本地 cookie，界面会回到「未登录」
          cfg.cookies = [];
          saveConfig(cfg);
        }
        return json(res, 200, {
          ok: false,
          code: e.code || 'ERROR',
          error: e.message || String(e),
          partial: e.partial || null,
          loggedIn: hasLoginCookie(cfg.cookies),
        });
      }
    }

    if (p === '/api/download' && req.method === 'POST') {
      const body = await readBody(req);
      const job = await startDownload(body.url || '', body.info);
      return json(res, 200, { ok: true, job: snapshot(job) });
    }

    if (p === '/api/progress') {
      const jobId = url.searchParams.get('job') || '';
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 1000\n\n');
      const job = jobs.get(jobId);
      if (job) res.write(`data: ${JSON.stringify(snapshot(job))}\n\n`);
      if (!sseClients.has(jobId)) sseClients.set(jobId, new Set());
      sseClients.get(jobId).add(res);
      const keep = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 15000);
      req.on('close', () => {
        clearInterval(keep);
        const set = sseClients.get(jobId);
        if (set) { set.delete(res); if (!set.size) sseClients.delete(jobId); }
      });
      return;
    }

    if (p === '/api/choose-dir' && req.method === 'POST') {
      const picked = await pickFolder();
      if (picked) {
        cfg.saveDir = picked;
        try { fs.mkdirSync(picked, { recursive: true }); } catch { /* ignore */ }
        saveConfig(cfg);
      }
      return json(res, 200, { ok: true, saveDir: cfg.saveDir, changed: Boolean(picked) });
    }

    if (p === '/api/settings' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body.preferHevc === 'boolean') cfg.preferHevc = body.preferHevc;
      if (typeof body.saveDir === 'string' && body.saveDir.trim()) {
        cfg.saveDir = body.saveDir.trim();
        try { fs.mkdirSync(cfg.saveDir, { recursive: true }); } catch { /* ignore */ }
      }
      saveConfig(cfg);
      return json(res, 200, { ok: true, saveDir: cfg.saveDir, preferHevc: cfg.preferHevc });
    }

    if (p === '/api/open-folder' && req.method === 'POST') {
      const body = await readBody(req);
      openInExplorer(body.path || cfg.saveDir);
      return json(res, 200, { ok: true });
    }

    if (p === '/api/history/delete' && req.method === 'POST') {
      const body = await readBody(req);
      return json(res, 200, { ok: true, history: removeHistory(body.id) });
    }

    if (p === '/api/open-file' && req.method === 'POST') {
      const body = await readBody(req);
      if (body.path && fs.existsSync(body.path)) {
        spawn('cmd.exe', ['/c', 'start', '', body.path], { detached: true, stdio: 'ignore' }).unref();
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { ok: false, error: '文件不存在' });
    }

    if (p.startsWith('/api/')) return json(res, 404, { ok: false, error: 'unknown api' });
    return serveStatic(req, res);
  } catch (e) {
    return json(res, 500, { ok: false, error: e.message || String(e) });
  }
});

// ---------------------------------------------------------------- boot

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = http.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

async function boot() {
  if (!browserPath) {
    console.error('[!] 没有找到 Chrome / Edge，请安装后再运行。');
  }

  cfg.cdpPort = cdpPort;
  saveConfig(cfg);

  let port = FIXED_PORT;
  if (!(await isPortFree(port))) port = await getFreePort();

  server.on('error', (e) => {
    console.error('[!] 服务启动失败:', e.message);
    process.exit(1);
  });

  server.listen(port, '127.0.0.1', async () => {
    const appUrl = `http://127.0.0.1:${port}/`;
    console.log(`[✓] 视频号下载器已启动: ${appUrl}`);
    console.log(`[i] 保存位置: ${cfg.saveDir}`);
    logLine(`started on ${appUrl}`);

    if (!browserPath) {
      openInDefaultBrowser(appUrl);
      return;
    }

    let ok = false;
    for (let attempt = 1; attempt <= 2 && !ok; attempt++) {
      try {
        const { reused } = await ensureBrowser({
          browserPath,
          profileDir: PROFILE_DIR,
          cdpPort,
          startUrl: appUrl,
        });
        if (reused) {
          await focusOrOpenApp({ browserPath, profileDir: PROFILE_DIR, url: appUrl, cdpPort });
        }
        ok = true;
        logLine(`browser ready (attempt ${attempt}, reused=${reused})`);
      } catch (e) {
        logLine(`browser launch attempt ${attempt} failed: ${e.message}`);
        console.error(`[!] 浏览器启动失败（第 ${attempt} 次）:`, e.message);
        if (attempt === 1) await new Promise((r) => setTimeout(r, 3000));
      }
    }
    if (!ok) {
      logLine('all browser launches failed, opening default browser');
      openInDefaultBrowser(appUrl);
    }
    refreshCookies().catch(() => {});
  });
}

if (browserPath) {
  // 单实例：已有实例在跑就激活/打开窗口，然后退出
  fetch(`http://127.0.0.1:${FIXED_PORT}/api/ping`, { signal: AbortSignal.timeout(800) })
    .then((r) => (r.ok ? r.json() : null))
    .then(async (j) => {
      if (j?.app === 'sph-downloader') {
        try {
          await focusOrOpenApp({
            browserPath,
            profileDir: PROFILE_DIR,
            url: `http://127.0.0.1:${FIXED_PORT}/`,
            cdpPort,
          });
        } catch { /* ignore */ }
        process.exit(0);
      }
    })
    .catch(() => {})
    .finally(() => boot());
} else {
  boot();
}
