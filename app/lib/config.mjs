import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const APP_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const DATA_DIR = path.join(APP_DIR, 'data');
export const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
export const PROFILE_DIR = path.join(DATA_DIR, 'browser-profile');
export const HISTORY_PATH = path.join(DATA_DIR, 'history.json');

export function defaultDownloadDir() {
  const videos = path.join(os.homedir(), 'Videos');
  const base = fs.existsSync(videos) ? videos : path.join(os.homedir(), 'Downloads');
  return path.join(base, '视频号下载');
}

const DEFAULTS = {
  saveDir: null,
  preferHevc: false,
  cookies: [],
  cdpPort: null,
  httpPort: null,
  lastLoginAt: null,
  lastError: null,
};

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export function loadConfig() {
  ensureDataDir();
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch { /* fresh */ }
  const merged = { ...DEFAULTS, ...cfg };
  if (!merged.saveDir) merged.saveDir = defaultDownloadDir();
  try { fs.mkdirSync(merged.saveDir, { recursive: true }); } catch { /* ignore */ }
  return merged;
}

export function saveConfig(cfg) {
  ensureDataDir();
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
}

export function loadHistory() {
  try { return JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8')); } catch { return []; }
}

export function pushHistory(entry) {
  const list = loadHistory();
  list.unshift(entry);
  const trimmed = list.slice(0, 100);
  ensureDataDir();
  try { fs.writeFileSync(HISTORY_PATH, JSON.stringify(trimmed, null, 2), 'utf8'); } catch { /* ignore */ }
  return trimmed;
}

export function removeHistory(id) {
  const list = loadHistory().filter((x) => x.id !== id);
  ensureDataDir();
  try { fs.writeFileSync(HISTORY_PATH, JSON.stringify(list, null, 2), 'utf8'); } catch { /* ignore */ }
  return list;
}
