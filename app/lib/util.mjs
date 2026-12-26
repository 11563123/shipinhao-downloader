export function sanitizeFilename(name, maxLen = 80) {
  let s = String(name ?? '').replace(/[\r\n\t]/g, ' ').trim();
  // Windows-illegal characters
  s = s.replace(/[\\/:*?"<>|]/g, '_');
  // control chars + zero-width
  s = s.replace(/[\u0000-\u001f\u007f\u200b-\u200f\ufeff]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  // Windows reserved device names
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = '_' + s;
  s = s.replace(/[. ]+$/g, '');
  if (!s) s = 'video';
  if (s.length > maxLen) s = s.slice(0, maxLen).trim();
  return s;
}

export function timestampSuffix(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function humanBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** Depth-first search for the first value where predicate(value, key, path) is true. */
export function deepFind(root, predicate, path = '') {
  if (root == null) return undefined;
  if (typeof root !== 'object') return undefined;
  for (const [key, value] of Object.entries(root)) {
    const p = path ? `${path}.${key}` : key;
    if (predicate(value, key, p)) return { value, key, path: p };
    if (value && typeof value === 'object') {
      const hit = deepFind(value, predicate, p);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** Collect every string in the tree matching a filter. */
export function deepCollectStrings(root, filter, out = []) {
  if (typeof root === 'string') {
    if (filter(root)) out.push(root);
    return out;
  }
  if (root && typeof root === 'object') {
    for (const v of Object.values(root)) deepCollectStrings(v, filter, out);
  }
  return out;
}

export function extractUrls(text) {
  if (!text) return [];
  const m = String(text).match(/https?:\/\/[^\s"'<>）)】\]]+/g);
  return m ? m.map((u) => u.replace(/[.,;]+$/, '')) : [];
}
