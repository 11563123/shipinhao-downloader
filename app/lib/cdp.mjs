// 极简 Chrome DevTools Protocol 客户端：启动带调试端口的 Chrome，读取 Cookie。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

export function findBrowser() {
  for (const p of CHROME_CANDIDATES) {
    try { if (p && fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

export function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitForDevtools(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(1200),
      });
      if (res.ok) return await res.json();
    } catch { /* not ready */ }
    await sleep(250);
  }
  throw new Error(`Chrome 调试端口 ${port} 没有就绪`);
}

export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    };
  }

  static async connect(browserWsUrl) {
    const ws = new WebSocket(browserWsUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('无法连接 Chrome 调试接口'));
      setTimeout(() => reject(new Error('连接 Chrome 调试接口超时')), 10000);
    });
    return new Cdp(ws);
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      try { this.ws.send(JSON.stringify(payload)); } catch (e) { reject(e); }
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP ${method} 超时`));
        }
      }, 20000);
    });
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

/** 读取浏览器里所有 Cookie（含 HttpOnly） */
export async function readCookies(port) {
  const ver = await waitForDevtools(port, 8000);
  const cdp = await Cdp.connect(ver.webSocketDebuggerUrl);
  try {
    const { cookies } = await cdp.send('Storage.getCookies');
    return cookies || [];
  } finally {
    cdp.close();
  }
}

/** 当前浏览器里打开的页面 */
export async function listTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) return [];
  return res.json();
}

export async function closeTargetByUrl(port, urlIncludes) {
  try {
    const targets = await listTargets(port);
    const ver = await waitForDevtools(port, 5000);
    const cdp = await Cdp.connect(ver.webSocketDebuggerUrl);
    try {
      for (const t of targets) {
        if (t.type === 'page' && t.url && t.url.includes(urlIncludes)) {
          await cdp.send('Target.closeTarget', { targetId: t.id }).catch(() => {});
        }
      }
    } finally { cdp.close(); }
  } catch { /* best effort */ }
}

/**
 * 启动（或复用）一个带调试端口的浏览器实例，并打开一个无边框应用窗口。
 */
export async function ensureBrowser({ browserPath, profileDir, cdpPort, startUrl }) {
  fs.mkdirSync(profileDir, { recursive: true });
  const commonArgs = [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${cdpPort}`,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,MediaRouter,OptimizationHints',
    '--disable-sync',
    '--disable-background-networking',
    '--hide-crash-restore-bubble',
  ];

  // 已经在跑就复用
  try {
    await waitForDevtools(cdpPort, 1500);
    return { reused: true };
  } catch { /* need launch */ }

  const args = [...commonArgs, `--window-size=1040,820`, `--app=${startUrl}`];
  const child = spawn(browserPath, args, { detached: true, stdio: 'ignore' });
  child.unref();
  await waitForDevtools(cdpPort, 25000);
  return { reused: false };
}

export function openChromeApp({ browserPath, profileDir, url, cdpPort, width = 1100, height = 860 }) {
  const args = [`--user-data-dir=${profileDir}`];
  // 必须始终带调试端口：否则浏览器先被打开、后续再想读 Cookie 就没机会了
  if (cdpPort) args.push(`--remote-debugging-port=${cdpPort}`, '--remote-allow-origins=*');
  args.push(`--window-size=${width},${height}`, `--app=${url}`);
  const child = spawn(browserPath, args, { detached: true, stdio: 'ignore' });
  child.unref();
}

/** 已经有对应的应用窗口就激活它，否则新开一个（避免重复双击开出一堆窗口） */
export async function focusOrOpenApp({ browserPath, profileDir, url, cdpPort, width = 1040, height = 820 }) {
  try {
    const targets = await listTargets(cdpPort);
    const existing = (targets || []).find((t) => t.type === 'page' && t.url && t.url.startsWith(url));
    if (existing) {
      const ver = await waitForDevtools(cdpPort, 3000);
      const cdp = await Cdp.connect(ver.webSocketDebuggerUrl);
      try {
        await cdp.send('Target.activateTarget', { targetId: existing.id });
      } finally { cdp.close(); }
      return true;
    }
  } catch { /* fall through to open */ }
  openChromeApp({ browserPath, profileDir, url, cdpPort, width, height });
  return false;
}
